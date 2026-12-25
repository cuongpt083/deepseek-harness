import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  createAssistantMessage,
  createMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'
import type { AssistantMessage, ContentBlock, Message, ToolCallId, ToolCallBlock, UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionId, SessionEvent } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import ContextWastedService from '../../context-wasted/src/index.ts'
import ContextOptimizerService from '../src/index.ts'
import type { ContextOptimizerConfigInput as Config, ContextOptimizerStatus } from '../src/index.ts'
import { DEFAULT_CACHE_TTL_SECONDS, assertKnownConfigKeys, resolveContextOptimizerConfig } from '../src/config.ts'
import { optimizerDecisionProjection } from '../src/decision.ts'
import {
  committedSystemState,
  evaluateSystemPromptFreeze,
  EMPTY_SYSTEM_FREEZE_STATE,
} from '../src/freeze.ts'
import type { CommittedSystemState } from '../src/freeze.ts'
import {
  classifyJunk,
  rewriteMessage,
  selectTrimCut,
} from '../src/optimizer.ts'
import { foldSurface } from '@deepseek-ai/dsh-session-store'

const user = (text: string): UserMessage => createUserMessage({
  content: [{ type: 'text', text }],
  source: { kind: 'user' },
})

const assistantText = (text: string): AssistantMessage => createAssistantMessage({
  content: [{ type: 'text', text }],
  source: { provider: 'mock', model: 'mock' },
})

function toolCall(callId: string, args: string, name = 'exec'): ToolCallBlock {
  return { type: 'tool-call', id: brandString<ToolCallId>(callId), name, arguments: args }
}

const assistantCalls = (content: ContentBlock[]): AssistantMessage => createAssistantMessage({
  content,
  source: { provider: 'mock', model: 'mock' },
})

const toolResult = (callId: string, text: string, isError = false): Message => createToolResultMessage({
  callId: brandString<ToolCallId>(callId),
  content: [{ type: 'text', text }],
  isError,
})

function history(turns: number): Message[] {
  const messages: Message[] = [
    createMessage({ role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' } }),
  ]
  for (let index = 0; index < turns; index += 1) {
    messages.push(user(`u${index}`), assistantText(`a${index}`))
  }
  return messages
}

async function setup(
  config: Config,
  withWaste = false,
): Promise<{
  ctx: Context
  agent: Awaited<ReturnType<Context['agentLoop']['create']>>
  serviceFiber: Awaited<ReturnType<Context['plugin']>>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TokenMeter)
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  await ctx.plugin(AgentLoop, {})
  if (withWaste) await ctx.plugin(ContextWastedService, { enabled: true })
  const serviceFiber = await ctx.plugin(ContextOptimizerService, config)
  const agent = await ctx.agentLoop.create(
    brandString<SessionId>(`optimizer-${Math.random().toString(36).slice(2)}`),
    { provider: 'mock', model: 'mock' },
  )
  return { ctx, agent, serviceFiber }
}

function appendTurn(
  session: Session,
  turn: number,
  text: string,
  options: {
    assistant?: ContentBlock[]
    toolCallId?: string
    toolArguments?: string
    toolText?: string
    toolError?: boolean
  } = {},
): { userSeq: SessionSeq; assistantSeq: SessionSeq; resultSeq?: SessionSeq } {
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step: 1 })
  const userEvent = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const assistantEvent = session.append('assistant/message', {
    turn,
    step: 1,
    message: assistantCalls(options.assistant ?? [{ type: 'text', text: `a${turn}` }]),
    stream: [],
  }, { surfaceOp: 'append' })
  let resultSeq: SessionSeq | undefined
  if (options.toolCallId !== undefined) {
    const callId = brandString<ToolCallId>(options.toolCallId)
    session.append('tool/call', {
      turn,
      step: 1,
      callId,
      name: 'exec',
      arguments: options.toolArguments ?? '{}',
    })
    const result = session.append('tool/result', {
      turn,
      step: 1,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: options.toolText ?? 'ok' }],
        isError: options.toolError ?? false,
      }),
    }, { surfaceOp: 'append' })
    resultSeq = result.seq
  }
  session.append('step/end', { turn, step: 1 })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
  return {
    userSeq: userEvent.seq,
    assistantSeq: assistantEvent.seq,
    ...resultSeq === undefined ? {} : { resultSeq },
  }
}

