/**
 * Cache-aware context optimizer (`ctx.contextOptimizer`): cold-cache
 * block-aligned history trimming, junk pruning, deterministic rewrites,
 * wasted-id pair-drop handoff, and bounded system-prompt freezing driven by
 * prompt-section identities and token-meter pressure.
 *
 * @module @deepseek-ai/dsh-context-optimizer
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContentBlock, Message, UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionMessageProjection, SessionSeq } from '@deepseek-ai/dsh-session'
import { isReplacementSurfaceEvent } from '@deepseek-ai/dsh-session'
import { foldSurface } from '@deepseek-ai/dsh-session-store'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-cache-keepwarm'
import type {} from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-context-wasted'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-settings'

import {
  ConfigSchema,
  DEFAULT_CACHE_TTL_SECONDS,
  assertKnownConfigKeys,
  resolveContextOptimizerConfig,
} from './config.ts'
import type { Config, ContextOptimizerConfigInput, ResolvedContextOptimizerConfig } from './config.ts'
import { optimizerDecisionProjection } from './decision.ts'
import {
  EMPTY_SYSTEM_FREEZE_STATE,
  committedSystemState,
  evaluateSystemPromptFreeze,
} from './freeze.ts'
import type { SystemFreezeAction, SystemFreezeState } from './freeze.ts'
import {
  classifyJunk,
  rewriteMessage,
  type OptimizeMessageOptions,
} from './optimizer.ts'
import { contextOptimizerProjection } from './projection.ts'
import type {
  ContextOptimizeData,
  OptimizerPolicySnapshot,
  OptimizerProjectionState,
  OptimizerRestoreEntry,
  OptimizerRewriteEntry,
} from './types.ts'

export type * from './config.ts'
export type * from './types.ts'
export type { SystemFreezeAction, SystemFreezeState } from './freeze.ts'
export type {
  JunkClassification,
  OptimizeMessageOptions,
} from './optimizer.ts'
export { ContextOptimizerError } from './error.ts'

/** Tool-result pressure classification derived from token-meter. */
export interface ContextOptimizerPressure {
  /** Current measured request pressure in tokens. */
  readonly tokens: number
  /** Provider-reported prompt pressure in tokens when available. */
  readonly pressureTokens?: number
  /** Routed context-window capacity in tokens when available. */
  readonly contextWindow?: number
  /** Configured soft budget and automatic-compaction state, when available. */
  readonly budget?: { readonly budgetTokens: number; readonly automatic: boolean }
  /** Tokens divided by the active soft budget limited by reported capacity, or by context window without a budget. */
  readonly ratio?: number
  /** Configured soft/hard pressure classification. */
  readonly level: 'unknown' | 'normal' | 'soft' | 'hard'
}

/** Freeze runtime counters for one live Session. */
export interface ContextOptimizerFreezeStatus {
  /** Last evaluated freeze action. */
  readonly lastAction?: SystemFreezeAction
  /** Number of times drifted sections were held while warm. */
  readonly holds: number
  /** Number of times drifted sections were adopted. */
  readonly adopts: number
}

/** Snapshot of optimizer status for one Session. */
export interface ContextOptimizerStatus {
  /** Whether the optimizer service is enabled. */
  readonly enabled: boolean
  /** Latched and requested optimize flag. */
  readonly optimize: { readonly enabled: boolean; readonly latched: boolean; readonly pending: boolean }
  /** Latched and requested trim flag. */
  readonly trim: { readonly enabled: boolean; readonly latched: boolean; readonly pending: boolean }
  /** Number of committed optimizer decisions. */
  readonly decisions: number
  /** Number of active omitted surface sequence ids. */
  readonly dropped: number
  /** Number of active rewritten surface sequence ids. */
  readonly rewritten: number
  /** Current token-meter pressure classification. */
  readonly pressure: ContextOptimizerPressure
  /** System-prompt freeze runtime counters. */
  readonly freeze: ContextOptimizerFreezeStatus
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    contextOptimizer: ContextOptimizerService
  }
}

interface FreezeRuntimeCounters {
  lastAction?: SystemFreezeAction
  holds: number
  adopts: number
}

