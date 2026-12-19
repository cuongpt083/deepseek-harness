/**
 * Client-visible `cacheWarm` projection folding durable per-session keep-warm overrides; excluded from Session summaries.
 * @module @deepseek-ai/dsh-cache-keepwarm/projection
 */

import { z as zod } from 'zod'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { clampWindowMinutes } from './policy.ts'
import type { CacheKeepWarmOverrideData, CacheKeepWarmOverrideState, CacheWarmProjection } from './types.ts'






/**
 * Initial projection state for a Session with no override events.
 * @returns the empty host override state with zero revision and timestamp.
 */
export function emptyCacheWarmState(): CacheKeepWarmOverrideState & { revision: number } {
  return { updatedAt: 0, revision: 0 }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCacheWarmState(value: unknown): value is CacheKeepWarmOverrideState & { revision: number } {
  if (!isRecord(value)) return false
  if (typeof value['updatedAt'] !== 'number' || !Number.isSafeInteger(value['updatedAt']) || value['updatedAt'] < 0) return false
  if (typeof value['revision'] !== 'number' || !Number.isSafeInteger(value['revision']) || value['revision'] < 0) return false
  if (value['enabled'] !== undefined && typeof value['enabled'] !== 'boolean') return false
  if (value['strategy'] !== undefined && value['strategy'] !== 'ping' && value['strategy'] !== 'ttl1h') return false
  if (value['window_minutes'] !== undefined) {
    const window = value['window_minutes']
    if (typeof window !== 'number' || !Number.isSafeInteger(window) || window < 1 || window > 120) return false
  }
  return true
}

const stateSchema = zod.custom<CacheKeepWarmOverrideState & { revision: number }>(isCacheWarmState)

/**
 * Apply one override event to the cache-warm projection state.
 * @param state - state covering all prior events.
 * @param event - next committed event.
 * @returns next state, or the same reference when the event is unrelated.
 */
export function applyCacheWarmProjection(
  state: CacheKeepWarmOverrideState & { revision: number },
  event: SessionEvent,
): CacheKeepWarmOverrideState & { revision: number } {
  if (event.type !== 'cache-warm/override') return state
  const data: CacheKeepWarmOverrideData = event.data
  if (data.reset === true) {
    return { updatedAt: event.time, revision: event.seq }
  }
  const next: CacheKeepWarmOverrideState & { revision: number } = {
    updatedAt: event.time,
    revision: event.seq,
  }
  if (data.enabled !== undefined) next.enabled = data.enabled
  if (data.strategy !== undefined) next.strategy = data.strategy
  if (data.window_minutes !== undefined) next.window_minutes = clampWindowMinutes(data.window_minutes)
  if (state.enabled !== undefined && data.enabled === undefined) next.enabled = state.enabled
  if (state.strategy !== undefined && data.strategy === undefined) next.strategy = state.strategy
  if (state.window_minutes !== undefined && data.window_minutes === undefined) next.window_minutes = state.window_minutes
  return next
}

/** `cacheWarm` projection definition folded by `ctx.sessionProjections` and mirrored to clients. */
export const cacheWarmProjection = {
  key: 'cacheWarm',
  stateVersion: 1,
  stateSchema,
  init: () => emptyCacheWarmState(),
  apply: applyCacheWarmProjection,
  wire: {
    viewSchema: stateSchema,
    view: state => state,
    summary: false,
  },
} satisfies ProjectionDefinition<'cacheWarm', CacheWarmProjection>
