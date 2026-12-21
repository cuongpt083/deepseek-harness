/**
 * Advisor configuration surface, load-time validation, and defaults.
 * @module @deepseek-ai/dsh-advisor/config
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { AdvisorError } from './error.ts'
import type { AdvisorMode, AdvisorReviewPolicy } from './types.ts'

/** One configured consulting model route. */
export interface AdvisorModelConfig {
  /** Registered provider route. */
  provider: string
  /** Provider-owned model id. */
  model: string
  /** Optional reasoning effort override for the reviewer call. */
  reasoningEffort?: string
}

/** Per-model policy overrides accepted in `executor_profiles`. */
export interface AdvisorPolicyOverrides {
  /** Working steps before the first consult nudge. */
  first_consult_gap?: number
  /** Working steps between later consult nudges. */
  reconsult_gap?: number
  /** Maximum consults per human turn when `max_uses > 0`. */
  max_per_turn?: number
  /** Whether unreviewed-change reminders are enabled. */
  review_nudge?: boolean
  /** Discussion-before-answer gate mode. */
  discussion_gate?: 'off' | 'brainstorm' | 'always'
  /** Minimum draft characters before the discussion gate may fire. */
  discussion_min_chars?: number
  /** Whether repeated failures are detected. */
  stuck_detection?: boolean
  /** Whether mid-run checkpoints are enabled. */
  mid_run_checkpoints?: boolean
  /** Whether goal completion requires an advisory review. */
  goal_complete_gate?: boolean
}

/** Plain advisor input accepted by the schema and resolution helper. */
export interface AdvisorConfigInput {
  /** Preset name selecting an entry in `models`; empty disables the advisor. */
  preset?: string
  /** Named consulting model routes. */
  models?: Record<string, AdvisorModelConfig>
  /** Admission and review policy. */
  review_policy?: AdvisorReviewPolicy
  /** Total consult ceiling; 0 removes the ceiling and turn limit. */
  max_uses?: number
  /** Maximum consults per turn under legacy when `max_uses > 0`. */
  max_per_turn?: number
  /** Working steps before the first consult nudge. */
  first_consult_gap?: number
  /** Working steps between reconsults. */
  reconsult_gap?: number
  /** Whether the structured ledger and gates are enabled. */
  ledger?: boolean
  /** Distinct written files that trigger a mid-run checkpoint note. */
  checkpoint_files?: number
  /** Whether irreversible actions pass through the commitment gate. */
  commit_gate?: boolean
  /** Steps that add one total consult when the ceiling is active. */
  refill_steps?: number
  /** Steps since the last consult that add one per-turn consult. */
  turn_refill_steps?: number
  /** Per-model policy overrides keyed by glob over the executor model. */
  executor_profiles?: Record<string, AdvisorPolicyOverrides>
  /** Maximum output tokens for one consult. */
  max_tokens?: number
  /** Hard consult timeout in seconds. */
  timeout_seconds?: number
  /** Whether unreviewed-change reminders are enabled. */
  review_nudge?: boolean
  /** Discussion-before-answer gate mode. */
  discussion_gate?: 'off' | 'brainstorm' | 'always'
  /** Minimum draft characters before the discussion gate may fire. */
  discussion_min_chars?: number
  /** Whether repeated failures are detected. */
  stuck_detection?: boolean
  /** Whether the harness collects an evidence pack. */
  evidence_pack?: boolean
  /** Whether output-template fields are requested from the reviewer. */
  output_template?: boolean
  /** Whether an unmet done_when item also holds the completion gate. */
  done_gate_done_when?: boolean
  /** Maximum done-gate blocks in one turn before the driver releases the gate. */
  done_gate_max_blocks_per_turn?: number
  /** Whether mid-run checkpoint notes are enabled. */
  mid_run_checkpoints?: boolean
  /** Whether completing a goal requires an advisory review. */
  goal_complete_gate?: boolean
  /** Consecutive model failures before the circuit breaker locks the model. */
  consult_failure_threshold?: number
  /** Circuit-breaker lock duration in seconds. */
  consult_model_lock_seconds?: number
  /** Maximum transcript characters sent to the reviewer. */
  consult_transcript_max_chars?: number
  /** Tool result length above which transcript elision occurs. */
  consult_tool_result_max_chars?: number
  /** Retained head characters of an elided tool result. */
  consult_tool_result_head_chars?: number
  /** Retained tail characters of an elided tool result. */
  consult_tool_result_tail_chars?: number
  /** Maximum tool argument characters in the transcript. */
  consult_tool_args_max_chars?: number
  /** Minimum run characters below which context is considered thin. */
  consult_insufficient_context_min_chars?: number
  /** Minimum evidence-bearing tool results below which context is considered thin. */
  consult_insufficient_context_min_results?: number
  /** Total evidence pack character ceiling. */
  evidence_total_max_chars?: number
  /** Git status character ceiling. */
  evidence_git_status_max_chars?: number
  /** Per-file diff character ceiling. */
  evidence_diff_file_max_chars?: number
  /** Maximum diff files considered. */
  evidence_diff_file_count?: number
  /** Maximum executor-requested files. */
  evidence_user_file_count?: number
  /** Per-requested-file character ceiling. */
  evidence_user_file_max_chars?: number
  /** Total requested file character ceiling. */
  evidence_user_files_total_max_chars?: number
  /** Per-command evidence timeout in seconds. */
  evidence_command_timeout_seconds?: number
  /** Maximum recent verification commands included. */
  evidence_verify_command_count?: number
  /** Trailing lines retained per verification command. */
  evidence_verify_tail_lines?: number
  /** Manifest path ceiling before it becomes unknown. */
  evidence_manifest_max_paths?: number
}

