# Workflow

English | [中文](workflow.zh.md)

The workflow seam lets an agent run a model-written orchestration SCRIPT that starts subagents. Like [subagent](subagent.md) it is **one optional capability**, not part of the agent loop, so its types and operations live here rather than in [core.md](core.md). Like bash, it permits ONE engine implementation per context to provide `ctx.workflowEngine`; there is no named-provider registry (a second engine replaces the first through plugin configuration rather than running beside it).

Service Definition: [dsh-workflow](../../packages/workflow/workflow) (`ctx.workflowEngine` and the vocabulary below). [dsh-workflow-ptc](../../packages/workflow/workflow-ptc) executes the VM and helpers through the shared Node PTC process runtime under the calling Session's file policy. The consumers are [dsh-tool-workflow](../../packages/workflow/tool-workflow) and the opt-in [dsh-tool-ralph](../../packages/experimental/tool-ralph). The [`dsh-workflow-ptc` README](../../packages/workflow/workflow-ptc/README.md) owns execution choices; the [dynamic-workflows reference](../../packages/workflow/workflow/README.md) owns script semantics.

Sources: browser-safe vocabulary in [`packages/workflow/workflow/src/types.ts`](../../packages/workflow/workflow/src/types.ts), Host request and live-run handles in [`runtime-types.ts`](../../packages/workflow/workflow/src/runtime-types.ts).

## The start request

What a caller asks for when starting a run. The ordinary workflow tool builds this from the model's `{ script, meta, args }` call plus the calling agent; specialized consumers may also select one engine-wide `subagentProvider` and lower `maxTotalAgents` for the run, but the script cannot observe or replace either policy. `meta` and `args` are plain JSON DATA (the engine validates `meta` against its schema and rejects loud BEFORE anything runs — no script text is ever evaluated to obtain it). `parent` is REQUIRED — every child the script starts is attributed to it, and cwd, lineage, and depth pass through the [subagent seam](subagent.md).

```ts type-equiv
/**
 * What a caller asks for when starting a workflow run. `meta` and `args` are
 * plain JSON data by the seam contract. `parent` is required because every
 * `agent()` spawned by the script is attributed to that live Agent.
 */
interface WorkflowStartRequest {
  /** The plain-JS script body (top-level await allowed; ends with `return <json-value>`). */
  script: string
  /** The workflow's identity block, as plain JSON data (shape-validated by the engine). */
  meta: WorkflowMeta
  /** Optional input exposed verbatim to the script as the `args` global. */
  args?: unknown
  /** Optional engine-wide child-provider override for this run. */
  subagentProvider?: string
  /** Optional per-run total-child ceiling. */
  maxTotalAgents?: number
  /** The agent on whose behalf the run executes (parent of every child). */
  parent: Agent
  /** Cancels the run when aborted. */
  signal?: AbortSignal
}
```

## The workflow's identity: `WorkflowMeta`

