/**
 * Cache keep-warm service (`ctx.cacheKeepWarm`): route-family policies,
 * log-reconstructed capture, runner lifecycle, real-turn suppression, usage
 * accounting, durable per-session overrides, and the `/cache-keepwarm` command.
 *
 * @module @deepseek-ai/dsh-cache-keepwarm
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import type { GenerateOptions, LlmCacheCapabilities, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-token-meter'
import { ROLE_OVERHEAD, estimateContent } from '@deepseek-ai/dsh-token-meter/estimate'

import {
  ConfigSchema,
  assertKnownConfigKeys,
  resolveCacheKeepWarmConfig,
} from './config.ts'
import type { CacheKeepWarmConfigInput, Config, ResolvedCacheKeepWarmConfig } from './config.ts'
import { captureKeepWarmRequest } from './capture.ts'
import type { KeepWarmCapture } from './capture.ts'
import {
  evaluateKeepWarm,
  resolveCachePolicy,
} from './policy.ts'
import type { EffectiveCachePolicy, KeepWarmAction, KeepWarmStrategy } from './policy.ts'
import { cacheWarmProjection } from './projection.ts'
import type { CacheKeepWarmOverrideState, CacheKeepWarmSetResult } from './types.ts'

export type * from './config.ts'
export type * from './types.ts'
export type * from './policy.ts'
export type { KeepWarmCapture } from './capture.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    cacheKeepWarm: CacheKeepWarmService
  }
}

/** Runtime token counters for keep-warm requests in one Session. */
export interface KeepWarmTokenTotals {
  /** Uncached input tokens from keep-warm requests. */
  inputTokens: number
  /** Output tokens from keep-warm requests. */
  outputTokens: number
  /** Cache-read input tokens from keep-warm requests. */
  cacheReadTokens: number
  /** Cache-write input tokens from keep-warm requests. */
  cacheWriteTokens: number
}

/** Snapshot of runtime keep-warm state for one Session. */
export interface CacheKeepWarmStatus {
  /** Last successful real or keep-warm request time in milliseconds, when observed. */
  lastTouch?: number
  /** Successful keep-warm pings sent in the current warm window. */
  pings: number
  /** Successful pings that read cached prompt tokens. */
  warmHits: number
  /** Consecutive failed keep-warm attempts. */
  failures: number
  /** Time of the most recent failed keep-warm attempt, when any. */
  lastFailureAt?: number
  /** Whether a long-TTL kickstart has armed the route cache for this Session. */
  ttl1hArmed: boolean
  /** Whether a keep-warm request is currently in flight. */
  pinging: boolean
  /** Cumulative token usage reported by keep-warm requests. */
  tokens: KeepWarmTokenTotals
}

interface CacheKeepWarmRuntimeState extends CacheKeepWarmStatus {
  seenOverrideRevision: number | undefined
  configUpdatedAt: number
}

function emptyTokens(): KeepWarmTokenTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

function runtimeOf(
  map: WeakMap<Session, CacheKeepWarmRuntimeState>,
  session: Session,
  initialConfigUpdatedAt: number,
): CacheKeepWarmRuntimeState {
  let state = map.get(session)
  if (state === undefined) {
    state = {
      configUpdatedAt: initialConfigUpdatedAt,
      seenOverrideRevision: undefined,
      pings: 0,
      warmHits: 0,
      failures: 0,
      ttl1hArmed: false,
      pinging: false,
      tokens: emptyTokens(),
    }
    map.set(session, state)
  }
  return state
}

function addTokenUsage(target: KeepWarmTokenTotals, usage: TokenUsage): void {
  target.inputTokens += usage.inputTokens
  target.outputTokens += usage.outputTokens
  target.cacheReadTokens += usage.cacheReadTokens ?? 0
  target.cacheWriteTokens += usage.cacheWriteTokens ?? 0
}

function snapshotStatus(state: CacheKeepWarmRuntimeState): CacheKeepWarmStatus {
  return {
    ...state.lastTouch === undefined ? {} : { lastTouch: state.lastTouch },
    pings: state.pings,
    warmHits: state.warmHits,
    failures: state.failures,
    ...state.lastFailureAt === undefined ? {} : { lastFailureAt: state.lastFailureAt },
    ttl1hArmed: state.ttl1hArmed,
    pinging: state.pinging,
    tokens: { ...state.tokens },
  }
}


