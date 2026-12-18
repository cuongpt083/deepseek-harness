---
description: "Graph workflow service: bundle format, pure state machine, durable Session projection, registry, and agent-lifecycle driver."
kind: "package-reference"
---

# @deepseek-ai/dsh-graph-workflow

English | [中文](README.zh.md)

## Summary

`dsh-graph-workflow` runs data-driven graph workflows: markdown bundles declare steps, joins, decisions, human gates, and end states, while this service owns parsing, validation, `graph_hash` pinning, workspace and skill lookup, durable Session events, the agent-lifecycle driver, and draft distillation with `/workflow save`. Runs are rebuilt from session events rather than workspace files, so every completed step survives a crash cut and resume never re-runs a done step. The service registers at `ctx.graphWorkflows` and stays off unless `enabled` is true.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Bundles and validation

A bundle is a directory with `workflow.md` and `steps/<slug>.md`. `workflow.md` frontmatter declares `start` (a wikilink such as `[[plan]]`), optional `name`, `description`, and `max_events`. Each step frontmatter declares `type` (`task`, `decision`, `parallel`, `join`, `human`, or `end`), optional `title`, `max_attempts` (default 10), `on_fail` (`abort` or `continue`), and optional `user_quote` for human gates. An `## Next` section lists `[[slug]]` edges with optional `— when: <condition>`, and an `## Output` section carries a JSON Schema using the supported subset (`type`, `required`, `properties`, `enum`, `items`, `additionalProperties: false`).

Blocking errors refuse a run: missing or dangling `start`, unknown step type, invalid `on_fail`, invalid schema syntax, dangling edges, `end` with outgoing edges, a decision with fewer than two edges, a route enum value outside the edges, or a parallel step with fewer than two branches. Warnings cover missing decision `when`, multiple edges on task/human/join steps, non-end steps without edges, unreachable steps, and cycles containing two joins. `strict: true` promotes missing decision schemas and edges outside the route enum to errors.

The graph pin hashes `start`, `max_events`, and each step's `type`, `on_fail`, `max_attempts`, edges with `when`, and schema; prose and titles do not affect it. A changed hash rejects completion with `graph_changed` until `accept_graph_change` or resume accepts the new graph.

### Operations and durable state

`ctx.graphWorkflows.start(agent, { ref, input? })` starts the single run bound to the Session, `resume` resets waiting, retry, and turn counters without re-running `done` steps, `cancel` closes the run as `cancelled`, `acceptGraphChange` re-pins a changed bundle, `humanAnswer` queues a user answer for exactly one human step, `status` reads the projection without side effects, and `list` enumerates workspace and skill bundles including broken entries with their errors. Refs are `<slug>` under `workflowsRoot` or `skill:<skill>/<slug>` under `<skill>/<subdir>/<slug>`. The workspace lookup wins for the same workspace; hidden directories and path traversal are rejected. Run ids combine a timestamp, process id, and UUID.

Every run transition is a log-only `graph-workflow/*` Session event (`run-start`, `step-start`, `step-done`, `step-failed`, `step-rejected`, `run-resumed`, `run-paused`, `graph-change-accepted`, `human-answer`, `human-opened`, `premature-human-output`, `run-ended`). The host-only `graphWorkflow` projection folds those events at any cut; logs without them keep their old behavior. Step prompts, retried engine errors, and answered human steps are durable `user/message` events whose `graph-workflow` source carries the run, step, attempt, and event kind.

The driver listens on `agent/turn-stopping`, reads the last JSON block from the turn's assistant text, validates the schema and route, applies the pure engine transition, appends durable events, and steers the next step. `agent.inject()` delivers step context into the following request without closing the turn; `agent/pre-step` only observes claimed user answers for an open human gate and records `human-answer`. Step retries re-inject the exact engine error verbatim until `maxRejections` is exhausted, when the step fails with `engine rejected output`. Reaching `maxTurns` pauses for resume.

### Distillation and `/workflow save`

`ctx.graphWorkflows.distill(agent, { slug, sessions?, focus?, mode?, signal? })` and the model-facing `workflow_distill` tool distill one or more source sessions into `<slug>-draft` under `workflowsRoot`. Omitting `sessions` uses the caller; explicit refs accept `current`, `this`, or `self` and other session ids whose header cwd matches the caller or that share a workspace with the caller. `mode: 'raw'` renders deterministic phases from genuine user turns; `mode: 'auto'` resolves the caller's explicit non-`off` advisor preset override, then the global `advisor.preset`, calls `ctx.advisor.callAuxiliaryModel` under the shared per-model circuit breaker with one truncation or repair retry, and falls back to raw segmentation when no preset is configured or synthesis fails. The draft is validated before publication, never overwrites an existing `<slug>-draft`, never registers or starts a run, and records no new Session events. Publication writes `workflow.md`, `steps/*.md`, and `DISTILL_NOTES.md` through `ctx.fs` under the calling session's sandbox policy. `/workflow save <slug> [--raw] [--from ref1,ref2] [--focus <hint>]` runs the same operation as a background `workflow-distill` job when `ctx.commands`, `ctx.jobs`, and a job controller are mounted.

