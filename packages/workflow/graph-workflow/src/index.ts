/**
 * Graph workflow service (`ctx.graphWorkflows`): pure state machine, bundle
 * format/validation, workspace/skill registry, durable Session events and
 * projection, agent-lifecycle driver, and contained `workflow/*` observer emits.
 *
 * @module @deepseek-ai/dsh-graph-workflow
 */

import { isAbsolute } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'

export type * from './types.ts'
export type {
  GraphWorkflowAcceptChangeRequest,
  GraphWorkflowResumeRequest,
  GraphWorkflowRuntimeDeps,
  GraphWorkflowStartRequest,
  ResolvedGraphWorkflowConfig,
} from './driver.ts'
export type { GraphStepCompletion, GraphStepCompletionResult } from './engine.ts'
export type { ExtractedJson, StepPromptInput } from './prompt.ts'
export type { GraphBundleRef, GraphRegistryOptions, GraphWorkflowListing, ResolvedGraphWorkflow } from './registry.ts'
export type * from './distill-config.ts'
export type {
  DistillEntry,
  DistillPhase,
  DistillResultMode,
  DistillSource,
  GraphWorkflowDistillRequest,
  GraphWorkflowDistillResult,
  GraphWorkflowDistillValidation,
} from './distill.ts'
export type { GraphProjectionCursor } from './projection.ts'
export { GraphWorkflowError } from './error.ts'
export type { DistillWorkflowErrorCode } from './error.ts'

import { GraphWorkflowError } from './error.ts'
import { DistillConfigSchema, resolveDistillConfig } from './distill-config.ts'
import type { DistillConfig } from './distill-config.ts'
import { distillGraphWorkflow, installDistillCommand } from './distill-run.ts'
import type { GraphWorkflowDistillRequest, GraphWorkflowDistillResult } from './distill.ts'
import { GraphWorkflowRuntime, registryOptionsFor } from './driver.ts'
import type {
  GraphWorkflowAcceptChangeRequest,
  GraphWorkflowResumeRequest,
  GraphWorkflowStartRequest,
  ResolvedGraphWorkflowConfig,
} from './driver.ts'
import {
  graphWorkflowProjection,
} from './projection.ts'
import type {
  GraphWorkflowProjectionState,
} from './types.ts'
import type { GraphBundleRef, GraphRegistryOptions, GraphWorkflowListing } from './registry.ts'
import {
  formatGraphRef,
  parseGraphRef,
  resolveGraphWorkflow,
} from './registry.ts'
import type { GraphWorkflowBundle } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    graphWorkflows: GraphWorkflowService
  }
}

/** Configuration for the graph workflow service; every field is validated at load. */
export interface Config {
  /** Whether the driver and tool are active (default false). */
  enabled?: boolean
  /** Relative bundle root under the Session workspace (default `workflows`). */
  workflowsRoot?: string
  /** Maximum injected step turns per run (1-10000, default 200). */
  maxTurns?: number
  /** Maximum rejected model outputs before a step fails (0-20, default 3). */
  maxRejections?: number
  /** Strict validation for generated bundles (default false). */
  strict?: boolean
  /** Default `max_events` when a bundle omits it (1-100000, default 1000). */
  defaultMaxEvents?: number
  /** Default `max_attempts` when a step omits it (1-100, default 10). */
  defaultMaxAttempts?: number
  /** Step timeout ceiling in seconds; 0 means no deadline (0-86400, default 0). */
  defaultStepTimeoutSeconds?: number
  /** Workflow subdirectory inside a skill bundle (default `workflows`). */
  skillBundleSubdir?: string
  /** Distillation limits and command enablement. */
  distill?: DistillConfig
}

/** Default values applied when a field is omitted from direct construction. */
const DEFAULTS: Required<Config> = {
  enabled: false,
  workflowsRoot: 'workflows',
  maxTurns: 200,
  maxRejections: 3,
  strict: false,
  defaultMaxEvents: 1000,
  defaultMaxAttempts: 10,
  defaultStepTimeoutSeconds: 0,
  skillBundleSubdir: 'workflows',
  distill: resolveDistillConfig(),
}

/** Validate one integer field against its inclusive range. */
function requireInteger(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new GraphWorkflowError(
      `graph-workflow: ${name} must be an integer in ${min}..${max}`,
      'invalid_args',
    )
  }
  return value
}

