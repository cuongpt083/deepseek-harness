import { describe, expect, it, onTestFinished } from 'vitest'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { foldSurface } from '@deepseek-ai/dsh-session-store'
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import ContextWastedService from '../src/index.ts'
import { assertKnownConfigKeys, resolveContextWastedConfig } from '../src/config.ts'
import type { ContextWastedConfigInput as Config, ContextWastedDropData } from '../src/index.ts'
import * as ToolContextWasted from '../../tool-context-wasted/src/index.ts'
import { wastedDropProjection } from '../src/wasted-drop.ts'

async function setup(
  config: Config = { enabled: true },
  mountTool = true,
): Promise<{
  ctx: Context
  agent: Awaited<ReturnType<Context['agentLoop']['create']>>
  serviceFiber: Awaited<ReturnType<Context['plugin']>>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  await ctx.plugin(AgentLoop, {})
  const serviceFiber = await ctx.plugin(ContextWastedService, config)
  if (mountTool) await ctx.plugin(ToolContextWasted)
  const agent = await ctx.agentLoop.create(
    brandString<SessionId>(`wasted-${Math.random().toString(36).slice(2)}`),
    { provider: 'mock', model: 'mock' },
  )
  return { ctx, agent, serviceFiber }
}

let pairwise = 0

function appendPair(
  session: Session,
  options: { turn?: number; openTurn?: boolean; text?: string } = {},
): { assistantSeq: number; resultSeq: number; callId: ToolCallId } {
  const turn = options.turn ?? 1
  const callId = brandString<ToolCallId>(`call-${++pairwise}`)
  if (options.openTurn === true) session.append('turn/start', { turn })
  session.append('step/start', { turn, step: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: `turn ${turn} input` }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const content = [
    ...options.text === undefined ? [] : [{ type: 'text' as const, text: options.text }],
    { type: 'tool-call' as const, id: callId, name: 'echo', arguments: '{}' },
  ]
  const assistant = session.append('assistant/message', {
    turn,
    step: 1,
    message: createAssistantMessage({
      content,
      source: { provider: 'mock', model: 'mock' },
    }),
    stream: [],
  }, { surfaceOp: 'append' })
  session.append('tool/call', { turn, step: 1, callId, name: 'echo', arguments: '{}' })
  const result = session.append('tool/result', {
    turn,
    step: 1,
    message: createToolResultMessage({
      callId,
      content: [{ type: 'text', text: 'tool output' }],
      isError: false,
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  return { assistantSeq: assistant.seq, resultSeq: result.seq, callId }
}

function closeTurn(session: Session, turn = 1): void {
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

describe('mark_context_wasted tool and projection (AC-94)', () => {
  it('rejects invalid config ranges and unknown keys (AC-03)', () => {
    expect(() => resolveContextWastedConfig({ maxIds: 0 })).toThrow(/maxIds/)
    expect(() => resolveContextWastedConfig({ maxIds: 501 })).toThrow(/maxIds/)
    expect(() => resolveContextWastedConfig({ cold_after_seconds: 29 })).toThrow(/cold_after_seconds/)
    expect(() => { assertKnownConfigKeys({ unknown: true }) }).toThrow(/unknown/)
  })

  it('hides the tool when contextWaste is disabled', async () => {
    const { ctx } = await setup({ enabled: false })
    expect(ctx.contextWaste.enabled).toBe(false)
    expect(ctx.tools.get('mark_context_wasted')).toBeUndefined()
  })

  it('marks recent results, returns a short count note, and rejects empty selections', async () => {
    const { ctx, agent } = await setup()
    const first = appendPair(agent.session)
    closeTurn(agent.session)
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('mark-1'),
      name: 'mark_context_wasted',
      arguments: { recent: 1, reason: 'already read' },
      agent,
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(textOf(result)).toBe('Marked 1 context item as wasted (already read).')
    expect(ctx.contextWaste.stateOf(agent.session).ids).toEqual([first.resultSeq])
    const marker = agent.session.snapshotEvents().find(e => e.type === 'context/wasted')
    expect(marker?.type === 'context/wasted' ? marker.data : undefined).toMatchObject({
      ids: [first.resultSeq],
      reason: 'already read',
    })

    const empty = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('mark-2'),
      name: 'mark_context_wasted',
      arguments: { ids: [] },
      agent,
    })
    expect(empty.isError).toBe(true)
    if (!empty.isError) throw new Error('expected failure')
    expect(empty.error.info?.code).toBe('context_wasted_empty')
    expect(textOf(empty)).toContain('context_wasted_empty')
    const unknown = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('mark-3'),
      name: 'mark_context_wasted',
      arguments: { ids: ['99999'] },
      agent,
    })
    expect(unknown.isError).toBe(true)
  })

  it('deduplicates marks and caps retained ids at maxIds while reads append nothing', async () => {
    const { ctx, agent } = await setup({ enabled: true, maxIds: 2 })
    const pairs = [appendPair(agent.session, { turn: 1, openTurn: true })]
    for (let index = 2; index <= 3; index++) pairs.push(appendPair(agent.session, { turn: index }))
    const before = agent.session.seq
    expect(ctx.contextWaste.stateOf(agent.session)).toEqual({ ids: [], dropped: [] })
    expect(ctx.contextWaste.stateOf(agent.session)).toEqual({ ids: [], dropped: [] })
    expect(agent.session.seq).toBe(before)

    await ctx.contextWaste.mark(agent.session, { recent: 3 })
    await ctx.contextWaste.mark(agent.session, { ids: [String(pairs[2]!.resultSeq)] })
    expect(ctx.contextWaste.stateOf(agent.session).ids).toEqual([
      pairs[1]!.resultSeq,
      pairs[2]!.resultSeq,
    ])
  })

  it('drops cold marked pairs outside the current turn and replays the recorded decision byte-identically', async () => {
    const { ctx, agent } = await setup({ enabled: true })
    const pair = appendPair(agent.session, { turn: 1, openTurn: true, text: 'explanation' })
    closeTurn(agent.session)
    await ctx.contextWaste.mark(agent.session, { recent: 1 })
    const before = agent.session.deriveMessages()
    expect(before.some(message => message.role === 'tool')).toBe(true)

    const originalNow = Date.now
    Date.now = () => originalNow() + 301_000
    let decision: ContextWastedDropData | undefined
    try {
      decision = await ctx.contextWaste.dropForSession(agent.session)
    } finally {
      Date.now = originalNow
    }
    expect(decision?.reason).toBe('cache-cold')
    expect(decision?.droppedSeq).toEqual([pair.assistantSeq, pair.resultSeq].sort((a, b) => a - b))
    const after = agent.session.deriveMessages()
    expect(after).toEqual(before.filter(message => message.role !== 'tool').map(message =>
      message.role === 'assistant' && message.content.some(block => block.type === 'tool-call')
        ? { ...message, content: message.content.filter(block => block.type !== 'tool-call') }
        : message))
    expect(after.some(message => message.role === 'tool')).toBe(false)
    // Assistant text survives; the dropped tool call block does not.
    const assistant = after.find(message => message.role === 'assistant')
    expect(assistant?.content).toEqual([{ type: 'text', text: 'explanation' }])
    expect(agent.session.deriveMessages()).toEqual(after)

    const events = agent.session.snapshotEvents()
    const folded = foldSurface(events, [wastedDropProjection])
    const source = events[pair.assistantSeq]
    if (source === undefined) throw new Error('expected assistant event')
    expect(deriveEventMessage(source, folded.projectedMessages)?.content).toEqual([{ type: 'text', text: 'explanation' }])
    const original = events[pair.resultSeq]
    if (original === undefined) throw new Error('expected result event')
    expect(original.type).toBe('tool/result')
    expect(deriveEventMessage(original)?.content).toEqual([{ type: 'text', text: 'tool output' }])
    expect(await ctx.contextWaste.dropForSession(agent.session)).toBeUndefined()
  })

  it('keeps current-turn pairs and warm-cache pairs untouched', async () => {
    const { ctx, agent } = await setup({ enabled: true })
    const current = appendPair(agent.session, { turn: 1, openTurn: true })
    await ctx.contextWaste.mark(agent.session, { recent: 1 })
    expect(await ctx.contextWaste.dropForSession(agent.session)).toBeUndefined()
    closeTurn(agent.session)

    const warmSession = appendPair(agent.session, { turn: 2, openTurn: true })
    closeTurn(agent.session, 2)
    // A fresh real request header marks the prompt cache warm.
    agent.session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock' } },
      reason: 'initial',
    })
    await ctx.contextWaste.mark(agent.session, { ids: [String(warmSession.resultSeq)] })
    expect(await ctx.contextWaste.dropForSession(agent.session)).toBeUndefined()
    expect(ctx.contextWaste.stateOf(agent.session).ids).toContain(current.resultSeq)
  })
})

