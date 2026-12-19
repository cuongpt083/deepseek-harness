/** Staged form controller for one Coworker Host settings namespace. */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm, ConfigFormSnapshot, SchemaNode, SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FieldKind, FieldSpec } from './fields.ts'
import { modelPresetRows, modelPresetValue, type ModelPresetRow } from './model-presets.ts'

/** Schema operations the controller needs from the settings schema service. */
export interface CoworkerSchemaService {
  /** Rehydrate one serialized schema envelope. */
  rehydrate(serialized: unknown): SchemaNode
  /** Resolve one field path inside a schema node. */
  nodeAtPath(root: SchemaNode, path: readonly string[]): SchemaNode | undefined
  /** Validate one draft against a schema node. */
  validate(schema: SchemaNode, draft: unknown): string | undefined
}

/** Localized validation failure code shown beside a field. */
export type FieldErrorCode =
  | 'invalidNumber'
  | 'invalidJson'
  | 'invalidObject'
  | 'invalidValue'
  | 'modelNameRequired'
  | 'modelNameDuplicate'
  | 'modelRouteRequired'

/** Value one field control stages for its owning controller. */
export type FieldEditValue = string | boolean | readonly ModelPresetRow[]

/** One field's draft and validation state. */
export interface FieldState {
  /** Input control kind. */
  readonly kind: FieldKind
  /** Draft text for non-boolean controls. */
  readonly text: string
  /** Draft state for boolean controls. */
  readonly checked: boolean
  /** Whether the user layer currently carries this field. */
  readonly overridden: boolean
  /** Whether the draft differs from the accepted snapshot. */
  readonly dirty: boolean
  /** Whether the draft blocks saving. */
  readonly invalid: boolean
  /** Localized error code when invalid. */
  readonly errorCode?: FieldErrorCode
  /** Host schema message when invalid against the serialized schema. */
  readonly errorDetail?: string
  /** Draft rows for the advisor model-preset editor. */
  readonly modelPresets?: readonly ModelPresetRow[]
}

/** Form state for one namespace section. */
export interface NamespaceFormState extends SettingsFormShell {
  /** Whether the Host serves this namespace to this client. */
  readonly status: 'loading' | 'ready' | 'unavailable'
  /** Namespace revision the accepted snapshot was read at. */
  readonly revision: number | undefined
  /** Whether a save is crossing the wire. */
  readonly busy: boolean
  /** Whether the last save was refused. */
  readonly failed: boolean
  /** Whether a newer Host revision superseded the draft. */
  readonly conflicted: boolean
  /** Whether any draft would write on save. */
  readonly dirty: boolean
  /** Whether any draft is invalid. */
  readonly invalid: boolean
  /** Per-field state keyed by field key. */
  readonly fields: Readonly<Record<string, FieldState>>
}

type DraftEdit =
  | { readonly kind: 'raw'; readonly text: string }
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'modelPresets'; readonly rows: readonly ModelPresetRow[] }
  | { readonly kind: 'unset' }

interface ParsedDraft {
  readonly op: { readonly op: 'set'; readonly path: string[]; readonly value: JsonValue }
    | { readonly op: 'unset'; readonly path: string[] }
  readonly value?: JsonValue
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getAt(root: unknown, path: readonly string[]): unknown {
  let current = root
  for (const key of path) {
    if (!isRecord(current)) return undefined
    current = current[key]
  }
  return current
}

function hasAt(root: unknown, path: readonly string[]): boolean {
  if (path.length === 0) return root !== undefined
  const parent = getAt(root, path.slice(0, -1))
  return isRecord(parent) && Object.hasOwn(parent, path[path.length - 1] as string)
}

function sameJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => sameJson(item, right[index]))
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length) return false
    return leftKeys.every(key => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  }
  return false
}

function formatValue(spec: FieldSpec, value: unknown): string {
  switch (spec.kind) {
    case 'boolean':
      return ''
    case 'json':
      return JSON.stringify(value ?? {}, null, 2)
    case 'modelPresets':
      return JSON.stringify(value ?? {}, null, 2)
    case 'nullableNumber':
      return typeof value === 'number' ? String(value) : ''
    case 'number':
      return typeof value === 'number' ? String(value) : ''
    default:
      return typeof value === 'string' ? value : ''
  }
}

