/**
 * Workflow-distillation configuration surface, validation, and defaults.
 * @module @deepseek-ai/dsh-graph-workflow/distill-config
 */

import z from '@deepseek-ai/schemastery'
import { GraphWorkflowError } from './error.ts'

/** Public distillation configuration nested under the graph workflow config. */
export interface DistillConfig {
  /** Maximum source sessions accepted by one distillation (1-100, default 10). */
  maxSessions?: number
  /** Maximum output tokens for one synthesis attempt (256-64000, default 16000). */
  maxTokens?: number
  /** Hard deadline for one synthesis attempt in seconds (10-1800, default 180). */
  timeoutSeconds?: number
  /** Total transcript evidence budget in characters (1000-5000000, default 360000). */
  transcriptMaxChars?: number
  /** Minimum per-session evidence budget in characters (100-1000000, default 12000). */
  perSessionMinChars?: number
  /** Maximum characters retained for one tool-call argument string (0-1000000, default 800). */
  toolArgsMaxChars?: number
  /** Maximum characters retained for one tool result (100-1000000, default 2400). */
  toolResultMaxChars?: number
  /** Leading characters retained when a tool result is elided (0-1000000, default 1200). */
  toolResultHeadChars?: number
  /** Trailing characters retained when a tool result is elided (0-1000000, default 800). */
  toolResultTailChars?: number
  /** Maximum model attempts including one repair/truncation retry (1-4, default 2). */
  maxAttempts?: number
  /** Maximum draft slug and generated step-slug length in characters (3-64, default 48). */
  maxSlugLength?: number
  /** Maximum marked wasted ids folded from a source session (1-5000, default 500). */
  wastedIdsLimit?: number
  /** Whether the `/workflow save` human command is registered (default true). */
  commandEnabled?: boolean
}

/** Fully resolved distillation configuration. */
export interface ResolvedDistillConfig {
  readonly maxSessions: number
  readonly maxTokens: number
  readonly timeoutSeconds: number
  readonly transcriptMaxChars: number
  readonly perSessionMinChars: number
  readonly toolArgsMaxChars: number
  readonly toolResultMaxChars: number
  readonly toolResultHeadChars: number
  readonly toolResultTailChars: number
  readonly maxAttempts: number
  readonly maxSlugLength: number
  readonly wastedIdsLimit: number
  readonly commandEnabled: boolean
}

/** Defaults for every distillation configuration field. */
export const DISTILL_DEFAULTS: Readonly<Required<DistillConfig>> = {
  maxSessions: 10,
  maxTokens: 16_000,
  timeoutSeconds: 180,
  transcriptMaxChars: 360_000,
  perSessionMinChars: 12_000,
  toolArgsMaxChars: 800,
  toolResultMaxChars: 2400,
  toolResultHeadChars: 1200,
  toolResultTailChars: 800,
  maxAttempts: 2,
  maxSlugLength: 48,
  wastedIdsLimit: 500,
  commandEnabled: true,
}

const intField = (min: number, max: number, fallback: number) =>
  z.number().step(1).min(min).max(max).default(fallback)

/** Schemastery validation for {@link DistillConfig}. */
export const DistillConfigSchema: z<DistillConfig> = z.object({
  maxSessions: intField(1, 100, DISTILL_DEFAULTS.maxSessions),
  maxTokens: intField(256, 64_000, DISTILL_DEFAULTS.maxTokens),
  timeoutSeconds: intField(10, 1800, DISTILL_DEFAULTS.timeoutSeconds),
  transcriptMaxChars: intField(1000, 5_000_000, DISTILL_DEFAULTS.transcriptMaxChars),
  perSessionMinChars: intField(100, 1_000_000, DISTILL_DEFAULTS.perSessionMinChars),
  toolArgsMaxChars: intField(0, 1_000_000, DISTILL_DEFAULTS.toolArgsMaxChars),
  toolResultMaxChars: intField(100, 1_000_000, DISTILL_DEFAULTS.toolResultMaxChars),
  toolResultHeadChars: intField(0, 1_000_000, DISTILL_DEFAULTS.toolResultHeadChars),
  toolResultTailChars: intField(0, 1_000_000, DISTILL_DEFAULTS.toolResultTailChars),
  maxAttempts: intField(1, 4, DISTILL_DEFAULTS.maxAttempts),
  maxSlugLength: intField(3, 64, DISTILL_DEFAULTS.maxSlugLength),
  wastedIdsLimit: intField(1, 5000, DISTILL_DEFAULTS.wastedIdsLimit),
  commandEnabled: z.boolean().default(DISTILL_DEFAULTS.commandEnabled),
})