/**
 * Public advisor plugin configuration. Every field is live and read at each
 * consult, policy evaluation, or evidence collection.
 */
export interface Config {
  /** Preset name selecting an entry in `models`; empty disables the advisor. */
  preset: Volatile<string>
  /** Named consulting model routes. */
  models: Volatile<Record<string, AdvisorModelConfig>>
  /** Admission and review policy. */
  review_policy: Volatile<AdvisorReviewPolicy>
  /** Total consult ceiling; 0 removes the ceiling and turn limit. */
  max_uses: Volatile<number>
  /** Maximum consults per turn under legacy when `max_uses > 0`. */
  max_per_turn: Volatile<number>
  /** Working steps before the first consult nudge. */
  first_consult_gap: Volatile<number>
  /** Working steps between reconsults. */
  reconsult_gap: Volatile<number>
  /** Whether the structured ledger and gates are enabled. */
  ledger: Volatile<boolean>
  /** Distinct written files that trigger a mid-run checkpoint note. */
  checkpoint_files: Volatile<number>
  /** Whether irreversible actions pass through the commitment gate. */
  commit_gate: Volatile<boolean>
  /** Steps that add one total consult when the ceiling is active. */
  refill_steps: Volatile<number>
  /** Steps since the last consult that add one per-turn consult. */
  turn_refill_steps: Volatile<number>
  /** Per-model policy overrides keyed by glob over the executor model. */
  executor_profiles: Volatile<Record<string, AdvisorPolicyOverrides>>
  /** Maximum output tokens for one consult. */
  max_tokens: Volatile<number>
  /** Hard consult timeout in seconds. */
  timeout_seconds: Volatile<number>
  /** Whether unreviewed-change reminders are enabled. */
  review_nudge: Volatile<boolean>
  /** Discussion-before-answer gate mode. */
  discussion_gate: Volatile<'off' | 'brainstorm' | 'always'>
  /** Minimum draft characters before the discussion gate may fire. */
  discussion_min_chars: Volatile<number>
  /** Whether repeated failures are detected. */
  stuck_detection: Volatile<boolean>
  /** Whether the harness collects an evidence pack. */
  evidence_pack: Volatile<boolean>
  /** Whether output-template fields are requested from the reviewer. */
  output_template: Volatile<boolean>
  /** Whether an unmet done_when item also holds the completion gate. */
  done_gate_done_when: Volatile<boolean>
  /** Maximum done-gate blocks in one turn before the driver releases the gate. */
  done_gate_max_blocks_per_turn: Volatile<number>
  /** Whether mid-run checkpoint notes are enabled. */
  mid_run_checkpoints: Volatile<boolean>
  /** Whether completing a goal requires an advisory review. */
  goal_complete_gate: Volatile<boolean>
  /** Consecutive model failures before the circuit breaker locks the model. */
  consult_failure_threshold: Volatile<number>
  /** Circuit-breaker lock duration in seconds. */
  consult_model_lock_seconds: Volatile<number>
  /** Maximum transcript characters sent to the reviewer. */
  consult_transcript_max_chars: Volatile<number>
  /** Tool result length above which transcript elision occurs. */
  consult_tool_result_max_chars: Volatile<number>
  /** Retained head characters of an elided tool result. */
  consult_tool_result_head_chars: Volatile<number>
  /** Retained tail characters of an elided tool result. */
  consult_tool_result_tail_chars: Volatile<number>
  /** Maximum tool argument characters in the transcript. */
  consult_tool_args_max_chars: Volatile<number>
  /** Minimum run characters below which context is considered thin. */
  consult_insufficient_context_min_chars: Volatile<number>
  /** Minimum evidence-bearing tool results below which context is considered thin. */
  consult_insufficient_context_min_results: Volatile<number>
  /** Total evidence pack character ceiling. */
  evidence_total_max_chars: Volatile<number>
  /** Git status character ceiling. */
  evidence_git_status_max_chars: Volatile<number>
  /** Per-file diff character ceiling. */
  evidence_diff_file_max_chars: Volatile<number>
  /** Maximum diff files considered. */
  evidence_diff_file_count: Volatile<number>
  /** Maximum executor-requested files. */
  evidence_user_file_count: Volatile<number>
  /** Per-requested-file character ceiling. */
  evidence_user_file_max_chars: Volatile<number>
  /** Total requested file character ceiling. */
  evidence_user_files_total_max_chars: Volatile<number>
  /** Per-command evidence timeout in seconds. */
  evidence_command_timeout_seconds: Volatile<number>
  /** Maximum recent verification commands included. */
  evidence_verify_command_count: Volatile<number>
  /** Trailing lines retained per verification command. */
  evidence_verify_tail_lines: Volatile<number>
  /** Manifest path ceiling before it becomes unknown. */
  evidence_manifest_max_paths: Volatile<number>
}
/** Fully resolved advisor configuration used by the service runtime. */
export interface ResolvedAdvisorConfig {
  readonly preset: string
  readonly models: Readonly<Record<string, Readonly<AdvisorModelConfig>>>
  readonly review_policy: AdvisorReviewPolicy
  readonly max_uses: number
  readonly max_per_turn: number
  readonly first_consult_gap: number
  readonly reconsult_gap: number
  readonly ledger: boolean
  readonly checkpoint_files: number
  readonly commit_gate: boolean
  readonly refill_steps: number
  readonly turn_refill_steps: number
  readonly executor_profiles: Readonly<Record<string, Readonly<AdvisorPolicyOverrides>>>
  readonly max_tokens: number
  readonly timeout_seconds: number
  readonly review_nudge: boolean
  readonly discussion_gate: 'off' | 'brainstorm' | 'always'
  readonly discussion_min_chars: number
  readonly stuck_detection: boolean
  readonly evidence_pack: boolean
  readonly output_template: boolean
  readonly done_gate_done_when: boolean
  readonly done_gate_max_blocks_per_turn: number
  readonly mid_run_checkpoints: boolean
  readonly goal_complete_gate: boolean
  readonly consult_failure_threshold: number
  readonly consult_model_lock_seconds: number
  readonly consult_transcript_max_chars: number
  readonly consult_tool_result_max_chars: number
  readonly consult_tool_result_head_chars: number
  readonly consult_tool_result_tail_chars: number
  readonly consult_tool_args_max_chars: number
  readonly consult_insufficient_context_min_chars: number
  readonly consult_insufficient_context_min_results: number
  readonly evidence_total_max_chars: number
  readonly evidence_git_status_max_chars: number
  readonly evidence_diff_file_max_chars: number
  readonly evidence_diff_file_count: number
  readonly evidence_user_file_count: number
  readonly evidence_user_file_max_chars: number
  readonly evidence_user_files_total_max_chars: number
  readonly evidence_command_timeout_seconds: number
  readonly evidence_verify_command_count: number
  readonly evidence_verify_tail_lines: number
  readonly evidence_manifest_max_paths: number
}

