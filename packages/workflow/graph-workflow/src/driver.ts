/**
 * Agent-lifecycle driver for graph workflows: turn-stopping advance, step
 * injection, durable event appends, listener containment, and job lifecycle.
 *
 * @module @deepseek-ai/dsh-graph-workflow/driver
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { JobOutcome } from '@deepseek-ai/dsh-jobs'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { WorkflowRunId } from '@deepseek-ai/dsh-workflow'
import type { WorkflowResultInfo, WorkflowRunInfo } from '@deepseek-ai/dsh-workflow'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-working-directory'

import {
  GraphWorkflowError,
  GraphRunId,
} from './error.ts'
import type { ResolvedDistillConfig } from './distill-config.ts'
import {
  completeStep,
  focusSteps,
} from './engine.ts'
import {
  computeGraphHash,
  definitionOf,
  loadWorkflowBundle,
} from './format.ts'
import {
  extractLastJson,
  renderStepPrompt,
  textOfContent,
  userQuoteMatches,
} from './prompt.ts'
import {
  listGraphWorkflows,
  mintGraphRunId,
  resolveGraphWorkflow,
} from './registry.ts'
import type {
  GraphDefinition,
  GraphRunEndStatus,
  GraphWorkflowBinding,
  GraphWorkflowBundle,
  GraphWorkflowMessageEvent,
  GraphWorkflowProjectionState,
  GraphWorkflowRunState,
} from './types.ts'
import type { GraphRegistryOptions, GraphWorkflowListing } from './registry.ts'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'graph-workflow': 'graph-workflow'
  }
}

/** Resolved service configuration used by the runtime. */
export interface ResolvedGraphWorkflowConfig {
  readonly enabled: boolean
  readonly workflowsRoot: string
  readonly maxTurns: number
  readonly maxRejections: number
  readonly strict: boolean
  readonly defaultMaxEvents: number
  readonly defaultMaxAttempts: number
  readonly defaultStepTimeoutSeconds: number
  readonly skillBundleSubdir: string
  readonly distill: ResolvedDistillConfig
}

/** Request to start a graph workflow run. */
export interface GraphWorkflowStartRequest {
  /** Bundle ref (`<slug>` or `skill:<skill>/<slug>`). */
  ref: string
  /** Optional workflow input exposed to every step. */
  input?: JsonValue
}

/** Request to resume the active run. */
export interface GraphWorkflowResumeRequest {
  /** Expected active bundle ref. */
  ref?: string
  /** Optional step hint recorded with the resume event. */
  step?: string
}

/** Request to accept a changed graph. */
export interface GraphWorkflowAcceptChangeRequest {
  /** Bundle ref; defaults to the active binding's ref. */
  ref?: string
}

/** Runtime dependencies constructed after the projection handle is ready. */
export interface GraphWorkflowRuntimeDeps {
  ctx: Context
  /** Reads the current resolved configuration at each use. */
  config: () => ResolvedGraphWorkflowConfig
  projection: ProjectionHandle<GraphWorkflowProjectionState>
}

/** Track whether one turn's model output belongs to the awaited workflow step. */
interface TurnInfo {
  text: string
  hasStepMessage: boolean
}

/** Serialize per-agent mutations while leaving read-only status calls lock-free. */
function exclusive<T>(queues: WeakMap<Agent, Promise<void>>, agent: Agent, operation: () => Promise<T>): Promise<T> {
  const previous = queues.get(agent) ?? Promise.resolve()
  const run = previous.then(operation)
  const tail = run.then(() => undefined, () => undefined)
  queues.set(agent, tail)
  return run.finally(() => {
    if (queues.get(agent) === tail) queues.delete(agent)
  })
}

/** Render any thrown value without failing on hostile coercion. */
function renderThrown(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error)
  } catch {
    return '[unrenderable thrown value]'
  }
}

/**
 * Derive registry lookup options from a live Agent and resolved service config.
 * @param ctx - plugin context supplying optional working-directory and skill services.
 * @param config - resolved graph workflow configuration.
 * @param agent - Agent whose workspace and skill scope are used.
 * @returns registry options for resolving and listing bundles.
 */
