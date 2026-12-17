# Agent Note: Cache keep-warm and the cache-warm purpose

Status: proposed

English | [中文](2026-12-17-cache-keepwarm-and-cache-warm-purpose.zh.md)

## Problem

Long-lived agent sessions can let provider prompt caches expire between turns, paying full input cost on the next request. The original keep-warm kept captured messages and tools in process memory, lost state on restart, detected provider families by name heuristics, and had no per-request retention control. On `dsh`, auxiliary model calls need a declared purpose, usage must reach `token-meter`, and retention preferences are currently route-wide rather than per request.

## Proposal

Add `@deepseek-ai/dsh-cache-keepwarm` in `packages/llm/cache-keepwarm` exposing `ctx.cacheKeepWarm`. The service schedules periodic keep-warm requests only for agent sessions, rebuilds each captured payload from the Session log, suppresses pings while a real request for that session is in flight, records usage through `token-meter`, and persists only the per-session override as a log-only event. Keep the feature disabled by default.

Extend the LLM seam minimally: add `GenerateOptions.cacheRetention?: 'none' | 'short' | 'long'` and an adapter capability query exposing whether a route/model accepts long retention. `llm-pi-ai` resolves `options.cacheRetention ?? profile.cacheRetention` and derives capabilities from the model compat resolved for the route; `llm-deepseek` declares no long-retention support. The keep-warm service applies `ttl1h` only where capability allows it.

### Purpose and usage

The package augments `LlmRequestPurposeMap` with `'cache-warm': true`. Every ping or kickstart is a `ctx.llm.stream` call carrying `purpose: 'cache-warm'` and the Session id, with the response discarded after usage is read. Adapters already forward unknown purposes as model-hidden metadata; `llm-pi-ai` and `llm-deepseek` therefore need no wire change. Usage is recorded through the existing `token-meter` measurement path without modifying its API, and no synthetic session record is appended for a ping.

### Policy and evaluation

`Config` defines enabled state, strategy (`ping` or `ttl1h`), window, lead, ping cap, tick interval, optional TTL override, route-to-family map, family policy overrides, failure threshold/window, and command availability. Built-in family defaults reproduce AC-90 (Anthropic direct, OpenAI, Gemini/Antigravity, xAI/Grok, unknown none). `evaluate` is pure and returns `none`, `kickstart`, `rewarm`, or `ping` per AC-91. Errors increment a failure counter and enable backoff; `ttl1h` kickstart sends long retention and arms `ttl1h_armed` only where the route capability permits it.

### Capture, suppression, and lifecycle

The runner lives under `ctx.effect` and cancels its timer and in-flight pings on unload or agent disposal. Capture is rebuilt from the session log (surface messages, system nodes, tool declarations, and model selection), appending the fixed ping user turn only to the outgoing request. Suppression consults live agent/request state so a real turn always wins. Per-session overrides (`enabled`, `strategy`, `window_minutes`, reset) are written as `cache-warm/override` events and projected by a host-only `cacheWarm` unit; `window_minutes` clamps to 1–120. The override surface is the human command `/cache-keepwarm`; there is no model tool and no Web UI in v1.

## Alternatives considered

**Configure cache retention only per provider route.** A route-wide setting cannot serve mixed sessions where one uses `ttl1h` and another does not, and it cannot override per session. A per-request field is necessary once strategy is session-scoped.

**Keep captured payloads in memory.** Memory copies do not survive reload and grow without bound per session. Recomputing the request from the Session log matches reconstructability and lets compaction and message projections affect capture naturally.

**Add a separate keep-warm cache key or hide pings inside the real request.** A ping must not alter the conversation or appear as assistant history. Calling the same LLM seam with a declared purpose keeps dispatch auditable and usage attributable while discarding content.

**Ping through the provider SDK directly.** Direct SDK calls bypass retry policy, usage metering, cancellation, and header extensions. All model calls should go through `ctx.llm.stream`.

## Acceptance criteria

- AC-90 through AC-93 pass with table tests for family policies, `evaluate`, ping/backoff/ttl1h lifecycle, and durable per-session override clamping.
- A real request in flight suppresses the due ping; unloading the plugin cancels timers and pending pings without background work.
- A ping carries `purpose: 'cache-warm'`, writes its usage into `token-meter`, appends no session event, and leaves the transcript byte-identical.
- `ttl1h` sends long retention only when the resolved route capability reports long-retention support.

## Risks

Providers may bill for keep-warm input even when the cache hits; deployment defaults keep the feature off and the ping cap and window are bounded `Config` values. Capability declarations depend on route compat configuration being accurate; a wrong declaration can produce a misleading no-op or unsupported request. Per-request retention adds a field to the shared LLM contract and requires adapter tests for rejection of unsupported values.
