/** Request metadata exposed to pi-ai transport-header and request-payload contributors. */

import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

/** Model-hidden routing metadata from the exact prepared adapter call. */
export interface PiAiRequestHeaderContext extends Readonly<Pick<GenerateOptions<string>,
  'provider' | 'model' | 'sessionId' | 'purpose'>> {
  /** Resolved endpoint of the model selected for this call. */
  readonly baseURL: string
}

/** Model-hidden routing metadata and resolved reasoning for payload contributors. */
export interface PiAiRequestPayloadContext extends PiAiRequestHeaderContext {
  /** Resolved wire protocol of the model selected for this call. */
  readonly api: string
  /**
   * Reasoning level after profile resolution, or `undefined` when the call
   * names no effort and the profile defaults none.
   */
  readonly reasoning: ModelThinkingLevel | undefined
}
