/**
 * Model-facing `workflow_run` tool for graph workflows. Registers only while
 * `ctx.graphWorkflows.enabled` is true.
 *
 * @module @deepseek-ai/dsh-tool-graph-workflow
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type { Agent } from '@deepseek-ai/dsh-agent'
import z from '@deepseek-ai/schemastery'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-graph-workflow'

/** Cordis plugin name. */
export const name = 'tool-graph-workflow'

/** Required services; loading the tool without the graph service fails at load. */
export const inject = ['tools', 'graphWorkflows']

/** Plain tool configuration input accepted by the schema. */
export interface ToolGraphWorkflowConfigInput {
  /** Model-facing workflow-run tool name (default `workflow_run`). */
  toolName?: string
  /** Model-facing workflow-distill tool name (default `workflow_distill`). */
  distillToolName?: string
  /** Rendered result ceiling in characters (1-1000000, default 50000). */
  maxResultChars?: number
}

/**
 * Tool configuration. `toolName` and `distillToolName` register tools at
 * activation and apply after restart; `maxResultChars` is read live at each call.
 */
export interface Config {
  /** Model-facing workflow-run tool name (default `workflow_run`); applies after restart. */
  toolName?: string
  /** Model-facing workflow-distill tool name (default `workflow_distill`); applies after restart. */
  distillToolName?: string
  /** Rendered result ceiling in characters (1-1000000, default 50000). */
  maxResultChars: Volatile<number>
}

/** Schemastery validation for {@link Config}; `maxResultChars` is live. */
export const Config: z<ToolGraphWorkflowConfigInput, Config> = z.object({
  toolName: z.string().default('workflow_run'),
  distillToolName: z.string().default('workflow_distill'),
  maxResultChars: z.number().step(1).min(1).max(1_000_000).default(50_000).volatile(),
})

const ACTIONS = ['start', 'resume', 'cancel', 'status', 'accept_graph_change', 'human_answer'] as const
type WorkflowAction = typeof ACTIONS[number]

interface WorkflowRunArgs {
  action?: WorkflowAction
  ref?: string
  input?: JsonValue
  reason?: string
}

const DESCRIPTION = `Control a graph workflow bound to this Session.

- start: begin a workflow bundle. ref is required; the optional input is passed verbatim to every step.
- status: report the bound run's projection without changing it.
- resume: reset waiting, retry, and turn counters for the bound run; ref must match the active bundle.
- cancel: end the bound run with the supplied reason (default "cancelled by user").
- accept_graph_change: re-pin the bundle on disk after a graph_changed rejection and continue.
- human_answer: queue the user's answer for a human step (carried by input or reason); answers arriving before the step opens are kept for exactly one step.

Steps are injected as user messages. Report each step's result as a final JSON object matching the schema shown in its prompt.`

