/**
 * Typed graph workflow failures.
 * @module @deepseek-ai/dsh-graph-workflow/error
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { GraphRunId, GraphWorkflowErrorCode } from './types.ts'

/** Error codes emitted only by workflow distillation. */
export type DistillWorkflowErrorCode =
  | 'distill_bad_slug'
  | 'distill_exists'
  | 'distill_empty'
  | 'distill_source_not_found'
  | 'distill_source_forbidden'
  | 'distill_invalid_envelope'
  | 'distill_write_failed'

/**
 * Brand a raw string as a {@link GraphRunId}.
 * @param id - raw run id string.
 * @returns the same string with the graph run brand.
 */
export function GraphRunId(id: string): GraphRunId {
  return brandString<GraphRunId>(id)
}

/**
 * Stable, model-visible workflow failure carrying a machine-routable code.
 */
export class GraphWorkflowError extends HarnessError {
  override readonly code: GraphWorkflowErrorCode

  constructor(message: string, code: GraphWorkflowErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'GraphWorkflowError'
    this.code = code
  }
}

/**
 * Structured failure from a workflow-distillation operation.
 */
export class DistillWorkflowError extends HarnessError {
  override readonly code: DistillWorkflowErrorCode

  constructor(message: string, code: DistillWorkflowErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'DistillWorkflowError'
    this.code = code
  }
}
