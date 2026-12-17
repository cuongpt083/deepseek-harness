---
description: "The model-facing advisor tool for requesting one advisory consult."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-advisor

English | [中文](README.zh.md)

## Summary

`dsh-tool-advisor` exposes the model-facing `advisor` tool over `ctx.advisor`. The tool stays registered whenever the advisor service is mounted: with no configured preset it returns `advisor_disabled` without calling a model, so the tool catalog stays stable across configuration changes. It accepts optional `focus` and `files` arguments and renders the complete consult payload text, including refusal codes and advice.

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

`advisor` takes an optional `focus` string (truncated to 500 characters) and an optional `files` array of file paths (at most 5 non-empty paths). It passes both to `ctx.advisor.consult()`, forwards the calling tool signal for cancellation, and returns the resulting text verbatim. Refusal codes such as `advisor_disabled`, `advisor_error`, `advisor_unavailable`, `insufficient_context`, `in_flight`, `not_needed`, `budget_exhausted`, `max_uses_exceeded`, and `turn_limit` arrive in the returned text with their fixed guidance.

### Config

| Field | Default | Meaning |
|---|---|---|
| `toolName` | `advisor` | The model-facing tool name to register. |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-advisor) is the exhaustive source for every accepted field and range.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The plugin injects `tools` and `advisor`. It registers one `defineTool` definition with an independent host mode, validates arguments through the tool schema, and delegates execution to the advisor service without buffering or rewriting the response. The pending and completed UI cards are generic summaries of `focus`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin name/inject/Config, tool registration, presentation, and execution delegation |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Advisor service](../advisor/README.md) — pacing, evidence, ledger, and consult behavior.
- [Advisor subsystem](../../../docs/subsystems/advisor.md) — durable events and projection state.
- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-advisor) — the exact schema the model receives.
- [Group map](../README.md) — advisor packages.

-----

<a id="model-experience"></a>
## Model Experience

### `advisor` tool

#### What the model sees

The parent request receives the `advisor` tool schema documented in the generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-advisor): optional `focus` and `files` parameters, the usage guidance, and the refusal-code list. Each call returns plain text containing either the `ADVISOR (<model>) — advice ...` payload with advice, footer, notes, checkpoint, and budget warning, or one refusal payload led by its machine code.

#### Token effect

Fixed tool-schema tokens on every request while the advisor service is mounted, plus one returned text block per call; failed or refused calls return short fixed templates. Advice and evidence token cost is owned by `dsh-advisor`.

#### KV Cache effect

The tool schema and description are stable across requests regardless of whether a preset is configured, so the request prefix stays cacheable; only the appended tool call and result vary. Advice text and prompt caching belong to the advisor service.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Tool stays visible when disabled** — an unconfigured preset returns `advisor_disabled` in the tool result instead of hiding the schema, keeping the catalog stable.
- **No separate advisor management tool** — mode and session overrides are service operations; only the consult surface is model-facing.
- **No UI card detail** — the generic call and result cards show the focus summary and rendered text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
