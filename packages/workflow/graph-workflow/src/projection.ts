/**
 * Host-only `graphWorkflow` projection folding `graph-workflow/*` Session
 * events into the bound run and its driver state.
 *
 * @module @deepseek-ai/dsh-graph-workflow/projection
 */

import { z as zod } from 'zod'
import type { SessionEvent, SessionSeqCursor } from '@deepseek-ai/dsh-session'
import {
  closeEngineState,
  completeStep,
  startRun,
} from './engine.ts'
import type {
  GraphEngineState,
  GraphEngineStepState,
  GraphWorkflowProjectionState,
  GraphWorkflowRunState,
  GraphStepStatus,
} from './types.ts'

const jsonValueSchema = zod.json()

const rawProjectionSchema = zod.object({
  binding: zod.object({
    runId: zod.string().min(1),
    ref: zod.string(),
    dir: zod.string(),
    workflowName: zod.string(),
    input: jsonValueSchema,
    graphHash: zod.string(),
    startedAt: zod.string(),
  }).nullable(),
  run: zod.object({
    runId: zod.string().min(1),
    status: zod.enum(['running', 'done', 'failed', 'cancelled']),
    failedSteps: zod.array(zod.string()),
    engine: jsonValueSchema.nullable(),
    graphHash: zod.string(),
    graph: jsonValueSchema.nullable(),
    paused: zod.enum(['stuck', 'max_turns', 'graph_changed', 'human_wait']).nullable(),
    pending: zod.boolean(),
    awaiting: zod.string().nullable(),
    awaitingTurn: zod.number().int().nullable(),
    retries: zod.number().int().nonnegative(),
    turns: zod.number().int().nonnegative(),
    announced: zod.record(zod.string(), zod.number().int().nonnegative()),
    humanStep: zod.string().nullable(),
    humanAnswer: zod.string().nullable(),
    humanAnswers: zod.array(zod.object({
      answer: zod.string(),
      receivedSeq: zod.number().int().nonnegative(),
    })),
    prematureStep: zod.string().nullable(),
    prematureCount: zod.number().int().nonnegative(),
    startedAt: zod.string(),
    lastRoute: zod.string().optional(),
    lastDecisionReason: zod.string().optional(),
    endReason: zod.string().optional(),
  }).nullable(),
  graph: jsonValueSchema.nullable(),
})

/** Whether a persisted value structurally matches the projection state. */
function isProjectionState(value: unknown): value is GraphWorkflowProjectionState {
  return rawProjectionSchema.safeParse(value).success
}

/** Validates persisted graph workflow projection state. */
const projectionStateSchema = zod.custom<GraphWorkflowProjectionState>(isProjectionState)

/**
 * Empty fold state for a Session with no graph workflow events.
 * @returns the initial projection state.
 */
export function emptyProjectionState(): GraphWorkflowProjectionState {
  return { binding: null, run: null, graph: null }
}

/** Fresh durable step state for a fallback run without a definition snapshot. */
function freshStepState(): GraphEngineStepState {
  return { status: 'queued', attempts: 0, durationMs: 0, outputs: [], arrived: [], lastArrived: [] }
}

/** Fallback engine state when a log lacks the optional definition snapshot. */
function fallbackEngine(run: GraphWorkflowRunState): GraphEngineState {
  return run.engine ?? {
    workflowName: run.graph?.name ?? '',
    graphHash: run.graphHash,
    status: 'running',
    active: [],
    failedSteps: run.failedSteps,
    events: 0,
    maxEvents: 0,
    steps: {},
  }
}

/** Clone only when a handler will mutate the state. */
function mutable(state: GraphWorkflowProjectionState): GraphWorkflowProjectionState {
  return structuredClone(state)
}

/** Match the active run id, if any. */
function sameRun(run: GraphWorkflowRunState | null, runId: string): run is GraphWorkflowRunState {
  return run !== null && run.runId === runId
}

/** Mark a step state status/attempts from a step-start announcement. */
function announceStep(
  run: GraphWorkflowRunState,
  step: string,
  attempt: number,
  turn: number,
): void {
  const engine = fallbackEngine(run)
  const current = engine.steps[step] ?? freshStepState()
  engine.steps[step] = {
    ...current,
    status: 'focus',
    attempts: Math.max(current.attempts, attempt),
    startedAt: current.startedAt ?? 0,
  }
  if (!engine.active.includes(step)) engine.active.push(step)
  run.engine = engine
  run.announced[step] = attempt
  run.awaiting = step
  run.awaitingTurn = turn
  run.pending = true
  run.turns += 1
}

