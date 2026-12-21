import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createMessage } from '@deepseek-ai/dsh-llm'
import type { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import { foldSurface } from '@deepseek-ai/dsh-session-store'
import AdvisorService from '../src/index.ts'
import { ADVISOR_NUDGE_MARKER } from '../src/policy.ts'
import { AdvisorConsultId } from '../src/error.ts'
import { advisorToolNoteProjection } from '../src/tool-note.ts'
import { emptyLedger } from '../src/ledger.ts'

async function setup(): Promise<{ ctx: Context; session: Session }> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AdvisorService, { preset: '' })
  const session = await createLiveSession(ctx, { id: SessionId('advisor-projection') })
  return { ctx, session }
}

function toolResult(session: Session, callId: string): SessionSeq {
  const event = session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createMessage({
      role: 'tool',
      source: { kind: 'tool', callId: brandString<ToolCallId>(callId) },
      toolCallId: brandString<ToolCallId>(callId),
      content: [{ type: 'text', text: 'raw result' }],
    }),
  }, { surfaceOp: 'append' })
  return event.seq
}

describe('advisor projection', () => {
  it('reads state twice on an empty session without appending events (AC-21)', async () => {
    const { ctx, session } = await setup()
    expect(session.seq).toBe(0)
    ctx.advisor.stateOf(session)
    ctx.advisor.stateOf(session)
    expect(session.seq).toBe(0)
  })

  it('folds sessions, mode, reset, tool calls, consults, and resets transcript state (AC-23)', async () => {
    const { ctx, session } = await setup()
    session.append('advisor/session', { preset: 'strong', mode: 'coding', reasoningEffort: 'high', epoch: 1 })
    session.append('advisor/mode', { mode: 'brainstorm', epoch: 2 })
    session.append('tool/call', { turn: 1, step: 1, callId: brandString<ToolCallId>('r1'), name: 'read', arguments: '{}' })
    expect(ctx.advisor.stateOf(session).workSteps).toBe(0)
    session.append('tool/call', { turn: 1, step: 2, callId: brandString<ToolCallId>('w1'), name: 'write_file', arguments: '{"path":"src/a.ts"}' })
    session.append('tool/call', { turn: 1, step: 3, callId: brandString<ToolCallId>('w2'), name: 'write_file', arguments: '{"path":"src/b.ts"}' })
    expect(ctx.advisor.stateOf(session)).toMatchObject({
      preset: 'strong',
      mode: 'brainstorm',
      reasoningEffort: 'high',
      epoch: 2,
      workSteps: 2,
      cumulativeSteps: 2,
      writtenFiles: ['src/a.ts', 'src/b.ts'],
    })
    session.append('tool/call', { turn: 1, step: 4, callId: brandString<ToolCallId>('a1'), name: 'advisor', arguments: '{}' })
    expect(ctx.advisor.stateOf(session)).toMatchObject({ workSteps: 0, writtenFiles: [], cumulativeSteps: 2 })
    const consultId = AdvisorConsultId('consult-1')
    session.append('advisor/consult-prompt', {
      consultId,
      scopeDigest: 'd',
      focus: 'focus',
      files: [],
      provider: 'mock',
      model: 'mock-model',
      prompt: 'prompt',
      transcriptCount: 1,
    })
    session.append('advisor/consult-result', { consultId, ok: true, response: 'advice', verdict: 'proceed' })
    session.append('advisor/ledger', { ledger: { ...emptyLedger(), must_fix: ['m'], next_checkpoint: 'after_steps:5' } })
    session.append('advisor/review', {
      reviewId: 'r',
      scopeDigest: 'd',
      verdict: 'proceed',
      approved: true,
      reasons: [],
      manifestBefore: { root: '/r', head: 'h', paths: {} },
      manifestAfter: { root: '/r', head: 'h', paths: {} },
      bootId: 'old-boot',
      policy: 'evidence',
      epoch: 2,
      coverage: { root: '/r', files: { 'a.ts': 'blob' } },
    })
    session.append('advisor/nudge', { kind: 'first', text: `${ADVISOR_NUDGE_MARKER} go`, marker: 'm1' })
    session.append('advisor/scope-concluded', { scopeDigest: 's1' })
    session.append('advisor/checkpoint', { checkpointId: 'c1', kind: 'before_write', fired: true })
    const state = ctx.advisor.stateOf(session)
    expect(state.used).toBe(1)
    expect(state.turnUsed).toBe(1)
    expect(state.consultedInRun).toBe(true)
    expect(state.history).toHaveLength(1)
    expect(state.lastNudge?.marker).toBe('m1')
    expect(state.concluded).toEqual(['s1'])
    expect(state.checkpointFired['c1']).toBe(true)
    // Restart normalization keeps coverage but invalidates approval (AC-18).
    expect(state.review?.approved).toBe(false)
    expect(state.review?.reasons).toContain('restart: a new review is required')
    expect(state.review?.coverage.files['a.ts']).toBe('blob')
    session.append('advisor/user-approval', {
      approvalId: 'ap1',
      manifest: { root: '/r', head: 'h', paths: {} },
      actionClass: 'local_commit',
      targetKey: 'k',
      bootId: ctx.advisor.bootId,
      grant: 'allowed-once',
    })
    expect(ctx.advisor.activeUserApprovals(session)).toHaveLength(1)
    expect(ctx.advisor.consumeUserApproval(session, 'ap1', 'call-1')).toBe(true)
    expect(ctx.advisor.consumeUserApproval(session, 'ap1', 'call-2')).toBe(false)
    session.append('user/message', {
      role: 'user',
      content: [{ type: 'text', text: 'next request' }],
      source: { kind: 'user' },
      id: brandString<MessageId>('u1'),
    }, { surfaceOp: 'append' })
    expect(ctx.advisor.stateOf(session).turnUsed).toBe(0)
    expect(ctx.advisor.stateOf(session).consultedInRun).toBe(false)
    session.append('advisor/reset', { reason: 'transcript', previousCount: 5, count: 1 })
    const reset = ctx.advisor.stateOf(session)
    expect(reset.used).toBe(1)
    expect(reset.ledger.must_fix).toEqual(['m'])
    expect(reset.approvals).toHaveLength(1)
    expect(reset.turnUsed).toBe(0)
    expect(reset.consultedInRun).toBe(false)
    expect(reset.history).toEqual([])
    expect(reset.preset).toBe('strong')
    expect(reset.mode).toBe('brainstorm')
    expect(reset.epoch).toBe(2)
  })

  it('clears awaiting_user only on a real user message, never on an advisor steer', async () => {
    const { ctx, session } = await setup()
    session.append('advisor/ledger', { ledger: { ...emptyLedger(), must_fix: ['waiting'], awaiting_user: true } })
    session.append('user/message', {
      role: 'user',
      content: [{ type: 'text', text: 'advisor gate' }],
      source: { kind: 'advisor', marker: 'gate:done:0:1:1:0' },
      id: brandString<MessageId>('a1'),
    }, { surfaceOp: 'append' })
    expect(ctx.advisor.stateOf(session).ledger.awaiting_user).toBe(true)
    session.append('user/message', {
      role: 'user',
      content: [{ type: 'text', text: 'answer from user' }],
      source: { kind: 'user' },
      id: brandString<MessageId>('u1'),
    }, { surfaceOp: 'append' })
    expect(ctx.advisor.stateOf(session).ledger.awaiting_user).toBeUndefined()
    expect(ctx.advisor.stateOf(session).ledger.must_fix).toEqual(['waiting'])
  })

  it('does not append when the transcript count is unchanged (AC-23 baseline)', async () => {
    const { ctx, session } = await setup()
    session.append('advisor/session', { preset: 'strong', mode: 'coding', epoch: 1 })
    session.append('user/message', {
      role: 'user',
      content: [{ type: 'text', text: 'a' }],
      source: { kind: 'user' },
      id: brandString<MessageId>('u1'),
    }, { surfaceOp: 'append' })
    expect(ctx.advisor.synchronizeTranscript(session)).toBe(false)
    expect(ctx.advisor.synchronizeTranscript(session)).toBe(false)
    expect(session.snapshotEvents().some(event => event.type === 'advisor/reset')).toBe(false)
  })

  it('appends each advisor tool note once into an earlier tool result, byte-stable across derivations and replay (AC-22)', async () => {
    const { session } = await setup()
    const resultSeq = toolResult(session, 'call-1')
    session.append('advisor/tool-note', {
      noteId: 'note-1',
      targetSeq: resultSeq,
      kind: 'stuck',
      text: 'same failure as an earlier attempt',
    })
    const first = session.deriveMessages()
    const second = session.deriveMessages()
    expect(first).toEqual(second)
    const toolMessage = first.find(message => message.role === 'tool')
    expect(toolMessage?.content.map(block => block.type === 'text' ? block.text : '')).toEqual(['raw result', 'same failure as an earlier attempt'])
    const folded = foldSurface(session.snapshotEvents(), [advisorToolNoteProjection])
    expect(folded.projectedMessages.get(resultSeq)?.content).toEqual(toolMessage?.content)
    // The durable event still holds the original result.
    const original = session.snapshotEvents().find(event => event.type === 'tool/result' && event.seq === resultSeq)
    expect(original?.type === 'tool/result' ? original.data.message.content : []).toEqual([{ type: 'text', text: 'raw result' }])
  })

  it('rejects a note targeting a non-tool-result node', async () => {
    const { session } = await setup()
    const userEvent = session.append('user/message', {
      role: 'user',
      content: [{ type: 'text', text: 'u' }],
      source: { kind: 'user' },
      id: brandString<MessageId>('u1'),
    }, { surfaceOp: 'append' })
    expect(() => session.append('advisor/tool-note', {
      noteId: 'note-bad',
      targetSeq: userEvent.seq,
      kind: 'stuck',
      text: 'no',
    })).toThrow(/tool\/result/)
  })
})
