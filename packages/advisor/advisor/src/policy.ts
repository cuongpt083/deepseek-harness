/**
 * Pure advisor policy: pacing, admission, action classification, review
 * evaluation, checkpoint parsing/matching, and repeated-failure signatures.
 * @module @deepseek-ai/dsh-advisor/policy
 */

import { findingId } from './ledger.ts'
import type { AdvisorCheckpointSpec, AdvisorLedger, AdvisorManifest, AdvisorMode, AdvisorVerdict } from './types.ts'
import type { AdvisorPolicyOverrides, ResolvedAdvisorConfig } from './config.ts'

/** Fixed marker at the start of every model-visible advisor nudge. */
export const ADVISOR_NUDGE_MARKER = '[advisor-nudge]'

/** Read-only survey tools that never count as working steps. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'read_file',
  'list_dir',
  'list_files',
  'list_directory',
  'ls',
  'glob',
  'find',
  'find_files',
  'grep',
  'search',
  'search_files',
  'web_search',
  'web_fetch',
  'session_list',
  'list_sessions',
  'session_read',
  'read_session',
  'session_search',
  'search_sessions',
  'list_exec_sessions',
  'session_query',
])

/** Tools that do not bear evidence about the executor's work. */
export const NON_EVIDENCE_TOOLS: ReadonlySet<string> = new Set([
  'advisor',
  'ask_user_question',
  'message',
  'memory_search',
  'update_goal',
  'create_goal',
  'get_goal',
  'room_state',
  'room_delegate',
  'list_agents',
  'agents_list',
  'workflow_run',
  'mark_context_wasted',
])

/** Effective policy after global fields and first matching model profile. */
export interface EffectivePolicy {
  readonly review_policy: ResolvedAdvisorConfig['review_policy']
  readonly max_uses: number
  readonly max_per_turn: number
  readonly first_consult_gap: number
  readonly reconsult_gap: number
  readonly checkpoint_files: number
  readonly refill_steps: number
  readonly turn_refill_steps: number
  readonly review_nudge: boolean
  readonly discussion_gate: ResolvedAdvisorConfig['discussion_gate']
  readonly discussion_min_chars: number
  readonly stuck_detection: boolean
  readonly mid_run_checkpoints: boolean
  readonly goal_complete_gate: boolean
}

/** Pure state slice needed by admission decisions. */
export interface AdmissionState {
  readonly used: number
  readonly turnUsed: number
  readonly workSteps: number
  readonly cumulativeSteps: number
  readonly consultedInRun: boolean
  readonly pendingGate: 'done' | 'commit' | 'goal' | null
  readonly concluded: readonly string[]
}

/** Input to the pure admission function. */
export interface AdmissionInput {
  readonly policy: EffectivePolicy
  readonly state: AdmissionState
  readonly scopeDigest?: string
  readonly inFlight?: boolean
  readonly inFlightCount?: number
  readonly exempt?: boolean
}

/** Result of one admission decision. */
export type AdmissionDecision =
  | { allowed: true }
  | { allowed: false; code: 'max_uses_exceeded' | 'not_needed' | 'in_flight' | 'budget_exhausted' | 'turn_limit' }

/** Action risk classes assigned by the commitment gate. */
export type AdvisorActionClass =
  | 'destructive'
  | 'publication'
  | 'unsupported_commit_form'
  | 'local_commit'
  | 'other'

/** Review evaluation input for the five approval conditions. */
export interface ReviewEvaluationInput {
  readonly verdict: AdvisorVerdict | null
  readonly openFindingCount: number
  readonly manifestBefore: AdvisorManifest
  readonly manifestAfter: AdvisorManifest
  readonly uncoveredFiles?: readonly string[]
}

/** Review evaluation result with verbatim rejection reasons. */
export interface ReviewEvaluation {
  readonly approved: boolean
  readonly reasons: string[]
}

