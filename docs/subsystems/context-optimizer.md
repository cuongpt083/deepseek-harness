# Context optimizer

English | [中文](context-optimizer.zh.md)

[dsh-context-optimizer](../../packages/context/context-optimizer/README.md) exposes `ctx.contextOptimizer` for cache-aware payload optimization. It trims old history, drops junk exchanges, rewrites heredocs and oversized tool results, and holds a drifted system prompt only when the prompt cache is cold, so warm prefixes stay byte-identical. The capability is disabled by default and registers one host projection and one `@messageProjection`.

## Event and projection

Every cold decision appends one log-only `context/optimize` event carrying `decisionId`, `reason: 'cache-cold'`, `marker`, the latched `policy: { optimize, trim }`, `trimAnchorSeq`, the complete active `droppedSeq` and `rewritten` sets, and `restored` entries. The message projection first restores baseline content for superseded optimizer changes, then applies deterministic rewrites and empties dropped messages while preserving durable events and message identities. Because each event states the complete active set, repeated derivation and detached replay reproduce the same request bytes and a later cold decision can restore messages when trim or optimize is disabled.

The host-only `contextOptimizer` projection folds the latest latched policy, trim anchor, active target ids, and decision count. `stateOf(session)` reads it without appending events; `statusFor(session)` additionally reports pending policy changes, active counts, freeze counters, and token-meter pressure classified by the configured soft/hard ratios.

## Coldness, wasted ids, and compaction

Coldness uses `cache_ttl_seconds` when configured, otherwise the effective keep-warm route TTL when available, otherwise the 300-second short-cache default, compared with the latest real request time from the log. Before computing its own decision, the optimizer asks `ctx.contextWaste.dropForSession(session, { cold: true })` when the context-wasted service is mounted, so marked pairs still use the existing `context/wasted-drop` projection. Compaction replacement nodes are excluded from junk/rewrite targets; `pruning.enabled` leaves oversized tool-result elision to `dsh-compaction-tool-result-pruner`.

## System-prompt freeze

The optimizer's `system-prompt/assemble` listener compares the current presentation's named prompt-section identities and rendered text against the committed effective sections folded from `system/message` events. Content-only drift is held while warm for up to `freeze_max_hold_minutes` from first deferral; structural drift is held for up to the same cap from the frozen time; cold cache, compaction rebuild, or a changed first non-system history position adopts immediately. Holding returns the committed section list so no new `system/message` is logged; adoption lets the system-prompt service log the ordinary update. Active complete-prompt sections adopt immediately because `system-prompt` restores their complete contribution after the waterfall.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcontextoptimizer--contextoptimizerservice"></a>

### `ctx.contextOptimizer` — `ContextOptimizerService`

Service owning cold-cache payload decisions, host and message projections, wasted-context drop handoff, and warm-cache system-prompt freezing.

```ts cordis-catalog
/**
 * Read projected optimizer state without appending events.
 * @param session - Session whose optimizer events are folded.
 * @returns latched policy, trim anchor, active targets, and decision count.
 */
stateOf(session: Session): OptimizerProjectionState

/**
 * Read optimizer status and current token-meter pressure without appending events.
 * @param session - Session to inspect.
 * @returns latched/requested policy, active counts, pressure, and freeze counters.
 */
statusFor(session: Session): ContextOptimizerStatus
```

Types: [Session](session.md)

Source: [`packages/context/context-optimizer/src/index.ts`](../../packages/context/context-optimizer/src/index.ts)
<!-- END GENERATED cordis-surface -->
