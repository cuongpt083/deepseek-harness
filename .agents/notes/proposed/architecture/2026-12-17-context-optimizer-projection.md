# Agent Note: Context optimizer event and freeze projection

Status: proposed

English | [中文](2026-12-17-context-optimizer-projection.zh.md)

## Problem

Cold-cache payload optimization changes the model-visible prefix: trimming old turns, dropping junk exchanges, rewriting heredocs and oversized tool results, and holding a drifted system prompt while the provider cache is warm. The original implementation kept adopted fingerprints and frozen prompt text only in process memory, so a restart lost the adopted shape and request derivation could not be reproduced from the durable log. System-prompt drift also used text regexes instead of the harness's named prompt sections.

## Proposal

Add `@deepseek-ai/dsh-context-optimizer` in `packages/context/context-optimizer` with `ctx.contextOptimizer`, disabled by default. Before each step, while the cache is cold, it computes one complete decision from the projected surface baseline and appends one log-only `context/optimize` event carrying the latched policy, trim anchor, complete active dropped ids, complete active rewritten content, and any restored messages. A registered `@messageProjection` applies the decision to message content while preserving durable events and identities; every later cold decision states the complete active set, so superseded drops and rewrites restore baseline content. Warm steps append no decision and keep the previous prefix byte-identical.

The cold window comes from `cache_ttl_seconds` when configured, otherwise the keep-warm route TTL when available, otherwise the 300-second short-cache TTL. The service reads the existing `wastedContext` state and asks `ctx.contextWaste.dropForSession(session, { cold: true })` before computing its own decision, so marked pairs reuse the existing `context/wasted-drop` projection rather than a second drop mechanism. Compaction-owned surface replacements are excluded from junk/rewrite targets, and `pruning.enabled` leaves oversized tool-result elision to `dsh-compaction-tool-result-pruner`; `token-meter` supplies the pressure classification reported by status and the configured soft/hard ratios.

System-prompt freeze runs as a `system-prompt/assemble` waterfall listener. It compares the current presentation's named prompt-section identities and rendered text with the committed `system/message` effective sections. A content-only drift is held while warm up to `freeze_max_hold_minutes` from first deferral; structural drift is held while warm up to the same cap from the frozen time; cold cache, compaction rebuild, or a changed first non-system history position adopts immediately. Holding returns the committed section list to the presentation, so no new system/message is logged; adoption lets the system-prompt service log its ordinary `system/message`.

## Alternatives considered

**Keep adopted fingerprints and frozen prompt text in memory.** Restarts lose the adopted shape, and request derivation depends on runtime state absent from the log. Complete active decisions in durable events plus pure projections reconstruct the same request bytes from the log.

**Store incremental per-decision drops and rewrites.** Incremental entries cannot restore superseded transformations when a later cold decision disables trim, junk pruning, or rewriting. Replacing the complete active set with explicit restores preserves old events and allows restoration without surface replacements.

**Freeze the prompt by rewriting the latest system message.** Rewriting would duplicate the system-prompt owner's admission logic and break its section notices. Holding the assembly presentation keeps the previously committed sections authoritative and leaves message logging to the owner.

**Run a second ratio pruner inside the optimizer.** D5 delegates tool-result and two-tier pruning to `dsh-compaction-tool-result-pruner` and `dsh-compaction-basic`; the optimizer skips replacement nodes and leaves large-result elision to compaction when configured.

## Acceptance criteria

- AC-96 passes: prefix changes are adopted only when the cache is cold, rewrites are deterministic, the current turn and compaction replacements are protected, system-prompt hold is bounded by config, thresholds have validated defaults, and all model-visible changes pass through session events and projections.
- The optimizer cases from `test_optimizer.py` and `test_auto_optimize.py` are covered by pure transform tests, service cold/warm tests, and a recorded-session snapshot.
- Reading `stateOf`/`statusFor` appends no events; a disabled configuration adds no events or model-visible changes.

## Risks

The first cold decision that trims or rewrites a long-lived prefix intentionally invalidates provider cache reuse from that point. Prefix stability is preserved until another cold step by replaying the complete logged decision, not by re-evaluating config or wall-clock state during projection. Holding a drifted system prompt delays new instructions until cold, compaction rewrite, or the hold cap; complete-prompt sections cannot be held through the current `system-prompt/assemble` restore rule and adopt immediately.