export function registryOptionsFor(
  ctx: Context,
  config: ResolvedGraphWorkflowConfig,
  agent: Agent,
): GraphRegistryOptions {
  const workingDirectory = ctx.get('workingDirectory')
  const cwd = workingDirectory?.get(agent.session) ?? agent.session.header.cwd ?? process.cwd()
  const skills = ctx.get('skills')
  return {
    cwd,
    scope: agent,
    ...skills === undefined ? {} : { skills },
    workflowsRoot: config.workflowsRoot,
    skillBundleSubdir: config.skillBundleSubdir,
    strict: config.strict,
    defaultMaxEvents: config.defaultMaxEvents,
    defaultMaxAttempts: config.defaultMaxAttempts,
  }
}

/** Whether a message is an ordinary human prompt. */
function isHumanPrompt(message: UserMessage): boolean {
  return message.source.kind === 'user'
}

/**
 * Live driver and service core for graph workflows.
 */
export class GraphWorkflowRuntime {
  private readonly ctx: Context
  private readonly configSource: () => ResolvedGraphWorkflowConfig
  private readonly projection: ProjectionHandle<GraphWorkflowProjectionState>
  private readonly queues = new WeakMap<Agent, Promise<void>>()
  private readonly activeJobs = new Map<string, (outcome: JobOutcome) => void>()
  private readonly injectedHumanAnswers = new WeakMap<Agent, string>()
  /** Count of contained `workflow/*` listener failures. */
  listenerErrors = 0

  constructor(deps: GraphWorkflowRuntimeDeps) {
    this.ctx = deps.ctx
    this.configSource = deps.config
    this.projection = deps.projection
  }

  /** Current resolved configuration sampled at each use. */
  private get config(): ResolvedGraphWorkflowConfig {
    return this.configSource()
  }

  /**
   * Read the current projection state for one Session.
   * @param session - Session whose log is folded.
   * @returns the current graph workflow projection state.
   */
  projectionState(session: Session): GraphWorkflowProjectionState {
    return this.projection.stateOf(session)
  }

  /** Registry options derived from a live Agent and configured service settings. */
  private registryOptions(agent: Agent): GraphRegistryOptions {
    return registryOptionsFor(this.ctx, this.config, agent)
  }

  /** Read the active binding and run or fail with `no_run`. */
  private requireActiveRun(agent: Agent): {
    state: GraphWorkflowProjectionState
    binding: GraphWorkflowBinding
    run: GraphWorkflowRunState
  } {
    const state = this.projection.stateOf(agent.session)
    if (state.binding === null || state.run === null) {
      throw new GraphWorkflowError('no_run: no active graph workflow run', 'no_run')
    }
    return { state, binding: state.binding, run: state.run }
  }

  /** Contain listener failures for reused workflow events. */
  private emit(
    eventName: 'workflow/start' | 'workflow/log' | 'workflow/end',
    ...args: unknown[]
  ): void {
    for (const callback of this.ctx.events.dispatch('emit', [eventName, ...args])) {
      try {
        const returned: unknown = (callback as (...listenerArgs: unknown[]) => unknown)(...args)
        if (typeof returned === 'object' && returned !== null && 'then' in returned && typeof returned.then === 'function') {
          void Promise.resolve(returned).catch((error: unknown) => {
            this.listenerErrors += 1
            this.ctx.logger.warn(`graph-workflow: ${eventName} listener rejected: ${renderThrown(error)}`)
          })
        }
      } catch (error: unknown) {
        this.listenerErrors += 1
        this.ctx.logger.warn(`graph-workflow: ${eventName} listener threw: ${renderThrown(error)}`)
      }
    }
  }

  /** Build the workflow observer identity for a binding. */
  private runInfo(binding: GraphWorkflowBinding, graph: GraphDefinition | null): WorkflowRunInfo {
    return {
      id: WorkflowRunId(binding.runId),
      meta: {
        name: binding.workflowName,
        description: graph?.description ?? '',
      },
    }
  }

  /** Emit an observer log line for the active binding. */
  private emitLog(binding: GraphWorkflowBinding, graph: GraphDefinition | null, message: string): void {
    this.emit('workflow/log', this.runInfo(binding, graph), message)
  }

