/**
 * Advisor service (`ctx.advisor`): configuration, pure policy delegates,
 * consult flow, durable Session projection/events, evidence collection, and
 * restart-aware state reads.
 *
 * @module @deepseek-ai/dsh-advisor
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-settings'
import type { ContentBlock, LlmRequestPurpose, ReasoningEffortId, RequestMessage } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-commands'
import { installAdvisorCommand } from './command.ts'

import {
  ConfigSchema,
  assertKnownConfigKeys,
  readAdvisorInput,
  resolveAdvisorConfig,
} from './config.ts'
import type { AdvisorConfigInput, Config, ResolvedAdvisorConfig } from './config.ts'
import { AdvisorConsultId, AdvisorError } from './error.ts'
import {
  buildConsultPrompt,
  checkThinContext,
  detectsElidedAdvice,
  renderTranscript,
} from './consult.ts'
import {
  collectCommitCandidate,
  collectEvidencePack,
  collectManifest,
  renderCompletionContext,
} from './evidence.ts'
import type { EvidencePack } from './evidence.ts'
import {
  applyEvidenceClosures,
  findingId,
  ledgerToJson,
  mergeLedger,
  openFindings,
  parseAdvisorResponse,
} from './ledger.ts'
import type { ParsedLedger } from './ledger.ts'
import {
  admit as admitPure,
  classifyAction as classifyActionPure,
  evaluateReview as evaluateReviewPure,
  effectiveMaxUses,
  manifestsEqual,
  refusalPayload,
  resolvePolicy,
} from './policy.ts'
import type {
  AdmissionDecision,
  AdmissionInput,
  AdvisorActionClass,
  EffectivePolicy,
  ReviewEvaluation,
  ReviewEvaluationInput,
} from './policy.ts'
import {
  advisorProjection,
  scopeDigestOf,
} from './projection.ts'
import { advisorToolNoteProjection } from './tool-note.ts'
import type {
  AdvisorCheckpointSpec,
  AdvisorCoverage,
  AdvisorLedger,
  AdvisorManifest,
  AdvisorMode,
  AdvisorProjectionState,
  AdvisorReviewRecord,
  AdvisorUserApproval,
} from './types.ts'

export type * from './types.ts'
export type * from './config.ts'
export { AdvisorError } from './error.ts'
export type { AdvisorApprovalId, AdvisorConsultId, AdvisorErrorCode } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    advisor: AdvisorService
  }
}

/** Options accepted by one advisor consult call. */
export interface AdvisorConsultRequest {
  /** Optional focus question, truncated to 500 characters. */
  focus?: string
  /** Optional file paths to include, capped at 5 non-empty entries. */
  files?: readonly string[]
  /** Cancellation signal from the calling tool execution. */
  signal?: AbortSignal
  /** Whether the caller says the user explicitly requested this consult. */
  userRequested?: boolean
}

/** Outcome of one advisor consult call. */
export interface AdvisorConsultOutcome {
  /** Whether one successful advisory response was recorded. */
  ok: boolean
  /** Refusal or error code when not successful. */
  code?: string
  /** Complete model-facing text returned to the executor. */
  text: string
  /** Advice text without the trailing JSON block. */
  adviceText?: string
  /** Consulting model id used. */
  model?: string
  /** Successful consults used after this call. */
  used?: number
  /** Effective total ceiling, or 0 when unlimited. */
  limit?: number
}

/** Model-visible message source fields used by advisor driver messages. */
export interface AdvisorSourceFields {
  kind: 'advisor'
  marker?: string
}

/** One auxiliary model request guarded by the shared advisor circuit breaker. */
export interface AdvisorAuxiliaryCallRequest {
  /** Provider route selected for the request. */
  provider: string
  /** Model id selected for the request. */
  model: string
  /** Optional adapter-owned reasoning effort. */
  reasoningEffort?: string
  /** Maximum output tokens for the request. */
  maxTokens: number
  /** Hard request timeout in seconds. */
  timeoutSeconds: number
  /** System prompt text for the one-shot call. */
  system: string
  /** Ordered request messages sent to the model. */
  messages: readonly RequestMessage[]
  /** Session identity stamped on the request for routing and replay separation. */
  sessionId: SessionId
  /** Optional declared auxiliary purpose; defaults to `advisor`. */
  purpose?: LlmRequestPurpose
  /** Optional caller cancellation signal. */
  signal?: AbortSignal
}

/** Outcome of one auxiliary model call guarded by the shared circuit breaker. */
export interface AdvisorAuxiliaryCallOutcome {
  /** Whether the model returned complete non-empty text. */
  ok: boolean
  /** Complete response text when successful, or partial text when truncated. */
  text: string
  /** Stable failure classification when the call did not succeed. */
  failureCode?: string
  /** Human-readable failure text when the call did not succeed. */
  error?: string
  /** Remaining breaker lock time in seconds when the breaker is open. */
  breakerRemainingSeconds?: number
}

interface CircuitState {
  failures: number
  lockedUntil: number
}

