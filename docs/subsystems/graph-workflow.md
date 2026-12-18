# Graph workflow

English | [中文](graph-workflow.zh.md)

The graph workflow service (`ctx.graphWorkflows`) runs data-driven markdown workflow bundles and persists every run transition in the Session log. It is a sibling capability separate from the removed script-workflow engine.

Sources: [`packages/workflow/graph-workflow/src/index.ts`](../../packages/workflow/graph-workflow/src/index.ts) and [`packages/workflow/graph-workflow/src/types.ts`](../../packages/workflow/graph-workflow/src/types.ts).

## Graph workflows

The [graph workflow package](../../packages/workflow/graph-workflow/README.md) is a sibling capability at `ctx.graphWorkflows`: it runs data-driven markdown bundles instead of model-written JavaScript. [dsh-tool-graph-workflow](../../packages/workflow/tool-graph-workflow/README.md) exposes the `workflow_run` and `workflow_distill` tools only while `ctx.graphWorkflows.enabled` is true. Bundles live under `workflows/<slug>` in the Session workspace or in a skill's `workflows/<slug>` directory and declare a `start` step plus per-step frontmatter, `## Next` edges, and an `## Output` JSON Schema subset.

`ctx.graphWorkflows.distill` and `/workflow save <slug> [--raw] [--from ref1,ref2] [--focus <hint>]` distill one or more sessions into `<slug>-draft`. Auto mode resolves the requesting session's explicit non-`off` advisor preset override, then the global `advisor.preset`, calls `ctx.advisor.callAuxiliaryModel` under the shared per-model circuit breaker with one truncation or repair retry, and falls back to deterministic raw segmentation when no preset is configured or synthesis fails. Explicit source sessions are allowed only when their cwd matches the caller or they share a workspace membership with the caller, and `distill.maxSessions` caps the selection. Publication writes `workflow.md`, `steps/*.md`, and `DISTILL_NOTES.md` through `ctx.fs` under the calling session's sandbox policy, rejects an existing draft, and never binds or starts a run. Distillation records no Session events. `/workflow save` runs the same operation as a background `workflow-distill` job when `ctx.commands`, `ctx.jobs`, and a job controller are mounted.

Run transitions are ordinary log-only Session events at the same Session format version: `graph-workflow/run-start`, `step-start`, `step-done`, `step-failed`, `step-rejected`, `run-resumed`, `run-paused`, `graph-change-accepted`, `human-answer`, `human-opened`, `premature-human-output`, and `run-ended`. The host-only `graphWorkflow` projection folds them at any log cut, so no `run.json` or `trace.jsonl` files exist. The driver advances on `agent/turn-stopping`, reads the last JSON block, checks the `graph_hash` pin, and injects steps as `user/message` events whose `graph-workflow` source carries the run, step, attempt, and event kind; retried engine errors are injected verbatim. Human answers arriving before a human step opens are queued and consumed once. The service also emits `workflow/start`, `workflow/log`, and `workflow/end` observer events with contained listener failures counted in `listenerErrors`.

## Error text

Graph workflow failures carry a machine-routable code and prefix the model-visible message with that code. The templates are:

| Code | Message template |
| --- | --- |
| `bad_step` | `bad_step: step "<slug>" does not exist` |
| `not_active` | `not_active: step "<slug>" is not active` |
| `join_waiting` | `join_waiting: step "<slug>" is waiting for branches: <branches>` |
| `schema_mismatch` | `schema_mismatch: step "<slug>" output is missing` or `schema_mismatch: step "<slug>" output is invalid: <problems>` |
| `missing_route` | `missing_route: step "<slug>" output has no route; choose one of: <targets>` |
| `routing_violation` | `routing_violation: step "<slug>" route "<route>" is not one of: <targets>` |
| `missing_reason` | `missing_reason: decision step "<slug>" requires a reason` |
| `graph_changed` | `graph_changed: workflow graph changed since run start (expected <hash>, current <hash or invalid>)` |
| `invalid_user_quote` | `invalid_user_quote: user answer does not contain the required quote "<quote>"` |
| `step_rejected` | `step_rejected: <cause>` |
| `distill_bad_slug` | `distill_bad_slug: slug must be kebab-case matching [a-z0-9-], starting with a letter or digit, at most <max> characters` |
| `distill_exists` | `distill_exists: draft already exists: <path> — pick another slug or delete it first` |
| `distill_empty` | `distill_empty: no distillable phases found (no genuine user turns with work in selected sessions)` |
| `distill_source_not_found` | `distill_source_not_found: session "<id>" not found: <reason>` or `distill_source_not_found: session query is unavailable for cross-session distillation` |
| `distill_source_forbidden` | `distill_source_forbidden: session "<id>" is outside the calling session's workspace or cwd` |
| `distill_invalid_envelope` | `distill_invalid_envelope: <errors>` |
| `distill_write_failed` | `distill_write_failed: <reason>` |

A step whose retry ceiling is exhausted closes as failed with the exact reason `engine rejected output`. Registry refusals use `bad_ref`, `not_found`, and `bundle_invalid` with the same code-prefix format. Distillation-specific failures use `DistillWorkflowErrorCode` with the same code prefix, while invalid distillation arguments and configuration use the existing `invalid_args` graph code.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Agent](core.md) · [Session](session.md)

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
