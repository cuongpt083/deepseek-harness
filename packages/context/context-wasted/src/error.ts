/**
 * Typed wasted-context failures.
 * @module @deepseek-ai/dsh-context-wasted/error
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ContextWastedErrorCode } from './types.ts'

/** Stable model-visible wasted-context failure carrying a machine-routable code. */
export class ContextWastedError extends HarnessError {
  override readonly code: ContextWastedErrorCode

  constructor(message: string, code: ContextWastedErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'ContextWastedError'
    this.code = code
  }
}
