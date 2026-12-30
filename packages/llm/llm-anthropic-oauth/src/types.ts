/** Client-safe view of the Anthropic OAuth provider and patcher state. */

/** Supported flags reported by the Models API; null means unknown. */
export interface ModelCapabilities {
  readonly thinking: Readonly<Record<'adaptive' | 'enabled' | 'disabled' | 'between_tools', boolean | null>>
  readonly effort: Readonly<Record<'low' | 'medium' | 'high' | 'xhigh' | 'max', boolean | null>>
  readonly imageInput: boolean | null
  readonly pdfInput: boolean | null
  readonly contextManagement: boolean | null
}

/** One model exposed by the Anthropic OAuth route. */
export interface AnthropicOAuthModelView {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly contextWindow: number
  /** Maximum output tokens reported by the API, or null when unknown. */
  readonly maxOutputTokens?: number | null
  /** Output cap used when a request does not select one. */
  readonly defaultMaxOutputTokens?: number
  readonly contextWindowSource?: 'api' | 'fallback'
  readonly capabilities?: ModelCapabilities | null
}

/** Interactive sign-in phase. */
export type AnthropicOAuthSignInPhase = 'starting' | 'waiting' | 'exchanging' | 'succeeded' | 'failed' | 'cancelled'

/** A prompt the sign-in flow needs answered. */
export interface AnthropicOAuthPromptView {
  readonly kind: 'text' | 'secret'
  readonly message: string
  readonly placeholder?: string
}

/** One sign-in attempt view. */
export interface AnthropicOAuthSignInView {
  readonly id: string
  readonly phase: AnthropicOAuthSignInPhase
  readonly url?: string
  readonly message?: string
  readonly prompt?: AnthropicOAuthPromptView
  readonly error?: string
}

/** Patcher proxy status. */
export interface AnthropicOAuthPatcherView {
  readonly enabled: boolean
  readonly running: boolean
  readonly port: number
  readonly targetBaseUrl: string
  readonly toolPolicy: string
  readonly maxTools: number
  readonly ruleCount: number
}

/** Complete provider status returned to settings surfaces. */
export interface AnthropicOAuthStatusView {
  readonly signedIn: boolean
  readonly expiresAt?: number
  readonly state: 'signed-out' | 'signed-in' | 'reauth-required'
  readonly signIn?: AnthropicOAuthSignInView
  readonly patcher: AnthropicOAuthPatcherView
  readonly models: readonly AnthropicOAuthModelView[]
  readonly modelSource?: 'remote' | 'cache' | 'stale' | 'fallback'
}
