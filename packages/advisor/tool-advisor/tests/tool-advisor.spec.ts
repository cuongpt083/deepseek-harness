import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AdvisorService from '@deepseek-ai/dsh-advisor'
import * as ToolAdvisor from '../src/index.ts'

async function setup(preset = ''): Promise<{
  ctx: Context
  agent: Awaited<ReturnType<Context['agentLoop']['create']>>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(AdvisorService, { preset })
  await ctx.plugin(ToolAdvisor, { toolName: 'advisor' })
  const agent = await ctx.agentLoop.create(SessionId(`tool-advisor-${Math.random().toString(36).slice(2)}`), {})
  return { ctx, agent }
}

describe('dsh-tool-advisor', () => {
  it('stays registered with an empty preset and returns advisor_disabled', async () => {
    const { ctx, agent } = await setup('')
    expect(ctx.tools.get('advisor')).toBeDefined()
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('call-1'),
      name: 'advisor',
      arguments: { focus: 'review' },
      agent,
    })
    expect(result.isError).toBe(false)
    const text = result.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(text).toContain('advisor_disabled')
  })

  it('uses the configured tool name', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AdvisorService, { preset: '' })
    await ctx.plugin(ToolAdvisor, { toolName: 'ask_advisor' })
    expect(ctx.tools.get('ask_advisor')).toBeDefined()
    expect(ctx.tools.get('advisor')).toBeUndefined()
  })
})
