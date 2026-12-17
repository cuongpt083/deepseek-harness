# Agent Note: 上下文优化器事件与冻结投影

Status: proposed

[English](2026-12-17-context-optimizer-projection.md) | 中文

## 问题

冷缓存载荷优化会改变模型可见前缀：裁剪旧回合、清理垃圾交换、重写 heredoc 与超大工具结果，并在提供方缓存温暖时保留已漂移的系统提示词。原实现只把已采纳指纹与冻结提示词保存在进程内存中，因此重启会丢失已采纳形态，请求派生也无法从持久日志复现。系统提示词漂移还依赖文本正则，而不是 harness 的具名提示词分段。

## 提案

在 `packages/context/context-optimizer` 新增默认关闭的 `@deepseek-ai/dsh-context-optimizer`，暴露 `ctx.contextOptimizer`。在每一步之前，当缓存变冷时，它从投影基线表面计算一条完整决策，并追加一条仅日志的 `context/optimize` 事件，携带已锁存策略、裁剪锚点、完整活动丢弃 id 集、完整活动重写内容以及被恢复的消息。注册的 `@messageProjection` 在保留持久事件与身份的同时把决策应用到消息内容；后续每条冷决策都声明完整活动集，因此被取代的丢弃与重写会恢复基线内容。暖步骤不追加决策，并保持此前前缀逐字节一致。

配置了 `cache_ttl_seconds` 时冷窗口来自该字段；否则在可用时使用保温路由 TTL；再否则使用 300 秒短缓存 TTL。服务先读取现有 `wastedContext` 状态，并在计算自身决策前请求 `ctx.contextWaste.dropForSession(session, { cold: true })`，使已标记配对复用现有 `context/wasted-drop` 投影，而不是第二套丢弃机制。由 compaction 拥有的表面替换不会成为垃圾清理/重写目标；`pruning.enabled` 把超大工具结果省略留给 `dsh-compaction-tool-result-pruner`；`token-meter` 提供状态中报告的压力分类与配置的软/硬比例。

系统提示词冻结作为 `system-prompt/assemble` waterfall 监听器运行。它把当前展示的具名提示词分段身份与渲染文本和已提交 `system/message` 有效分段比较。仅内容漂移在温暖时从首次延迟起最多保留 `freeze_max_hold_minutes`；结构漂移在温暖时从冻结时间起不超过同一上限；缓存变冷、compaction 重建或首个非系统历史位置变化时立即采纳。保留时把已提交分段列表返回给展示，因此不记录新 system/message；采纳时由系统提示词服务记录其普通 `system/message`。

## 已考虑备选方案

**把已采纳指纹和冻结提示词保存在内存中。** 重启会丢失已采纳形态，请求派生依赖日志中不存在的运行时状态。在持久事件中记录完整活动决策并配纯投影，可从日志重建相同请求字节。

**存储增量的逐决策丢弃与重写。** 当后续冷决策关闭裁剪、垃圾清理或重写时，增量条目无法恢复被取代的变换。用显式恢复替换完整活动集，可保留旧事件并允许恢复，而无需替换表面节点。

**通过重写最新系统消息来冻结提示词。** 重写会重复系统提示词所有者的准入逻辑并破坏其分段通知。保留装配展示使此前提交的分段保持权威，并把消息记录留给所有者。

**在优化器内部运行第二套比例裁剪器。** D5 把工具结果与两层裁剪委托给 `dsh-compaction-tool-result-pruner` 和 `dsh-compaction-basic`；优化器跳过替换节点，并在配置时把大结果省略留给 compaction。

## 验收标准

- AC-96 通过：仅当缓存变冷时才采纳前缀变更，重写确定性，当前回合与 compaction 替换受保护，系统提示词保留受配置上限约束，阈值有校验默认值，所有模型可见变化都经过会话事件与投影。
- `test_optimizer.py` 与 `test_auto_optimize.py` 的优化器用例由纯变换测试、服务冷/暖测试以及录制会话快照覆盖。
- 读取 `stateOf`/`statusFor` 不追加事件；关闭配置不添加事件或模型可见变化。

## 风险

首次裁剪或重写长寿命前缀的冷决策会有意从该点起使提供方缓存复用失效。在下一次冷步骤前，通过回放完整已记录决策而不是在投影中重新评估配置或墙钟状态来保持前缀稳定。保留已漂移系统提示词会把新指令推迟到缓存变冷、compaction 重写或保留上限；完整提示词分段受当前 `system-prompt/assemble` 恢复规则限制而无法保留，会立即采纳。
