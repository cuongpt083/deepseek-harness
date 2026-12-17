/**
 * Browser-safe durable vocabulary for cache keep-warm: the override event,
 * host projection state, and request purpose declaration.
 * @module @deepseek-ai/dsh-cache-keepwarm/types
 */

import type { CacheRetention } from '@deepseek-ai/dsh-llm'

/** Session-local keep-warm override persisted as a log-only event. */
export interface CacheKeepWarmOverrideData {
  /** Override whether keep-warm runs for this Session. */
  enabled?: boolean
  /** Override the retention strategy for this Session. */
  strategy?: 'ping' | 'ttl1h'
  /** Override the idle window in minutes (clamped to 1-120). */
  window_minutes?: number
  /** Clear every previously recorded override and mark configuration fresh. */
  reset?: true
}

/** Host-only `cacheWarm` projection state folded from override events. */
export interface CacheKeepWarmOverrideState {
  /** Session-local enabled override, when set. */
  enabled?: boolean
  /** Session-local strategy override, when set. */
  strategy?: 'ping' | 'ttl1h'
  /** Session-local idle-window override in minutes, when set. */
  window_minutes?: number
  /** Event time of the newest override or reset; 0 before the first event. */
  updatedAt: number
}

/** Per-request retention applied to one keep-warm model request. */
export type KeepWarmCacheRetention = CacheRetention

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    /** Auxiliary prompt-cache keep-warm request. */
    'cache-warm': true
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Sets or clears durable per-session cache keep-warm overrides.
     * @param data - optional enabled, strategy, and clamped window overrides, or a reset marker.
     */
    'cache-warm/override': CacheKeepWarmOverrideData
  }
}
