---
description: "Cache-aware context optimizer: cold-cache history trim, junk prune, deterministic rewrite, wasted-id handoff, system-prompt freeze, and token-meter pressure."
kind: "package-reference"
---

# @deepseek-ai/dsh-context-optimizer

English | [中文](README.zh.md)

## Summary

`dsh-context-optimizer` provides `ctx.contextOptimizer`: a cold-cache payload optimizer that trims block-aligned history, drops junk exchanges, deterministically rewrites heredocs and oversized tool results, hands marked pairs to the existing `context/wasted-drop` projection, and holds drifted system prompts while the provider prompt cache is warm. One log-only `context/optimize` event records each complete decision, and a pure `@messageProjection` applies drops, rewrites, and restores while preserving durable events and message identities. The capability is disabled by default and changes no model-visible bytes until enabled on a cold cache.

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

Mount the plugin beside `ctx.sessions`, `ctx.sessionProjections`, `ctx.systemPrompt`, and `ctx.tokenMeter`. It registers `ctx.contextOptimizer`, the host `contextOptimizer` projection, the `context/optimize` message projection, an `agent/pre-step` cold decision hook, and a `system-prompt/assemble` freeze listener. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-context-optimizer) lists all fields.

### Configuration and defaults

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Master switch; a disabled optimizer adds no events or model-visible changes. |
| `optimize` | `false` | Cold-cache junk prune and deterministic rewrites. |
| `trim.enabled` / `trim.max_turns` | `false` / `20` | Block-aligned history trim capped at 1–10000 turns. |
| `pruning.enabled` | `false` | When true, compaction owns oversized tool-result elision and the optimizer skips it. |
| `pruning.keep_last_assistants` | `3` | Minimum assistant messages retained when trimming (0–100). |
| `pruning.soft_trim_ratio` / `hard_clear_ratio` | `0.3` / `0.5` | Token-meter pressure ratios reported by status. |
| `pruning.min_prunable_tool_chars` | `50000` | Threshold for the optimizer's deterministic large-result elision. |
| `freeze_system_prompt` / `freeze_max_hold_minutes` | `false` / `60` | Hold drifted system prompts while warm, bounded by 1–1440 minutes. |
| `cache_ttl_seconds` | `null` | Cold-window override in seconds (30–86400); null uses keep-warm route TTL then 300 seconds. |

### Operations and events

Before each step, when the cache is cold, the optimizer first asks `ctx.contextWaste.dropForSession(session, { cold: true })` when available so marked pairs still use `context/wasted-drop`. It then computes a complete decision from the baseline surface excluding its own earlier projection and appends one `context/optimize` event with `{ decisionId, reason: 'cache-cold', marker, policy, trimAnchorSeq, droppedSeq, rewritten, restored }`. `stateOf(session)` reads `{ latched, trimAnchorSeq, droppedSeq, rewrittenSeq, decisions }` without appending; `statusFor(session)` adds pending flags, counts, token-meter pressure, and freeze counters without appending.

Pressure status uses the live Agent's configured soft compaction budget for its latest routed request, limited by the reported model capacity, when automatic compaction is enabled; otherwise it uses the reported model capacity. The optional `budget` field also reports when automatic compaction is disabled. The budget is not the exact compaction threshold, which can be lower. Without a live owning Agent, routed request, or budget-capable backend, the budget is unavailable.

`context/optimize` is a `@messageProjection` event. Its pure projection restores baseline content for superseded optimizer changes, applies exact deterministic replacement content for rewrites, and empties dropped messages, preserving message identities, all prior durable events, and other plugin projections.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

`config.ts` validates nested ranges and unknown keys at load. `optimizer.ts` holds pure junk classification, deterministic heredoc/result/nudge rewrites, and block-aligned trim-cut selection. `decision.ts` is the pure message projection, `projection.ts` folds host state, `freeze.ts` detects drift against committed named prompt sections, and `index.ts` owns the pre-step decision, wasted-context handoff, compaction-replacement exclusion, and token-meter status. Each cold event states the complete active set so a later cold decision restores superseded drops and rewrites instead of accumulating irreversible changes.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `ContextOptimizerService`: coldness, decisions, wasted handoff, freeze listener, status |
| [`src/config.ts`](src/config.ts) | `Config`, defaults, nested range and key validation |
| [`src/types.ts`](src/types.ts) | Event payload, host projection state, `SessionEventMap` augmentation |
| [`src/optimizer.ts`](src/optimizer.ts) | Pure junk classification, deterministic rewrites, trim cuts |
| [`src/decision.ts`](src/decision.ts) | Pure `context/optimize` message projection |
| [`src/projection.ts`](src/projection.ts) | Host-only `contextOptimizer` projection |
| [`src/freeze.ts`](src/freeze.ts) | Committed system-section fold and bounded drift evaluation |
| [`src/error.ts`](src/error.ts) | `ContextOptimizerError` with stable code |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Context optimizer subsystem](../../../docs/subsystems/context-optimizer.md) — event vocabulary, freeze semantics, and generated Cordis API.
- [Context optimizer projection Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-context-optimizer-projection.md) — design rationale and alternatives.
- [Context wasted](../context-wasted/README.md) — wasted-id marks and the reused `context/wasted-drop` projection.
- [Compaction tool-result pruner](../../compaction/compaction-tool-result-pruner/README.md) — compaction-owned large-result trimming.

-----

<a id="model-experience"></a>
## Model Experience

### Cold-cache payload optimization

#### What the model sees

On a cold cache, old turns before the trim boundary and junk exchanges are omitted from the model-visible request history, one-shot heredoc command bodies and oversized tool results are replaced by deterministic elision markers, and stale todo/prune/advisor nudges are stripped from earlier tool results. The current turn and compaction replacement nodes are never targeted. On a warm cache the previous logged shape is replayed byte-for-byte; a later cold decision with trim or optimize disabled restores superseded messages to their baseline content. When `freeze_system_prompt` is enabled, a drifted system prompt is held to the previously committed sections while warm until the hold cap, cold cache, or a history rewrite admits it.

#### Token effect

Trimming and drops remove old turns and failed exchanges from every later request until restored; heredoc and result rewrites reduce the largest repeated tool payloads; stale nudge removal shortens earlier tool results. The log-only `context/optimize` decision adds no model tokens, and status pressure reads use `token-meter` without logging.

#### KV Cache effect

Cold prefix changes intentionally invalidate provider prompt-cache reuse from the earliest changed message, while warm requests reapply the complete logged decision and stay byte-identical. Drops/rewrites only advance when a cold decision changes the active set; system-prompt holding prevents warm drift from invalidating the cached prompt prefix until adoption is due.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Complete-prompt sections cannot be held** — `system-prompt` restores an active complete section after the assembly waterfall, so a complete-prompt drift is adopted immediately even while warm.
- **No two-tier ratio pruner** — D5 delegates ratio and large-result pruning to `compaction-tool-result-pruner` and `compaction-basic`; `soft_trim_ratio`/`hard_clear_ratio` only classify token-meter pressure in status.
- **No Web UI or separate store** — host state is derived only from `context/optimize` events and runtime freeze counters; there is no per-session optimizer override command.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
