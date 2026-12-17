/**
 * Host-only `contextOptimizer` projection folding complete decision events.
 * @module @deepseek-ai/dsh-context-optimizer/projection
 */

import { z as zod } from 'zod'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { OptimizerPolicySnapshot, OptimizerProjectionState } from './types.ts'

const policySchema: zod.ZodType<OptimizerPolicySnapshot> = zod.object({
  optimize: zod.boolean(),
  trim: zod.boolean(),
}).strict()

const seqSchema = zod.number().int().nonnegative().refine(value => !Object.is(value, -0)).transform(SessionSeq)

const stateSchema: zod.ZodType<OptimizerProjectionState> = zod.object({
  latched: policySchema,
  trimAnchorSeq: seqSchema.nullable(),
  droppedSeq: zod.array(seqSchema),
  rewrittenSeq: zod.array(seqSchema),
  decisions: zod.number().int().nonnegative(),
}).strict()

/**
 * Initial host projection state before any optimizer decision.
 * @returns empty latched defaults and active sets.
 */
export function emptyOptimizerState(): OptimizerProjectionState {
  return {
    latched: { optimize: false, trim: false },
    trimAnchorSeq: null,
    droppedSeq: [],
    rewrittenSeq: [],
    decisions: 0,
  }
}

/** Host-only optimizer decision projection. */
export const contextOptimizerProjection: ProjectionDefinition<'contextOptimizer', OptimizerProjectionState> = {
  key: 'contextOptimizer',
  stateVersion: 1,
  stateSchema,
  init: emptyOptimizerState,
  apply: (state: OptimizerProjectionState, event: SessionEvent): OptimizerProjectionState => {
    if (event.type !== 'context/optimize') return state
    const data = event.data
    return {
      latched: { optimize: data.policy.optimize, trim: data.policy.trim },
      trimAnchorSeq: data.trimAnchorSeq,
      droppedSeq: [...data.droppedSeq],
      rewrittenSeq: data.rewritten.map(entry => entry.seq),
      decisions: state.decisions + 1,
    }
  },
}
