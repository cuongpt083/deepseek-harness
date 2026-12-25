---
description: "缓存感知上下文优化器：冷缓存历史裁剪、垃圾清理、确定性重写、浪费 id 交接、系统提示词冻结与 token-meter 压力。"
kind: "package-reference"
---

# @deepseek-ai/dsh-context-optimizer

[English](README.md) | 中文

## 概述

`dsh-context-optimizer` 提供 `ctx.contextOptimizer`：冷缓存载荷优化器，执行按块对齐的历史裁剪、垃圾交换清理、heredoc 与超大工具结果确定性重写、把已标记配对交给现有 `context/wasted-drop` 投影，并在提供方提示缓存温暖时保留已漂移系统提示词。每条完整决策记录在一条仅日志 `context/optimize` 事件中，纯 `@messageProjection` 应用丢弃、重写和恢复，同时保留持久事件与消息身份。该能力默认关闭；直到在冷缓存上启用前不改变模型可见字节。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

将插件与 `ctx.sessions`、`ctx.sessionProjections`、`ctx.systemPrompt` 和 `ctx.tokenMeter` 一起挂载。它注册 `ctx.contextOptimizer`、宿主 `contextOptimizer` 投影、`context/optimize` 消息投影、`agent/pre-step` 冷决策钩子以及 `system-prompt/assemble` 冻结监听器。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-context-optimizer)列出全部字段。

### 配置与默认值

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `false` | 总开关；关闭时不添加事件或模型可见变化。 |
| `optimize` | `false` | 冷缓存垃圾清理与确定性重写。 |
| `trim.enabled` / `trim.max_turns` | `false` / `20` | 按块对齐历史裁剪，上限 1–10000 回合。 |
| `pruning.enabled` | `false` | 为 true 时由 compaction 拥有超大工具结果省略，优化器跳过。 |
| `pruning.keep_last_assistants` | `3` | 裁剪时保留的最少 assistant 消息数（0–100）。 |
| `pruning.soft_trim_ratio` / `hard_clear_ratio` | `0.3` / `0.5` | 状态中报告的 token-meter 压力比例。 |
| `pruning.min_prunable_tool_chars` | `50000` | 优化器确定性大结果省略阈值。 |
| `freeze_system_prompt` / `freeze_max_hold_minutes` | `false` / `60` | 温暖时保留漂移系统提示词，上限 1–1440 分钟。 |
| `cache_ttl_seconds` | `null` | 冷窗口覆盖秒数（30–86400）；null 使用保温路由 TTL，再否则 300 秒。 |

### 操作与事件

在每一步之前，缓存变冷时，优化器先请求 `ctx.contextWaste.dropForSession(session, { cold: true })`（若可用），使已标记配对仍使用 `context/wasted-drop`。随后它从排除自身先前投影的基线表面计算完整决策，并追加一条 `context/optimize` 事件，携带 `{ decisionId, reason: 'cache-cold', marker, policy, trimAnchorSeq, droppedSeq, rewritten, restored }`。`stateOf(session)` 读取 `{ latched, trimAnchorSeq, droppedSeq, rewrittenSeq, decisions }` 而不追加；`statusFor(session)` 额外提供待生效标志、计数、token-meter 压力和冻结计数器，也不追加。

启用自动压缩时，压力状态使用实时 Agent 最近一次路由请求的已配置软压缩预算，并受报告的模型容量限制；否则使用报告的模型容量。可选 `budget` 字段也报告自动压缩是否关闭。预算不等同于实际压缩阈值，后者可能更低。没有实时归属 Agent、路由请求或支持预算的后端时，预算不可用。

`context/optimize` 是 `@messageProjection` 事件。其纯投影为被取代的优化器变更恢复基线内容，为重写应用精确确定性替换内容，并清空被丢弃消息，同时保留消息身份、全部先前持久事件和其他插件投影。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

### 设计概念