function requireInteger(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new GraphWorkflowError(
      `graph-workflow: distill.${name} must be an integer in ${min}..${max}`,
      'invalid_args',
    )
  }
  return value
}

/**
 * Validate and materialize one distillation configuration at load time.
 * @param config - raw nested distill configuration.
 * @returns the fully resolved configuration.
 * @throws GraphWorkflowError with `invalid_args` naming the offending field.
 */
export function resolveDistillConfig(config: DistillConfig = {}): ResolvedDistillConfig {
  const d = DISTILL_DEFAULTS
  for (const key of Object.keys(config)) {
    if (!Object.hasOwn(d, key)) {
      throw new GraphWorkflowError(`graph-workflow: unknown distill config key "${key}"`, 'invalid_args')
    }
  }
  const resolved: ResolvedDistillConfig = {
    maxSessions: requireInteger('maxSessions', config.maxSessions ?? d.maxSessions, 1, 100),
    maxTokens: requireInteger('maxTokens', config.maxTokens ?? d.maxTokens, 256, 64_000),
    timeoutSeconds: requireInteger('timeoutSeconds', config.timeoutSeconds ?? d.timeoutSeconds, 10, 1800),
    transcriptMaxChars: requireInteger('transcriptMaxChars', config.transcriptMaxChars ?? d.transcriptMaxChars, 1000, 5_000_000),
    perSessionMinChars: requireInteger('perSessionMinChars', config.perSessionMinChars ?? d.perSessionMinChars, 100, 1_000_000),
    toolArgsMaxChars: requireInteger('toolArgsMaxChars', config.toolArgsMaxChars ?? d.toolArgsMaxChars, 0, 1_000_000),
    toolResultMaxChars: requireInteger('toolResultMaxChars', config.toolResultMaxChars ?? d.toolResultMaxChars, 100, 1_000_000),
    toolResultHeadChars: requireInteger('toolResultHeadChars', config.toolResultHeadChars ?? d.toolResultHeadChars, 0, 1_000_000),
    toolResultTailChars: requireInteger('toolResultTailChars', config.toolResultTailChars ?? d.toolResultTailChars, 0, 1_000_000),
    maxAttempts: requireInteger('maxAttempts', config.maxAttempts ?? d.maxAttempts, 1, 4),
    maxSlugLength: requireInteger('maxSlugLength', config.maxSlugLength ?? d.maxSlugLength, 3, 64),
    wastedIdsLimit: requireInteger('wastedIdsLimit', config.wastedIdsLimit ?? d.wastedIdsLimit, 1, 5000),
    commandEnabled: config.commandEnabled ?? d.commandEnabled,
  }
  if (typeof resolved.commandEnabled !== 'boolean') {
    throw new GraphWorkflowError('graph-workflow: distill.commandEnabled must be a boolean', 'invalid_args')
  }
  if (resolved.toolResultHeadChars + resolved.toolResultTailChars > resolved.toolResultMaxChars) {
    throw new GraphWorkflowError(
      'graph-workflow: distill.toolResultHeadChars + distill.toolResultTailChars must be at most distill.toolResultMaxChars',
      'invalid_args',
    )
  }
  return resolved
}
