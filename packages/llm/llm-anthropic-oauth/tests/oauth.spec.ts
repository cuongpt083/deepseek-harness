/** OAuth PKCE, token lifecycle, credential storage, rotation, and proactive refresh. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import {
  AnthropicOAuth,
  AnthropicOAuthError,
  AnthropicOAuthReauthRequiredError,
  EXPIRY_MARGIN_MS,
  ProactiveRefresher,
  REFRESH_LEAD_MS,
  exchangeCodeForTokens,
  generatePkce,
  isPermanentGrantFailure,
  nextBackoffMs,
  nextRefreshDelayMs,
  refreshAnthropicToken,
  tokenFromResponse,
  tokenIsFresh,
  type AnthropicToken,
} from '../src/oauth.ts'

const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function storage(): Promise<{ oauth: AnthropicOAuth; now: () => number; setNow: (value: number) => void }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-anthropic-oauth-'))
  dirs.push(dir)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LocalCredentialProvider, { path: join(dir, '.credentials.yaml'), watch: false })
  let current = 1_000_000
  const oauth = new AnthropicOAuth(ctx.credentials, { now: () => current })
  return { oauth, now: () => current, setNow: (value) => { current = value } }
}

describe('PKCE and token helpers', () => {
  it('generates an S256 challenge for the verifier without padding', () => {
    const [verifier, challenge] = generatePkce()
    const expected = createHash('sha256').update(verifier, 'ascii').digest('base64url')
    expect(challenge).toBe(expected)
    expect(verifier).not.toContain('=')
    expect(challenge).not.toContain('=')
  })

  it('checks freshness against the TTL floor', () => {
    const fresh: AnthropicToken = { access: 'a', refresh: 'r', expires: 1_000_000 + 60_000 }
    const stale: AnthropicToken = { access: 'a', refresh: 'r', expires: 1_000_000 - 1 }
    expect(tokenIsFresh(fresh, 0, 1_000_000)).toBe(true)
    expect(tokenIsFresh(stale, 0, 1_000_000)).toBe(false)
    expect(tokenIsFresh(fresh, 120_000, 1_000_000)).toBe(false)
  })

  it.each([
    [400, 'invalid_grant', true],
    [401, 'refresh token expired', true],
    [403, 'refresh_token_reused', true],
    [400, 'something weird', false],
    [429, 'slow down', false],
    [503, 'unavailable', false],
    [500, 'boom', false],
  ] as const)('classifies permanent grant failures (%i, %s)', (status, body, expected) => {
    expect(isPermanentGrantFailure(status, body)).toBe(expected)
  })

  it('uses the documented backoff sequence and refresh lead', () => {
    expect([0, 1, 2, 3, 4, 99].map(nextBackoffMs)).toEqual([
      5 * 60_000, 10 * 60_000, 20 * 60_000, 40 * 60_000, 60 * 60_000, 60 * 60_000,
    ])
    const now = 1_000_000
    expect(nextRefreshDelayMs({ access: 'a', refresh: 'r', expires: now + REFRESH_LEAD_MS + 5000 }, now)).toBe(5000)
    expect(nextRefreshDelayMs({ access: 'a', refresh: 'r', expires: now }, now)).toBe(0)
  })

  it('applies the expiry margin and keeps the previous refresh token when omitted', () => {
    const now = 1_000_000
    const token = tokenFromResponse({ access_token: 'a', refresh_token: 'r2', expires_in: 3600 }, undefined, now)
    expect(token.refresh).toBe('r2')
    expect(token.expires).toBeLessThanOrEqual(now + 3600 * 1000 - EXPIRY_MARGIN_MS + 1)
    const kept = tokenFromResponse({ access_token: 'a', expires_in: 10 }, 'old', now)
    expect(kept.refresh).toBe('old')
    expect(() => tokenFromResponse({}, undefined, now)).toThrow(AnthropicOAuthError)
  })
})

describe('token endpoint calls', () => {
  it('exchanges a code using a JSON body', async () => {
    let captured: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body !== 'string') throw new Error('expected a string request body')
      captured = JSON.parse(init.body) as Record<string, unknown>
      return new Response(JSON.stringify({ access_token: 'acc', refresh_token: 'ref', expires_in: 60 }), { status: 200 })
    }))
    const token = await exchangeCodeForTokens('code', 'verifier', 'http://127.0.0.1/cb', 'state')
    expect(token.access).toBe('acc')
    expect(captured).toMatchObject({ grant_type: 'authorization_code', code: 'code', code_verifier: 'verifier', state: 'state' })
  })

  it('classifies refresh failures as reauth or transient', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })))
    await expect(refreshAnthropicToken('dead')).rejects.toBeInstanceOf(AnthropicOAuthReauthRequiredError)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('unavailable', { status: 503 })))
    const transient = await refreshAnthropicToken('live').catch((error: unknown) => error)
    expect(transient).toBeInstanceOf(AnthropicOAuthError)
    expect(transient).not.toBeInstanceOf(AnthropicOAuthReauthRequiredError)
  })
})

describe('credential lifecycle', () => {
  it('round-trips storage, reads fresh tokens without refresh, and requires login', async () => {
    const { oauth, now } = await storage()
    const token: AnthropicToken = { access: 'a', refresh: 'r', expires: now() + 60 * 60_000 }
    await oauth.writeToken(token)
    expect(await oauth.loadToken()).toEqual(token)
    expect((await oauth.accessToken()).valueOf()).toBe('a')
    await expect(oauth.logout()).resolves.toBe(true)
    expect(await oauth.loadToken()).toBeUndefined()
    await expect(oauth.getToken()).rejects.toBeInstanceOf(AnthropicOAuthReauthRequiredError)
  })

  it('refreshes under the record lock, writes back rotation, and notifies once on reauth', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-anthropic-oauth-'))
    dirs.push(dir)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LocalCredentialProvider, { path: join(dir, '.credentials.yaml'), watch: false })
    const events: Array<[string, AnthropicToken | undefined]> = []
    const refresh = vi.fn(async (refreshToken: string) => {
      expect(refreshToken).toBe('r1')
      return { access: 'new', refresh: 'r2', expires: 2_000_000 + 3_600_000 }
    })
    const oauth = new AnthropicOAuth(ctx.credentials, { now: () => 2_000_000, refresh })
    oauth.addStatusListener((status, token) => { events.push([status, token]) })
    await oauth.writeToken({ access: 'old', refresh: 'r1', expires: 0 })
    const token = await oauth.getToken()
    expect(token.access).toBe('new')
    expect(await oauth.loadToken()).toEqual(token)
    expect(events.map(([status]) => status)).toEqual(['refreshed'])
    expect(refresh).toHaveBeenCalledTimes(1)

    events.length = 0
    const failing = vi.fn(async () => { throw new AnthropicOAuthReauthRequiredError('expired') })
    const oauth2 = new AnthropicOAuth(ctx.credentials, { now: () => 2_000_000, refresh: failing })
    oauth2.addStatusListener((status, token) => { events.push([status, token]) })
    await oauth2.writeToken({ access: 'old', refresh: 'r3', expires: 0 })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(oauth2.getToken({ forceRefresh: true })).rejects.toBeInstanceOf(AnthropicOAuthReauthRequiredError)
    }
    expect(events.map(([status]) => status)).toEqual(['reauth_required'])
  })

  it('maps rotated access tokens for a short window', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-anthropic-oauth-'))
    dirs.push(dir)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LocalCredentialProvider, { path: join(dir, '.credentials.yaml'), watch: false })
    let current = 1_000_000
    const rotating = new AnthropicOAuth(ctx.credentials, { now: () => current })
    rotating.recordRotatedAccessToken('old', 'new')
    expect(rotating.resolveRotatedAuthorization('Bearer old')).toBe('Bearer new')
    expect(rotating.resolveRotatedAuthorization('Bearer other')).toBe('Bearer other')
    current += 29 * 60_000
    expect(rotating.resolveRotatedAuthorization('Bearer old')).toBe('Bearer new')
    current += 2 * 60_000
    expect(rotating.resolveRotatedAuthorization('Bearer old')).toBe('Bearer old')
  })
})

describe('proactive refresher', () => {
  it('starts even without a token and refreshes due tokens', async () => {
    const refreshed: AnthropicToken[] = []
    let token: AnthropicToken | undefined
    const oauth = {
      loadToken: vi.fn(async () => token),
      getToken: vi.fn(async () => {
        token = { access: 'new', refresh: 'r2', expires: Date.now() + 3_600_000 }
        return token
      }),
    }
    const idle = new ProactiveRefresher(oauth, { onRefreshed: (value) => { refreshed.push(value) } })
    idle.start()
    expect(idle.isRunning).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 10))
    await idle.stop()
    expect(refreshed).toEqual([])

    token = { access: 'old', refresh: 'r1', expires: 0 }
    const due = new ProactiveRefresher(oauth, { onRefreshed: (value) => { refreshed.push(value) } })
    due.start()
    try {
      await vi.waitFor(() => { expect(refreshed).toHaveLength(1) })
      expect(refreshed[0]?.access).toBe('new')
    } finally {
      await due.stop()
    }
  })
})
