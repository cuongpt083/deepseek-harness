/** What the browser half registers, when, and that it all leaves with the fiber. */

import type {} from '@deepseek-ai/dsh-cache-keepwarm/remote'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { apply, inject, NS } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'
import type { CoworkerPageFace } from '../src/client/index.ts'

function view(ns: string, revision = 0) {
  return { ns, schema: {}, value: {}, applies: 'live', secrets: [], revision }
}

async function bench(served?: string[]) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const describeSettings = vi.fn(() => Promise.resolve(served === undefined
    ? { ok: false, error: new RemoteError('gateway/internal', 'no provider', {}) }
    : { ok: true, value: { writable: true, hasDocument: true, namespaces: served.map(ns => view(ns)) } }))
  const remote = new TestRemote(ctx, {
    settings: { describe: describeSettings },
    cacheKeepWarm: { setSessionEnabled: vi.fn(async (_id: string, enabled: boolean) => ({ ok: true, value: { enabled } })) },
    models: {
      catalog: vi.fn(() => Promise.resolve({
        ok: true,
        value: { default: { provider: 'mock', model: 'mock' }, routableProviders: [], groups: [], failures: [] },
      })),
    },
  })
  const unmount = vi.fn(async () => {})
  vi.spyOn(remote, '$mount').mockResolvedValue(unmount)
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  return { ctx, slots: ctx.get('slots') as SlotRegistry, describeSettings, remote, locale, unmount }
}

function declareRoot(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: {
      'settings.section': { kind: 'list', scope: 'root' },
      'conversation.input.left': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
}

describe('ui-settings-coworker apply', () => {
  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('declares the services it uses', () => {
    expect(inject).toEqual(['slots', 'locale', 'remote', 'remote.models', 'configForms', 'settingsSchema'])
  })

  it('registers one Coworker section while the Host serves any namespace, titled in the active locale', async () => {
    const { ctx, slots, locale } = await bench(['advisor', 'cache-keepwarm'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
    const entry = slots.entries('settings.section')[0]!
    expect(entry.options).toMatchObject({ id: 'coworker', order: 30 })
    expect(resolveSlotLabel(entry.options.label)).toBe('协作设置')
    expect(entry.locale).toBe(NS)
    const face = (entry.inject as () => Pick<CoworkerPageFace, 'hooks'>)()
    expect(Object.keys(face.hooks).sort()).toEqual(['advisor', 'keepwarm', 'modelCatalog', 'optimizer', 'toolWorkflow', 'wasted', 'workflow'])
    locale.setLocale('en')
    expect(resolveSlotLabel(entry.options.label)).toBe('Coworker')
  })

  it('registers the cache keep-warm composer control and exposes its injected hooks and toggle', async () => {
    const { ctx, slots } = await bench(['cache-keepwarm'])
    declareRoot(slots)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    await vi.waitFor(() => { expect(slots.entries('conversation.input.left')).toHaveLength(1) })
    const entry = slots.entries('conversation.input.left')[0]!
    expect(entry.options).toMatchObject({ id: 'cache-keepwarm', order: 10 })
    expect(entry.locale).toBe(NS)
    const face = (entry.inject as () => {
      hooks: { keepwarmEnabled: { getSnapshot(): boolean } }
      toggleKeepwarm: (id: string, enabled: boolean) => Promise<string | undefined>
    })()

    expect(face.hooks.keepwarmEnabled.getSnapshot()).toBe(false)
    await expect(face.toggleKeepwarm('s1', true)).resolves.toBeUndefined()
    expect(ctx.remote.cacheKeepWarm.setSessionEnabled).toHaveBeenCalledWith('s1', true)
    await fiber.dispose()
    expect(slots.entries('conversation.input.left')).toHaveLength(0)
  })

  it('registers nothing when no Coworker namespace is served, and collapses on teardown', async () => {
    const other = await bench(['shell'])
    declareRoot(other.slots)
    await other.ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(other.describeSettings).toHaveBeenCalled() })
    expect(other.slots.entries('settings.section')).toHaveLength(0)

    const { ctx, slots } = await bench(['context-optimizer'])
    declareRoot(slots)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
    await fiber.dispose()
    expect(slots.entries('settings.section')).toHaveLength(0)
  })
})