/**
 * One namespace's staged drafts, schema validation, and revision-fenced writes.
 */
export class NamespaceFormController {
  private readonly scope: ConfigForm<Record<string, unknown>>
  private readonly specs = new Map<string, FieldSpec>()
  private readonly drafts = new Map<string, DraftEdit>()
  /** Observable section snapshot shared with the slot renderer. */
  readonly store: SnapshotStore<NamespaceFormState>
  private readonly unsubscribe: () => void
  private readonly schemaService: CoworkerSchemaService
  private readonly describe: SettingsDescribeFace
  private schema: SchemaNode | undefined
  private schemaEnvelope: unknown
  private baselineRevision: number | undefined
  private busy = false
  private failed = false
  private conflicted = false
  private disposed = false

  /**
   * @param namespace - Host settings namespace id.
   * @param specs - fields this section edits.
   * @param configForms - shared config form provider.
   * @param schemaService - settings-owned schema operations.
   * @param describe - shared describe face carrying the namespace schema.
   */
  constructor(
    private readonly namespace: string,
    specs: readonly FieldSpec[],
    configForms: { get(entryId: string): ConfigForm<Record<string, unknown>> },
    schemaService: CoworkerSchemaService,
    describe: SettingsDescribeFace,
  ) {
    for (const spec of specs) this.specs.set(spec.key, spec)
    this.scope = configForms.get(namespace)
    this.schemaService = schemaService
    this.describe = describe
    this.store = createSnapshotStore(this.buildState())
    this.unsubscribe = this.scope.subscribe(() => { this.publish() })
    void this.describe.ensure()
  }

  /**
   * Read the current section snapshot.
   * @returns the current section snapshot.
   */
  getSnapshot(): NamespaceFormState {
    return this.store.getSnapshot()
  }

