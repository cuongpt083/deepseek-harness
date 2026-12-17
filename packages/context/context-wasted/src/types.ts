/**
 * Browser-safe durable vocabulary for wasted-context marking and cold-cache drops.
 * @module @deepseek-ai/dsh-context-wasted/types
 */

import type { SessionSeq } from '@deepseek-ai/dsh-session/types'

/** Host-only `wastedContext` projection state. */
export interface WastedContextState {
  /** Marked tool-result sequence ids, deduplicated and capped. */
  readonly ids: readonly SessionSeq[]
  /** Surface sequence ids already emitted in a drop decision. */
  readonly dropped: readonly SessionSeq[]
}

/** Payload of `context/wasted`. */
export interface ContextWastedData {
  /** Marked tool-result sequence ids. */
  ids: SessionSeq[]
  /** Optional reason supplied by the model. */
  reason?: string
  /** ISO timestamp when the mark was recorded. */
  at: string
}

/** Payload of `context/wasted-drop`. */
export interface ContextWastedDropData {
  /** Unique decision identifier. */
  decisionId: string
  /** Current surface sequence ids removed by this decision, sorted ascending. */
  droppedSeq: SessionSeq[]
  /** Cold-cache trigger reason. */
  reason: 'cache-cold'
  /** Stable decision marker recorded with the event. */
  marker: string
}

/** Machine-routable wasted-context failure codes. */
export type ContextWastedErrorCode = 'invalid_args' | 'context_wasted_empty'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Marks tool call/result ids as absorbed wasted context.
     * @param data - sequence ids, optional reason, and recording timestamp.
     */
    'context/wasted': ContextWastedData
    /**
     * Drops marked call/result pairs from derived requests when the prompt cache is cold.
     * @param data - decision id, dropped surface sequence ids, cold-cache reason, and marker.
     * @messageProjection
     */
    'context/wasted-drop': ContextWastedDropData
  }
}
