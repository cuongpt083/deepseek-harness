/**
 * Browser-safe durable vocabulary for graph workflows: the bundle/step types,
 * the `graph-workflow/*` Session event payloads, the `graph-workflow` message
 * source, and the host projection shape.
 *
 * @module @deepseek-ai/dsh-graph-workflow/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-llm/types'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Identifies one graph workflow run. */
export type GraphRunId = Branded<'GraphRunId'>

/** Step kinds declared by a workflow bundle. */
export type GraphStepType = 'task' | 'decision' | 'parallel' | 'join' | 'human' | 'end'

/** Failure handling for a failed step. */
export type GraphOnFail = 'abort' | 'continue'

/** A single declared outgoing edge of a step. */
export interface GraphEdge {
  /** Target step slug. */
  to: string
  /** Optional human-readable routing condition. */
  when?: string
}

/** The supported JSON Schema subset attached to a step's `## Output`. */
export interface GraphOutputSchema {
  /** Expected JSON value type. */
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'
  /** Required object property names. */
  required?: string[]
  /** Per-property schemas for object outputs. */
  properties?: Record<string, GraphOutputSchema>
  /** Permitted literal values. */
  enum?: JsonValue[]
  /** Item schema for array outputs. */
  items?: GraphOutputSchema
  /** Disallows unknown object properties when false. */
  additionalProperties?: false
}

/** One parsed step in a workflow bundle. */
export interface GraphStep {
  /** Step slug, equal to its file stem. */
  slug: string
  /** Step kind. */
  type: GraphStepType
  /** Optional display title. */
  title?: string
  /** Maximum activations before the run fails as non-converging. */
  maxAttempts: number
  /** Failure handling. */
  onFail: GraphOnFail
  /** Declared outgoing edges in file order. */
  edges: GraphEdge[]
  /** Validated output schema, when declared. */
  schema?: GraphOutputSchema
  /** Required normalized quote from the user's answer on a `human` step. */
  userQuote?: string
  /** Step instructions presented to the model. */
  prose: string
}

/** A validated workflow graph definition, also persisted on each run start. */
export interface GraphDefinition {
  /** Workflow name from frontmatter or the bundle slug. */
  name: string
  /** Optional workflow description. */
  description: string
  /** First step slug. */
  start: string
  /** Event budget; the run fails when its event counter exceeds this value. */
  maxEvents: number
  /** Steps keyed by slug. */
  steps: Record<string, GraphStep>
}

/** One bundle parse result, including blocking errors and non-blocking warnings. */
export interface GraphWorkflowBundle extends GraphDefinition {
  /** Blocking validation errors; a non-empty list refuses execution. */
  errors: string[]
  /** Non-blocking validation warnings. */
  warnings: string[]
}

/** Parser and registry defaults applied while loading a bundle. */
export interface GraphParseOptions {
  /** Bundle slug used when frontmatter omits `name`. */
  slug?: string
  /** Strict mode turns missing decision schemas and edges outside the route enum into errors. */
  strict?: boolean
  /** Default `max_events` when the workflow frontmatter omits it. */
  defaultMaxEvents?: number
  /** Default `max_attempts` when a step frontmatter omits it. */
  defaultMaxAttempts?: number
}

/** Per-step run status. */
export type GraphStepStatus = 'queued' | 'focus' | 'waiting' | 'done' | 'failed' | 'cancelled'

/** Durable step state folded by the engine and projection. */
export interface GraphEngineStepState {
  /** Current step status. */
  status: GraphStepStatus
  /** Number of activations. */
  attempts: number
  /** Activation start time in epoch milliseconds. */
  startedAt?: number
  /** Completion time in epoch milliseconds. */
  finishedAt?: number
  /** Accumulated execution duration in milliseconds. */
  durationMs: number
  /** Outputs recorded for completed attempts. */
  outputs: JsonValue[]
  /** Branches that arrived at a join since its last activation. */
  arrived: string[]
  /** Branches recorded at the join's most recent activation. */
  lastArrived: string[]
}