  /**
   * Observe section snapshot replacements.
   * @param listener - invoked after each change.
   * @returns the disposer removing the listener.
   */
  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener)
  }

  /** Stage one field draft.
   * @param key - field key.
   * @param value - draft text, checked state, or model-preset rows by field kind.
   */
  edit(key: string, value: FieldEditValue): void {
    const spec = this.spec(key)
    let draft: DraftEdit
    if (typeof value === 'boolean') draft = { kind: 'boolean', value }
    else if (typeof value === 'string') draft = { kind: 'raw', text: value }
    else draft = { kind: 'modelPresets', rows: value.map(row => ({ ...row })) }
    if (this.isNoOp(spec, draft)) {
      this.drafts.delete(key)
    } else {
      this.drafts.set(key, draft)
      this.baselineRevision ??= this.scope.getSnapshot().revision
    }
    this.failed = false
    this.conflicted = false
    this.publish()
  }

  /** Stage a clear for one field, reverting it to the inherited value.
   * @param key - field key.
   */
  reset(key: string): void {
    const spec = this.spec(key)
    const overridden = hasAt(this.scope.getSnapshot().user, spec.path)
    if (this.drafts.has(key) && !overridden) {
      this.drafts.delete(key)
    } else if (overridden) {
      this.drafts.set(key, { kind: 'unset' })
      this.baselineRevision ??= this.scope.getSnapshot().revision
    } else {
      this.drafts.delete(key)
    }
    this.failed = false
    this.conflicted = false
    this.publish()
  }

  /** Drop every staged draft and clear save feedback. */
  discard(): void {
    if (this.drafts.size === 0 && !this.failed && !this.conflicted) return
    this.drafts.clear()
    this.baselineRevision = undefined
    this.failed = false
    this.conflicted = false
    this.publish()
  }

  /** Reload accepted Host values by discarding the superseded draft. */
  reload(): void {
    this.discard()
    void this.describe.ensure()
  }

  /** Write every valid staged edit with the draft's revision fence. */
  async save(): Promise<void> {
    const state = this.store.getSnapshot()
    if (this.disposed || !state.available || !state.writable || state.busy || !state.dirty || state.invalid) return
    const ops: ParsedDraft['op'][] = []
    for (const [key, draft] of this.drafts) {
      const parsed = this.parse(this.spec(key), draft)
      if (parsed === undefined) return
      ops.push(parsed.op)
    }
    if (ops.length === 0) {
      this.discard()
      return
    }
    this.busy = true
    this.failed = false
    this.conflicted = false
    this.publish()
    try {
      const accepted = await this.scope.mutate(ops, this.baselineRevision)
      if (this.isDisposed()) return
      if (accepted) {
        this.drafts.clear()
        this.baselineRevision = undefined
        this.failed = false
        this.conflicted = false
      } else {
        const revision = this.scope.getSnapshot().revision
        if (this.baselineRevision !== undefined && revision !== this.baselineRevision) {
          this.conflicted = true
        } else {
          this.failed = true
        }
      }
    } catch (_saveFailure) {
      this.failed = true
    } finally {
      this.busy = false
      this.publish()
    }
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  /** Release the accepted-value subscription. */
  dispose(): void {
    this.disposed = true
    this.unsubscribe()
  }

  private spec(key: string): FieldSpec {
    const spec = this.specs.get(key)
    if (spec === undefined) throw /* plain-error: missing internal field wiring. */ new Error(`coworker settings has no field ${key}`)
    return spec
  }

  private isNoOp(spec: FieldSpec, draft: DraftEdit): boolean {
    const snapshot = this.scope.getSnapshot()
    if (this.parse(spec, draft) === undefined) return false
    if (draft.kind === 'unset') return !hasAt(snapshot.user, spec.path)
    const parsed = this.parse(spec, draft)
    if (parsed?.op.op !== 'set') return false
    return !hasAt(snapshot.user, spec.path) && sameJson(parsed.op.value, getAt(snapshot.value, spec.path))
  }

  private parse(spec: FieldSpec, draft: DraftEdit): ParsedDraft | undefined {
    if (draft.kind === 'unset') return { op: { op: 'unset', path: [...spec.path] } }
    if (spec.kind === 'boolean') {
      if (draft.kind !== 'boolean') return undefined
      return { op: { op: 'set', path: [...spec.path], value: draft.value }, value: draft.value }
    }
    if (spec.kind === 'modelPresets') {
      if (draft.kind !== 'modelPresets') return undefined
      const converted = modelPresetValue(draft.rows)
      if (!converted.ok) return undefined
      return { op: { op: 'set', path: [...spec.path], value: converted.value }, value: converted.value }
    }
    if (draft.kind !== 'raw') return undefined
    const text = draft.text
    switch (spec.kind) {
      case 'number': {
        const trimmed = text.trim()
        if (trimmed === '') return { op: { op: 'unset', path: [...spec.path] } }
        const value = Number(trimmed)
        if (!Number.isFinite(value)) return undefined
        return { op: { op: 'set', path: [...spec.path], value }, value }
      }
      case 'nullableNumber': {
        const trimmed = text.trim()
        if (trimmed === '' || trimmed === 'null') {
          return { op: { op: 'set', path: [...spec.path], value: null }, value: null }
        }
        const value = Number(trimmed)
        if (!Number.isFinite(value)) return undefined
        return { op: { op: 'set', path: [...spec.path], value }, value }
      }
      case 'json': {
        const trimmed = text.trim()
        if (trimmed === '') return undefined
        let value: JsonValue
        try {
          value = JSON.parse(trimmed) as JsonValue
        } catch (_invalidJson) {
          return undefined
        }
        return { op: { op: 'set', path: [...spec.path], value }, value }
      }
      case 'text':
      case 'enum': {
        const trimmed = text.trim()
        if (trimmed === '') return { op: { op: 'unset', path: [...spec.path] } }
        return { op: { op: 'set', path: [...spec.path], value: trimmed }, value: trimmed }
      }
    }
  }

  private validation(spec: FieldSpec, draft: DraftEdit): { invalid: boolean; errorCode?: FieldErrorCode; errorDetail?: string } {
    if (spec.kind === 'modelPresets') {
      if (draft.kind !== 'modelPresets') return { invalid: true, errorCode: 'invalidValue' }
      const converted = modelPresetValue(draft.rows)
      if (!converted.ok) return { invalid: true, errorCode: converted.errorCode }
      if (this.schema === undefined) return { invalid: false }
      const node = this.schemaService.nodeAtPath(this.schema, spec.path)
      if (node === undefined) return { invalid: false }
      const failure = this.schemaService.validate(node, converted.value)
      if (failure === undefined) return { invalid: false }
      return { invalid: true, errorCode: 'invalidValue', errorDetail: failure }
    }
    const parsed = this.parse(spec, draft)
    if (parsed === undefined) {
      if (spec.kind === 'number' || spec.kind === 'nullableNumber') return { invalid: true, errorCode: 'invalidNumber' }
      if (spec.kind === 'json') return { invalid: true, errorCode: 'invalidJson' }
      return { invalid: true, errorCode: 'invalidValue' }
    }
    if (parsed.op.op === 'unset') return { invalid: false }
    if (spec.kind === 'json' && !isRecord(parsed.value)) return { invalid: true, errorCode: 'invalidObject' }
    if (this.schema === undefined) return { invalid: false }
    const node = this.schemaService.nodeAtPath(this.schema, spec.path)
    if (node === undefined) return { invalid: false }
    const failure = this.schemaService.validate(node, parsed.value)
    if (failure === undefined) return { invalid: false }
    return { invalid: true, errorCode: 'invalidValue', errorDetail: failure }
  }

  private refreshSchema(): void {
    const view = this.describe.getSnapshot().view?.namespaces.find(row => row.ns === this.namespace)
    if (view === undefined) {
      this.schema = undefined
      this.schemaEnvelope = undefined
      return
    }
    if (view.schema === this.schemaEnvelope) return
    this.schemaEnvelope = view.schema
    try {
      this.schema = this.schemaService.rehydrate(view.schema)
    } catch (_malformedSchema) {
      this.schema = undefined
    }
  }

  private buildState(): NamespaceFormState {
    this.refreshSchema()
    const snapshot: ConfigFormSnapshot<Record<string, unknown>> = this.scope.getSnapshot()
    const fields: Record<string, FieldState> = {}
    let anyInvalid = false
    let anyDirty = false
    for (const spec of this.specs.values()) {
      const draft = this.drafts.get(spec.key)
      const accepted = getAt(snapshot.value, spec.path)
      const base = getAt(snapshot.base, spec.path)
      const overridden = hasAt(snapshot.user, spec.path)
      const displayed = draft?.kind === 'unset' ? base : accepted
      let text = formatValue(spec, displayed)
      let checked = typeof displayed === 'boolean' ? displayed : false
      if (draft?.kind === 'raw') text = draft.text
      if (draft?.kind === 'boolean') checked = draft.value
      let modelPresets: readonly ModelPresetRow[] | undefined
      if (spec.kind === 'modelPresets') {
        modelPresets = draft?.kind === 'modelPresets' ? draft.rows : modelPresetRows(displayed)
      }
      const check = draft === undefined ? { invalid: false } : this.validation(spec, draft)
      const dirty = draft !== undefined
      if (check.invalid) anyInvalid = true
      if (dirty) anyDirty = true
      fields[spec.key] = {
        kind: spec.kind,
        text,
        checked,
        overridden,
        dirty,
        invalid: check.invalid,
        ...check.errorCode === undefined ? {} : { errorCode: check.errorCode },
        ...check.errorDetail === undefined ? {} : { errorDetail: check.errorDetail },
        ...modelPresets === undefined ? {} : { modelPresets },
      }
    }
    return {
      status: snapshot.status,
      available: snapshot.status === 'ready',
      writable: snapshot.writable,
      revision: snapshot.revision,
      busy: this.busy,
      saving: this.busy,
      failed: this.failed,
      conflicted: this.conflicted,
      dirty: anyDirty,
      invalid: anyInvalid,
      fields,
    }
  }

  private publish(): void {
    if (this.disposed) return
    this.store.set(this.buildState())
  }
}
