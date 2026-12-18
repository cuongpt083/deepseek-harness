/**
 * Interactive Anthropic OAuth authorization-code login flow with PKCE and a
 * loopback callback listener, plus manual code/redirect-URL completion.
 * @module @deepseek-ai/dsh-llm-anthropic-oauth/login
 */

import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import {
  ANTHROPIC_OAUTH_AUTHORIZE_URL,
  ANTHROPIC_OAUTH_CLIENT_ID,
  ANTHROPIC_OAUTH_SCOPES,
  AnthropicOAuthError,
  exchangeCodeForTokens,
  generatePkce,
  type AnthropicToken,
} from './oauth.ts'

const DEFAULT_LOGIN_TIMEOUT_MS = 300_000

/** Build the authorization URL. */
function buildAuthorizeUrl(redirectUri: string, challenge: string, state: string): string {
  const params = new URLSearchParams({
    code: 'true',
    response_type: 'code',
    client_id: ANTHROPIC_OAUTH_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: ANTHROPIC_OAUTH_SCOPES.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  return `${ANTHROPIC_OAUTH_AUTHORIZE_URL}?${params.toString()}`
}

function parseAuthorizationResponse(value: string, expectedState: string): string {
  const raw = value.trim()
  if (raw.length === 0) throw new AnthropicOAuthError('No authorization code was provided.')
  if (raw.includes('code=')) {
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch (_invalidCallbackUrl) {
      const query = raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : raw
      const params = new URLSearchParams(query)
      return extractCode(params, expectedState)
    }
    return extractCode(parsed.searchParams, expectedState)
  }
  if (raw.includes('#')) {
    const [code, state] = raw.split('#', 2)
    if (expectedState.length > 0 && state !== expectedState) {
      throw new AnthropicOAuthError('OAuth state mismatch. Start the sign-in again.')
    }
    if (code === undefined || code.length === 0) throw new AnthropicOAuthError('No authorization code was provided.')
    return code
  }
  return raw
}

function extractCode(params: URLSearchParams, expectedState: string): string {
  const receivedState = params.get('state') ?? ''
  if (expectedState.length > 0 && receivedState !== expectedState) {
    throw new AnthropicOAuthError('OAuth state mismatch. Start the sign-in again.')
  }
  const code = params.get('code') ?? ''
  if (code.length === 0) throw new AnthropicOAuthError('No authorization code found in the callback URL.')
  return code
}

interface CallbackResult {
  readonly code: string
  readonly state: string
}

/** Pending Anthropic OAuth login completing via loopback callback or pasted code. */
export class AnthropicOAuthLoginFlow {
  private readonly result: Promise<CallbackResult>
  private resolveResult: ((value: CallbackResult) => void) | undefined
  private readonly server: Server
  private readonly timeoutTimer: ReturnType<typeof setTimeout>
  private token: AnthropicToken | undefined
  private callbackValue: CallbackResult | undefined
  private error: Error | undefined
  private closed = false
  private readonly expiresAt: number

  /**
   * @param options - authorization URL, redirect, PKCE material, server, and save callback.
   */
  constructor(private readonly options: {
    readonly authorizationUrl: string
    readonly redirectUri: string
    readonly verifier: string
    readonly state: string
    readonly server: Server
    readonly timeoutMs: number
    readonly exchange: typeof exchangeCodeForTokens
    readonly save: (token: AnthropicToken) => Promise<void>
    readonly verify: () => Promise<AnthropicToken | undefined>
    readonly proxy?: string | undefined
    readonly now?: (() => number) | undefined
  }) {
    this.server = options.server
    this.expiresAt = Date.now() + options.timeoutMs
    this.result = new Promise<CallbackResult>((resolve) => {
      this.resolveResult = resolve
    })
    this.result.catch(() => undefined)
    this.server.on('request', (request, response) => {
      if (request.method !== 'GET' || request.url === undefined) {
        response.writeHead(404).end()
        return
      }
      let url: URL
      try {
        url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`)
      } catch (_invalidRequestUrl) {
        response.writeHead(400).end()
        return
      }
      if (url.pathname !== '/callback') {
        response.writeHead(404).end()
        return
      }
      const receivedState = url.searchParams.get('state') ?? ''
      const code = url.searchParams.get('code') ?? ''
      if (receivedState !== options.state || code.length === 0) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('Invalid OAuth callback.')
        return
      }
      const result = { code, state: receivedState }
      this.callbackValue = result
      this.resolveResult?.(result)
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end('<h2>Anthropic sign-in complete.</h2>You can close this tab.')
    })
    this.timeoutTimer = setTimeout(() => { this.expire() }, options.timeoutMs)
    this.timeoutTimer.unref()
  }

  /** Authorization URL to open in a browser. */
  get authorizationUrl(): string {
    return this.options.authorizationUrl
  }

  /** Loopback redirect URI registered with Anthropic. */
  get redirectUri(): string {
    return this.options.redirectUri
  }

  /** Whether the pending flow has expired. */
  get expired(): boolean {
    return Date.now() >= this.expiresAt
  }

  /** Remaining seconds before expiry. */
  get remainingSeconds(): number {
    return Math.max(0, Math.floor((this.expiresAt - Date.now()) / 1000))
  }

  /**
   * Complete the flow from a pasted authorization response, or return undefined while the callback is pending.
   * @param authorizationResponse - optional pasted code or callback URL.
   * @returns token once completed.
   */
  async complete(authorizationResponse?: string): Promise<AnthropicToken | undefined> {
    if (this.token !== undefined) return this.token
    this.throwIfFinished()
    if (authorizationResponse !== undefined) {
      const code = parseAuthorizationResponse(authorizationResponse, this.options.state)
      return this.finish({ code, state: this.options.state })
    }
    const pending = this.callbackValue
    if (pending === undefined) return undefined
    return this.finish(pending)
  }

  /**
   * Wait for the loopback callback and complete the flow.
   * @param timeoutMs - wait deadline.
   * @returns token.
   */
  async wait(timeoutMs: number): Promise<AnthropicToken> {
    if (this.token !== undefined) return this.token
    this.throwIfFinished()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        this.result,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new AnthropicOAuthError('Timed out waiting for Anthropic sign-in.'))
          }, timeoutMs)
        }),
      ])
      return await this.finish(result)
    } catch (error) {
      if (this.error !== undefined) throw this.error
      throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /** Stop the callback listener for an abandoned flow. */
  cancel(): void {
    if (this.token === undefined && this.error === undefined) {
      this.error = new AnthropicOAuthError('Anthropic sign-in was cancelled.')
    }
    this.close()
  }

  private async finish(callback: CallbackResult): Promise<AnthropicToken> {
    if (this.token !== undefined) return this.token
    this.throwIfFinished()
    this.close()
    try {
      if (callback.state.length > 0 && callback.state !== this.options.state) {
        throw new AnthropicOAuthError('OAuth state mismatch. Start the sign-in again.')
      }
      const token = await this.options.exchange(
        callback.code,
        this.options.verifier,
        this.options.redirectUri,
        this.options.state,
        { proxy: this.options.proxy, now: this.options.now },
      )
      await this.options.save(token)
      const verified = await this.options.verify()
      if (verified === undefined || verified.expires !== token.expires) {
        throw new AnthropicOAuthError('Anthropic credentials could not be verified after writing.')
      }
      this.token = token
      return token
    } catch (error) {
      const normalized = error instanceof Error ? error : new AnthropicOAuthError(String(error))
      this.error = normalized
      throw normalized
    }
  }

  private throwIfFinished(): void {
    if (this.token !== undefined) return
    if (this.error !== undefined) throw this.error
  }

  private expire(): void {
    if (this.token !== undefined || this.error !== undefined) return
    this.error = new AnthropicOAuthError('Anthropic sign-in expired. Start again.')
    this.close()
  }

  private close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timeoutTimer)
    this.server.close()
    this.server.closeAllConnections()
  }
}

/**
 * Start a loopback OAuth login flow.
 * @param options - proxy, timeout, browser opener, exchange/save overrides.
 * @returns pending flow.
 */
export async function startAnthropicOAuthLogin(options: {
  readonly proxy?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly openBrowser?: boolean | undefined
  readonly browserOpener?: ((url: string) => boolean | void) | undefined
  readonly exchange?: typeof exchangeCodeForTokens | undefined
  readonly save: (token: AnthropicToken) => Promise<void>
  readonly verify: () => Promise<AnthropicToken | undefined>
  readonly now?: (() => number) | undefined
}): Promise<AnthropicOAuthLoginFlow> {
  const verifierResult = generatePkce()
  const verifier = verifierResult[0]
  const challenge = verifierResult[1]
  const state = randomBytes(32).toString('base64url')
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  const redirectUri = `http://localhost:${String(port)}/callback`
  const authorizationUrl = buildAuthorizeUrl(redirectUri, challenge, state)
  const flow = new AnthropicOAuthLoginFlow({
    authorizationUrl,
    redirectUri,
    verifier,
    state,
    server,
    timeoutMs: options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS,
    exchange: options.exchange ?? exchangeCodeForTokens,
    save: options.save,
    verify: options.verify,
    proxy: options.proxy,
    now: options.now,
  })
  if (options.openBrowser === true && options.browserOpener !== undefined) {
    try {
      options.browserOpener(authorizationUrl)
    } catch (_browserOpenFailed) {
      // The caller can still open or paste the authorization URL manually.
    }
  }
  return flow
}