/** Whether a configured bundle root is a safe relative path. */
function isRelativeBundleRoot(value: string): boolean {
  if (value.length === 0 || isAbsolute(value)) return false
  return !/(^|[\\/])\.\.($|[\\/])/u.test(value)
}

/** Validate and resolve configuration at service construction. */
function resolveConfig(config: Config): ResolvedGraphWorkflowConfig {
  const workflowsRoot = config.workflowsRoot ?? DEFAULTS.workflowsRoot
  if (!isRelativeBundleRoot(workflowsRoot)) {
    throw new GraphWorkflowError(
      'graph-workflow: workflowsRoot must be a non-empty relative path without ".." segments',
      'invalid_args',
    )
  }
  const skillBundleSubdir = config.skillBundleSubdir ?? DEFAULTS.skillBundleSubdir
  if (skillBundleSubdir.length === 0 || /[\\/]/u.test(skillBundleSubdir) || skillBundleSubdir.includes('..')) {
    throw new GraphWorkflowError(
      'graph-workflow: skillBundleSubdir must be a non-empty directory name without separators',
      'invalid_args',
    )
  }
  return {
    enabled: config.enabled ?? DEFAULTS.enabled,
    workflowsRoot,
    maxTurns: requireInteger('maxTurns', config.maxTurns ?? DEFAULTS.maxTurns, 1, 10_000),
    maxRejections: requireInteger('maxRejections', config.maxRejections ?? DEFAULTS.maxRejections, 0, 20),
    strict: config.strict ?? DEFAULTS.strict,
    defaultMaxEvents: requireInteger('defaultMaxEvents', config.defaultMaxEvents ?? DEFAULTS.defaultMaxEvents, 1, 100_000),
    defaultMaxAttempts: requireInteger('defaultMaxAttempts', config.defaultMaxAttempts ?? DEFAULTS.defaultMaxAttempts, 1, 100),
    defaultStepTimeoutSeconds: requireInteger(
      'defaultStepTimeoutSeconds',
      config.defaultStepTimeoutSeconds ?? DEFAULTS.defaultStepTimeoutSeconds,
      0,
      86_400,
    ),
    skillBundleSubdir,
    distill: resolveDistillConfig(config.distill),
  }
}

/**
 * Service owning graph workflow execution, scheduling, and durable projection.
 */
export class GraphWorkflowService extends Service {
  static inject = ['sessionProjections']

  static Config: z<Config> = z.object({
    enabled: z.boolean().default(false),
    workflowsRoot: z.string().default('workflows'),
    maxTurns: z.number().step(1).min(1).max(10_000).default(200),
    maxRejections: z.number().step(1).min(0).max(20).default(3),
    strict: z.boolean().default(false),
    defaultMaxEvents: z.number().step(1).min(1).max(100_000).default(1000),
    defaultMaxAttempts: z.number().step(1).min(1).max(100).default(10),
    defaultStepTimeoutSeconds: z.number().step(1).min(0).max(86_400).default(0),
    skillBundleSubdir: z.string().default('workflows'),
    distill: DistillConfigSchema,
  })

