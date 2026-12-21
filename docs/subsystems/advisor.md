# Advisor

English | [中文](advisor.zh.md)

The advisor capability lets an executor call one stronger consulting model under pacing, admission, ledger, evidence, and commitment-gate rules. The service owner is [dsh-advisor](../../packages/advisor/advisor/README.md) (`ctx.advisor`); [dsh-tool-advisor](../../packages/advisor/tool-advisor/README.md) registers the model-facing `advisor` tool, and [dsh-advisor-driver](../../packages/advisor/advisor-driver/README.md) binds the state machine to `agent/*` and `tools/*` lifecycle hooks.

Advisor state is ordinary log-only Session data at the same Session format version. An `advisor/session` or `advisor/mode` event records preset, mode, reasoning effort, and epoch; `advisor/reset` clears transcript-scoped state while preserving preset, mode, epoch, the ledger, the spent consult count, and stored user approvals when the observed transcript shrinks. `advisor/consult-prompt` and `advisor/consult-result` record the exact reviewer prompt, parameters, response, verdict, manifests, and error facts so the model-visible M5 prompt is reconstructable from the durable log. `advisor/ledger` carries the merged ledger snapshot, including the optional `awaiting_user` flag set by the reviewer and cleared only by a real user message; `advisor/review` carries the five-condition evidence review with its boot id and coverage; `advisor/user-approval` and `advisor/user-approval-consumed` make one-shot grants durable. `advisor/tool-note` is the package's only `@messageProjection` event and appends byte-stable notes to earlier `tool/result` messages during derivation. Pacing and gate messages are recorded in `advisor/nudge` and `advisor/gate` before the driver delivers them through `agent.steer()` or `agent.inject()` as `user/message` events whose source kind is `advisor`.

The host-only `advisor` projection folds these events at every log cut, and reads apply restart rules without appending: a review approved by another process boot id reports unapproved with the exact reason `restart: a new review is required` while keeping coverage, and user approvals from another boot id are discarded. The driver observes working steps and written files from `tool/call` events, blocks `before_write` checkpoints and commitment-gate actions at `tools/pre-execute`, records `after_exec` and mid-run notes from `tools/post-execute`, detects repeated failures by argument-independent signatures, and blocks turn completion through `advisor/gate` plus `agent.steer()` at `agent/turn-stopping`. The open-finding block of a done gate is skipped while `awaiting_user` is true; unmet `done_when` criteria still block. Pacing nudges are suppressed until a real user message clears the flag; a repeated done gate with the same open findings and no progress releases the turn after one block, and the per-turn block cap bounds even progressing blocks. Commitment and goal gates are unchanged. Evidence commands run through `ctx.subprocess` under the session sandbox policy and mark failures or timeouts with `evidence_unavailable`.

`ctx.advisor.callAuxiliaryModel` runs one-shot auxiliary model requests under the same per-`provider/model` circuit breaker shared by consults and workflow distillation. Its outcome classifies `timeout`, `exception`, `finish_missing`, `finish_error`, `empty`, `truncated`, `breaker_open`, and `aborted`; timeout, exception, missing finish, finish error, and empty content increment the breaker, while complete text, truncation, and caller abort do not.

## Error text

Every refusal from the advisor tool is formatted as `<code>: <message>`, followed by one space and an optional detail suffix when present. The fixed messages are:

| Code | Message |
| --- | --- |
| `advisor_error` | `The advisor call failed; continue on your own and retry at most once. If the consulting model is unavailable, tell the user to change the advisor preset.` |
| `advisor_disabled` | `The advisor is disabled (no preset configured); continue on your own.` |
| `advisor_unavailable` | `The consulting model is temporarily locked after repeated failures; continue on your own.` |
| `insufficient_context` | `Orient first: read the main files, fetch sources, reproduce the failure, then call the advisor again.` |
| `not_needed` | `This question on the same evidence was already answered; use that advice or gather new evidence.` |
| `in_flight` | `An identical advisor consult is already running; wait for its result.` |
| `budget_exhausted` | `The advisor total budget is exhausted; tell the user to raise the ceiling or set it to 0.` |
| `turn_limit` | `The per-request consult limit is reached; stop consulting, apply the advice already given, and state remaining open items. The limit resets on the next user message.` |
| `max_uses_exceeded` | `The advisor total max_uses ceiling is reached; continue without further consults.` |
| `advisor_review_required` | `An advisor review is required before marking the goal complete.` |
| `evidence_unavailable` | `Required evidence could not be collected; continue with available evidence and report the unavailable item.` |

An unknown code falls back to `<code>: The advisor call was refused; continue on your own.`. Review approval rejects with these verbatim reasons: `no explicit proceed verdict`, `open findings`, `manifest unknown`, `project or HEAD changed during the review`, `files changed during the review`, `changed files not fully reviewed`. A review from another process boot reads as unapproved with `restart: a new review is required`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxadvisor--advisorservice"></a>

### `ctx.advisor` — `AdvisorService`

Advisor service owning config, state reads, pure delegates, and consult flow.

