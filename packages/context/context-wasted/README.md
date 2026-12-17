---
description: "Wasted-context service: durable marks for absorbed tool call/result pairs, cold-cache drop decisions, host projection, and pure message projection."
kind: "package-reference"
---

# @deepseek-ai/dsh-context-wasted

English | [中文](README.zh.md)

## Summary

`dsh-context-wasted` provides `ctx.contextWaste`: a log-only `context/wasted` mark event for tool calls and results the model has already absorbed, a host-only `wastedContext` projection capped at `maxIds`, and a cold-cache pair-drop rule that appends one `context/wasted-drop` decision event before the next agent step. A pure message projection applies each recorded decision when deriving request history, so dropped call/result pairs never mutate the durable log and rebuilding from the log yields identical bytes. The capability is disabled by default and adds no model-visible content until the model marks pairs and the cache is cold.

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

Mount the plugin beside `ctx.sessions` and `ctx.sessionProjections`; `agent/pre-step` delivers the hook that evaluates coldness before the next model step. Enable it with `enabled: true`; the generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-context-wasted) lists the ranges for `maxIds`, `cold_after_seconds`, and `drop_pair`. `ctx.contextWaste.enabled` reports whether the companion `mark_context_wasted` tool should register.

### Operations and events

`ctx.contextWaste.mark(session, { recent?, ids?, reason? })` resolves `recent` (1–50 latest tool results) or explicit decimal Session sequence ids naming tool calls or results, throws `context_wasted_empty` when nothing matches, and appends one `context/wasted` event. `stateOf(session)` reads `{ ids, dropped }` without appending events. `dropForSession(session)` evaluates the configured cold threshold (or the keep-warm route TTL when applicable) and appends one `context/wasted-drop` event containing sorted surface sequence ids for eligible earlier-turn pairs; the current turn is always protected.

`context/wasted-drop` is a `@messageProjection` event. Its pure projection removes the matching tool-call blocks from assistant messages and empties the paired tool results, preserving message identities and durable events. Projected empty messages derive to no transcript entry, so repeated derivation and detached `foldSurface` replay produce the same request bytes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

`config.ts` validates bounds and unknown keys, `projection.ts` caps and deduplicates marked ids while tracking already-dropped sequence ids, `wasted-drop.ts` is the pure message interpreter exported from `./wasted-drop` for detached replay, and `index.ts` owns id resolution, coldness evaluation, current-turn protection, and decision logging. Reading state never appends. Pair drops are logged once per decision; an eligible marked pair is never dropped twice.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `ContextWastedService`: marking, coldness, pair selection, pre-step hook |
| [`src/config.ts`](src/config.ts) | `Config`, defaults, range and key validation |
| [`src/types.ts`](src/types.ts) | Event payloads, projection state, `SessionEventMap` augmentation |
| [`src/projection.ts`](src/projection.ts) | Host-only `wastedContext` projection factory |
| [`src/wasted-drop.ts`](src/wasted-drop.ts) | Pure `context/wasted-drop` message projection |
| [`src/error.ts`](src/error.ts) | `ContextWastedError` with stable codes |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Context keep-warm subsystem](../../../docs/subsystems/context-keepwarm.md) — event vocabulary, service API, and cold-drop semantics.
- [Context-wasted projection Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-context-wasted-projection.md) — design rationale and alternatives.
- [Tool context wasted](../tool-context-wasted/README.md) — the model-facing `mark_context_wasted` tool.
- [Cache keep-warm](../../llm/cache-keepwarm/README.md) — effective route TTL used for coldness when enabled.

-----

<a id="model-experience"></a>
## Model Experience

### Cold-cache pair drop

#### What the model sees

When the cache is cold, marked tool call/result pairs from earlier turns are omitted from the model-visible request history: the matching tool-call block is removed from its assistant message and the paired tool-result message disappears. Earlier durable events and message identities in the log stay unchanged; pairs from the current turn are never dropped.

#### Token effect

Dropping a pair removes the paired tool result content and its tool-call arguments from every later request until re-added to history, reducing prompt tokens for marked content. The `context/wasted-drop` decision itself is log-only and adds no model tokens.

#### KV Cache effect

The first drop for a cold prefix intentionally invalidates provider prompt-cache reuse from the earliest dropped pair onward; warm-cache requests remain byte-identical. Repeated derivation of the same logged decision produces the same bytes, and adding a later drop only rewrites the suffix from that new pair.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only cold-cache pair drops live here** — history trimming, junk pruning, deterministic rewrite, and system-prompt freezing live in [context-optimizer](../context-optimizer/README.md), which reuses this package's projection and drop decision.
- **Marked ids are sequence numbers** — explicit ids name current surface tool results or tool calls; unknown ids are ignored.
- **Current-turn pairs are protected** — a pair from the active turn stays in requests even when marked and the cache is cold.
- **No Web UI or separate store** — state lives only in the Session log and host projection.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
