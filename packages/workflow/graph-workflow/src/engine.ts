/**
 * Pure graph workflow state machine: activation, join evaluation, step
 * completion, failure policies, graph pinning helpers, and output-schema
 * validation. Every rejection happens before any state changes.
 *
 * @module @deepseek-ai/dsh-graph-workflow/engine
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { GraphWorkflowError } from './error.ts'
import type {
  GraphDefinition,
  GraphEngineState,
  GraphEngineStepState,
  GraphOutputSchema,
  GraphStep,
  GraphStepStatus,
} from './types.ts'

/** Request to complete or fail one focused step. */
export interface GraphStepCompletion {
  /** Step slug being completed. */
  step: string
  /** Parsed output value. */
  output?: JsonValue
  /** Whether an output block was present; defaults to `output !== undefined`. */
  hasOutput?: boolean
  /** Explicit route chosen by the actor. */
  route?: string
  /** Explicit reason for a decision route. */
  reason?: string
  /** Explicit outgoing target overriding output route selection. */
  explicitTarget?: string
  /** Complete the step as failed. */
  fail?: boolean
  /** Failure reason when `fail` is true. */
  failReason?: string
  /** Clock value in epoch milliseconds. */
  now?: number
}

/** Result of a successful or failed step completion transition. */
export interface GraphStepCompletionResult {
  /** Post-transition engine state. */
  state: GraphEngineState
  /** Chosen outgoing route target, when one was selected. */
  route?: string
  /** Recorded decision reason, when one was required. */
  reason?: string
}

/** Create a fresh step state with no activity. */
function freshStepState(): GraphEngineStepState {
  return {
    status: 'queued',
    attempts: 0,
    durationMs: 0,
    outputs: [],
    arrived: [],
    lastArrived: [],
  }
}

/** Activate a non-converging failure on the cloned state. */
function failRun(state: GraphEngineState, reason: string): GraphEngineState {
  for (const [slug, step] of Object.entries(state.steps)) {
    if (step.status === 'focus' || step.status === 'waiting') {
      state.steps[slug] = { ...step, status: 'cancelled' }
    }
  }
  state.status = 'failed'
  state.cancellationReason = reason
  state.active = []
  return state
}

/** Increment the event counter and enforce `maxEvents`. */
function bumpEvent(state: GraphEngineState): GraphEngineState {
  state.events += 1
  if (state.events > state.maxEvents) {
    return failRun(state, `max_events exceeded (max_events=${state.maxEvents})`)
  }
  return state
}

/** Mark an idle running run as done. */
function finishIfIdle(state: GraphEngineState): GraphEngineState {
  if (state.status === 'running' && state.active.length === 0) {
    state.status = 'done'
  }
  return state
}

/** Whether a static path exists from one step to another. */
function canReach(definition: GraphDefinition, from: string, to: string): boolean {
  const seen = new Set<string>()
  const queue = [from]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined || seen.has(current)) continue
    seen.add(current)
    if (current === to) return true
    const step = definition.steps[current]
    if (step === undefined) continue
    for (const edge of step.edges) {
      if (!seen.has(edge.to)) queue.push(edge.to)
    }
  }
  return false
}

/** Active steps other than `joinSlug` that can still reach the join. */
function joinBlockers(state: GraphEngineState, definition: GraphDefinition, joinSlug: string): string[] {
  return state.active
    .filter(slug => slug !== joinSlug && canReach(definition, slug, joinSlug))
    .sort()
}

/** Add an active slug once. */
function addActive(state: GraphEngineState, slug: string): void {
  if (!state.active.includes(slug)) state.active.push(slug)
}

/** Remove an active slug. */
function removeActive(state: GraphEngineState, slug: string): void {
  state.active = state.active.filter(item => item !== slug)
}

