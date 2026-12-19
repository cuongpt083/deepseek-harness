/** Client controller for Anthropic OAuth status, sign-in actions, and patcher settings. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { AnthropicOAuthStatusView, AnthropicOAuthSignInView } from '@deepseek-ai/dsh-llm-anthropic-oauth/types'
import type { AnthropicOAuthLocaleKey } from './locales.ts'
import type { ConfigForm, SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import { SettingsFormModel, settingsNumberField } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SettingsFieldSpec, SettingsFieldState, SettingsFormActions, SettingsFormScope, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RemoteStream } from '@deepseek-ai/dsh-api-gateway/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { isJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { SignInBrowser } from './sign-in-browser.ts'

/** Settings namespace id and provider card key for the Anthropic OAuth provider. */
export const ANTHROPIC_OAUTH_NS = 'llm-anthropic-oauth'

/** Observable provider status and action state. */
export interface AnthropicOAuthClientState {
  readonly status: AnthropicOAuthStatusView | undefined
  readonly loading: boolean
  readonly error: string | undefined
  readonly errorKey?: AnthropicOAuthLocaleKey | undefined
  readonly action: string | undefined
}

/** Observable patcher form state. */
export interface PatcherFormView {
  readonly shell: SettingsFormShell
  readonly fields: Readonly<Record<string, SettingsFieldState>>
}

/** Injected face shared by the provider card and the settings page. */
export interface AnthropicOAuthFace {
  readonly hooks: {
    readonly status: SnapshotStore<AnthropicOAuthClientState>
    readonly patcher: SnapshotStore<PatcherFormView>
  }
  readonly startSignIn: () => void
  readonly submitCode: (input: string) => void
  readonly cancelSignIn: () => void
  readonly signOut: () => void
  readonly refreshModels: () => void
  readonly editField: (field: string, text: string) => void
  readonly resetField: (field: string) => void
  readonly save: () => void
  readonly discard: () => void
}

/** Patcher fields exposed by the settings page. */
export const PATCHER_FIELDS = [
  'proxy',
  'patcher.enabled',
  'patcher.port',
  'patcher.targetBaseUrl',
  'patcher.claudeCodeVersion',
  'patcher.attributionTemplate',
  'patcher.identityText',
  'patcher.addSessionId',
  'patcher.toolPolicy',
  'patcher.mcpAllow',
  'patcher.nativeAllow',
  'patcher.deny',
  'patcher.maxTools',
  'patcher.rules',
  'patcher.mcpServerNames',
] as const

/** One patcher settings field exposed by the settings page. */
export type PatcherField = (typeof PATCHER_FIELDS)[number]

const PATCHER_KEYS = [
  'enabled', 'port', 'targetBaseUrl', 'claudeCodeVersion', 'attributionTemplate', 'identityText',
  'addSessionId', 'toolPolicy', 'mcpAllow', 'nativeAllow', 'deny', 'maxTools', 'rules', 'mcpServerNames',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function flatten(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  const root = isRecord(value) ? value : {}
  const patcher = isRecord(root.patcher) ? root.patcher : {}
  const flat: Record<string, unknown> = { proxy: root.proxy }
  for (const key of PATCHER_KEYS) flat[`patcher.${key}`] = patcher[key]
  return flat
}

function flattenPath(path: readonly string[]): string[] {
  return path.flatMap(segment => segment.split('.'))
}

function createScope(configForm: ConfigForm<Record<string, unknown>>): SettingsFormScope<Record<string, unknown>> {
  return {
    getSnapshot() {
      const snapshot = configForm.getSnapshot()
      return {
        status: snapshot.status,
        value: flatten(snapshot.value),
        base: flatten(snapshot.base),
        user: flatten(snapshot.user),
        writable: snapshot.writable,
        revision: snapshot.revision,
      }
    },
    subscribe: listener => configForm.subscribe(listener),
    mutate: (ops, expectedRevision) => {
      const mapped: Array<{ op: 'set'; path: string[]; value: JsonValue } | { op: 'unset'; path: string[] }> = []
      for (const op of ops) {
        const path = flattenPath(op.path)
        if (op.op === 'unset') {
          mapped.push({ op: 'unset', path })
        } else {
          if (!isJsonValue(op.value)) return Promise.resolve(false)
          mapped.push({ op: 'set', path, value: op.value as JsonValue })
        }
      }
      return configForm.mutate(mapped, expectedRevision)
    },
  }
}

function booleanSpec(field: string): SettingsFieldSpec {
  return {
    field,
    format: value => value === true ? 'true' : 'false',
    parse: (text) => {
      if (text === 'true') return { kind: 'set', value: true }
      if (text === 'false') return { kind: 'set', value: false }
      return undefined
    },
  }
}

function stringSpec(field: string, allowEmpty = false): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'string' ? value : '',
    parse: (text) => {
      if (!allowEmpty && text.trim() === '') return { kind: 'clear' }
      return { kind: 'set', value: text }
    },
  }
}

