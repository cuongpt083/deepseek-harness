/** Loopback OAuth login flow, pasted callback completion, state validation, and browser opening. */
import { describe, expect, it, vi } from 'vitest'
import { AnthropicOAuthError, type AnthropicToken } from '../src/oauth.ts'
import { startAnthropicOAuthLogin } from '../src/login.ts'

function stateFrom(flow: { authorizationUrl: string }): string {
  const state = new URL(flow.authorizationUrl).searchParams.get('state')
  if (state === null) throw new Error('missing state')
  return state
}

function expectedToken(expires = 123_456): AnthropicToken {
  return { access: 'acc', refresh: 'ref', expires }
}

describe('Anthropic OAuth login flow', () => {
  it('uses the localhost redirect, includes PKCE fields, and completes with a pasted callback URL', async () => {
    const saved: AnthropicToken[] = []
    const expected = expectedToken()
    const exchange = vi.fn(async () => expected)
    const flow = await startAnthropicOAuthLogin({
      timeoutMs: 30_000,
      exchange,
      save: async (token) => { saved.push(token) },
      verify: async () => saved.at(-1),
    })
    try {
      expect(flow.redirectUri.startsWith('http://localhost:')).toBe(true)
      expect(flow.redirectUri.endsWith('/callback')).toBe(true)
      const url = new URL(flow.authorizationUrl)
      expect(url.origin + url.pathname).toBe('https://claude.ai/oauth/authorize')
      expect(url.searchParams.get('code')).toBe('true')
      expect(url.searchParams.get('response_type')).toBe('code')
      expect(url.searchParams.get('code_challenge_method')).toBe('S256')
      expect(url.searchParams.get('redirect_uri')).toBe(flow.redirectUri)
      expect(url.searchParams.get('scope')).toContain('user:inference')
      const state = stateFrom(flow)
      const result = await flow.complete(`http://127.0.0.1:1/callback?code=abc&state=${state}`)
      expect(result).toEqual(expected)
      expect(saved).toEqual([expected])
      expect(exchange).toHaveBeenCalledWith('abc', expect.any(String), flow.redirectUri, state, expect.objectContaining({ proxy: undefined }))
    } finally {
      flow.cancel()
    }
  })

  it('returns undefined while pending and rejects state mismatches', async () => {
    const flow = await startAnthropicOAuthLogin({
      timeoutMs: 30_000,
      exchange: async () => expectedToken(),
      save: async () => {},
      verify: async () => expectedToken(),
    })
    try {
      expect(await flow.complete()).toBeUndefined()
      await expect(flow.complete('http://127.0.0.1:1/callback?code=abc&state=wrong')).rejects.toBeInstanceOf(AnthropicOAuthError)
    } finally {
      flow.cancel()
    }
  })

  it('completes through the loopback callback server', async () => {
    const expected = expectedToken()
    const flow = await startAnthropicOAuthLogin({
      timeoutMs: 30_000,
      exchange: async () => expected,
      save: async () => {},
      verify: async () => expected,
    })
    try {
      const state = stateFrom(flow)
      const callback = new URL(flow.redirectUri)
      callback.hostname = '127.0.0.1'
      callback.searchParams.set('code', 'abc')
      callback.searchParams.set('state', state)
      const waiting = flow.wait(5_000)
      const response = await fetch(callback)
      expect(response.status).toBe(200)
      await expect(waiting).resolves.toEqual(expected)
    } finally {
      flow.cancel()
    }
  })

  it('opens the browser only when requested and captures opener failures', async () => {
    const opened: string[] = []
    const skipped = await startAnthropicOAuthLogin({
      timeoutMs: 30_000,
      browserOpener: (url) => { opened.push(url) },
      exchange: async () => expectedToken(),
      save: async () => {},
      verify: async () => expectedToken(),
    })
    try {
      expect(opened).toEqual([])
    } finally {
      skipped.cancel()
    }
    const flow = await startAnthropicOAuthLogin({
      timeoutMs: 30_000,
      openBrowser: true,
      browserOpener: (url) => { opened.push(url) },
      exchange: async () => expectedToken(),
      save: async () => {},
      verify: async () => expectedToken(),
    })
    try {
      expect(opened).toEqual([flow.authorizationUrl])
      expect(flow.authorizationUrl.startsWith('https://claude.ai/oauth/authorize?')).toBe(true)
    } finally {
      flow.cancel()
    }
    const failing = await startAnthropicOAuthLogin({
      timeoutMs: 30_000,
      openBrowser: true,
      browserOpener: () => { throw new Error('no browser') },
      exchange: async () => expectedToken(),
      save: async () => {},
      verify: async () => expectedToken(),
    })
    failing.cancel()
  })

  it('fails when credential verification does not observe the saved token', async () => {
    const flow = await startAnthropicOAuthLogin({
      timeoutMs: 30_000,
      exchange: async () => expectedToken(),
      save: async () => {},
      verify: async () => undefined,
    })
    try {
      await expect(flow.complete(`http://localhost/callback?code=abc&state=${stateFrom(flow)}`)).rejects.toBeInstanceOf(AnthropicOAuthError)
    } finally {
      flow.cancel()
    }
  })
})