/** Exact verbatim reasons a review can be rejected. */
export const REVIEW_REJECTION_REASONS = {
  verdict: 'no explicit proceed verdict',
  openFindings: 'open findings',
  manifestUnknown: 'manifest unknown',
  projectOrHeadChanged: 'project or HEAD changed during the review',
  filesChanged: 'files changed during the review',
  filesNotReviewed: 'changed files not fully reviewed',
  restart: 'restart: a new review is required',
} as const

/** Convert one glob with `*` and `?` wildcards into an anchored RegExp. */
function globToRegExp(glob: string): RegExp {
  const escaped = glob.replaceAll(/[|\\{}()[\]^$+?.]/gu, String.raw`\$&`)
  const pattern = escaped.replaceAll('**', '[\\s\\S]*').replaceAll('*', '[^/]*').replaceAll('?', '[^/]')
  return new RegExp(`^${pattern}$`, 'u')
}

/**
 * Stable target key binding a recorded user approval to one manifest and action class.
 * @param actionClass - action risk class.
 * @param manifest - exact manifest or unknown.
 * @param candidate - commit candidate map when checking local commits.
 * @returns deterministic target key used by driver and tests.
 */
export function userApprovalTargetKey(
  actionClass: AdvisorActionClass,
  manifest: AdvisorManifest,
  candidate: Record<string, string> | 'unknown' | null = null,
): string {
  return JSON.stringify({ actionClass, manifest, candidate })
}

/**
 * Whether an executor model id matches a profile glob.
 * @param pattern - glob pattern with `*` and `?` wildcards.
 * @param model - executor model id.
 * @returns true when the whole model matches.
 */
export function modelMatchesGlob(pattern: string, model: string): boolean {
  return globToRegExp(pattern).test(model)
}

/**
 * Resolve effective policy from global config and the first matching profile.
 * @param config - resolved advisor config.
 * @param model - executor model id, if known.
 * @param checkpoint - optional parsed `after_steps` checkpoint.
 * @returns effective policy fields.
 */
export function resolvePolicy(
  config: ResolvedAdvisorConfig,
  model: string | undefined,
  checkpoint?: AdvisorCheckpointSpec | null,
): EffectivePolicy {
  let override: Readonly<AdvisorPolicyOverrides> | undefined
  if (model !== undefined) {
    for (const [pattern, profile] of Object.entries(config.executor_profiles)) {
      if (modelMatchesGlob(pattern, model)) {
        override = profile
        break
      }
    }
  }
  const reconsultGap = checkpoint?.kind === 'after_steps' ? checkpoint.arg : (override?.reconsult_gap ?? config.reconsult_gap)
  return {
    review_policy: config.review_policy,
    max_uses: config.max_uses,
    max_per_turn: override?.max_per_turn ?? config.max_per_turn,
    first_consult_gap: override?.first_consult_gap ?? config.first_consult_gap,
    reconsult_gap: reconsultGap,
    checkpoint_files: config.checkpoint_files,
    refill_steps: config.refill_steps,
    turn_refill_steps: config.turn_refill_steps,
    review_nudge: override?.review_nudge ?? config.review_nudge,
    discussion_gate: override?.discussion_gate ?? config.discussion_gate,
    discussion_min_chars: override?.discussion_min_chars ?? config.discussion_min_chars,
    stuck_detection: override?.stuck_detection ?? config.stuck_detection,
    mid_run_checkpoints: override?.mid_run_checkpoints ?? config.mid_run_checkpoints,
    goal_complete_gate: override?.goal_complete_gate ?? config.goal_complete_gate,
  }
}

/**
 * Effective total consult ceiling including legacy step refill.
 * @param policy - effective policy.
 * @param cumulativeSteps - cumulative working steps in the session.
 * @returns ceiling, or 0 when unlimited.
 */
export function effectiveMaxUses(policy: EffectivePolicy, cumulativeSteps: number): number {
  if (policy.max_uses <= 0) return 0
  const refill = policy.review_policy === 'legacy' && policy.refill_steps > 0
    ? Math.floor(cumulativeSteps / policy.refill_steps)
    : 0
  return policy.max_uses + refill
}

/**
 * Whether one tool call counts as a working step.
 * @param toolName - called tool name.
 * @returns true for tools outside read-only and non-evidence sets.
 */
