import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it, vi } from 'vitest'
import { ContextBudgetService } from '../src/budget.ts'
import type { ContextBudgetView } from '../src/types.ts'

type Budget = { readonly budgetTokens: number; readonly automatic: boolean }
type BudgetFor = (target: { readonly provider: string; readonly model: string }) => Budget | undefined

interface Harness {
  readonly ctx: Context
  readonly service: ContextBudgetService
  readonly sessions: Map<SessionId, Session>
  readonly agents: Map<SessionId, Agent>
  readonly resume: ReturnType<typeof vi.fn>
  readonly dispose: () => Promise<void>
}

async function harness(): Promise<Harness> {
  const ctx = new Context()
  ctx.provide('typert', {} as never)
  const sessions = new Map<SessionId, Session>()
  const agents = new Map<SessionId, Agent>()
  const resume = vi.fn()
  ctx.provide('sessions', { get: (id: SessionId) => sessions.get(id) } as never)
  ctx.provide('agents', { get: (id: SessionId) => agents.get(id), resume } as never)
  const fiber = await ctx.plugin(ContextBudgetService)
  return {
    ctx,
    service: ctx.contextBudget,
    sessions,
    agents,
    resume,
    dispose: async () => { await fiber.dispose(); await ctx.fiber.dispose() },
  }
}

/** Register one compaction provider on the given scope; its disposer removes the service. */
async function provideCompaction(scope: Context, budgetFor: BudgetFor): Promise<() => Promise<void>> {
  const fiber = await scope.plugin({
    name: 'test-compaction',
    apply: (pluginCtx) => { pluginCtx.provide('compaction', { budgetFor } as never) },
  })
  return async () => { await fiber.dispose() }
}

function liveSession(h: Harness, id: SessionId, model: string): { session: Session; agent: Agent } {
  const session = {
    id,
    requestHeader: () => ({ config: { provider: 'provider', model } }),
  } as never
  const agent = { id, session, ctx: h.ctx } as never
  h.sessions.set(id, session)
  h.agents.set(id, agent)
  return { session, agent }
}

function next(iterator: AsyncIterator<ContextBudgetView>): Promise<IteratorResult<ContextBudgetView>> {
  return iterator.next()
}

async function baseline(service: ContextBudgetService, id: SessionId): Promise<ContextBudgetView> {
  const iterator = service.watch(id, new AbortController().signal)[Symbol.asyncIterator]()
  try {
    const first = await next(iterator)
    if (first.done === true) throw new Error('budget stream ended before its baseline')
    return first.value
  } finally {
    await iterator.return?.()
  }
}

async function readTo(iterator: AsyncIterator<ContextBudgetView>, expected: ContextBudgetView): Promise<void> {
  for (let frames = 0; frames < 10; frames++) {
    const frame = await next(iterator)
    if (frame.done === true) throw new Error('budget stream ended before the expected value')
    if (JSON.stringify(frame.value) === JSON.stringify(expected)) return
  }
  throw new Error(`budget stream did not settle on ${JSON.stringify(expected)}`)
}