/** Pure engine state for one graph run. */
export interface GraphEngineState {
  /** Workflow name. */
  workflowName: string
  /** Pinned graph hash. */
  graphHash: string
  /** Run status owned by the engine. */
  status: 'running' | 'done' | 'failed'
  /** Active step slugs (`focus` and `waiting` joins). */
  active: string[]
  /** Failed step slugs in failure order. */
  failedSteps: string[]
  /** Monotonic event counter. */
  events: number
  /** Event ceiling from the workflow definition. */
  maxEvents: number
  /** Per-step states keyed by slug. */
  steps: Record<string, GraphEngineStepState>
  /** Failure or cancellation reason recorded by the engine. */
  cancellationReason?: string
}

/** Error codes emitted by the pure engine and registry. */
export type GraphWorkflowErrorCode =
  | 'bad_step'
  | 'not_active'
  | 'join_waiting'
  | 'schema_mismatch'
  | 'missing_route'
  | 'routing_violation'
  | 'missing_reason'
  | 'graph_changed'
  | 'invalid_user_quote'
  | 'step_rejected'
  | 'premature_human_output'
  | 'human_wait'
  | 'bad_ref'
  | 'not_found'
  | 'bundle_invalid'
  | 'run_active'
  | 'no_run'
  | 'invalid_args'
  | 'stuck'
  | 'max_turns'
  | 'max_events'
  | 'disabled'
  | 'bundle_not_loaded'

/** Reason a binding was paused. */
export type GraphPauseReason = 'stuck' | 'max_turns' | 'graph_changed' | 'human_wait'

/** Terminal status recorded by `graph-workflow/run-ended`. */
export type GraphRunEndStatus = 'done' | 'failed' | 'cancelled'

/** Kind of message injected for a graph step. */
export type GraphWorkflowMessageEvent = 'step' | 'engine-error' | 'user-answer'

/** Source attached to model-visible graph workflow user messages. */
export interface GraphWorkflowMessageSource {
  kind: 'graph-workflow'
  runId: GraphRunId
  step: string
  attempt: number
  event: GraphWorkflowMessageEvent
}

/** Payload of `graph-workflow/run-start`. */
export interface GraphWorkflowRunStartData {
  runId: GraphRunId
  ref: string
  dir: string
  workflowName: string
  input: JsonValue
  graphHash: string
  startedAt: string
  /** Complete definition snapshot used to rebuild and drive the run after restart. */
  graph?: GraphDefinition
}

/** Payload of `graph-workflow/step-start`. */
export interface GraphWorkflowStepStartData {
  runId: GraphRunId
  step: string
  attempt: number
  turn: number
}

/** Payload of `graph-workflow/step-done`. */
export interface GraphWorkflowStepDoneData {
  runId: GraphRunId
  step: string
  output: JsonValue
  route?: string
  reason?: string
  durationMs: number
}

/** Payload of `graph-workflow/step-failed`. */
export interface GraphWorkflowStepFailedData {
  runId: GraphRunId
  step: string
  reason: string
  code?: GraphWorkflowErrorCode
  output?: JsonValue
}

/** Payload of `graph-workflow/step-rejected`. */
export interface GraphWorkflowStepRejectedData {
  runId: GraphRunId
  step: string
  code: GraphWorkflowErrorCode
  message: string
  attempt: number
}

/** Payload of `graph-workflow/run-resumed`. */
export interface GraphWorkflowRunResumedData {
  runId: GraphRunId
  step?: string
}

/** Payload of `graph-workflow/run-paused`. */
export interface GraphWorkflowRunPausedData {
  runId: GraphRunId
  reason: GraphPauseReason
}

/** Payload of `graph-workflow/graph-change-accepted`. */
export interface GraphWorkflowGraphChangeAcceptedData {
  runId: GraphRunId
  graphHash: string
  /** Updated definition snapshot when the accepting caller supplied the new bundle. */
  graph?: GraphDefinition
}

/** Payload of `graph-workflow/human-answer`. */
export interface GraphWorkflowHumanAnswerData {
  runId: GraphRunId
  answer: string
  receivedSeq: SessionSeq
}

/** Payload of `graph-workflow/human-opened`. */
export interface GraphWorkflowHumanOpenedData {
  runId: GraphRunId
  step: string
}

/** Payload of `graph-workflow/premature-human-output`. */
export interface GraphWorkflowPrematureHumanOutputData {
  runId: GraphRunId
  step: string
}