/** Defaults for every advisor configuration field. */
export const ADVISOR_CONFIG_DEFAULTS: Required<Omit<AdvisorConfigInput, 'models' | 'executor_profiles'>> = {
  preset: '',
  review_policy: 'legacy',
  max_uses: 0,
  max_per_turn: 2,
  first_consult_gap: 2,
  reconsult_gap: 12,
  ledger: true,
  checkpoint_files: 5,
  commit_gate: true,
  refill_steps: 25,
  turn_refill_steps: 0,
  max_tokens: 4096,
  timeout_seconds: 180,
  review_nudge: true,
  discussion_gate: 'brainstorm',
  discussion_min_chars: 800,
  stuck_detection: true,
  evidence_pack: true,
  output_template: false,
  done_gate_done_when: false,
  done_gate_max_blocks_per_turn: 3,
  mid_run_checkpoints: true,
  goal_complete_gate: true,
  consult_failure_threshold: 2,
  consult_model_lock_seconds: 1800,
  consult_transcript_max_chars: 480_000,
  consult_tool_result_max_chars: 4000,
  consult_tool_result_head_chars: 2000,
  consult_tool_result_tail_chars: 1000,
  consult_tool_args_max_chars: 600,
  consult_insufficient_context_min_chars: 6000,
  consult_insufficient_context_min_results: 3,
  evidence_total_max_chars: 40_000,
  evidence_git_status_max_chars: 3000,
  evidence_diff_file_max_chars: 8000,
  evidence_diff_file_count: 12,
  evidence_user_file_count: 5,
  evidence_user_file_max_chars: 20_000,
  evidence_user_files_total_max_chars: 60_000,
  evidence_command_timeout_seconds: 6,
  evidence_verify_command_count: 4,
  evidence_verify_tail_lines: 30,
  evidence_manifest_max_paths: 500,
}