/** Truncate a rendered result to the configured character ceiling. */
function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n… [truncated: ${text.length - maxChars} more characters]`
}

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

function requireAgent(exec: { readonly agent?: Agent }, toolName: string): Agent {
  const agent = exec.agent
  if (agent === undefined) {
    throw new ToolContextUnavailableError(`${toolName} requires a calling agent`)
  }
  return agent
}

/** Pure pending-state presentation. */
function presentCall(args: WorkflowRunArgs): ToolCallView {
  const action = args.action ?? 'start'
  return {
    card: 'generic',
    title: args.ref === undefined ? `workflow_run: ${action}` : `workflow_run: ${action} ${args.ref}`,
    rawInput: JSON.stringify(args),
  }
}

/** Keep the pending title for completed presentation. */
function presentResult(args: WorkflowRunArgs, result: { content: unknown[]; isError: boolean }): ToolResultView {
  void args
  void result
  return { card: 'generic' }
}

/** Strip volatile timestamps, durations, and graph duplication from a projected state. */
function statusView(state: JsonValue): JsonValue {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) return state
  const record = state
  const binding = record['binding']
  const run = record['run']
  const view: { [key: string]: JsonValue } = {}
  if (binding === null || binding === undefined) {
    view['binding'] = null
  } else if (typeof binding === 'object' && !Array.isArray(binding)) {
    view['binding'] = {
      ...typeof binding['runId'] === 'string' ? { runId: binding['runId'] } : {},
      ...typeof binding['ref'] === 'string' ? { ref: binding['ref'] } : {},
      ...typeof binding['workflowName'] === 'string' ? { workflowName: binding['workflowName'] } : {},
      ...typeof binding['graphHash'] === 'string' ? { graphHash: binding['graphHash'] } : {},
    }
  }
  if (run === null || run === undefined) {
    view['run'] = null
  } else if (typeof run === 'object' && !Array.isArray(run)) {
    const engine = run['engine']
    const steps: { [key: string]: JsonValue } = {}
    if (engine !== null && typeof engine === 'object' && !Array.isArray(engine)
      && engine['steps'] !== null && typeof engine['steps'] === 'object' && !Array.isArray(engine['steps'])) {
      for (const [slug, step] of Object.entries(engine['steps'])) {
        if (step === null || typeof step !== 'object' || Array.isArray(step)) continue
        steps[slug] = {
          ...typeof step['status'] === 'string' ? { status: step['status'] } : {},
          ...typeof step['attempts'] === 'number' ? { attempts: step['attempts'] } : {},
          ...Array.isArray(step['outputs']) ? { outputs: step['outputs'] as JsonValue } : {},
          ...Array.isArray(step['lastArrived']) ? { lastArrived: step['lastArrived'] as JsonValue } : {},
        }
      }
    }
    const runView: { [key: string]: JsonValue } = { steps }
    if (typeof run['runId'] === 'string') runView['runId'] = run['runId']
    if (typeof run['status'] === 'string') runView['status'] = run['status']
    if (typeof run['graphHash'] === 'string') runView['graphHash'] = run['graphHash']
    if (run['paused'] === null) runView['paused'] = null
    else if (typeof run['paused'] === 'string') runView['paused'] = run['paused']
    if (typeof run['pending'] === 'boolean') runView['pending'] = run['pending']
    if (run['awaiting'] === null) runView['awaiting'] = null
    else if (typeof run['awaiting'] === 'string') runView['awaiting'] = run['awaiting']
    if (typeof run['retries'] === 'number') runView['retries'] = run['retries']
    if (typeof run['turns'] === 'number') runView['turns'] = run['turns']
    if (Array.isArray(run['failedSteps'])) runView['failedSteps'] = run['failedSteps']
    if (typeof run['prematureCount'] === 'number') runView['prematureCount'] = run['prematureCount']
    if (typeof run['endReason'] === 'string') runView['endReason'] = run['endReason']
    if (typeof run['lastRoute'] === 'string') runView['lastRoute'] = run['lastRoute']
    if (typeof run['lastDecisionReason'] === 'string') runView['lastDecisionReason'] = run['lastDecisionReason']
    if (run['humanStep'] === null) runView['humanStep'] = null
    else if (typeof run['humanStep'] === 'string') runView['humanStep'] = run['humanStep']
    view['run'] = runView
  }
  return view
}

/** Render the action outcome and projected run state as model-facing text. */
function renderOutcome(action: WorkflowAction, state: JsonValue, maxChars: number): string {
  const header = `workflow_run ${action} completed.`
  const body = JSON.stringify(statusView(state), null, 2)
  return clip(`${header}\n${body}`, maxChars)
}

const DISTILL_DESCRIPTION = `Distill THIS session (or multiple selected sessions in the same workspace) into an optimized, strict-validated draft Agent Workflow at \`workflows/<slug>-draft\` using the advisor model preset (falling back to deterministic transcript segmentation when unavailable).

Use when the user asks to save this run as a workflow ("save this as a workflow" / "lưu thành quy trình"). The draft is never written over an existing bundle and never starts a run automatically. Afterwards, review DISTILL_NOTES.md and the draft with the user before running it.`

interface WorkflowDistillArgs {
  slug: string
  sessions?: string[]
  focus?: string
  mode?: 'auto' | 'raw'
}

function presentDistillCall(args: WorkflowDistillArgs): ToolCallView {
  return {
    card: 'generic',
    title: `workflow_distill: ${args.slug}`,
    rawInput: JSON.stringify(args),
  }
}

function presentDistillResult(_args: WorkflowDistillArgs, _result: { content: unknown[]; isError: boolean }): ToolResultView {
  void _args
  void _result
  return { card: 'generic' }
}

