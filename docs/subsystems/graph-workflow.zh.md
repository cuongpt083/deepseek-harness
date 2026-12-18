# 图工作流

[English](graph-workflow.md) | 中文

图工作流服务（`ctx.graphWorkflows`）运行数据驱动的 markdown 工作流 bundle，并把每次运行转换持久化到 Session 日志中。它是与被移除的脚本工作流引擎分离的同级能力。

来源：[`packages/workflow/graph-workflow/src/index.ts`](../../packages/workflow/graph-workflow/src/index.ts) 与 [`packages/workflow/graph-workflow/src/types.ts`](../../packages/workflow/graph-workflow/src/types.ts)。

## 图工作流

[图工作流包](../../packages/workflow/graph-workflow/README.zh.md)是位于 `ctx.graphWorkflows` 的同级能力：它运行数据驱动的 markdown bundle，而不是模型编写的 JavaScript。[dsh-tool-graph-workflow](../../packages/workflow/tool-graph-workflow/README.zh.md) 仅在 `ctx.graphWorkflows.enabled` 为 true 时暴露 `workflow_run` 与 `workflow_distill` 工具。bundle 位于 Session 工作区的 `workflows/<slug>` 或技能的 `workflows/<slug>` 目录，声明 `start` 步骤以及每步 frontmatter、`## Next` 边和 `## Output` JSON Schema 子集。

`ctx.graphWorkflows.distill` 与 `/workflow save <slug> [--raw] [--from ref1,ref2] [--focus <hint>]` 把一个或多个 Session 蒸馏为 `<slug>-draft`。auto 模式先解析请求 Session 的显式非 `off` 顾问 preset 覆盖，再回退到全局 `advisor.preset`，在共享的按模型熔断器下调用 `ctx.advisor.callAuxiliaryModel`，允许一次截断或修复重试；未配置 preset 或合成失败时回退到确定性 raw 分段。显式源 Session 仅在其 cwd 与调用方相同或与调用方共享工作区成员关系时被允许，且 `distill.maxSessions` 限制选择数量。发布通过 `ctx.fs` 在调用 Session 的沙箱策略下写入 `workflow.md`、`steps/*.md` 与 `DISTILL_NOTES.md`，拒绝已有 draft，且从不绑定或启动运行。蒸馏不记录 Session 事件。挂载 `ctx.commands`、`ctx.jobs` 与作业控制器时，`/workflow save` 将同一操作作为后台 `workflow-distill` 作业运行。

运行转换是在同一 Session 格式版本下的普通仅日志 Session 事件：`graph-workflow/run-start`、`step-start`、`step-done`、`step-failed`、`step-rejected`、`run-resumed`、`run-paused`、`graph-change-accepted`、`human-answer`、`human-opened`、`premature-human-output` 与 `run-ended`。仅宿主 `graphWorkflow` 投影在任意日志切点折叠它们，因此不再存在 `run.json` 或 `trace.jsonl` 文件。驱动在 `agent/turn-stopping` 推进，读取最后一个 JSON 块，检查 `graph_hash` 固定值，并把步骤作为 `user/message` 事件注入，其 `graph-workflow` 来源携带 run、step、attempt 与事件种类；重试引擎错误原样注入。在 human 步骤打开前到达的用户回答会排队并只消费一次。服务还发出 `workflow/start`、`workflow/log` 与 `workflow/end` 观察事件，监听器失败被包容并计入 `listenerErrors`。

## 错误文本

图工作流失败携带可供机器路由的错误码，并在模型可见消息前加上该错误码。模板如下：

| 代码 | 消息模板 |
| --- | --- |
| `bad_step` | `bad_step: step "<slug>" does not exist` |
| `not_active` | `not_active: step "<slug>" is not active` |
| `join_waiting` | `join_waiting: step "<slug>" is waiting for branches: <branches>` |
| `schema_mismatch` | `schema_mismatch: step "<slug>" output is missing` 或 `schema_mismatch: step "<slug>" output is invalid: <problems>` |
| `missing_route` | `missing_route: step "<slug>" output has no route; choose one of: <targets>` |
| `routing_violation` | `routing_violation: step "<slug>" route "<route>" is not one of: <targets>` |
| `missing_reason` | `missing_reason: decision step "<slug>" requires a reason` |
| `graph_changed` | `graph_changed: workflow graph changed since run start (expected <hash>, current <hash or invalid>)` |
| `invalid_user_quote` | `invalid_user_quote: user answer does not contain the required quote "<quote>"` |
| `step_rejected` | `step_rejected: <cause>` |
| `distill_bad_slug` | `distill_bad_slug: slug must be kebab-case matching [a-z0-9-], starting with a letter or digit, at most <max> characters` |
| `distill_exists` | `distill_exists: draft already exists: <path> — pick another slug or delete it first` |
| `distill_empty` | `distill_empty: no distillable phases found (no genuine user turns with work in selected sessions)` |
| `distill_source_not_found` | `distill_source_not_found: session "<id>" not found: <reason>` 或 `distill_source_not_found: session query is unavailable for cross-session distillation` |
| `distill_source_forbidden` | `distill_source_forbidden: session "<id>" is outside the calling session's workspace or cwd` |
| `distill_invalid_envelope` | `distill_invalid_envelope: <errors>` |
| `distill_write_failed` | `distill_write_failed: <reason>` |

