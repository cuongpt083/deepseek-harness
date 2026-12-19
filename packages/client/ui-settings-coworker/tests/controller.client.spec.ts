/** Staged drafts, schema validation, revision conflicts, and disposal for one namespace controller. */

import z from '@deepseek-ai/schemastery'
import { describe, expect, it, vi } from 'vitest'
import type { ConfigForm, ConfigFormSnapshot, SchemaNode, SettingsDescribeFace, SettingsMirrorSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import { NamespaceFormController, type CoworkerSchemaService } from '../src/client/form-controller.ts'
import type { FieldSpec } from '../src/client/fields.ts'

const SCHEMA = JSON.parse(JSON.stringify(z.object({
  count: z.number().min(1).default(2),
  label: z.string().default('base'),
  enabled: z.boolean().default(false),
  ttl: z.union([z.number().min(30), z.const(null)]).default(null),
  map: z.dict(z.string()).default({}),
  models: z.dict(z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string() })).default({}),
}).toJSON())) as JsonValue

const schemaService: CoworkerSchemaService = {
  rehydrate: serialized => new z(serialized as SchemaNode),
  nodeAtPath: (root, path) => {
    let node: SchemaNode | undefined = root
    for (const key of path) {
      if (node === undefined) return undefined
      if (node.type === 'object') node = (node.dict as Record<string, SchemaNode> | undefined)?.[key]
      else if (node.type === 'dict' || node.type === 'array') node = node.inner as SchemaNode | undefined
      else node = undefined
    }
    return node
  },
  validate: (node, draft) => {
    try { node(draft); return undefined } catch (error) { return error instanceof Error ? error.message : String(error) }
  },
}

const FIELDS: readonly FieldSpec[] = [
  { path: ['count'], key: 'count', kind: 'number', label: 'advisorMaxUses' },
  { path: ['label'], key: 'label', kind: 'text', label: 'advisorPreset' },
  { path: ['enabled'], key: 'enabled', kind: 'boolean', label: 'advisorLedger' },
  { path: ['ttl'], key: 'ttl', kind: 'nullableNumber', label: 'keepwarmTtlOverrideSeconds' },
  { path: ['map'], key: 'map', kind: 'json', label: 'advisorModels' },
  { path: ['models'], key: 'models', kind: 'modelPresets', label: 'advisorModels' },
]

function describeFace(ns = 'demo', served = true): SettingsDescribeFace {
  const snapshot: SettingsMirrorSnapshot = {
    status: served ? 'ready' : 'idle',
    error: null,
    view: served
      ? { writable: true, hasDocument: true, namespaces: [{ ns, schema: SCHEMA, value: {}, autoGenerate: false, applies: 'live', secrets: [], revision: 0 }] }
      : undefined,
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    ensure: () => Promise.resolve(),
    acceptView: () => {},
  }
}

function scopeFixture(initial: ConfigFormSnapshot<Record<string, unknown>>) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  const mutate = vi.fn(async (ops: readonly SettingsPathOpView[], revision?: number): Promise<boolean> => {
    void ops
    void revision
    return true
  })
  const scope: ConfigForm<Record<string, unknown>> = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    mutate,
    set: (field, value) => mutate([{ op: 'set', path: [field], value: value as never }]),
    unset: field => mutate([{ op: 'unset', path: [field] }]),
  }
  return {
    scope,
    mutate,
    publish(next: ConfigFormSnapshot<Record<string, unknown>>) {
      snapshot = next
      for (const listener of listeners) listener()
    },
    current: () => snapshot,
  }
}

const values: Record<string, unknown> = { count: 2, label: 'base', enabled: false, ttl: null, map: {}, models: {} }
const ready: ConfigFormSnapshot<Record<string, unknown>> = {
  status: 'ready',
  writable: true,
  revision: 4,
  value: values,
  base: values,
  user: {},
}