The identity block carried as data on the start request (the tool's `meta` parameter; the field vocabulary matches the Claude Code dynamic-workflows meta block). `phases` is progress vocabulary only: `phase()` calls match titles for observers; no execution structure is implied.

```ts type-equiv
/**
 * The script's identity block, provided as plain JSON data alongside the
 * script body (the model-facing tool carries it as its `meta` parameter) and
 * validated by the engine before the body runs. `name`/`description` are
 * required; the rest is optional annotation. The field vocabulary matches the
 * Claude Code dynamic-workflows meta block.
 */
interface WorkflowMeta {
  /** Short kebab-case workflow name (display + persistence key). */
  name: string
  /** One-line description of what the workflow does. */
  description: string
  /** Optional guidance on when this workflow applies (shown in listings). */
  whenToUse?: string
  /** Optional phase declarations matched by `phase()` calls. */
  phases?: WorkflowPhase[]
}
```

## The terminal result: `WorkflowResult`

The outcome of one run, resolved by `WorkflowRun.result`. `value` is the script's materialized return value — plain host-realm JSON data (`null` when the script returned nothing) — meaningful only for `completed`. `stopReason` is a CLOSED union (engine-owned; consumers may exhaust it): `completed` | `cancelled` | `error`. A non-`completed` reason carries the failure in `error`, and the consumer maps it to an `isError` tool result rather than reporting partial output as success.

```ts type-equiv
/**
 * The outcome resolved by a live workflow run. `value` is
 * the script's materialized return value (plain host-realm JSON data; `null`
 * when the script returned `undefined`) — meaningful only for `completed`.
 * A non-`completed` reason carries the failure in `error`; the consumer maps
 * it to an `isError` tool result rather than reporting partial output.
 */
interface WorkflowResult {
  /** The script's return value (host JSON data; `null` for no return). */
  value: unknown
  /** Why the run settled. */
  stopReason: WorkflowStopReason
  /** The failure message (present iff `stopReason` is not `completed`). */
  error?: string
  /**
   * The code of the fatal {@link WorkflowError} that ended an `error` run;
   * absent when the script's own exception or the engine runtime ended it.
   */
  errorCode?: WorkflowErrorCode
  /**
   * How many `agent()` calls the run accepted over its whole lifetime. On a
   * graceful settlement this is the script-side count (calls still queued for
   * a concurrency slot included); on a termination path (cancellation or
   * process failure) it degrades to the host-observed count — calls queued
   * inside a terminated script are unknowable then.
   */
  agentsStarted: number
}
```

## A live run: `WorkflowRun`

The consumer awaits `result`, may `cancel` during execution, and must `dispose` on every path. `result` never rejects: script failure resolves with `stopReason: 'error'`, and cancellation with `'cancelled'`. The PTC engine has no overall elapsed deadline; it immediately aborts the managed process when cancelled. Disposal awaits process and child cleanup under their provider contracts, without an independent workflow cleanup deadline.

```ts type-equiv
/**
 * Holder-owned live workflow. `result` never rejects; consumers may cancel
 * and must call idempotent `dispose()` to await script and child quiescence.
 */
interface WorkflowRun {
  readonly id: WorkflowRunId
  /** The validated meta block available before the script body runs. */
  readonly meta: WorkflowMeta
  readonly result: Promise<WorkflowResult>
  /** Cancel the run and its children. */
  cancel(reason?: string): void
  /** Cancel if needed and await script and child cleanup. */
  dispose(): Promise<void>
}
```

## Failure discipline: `WorkflowError.fatal`

Hook misuse inside a script — bad arguments, unknown/deferred `agent()` options, a schema outside the [structured-output subset](../../packages/core/tools/README.md), a tripped cap, a seam start failure, cancellation — throws a `WorkflowError` with `fatal: true`. The `parallel()`/`pipeline()` combinators RE-THROW fatal errors instead of mapping the item to `null`: a typo'd option must kill the script loudly, never dissolve into something that reads as an ordinary child failure. The per-item `null` is reserved for child-run failures (a non-`completed` stop reason) and ordinary in-stage script errors. When a fatal error ends a run, the engine reports its code as `WorkflowResult.errorCode`, and the `workflow` tool fails with that code, such as `AGENT_CAP`; a run that settled as `error` without one (the script's own exception or an engine runtime failure) fails with `RUN_FAILED`, and one that settled as `cancelled` with `CANCELLED`; when the calling step itself was aborted, the tool runtime's `AbortError` `ABORTED` result applies instead.

## Events

