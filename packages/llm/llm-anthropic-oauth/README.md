---
description: "Anthropic subscription OAuth provider with optional local patcher proxy, model discovery, and a Remote settings surface."
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-anthropic-oauth

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-llm-anthropic-oauth` registers the `anthropic-oauth` model route using an Anthropic Claude Pro/Max subscription OAuth token. It owns the authorization-code + PKCE sign-in flow, token refresh with cross-process credential locking, `/v1/models` discovery with a curated fallback, and the optional local patcher proxy. The provider exposes a `TypertRemoteService` (`anthropicOAuth`) for status, interactive sign-in, sign-out, and model refresh.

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

The optional [`@deepseek-ai/dsh-anthropic-oauth-bundle`](../../bundle/anthropic-oauth-bundle/README.md) installs this Host plugin row together with the browser settings plugin; no shipped profile mounts it by default. The plugin mounts after `@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-credentials`, and `@deepseek-ai/dsh-authorization`. The provider registers one LLM adapter route, one configurable-provider entry with `nativeAuth.oauth: true`, one authorization flow for `llm-anthropic-oauth/anthropic`, and the `anthropicOAuth` Remote namespace.

The `proxy` field is an optional outbound HTTP(S) proxy used for token exchange, refresh, model listing, and patcher upstream traffic. The `patcher` block is live-editable through the settings seam. Its defaults follow the Anthropic OAuth provider factory: `enabled: true`, `port: 18793`, `targetBaseUrl: https://api.anthropic.com`, `toolPolicy: tool_search`, `maxTools: 0`, Claude Code version `2.1.293`, and the shipped identity and attribution anchors. Set `patcher.enabled: false` to send requests directly to Anthropic with the subscription bearer token.

The sign-in flow opens a loopback callback on `http://localhost:<port>/callback` and accepts either the browser callback or a pasted authorization code/callback URL. The access and refresh tokens are stored as a grant record in the credentials seam under `llm-anthropic-oauth/anthropic`; refresh runs inside `modifyRecord` so another process cannot rotate the same refresh token concurrently. A permanent grant failure marks the route as needing sign-in again; a 401 from `/v1/models` invalidates the catalog.

The generated [configuration catalog](../../../docs/config-catalog.md) lists every accepted field.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`oauth.ts` owns PKCE, the JSON token exchange and refresh calls, permanent-grant classification, credential record reads/writes, rotated-access-token mapping, status listeners, and the proactive refresh loop with 5/10/20/40/60-minute backoff. `login.ts` owns the loopback callback server and manual completion. `catalog.ts` owns `/v1/models` parsing, fresh/stale/failure caching, and fallback models. `config.ts` validates the volatile patcher fields and resolves the runtime `PatcherConfig`; legacy port `18791` migrates to `18793`. `index.ts` wires the pi-ai adapter, model discovery, authorization flow, Remote methods, and patcher lifecycle. When a requested model is absent from the startup catalog, the adapter refreshes `/v1/models` and rebuilds the model profiles before resolving the route, so a saved remote-catalog preset remains usable after a process restart.

`claude-models.ts` applies documented thinking capability flags when available and retains existing family compatibility rules when they are unknown. Without metadata, Sonnet 5.5 uses `between_tools`; Sonnet 5.6 and always-on Opus 5.5, Fable 5.1+, and Mythos 5.1+ map thinking-off requests to adaptive low effort. Other unknown versions are left unchanged. The adapter applies the correction through pi-ai's request-payload hook before direct or patched dispatch.

The adapter passes the OAuth access token through the pi-ai `resolveApiKey` hook. With the patcher enabled, the profile base URL points at `http://127.0.0.1:<patcher.port>` and the adapter sends the token in the Authorization header; the proxy starts lazily on the first request that needs a token and is reloaded or stopped on `loader/volatile-update`. The proxy also resolves a recently rotated access token from the rotation map when an in-flight request carries the superseded bearer.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Patcher engine](../llm-patcher/README.md) — rules, transforms, SSE re-framing, and loopback proxy.
- [Authorization seam](../../credentials/authorization/README.md) — registered flows, prompts, and commit confirmation.
- [LLM adapters cookbook](../../../docs/cookbook/adding-an-llm-adapter.md) — adapter registration and discovery contracts.

-----

<a id="model-experience"></a>
## Model Experience

### Anthropic Messages request

#### What the model sees

Requests on the `anthropic-oauth` route go to the Anthropic Messages API. With the patcher enabled, the model sees the Claude Code identity sentence, the billing attribution header, transformed tool descriptions and names, and — under `tool_search` — deferred MCP tool definitions plus the BM25 search entry and a system hint listing deferred tools. With the patcher disabled, the request carries the subscription bearer token and the model list uses the standard Messages API.

#### Token effect

The provider adds no token estimation of its own; provider tokenization counts the transformed request body. Discovery uses reported input and output limits when available; otherwise the context window uses the curated or 200,000-token fallback. The default output is 8192 tokens, capped by a reported lower maximum. Reported effort levels, including `xhigh`, become selectable; a model without a reported non-off effort is exposed without selectable reasoning levels. When capabilities report adaptive thinking but not enabled thinking, the model profile uses adaptive thinking for active effort choices instead of budget-based thinking.

#### KV Cache effect

The injected identity/attribution blocks and tool list are stable while the patcher configuration and model catalog are unchanged. Changing rules, the Claude Code version, the identity text, or the tool policy changes the request prefix; refresh model discovery only when the catalog changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Anthropic subscription terms** — Anthropic's terms restrict subscription OAuth tokens to Anthropic's own products; third-party use should use Console API keys. This implementation reproduces the nanobot compatibility behavior and is not legal advice; review the account and terms before enabling it.
- **Local proxy has no authentication** — the patcher binds `127.0.0.1` without caller authentication; another local process can reach it while it runs.
- **Single OAuth account** — one credential record (`llm-anthropic-oauth/anthropic`) backs the route; signing in replaces the stored grant.
- **Model catalog fallback** — if `/v1/models` is unavailable, the curated fallback models are offered until a refresh succeeds.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The provider defaults mirror the nanobot Anthropic OAuth factory so a migrated configuration keeps the patcher enabled with `tool_search`. The patcher proxy is process-local per provider instance; each plugin instance binds its configured port on first use. The `llm-patcher` package contains the pure transforms and the HTTP listener, while this package owns the credential lifecycle and settings.

</details>
