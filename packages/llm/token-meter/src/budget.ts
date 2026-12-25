/**
 * Live configured context-budget read model for the Session context meter.
 *
 * The service reports the soft budget the current compaction policy applies to
 * a live Session's routed model. It never computes the effective compaction
 * threshold, never changes policy, and never resumes a cold Session.
 *
 * @module @deepseek-ai/dsh-token-meter/budget
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-compaction'
import type { ContextBudgetView } from './types.ts'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-tools'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host read model of the configured context budget for live Sessions. */
    contextBudget: ContextBudgetService
  }
}

/** One live Session's current budget view, or an empty view when none is available. */
const NO_BUDGET: ContextBudgetView = Object.freeze({})

/**
 * Read-only Remote service behind `ctx.remote.contextBudget`.
 *
 * A stream follows one explicit Session identity from a current baseline and
 * emits again when its route, live Agent, preset composition, or compaction
 * policy changes. It reads only a live Agent already registered for the same
 * Session; it never asks a Session controller to resume or open one.
 */
export class ContextBudgetService extends TypertRemoteService {
  static inject = ['typert']

  private readonly owner: Context
  private readonly lifetime = new AbortController()

  /** @param ctx - Host context carrying the live Session and policy services. */
  constructor(ctx: Context) {
    super(ctx, 'contextBudget', { namespace: 'contextBudget' })
    this.owner = ctx
  }

  protected [Service.init](): void {
    this.owner.effect(() => () => {
      this.lifetime.abort(new Error('context-budget: service disposed'))
    }, 'context-budget: close live watchers')
  }

  /**
   * Follow the configured soft budget of one Session's routed model.
   * @param sessionId - explicit Session identity the caller must be allowed to read.
   * @param signal - caller cancellation; ends the stream and its Host listeners.
   * @returns the current budget view, then one view whenever it changes.
   */
  @Remote({ mode: 'stream', resources: { session: (sessionId: SessionId) => sessionId } })
  async *watch(sessionId: SessionId, signal: AbortSignal): AsyncIterable<ContextBudgetView> {
    const alive = AbortSignal.any([signal, this.lifetime.signal])
    alive.throwIfAborted()
    let dirty = true
    let waiter: (() => void) | undefined
    let last: string | undefined
    const wake = (): void => {
      dirty = true
      const resolve = waiter
      waiter = undefined
      resolve?.()
    }
    alive.addEventListener('abort', wake, { once: true })
    const listeners: Array<() => unknown> = []
    try {
      listeners.push(this.owner.on('session/event', (session, event) => {
        if (session.id === sessionId
          && (event.type === 'request/header' || event.type === 'agent-preset/selected')) wake()
      }))
      listeners.push(this.owner.on('agent/created', ({ agent }) => { if (agent.id === sessionId) wake() }))
      listeners.push(this.owner.on('agent/disposed', ({ agent }) => { if (agent.id === sessionId) wake() }))
      listeners.push(this.owner.on('tools/change', wake))
      listeners.push(this.owner.on('internal/service', (name) => {
        if (name === 'compaction' || name === 'agentPresets' || name === 'agents') wake()
      }, { global: true }))
      while (!alive.aborted) {
        if (!dirty) {
          await new Promise<void>((resolve) => { waiter = resolve })
          continue
        }
        dirty = false
        const view = this.viewFor(sessionId)
        const key = JSON.stringify(view)
        if (key === last) continue
        last = key
        yield view
      }
    } finally {
      alive.removeEventListener('abort', wake)
      for (const dispose of listeners) dispose()
    }
  }

  /** Resolve the current view only from a live Agent that owns the requested live Session. */
  private viewFor(sessionId: SessionId): ContextBudgetView {
    const session = this.owner.get('sessions')?.get(sessionId)
    const agent = this.owner.get('agents')?.get(sessionId)
    if (session === undefined || agent === undefined || agent.session !== session) return NO_BUDGET
    const route = session.requestHeader()?.config
    if (route?.provider === undefined || route.model.length === 0) return NO_BUDGET
    const presets = this.owner.get('agentPresets')
    const composed = presets?.composedPreset(agent.ctx)
    const compaction = composed === undefined
      ? this.owner.get('compaction')
      : presets?.serviceFor(agent, 'compaction')
    const budget = compaction?.budgetFor({ provider: route.provider, model: route.model })
    if (budget === undefined) return NO_BUDGET
    return { budgetTokens: budget.budgetTokens, automatic: budget.automatic }
  }
}