/** Apply one graph-workflow event to the projection state. */
function applyEvent(
  state: GraphWorkflowProjectionState,
  event: SessionEvent,
): GraphWorkflowProjectionState {
  switch (event.type) {
    case 'graph-workflow/run-start': {
      const data = event.data
      const next = mutable(state)
      next.binding = {
        runId: data.runId,
        ref: data.ref,
        dir: data.dir,
        workflowName: data.workflowName,
        input: data.input,
        graphHash: data.graphHash,
        startedAt: data.startedAt,
      }
      next.graph = data.graph ?? null
      const engine = data.graph === undefined
        ? null
        : startRun(data.graph, data.graphHash, event.time)
      next.run = {
        runId: data.runId,
        status: 'running',
        failedSteps: [],
        engine,
        graphHash: data.graphHash,
        graph: data.graph ?? null,
        paused: null,
        pending: false,
        awaiting: null,
        awaitingTurn: null,
        retries: 0,
        turns: 0,
        announced: {},
        humanStep: null,
        humanAnswer: null,
        humanAnswers: [],
        prematureStep: null,
        prematureCount: 0,
        startedAt: data.startedAt,
      }
      return next
    }
    case 'graph-workflow/step-start': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      announceStep(run, data.step, data.attempt, data.turn)
      return next
    }
    case 'graph-workflow/step-done': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      let engine = fallbackEngine(run)
      let route: string | undefined
      let reason: string | undefined
      if (run.graph !== null) {
        try {
          const result = completeStep(engine, run.graph, {
            step: data.step,
            output: data.output,
            hasOutput: true,
            ...data.route === undefined ? {} : { route: data.route },
            ...data.reason === undefined ? {} : { reason: data.reason },
            now: event.time,
          })
          engine = result.state
          route = result.route
          reason = result.reason
        } catch (error: unknown) {
          void error
          // A malformed durable event cannot mutate projected progress.
        }
      } else {
        engine = structuredClone(engine)
        const current = engine.steps[data.step] ?? freshStepState()
        engine.steps[data.step] = {
          ...current,
          status: 'done',
          finishedAt: event.time,
          durationMs: current.durationMs + data.durationMs,
          outputs: [...current.outputs, data.output],
        }
        engine.active = engine.active.filter(item => item !== data.step)
        if (engine.active.length === 0) engine.status = 'done'
        if (engine.failedSteps.length === 0) engine.failedSteps = [...run.failedSteps]
        engine.failedSteps = [...new Set([...engine.failedSteps, ...run.failedSteps])]
      }
      run.engine = engine
      run.status = engine.status === 'running' ? 'running' : engine.status
      const mergedRoute = route ?? data.route
      const mergedReason = reason ?? data.reason
      if (mergedRoute !== undefined) run.lastRoute = mergedRoute
      if (mergedReason !== undefined) run.lastDecisionReason = mergedReason
      run.pending = false
      run.awaiting = null
      run.awaitingTurn = null
      run.retries = 0
      if (run.humanStep === data.step) {
        run.humanStep = null
        run.humanAnswer = null
      }
      return next
    }
    case 'graph-workflow/step-failed': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      let engine = fallbackEngine(run)
      if (run.graph !== null) {
        try {
          const result = completeStep(engine, run.graph, {
            step: data.step,
            fail: true,
            ...data.reason.length > 0 ? { failReason: data.reason } : {},
            ...data.output === undefined ? {} : { output: data.output, hasOutput: true },
            now: event.time,
          })
          engine = result.state
        } catch (error: unknown) {
          void error
          // Keep projected progress when a durable failure event cannot replay.
        }
      } else {
        engine = structuredClone(engine)
        const current = engine.steps[data.step] ?? freshStepState()
        engine.steps[data.step] = {
          ...current,
          status: 'failed',
          finishedAt: event.time,
          durationMs: current.durationMs + Math.max(0, event.time - (current.startedAt ?? event.time)),
          outputs: data.output === undefined ? current.outputs : [...current.outputs, data.output],
        }
        engine.active = engine.active.filter(item => item !== data.step)
        if (!engine.failedSteps.includes(data.step)) engine.failedSteps.push(data.step)
        if (engine.active.length === 0) engine.status = 'done'
      }
      run.engine = engine
      run.failedSteps = [...new Set([...engine.failedSteps, ...run.failedSteps])]
      run.status = engine.status === 'running' ? 'running' : engine.status
      run.pending = false
      run.awaiting = null
      run.awaitingTurn = null
      run.retries = 0
      if (run.humanStep === data.step) {
        run.humanStep = null
        run.humanAnswer = null
      }
      return next
    }
    case 'graph-workflow/step-rejected': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      run.retries += 1
      run.pending = true
      return next
    }
    case 'graph-workflow/run-resumed': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      run.pending = false
      run.awaiting = null
      run.awaitingTurn = null
      run.retries = 0
      run.turns = 0
      run.paused = null
      run.announced = {}
      return next
    }
    case 'graph-workflow/run-paused': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      run.paused = data.reason
      run.pending = false
      run.awaiting = null
      run.awaitingTurn = null
      return next
    }
    case 'graph-workflow/graph-change-accepted': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      run.graphHash = data.graphHash
      if (next.binding !== null) next.binding.graphHash = data.graphHash
      if (data.graph !== undefined) {
        run.graph = data.graph
        next.graph = data.graph
      }
      run.paused = null
      run.pending = false
      run.awaiting = null
      run.awaitingTurn = null
      run.retries = 0
      run.announced = {}
      return next
    }
    case 'graph-workflow/human-answer': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      if (run.humanStep !== null && run.humanAnswer === null) {
        run.humanAnswer = data.answer
        if (run.paused === 'human_wait') run.paused = null
        run.awaiting = run.humanStep
        run.awaitingTurn = null
        run.pending = true
      } else {
        run.humanAnswers.push({ answer: data.answer, receivedSeq: data.receivedSeq })
      }
      return next
    }
    case 'graph-workflow/human-opened': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      run.humanStep = data.step
      if (run.humanAnswer === null && run.humanAnswers.length > 0) {
        const queued = run.humanAnswers.shift()
        if (queued !== undefined) run.humanAnswer = queued.answer
      }
      return next
    }
    case 'graph-workflow/premature-human-output': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      run.prematureStep = data.step
      run.prematureCount += 1
      return next
    }
    case 'graph-workflow/run-ended': {
      const data = event.data
      if (!sameRun(state.run, data.runId)) return state
      const next = mutable(state)
      const run = next.run
      if (run === null) return state
      run.status = data.status
      if (data.reason !== undefined) run.endReason = data.reason
      if (data.failedSteps !== undefined) {
        run.failedSteps = [...new Set([...run.failedSteps, ...data.failedSteps])]
      }
      if (run.engine !== null) {
        run.engine = closeEngineState(run.engine, data.status)
        run.failedSteps = [...new Set([...run.failedSteps, ...run.engine.failedSteps])]
      }
      next.binding = null
      run.paused = null
      run.pending = false
      run.awaiting = null
      run.awaitingTurn = null
      run.humanStep = null
      run.humanAnswer = null
      run.humanAnswers = []
      return next
    }
    default:
      return state
  }
}

