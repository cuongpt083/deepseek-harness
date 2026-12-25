/** Anthropic OAuth model catalog parsing, caching, stale fallback, and auth rejection. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnthropicOAuthCatalog, fallbackModels, parseAnthropicOAuthModels, type AnthropicOAuthModel } from '../src/catalog.ts'
import { AnthropicOAuthError } from '../src/oauth.ts'

const token = { access: 'a', refresh: 'r', expires: 9_999_999_999_999 }
const oauth = { getToken: vi.fn(async () => token) }
afterEach(() => vi.unstubAllGlobals())

const remoteModels: AnthropicOAuthModel[] = [
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', description: 'remote', contextWindow: 200_000 },
  { id: 'claude-opus-4-5', label: 'Claude Opus 4.5', description: 'remote', contextWindow: 200_000 },
]

describe('parseAnthropicOAuthModels', () => {
  it('accepts object and array payloads, normalizes ids, and fills fallback metadata', () => {
    const models = parseAnthropicOAuthModels({
      data: [
        { id: 'anthropic/claude-sonnet-4-6' },
        { name: 'claude-opus-4-5', display_name: 'Custom Opus', context_window: 123 },
        { id: 'custom-model', description: 'custom', context_window: 42_000 },
        { id: 'custom-model' },
        { id: '' },
        null,
      ],
    })
    expect(models.map(({ maxOutputTokens: _max, capabilities: _caps, contextWindowSource: _source, ...model }) => model)).toEqual([
      { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', description: 'Balanced Anthropic model via subscription OAuth.', contextWindow: 200_000 },
      { id: 'claude-opus-4-5', label: 'Custom Opus', description: 'Frontier Anthropic model via subscription OAuth.', contextWindow: 123 },
      { id: 'custom-model', label: 'custom-model', description: 'custom', contextWindow: 42_000 },
    ])
    expect(parseAnthropicOAuthModels([{ model: 'x' }])).toMatchObject([{ id: 'x', label: 'x', description: '', contextWindow: 200_000, maxOutputTokens: null, capabilities: null }])
    expect(parseAnthropicOAuthModels({ data: 'nope' })).toEqual([])
    expect(parseAnthropicOAuthModels(undefined)).toEqual([])
  })

  it('parses documented limits and nullable capability flags', () => {
    const [model] = parseAnthropicOAuthModels({ data: [{
      id: 'x',
      max_input_tokens: 50000,
      context_window: 100,
      max_tokens: 4096,
      capabilities: {
        thinking: { types: { between_tools: { supported: false } } },
        effort: { low: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: null },
        image_input: { supported: false },
      },
    }] })
    expect(model).toMatchObject({
      contextWindow: 50000,
      maxOutputTokens: 4096,
      capabilities: {
        thinking: { between_tools: false, adaptive: null },
        effort: { low: true, high: true, xhigh: true, max: null },
        imageInput: false,
        pdfInput: null,
      },
    })
  })
})

describe('AnthropicOAuthCatalog', () => {
  it('collects every page and rejects a repeated cursor', async () => {
    const fetch = vi.fn(async (input: URL) => {
      if (!input.searchParams.has('after_id')) return Response.json({ data: [{ id: 'one' }], has_more: true, last_id: 'one' })
      return Response.json({ data: [{ id: 'two' }], has_more: false, last_id: 'two' })
    })
    vi.stubGlobal('fetch', fetch)
    const catalog = new AnthropicOAuthCatalog(oauth)
    expect((await catalog.get('one', undefined)).models.map(model => model.id)).toEqual(['one', 'two'])
    expect(fetch.mock.calls[1]?.[0].searchParams.get('after_id')).toBe('one')
    fetch.mockImplementation(async () => Response.json({ data: [{ id: 'one' }], has_more: true, last_id: 'one' }))
    expect((await catalog.get('other', undefined)).source).toBe('fallback')
  })
  it('serves remote models, then fresh cache, then stale cache, then fallback', async () => {
    let now = 1_000_000
    const fetchModels = vi.fn(async () => remoteModels)
    const catalog = new AnthropicOAuthCatalog(oauth, {
      now: () => now,
      freshTtlMs: 100,
      staleTtlMs: 1_000,
      failureTtlMs: 50,
      fetchModels,
    })
    const first = await catalog.get('key', undefined)
    expect(first).toMatchObject({ source: 'remote', models: remoteModels })
    expect(await catalog.get('key', undefined)).toMatchObject({ source: 'cache' })
    expect(fetchModels).toHaveBeenCalledTimes(1)
    now += 150
    fetchModels.mockRejectedValueOnce(new AnthropicOAuthError('down', 'CATALOG_UNAVAILABLE'))
    const stale = await catalog.get('key', undefined)
    expect(stale.source).toBe('stale')
    expect(stale.models).toEqual(remoteModels)
    expect(stale.errorKind).toBe('unavailable')
    expect(fetchModels).toHaveBeenCalledTimes(2)
    // Failure backoff serves the stale snapshot without retrying immediately.
    expect((await catalog.get('key', undefined)).source).toBe('stale')
    expect(fetchModels).toHaveBeenCalledTimes(2)
    now += 200
    fetchModels.mockRejectedValueOnce(new AnthropicOAuthError('still down', 'CATALOG_UNAVAILABLE'))
    const staleAgain = await catalog.get('key', undefined)
    expect(staleAgain.source).toBe('stale')
    now += 1_000
    fetchModels.mockRejectedValueOnce(new AnthropicOAuthError('expired', 'CATALOG_UNAVAILABLE'))
    const fallback = await catalog.get('key', undefined)
    expect(fallback.source).toBe('fallback')
    expect(fallback.models).toEqual(fallbackModels())
  })

  it('classifies auth rejection and clears failure cache on invalidate', async () => {
    let now = 1_000_000
    const fetchModels = vi.fn(async () => { throw new AnthropicOAuthError('sign in', 'CATALOG_AUTH_REQUIRED') })
    const catalog = new AnthropicOAuthCatalog(oauth, {
      now: () => now,
      failureTtlMs: 1_000,
      fetchModels,
    })
    const authFailure = await catalog.get('key', 'http://proxy')
    expect(authFailure).toMatchObject({ source: 'fallback', errorKind: 'auth_required' })
    expect((await catalog.get('key', 'http://proxy')).errorKind).toBe('auth_required')
    expect(fetchModels).toHaveBeenCalledTimes(1)
    catalog.invalidate()
    expect((await catalog.get('key', 'http://proxy')).errorKind).toBe('auth_required')
    expect(fetchModels).toHaveBeenCalledTimes(2)
    now += 2_000
    await catalog.get('key', 'http://proxy')
    expect(fetchModels).toHaveBeenCalledTimes(3)
  })

  it('deduplicates concurrent refreshes and prevents stale writes after invalidation', async () => {
    const deferred = Promise.withResolvers<AnthropicOAuthModel[]>()
    const fetchModels = vi.fn(() => deferred.promise)
    const catalog = new AnthropicOAuthCatalog(oauth, { fetchModels })
    const first = catalog.get('key', undefined)
    const second = catalog.get('key', undefined)
    expect(fetchModels).toHaveBeenCalledTimes(1)
    deferred.resolve(remoteModels)
    await expect(Promise.all([first, second])).resolves.toMatchObject([{ source: 'remote' }, { source: 'remote' }])

    const stale = Promise.withResolvers<AnthropicOAuthModel[]>()
    const fetchStale = vi.fn(() => stale.promise)
    const other = new AnthropicOAuthCatalog(oauth, { fetchModels: fetchStale })
    const pending = other.get('key', undefined)
    other.invalidate()
    stale.resolve(remoteModels)
    const settled = await pending
    expect(settled.source).toBe('fallback')
  })
})