/** Read one resolved volatile configuration into the plain resolution input. */
function readInput(config: Config): CacheKeepWarmConfigInput {
  return {
    enabled: config.enabled.get(),
    strategy: config.strategy.get(),
    window_minutes: config.window_minutes.get(),
    max_pings: config.max_pings.get(),
    lead_seconds: config.lead_seconds.get(),
    tick_seconds: config.tick_seconds.get(),
    ttl_override_seconds: config.ttl_override_seconds.get(),
    route_families: config.route_families.get(),
    family_policies: config.family_policies.get(),
    failure_threshold: config.failure_threshold.get(),
    failure_window_seconds: config.failure_window_seconds.get(),
    command_enabled: config.command_enabled,
  }
}

/**
 * Service owning cache keep-warm policy resolution, capture reconstruction,
 * runner lifecycle, and durable per-session overrides.
 */
export class CacheKeepWarmService extends TypertRemoteService {
  static inject = ['sessions', 'llm', 'tokenMeter', 'sessionProjections']

  static Config: z<CacheKeepWarmConfigInput, Config> = ConfigSchema

  private readonly live: Config
  private readonly startedAt = Date.now()
  private projection!: ProjectionHandle<CacheKeepWarmOverrideState & { revision: number }>
  private readonly runtime = new WeakMap<Session, CacheKeepWarmRuntimeState>()
  private readonly activeRealRequests = new WeakMap<Session, number>()
  private readonly inFlightControllers = new Set<AbortController>()
  private readonly inFlightPromises = new Set<Promise<void>>()
  private ticking = false
  private disposed = false

  constructor(ctx: Context, config: Config) {
    super(ctx, 'cacheKeepWarm')
    assertKnownConfigKeys(config)
    this.live = config
    resolveCacheKeepWarmConfig(readInput(config))
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  }

  /** Fully resolved configuration sampled from the live references. */
  get config(): ResolvedCacheKeepWarmConfig {
    return resolveCacheKeepWarmConfig(readInput(this.live))
  }

  /** Reject a volatile update whose resolved policy is invalid before it commits. */
  private installConfigValidation(): void {
    const owner = this.ctx.fiber
    this.ctx.on('internal/config', (fiber, next) => {
      const candidate: unknown = next()
      if (fiber !== owner) return candidate
      resolveCacheKeepWarmConfig(readInput(candidate as Config))
      return candidate
    }, { prepend: true })
  }

  /** Register projection, suppression tracking, command, and runner timer. */
  protected async [Service.init](): Promise<void> {
    this.installConfigValidation()
    this.projection = await this.ctx.sessionProjections.register(cacheWarmProjection)
    this.installRealRequestTracking()
    if (this.config.command_enabled) this.installCommand()

    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = (): void => {
      if (this.disposed) return
      timer = setTimeout(() => {
        timer = undefined
        void this.tick().finally(() => { schedule() })
      }, this.config.tick_seconds * 1000)
      timer.unref()
    }
    schedule()
    this.ctx.effect(() => () => {
      this.disposed = true
      if (timer !== undefined) clearTimeout(timer)
      for (const controller of this.inFlightControllers) controller.abort('cache-keepwarm service disposed')
      this.inFlightControllers.clear()
    }, 'cache-keepwarm runner')
  }

  /** Track real requests per Session so a due ping never overlaps one. */
  private installRealRequestTracking(): void {
    this.ctx.on('llm/stream', (options, next) => {
      if (options.purpose === 'cache-warm' || options.sessionId === undefined) return next()
      const session = this.ctx.sessions.get(options.sessionId)
      if (session === undefined) return next()
      const start = (): void => {
        this.activeRealRequests.set(session, (this.activeRealRequests.get(session) ?? 0) + 1)
      }
      const finish = (completed: boolean): void => {
        const remaining = (this.activeRealRequests.get(session) ?? 0) - 1
        if (remaining > 0) this.activeRealRequests.set(session, remaining)
        else this.activeRealRequests.delete(session)
        if (completed) runtimeOf(this.runtime, session, this.startedAt).lastTouch = Date.now()
      }
      const base = next()
      const wrapped = (async function* (): AsyncGenerator<StreamChunk> {
        start()
        let completed = false
        try {
          for await (const chunk of base) {
            if (chunk.type === 'finish' && chunk.reason.kind !== 'error' && chunk.reason.kind !== 'aborted') {
              completed = true
            }
            yield chunk
          }
        } finally {
          finish(completed)
        }
      })()
      return wrapped
    })
  }