function renderDistillOutcome(result: unknown, maxChars: number): string {
  const payload = result !== null && typeof result === 'object' && !Array.isArray(result)
    ? { ...result, note: 'Draft written. Review DISTILL_NOTES.md and the draft steps with the user before running.' }
    : result
  return clip(JSON.stringify(payload, null, 2), maxChars)
}

/** Apply one workflow_run action against the graph workflow service. */
export function apply(ctx: Context, config: Config): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  if (!ctx.graphWorkflows.enabled) return
  const toolName = config.toolName ?? 'workflow_run'
  const maxResultChars = (): number => config.maxResultChars.get()
  ctx.tools.register(defineTool({
    name: toolName,
    host: 'independent',
    description: DESCRIPTION,
    parameters: {
      action: {
        type: 'string',
        enum: [...ACTIONS],
        default: 'start',
        description: 'Action to perform; defaults to start.',
      },
      ref: {
        type: 'string',
        description: 'Workflow bundle ref, required for start and resume; format <slug> or skill:<skill>/<slug>.',
      },
      input: {
        type: 'json',
        description: 'Workflow input for start, or the answer text for human_answer.',
      },
      reason: {
        type: 'string',
        description: 'Cancellation reason for cancel, or answer text for human_answer when input is omitted.',
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const agent = requireAgent(exec, 'workflow_run')
      const action: WorkflowAction = args.action ?? 'start'
      const ref = args.ref?.trim()
      if ((action === 'start' || action === 'resume') && (ref === undefined || ref.length === 0)) {
        throw new ToolArgsError([`ref is required for action ${action}`])
      }
      let state
      switch (action) {
        case 'start': {
          if (ref === undefined) throw new ToolArgsError(['ref is required for action start'])
          state = await ctx.graphWorkflows.start(agent, {
            ref,
            ...args.input === undefined ? {} : { input: args.input },
          })
          break
        }
        case 'resume': {
          if (ref === undefined) throw new ToolArgsError(['ref is required for action resume'])
          state = await ctx.graphWorkflows.resume(agent, { ref })
          break
        }
        case 'cancel':
          state = await ctx.graphWorkflows.cancel(agent, args.reason)
          break
        case 'status':
          state = ctx.graphWorkflows.status(agent)
          break
        case 'accept_graph_change':
          state = await ctx.graphWorkflows.acceptGraphChange(agent, {
            ...ref === undefined ? {} : { ref },
          })
          break
        case 'human_answer': {
          const answer = typeof args.input === 'string'
            ? args.input
            : args.reason
          if (answer === undefined || answer.length === 0) {
            throw new ToolArgsError(['human_answer requires a non-empty answer in input or reason'])
          }
          state = await ctx.graphWorkflows.humanAnswer(agent, answer)
          break
        }
      }
      const jsonState = JSON.parse(JSON.stringify(state)) as JsonValue
      return renderOutcome(action, jsonState, maxResultChars())
    },
    presentCall,
    presentResult,
  }))

  const distillToolName = config.distillToolName ?? 'workflow_distill'
  ctx.tools.register(defineTool({
    name: distillToolName,
    host: 'independent',
    description: DISTILL_DESCRIPTION,
    parameters: {
      slug: {
        type: 'string',
        required: true,
        description: 'Short kebab-case name for the draft (e.g. "weekly-report"); the draft ref is <slug>-draft.',
      },
      sessions: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional session ids or current/this/self to synthesize together; omit to distill THIS session.',
      },
      focus: {
        type: 'string',
        description: 'Optional scope or goal hint for the synthesizer (what to keep, parameterize, or drop).',
      },
      mode: {
        type: 'string',
        enum: ['auto', 'raw'],
        default: 'auto',
        description: 'auto (default) synthesizes with the advisor model preset and falls back to raw; raw is deterministic transcript segmentation.',
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const agent = requireAgent(exec, 'workflow_distill')
      const slug = args.slug.trim()
      if (slug.length === 0) throw new ToolArgsError(['slug must not be empty'])
      const result = await ctx.graphWorkflows.distill(agent, {
        slug,
        ...args.sessions === undefined ? {} : { sessions: args.sessions },
        ...args.focus === undefined ? {} : { focus: args.focus },
        ...args.mode === undefined ? {} : { mode: args.mode },
        signal: exec.signal,
      })
      return renderDistillOutcome(result, maxResultChars())
    },
    presentCall: presentDistillCall,
    presentResult: presentDistillResult,
  }))
}
