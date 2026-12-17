/**
 * Pure cache keep-warm policy, family tables, and evaluation rules.
 * @module @deepseek-ai/dsh-cache-keepwarm/policy
 */

import type { LlmCacheCapabilities } from '@deepseek-ai/dsh-llm'
import type { CacheKeepWarmOverrideState } from './types.ts'
import { CACHE_KEEPWARM_DEFAULTS } from './config.ts'
import type { FamilyPolicyConfig, ResolvedCacheKeepWarmConfig } from './config.ts'

/** Prompt-cache provider family used by policy lookup. */
export type CacheFamily = 'anthropic' | 'openai' | 'gemini' | 'xai'

/** Session retention strategy. */
export type KeepWarmStrategy = 'ping' | 'ttl1h'

/** Pure evaluator action for one due tick. */
export type KeepWarmAction = 'none' | 'kickstart' | 'rewarm' | 'ping'

/** Built-in provider-family cache policy. */
export interface CacheFamilyPolicy {
  /** Base cache TTL in seconds. */
  readonly ttlSeconds: number
  /** Long cache TTL in seconds when the provider supports it. */
  readonly longTtlSeconds?: number
  /** Seconds before expiry when a ping becomes due. */
  readonly leadSeconds: number
  /** Maximum successful pings per warm window. */
  readonly pingCap: number
  /** Whether the provider guarantees the documented TTL. */
  readonly guaranteed: boolean
}

/** Built-in family rows reproduced from AC-90. */
export const CACHE_FAMILY_POLICIES: Readonly<Record<CacheFamily, CacheFamilyPolicy>> = Object.freeze({
  anthropic: Object.freeze({
    ttlSeconds: 300,
    longTtlSeconds: 3600,
    leadSeconds: 60,
    pingCap: 6,
    guaranteed: true,
  }),
  openai: Object.freeze({
    ttlSeconds: 300,
    leadSeconds: 60,
    pingCap: 4,
    guaranteed: false,
  }),
  gemini: Object.freeze({
    ttlSeconds: 240,
    leadSeconds: 45,
    pingCap: 2,
    guaranteed: false,
  }),
  xai: Object.freeze({
    ttlSeconds: 240,
    leadSeconds: 45,
    pingCap: 2,
    guaranteed: false,
  }),
})

/** Effective cache policy for one exact Session. */
export interface EffectiveCachePolicy {
  readonly family: CacheFamily
  readonly enabled: boolean
  readonly strategy: KeepWarmStrategy
  readonly windowMinutes: number
  readonly ttlSeconds: number
  readonly longTtlSeconds?: number
  readonly leadSeconds: number
  readonly pingCap: number
  readonly guaranteed: boolean
  readonly longSupported: boolean
}

/**
 * Resolve the provider family from explicit route mapping or route-id prefix.
 * @param provider - provider route id.
 * @param routeFamilies - explicit route-to-family mapping.
 * @returns the resolved family, or undefined for an unknown route.
 */
export function resolveCacheFamily(
  provider: string,
  routeFamilies: Readonly<Record<string, CacheFamily>> = {},
): CacheFamily | undefined {
  const mapped = routeFamilies[provider]
  if (mapped !== undefined) return mapped
  const id = provider.toLowerCase()
  if (id.startsWith('anthropic')) return 'anthropic'
  if (id.startsWith('openai')) return 'openai'
  if (id.startsWith('gemini') || id.startsWith('antigravity')) return 'gemini'
  if (id.startsWith('xai') || id.startsWith('grok')) return 'xai'
  return undefined
}

/**
 * Clamp one session override window to the configured 1..120 minute range.
 * @param value - raw window duration in minutes.
 * @returns clamped integer minutes; non-finite input yields 30.
 */
export function clampWindowMinutes(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return CACHE_KEEPWARM_DEFAULTS.window_minutes
  return Math.min(120, Math.max(1, Math.trunc(value)))
}

/**
 * Resolve effective cache policy for one route, model capability, and session override.
 * @param config - resolved service configuration.
 * @param provider - provider route id.
 * @param capabilities - resolved route capabilities, when available.
 * @param override - projected session override state.
 * @returns the effective policy, or undefined when the route family is unknown.
 */