interface SurfaceEntry {
  readonly seq: SessionSeq
  readonly event: SessionEvent
  readonly message: Message
  readonly replacement: boolean
}

interface BaseView {
  readonly baseMessages: ReadonlyMap<SessionSeq, Message>
  readonly visibleEntries: readonly SurfaceEntry[]
  readonly replacementSeqs: ReadonlySet<SessionSeq>
}

interface TurnGroup {
  readonly turnStart: SessionSeq | null
  readonly entries: SurfaceEntry[]
}

interface SessionRuntime {
  freeze: SystemFreezeState
  counters: FreezeRuntimeCounters
}

function isMessageEvent(event: SessionEvent): event is Extract<SessionEvent, {
  type: 'user/message' | 'system/message' | 'developer/message' | 'assistant/message' | 'tool/result'
}> {
  return event.type === 'user/message'
    || event.type === 'system/message'
    || event.type === 'developer/message'
    || event.type === 'assistant/message'
    || event.type === 'tool/result'
}

function messageOfEvent(event: SessionEvent): Message | null {
  if (!isMessageEvent(event)) return null
  if (event.type === 'user/message') return event.data
  return event.data.message
}

function runtimeOf(map: WeakMap<Session, SessionRuntime>, session: Session): SessionRuntime {
  let runtime = map.get(session)
  if (runtime === undefined) {
    runtime = {
      freeze: EMPTY_SYSTEM_FREEZE_STATE,
      counters: { holds: 0, adopts: 0 },
    }
    map.set(session, runtime)
  }
  return runtime
}

function countAssistants(groups: readonly TurnGroup[]): number {
  let count = 0
  for (const group of groups) {
    for (const entry of group.entries) {
      if (entry.message.role === 'assistant') count += 1
    }
  }
  return count
}

function selectGroupCut(
  groups: readonly TurnGroup[],
  maxTurns: number,
  keepLastAssistants: number,
): number | null {
  if (groups.length <= maxTurns) return null
  const block = Math.max(1, Math.floor(maxTurns / 2))
  let dropTurns = Math.ceil((groups.length - maxTurns) / block) * block
  if (dropTurns >= groups.length || dropTurns < 1) return null
  while (dropTurns > 0) {
    if (countAssistants(groups.slice(dropTurns)) >= keepLastAssistants) return dropTurns
    dropTurns -= 1
  }
  return null
}

function groupEntries(
  entries: readonly SurfaceEntry[],
  claimed: readonly UserMessage[],
  events: readonly SessionEvent[],
): { groups: TurnGroup[]; leadingSystemCount: number; openTurnStart: SessionSeq | null } {
  let leadingSystemCount = 0
  while (leadingSystemCount < entries.length
    && entries[leadingSystemCount]?.event.type === 'system/message') {
    leadingSystemCount += 1
  }
  const body = entries.slice(leadingSystemCount)
  const hasTurnEvents = events.some(event => event.type === 'turn/start')
  let openTurnStart: SessionSeq | null = null
  for (const event of events) {
    if (event.type === 'turn/start') openTurnStart = event.seq
    else if (event.type === 'turn/end') openTurnStart = null
  }
  if (!hasTurnEvents) {
    const groups: TurnGroup[] = []
    for (const entry of body) {
      if (entry.message.role === 'user' || groups.length === 0) {
        groups.push({ turnStart: null, entries: [] })
      }
      groups.at(-1)?.entries.push(entry)
    }
    if (claimed.length > 0) {
      if (claimed.length > 0 || groups.length === 0) {
        groups.push({ turnStart: null, entries: [] })
      }
    }
    return { groups, leadingSystemCount, openTurnStart }
  }
  const entryTurn = new Map<SessionSeq, SessionSeq | null>()
  let latestTurnStart: SessionSeq | null = null
  let cursor = 0
  for (const event of events) {
    if (event.type === 'turn/start') latestTurnStart = event.seq
    while (cursor < body.length && body[cursor]?.seq === event.seq) {
      const entry = body[cursor]
      if (entry !== undefined) entryTurn.set(entry.seq, latestTurnStart)
      cursor += 1
    }
  }
  const groups: TurnGroup[] = []
  const groupForStart = new Map<SessionSeq | null, number>()
  for (const entry of body) {
    const key = entryTurn.get(entry.seq) ?? null
    let index = groupForStart.get(key)
    if (index === undefined) {
      index = groups.length
      groupForStart.set(key, index)
      groups.push({ turnStart: key, entries: [] })
    }
    groups[index]?.entries.push(entry)
  }
  if (claimed.length > 0) {
    const hasCurrent = openTurnStart !== null && groupForStart.has(openTurnStart)
    if (!hasCurrent) {
      groups.push({ turnStart: openTurnStart, entries: [] })
    }
  }
  return { groups, leadingSystemCount, openTurnStart }
}

