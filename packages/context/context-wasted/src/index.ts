/**
 * Wasted-context service (`ctx.contextWaste`): validates and records wasted
 * tool-result ids, projects the capped set, and appends cold-cache pair-drop
 * decisions before the next agent step.
 *
 * @module @deepseek-ai/dsh-context-wasted
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-cache-keepwarm'
import type {} from '@deepseek-ai/dsh-settings'

import {
  ConfigSchema,
  assertKnownConfigKeys,
  resolveContextWastedConfig,
} from './config.ts'
import type { Config, ContextWastedConfigInput, ResolvedContextWastedConfig } from './config.ts'
import { ContextWastedError } from './error.ts'
import { createWastedContextProjection } from './projection.ts'
import { wastedDropProjection } from './wasted-drop.ts'
import type {
  ContextWastedData,
  ContextWastedDropData,
  WastedContextState,
} from './types.ts'

export type * from './config.ts'
export type * from './types.ts'
export { ContextWastedError } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    contextWaste: ContextWastedService
  }
}

/** Tool-facing request to mark wasted context. */
export interface ContextWastedMarkRequest {
  /** Number of most recent tool results to mark (1-50). */
  recent?: number
  /** Explicit decimal Session sequence ids naming tool calls or results. */
  ids?: readonly string[]
  /** Optional reason recorded with the mark event. */
  reason?: string
}

/** Result of one successful marking operation. */
export interface ContextWastedMarkResult {
  /** Resolved unique tool-result sequence ids marked by this call. */
  readonly ids: readonly SessionSeq[]
  /** Optional trimmed reason recorded with the event. */
  readonly reason?: string
}

/** Optional caller-supplied coldness decision for one pair-drop evaluation. */
export interface ContextWastedDropOptions {
  /** Override the service's own cold-cache evaluation with the caller's decision. */
  readonly cold?: boolean
}

function isToolResultAt(session: Session, events: readonly SessionEvent[], seq: SessionSeq): SessionEvent | undefined {
  const event = events[seq]
  if (event?.type !== 'tool/result') return undefined
  return session.surface.nodes.includes(seq) ? event : undefined
}

/**
 * Service owning wasted-context marking, the host projection, the message
 * projection, and cold-cache pair-drop decisions.
 */
export class ContextWastedService extends Service {
  static inject = ['sessions', 'sessionProjections']

  static Config: z<ContextWastedConfigInput, Config> = ConfigSchema

  private readonly live: Config
  private projection!: ProjectionHandle<WastedContextState>

  constructor(ctx: Context, config: Config) {
    super(ctx, 'contextWaste')
    assertKnownConfigKeys(config)
    this.live = config
    resolveContextWastedConfig({
      enabled: config.enabled,
      maxIds: config.maxIds.get(),
      cold_after_seconds: config.cold_after_seconds.get(),
      drop_pair: config.drop_pair.get(),
    })
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  }

  /** Fully resolved configuration sampled from the live references. */
  get config(): ResolvedContextWastedConfig {
    return resolveContextWastedConfig({
      enabled: this.live.enabled,
      maxIds: this.live.maxIds.get(),
      cold_after_seconds: this.live.cold_after_seconds.get(),
      drop_pair: this.live.drop_pair.get(),
    })
  }

  /** Whether the capability is enabled. */
  get enabled(): boolean {
    return this.live.enabled
  }

