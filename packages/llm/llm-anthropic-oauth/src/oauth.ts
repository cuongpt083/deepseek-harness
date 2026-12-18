/**
 * Anthropic subscription OAuth token lifecycle: PKCE helpers, JSON token
 * exchange and rotation-aware refresh, DSH credential storage, status
 * listeners, rotated-token mapping, and proactive refresh backoff.
 * @module @deepseek-ai/dsh-llm-anthropic-oauth/oauth
 */

import { createHash, randomBytes } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialKey, CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { createRouteDispatcher } from '@deepseek-ai/dsh-http-proxy'

/** Browser authorization endpoint for Anthropic OAuth. */
export const ANTHROPIC_OAUTH_AUTHORIZE_URL = 'https://claude.ai/oauth/authorize'
/** Token exchange and refresh endpoint for Anthropic OAuth. */
export const ANTHROPIC_OAUTH_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
/** Anthropic model listing endpoint used by catalog discovery. */
export const ANTHROPIC_OAUTH_MODELS_URL = 'https://api.anthropic.com/v1/models'
/** Anthropic OAuth beta header value for model listing. */
export const ANTHROPIC_OAUTH_BETA = 'oauth-2025-04-20'
/** Public OAuth client id used by the Claude Code authorization flow. */
export const ANTHROPIC_OAUTH_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
/** OAuth scopes requested for the Anthropic subscription session. */
export const ANTHROPIC_OAUTH_SCOPES = [
  'user:profile',
  'user:inference',
  'user:sessions:claude_code',
  'user:mcp_servers',
  'user:file_upload',
] as const
/** Lead time before expiry when proactive refresh becomes due. */
export const REFRESH_LEAD_MS = 10 * 60 * 1000
/** Safety margin subtracted from the token expiry reported by the endpoint. */
export const EXPIRY_MARGIN_MS = 5 * 60 * 1000
const DEFAULT_TOKEN_TTL_S = 8 * 60 * 60
const HTTP_TIMEOUT_MS = 15_000
const PROACTIVE_BACKOFF_MINUTES = [5, 10, 20, 40, 60] as const
const PROACTIVE_MAX_BACKOFF_MS = 60 * 60 * 1000
const ROTATION_TTL_MS = 30 * 60 * 1000
const ROTATION_MAX = 32

/** Anthropic OAuth failures; reauthentication is a distinct subclass. */
export class AnthropicOAuthError extends HarnessError {
  constructor(message: string, code = 'ANTHROPIC_OAUTH_ERROR', options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AnthropicOAuthError'
  }
}

/** The stored login cannot be refreshed and requires explicit sign-in. */
export class AnthropicOAuthReauthRequiredError extends AnthropicOAuthError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'ANTHROPIC_OAUTH_REAUTH_REQUIRED', options)
    this.name = 'AnthropicOAuthReauthRequiredError'
  }
}

/** Persisted Anthropic OAuth token material. */
export interface AnthropicToken {
  readonly access: string
  readonly refresh: string | undefined
  readonly expires: number
}

/** OAuth status notification emitted after refresh or when re-login is required. */
export type AnthropicOAuthStatus = 'refreshed' | 'reauth_required'
/** Listener notified when a token refreshes or requires re-authentication. */
export type AnthropicOAuthStatusListener = (status: AnthropicOAuthStatus, token: AnthropicToken | undefined) => void

/** Credential record address owned by this provider. */
export const ANTHROPIC_OAUTH_KEY: CredentialKey = credentialKey('llm-anthropic-oauth', 'anthropic')

function nowMs(): number {
  return Date.now()
}

function base64url(value: Uint8Array): string {
  return Buffer.from(value).toString('base64url').replace(/=+$/u, '')
}

/**
 * Generate a PKCE verifier and S256 challenge.
 * @returns verifier and challenge pair.
 */
export function generatePkce(): readonly [string, string] {
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(createHash('sha256').update(verifier, 'ascii').digest())
  return [verifier, challenge]
}