function renderThrown(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function modelOfAgent(agent: Agent | undefined): string | undefined {
  const selection = agent?.model.current()
  return selection?.model ?? agent?.options.model
}

function assertModeValue(value: unknown): AdvisorMode {
  if (value !== 'coding' && value !== 'brainstorm') {
    throw new AdvisorError('advisor: mode must be "coding" or "brainstorm"', 'invalid_args')
  }
  return value
}

function sessionOf(target: Session | Agent): Session {
  return 'session' in target ? target.session : target
}

/** Normalize a persisted review for the current process boot id. */
function normalizeReview(raw: AdvisorReviewRecord, bootId: string): AdvisorReviewRecord {
  if (raw.bootId === bootId) return raw
  const reasons = raw.reasons.includes('restart: a new review is required')
    ? [...raw.reasons]
    : [...raw.reasons, 'restart: a new review is required']
  return { ...raw, approved: false, reasons }
}

/**
 * Advisor service owning config, state reads, pure delegates, and consult flow.
 */
export class AdvisorService extends Service {
  static inject = ['sessions', 'sessionProjections', 'llm']

  static Config: z<AdvisorConfigInput, Config> = ConfigSchema

  private readonly live: Config
  /** Process-local boot id invalidating approvals across restarts. */
  readonly bootId: string
  private projection!: ProjectionHandle<AdvisorProjectionState>
  private readonly observedTranscripts = new WeakMap<Session, number>()
  private readonly scopes = new Set<string>()
  private readonly sessionScopes = new Map<string, Set<string>>()
  private readonly circuit = new Map<string, CircuitState>()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'advisor')
    assertKnownConfigKeys(config)
    this.live = config
    resolveAdvisorConfig(readAdvisorInput(config))
    this.bootId = randomUUID()
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  }

  /** Fully resolved configuration sampled from the live references. */
  get config(): ResolvedAdvisorConfig {
    return resolveAdvisorConfig(readAdvisorInput(this.live))
  }

  /** Register the durable projection and the tool-note message projection. */
  protected async [Service.init](): Promise<void> {
    const owner = this.ctx.fiber
    this.ctx.on('internal/config', (fiber, next) => {
      const candidate: unknown = next()
      if (fiber !== owner) return candidate
      resolveAdvisorConfig(readAdvisorInput(candidate as Config))
      return candidate
    }, { prepend: true })
    this.projection = await this.ctx.sessionProjections.register(advisorProjection)
    installAdvisorCommand(this.ctx, this)
    const releaseProjection = this.ctx.sessions.registerMessageProjection(advisorToolNoteProjection)
    this.ctx.effect(() => releaseProjection)
    this.ctx.effect(() => () => {
      this.scopes.clear()
      this.sessionScopes.clear()
      this.circuit.clear()
    })
  }

  /** Whether a non-empty preset is configured globally. */
  get configured(): boolean {
    return this.config.preset.length > 0 && this.config.preset !== 'off'
  }

  /**
   * Effective preset for one session, honoring session override events.
   * @param session - Session whose projection state is read.
   * @returns configured or session-overridden preset name.
   */
  effectivePreset(session: Session): string {
    const raw = this.rawStateOf(session)
    if (raw.preset.length > 0) return raw.preset
    return this.config.preset
  }

  /**
   * Whether the advisor is enabled for one session.
   * @param session - Session whose effective preset is checked.
   * @returns true when a non-empty, non-off preset is effective.
   */
  enabledFor(session: Session): boolean {
    const preset = this.effectivePreset(session)
    return preset.length > 0 && preset !== 'off'
  }

  /** Raw projection state without restart normalization. */
  private rawStateOf(session: Session): AdvisorProjectionState {
    return this.projection.stateOf(session)
  }

  /**
   * Read advisor state without side effects, applying restart rules to the
   * review and filtering user approvals from other process boot ids.
   * @param target - Session or Agent whose log is folded.
   * @returns boot-normalized projection state.
   */
  stateOf(target: Session | Agent): AdvisorProjectionState {
    const session = sessionOf(target)
    const raw = this.rawStateOf(session)
    let state = raw
    if (raw.review !== null && raw.review.bootId !== this.bootId) {
      state = { ...state, review: normalizeReview(raw.review, this.bootId) }
    }
    if (state.approvals.some(approval => approval.bootId !== this.bootId)) {
      state = {
        ...state,
        approvals: state.approvals.filter(approval => approval.bootId === this.bootId),
      }
    }
    if (state.preset.length === 0 && this.config.preset.length > 0) {
      state = { ...state, preset: this.config.preset }
    }
    return state
  }

  /**
   * Read the durable ledger for one Session or Agent.
   * @param target - Session or Agent.
   * @returns current ledger snapshot.
   */
  ledgerOf(target: Session | Agent): AdvisorLedger {
    return this.stateOf(target).ledger
  }

  /**
   * Read active same-boot user approvals that are not consumed.
   * @param target - Session or Agent.
   * @returns active grants.
   */
  activeUserApprovals(target: Session | Agent): AdvisorUserApproval[] {
    return this.stateOf(target).approvals.filter(item => item.bootId === this.bootId && item.consumedBy === undefined)
  }

  /**
   * Write a session preset/mode override event and increment the epoch.
   * @param target - Session or Agent.
   * @param preset - new preset name, or empty to inherit config.
   * @param mode - new advisor mode.
   * @param reasoningEffort - optional reasoning effort override.
   * @returns updated projection state.
   */
  setSession(target: Session | Agent, preset: string, mode: AdvisorMode, reasoningEffort?: string): AdvisorProjectionState {
    const session = sessionOf(target)
    const checkedMode = assertModeValue(mode)
    const epoch = this.rawStateOf(session).epoch + 1
    session.append('advisor/session', {
      preset,
      mode: checkedMode,
      epoch,
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
    })
    return this.stateOf(session)
  }

  /**
   * Switch advisor mode and increment the epoch.
   * @param target - Session or Agent.
   * @param mode - new mode.
   * @returns updated projection state.
   */
  setMode(target: Session | Agent, mode: AdvisorMode): AdvisorProjectionState {
    const session = sessionOf(target)
    const checkedMode = assertModeValue(mode)
    const epoch = this.rawStateOf(session).epoch + 1
    session.append('advisor/mode', { mode: checkedMode, epoch })
    return this.stateOf(session)
  }

  /**
   * Detect a shrunken transcript and append the durable reset event once.
   * @param session - observed session.
   * @returns true when a reset event was appended.
   */
  synchronizeTranscript(session: Session): boolean {
    const count = session.deriveMessages().length
    const previous = this.observedTranscripts.get(session)
    this.observedTranscripts.set(session, count)
    if (previous !== undefined && count < previous) {
      session.append('advisor/reset', { reason: 'transcript', previousCount: previous, count })
      return true
    }
    return false
  }

  /**
   * Resolve effective policy for one Agent/session.
   * @param session - Session whose agent model selects profile overrides.
   * @param checkpoint - optional parsed advisory checkpoint.
   * @returns effective pacing and gate policy.
   */
  policyFor(session: Session, checkpoint?: AdvisorCheckpointSpec | null): EffectivePolicy {
    const agent = this.ctx.get('agents')?.get(session.id)
    return resolvePolicy(this.config, modelOfAgent(agent), checkpoint)
  }

  /**
   * Pure admission delegate using current durable state.
   * @param target - Session or Agent.
   * @param extra - optional scope, in-flight, and exemption facts.
   * @returns admission decision.
   */
  admit(target: Session | Agent, extra: Omit<AdmissionInput, 'policy' | 'state'> = {}): AdmissionDecision {
    const session = sessionOf(target)
    const state = this.stateOf(session)
    const policy = this.policyFor(session)
    return admitPure({
      policy,
      state: {
        used: state.used,
        turnUsed: state.turnUsed,
        workSteps: state.workSteps,
        cumulativeSteps: state.cumulativeSteps,
        consultedInRun: state.consultedInRun,
        pendingGate: state.pendingGate,
        concluded: state.concluded,
      },
      ...extra,
    })
  }

  /**
   * Classify one tool call into an action risk class.
   * @param toolName - called tool name.
   * @param args - parsed arguments.
   * @returns action class.
   */
  classifyAction(toolName: string, args: unknown): AdvisorActionClass {
    return classifyActionPure(toolName, args)
  }

  /**
   * Evaluate the five review approval conditions.
   * @param input - verdict, findings, manifests, and uncovered files.
   * @returns approval result and verbatim reasons.
   */
  evaluateReview(input: ReviewEvaluationInput): ReviewEvaluation {
    return evaluateReviewPure(input)
  }

  /**
   * Collect the evidence pack for one Agent.
   * @param agent - live Agent supplying the workspace and session.
   * @param options - optional requested files and mode.
   * @returns collected evidence pack.
   */
  async buildEvidence(agent: Agent, options: { files?: readonly string[]; mode?: AdvisorMode } = {}): Promise<EvidencePack> {
    const root = this.rootOf(agent.session)
    const state = this.stateOf(agent.session)
    const mode = options.mode ?? state.mode
    return collectEvidencePack(this.ctx, this.config, {
      session: agent.session,
      root,
      writtenFiles: mode === 'brainstorm' ? [] : state.writtenFiles,
      requestedFiles: options.files ?? [],
      ...mode === 'brainstorm'
        ? { brainstorm: true }
        : { manifestBefore: (await collectManifest(this.ctx, this.config, agent.session, root)).manifest },
      ...mode === 'brainstorm' ? {} : { brainstorm: false },
    })
  }

  /**
   * Collect the working-tree manifest for one Agent.
   * @param agent - live Agent.
   * @returns manifest and optional unavailable reason.
   */
  async manifestOf(agent: Agent): Promise<{ manifest: AdvisorManifest; unavailable?: string }> {
    return collectManifest(this.ctx, this.config, agent.session, this.rootOf(agent.session))
  }

  /**
   * Collect the staged commit candidate for one Agent.
   * @param agent - live Agent.
   * @returns candidate map, unknown, or null.
   */
  async commitCandidateOf(agent: Agent): Promise<Record<string, string> | 'unknown' | null> {
    return collectCommitCandidate(this.ctx, this.config, agent.session, this.rootOf(agent.session))
  }

  /**
   * Record a durable allowed-once user approval bound to a known manifest.
   * @param target - Session or Agent.
   * @param input - manifest, action class, and target key.
   * @returns the durable approval id.
   */
  approveUserAction(
    target: Session | Agent,
    input: { manifest: AdvisorManifest; actionClass: string; targetKey: string },
  ): string {
    if (input.manifest === 'unknown' || input.manifest.paths === 'unknown') {
      throw new AdvisorError('advisor: cannot record user approval for an unknown manifest', 'invalid_args')
    }
    const session = sessionOf(target)
    const approvalId = randomUUID()
    session.append('advisor/user-approval', {
      approvalId,
      manifest: input.manifest,
      actionClass: input.actionClass,
      targetKey: input.targetKey,
      bootId: this.bootId,
      grant: 'allowed-once',
    })
    return approvalId
  }

  /**
   * Consume one active user approval grant exactly once.
   * @param target - Session or Agent.
   * @param approvalId - grant identifier.
   * @param callKey - consuming call key.
   * @returns true when the grant was active and consumed now.
   */
  consumeUserApproval(target: Session | Agent, approvalId: string, callKey: string): boolean {
    const session = sessionOf(target)
    const approval = this.activeUserApprovals(session).find(item => item.approvalId === approvalId)
    if (approval === undefined) return false
    session.append('advisor/user-approval-consumed', { approvalId, callKey })
    return true
  }

  /**
   * Check whether a review approval covers the exact changed files and action.
   * @param state - normalized advisor state.
   * @param manifest - current manifest.
   * @param candidate - commit candidate map when checking local commits.
   * @param actionClass - action class being gated.
   * @returns true when an approved review covers the action.
   */
  reviewCovers(
    state: AdvisorProjectionState,
    manifest: AdvisorManifest,
    candidate: Record<string, string> | 'unknown' | null,
    actionClass: AdvisorActionClass,
  ): boolean {
    const review = state.review
    if (review === null || !review.approved) return false
    if (manifest === 'unknown' || manifest.paths === 'unknown') return false
    if (review.manifestAfter === 'unknown' || review.manifestAfter.paths === 'unknown') return false
    if (!manifestsEqual(review.manifestAfter, manifest)) return false
    if (actionClass === 'local_commit') {
      if (candidate === 'unknown') return false
      if (candidate === null) return true
      for (const [path, blob] of Object.entries(candidate)) {
        if (blob === 'deleted') continue
        if (review.coverage.files[path] !== blob) return false
      }
    }
    return true
  }

  /** Project root for one session. */
  private rootOf(session: Session): string {
    return this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd ?? process.cwd()
  }

  /** Compute the scope key for one session/digest. */
  private scopeKey(session: Session, digest: string): string {
    return `${session.id}\u0000${digest}`
  }

  /** Count active scopes for one session. */
  private inFlightCount(session: Session): number {
    return this.sessionScopes.get(session.id)?.size ?? 0
  }

  /** Record an active scope synchronously. */
  private claimScope(session: Session, digest: string): void {
    const key = this.scopeKey(session, digest)
    this.scopes.add(key)
    let set = this.sessionScopes.get(session.id)
    if (set === undefined) {
      set = new Set()
      this.sessionScopes.set(session.id, set)
    }
    set.add(digest)
  }

  /** Release an active scope. */
  private releaseScope(session: Session, digest: string): void {
    const key = this.scopeKey(session, digest)
    this.scopes.delete(key)
    const set = this.sessionScopes.get(session.id)
    if (set === undefined) return
    set.delete(digest)
    if (set.size === 0) this.sessionScopes.delete(session.id)
  }

  /** Whether a scope digest is already running. */
  private scopeInFlight(session: Session, digest: string): boolean {
    return this.scopes.has(this.scopeKey(session, digest))
  }

  /** Append a consult-declined event with optional details. */
  private decline(
    session: Session,
    code: string,
    detail: { scopeDigest?: string; focus?: string; reason?: string } = {},
  ): void {
    session.append('advisor/consult-declined', {
      code,
      ...detail.scopeDigest === undefined ? {} : { scopeDigest: detail.scopeDigest },
      ...detail.focus === undefined ? {} : { focus: detail.focus },
      ...detail.reason === undefined ? {} : { reason: detail.reason },
    })
  }

  /** Outcome helper for refusals. */
  private refused(code: string, detail?: string): AdvisorConsultOutcome {
    return { ok: false, code, text: refusalPayload(code, detail) }
  }

  /** Resolve a reviewer model entry from the effective preset. */
  private reviewerModel(session: Session): { preset: string; provider: string; model: string; reasoningEffort?: string } | undefined {
    const preset = this.effectivePreset(session)
    if (preset.length === 0 || preset === 'off') return undefined
    const entry = this.config.models[preset]
    if (entry === undefined) return undefined
    return {
      preset,
      provider: entry.provider,
      model: entry.model,
      ...entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort },
    }
  }

  /** Remaining breaker lock time in milliseconds for one model key. */
  private circuitRemaining(key: string, now: number): number {
    const state = this.circuit.get(key)
    if (state === undefined) return 0
    if (state.lockedUntil === 0) return 0
    if (now < state.lockedUntil) return state.lockedUntil - now
    state.lockedUntil = 0
    state.failures = 0
    return 0
  }

  /** Check the circuit breaker for one model key. */
  private circuitLocked(key: string, now: number): boolean {
    return this.circuitRemaining(key, now) > 0
  }

  /** Record a successful model call and clear its breaker. */
  private circuitSuccess(key: string): void {
    this.circuit.delete(key)
  }

  /** Record a failed model call and lock after the configured threshold. */
  private circuitFailure(key: string, now: number): void {
    const state = this.circuit.get(key) ?? { failures: 0, lockedUntil: 0 }
    state.failures += 1
    if (state.failures >= this.config.consult_failure_threshold) {
      state.lockedUntil = now + this.config.consult_model_lock_seconds * 1000
    }
    this.circuit.set(key, state)
  }

  /**
   * Run one auxiliary model call under the shared per-model circuit breaker.
   * The breaker locks after `consult_failure_threshold` consecutive failures,
   * clears on success, and is shared with advisor consults and workflow
   * distillation. Timeout, exception, missing finish, finish error, empty
   * content, and truncated output all settle as classified failures.
   * @param request - provider/model, prompt messages, budgets, identity, and cancellation.
   * @returns complete text or a classified failure with breaker details.
   */
  async callAuxiliaryModel(request: AdvisorAuxiliaryCallRequest): Promise<AdvisorAuxiliaryCallOutcome> {
    const modelKey = `${request.provider}/${request.model}`
    const lockedFor = this.circuitRemaining(modelKey, Date.now())
    if (lockedFor > 0) {
      const remaining = Math.max(1, Math.ceil(lockedFor / 60_000))
      return {
        ok: false,
        text: '',
        failureCode: 'breaker_open',
        error: `model ${modelKey} circuit breaker open (${remaining}m remaining)`,
        breakerRemainingSeconds: Math.ceil(lockedFor / 1000),
      }
    }
    const timeoutSignal = AbortSignal.timeout(request.timeoutSeconds * 1000)
    const combined = request.signal === undefined ? timeoutSignal : AbortSignal.any([request.signal, timeoutSignal])
    let text = ''
    let finishKind: string | undefined
    let finishFailure: string | undefined
    let finished = false
    const fail = (
      failureCode: string,
      error: string,
      options: { text?: string; record?: boolean } = {},
    ): AdvisorAuxiliaryCallOutcome => {
      if (options.record !== false) this.circuitFailure(modelKey, Date.now())
      return { ok: false, text: options.text ?? '', failureCode, error }
    }
    try {
      const chunks = this.ctx.llm.stream({
        provider: request.provider,
        model: request.model,
        ...request.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: brandString<ReasoningEffortId>(request.reasoningEffort) },
        maxTokens: request.maxTokens,
        system: request.system,
        messages: [...request.messages],
        sessionId: request.sessionId,
        purpose: request.purpose ?? 'advisor',
        signal: combined,
      })
      for await (const chunk of chunks) {
        if (chunk.type === 'text-delta') text += chunk.text
        if (chunk.type === 'finish') {
          finished = true
          finishKind = chunk.reason.kind
          if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
            finishFailure = `${chunk.reason.failure.code}: ${chunk.reason.failure.message}`
          }
        }
      }
    } catch (error: unknown) {
      if (request.signal?.aborted === true) {
        return { ok: false, text, failureCode: 'aborted', error: renderThrown(error) }
      }
      const timedOut = timeoutSignal.aborted
      return fail(timedOut ? 'timeout' : 'exception', renderThrown(error))
    }
    if (!finished) return fail('finish_missing', 'model emitted no terminal finish')
    if (finishKind === 'error' || finishKind === 'aborted') {
      if (request.signal?.aborted === true) {
        return { ok: false, text, failureCode: 'aborted', error: 'model call aborted' }
      }
      if (timeoutSignal.aborted) return fail('timeout', 'model call exceeded its timeout')
      return fail('finish_error', finishFailure === undefined
        ? `model ended with ${finishKind}`
        : `model ended with ${finishKind} (${finishFailure})`)
    }
    if (text.trim().length === 0) return fail('empty', 'model returned empty content')
    if (finishKind === 'max-tokens') {
      this.circuitSuccess(modelKey)
      return {
        ok: false,
        text,
        failureCode: 'truncated',
        error: 'model output truncated (finish_reason=length)',
      }
    }
    this.circuitSuccess(modelKey)
    return { ok: true, text }
  }

  /** Call the reviewer model once and return complete text or a failure classification. */
  private async callReviewer(
    session: Session,
    reviewer: { provider: string; model: string; reasoningEffort?: string },
    system: string,
    user: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; text: string } | { ok: false; failureCode: string; error: string }> {
    const result = await this.callAuxiliaryModel({
      provider: reviewer.provider,
      model: reviewer.model,
      ...reviewer.reasoningEffort === undefined ? {} : { reasoningEffort: reviewer.reasoningEffort },
      maxTokens: this.config.max_tokens,
      timeoutSeconds: this.config.timeout_seconds,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      sessionId: SessionId(`advisor:${session.id}`),
      purpose: 'advisor',
      ...signal === undefined ? {} : { signal },
    })
    if (result.ok) return { ok: true, text: result.text }
    if (result.failureCode === 'truncated') return { ok: true, text: result.text }
    return {
      ok: false,
      failureCode: result.failureCode ?? 'exception',
      error: result.error ?? 'model call failed',
    }
  }

  /** Build the final successful payload text per the advisor response contract. */
  private successText(
    model: string,
    used: number,
    limit: number,
    adviceText: string,
    parsed: ParsedLedger | undefined,
    policy: EffectivePolicy,
    elided: boolean,
  ): string {
    const countLine = limit === 0
      ? `${used} used (unlimited)`
      : `${used}/${limit}`
    const lines = [
      `ADVISOR (${model}) — advice ${countLine}:`,
      adviceText.length > 0 ? adviceText : '(no advice text)',
      policy.review_policy === 'evidence'
        ? 'Apply small fixes directly; do not self-close findings. Only a later review that covers the changed files can close them.'
        : 'Apply small fixes directly; do not consult again just to confirm a small fix.',
    ]
    if (elided) {
      lines.push('Note: the advisor could not see some elided content; call it again with files listing the long documents.')
    }
    if (parsed?.next_checkpoint !== undefined && parsed.next_checkpoint.length > 0) {
      lines.push(`Next checkpoint: ${parsed.next_checkpoint}`)
    }
    if (limit > 0) {
      const remaining = limit - used
      if (remaining >= 0 && remaining <= 2) {
        lines.push(`Budget warning: ${remaining} consult${remaining === 1 ? '' : 's'} remaining.`)
      }
    }
    return lines.join('\n')
  }

  /**
   * Run one complete advisor consult: admission, evidence, prompt logging,
   * model call with circuit breaker, ledger/review post-processing, and result.
   * @param agent - calling live Agent.
   * @param request - optional focus, files, signal, and explicit-request flag.
   * @returns discriminated outcome with exact model-facing text.
   */
  async consult(agent: Agent, request: AdvisorConsultRequest = {}): Promise<AdvisorConsultOutcome> {
    const session = agent.session
    const focus = request.focus?.slice(0, 500)
    const files = (request.files ?? []).filter(path => path.trim().length > 0).slice(0, 5)
    const state = this.stateOf(session)
    const presetName = this.effectivePreset(session)
    if (presetName.length === 0 || presetName === 'off') {
      this.decline(session, 'advisor_disabled', { ...focus === undefined ? {} : { focus } })
      return this.refused('advisor_disabled')
    }
    const reviewer = this.reviewerModel(session)
    if (reviewer === undefined) {
      this.decline(session, 'advisor_error', { ...focus === undefined ? {} : { focus }, reason: 'invalid_model_config' })
      return this.refused('advisor_error', `(invalid_model_config: preset "${presetName}" is not configured in models; fix the advisor preset)`)
    }
    const policy = this.policyFor(session)
    const useEvidencePolicy = policy.review_policy === 'evidence' && state.mode !== 'brainstorm'
    const root = this.rootOf(session)
    const modelKey = `${reviewer.provider}/${reviewer.model}`
    const now = Date.now()
    if (this.circuitLocked(modelKey, now)) {
      this.decline(session, 'advisor_unavailable', { ...focus === undefined ? {} : { focus } })
      return this.refused('advisor_unavailable')
    }
    const exempt = state.userRequested || request.userRequested === true
    const firstAdmit = admitPure({
      policy,
      state: {
        used: state.used,
        turnUsed: state.turnUsed,
        workSteps: state.workSteps,
        cumulativeSteps: state.cumulativeSteps,
        consultedInRun: state.consultedInRun,
        pendingGate: state.pendingGate,
        concluded: state.concluded,
      },
      exempt,
    })
    if (!firstAdmit.allowed) {
      const limit = effectiveMaxUses(policy, state.cumulativeSteps)
      let detail: string | undefined
      if (firstAdmit.code === 'budget_exhausted') detail = `Used ${state.used} of ${policy.max_uses}.`
      else if (firstAdmit.code === 'max_uses_exceeded') detail = `Used ${state.used} of ${limit}.`
      this.decline(session, firstAdmit.code, { ...focus === undefined ? {} : { focus } })
      return this.refused(firstAdmit.code, detail)
    }
    const eventsBefore = await session.readEvents()
    const messages = session.deriveMessages()
    const allowThin = state.mode === 'brainstorm'
      || state.declinedEarly
      || state.used > 0
      || state.userRequested
      || exempt
    const thin = checkThinContext({
      events: eventsBefore,
      messages,
      config: this.config,
      mode: state.mode,
      allowThin,
    })
    if (thin.insufficient) {
      this.decline(session, 'insufficient_context', { ...focus === undefined ? {} : { focus } })
      return this.refused('insufficient_context')
    }
    const manifestBeforePromise = useEvidencePolicy
      ? collectManifest(this.ctx, this.config, session, root)
      : Promise.resolve({ manifest: 'unknown' as const })
    const brainstormMode = state.mode === 'brainstorm'
    const writtenForEvidence = brainstormMode ? [] : state.writtenFiles
    const evidencePromise = this.config.evidence_pack
      ? collectEvidencePack(this.ctx, this.config, {
        session,
        root,
        writtenFiles: writtenForEvidence,
        requestedFiles: files,
        brainstorm: brainstormMode,
      })
      : Promise.resolve<EvidencePack>({
        text: '',
        coveredFiles: [],
        truncatedFiles: [],
        unavailable: [],
        failingCommands: [],
      })
    const [manifestBeforeResult, pack] = await Promise.all([manifestBeforePromise, evidencePromise])
    const manifestBefore: AdvisorManifest = useEvidencePolicy ? manifestBeforeResult.manifest : 'unknown'
    const goalText = state.ledger.goal
    let evidenceText = pack.text
    if (useEvidencePolicy) {
      const completion = renderCompletionContext({
        ...goalText === undefined ? {} : { goal: goalText },
        ...state.ledger.done_when === undefined
          ? {}
          : { doneWhen: state.ledger.done_when.map(item => ({ text: item.text, status: item.status })) },
        ...pack.failingCommands.length === 0 ? {} : { failingCommands: pack.failingCommands },
      })
      evidenceText = [evidenceText, completion].filter(Boolean).join('\n\n')
    }
    const scopeDigest = scopeDigestOf({
      ...goalText === undefined ? {} : { goal: goalText },
      root,
      ...focus === undefined ? {} : { focus },
      evidence: evidenceText,
    })
    if (useEvidencePolicy) {
      const stateSecond = this.stateOf(session)
      if (!this.enabledFor(session)) {
        this.decline(session, 'advisor_disabled', { scopeDigest, ...focus === undefined ? {} : { focus } })
        return this.refused('advisor_disabled')
      }
      const inFlight = this.scopeInFlight(session, scopeDigest)
      const secondAdmit = admitPure({
        policy: this.policyFor(session),
        state: {
          used: stateSecond.used,
          turnUsed: stateSecond.turnUsed,
          workSteps: stateSecond.workSteps,
          cumulativeSteps: stateSecond.cumulativeSteps,
          consultedInRun: stateSecond.consultedInRun,
          pendingGate: stateSecond.pendingGate,
          concluded: stateSecond.concluded,
        },
        scopeDigest,
        inFlight,
        inFlightCount: this.inFlightCount(session),
        exempt,
      })
      if (!secondAdmit.allowed) {
        this.decline(session, secondAdmit.code, { scopeDigest, ...focus === undefined ? {} : { focus } })
        return this.refused(secondAdmit.code)
      }
    }
    if (useEvidencePolicy) this.claimScope(session, scopeDigest)
    const claimHeld = useEvidencePolicy
    try {
      const transcript = renderTranscript(messages, this.config)
      const systemMessage = messages.find(message => message.role === 'system')
      const executorSystem = systemMessage === undefined
        ? undefined
        : systemMessage.content.filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text').map(block => block.text).join('\n')
      const prompt = buildConsultPrompt({
        config: this.config,
        mode: state.mode,
        ...executorSystem === undefined ? {} : { executorSystem },
        transcript: transcript.text,
        ...evidenceText.length === 0 ? {} : { evidenceText },
        ledger: state.ledger,
        ...focus === undefined ? {} : { focus },
      })
      const consultId = AdvisorConsultId(randomUUID())
      session.append('advisor/consult-prompt', {
        consultId,
        scopeDigest,
        ...focus === undefined ? {} : { focus },
        files,
        provider: reviewer.provider,
        model: reviewer.model,
        prompt: prompt.user,
        ...evidenceText.length === 0 ? {} : { evidenceText },
        transcriptCount: transcript.count,
      })
      const call = await this.callReviewer(session, reviewer, prompt.system, prompt.user, request.signal)
      if (!call.ok) {
        session.append('advisor/consult-result', {
          consultId,
          ok: false,
          response: call.error,
          errorCode: 'advisor_error',
          failureCode: call.failureCode,
        })
        return this.refused('advisor_error', `(${call.failureCode}: ${call.error})`)
      }
      let manifestAfter: AdvisorManifest = 'unknown'
      const coveredFiles = pack.coveredFiles
      if (useEvidencePolicy) {
        const afterResult = await collectManifest(this.ctx, this.config, session, root)
        manifestAfter = afterResult.manifest
      }
      const parsed = parseAdvisorResponse(call.text)
      const parsedLedger = parsed.ledger
      if (this.config.ledger && state.mode === 'coding' && parsedLedger === undefined) {
        this.ctx.logger.warn('advisor: expected ledger JSON block was missing or invalid; ledger unchanged')
      }
      const currentState = this.stateOf(session)
      const previousOpenIds = new Set(openFindings(state.ledger).map(item => item.id))
      const mergedRaw = mergeLedger(state.ledger, parsedLedger, { evidencePolicy: useEvidencePolicy })
      let ledgerFinal = mergedRaw
      let reviewApproved = false
      if (useEvidencePolicy) {
        const incomingRestated = new Set([
          ...(parsedLedger?.must_fix ?? []),
          ...(parsedLedger?.verify ?? []),
        ].map(findingId))
        const validClosureIds = new Set<string>()
        for (const closure of parsedLedger?.closed ?? []) {
          if (closure.id.length === 0 || closure.evidence.trim().length === 0) continue
          if (!previousOpenIds.has(closure.id) || incomingRestated.has(closure.id)) continue
          validClosureIds.add(closure.id)
        }
        const tentativeOpen = openFindings(mergedRaw).filter(item => !validClosureIds.has(item.id))
        const previousCoverage: AdvisorCoverage = state.review !== null && state.review.coverage.root === root
          ? structuredClone(state.review.coverage)
          : { root, files: {} }
        const newCoverage: AdvisorCoverage = { root, files: { ...previousCoverage.files } }
        if (manifestAfter !== 'unknown' && manifestAfter.paths !== 'unknown') {
          for (const path of coveredFiles) {
            const blob = manifestAfter.paths[path]
            if (blob !== undefined && blob !== 'deleted') newCoverage.files[path] = blob
          }
        }
        const uncoveredFiles: string[] = []
        if (manifestAfter !== 'unknown' && manifestAfter.paths !== 'unknown') {
          for (const [path, blob] of Object.entries(manifestAfter.paths)) {
            if (blob === 'deleted') continue
            if (newCoverage.files[path] !== blob) uncoveredFiles.push(path)
          }
        } else {
          uncoveredFiles.push('manifest')
        }
        const evaluation = evaluateReviewPure({
          verdict: parsed.verdict,
          openFindingCount: tentativeOpen.length,
          manifestBefore,
          manifestAfter,
          uncoveredFiles,
        })
        reviewApproved = evaluation.approved
        const closureResult = applyEvidenceClosures(mergedRaw, previousOpenIds, incomingRestated, reviewApproved)
        ledgerFinal = { ...closureResult.ledger, updatedAt: new Date().toISOString() }
        if (parsedLedger !== undefined) {
          ledgerFinal = { ...ledgerFinal, ...parsedLedger.verdict === undefined ? {} : { verdict: parsedLedger.verdict } }
        }
        const reviewId = randomUUID()
        session.append('advisor/review', {
          reviewId,
          scopeDigest,
          verdict: parsed.verdict,
          approved: evaluation.approved,
          reasons: evaluation.reasons,
          manifestBefore,
          manifestAfter,
          bootId: this.bootId,
          policy: this.config.review_policy,
          epoch: state.epoch,
          ...goalText === undefined ? {} : { goalDigest: scopeDigestOf({ goal: goalText }) },
          coverage: newCoverage,
        })
      } else {
        ledgerFinal = { ...mergedRaw, updatedAt: new Date().toISOString() }
      }
      const usageLedger = ledgerFinal
      session.append('advisor/consult-result', {
        consultId,
        ok: true,
        response: call.text,
        ...parsed.verdict === null ? {} : { verdict: parsed.verdict },
        ledgerJson: ledgerToJson(usageLedger),
        ...useEvidencePolicy ? { evidenceBefore: manifestBefore, evidenceAfter: manifestAfter } : {},
      })
      if (parsedLedger !== undefined) {
        session.append('advisor/ledger', {
          ledger: ledgerFinal,
          sourceConsultId: consultId,
        })
      }
      session.append('advisor/scope-concluded', { scopeDigest })
      const elided = detectsElidedAdvice(parsed.adviceText)
      const used = currentState.used + 1
      const limit = effectiveMaxUses(policyForSession(this, session), currentState.cumulativeSteps)
      const text = this.successText(
        reviewer.model,
        used,
        limit,
        parsed.adviceText,
        parsedLedger,
        policyForSession(this, session),
        elided,
      )
      return {
        ok: true,
        text,
        adviceText: parsed.adviceText,
        model: reviewer.model,
        used,
        limit,
      }
    } finally {
      if (claimHeld) this.releaseScope(session, scopeDigest)
    }
  }
}

/** Recompute policy after state-changing events; kept simple for payload limits. */
function policyForSession(service: AdvisorService, session: Session): EffectivePolicy {
  return service.policyFor(session)
}

export default AdvisorService
export { AdvisorService as Advisor }