export function isWorkingStep(toolName: string): boolean {
  return !READ_ONLY_TOOLS.has(toolName) && !NON_EVIDENCE_TOOLS.has(toolName)
}

/**
 * Whether one tool name belongs to the read-only survey set.
 * @param toolName - called tool name.
 * @returns true for read/search/session-list tools.
 */
export function isReadOnlyTool(toolName: string): boolean {
  return READ_ONLY_TOOLS.has(toolName)
}

/**
 * Whether one tool result bears evidence about executor work.
 * @param toolName - called tool name.
 * @returns false for advisor/message/goal/context helpers.
 */
export function isEvidenceTool(toolName: string): boolean {
  return !NON_EVIDENCE_TOOLS.has(toolName)
}

/**
 * Pure admission decision shared by the tool and driver.
 * @param input - policy, state, optional scope and in-flight facts.
 * @returns allowed or a refusal code.
 */
export function admit(input: AdmissionInput): AdmissionDecision {
  const { policy, state } = input
  if (policy.review_policy === 'legacy') {
    const limit = effectiveMaxUses(policy, state.cumulativeSteps)
    if (limit > 0 && state.used >= limit) return { allowed: false, code: 'max_uses_exceeded' }
    if (policy.max_uses > 0 && !input.exempt && state.pendingGate === null) {
      const refill = policy.turn_refill_steps > 0
        ? Math.floor(state.workSteps / policy.turn_refill_steps)
        : 0
      const turnLimit = policy.max_per_turn + refill
      if (state.turnUsed >= turnLimit) return { allowed: false, code: 'turn_limit' }
    }
    return { allowed: true }
  }
  if (input.inFlight === true) return { allowed: false, code: 'in_flight' }
  if (input.scopeDigest !== undefined && state.concluded.includes(input.scopeDigest) && state.pendingGate === null) {
    return { allowed: false, code: 'not_needed' }
  }
  if (policy.max_uses > 0 && state.used + (input.inFlightCount ?? 0) >= policy.max_uses) {
    return { allowed: false, code: 'budget_exhausted' }
  }
  return { allowed: true }
}

/** Input for the pure pacing nudge table. */
export interface NudgeInput {
  readonly policy: EffectivePolicy
  readonly consultedInRun: boolean
  readonly workSteps: number
  readonly codingResultDone?: boolean
}

/**
 * Decide which pacing nudge applies, if any.
 * @param input - policy and observed run state.
 * @returns nudge kind or null.
 */
export function decideNudge(input: NudgeInput): 'coding_result' | 'first' | 'reconsult' | null {
  if (input.codingResultDone === true && !input.consultedInRun) return 'coding_result'
  if (!input.consultedInRun) {
    return input.workSteps >= input.policy.first_consult_gap ? 'first' : null
  }
  return input.workSteps >= input.policy.reconsult_gap ? 'reconsult' : null
}

/** Input for the discussion-before-answer gate. */
export interface DiscussionInput {
  readonly policy: EffectivePolicy
  readonly mode: AdvisorMode
  readonly consultedInRun: boolean
  readonly workSteps: number
  readonly draftChars: number
}

/**
 * Decide whether to ask for a consult before a discussion answer settles.
 * @param input - policy, mode, run state, and draft length.
 * @returns `discussion` or null.
 */
export function decideDiscussion(input: DiscussionInput): 'discussion' | null {
  if (input.policy.discussion_gate === 'off') return null
  if (input.policy.discussion_gate === 'brainstorm' && input.mode !== 'brainstorm') return null
  if (input.consultedInRun) return null
  if (input.workSteps >= input.policy.first_consult_gap) return null
  if (input.draftChars < input.policy.discussion_min_chars) return null
  return 'discussion'
}

/**
 * Render the fixed-marker text for one nudge kind.
 * @param kind - nudge category.
 * @param context - optional step and gap counts.
 * @returns nudge text beginning with the fixed marker.
 */