export function resolveCachePolicy(
  config: ResolvedCacheKeepWarmConfig,
  provider: string,
  capabilities?: LlmCacheCapabilities,
  override?: CacheKeepWarmOverrideState,
): EffectiveCachePolicy | undefined {
  const family = resolveCacheFamily(provider, config.route_families)
  if (family === undefined) return undefined
  const builtIn = CACHE_FAMILY_POLICIES[family]
  const familyOverride: FamilyPolicyConfig = config.family_policies[family] ?? {}
  const ttlSecondsBase = familyOverride.ttl_seconds ?? builtIn.ttlSeconds
  const longTtlSeconds = familyOverride.long_ttl_seconds ?? builtIn.longTtlSeconds
  const familyLead = familyOverride.lead_seconds ?? builtIn.leadSeconds
  const leadSeconds = config.lead_seconds === CACHE_KEEPWARM_DEFAULTS.lead_seconds
    ? familyLead
    : config.lead_seconds
  const pingCap = familyOverride.ping_cap ?? builtIn.pingCap
  const guaranteed = familyOverride.guaranteed ?? builtIn.guaranteed
  const longSupported = capabilities?.longRetention === true
    || capabilities?.retention.includes('long') === true
  const strategy = override?.strategy ?? config.strategy
  let ttlSeconds = ttlSecondsBase
  if (config.ttl_override_seconds !== null) ttlSeconds = config.ttl_override_seconds
  else if (strategy === 'ttl1h' && longSupported && longTtlSeconds !== undefined) ttlSeconds = longTtlSeconds
  return {
    family,
    enabled: override?.enabled ?? config.enabled,
    strategy,
    windowMinutes: clampWindowMinutes(override?.window_minutes ?? config.window_minutes),
    ttlSeconds,
    ...longTtlSeconds === undefined ? {} : { longTtlSeconds },
    leadSeconds,
    pingCap,
    guaranteed,
    longSupported,
  }
}

/** Runtime facts evaluated by {@link evaluateKeepWarm}. */
export interface KeepWarmEvaluateInput {
  /** Effective policy for the session, or undefined when the route family has none. */
  readonly policy: EffectiveCachePolicy | undefined
  /** Current wall-clock time in milliseconds. */
  readonly now: number
  /** Last successful real or keep-warm request time in milliseconds. */
  readonly lastTouch?: number
  /** Time the effective configuration or override was last set. */
  readonly configUpdatedAt: number
  /** Whether a keep-warm request is already in flight for the session. */
  readonly pinging: boolean
  /** Whether a long-TTL kickstart already armed this route cache. */
  readonly ttl1hArmed: boolean
  /** Whether a real model request or agent turn is currently running for the session. */
  readonly realTurnRunning: boolean
  /** Successful keep-warm pings already performed in this window. */
  readonly pings: number
  /** Configured global ping ceiling. */
  readonly maxPings: number
  /** Consecutive failed keep-warm attempts. */
  readonly failures: number
  /** Time of the last failed keep-warm attempt in milliseconds. */
  readonly lastFailureAt?: number
  /** Configured failure threshold opening backoff. */
  readonly failureThreshold: number
  /** Configured failure backoff window in seconds. */
  readonly failureWindowSeconds: number
}

/**
 * Evaluate one pure keep-warm action per AC-91.
 * @param input - policy and runtime facts for one tick.
 * @returns the next keep-warm action.
 */
export function evaluateKeepWarm(input: KeepWarmEvaluateInput): KeepWarmAction {
  const { policy } = input
  if (policy === undefined || !policy.enabled || input.pinging || input.realTurnRunning) return 'none'
  const inBackoff = input.failures >= input.failureThreshold
    && input.lastFailureAt !== undefined
    && input.now - input.lastFailureAt < input.failureWindowSeconds * 1000
  if (inBackoff) return 'none'
  if (policy.strategy === 'ttl1h' && !policy.longSupported) return 'none'
  const configNewer = input.configUpdatedAt > (input.lastTouch ?? 0)
  if (policy.strategy === 'ttl1h') {
    if ((!input.ttl1hArmed || configNewer) && input.failures < input.failureThreshold) return 'kickstart'
    return 'none'
  }
  if (configNewer && input.failures < input.failureThreshold) return 'kickstart'
  if (input.lastTouch === undefined) return 'none'
  if (input.now - input.lastTouch > policy.windowMinutes * 60_000) return 'none'
  const pingCap = Math.min(policy.pingCap, input.maxPings)
  if (input.pings >= pingCap) return 'none'
  const expiresAt = input.lastTouch + policy.ttlSeconds * 1000
  if (input.now > expiresAt + 20_000) return 'rewarm'
  if (input.now >= expiresAt - policy.leadSeconds * 1000) return 'ping'
  return 'none'
}