describe('ContextBudgetService', () => {
  it('reads the configured budget for the live routed model and never resumes a cold Session', async () => {
    const h = await harness()
    try {
      const id = brandString<SessionId>('budget-live')
      const cold = brandString<SessionId>('budget-cold')
      liveSession(h, id, 'large')
      await provideCompaction(h.ctx, target => ({
        budgetTokens: target.model === 'large' ? 128_000 : 64_000,
        automatic: true,
      }))
      await expect(baseline(h.service, id)).resolves.toEqual({ budgetTokens: 128_000, automatic: true })
      await expect(baseline(h.service, cold)).resolves.toEqual({})
      expect(h.resume).not.toHaveBeenCalled()
    } finally {
      await h.dispose()
    }
  })

  it('requires the registry Agent to own the live Session object', async () => {
    const h = await harness()
    try {
      const id = brandString<SessionId>('budget-identity')
      const live = liveSession(h, id, 'large')
      await provideCompaction(h.ctx, () => ({ budgetTokens: 128_000, automatic: true }))
      h.agents.set(id, {
        id,
        session: { id, requestHeader: () => undefined } as never,
        ctx: h.ctx,
      } as never)
      await expect(baseline(h.service, id)).resolves.toEqual({})
      h.agents.set(id, live.agent)
      await expect(baseline(h.service, id)).resolves.toEqual({ budgetTokens: 128_000, automatic: true })
    } finally {
      await h.dispose()
    }
  })

  it('updates on route changes, Agent lifecycle, and real compaction service replacement without polling', async () => {
    const h = await harness()
    try {
      const id = brandString<SessionId>('budget-live-updates')
      const cold = brandString<SessionId>('budget-cold-updates')
      const live = liveSession(h, id, 'large')
      const remove = await provideCompaction(h.ctx, target => ({
        budgetTokens: target.model === 'large' ? 128_000 : 64_000,
        automatic: true,
      }))
      const iterator = h.service.watch(id, new AbortController().signal)[Symbol.asyncIterator]()
      await expect(next(iterator)).resolves.toEqual({ value: { budgetTokens: 128_000, automatic: true }, done: false })

      live.session.requestHeader = () => ({ config: { provider: 'provider', model: 'small' } })
      h.ctx.emit('session/event', live.session, { type: 'request/header' } as never)
      await readTo(iterator, { budgetTokens: 64_000, automatic: true })

      await remove()
      await provideCompaction(h.ctx, target => target.model === 'large'
        ? { budgetTokens: 128_000, automatic: true }
        : { budgetTokens: 96_000, automatic: false })
      await readTo(iterator, { budgetTokens: 96_000, automatic: false })

      h.agents.delete(id)
      h.ctx.emit('agent/disposed', { agent: live.agent } as never)
      await readTo(iterator, {})

      const coldSession = liveSession(h, cold, 'large')
      h.sessions.delete(cold)
      h.agents.delete(cold)
      const coldStream = h.service.watch(cold, new AbortController().signal)[Symbol.asyncIterator]()
      await expect(next(coldStream)).resolves.toEqual({ value: {}, done: false })
      h.sessions.set(cold, coldSession.session)
      h.agents.set(cold, coldSession.agent)
      h.ctx.emit('agent/created', { agent: coldSession.agent, source: 'startup' } as never)
      await readTo(coldStream, { budgetTokens: 128_000, automatic: true })
    } finally {
      await h.dispose()
    }
  })

  it('uses the Agent preset scoped compaction policy and follows its replacement', async () => {
    const h = await harness()
    try {
      const id = brandString<SessionId>('budget-preset')
      liveSession(h, id, 'large')
      let scoped: { budgetFor: BudgetFor } = { budgetFor: () => ({ budgetTokens: 32_000, automatic: true }) }
      const scopedFiber = await h.ctx.isolate('compaction').plugin({
        name: 'test-scoped-compaction',
        apply: (pluginCtx) => { pluginCtx.provide('compaction', scoped as never) },
      })
      h.ctx.provide('agentPresets', {
        composedPreset: () => 'reviewing',
        serviceFor: () => scoped,
      } as never)
      const iterator = h.service.watch(id, new AbortController().signal)[Symbol.asyncIterator]()
      await expect(next(iterator)).resolves.toEqual({ value: { budgetTokens: 32_000, automatic: true }, done: false })

      scoped = { budgetFor: () => ({ budgetTokens: 48_000, automatic: true }) }
      await scopedFiber.dispose()
      await h.ctx.isolate('compaction').plugin({
        name: 'test-scoped-compaction-replacement',
        apply: (pluginCtx) => { pluginCtx.provide('compaction', scoped as never) },
      })
      await readTo(iterator, { budgetTokens: 48_000, automatic: true })

      // A preset recompose wakes after rebinding even without a selection event.
      scoped = { budgetFor: () => ({ budgetTokens: 56_000, automatic: true }) }
      h.ctx.emit('tools/change')
      await readTo(iterator, { budgetTokens: 56_000, automatic: true })

      // A composed preset without its own compaction service must not fall back to a root service.
      await provideCompaction(h.ctx, () => ({ budgetTokens: 128_000, automatic: true }))
      scoped = { budgetFor: () => undefined }
      h.ctx.emit('session/event', (h.sessions.get(id) as Session), { type: 'agent-preset/selected' } as never)
      await readTo(iterator, {})
    } finally {
      await h.dispose()
    }
  })

  it('parks on the wake path and ends a pending read when aborted or disposed', async () => {
    const h = await harness()
    let disposed = false
    try {
      const id = brandString<SessionId>('budget-park')
      liveSession(h, id, 'large')
      await provideCompaction(h.ctx, () => ({ budgetTokens: 128_000, automatic: true }))
      const controller = new AbortController()
      const iterator = h.service.watch(id, controller.signal)[Symbol.asyncIterator]()
      await expect(next(iterator)).resolves.toEqual({ value: { budgetTokens: 128_000, automatic: true }, done: false })
      const pending = next(iterator)
      await Promise.resolve()
      controller.abort()
      await expect(pending).resolves.toEqual({ value: undefined, done: true })

      const otherId = brandString<SessionId>('budget-park-dispose')
      liveSession(h, otherId, 'large')
      const other = h.service.watch(otherId, new AbortController().signal)[Symbol.asyncIterator]()
      await expect(next(other)).resolves.toEqual({ value: { budgetTokens: 128_000, automatic: true }, done: false })
      const parked = next(other)
      await Promise.resolve()
      await h.dispose()
      disposed = true
      await expect(parked).resolves.toEqual({ value: undefined, done: true })
    } finally {
      if (!disposed) await h.dispose()
    }
  })
})
