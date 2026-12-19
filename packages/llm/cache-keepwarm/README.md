---
description: "Prompt-cache keep-warm service: provider-family policies, log-reconstructed pings, real-turn suppression, durable per-session overrides, and the /cache-keepwarm command."
kind: "package-reference"
---

# @deepseek-ai/dsh-cache-keepwarm

English | [中文](README.zh.md)

## Summary

`dsh-cache-keepwarm` provides `ctx.cacheKeepWarm`, a service that keeps provider prompt caches warm between idle agent-session turns. It resolves route-family TTL policies, rebuilds each ping request from the durable Session log instead of retaining payload copies in memory, suppresses pings while a real request or turn is active, records usage from `purpose: 'cache-warm'` streams in runtime counters, and persists only the per-session override as a log-only `cache-warm/override` event. The feature is disabled by default and adds no model-visible transcript content.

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

Mount the plugin beside `ctx.sessions`, `ctx.llm`, `ctx.tokenMeter`, and `ctx.sessionProjections`. The base bundle ships a disabled row; a profile patch enables it with `enabled: true` and optional policy overrides. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-cache-keepwarm) lists every accepted field and range.

### Policy and actions

`resolveCacheFamily` maps a provider route through `route_families` or a provider-id prefix (`anthropic`, `openai`, `gemini`/`antigravity`, `xai`/`grok`); unknown routes have no keep-warm policy. The built-in family table matches AC-90 and can be overridden per family with `family_policies`, `ttl_override_seconds`, and route capability (`cacheCapabilities.longRetention`). `evaluateKeepWarm` is the pure decision function returning `none`, `kickstart`, `rewarm`, or `ping`; `ttl1h` kickstarts with long retention and sends periodic pings only on ping-strategy sessions.

`ctx.cacheKeepWarm.policyFor(session)` resolves the effective policy, `tick()` runs one scheduler step, `stateOf(session)` reads projected overrides without appending events, and `statusFor(session)` returns runtime counters (`lastTouch`, `pings`, `warmHits`, `failures`, `ttl1hArmed`, `pinging`, `tokens`). `coldWindowSeconds(session)` exposes the effective TTL for context-wasted cold checks when a keep-warm policy applies.

### Overrides and runner lifecycle

The `/cache-keepwarm` human command accepts `on`, `off`, `strategy ping|ttl1h`, `window <1..120>`, and `reset`. The service also binds a `cacheKeepWarm` Remote namespace with `setSessionEnabled(sessionId, enabled)` and publishes the client-visible `cacheWarm` override projection (excluded from Session summaries), so chat and settings controls can read and write the per-session override without adding a command row. Each command appends a `cache-warm/override` event; the client-visible `cacheWarm` projection clamps `window_minutes` to 1–120 and uses the newest reset as a fresh configuration time for the next tick's kickstart. The runner timer, request tracking, and in-flight ping controllers live under `ctx.effect`; unloading the plugin clears timers and aborts pending pings.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

`policy.ts` owns pure family tables and evaluation, `capture.ts` reconstructs a request from `Session.requestHeader()`, `deriveMessages()`, and `toolHistory()` before appending one fixed request-only user turn, `projection.ts` folds override events, and `index.ts` owns the runner, suppression counters, ping lifecycle, command, and runtime status. A ping is always a `ctx.llm.stream` call with `purpose: 'cache-warm'`, the Session's own id, and `cacheRetention: 'long'` only when a `ttl1h` session's resolved capability allows it. Pings append no Session events and discard response content while accumulating provider usage (or token-meter estimates when usage is absent) into runtime totals.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `CacheKeepWarmService`: runner, suppression, ping lifecycle, command, runtime status |
| [`src/config.ts`](src/config.ts) | `Config`, defaults, range and key validation |
| [`src/policy.ts`](src/policy.ts) | Family table, policy resolution, pure `evaluateKeepWarm` |
| [`src/capture.ts`](src/capture.ts) | Log-reconstructed keep-warm request builder |
| [`src/projection.ts`](src/projection.ts) | Client-visible `cacheWarm` projection |
| [`src/types.ts`](src/types.ts) | Override event payload, projection types, `cache-warm` purpose declaration |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Context keep-warm subsystem](../../../docs/subsystems/context-keepwarm.md) — event vocabulary, service API, and projection semantics.
- [Cache keep-warm Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-cache-keepwarm-and-cache-warm-purpose.md) — design rationale and alternatives.
- [Token meter](../token-meter/README.md) — usage-measurement contracts used for fallback estimates.
- [Context wasted](../../context/context-wasted/README.md) — cold-cache pair drop that consumes the effective TTL.

-----

<a id="model-experience"></a>
## Model Experience

### Keep-warm ping request

#### What the model sees

Each ping sends the durable history rebuilt from the Session log, the logged tool declarations and tool history, and the fixed request-only user turn `[cache-warm] Reply with OK.`. The response content is discarded and no transcript event is added, so the conversation model never sees ping output.

#### Token effect

Conditional on an enabled keep-warm policy: one auxiliary `purpose: 'cache-warm'` request per due tick, bounded by `max_pings`, the per-family `ping_cap`, `window_minutes`, the failure backoff, and real-turn suppression. A ping carries the same prompt prefix as the last real request plus the fixed trailing user turn, so its prompt tokens are billed as a provider request and its cached portion is reported through runtime token totals.

#### KV Cache effect

The ping intentionally targets the Session's own cache key (`sessionId`) and reconstructs the same prefix from durable history, including message projections, so it refreshes the provider's prompt cache without changing the model-visible transcript. A `ttl1h` kickstart requests long retention only when the resolved route capability allows it; a changed transcript or projection changes the prefix from that point onward.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Runtime state is process-local** — `lastTouch`, ping caps, warm hits, failures, backoff, and `ttl1hArmed` are intentionally RAM-only; a restart derives fresh state from durable history and overrides.
- **Route capability must be accurate** — the service trusts the adapter's `cacheCapabilities`; a route that declares no long-retention support receives no long-retention kickstart.
- **Unknown provider families get no keep-warm** — map additional routes with `route_families` before enabling them.
- **No transcript or Web UI surface** — keep-warm adds no tool, model message, or browser view.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