  /** Register the active run as a `graph-workflow` job when a registry exists. */
  private registerJob(agent: Agent, binding: GraphWorkflowBinding): void {
    const jobs = this.ctx.get('jobs')
    if (jobs === undefined) return
    const deferred = Promise.withResolvers<JobOutcome>()
    try {
      jobs.start({
        kind: 'graph-workflow',
        label: `${binding.workflowName} (${binding.runId})`,
        owner: agent.id,
        run: () => ({
          cancel: (reason?: string) => {
            void this.cancel(agent, reason ?? 'cancelled by user')
          },
          done: deferred.promise,
        }),
      })
      this.activeJobs.set(binding.runId, deferred.resolve)
    } catch (error: unknown) {
      this.ctx.logger.warn(`graph-workflow: could not register job for run ${binding.runId}: ${renderThrown(error)}`)
    }
  }

  /** Settle one run's job when available. */
  private settleJob(runId: string, status: GraphRunEndStatus, reason?: string): void {
    const settle = this.activeJobs.get(runId)
    if (settle === undefined) return
    this.activeJobs.delete(runId)
    if (status === 'done') {
      settle({ status: 'completed' })
      return
    }
    if (status === 'cancelled') {
      settle({ status: 'killed', ...reason === undefined ? {} : { detail: reason } })
      return
    }
    settle({ status: 'failed', ...reason === undefined ? {} : { detail: reason } })
  }

  /** Settle active jobs on plugin unload without changing Session logs. */
  dispose(): void {
    for (const settle of this.activeJobs.values()) {
      settle({ status: 'killed', detail: 'plugin unloaded' })
    }
    this.activeJobs.clear()
  }