  /** Register projections and the pre-step cold-drop listener. */
  protected async [Service.init](): Promise<void> {
    this.projection = await this.ctx.sessionProjections.register(
      createWastedContextProjection(() => this.live.maxIds.get()),
    )
    const releaseProjection = this.ctx.sessions.registerMessageProjection(wastedDropProjection)
    this.ctx.effect(() => releaseProjection)
    this.ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      if (!signal.aborted && this.config.enabled && this.config.drop_pair) {
        try {
          await this.dropForSession(agent.session)
        } catch (error: unknown) {
          this.ctx.logger.warn(`context-wasted: pre-step drop decision failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return next()
    }, { prepend: true })
  }

  /**
   * Read projected wasted-context state without appending events.
   * @param session - Session whose log is folded.
   * @returns current marked ids and dropped surface ids.
   */
  stateOf(session: Session): WastedContextState {
    const state = this.projection.stateOf(session)
    const maxIds = this.live.maxIds.get()
    if (state.ids.length <= maxIds) return state
    return { ...state, ids: state.ids.slice(state.ids.length - maxIds) }
  }

  /**
   * Resolve explicit and recent tool-result ids to mark.
   * @param session - Session supplying the durable log and current surface.
   * @param request - recent count, explicit ids, and optional reason.
   * @returns resolved unique tool-result sequence ids, sorted ascending.
   */
  private async resolveMarkIds(
    session: Session,
    request: ContextWastedMarkRequest,
  ): Promise<SessionSeq[]> {
    if (request.recent === undefined && request.ids === undefined) {
      throw new ContextWastedError('context_wasted_empty: provide recent or ids', 'context_wasted_empty')
    }
    if (request.recent !== undefined
      && (!Number.isInteger(request.recent) || request.recent < 1 || request.recent > 50)) {
      throw new ContextWastedError('context-wasted: recent must be an integer in 1..50', 'invalid_args')
    }
    const events = await session.readEvents()
    const nodes = session.surface.nodes
    const surface = new Set(nodes)
    const resultByCallId = new Map<string, SessionSeq>()
    for (const seq of nodes) {
      const event = events[seq]
      if (event?.type !== 'tool/result') continue
      resultByCallId.set(event.data.message.toolCallId, seq)
    }
    const selected = new Set<SessionSeq>()
    if (request.recent !== undefined) {
      const recentResults: SessionSeq[] = []
      for (const seq of nodes) {
        if (events[seq]?.type === 'tool/result') recentResults.push(seq)
      }
      for (const seq of recentResults.slice(-request.recent)) selected.add(seq)
    }
    if (request.ids !== undefined) {
      if (!Array.isArray(request.ids)) {
        throw new ContextWastedError('context-wasted: ids must be an array of strings', 'invalid_args')
      }
      for (const raw of request.ids) {
        if (typeof raw !== 'string' || !/^\d+$/u.test(raw.trim())) continue
        const parsed = Number.parseInt(raw.trim(), 10)
        if (!Number.isSafeInteger(parsed)) continue
        const seq = SessionSeq(parsed)
        const event = events[seq]
        if (event === undefined) continue
        if (event.type === 'tool/result' && surface.has(seq)) {
          selected.add(seq)
        } else if (event.type === 'tool/call') {
          const resultSeq = resultByCallId.get(event.data.callId)
          if (resultSeq !== undefined && isToolResultAt(session, events, resultSeq) !== undefined) {
            selected.add(resultSeq)
          }
        }
      }
    }
    return [...selected].sort((left, right) => left - right)
  }

  /**
   * Record one durable `context/wasted` mark event.
   * @param session - calling Session.
   * @param request - recent count or explicit ids, plus optional reason.
   * @returns the marked ids and trimmed reason, or throws `context_wasted_empty`.
   */
  async mark(
    session: Session,
    request: ContextWastedMarkRequest,
  ): Promise<ContextWastedMarkResult> {
    const ids = await this.resolveMarkIds(session, request)
    if (ids.length === 0) {
      throw new ContextWastedError('context_wasted_empty: no matching tool results to mark', 'context_wasted_empty')
    }
    const trimmedReason = typeof request.reason === 'string' ? request.reason.trim() : ''
    const reason = trimmedReason.length > 0 ? trimmedReason : undefined
    const data: ContextWastedData = {
      ids,
      ...reason === undefined ? {} : { reason },
      at: new Date().toISOString(),
    }
    session.append('context/wasted', data)
    return { ids, ...reason === undefined ? {} : { reason } }
  }

  /** Whether the prompt cache for one Session is cold under the configured threshold or keep-warm policy. */
  private async isCacheCold(session: Session, events: readonly SessionEvent[], now: number): Promise<boolean> {
    let lastRealRequestAt: number | undefined
    for (const event of events) {
      if (event.type !== 'request/header' && event.type !== 'assistant/message') continue
      if (lastRealRequestAt === undefined || event.time > lastRealRequestAt) lastRealRequestAt = event.time
    }
    if (lastRealRequestAt === undefined) return true
    let windowSeconds = this.config.cold_after_seconds
    const keepWarm = this.ctx.get('cacheKeepWarm')
    if (keepWarm !== undefined) {
      const resolved = await keepWarm.coldWindowSeconds(session)
      if (resolved !== undefined) windowSeconds = resolved
    }
    return now - lastRealRequestAt >= windowSeconds * 1000
  }

  /**
   * Evaluate and log one cold-cache pair-drop decision for a Session when due.
   * @param session - Session whose marked pairs and current turn are inspected.
   * @param options - optional caller-supplied coldness decision.
   * @returns the appended drop payload, or undefined when no decision was made.
   */
  async dropForSession(
    session: Session,
    options: ContextWastedDropOptions = {},
  ): Promise<ContextWastedDropData | undefined> {
    if (!this.config.enabled || !this.config.drop_pair) return undefined
    const state = this.projection.stateOf(session)
    if (state.ids.length === 0) return undefined
    const events = await session.readEvents()
    const now = Date.now()
    const cold = options.cold ?? await this.isCacheCold(session, events, now)
    if (!cold) return undefined
    const nodes = session.surface.nodes
    const surface = new Set(nodes)
    const dropped = new Set<number>(state.dropped)
    let currentTurnStart: SessionSeq | undefined
    for (const event of events) {
      if (event.type === 'turn/start') currentTurnStart = event.seq
      else if (event.type === 'turn/end') currentTurnStart = undefined
    }
    const assistantByCallId = new Map<string, SessionSeq>()
    for (const seq of nodes) {
      const event = events[seq]
      if (event?.type !== 'assistant/message') continue
      for (const block of event.data.message.content) {
        if (block.type === 'tool-call' && !assistantByCallId.has(block.id)) {
          assistantByCallId.set(block.id, seq)
        }
      }
    }
    const dropSeqs = new Set<SessionSeq>()
    for (const resultSeq of state.ids) {
      if (dropped.has(resultSeq)) continue
      const resultEvent = events[resultSeq]
      if (resultEvent?.type !== 'tool/result' || !surface.has(resultSeq)) continue
      if (currentTurnStart !== undefined && resultSeq >= currentTurnStart) continue
      const derivedResult = session.deriveEventMessage(resultEvent)
      if (derivedResult === null || derivedResult.content.length === 0) continue
      const assistantSeq = assistantByCallId.get(resultEvent.data.message.toolCallId)
      if (assistantSeq === undefined || assistantSeq >= resultSeq) continue
      if (currentTurnStart !== undefined && assistantSeq >= currentTurnStart) continue
      if (!surface.has(assistantSeq)) continue
      const assistantEvent = events[assistantSeq]
      if (assistantEvent?.type !== 'assistant/message') continue
      const derivedAssistant = session.deriveEventMessage(assistantEvent)
      if (derivedAssistant === null || derivedAssistant.role !== 'assistant') continue
      const callId = resultEvent.data.message.toolCallId
      if (!derivedAssistant.content.some(block => block.type === 'tool-call' && block.id === callId)) continue
      dropSeqs.add(assistantSeq)
      dropSeqs.add(resultSeq)
    }
    if (dropSeqs.size === 0) return undefined
    const decisionId = randomUUID()
    const data: ContextWastedDropData = {
      decisionId,
      droppedSeq: [...dropSeqs].sort((left, right) => left - right),
      reason: 'cache-cold',
      marker: `wasted-drop:${decisionId}`,
    }
    session.append('context/wasted-drop', data)
    return data
  }
}

export default ContextWastedService
