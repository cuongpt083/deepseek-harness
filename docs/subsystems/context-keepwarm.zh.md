# Context 保温与浪费上下文

[English](context-keepwarm.md) | 中文

Context 保温能力包含两个协作组件。[dsh-cache-keepwarm](../../packages/llm/cache-keepwarm/README.zh.md) 暴露 `ctx.cacheKeepWarm` 用于提供方提示缓存保温，[dsh-context-wasted](../../packages/context/context-wasted/README.zh.md) 暴露 `ctx.contextWaste` 用于模型标记的浪费工具调用/结果配对与冷缓存配对丢弃。两个功能默认关闭，启用前不添加模型可见内容。

## 保温事件与投影

唯一持久的保温事件是 `cache-warm/override`：`{ enabled?, strategy?, window_minutes?, reset? }`。它为 `/cache-keepwarm` 命令、`cacheKeepWarm.setSessionEnabled` Remote 与 reset 操作保存每会话覆盖。客户端可见的 `cacheWarm` 投影折叠这些事件，把 `window_minutes` 限制在 1–120，并记录最新 revision 与事件时间，使下一次运行器 tick 能观察到新配置并发出 `kickstart`。运行时保温状态（`lastTouch`、`pings`、`warmHits`、`failures`、退避、`ttl1hArmed`、token 总计）只存在于进程内存，绝不进入 transcript。

每次保温请求都是带 `purpose: 'cache-warm'`、会话自身 `sessionId`、从 Session 日志重建的持久历史与工具声明以及一个固定仅请求 user 回合的辅助 `ctx.llm.stream` 调用。响应内容被丢弃，不追加 Session 事件；真实请求或运行中的 agent 会抑制到期 ping。`ttl1h` kickstart 仅在已解析路由 `cacheCapabilities` 允许长保留期时发送 `cacheRetention: 'long'`。

## 浪费上下文事件与投影

`context/wasted` 记录被标记的工具结果序号 id、可选原因与时间戳。仅宿主 `wastedContext` 投影合并并去重这些 id 至 `maxIds`，并跟踪已丢弃的表面序号 id。`context/wasted-drop` 记录一次冷缓存决策：`{ decisionId, droppedSeq, reason: 'cache-cold', marker }`。其 `@messageProjection` 在请求派生期间从 assistant 消息移除匹配 tool-call 块并清空配对工具结果，同时保留持久事件与消息身份；当前回合受保护。

无保温策略适用时冷度来自 `cold_after_seconds`，否则来自有效保温路由 TTL 与最近真实请求时间。决策在下一步 agent 之前评估，绝不在纯投影中评估，因此已记录决策使请求派生可逐字节复现。 v1.1 [上下文优化器](context-optimizer.zh.md) 为已标记配对复用这一 `wastedContext` 投影和 `context/wasted-drop` 决策，同时新增冷缓存裁剪、垃圾清理、确定性重写与系统提示词冻结。

## LLM 缓存保留期表面

共享 LLM 接缝新增 `CacheRetention = 'none' | 'short' | 'long'`、`LlmCacheCapabilities { retention, longRetention }`、逐请求 `GenerateOptions.cacheRetention` 以及 `LlmResolvedModelInfo.cacheCapabilities`。不接受所请求保留期值的适配器或路由以 `UNSUPPORTED_OPTION` 失败。`llm-pi-ai` 从已解析模型 compat 与协议推导能力，并把逐请求保留期映射为 profile 默认值之上；`llm-deepseek` 仅声明 `none` 与 `short`。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Session](session.zh.md) · [SessionId](core.zh.md)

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

Types: [Session](session.zh.md)

Source: [`packages/context/context-wasted/src/index.ts`](../../packages/context/context-wasted/src/index.ts)
<!-- END GENERATED cordis-surface -->
