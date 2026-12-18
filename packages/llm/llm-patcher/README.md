---
description: "Anthropic OAuth patcher rule engine, request/response transforms, SSE re-framer, and loopback proxy."
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-patcher

English | [中文](README.zh.md)

## Summary

`dsh-llm-patcher` is the transport-independent engine behind the Anthropic OAuth patcher proxy. It holds serializable find/replace rules, request and response transforms, an event-aware SSE re-framer, and the loopback HTTP proxy that patches Anthropic Messages traffic. It registers no Cordis service and no model-facing tool; the `dsh-llm-anthropic-oauth` provider owns its configuration, lifecycle, and OAuth credentials.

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

Import the pure functions to validate rules, transform a Messages request, build upstream headers, reverse a full or streamed response, or test the SSE re-framer. `AnthropicPatcherProxy` owns a loopback listener on `127.0.0.1`; `start(port?)` binds and returns the actual port, `reloadConfig(config)` swaps rules for later requests, and `stop()` closes the listener and its outbound dispatcher.

The default configuration disables the proxy and uses the shipped rule set. The Anthropic OAuth provider enables it with `tool_policy: tool_search`, `max_tools: 0`, and the Claude Code identity and attribution anchors. Header rules rebuild upstream headers from an allowlist; `authorization` and `anthropic-version` are preserved from the incoming request, and body/response transforms map tool names, system text, tool descriptions, and response content.

### Transform rules

Rules are data: `system`, `tool_name`, `tool_desc`, `response`, and `header` categories, with literal or regex matching. Stored rules overlay shipped rules by id while structural fields (`category`, `isRegex`, `flags`, `scope`) follow the shipped definition. Response rules declare whether they may touch assistant text, tool inputs, or both; broad brand rules are limited to text.

### Proxy behavior

`POST` requests with a JSON object body are transformed and forwarded to `targetBaseUrl`; `GET /health` reports status and rule count. Invalid JSON and non-object bodies return HTTP 400. Upstream connection failures retry at most twice before a response arrives; non-streaming JSON and `text/event-stream` responses are reverse-patched. A 400/422 refusal mentioning `defer_loading` or `tool_search_tool` triggers one eager retry without deferred tool-search fields. Transport headers (`content-length`, `transfer-encoding`, `connection`, `content-encoding`) are not copied from upstream.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`rules.ts` owns configuration defaults, rule parsing and merging, version floors, template rendering, tool allowlists, and the pure request-side transform helpers. `proxy.ts` owns request/response transforms, header construction, response reversal, upstream error classification, and `AnthropicPatcherProxy`. `sse.ts` owns `SseReframer`, which buffers complete SSE events and accumulated tool-input fragments so reverse rules never split across network chunks.

`buildToolNameMaps` builds request/response maps from rules. `transformRequest` additionally derives per-request MCP wire maps and preserves DSH's existing `mcp__<server>__<tool>` names while converting nanobot `mcp_<server>_<tool>` names. Response reversal uses the explicit request map before falling back to configured rules.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Anthropic OAuth provider](../llm-anthropic-oauth/README.md) — configuration, OAuth lifecycle, and provider registration.
- [LLM adapters cookbook](../../../docs/cookbook/adding-an-llm-adapter.md) — adapter protocol obligations.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the Anthropic OAuth provider: the patcher changes the request body and headers the model receives (system identity/attribution blocks, tool names/descriptions, tool policy and deferred tool search) and reverses response tool names and text. It owns no model-facing prompt or schema of its own.

#### KV Cache effect

The injected leading system blocks and tool-array curation change the request prefix when rules, tool policy, or identity/version settings change; unchanged settings keep the prefix stable. The proxy itself adds no per-request content beyond those configured transforms.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Patcher proxy is loopback-only** — it binds `127.0.0.1` and does not authenticate local callers; another local process can reach the listener while it runs.
- **Rule replacement is literal** — regex rules match with JavaScript syntax and replace with the literal replacement text, not Python-style backreferences.
- **SSE text rules apply per delta** — a replacement pattern split across two `text_delta` events is not matched; tool-input JSON is accumulated per block before reverse rules run.
- **Node fetch supplies a default Accept header** — a header rule that removes `accept` deletes it from the rebuilt header set, but the outbound `fetch` call adds `accept: */*` when the header is absent.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The patcher exists to reproduce the nanobot Anthropic OAuth interoperability behavior. Anthropic's terms of service restrict subscription OAuth tokens to Anthropic's own products; review the account and terms before enabling the proxy. The shipped identity and header defaults mirror the baseline snapshot and may change independently of the harness.

</details>
