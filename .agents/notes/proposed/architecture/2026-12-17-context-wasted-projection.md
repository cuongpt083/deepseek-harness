# Agent Note: Context-wasted projection and cold-cache pair drop

Status: proposed

English | [中文](2026-12-17-context-wasted-projection.zh.md)

## Problem

The model needs a way to mark tool calls and results it has already absorbed as wasted context so a later request can omit them. The original stored up to 500 sequence ids in mutable session metadata and removed matched call/result pairs inside the optimizer whenever the prompt cache was cold. Metadata read-modify-write lost concurrent marks, request rewriting depended on unlogged wall-clock state, and the behavior had no durable decision record for reconstruction.

## Proposal

Add `@deepseek-ai/dsh-context-wasted` in `packages/context/context-wasted` with `ctx.contextWaste`, and `@deepseek-ai/dsh-tool-context-wasted` for the `mark_context_wasted` tool. Marks are log-only `context/wasted` events folded by a host-only `wastedContext` projection that deduplicates ids and keeps at most `maxIds` (default 500, range 1–500). The tool accepts `recent` (1–50) or explicit `ids` plus an optional reason, returns an error when nothing can be marked, and is registered only while `contextWaste.enabled` is true.

When the capability is enabled and the prompt cache is cold, the plugin selects the call/result pairs among marked ids that are not part of the current turn and appends one `context/wasted-drop` event recording the exact dropped sequence ids, marker, and reason `cache-cold`. A registered message projection applies that recorded decision when deriving request history, so the model sees the dropped pairs exactly as logged and rebuilding from the log yields identical bytes. No wall-clock cold check happens during request derivation; it only decides whether a new decision event is appended before the step.

### Cold-cache source

Coldness comes from the configured `cold_after_seconds` (default 300, range 30–86400) when no keep-warm policy applies, otherwise from the keep-warm route TTL and last real request time. The decision is evaluated before the next step is admitted through the agent hook path, not inside a pure projection. If the cache is warm or the current turn started the marked pair, no `context/wasted-drop` event is appended and the request stays byte-identical.

### v1 boundary

D4 defers the full optimizer to v1.1. In v1 this package implements only the single cold-cache call/result pair drop rule, the mark tool, and the projections. The future optimizer reuses the same `wasted_ids` projection and the same logged-decision pattern for history trim, junk prune, deterministic rewrite, and system-prompt freezing. Pruner behavior remains with `dsh-compaction-tool-result-pruner` and `dsh-compaction-basic`; no second pruner or metrics store is added.

### Reads and lifecycle

Reading projection state never appends events. Registration and the message projection are effect-owned and removed on unload. When `enabled` is false, the tool is not registered and no drop decision is produced, preserving the old behavior for sessions that never enable the feature.

## Alternatives considered

**Keep `wasted_ids` in mutable metadata.** Concurrent marks can overwrite each other, and the log cannot reconstruct the marked set or the later drop decision. Events plus a synchronous projection give one writer and replayable state.

**Drop pairs inside the request projector based on current time.** A pure derivation would depend on wall-clock state not present in the log, so the request would not be reconstructable and replay could differ. Logging the drop decision first keeps the projection pure.

**Add a new compaction provider.** Compaction replaces ranges with summaries and has its own trigger policy. Wasted pairs are explicitly marked by the model and dropped only when the cache is cold; reusing the existing compaction services for that rule would couple two independent decisions.

## Acceptance criteria

- AC-94 passes: `recent` 1–50 and explicit ids, deduplication, the 500-id cap, error on empty marks, current-turn protection, and the tool hidden when disabled.
- A `context/wasted-drop` event reproduces the exact model-visible request on repeated derivation and after replay from the durable log; deleting the event restores the pairs.
- Marks and drops are logged once per operation and never mutate earlier `tool/call` or `tool/result` events.
- Reading state on a fresh session appends no event.

## Risks

Dropping pairs changes the request prefix and invalidates prompt-cache reuse from that point; the cold-cache guard and current-turn guard exist to limit that cost. Model-provided ids may be stale after compaction or replacement; unknown ids are ignored and only valid current call/result pairs are dropped. v1.1 must keep the logged decision format stable or version its projection state.
