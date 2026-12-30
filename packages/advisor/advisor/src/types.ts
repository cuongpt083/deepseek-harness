/**
 * Browser-safe durable vocabulary for advisors: event payloads, ledger and
 * projection types, the `advisor` message source, and request purpose merge.
 *
 * @module @deepseek-ai/dsh-advisor/types
 */

import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm/types'
import type { AdvisorConsultId } from './error.ts'

/** Whether the advisor answers coding questions or brainstorm discussions. */
export type AdvisorMode = 'coding' | 'brainstorm'

/** Policy controlling which admission rules and ledger closure apply. */
export type AdvisorReviewPolicy = 'legacy' | 'evidence'

/** Explicit ledger verdict returned by the reviewer. */
export type AdvisorVerdict = 'proceed' | 'revise' | 'stop'

/** One done-when criterion in an output-template ledger. */
export interface AdvisorDoneWhen {
  /** Criterion text. */
  text: string
  /** How the criterion can be verified. */
  check: string
  /** Whether the advisor has marked the criterion met. */
  status: 'open' | 'met' | 'unknown'
}

/** Proposed closure of one previously open finding. */
export interface AdvisorClosure {
  /** Hash id of the previously open finding. */
  id: string
  /** Evidence justifying closure. */
  evidence: string
}

/** Durable advisor ledger snapshot. */
export interface AdvisorLedger {
  /** Latest explicit verdict, when the response carried one. */
  verdict?: AdvisorVerdict
  /** Open must-fix findings, replaced by each new advisory response. */
  must_fix: string[]
  /** Open verification findings, replaced by each new advisory response. */
  verify: string[]
  /** Session-wide things to avoid, accumulated case-insensitively. */
  do_not: string[]
  /** Session-wide pitfalls, accumulated case-insensitively. */
  pitfalls: string[]
  /** Output-template goal when declared. */
  goal?: string
  /** Output-template definition-of-done items. */
  done_when?: AdvisorDoneWhen[]
  /** Output-template steps, when declared. */
  steps?: string[]
  /** Output-template unverified assumptions, when declared. */
  unverified?: string[]
  /** Proposed closures from the latest evidence response. */
  closed: AdvisorClosure[]
  /** Whether the latest advisory response says the executor must wait for a user decision. */
  awaiting_user?: boolean
  /** Timestamp of the last ledger update. */
  updatedAt?: string
  /** Next advisory checkpoint expression from the latest response. */
  next_checkpoint?: string
}

/** File tree snapshot used by evidence and review approval. */
export type AdvisorManifest = {
  /** Absolute project root. */
  root: string
  /** Current HEAD commit, or null for an unborn branch. */
  head: string | null
  /** Changed path to blob hash, or `unknown` when the tree cannot be trusted. */
  paths: Record<string, string> | 'unknown'
} | 'unknown'

/** Coverage of fully reviewed file blobs accumulated across reviews. */
export interface AdvisorCoverage {
  /** Project root the coverage belongs to. */
  root: string
  /** Path to reviewed blob hash. */
  files: Record<string, string>
}

/** Parsed advisory checkpoint expression. */
export type AdvisorCheckpointSpec =
  | { kind: 'before_write'; arg: string }
  | { kind: 'after_exec'; arg: string }
  | { kind: 'after_steps'; arg: number }

/** One recorded advisor nudge decision. */
export interface AdvisorNudgeData {
  /** Nudge category. */
  kind: 'coding_result' | 'first' | 'reconsult' | 'discussion' | 'unreviewed_change'
  /** Exact model-visible text delivered for this nudge. */
  text: string
  /** Stable marker identifying the nudge instance. */
  marker: string
}

/** One recorded gate decision. */
export interface AdvisorGateData {
  /** Which gate decided. */
  kind: 'done' | 'commit' | 'goal'
  /** Gate decision; only block is recorded as a durable steered gate. */
  decision: 'block'
  /** Exact model-visible message. */
  message: string
  /** Open findings listed by a done gate. */
  findings?: string[]
  /** Machine reason code, such as advisor_review_required. */
  reason?: string
}

