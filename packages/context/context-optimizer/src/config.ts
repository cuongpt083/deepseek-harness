/**
 * Context-optimizer configuration surface, load-time validation, and defaults.
 * @module @deepseek-ai/dsh-context-optimizer/config
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ContextOptimizerError } from './error.ts'

/** History-trimming controls. */
export interface TrimConfig {
  /** Whether cold-cache history trimming is active (default false). */
  enabled?: boolean
  /** Maximum retained user turns used to derive block-aligned cuts (1-10000, default 20). */
  max_turns?: number
}

/** Tool-result pruning coordination controls. */
export interface PruningConfig {
  /** Whether compaction owns large tool-result pruning and the optimizer skips its own elision (default false). */
  enabled?: boolean
  /** Minimum retained assistant messages when history trimming moves its cut (0-100, default 3). */
  keep_last_assistants?: number
  /** Soft pressure ratio reported by token-meter status (0-1, default 0.3). */
  soft_trim_ratio?: number
  /** Hard pressure ratio reported by token-meter status (0-1, default 0.5). */
  hard_clear_ratio?: number
  /** Minimum text length before the optimizer elides an oversized tool result (default 50000). */
  min_prunable_tool_chars?: number
}

/** Plain context-optimizer input accepted by the schema and resolution helper. */
export interface ContextOptimizerConfigInput {
  /** Whether the optimizer runs before model steps (default false). */
  enabled?: boolean
  /** Whether cold-cache junk prune and deterministic rewrite are active (default false). */
  optimize?: boolean
  /** History-trimming controls. */
  trim?: TrimConfig
  /** Tool-result pruning coordination controls. */
  pruning?: PruningConfig
  /** Whether system-prompt drift is held while the prompt cache is warm (default false). */
  freeze_system_prompt?: boolean
  /** Maximum time a drifted system prompt is held while warm, in minutes (1-1440, default 60). */
  freeze_max_hold_minutes?: number
  /** Cold-cache idle window override in seconds (30-86400), or null to use keep-warm route TTL then the 300s short-cache default. */
  cache_ttl_seconds?: number | null
}

/**
 * Public context-optimizer plugin configuration. Every field is live: each
 * model step and prompt assembly reads the current reference value.
 */
export interface Config {
  /** Whether the optimizer runs before model steps (default false). */
  enabled: Volatile<boolean>
  /** Whether cold-cache junk prune and deterministic rewrite are active (default false). */
  optimize: Volatile<boolean>
  /** History-trimming controls. */
  trim: Volatile<TrimConfig>
  /** Tool-result pruning coordination controls. */
  pruning: Volatile<PruningConfig>
  /** Whether system-prompt drift is held while the prompt cache is warm (default false). */
  freeze_system_prompt: Volatile<boolean>
  /** Maximum time a drifted system prompt is held while warm, in minutes (1-1440, default 60). */
  freeze_max_hold_minutes: Volatile<number>
  /** Cold-cache idle window override in seconds (30-86400), or null to use keep-warm route TTL then the 300s short-cache default. */
  cache_ttl_seconds: Volatile<number | null>
}

/** Fully resolved history-trimming configuration. */
export interface ResolvedTrimConfig {
  readonly enabled: boolean
  readonly max_turns: number
}

/** Fully resolved pruning coordination configuration. */
export interface ResolvedPruningConfig {
  readonly enabled: boolean
  readonly keep_last_assistants: number
  readonly soft_trim_ratio: number
  readonly hard_clear_ratio: number
  readonly min_prunable_tool_chars: number
}

/** Fully resolved context-optimizer configuration. */
export interface ResolvedContextOptimizerConfig {
  readonly enabled: boolean
  readonly optimize: boolean
  readonly trim: ResolvedTrimConfig
  readonly pruning: ResolvedPruningConfig
  readonly freeze_system_prompt: boolean
  readonly freeze_max_hold_minutes: number
  readonly cache_ttl_seconds: number | null
}

/** Default short prompt-cache TTL when no keep-warm route policy applies. */
export const DEFAULT_CACHE_TTL_SECONDS = 300

/** Defaults for every optimizer configuration field. */
export const CONTEXT_OPTIMIZER_DEFAULTS: Readonly<{
  enabled: boolean
  optimize: boolean
  trim: Required<TrimConfig>
  pruning: Required<PruningConfig>
  freeze_system_prompt: boolean
  freeze_max_hold_minutes: number
  cache_ttl_seconds: number | null
}> = {
  enabled: false,
  optimize: false,
  trim: {
    enabled: false,
    max_turns: 20,
  },
  pruning: {
    enabled: false,
    keep_last_assistants: 3,
    soft_trim_ratio: 0.3,
    hard_clear_ratio: 0.5,
    min_prunable_tool_chars: 50_000,
  },
  freeze_system_prompt: false,
  freeze_max_hold_minutes: 60,
  cache_ttl_seconds: null,
}

const trimSchema: z<TrimConfig> = z.object({
  enabled: z.boolean().default(false),
  max_turns: z.number().step(1).min(1).max(10_000).default(20),
})