const ALLOWED_PROFILE_KEYS: readonly (keyof AdvisorPolicyOverrides)[] = [
  'first_consult_gap',
  'reconsult_gap',
  'max_per_turn',
  'review_nudge',
  'discussion_gate',
  'discussion_min_chars',
  'stuck_detection',
  'mid_run_checkpoints',
  'goal_complete_gate',
]

const modelSchema = z.object({
  provider: z.string(),
  model: z.string(),
  reasoningEffort: z.string(),
})

const profileSchema = z.object({
  first_consult_gap: z.number(),
  reconsult_gap: z.number(),
  max_per_turn: z.number(),
  review_nudge: z.boolean(),
  discussion_gate: z.union(['off', 'brainstorm', 'always'] as const),
  discussion_min_chars: z.number(),
  stuck_detection: z.boolean(),
  mid_run_checkpoints: z.boolean(),
  goal_complete_gate: z.boolean(),
})

/** Schemastery schema for advisor Config. */
export const ConfigSchema: z<AdvisorConfigInput, Config> = z.object({
  preset: z.string().default('').volatile(),
  models: z.dict(modelSchema).default({}).volatile(),
  review_policy: z.union(['legacy', 'evidence'] as const).default('legacy').volatile(),
  max_uses: z.number().step(1).min(0).max(200).default(0).volatile(),
  max_per_turn: z.number().step(1).min(1).max(20).default(2).volatile(),
  first_consult_gap: z.number().step(1).min(1).default(2).volatile(),
  reconsult_gap: z.number().step(1).min(3).default(12).volatile(),
  ledger: z.boolean().default(true).volatile(),
  checkpoint_files: z.number().step(1).min(2).default(5).volatile(),
  commit_gate: z.boolean().default(true).volatile(),
  refill_steps: z.number().step(1).min(0).default(25).volatile(),
  turn_refill_steps: z.number().step(1).min(0).default(0).volatile(),
  executor_profiles: z.dict(profileSchema).default({}).volatile(),
  max_tokens: z.number().step(1).min(256).max(64_000).default(4096).volatile(),
  timeout_seconds: z.number().step(1).min(10).max(1800).default(180).volatile(),
  review_nudge: z.boolean().default(true).volatile(),
  discussion_gate: z.union(['off', 'brainstorm', 'always'] as const).default('brainstorm').volatile(),
  discussion_min_chars: z.number().step(1).min(100).default(800).volatile(),
  stuck_detection: z.boolean().default(true).volatile(),
  evidence_pack: z.boolean().default(true).volatile(),
  output_template: z.boolean().default(false).volatile(),
  done_gate_done_when: z.boolean().default(false).volatile(),
  done_gate_max_blocks_per_turn: z.number().step(1).min(1).max(20).default(3).volatile(),
  mid_run_checkpoints: z.boolean().default(true).volatile(),
  goal_complete_gate: z.boolean().default(true).volatile(),
  consult_failure_threshold: z.number().step(1).min(1).max(10).default(2).volatile(),
  consult_model_lock_seconds: z.number().step(1).min(1).max(86_400).default(1800).volatile(),
  consult_transcript_max_chars: z.number().step(1).min(1000).max(5_000_000).default(480_000).volatile(),
  consult_tool_result_max_chars: z.number().step(1).min(100).max(1_000_000).default(4000).volatile(),
  consult_tool_result_head_chars: z.number().step(1).min(0).default(2000).volatile(),
  consult_tool_result_tail_chars: z.number().step(1).min(0).default(1000).volatile(),
  consult_tool_args_max_chars: z.number().step(1).min(0).max(100_000).default(600).volatile(),
  consult_insufficient_context_min_chars: z.number().step(1).min(0).default(6000).volatile(),
  consult_insufficient_context_min_results: z.number().step(1).min(0).default(3).volatile(),
  evidence_total_max_chars: z.number().step(1).min(100).max(1_000_000).default(40_000).volatile(),
  evidence_git_status_max_chars: z.number().step(1).min(0).max(1_000_000).default(3000).volatile(),
  evidence_diff_file_max_chars: z.number().step(1).min(0).max(1_000_000).default(8000).volatile(),
  evidence_diff_file_count: z.number().step(1).min(0).max(500).default(12).volatile(),
  evidence_user_file_count: z.number().step(1).min(0).max(50).default(5).volatile(),
  evidence_user_file_max_chars: z.number().step(1).min(0).max(1_000_000).default(20_000).volatile(),
  evidence_user_files_total_max_chars: z.number().step(1).min(0).max(2_000_000).default(60_000).volatile(),
  evidence_command_timeout_seconds: z.number().step(1).min(1).max(120).default(6).volatile(),
  evidence_verify_command_count: z.number().step(1).min(0).max(20).default(4).volatile(),
  evidence_verify_tail_lines: z.number().step(1).min(0).max(1000).default(30).volatile(),
  evidence_manifest_max_paths: z.number().step(1).min(1).max(10_000).default(500).volatile(),
})
function requireRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AdvisorError(`advisor: ${name} must be an integer in ${min}..${max}`, 'invalid_args')
  }
  return value
}

