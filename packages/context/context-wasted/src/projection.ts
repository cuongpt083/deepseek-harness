/**
 * Host-only `wastedContext` projection folding marking and drop decisions.
 * @module @deepseek-ai/dsh-context-wasted/projection
 */

import { z as zod } from 'zod'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { WastedContextState } from './types.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSeqArray(value: unknown): value is readonly SessionSeq[] {
  return Array.isArray(value)
    && value.every(item => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0 && !Object.is(item, -0))
}

function isWastedState(value: unknown): value is WastedContextState {
  return isRecord(value) && isSeqArray(value['ids']) && isSeqArray(value['dropped'])
}

const stateSchema = zod.custom<WastedContextState>(isWastedState)

/**
 * Initial projection state for a Session with no wasted-context events.
 * @returns the empty host projection state.
 */
export function emptyWastedContextState(): WastedContextState {
  return { ids: [], dropped: [] }
}

function mergeUnique(existing: readonly SessionSeq[], incoming: readonly SessionSeq[]): SessionSeq[] {
  const seen = new Set<number>(existing)
  const merged = [...existing]
  for (const id of incoming) {
    if (seen.has(id)) continue
    seen.add(id)
    merged.push(id)
  }
  return merged
}

/**
 * Create the host-only projection definition with a live id cap.
 * @param maxIds - maximum retained marked ids (1-500), or a live cap reader.
 * @returns projection definition keyed `wastedContext`.
 */
export function createWastedContextProjection(
  maxIds: number | (() => number),
): ProjectionDefinition<'wastedContext', WastedContextState> {
  const cap = (): number => typeof maxIds === 'function' ? maxIds() : maxIds
  return {
    key: 'wastedContext',
    stateVersion: 1,
    stateSchema,
    init: () => emptyWastedContextState(),
    apply: (state: WastedContextState, event: SessionEvent): WastedContextState => {
      if (event.type === 'context/wasted') {
        const merged = mergeUnique(state.ids, event.data.ids)
        const limit = cap()
        const ids = merged.length > limit ? merged.slice(merged.length - limit) : merged
        if (ids.length === state.ids.length && ids.every((id, index) => id === state.ids[index])) return state
        return { ...state, ids }
      }
      if (event.type === 'context/wasted-drop') {
        const merged = mergeUnique(state.dropped, event.data.droppedSeq)
        if (merged.length === state.dropped.length
          && merged.every((seq, index) => seq === state.dropped[index])) return state
        return { ...state, dropped: merged }
      }
      return state
    },
  }
}