/** Activate a join using its accumulated arrivals as the last-activation set. */
function activateJoin(
  state: GraphEngineState,
  definition: GraphDefinition,
  slug: string,
  now: number,
): GraphEngineState {
  const stepState = state.steps[slug] ?? freshStepState()
  const nextAttempts = stepState.attempts + 1
  const step = definition.steps[slug]
  if (step !== undefined && nextAttempts > step.maxAttempts) {
    state.steps[slug] = { ...stepState, attempts: nextAttempts }
    return failRun(state, `not converging (không hội tụ): step "${slug}" exceeded max_attempts ${step.maxAttempts}`)
  }
  state.steps[slug] = {
    ...stepState,
    status: 'focus',
    attempts: nextAttempts,
    startedAt: now,
    arrived: [],
    lastArrived: [...stepState.arrived],
  }
  addActive(state, slug)
  return bumpEvent(state)
}

/** Activate one ordinary step. */
function activateStep(
  state: GraphEngineState,
  definition: GraphDefinition,
  slug: string,
  now: number,
): GraphEngineState {
  const step = definition.steps[slug]
  if (step === undefined) {
    throw new GraphWorkflowError(`bad_step: step "${slug}" does not exist`, 'bad_step')
  }
  const stepState = state.steps[slug] ?? freshStepState()
  const nextAttempts = stepState.attempts + 1
  if (nextAttempts > step.maxAttempts) {
    state.steps[slug] = { ...stepState, attempts: nextAttempts }
    return failRun(state, `not converging (không hội tụ): step "${slug}" exceeded max_attempts ${step.maxAttempts}`)
  }
  state.steps[slug] = {
    ...stepState,
    status: 'focus',
    attempts: nextAttempts,
    startedAt: now,
  }
  addActive(state, slug)
  return bumpEvent(state)
}

/** Enter one target, handling join arrival and blocking. */
function enterTarget(
  state: GraphEngineState,
  definition: GraphDefinition,
  from: string,
  target: string,
  now: number,
): GraphEngineState {
  const step = definition.steps[target]
  if (step === undefined) {
    throw new GraphWorkflowError(`bad_step: step "${target}" does not exist`, 'bad_step')
  }
  if (step.type !== 'join') return activateStep(state, definition, target, now)
  const stepState = state.steps[target] ?? freshStepState()
  const arrived = stepState.arrived.includes(from) ? stepState.arrived : [...stepState.arrived, from]
  state.steps[target] = { ...stepState, status: 'waiting', arrived }
  addActive(state, target)
  state = bumpEvent(state)
  if (state.status !== 'running') return state
  const blockers = joinBlockers(state, definition, target)
  if (blockers.length > 0) return state
  return activateJoin(state, definition, target, now)
}

/** Re-evaluate waiting joins until no join can advance. */
function evaluateJoins(
  state: GraphEngineState,
  definition: GraphDefinition,
  now: number,
): GraphEngineState {
  let progressed = true
  while (progressed && state.status === 'running') {
    progressed = false
    const waiting = Object.keys(state.steps)
      .filter(slug => state.steps[slug]?.status === 'waiting')
      .sort()
    for (const slug of waiting) {
      if (state.steps[slug]?.status !== 'waiting') continue
      if (joinBlockers(state, definition, slug).length > 0) continue
      state = activateJoin(state, definition, slug, now)
      progressed = true
      if (state.status !== 'running') break
    }
  }
  return state
}

/**
 * Create the initial engine state for a fresh run with every step queued.
 * @param definition - validated workflow graph.
 * @param graphHash - pinned graph hash.
 * @returns initial state before activating the start step.
 */
export function createInitialState(definition: GraphDefinition, graphHash: string): GraphEngineState {
  const steps: Record<string, GraphEngineStepState> = {}
  for (const slug of Object.keys(definition.steps).sort()) steps[slug] = freshStepState()
  return {
    workflowName: definition.name,
    graphHash,
    status: 'running',
    active: [],
    failedSteps: [],
    events: 0,
    maxEvents: definition.maxEvents,
    steps,
  }
}

