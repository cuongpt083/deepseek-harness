/**
 * Cache keep-warm configuration surface, load-time validation, and defaults.
 * @module @deepseek-ai/dsh-cache-keepwarm/config
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { CacheFamily, KeepWarmStrategy } from './policy.ts'

/** One per-family policy override. Omitted fields inherit the built-in family row. */
export interface FamilyPolicyConfig {
  /** Base cache TTL in seconds (at least 30). */
  ttl_seconds?: number
  /** Long cache TTL in seconds when the route advertises long retention (at least 30). */
  long_ttl_seconds?: number
  /** Seconds before expiry when a ping becomes due. */
  lead_seconds?: number
  /** Maximum successful pings per warm window (0-100). */
  ping_cap?: number
  /** Whether the provider guarantees the documented TTL. */
  guaranteed?: boolean
}

/** Plain cache keep-warm input accepted by the schema and resolution helper. */
export interface CacheKeepWarmConfigInput {
  /** Whether the runner performs keep-warm requests (default false). */
  enabled?: boolean
  /** Retention strategy: periodic short pings or one long-TTL kickstart. */
  strategy?: KeepWarmStrategy
  /** Maximum idle window in minutes (1-120, default 30). */
  window_minutes?: number
  /** Maximum successful pings per session window (0-100, default 4). */
  max_pings?: number
  /** Seconds before expiry when a ping becomes due (0-3600, default 60). */
  lead_seconds?: number
  /** Runner tick interval in seconds (1-3600, default 15). */
  tick_seconds?: number
  /** Optional TTL override in seconds (30-86400) or null to use the family policy. */
  ttl_override_seconds?: number | null
  /** Explicit route id to cache family mapping. */
  route_families?: Record<string, CacheFamily>
  /** Per-family policy overrides keyed by family enum. */
  family_policies?: Record<string, FamilyPolicyConfig>
  /** Consecutive failed pings before the failure backoff window opens (1-10, default 2). */
  failure_threshold?: number
  /** Failure backoff window in seconds (1-3600, default 120). */
  failure_window_seconds?: number
  /** Whether the `/cache-keepwarm` human command is registered (default true). */
  command_enabled?: boolean
}

/**
 * Public cache keep-warm plugin configuration. Every field except
 * `command_enabled` is live; the command registration applies after restart.
 */
export interface Config {
  /** Whether the runner performs keep-warm requests (default false). */
  enabled: Volatile<boolean>
  /** Retention strategy: periodic short pings or one long-TTL kickstart. */
  strategy: Volatile<KeepWarmStrategy>
  /** Maximum idle window in minutes (1-120, default 30). */
  window_minutes: Volatile<number>
  /** Maximum successful pings per session window (0-100, default 4). */
  max_pings: Volatile<number>
  /** Seconds before expiry when a ping becomes due (0-3600, default 60). */
  lead_seconds: Volatile<number>
  /** Runner tick interval in seconds (1-3600, default 15). */
  tick_seconds: Volatile<number>
  /** Optional TTL override in seconds (30-86400) or null to use the family policy. */
  ttl_override_seconds: Volatile<number | null>
  /** Explicit route id to cache family mapping. */
  route_families: Volatile<Record<string, CacheFamily>>
  /** Per-family policy overrides keyed by family enum. */
  family_policies: Volatile<Record<string, FamilyPolicyConfig>>
  /** Consecutive failed pings before the failure backoff window opens (1-10, default 2). */
  failure_threshold: Volatile<number>
  /** Failure backoff window in seconds (1-3600, default 120). */
  failure_window_seconds: Volatile<number>
  /** Whether the `/cache-keepwarm` human command is registered (default true); applies after restart. */
  command_enabled: boolean
}

/** Fully resolved cache keep-warm configuration. */
export interface ResolvedCacheKeepWarmConfig {
  readonly enabled: boolean
  readonly strategy: KeepWarmStrategy
  readonly window_minutes: number
  readonly max_pings: number
  readonly lead_seconds: number
  readonly tick_seconds: number
  readonly ttl_override_seconds: number | null
  readonly route_families: Readonly<Record<string, CacheFamily>>
  readonly family_policies: Readonly<Partial<Record<CacheFamily, Readonly<FamilyPolicyConfig>>>>
  readonly failure_threshold: number
  readonly failure_window_seconds: number
  readonly command_enabled: boolean
}

/** Defaults for every cache keep-warm configuration field. */
export const CACHE_KEEPWARM_DEFAULTS: Required<CacheKeepWarmConfigInput> = {
  enabled: false,
  strategy: 'ping',
  window_minutes: 30,
  max_pings: 4,
  lead_seconds: 60,
  tick_seconds: 15,
  ttl_override_seconds: null,
  route_families: {},
  family_policies: {},
  failure_threshold: 2,
  failure_window_seconds: 120,
  command_enabled: true,
}

const FAMILIES: readonly CacheFamily[] = ['anthropic', 'openai', 'gemini', 'xai']

const familyPolicySchema = z.object({
  ttl_seconds: z.number().step(1).min(30).max(86_400),
  long_ttl_seconds: z.number().step(1).min(30).max(86_400),
  lead_seconds: z.number().step(1).min(0).max(3600),
  ping_cap: z.number().step(1).min(0).max(100),
  guaranteed: z.boolean(),
})

