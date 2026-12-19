/** Host model catalog loading, refresh, and connection reset for the advisor preset editor. */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { ModelCatalogController } from '../src/client/model-catalog.ts'

const CATALOG = {
  default: { provider: 'mock', model: 'strong' },
  routableProviders: ['mock'],
  groups: [
    {
      id: 'mock',
      name: 'Mock',
      models: [{ id: 'strong', name: 'Strong' }],
    },
  ],
  failures: [],
}

describe('ModelCatalogController', () => {
  it('loads provider groups, keeps them through a failed refresh, and clears them on connection reset', async () => {
    const ctx = new Context()
    const catalog = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: CATALOG })
      .mockResolvedValueOnce({ ok: false, error: { code: 'provider', message: 'failed' } })
      .mockResolvedValueOnce({ ok: true, value: CATALOG })
    new TestRemote(ctx, { models: { catalog } })
    const controller = new ModelCatalogController(ctx)
    controller.load()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toBe('ready') })
    expect(controller.store.getSnapshot()).toMatchObject({ groups: CATALOG.groups, partial: false })

    controller.load()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toBe('error') })
    expect(controller.store.getSnapshot().groups).toEqual(CATALOG.groups)

    controller.reset()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toBe('ready') })
    expect(catalog).toHaveBeenCalledTimes(3)
    controller.dispose()
    controller.load()
    expect(catalog).toHaveBeenCalledTimes(3)
  })
})