describe('context-wasted live settings', () => {
  it('reads volatile caps and thresholds live and clamps projected ids', async () => {
    const { ctx, agent, serviceFiber } = await setup({ enabled: true, maxIds: 500 })
    const config = serviceFiber.effectiveConfig as import('../src/config.ts').Config
    const first = appendPair(agent.session, { turn: 1, openTurn: true })
    const second = appendPair(agent.session, { turn: 2 })
    closeTurn(agent.session)
    await ctx.contextWaste.mark(agent.session, { recent: 2 })
    expect(ctx.contextWaste.stateOf(agent.session).ids).toHaveLength(2)
    updateVolatile(config.maxIds, createVolatile(1))
    updateVolatile(config.cold_after_seconds, createVolatile(600))
    updateVolatile(config.drop_pair, createVolatile(false))
    serviceFiber.ctx.emit('loader/volatile-update', [['maxIds'], ['cold_after_seconds'], ['drop_pair']])
    expect(ctx.contextWaste.config).toMatchObject({ maxIds: 1, cold_after_seconds: 600, drop_pair: false })
    expect(ctx.contextWaste.stateOf(agent.session).ids).toEqual([second.resultSeq])
    expect(first.resultSeq).not.toBe(second.resultSeq)
    expect(await ctx.contextWaste.dropForSession(agent.session, { cold: true })).toBeUndefined()
  })
})