```ts cordis-catalog
/**
 * Effective preset for one session, honoring session override events.
 * @param session - Session whose projection state is read.
 * @returns configured or session-overridden preset name.
 */
effectivePreset(session: Session): string

/**
 * Whether the advisor is enabled for one session.
 * @param session - Session whose effective preset is checked.
 * @returns true when a non-empty, non-off preset is effective.
 */
enabledFor(session: Session): boolean

/**
 * Read advisor state without side effects, applying restart rules to the
 * review and filtering user approvals from other process boot ids.
 * @param target - Session or Agent whose log is folded.
 * @returns boot-normalized projection state.
 */
stateOf(target: Session | Agent): AdvisorProjectionState

/**
 * Read the durable ledger for one Session or Agent.
 * @param target - Session or Agent.
 * @returns current ledger snapshot.
 */
ledgerOf(target: Session | Agent): AdvisorLedger

/**
 * Read active same-boot user approvals that are not consumed.
 * @param target - Session or Agent.
 * @returns active grants.
 */
activeUserApprovals(target: Session | Agent): AdvisorUserApproval[]

/**
 * Write a session preset/mode override event and increment the epoch.
 * @param target - Session or Agent.
 * @param preset - new preset name, or empty to inherit config.
 * @param mode - new advisor mode.
 * @param reasoningEffort - optional reasoning effort override.
 * @returns updated projection state.
 */
setSession(target: Session | Agent, preset: string, mode: AdvisorMode, reasoningEffort?: string): AdvisorProjectionState

/**
 * Switch advisor mode and increment the epoch.
 * @param target - Session or Agent.
 * @param mode - new mode.
 * @returns updated projection state.
 */
setMode(target: Session | Agent, mode: AdvisorMode): AdvisorProjectionState

/**
 * Detect a shrunken transcript and append the durable reset event once.
 * @param session - observed session.
 * @returns true when a reset event was appended.
 */
synchronizeTranscript(session: Session): boolean

/**
 * Resolve effective policy for one Agent/session.
 * @param session - Session whose agent model selects profile overrides.
 * @param checkpoint - optional parsed advisory checkpoint.
 * @returns effective pacing and gate policy.
 */
policyFor(session: Session, checkpoint?: AdvisorCheckpointSpec | null): EffectivePolicy

/**
 * Pure admission delegate using current durable state.
 * @param target - Session or Agent.
 * @param extra - optional scope, in-flight, and exemption facts.
 * @returns admission decision.
 */
admit(target: Session | Agent, extra: Omit<AdmissionInput, 'policy' | 'state'> = {}): AdmissionDecision

/**
 * Classify one tool call into an action risk class.
 * @param toolName - called tool name.
 * @param args - parsed arguments.
 * @returns action class.
 */
classifyAction(toolName: string, args: unknown): AdvisorActionClass

/**
 * Evaluate the five review approval conditions.
 * @param input - verdict, findings, manifests, and uncovered files.
 * @returns approval result and verbatim reasons.
 */
evaluateReview(input: ReviewEvaluationInput): ReviewEvaluation

/**
 * Collect the evidence pack for one Agent.
 * @param agent - live Agent supplying the workspace and session.
 * @param options - optional requested files and mode.
 * @returns collected evidence pack.
 */
async buildEvidence(agent: Agent, options: { files?: readonly string[]; mode?: AdvisorMode } = {}): Promise<EvidencePack>

/**
 * Collect the working-tree manifest for one Agent.
 * @param agent - live Agent.
 * @returns manifest and optional unavailable reason.
 */
async manifestOf(agent: Agent): Promise<{ manifest: AdvisorManifest; unavailable?: string }>

/**
 * Collect the staged commit candidate for one Agent.
 * @param agent - live Agent.
 * @returns candidate map, unknown, or null.
 */
async commitCandidateOf(agent: Agent): Promise<Record<string, string> | 'unknown' | null>

/**
 * Record a durable allowed-once user approval bound to a known manifest.
 * @param target - Session or Agent.
 * @param input - manifest, action class, and target key.
 * @returns the durable approval id.
 */
approveUserAction( target: Session | Agent, input: { manifest: AdvisorManifest; actionClass: string; targetKey: string }, ): string

/**
 * Consume one active user approval grant exactly once.
 * @param target - Session or Agent.
 * @param approvalId - grant identifier.
 * @param callKey - consuming call key.
 * @returns true when the grant was active and consumed now.
 */
consumeUserApproval(target: Session | Agent, approvalId: string, callKey: string): boolean

/**
 * Check whether a review approval covers the exact changed files and action.
 * @param state - normalized advisor state.
 * @param manifest - current manifest.
 * @param candidate - commit candidate map when checking local commits.
 * @param actionClass - action class being gated.
 * @returns true when an approved review covers the action.
 */
reviewCovers( state: AdvisorProjectionState, manifest: AdvisorManifest, candidate: Record<string, string> | 'unknown' | null, actionClass: AdvisorActionClass, ): boolean

/**
 * Run one auxiliary model call under the shared per-model circuit breaker.
 * The breaker locks after `consult_failure_threshold` consecutive failures,
 * clears on success, and is shared with advisor consults and workflow
 * distillation. Timeout, exception, missing finish, finish error, empty
 * content, and truncated output all settle as classified failures.
 * @param request - provider/model, prompt messages, budgets, identity, and cancellation.
 * @returns complete text or a classified failure with breaker details.
 */
async callAuxiliaryModel(request: AdvisorAuxiliaryCallRequest): Promise<AdvisorAuxiliaryCallOutcome>

/**
 * Run one complete advisor consult: admission, evidence, prompt logging,
 * model call with circuit breaker, ledger/review post-processing, and result.
 * @param agent - calling live Agent.
 * @param request - optional focus, files, signal, and explicit-request flag.
 * @returns discriminated outcome with exact model-facing text.
 */
async consult(agent: Agent, request: AdvisorConsultRequest = {}): Promise<AdvisorConsultOutcome>
```

Types: [Agent](core.md) · [Session](session.md)

Source: [`packages/advisor/advisor/src/index.ts`](../../packages/advisor/advisor/src/index.ts)
<!-- END GENERATED cordis-surface -->
