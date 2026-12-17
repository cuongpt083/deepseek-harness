/**
 * Browser-safe durable vocabulary for context optimization decisions.
 * @module @deepseek-ai/dsh-context-optimizer/types
 */

import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'

/** Latched optimize/trim policy adopted by a cold decision. */
export interface OptimizerPolicySnapshot {
  /** Whether junk prune and deterministic rewrite were enabled for the decision. */
  optimize: boolean
  /** Whether history trimming was enabled for the decision. */
  trim: boolean
}

/** One deterministic message-content rewrite recorded by an optimizer decision. */
export interface OptimizerRewriteEntry {
  /** Current surface sequence id of the rewritten message. */
  seq: SessionSeq
  /** Exact replacement content blocks, preserving the original message identity. */
  content: ContentBlock[]
}

/** One previously optimized message restored by a later cold decision. */
export interface OptimizerRestoreEntry {
  /** Current surface sequence id of the restored message. */
  seq: SessionSeq
  /** Exact baseline content produced by all non-optimizer projections. */
  content: ContentBlock[]
}

/** Payload of `context/optimize`. */
export interface ContextOptimizeData {
  /** Unique decision identifier. */
  decisionId: string
  /** Cold-cache trigger reason. */
  reason: 'cache-cold'
  /** Stable decision marker recorded with the event. */
  marker: string
  /** Latched optimize/trim policy adopted by this decision. */
  policy: OptimizerPolicySnapshot
  /** Active history-trim anchor sequence id, or null when trimming has no anchor. */
  trimAnchorSeq: SessionSeq | null
  /** Complete active set of surface sequence ids omitted from requests. */
  droppedSeq: SessionSeq[]
  /** Complete active set of deterministic content rewrites. */
  rewritten: OptimizerRewriteEntry[]
  /** Surface messages restored to baseline content by this decision. */
  restored: OptimizerRestoreEntry[]
}

/** Host-only `contextOptimizer` projection state folded from decision events. */
export interface OptimizerProjectionState {
  /** Latest latched optimize/trim policy. */
  readonly latched: OptimizerPolicySnapshot
  /** Latest history-trim anchor sequence id, or null. */
  readonly trimAnchorSeq: SessionSeq | null
  /** Active omitted surface sequence ids. */
  readonly droppedSeq: readonly SessionSeq[]
  /** Active rewritten surface sequence ids. */
  readonly rewrittenSeq: readonly SessionSeq[]
  /** Number of committed optimizer decisions. */
  readonly decisions: number
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Records a complete cold-cache optimizer decision: active drops, deterministic rewrites,
     * restores of superseded optimizer changes, latched policy, and trim anchor.
     * @param data - decision id, marker, policy, anchor, active targets, and restores.
     * @messageProjection
     */
    'context/optimize': ContextOptimizeData
  }
}
