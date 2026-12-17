---
description: "Model-facing mark_context_wasted tool over the wasted-context service."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-context-wasted

English | [中文](README.zh.md)

## Summary

`dsh-tool-context-wasted` registers the model-facing `mark_context_wasted` tool only while `ctx.contextWaste.enabled` is true. The tool resolves recent or explicit tool call/result ids through the wasted-context service, records one durable `context/wasted` mark, and returns a short count note. An empty selection or no matching ids returns the model error code `context_wasted_empty`. The base bundle ships a disabled row beside the service row.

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

Mount the plugin beside `ctx.tools` and `ctx.contextWaste`. `Config` accepts `toolName` (default `mark_context_wasted`). When the service is disabled the plugin registers nothing, so the tool disappears from the catalog.

### Arguments and results

The tool accepts `{ recent?: integer 1..50, ids?: string[], reason?: string }`; at least one of `recent` or `ids` must identify a current tool result. Explicit `ids` are decimal Session sequence numbers naming current tool results or tool calls. A successful call returns `Marked N context item(s) as wasted` plus the trimmed reason when supplied. Invalid ranges return the tool argument error; empty or unmatched selections return `context_wasted_empty` with the same machine-routable code.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

`src/index.ts` checks `ctx.contextWaste.enabled` during plugin application and registers one `defineTool` definition through `ctx.tools.register`. Tool arguments are delegated to `ctx.contextWaste.mark`, which performs surface validation, deduplication, event logging, and cap enforcement. Presentation uses the generic card with a stable title.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Tool registration, schema, description, presentation, and delegation |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-context-wasted) — the full `mark_context_wasted` schema and description.
- [Context wasted service](../context-wasted/README.md) — event vocabulary, cap, and cold-cache drop rule.
- [Context keep-warm subsystem](../../../docs/subsystems/context-keepwarm.md) — service and event semantics.

-----

<a id="model-experience"></a>
## Model Experience

### Tool `mark_context_wasted`

#### What the model sees

The tool schema documented in the generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-context-wasted) when the capability is enabled; it is absent from the catalog while `contextWaste.enabled` is false. Each successful call returns one short text note naming the number of marked items and the optional reason, and each failure returns `Error: <message>` carrying `context_wasted_empty` when nothing matched.

#### Token effect

One bounded tool call and short text result per invocation; the mark event itself adds no model tokens. Dropped pairs reduce later request tokens when the cache is cold, as documented by the context-wasted service.

#### KV Cache effect

The tool call and its result append after the existing history, preserving the prior prefix. The cold-cache pair drops driven by later marks invalidate cache reuse only from the earliest dropped pair onward.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No tool visibility while disabled** — the package registers nothing when `contextWaste.enabled` is false; enable the service row first.
- **Ids are surface sequence numbers** — ids from compacted or replaced surfaces and unknown ids are ignored.
- **No staging or proposal fields** — v1 has no staged-write proposal integration.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
