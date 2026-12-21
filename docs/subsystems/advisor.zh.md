# 顾问

[English](advisor.md) | 中文

顾问能力让执行器在节奏、准入、账本、证据与提交关卡规则下调用一个更强的咨询模型。服务所有者是 [dsh-advisor](../../packages/advisor/advisor/README.zh.md)（`ctx.advisor`）；[dsh-tool-advisor](../../packages/advisor/tool-advisor/README.zh.md) 注册面向模型的 `advisor` 工具，[dsh-advisor-driver](../../packages/advisor/advisor-driver/README.zh.md) 将该状态机绑定到 `agent/*` 与 `tools/*` 生命周期钩子。

顾问状态是同一 Session 格式版本下的普通仅日志 Session 数据。`advisor/session` 或 `advisor/mode` 事件记录 preset、模式、推理强度与 epoch；当观察到 transcript 缩小时，`advisor/reset` 清除按 transcript 作用域的状态，同时保留 preset、模式、epoch、账本、已用咨询次数与已存用户授权。`advisor/consult-prompt` 与 `advisor/consult-result` 记录精确的评审提示词、参数、响应、verdict、manifest 与错误事实，使模型可见的 M5 提示词可以从持久日志重建。`advisor/ledger` 携带合并后的账本快照，包括由评审者设置且仅由真实用户消息清除的可选 `awaiting_user` 标志；`advisor/review` 携带带启动 id 与覆盖范围的五条件证据评审；`advisor/user-approval` 与 `advisor/user-approval-consumed` 使一次性授权持久化。`advisor/tool-note` 是本包唯一的 `@messageProjection` 事件，在推导期间把字节稳定的注记追加到较早的 `tool/result` 消息。节奏与关卡消息在驱动通过 `agent.steer()` 或 `agent.inject()` 将其作为来源类型为 `advisor` 的 `user/message` 事件投递前，记录在 `advisor/nudge` 与 `advisor/gate` 中。

仅宿主的 `advisor` 投影在任何日志切点折叠这些事件，读取时应用重启规则且不追加事件：由其他进程启动 id 批准的评审读取为未批准，并带精确原因 `restart: a new review is required`，同时保留覆盖范围；其他启动 id 的用户授权被丢弃。驱动从 `tool/call` 事件观察工作步骤与已写文件，在 `tools/pre-execute` 阻止 `before_write` 检查点与提交关卡动作，在 `tools/post-execute` 记录 `after_exec` 与运行中注记，按与参数无关的签名检测重复失败，并在 `agent/turn-stopping` 通过 `advisor/gate` 加 `agent.steer()` 阻止回合完成。`awaiting_user` 为 true 时跳过完成关卡的开放发现阻止；未满足的 `done_when` 条件仍会阻止。节奏提示保持抑制直到真实用户消息清除该标志；重复的完成关卡若开放发现与进度均未变化，则在首次阻止后放行回合；每回合阻止上限也限制持续推进的阻止。提交与目标关卡不变。证据命令通过 `ctx.subprocess` 在 session 沙箱策略下运行，并用 `evidence_unavailable` 标记失败或超时。

`ctx.advisor.callAuxiliaryModel` 在顾问调用与工作流蒸馏共享的按 `provider/model` 熔断器下运行一次性辅助模型请求。其结果分类为 `timeout`、`exception`、`finish_missing`、`finish_error`、`empty`、`truncated`、`breaker_open` 与 `aborted`；超时、异常、缺少终止、终止错误与空内容会增加熔断计数，而完整文本、截断与调用方中止不会。

## 错误文本

顾问工具返回的每次拒绝都格式化为 `<code>: <message>`，存在附加详情时在其后追加一个空格与详情。固定消息如下：

| 代码 | 消息 |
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

未知代码回退为 `<code>: The advisor call was refused; continue on your own.`。评审批准会以这些原样原因拒绝：`no explicit proceed verdict`、`open findings`、`manifest unknown`、`project or HEAD changed during the review`、`files changed during the review`、`changed files not fully reviewed`。来自其他进程启动的评审读取为未批准，原因为 `restart: a new review is required`。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Agent](core.zh.md) · [Session](session.zh.md)

Source: [`packages/advisor/advisor/src/index.ts`](../../packages/advisor/advisor/src/index.ts)
<!-- END GENERATED cordis-surface -->