export function renderNudgeText(
  kind: 'coding_result' | 'first' | 'reconsult' | 'discussion' | 'unreviewed_change',
  context: { workSteps?: number; reconsultGap?: number; firstGap?: number } = {},
): string {
  switch (kind) {
    case 'coding_result':
      return `${ADVISOR_NUDGE_MARKER} Coding work looks finished but no advisor consult has run in this request. Call the advisor tool with a concise focus before reporting the result.`
    case 'first':
      return `${ADVISOR_NUDGE_MARKER} ${context.workSteps ?? context.firstGap ?? 0} working steps ran without a consult. Call the advisor tool with a concise focus before continuing.`
    case 'reconsult':
      return `${ADVISOR_NUDGE_MARKER} ${context.workSteps ?? 0} working steps since the last consult (gap ${context.reconsultGap ?? 0}). Call the advisor tool again with the current focus.`
    case 'discussion':
      return `${ADVISOR_NUDGE_MARKER} Before treating this discussion answer as settled, consult the advisor in brainstorm mode with the concrete question and constraints.`
    case 'unreviewed_change':
      return `${ADVISOR_NUDGE_MARKER} Files were changed without an advisor review. This is only a hint: the commit and goal gates will require an approved review before committing or marking a goal complete.`
  }
}

/** Tokenize one shell segment, honoring quotes and backslashes. */
function tokenizeShell(segment: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  for (const char of segment) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote !== null) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/u.test(char)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

/** Split compound shell input into segments without splitting inside quotes. */
function splitShellSegments(input: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  let depth = 0
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index] as string
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      current += char
      escaped = true
      continue
    }
    if (quote !== null) {
      current += char
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === '(') depth += 1
    if (char === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && (char === ';' || char === '\n')) {
      if (current.trim().length > 0) segments.push(current)
      current = ''
      continue
    }
    if (depth === 0 && ((char === '&' && input[index + 1] === '&') || (char === '|' && input[index + 1] === '|') || char === '|')) {
      if (current.trim().length > 0) segments.push(current)
      current = ''
      if (input[index + 1] === char) index += 1
      continue
    }
    current += char
  }
  if (current.trim().length > 0) segments.push(current)
  return segments
}

const ACTION_RANK: Record<AdvisorActionClass, number> = {
  other: 0,
  local_commit: 1,
  publication: 2,
  unsupported_commit_form: 3,
  destructive: 4,
}

/** Return the higher-risk action class. */
function maxAction(left: AdvisorActionClass, right: AdvisorActionClass): AdvisorActionClass {
  return ACTION_RANK[left] >= ACTION_RANK[right] ? left : right
}

/** Strip outer parentheses and surrounding whitespace from one segment. */
function stripWrappingParens(segment: string): string {
  let text = segment.trim()
  while (text.startsWith('(') && text.endsWith(')')) text = text.slice(1, -1).trim()
  return text
}