async function invokePreStep(
  ctx: Context,
  agent: Awaited<ReturnType<Context['agentLoop']['create']>>,
  turn: number,
  claimed: readonly Message[] = [user(`turn ${turn}`)],
): Promise<void> {
  const signal = new AbortController().signal
  const selection = { provider: 'mock', model: 'mock' }
  const messages = claimed.filter(message => message.role === 'user') as never[]
  await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { messages, turn, step: 1, signal, modelSelection: selection },
    () => Promise.resolve({ kind: 'enter', messages }),
  )
}

function optimizerEvents(session: Session): SessionEvent[] {
  return session.snapshotEvents().filter(event => event.type === 'context/optimize')
}

describe('context optimizer configuration', () => {
  it('reproduces every default and validates ranges and unknown keys (AC-03)', () => {
    expect(resolveContextOptimizerConfig()).toEqual({
      enabled: false,
      optimize: false,
      trim: { enabled: false, max_turns: 20 },
      pruning: {
        enabled: false,
        keep_last_assistants: 3,
        soft_trim_ratio: 0.3,
        hard_clear_ratio: 0.5,
        min_prunable_tool_chars: 50_000,
      },
      freeze_system_prompt: false,
      freeze_max_hold_minutes: 60,
      cache_ttl_seconds: null,
    })
    expect(() => resolveContextOptimizerConfig({ trim: { max_turns: 0 } })).toThrow(/trim.max_turns/)
    expect(() => resolveContextOptimizerConfig({ pruning: { keep_last_assistants: 101 } })).toThrow(/keep_last_assistants/)
    expect(() => resolveContextOptimizerConfig({ pruning: { soft_trim_ratio: 1.1 } })).toThrow(/soft_trim_ratio/)
    expect(() => resolveContextOptimizerConfig({ pruning: { hard_clear_ratio: -0.1 } })).toThrow(/hard_clear_ratio/)
    expect(() => resolveContextOptimizerConfig({ freeze_max_hold_minutes: 0 })).toThrow(/freeze_max_hold_minutes/)
    expect(() => resolveContextOptimizerConfig({ cache_ttl_seconds: 29 })).toThrow(/cache_ttl_seconds/)
    expect(() => { assertKnownConfigKeys({ extra: true }) }).toThrow(/unknown config key/)
    expect(() => { assertKnownConfigKeys({ trim: { enabled: true } }) }).not.toThrow()
    expect(() => resolveContextOptimizerConfig({ trim: { unknown: true } as never })).toThrow(/unknown trim config key/)
    expect(() => resolveContextOptimizerConfig({ pruning: { unknown: true } as never })).toThrow(/unknown pruning config key/)
    expect(DEFAULT_CACHE_TTL_SECONDS).toBe(300)
  })
})