/**
 * Whether an access token outlives a minimum TTL.
 * @param token - token to inspect.
 * @param minTtlMs - minimum remaining lifetime.
 * @param now - clock override.
 * @returns true when fresh.
 */
export function tokenIsFresh(token: AnthropicToken, minTtlMs = 0, now = nowMs()): boolean {
  return token.access.length > 0 && token.expires > now + Math.max(0, minTtlMs)
}

const PERMANENT_MARKERS = [
  'invalid_grant',
  'invalid_token',
  'refresh token expired',
  'refresh_token_expired',
  'refresh token not found',
  'refresh_token_reused',
  'refresh token reused',
] as const

/**
 * Classify a token-endpoint failure as permanent (requires re-login).
 * @param status - HTTP status.
 * @param body - response body text.
 * @returns true for permanent grant failures.
 */
export function isPermanentGrantFailure(status: number, body: string): boolean {
  if (status === 429 || status >= 500) return false
  if (status !== 400 && status !== 401 && status !== 403) return false
  const lowered = body.toLowerCase()
  return PERMANENT_MARKERS.some(marker => lowered.includes(marker))
}

/**
 * Exponential backoff for proactive refresh failures: 5, 10, 20, 40, 60 minutes, then 60.
 * @param attempt - zero-based attempt index.
 * @returns delay in milliseconds.
 */
export function nextBackoffMs(attempt: number): number {
  const index = Math.max(0, attempt)
  if (index >= PROACTIVE_BACKOFF_MINUTES.length) return PROACTIVE_MAX_BACKOFF_MS
  const minutes = PROACTIVE_BACKOFF_MINUTES[index] ?? 60
  return minutes * 60 * 1000
}

/**
 * Milliseconds until proactive refresh should run.
 * @param token - token to inspect.
 * @param now - clock override.
 * @param leadMs - refresh lead.
 * @returns non-negative delay.
 */
export function nextRefreshDelayMs(token: AnthropicToken, now = nowMs(), leadMs = REFRESH_LEAD_MS): number {
  return Math.max(0, token.expires - leadMs - now)
}

/**
 * Parse a persisted token payload, returning undefined for malformed data.
 * @param payload - opaque grant payload.
 * @returns token, or undefined.
 */
export function parseTokenPayload(payload: unknown): AnthropicToken | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined
  const data = payload as Record<string, unknown>
  const access = data.access
  const refresh = data.refresh
  const expires = data.expires
  if (typeof access !== 'string' || access.length === 0) return undefined
  if (typeof expires !== 'number' || !Number.isFinite(expires)) return undefined
  return {
    access,
    refresh: typeof refresh === 'string' && refresh.length > 0 ? refresh : undefined,
    expires,
  }
}

/**
 * Build a token from a token-endpoint JSON response.
 * @param payload - response JSON.
 * @param previousRefresh - previous refresh token to keep when the response omits one.
 * @param now - clock override.
 * @returns token.
 */
export function tokenFromResponse(payload: Record<string, unknown>, previousRefresh?: string, now = nowMs()): AnthropicToken {
  const access = payload.access_token
  if (typeof access !== 'string' || access.length === 0) {
    throw new AnthropicOAuthError('Anthropic sign-in returned no access token.')
  }
  let expiresIn = DEFAULT_TOKEN_TTL_S
  const rawExpires = payload.expires_in
  let numericExpires: number | undefined
  if (typeof rawExpires === 'number') numericExpires = rawExpires
  else if (typeof rawExpires === 'string') numericExpires = Number.parseInt(rawExpires, 10)
  if (numericExpires !== undefined && Number.isFinite(numericExpires) && numericExpires > 0) {
    expiresIn = Math.max(1, Math.trunc(numericExpires))
  }
  const refreshValue = payload.refresh_token
  const refresh = typeof refreshValue === 'string' && refreshValue.length > 0 ? refreshValue : previousRefresh
  return {
    access,
    refresh: refresh !== undefined && refresh.length > 0 ? refresh : undefined,
    expires: now + expiresIn * 1000 - EXPIRY_MARGIN_MS,
  }
}