/**
 * Validate and materialize one configuration value at load time.
 * @param config - raw plugin configuration.
 * @returns the fully resolved configuration.
 */
export function resolveAdvisorConfig(config: AdvisorConfigInput = {}): ResolvedAdvisorConfig {
  const d = ADVISOR_CONFIG_DEFAULTS
  const preset = config.preset ?? d.preset
  const rawModels = config.models ?? {}
  const models: Record<string, Readonly<AdvisorModelConfig>> = {}
  for (const [name, entry] of Object.entries(rawModels)) {
    models[name] = validateModelEntry(name, entry)
  }
  if (preset.length > 0 && models[preset] === undefined) {
    throw new AdvisorError(
      `advisor: preset "${preset}" is not declared in models; add models["${preset}"] or clear preset`,
      'invalid_args',
    )
  }
  const reviewPolicy = validateReviewPolicy(config.review_policy ?? d.review_policy)
  const ledger = config.ledger ?? d.ledger
  if (reviewPolicy === 'evidence' && !ledger) {
    throw new AdvisorError(
      'advisor: review_policy="evidence" requires ledger=true; review_policy and ledger conflict',
      'invalid_args',
    )
  }
  const outputTemplate = config.output_template ?? d.output_template
  const doneGateDoneWhen = config.done_gate_done_when ?? d.done_gate_done_when
  if (doneGateDoneWhen && !outputTemplate) {
    throw new AdvisorError(
      'advisor: done_gate_done_when=true requires output_template=true; done_gate_done_when and output_template conflict',
      'invalid_args',
    )
  }
  const discussionGate = validateDiscussionGate(config.discussion_gate ?? d.discussion_gate)
  const rawProfiles = config.executor_profiles ?? {}
  const executorProfiles: Record<string, Readonly<AdvisorPolicyOverrides>> = {}
  for (const [pattern, profile] of Object.entries(rawProfiles)) {
    executorProfiles[pattern] = validatePolicyProfile(pattern, profile)
  }
  const transcriptMax = requireRange('consult_transcript_max_chars', config.consult_transcript_max_chars ?? d.consult_transcript_max_chars, 1000, 5_000_000)
  const toolResultMax = requireRange('consult_tool_result_max_chars', config.consult_tool_result_max_chars ?? d.consult_tool_result_max_chars, 100, 1_000_000)
  const toolResultHead = requireRange('consult_tool_result_head_chars', config.consult_tool_result_head_chars ?? d.consult_tool_result_head_chars, 0, toolResultMax)
  const toolResultTail = requireRange('consult_tool_result_tail_chars', config.consult_tool_result_tail_chars ?? d.consult_tool_result_tail_chars, 0, toolResultMax)
  if (toolResultHead + toolResultTail > toolResultMax) {
    throw new AdvisorError(
      'advisor: consult_tool_result_head_chars + consult_tool_result_tail_chars must not exceed consult_tool_result_max_chars',
      'invalid_args',
    )
  }
  return {
    preset,
    models,
    review_policy: reviewPolicy,
    max_uses: requireRange('max_uses', config.max_uses ?? d.max_uses, 0, 200),
    max_per_turn: requireRange('max_per_turn', config.max_per_turn ?? d.max_per_turn, 1, 20),
    first_consult_gap: requireRange('first_consult_gap', config.first_consult_gap ?? d.first_consult_gap, 1, Number.MAX_SAFE_INTEGER),
    reconsult_gap: requireRange('reconsult_gap', config.reconsult_gap ?? d.reconsult_gap, 3, Number.MAX_SAFE_INTEGER),
    ledger,
    checkpoint_files: requireRange('checkpoint_files', config.checkpoint_files ?? d.checkpoint_files, 2, Number.MAX_SAFE_INTEGER),
    commit_gate: config.commit_gate ?? d.commit_gate,
    refill_steps: requireRange('refill_steps', config.refill_steps ?? d.refill_steps, 0, Number.MAX_SAFE_INTEGER),
    turn_refill_steps: requireRange('turn_refill_steps', config.turn_refill_steps ?? d.turn_refill_steps, 0, Number.MAX_SAFE_INTEGER),
    executor_profiles: executorProfiles,
    max_tokens: requireRange('max_tokens', config.max_tokens ?? d.max_tokens, 256, 64_000),
    timeout_seconds: requireRange('timeout_seconds', config.timeout_seconds ?? d.timeout_seconds, 10, 1800),
    review_nudge: config.review_nudge ?? d.review_nudge,
    discussion_gate: discussionGate,
    discussion_min_chars: requireRange('discussion_min_chars', config.discussion_min_chars ?? d.discussion_min_chars, 100, Number.MAX_SAFE_INTEGER),
    stuck_detection: config.stuck_detection ?? d.stuck_detection,
    evidence_pack: config.evidence_pack ?? d.evidence_pack,
    output_template: outputTemplate,
    done_gate_done_when: doneGateDoneWhen,
    done_gate_max_blocks_per_turn: requireRange('done_gate_max_blocks_per_turn', config.done_gate_max_blocks_per_turn ?? d.done_gate_max_blocks_per_turn, 1, 20),
    mid_run_checkpoints: config.mid_run_checkpoints ?? d.mid_run_checkpoints,
    goal_complete_gate: config.goal_complete_gate ?? d.goal_complete_gate,
    consult_failure_threshold: requireRange('consult_failure_threshold', config.consult_failure_threshold ?? d.consult_failure_threshold, 1, 10),
    consult_model_lock_seconds: requireRange('consult_model_lock_seconds', config.consult_model_lock_seconds ?? d.consult_model_lock_seconds, 1, 86_400),
    consult_transcript_max_chars: transcriptMax,
    consult_tool_result_max_chars: toolResultMax,
    consult_tool_result_head_chars: toolResultHead,
    consult_tool_result_tail_chars: toolResultTail,
    consult_tool_args_max_chars: requireRange('consult_tool_args_max_chars', config.consult_tool_args_max_chars ?? d.consult_tool_args_max_chars, 0, 100_000),
    consult_insufficient_context_min_chars: requireRange('consult_insufficient_context_min_chars', config.consult_insufficient_context_min_chars ?? d.consult_insufficient_context_min_chars, 0, Number.MAX_SAFE_INTEGER),
    consult_insufficient_context_min_results: requireRange('consult_insufficient_context_min_results', config.consult_insufficient_context_min_results ?? d.consult_insufficient_context_min_results, 0, Number.MAX_SAFE_INTEGER),
    evidence_total_max_chars: requireRange('evidence_total_max_chars', config.evidence_total_max_chars ?? d.evidence_total_max_chars, 100, 1_000_000),
    evidence_git_status_max_chars: requireRange('evidence_git_status_max_chars', config.evidence_git_status_max_chars ?? d.evidence_git_status_max_chars, 0, 1_000_000),
    evidence_diff_file_max_chars: requireRange('evidence_diff_file_max_chars', config.evidence_diff_file_max_chars ?? d.evidence_diff_file_max_chars, 0, 1_000_000),
    evidence_diff_file_count: requireRange('evidence_diff_file_count', config.evidence_diff_file_count ?? d.evidence_diff_file_count, 0, 500),
    evidence_user_file_count: requireRange('evidence_user_file_count', config.evidence_user_file_count ?? d.evidence_user_file_count, 0, 50),
    evidence_user_file_max_chars: requireRange('evidence_user_file_max_chars', config.evidence_user_file_max_chars ?? d.evidence_user_file_max_chars, 0, 1_000_000),
    evidence_user_files_total_max_chars: requireRange('evidence_user_files_total_max_chars', config.evidence_user_files_total_max_chars ?? d.evidence_user_files_total_max_chars, 0, 2_000_000),
    evidence_command_timeout_seconds: requireRange('evidence_command_timeout_seconds', config.evidence_command_timeout_seconds ?? d.evidence_command_timeout_seconds, 1, 120),
    evidence_verify_command_count: requireRange('evidence_verify_command_count', config.evidence_verify_command_count ?? d.evidence_verify_command_count, 0, 20),
    evidence_verify_tail_lines: requireRange('evidence_verify_tail_lines', config.evidence_verify_tail_lines ?? d.evidence_verify_tail_lines, 0, 1000),
    evidence_manifest_max_paths: requireRange('evidence_manifest_max_paths', config.evidence_manifest_max_paths ?? d.evidence_manifest_max_paths, 1, 10_000),
  }
}

