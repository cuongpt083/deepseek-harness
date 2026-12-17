/**
 * Typed advisor failures and branded identifiers.
 * @module @deepseek-ai/dsh-advisor/error
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identifies one advisor consult request. */
export type AdvisorConsultId = Branded<'AdvisorConsultId'>

/** Identifies one durable user approval grant. */
export type AdvisorApprovalId = Branded<'AdvisorApprovalId'>

/**
 * Brand a raw string as an {@link AdvisorConsultId}.
 * @param id - raw consult id string.
 * @returns the same string with the consult brand.
 */
export function AdvisorConsultId(id: string): AdvisorConsultId {
  return brandString<AdvisorConsultId>(id)
}

/**
 * Brand a raw string as an {@link AdvisorApprovalId}.
 * @param id - raw approval id string.
 * @returns the same string with the approval brand.
 */
export function AdvisorApprovalId(id: string): AdvisorApprovalId {
  return brandString<AdvisorApprovalId>(id)
}

/** Machine-routable advisor error codes. */
export type AdvisorErrorCode =
  | 'invalid_args'
  | 'advisor_error'
  | 'advisor_disabled'
  | 'advisor_unavailable'
  | 'insufficient_context'
  | 'not_needed'
  | 'in_flight'
  | 'budget_exhausted'
  | 'turn_limit'
  | 'max_uses_exceeded'
  | 'advisor_review_required'
  | 'evidence_unavailable'

/** Stable model-visible advisor failure carrying a machine-routable code. */
export class AdvisorError extends HarnessError {
  override readonly code: AdvisorErrorCode

  constructor(message: string, code: AdvisorErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AdvisorError'
    this.code = code
  }
}
