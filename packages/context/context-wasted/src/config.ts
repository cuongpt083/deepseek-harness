/**
 * Wasted-context configuration surface, load-time validation, and defaults.
 * @module @deepseek-ai/dsh-context-wasted/config
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ContextWastedError } from './error.ts'

/** Plain wasted-context input accepted by the schema and resolution helper. */
export interface ContextWastedConfigInput {
  /** Whether markings and cold-cache pair drops are active (default false). */
  enabled?: boolean
  /** Maximum remembered marked ids (1-500, default 500). */
  maxIds?: number
  /** Cold threshold in seconds when no keep-warm policy applies (30-86400, default 300). */
  cold_after_seconds?: number
  /** Whether cold-cache pair drop decisions are emitted (default true). */
  drop_pair?: boolean
}

/**
 * Public wasted-context plugin configuration. `enabled` controls tool
 * registration at activation and stays restart-required; the other fields are
 * live and read at each use.
 */
export interface Config {
  /** Whether markings and cold-cache pair drops are active (default false); applies after restart. */
  enabled: boolean
  /** Maximum remembered marked ids (1-500, default 500). */
  maxIds: Volatile<number>
  /** Cold threshold in seconds when no keep-warm policy applies (30-86400, default 300). */
  cold_after_seconds: Volatile<number>
  /** Whether cold-cache pair drop decisions are emitted (default true). */
  drop_pair: Volatile<boolean>
}

/** Fully resolved wasted-context configuration. */
export interface ResolvedContextWastedConfig {
  readonly enabled: boolean
  readonly maxIds: number
  readonly cold_after_seconds: number
  readonly drop_pair: boolean
}

/** Defaults for every wasted-context configuration field. */
export const CONTEXT_WASTED_DEFAULTS: Required<ContextWastedConfigInput> = {
  enabled: false,
  maxIds: 500,
  cold_after_seconds: 300,
  drop_pair: true,
}

/** Schemastery validation for {@link Config}; `enabled` stays restart-required. */
export const ConfigSchema: z<ContextWastedConfigInput, Config> = z.object({
  enabled: z.boolean().default(false),
  maxIds: z.number().step(1).min(1).max(500).default(500).volatile(),
  cold_after_seconds: z.number().step(1).min(30).max(86_400).default(300).volatile(),
  drop_pair: z.boolean().default(true).volatile(),
})

function requireRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ContextWastedError(`context-wasted: ${name} must be an integer in ${min}..${max}`, 'invalid_args')
  }
  return value
}

/**
 * Validate and materialize one configuration value at load time.
 * @param config - raw plugin configuration.
 * @returns the fully resolved configuration.
 */
export function resolveContextWastedConfig(config: ContextWastedConfigInput = {}): ResolvedContextWastedConfig {
  const d = CONTEXT_WASTED_DEFAULTS
  return {
    enabled: config.enabled ?? d.enabled,
    maxIds: requireRange('maxIds', config.maxIds ?? d.maxIds, 1, 500),
    cold_after_seconds: requireRange('cold_after_seconds', config.cold_after_seconds ?? d.cold_after_seconds, 30, 86_400),
    drop_pair: config.drop_pair ?? d.drop_pair,
  }
}

/**
 * Reject unknown configuration keys before defaults hide typos.
 * @param config - raw config object.
 */
export function assertKnownConfigKeys(config: object): void {
  const allowed = new Set(Object.keys(CONTEXT_WASTED_DEFAULTS))
  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) {
      throw new ContextWastedError(`context-wasted: unknown config key "${key}"`, 'invalid_args')
    }
  }
}