const pruningSchema: z<PruningConfig> = z.object({
  enabled: z.boolean().default(false),
  keep_last_assistants: z.number().step(1).min(0).max(100).default(3),
  soft_trim_ratio: z.number().min(0).max(1).default(0.3),
  hard_clear_ratio: z.number().min(0).max(1).default(0.5),
  min_prunable_tool_chars: z.number().step(1).min(0).default(50_000),
})

/** Schemastery validation for {@link Config}; every field is live-editable. */
export const ConfigSchema: z<ContextOptimizerConfigInput, Config> = z.object({
  enabled: z.boolean().default(false).volatile(),
  optimize: z.boolean().default(false).volatile(),
  trim: trimSchema.default({}).volatile(),
  pruning: pruningSchema.default({}).volatile(),
  freeze_system_prompt: z.boolean().default(false).volatile(),
  freeze_max_hold_minutes: z.number().step(1).min(1).max(1440).default(60).volatile(),
  cache_ttl_seconds: z.union([z.number().step(1).min(30).max(86_400), z.const(null)]).default(null).volatile(),
})

function requireBoolean(name: string, value: boolean): boolean {
  if (typeof value !== 'boolean') {
    throw new ContextOptimizerError(`context-optimizer: ${name} must be a boolean`, 'invalid_args')
  }
  return value
}

function requireInteger(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ContextOptimizerError(`context-optimizer: ${name} must be an integer in ${min}..${max}`, 'invalid_args')
  }
  return value
}

function requireRatio(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new ContextOptimizerError(`context-optimizer: ${name} must be a number in 0..1`, 'invalid_args')
  }
  return value
}

/**
 * Validate and materialize one configuration value at load time.
 * @param config - raw plugin configuration.
 * @returns the fully resolved configuration.
 */
export function resolveContextOptimizerConfig(config: ContextOptimizerConfigInput = {}): ResolvedContextOptimizerConfig {
  const defaults = CONTEXT_OPTIMIZER_DEFAULTS
  const trim = config.trim ?? {}
  const pruning = config.pruning ?? {}
  for (const key of Object.keys(trim)) {
    if (key !== 'enabled' && key !== 'max_turns') {
      throw new ContextOptimizerError(`context-optimizer: unknown trim config key "${key}"`, 'invalid_args')
    }
  }
  for (const key of Object.keys(pruning)) {
    if (key !== 'enabled' && key !== 'keep_last_assistants' && key !== 'soft_trim_ratio'
      && key !== 'hard_clear_ratio' && key !== 'min_prunable_tool_chars') {
      throw new ContextOptimizerError(`context-optimizer: unknown pruning config key "${key}"`, 'invalid_args')
    }
  }
  const cacheTtl = config.cache_ttl_seconds === undefined ? defaults.cache_ttl_seconds : config.cache_ttl_seconds
  if (cacheTtl !== null) requireInteger('cache_ttl_seconds', cacheTtl, 30, 86_400)
  return {
    enabled: requireBoolean('enabled', config.enabled ?? defaults.enabled),
    optimize: requireBoolean('optimize', config.optimize ?? defaults.optimize),
    trim: {
      enabled: requireBoolean('trim.enabled', trim.enabled ?? defaults.trim.enabled),
      max_turns: requireInteger('trim.max_turns', trim.max_turns ?? defaults.trim.max_turns, 1, 10_000),
    },
    pruning: {
      enabled: requireBoolean('pruning.enabled', pruning.enabled ?? defaults.pruning.enabled),
      keep_last_assistants: requireInteger(
        'pruning.keep_last_assistants',
        pruning.keep_last_assistants ?? defaults.pruning.keep_last_assistants,
        0,
        100,
      ),
      soft_trim_ratio: requireRatio('pruning.soft_trim_ratio', pruning.soft_trim_ratio ?? defaults.pruning.soft_trim_ratio),
      hard_clear_ratio: requireRatio('pruning.hard_clear_ratio', pruning.hard_clear_ratio ?? defaults.pruning.hard_clear_ratio),
      min_prunable_tool_chars: requireInteger(
        'pruning.min_prunable_tool_chars',
        pruning.min_prunable_tool_chars ?? defaults.pruning.min_prunable_tool_chars,
        0,
        Number.MAX_SAFE_INTEGER,
      ),
    },
    freeze_system_prompt: requireBoolean(
      'freeze_system_prompt',
      config.freeze_system_prompt ?? defaults.freeze_system_prompt,
    ),
    freeze_max_hold_minutes: requireInteger(
      'freeze_max_hold_minutes',
      config.freeze_max_hold_minutes ?? defaults.freeze_max_hold_minutes,
      1,
      1440,
    ),
    cache_ttl_seconds: cacheTtl,
  }
}

/**
 * Reject unknown top-level configuration keys before defaults hide typos.
 * @param config - raw config object.
 */
export function assertKnownConfigKeys(config: object): void {
  const allowed = new Set(Object.keys(CONTEXT_OPTIMIZER_DEFAULTS))
  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) {
      throw new ContextOptimizerError(`context-optimizer: unknown config key "${key}"`, 'invalid_args')
    }
  }
}