function requireRecord(name: string, value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AdvisorError(`advisor: ${name} must be an object`, 'invalid_args')
  }
  return value as Record<string, unknown>
}

function validateModelEntry(name: string, value: unknown): AdvisorModelConfig {
  const record = requireRecord(`models["${name}"]`, value)
  if (typeof record['provider'] !== 'string' || record['provider'].length === 0) {
    throw new AdvisorError(`advisor: models["${name}"].provider must be a non-empty string`, 'invalid_args')
  }
  if (typeof record['model'] !== 'string' || record['model'].length === 0) {
    throw new AdvisorError(`advisor: models["${name}"].model must be a non-empty string`, 'invalid_args')
  }
  const effort = record['reasoningEffort']
  if (effort !== undefined && (typeof effort !== 'string' || effort.length === 0)) {
    throw new AdvisorError(`advisor: models["${name}"].reasoningEffort must be a non-empty string`, 'invalid_args')
  }
  return {
    provider: record['provider'],
    model: record['model'],
    ...effort === undefined ? {} : { reasoningEffort: effort },
  }
}

function validateReviewPolicy(value: unknown): AdvisorReviewPolicy {
  if (value !== 'legacy' && value !== 'evidence') {
    throw new AdvisorError('advisor: review_policy must be "legacy" or "evidence"', 'invalid_args')
  }
  return value
}

