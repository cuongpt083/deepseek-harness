/**
 * Model-facing `mark_context_wasted` tool. Registers only while
 * `contextWaste.enabled` is true; an empty selection returns the model error
 * code `context_wasted_empty`.
 *
 * @module @deepseek-ai/dsh-tool-context-wasted
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-context-wasted'

/** Cordis plugin name. */
export const name = 'tool-context-wasted'

/** Required services; loading without the wasted-context service fails at load. */
export const inject = ['tools', 'contextWaste']

/** Tool configuration. */
export interface Config {
  /** Model-facing tool name (default `mark_context_wasted`). */
  toolName?: string
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  toolName: z.string().default('mark_context_wasted'),
})

const DESCRIPTION = `Mark tool call/result pairs you have already absorbed as wasted context.

Use recent to mark the most recent tool results, or provide explicit decimal sequence ids from the session log. Marked pairs are omitted from later requests only when the prompt cache is cold, and pairs from the current turn are always kept. An empty selection or no matching ids returns the context_wasted_empty error.`

interface ContextWastedArgs {
  recent?: number
  ids?: string[]
  reason?: string
}

/** Render one count note as text content. */
function renderMarkText(value: string): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: value }]
}

/** Pure pending-state presentation. */
function presentCall(args: ContextWastedArgs): ToolCallView {
  return {
    card: 'generic',
    title: 'mark context wasted',
    rawInput: JSON.stringify(args),
  }
}

/** Completed presentation reuses the generic title. */
function presentResult(_args: ContextWastedArgs, _result: { content: unknown[]; isError: boolean }): ToolResultView {
  return { card: 'generic', title: 'mark context wasted result' }
}

/**
 * Register the wasted-context tool while the capability is enabled.
 * @param ctx - plugin context carrying tools and the wasted-context service.
 * @param config - tool naming configuration.
 */
export function apply(ctx: Context, config: Config = {}): void {
  if (!ctx.contextWaste.enabled) return
  const toolName = config.toolName ?? 'mark_context_wasted'
  ctx.tools.register(defineTool({
    name: toolName,
    host: 'independent',
    description: DESCRIPTION,
    parameters: {
      recent: {
        type: 'integer',
        description: 'Number of most recent tool results to mark (1 through 50).',
      },
      ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Explicit decimal sequence ids naming tool calls or results to mark.',
      },
      reason: {
        type: 'string',
        description: 'Optional short reason recorded with the mark event.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => renderMarkText(value),
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new ToolContextUnavailableError('mark_context_wasted requires a calling agent')
      const outcome = await ctx.contextWaste.mark(agent.session, {
        ...args.recent === undefined ? {} : { recent: args.recent },
        ...args.ids === undefined ? {} : { ids: args.ids },
        ...args.reason === undefined ? {} : { reason: args.reason },
      })
      const count = outcome.ids.length
      return `Marked ${count} context item${count === 1 ? '' : 's'} as wasted`
        + (outcome.reason === undefined ? '.' : ` (${outcome.reason}).`)
    },
    presentCall,
    presentResult,
  }))
}