/**
 * Create a fresh run state and activate its start step.
 * @param definition - validated workflow graph.
 * @param graphHash - pinned graph hash.
 * @param now - start time in epoch milliseconds.
 * @returns the state with the start step focused, or failed if activation exceeds limits.
 */
export function startRun(definition: GraphDefinition, graphHash: string, now: number): GraphEngineState {
  const state = createInitialState(definition, graphHash)
  const start = definition.steps[definition.start]
  if (definition.start.length === 0 || start === undefined) {
    return failRun(state, `bad_step: start step "${definition.start}" does not exist`)
  }
  if (start.type === 'join') {
    return activateJoin(state, definition, definition.start, now)
  }
  return activateStep(state, definition, definition.start, now)
}

/**
 * Activate one already-declared target directly, recording join arrival when
 * the target is a join. Used for tests and explicit step activation.
 * @param state - prior engine state.
 * @param definition - validated workflow graph.
 * @param target - target step slug.
 * @param from - source step slug for join arrival, or empty for direct activation.
 * @param now - activation time in epoch milliseconds.
 * @returns the next state.
 */
export function activateTarget(
  state: GraphEngineState,
  definition: GraphDefinition,
  target: string,
  from: string,
  now: number,
): GraphEngineState {
  const next = structuredClone(state)
  if (next.status !== 'running') return next
  return enterTarget(next, definition, from, target, now)
}

/**
 * Return the focus step a driver should handle next, alphabetically first.
 * @param state - engine state.
 * @returns the first focused step slug, or undefined when only joins wait.
 */
export function firstFocusStep(state: GraphEngineState): string | undefined {
  return Object.keys(state.steps)
    .filter(slug => state.steps[slug]?.status === 'focus')
    .sort()[0]
}

/**
 * Return all currently focused step slugs in alphabetical order.
 * @param state - engine state.
 * @returns focused step slugs.
 */
export function focusSteps(state: GraphEngineState): string[] {
  return Object.keys(state.steps)
    .filter(slug => state.steps[slug]?.status === 'focus')
    .sort()
}

/** Validate a value against the supported output schema subset. */
function validateNode(schema: GraphOutputSchema, value: JsonValue, path: string, errors: string[]): void {
  if (schema.enum !== undefined && !schema.enum.some(candidate => JSON.stringify(candidate) === JSON.stringify(value))) {
    errors.push(`${path} must be one of ${JSON.stringify(schema.enum)}`)
    return
  }
  if (schema.type !== undefined) {
    let actual: string
    if (value === null) actual = 'null'
    else if (Array.isArray(value)) actual = 'array'
    else actual = typeof value
    if (schema.type === 'integer') {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        errors.push(`${path} must be an integer`)
        return
      }
    } else if (schema.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`${path} must be a number`)
        return
      }
    } else if (actual !== schema.type) {
      errors.push(`${path} must be ${schema.type}`)
      return
    }
  }
  if (schema.type === 'object' && typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, JsonValue>
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(record, key)) errors.push(`${path}.${key} is required`)
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(record, key)) {
        const item = record[key]
        if (item !== undefined) validateNode(child, item, `${path}.${key}`, errors)
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!Object.hasOwn(schema.properties ?? {}, key)) errors.push(`${path}.${key} is not allowed`)
      }
    }
  }
  if (schema.type === 'array' && Array.isArray(value) && schema.items !== undefined) {
    for (const [index, item] of value.entries()) {
      validateNode(schema.items, item, `${path}[${index}]`, errors)
    }
  }
}

/**
 * Validate an output value against a step schema subset.
 * @param schema - declared output schema.
 * @param value - parsed output value.
 * @returns per-field validation errors; empty when valid.
 */
export function validateOutputSchema(schema: GraphOutputSchema, value: JsonValue): string[] {
  const errors: string[] = []
  validateNode(schema, value, 'output', errors)
  return errors
}