type Dispatcher = Awaited<ReturnType<typeof createRouteDispatcher>>
type FetchInit = RequestInit & { dispatcher?: Dispatcher }

function proxyLookup(proxy: string | undefined): { get(name: string): { value: string } | undefined } {
  return {
    get(name: string) {
      if (proxy === undefined || proxy.length === 0) return undefined
      const lower = name.toLowerCase()
      if (lower === 'http_proxy' || lower === 'https_proxy') return { value: proxy }
      return undefined
    },
  }
}

async function fetchJson(
  url: string,
  init: RequestInit,
  options: { proxy?: string | undefined; signal?: AbortSignal | undefined } = {},
): Promise<{ status: number; ok: boolean; text: string; json: unknown }> {
  const timeoutSignal = AbortSignal.timeout(HTTP_TIMEOUT_MS)
  const signal = options.signal === undefined ? timeoutSignal : AbortSignal.any([timeoutSignal, options.signal])
  let dispatcher: Dispatcher | undefined
  try {
    if (options.proxy !== undefined && options.proxy.length > 0) {
      dispatcher = await createRouteDispatcher(proxyLookup(options.proxy))
    }
    const requestInit: FetchInit = {
      ...init,
      signal,
      ...dispatcher === undefined ? {} : { dispatcher },
    }
    const response = await fetch(url, requestInit)
    const text = await response.text()
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch (_invalidJsonResponse) {
      json = undefined
    }
    return { status: response.status, ok: response.ok, text, json }
  } finally {
    if (dispatcher !== undefined) await dispatcher.close()
  }
}

/** Options shared by token-endpoint calls. */
interface TokenRequestOptions {
  proxy?: string | undefined
  signal?: AbortSignal | undefined
  now?: (() => number) | undefined
}

async function postTokenBody(
  body: Record<string, unknown>,
  options: TokenRequestOptions,
): Promise<{ status: number; ok: boolean; text: string; json: unknown }> {
  return fetchJson(ANTHROPIC_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, options)
}

function tokenResponsePayload(
  response: { ok: boolean; status: number; text: string; json: unknown },
  failure: string,
): Record<string, unknown> {
  if (!response.ok) throw new AnthropicOAuthError(`${failure} (HTTP ${String(response.status)}).`)
  if (typeof response.json !== 'object' || response.json === null || Array.isArray(response.json)) {
    throw new AnthropicOAuthError('Anthropic sign-in returned an invalid token response.')
  }
  return response.json as Record<string, unknown>
}

/**
 * Exchange an authorization code for tokens using Anthropic's JSON token endpoint.
 * @param code - authorization code.
 * @param verifier - PKCE verifier.
 * @param redirectUri - redirect URI used for authorization.
 * @param state - OAuth state.
 * @param options - proxy and clock overrides.
 * @returns token.
 */
export async function exchangeCodeForTokens(
  code: string,
  verifier: string,
  redirectUri: string,
  state: string,
  options: TokenRequestOptions = {},
): Promise<AnthropicToken> {
  const response = await postTokenBody({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: ANTHROPIC_OAUTH_CLIENT_ID,
    code_verifier: verifier,
    state,
  }, options)
  return tokenFromResponse(tokenResponsePayload(response, 'Anthropic token exchange failed'), undefined, (options.now ?? nowMs)())
}

/**
 * Refresh an Anthropic OAuth token. Anthropic rejects a `scope` field on refresh.
 * @param refreshToken - refresh token to redeem.
 * @param options - proxy and clock overrides.
 * @returns refreshed token.
 */
