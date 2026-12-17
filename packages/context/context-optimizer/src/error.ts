/**
 * Typed context-optimizer failures.
 * @module @deepseek-ai/dsh-context-optimizer/error
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Machine-routable context-optimizer failure codes. */
export type ContextOptimizerErrorCode = 'invalid_args'

/** Structured failure raised by the context optimizer service and configuration. */
export class ContextOptimizerError extends HarnessError {
  override readonly code: ContextOptimizerErrorCode

  constructor(message: string, code: ContextOptimizerErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'ContextOptimizerError'
    this.code = code
  }
}