/** One question-answer pair retained for UI inspection. */
export interface AdvisorHistoryEntry {
  /** Truncated question focus. */
  focus: string
  /** Truncated response text. */
  response: string
  /** Consulting model id. */
  model: string
  /** Response timestamp. */
  time: string
}

/** Information about the latest successful advisory consult. */
export interface AdvisorLastConsult {
  /** Consulting model id. */
  model: string
  /** Truncated focus. */
  focus: string
  /** Consult timestamp. */
  time: string
  /** Advice result without the trailing JSON block. */
  result: string
}

/** Durable review record written under the evidence policy. */
export interface AdvisorReviewRecord {
  /** Review identifier. */
  reviewId: string
  /** Scope digest reviewed. */
  scopeDigest: string
  /** Explicit verdict, or null when absent. */
  verdict: AdvisorVerdict | null
  /** Whether all approval conditions passed. */
  approved: boolean
  /** Verbatim rejection reasons. */
  reasons: string[]
  /** Manifest before the consult, or unknown. */
  manifestBefore: AdvisorManifest
  /** Manifest after the consult, or unknown. */
  manifestAfter: AdvisorManifest
  /** Process boot id that produced the review. */
  bootId: string
  /** Review policy that produced the record. */
  policy: AdvisorReviewPolicy
  /** Advisor epoch that produced the review. */
  epoch: number
  /** Goal digest reviewed, when available. */
  goalDigest?: string
  /** Accumulated reviewed blob coverage. */
  coverage: AdvisorCoverage
  /** Open finding ids at review time. */
  openFindings: string[]
}

/** Durable one-shot user approval grant. */
export interface AdvisorUserApproval {
  /** Grant identifier. */
  approvalId: string
  /** Manifest the grant covers, or unknown. */
  manifest: AdvisorManifest
  /** Action class the grant covers. */
  actionClass: string
  /** Exact target key supplied by the gate. */
  targetKey: string
  /** Process boot id that produced the grant. */
  bootId: string
  /** Grant kind. */
  grant: 'allowed-once'
  /** Call key that consumed the grant, when consumed. */
  consumedBy?: string
}

/** One projected advisor tool note. */
export interface AdvisorToolNote {
  /** Note identifier. */
  noteId: string
  /** Target tool/result surface sequence. */
  targetSeq: SessionSeq
  /** Note source category. */
  kind: 'stuck' | 'checkpoint' | 'mid-run'
  /** Exact appended note text. */
  text: string
}

/** Pending consult prompt retained while its result is in flight. */
export interface AdvisorPendingPrompt {
  /** Consult identifier. */
  consultId: string
  /** Scope digest for the consult. */
  scopeDigest: string
  /** Optional focus question. */
  focus?: string
  /** Requested files. */
  files: string[]
  /** Consulting provider route. */
  provider: string
  /** Consulting model id. */
  model: string
  /** Exact reviewer user prompt text. */
  prompt: string
  /** Evidence text included in the prompt, when any. */
  evidenceText?: string
  /** Transcript message count at prompt time. */
  transcriptCount: number
}