export async function refreshAnthropicToken(
  refreshToken: string,
  options: TokenRequestOptions = {},
): Promise<AnthropicToken> {
  const response = await postTokenBody({
    grant_type: 'refresh_token',
    client_id: ANTHROPIC_OAUTH_CLIENT_ID,
    refresh_token: refreshToken,
  }, options)
  if (!response.ok) {
    if (isPermanentGrantFailure(response.status, response.text)) {
      throw new AnthropicOAuthReauthRequiredError('The Anthropic login has expired. Please sign in again.')
    }
    throw new AnthropicOAuthError(`Anthropic token refresh failed (HTTP ${String(response.status)}).`)
  }
  return tokenFromResponse(tokenResponsePayload(response, 'Anthropic token refresh failed'), refreshToken, (options.now ?? nowMs)())
}

/**
 * OAuth token owner backed by the DSH credentials seam. Refresh executes inside
 * `modifyRecord` so the credential provider serializes cross-process rotation.
 */
export class AnthropicOAuth {
  private readonly statusListeners = new Set<AnthropicOAuthStatusListener>()
  private lastReauthKey: string | undefined
  private readonly rotated = new Map<string, { readonly access: string; readonly expiresAt: number }>()
  private proxy: string | undefined

  /**
   * @param credentials - credential provider storing the grant record.
   * @param options - clock, proxy, and exchange/refresh overrides for tests.
   */
  constructor(
    private readonly credentials: CredentialProvider,
    private readonly options: {
      now?: () => number
      proxy?: () => string | undefined
      exchange?: typeof exchangeCodeForTokens
      refresh?: typeof refreshAnthropicToken
    } = {},
  ) {}

  private now(): number {
    return (this.options.now ?? nowMs)()
  }

  private currentProxy(): string | undefined {
    return this.proxy ?? this.options.proxy?.()
  }

  /**
   * Set the explicit outbound proxy for token and catalog requests.
   * @param proxy - outbound HTTP(S) proxy URL, or undefined for direct access.
   */
  setProxy(proxy: string | undefined): void {
    this.proxy = proxy
  }

  /**
   * Register a status listener.
   * @param listener - callback invoked for refresh and reauth events.
   * @returns unsubscribe function.
   */
  addStatusListener(listener: AnthropicOAuthStatusListener): () => void {
    this.statusListeners.add(listener)
    return () => { this.statusListeners.delete(listener) }
  }

  private emitStatus(status: AnthropicOAuthStatus, token: AnthropicToken | undefined): void {
    const dedup = token?.refresh ?? '__no_refresh__'
    if (status === 'reauth_required') {
      if (dedup === this.lastReauthKey) return
      this.lastReauthKey = dedup
    } else {
      this.lastReauthKey = undefined
    }
    for (const listener of [...this.statusListeners]) {
      try {
        listener(status, token)
      } catch (_listenerFailure) {
        // A status listener must never break the token path.
      }
    }
  }

  /**
   * Read the stored token.
   * @returns token, or undefined when absent/malformed.
   */
  async loadToken(): Promise<AnthropicToken | undefined> {
    const record = await this.credentials.readRecord(ANTHROPIC_OAUTH_KEY)
    return tokenFromRecord(record)
  }