function validateDiscussionGate(value: unknown): 'off' | 'brainstorm' | 'always' {
  if (value !== 'off' && value !== 'brainstorm' && value !== 'always') {
    throw new AdvisorError('advisor: discussion_gate must be "off", "brainstorm", or "always"', 'invalid_args')
  }
  return value
}

function validatePolicyProfile(pattern: string, value: unknown): AdvisorPolicyOverrides {
  const profile = requireRecord(`executor_profiles["${pattern}"]`, value)
  for (const key of Object.keys(profile)) {
    if (!ALLOWED_PROFILE_KEYS.includes(key as keyof AdvisorPolicyOverrides)) {
      throw new AdvisorError(
        `advisor: executor_profiles["${pattern}"] contains unsupported key "${key}"`,
        'invalid_args',
      )
    }
  }
  const resolved: AdvisorPolicyOverrides = {}
  const numberField = (key: 'first_consult_gap' | 'reconsult_gap' | 'max_per_turn' | 'discussion_min_chars', min: number, max: number): void => {
    const raw = profile[key]
    if (raw === undefined) return
    resolved[key] = requireRange(`executor_profiles["${pattern}"].${key}`, raw as number, min, max)
  }
  numberField('first_consult_gap', 1, Number.MAX_SAFE_INTEGER)
  numberField('reconsult_gap', 3, Number.MAX_SAFE_INTEGER)
  numberField('max_per_turn', 1, 20)
  numberField('discussion_min_chars', 100, Number.MAX_SAFE_INTEGER)
  const booleanField = (key: 'review_nudge' | 'stuck_detection' | 'mid_run_checkpoints' | 'goal_complete_gate'): void => {
    const raw = profile[key]
    if (raw === undefined) return
    if (typeof raw !== 'boolean') throw new AdvisorError(`advisor: executor_profiles["${pattern}"].${key} must be a boolean`, 'invalid_args')
    resolved[key] = raw
  }
  booleanField('review_nudge')
  booleanField('stuck_detection')
  booleanField('mid_run_checkpoints')
  booleanField('goal_complete_gate')
  if (profile['discussion_gate'] !== undefined) {
    resolved.discussion_gate = validateDiscussionGate(profile['discussion_gate'])
  }
  return resolved
}