  /** Register the human `/cache-keepwarm` override command when commands are mounted. */
  private installCommand(): void {
    this.ctx.inject(['commands'], (commandCtx) => {
      commandCtx.effect(() => commandCtx.commands.register({
        name: 'cache-keepwarm',
        description: 'Control per-session prompt-cache keep-warm settings',
        input: { hint: 'on | off | strategy ping|ttl1h | window <1..120> | reset' },
        recordInput: false,
        handler: ({ agent, rawInput }) => {
          const args = rawInput.trim()
          if (args.length === 0) {
            return { kind: 'error', text: 'Usage: /cache-keepwarm on | off | strategy ping|ttl1h | window <1..120> | reset' }
          }
          const session = agent.session
          if (args === 'on' || args === 'off') {
            const enabled = args === 'on'
            session.append('cache-warm/override', { enabled })
            return { kind: 'success', text: `Cache keep-warm ${enabled ? 'enabled' : 'disabled'} for this session.` }
          }
          if (args === 'reset') {
            session.append('cache-warm/override', { reset: true })
            return { kind: 'success', text: 'Cache keep-warm overrides reset for this session.' }
          }
          const strategy = /^strategy\s+(ping|ttl1h)$/u.exec(args)
          if (strategy !== null) {
            const value = strategy[1] as KeepWarmStrategy
            session.append('cache-warm/override', { strategy: value })
            return { kind: 'success', text: `Cache keep-warm strategy set to ${value} for this session.` }
          }
          const window = /^window\s+(-?\d+)$/u.exec(args)
          if (window !== null) {
            const parsed = Number.parseInt(window[1] ?? '', 10)
            const minutes = Math.min(120, Math.max(1, parsed))
            session.append('cache-warm/override', { window_minutes: minutes })
            return { kind: 'success', text: `Cache keep-warm window set to ${minutes} minutes for this session.` }
          }
          return { kind: 'error', text: 'Usage: /cache-keepwarm on | off | strategy ping|ttl1h | window <1..120> | reset' }
        },
      }))
    })
  }

  /**
   * Read projected per-session override state without appending events.
   * @param session - Session whose override events are folded.
   * @returns current override values and revision metadata.
   */
  stateOf(session: Session): CacheKeepWarmOverrideState & { revision: number } {
    return this.projection.stateOf(session)
  }

  /**
   * Read runtime keep-warm status for one live Session.
   * @param session - Session to inspect.
   * @returns runtime counters and flags.
   */
  statusFor(session: Session): CacheKeepWarmStatus {
    return snapshotStatus(runtimeOf(this.runtime, session, this.startedAt))
  }

  /**
   * Set or clear the per-session keep-warm enabled override through the Remote.
   * @param sessionId - Session whose override is written.
   * @param enabled - true to enable, false to disable.
   * @returns whether keep-warm is enabled for the Session after the write.
   */
  @Remote
  setSessionEnabled(sessionId: SessionId, enabled: boolean): CacheKeepWarmSetResult {
    const session = this.ctx.sessions.get(sessionId)
    if (session === undefined) {
      throw new HarnessError(`cache-keepwarm: session "${String(sessionId)}" is unavailable`, 'session_unavailable')
    }
    session.append('cache-warm/override', { enabled })
    return { enabled }
  }

  /**
   * Resolve effective cache policy for one Session including route capability and override.
   * @param session - Session whose route and override state are read.
   * @returns resolved policy, or undefined when no family policy applies.
   */
  async policyFor(session: Session): Promise<(EffectiveCachePolicy & { provider: string; model: string }) | undefined> {
    const header = session.requestHeader()
    const selection = header === undefined
      ? this.ctx.get('agents')?.get(session.id)?.model.current()
      : { provider: header.config.provider, model: header.config.model }
    if (selection === undefined) return undefined
    const provider = selection.provider
    const model = selection.model
    let capabilities: LlmCacheCapabilities | undefined
    try {
      capabilities = (await this.ctx.llm.resolveModelInfo(provider, model)).cacheCapabilities
    } catch (_routeResolutionFailed) {
      // A missing or unserviceable route has no cache-capability declaration.
    }
    const policy = resolveCachePolicy(this.config, provider, capabilities, this.projection.stateOf(session))
    if (policy === undefined) return undefined
    return { ...policy, provider, model }
  }

  /**
   * Return the effective cold-cache window for context-wasted rules when a
   * keep-warm policy applies; undefined lets the caller use its own threshold.
   * @param session - Session whose route policy is resolved.
   * @returns cold window in seconds, or undefined when keep-warm does not apply.
   */
  async coldWindowSeconds(session: Session): Promise<number | undefined> {
    const policy = await this.policyFor(session)
    if (policy === undefined || !policy.enabled) return undefined
    if (policy.strategy === 'ttl1h' && !policy.longSupported) return undefined
    return policy.ttlSeconds
  }