describe('optimizer pure transforms (AC-96)', () => {
  it('cuts whole blocks at user-turn boundaries and respects max turns and keep_last_assistants', () => {
    const seven = history(7)
    const cut = selectTrimCut(seven, 4, 0)
    expect(cut).toBe(1 + 4 * 2)
    const out = seven.slice(cut!)
    expect(out.filter(message => message.role === 'user').map(message => (message.content[0] as { text: string }).text))
      .toEqual(['u4', 'u5', 'u6'])
    expect(selectTrimCut(history(3), 4, 0)).toBeNull()
    expect(selectTrimCut(history(7), 4, 8)).toBeNull()
  })

  it('classifies junk before the live turn and protects the live turn', () => {
    const messages: Message[] = [
      createMessage({ role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' } }),
      user('heartbeat'),
      assistantText('HEARTBEAT_OK'),
      user('do work'),
      assistantText(''),
      assistantCalls([toolCall('c1', '{}')]),
      toolResult('c1', 'Error: boom', true),
      assistantText('done'),
      user('live'),
      assistantText(''),
    ]
    const classification = classifyJunk(messages)
    expect([...classification.dropped].sort((a, b) => a - b)).toEqual([1, 2, 4, 5, 6])
    const rewritten = rewriteMessage(messages[5]!, {})
    expect(rewritten).toBeNull()
    expect(rewriteMessage(messages[6]!, {})).toBeNull()
  })

  it('rewrites heredocs deterministically and preserves tool pairing', () => {
    const script = "cat > x.py <<'EOF'\n" + 'print(1)\n'.repeat(400) + 'EOF'
    const messages: Message[] = [
      createMessage({ role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' } }),
      user('write'),
      assistantCalls([toolCall('c1', JSON.stringify({ command: script }))]),
      toolResult('c1', 'ok'),
      assistantText('written'),
      user('next'),
    ]
    const policy = { limit: 5 }
    const classification = classifyJunk(messages, policy)
    expect(classification.dropped.size).toBe(0)
    expect([...classification.rewritten]).toEqual([2])
    const first = rewriteMessage(messages[2]!, policy)
    const second = rewriteMessage(messages[2]!, policy)
    expect(first).toEqual(second)
    expect(first).not.toBeNull()
    const block = first!.content[0] as ToolCallBlock
    const args = JSON.parse(block.arguments) as { command: string }
    expect(args.command).toContain('script body elided')
    expect(rewriteMessage(messages[3]!, policy)).toBeNull()
  })

  it('keeps deterministic rewrites and junk classification stable across generated inputs', () => {
    let seed = 0x51ed270b
    const next = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }
    for (let index = 0; index < 40; index += 1) {
      const repeat = 40 + next() % 200
      const body = Array.from({ length: repeat }, (_, line) => `line-${index}-${line}-${next() % 97}`).join('\n')
      const script = `cat > file-${index}.txt <<'EOF'\n${body}\nEOF`
      const argumentsText = JSON.stringify({ command: script, label: `case-${index}` })
      const call = assistantCalls([toolCall(`property-${index}`, argumentsText)])
      const result = toolResult(
        `property-${index}`,
        `${body}\n<system-reminder>[todo-nudge] stale</system-reminder>\n${'z'.repeat(50_000 + next() % 1000)}`,
      )
      const messages: Message[] = [user(`task ${index}`), call, result, assistantText('done'), user('live')]
      const firstClass = classifyJunk(messages)
      const secondClass = classifyJunk(messages)
      expect([...firstClass.dropped]).toEqual([...secondClass.dropped])
      expect([...firstClass.rewritten]).toEqual([...secondClass.rewritten])
      expect(rewriteMessage(call, {})).toEqual(rewriteMessage(call, {}))
      const firstResult = rewriteMessage(result, { resultMaxChars: 50_000 })
      const secondResult = rewriteMessage(result, { resultMaxChars: 50_000 })
      expect(firstResult).toEqual(secondResult)
      expect(firstResult).not.toBeNull()
    }
  })

  it('strips stale nudges and elides oversized results deterministically while protecting the live turn', () => {
    const contentWithNudge = [
      'Command output: success\n',
      '<system-reminder>\n[other-info] Keep this reminder intact.\n</system-reminder>\n',
      '<system-reminder>\n[todo-nudge] Remember to check your active todos.\n</system-reminder>\n',
      '<system-reminder>[prune-nudge] context is large</system-reminder>\n',
      'Final log line.',
    ].join('')
    const tool = toolResult('call_123', contentWithNudge)
    const messages = [user('run task'), assistantCalls([toolCall('call_123', '{}')]), tool, assistantText('done'), user('live')]
    const classification = classifyJunk(messages)
    expect([...classification.rewritten]).toEqual([2])
    const shrunk = rewriteMessage(tool, {})
    const text = (shrunk!.content[0] as { text: string }).text
    expect(text).not.toContain('[todo-nudge]')
    expect(text).not.toContain('[prune-nudge]')
    expect(text).toContain('[other-info] Keep this reminder intact.')
    expect(text).toContain('Command output: success')
    expect(text).toContain('Final log line.')
    expect(shrunk!.role).toBe('tool')

    const liveTool = toolResult('call_live', 'output\n<system-reminder>[todo-nudge] active</system-reminder>')
    const liveMessages = [user('hello'), assistantCalls([toolCall('call_live', '{}')]), liveTool]
    const liveClassification = classifyJunk(liveMessages)
    expect(liveClassification.rewritten.size).toBe(0)
    expect(rewriteMessage(liveTool, {})?.content).not.toEqual(liveTool.content)

    const bigText = 'x'.repeat(60_000)
    const big = toolResult('big', bigText)
    const elided = rewriteMessage(big, { resultMaxChars: 50_000, elideResults: true })
    const elidedText = (elided!.content[0] as { text: string }).text
    expect(elidedText).toContain('chars elided')
    expect(elidedText.length).toBeLessThan(bigText.length)
    expect(rewriteMessage(big, { resultMaxChars: 50_000, elideResults: false })).toBeNull()
  })
})

function presentation(sections: { name: string; order: number; text: string }[]): {
  sections: { name: string; order: number; text: string; interpolate?: boolean }[]
  contexts: []
  variables: Record<string, string | undefined>
} {
  return { sections: sections.map(section => ({ ...section, interpolate: false })), contexts: [], variables: {} }
}

function committed(sections: { name: string; order: number; text: string }[]): CommittedSystemState {
  return { sections: sections.map(section => ({ ...section })), complete: false, needsRebuild: false }
}

describe('system prompt freeze (AC-96)', () => {
  const config = { freeze_system_prompt: true, freeze_max_hold_minutes: 1 }

  it('holds soft content drift while warm and adopts it when cold', () => {
    const v1 = presentation([{ name: 'a', order: 1, text: 'v1' }])
    const v2 = presentation([{ name: 'a', order: 1, text: 'v2' }])
    const base = evaluateSystemPromptFreeze({
      presentation: v1,
      committed: committed([{ name: 'a', order: 1, text: 'v1' }]),
      now: 1000,
      cold: false,
      config,
      state: EMPTY_SYSTEM_FREEZE_STATE,
      historyHead: SessionSeq(1),
    })
    expect(base.action).toBe('none')
    const held = evaluateSystemPromptFreeze({
      presentation: v2,
      committed: committed([{ name: 'a', order: 1, text: 'v1' }]),
      now: 1010,
      cold: false,
      config,
      state: base.state,
      historyHead: SessionSeq(1),
    })
    expect(held.action).toBe('hold')
    expect(held.presentation.sections[0]?.text).toBe('v1')
    const adopted = evaluateSystemPromptFreeze({
      presentation: v2,
      committed: committed([{ name: 'a', order: 1, text: 'v1' }]),
      now: 1010 + 301_000,
      cold: true,
      config,
      state: held.state,
      historyHead: SessionSeq(1),
    })
    expect(adopted.action).toBe('adopt')
    expect(adopted.presentation.sections[0]?.text).toBe('v2')
  })

  it('holds structural drift while warm and adopts after max hold or history rewrite', () => {
    const v1 = presentation([{ name: 'a', order: 1, text: 'v1' }])
    const v2 = presentation([
      { name: 'a', order: 1, text: 'v1' },
      { name: 'b', order: 2, text: 'new' },
    ])
    const base = evaluateSystemPromptFreeze({
      presentation: v1,
      committed: committed([{ name: 'a', order: 1, text: 'v1' }]),
      now: 1000,
      cold: false,
      config,
      state: EMPTY_SYSTEM_FREEZE_STATE,
      historyHead: SessionSeq(1),
    })
    const held = evaluateSystemPromptFreeze({
      presentation: v2,
      committed: committed([{ name: 'a', order: 1, text: 'v1' }]),
      now: 1030,
      cold: false,
      config,
      state: base.state,
      historyHead: SessionSeq(1),
    })
    expect(held.action).toBe('hold')
    expect(held.presentation.sections).toHaveLength(1)
    const bounded = evaluateSystemPromptFreeze({
      presentation: v2,
      committed: committed([{ name: 'a', order: 1, text: 'v1' }]),
      now: 1000 + 60_001,
      cold: false,
      config,
      state: held.state,
      historyHead: SessionSeq(1),
    })
    expect(bounded.action).toBe('adopt')
    const rewritten = evaluateSystemPromptFreeze({
      presentation: v2,
      committed: committed([{ name: 'a', order: 1, text: 'v1' }]),
      now: 1010,
      cold: false,
      config,
      state: base.state,
      historyHead: SessionSeq(999),
    })
    expect(rewritten.action).toBe('adopt')
  })

  it('folds committed sections from system/message events', async () => {
    const { agent } = await setup({ enabled: true })
    const message = createMessage({
      role: 'system',
      content: [{ type: 'text', text: 'v1' }],
      source: {
        kind: 'system-prompt',
        sections: [{ name: 'a', order: 1, state: 'active', contentIndex: 0 }],
      },
    })
    agent.session.append('system/message', { turn: 1, step: 1, message }, { surfaceOp: 'append' })
    expect(committedSystemState(agent.session.snapshotEvents())).toEqual({
      sections: [{ name: 'a', order: 1, text: 'v1' }],
      complete: false,
      needsRebuild: false,
    })
  })
})

describe('optimizer service cold decisions (AC-96)', () => {
  it('trims and prunes only when cold, latches while warm, and logs complete decisions', async () => {
    const now = { value: 1_000_000 }
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now.value)
    onTestFinished(() => { spy.mockRestore() })
    const { ctx, agent } = await setup({
      enabled: true,
      optimize: true,
      trim: { enabled: true, max_turns: 2 },
      pruning: { keep_last_assistants: 0 },
    })
    const session = agent.session
    const t1 = appendTurn(session, 1, 'heartbeat', {
      assistant: [{ type: 'text', text: 'HEARTBEAT_OK' }],
    })
    const t2 = appendTurn(session, 2, 'do work', {
      assistant: [toolCall('c1', '{}')],
      toolCallId: 'c1',
      toolText: 'Error: boom',
      toolError: true,
    })
    appendTurn(session, 3, 'third')
    const before = session.deriveMessages()
    expect(before.some(message => message.role === 'tool')).toBe(true)

    now.value += (DEFAULT_CACHE_TTL_SECONDS + 1) * 1000
    await invokePreStep(ctx, agent, 4)
    const events = optimizerEvents(session)
    expect(events).toHaveLength(1)
    const decision = events[0]!
    expect(decision.type === 'context/optimize' ? decision.data.droppedSeq : []).toContain(t1.userSeq)
    expect(decision.type === 'context/optimize' ? decision.data.droppedSeq : []).toContain(t2.resultSeq)
    const after = session.deriveMessages()
    expect(after.some(message => message.role === 'user' && message.content[0]?.type === 'text' && message.content[0].text === 'heartbeat')).toBe(false)
    expect(after.some(message => message.role === 'user' && message.content[0]?.type === 'text' && message.content[0].text === 'do work')).toBe(false)
    expect(after.some(message => message.role === 'user' && message.content[0]?.type === 'text' && message.content[0].text === 'third')).toBe(true)

    const state = ctx.contextOptimizer.stateOf(session)
    expect(state.latched).toEqual({ optimize: true, trim: true })
    const status: ContextOptimizerStatus = ctx.contextOptimizer.statusFor(session)
    expect(status.optimize.pending).toBe(false)
    expect(status.trim.pending).toBe(false)
    expect(status.decisions).toBe(1)
    expect(status.pressure.level).toBeDefined()

    // Warm cache holds the previous shape and does not drop newly appended history.
    now.value += 1000
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock' } },
      reason: 'initial',
    })
    appendTurn(session, 4, 'fourth')
    await invokePreStep(ctx, agent, 5)
    expect(optimizerEvents(session)).toHaveLength(1)
    expect(session.deriveMessages().some(message => message.role === 'user'
      && message.content[0]?.type === 'text' && message.content[0].text === 'third')).toBe(true)

    // A later cold step advances the trim boundary and appends another decision.
    now.value += (DEFAULT_CACHE_TTL_SECONDS + 1) * 1000
    await invokePreStep(ctx, agent, 6)
    expect(optimizerEvents(session)).toHaveLength(2)
    const stateAfter = ctx.contextOptimizer.stateOf(session)
    expect(stateAfter.decisions).toBe(2)
  })

  it('keeps warmed prefixes byte-identical across steps and replays logged decisions identically', async () => {
    const now = { value: 1_000_000 }
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now.value)
    onTestFinished(() => { spy.mockRestore() })
    const { ctx, agent } = await setup({
      enabled: true,
      optimize: true,
      trim: { enabled: true, max_turns: 2 },
      pruning: { keep_last_assistants: 0 },
    })
    const session = agent.session
    appendTurn(session, 1, 'heartbeat', { assistant: [{ type: 'text', text: 'HEARTBEAT_OK' }] })
    appendTurn(session, 2, 'second')
    appendTurn(session, 3, 'third')
    now.value += (DEFAULT_CACHE_TTL_SECONDS + 1) * 1000
    await invokePreStep(ctx, agent, 4)
    const cold = JSON.stringify(session.deriveMessages())
    const eventCount = optimizerEvents(session).length
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock' } },
      reason: 'initial',
    })
    await invokePreStep(ctx, agent, 5)
    expect(JSON.stringify(session.deriveMessages())).toBe(cold)
    expect(optimizerEvents(session)).toHaveLength(eventCount)
    const events = await session.readEvents()
    const folded = foldSurface(events, [optimizerDecisionProjection])
    const replay: Message[] = []
    for (const node of folded.nodes) {
      const event = events[node]
      if (event === undefined || event.type === 'system/message' || event.type === 'developer/message') continue
      const projected = folded.projectedMessages.get(node)
      if (projected !== undefined) {
        if (projected.content.length > 0) replay.push(projected)
        continue
      }
      if (event.type === 'user/message') replay.push(event.data)
      else if (event.type === 'assistant/message' || event.type === 'tool/result') {
        if (event.data.message.content.length > 0) replay.push(event.data.message)
      }
    }
    // The other plugin projections (none here) and prior tail drops reproduce the live derivation.
    expect(JSON.stringify(replay)).toBe(cold)
  })

  it('hands marked wasted pairs to the wasted-context projection on cold steps', async () => {
    const now = { value: 1_000_000 }
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now.value)
    onTestFinished(() => { spy.mockRestore() })
    const { ctx, agent } = await setup({ enabled: true }, true)
    const session = agent.session
    const pair = appendTurn(session, 1, 'look', {
      assistant: [toolCall('c1', '{}')],
      toolCallId: 'c1',
      toolText: 'huge dump',
    })
    await ctx.contextWaste.mark(session, { ids: [String(pair.resultSeq)] })
    now.value += (DEFAULT_CACHE_TTL_SECONDS + 1) * 1000
    await invokePreStep(ctx, agent, 2)
    expect(session.snapshotEvents().some(event => event.type === 'context/wasted-drop')).toBe(true)
    const messages = session.deriveMessages()
    expect(messages.some(message => message.role === 'tool')).toBe(false)
    expect(messages.some(message => message.role === 'assistant'
      && message.content.some(block => block.type === 'tool-call'))).toBe(false)
  })

  it('restores previous optimizer drops when a later decision supersedes them', async () => {
    const { ctx, agent } = await setup({ enabled: true })
    const session = agent.session
    const pair = appendTurn(session, 1, 'hello')
    const decision = {
      decisionId: 'd1',
      reason: 'cache-cold' as const,
      marker: 'context-optimize:d1',
      policy: { optimize: false, trim: false },
      trimAnchorSeq: null,
      droppedSeq: [pair.userSeq, pair.assistantSeq],
      rewritten: [],
      restored: [],
    }
    session.append('context/optimize', decision)
    expect(session.deriveMessages()).toEqual([])
    const restored = {
      ...decision,
      decisionId: 'd2',
      marker: 'context-optimize:d2',
      droppedSeq: [],
      restored: [{
        seq: pair.userSeq,
        content: [{ type: 'text' as const, text: 'hello' }],
      }],
    }
    session.append('context/optimize', restored)
    const messages = session.deriveMessages()
    expect(messages.some(message => message.role === 'user')).toBe(true)
    const events = session.snapshotEvents()
    const folded = foldSurface(events, [optimizerDecisionProjection])
    expect(folded.nodes.length).toBeGreaterThan(0)
    expect(ctx.contextOptimizer.stateOf(session).droppedSeq).toEqual([])
  })

  it('reading status appends no events', async () => {
    const { ctx, agent } = await setup({ enabled: true })
    const before = agent.session.seq
    const status = ctx.contextOptimizer.statusFor(agent.session)
    expect(status.enabled).toBe(true)
    expect(status.decisions).toBe(0)
    expect(agent.session.seq).toBe(before)
  })

  it('reports soft-budget pressure while retaining the technical context capacity', async () => {
    const { ctx, agent } = await setup({ enabled: true })
    const session = agent.session
    appendTurn(session, 1, 'hello')
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock' } },
      reason: 'initial',
    })
    session.append('request/context', { provider: 'mock', model: 'mock', contextWindow: 10_000 })
    const withdrawCompaction = ctx.provide('compaction', {
      budgetFor: () => ({ budgetTokens: 10, automatic: true }),
    } as never)
    onTestFinished(withdrawCompaction)
    const status = ctx.contextOptimizer.statusFor(session)
    expect(status.pressure.contextWindow).toBe(10_000)
    expect(status.pressure.budget).toEqual({ budgetTokens: 10, automatic: true })
    expect(status.pressure.ratio).toBe(status.pressure.tokens / 10)
    expect(status.pressure.level).toBe('hard')
    ctx.set('compaction', {
      budgetFor: () => ({ budgetTokens: 10, automatic: false }),
    } as never)
    const manual = ctx.contextOptimizer.statusFor(session)
    expect(manual.pressure).toMatchObject({ contextWindow: 10_000, budget: { budgetTokens: 10, automatic: false } })
    expect(manual.pressure.ratio).toBe(manual.pressure.tokens / 10_000)
  })
})

describe('context optimizer live settings', () => {
  it('reads volatile policy fields live and rejects invalid nested updates', async () => {
    const { ctx, agent, serviceFiber } = await setup({ enabled: false })
    const config = serviceFiber.effectiveConfig as import('../src/config.ts').Config
    expect(ctx.contextOptimizer.statusFor(agent.session)).toMatchObject({ enabled: false })
    updateVolatile(config.enabled, createVolatile(true))
    updateVolatile(config.optimize, createVolatile(true))
    updateVolatile(config.trim, createVolatile({ enabled: true, max_turns: 8 }))
    updateVolatile(config.cache_ttl_seconds, createVolatile(900))
    serviceFiber.ctx.emit('loader/volatile-update', [['enabled'], ['optimize'], ['trim'], ['cache_ttl_seconds']])
    expect(ctx.contextOptimizer.statusFor(agent.session)).toMatchObject({
      enabled: true,
      optimize: { enabled: true },
      trim: { enabled: true },
    })
    expect(ctx.contextOptimizer.config.cache_ttl_seconds).toBe(900)
    expect(() => serviceFiber.resolveConfig({ trim: { unknown: true } })).toThrow(/unknown trim config key/)
  })
})
