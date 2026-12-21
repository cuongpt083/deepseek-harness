import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AdvisorService from '@deepseek-ai/dsh-advisor'
import type { AdvisorConfigInput, AdvisorConsultId } from '@deepseek-ai/dsh-advisor'
import { emptyLedger } from '@deepseek-ai/dsh-advisor/ledger'
import * as ToolAdvisor from '@deepseek-ai/dsh-tool-advisor'
import * as AdvisorDriver from '../src/index.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

const callId = (raw: string): ToolCallId => brandString<ToolCallId>(raw)
const signal = new AbortController().signal

async function setup(
  script: ConstructorParameters<typeof MockAdapter>[0],
  counters: { writes: number; bash: number; goal: number },
  config: AdvisorConfigInput = {},
): Promise<{
  ctx: Context
  adapter: MockAdapter
  agent: Awaited<ReturnType<Context['agentLoop']['create']>>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(AdvisorService, {
    preset: 'strong',
    models: { strong: { provider: 'mock', model: 'strong-model' } },
    ...config,
  })
  await ctx.plugin(ToolAdvisor, { toolName: 'advisor' })
  ctx.tools.register(defineTool({
    name: 'write_file',
    host: 'independent',
    description: 'Write a file.',
    parameters: { path: { type: 'string', required: true }, content: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args) {
      counters.writes += 1
      return `wrote ${args.path}`
    },
  }))
  ctx.tools.register(defineTool({
    name: 'bash',
    host: 'independent',
    description: 'Run a command.',
    parameters: { command: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args) {
      counters.bash += 1
      if (args.command.includes('fail')) {
        throw new HarnessError('src/main.ts:12: error: expected value', 'EXEC_FAILED')
      }
      return 'ok'
    },
  }))
  ctx.tools.register(defineTool({
    name: 'update_goal',
    host: 'independent',
    description: 'Update a goal.',
    parameters: { action: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      counters.goal += 1
      return 'goal updated'
    },
  }))
  await ctx.plugin(AdvisorDriver, {})
  const agent = await ctx.agentLoop.create(
    SessionId(`driver-${Math.random().toString(36).slice(2)}`),
    { provider: 'mock', model: 'executor-model' },
  )
  return { ctx, adapter, agent }
}

function markConsulted(session: { append: (...args: never[]) => unknown }): void {
  const id = brandString<AdvisorConsultId>('pre-consult')
  const append = session.append as (type: string, data: unknown) => unknown
  append.call(session, 'advisor/consult-prompt', {
    consultId: id,
    scopeDigest: 'd',
    files: [],
    provider: 'mock',
    model: 'strong-model',
    prompt: 'p',
    transcriptCount: 0,
  })
  append.call(session, 'advisor/consult-result', { consultId: id, ok: true, response: 'advice' })
}

function runTool(ctx: Context, agent: unknown, name: string, args: unknown): ReturnType<typeof executeToolFixture> {
  return executeToolFixture(ctx, {
    signal,
    callId: callId(`call-${Math.random().toString(36).slice(2)}`),
    name,
    arguments: args,
    agent: agent as never,
  })
}