`config.ts` 在加载时校验嵌套范围与未知键。`optimizer.ts` 保存纯垃圾分类、确定性 heredoc/结果/提示重写与按块对齐裁剪选择。`decision.ts` 是纯消息投影，`projection.ts` 折叠宿主状态，`freeze.ts` 对照已提交具名提示词分段检测漂移，`index.ts` 拥有 pre-step 决策、wasted 上下文交接、compaction 替换排除和 token-meter 状态。每条冷事件声明完整活动集，因此后续冷决策会恢复被取代的丢弃与重写，而不是累积不可逆变更。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `ContextOptimizerService`：冷度、决策、wasted 交接、冻结监听器、状态 |
| [`src/config.ts`](src/config.ts) | `Config`、默认值、嵌套范围与键校验 |
| [`src/types.ts`](src/types.ts) | 事件负载、宿主投影状态、`SessionEventMap` 增强 |
| [`src/optimizer.ts`](src/optimizer.ts) | 纯垃圾分类、确定性重写、裁剪切口 |
| [`src/decision.ts`](src/decision.ts) | 纯 `context/optimize` 消息投影 |
| [`src/projection.ts`](src/projection.ts) | 仅宿主 `contextOptimizer` 投影 |
| [`src/freeze.ts`](src/freeze.ts) | 已提交系统分段折叠与有界漂移评估 |
| [`src/error.ts`](src/error.ts) | 带稳定错误码的 `ContextOptimizerError` |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [上下文优化器子系统](../../../docs/subsystems/context-optimizer.zh.md)——事件词汇、冻结语义与生成的 Cordis API。
- [上下文优化器投影 Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-context-optimizer-projection.zh.md)——设计理由与备选方案。
- [浪费上下文](../context-wasted/README.zh.md)——浪费 id 标记与被复用的 `context/wasted-drop` 投影。
- [工具结果裁剪器](../../compaction/compaction-tool-result-pruner/README.zh.md)——compaction 拥有的大结果裁剪。

-----

<a id="model-experience"></a>
## 模型体验

### 冷缓存载荷优化

#### 模型看到的内容

缓存变冷时，裁剪边界之前的旧回合与垃圾交换会从模型可见请求历史中省略，一次性 heredoc 命令体和超大工具结果被确定性省略标记替换，过期 todo/prune/advisor 提示从较早工具结果中剥离。当前回合与 compaction 替换节点绝不会成为目标。缓存温暖时逐字节回放先前已记录形态；后续关闭裁剪或优化的冷决策会把被取代消息恢复为基线内容。启用 `freeze_system_prompt` 时，已漂移系统提示词在温暖时保留为先前提交分段，直到保留上限、缓存变冷或历史重写才采纳。

#### Token 影响

裁剪与丢弃会从后续每次请求移除旧回合与失败交换，直到恢复；heredoc 与结果重写减少最大重复工具载荷；过期提示剥离缩短较早工具结果。仅日志 `context/optimize` 决策不增加模型 token，状态压力读取使用 `token-meter` 且不记录日志。

#### KV 缓存影响

冷前缀变更会有意从最早变更消息起使提供方提示缓存复用失效，而暖请求重新应用完整已记录决策并保持逐字节一致。丢弃/重写只在冷决策改变活动集时推进；系统提示词保留防止暖漂移破坏缓存前缀，直到应采纳时。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **完整提示词分段无法保留**——`system-prompt` 在装配 waterfall 后恢复活动的完整分段，因此完整提示词漂移即使温暖也会立即采纳。
- **没有两层比例裁剪器**——D5 把比例与大结果裁剪委托给 `compaction-tool-result-pruner` 与 `compaction-basic`；`soft_trim_ratio`/`hard_clear_ratio` 只在状态中分类 token-meter 压力。
- **没有 Web UI 或独立存储**——宿主状态只由 `context/optimize` 事件与运行时冻结计数器推导；没有每会话优化器覆盖命令。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
