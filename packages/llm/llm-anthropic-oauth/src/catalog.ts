/**
 * Anthropic OAuth model catalog with `/v1/models` discovery, curated fallback,
 * and a small fresh/stale/failure cache.
 * @module @deepseek-ai/dsh-llm-anthropic-oauth/catalog
 */

import { createRouteDispatcher } from '@deepseek-ai/dsh-http-proxy'
import {
  ANTHROPIC_OAUTH_BETA,
  ANTHROPIC_OAUTH_MODELS_URL,
  AnthropicOAuthError,
  AnthropicOAuthReauthRequiredError,
  type AnthropicOAuth,
} from './oauth.ts'

/** One model offered by the Anthropic OAuth route. */
export interface AnthropicOAuthModel {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly contextWindow: number
  readonly contextWindowSource?: 'api' | 'fallback'
  /** API limits and capabilities are null when not reported. */
  readonly maxOutputTokens?: number | null
  readonly capabilities?: ModelCapabilities | null
}

/** Supported flags reported by the Models API; null means unknown. */
export interface ModelCapabilities {
  readonly thinking: Readonly<Record<'adaptive' | 'enabled' | 'disabled' | 'between_tools', boolean | null>>
  readonly effort: Readonly<Record<'low' | 'medium' | 'high' | 'xhigh' | 'max', boolean | null>>
  readonly imageInput: boolean | null
  readonly pdfInput: boolean | null
  readonly contextManagement: boolean | null
}

/** Source of the models in one catalog snapshot. */
export type CatalogSource = 'remote' | 'cache' | 'stale' | 'fallback'
/** Why the last catalog refresh could not load remote models. */
export type CatalogErrorKind = 'auth_required' | 'unavailable'

/** One usable catalog view. */
export interface AnthropicOAuthCatalogSnapshot {
  readonly models: readonly AnthropicOAuthModel[]
  readonly source: CatalogSource
  readonly fetchedAt: number
  readonly message?: string
  readonly errorKind?: CatalogErrorKind
}