/** Classify one parsed token vector, unwrapping sudo/env/sh -c wrappers. */
function classifyTokens(tokens: string[], hadEnvPrefix: boolean): AdvisorActionClass {
  let list = [...tokens]
  let envPrefix = hadEnvPrefix
  while (list.length > 0) {
    const first = list[0] as string
    if (first === 'sudo' || first === 'doas') {
      let index = 1
      while (index < list.length && (list[index] as string).startsWith('-')) {
        const flag = list[index] as string
        index += 1
        if ((flag === '-u' || flag === '-g' || flag === '-C' || flag === '-p') && index < list.length) index += 1
      }
      list = list.slice(index)
      continue
    }
    if (first === 'env') {
      let index = 1
      while (index < list.length) {
        const token = list[index] as string
        if (token.startsWith('-')) {
          index += 1
          continue
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) {
          envPrefix = true
          index += 1
          continue
        }
        break
      }
      list = list.slice(index)
      continue
    }
    if (first === 'bash' || first === 'sh' || first === 'zsh' || first === 'dash' || first === '/bin/bash' || first === '/bin/sh') {
      const cIndex = list.indexOf('-c')
      if (cIndex >= 0 && cIndex + 1 < list.length) {
        const inner = list.slice(cIndex + 1).join(' ')
        return classifyShell(inner, envPrefix)
      }
    }
    break
  }
  if (list.length === 0) return 'other'
  const command = list[0] as string
  const base = command.split('/').at(-1) ?? command
  if (base === 'rm') {
    let recursive = false
    let force = false
    for (const token of list.slice(1)) {
      if (token === '--recursive') recursive = true
      else if (token === '--force') force = true
      else if (token.startsWith('-') && !token.startsWith('--')) {
        if (token.includes('r') || token.includes('R')) recursive = true
        if (token.includes('f')) force = true
      }
    }
    return recursive && force ? 'destructive' : 'other'
  }
  if (base === 'git') {
    let index = 1
    const gitGlobalOptions: string[] = []
    while (index < list.length && (list[index] as string).startsWith('-')) {
      const option = list[index] as string
      gitGlobalOptions.push(option)
      index += 1
      if (option === '-C' || option === '-c' || option === '--git-dir' || option === '--work-tree') index += 1
    }
    const subcommand = list[index]
    const args = list.slice(index + 1)
    if (subcommand === 'push') return 'publication'
    if (subcommand === 'reset' && args.includes('--hard')) return 'destructive'
    if (subcommand === 'clean' && args.some(arg => arg.startsWith('-') && !arg.startsWith('--') && arg.includes('f'))) return 'destructive'
    if (subcommand === 'commit') {
      if (envPrefix || gitGlobalOptions.length > 0) return 'unsupported_commit_form'
      let valid = true
      let hasMessage = false
      for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
        const arg = args[argIndex] as string
        if (arg === '-m' || arg === '--message') {
          hasMessage = true
          argIndex += 1
          if (argIndex >= args.length) valid = false
          continue
        }
        if (arg.startsWith('--message=')) {
          hasMessage = true
          continue
        }
        valid = false
      }
      return valid && hasMessage ? 'local_commit' : 'unsupported_commit_form'
    }
    return 'other'
  }
  return 'other'
}