function enumSpec(field: string, choices: readonly string[]): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'string' ? value : '',
    parse: text => choices.includes(text) ? { kind: 'set', value: text } : undefined,
  }
}

function jsonArraySpec(field: string, stringsOnly: boolean): SettingsFieldSpec {
  return {
    field,
    format: value => JSON.stringify(value ?? [], null, 2),
    parse: (text) => {
      const trimmed = text.trim()
      if (trimmed === '') return { kind: 'set', value: [] }
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch (_invalidJson) {
        return undefined
      }
      if (!Array.isArray(parsed)) return undefined
      if (stringsOnly && parsed.some(item => typeof item !== 'string')) return undefined
      return isJsonValue(parsed) ? { kind: 'set', value: parsed } : undefined
    },
  }
}

function fieldSpecs(): SettingsFieldSpec[] {
  return [
    stringSpec('proxy'),
    booleanSpec('patcher.enabled'),
    settingsNumberField('patcher.port'),
    stringSpec('patcher.targetBaseUrl'),
    stringSpec('patcher.claudeCodeVersion'),
    stringSpec('patcher.attributionTemplate'),
    stringSpec('patcher.identityText', true),
    booleanSpec('patcher.addSessionId'),
    enumSpec('patcher.toolPolicy', ['passthrough', 'allowlist', 'tool_search']),
    jsonArraySpec('patcher.mcpAllow', true),
    jsonArraySpec('patcher.nativeAllow', true),
    jsonArraySpec('patcher.deny', true),
    settingsNumberField('patcher.maxTools'),
    jsonArraySpec('patcher.rules', false),
    jsonArraySpec('patcher.mcpServerNames', true),
  ]
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Owns the OAuth status stream and the patcher settings form. */
export class AnthropicOAuthClientController {
  /** Observable provider status and action state. */
  readonly statusStore: SnapshotStore<AnthropicOAuthClientState> = createSnapshotStore<AnthropicOAuthClientState>({
    status: undefined, loading: true, error: undefined, errorKey: undefined, action: undefined,
  })
  /** Observable patcher settings form state. */
  readonly patcherStore: SnapshotStore<PatcherFormView>
  private readonly formModel: SettingsFormModel<Record<string, unknown>>
  private readonly patcherActions: SettingsFormActions
  private readonly stream: RemoteStream<AnthropicOAuthStatusView>
  private readonly observing: Promise<void>
  private readonly signInBrowser = new SignInBrowser()
  private statusRevision = 0
  private disposed = false

  /**
   * @param ctx - client root context.
   * @param configForms - shared configuration form provider.
   * @param describe - settings describe face.
   */
  constructor(
    private readonly ctx: ClientContext,
    configForms: { get(entryId: string): ConfigForm<Record<string, unknown>> },
    describe: SettingsDescribeFace,
  ) {
    const remote = ctx.remote.anthropicOAuth
    this.stream = ctx.remote.$stream<AnthropicOAuthStatusView>({
      name: 'Anthropic OAuth',
      open: signal => remote.watch(signal),
      ended: () => /* plain-error: stream end is a transport diagnostic rendered by the card. */ new Error('Anthropic OAuth stream ended'),
      carrierFailed: () => { this.patchStatus({ loading: false, error: undefined, errorKey: 'connectionLost' }) },
    })
    this.observing = this.observe()
    const configForm = configForms.get(ANTHROPIC_OAUTH_NS)
    this.formModel = new SettingsFormModel(createScope(configForm), fieldSpecs())
    this.patcherActions = this.formModel.actions()
    this.patcherStore = this.formModel.bind(() => ({
      shell: this.formModel.shell(),
      fields: Object.fromEntries(PATCHER_FIELDS.map(field => [field, this.formModel.field(field)])),
    }))
    void describe.ensure()
  }

  /**
   * Build the injected face bound by slot registrations.
   * @returns hooks and actions for the card and settings page.
   */
  inject(): AnthropicOAuthFace {
    return {
      hooks: { status: this.statusStore, patcher: this.patcherStore },
      startSignIn: () => {
        if (this.isDisposed()) return
        this.signInBrowser.arm()
        void this.runAction('sign-in', () => this.ctx.remote.anthropicOAuth.startSignIn())
      },
      submitCode: (input) => { void this.runAction('submit-code', () => this.ctx.remote.anthropicOAuth.submitSignInCode(input)) },
      cancelSignIn: () => { void this.runAction('cancel', () => this.ctx.remote.anthropicOAuth.cancelSignIn()) },
      signOut: () => { void this.runAction('sign-out', () => this.ctx.remote.anthropicOAuth.signOut()) },
      refreshModels: () => { void this.runAction('refresh-models', () => this.ctx.remote.anthropicOAuth.refreshModels()) },
      editField: (field, text) => { this.patcherActions.edit(field, text) },
      resetField: (field) => { this.patcherActions.resetField(field) },
      save: () => { this.patcherActions.save() },
      discard: () => { this.patcherActions.discard() },
    }
  }

  private async observe(): Promise<void> {
    try {
      for await (const frame of this.stream) {
        if (this.disposed) return
        this.statusRevision += 1
        this.patchStatus({ status: frame.value, loading: false, error: undefined, errorKey: undefined })
        this.signInBrowser.update(frame.value.signIn)
        frame.accept()
      }
    } catch (error) {
      if (this.disposed) return
      this.patchStatus({ loading: false, error: errorText(error), errorKey: undefined })
      this.ctx.logger.warn('Anthropic OAuth status stream failed: %s', error)
    }
  }

  private async runAction(name: string, operation: () => Promise<RemoteResult<AnthropicOAuthStatusView>>): Promise<void> {
    if (this.isDisposed()) return
    const statusRevision = this.statusRevision
    this.patchStatus({ action: name, error: undefined, errorKey: undefined })
    try {
      const result = await operation()
      if (!result.ok) {
        throw /* plain-error: remote refusal message is rendered verbatim in the action error. */ new Error(result.error.message)
      }
      if (this.isDisposed()) return
      this.patchStatus({
        loading: false,
        errorKey: undefined,
        action: undefined,
        // A status frame that arrived while the call was in flight is newer than its answer.
        ...this.statusRevision === statusRevision ? { status: result.value } : {},
      })
      this.signInBrowser.update(result.value.signIn)
    } catch (error) {
      if (this.isDisposed()) return
      this.patchStatus({ action: undefined, error: errorText(error), errorKey: undefined })
      if (name === 'sign-in') this.signInBrowser.dispose()
    }
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  private patchStatus(patch: Partial<AnthropicOAuthClientState>): void {
    this.statusStore.update((state) => { Object.assign(state, patch) })
  }

  /** Release the stream and form subscriptions. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.signInBrowser.dispose()
    this.formModel.dispose()
    await this.stream.dispose()
    await this.observing
  }
}

/**
 * Whether the sign-in view currently needs a pasted code.
 * @param view - active sign-in view.
 * @returns true while a prompt is pending.
 */
export function hasPendingPrompt(view: AnthropicOAuthSignInView | undefined): boolean {
  return view?.prompt !== undefined
}
