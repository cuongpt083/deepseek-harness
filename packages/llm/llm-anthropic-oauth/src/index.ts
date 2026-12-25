/**
 * Anthropic subscription OAuth provider: OAuth sign-in and refresh, optional
 * local patcher proxy, `/v1/models` discovery with curated fallback, and a
 * Remote settings surface.
 * @module @deepseek-ai/dsh-llm-anthropic-oauth
 */

import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiAdapterOptions } from '@deepseek-ai/dsh-llm-pi-ai'
import { resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai/config'
import type { AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import type {} from '@deepseek-ai/dsh-authorization'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-fs'
import {
  AnthropicPatcherProxy,
  DEFAULT_TARGET_URL,
  type PatcherConfig,
} from '@deepseek-ai/dsh-llm-patcher'
import { Config, resolvePatcherConfig } from './config.ts'
import {
  ANTHROPIC_OAUTH_KEY,
  AnthropicOAuth,
  AnthropicOAuthError,
  AnthropicOAuthReauthRequiredError,
  ProactiveRefresher,
  exchangeCodeForTokens,
  tokenToGrantPayload,
} from './oauth.ts'
import { startAnthropicOAuthLogin } from './login.ts'
import { AnthropicOAuthCatalog, fallbackModels, type AnthropicOAuthModel } from './catalog.ts'
import { prepareClaudePayload } from './claude-models.ts'
import type {
  AnthropicOAuthModelView,
  AnthropicOAuthPatcherView,
  AnthropicOAuthPromptView,
  AnthropicOAuthSignInView,
  AnthropicOAuthStatusView,
} from './types.ts'

export type * from './types.ts'
export type { AnthropicOAuthStatus, AnthropicOAuthStatusListener, AnthropicToken } from './oauth.ts'
export type { AnthropicOAuthCatalogSnapshot, AnthropicOAuthModel, CatalogErrorKind, CatalogSource } from './catalog.ts'

const PROVIDER = 'anthropic-oauth'
const DISPLAY_NAME = 'Anthropic (OAuth)'
const DEFAULT_SETTINGS_NS = 'llm-anthropic-oauth'
const MODEL_MAX_TOKENS = 8192

function effectiveMaxOutput(model: AnthropicOAuthModel): number {
  return Math.min(MODEL_MAX_TOKENS, model.maxOutputTokens ?? MODEL_MAX_TOKENS)
}

function signalAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

function oauthState(token: unknown, reauthRequired: boolean): AnthropicOAuthStatusView['state'] {
  if (token === undefined) return 'signed-out'
  return reauthRequired ? 'reauth-required' : 'signed-in'
}

interface SignInAttempt {
  readonly id: string
  readonly controller: AbortController
  done: Promise<void>
  view: AnthropicOAuthSignInView
  pendingPrompt: {
    resolve: (value: string) => void
    reject: (reason: unknown) => void
    readonly view: AnthropicOAuthPromptView
  } | undefined
}

function modelView(model: AnthropicOAuthModel): AnthropicOAuthModelView {
  return {
    id: model.id,
    label: model.label,
    description: model.description,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens ?? null,
    defaultMaxOutputTokens: effectiveMaxOutput(model),
    contextWindowSource: model.contextWindowSource ?? 'fallback',
    capabilities: model.capabilities ?? null,
  }
}

function errorText(error: unknown): string {
  if (error instanceof AnthropicOAuthError) return error.message
  return error instanceof Error ? error.message : String(error)
}

function modelProfileModels(models: readonly AnthropicOAuthModel[]): Array<{
  id: string
  name: string
  contextWindow: number
  maxTokens: number
  input: Array<'text' | 'image'>
  reasoningEfforts: Record<string, string | null> | false
  compat?: { readonly forceAdaptiveThinking: true }
}> {
  return models.map((model) => {
    const capabilities = model.capabilities
    const efforts: Record<string, string | null> = { off: null }
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      if (capabilities?.effort[effort] !== false) efforts[effort] = effort
    }
    return {
      id: model.id,
      name: model.label,
      contextWindow: model.contextWindow,
      maxTokens: effectiveMaxOutput(model),
      input: capabilities?.imageInput === false ? ['text'] : ['text', 'image'],
      reasoningEfforts: Object.keys(efforts).some(effort => effort !== 'off') ? efforts : false,
      ...(capabilities?.thinking.adaptive === true && capabilities.thinking.enabled === false
        ? { compat: { forceAdaptiveThinking: true as const } }
        : {}),
    }
  })
}

/**
 * Pi-ai adapter that refreshes the OAuth model catalog before resolving a model
 * that the in-memory catalog does not know yet. Saved configuration can name a
 * remote-catalog model that is absent from the curated startup fallback.
 */
class AnthropicOAuthPiAiAdapter extends PiAiAdapter {
  /**
   * @param options - pi-ai adapter configuration.
   * @param ensureModel - loads the remote catalog when the requested model is not known yet.
   */
  constructor(
    options: PiAiAdapterOptions,
    private readonly ensureModel: (provider: string, model: string, signal?: AbortSignal) => Promise<void>,
  ) {
    super(options)
  }

  override async prepareCall(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<PreparedAdapterCall> {
    await this.ensureModel(provider, model, signal)
    return await super.prepareCall(provider, model, signal)
  }

  override async resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    await this.ensureModel(provider, model, signal)
    return await super.resolveModel(provider, model, signal)
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    await this.ensureModel(options.provider, options.model, options.signal)
    yield* super.stream(options)
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Anthropic OAuth provider service and settings controller. */
    anthropicOAuth: AnthropicOAuthProvider
  }
}

/** Anthropic OAuth provider service and settings controller. */
export default class AnthropicOAuthProvider extends TypertRemoteService {
  static Config = Config
  static inject = ['llm', 'credentials', 'authorization']

  private readonly settingsNs: string
  private readonly oauth: AnthropicOAuth
  private readonly catalog: AnthropicOAuthCatalog
  private models: AnthropicOAuthModel[] = [...fallbackModels()]
  private modelSource: 'remote' | 'cache' | 'stale' | 'fallback' = 'fallback'
  private readonly adapter: PiAiAdapter
  private patcher: AnthropicPatcherProxy | undefined
  private profilesCache: ReturnType<typeof resolveProfiles> | undefined
  private profilesFingerprint = ''
  private signIn: SignInAttempt | undefined
  private readonly watchers = new Set<() => void>()
  private readonly lifetime = new AbortController()
  private readonly refresher: ProactiveRefresher
  private stopped = false
  private reauthRequired = false
  private credentialKey: string | undefined

  /**
   * @param ctx - owning Host context.
   * @param config - live provider and patcher configuration.
   */
  constructor(ctx: Context, public config: Config) {
    super(ctx, 'anthropicOAuth', { namespace: 'anthropicOAuth' })
    this.settingsNs = ctx.fiber.entry?.options.id ?? DEFAULT_SETTINGS_NS
    resolvePatcherConfig(config)
    this.oauth = new AnthropicOAuth(ctx.credentials, {
      proxy: () => this.config.proxy.get(),
    })
    this.catalog = new AnthropicOAuthCatalog(this.oauth)
    this.oauth.invalidateCatalog = () => {
      this.catalog.invalidate()
    }
    this.refresher = new ProactiveRefresher(this.oauth, {
      onRefreshed: () => { this.reauthRequired = false; this.changed() },
      onError: (error) => {
        if (error instanceof AnthropicOAuthReauthRequiredError) { this.reauthRequired = true; this.changed() }
      },
    })
    const auth: NonNullable<PiAiAdapterOptions['auth']> = {
      credentials: {
        read: () => Promise.resolve(undefined),
        list: () => Promise.resolve([]),
        modify: () => Promise.reject(new AnthropicOAuthError('The Anthropic OAuth credential is owned by its own service, not the pi-ai credential store.')),
        delete: () => Promise.resolve(undefined),
      },
      authContext: {
        env: () => Promise.resolve(undefined),
        fileExists: () => Promise.resolve(false),
      },
    }
    this.adapter = new AnthropicOAuthPiAiAdapter({
      profiles: () => this.profiles(),
      resolveApiKey: () => this.resolveApiKey(),
      auth,
      prepareHeaders: (_request, headers) => this.prepareHeaders(headers),
      preparePayload: (request, payload) => prepareClaudePayload(
        request,
        payload,
        this.models.find(model => model.id === request.model)?.capabilities,
      ),
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
        attachments, hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref,
      ),
    }, (provider, model, signal) => this.ensureModelKnown(provider, model, signal))
    ctx.llm.registerAdapter([PROVIDER], this.adapter)
    ctx.llm.registerConfigurableProviders([{
      provider: PROVIDER,
      displayName: DISPLAY_NAME,
      settingsNs: this.settingsNs,
      settingsPath: [],
      defaultBaseURL: DEFAULT_TARGET_URL,
      nativeAuth: { env: [], oauth: true },
    }])
    ctx.llm.registerModelDiscovery(this.settingsNs, async (request, signal) => {
      if (request.provider !== undefined && request.provider !== PROVIDER) return []
      const snapshot = await this.readCatalog(signal)
      this.applyCatalog(snapshot.models, snapshot.source)
      return snapshot.models.map(model => ({
        id: model.id,
        name: model.label,
        contextWindow: model.contextWindow,
        maxTokens: effectiveMaxOutput(model),
        inputModalities: model.capabilities?.imageInput === false ? ['text'] : ['text', 'image'],
      }))
    })
    ctx.authorization.registerFlow({
      key: ANTHROPIC_OAUTH_KEY,
      label: 'Anthropic (Claude Pro/Max)',
      methods: [{ id: 'oauth', label: 'Anthropic (Claude Pro/Max)' }],
      run: session => this.runAuthorization(session),
    })
    ctx.on('internal/config', (fiber, next) => {
      const candidate = next() as Config
      if (fiber === ctx.fiber) resolvePatcherConfig(candidate)
      return candidate
    }, { prepend: true })
    ctx.inject(['settings'], (child) => {
      child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
    })
    ctx.on('loader/volatile-update', () => {
      void this.reloadPatcher().catch(() => { this.changed() })
      this.changed()
    })
    ctx.effect(() => () => {
      this.stopped = true
      this.lifetime.abort()
      this.changed()
      this.cancelPendingPrompt(new AnthropicOAuthError('Anthropic OAuth provider disposed.'))
      this.signIn?.controller.abort()
      void this.refresher.stop()
      const patcher = this.patcher
      this.patcher = undefined
      return patcher === undefined ? undefined : patcher.stop()
    }, 'llm-anthropic-oauth: lifetime')
    this.refresher.start()
  }

  private changed(): void {
    for (const wake of [...this.watchers]) wake()
  }

  private async catalogKey(): Promise<{ key: string; changed: boolean }> {
    const token = await this.oauth.loadToken()
    const identity = createHash('sha256').update(token?.refresh ?? token?.access ?? '').digest('hex')
    const key = JSON.stringify([identity, this.config.proxy.get() ?? ''])
    const changed = this.credentialKey !== undefined && this.credentialKey !== key
    if (changed) {
      this.catalog.invalidate()
      this.applyCatalog(fallbackModels(), 'fallback')
      this.changed()
    }
    this.credentialKey = key
    return { key, changed }
  }

  private async readCatalog(signal?: AbortSignal): Promise<import('./catalog.ts').AnthropicOAuthCatalogSnapshot> {
    try {
      await this.oauth.getToken(signal === undefined ? {} : { signal })
    } catch (_tokenUnavailable) {
      // Catalog discovery classifies token failures and chooses stale or fallback models.
    }
    const { key } = await this.catalogKey()
    const snapshot = await this.catalog.get(key, this.config.proxy.get(), signal)
    const current = await this.catalogKey()
    if (key !== current.key) return { models: this.models, source: this.modelSource, fetchedAt: Date.now() }
    return snapshot
  }

  private applyCatalog(models: readonly AnthropicOAuthModel[], source: 'remote' | 'cache' | 'stale' | 'fallback'): boolean {
    const modelsChanged = JSON.stringify(models) !== JSON.stringify(this.models)
    const updated = modelsChanged || source !== this.modelSource
    this.models = [...models]
    this.modelSource = source
    if (modelsChanged) {
      this.profilesCache = undefined
      this.ctx.emit('llm/models-updated', PROVIDER)
    }
    return updated
  }

  /**
   * Refresh the catalog before resolving a model absent from the current list.
   * @param provider - requested provider route.
   * @param model - requested provider-owned model id.
   * @param signal - request cancellation.
   */
  private async ensureModelKnown(provider: string, model: string, signal?: AbortSignal): Promise<void> {
    if (provider !== PROVIDER) return
    const { changed } = await this.catalogKey()
    if (!changed && this.models.some(entry => entry.id === model)) return
    signal?.throwIfAborted()
    const snapshot = await this.readCatalog(signal)
    signal?.throwIfAborted()
    if (this.applyCatalog(snapshot.models, snapshot.source)) this.changed()
  }

  private profiles(): ReturnType<typeof resolveProfiles> {
    const patcher = resolvePatcherConfig(this.config)
    const fingerprint = JSON.stringify({
      enabled: patcher.enabled,
      port: patcher.port,
      targetBaseUrl: patcher.targetBaseUrl,
      toolPolicy: patcher.toolPolicy,
      maxTools: patcher.maxTools,
      models: this.models,
    })
    if (this.profilesCache !== undefined && this.profilesFingerprint === fingerprint) return this.profilesCache
    const baseURL = patcher.enabled ? `http://127.0.0.1:${String(patcher.port)}` : DEFAULT_TARGET_URL
    const resolved = resolveProfiles({
      [PROVIDER]: {
        displayName: DISPLAY_NAME,
        api: 'anthropic-messages',
        baseURL,
        models: modelProfileModels(this.models),
      },
    })
    this.profilesCache = resolved
    this.profilesFingerprint = fingerprint
    return resolved
  }

  private async resolveApiKey(): Promise<string | undefined> {
    const patcher = resolvePatcherConfig(this.config)
    try {
      await this.oauth.accessToken()
    } catch (error) {
      if (error instanceof AnthropicOAuthReauthRequiredError) {
        throw new LlmError('Anthropic is not signed in. Sign in to Anthropic (Claude Pro/Max) first.', 'MISSING_CREDENTIAL', { cause: error })
      }
      if (error instanceof AnthropicOAuthError) {
        throw new LlmError(error.message, 'TRANSPORT', { cause: error })
      }
      throw error
    }
    if (patcher.enabled) {
      await this.ensurePatcher(patcher)
      return 'oauth-via-patcher'
    }
    const token = this.oauth.peekAccessToken()
    if (token === undefined) {
      throw new LlmError('Anthropic is not signed in. Sign in to Anthropic (Claude Pro/Max) first.', 'MISSING_CREDENTIAL')
    }
    return token
  }

  private prepareHeaders(headers: Headers): Headers {
    const patcher = resolvePatcherConfig(this.config)
    if (patcher.enabled) {
      const token = this.oauth.peekAccessToken()
      if (token !== undefined) headers.set('authorization', `Bearer ${token}`)
    }
    return headers
  }

  private async ensurePatcher(config: PatcherConfig): Promise<void> {
    if (!config.enabled) return
    if (this.patcher !== undefined) {
      if (this.patcher.isRunning && this.patcher.port === config.port) {
        this.patcher.reloadConfig(config)
        return
      }
      await this.patcher.stop()
      this.patcher = undefined
    }
    const proxy = new AnthropicPatcherProxy(config, {
      resolveAuthorization: header => this.oauth.resolveRotatedAuthorization(header),
    })
    try {
      await proxy.start()
    } catch (error) {
      throw new LlmError(`Anthropic patcher proxy failed to start: ${errorText(error)}`, 'TRANSPORT', { cause: error })
    }
    this.patcher = proxy
    this.changed()
  }

  private async reloadPatcher(): Promise<void> {
    const config = resolvePatcherConfig(this.config)
    if (this.patcher === undefined) return
    if (!config.enabled) {
      const proxy = this.patcher
      this.patcher = undefined
      await proxy.stop()
      return
    }
    if (this.patcher.isRunning && this.patcher.port === config.port) {
      this.patcher.reloadConfig(config)
      return
    }
    const proxy = this.patcher
    this.patcher = undefined
    await proxy.stop()
  }

  private patcherView(): AnthropicOAuthPatcherView {
    let config: PatcherConfig
    try {
      config = resolvePatcherConfig(this.config)
    } catch (_invalidConfig) {
      return {
        enabled: false,
        running: false,
        port: 0,
        targetBaseUrl: DEFAULT_TARGET_URL,
        toolPolicy: 'passthrough',
        maxTools: 0,
        ruleCount: 0,
      }
    }
    return {
      enabled: config.enabled,
      running: this.patcher?.isRunning === true,
      port: this.patcher?.isRunning === true ? this.patcher.port : config.port,
      targetBaseUrl: config.targetBaseUrl,
      toolPolicy: config.toolPolicy,
      maxTools: config.maxTools,
      ruleCount: config.rules.length,
    }
  }

  /**
   * Read current provider status.
   * @returns client-safe status snapshot.
   */
  @Remote
  async status(): Promise<AnthropicOAuthStatusView> {
    const token = await this.oauth.loadToken()
    return {
      signedIn: token !== undefined,
      ...token === undefined ? {} : { expiresAt: token.expires },
      state: oauthState(token, this.reauthRequired),
      ...this.signIn === undefined ? {} : { signIn: this.signIn.view },
      patcher: this.patcherView(),
      models: this.models.map(modelView),
      modelSource: this.modelSource,
    }
  }

  /**
   * Subscribe to provider status changes, starting with the current snapshot.
   * @param signal - subscription lifetime.
   * @returns status snapshots.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<AnthropicOAuthStatusView> {
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    let pending = 0
    let wake: (() => void) | undefined
    const notify = (): void => { pending += 1; wake?.() }
    this.watchers.add(notify)
    const abort = (): void => { wake?.() }
    lifetime.addEventListener('abort', abort, { once: true })
    try {
      yield await this.status()
      while (!lifetime.aborted) {
        if (pending === 0) await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
        if (signalAborted(lifetime)) return
        pending = 0
        yield await this.status()
      }
    } finally {
      this.watchers.delete(notify)
      lifetime.removeEventListener('abort', abort)
    }
  }

  /**
   * Start an interactive OAuth sign-in attempt.
   * @returns status with the active attempt.
   */
  @Remote
  async startSignIn(): Promise<AnthropicOAuthStatusView> {
    if (this.signIn !== undefined && ['starting', 'waiting', 'exchanging'].includes(this.signIn.view.phase)) {
      return this.status()
    }
    if (this.stopped) throw new AnthropicOAuthError('Anthropic OAuth provider is disposed.', 'PROVIDER_DISPOSED')
    const id = randomUUID()
    const attempt: SignInAttempt = {
      id,
      controller: new AbortController(),
      done: Promise.resolve(),
      view: { id, phase: 'starting' },
      pendingPrompt: undefined,
    }
    attempt.done = this.ctx.authorization.begin({
      key: ANTHROPIC_OAUTH_KEY,
      signal: attempt.controller.signal,
      interaction: {
        notify: (notice) => {
          const view: AnthropicOAuthSignInView = {
            ...attempt.view,
            ...notice.url === undefined ? {} : { url: notice.url },
            message: notice.message,
          }
          attempt.view = view
          if (this.signIn === attempt) this.changed()
        },
        prompt: prompt => this.promptAttempt(attempt, prompt),
      },
    }).then((outcome) => {
      const { prompt: _prompt, ...view } = attempt.view
      attempt.view = {
        ...view,
        phase: outcome.status === 'authorized' ? 'succeeded' : 'cancelled',
      }
      if (outcome.status === 'authorized') {
        this.reauthRequired = false
        this.catalog.invalidate()
        this.applyCatalog(fallbackModels(), 'fallback')
        void this.refreshModels().catch(() => undefined)
      }
    }, (error: unknown) => {
      const { prompt: _prompt, ...view } = attempt.view
      attempt.view = {
        ...view,
        phase: 'failed',
        error: errorText(error),
      }
    }).finally(() => {
      this.changed()
    })
    this.signIn = attempt
    this.changed()
    return this.status()
  }

  private promptAttempt(
    attempt: SignInAttempt,
    prompt: { kind: 'text' | 'secret' | 'select'; message: string; placeholder?: string; signal?: AbortSignal },
  ): Promise<string> {
    if (prompt.kind === 'select') {
      return Promise.reject(new AnthropicOAuthError('Anthropic sign-in does not accept a selection prompt.'))
    }
    const view: AnthropicOAuthPromptView = {
      kind: prompt.kind,
      message: prompt.message,
      ...prompt.placeholder === undefined ? {} : { placeholder: prompt.placeholder },
    }
    attempt.view = { ...attempt.view, phase: 'waiting', prompt: view }
    if (this.signIn === attempt) this.changed()
    return new Promise<string>((resolve, reject) => {
      const entry = { resolve, reject, view }
      attempt.pendingPrompt = entry
      const abort = (): void => {
        if (attempt.pendingPrompt !== entry) return
        attempt.pendingPrompt = undefined
        reject(new AnthropicOAuthError('Anthropic sign-in prompt withdrawn.'))
      }
      if (prompt.signal?.aborted === true) {
        abort()
        return
      }
      prompt.signal?.addEventListener('abort', abort, { once: true })
    })
  }

  private cancelPendingPrompt(error: Error): void {
    const attempt = this.signIn
    const pending = attempt?.pendingPrompt
    if (attempt === undefined || pending === undefined) return
    attempt.pendingPrompt = undefined
    pending.reject(error)
  }

  /**
   * Submit a pasted authorization code or callback URL for the active sign-in attempt.
   * @param input - pasted code or URL.
   * @returns status after submission.
   */
  @Remote
  async submitSignInCode(input: string): Promise<AnthropicOAuthStatusView> {
    const attempt = this.signIn
    const pending = attempt?.pendingPrompt
    if (attempt === undefined || pending === undefined) {
      throw new AnthropicOAuthError('Anthropic sign-in is not waiting for a code.', 'NO_PENDING_PROMPT')
    }
    attempt.pendingPrompt = undefined
    const { prompt: _prompt, ...view } = attempt.view
    attempt.view = { ...view, phase: 'exchanging' }
    pending.resolve(input)
    this.changed()
    return this.status()
  }

  /**
   * Cancel the active sign-in attempt.
   * @returns status after cancellation.
   */
  @Remote
  async cancelSignIn(): Promise<AnthropicOAuthStatusView> {
    const attempt = this.signIn
    if (attempt === undefined) return this.status()
    attempt.controller.abort()
    this.ctx.authorization.cancel(ANTHROPIC_OAUTH_KEY)
    this.cancelPendingPrompt(new AnthropicOAuthError('Anthropic sign-in cancelled.'))
    await attempt.done
    if (attempt.view.phase !== 'succeeded') {
      const { prompt: _prompt, ...view } = attempt.view
      attempt.view = { ...view, phase: 'cancelled' }
    }
    this.changed()
    return this.status()
  }

  /**
   * Sign out by removing the stored OAuth grant.
   * @returns status after sign-out.
   */
  @Remote
  async signOut(): Promise<AnthropicOAuthStatusView> {
    await this.cancelSignIn()
    await this.oauth.logout()
    this.catalog.invalidate()
    this.applyCatalog(fallbackModels(), 'fallback')
    this.credentialKey = undefined
    this.signIn = undefined
    this.reauthRequired = false
    this.changed()
    return this.status()
  }

  /**
   * Refresh the online model catalog and publish changed models.
   * @returns status with refreshed models.
   */
  @Remote
  async refreshModels(): Promise<AnthropicOAuthStatusView> {
    const snapshot = await this.readCatalog()
    this.applyCatalog(snapshot.models, snapshot.source)
    this.changed()
    return this.status()
  }

  private async runAuthorization(session: AuthorizationSession): Promise<void> {
    const flow = await startAnthropicOAuthLogin({
      proxy: this.config.proxy.get(),
      timeoutMs: 300_000,
      exchange: exchangeCodeForTokens,
      save: token => session.commit({ kind: 'grant', payload: tokenToGrantPayload(token) }),
      verify: () => this.oauth.loadToken(),
    })
    session.notify({
      message: 'Complete login in your browser, or paste the authorization code / redirect URL here.',
      url: flow.authorizationUrl,
    })
    const promptController = new AbortController()
    const promptPromise = session.prompt({
      kind: 'text',
      message: 'Complete login in your browser, or paste the authorization code / redirect URL here:',
      placeholder: flow.redirectUri,
      signal: promptController.signal,
    }).then(input => flow.complete(input))
    const callbackPromise = flow.wait(300_000)
    try {
      await Promise.race([callbackPromise, promptPromise])
    } catch (error) {
      flow.cancel()
      promptController.abort()
      throw error
    } finally {
      promptController.abort()
      flow.cancel()
      void callbackPromise.catch(() => undefined)
      void promptPromise.catch(() => undefined)
    }
  }
}