/**
 * Pure projection fold for `graph-workflow/*` events.
 * @param state - state covering prior events.
 * @param event - next committed Session event.
 * @returns next state, or the same reference for unrelated events.
 */
export function applyGraphWorkflowEvent(
  state: GraphWorkflowProjectionState,
  event: SessionEvent,
): GraphWorkflowProjectionState {
  if (!event.type.startsWith('graph-workflow/')) return state
  return applyEvent(state, event)
}

/** Definition of the host-only `graphWorkflow` Session projection unit. */
export const graphWorkflowProjection = {
  key: 'graphWorkflow',
  stateVersion: 1,
  stateSchema: projectionStateSchema,
  init: (): GraphWorkflowProjectionState => emptyProjectionState(),
  apply: applyGraphWorkflowEvent,
} as const

/** Projection state version used by persisted caches. */
export const GRAPH_WORKFLOW_PROJECTION_VERSION = graphWorkflowProjection.stateVersion

/** Shape of a projection cursor, re-exported for host readers. */
export type GraphProjectionCursor = SessionSeqCursor

/**
 * Map projected step slugs to their statuses.
 * @param state - graph workflow projection state.
 * @returns step statuses keyed by slug.
 */
export function projectedStepStatuses(state: GraphWorkflowProjectionState): Record<string, GraphStepStatus> {
  const out: Record<string, GraphStepStatus> = {}
  for (const [slug, step] of Object.entries(state.run?.engine?.steps ?? {})) out[slug] = step.status
  return out
}
