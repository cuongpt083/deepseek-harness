/** Registration of the provider card and settings section, locale dictionaries, and teardown. */
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { apply, inject, NS } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'

/** Remote double that keeps Cordis's `ctx.remote.<namespace>` service translation. */
class ScriptedRemote extends Service {
  constructor(ctx: Context) {
    super(ctx, 'remote')
  }

  /**
   * The spec provides its namespace service directly; mounting contributes nothing.
   * @returns the disposer.
   */
  async $mount(): Promise<() => Promise<void>> {
    return async () => {}
  }

  /**
   * Return a status stream with no frames that ends when disposed.
   * @returns the stream consumed by the controller.
   */
  $stream<T>(): AsyncIterable<T> & { dispose(): Promise<void> } {
    let release: (() => void) | undefined
    const ended = new Promise<void>((resolve) => { release = resolve })
    return {
      async *[Symbol.asyncIterator]() { await ended },
      async dispose() { release?.() },
    }
  }
}

function view(ns: string, revision = 0) {
  return { ns, schema: {}, value: {}, applies: 'live', secrets: [], revision }
}

function configForm() {
  const snapshot = {
    status: 'ready' as const,
    value: { proxy: undefined, patcher: { enabled: true, port: 18793, targetBaseUrl: 'https://api.anthropic.com', claudeCodeVersion: '2.1.293', attributionTemplate: '', identityText: '', addSessionId: true, toolPolicy: 'tool_search', mcpAllow: [], nativeAllow: [], deny: [], maxTools: 0, rules: [], mcpServerNames: [] } },
    base: {},
    user: {},
    writable: true,
    revision: 0,
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    mutate: vi.fn(async () => true),
    set: vi.fn(async () => true),
    unset: vi.fn(async () => true),
  }
}

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const form = configForm()
  const describeCall = vi.fn(() => Promise.resolve({ ok: true, value: { writable: true, hasDocument: true, namespaces: [view('llm-anthropic-oauth')] } }))
  const describe = { ensure: vi.fn(async () => {}), getSnapshot: () => ({ status: 'ready', error: null, view: { writable: true, hasDocument: true, namespaces: [view('llm-anthropic-oauth')] } }), subscribe: () => () => {}, acceptView: vi.fn() }
  ctx.provide('configForms', { get: () => form, describe: () => describe, describeCall })
  const status = {
    signedIn: false,
    state: 'signed-out' as const,
    patcher: { enabled: true, running: false, port: 18793, targetBaseUrl: 'https://api.anthropic.com', toolPolicy: 'tool_search', maxTools: 0, ruleCount: 44 },
    models: [],
  }
  // The real Client Remote mounts `remote.<namespace>` from a gateway fiber, not
  // the plugin's own ancestry; an ancestor-provided face would hide a missing inject.
  let remote: ScriptedRemote | undefined
  const provider = ctx.plugin({
    name: 'remote-provider',
    apply(scope) {
      remote = new ScriptedRemote(scope)
      scope.provide('remote.anthropicOAuth', {
        watch: (signal: AbortSignal) => (async function* () {
          yield status
          await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
        })(),
        startSignIn: vi.fn(async () => status),
        submitSignInCode: vi.fn(async () => status),
        cancelSignIn: vi.fn(async () => status),
        signOut: vi.fn(async () => status),
        refreshModels: vi.fn(async () => status),
      })
    },
  })
  await provider.await()
  if (remote === undefined) throw new Error('test: remote provider did not start')
  return { ctx, slots: ctx.get('slots') as SlotRegistry, locale, describe, remote, form }
}

function declareRoot(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: {
      'settings.section': { kind: 'list', scope: 'root' },
      'settings.models.provider-card': { kind: 'keyed', scope: 'root' },
    },
  } as never, () => null)
}

describe('ui-settings-anthropic-oauth apply', () => {
  it('keeps the host Loader entry inert and declares its services', () => {
    expect(hostApply).not.toThrow()
    expect(inject).toEqual(['slots', 'locale', 'remote', 'configForms'])
  })

  it('registers the settings section and provider card with localized copy, and disposes both', async () => {
    const { ctx, slots, locale, describe, remote } = await bench()
    declareRoot(slots)
    const unmount = vi.fn(async () => {})
    const mount = vi.spyOn(remote, '$mount').mockResolvedValue(unmount)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    await vi.waitFor(() => {
      expect(slots.entries('settings.section')).toHaveLength(1)
      expect(slots.entries('settings.models.provider-card')).toHaveLength(1)
    })
    expect(describe.ensure).toHaveBeenCalled()
    expect(mount).toHaveBeenCalledOnce()
    const section = slots.entries('settings.section')[0]!
    expect(section.options).toMatchObject({ id: 'anthropic-oauth', order: 15 })
    expect(section.locale).toBe(NS)
    expect(resolveSlotLabel(section.options.label)).toBe('Anthropic OAuth')
    locale.setLocale('en')
    expect(resolveSlotLabel(section.options.label)).toBe('Anthropic OAuth')
    const card = slots.entries('settings.models.provider-card')[0]!
    expect(card.options.key).toBe('llm-anthropic-oauth')
    expect(card.locale).toBe(NS)
    await fiber.dispose()
    expect(unmount).toHaveBeenCalledOnce()
    expect(slots.entries('settings.section')).toHaveLength(0)
    expect(slots.entries('settings.models.provider-card')).toHaveLength(0)
  })
})