/** Payload of `graph-workflow/run-ended`. */
export interface GraphWorkflowRunEndedData {
  runId: GraphRunId
  status: GraphRunEndStatus
  reason?: string
  failedSteps?: string[]
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /**
     * Model-visible graph workflow step content, retried engine errors, or
     * answered human steps.
     * @persistenceAttribution
     */
    'graph-workflow': GraphWorkflowMessageSource
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Opens the single graph workflow binding and run for this Session.
     * @param data - run identity, bundle ref and directory, pinned hash, and input.
     */
    'graph-workflow/run-start': GraphWorkflowRunStartData
    /**
     * Announces that the engine activated one step and a model step will handle it.
     * @param data - run, step slug, activation attempt, and owning turn.
     */
    'graph-workflow/step-start': GraphWorkflowStepStartData
    /**
     * Completes one step with its validated output and chosen route.
     * @param data - run, step, output, route/reason, and elapsed duration.
     */
    'graph-workflow/step-done': GraphWorkflowStepDoneData
    /**
     * Fails one step and applies its `on_fail` policy.
     * @param data - run, step, failure reason, optional code and output.
     */
    'graph-workflow/step-failed': GraphWorkflowStepFailedData
    /**
     * Rejects a model result before any run state changes.
     * @param data - run, step, engine error code and verbatim message, and attempt.
     */
    'graph-workflow/step-rejected': GraphWorkflowStepRejectedData
    /**
     * Resets driver wait and retry counters while keeping completed steps.
     * @param data - run identity and optional step hint.
     */
    'graph-workflow/run-resumed': GraphWorkflowRunResumedData
    /**
     * Pauses the binding without closing the run.
     * @param data - run identity and pause reason.
     */
    'graph-workflow/run-paused': GraphWorkflowRunPausedData
    /**
     * Explicitly re-pins a changed graph and resumes progress.
     * @param data - run identity and the accepted graph hash.
     */
    'graph-workflow/graph-change-accepted': GraphWorkflowGraphChangeAcceptedData
    /**
     * Records one user answer, queued until a human step consumes it exactly once.
     * @param data - run, answer text, and receiving Sequence.
     */
    'graph-workflow/human-answer': GraphWorkflowHumanAnswerData
    /**
     * Marks that a human step opened and may consume a queued answer.
     * @param data - run identity and human step slug.
     */
    'graph-workflow/human-opened': GraphWorkflowHumanOpenedData
    /**
     * Records model output produced before the human answer existed.
     * @param data - run identity and human step slug.
     */
    'graph-workflow/premature-human-output': GraphWorkflowPrematureHumanOutputData
    /**
     * Closes the binding and run with a terminal status.
     * @param data - run identity, terminal status, reason, and failed steps.
     */
    'graph-workflow/run-ended': GraphWorkflowRunEndedData
  }
}

/** Binding between one Session and its single active run. */
export interface GraphWorkflowBinding {
  runId: GraphRunId
  ref: string
  dir: string
  workflowName: string
  input: JsonValue
  graphHash: string
  startedAt: string
}

/** Projected driver and engine state for the latest run. */
export interface GraphWorkflowRunState {
  runId: GraphRunId
  status: 'running' | GraphRunEndStatus
  failedSteps: string[]
  engine: GraphEngineState | null
  graphHash: string
  graph: GraphDefinition | null
  paused: GraphPauseReason | null
  pending: boolean
  awaiting: string | null
  awaitingTurn: number | null
  retries: number
  turns: number
  announced: Record<string, number>
  humanStep: string | null
  humanAnswer: string | null
  humanAnswers: { answer: string; receivedSeq: number }[]
  prematureStep: string | null
  prematureCount: number
  startedAt: string
  lastRoute?: string
  lastDecisionReason?: string
  endReason?: string
}

/** Host projection state folded from `graph-workflow/*` events. */
export interface GraphWorkflowProjectionState {
  binding: GraphWorkflowBinding | null
  run: GraphWorkflowRunState | null
  graph: GraphDefinition | null
}

export type { WorkflowMeta, WorkflowResultInfo, WorkflowRunId, WorkflowRunInfo } from './workflow-types.ts'
