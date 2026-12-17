/**
 * Model-facing `advisor` tool. Registers whenever the advisor service is
 * mounted; an unconfigured preset returns `advisor_disabled` without calling a model.
 *
 * @module @deepseek-ai/dsh-tool-advisor
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-advisor'

/** Cordis plugin name. */
export const name = 'tool-advisor'

/** Required services; loading without the advisor service fails at load. */
export const inject = ['tools', 'advisor']

/** Tool configuration. */
export interface Config {
  /** Model-facing tool name (default `advisor`). */
  toolName?: string
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  toolName: z.string().default('advisor'),
})

const DESCRIPTION = `Ask a stronger consulting model for one advisory review of this session.

Use this when pacing or a gate asks for a consult, or when you need a second opinion on the plan, evidence, or next step. Provide an optional focus question (up to 500 characters) and up to 5 files you want reviewed verbatim. The advisor sees the transcript and harness-collected workspace evidence, then returns advice text followed by a structured ledger.

Refusals return a code and guidance: advisor_disabled (no preset configured), advisor_error (call failed; continue on your own), advisor_unavailable (model temporarily locked), insufficient_context (orient first, then call again), in_flight (identical consult already running), not_needed (already answered on the same evidence), budget_exhausted or max_uses_exceeded (budget ceiling reached), or turn_limit (per-request limit reached until the next user message).`

interface AdvisorArgs {
  focus?: string
  files?: string[]
}

/** Render one successful consult string as text content. */
function renderConsultText(value: string): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: value }]
}

/** Pure pending-state presentation. */
function presentCall(args: AdvisorArgs): ToolCallView {
  const focus = args.focus?.slice(0, 60)
  return {
    card: 'generic',
    title: focus === undefined || focus.length === 0 ? 'advisor consult' : `advisor consult: ${focus}`,
    rawInput: JSON.stringify(args),
  }
}

/** Completed presentation reuses the generic title with rendered advice. */
function presentResult(_args: AdvisorArgs, _result: { content: unknown[]; isError: boolean }): ToolResultView {
  return { card: 'generic', title: 'advisor result' }
}

/**
 * Register the configured advisor tool.
 * @param ctx - plugin context carrying tools and the advisor service.
 * @param config - tool naming configuration.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const toolName = config.toolName ?? 'advisor'
  ctx.tools.register(defineTool({
    name: toolName,
    host: 'independent',
    description: DESCRIPTION,
    parameters: {
      focus: {
        type: 'string',
        description: 'Optional concise question or focus for the advisor, truncated to 500 characters.',
      },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional file paths to include verbatim, at most 5 non-empty paths.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => renderConsultText(value),
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new ToolContextUnavailableError('advisor requires a calling agent')
      const outcome = await ctx.advisor.consult(agent, {
        ...args.focus === undefined ? {} : { focus: args.focus },
        ...args.files === undefined ? {} : { files: args.files },
        signal: exec.signal,
      })
      return outcome.text
    },
    presentCall,
    presentResult,
  }))
}