/** Classify one shell command string recursively across compound segments. */
function classifyShell(input: string, envPrefix = false): AdvisorActionClass {
  let result: AdvisorActionClass = 'other'
  for (const rawSegment of splitShellSegments(input)) {
    const segment = stripWrappingParens(rawSegment)
    if (segment.length === 0) continue
    for (const substitution of segment.matchAll(/\$\(([^()]*)\)|`([^`]*)`/gu)) {
      const inner = substitution[1] ?? substitution[2] ?? ''
      result = maxAction(result, classifyShell(inner, false))
    }
    const tokens = tokenizeShell(segment)
    let hadEnv = envPrefix
    for (const token of tokens) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) {
        hadEnv = true
        continue
      }
      break
    }
    result = maxAction(result, classifyTokens(tokens, hadEnv))
  }
  if (result === 'other' && /\b(git\s+(?:commit|push|reset\s+--hard|clean\s+-[a-z]*f)|rm\s+-[a-z]*[rf][a-z]*)\b/iu.test(input)) {
    return 'unsupported_commit_form'
  }
  return result
}

/**
 * Classify one shell command into the five commitment-gate classes.
 * @param command - raw shell command string.
 * @returns the highest-risk action class.
 */
export function classifyCommand(command: string): AdvisorActionClass {
  return classifyShell(command, false)
}

/**
 * Classify one tool call into a commitment-gate action class.
 * @param toolName - called tool name.
 * @param args - parsed tool arguments.
 * @returns the action class.
 */
export function classifyAction(toolName: string, args: unknown): AdvisorActionClass {
  if (toolName === 'git_commit') return 'unsupported_commit_form'
  if (toolName === 'git_push' || toolName === 'push') return 'publication'
  const record = args !== null && typeof args === 'object' && !Array.isArray(args)
    ? args as Record<string, unknown>
    : undefined
  const command = record === undefined
    ? undefined
    : record['command'] ?? record['cmd'] ?? record['script']
  if (typeof command === 'string') return classifyCommand(command)
  return 'other'
}

/**
 * Extract the shell command from common shell tool arguments, if present.
 * @param toolName - called tool name.
 * @param args - parsed tool arguments.
 * @returns command string, or undefined for non-shell calls.
 */
export function commandOfTool(toolName: string, args: unknown): string | undefined {
  if (!['bash', 'pwsh', 'powershell', 'exec', 'exec_session', 'shell'].includes(toolName)) return undefined
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  for (const key of ['command', 'cmd', 'script']) {
    const value = record[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

/**
 * Evaluate the five evidence-review approval conditions.
 * @param input - verdict, open findings, manifests, and uncovered files.
 * @returns approved flag and all verbatim rejection reasons.
 */
export function evaluateReview(input: ReviewEvaluationInput): ReviewEvaluation {
  const reasons: string[] = []
  if (input.verdict !== 'proceed') reasons.push(REVIEW_REJECTION_REASONS.verdict)
  if (input.openFindingCount > 0) reasons.push(REVIEW_REJECTION_REASONS.openFindings)
  if (input.manifestBefore === 'unknown' || input.manifestBefore.paths === 'unknown'
    || input.manifestAfter === 'unknown' || input.manifestAfter.paths === 'unknown') {
    reasons.push(REVIEW_REJECTION_REASONS.manifestUnknown)
    return { approved: false, reasons }
  }
  const before = input.manifestBefore
  const after = input.manifestAfter
  if (before.root !== after.root || before.head !== after.head) {
    reasons.push(REVIEW_REJECTION_REASONS.projectOrHeadChanged)
  }
  if (!manifestPathsEqual(before.paths, after.paths)) {
    reasons.push(REVIEW_REJECTION_REASONS.filesChanged)
  }
  if ((input.uncoveredFiles ?? []).length > 0) reasons.push(REVIEW_REJECTION_REASONS.filesNotReviewed)
  return { approved: reasons.length === 0, reasons }
}

/**
 * Parse a next_checkpoint expression into a typed checkpoint, or null.
 * @param raw - raw checkpoint text, optionally wrapped in backticks.
 * @returns parsed checkpoint or null when invalid.
 */
export function parseCheckpoint(raw: string | undefined): AdvisorCheckpointSpec | null {
  if (raw === undefined) return null
  let text = raw.trim()
  while (text.startsWith('`') && text.endsWith('`') && text.length >= 2) text = text.slice(1, -1).trim()
  const separator = text.indexOf(':')
  if (separator < 0) return null
  const kind = text.slice(0, separator).trim().toLowerCase()
  const arg = text.slice(separator + 1).trim()
  if (arg.length === 0) return null
  switch (kind) {
    case 'before_write':
      return { kind: 'before_write', arg }
    case 'after_exec':
      try {
        new RegExp(arg, 'u')
      } catch (error: unknown) {
        void error
        return null
      }
      return { kind: 'after_exec', arg }
    case 'after_steps': {
      if (!/^\d+$/u.test(arg)) return null
      const n = Number(arg)
      if (!Number.isSafeInteger(n) || n < 2 || n > 200) return null
      return { kind: 'after_steps', arg: n }
    }
    default:
      return null
  }
}

/**
 * Match a `before_write` glob against a path and all of its suffixes.
 * @param pattern - glob pattern.
 * @param path - written path, relative or absolute.
 * @returns true when the path or any suffix matches.
 */
export function matchWriteGlob(pattern: string, path: string): boolean {
  const normalized = path.replaceAll('\\', '/').replace(/^\.\//u, '')
  const regex = globToRegExp(pattern.replaceAll('\\', '/'))
  const parts = normalized.split('/')
  for (let index = 0; index < parts.length; index += 1) {
    if (regex.test(parts.slice(index).join('/'))) return true
  }
  return regex.test(normalized)
}

/**
 * Match an `after_exec` checkpoint regex against a command string.
 * @param pattern - regex source.
 * @param command - executed command string.
 * @returns true when the regex finds a match.
 */
export function matchExecPattern(pattern: string, command: string): boolean {
  try {
    return new RegExp(pattern, 'u').test(command)
  } catch (error: unknown) {
    void error
    return false
  }
}

/**
 * Extract the most recent write path mentioned by tool arguments, for checkpoint tracking.
 * @param toolName - called tool name.
 * @param args - parsed tool arguments.
 * @returns write target path, or undefined when not a write tool.
 */
export function writePathOfTool(toolName: string, args: unknown): string | undefined {
  if (!['write_file', 'edit_file', 'apply_patch', 'file_write_staged', 'write', 'edit'].includes(toolName)) return undefined
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  for (const key of ['path', 'file_path', 'filePath', 'target']) {
    if (typeof record[key] === 'string' && record[key].length > 0) return record[key]
  }
  if (typeof record['input'] === 'string') {
    const match = /\*\*\* (?:Add|Update|Delete) File: (.+)/u.exec(record['input'])
    if (match?.[1] !== undefined) return match[1].trim()
  }
  if (Array.isArray(record['paths'])) {
    const first = record['paths'].find(item => typeof item === 'string')
    if (typeof first === 'string') return first
  }
  return undefined
}

/**
 * Compare two manifests for exact equality.
 * @param left - first manifest.
 * @param right - second manifest.
 * @returns true when both are known and structurally equal.
 */
export function manifestsEqual(left: AdvisorManifest, right: AdvisorManifest): boolean {
  if (left === 'unknown' || right === 'unknown') return left === right
  if (left.root !== right.root || left.head !== right.head) return false
  return manifestPathsEqual(left.paths, right.paths)
}

function manifestPathsEqual(
  left: Record<string, string> | 'unknown',
  right: Record<string, string> | 'unknown',
): boolean {
  if (left === 'unknown' || right === 'unknown') return left === right
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key])
}


/**
 * Normalize volatile content out of a failure message for stable signatures.
 * @param text - raw failure message or output line.
 * @returns normalized stable text.
 */
export function normalizeFailureText(text: string): string {
  return text
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?(?:\.\d+)?Z?\b/gu, '<time>')
    .replace(/\b0x[0-9a-fA-F]+\b/gu, '<hex>')
    .replace(/\b[A-Za-z]:\\[^\s:'")]+/gu, '<path>')
    .replace(/(^|[\s'"=(])\/[^\s'"):,;]+/gu, '$1<path>')
    .replace(/(?<![\w:/])(?:[\w.-]+\/)+[\w.-]+\b/gu, '<path>')
    .replace(/\b\d+(?:\.\d+)?\b/gu, '<n>')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** Return the first non-empty line of text. */
function firstLine(text: string): string {
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed.length > 0) return trimmed
  }
  return ''
}

/** Minimal structured tool result surface used for failure signatures. */
export interface FailureObservation {
  readonly isError: boolean
  readonly error?: { readonly message: string; readonly info?: { readonly name: string; readonly code: string } }
  readonly content: readonly { readonly type?: string; readonly text?: string }[]
}

/**
 * Build a stable repeated-failure signature independent of tool arguments.
 * @param toolName - called tool name.
 * @param result - normalized tool result.
 * @returns signature, or null when the call did not fail.
 */
export function failureSignature(toolName: string, result: FailureObservation): string | null {
  const text = result.content
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text ?? '')
    .join('\n')
  const isExec = ['bash', 'pwsh', 'exec', 'exec_session'].includes(toolName)
  if (isExec) {
    // The shipped shell tools append `[exit code: N]` or `[killed by signal: X]`
    // and keep isError false for nonzero exits; the legacy `Exit code:` line
    // stays supported for custom executors and recorded fixtures.
    const signalMatch = /(?:^|\n)\[killed by signal: ([^\]\n]+)\]\s*$/u.exec(text)
    if (signalMatch !== null) {
      const body = text.slice(0, signalMatch.index)
      const normalized = normalizeFailureText(firstLine(body))
      return `exec:signal:${signalMatch[1]}:${normalized.slice(0, 160)}`
    }
    const shellExitMatch = /(?:^|\n)\[exit code: (-?\d+|null)\]\s*$/u.exec(text)
    if (shellExitMatch !== null) {
      const exitCode = shellExitMatch[1]
      if (exitCode === '0') return null
      const body = text.slice(0, shellExitMatch.index).replace(/(?:^|\n)Exit code:.*(?:\n|$)/gu, '\n')
      const normalized = normalizeFailureText(firstLine(body))
      return `exec:exit:${exitCode}:${normalized.slice(0, 160)}`
    }
    const exitMatch = /(?:^|\n)Exit code:\s*(-?\d+)\s*(?:\n|$)/u.exec(text)
    if (exitMatch !== null) {
      const exitCode = Number(exitMatch[1])
      if (exitCode === 0) return null
      const errorLine = firstLine(text.replace(/(?:^|\n)Exit code:.*(?:\n|$)/gu, '\n'))
      const normalized = normalizeFailureText(errorLine)
      return `exec:exit:${exitCode}:${normalized.slice(0, 160)}`
    }
    if (!result.isError) return null
  } else if (!result.isError) {
    return null
  }
  const code = result.error?.info?.code ?? result.error?.info?.name ?? 'error'
  const source = firstLine(text).length > 0 ? firstLine(text) : firstLine(result.error?.message ?? '')
  const normalized = normalizeFailureText(source)
  return `${toolName}:${code}:${normalized.slice(0, 160)}`
}

/**
 * Increment a per-signature counter and report only the second occurrence.
 * @param counters - mutable signature counter map for one hook/turn.
 * @param signature - failure signature.
 * @returns count and whether this is the second occurrence.
 */
export function recordStuckCounter(counters: Map<string, number>, signature: string): { count: number; report: boolean } {
  const count = (counters.get(signature) ?? 0) + 1
  counters.set(signature, count)
  return { count, report: count === 2 }
}

/**
 * Verbatim refusal text for each advisor refusal code.
 * @param code - refusal or error code.
 * @param detail - optional detail appended to the fixed message.
 * @returns exact model-facing refusal text.
 */
export function refusalPayload(code: string, detail?: string): string {
  const messages: Record<string, string> = {
    advisor_error: 'The advisor call failed; continue on your own and retry at most once. If the consulting model is unavailable, tell the user to change the advisor preset.',
    advisor_disabled: 'The advisor is disabled (no preset configured); continue on your own.',
    advisor_unavailable: 'The consulting model is temporarily locked after repeated failures; continue on your own.',
    insufficient_context: 'Orient first: read the main files, fetch sources, reproduce the failure, then call the advisor again.',
    not_needed: 'This question on the same evidence was already answered; use that advice or gather new evidence.',
    in_flight: 'An identical advisor consult is already running; wait for its result.',
    budget_exhausted: 'The advisor total budget is exhausted; tell the user to raise the ceiling or set it to 0.',
    turn_limit: 'The per-request consult limit is reached; stop consulting, apply the advice already given, and state remaining open items. The limit resets on the next user message.',
    max_uses_exceeded: 'The advisor total max_uses ceiling is reached; continue without further consults.',
    advisor_review_required: 'An advisor review is required before marking the goal complete.',
    evidence_unavailable: 'Required evidence could not be collected; continue with available evidence and report the unavailable item.',
  }
  const message = messages[code] ?? 'The advisor call was refused; continue on your own.'
  return detail === undefined || detail.length === 0 ? `${code}: ${message}` : `${code}: ${message} ${detail}`
}

/**
 * Compute a finding id set for ledger items.
 * @param items - ledger finding texts.
 * @returns ids in input order.
 */
export function findingIds(items: readonly string[]): string[] {
  return items.map(item => findingId(item))
}

/**
 * Whether a ledger is open for done-gate purposes, including done_when.
 * @param ledger - durable ledger.
 * @param doneGateDoneWhen - whether unmet done_when criteria also block.
 * @returns true when any required item remains open.
 */
export function ledgerOpen(ledger: AdvisorLedger, doneGateDoneWhen: boolean): boolean {
  if (ledger.must_fix.length + ledger.verify.length > 0) return true
  return doneGateDoneWhen && (ledger.done_when ?? []).some(item => item.status !== 'met')
}
