# Context keep-warm and wasted context

English | [中文](context-keepwarm.zh.md)

The context keep-warm capability covers two cooperating components. [dsh-cache-keepwarm](../../packages/llm/cache-keepwarm/README.md) exposes `ctx.cacheKeepWarm` for provider prompt-cache keep-warm, and [dsh-context-wasted](../../packages/context/context-wasted/README.md) exposes `ctx.contextWaste` for model-marked wasted tool call/result pairs and cold-cache pair drops. Both features are disabled by default and add no model-visible content until enabled.

## Keep-warm events and projection

The only durable keep-warm event is `cache-warm/override`: `{ enabled?, strategy?, window_minutes?, reset? }`. It stores per-session overrides for the `/cache-keepwarm` command, `cacheKeepWarm.setSessionEnabled` Remote, and reset action. The client-visible `cacheWarm` projection folds these events, clamps `window_minutes` to 1–120, and records the newest revision and event time so the next runner tick can observe a fresh configuration and emit a `kickstart`. Runtime keep-warm state (`lastTouch`, `pings`, `warmHits`, `failures`, backoff, `ttl1hArmed`, token totals) lives only in process memory and never enters the transcript.

Every keep-warm request is an auxiliary `ctx.llm.stream` call with `purpose: 'cache-warm'`, the Session's own `sessionId`, the durable history and tool declarations rebuilt from the Session log, and one fixed request-only user turn. The response content is discarded, no Session event is appended, and a real request or running agent suppresses due pings. A `ttl1h` kickstart sends `cacheRetention: 'long'` only when the resolved route `cacheCapabilities` allows long retention.

## Wasted-context events and projection

`context/wasted` records marked tool-result sequence ids, an optional reason, and a timestamp. The host-only `wastedContext` projection merges and deduplicates those ids up to `maxIds` and tracks already-dropped surface sequence ids. `context/wasted-drop` records one cold-cache decision: `{ decisionId, droppedSeq, reason: 'cache-cold', marker }`. Its `@messageProjection` removes the matching tool-call blocks from assistant messages and empties paired tool results during request derivation while preserving durable events and message identities; the current turn is protected.

Coldness comes from `cold_after_seconds` when no keep-warm policy applies, otherwise from the effective keep-warm route TTL and the latest real request time. The decision is evaluated before the next agent step, never inside a pure projection, so the logged decision makes request derivation byte-reproducible. The v1.1 [context optimizer](context-optimizer.md) reuses this `wastedContext` projection and `context/wasted-drop` decision for marked pairs while adding cold-cache trim, junk prune, deterministic rewrite, and system-prompt freeze.

## LLM cache-retention surface

The shared LLM seam adds `CacheRetention = 'none' | 'short' | 'long'`, `LlmCacheCapabilities { retention, longRetention }`, per-request `GenerateOptions.cacheRetention`, and `LlmResolvedModelInfo.cacheCapabilities`. An adapter or route that does not accept a requested retention value fails with `UNSUPPORTED_OPTION`. `llm-pi-ai` derives capability from the resolved model compat and protocol and maps per-request retention over the profile default; `llm-deepseek` declares only `none` and `short`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcachekeepwarm--cachekeepwarmservice"></a>

### `ctx.cacheKeepWarm` — `CacheKeepWarmService`

Service owning cache keep-warm policy resolution, capture reconstruction, runner lifecycle, and durable per-session overrides.

```ts cordis-catalog
/**
 * Read projected per-session override state without appending events.
 * @param session - Session whose override events are folded.
 * @returns current override values and revision metadata.
 */
stateOf(session: Session): CacheKeepWarmOverrideState & { revision: number }

/**
 * Read runtime keep-warm status for one live Session.
 * @param session - Session to inspect.
 * @returns runtime counters and flags.
 */
statusFor(session: Session): CacheKeepWarmStatus

/**
 * Set or clear the per-session keep-warm enabled override through the Remote.
 * @param sessionId - Session whose override is written.
 * @param enabled - true to enable, false to disable.
 * @returns whether keep-warm is enabled for the Session after the write.
 */
@Remote setSessionEnabled(sessionId: SessionId, enabled: boolean): CacheKeepWarmSetResult

/**
 * Resolve effective cache policy for one Session including route capability and override.
 * @param session - Session whose route and override state are read.
 * @returns resolved policy, or undefined when no family policy applies.
 */
async policyFor(session: Session): Promise<(EffectiveCachePolicy & { provider: string; model: string }) | undefined>

/**
 * Return the effective cold-cache window for context-wasted rules when a
 * keep-warm policy applies; undefined lets the caller use its own threshold.
 * @param session - Session whose route policy is resolved.
 * @returns cold window in seconds, or undefined when keep-warm does not apply.
 */
async coldWindowSeconds(session: Session): Promise<number | undefined>

/**
 * Run one scheduler tick once over all live Sessions.
 * @returns completion after every due Session ping settles.
 */
async tick(): Promise<void>
```

Types: [Session](session.md) · [SessionId](core.md)

Source: [`packages/llm/cache-keepwarm/src/index.ts`](../../packages/llm/cache-keepwarm/src/index.ts)

<a id="ctxcontextwaste--contextwastedservice"></a>

### `ctx.contextWaste` — `ContextWastedService`

Service owning wasted-context marking, the host projection, the message projection, and cold-cache pair-drop decisions.

```ts cordis-catalog
/**
 * Read projected wasted-context state without appending events.
 * @param session - Session whose log is folded.
 * @returns current marked ids and dropped surface ids.
 */
stateOf(session: Session): WastedContextState

/**
 * Record one durable `context/wasted` mark event.
 * @param session - calling Session.
 * @param request - recent count or explicit ids, plus optional reason.
 * @returns the marked ids and trimmed reason, or throws `context_wasted_empty`.
 */
async mark( session: Session, request: ContextWastedMarkRequest, ): Promise<ContextWastedMarkResult>

/**
 * Evaluate and log one cold-cache pair-drop decision for a Session when due.
 * @param session - Session whose marked pairs and current turn are inspected.
 * @param options - optional caller-supplied coldness decision.
 * @returns the appended drop payload, or undefined when no decision was made.
 */
async dropForSession( session: Session, options: ContextWastedDropOptions = {}, ): Promise<ContextWastedDropData | undefined>
```

Types: [Session](session.md)

Source: [`packages/context/context-wasted/src/index.ts`](../../packages/context/context-wasted/src/index.ts)
<!-- END GENERATED cordis-surface -->