  /**
   * Store a token grant record.
   * @param token - token to persist.
   */
  async writeToken(token: AnthropicToken): Promise<void> {
    await this.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, () => Promise.resolve(tokenToRecord(token)))
  }

  /**
   * Remove the stored token.
   * @returns true when a record existed.
   */
  async logout(): Promise<boolean> {
    const existing = await this.credentials.readRecord(ANTHROPIC_OAUTH_KEY)
    await this.credentials.deleteRecord(ANTHROPIC_OAUTH_KEY)
    this.cachedAccess = undefined
    this.invalidateCatalog?.()
    return existing !== undefined
  }

  /** Optional catalog invalidator installed by the provider service. */
  invalidateCatalog: (() => void) | undefined

  /**
   * Resolve a usable token, refreshing under the credential record lock when needed.
   * @param options - freshness and force-refresh controls.
   * @returns usable token.
   */
  async getToken(
    options: { minTtlMs?: number | undefined; forceRefresh?: boolean | undefined; signal?: AbortSignal | undefined } = {},
  ): Promise<AnthropicToken> {
    const minTtlMs = options.minTtlMs ?? REFRESH_LEAD_MS
    const forceRefresh = options.forceRefresh === true
    const token = await this.loadToken()
    if (token === undefined) {
      throw new AnthropicOAuthReauthRequiredError('Anthropic is not signed in. Sign in to Anthropic (Claude Pro/Max) first.')
    }
    if (!forceRefresh && tokenIsFresh(token, minTtlMs, this.now())) return token
    if (token.refresh === undefined) {
      if (!forceRefresh && tokenIsFresh(token, 0, this.now())) return token
      this.emitStatus('reauth_required', token)
      throw new AnthropicOAuthReauthRequiredError('The Anthropic login has expired and cannot be refreshed. Sign in again.')
    }
    let resolved: AnthropicToken | undefined
    let failure: Error | undefined
    try {
      await this.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, async (record) => {
        const latest = tokenFromRecord(record)
        if (latest === undefined) {
          this.emitStatus('reauth_required', token)
          throw new AnthropicOAuthReauthRequiredError('Anthropic credentials disappeared.')
        }
        if (!forceRefresh && tokenIsFresh(latest, minTtlMs, this.now())) {
          resolved = latest
          return record
        }
        if (latest.refresh === undefined) {
          if (!forceRefresh && tokenIsFresh(latest, minTtlMs, this.now())) {
            resolved = latest
            return record
          }
          this.emitStatus('reauth_required', latest)
          throw new AnthropicOAuthReauthRequiredError('The Anthropic login has expired and cannot be refreshed. Sign in again.')
        }
        const refresh = this.options.refresh ?? refreshAnthropicToken
        let refreshed: AnthropicToken
        try {
          refreshed = await refresh(latest.refresh, {
            proxy: this.currentProxy(),
            signal: options.signal,
            now: this.options.now,
          })
        } catch (error) {
          if (error instanceof AnthropicOAuthReauthRequiredError) this.emitStatus('reauth_required', latest)
          throw error
        }
        this.recordRotatedAccessToken(latest.access, refreshed.access)
        resolved = refreshed
        this.emitStatus('refreshed', refreshed)
        this.invalidateCatalog?.()
        return tokenToRecord(refreshed)
      })
    } catch (error) {
      failure = error instanceof Error ? error : new AnthropicOAuthError(String(error))
    }
    if (failure !== undefined) throw failure
    if (resolved === undefined) {
      throw new AnthropicOAuthReauthRequiredError('Anthropic credentials could not be resolved.')
    }
    return resolved
  }

  /**
   * Remember an old→new access token pair for a short in-flight rotation window.
   * @param oldAccess - superseded access token.
   * @param newAccess - replacement access token.
   */
  recordRotatedAccessToken(oldAccess: string | undefined, newAccess: string | undefined): void {
    if (oldAccess === undefined || newAccess === undefined || oldAccess.length === 0
      || newAccess.length === 0 || oldAccess === newAccess) return
    const until = this.now() + ROTATION_TTL_MS
    for (const [key, entry] of [...this.rotated.entries()]) {
      if (entry.access === oldAccess) this.rotated.set(key, { access: newAccess, expiresAt: until })
    }
    this.rotated.delete(tokenHash(newAccess))
    this.rotated.set(tokenHash(oldAccess), { access: newAccess, expiresAt: until })
    while (this.rotated.size > ROTATION_MAX) {
      const oldest = this.rotated.keys().next().value
      if (oldest === undefined) break
      this.rotated.delete(oldest)
    }
  }

  /**
   * Replace a superseded bearer token in an Authorization header, when known.
   * @param header - incoming Authorization header.
   * @returns resolved header.
   */
  resolveRotatedAuthorization(header: string): string {
    const match = /^Bearer\s+(\S+)$/iu.exec(header.trim())
    if (match === null) return header
    const token = match[1]
    if (token === undefined) return header
    const entry = this.rotated.get(tokenHash(token))
    if (entry === undefined || entry.expiresAt <= this.now()) return header
    return `Bearer ${entry.access}`
  }

  /**
   * Current cached access token, when a fresh token has been read or refreshed.
   * @returns access token or undefined.
   */
  peekAccessToken(): string | undefined {
    return this.cachedAccess
  }

  private cachedAccess: string | undefined

  /**
   * Resolve and cache the current access token for synchronous header preparation.
   * @param options - freshness controls.
   * @returns token.
   */
  async accessToken(options: { forceRefresh?: boolean | undefined; signal?: AbortSignal | undefined } = {}): Promise<string> {
    const token = await this.getToken(options)
    this.cachedAccess = token.access
    return token.access
  }
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function tokenFromRecord(record: CredentialRecord | undefined): AnthropicToken | undefined {
  if (record === undefined || record.kind !== 'grant') return undefined
  return parseTokenPayload(record.payload)
}

