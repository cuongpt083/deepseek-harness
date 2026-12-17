---
description: "The model-facing workflow_run tool for starting, controlling, and answering graph workflows."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-graph-workflow

English | [中文](README.zh.md)

## Summary

`dsh-tool-graph-workflow` exposes the model-facing `workflow_run` tool while `ctx.graphWorkflows.enabled` is true. It starts, inspects, resumes, cancels, accepts changed graphs, and queues human answers for the single graph workflow bound to the calling Session. The tool registers nothing when the capability is disabled; loading the package without the graph workflow service fails at load.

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

### Calling the tool

`workflow_run` takes an optional `action` (default `start`), optional `ref`, optional `input`, and optional `reason`:

- `start` begins the bundle named by `ref`; `input` becomes the workflow input, and injected step messages begin the run.
- `resume` requires `ref` matching the active binding and resets waiting, retry, and turn counters.
- `cancel` closes the bound run; `reason` defaults to `cancelled by user`.
- `status` returns the Session's projected run state without writing events.
- `accept_graph_change` re-pins the bundle on disk after a `graph_changed` rejection and continues.
- `human_answer` queues the answer carried by `input` (or `reason` when `input` is omitted) for exactly one human step; answers arriving before the step opens are retained until it opens.

Every result is rendered as plain text containing the action header followed by the projected run state JSON, capped at `maxResultChars` characters with a truncation notice. Tool errors retain the graph workflow error code and exact message (for example `run ... still active` or `ref is required for action start`).

### Config

| Field | Default | Meaning |
|---|---|---|
| `toolName` | `workflow_run` | The model-facing tool name to register. |
| `maxResultChars` | `50000` | Character ceiling for the rendered result text. |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-graph-workflow) is the exhaustive source for every accepted field and range.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The plugin injects `tools` and `graphWorkflows`. When the service's `enabled` flag is false, `apply` returns without registering anything, so default profiles keep their tool catalog unchanged. Every action validates required fields in `execute`, resolves the calling agent from the tool runtime, delegates to the graph workflow service, and renders the resulting projection as capped JSON text.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin name/inject/Config, tool registration, parameter validation, rendering |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Graph workflow service](../graph-workflow/README.md) — durable events, projection, registry, and driver.
- [Workflow subsystem](../../../docs/subsystems/workflow.md) — workflow contracts and events.
- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-graph-workflow) — the exact schema the model receives.
- [Group map](../README.md) — workflow packages.

-----

<a id="model-experience"></a>
## Model Experience

### `workflow_run` tool

#### What the model sees

While `graphWorkflows.enabled` is true, every parent request receives the `workflow_run` tool schema documented in the generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-graph-workflow): the action enum, optional ref, input, and reason fields, and the description explaining each action and the step-result JSON protocol. Each call returns a text result with the action header and the projected run state; step prompts themselves arrive from `dsh-graph-workflow` as sourced user messages.

#### Token effect

Fixed tool-schema tokens on every request while enabled, plus one capped result text per call (at most `maxResultChars` characters). Step prompt tokens are owned by `dsh-graph-workflow`.

#### KV Cache effect

The tool schema is stable across requests while enabled, so it preserves earlier prompt prefixes. Tool calls and results append to history normally; a result truncated at `maxResultChars` includes the notice inside the appended result text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No separate management command** — start, status, resume, cancel, graph-change acceptance, and human answers all share the `workflow_run` tool.
- **One bound run per Session** — a second `start` fails with `run ... still active` rather than queuing.
- **Tool hidden when disabled** — enabling the graph workflow service is required before the tool accepts calls; the package fails to load without that service.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Deferred directions: a dedicated management command surface remains unnecessary while the tool covers every operation.

</details>