The `workflow/*` events (`workflow/start`, `workflow/phase`, `workflow/log`, `workflow/agent-start`, `workflow/agent-end`, `workflow/end` — see the [events catalog](#cordis-surface)) are **observe-only** emits carrying DATA SNAPSHOTS: every payload starts with `WorkflowRunInfo` (id + meta), never the live `WorkflowRun`, so a subscriber cannot gain `cancel`/`dispose`, and `workflow/end` deliberately omits the result value (a listener observing outcomes must not receive a mutable alias of the caller's result). Every emit is per-listener contained — a throwing subscriber is logged, never propagated, and cannot starve the listeners registered after it — and every listener receives its own payload clone, so mutating it corrupts neither the engine nor other listeners; the containment mirrors `subagent/start`/`subagent/end`.

## Durable Chat records

The top-level `dsh-tool-workflow` consumer projects display facts into its calling parent Session without changing execution ownership. It writes `tool-workflow/run-start` after a run is accepted, pairs member start and end by `runId + seq`, and writes `tool-workflow/run-end` only after the result is known and disposal reaches quiescence. Nested transport calls write no record. The first append failure disables later writes for that run, so the log remains empty or a legal continuous prefix and the tool result is unchanged.

The record protocol allows one start per run, positive unique member sequences, paired member endings, no run ending with open members, and no updates after the run ending. A missing member ending or run ending at the log tail is valid interruption evidence rather than corruption.

`dsh-client-ui-workflow-run` folds the four events through the Conversation Node engine into one `workflow-run` Chat node anchored at the run-start sequence, after the original workflow tool node. Phase groups come only from actual member starts and preserve exact strings, including the distinction between an omitted phase and `''`. Closed Locations turn missing terminal facts into interrupted presentation. The [UI package README](../../packages/client/ui-workflow-run/README.md) owns disclosure, status, and same-parent local navigation behavior.

## Graph workflows

The [graph workflow package](../../packages/workflow/graph-workflow/README.md) is a sibling capability at `ctx.graphWorkflows`, separate from `ctx.workflowEngine`: it runs data-driven markdown bundles instead of model-written JavaScript. [dsh-tool-graph-workflow](../../packages/workflow/tool-graph-workflow/README.md) exposes the `workflow_run` and `workflow_distill` tools only while `ctx.graphWorkflows.enabled` is true. Bundles live under `workflows/<slug>` in the Session workspace or in a skill's `workflows/<slug>` directory and declare a `start` step plus per-step frontmatter, `## Next` edges, and an `## Output` JSON Schema subset.

`ctx.graphWorkflows.distill` and `/workflow save <slug> [--raw] [--from ref1,ref2] [--focus <hint>]` distill one or more sessions into `<slug>-draft`. Auto mode resolves the requesting session's explicit non-`off` advisor preset override, then the global `advisor.preset`, calls `ctx.advisor.callAuxiliaryModel` under the shared per-model circuit breaker with one truncation or repair retry, and falls back to deterministic raw segmentation when no preset is configured or synthesis fails. Explicit source sessions are allowed only when their cwd matches the caller or they share a workspace membership with the caller, and `distill.maxSessions` caps the selection. Publication writes `workflow.md`, `steps/*.md`, and `DISTILL_NOTES.md` through `ctx.fs` under the calling session's sandbox policy, rejects an existing draft, and never binds or starts a run. Distillation records no Session events. `/workflow save` runs the same operation as a background `workflow-distill` job when `ctx.commands`, `ctx.jobs`, and a job controller are mounted.

Run transitions are ordinary log-only Session events at the same Session format version: `graph-workflow/run-start`, `step-start`, `step-done`, `step-failed`, `step-rejected`, `run-resumed`, `run-paused`, `graph-change-accepted`, `human-answer`, `human-opened`, `premature-human-output`, and `run-ended`. The host-only `graphWorkflow` projection folds them at any log cut, so no `run.json` or `trace.jsonl` files exist. The driver advances on `agent/turn-stopping`, reads the last JSON block, checks the `graph_hash` pin, and injects steps as `user/message` events whose `graph-workflow` source carries the run, step, attempt, and event kind; retried engine errors are injected verbatim. Human answers arriving before a human step opens are queued and consumed once. The service also emits the existing `workflow/start`, `workflow/log`, and `workflow/end` observer events with contained listener failures counted in `listenerErrors`.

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

<a id="ctxworkflowengine--workflowengine-abstract-seam"></a>

### `ctx.workflowEngine` — `WorkflowEngine` (abstract seam)

Workflow Service Definition contract. Invalid requests throw before publication; a live run is holder-owned, its result never rejects, and disposal waits for script and child cleanup. Lifecycle listener failures are contained, and `workflow/end` fires exactly once as the result settles.

```ts cordis-catalog
/**
 * Parse and execute a workflow script.
 * @param request - the script, its `args`, the parent agent, and an
 *   optional cancel signal.
 * @returns the live run; its `result` resolves when the script settles.
 */
abstract start(request: WorkflowStartRequest): WorkflowRun
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflow-events"></a>

### `workflow/*` events

<a id="workflowagent-end--emit"></a>

#### `workflow/agent-end` — emit

One `agent()` call settled (clean result, child failure, or run cancellation). Paired with Events['workflow/agent-start'] by `agent.seq`, exactly once per started call on every stop path — on an engine termination path the end is engine-synthesized with outcome `'cancelled'`.

```ts cordis-catalog
/**
 * One `agent()` call settled (clean result, child failure, or run
 * cancellation). Paired with {@link Events['workflow/agent-start']} by
 * `agent.seq`, exactly once per started call on every stop path — on an
 * engine termination path the end is
 * engine-synthesized with outcome `'cancelled'`.
 * @param info - the run's identity snapshot.
 * @param agent - the call identity plus its outcome.
 * @mode emit
 */
'workflow/agent-end'(info: WorkflowRunInfo, agent: WorkflowAgentEndInfo): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowagent-start--emit"></a>

#### `workflow/agent-start` — emit

One `agent()` call established a published child run. Paired with Events['workflow/agent-end'] by `agent.seq`. A call that never receives a published run from the provider emits neither event in this pair.

```ts cordis-catalog
/**
 * One `agent()` call established a published child run. Paired with
 * {@link Events['workflow/agent-end']} by `agent.seq`. A call that never
 * receives a published run from the provider emits neither
 * event in this pair.
 * @param info - the run's identity snapshot.
 * @param agent - the call's sequence number, label, phase, and child id.
 * @mode emit
 */
'workflow/agent-start'(info: WorkflowRunInfo, agent: WorkflowAgentInfo): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowend--emit"></a>

#### `workflow/end` — emit

A workflow run settled (any stop reason). Fired when WorkflowRun.result resolves. Paired with Events['workflow/start'].

```ts cordis-catalog
/**
 * A workflow run settled (any stop reason). Fired when
 * {@link WorkflowRun.result} resolves. Paired with
 * {@link Events['workflow/start']}.
 * @param info - the run's identity snapshot.
 * @param result - the outcome data (stop reason, error, agent count) —
 *   deliberately WITHOUT the result value (see {@link WorkflowResultInfo}).
 * @mode emit
 */
'workflow/end'(info: WorkflowRunInfo, result: WorkflowResultInfo): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowlog--emit"></a>

#### `workflow/log` — emit

The script emitted a narration line (a `log(message)` call).

```ts cordis-catalog
/**
 * The script emitted a narration line (a `log(message)` call).
 * @param info - the run's identity snapshot.
 * @param message - the logged message, verbatim.
 * @mode emit
 */
'workflow/log'(info: WorkflowRunInfo, message: string): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowphase--emit"></a>

#### `workflow/phase` — emit

The script entered a phase (a `phase(title)` call) — progress grouping for observers; no execution semantics.

```ts cordis-catalog
/**
 * The script entered a phase (a `phase(title)` call) — progress grouping
 * for observers; no execution semantics.
 * @param info - the run's identity snapshot.
 * @param title - the phase title, verbatim.
 * @mode emit
 */
'workflow/phase'(info: WorkflowRunInfo, title: string): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)

<a id="workflowstart--emit"></a>

#### `workflow/start` — emit

A workflow run started — the script's meta block validated, the body about to execute. Paired with Events['workflow/end'].

```ts cordis-catalog
/**
 * A workflow run started — the script's meta block validated, the body
 * about to execute. Paired with {@link Events['workflow/end']}.
 * @param info - the run's identity snapshot (id + meta).
 * @mode emit
 */
'workflow/start'(info: WorkflowRunInfo): void
```

Source: [`packages/workflow/workflow/src/index.ts`](../../packages/workflow/workflow/src/index.ts)
<!-- END GENERATED cordis-surface -->