/** Read one resolved volatile configuration into the plain resolution input. */
function readInput(config: Config): ContextOptimizerConfigInput {
  return {
    enabled: config.enabled.get(),
    optimize: config.optimize.get(),
    trim: config.trim.get(),
    pruning: config.pruning.get(),
    freeze_system_prompt: config.freeze_system_prompt.get(),
    freeze_max_hold_minutes: config.freeze_max_hold_minutes.get(),
    cache_ttl_seconds: config.cache_ttl_seconds.get(),
  }
}

/** Ignore prior optimizer decisions while deriving the baseline surface. */
const ignoreOptimizerProjection: SessionMessageProjection<'context/optimize'> = {
  type: 'context/optimize',
  project: () => new Map(),
}

/**
 * Service owning cold-cache payload decisions, host and message projections,
 * wasted-context drop handoff, and warm-cache system-prompt freezing.
 */
export class ContextOptimizerService extends Service {
  static inject = ['sessions', 'sessionProjections', 'systemPrompt', 'tokenMeter']

  static Config: z<ContextOptimizerConfigInput, Config> = ConfigSchema

  private readonly live: Config
  private projection!: ProjectionHandle<OptimizerProjectionState>
  private readonly runtimes = new WeakMap<Session, SessionRuntime>()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'contextOptimizer')
    assertKnownConfigKeys(config)
    this.live = config
    resolveContextOptimizerConfig(readInput(config))
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  }

  /** Fully resolved configuration sampled from the live references. */
  get config(): ResolvedContextOptimizerConfig {
    return resolveContextOptimizerConfig(readInput(this.live))
  }

  /** Whether the optimizer service is enabled. */
  get enabled(): boolean {
    return this.config.enabled
  }

  /** Register projections and lifecycle listeners. */
  protected async [Service.init](): Promise<void> {
    const owner = this.ctx.fiber
    this.ctx.on('internal/config', (fiber, next) => {
      const candidate: unknown = next()
      if (fiber !== owner) return candidate
      resolveContextOptimizerConfig(readInput(candidate as Config))
      return candidate
    }, { prepend: true })
    this.projection = await this.ctx.sessionProjections.register(contextOptimizerProjection)
    const releaseProjection = this.ctx.sessions.registerMessageProjection(optimizerDecisionProjection)
    this.ctx.effect(() => releaseProjection)
    this.ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const presented = await next()
      if (!this.config.enabled || !this.config.freeze_system_prompt || context.session === undefined) {
        return presented
      }
      try {
        return await this.freezePresentation(context.session, presented)
      } catch (error: unknown) {
        this.ctx.logger.warn(`context-optimizer: freeze evaluation failed: ${error instanceof Error ? error.message : String(error)}`)
        return presented
      }
    })
    this.ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
      if (!signal.aborted && this.config.enabled) {
        try {
          await this.optimizeBeforeStep(agent.session, messages)
        } catch (error: unknown) {
          this.ctx.logger.warn(`context-optimizer: pre-step decision failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return next()
    }, { prepend: true })
  }

  /**
   * Read projected optimizer state without appending events.
   * @param session - Session whose optimizer events are folded.
   * @returns latched policy, trim anchor, active targets, and decision count.
   */
  stateOf(session: Session): OptimizerProjectionState {
    return this.projection.stateOf(session)
  }

  /**
   * Read optimizer status and current token-meter pressure without appending events.
   * @param session - Session to inspect.
   * @returns latched/requested policy, active counts, pressure, and freeze counters.
   */
  statusFor(session: Session): ContextOptimizerStatus {
    const state = this.projection.stateOf(session)
    const runtime = runtimeOf(this.runtimes, session)
    return {
      enabled: this.config.enabled,
      optimize: {
        enabled: this.config.optimize,
        latched: state.latched.optimize,
        pending: this.config.optimize !== state.latched.optimize,
      },
      trim: {
        enabled: this.config.trim.enabled,
        latched: state.latched.trim,
        pending: this.config.trim.enabled !== state.latched.trim,
      },
      decisions: state.decisions,
      dropped: state.droppedSeq.length,
      rewritten: state.rewrittenSeq.length,
      pressure: this.pressureOf(session),
      freeze: runtime.counters,
    }
  }

  private pressureOf(session: Session): ContextOptimizerPressure {
    const measurement = this.ctx.tokenMeter.measure(session)
    const { pressureTokens, contextWindow } = this.ctx.tokenMeter.contextPressure(session)
    const agent = this.ctx.get('agents')?.get(session.id)
    const route = session.requestHeader()?.config
    let budget: ContextOptimizerPressure['budget']
    if (agent !== undefined && agent.session === session && route?.provider && route.model) {
      const presets = this.ctx.get('agentPresets')
      const composed = presets?.composedPreset(agent.ctx)
      const compaction = composed === undefined
        ? this.ctx.get('compaction')
        : presets?.serviceFor(agent, 'compaction')
      budget = compaction?.budgetFor({ provider: route.provider, model: route.model })
    }
    const denominator = budget?.automatic === true
      ? Math.min(budget.budgetTokens, contextWindow ?? budget.budgetTokens)
      : contextWindow
    const ratio = denominator !== undefined && denominator > 0
      ? measurement.totalTokens / denominator
      : undefined
    let level: ContextOptimizerPressure['level'] = 'unknown'
    if (ratio !== undefined) {
      if (ratio >= this.config.pruning.hard_clear_ratio) level = 'hard'
      else if (ratio >= this.config.pruning.soft_trim_ratio) level = 'soft'
      else level = 'normal'
    }
    return {
      tokens: measurement.totalTokens,
      ...pressureTokens === undefined ? {} : { pressureTokens },
      ...contextWindow === undefined ? {} : { contextWindow },
      ...budget === undefined ? {} : { budget },
      ...ratio === undefined ? {} : { ratio },
      level,
    }
  }

  /** Determine whether the prompt cache is cold for this Session. */
  private async isCacheCold(
    session: Session,
    events: readonly SessionEvent[],
    now: number,
  ): Promise<boolean> {
    let lastRequestAt: number | undefined
    for (const event of events) {
      if (event.type !== 'request/header' && event.type !== 'assistant/message') continue
      if (lastRequestAt === undefined || event.time > lastRequestAt) lastRequestAt = event.time
    }
    if (lastRequestAt === undefined) return true
    let ttlSeconds: number
    if (this.config.cache_ttl_seconds !== null) {
      ttlSeconds = this.config.cache_ttl_seconds
    } else {
      const keepWarm = this.ctx.get('cacheKeepWarm')
      const resolved = keepWarm === undefined ? undefined : await keepWarm.coldWindowSeconds(session)
      ttlSeconds = resolved ?? DEFAULT_CACHE_TTL_SECONDS
    }
    return now - lastRequestAt >= ttlSeconds * 1000
  }

  /** Read base messages after all projections except this optimizer's projection. */
  private readBaseView(session: Session, events: readonly SessionEvent[]): BaseView {
    const projections = this.ctx.sessions.messageProjections
      .filter(projection => projection.type !== 'context/optimize')
    const folded = foldSurface(events, [...projections, ignoreOptimizerProjection])
    const baseMessages = new Map<SessionSeq, Message>()
    const visibleEntries: SurfaceEntry[] = []
    const replacementSeqs = new Set<SessionSeq>()
    for (const node of session.surface.nodes) {
      const event = events[node]
      if (event === undefined) continue
      const base = folded.projectedMessages.get(node) ?? messageOfEvent(event)
      if (base === null) continue
      baseMessages.set(node, base)
      if (isReplacementSurfaceEvent(event)) replacementSeqs.add(node)
      if (base.content.length === 0) continue
      visibleEntries.push({
        seq: node,
        event,
        message: base,
        replacement: isReplacementSurfaceEvent(event),
      })
    }
    return { baseMessages, visibleEntries, replacementSeqs }
  }

  /** Evaluate system-prompt freeze for one assembly presentation. */
  private async freezePresentation(
    session: Session,
    presentation: PromptPresentation,
  ): Promise<PromptPresentation> {
    const events = await session.readEvents()
    const now = Date.now()
    const cold = await this.isCacheCold(session, events, now)
    const committed = committedSystemState(events)
    let historyHead: SessionSeq | null = null
    for (const node of session.surface.nodes) {
      const event = events[node]
      if (event === undefined || event.type === 'system/message') continue
      historyHead = node
      break
    }
    const runtime = runtimeOf(this.runtimes, session)
    const result = evaluateSystemPromptFreeze({
      presentation,
      committed,
      now,
      cold,
      config: {
        freeze_system_prompt: this.config.freeze_system_prompt,
        freeze_max_hold_minutes: this.config.freeze_max_hold_minutes,
      },
      state: runtime.freeze,
      historyHead,
    })
    runtime.freeze = result.state
    runtime.counters.lastAction = result.action
    if (result.action === 'hold') runtime.counters.holds += 1
    else if (result.action === 'adopt') runtime.counters.adopts += 1
    return result.presentation
  }

  /** Evaluate and log one cold-cache optimizer decision before the next model step. */
  private async optimizeBeforeStep(
    session: Session,
    claimed: readonly UserMessage[],
  ): Promise<void> {
    const now = Date.now()
    const stateBefore = this.projection.stateOf(session)
    const eventsBefore = await session.readEvents()
    if (!await this.isCacheCold(session, eventsBefore, now)) return
    const waste = this.ctx.get('contextWaste')
    if (waste !== undefined) {
      await waste.dropForSession(session, { cold: true })
    }
    const events = await session.readEvents()
    const view = this.readBaseView(session, events)
    const { groups, openTurnStart } = groupEntries(view.visibleEntries, claimed, events)
    const latched: OptimizerPolicySnapshot = {
      optimize: this.config.optimize,
      trim: this.config.trim.enabled,
    }
    const trimResult = this.planTrim(groups, stateBefore, latched.trim)
    const junkResult = this.planJunk(
      view,
      claimed,
      openTurnStart,
      latched.optimize,
      trimResult.dropped,
    )
    const droppedSet = new Set<SessionSeq>([...trimResult.dropped, ...junkResult.dropped])
    const droppedSeq = [...droppedSet].sort((left, right) => left - right)
    const rewrittenMap = new Map<SessionSeq, ContentBlock[]>()
    for (const entry of junkResult.rewritten) {
      if (droppedSet.has(entry.seq)) continue
      rewrittenMap.set(entry.seq, entry.content)
    }
    const rewritten: OptimizerRewriteEntry[] = [...rewrittenMap.entries()]
      .sort(([left], [right]) => left - right)
      .map(([seq, content]) => ({ seq, content }))
    const newNodeSet = new Set<SessionSeq>(droppedSeq)
    const newRewrittenSet = new Set<SessionSeq>(rewritten.map(entry => entry.seq))
    const restored: OptimizerRestoreEntry[] = []
    const previousActive = new Set<SessionSeq>([...stateBefore.droppedSeq, ...stateBefore.rewrittenSeq])
    for (const seq of [...previousActive].sort((left, right) => left - right)) {
      if (newNodeSet.has(seq) || newRewrittenSet.has(seq)) continue
      if (!session.surface.nodes.includes(seq)) continue
      const base = view.baseMessages.get(seq)
      if (base === undefined || base.content.length === 0) continue
      restored.push({ seq, content: [...base.content] })
    }
    const policyChanged = latched.optimize !== stateBefore.latched.optimize
      || latched.trim !== stateBefore.latched.trim
    const anchorChanged = trimResult.anchorSeq !== stateBefore.trimAnchorSeq
    const droppedChanged = droppedSeq.length !== stateBefore.droppedSeq.length
      || droppedSeq.some((seq, index) => seq !== stateBefore.droppedSeq[index])
    const rewrittenChanged = rewritten.length !== stateBefore.rewrittenSeq.length
      || rewritten.some((entry, index) => entry.seq !== stateBefore.rewrittenSeq[index])
    if (!policyChanged && !anchorChanged && !droppedChanged && !rewrittenChanged && restored.length === 0) {
      return
    }
    const decisionId = randomUUID()
    const data: ContextOptimizeData = {
      decisionId,
      reason: 'cache-cold',
      marker: `context-optimize:${decisionId}`,
      policy: latched,
      trimAnchorSeq: trimResult.anchorSeq,
      droppedSeq,
      rewritten,
      restored,
    }
    session.append('context/optimize', data)
  }

  /** Compute trim drops and the next latched anchor from turn groups. */
  private planTrim(
    groups: readonly TurnGroup[],
    previous: OptimizerProjectionState,
    trimEnabled: boolean,
  ): { dropped: readonly SessionSeq[]; anchorSeq: SessionSeq | null } {
    if (!trimEnabled) return { dropped: [], anchorSeq: null }
    let baseGroupIndex = 0
    let anchor = previous.trimAnchorSeq
    if (anchor !== null) {
      const found = groups.findIndex(group => group.entries[0]?.seq === anchor)
      if (found >= 0) baseGroupIndex = found
      else anchor = null
    }
    const candidates = groups.slice(baseGroupIndex)
    const cut = selectGroupCut(
      candidates,
      this.config.trim.max_turns,
      this.config.pruning.keep_last_assistants,
    )
    const dropGroups = (count: number): SessionSeq[] => {
      const dropped: SessionSeq[] = []
      for (const group of groups.slice(0, count)) {
        for (const entry of group.entries) dropped.push(entry.seq)
      }
      return dropped
    }
    if (cut === null) {
      if (anchor === null) return { dropped: [], anchorSeq: null }
      return { dropped: dropGroups(baseGroupIndex), anchorSeq: anchor }
    }
    const absolute = baseGroupIndex + cut
    const cutGroup = groups[absolute]
    const nextAnchor = cutGroup?.entries[0]?.seq ?? null
    return { dropped: dropGroups(absolute), anchorSeq: nextAnchor }
  }

  /** Compute junk drops and deterministic rewrites before the live turn. */
  private planJunk(
    view: BaseView,
    claimed: readonly UserMessage[],
    openTurnStart: SessionSeq | null,
    optimize: boolean,
    trimDropped: readonly SessionSeq[],
  ): { dropped: readonly SessionSeq[]; rewritten: readonly OptimizerRewriteEntry[] } {
    if (!optimize) return { dropped: [], rewritten: [] }
    let eligible = view.visibleEntries
    if (openTurnStart !== null) {
      eligible = view.visibleEntries.filter(entry => entry.seq < openTurnStart)
    } else if (claimed.length > 0) {
      eligible = view.visibleEntries
    } else {
      let lastUser = -1
      for (const [index, entry] of view.visibleEntries.entries()) {
        if (entry.message.role === 'user') lastUser = index
      }
      eligible = lastUser >= 0 ? view.visibleEntries.slice(0, lastUser) : view.visibleEntries
    }
    const junkInput = eligible.filter(entry => !view.replacementSeqs.has(entry.seq))
    const options: OptimizeMessageOptions = {
      limit: junkInput.length,
      resultMaxChars: this.config.pruning.min_prunable_tool_chars,
      elideResults: !this.config.pruning.enabled,
    }
    const classification = classifyJunk(junkInput.map(entry => entry.message), options)
    const dropped: SessionSeq[] = []
    for (const index of classification.dropped) {
      const entry = junkInput[index]
      if (entry !== undefined) dropped.push(entry.seq)
    }
    const trimSet = new Set(trimDropped)
    const rewritten: OptimizerRewriteEntry[] = []
    for (const index of classification.rewritten) {
      const entry = junkInput[index]
      if (entry === undefined || trimSet.has(entry.seq)) continue
      const changed = rewriteMessage(entry.message, options)
      if (changed === null) continue
      rewritten.push({ seq: entry.seq, content: [...changed.content] })
    }
    return { dropped, rewritten }
  }
}

export default ContextOptimizerService