  /** Read the last assistant text and whether this turn claimed one of our step messages. */
  private async readTurnInfo(
    agent: Agent,
    turn: number,
    runId: string,
    step: string,
  ): Promise<TurnInfo> {
    const events = await agent.session.readEvents()
    let start = 0
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index]
      if (event?.type === 'turn/start' && event.data.turn === turn) {
        start = index
        break
      }
    }
    let text = ''
    let hasStepMessage = false
    for (let index = start; index < events.length; index++) {
      const event = events[index]
      if (event === undefined) continue
      if (event.type === 'assistant/message' && event.data.turn === turn) {
        text = textOfContent(event.data.message.content)
      }
      if (event.type === 'user/message'
        && event.data.source.kind === 'graph-workflow'
        && String(event.data.source.runId) === runId
        && event.data.source.step === step) {
        hasStepMessage = true
      }
    }
    return { text, hasStepMessage }
  }

  /** Determine the turn number to stamp on a new step-start announcement. */
  private async injectionTurn(agent: Agent, explicit?: number): Promise<number> {
    if (explicit !== undefined) return explicit
    const events = await agent.session.readEvents()
    let lastTurn = 0
    for (const event of events) {
      if (event.type === 'turn/start') lastTurn = event.data.turn
    }
    if (lastTurn === 0) return 1
    return agent.status === 'idle' ? lastTurn + 1 : lastTurn
  }

  /** Deliver one sourced user message through inject or steer. */
  private deliver(
    agent: Agent,
    message: UserMessage,
    wake: boolean,
  ): void {
    if (wake) agent.steer(message)
    else agent.inject(message)
  }

  /** Build and deliver one step prompt. */
  private sendStepPrompt(
    agent: Agent,
    binding: GraphWorkflowBinding,
    graph: GraphDefinition,
    stepSlug: string,
    attempt: number,
    event: GraphWorkflowMessageEvent,
    wake: boolean,
    extras: { previousError?: string; userAnswer?: string } = {},
  ): void {
    const step = graph.steps[stepSlug]
    if (step === undefined) {
      throw new GraphWorkflowError(`bad_step: step "${stepSlug}" does not exist`, 'bad_step')
    }
    const prompt = renderStepPrompt({
      definition: graph,
      step,
      runId: binding.runId,
      input: binding.input,
      attempt,
      ...extras.previousError === undefined ? {} : { previousError: extras.previousError },
      ...extras.userAnswer === undefined ? {} : { userAnswer: extras.userAnswer },
    })
    const message = createUserMessage({
      content: [{ type: 'text', text: prompt }],
      source: {
        kind: 'graph-workflow',
        runId: binding.runId,
        step: stepSlug,
        attempt,
        event,
      },
    })
    this.deliver(agent, message, wake)
  }

  /** Pause the binding with a durable reason. */
  private pause(agent: Agent, run: GraphWorkflowRunState, reason: GraphWorkflowRunState['paused'] & string): Promise<void> {
    agent.session.append('graph-workflow/run-paused', { runId: run.runId, reason })
    const binding = this.stateBinding(agent)
    if (binding !== null) this.emitLog(binding, run.graph, `run paused: ${reason}`)
    return Promise.resolve()
  }

  /** Read the current binding (helper to avoid repeating destructuring). */
  private stateBinding(agent: Agent): GraphWorkflowBinding | null {
    return this.projection.stateOf(agent.session).binding
  }

  /** Close the binding and announce the terminal run result. */
  private finishRun(
    agent: Agent,
    status: GraphRunEndStatus,
    reason?: string,
  ): Promise<void> {
    const state = this.projection.stateOf(agent.session)
    const binding = state.binding
    const run = state.run
    if (binding === null || run === null) return Promise.resolve()
    const failedSteps = run.failedSteps.length > 0 ? [...run.failedSteps] : undefined
    agent.session.append('graph-workflow/run-ended', {
      runId: binding.runId,
      status,
      ...reason === undefined ? {} : { reason },
      ...failedSteps === undefined ? {} : { failedSteps },
    })
    const info = this.runInfo(binding, state.graph)
    let result: WorkflowResultInfo
    if (status === 'done') {
      result = { stopReason: 'completed', agentsStarted: 0 }
    } else if (status === 'cancelled') {
      result = { stopReason: 'cancelled', agentsStarted: 0, ...reason === undefined ? {} : { error: reason } }
    } else {
      result = { stopReason: 'error', agentsStarted: 0, ...reason === undefined ? {} : { error: reason } }
    }
    this.emit('workflow/end', info, result)
    this.settleJob(binding.runId, status, reason)
    return Promise.resolve()
  }

  /** Advance the run by announcing and injecting the next focused step. */
  private async advance(agent: Agent, turn: number, wake: boolean): Promise<void> {
    const state = this.projection.stateOf(agent.session)
    const binding = state.binding
    const run = state.run
    if (binding === null || run === null || run.paused !== null || run.status !== 'running') return
    const graph = run.graph
    const engine = run.engine
    if (graph === null || engine === null) return
    if (engine.status !== 'running') {
      await this.finishRun(agent, engine.status === 'done' ? 'done' : 'failed', engine.cancellationReason)
      return
    }
    const candidates = focusSteps(engine).filter(slug => run.announced[slug] !== engine.steps[slug]?.attempts)
    const slug = candidates[0]
    if (slug === undefined) {
      if (engine.active.length > 0) await this.pause(agent, run, 'stuck')
      return
    }
    if (run.turns >= this.config.maxTurns) {
      await this.pause(agent, run, 'max_turns')
      return
    }
    const step = graph.steps[slug]
    const stepState = engine.steps[slug]
    if (step === undefined || stepState === undefined) return
    const attempt = stepState.attempts
    agent.session.append('graph-workflow/step-start', { runId: run.runId, step: slug, attempt, turn })
    if (step.type === 'human' && run.humanStep !== slug) {
      agent.session.append('graph-workflow/human-opened', { runId: run.runId, step: slug })
    }
    const updated = this.projection.stateOf(agent.session)
    const answer = step.type === 'human' ? updated.run?.humanAnswer ?? undefined : undefined
    const messageEvent: GraphWorkflowMessageEvent = step.type === 'human' && answer !== undefined
      ? 'user-answer'
      : 'step'
    this.sendStepPrompt(agent, binding, graph, slug, attempt, messageEvent, wake, {
      ...answer === undefined ? {} : { userAnswer: answer },
    })
    if (messageEvent === 'user-answer' && answer !== undefined) {
      this.injectedHumanAnswers.set(agent, `${run.runId}:${slug}:${attempt}:${answer}`)
    }
    this.emitLog(binding, graph, `step ${slug} (attempt ${attempt}) started`)
  }

  /** Inject an answered human step prompt for the active labeled answer. */
  private injectHumanAnswer(agent: Agent, wake: boolean): void {
    const state = this.projection.stateOf(agent.session)
    const binding = state.binding
    const run = state.run
    if (binding === null || run === null || run.graph === null || run.engine === null) return
    const slug = run.humanStep
    const answer = run.humanAnswer
    if (slug === null || answer === null) return
    const step = run.graph.steps[slug]
    const stepState = run.engine.steps[slug]
    if (step === undefined || stepState === undefined) return
    const attempt = stepState.attempts
    const key = `${run.runId}:${slug}:${attempt}:${answer}`
    if (this.injectedHumanAnswers.get(agent) === key) return
    this.injectedHumanAnswers.set(agent, key)
    this.sendStepPrompt(agent, binding, run.graph, slug, attempt, 'user-answer', wake, { userAnswer: answer })
  }

  /** Close a step as failed after exhausting rejection retries. */
  private async exhaustRejections(
    agent: Agent,
    binding: GraphWorkflowBinding,
    run: GraphWorkflowRunState,
    step: string,
    turn: number,
    wake: boolean,
  ): Promise<void> {
    const graph = run.graph
    const engine = run.engine
    if (graph === null || engine === null) return
    try {
      completeStep(engine, graph, {
        step,
        fail: true,
        failReason: 'engine rejected output',
        now: Date.now(),
      })
    } catch (error: unknown) {
      this.ctx.logger.warn(`graph-workflow: could not fail step ${step}: ${renderThrown(error)}`)
    }
    agent.session.append('graph-workflow/step-failed', {
      runId: binding.runId,
      step,
      reason: 'engine rejected output',
      code: 'step_rejected',
    })
    const updated = this.projection.stateOf(agent.session)
    const updatedRun = updated.run
    if (updatedRun === null) return
    if (updatedRun.status !== 'running' || updatedRun.engine?.status !== 'running') {
      const engineStatus = updatedRun.engine?.status
      await this.finishRun(
        agent,
        engineStatus === 'done' ? 'done' : 'failed',
        updatedRun.engine?.cancellationReason,
      )
      return
    }
    await this.advance(agent, turn, wake)
  }

  /** Append a rejection and either retry verbatim or close the step as failed. */
  private async reject(
    agent: Agent,
    binding: GraphWorkflowBinding,
    run: GraphWorkflowRunState,
    step: string,
    failure: GraphWorkflowError,
    attempt: number,
    turn: number,
    wake: boolean,
  ): Promise<void> {
    agent.session.append('graph-workflow/step-rejected', {
      runId: binding.runId,
      step,
      code: failure.code,
      message: failure.message,
      attempt,
    })
    this.emitLog(binding, run.graph, `step ${step} rejected (${failure.code}): ${failure.message}`)
    if (failure.code === 'graph_changed') {
      const updated = this.projection.stateOf(agent.session)
      const currentRun = updated.run
      if (currentRun !== null) await this.pause(agent, currentRun, 'graph_changed')
      return
    }
    const updated = this.projection.stateOf(agent.session)
    const currentRun = updated.run
    if (currentRun === null) return
    if (currentRun.retries >= this.config.maxRejections) {
      await this.exhaustRejections(agent, binding, currentRun, step, turn, wake)
      return
    }
    const graph = currentRun.graph
    const engine = currentRun.engine
    if (graph === null || engine === null) return
    const stepState = engine.steps[step]
    const currentAttempt = stepState?.attempts ?? attempt
    this.sendStepPrompt(agent, binding, graph, step, currentAttempt, 'engine-error', wake, {
      previousError: failure.message,
    })
  }

  /** Compare the on-disk bundle's hash with the run's pinned hash. */
  private async currentBundle(binding: GraphWorkflowBinding): Promise<GraphWorkflowBundle | undefined> {
    return loadWorkflowBundle(binding.dir, {
      slug: binding.ref,
      strict: this.config.strict,
      defaultMaxEvents: this.config.defaultMaxEvents,
      defaultMaxAttempts: this.config.defaultMaxAttempts,
    })
  }

  /** Process the awaited step's turn output. */
  private async processAwaiting(
    agent: Agent,
    binding: GraphWorkflowBinding,
    run: GraphWorkflowRunState,
    stepSlug: string,
    text: string,
    turn: number,
    wake: boolean,
  ): Promise<void> {
    const graph = run.graph
    const engine = run.engine
    if (graph === null || engine === null) return
    const stepDef = graph.steps[stepSlug]
    if (stepDef === undefined) {
      await this.finishRun(agent, 'failed', `bad_step: step "${stepSlug}" does not exist`)
      return
    }
    const stepState = engine.steps[stepSlug]
    const attempt = stepState?.attempts ?? 0
    const parsed = extractLastJson(text)
    if (stepDef.type === 'human') {
      const answer = run.humanAnswer
      if (answer === null) {
        if (parsed.found) {
          agent.session.append('graph-workflow/premature-human-output', {
            runId: binding.runId,
            step: stepSlug,
          })
        }
        await this.pause(agent, run, 'human_wait')
        return
      }
      if (stepDef.userQuote !== undefined && !userQuoteMatches(stepDef.userQuote, answer)) {
        const failure = new GraphWorkflowError(
          `invalid_user_quote: user answer does not contain the required quote ${JSON.stringify(stepDef.userQuote)}`,
          'invalid_user_quote',
        )
        await this.reject(agent, binding, run, stepSlug, failure, attempt, turn, wake)
        return
      }
    }
    const bundle = await this.currentBundle(binding)
    const currentHash = bundle === undefined || bundle.errors.length > 0
      ? undefined
      : computeGraphHash(definitionOf(bundle))
    if (currentHash === undefined || currentHash !== run.graphHash) {
      const failure = new GraphWorkflowError(
        `graph_changed: workflow graph changed since run start (expected ${run.graphHash}, current ${currentHash ?? 'invalid'})`,
        'graph_changed',
      )
      await this.reject(agent, binding, run, stepSlug, failure, attempt, turn, wake)
      return
    }
    const output = parsed.value ?? null
    const hasOutput = parsed.found
    try {
      const beforeDuration = engine.steps[stepSlug]?.durationMs ?? 0
      const result = completeStep(engine, graph, {
        step: stepSlug,
        output,
        hasOutput,
        now: Date.now(),
      })
      const updatedStep = result.state.steps[stepSlug]
      const durationMs = Math.max(0, (updatedStep?.durationMs ?? beforeDuration) - beforeDuration)
      agent.session.append('graph-workflow/step-done', {
        runId: binding.runId,
        step: stepSlug,
        output,
        ...result.route === undefined ? {} : { route: result.route },
        ...result.reason === undefined ? {} : { reason: result.reason },
        durationMs,
      })
      this.emitLog(
        binding,
        graph,
        `step ${stepSlug} done${result.route === undefined ? '' : ` (route ${result.route})`}`,
      )
      const updated = this.projection.stateOf(agent.session)
      const updatedRun = updated.run
      if (updatedRun === null) return
      if (updatedRun.engine?.status !== 'running') {
        await this.finishRun(
          agent,
          updatedRun.engine?.status === 'done' ? 'done' : 'failed',
          updatedRun.engine?.cancellationReason,
        )
        return
      }
      await this.advance(agent, turn, wake)
    } catch (error: unknown) {
      const failure = error instanceof GraphWorkflowError
        ? error
        : new GraphWorkflowError(`step_rejected: ${renderThrown(error)}`, 'step_rejected')
      await this.reject(agent, binding, run, stepSlug, failure, attempt, turn, wake)
    }
  }

  /** Start a run without acquiring the per-agent queue. */
  private async startLocked(
    agent: Agent,
    request: GraphWorkflowStartRequest,
    wake: boolean,
  ): Promise<GraphWorkflowProjectionState> {
    const state = this.projection.stateOf(agent.session)
    if (state.binding !== null) {
      throw new GraphWorkflowError(`run ${state.binding.runId} still active`, 'run_active')
    }
    const resolved = await resolveGraphWorkflow(request.ref, this.registryOptions(agent))
    const definition = definitionOf(resolved.bundle)
    const graphHash = computeGraphHash(definition)
    const runId = GraphRunId(mintGraphRunId())
    agent.session.append('graph-workflow/run-start', {
      runId,
      ref: resolved.ref,
      dir: resolved.dir,
      workflowName: resolved.bundle.name,
      input: request.input ?? null,
      graphHash,
      startedAt: new Date().toISOString(),
      graph: definition,
    })
    const binding = this.projection.stateOf(agent.session).binding
    if (binding === null) throw new GraphWorkflowError('run binding was not recorded', 'run_active')
    this.emit('workflow/start', this.runInfo(binding, definition))
    this.registerJob(agent, binding)
    const turn = await this.injectionTurn(agent)
    await this.advance(agent, turn, wake)
    return this.projection.stateOf(agent.session)
  }

  /**
   * Start a graph workflow run for one Agent.
   * @param agent - owning live Agent.
   * @param request - bundle ref and optional input.
   * @returns updated projected state.
   */
  async start(agent: Agent, request: GraphWorkflowStartRequest): Promise<GraphWorkflowProjectionState> {
    return exclusive(this.queues, agent, () => this.startLocked(agent, request, agent.status === 'idle'))
  }

  /**
   * Resume the active run from its waiting step.
   * @param agent - owning live Agent.
   * @param request - expected ref and optional step hint.
   * @returns updated projected state.
   */
  async resume(
    agent: Agent,
    request: GraphWorkflowResumeRequest = {},
  ): Promise<GraphWorkflowProjectionState> {
    return exclusive(this.queues, agent, async () => {
      const { binding } = this.requireActiveRun(agent)
      if (request.ref !== undefined && request.ref !== binding.ref) {
        throw new GraphWorkflowError(
          `invalid_args: ref ${JSON.stringify(request.ref)} does not match active run ref ${JSON.stringify(binding.ref)}`,
          'invalid_args',
        )
      }
      agent.session.append('graph-workflow/run-resumed', {
        runId: binding.runId,
        ...request.step === undefined ? {} : { step: request.step },
      })
      const turn = await this.injectionTurn(agent)
      await this.advance(agent, turn, agent.status === 'idle')
      return this.projection.stateOf(agent.session)
    })
  }

  /**
   * Cancel the active run and close its binding.
   * @param agent - owning live Agent.
   * @param reason - optional cancellation reason.
   * @returns updated projected state.
   */
  async cancel(agent: Agent, reason?: string): Promise<GraphWorkflowProjectionState> {
    return exclusive(this.queues, agent, () => {
      const state = this.projection.stateOf(agent.session)
      const binding = state.binding
      if (binding === null) return Promise.resolve(state)
      const finalReason = reason !== undefined && reason.length > 0 ? reason : 'cancelled by user'
      const run = state.run
      const failedSteps = run !== null && run.failedSteps.length > 0 ? [...run.failedSteps] : undefined
      agent.session.append('graph-workflow/run-ended', {
        runId: binding.runId,
        status: 'cancelled',
        reason: finalReason,
        ...failedSteps === undefined ? {} : { failedSteps },
      })
      const info = this.runInfo(binding, state.graph)
      const result: WorkflowResultInfo = {
        stopReason: 'cancelled',
        error: finalReason,
        agentsStarted: 0,
      }
      this.emit('workflow/end', info, result)
      this.settleJob(binding.runId, 'cancelled', finalReason)
      return Promise.resolve(this.projection.stateOf(agent.session))
    })
  }

  /**
   * Accept the changed bundle, re-pin its hash, and continue.
   * @param agent - owning live Agent.
   * @param request - optional replacement bundle ref.
   * @returns updated projected state.
   */
  async acceptGraphChange(
    agent: Agent,
    request: GraphWorkflowAcceptChangeRequest = {},
  ): Promise<GraphWorkflowProjectionState> {
    return exclusive(this.queues, agent, async () => {
      const { binding } = this.requireActiveRun(agent)
      const ref = request.ref ?? binding.ref
      const resolved = await resolveGraphWorkflow(ref, this.registryOptions(agent))
      const definition = definitionOf(resolved.bundle)
      const graphHash = computeGraphHash(definition)
      agent.session.append('graph-workflow/graph-change-accepted', {
        runId: binding.runId,
        graphHash,
        graph: definition,
      })
      const turn = await this.injectionTurn(agent)
      await this.advance(agent, turn, agent.status === 'idle')
      return this.projection.stateOf(agent.session)
    })
  }

  /**
   * Record one user answer and re-inject an open human step when applicable.
   * @param agent - owning live Agent.
   * @param answer - verbatim user answer.
   * @returns updated projected state.
   */
  async humanAnswer(agent: Agent, answer: string): Promise<GraphWorkflowProjectionState> {
    return exclusive(this.queues, agent, () => {
      const { binding } = this.requireActiveRun(agent)
      agent.session.append('graph-workflow/human-answer', {
        runId: binding.runId,
        answer,
        receivedSeq: SessionSeq(agent.session.seq),
      })
      const updated = this.projection.stateOf(agent.session)
      const updatedRun = updated.run
      if (updatedRun !== null && updatedRun.humanStep !== null && updatedRun.humanAnswer !== null) {
        const wake = agent.status === 'idle'
        this.injectHumanAnswer(agent, wake)
      }
      return Promise.resolve(this.projection.stateOf(agent.session))
    })
  }

  /**
   * List workspace and skill bundles including broken ones.
   * @param agent - Agent supplying the workspace and skill scope.
   * @returns ordered bundle listings.
   */
  async list(agent: Agent): Promise<GraphWorkflowListing[]> {
    return listGraphWorkflows(this.registryOptions(agent))
  }

  /**
   * Read projected state without appending events.
   * @param target - Agent or Session whose log is folded.
   * @returns the current graph workflow projection state.
   */
  status(target: Agent | Session): GraphWorkflowProjectionState {
    const session = 'session' in target ? target.session : target
    return this.projection.stateOf(session)
  }

  /**
   * Handle `agent/turn-stopping` for one Agent.
   * @param agent - Agent whose turn is stopping.
   * @param turn - turn number about to close.
   * @returns after the durable transition settles.
   */
  async handleTurnStopping(agent: Agent, turn: number): Promise<void> {
    await exclusive(this.queues, agent, async () => {
      let state = this.projection.stateOf(agent.session)
      if (state.binding === null) {
        const events = await agent.session.readEvents()
        let turnStart = events.length
        for (let index = events.length - 1; index >= 0; index--) {
          const event = events[index]
          if (event?.type === 'turn/start' && event.data.turn === turn) {
            turnStart = index
            break
          }
        }
        for (let index = events.length - 1; index >= turnStart; index--) {
          const event = events[index]
          if (event?.type !== 'user/message' || event.data.source.kind !== 'user') continue
          const text = textOfContent(event.data.content)
          const match = /^\[auto-workflow-cron:([^\]]+)\]\s*([\s\S]*)$/u.exec(text)
          if (match?.[1] !== undefined) {
            try {
              await this.startLocked(agent, { ref: match[1], input: match[2] ?? '' }, true)
            } catch (error: unknown) {
              this.ctx.logger.warn(`graph-workflow: cron start failed: ${renderThrown(error)}`)
            }
          }
          break
        }
        return
      }
      let run = state.run
      if (run === null || run.status !== 'running' || run.paused !== null) return
      if (run.awaiting === null) {
        await this.advance(agent, turn, true)
        return
      }
      const awaiting = run.awaiting
      const info = await this.readTurnInfo(agent, turn, state.binding.runId, awaiting)
      if (!info.hasStepMessage) {
        if (run.humanStep !== null && run.humanAnswer !== null) {
          const stepState = run.engine?.steps[run.humanStep]
          const key = `${run.runId}:${run.humanStep}:${stepState?.attempts ?? 0}:${run.humanAnswer}`
          if (this.injectedHumanAnswers.get(agent) !== key) {
            this.injectHumanAnswer(agent, true)
            return
          }
        }
        return
      }
      state = this.projection.stateOf(agent.session)
      run = state.run
      if (run === null || state.binding === null || run.paused !== null) return
      await this.processAwaiting(agent, state.binding, run, awaiting, info.text, turn, true)
    })
  }

  /**
   * Observe claimed user input to record a human answer for an open human step.
   * @param agent - Agent whose step is starting.
   * @param messages - messages claimed for this step.
   * @returns after any durable human-answer record is appended.
   */
  async observePreStep(agent: Agent, messages: readonly UserMessage[]): Promise<void> {
    if (!this.config.enabled) return
    const candidate = messages.filter(isHumanPrompt).at(-1)
    if (candidate === undefined) return
    await exclusive(this.queues, agent, () => {
      const state = this.projection.stateOf(agent.session)
      const binding = state.binding
      const run = state.run
      if (binding === null || run === null || run.humanStep === null || run.humanAnswer !== null) return Promise.resolve()
      const answer = textOfContent(candidate.content).trim()
      if (answer.length === 0) return Promise.resolve()
      agent.session.append('graph-workflow/human-answer', {
        runId: binding.runId,
        answer,
        receivedSeq: SessionSeq(agent.session.seq),
      })
      return Promise.resolve()
    })
  }

  /**
   * Wrap the pre-step waterfall, observing claimed messages after downstream
   * listeners without rewriting them.
   * @param agent - Agent whose step is starting.
   * @param next - downstream pre-step decision callback.
   * @returns the unchanged downstream decision.
   */
  async preStep(
    agent: Agent,
    next: () => Promise<PreStepDecision>,
  ): Promise<PreStepDecision> {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    await this.observePreStep(agent, decision.messages)
    return decision
  }
}