describe('NamespaceFormController', () => {
  it('stages edits, validates fields against the serialized schema, and saves one revision-fenced mutation', async () => {
    const fixture = scopeFixture({ ...ready, value: { ...values, ttl: 60 }, base: { ...values, ttl: 60 } })
    const controller = new NamespaceFormController('demo', FIELDS, { get: () => fixture.scope }, schemaService, describeFace())
    expect(controller.getSnapshot()).toMatchObject({ status: 'ready', writable: true, dirty: false })
    controller.edit('count', '0')
    expect(controller.getSnapshot().fields.count?.invalid).toBe(true)
    expect(controller.getSnapshot().fields.count?.errorCode).toBe('invalidValue')
    controller.edit('count', '5')
    controller.edit('label', 'changed')
    controller.edit('enabled', true)
    controller.edit('ttl', '')
    controller.edit('map', '{"a":"b"}')
    const state = controller.getSnapshot()
    expect(state.dirty).toBe(true)
    expect(state.invalid).toBe(false)
    expect(state.fields.ttl?.text).toBe('')
    await controller.save()
    expect(fixture.mutate).toHaveBeenCalledWith([
      { op: 'set', path: ['count'], value: 5 },
      { op: 'set', path: ['label'], value: 'changed' },
      { op: 'set', path: ['enabled'], value: true },
      { op: 'set', path: ['ttl'], value: null },
      { op: 'set', path: ['map'], value: { a: 'b' } },
    ], 4)
    expect(controller.getSnapshot().dirty).toBe(false)
    controller.dispose()
  })

  it('rejects invalid JSON and numbers without sending a write', async () => {
    const fixture = scopeFixture(ready)
    const controller = new NamespaceFormController('demo', FIELDS, { get: () => fixture.scope }, schemaService, describeFace())
    controller.edit('map', '{"broken":')
    expect(controller.getSnapshot().fields.map).toMatchObject({ invalid: true, errorCode: 'invalidJson' })
    controller.edit('map', '[]')
    expect(controller.getSnapshot().fields.map).toMatchObject({ invalid: true, errorCode: 'invalidObject' })
    controller.edit('count', 'nope')
    expect(controller.getSnapshot().fields.count).toMatchObject({ invalid: true, errorCode: 'invalidNumber' })
    await controller.save()
    expect(fixture.mutate).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('stages structured model presets, reports row errors, and saves the object map', async () => {
    const fixture = scopeFixture(ready)
    const controller = new NamespaceFormController('demo', FIELDS, { get: () => fixture.scope }, schemaService, describeFace())
    controller.edit('models', [{ name: '', provider: 'mock', model: 'strong', reasoningEffort: '' }])
    expect(controller.getSnapshot().fields.models).toMatchObject({ invalid: true, errorCode: 'modelNameRequired' })
    controller.edit('models', [
      { name: 'strong', provider: 'mock', model: 'strong', reasoningEffort: '' },
      { name: 'strong', provider: 'mock', model: 'fast', reasoningEffort: '' },
    ])
    expect(controller.getSnapshot().fields.models).toMatchObject({ invalid: true, errorCode: 'modelNameDuplicate' })
    controller.edit('models', [{ name: 'strong', provider: '', model: 'strong', reasoningEffort: '' }])
    expect(controller.getSnapshot().fields.models).toMatchObject({ invalid: true, errorCode: 'modelRouteRequired' })
    await controller.save()
    expect(fixture.mutate).not.toHaveBeenCalled()
    controller.edit('models', [
      { name: 'strong', provider: 'mock', model: 'strong', reasoningEffort: '' },
      { name: 'fast', provider: 'mock', model: 'fast', reasoningEffort: 'high' },
    ])
    expect(controller.getSnapshot().fields.models?.modelPresets).toEqual([
      { name: 'strong', provider: 'mock', model: 'strong', reasoningEffort: '' },
      { name: 'fast', provider: 'mock', model: 'fast', reasoningEffort: 'high' },
    ])
    expect(controller.getSnapshot().dirty).toBe(true)
    await controller.save()
    expect(fixture.mutate).toHaveBeenCalledWith([
      { op: 'set', path: ['models'], value: {
        strong: { provider: 'mock', model: 'strong' },
        fast: { provider: 'mock', model: 'fast', reasoningEffort: 'high' },
      } },
    ], 4)
    expect(controller.getSnapshot().dirty).toBe(false)
    controller.dispose()
  })

  it('resets overridden fields with unset, keeps drafts on conflict, and reloads them', async () => {
    const fixture = scopeFixture({ ...ready, user: { count: 3 }, value: { ...values, count: 3 } })
    const controller = new NamespaceFormController('demo', FIELDS, { get: () => fixture.scope }, schemaService, describeFace())
    controller.reset('count')
    expect(controller.getSnapshot().fields.count).toMatchObject({ overridden: true, dirty: true, text: '2' })
    await controller.save()
    expect(fixture.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['count'] }], 4)
    controller.dispose()

    const conflict = scopeFixture(ready)
    const conflicted = new NamespaceFormController('demo', FIELDS, { get: () => conflict.scope }, schemaService, describeFace())
    conflicted.edit('label', 'draft')
    conflict.mutate.mockResolvedValueOnce(false)
    conflict.publish({ ...ready, revision: 5 })
    await conflicted.save()
    expect(conflicted.getSnapshot()).toMatchObject({ conflicted: true, failed: false, dirty: true })
    expect(conflicted.getSnapshot().fields.label?.text).toBe('draft')
    conflicted.reload()
    expect(conflicted.getSnapshot()).toMatchObject({ conflicted: false, dirty: false })
    conflicted.dispose()
  })

  it('reports unavailable namespaces and clears drafts on discard', async () => {
    const fixture = scopeFixture({ ...ready, status: 'unavailable' })
    const controller = new NamespaceFormController('demo', FIELDS, { get: () => fixture.scope }, schemaService, describeFace('demo', false))
    expect(controller.getSnapshot()).toMatchObject({ status: 'unavailable', available: false })
    fixture.publish(ready)
    controller.edit('label', 'draft')
    controller.discard()
    expect(controller.getSnapshot()).toMatchObject({ dirty: false })
    controller.dispose()
  })
})