/** Host-only advisor projection state folded from `advisor/*` events. */
export interface AdvisorProjectionState {
  /** Current preset name; empty means disabled. */
  preset: string
  /** Current consult mode. */
  mode: AdvisorMode
  /** Optional reasoning effort override. */
  reasoningEffort?: string
  /** Configuration epoch incremented by preset and mode changes. */
  epoch: number
  /** Successful consults used across the session. */
  used: number
  /** Successful consults used in the current human turn. */
  turnUsed: number
  /** Whether insufficient_context already declined early once. */
  declinedEarly: boolean
  /** Whether the user explicitly requested an advisor call. */
  userRequested: boolean
  /** Working steps since the latest advisor call. */
  workSteps: number
  /** Cumulative working steps across the session. */
  cumulativeSteps: number
  /** Whether a successful consult happened since the latest human prompt. */
  consultedInRun: boolean
  /** Distinct written files since the latest advisor call. */
  writtenFiles: string[]
  /** Current merged ledger. */
  ledger: AdvisorLedger
  /** Fired checkpoint keys for the current consult cycle. */
  checkpointFired: Record<string, boolean>
  /** Durable tool notes, capped at 60. */
  notes: AdvisorToolNote[]
  /** Stuck call sequences, capped at 50. */
  stuckIds: number[]
  /** Question-answer history, capped at 6. */
  history: AdvisorHistoryEntry[]
  /** Latest successful consult summary. */
  lastConsult: AdvisorLastConsult | null
  /** Current review record, if one was written. */
  review: AdvisorReviewRecord | null
  /** Latest gate decision. */
  gate: AdvisorGateData | null
  /** Pending gate kind awaiting a successful consult. */
  pendingGate: 'done' | 'commit' | 'goal' | null
  /** Durable user approval grants. */
  approvals: AdvisorUserApproval[]
  /** Concluded evidence scopes, capped at 20. */
  concluded: string[]
  /** Latest nudge record. */
  lastNudge: AdvisorNudgeData | null
  /** In-flight prompt metadata keyed by consult id. */
  pendingPrompts: Record<string, AdvisorPendingPrompt>
}

/** Payload of `advisor/session`. */
export interface AdvisorSessionData {
  preset: string
  mode: AdvisorMode
  reasoningEffort?: string
  epoch: number
}

/** Payload of `advisor/mode`. */
export interface AdvisorModeData {
  mode: AdvisorMode
  epoch: number
}

/** Payload of `advisor/reset`. */
export interface AdvisorResetData {
  reason: 'transcript'
  previousCount: number
  count: number
}

/** Payload of `advisor/consult-prompt`. */
export interface AdvisorConsultPromptData extends AdvisorPendingPrompt {
  /** Consult identifier. */
  consultId: AdvisorConsultId
}

/** Payload of `advisor/consult-result`. */
export interface AdvisorConsultResultData {
  consultId: AdvisorConsultId
  ok: boolean
  response?: string
  verdict?: AdvisorVerdict
  ledgerJson?: JsonValue
  evidenceBefore?: AdvisorManifest
  evidenceAfter?: AdvisorManifest
  errorCode?: string
  failureCode?: string
}

/** Payload of `advisor/consult-declined`. */
export interface AdvisorConsultDeclinedData {
  code: string
  scopeDigest?: string
  focus?: string
  reason?: string
}

/** Payload of `advisor/ledger`. */
export interface AdvisorLedgerData {
  ledger: AdvisorLedger
  sourceConsultId?: AdvisorConsultId
}

/** Payload of `advisor/review`. */
export interface AdvisorReviewData {
  reviewId: string
  scopeDigest: string
  verdict: AdvisorVerdict | null
  approved: boolean
  reasons: string[]
  manifestBefore: AdvisorManifest
  manifestAfter: AdvisorManifest
  bootId: string
  policy: AdvisorReviewPolicy
  epoch: number
  goalDigest?: string
  coverage: AdvisorCoverage
}

/** Payload of `advisor/user-approval`. */
export interface AdvisorUserApprovalData {
  approvalId: string
  manifest: AdvisorManifest
  actionClass: string
  targetKey: string
  bootId: string
  grant: 'allowed-once'
}

/** Payload of `advisor/user-approval-consumed`. */
export interface AdvisorUserApprovalConsumedData {
  approvalId: string
  callKey: string
}

/** Payload of `advisor/tool-note`. */
export interface AdvisorToolNoteData {
  noteId: string
  targetSeq: SessionSeq
  kind: 'stuck' | 'checkpoint' | 'mid-run'
  text: string
}

/** Payload of `advisor/stuck`. */
export interface AdvisorStuckData {
  callSeq: SessionSeq
  signature: string
  text: string
}

