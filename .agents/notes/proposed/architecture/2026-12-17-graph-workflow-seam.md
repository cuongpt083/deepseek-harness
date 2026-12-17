# Agent Note: Graph workflow seam

Status: proposed

English | [中文](2026-12-17-graph-workflow-seam.zh.md)

## Problem

The v1 coworker plan adds graph-shaped workflows whose steps, joins, decisions, human gates, and resume state are driven by code and persisted in the Session. The existing `ctx.workflowEngine` seam runs model-authored JavaScript orchestration scripts and owns script execution, subagent fan-out, and `workflow/*` progress events. Folding a second, data-driven state machine into that service would mix two different lifecycles, persistence models, and failure semantics, and would force script-engine changes for a capability that does not execute scripts.

## Proposal

Add `@deepseek-ai/dsh-graph-workflow` in `packages/workflow/graph-workflow` as a sibling service exposed at `ctx.graphWorkflows`, plus `@deepseek-ai/dsh-tool-graph-workflow` for the model-facing `workflow_run` tool. Keep `ctx.workflowEngine` unchanged. The graph service owns a pure state machine, the bundle format and validator, `graph_hash` pinning, the workspace/skill registry, durable run state, and the agent-lifecycle driver. It reuses the existing `workflow/*` observer events and `ctx.jobs` job kind rather than defining a competing progress vocabulary.

### Ownership and boundaries

- `format.ts` parses `workflow.md` and `steps/*.md` (frontmatter, `## Next`, `## Output`) and validates blocking errors, warnings, and strict mode.
- `engine.ts` is pure: activation, join evaluation, step completion, `graph_hash`, retries, and failure propagation run without I/O and reject invalid transitions before mutating state.
- `registry.ts` resolves `<slug>` and `skill:<skill>/<slug>`, prefers workspace bundles over packaged skill bundles, rejects hidden directories, and still lists broken bundles with their error.
- `projection.ts` folds `graph-workflow/*` log-only Session events into the bound run; `driver.ts` reads and writes that state through `agent/turn-stopping`, `agent.inject()`, `agent.steer()`, and the tool surface.
- `ctx.jobs` receives a `graph-workflow` job kind while a run is active when that registry is mounted.

### Durable state and model-visible input

Every run and binding transition is an ordinary log-only Session event (`graph-workflow/run-start`, `step-start`, `step-done`, `step-failed`, `step-rejected`, `run-resumed`, `run-paused`, `graph-change-accepted`, `human-answer`, `human-opened`, `premature-human-output`, `run-ended`). The host-only `graphWorkflow` projection reconstructs the full run at every cut, so no `run.json` or `trace.jsonl` file remains. Every injected or reloaded step and engine error is a logged `user/message` with a `graph-workflow` source carrying the run, step, attempt, and kind, satisfying reconstructability for M6 and M7.

The new event types are ordinary log-only additions at the same Session format version. Logs without them behave exactly as before; older readers refuse a log containing one before execution or tail repair; the implementation PR records that same-version decision and refreshes the persistence catalog and both SDK expected outputs.

### Driver integration

`agent/turn-stopping` is serial and has no `next()`: the listener reads the last JSON block, checks the graph pin, advances the pure engine, appends the durable event, and calls `agent.steer()` with a sourced user message to continue. `agent.inject()` delivers the next step into the following request. `agent/pre-step` only observes the batch to confirm the injected step is present; it never rewrites claimed input. A user answer that arrives before a `human` step opens is stored by `graph-workflow/human-answer` and consumed exactly once.

## Alternatives considered

**Add graph workflows inside `ctx.workflowEngine`.** The script engine owns process execution, subagent throttling, and script-result materialization. Sharing one service would couple the data-driven state machine to runtime resources it never uses and would make either feature's lifecycle changes affect the other.

**Persist runs in workspace files like the original.** Atomic replacement without fsync and two files (`run.json`, `trace.jsonl`) cannot share one crash cut. Session events already provide one ordered durable source and projection replay, so files would create a second truth.

**Define a new progress event family.** Observers and job surfaces already consume `workflow/start`, `workflow/log`, and `workflow/end`. Emitting the same payload shapes through the existing event names keeps UI and diagnostics consumers working without a parallel vocabulary.

## Acceptance criteria

- AC-40 through AC-53 (except distill AC-50) pass with unit, property, and snapshot coverage.
- A run state rebuilt from a truncated `graph-workflow/*` log matches every valid prefix and never loses a completed step.
- `workflow_run` starts, resumes, cancels, reports status, answers human gates, and accepts graph changes only when `graphWorkflows.enabled` is true.
- Unloading the plugin cancels timers and active jobs, releases the binding surface, and leaves the Session log readable.

## Risks

Session logs now carry run control and step state, so new event types must be acknowledged in the persistence catalog in the same PR that declares them. The tool becomes model-visible only when the capability is enabled; a misconfigured profile that enables the tool without the service must fail at load. Large step outputs and user answers need size bounds from `Config` to avoid unbounded log growth.