/**
 * Validate the persisted config-key surface before defaults hide typos.
 * @param config - raw config object.
 */
export function assertKnownConfigKeys(config: object): void {
  const allowed = new Set([...Object.keys(ADVISOR_CONFIG_DEFAULTS), 'models', 'executor_profiles'])
  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) {
      throw new AdvisorError(`advisor: unknown config key "${key}"`, 'invalid_args')
    }
  }
}


/**
 * Read one resolved volatile configuration into the plain resolution input.
 * @param config - live volatile configuration.
 * @returns plain input accepted by {@link resolveAdvisorConfig}.
 */
export function readAdvisorInput(config: Config): AdvisorConfigInput {
  return {
    preset: config.preset.get(),
    models: config.models.get(),
    review_policy: config.review_policy.get(),
    max_uses: config.max_uses.get(),
    max_per_turn: config.max_per_turn.get(),
    first_consult_gap: config.first_consult_gap.get(),
    reconsult_gap: config.reconsult_gap.get(),
    ledger: config.ledger.get(),
    checkpoint_files: config.checkpoint_files.get(),
    commit_gate: config.commit_gate.get(),
    refill_steps: config.refill_steps.get(),
    turn_refill_steps: config.turn_refill_steps.get(),
    executor_profiles: config.executor_profiles.get(),
    max_tokens: config.max_tokens.get(),
    timeout_seconds: config.timeout_seconds.get(),
    review_nudge: config.review_nudge.get(),
    discussion_gate: config.discussion_gate.get(),
    discussion_min_chars: config.discussion_min_chars.get(),
    stuck_detection: config.stuck_detection.get(),
    evidence_pack: config.evidence_pack.get(),
    output_template: config.output_template.get(),
    done_gate_done_when: config.done_gate_done_when.get(),
    done_gate_max_blocks_per_turn: config.done_gate_max_blocks_per_turn.get(),
    mid_run_checkpoints: config.mid_run_checkpoints.get(),
    goal_complete_gate: config.goal_complete_gate.get(),
    consult_failure_threshold: config.consult_failure_threshold.get(),
    consult_model_lock_seconds: config.consult_model_lock_seconds.get(),
    consult_transcript_max_chars: config.consult_transcript_max_chars.get(),
    consult_tool_result_max_chars: config.consult_tool_result_max_chars.get(),
    consult_tool_result_head_chars: config.consult_tool_result_head_chars.get(),
    consult_tool_result_tail_chars: config.consult_tool_result_tail_chars.get(),
    consult_tool_args_max_chars: config.consult_tool_args_max_chars.get(),
    consult_insufficient_context_min_chars: config.consult_insufficient_context_min_chars.get(),
    consult_insufficient_context_min_results: config.consult_insufficient_context_min_results.get(),
    evidence_total_max_chars: config.evidence_total_max_chars.get(),
    evidence_git_status_max_chars: config.evidence_git_status_max_chars.get(),
    evidence_diff_file_max_chars: config.evidence_diff_file_max_chars.get(),
    evidence_diff_file_count: config.evidence_diff_file_count.get(),
    evidence_user_file_count: config.evidence_user_file_count.get(),
    evidence_user_file_max_chars: config.evidence_user_file_max_chars.get(),
    evidence_user_files_total_max_chars: config.evidence_user_files_total_max_chars.get(),
    evidence_command_timeout_seconds: config.evidence_command_timeout_seconds.get(),
    evidence_verify_command_count: config.evidence_verify_command_count.get(),
    evidence_verify_tail_lines: config.evidence_verify_tail_lines.get(),
    evidence_manifest_max_paths: config.evidence_manifest_max_paths.get(),
  }
}

/** Discussion gate mode accepted by config. */
export type AdvisorDiscussionGate = 'off' | 'brainstorm' | 'always'

/** Mode type accepted by session/mode APIs. */
export type AdvisorModeValue = AdvisorMode