const FALLBACK_MODELS: readonly AnthropicOAuthModel[] = [
  {
    id: 'claude-sonnet-4-6',
    label: 'Claude Sonnet 4.6',
    description: 'Balanced Anthropic model via subscription OAuth.',
    contextWindow: 200_000,
  },
  {
    id: 'claude-opus-4-5',
    label: 'Claude Opus 4.5',
    description: 'Frontier Anthropic model via subscription OAuth.',
    contextWindow: 200_000,
  },
  {
    id: 'claude-haiku-4-5',
    label: 'Claude Haiku 4.5',
    description: 'Fast and affordable Anthropic model via subscription OAuth.',
    contextWindow: 200_000,
  },
]

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function supported(value: unknown): boolean | null {
  const flag = record(value)?.supported
  return typeof flag === 'boolean' ? flag : null
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function parseCapabilities(value: unknown): ModelCapabilities | null {
  const caps = record(value)
  if (caps === undefined) return null
  const thinking = record(record(caps.thinking)?.types)
  const effort = record(caps.effort)
  const thinkingSupported = supported(caps.thinking)
  const effortSupported = supported(caps.effort)
  const flag = (parent: boolean | null, value: unknown): boolean | null => parent === false ? false : supported(value)
  return {
    thinking: {
      adaptive: flag(thinkingSupported, thinking?.adaptive), enabled: flag(thinkingSupported, thinking?.enabled),
      disabled: flag(thinkingSupported, thinking?.disabled), between_tools: flag(thinkingSupported, thinking?.between_tools),
    },
    effort: {
      low: flag(effortSupported, effort?.low),
      medium: flag(effortSupported, effort?.medium),
      high: flag(effortSupported, effort?.high),
      xhigh: flag(effortSupported, effort?.xhigh),
      max: flag(effortSupported, effort?.max),
    },
    imageInput: supported(caps.image_input), pdfInput: supported(caps.pdf_input),
    contextManagement: supported(caps.context_management),
  }
}

/**
 * Curated models used when the online listing is unavailable.
 * @returns built-in fallback models.
 */
export function fallbackModels(): readonly AnthropicOAuthModel[] {
  return FALLBACK_MODELS
}

/**
 * Parse Anthropic's `/v1/models` payload.
 * @param payload - decoded response JSON.
 * @returns parsed models.
 */
export function parseAnthropicOAuthModels(payload: unknown): AnthropicOAuthModel[] {
  const rows = typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? (payload as Record<string, unknown>).data
    : payload
  if (!Array.isArray(rows)) return []
  const fallbackById = new Map(FALLBACK_MODELS.map(model => [model.id, model]))
  const models: AnthropicOAuthModel[] = []
  const seen = new Set<string>()
  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
    const row = raw as Record<string, unknown>
    if (row.lifecycle === 'retired') continue
    const rawId = [row.id, row.name, row.model].find((value): value is string => typeof value === 'string' && value.trim().length > 0)
    if (rawId === undefined) continue
    const wireId = rawId.trim().split('/').pop() ?? rawId.trim()
    if (wireId.length === 0 || seen.has(wireId)) continue
    seen.add(wireId)
    const fallback = fallbackById.get(wireId)
    const rawLabel = [row.display_name, row.label, row.name].find((value): value is string => typeof value === 'string' && value.trim().length > 0)
    const label = rawLabel === undefined || rawLabel.trim() === rawId ? (fallback?.label ?? wireId) : rawLabel.trim()
    const description = typeof row.description === 'string' && row.description.trim().length > 0
      ? row.description.trim()
      : (fallback?.description ?? '')
    const apiContext = positiveInteger(row.max_input_tokens) ?? positiveInteger(row.context_window)
    const contextWindow = apiContext ?? fallback?.contextWindow ?? 200_000
    models.push({ id: wireId, label, description, contextWindow, contextWindowSource: apiContext === undefined ? 'fallback' : 'api', maxOutputTokens: positiveInteger(row.max_tokens) ?? null, capabilities: parseCapabilities(row.capabilities) })
  }
  return models
}

function authRejected(status: number, payload: unknown): boolean {
  if (status === 401) return true
  if (status !== 400 && status !== 403) return false
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false
  const error = (payload as Record<string, unknown>).error
  const code = typeof error === 'object' && error !== null && !Array.isArray(error)
    ? (error as Record<string, unknown>).code
    : error
  return typeof code === 'string' && [
    'invalid_grant', 'invalid_token', 'token_revoked', 'refresh_token_expired',
    'refresh_token_reused', 'refresh_token_invalidated',
  ].includes(code)
}

type Dispatcher = Awaited<ReturnType<typeof createRouteDispatcher>>
type FetchInit = RequestInit & { dispatcher?: Dispatcher }