### Config

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Enables the driver, the `workflow_run` and `workflow_distill` tools, and `/workflow save`. |
| `workflowsRoot` | `workflows` | Relative workspace root for bundles; must not be empty, absolute, or contain `..`. |
| `maxTurns` | `200` | Maximum injected step announcements per run before `max_turns` pause. |
| `maxRejections` | `3` | Rejected model outputs allowed per step before failing closed. |
| `strict` | `false` | Treat missing decision schemas and edges outside the route enum as errors. |
| `defaultMaxEvents` | `1000` | `max_events` used when a bundle omits it. |
| `defaultMaxAttempts` | `10` | `max_attempts` used when a step omits it. |
| `defaultStepTimeoutSeconds` | `0` | Safety timeout field; `0` means no per-step deadline. |
| `skillBundleSubdir` | `workflows` | Directory inside a skill that holds its bundle subdirectories. |
| `distill` | defaults | Nested distillation limits (`maxSessions`, `maxTokens`, `timeoutSeconds`, transcript/tool-result budgets, `maxAttempts`, `maxSlugLength`, `wastedIdsLimit`) and `commandEnabled`; the configuration catalog lists every field and range. |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-graph-workflow) is the exhaustive source for every accepted field and range.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The package separates a pure engine from I/O and lifecycle. `format.ts` parses markdown bundles and computes the pin; `engine.ts` validates every transition before mutating cloned state; `registry.ts` resolves refs and lists broken bundles; `projection.ts` folds durable events into one host-only state; `driver.ts` drives the agent loop and job lifecycle. The service reuses `workflow/start`, `workflow/log`, and `workflow/end` observer events without touching `ctx.workflowEngine`.

### Lifecycle and containment

The service registers the `graphWorkflow` projection (state version 1) and event listeners in `Service.init`. One Agent has at most one bound run; mutations serialize per Agent. `workflow/*` listener throws and async rejections are contained per listener, logged, and counted in `listenerErrors`. Active runs register as a `graph-workflow` job when `ctx.jobs` is available; plugin unload settles active jobs and leaves Session logs readable.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `GraphWorkflowService`, config validation, projection and listener wiring |
| [`src/types.ts`](src/types.ts) | Session event payloads, `graph-workflow` message source, engine and projection shapes |
| [`src/format.ts`](src/format.ts) | Bundle parser, validator, strict mode, canonical `graph_hash`, filesystem loader |
| [`src/engine.ts`](src/engine.ts) | Pure state machine, join evaluation, schema validation, failure policies |
| [`src/registry.ts`](src/registry.ts) | Ref parsing, workspace/skill resolution, broken-bundle listing, run id minting |
| [`src/projection.ts`](src/projection.ts) | Host-only fold of `graph-workflow/*` events |
| [`src/driver.ts`](src/driver.ts) | Turn-stopping driver, prompt delivery, retries, human gates, jobs |
| [`src/distill-config.ts`](src/distill-config.ts) | Nested distillation config schema, defaults, and load-time validation |
| [`src/distill.ts`](src/distill.ts) | Pure slug, segmentation, raw rendering, evidence serialization, envelope validation, and prompt builders |
| [`src/distill-run.ts`](src/distill-run.ts) | Session source authorization, LLM synthesis with fallback, sandbox-aware draft publication, and `/workflow save` job command |
| [`src/prompt.ts`](src/prompt.ts) | Stable step prompt rendering, JSON extraction, quote normalization |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Workflow subsystem](../../../docs/subsystems/graph-workflow.md) — the existing script engine and the graph workflow contract.
- [Graph workflow seam Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-graph-workflow-seam.md) — why this is a sibling seam.
- [Graph workflow tool](../tool-graph-workflow/README.md) — the model-facing `workflow_run` surface.
- [Group map](../README.md) — workflow packages.

-----

<a id="model-experience"></a>
## Model Experience

### Injected step messages

#### What the model sees

Each activated step is delivered as a `user/message` with source kind `graph-workflow`, carrying the run id, step slug, attempt, and event kind (`step`, `engine-error`, or `user-answer`). The message contains the workflow name, run id, attempt, workflow input JSON, step slug and type, step prose, human-gate rules and user answer when applicable, required route choices for multi-edge steps, the previous engine rejection verbatim on retry, and the output schema plus a generated example. A retried rejection reuses the exact `step-rejected` message text.

#### Token effect

Conditional on an active run: one user message per step announcement, retry, or answered human step. Each message includes the workflow input and step prose; retries add the verbatim rejection text and schema example.

#### KV Cache effect

Append-only for new step announcements and retries within a turn; resuming or accepting a changed graph appends a fresh step message rather than rewriting earlier messages. The workflow input and step prose are deterministic for the same run and step, so repeated prefix content remains cacheable unless a new step or error message is appended.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No WebUI or multi-process run control** — operations are Host-side tool/service calls only; a browser UI and cross-process coordination are outside v1.
- **No per-step deadline enforcement** — `defaultStepTimeoutSeconds` is accepted configuration with a `0` default, but no wall-clock step deadline is enforced.
- **Workspace and skill files are local** — bundle reads use the Host filesystem; remote execution-host bundle directories are not resolved.
- **One run per Session** — starting another run while one is bound is rejected rather than queued.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Deferred directions: WebUI run views; per-step timeout enforcement; remote execution-host bundles.

</details>
