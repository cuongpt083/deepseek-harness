# 上下文优化器

[English](context-optimizer.md) | 中文

[dsh-context-optimizer](../../packages/context/context-optimizer/README.zh.md) 暴露 `ctx.contextOptimizer` 用于缓存感知载荷优化。它仅在提示缓存变冷时裁剪旧历史、清理垃圾交换、重写 heredoc 与超大工具结果，并保留已漂移的系统提示词，从而使暖前缀逐字节一致。该能力默认关闭，注册一个宿主投影和一个 `@messageProjection`。

## 事件与投影

每次冷决策追加一条仅日志的 `context/optimize` 事件，携带 `decisionId`、`reason: 'cache-cold'`、`marker`、已锁存 `policy: { optimize, trim }`、`trimAnchorSeq`、完整活动 `droppedSeq` 与 `rewritten` 集，以及 `restored` 条目。消息投影先为被取代的优化器变更恢复基线内容，再应用确定性重写并清空被丢弃消息，同时保留持久事件与消息身份。由于每条事件都声明完整活动集，重复派生与分离回放会复现相同请求字节，后续冷决策也能在关闭裁剪或优化时恢复消息。

仅宿主 `contextOptimizer` 投影折叠最新锁存策略、裁剪锚点、活动目标 id 与决策计数。`stateOf(session)` 读取它而不追加事件；`statusFor(session)` 还报告待生效策略变化、活动计数、冻结计数器以及按配置软/硬比例分类的 token-meter 压力。

## 冷度、浪费 id 与 compaction

配置了 `cache_ttl_seconds` 时冷度使用该值；否则在可用时使用有效保温路由 TTL；再否则使用 300 秒短缓存默认值，并与日志中最近真实请求时间比较。在计算自身决策之前，若挂载了 context-wasted 服务，优化器会请求 `ctx.contextWaste.dropForSession(session, { cold: true })`，使已标记配对仍复用现有 `context/wasted-drop` 投影。compaction 替换节点不会成为垃圾清理/重写目标；`pruning.enabled` 把超大工具结果省略留给 `dsh-compaction-tool-result-pruner`。

## 系统提示词冻结

优化器的 `system-prompt/assemble` 监听器把当前展示的具名提示词分段身份与渲染文本，和从 `system/message` 事件折叠出的已提交有效分段比较。仅内容漂移在温暖时从首次延迟起最多保留 `freeze_max_hold_minutes`；结构漂移从冻结时间起不超过同一上限；缓存变冷、compaction 重建或首个非系统历史位置变化时立即采纳。保留时返回已提交分段列表，因此不记录新 `system/message`；采纳时由系统提示词服务记录普通更新。活动的完整提示词分段会立即采纳，因为 `system-prompt` 在 waterfall 之后会恢复其完整贡献。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Session](session.zh.md)

Source: [`packages/context/context-optimizer/src/index.ts`](../../packages/context/context-optimizer/src/index.ts)
<!-- END GENERATED cordis-surface -->