  /** Read current disposal state through a method so async control flow re-evaluates it. */
  private currentDisposed(): boolean {
    return this.disposed
  }

  /**
   * Run one scheduler tick once over all live Sessions.
   * @returns completion after every due Session ping settles.
   */
  async tick(): Promise<void> {
    if (this.ticking || this.disposed) return
    this.ticking = true
    try {
      const sessions = this.ctx.sessions.list()
      await Promise.all(sessions.map(session => this.tickSession(session)))
    } finally {
      this.ticking = false
    }
  }

  private async tickSession(session: Session): Promise<void> {
    if (this.disposed) return
    const now = Date.now()
    const runtime = runtimeOf(this.runtime, session, this.startedAt)
    const override = this.projection.stateOf(session)
    if (override.revision > 0 && runtime.seenOverrideRevision !== override.revision) {
      runtime.seenOverrideRevision = override.revision
      runtime.configUpdatedAt = Math.max(now, override.updatedAt, (runtime.lastTouch ?? 0) + 1)
    } else if (runtime.seenOverrideRevision === undefined && override.revision > 0) {
      runtime.seenOverrideRevision = override.revision
      runtime.configUpdatedAt = Math.max(now, override.updatedAt)
    }
    const policy = await this.policyFor(session)
    if (this.currentDisposed()) return
    const agent = this.ctx.get('agents')?.get(session.id)
    const realTurnRunning = agent?.status === 'running'
      || (this.activeRealRequests.get(session) ?? 0) > 0
    const action: KeepWarmAction = evaluateKeepWarm({
      policy,
      now,
      ...runtime.lastTouch === undefined ? {} : { lastTouch: runtime.lastTouch },
      configUpdatedAt: runtime.configUpdatedAt,
      pinging: runtime.pinging,
      ttl1hArmed: runtime.ttl1hArmed,
      realTurnRunning,
      pings: runtime.pings,
      maxPings: this.config.max_pings,
      failures: runtime.failures,
      ...runtime.lastFailureAt === undefined ? {} : { lastFailureAt: runtime.lastFailureAt },
      failureThreshold: this.config.failure_threshold,
      failureWindowSeconds: this.config.failure_window_seconds,
    })
    if (action === 'none' || policy === undefined) return
    const capture = captureKeepWarmRequest(session)
    if (capture === undefined) return
    await this.runKeepWarm(runtime, capture, policy, action)
  }

  private runKeepWarm(
    runtime: CacheKeepWarmRuntimeState,
    capture: KeepWarmCapture,
    policy: EffectiveCachePolicy,
    _action: KeepWarmAction,
  ): Promise<void> {
    runtime.pinging = true
    const controller = new AbortController()
    this.inFlightControllers.add(controller)
    const request: GenerateOptions = {
      ...capture.request,
      ...policy.strategy === 'ttl1h' && policy.longSupported ? { cacheRetention: 'long' as const } : {},
      signal: controller.signal,
    }
    const run = (async (): Promise<void> => {
      let usage: TokenUsage | undefined
      let ok = false
      try {
        const stream = this.ctx.llm.stream(request)
        let finished = false
        for await (const chunk of stream) {
          if (chunk.type === 'usage') usage = chunk.usage
          if (chunk.type === 'finish') {
            finished = true
            ok = chunk.reason.kind !== 'error' && chunk.reason.kind !== 'aborted'
          }
        }
        if (!finished) ok = false
      } catch (_streamFailure) {
        ok = false
      } finally {
        this.inFlightControllers.delete(controller)
        runtime.pinging = false
      }
      if (this.disposed) return
      if (ok) {
        runtime.lastTouch = Date.now()
        runtime.pings += 1
        if ((usage?.cacheReadTokens ?? 0) > 0) runtime.warmHits += 1
        runtime.failures = 0
        delete runtime.lastFailureAt
        if (policy.strategy === 'ttl1h' && policy.longSupported) runtime.ttl1hArmed = true
        if (usage !== undefined) {
          addTokenUsage(runtime.tokens, usage)
        } else {
          let estimatedInput = 0
          for (const message of request.messages) {
            estimatedInput += estimateContent(message.content) + ROLE_OVERHEAD
          }
          addTokenUsage(runtime.tokens, { inputTokens: estimatedInput, outputTokens: 0 })
        }
      } else {
        runtime.failures += 1
        runtime.lastFailureAt = Date.now()
      }
    })()
    this.inFlightPromises.add(run)
    void run.finally(() => { this.inFlightPromises.delete(run) })
    return run
  }
}

export default CacheKeepWarmService