重试次数耗尽的步骤以精确原因 `engine rejected output` 关闭为失败。注册表拒绝使用 `bad_ref`、`not_found` 与 `bundle_invalid`，并采用同样的错误码前缀格式。蒸馏特有失败使用 `DistillWorkflowErrorCode` 并采用同样的错误码前缀，而无效的蒸馏参数与配置使用现有的图错误码 `invalid_args`。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxgraphworkflows--graphworkflowservice"></a>

### `ctx.graphWorkflows` — `GraphWorkflowService`

Service owning graph workflow execution, scheduling, and durable projection.

```ts cordis-catalog
/**
 * Read projected graph workflow state for a live Session or Agent without side effects.
 * @param target - Agent or Session whose log is folded.
 * @returns the current host projection state.
 */
status(target: Agent | Session): GraphWorkflowProjectionState

/**
 * Start a graph workflow run for one Agent.
 * @param agent - owning live Agent.
 * @param request - bundle ref and optional JSON input.
 * @returns updated projected state.
 */
async start(agent: Agent, request: GraphWorkflowStartRequest): Promise<GraphWorkflowProjectionState>

/**
 * Resume the bound run, resetting wait and retry counters.
 * @param agent - owning live Agent.
 * @param request - optional expected ref and step hint.
 * @returns updated projected state.
 */
async resume(agent: Agent, request: GraphWorkflowResumeRequest = {}): Promise<GraphWorkflowProjectionState>

/**
 * Cancel the bound run and close its binding.
 * @param agent - owning live Agent.
 * @param reason - optional cancellation reason.
 * @returns updated projected state.
 */
async cancel(agent: Agent, reason?: string): Promise<GraphWorkflowProjectionState>

/**
 * Accept a changed graph, re-pin its hash, and continue.
 * @param agent - owning live Agent.
 * @param request - optional replacement bundle ref.
 * @returns updated projected state.
 */
async acceptGraphChange( agent: Agent, request: GraphWorkflowAcceptChangeRequest = {}, ): Promise<GraphWorkflowProjectionState>

/**
 * Record a user's answer to the open human step and re-inject it when ready.
 * @param agent - owning live Agent.
 * @param answer - verbatim user answer.
 * @returns updated projected state.
 */
async humanAnswer(agent: Agent, answer: string): Promise<GraphWorkflowProjectionState>

/**
 * List workspace and skill bundles, including broken entries with errors.
 * @param agent - Agent supplying the workspace and skill scope.
 * @returns ordered listings.
 */
async list(agent: Agent): Promise<GraphWorkflowListing[]>

/**
 * Resolve one bundle ref for a live Agent.
 * @param agent - Agent supplying the workspace and skill scope.
 * @param ref - workflow ref.
 * @returns resolved bundle directory and validated bundle.
 */
async resolve(agent: Agent, ref: string): Promise<{ ref: string; dir: string; slug: string; bundle: GraphWorkflowBundle }>

/**
 * Distill one or more source sessions into a validated `<slug>-draft` bundle.
 * @param agent - calling live Agent owning the workspace and permission policy.
 * @param request - slug, source selection, focus, mode, and cancellation.
 * @returns the committed draft result and validation summary.
 */
async distill(agent: Agent, request: GraphWorkflowDistillRequest): Promise<GraphWorkflowDistillResult>

/**
 * Parse and validate a ref without filesystem access.
 * @param ref - workflow ref.
 * @returns parsed ref.
 */
parseRef(ref: string): GraphBundleRef

/**
 * Format a parsed ref back to its canonical string.
 * @param ref - parsed ref.
 * @returns canonical string.
 */
formatRef(ref: GraphBundleRef): string
```

Types: [Agent](core.zh.md) · [Session](session.zh.md)

Source: [`packages/workflow/graph-workflow/src/index.ts`](../../packages/workflow/graph-workflow/src/index.ts)

<a id="workflow-events"></a>

### `workflow/*` events

<a id="workflowend--emit"></a>

#### `workflow/end` — emit

A graph workflow run settled.

```ts cordis-catalog
/**
 * A graph workflow run settled.
 * @param info - the run's identity snapshot.
 * @param result - settled run outcome.
 * @mode emit
 */
'workflow/end'(info: WorkflowRunInfo, result: WorkflowResultInfo): void
```

Source: [`packages/workflow/graph-workflow/src/workflow-types.ts`](../../packages/workflow/graph-workflow/src/workflow-types.ts)

<a id="workflowlog--emit"></a>

#### `workflow/log` — emit

A graph workflow emitted a progress line.

```ts cordis-catalog
/**
 * A graph workflow emitted a progress line.
 * @param info - the run's identity snapshot.
 * @param message - progress message.
 * @mode emit
 */
'workflow/log'(info: WorkflowRunInfo, message: string): void
```

Source: [`packages/workflow/graph-workflow/src/workflow-types.ts`](../../packages/workflow/graph-workflow/src/workflow-types.ts)

<a id="workflowstart--emit"></a>

#### `workflow/start` — emit

A graph workflow run started.

```ts cordis-catalog
/**
 * A graph workflow run started.
 * @param info - the run's identity snapshot.
 * @mode emit
 */
'workflow/start'(info: WorkflowRunInfo): void
```

Source: [`packages/workflow/graph-workflow/src/workflow-types.ts`](../../packages/workflow/graph-workflow/src/workflow-types.ts)
<!-- END GENERATED cordis-surface -->
