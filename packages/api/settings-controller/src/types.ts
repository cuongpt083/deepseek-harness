/**
 * Browser-safe failure vocabulary and model catalog values of the configuration
 * surfaces this package serves. The redacted views live with their seam in
 * `@deepseek-ai/dsh-settings/types`, whose Cordis event declarations already
 * register that file for the Client compilation face.
 *
 * @module @deepseek-ai/dsh-api-settings-controller/types
 */

import type { AuxiliarySlotDescriptor } from '@deepseek-ai/dsh-auxiliary-model/types'
import type { LlmModelBadge } from '@deepseek-ai/dsh-llm/types'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /**
     * Every seam refusal that is not a stale write: an unregistered or malformed
     * namespace, a read-only provider, schema validation, storage.
     */
    'settings/rejected': { readonly ns: string }
    /**
     * The stored revision moved after the caller read it. Its own outcome rather
     * than an invalid request: the caller must re-read and re-apply.
     */
    'settings/conflict': { readonly ns: string; readonly expected: number; readonly actual: number }
    /**
     * The provider refused a valid credential write, for example because the
     * stored document no longer parses. The details name only the reference,
     * never the value.
     */
    'credential/rejected': { readonly ref: string }
    /** Default-model initialization cannot inspect configured provider API keys. */
    'models/provider-credentials-unavailable': Record<string, never>
    /** The account provider lists no model to save as the default. */
    'models/provider-models-unavailable': { readonly provider: string }
    /** No registered authorization flow owns the named credential key. */
    'authorization/unknown-flow': { readonly key: string }
    /** The flow offers no method with that id. */
    'authorization/unknown-method': { readonly key: string; readonly method: string }
    /** One attempt per credential key is already running. */
    'authorization/already-in-flight': { readonly key: string }
    /** The flow is not waiting for the named prompt. */
    'authorization/no-prompt': { readonly key: string; readonly promptId: string }
    /** A selection prompt only accepts one of its declared options. */
    'authorization/invalid-answer': { readonly key: string }
    /** The flow or credential store refused a sign-out write. */
    'authorization/rejected': { readonly key: string }
  }
}

/** Confirmation that the settings document was handed to the native editor. */
export interface SettingsDocumentOpenValue {
  readonly opened: true
}

/** One adapter-owned reasoning effort for an exact model route. */
export interface ModelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** Selectable reasoning metadata for one exact model route. */
export interface ModelReasoning {
  readonly efforts: readonly ModelReasoningEffort[]
  readonly defaultEffort?: string
}

/** One model displayed inside its provider group. */
export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: ModelReasoning
  /** Provider-authored label shown beside the name; display data only. */
  readonly badge?: LlmModelBadge
}

/** One provider and its successfully loaded model catalog. */
export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

/** One provider whose model catalog lookup failed. */
export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** Exact model route saved as the deployment default. */
export interface ModelCatalogSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** Host-generation model catalog and the default used by unconfigured Sessions. */
export interface ModelCatalog {
  readonly default: ModelCatalogSelection
  /** Tasks that offer model selection in this profile. Absent without the auxiliary service. */
  readonly auxiliarySlots?: readonly AuxiliarySlotDescriptor[]
  /** Automatic selection for these listings, 'primary' for fallback, or null when discovery failed. */
  readonly auxiliaryAutomatic?: ModelCatalogSelection | 'primary' | null
  /** Provider routes with at least one currently available catalog model. */
  readonly routableProviders: readonly string[]
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}

/** One method an authorization flow offers. */
export interface AuthorizationMethodView {
  readonly id: string
  readonly label: string
}

/** One notice a running authorization attempt emitted. */
export interface AuthorizationNoticeView {
  readonly message: string
  readonly url?: string
  readonly code?: string
}

/** One selectable option of a prompt. */
export interface AuthorizationPromptOptionView {
  readonly id: string
  readonly label: string
  readonly description?: string
}

/** A pending question from an authorization attempt; a select prompt always carries its options. */
export type AuthorizationPromptView = {
  readonly id: string
  readonly message: string
} & (
  | { readonly kind: 'text' | 'secret'; readonly placeholder?: string }
  | { readonly kind: 'select'; readonly options: readonly AuthorizationPromptOptionView[] }
)

/** Lifecycle of one authorization attempt as surfaced to a configuration page. */
export type AuthorizationAttemptPhase = 'running' | 'succeeded' | 'failed' | 'cancelled'

/** One authorization attempt and the interaction it currently shows. */
export interface AuthorizationAttemptView {
  readonly id: string
  readonly method: string
  readonly phase: AuthorizationAttemptPhase
  readonly notice?: AuthorizationNoticeView
  readonly prompt?: AuthorizationPromptView
  readonly error?: string
}

/** One registered flow with its redacted record state and latest attempt. */
export interface AuthorizationFlowView {
  /** Credential record key the flow writes, `<scope>/<id>`. */
  readonly key: string
  /** User-facing flow name. */
  readonly label: string
  /** Offered sign-in methods, most preferred first. */
  readonly methods: readonly AuthorizationMethodView[]
  /** Whether a credential record is currently stored for the key. */
  readonly configured: boolean
  /** Whether the credential store accepts record writes. */
  readonly writable: boolean
  /** Stored record tag, absent while no record is stored. */
  readonly kind?: 'api-key' | 'grant'
  /** Latest attempt for this flow, including a terminal outcome until the next attempt or sign-out. */
  readonly attempt?: AuthorizationAttemptView
}

/** Complete authorization registry status a configuration surface renders. */
export interface AuthorizationStatusView {
  readonly flows: readonly AuthorizationFlowView[]
}