/** Payload of `advisor/checkpoint`. */
export interface AdvisorCheckpointData {
  checkpointId: string
  kind: 'before_write' | 'after_exec' | 'after_steps'
  consultId?: AdvisorConsultId
  fired: boolean
  noteId?: string
}

/** Payload of `advisor/scope-concluded`. */
export interface AdvisorScopeConcludedData {
  scopeDigest: string
}

/** Source attached to model-visible advisor nudges and gate messages. */
export interface AdvisorMessageSource {
  kind: 'advisor'
  marker?: string
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /**
     * Model-visible advisor nudges and gate messages.
     * @persistenceAttribution
     */
    advisor: AdvisorMessageSource & ContextFormed
  }

  interface LlmRequestPurposeMap {
    /** Auxiliary advisor consult request. */
    advisor: true
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Sets the current advisor preset, mode, reasoning effort, and epoch.
     * @param data - preset name, mode, optional effort, and epoch.
     */
    'advisor/session': AdvisorSessionData
    /**
     * Switches the advisor mode and increments its epoch.
     * @param data - new mode and epoch.
     */
    'advisor/mode': AdvisorModeData
    /**
     * Clears transcript-scoped advisor state after the observed transcript shrank while keeping durable
     * ledger, spent count, and approvals.
     * @param data - reset reason, previous message count, and current count.
     */
    'advisor/reset': AdvisorResetData
    /**
     * Records the exact prompt and parameters before a consult model call.
     * @param data - consult id, scope digest, focus, files, provider, model, prompt, evidence, and transcript count.
     */
    'advisor/consult-prompt': AdvisorConsultPromptData
    /**
     * Records the outcome of one consult model call.
     * @param data - consult id, success, response, verdict, parsed ledger, manifests, and error details.
     */
    'advisor/consult-result': AdvisorConsultResultData
    /**
     * Records a refusal before a consult model call.
     * @param data - refusal code, scope digest, focus, and reason.
     */
    'advisor/consult-declined': AdvisorConsultDeclinedData
    /**
     * Replaces the durable advisor ledger snapshot.
     * @param data - complete ledger and optional source consult id.
     */
    'advisor/ledger': AdvisorLedgerData
    /**
     * Records one evidence-policy review evaluation.
     * @param data - review identity, verdict, approval, reasons, manifests, boot, policy, epoch, coverage, and findings.
     */
    'advisor/review': AdvisorReviewData
    /**
     * Records one allowed-once user approval grant bound to a manifest and action class.
     * @param data - approval id, manifest, action class, target key, boot id, and grant.
     */
    'advisor/user-approval': AdvisorUserApprovalData
    /**
     * Marks one durable user approval grant consumed by a call.
     * @param data - approval id and consuming call key.
     */
    'advisor/user-approval-consumed': AdvisorUserApprovalConsumedData
    /**
     * Appends a byte-stable note to an earlier tool/result during message derivation.
     * @param data - note id, target result sequence, kind, and exact text.
     * @messageProjection
     */
    'advisor/tool-note': AdvisorToolNoteData
    /**
     * Records a model-visible pacing or discussion nudge delivered through steer or inject.
     * @param data - nudge kind, exact text, and stable marker.
     */
    'advisor/nudge': AdvisorNudgeData
    /**
     * Records a blocking gate message delivered to the executor.
     * @param data - gate kind, decision, message, findings, and reason code.
     */
    'advisor/gate': AdvisorGateData
    /**
     * Records one detected repeated failure and its call sequence.
     * @param data - stuck call sequence, normalized signature, and note text.
     */
    'advisor/stuck': AdvisorStuckData
    /**
     * Records a fired or cleared parsed advisory checkpoint.
     * @param data - checkpoint id, kind, optional consult id, fired flag, and optional note id.
     */
    'advisor/checkpoint': AdvisorCheckpointData
    /**
     * Records an evidence scope already concluded by the advisor.
     * @param data - concluded scope digest.
     */
    'advisor/scope-concluded': AdvisorScopeConcludedData
  }
}