describe('advisor driver', () => {
  it('blocks before_write checkpoint before the write tool body runs, then allows one retry (AC-19)', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { ctx, agent } = await setup([], counters)
    agent.session.append('advisor/ledger', {
      ledger: { must_fix: [], verify: [], do_not: [], pitfalls: [], closed: [], next_checkpoint: 'before_write:**/*.ts' },
    })
    const first = await runTool(ctx, agent, 'write_file', { path: 'src/a.ts', content: 'x' })
    expect(first.isError).toBe(true)
    expect(counters.writes).toBe(0)
    const text = first.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(text).toContain('before_write')
    const checkpoint = agent.session.snapshotEvents().find(event => event.type === 'advisor/checkpoint')
    expect(checkpoint?.type === 'advisor/checkpoint' ? checkpoint.data : undefined).toMatchObject({
      kind: 'before_write',
      fired: true,
    })
    const second = await runTool(ctx, agent, 'write_file', { path: 'src/a.ts', content: 'x' })
    expect(second.isError).toBe(false)
    expect(counters.writes).toBe(1)
  })

  it('gates wrapped irreversible commands through ask and records a commit gate event (AC-24)', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { ctx, agent } = await setup([], counters)
    const result = await runTool(ctx, agent, 'bash', { command: "sudo sh -c 'git push'" })
    expect(result.isError).toBe(true)
    expect(counters.bash).toBe(0)
    const gate = agent.session.snapshotEvents().find(event => event.type === 'advisor/gate')
    expect(gate?.type === 'advisor/gate' ? gate.data : undefined).toMatchObject({
      kind: 'commit',
      decision: 'block',
      reason: 'publication',
    })
  })

  it('blocks update_goal complete without an approved review and emits advisor_review_required (goal gate)', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { ctx, agent } = await setup([], counters)
    const result = await runTool(ctx, agent, 'update_goal', { action: 'complete' })
    expect(result.isError).toBe(true)
    expect(counters.goal).toBe(0)
    const text = result.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(text).toContain('advisor_review_required')
    const gate = agent.session.snapshotEvents().find(event => event.type === 'advisor/gate')
    expect(gate?.type === 'advisor/gate' ? gate.data : undefined).toMatchObject({
      kind: 'goal',
      reason: 'advisor_review_required',
    })
  })

  it('fires after_exec checkpoint and appends its note to the tool result before the next request (AC-19, M3)', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { adapter, agent } = await setup([
      toolCallResponse('call-exec', 'bash', { command: 'pnpm test' }),
      textResponse('done'),
      textResponse('done again'),
    ], counters)
    markConsulted(agent.session)
    agent.session.append('advisor/ledger', {
      ledger: { must_fix: [], verify: [], do_not: [], pitfalls: [], closed: [], next_checkpoint: 'after_exec:pnpm test' },
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(counters.bash).toBe(1)
    expect(adapter.requests.length).toBeGreaterThanOrEqual(2)
    const events = agent.session.snapshotEvents()
    const checkpoint = events.find(event => event.type === 'advisor/checkpoint')
    expect(checkpoint?.type === 'advisor/checkpoint' ? checkpoint.data : undefined).toMatchObject({ kind: 'after_exec', fired: true })
    const note = events.find(event => event.type === 'advisor/tool-note')
    expect(note?.type === 'advisor/tool-note' ? note.data.kind : undefined).toBe('checkpoint')
    const resultEvent = events.find(event => event.type === 'tool/result')
    expect(note?.type === 'advisor/tool-note' && resultEvent?.type === 'tool/result' ? note.data.targetSeq === resultEvent.seq : false).toBe(true)
    const secondRequest = adapter.requests[1]
    const toolMessage = secondRequest?.messages.find(message => message.role === 'tool')
    expect(toolMessage?.content.some(block => block.type === 'text' && block.text.includes('Advisor checkpoint (after_exec)'))).toBe(true)
  })

  it('detects repeated failures by argument-independent signature and notes only the second call (AC-20, M3)', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { adapter, agent } = await setup([
      toolCallResponse('call-f1', 'bash', { command: 'node fail a' }),
      toolCallResponse('call-f2', 'bash', { command: 'node fail b' }),
      textResponse('done'),
      textResponse('done again'),
    ], counters)
    markConsulted(agent.session)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(counters.bash).toBe(2)
    expect(adapter.requests.length).toBeGreaterThanOrEqual(3)
    const events = agent.session.snapshotEvents()
    const stuck = events.filter(event => event.type === 'advisor/stuck')
    expect(stuck).toHaveLength(1)
    const notes = events.filter(event => event.type === 'advisor/tool-note')
    expect(notes).toHaveLength(1)
    const stuckData = stuck[0]?.type === 'advisor/stuck' ? stuck[0].data : undefined
    const noteData = notes[0]?.type === 'advisor/tool-note' ? notes[0].data : undefined
    expect(noteData?.kind).toBe('stuck')
    expect(stuckData?.callSeq).toBe(noteData?.targetSeq)
    const third = adapter.requests[2]
    const toolMessages = third?.messages.filter(message => message.role === 'tool') ?? []
    const lastTool = toolMessages.at(-1)
    expect(lastTool?.content.some(block => block.type === 'text' && block.text.includes('same failure as an earlier attempt'))).toBe(true)
  })

  it('emits a fixed-marker coding_result nudge via steer at turn-stopping (AC-10, M1)', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { adapter, agent } = await setup([
      toolCallResponse('call-w', 'write_file', { path: 'src/a.ts', content: 'x' }),
      textResponse('finished'),
      textResponse('still finished'),
    ], counters)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'implement' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(counters.writes).toBe(1)
    const events = agent.session.snapshotEvents()
    const nudge = events.find(event => event.type === 'advisor/nudge')
    expect(nudge?.type === 'advisor/nudge' ? nudge.data.kind : undefined).toBe('coding_result')
    const nudgeText = nudge?.type === 'advisor/nudge' ? nudge.data.text : ''
    expect(nudgeText.startsWith('[advisor-nudge]')).toBe(true)
    const injected = events.find(event => event.type === 'user/message' && event.data.source.kind === 'advisor')
    let injectedText = ''
    if (injected?.type === 'user/message') {
      const block = injected.data.content[0]
      if (block?.type === 'text') injectedText = block.text
    }
    expect(injectedText).toBe(nudgeText)
    const third = adapter.requests.at(-1)
    expect(third?.messages.some(message => message.source?.kind === 'advisor')).toBe(true)
  })

  it('does not nudge coding_result after only asking the user a question', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { ctx, adapter, agent } = await setup([
      toolCallResponse('call-ask', 'ask_user_question', { question: 'Which scope?' }),
      textResponse('waiting for your answer'),
      textResponse('must not run'),
    ], counters)
    ctx.tools.register(defineTool({
      name: 'ask_user_question',
      host: 'independent',
      description: 'Ask the user a question.',
      parameters: { question: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() {
        return 'answered'
      },
    }))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'design it' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const events = agent.session.snapshotEvents()
    expect(events.some(event => event.type === 'advisor/nudge')).toBe(false)
    expect(adapter.requests).toHaveLength(2)
  })

  it('steers an unchanged done gate once and then releases the turn', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { agent } = await setup([
      textResponse('finished'),
      textResponse('finished again'),
    ], counters)
    agent.session.append('advisor/ledger', {
      ledger: { ...emptyLedger(), must_fix: ['close me'] },
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'finish' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const events = agent.session.snapshotEvents()
    const gates = events.filter(event => event.type === 'advisor/gate' && event.data.kind === 'done')
    expect(gates).toHaveLength(1)
    expect(events.filter(event => event.type === 'assistant/message')).toHaveLength(2)
  })

  it('caps done-gate blocks per turn even when each block follows new work', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { agent } = await setup([
      toolCallResponse('w1', 'write_file', { path: 'src/a.ts', content: 'a' }),
      textResponse('finished one'),
      toolCallResponse('w2', 'write_file', { path: 'src/b.ts', content: 'b' }),
      textResponse('finished two'),
      toolCallResponse('w3', 'write_file', { path: 'src/c.ts', content: 'c' }),
      textResponse('finished three'),
    ], counters, { done_gate_max_blocks_per_turn: 2 })
    agent.session.append('advisor/ledger', {
      ledger: { ...emptyLedger(), must_fix: ['close me'] },
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'finish' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const gates = agent.session.snapshotEvents().filter(event => event.type === 'advisor/gate' && event.data.kind === 'done')
    expect(gates).toHaveLength(2)
    expect(counters.writes).toBe(3)
  })

  it('does not block a done gate while the ledger awaits the user and resumes after a real user message', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { ctx, adapter, agent } = await setup([
      toolCallResponse('mark-waiting', 'mark_awaiting', {}),
      textResponse('waiting'),
      textResponse('done after answer'),
      textResponse('still open'),
    ], counters)
    ctx.tools.register(defineTool({
      name: 'mark_awaiting',
      host: 'independent',
      description: 'Record an advisory response that waits for the user.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() {
        agent.session.append('advisor/ledger', {
          ledger: { ...emptyLedger(), must_fix: ['close me'], awaiting_user: true },
        })
        return 'marked waiting'
      },
    }))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'design it' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(adapter.requests).toHaveLength(2)
    expect(agent.session.snapshotEvents().some(event => event.type === 'advisor/gate')).toBe(false)
    expect(ctx.advisor.stateOf(agent.session).ledger.awaiting_user).toBe(true)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'use option B' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(ctx.advisor.stateOf(agent.session).ledger.awaiting_user).toBeUndefined()
    const gates = agent.session.snapshotEvents().filter(event => event.type === 'advisor/gate' && event.data.kind === 'done')
    expect(gates).toHaveLength(1)
    expect(adapter.requests).toHaveLength(4)
  })

  it('keeps an unmet done_when criterion blocking while the ledger awaits the user', async () => {
    const counters = { writes: 0, bash: 0, goal: 0 }
    const { agent } = await setup([
      textResponse('waiting'),
      textResponse('still waiting'),
    ], counters, { output_template: true, done_gate_done_when: true })
    agent.session.append('advisor/ledger', {
      ledger: { ...emptyLedger(), awaiting_user: true, done_when: [{ text: 'ship it', check: 'test', status: 'open' }] },
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'design it' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(agent.session.snapshotEvents().filter(event => event.type === 'advisor/gate')).toHaveLength(1)
  })
})