  /** Resolved configuration for this service instance. */
  readonly config: ResolvedGraphWorkflowConfig
  private runtime!: GraphWorkflowRuntime
  private projectionHandle!: ProjectionHandle<GraphWorkflowProjectionState>

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'graphWorkflows')
    this.config = resolveConfig(config)
  }

  /** Whether workflow driving and the tool surface are enabled. */
  get enabled(): boolean {
    return this.config.enabled
  }

  /** Count of contained `workflow/*` listener failures. */
  get listenerErrors(): number {
    return this.runtime.listenerErrors
  }

  /** Register the projection and agent lifecycle listeners. */
  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    this.projectionHandle = await ctx.sessionProjections.register(graphWorkflowProjection)
    this.runtime = new GraphWorkflowRuntime({
      ctx,
      config: this.config,
      projection: this.projectionHandle,
    })
    if (this.config.enabled) installDistillCommand(ctx, this.config)
    ctx.effect(() => () => { this.runtime.dispose() })
    ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
      if (!this.config.enabled) return
      try {
        await this.runtime.handleTurnStopping(agent, turn)
      } catch (error: unknown) {
        ctx.logger.warn(`graph-workflow: turn-stopping failed: ${renderThrown(error)}`)
      }
    })
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (!this.config.enabled) return next()
      try {
        return await this.runtime.preStep(agent, next)
      } catch (error: unknown) {
        ctx.logger.warn(`graph-workflow: pre-step observation failed: ${renderThrown(error)}`)
        return next()
      }
    })
  }

  /**
   * Read projected graph workflow state for a live Session or Agent without side effects.
   * @param target - Agent or Session whose log is folded.
   * @returns the current host projection state.
   */
  status(target: Agent | Session): GraphWorkflowProjectionState {
    return this.runtime.status(target)
  }

  /**
   * Start a graph workflow run for one Agent.
   * @param agent - owning live Agent.
   * @param request - bundle ref and optional JSON input.
   * @returns updated projected state.
   */
  async start(agent: Agent, request: GraphWorkflowStartRequest): Promise<GraphWorkflowProjectionState> {
    return this.runtime.start(agent, request)
  }

  /**
   * Resume the bound run, resetting wait and retry counters.
   * @param agent - owning live Agent.
   * @param request - optional expected ref and step hint.
   * @returns updated projected state.
   */
  async resume(agent: Agent, request: GraphWorkflowResumeRequest = {}): Promise<GraphWorkflowProjectionState> {
    return this.runtime.resume(agent, request)
  }

  /**
   * Cancel the bound run and close its binding.
   * @param agent - owning live Agent.
   * @param reason - optional cancellation reason.
   * @returns updated projected state.
   */
  async cancel(agent: Agent, reason?: string): Promise<GraphWorkflowProjectionState> {
    return this.runtime.cancel(agent, reason)
  }

  /**
   * Accept a changed graph, re-pin its hash, and continue.
   * @param agent - owning live Agent.
   * @param request - optional replacement bundle ref.
   * @returns updated projected state.
   */
  async acceptGraphChange(
    agent: Agent,
    request: GraphWorkflowAcceptChangeRequest = {},
  ): Promise<GraphWorkflowProjectionState> {
    return this.runtime.acceptGraphChange(agent, request)
  }

  /**
   * Record a user's answer to the open human step and re-inject it when ready.
   * @param agent - owning live Agent.
   * @param answer - verbatim user answer.
   * @returns updated projected state.
   */
  async humanAnswer(agent: Agent, answer: string): Promise<GraphWorkflowProjectionState> {
    return this.runtime.humanAnswer(agent, answer)
  }

  /**
   * List workspace and skill bundles, including broken entries with errors.
   * @param agent - Agent supplying the workspace and skill scope.
   * @returns ordered listings.
   */
  async list(agent: Agent): Promise<GraphWorkflowListing[]> {
    return this.runtime.list(agent)
  }

  /**
   * Resolve one bundle ref for a live Agent.
   * @param agent - Agent supplying the workspace and skill scope.
   * @param ref - workflow ref.
   * @returns resolved bundle directory and validated bundle.
   */
  async resolve(agent: Agent, ref: string): Promise<{ ref: string; dir: string; slug: string; bundle: GraphWorkflowBundle }> {
    return resolveGraphWorkflow(ref, this.registryOptions(agent))
  }

  /**
   * Distill one or more source sessions into a validated `<slug>-draft` bundle.
   * @param agent - calling live Agent owning the workspace and permission policy.
   * @param request - slug, source selection, focus, mode, and cancellation.
   * @returns the committed draft result and validation summary.
   */
  async distill(agent: Agent, request: GraphWorkflowDistillRequest): Promise<GraphWorkflowDistillResult> {
    if (!this.config.enabled) {
      throw new GraphWorkflowError('graph-workflow: workflow distillation is disabled', 'disabled')
    }
    return distillGraphWorkflow(this.ctx, this.config, agent, request)
  }

  /**
   * Parse and validate a ref without filesystem access.
   * @param ref - workflow ref.
   * @returns parsed ref.
   */
  parseRef(ref: string): GraphBundleRef {
    return parseGraphRef(ref)
  }

  /**
   * Format a parsed ref back to its canonical string.
   * @param ref - parsed ref.
   * @returns canonical string.
   */
  formatRef(ref: GraphBundleRef): string {
    return formatGraphRef(ref)
  }

  /** Registry options used by service-level resolve/list helpers. */
  private registryOptions(agent: Agent): GraphRegistryOptions {
    return registryOptionsFor(this.ctx, this.config, agent)
  }
}

/** Render any thrown value without failing on hostile coercion. */
function renderThrown(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error)
  } catch {
    return '[unrenderable thrown value]'
  }
}

export default GraphWorkflowService

/** Convenience alias for the same service class. */
export { GraphWorkflowService as GraphWorkflows }
