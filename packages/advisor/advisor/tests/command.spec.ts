/** Per-session `/advisor` command: preset enable/disable, mode switching, status, and errors. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import type { SessionId } from '@deepseek-ai/dsh-session'
import AdvisorService from '../src/index.ts'
import type { AdvisorConfigInput as Config } from '../src/config.ts'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'

async function setup(config: Config = {
  preset: 'strong',
  models: {
    strong: { provider: 'mock', model: 'strong-model' },
    alt: { provider: 'mock', model: 'alt-model' },
  },
}): Promise<{
  ctx: Context
  agent: Awaited<ReturnType<Context['agentLoop']['create']>>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(AgentLoop, {})
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  await ctx.plugin(AdvisorService, config)
  const agent = await ctx.agentLoop.create(
    brandString<SessionId>(`advisor-command-${Math.random().toString(36).slice(2)}`),
    { provider: 'mock', model: 'executor-model' },
  )
  return { ctx, agent }
}

async function run(ctx: Context, agent: Awaited<ReturnType<Context['agentLoop']['create']>>, line: string): Promise<{ kind: string; text: string }> {
  const execution = await ctx.commands.execute(agent, line, [], new AbortController().signal)
  if (execution === undefined) throw new Error(`command did not resolve: ${line}`)
  return { kind: execution.result.kind, text: execution.result.text ?? '' }
}

describe('/advisor command', () => {
  it('registers and reports status with the deployment preset', async () => {
    const { ctx, agent } = await setup()
    expect(ctx.commands.list(agent).map(command => command.name)).toContain('advisor')
    const status = await run(ctx, agent, '/advisor status')
    expect(status.kind).toBe('success')
    expect(status.text).toContain('Advisor: enabled for this session.')
    expect(status.text).toContain('Effective preset: strong')
    expect(status.text).toContain('Mode: coding.')
    expect(status.text).toContain('Reasoning effort: model default.')
    expect(status.text).toContain('Configured presets: alt, strong.')
    expect((await run(ctx, agent, '/advisor')).text).toBe(status.text)
  })

  it('switches mode, disables for the session, re-enables with an explicit or default preset, and resets', async () => {
    const { ctx, agent } = await setup()
    const mode = await run(ctx, agent, '/advisor mode brainstorm')
    expect(mode.kind).toBe('success')
    expect(ctx.advisor.stateOf(agent.session).mode).toBe('brainstorm')
    const modeEvent = agent.session.snapshotEvents().findLast(event => event.type === 'advisor/mode')
    expect(modeEvent?.type === 'advisor/mode' ? modeEvent.data.mode : undefined).toBe('brainstorm')

    const off = await run(ctx, agent, '/advisor off')
    expect(off.kind).toBe('success')
    expect(ctx.advisor.enabledFor(agent.session)).toBe(false)
    expect(ctx.advisor.effectivePreset(agent.session)).toBe('off')

    const onDefault = await run(ctx, agent, '/advisor on')
    expect(onDefault.kind).toBe('success')
    expect(onDefault.text).toContain('preset "strong"')
    expect(ctx.advisor.enabledFor(agent.session)).toBe(true)
    expect(ctx.advisor.stateOf(agent.session).mode).toBe('brainstorm')

    const onAlt = await run(ctx, agent, '/advisor on alt')
    expect(onAlt.kind).toBe('success')
    expect(ctx.advisor.effectivePreset(agent.session)).toBe('alt')

    const preset = await run(ctx, agent, '/advisor preset strong')
    expect(preset.kind).toBe('success')
    expect(ctx.advisor.effectivePreset(agent.session)).toBe('strong')

    const cleared = await run(ctx, agent, '/advisor preset reset')
    expect(cleared.kind).toBe('success')
    expect(ctx.advisor.effectivePreset(agent.session)).toBe('strong')
    const sessionEvents = agent.session.snapshotEvents().filter(event => event.type === 'advisor/session')
    expect(sessionEvents.length).toBeGreaterThanOrEqual(3)

    const reset = await run(ctx, agent, '/advisor reset')
    expect(reset.kind).toBe('success')
    expect(ctx.advisor.stateOf(agent.session).mode).toBe('coding')
    expect(ctx.advisor.stateOf(agent.session).reasoningEffort).toBeUndefined()
  })

  it('rejects missing/invalid presets and modes and explains how to enable when no preset is configured', async () => {
    const { ctx, agent } = await setup({
      preset: '',
      models: { alt: { provider: 'mock', model: 'alt-model' } },
    })
    const noDefault = await run(ctx, agent, '/advisor on')
    expect(noDefault.kind).toBe('error')
    expect(noDefault.text).toContain('/advisor on <preset>')
    expect(noDefault.text).toContain('alt')

    const unknownPreset = await run(ctx, agent, '/advisor on missing')
    expect(unknownPreset.kind).toBe('error')
    expect(unknownPreset.text).toContain('Unknown advisor preset "missing"')
    expect(unknownPreset.text).toContain('alt')

    const badMode = await run(ctx, agent, '/advisor mode plan')
    expect(badMode.kind).toBe('error')
    expect(badMode.text).toContain('Unknown advisor mode "plan"')

    const badAction = await run(ctx, agent, '/advisor nope')
    expect(badAction.kind).toBe('error')
    expect(badAction.text).toContain('Unknown /advisor action "nope"')

    const enabled = await run(ctx, agent, '/advisor on alt')
    expect(enabled.kind).toBe('success')
    expect(ctx.advisor.enabledFor(agent.session)).toBe(true)
    const offArg = await run(ctx, agent, '/advisor off extra')
    expect(offArg.kind).toBe('error')
    const resetArg = await run(ctx, agent, '/advisor reset extra')
    expect(resetArg.kind).toBe('error')
  })
})