/** Schemastery validation for {@link Config}; `command_enabled` stays restart-required. */
export const ConfigSchema: z<CacheKeepWarmConfigInput, Config> = z.object({
  enabled: z.boolean().default(false).volatile(),
  strategy: z.union(['ping', 'ttl1h'] as const).default('ping').volatile(),
  window_minutes: z.number().step(1).min(1).max(120).default(30).volatile(),
  max_pings: z.number().step(1).min(0).max(100).default(4).volatile(),
  lead_seconds: z.number().step(1).min(0).max(3600).default(60).volatile(),
  tick_seconds: z.number().step(1).min(1).max(3600).default(15).volatile(),
  ttl_override_seconds: z.union([z.number().step(1).min(30).max(86_400), z.const(null)]).default(null).volatile(),
  route_families: z.dict(z.union(FAMILIES)).default({}).volatile(),
  family_policies: z.dict(familyPolicySchema).default({}).volatile(),
  failure_threshold: z.number().step(1).min(1).max(10).default(2).volatile(),
  failure_window_seconds: z.number().step(1).min(1).max(3600).default(120).volatile(),
  command_enabled: z.boolean().default(true),
})

function requireRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new HarnessError(`cache-keepwarm: ${name} must be an integer in ${min}..${max}`, 'invalid_args')
  }
  return value
}

function validateFamily(name: string, value: unknown): CacheFamily {
  if (value !== 'anthropic' && value !== 'openai' && value !== 'gemini' && value !== 'xai') {
    throw new HarnessError(`cache-keepwarm: ${name} must be "anthropic", "openai", "gemini", or "xai"`, 'invalid_args')
  }
  return value
}

function validateFamilyPolicy(family: string, value: FamilyPolicyConfig): FamilyPolicyConfig {
  const resolved: FamilyPolicyConfig = {}
  const ttl = value.ttl_seconds
  if (ttl !== undefined) resolved.ttl_seconds = requireRange(`family_policies.${family}.ttl_seconds`, ttl, 30, 86_400)
  const longTtl = value.long_ttl_seconds
  if (longTtl !== undefined) resolved.long_ttl_seconds = requireRange(`family_policies.${family}.long_ttl_seconds`, longTtl, 30, 86_400)
  const lead = value.lead_seconds
  if (lead !== undefined) resolved.lead_seconds = requireRange(`family_policies.${family}.lead_seconds`, lead, 0, 3600)
  const cap = value.ping_cap
  if (cap !== undefined) resolved.ping_cap = requireRange(`family_policies.${family}.ping_cap`, cap, 0, 100)
  if (value.guaranteed !== undefined) {
    if (typeof value.guaranteed !== 'boolean') {
      throw new HarnessError(`cache-keepwarm: family_policies.${family}.guaranteed must be a boolean`, 'invalid_args')
    }
    resolved.guaranteed = value.guaranteed
  }
  return resolved
}

/**
 * Validate and materialize one configuration value at load time.
 * @param config - raw plugin configuration.
 * @returns the fully resolved configuration.
 */
export function resolveCacheKeepWarmConfig(config: CacheKeepWarmConfigInput = {}): ResolvedCacheKeepWarmConfig {
  const d = CACHE_KEEPWARM_DEFAULTS
  const routeFamilies: Record<string, CacheFamily> = {}
  for (const [route, family] of Object.entries(config.route_families ?? {})) {
    if (route.length === 0) {
      throw new HarnessError('cache-keepwarm: route_families keys must be non-empty provider route ids', 'invalid_args')
    }
    routeFamilies[route] = validateFamily(`route_families["${route}"]`, family)
  }
  const familyPolicies: Partial<Record<CacheFamily, Readonly<FamilyPolicyConfig>>> = {}
  for (const [family, policy] of Object.entries(config.family_policies ?? {})) {
    const validated = validateFamily(`family_policies key "${family}"`, family)
    familyPolicies[validated] = validateFamilyPolicy(family, policy)
  }
  const strategy = config.strategy ?? d.strategy
  const ttlOverride = config.ttl_override_seconds ?? d.ttl_override_seconds
  if (ttlOverride !== null) {
    requireRange('ttl_override_seconds', ttlOverride, 30, 86_400)
  }
  return {
    enabled: config.enabled ?? d.enabled,
    strategy,
    window_minutes: requireRange('window_minutes', config.window_minutes ?? d.window_minutes, 1, 120),
    max_pings: requireRange('max_pings', config.max_pings ?? d.max_pings, 0, 100),
    lead_seconds: requireRange('lead_seconds', config.lead_seconds ?? d.lead_seconds, 0, 3600),
    tick_seconds: requireRange('tick_seconds', config.tick_seconds ?? d.tick_seconds, 1, 3600),
    ttl_override_seconds: ttlOverride === null ? null : requireRange('ttl_override_seconds', ttlOverride, 30, 86_400),
    route_families: routeFamilies,
    family_policies: familyPolicies,
    failure_threshold: requireRange('failure_threshold', config.failure_threshold ?? d.failure_threshold, 1, 10),
    failure_window_seconds: requireRange('failure_window_seconds', config.failure_window_seconds ?? d.failure_window_seconds, 1, 3600),
    command_enabled: config.command_enabled ?? d.command_enabled,
  }
}

/**
 * Reject unknown configuration keys before defaults hide typos.
 * @param config - raw config object.
 */
export function assertKnownConfigKeys(config: object): void {
  const allowed = new Set(Object.keys(CACHE_KEEPWARM_DEFAULTS))
  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) {
      throw new HarnessError(`cache-keepwarm: unknown config key "${key}"`, 'invalid_args')
    }
  }
}