/**
 * Convert a token into the credential grant payload.
 * @param token - token material to persist.
 * @returns JSON-compatible grant payload.
 */
export function tokenToGrantPayload(token: AnthropicToken): Record<string, unknown> {
  return {
    access: token.access,
    ...token.refresh === undefined ? {} : { refresh: token.refresh },
    expires: token.expires,
  }
}

function tokenToRecord(token: AnthropicToken): CredentialRecord {
  return {
    kind: 'grant',
    payload: tokenToGrantPayload(token),
  }
}

/**
 * Proactive token refresher with exponential failure backoff.
 */
export class ProactiveRefresher {
  private running = false
  private controller: AbortController | undefined
  private loop: Promise<void> | undefined
  private attempt = 0
  private deadRefresh: string | undefined

  /**
   * @param oauth - token owner.
   * @param options - refresh callbacks and timer overrides.
   */
  constructor(
    private readonly oauth: Pick<AnthropicOAuth, 'loadToken' | 'getToken'>,
    private readonly options: {
      onRefreshed?: (token: AnthropicToken) => void
      onError?: (error: unknown) => void
      now?: () => number
    } = {},
  ) {}

  /** Whether the refresher loop is running. */
  get isRunning(): boolean {
    return this.running
  }

  /** Start the refresher loop; idempotent while running. */
  start(): void {
    if (this.running) return
    this.running = true
    this.controller = new AbortController()
    this.loop = this.run(this.controller.signal)
  }

  /** Stop the refresher loop and await its settlement. */
  async stop(): Promise<void> {
    this.running = false
    this.controller?.abort()
    const loop = this.loop
    this.loop = undefined
    this.controller = undefined
    if (loop !== undefined) await loop.catch(() => undefined)
  }

  private async run(signal: AbortSignal): Promise<void> {
    while (this.running && !signal.aborted) {
      const token = await this.oauth.loadToken()
      if (token === undefined) {
        await wait(60_000, signal)
        continue
      }
      if (token.refresh !== undefined && this.deadRefresh !== undefined && token.refresh === this.deadRefresh) {
        await wait(60_000, signal)
        continue
      }
      const delay = nextRefreshDelayMs(token, (this.options.now ?? nowMs)())
      if (delay > 0) {
        await wait(Math.min(delay, 60_000), signal)
        continue
      }
      try {
        const refreshed = await this.oauth.getToken({ forceRefresh: true, signal })
        this.attempt = 0
        this.options.onRefreshed?.(refreshed)
      } catch (error) {
        this.options.onError?.(error)
        if (error instanceof AnthropicOAuthReauthRequiredError) {
          this.deadRefresh = token.refresh
          await wait(60_000, signal)
        } else {
          const delay = nextBackoffMs(this.attempt)
          this.attempt += 1
          await wait(delay, signal)
        }
      }
    }
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    const abort = (): void => { clearTimeout(timer); resolve() }
    signal.addEventListener('abort', abort, { once: true })
  })
}