async function fetchModels(oauth: Pick<AnthropicOAuth, 'getToken'>, proxy: string | undefined, signal?: AbortSignal): Promise<AnthropicOAuthModel[]> {
  let token: string
  try {
    const resolved = await oauth.getToken(signal === undefined ? {} : { signal })
    token = resolved.access
  } catch (error) {
    if (error instanceof AnthropicOAuthReauthRequiredError) {
      throw new AnthropicOAuthError('Anthropic sign-in is required to list models.', 'CATALOG_AUTH_REQUIRED', { cause: error })
    }
    throw error
  }
  let dispatcher: Dispatcher | undefined
  try {
    if (proxy !== undefined && proxy.length > 0) {
      dispatcher = await createRouteDispatcher({
        get(name: string) {
          const lower = name.toLowerCase()
          return lower === 'http_proxy' || lower === 'https_proxy' ? { value: proxy } : undefined
        },
      })
    }
    const init: FetchInit = {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': ANTHROPIC_OAUTH_BETA,
        accept: 'application/json',
      },
      redirect: 'manual',
      signal: signal === undefined ? AbortSignal.timeout(15_000) : AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      ...dispatcher === undefined ? {} : { dispatcher },
    }
    const models: AnthropicOAuthModel[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    while (true) {
      if (cursors.size >= 100) throw new AnthropicOAuthError('Anthropic model catalog has too many pages.', 'CATALOG_UNAVAILABLE')
      const url = new URL(ANTHROPIC_OAUTH_MODELS_URL)
      url.searchParams.set('limit', '1000')
      if (cursor !== undefined) url.searchParams.set('after_id', cursor)
      const response = await fetch(url, init)
      const text = await response.text()
      let payload: unknown
      try {
        payload = JSON.parse(text)
      } catch (_invalidCatalogJson) {
        payload = undefined
      }
      if (!response.ok) {
        if (authRejected(response.status, payload)) {
          throw new AnthropicOAuthError('Anthropic model list requires a fresh sign-in.', 'CATALOG_AUTH_REQUIRED')
        }
        throw new AnthropicOAuthError(`Anthropic model list request failed (HTTP ${String(response.status)}).`, 'CATALOG_UNAVAILABLE')
      }
      const page = record(payload)
      if (page === undefined || !Array.isArray(page.data)) {
        throw new AnthropicOAuthError('Invalid Anthropic model catalog.', 'CATALOG_UNAVAILABLE')
      }
      models.push(...parseAnthropicOAuthModels(payload))
      if (page.has_more !== true) return models
      if (typeof page.last_id !== 'string' || page.last_id.length === 0 || cursors.has(page.last_id)) {
        throw new AnthropicOAuthError('Invalid Anthropic model pagination cursor.', 'CATALOG_UNAVAILABLE')
      }
      cursor = page.last_id
      cursors.add(cursor)
    }
  } finally {
    if (dispatcher !== undefined) await dispatcher.close()
  }
}

interface CacheEntry {
  readonly snapshot: AnthropicOAuthCatalogSnapshot
  readonly storedAt: number
}

interface FailureEntry {
  readonly retryAt: number
  readonly errorKind: CatalogErrorKind
}

/** Fresh/stale/failure cache for one provider's model discovery. */
export class AnthropicOAuthCatalog {
  private readonly entries = new Map<string, CacheEntry>()
  private readonly failures = new Map<string, FailureEntry>()
  private readonly inflight = new Map<string, Promise<AnthropicOAuthCatalogSnapshot>>()
  private generation = 0

  /**
   * @param oauth - token owner.
   * @param options - cache timings and clock.
   */
  constructor(
    private readonly oauth: Pick<AnthropicOAuth, 'getToken'>,
    private readonly options: {
      freshTtlMs?: number
      staleTtlMs?: number
      failureTtlMs?: number
      maxEntries?: number
      now?: () => number
      fetchModels?: (oauth: Pick<AnthropicOAuth, 'getToken'>, proxy: string | undefined, signal?: AbortSignal) => Promise<AnthropicOAuthModel[]>
    } = {},
  ) {}

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /**
   * Read a fresh or stale catalog, or fall back to the curated list.
   * @param cacheKey - identity of the stored credential and proxy.
   * @param proxy - explicit outbound proxy.
   * @param signal - optional cancellation.
   * @returns catalog snapshot.
   */
  async get(cacheKey: string, proxy: string | undefined, signal?: AbortSignal): Promise<AnthropicOAuthCatalogSnapshot> {
    const generation = this.generation
    const cached = this.cachedResult(cacheKey)
    if (cached !== undefined) return cached
    const existing = this.inflight.get(cacheKey)
    if (existing !== undefined) return existing
    const task = this.refresh(cacheKey, proxy, signal, generation).finally(() => {
      if (this.inflight.get(cacheKey) === task) this.inflight.delete(cacheKey)
    })
    this.inflight.set(cacheKey, task)
    return task
  }