/**
 * Generate one minimal example value from a schema for step prompts.
 * @param schema - declared output schema.
 * @returns an example JSON value.
 */
export function schemaExample(schema: GraphOutputSchema): JsonValue {
  if (schema.enum !== undefined && schema.enum.length > 0) return schema.enum[0] ?? null
  switch (schema.type) {
    case 'object': {
      const out: Record<string, JsonValue> = {}
      for (const key of schema.required ?? []) {
        const child = schema.properties?.[key]
        out[key] = child === undefined ? null : schemaExample(child)
      }
      return out
    }
    case 'array':
      return schema.items === undefined ? [] : [schemaExample(schema.items)]
    case 'string':
      return ''
    case 'number':
    case 'integer':
      return 0
    case 'boolean':
      return false
    case 'null':
    case undefined:
      return null
  }
  return null
}

/** Extract a string field from an object output. */
function outputString(output: JsonValue | undefined, key: string): string | undefined {
  if (output === undefined || output === null || typeof output !== 'object' || Array.isArray(output)) return undefined
  const value = output[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * Complete or fail one focused step. All validation runs before the returned
 * state diverges from the input state.
 * @param state - prior engine state.
 * @param definition - validated workflow graph.
 * @param request - step completion request.
 * @returns the next state plus selected route/reason metadata.
 */
export function completeStep(
  state: GraphEngineState,
  definition: GraphDefinition,
  request: GraphStepCompletion,
): GraphStepCompletionResult {
  const step = definition.steps[request.step]
  if (step === undefined) {
    throw new GraphWorkflowError(`bad_step: step "${request.step}" does not exist`, 'bad_step')
  }
  const stepState = state.steps[step.slug]
  if (stepState === undefined || !state.active.includes(step.slug)) {
    throw new GraphWorkflowError(`not_active: step "${step.slug}" is not active`, 'not_active')
  }
  if (step.type === 'join' && stepState.status === 'waiting') {
    const blockers = joinBlockers(state, definition, step.slug)
    throw new GraphWorkflowError(
      `join_waiting: step "${step.slug}" is waiting for branches: ${blockers.join(', ')}`,
      'join_waiting',
    )
  }
  if (stepState.status !== 'focus') {
    throw new GraphWorkflowError(`not_active: step "${step.slug}" is not active`, 'not_active')
  }
  const now = request.now ?? Date.now()
  const fail = request.fail === true
  const hasOutput = request.hasOutput ?? request.output !== undefined
  if (!fail && step.schema !== undefined) {
    if (!hasOutput || request.output === undefined) {
      throw new GraphWorkflowError(`schema_mismatch: step "${step.slug}" output is missing`, 'schema_mismatch')
    }
    const problems = validateOutputSchema(step.schema, request.output)
    if (problems.length > 0) {
      throw new GraphWorkflowError(
        `schema_mismatch: step "${step.slug}" output is invalid: ${problems.join('; ')}`,
        'schema_mismatch',
      )
    }
  }

  let route: string | undefined
  let reason: string | undefined
  let targets: string[] = []
  if (!fail) {
    const edges = step.edges
    if (step.type === 'end' || edges.length === 0) {
      targets = []
    } else if (step.type === 'parallel') {
      targets = edges.map(edge => edge.to)
    } else if (edges.length === 1 && request.explicitTarget === undefined) {
      targets = [edges[0]?.to].filter((item): item is string => item !== undefined)
    } else {
      const edgeTargets = edges.map(edge => edge.to)
      const chosen = request.explicitTarget ?? request.route ?? outputString(request.output, 'route')
      if (chosen === undefined || chosen.length === 0) {
        throw new GraphWorkflowError(
          `missing_route: step "${step.slug}" output has no route; choose one of: ${edgeTargets.join(', ')}`,
          'missing_route',
        )
      }
      if (!edgeTargets.includes(chosen)) {
        throw new GraphWorkflowError(
          `routing_violation: step "${step.slug}" route ${JSON.stringify(chosen)} is not one of: ${edgeTargets.join(', ')}`,
          'routing_violation',
        )
      }
      route = chosen
      targets = [chosen]
      reason = request.reason ?? outputString(request.output, 'reason')
      if (step.type === 'decision' && (reason === undefined || reason.length === 0)) {
        throw new GraphWorkflowError(
          `missing_reason: decision step "${step.slug}" requires a reason`,
          'missing_reason',
        )
      }
    }
  }

  const next = structuredClone(state)
  const current = next.steps[step.slug]
  if (current === undefined) {
    throw new GraphWorkflowError(`not_active: step "${step.slug}" is not active`, 'not_active')
  }
  const duration = Math.max(0, now - (current.startedAt ?? now))

  if (fail) {
    if (!next.failedSteps.includes(step.slug)) next.failedSteps.push(step.slug)
    next.steps[step.slug] = {
      ...current,
      status: 'failed',
      finishedAt: now,
      durationMs: current.durationMs + duration,
      outputs: hasOutput && request.output !== undefined ? [...current.outputs, request.output] : current.outputs,
    }
    removeActive(next, step.slug)
    bumpEvent(next)
    if (next.status !== 'running') return { state: next }
    const failureReason = request.failReason ?? request.reason ?? 'step failed'
    if (step.onFail === 'abort') {
      failRun(next, `step "${step.slug}" failed: ${failureReason}`)
      return { state: next }
    }
    const evaluated = evaluateJoins(next, definition, now)
    return { state: finishIfIdle(evaluated) }
  }

  next.steps[step.slug] = {
    ...current,
    status: 'done',
    finishedAt: now,
    durationMs: current.durationMs + duration,
    outputs: [...current.outputs, request.output ?? null],
  }
  removeActive(next, step.slug)
  bumpEvent(next)
  if (next.status !== 'running') {
    return { state: next, ...route === undefined ? {} : { route }, ...reason === undefined ? {} : { reason } }
  }
  let targetState = next
  for (const target of targets) {
    if (targetState.status !== 'running') break
    targetState = enterTarget(targetState, definition, step.slug, target, now)
  }
  const evaluated = evaluateJoins(targetState, definition, now)
  const finished = finishIfIdle(evaluated)
  return {
    state: finished,
    ...route === undefined ? {} : { route },
    ...reason === undefined ? {} : { reason },
  }
}

/**
 * Close an engine state when the binding ends, cancelling unfinished steps.
 * @param state - prior engine state.
 * @param status - terminal run status.
 * @returns a closed engine state.
 */
export function closeEngineState(
  state: GraphEngineState,
  status: 'done' | 'failed' | 'cancelled',
): GraphEngineState {
  const next = structuredClone(state)
  for (const [slug, step] of Object.entries(next.steps)) {
    if (step.status === 'focus' || step.status === 'waiting') {
      next.steps[slug] = { ...step, status: 'cancelled' }
    }
  }
  next.active = []
  next.status = status === 'done' ? 'done' : 'failed'
  if (status !== 'done' && next.cancellationReason === undefined) {
    next.cancellationReason = status === 'cancelled' ? 'cancelled by user' : 'run ended'
  }
  return next
}

/**
 * Whether a step status is terminal.
 * @param status - step status to test.
 * @returns true for done, failed, or cancelled statuses.
 */
export function isTerminalStepStatus(status: GraphStepStatus): boolean {
  return status === 'done' || status === 'failed' || status === 'cancelled'
}

/**
 * Read one step definition by slug.
 * @param definition - parsed workflow definition.
 * @param slug - step slug.
 * @returns the step definition, or undefined when absent.
 */
export function stepOf(definition: GraphDefinition, slug: string): GraphStep | undefined {
  return definition.steps[slug]
}
