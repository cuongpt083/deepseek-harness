import { describe, expect, it, onTestFinished } from 'vitest'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import AdvisorService from '../src/index.ts'
import type { AdvisorConfigInput as Config } from '../src/config.ts'
import { resolveAdvisorConfig } from '../src/config.ts'
import { buildReviewerSystemPrompt } from '../src/consult.ts'
import { MockAdapter, maxTokensResponse, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

function response(text: string, json?: unknown): ReturnType<typeof textResponse> {
  return textResponse(json === undefined ? text : `${text}\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\``)
}

async function setup(
  script: ConstructorParameters<typeof MockAdapter>[0],
  config: Config = {},
): Promise<{
  ctx: Context
  adapter: MockAdapter
  agent: Awaited<ReturnType<typeof createTestAgent>>
  serviceFiber: Awaited<ReturnType<Context['plugin']>>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.use(AgentLoop, {})
  const serviceFiber = await ctx.use(AdvisorService, {
    preset: 'strong',
    models: { strong: { provider: 'mock', model: 'strong-model' } },
    ...config,
  })
  const agent = await createTestAgent(ctx,
    brandString<SessionId>(`advisor-${Math.random().toString(36).slice(2)}`),
    { provider: 'mock', model: 'executor-model' },
  )
  return { ctx, adapter, agent, serviceFiber }
}

describe('advisor service consult', () => {
  it('returns advisor_disabled when no preset is configured without calling the model', async () => {
    const { ctx, adapter, agent } = await setup([], { preset: '' })
    const outcome = await ctx.advisor.consult(agent)
    expect(outcome.ok).toBe(false)
    expect(outcome.code).toBe('advisor_disabled')
    expect(outcome.text).toContain('advisor_disabled')
    expect(adapter.requests).toHaveLength(0)
  })

  it('records thin-context refusal once, then consults and reconstructs prompt bytes (AC-16, AC-01 M5)', async () => {
    const { ctx, adapter, agent } = await setup([
      response('Fix the parser.', { verdict: 'proceed', must_fix: ['add test'], verify: [], do_not: [], pitfalls: [] }),
    ])
    // Fresh session has only a human message, below the thin threshold.
    const first = await ctx.advisor.consult(agent, { focus: 'review' })
    expect(first.ok).toBe(false)
    expect(first.code).toBe('insufficient_context')
    expect(first.text).toContain('insufficient_context')
    expect(ctx.advisor.stateOf(agent.session).declinedEarly).toBe(true)
    expect(adapter.requests).toHaveLength(0)
    const declined = agent.session.snapshotEvents().findLast(event => event.type === 'advisor/consult-declined')
    expect(declined?.type === 'advisor/consult-declined' ? declined.data.code : '').toBe('insufficient_context')

    const second = await ctx.advisor.consult(agent, { focus: 'review' })
    expect(second.ok).toBe(true)
    expect(second.text).toContain('ADVISOR (strong-model)')
    expect(second.text).toContain('Fix the parser.')
    expect(second.text).toContain('1 used (unlimited)')
    expect(adapter.requests).toHaveLength(1)
    const request = adapter.requests[0]
    expect(request?.provider).toBe('mock')
    expect(request?.model).toBe('strong-model')
    expect(request?.purpose).toBe('advisor')
    expect(String(request?.sessionId)).toBe(`advisor:${agent.session.id}`)
    expect(request?.system).toBe(buildReviewerSystemPrompt('coding', resolveAdvisorConfig({
      preset: 'strong',
      models: { strong: { provider: 'mock', model: 'strong-model' } },
    })))
    const promptEvent = agent.session.snapshotEvents().findLast(event => event.type === 'advisor/consult-prompt')
    expect(promptEvent?.type).toBe('advisor/consult-prompt')
    if (promptEvent?.type === 'advisor/consult-prompt') {
      expect(promptEvent.data.prompt).toBe(request?.messages[0]?.content?.[0]?.type === 'text' ? request.messages[0].content[0].text : '')
      expect(promptEvent.data.focus).toBe('review')
    }
    const resultEvent = agent.session.snapshotEvents().findLast(event => event.type === 'advisor/consult-result')
    expect(resultEvent?.type === 'advisor/consult-result' ? resultEvent.data.ok : false).toBe(true)
    const ledgerEvent = agent.session.snapshotEvents().findLast(event => event.type === 'advisor/ledger')
    expect(ledgerEvent?.type === 'advisor/ledger' ? ledgerEvent.data.ledger.must_fix : []).toEqual(['add test'])
    expect(ctx.advisor.stateOf(agent.session).used).toBe(1)
    expect(ctx.advisor.stateOf(agent.session).history).toHaveLength(1)

    // Legacy policy without an explicit verdict must not be treated as approval.
    const parsed = ctx.advisor.evaluateReview({
      verdict: null,
      openFindingCount: 0,
      manifestBefore: { root: '/r', head: 'h', paths: {} },
      manifestAfter: { root: '/r', head: 'h', paths: {} },
    })
    expect(parsed.approved).toBe(false)
    expect(parsed.reasons).toEqual(['no explicit proceed verdict'])
  })

  it('locks the model after repeated failures and reports advisor_unavailable without another call (AC-17)', async () => {
    const { ctx, adapter, agent } = await setup([
      response(''),
      response(''),
      response('should not be consumed'),
    ])
    const first = await ctx.advisor.consult(agent, { userRequested: true })
    expect(first.ok).toBe(false)
    expect(first.code).toBe('advisor_error')
    const second = await ctx.advisor.consult(agent, { userRequested: true })
    expect(second.ok).toBe(false)
    expect(second.code).toBe('advisor_error')
    const third = await ctx.advisor.consult(agent, { userRequested: true })
    expect(third.ok).toBe(false)
    expect(third.code).toBe('advisor_unavailable')
    expect(adapter.requests).toHaveLength(2)
  })

  it('runs one of two concurrent evidence consults on the same scope and releases it after (AC-32)', async () => {
    const { ctx, adapter, agent } = await setup([
      response('One advice.', { verdict: 'proceed', must_fix: [], verify: [] }),
      response('Second advice.', { verdict: 'proceed', must_fix: [], verify: [] }),
    ], {
      preset: 'strong',
      models: { strong: { provider: 'mock', model: 'strong-model' } },
      review_policy: 'evidence',
      evidence_pack: false,
    })
    const [left, right] = await Promise.all([
      ctx.advisor.consult(agent, { focus: 'same focus', userRequested: true }),
      ctx.advisor.consult(agent, { focus: 'same focus', userRequested: true }),
    ])
    const codes = [left.code, right.code]
    expect(codes.filter(code => code === 'in_flight')).toHaveLength(1)
    expect([left.ok, right.ok].filter(Boolean)).toHaveLength(1)
    expect(adapter.requests).toHaveLength(1)
    const next = await ctx.advisor.consult(agent, { focus: 'different focus', userRequested: true })
    expect(next.ok).toBe(true)
    expect(adapter.requests).toHaveLength(2)
    expect(agent.session.snapshotEvents().some(event => event.type === 'advisor/review')).toBe(true)
  })

  it('enforces legacy max_uses and turn_limit through state reads', async () => {
    const { ctx, agent } = await setup([
      response('One.', { verdict: 'proceed', must_fix: [], verify: [] }),
      response('Two.', { verdict: 'proceed', must_fix: [], verify: [] }),
    ], {
      preset: 'strong',
      models: { strong: { provider: 'mock', model: 'strong-model' } },
      max_uses: 1,
      max_per_turn: 1,
    })
    const first = await ctx.advisor.consult(agent, { userRequested: true })
    expect(first.ok).toBe(true)
    const second = await ctx.advisor.consult(agent, { userRequested: true })
    expect(second.ok).toBe(false)
    expect(second.code).toBe('max_uses_exceeded')
  })

  it('runs auxiliary model calls with its own budgets and reports success, truncation, timeout, and abort', async () => {
    const { ctx, adapter, agent } = await setup([
      response('auxiliary answer'),
      maxTokensResponse('partial answer'),
      'hang',
      'hang',
    ])
    const request = {
      provider: 'mock',
      model: 'strong-model',
      maxTokens: 128,
      timeoutSeconds: 5,
      system: 'aux system',
      messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'aux user' }] }],
      sessionId: brandString<SessionId>('aux:call'),
    }
    const ok = await ctx.advisor.callAuxiliaryModel(request)
    expect(ok).toEqual({ ok: true, text: 'auxiliary answer' })
    expect(adapter.requests[0]).toMatchObject({
      provider: 'mock',
      model: 'strong-model',
      maxTokens: 128,
      system: 'aux system',
      purpose: 'advisor',
      sessionId: 'aux:call',
    })
    const truncated = await ctx.advisor.callAuxiliaryModel(request)
    expect(truncated).toMatchObject({ ok: false, failureCode: 'truncated', text: 'partial answer' })
    const timedOut = await ctx.advisor.callAuxiliaryModel({ ...request, timeoutSeconds: 0.05 })
    expect(timedOut).toMatchObject({ ok: false, failureCode: 'timeout' })
    const controller = new AbortController()
    const pending = ctx.advisor.callAuxiliaryModel({ ...request, sessionId: brandString<SessionId>('aux:abort'), signal: controller.signal })
    setTimeout(() => { controller.abort(new Error('caller cancelled')) }, 20)
    const aborted = await pending
    expect(aborted).toMatchObject({ ok: false, failureCode: 'aborted' })
    expect(agent.session.snapshotEvents().some(event => event.type.startsWith('advisor/'))).toBe(false)
  })

  it('includes the terminal failure code and message for a finish error', async () => {
    const finishError: StreamChunk[] = [{
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'UNKNOWN_MODEL', message: 'model "x" is not configured' } },
    }]
    const { ctx } = await setup([finishError])
    const outcome = await ctx.advisor.callAuxiliaryModel({
      provider: 'mock',
      model: 'strong-model',
      maxTokens: 128,
      timeoutSeconds: 5,
      system: 'aux system',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'aux user' }] }],
      sessionId: brandString<SessionId>('aux:finish-error'),
    })
    expect(outcome).toMatchObject({ ok: false, failureCode: 'finish_error' })
    expect(outcome.error).toContain('UNKNOWN_MODEL: model "x" is not configured')
  })

  it('shares the auxiliary circuit breaker with advisor consults and locks after repeated failures (AC-17)', async () => {
    const { ctx, adapter, agent } = await setup([
      response(''),
      response(''),
      response('should not be consumed'),
    ], { consult_failure_threshold: 2 })
    const request = {
      provider: 'mock',
      model: 'strong-model',
      maxTokens: 128,
      timeoutSeconds: 5,
      system: 'aux system',
      messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'aux user' }] }],
      sessionId: brandString<SessionId>('aux:breaker'),
    }
    expect(await ctx.advisor.callAuxiliaryModel(request)).toMatchObject({ ok: false, failureCode: 'empty' })
    expect(await ctx.advisor.callAuxiliaryModel(request)).toMatchObject({ ok: false, failureCode: 'empty' })
    const open = await ctx.advisor.callAuxiliaryModel(request)
    expect(open).toMatchObject({ ok: false, failureCode: 'breaker_open' })
    expect(open.breakerRemainingSeconds).toBeGreaterThan(0)
    expect(open.error).toContain('circuit breaker open')
    expect(adapter.requests).toHaveLength(2)
    const consult = await ctx.advisor.consult(agent, { userRequested: true })
    expect(consult.ok).toBe(false)
    expect(consult.code).toBe('advisor_unavailable')
    expect(adapter.requests).toHaveLength(2)
  })
})

describe('advisor live settings', () => {
  it('reads volatile policy changes at the next consult and rejects pair conflicts on update', async () => {
    const { ctx, agent, serviceFiber } = await setup([])
    const config = serviceFiber.effectiveConfig as import('../src/config.ts').Config
    expect(ctx.advisor.policyFor(agent.session).max_uses).toBe(0)
    updateVolatile(config.max_uses, createVolatile(3))
    updateVolatile(config.preset, createVolatile(''))
    serviceFiber.ctx.emit('loader/volatile-update', [['max_uses'], ['preset']])
    expect(ctx.advisor.policyFor(agent.session).max_uses).toBe(3)
    expect(ctx.advisor.configured).toBe(false)
    expect(() => serviceFiber.resolveConfig({
      preset: 'strong',
      models: { strong: { provider: 'mock', model: 'strong-model' } },
      review_policy: 'evidence',
      ledger: false,
    })).toThrow(/review_policy.*ledger/)
  })
})