  private async refresh(
    cacheKey: string,
    proxy: string | undefined,
    signal: AbortSignal | undefined,
    generation: number,
  ): Promise<AnthropicOAuthCatalogSnapshot> {
    const fetchModelsFn = this.options.fetchModels ?? fetchModels
    try {
      const models = await fetchModelsFn(this.oauth, proxy, signal)
      if (models.length === 0) throw new AnthropicOAuthError('Anthropic returned an empty model catalog.', 'CATALOG_UNAVAILABLE')
      const snapshot: AnthropicOAuthCatalogSnapshot = {
        models,
        source: 'remote',
        fetchedAt: this.now(),
      }
      if (generation !== this.generation) return this.staleOrFallback(undefined, 'unavailable')
      this.store(cacheKey, { snapshot, storedAt: this.now() })
      this.failures.delete(cacheKey)
      return snapshot
    } catch (error) {
      const errorKind: CatalogErrorKind = error instanceof AnthropicOAuthError && error.code === 'CATALOG_AUTH_REQUIRED'
        ? 'auth_required'
        : 'unavailable'
      if (generation !== this.generation) return this.staleOrFallback(undefined, errorKind)
      this.reserve(cacheKey)
      this.failures.set(cacheKey, {
        retryAt: this.now() + (this.options.failureTtlMs ?? 30_000),
        errorKind,
      })
      return this.staleOrFallback(this.entries.get(cacheKey), errorKind)
    }
  }

  private cachedResult(cacheKey: string): AnthropicOAuthCatalogSnapshot | undefined {
    const now = this.now()
    const entry = this.entries.get(cacheKey)
    if (entry !== undefined && now - entry.storedAt < (this.options.freshTtlMs ?? 5 * 60_000)) {
      return { ...entry.snapshot, source: 'cache' }
    }
    const failure = this.failures.get(cacheKey)
    if (failure !== undefined && failure.retryAt <= now) {
      this.failures.delete(cacheKey)
    } else if (failure !== undefined) {
      return this.staleOrFallback(entry, failure.errorKind)
    }
    return undefined
  }

  private staleOrFallback(entry: CacheEntry | undefined, errorKind: CatalogErrorKind): AnthropicOAuthCatalogSnapshot {
    const now = this.now()
    if (entry !== undefined && now - entry.storedAt < (this.options.staleTtlMs ?? 24 * 60 * 60_000)) {
      return {
        ...entry.snapshot,
        source: 'stale',
        message: 'Could not refresh the online model list; showing cached models.',
        errorKind,
      }
    }
    return {
      models: FALLBACK_MODELS,
      source: 'fallback',
      fetchedAt: this.now(),
      message: 'Could not load the online model list; showing built-in fallback models.',
      errorKind,
    }
  }

  private store(cacheKey: string, entry: CacheEntry): void {
    this.reserve(cacheKey)
    this.entries.set(cacheKey, entry)
  }

  private reserve(cacheKey: string): void {
    const known = new Set([...this.entries.keys(), ...this.failures.keys()])
    if (known.has(cacheKey) || known.size < (this.options.maxEntries ?? 8)) return
    const oldest = [...known].sort((left, right) => {
      const leftTime = this.entries.get(left)?.storedAt ?? (this.failures.get(left)?.retryAt ?? 0)
      const rightTime = this.entries.get(right)?.storedAt ?? (this.failures.get(right)?.retryAt ?? 0)
      return leftTime - rightTime
    })[0]
    if (oldest !== undefined) {
      this.entries.delete(oldest)
      this.failures.delete(oldest)
    }
  }

  /** Drop all cached work and prevent in-flight refreshes from storing. */
  invalidate(): void {
    this.generation += 1
    this.entries.clear()
    this.failures.clear()
    this.inflight.clear()
  }
}
