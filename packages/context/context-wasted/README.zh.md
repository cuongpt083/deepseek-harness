---
description: "浪费上下文服务：记录已吸收工具调用/结果配对的持久标记、冷缓存丢弃决策、宿主投影与纯消息投影。"
kind: "package-reference"
---

# @deepseek-ai/dsh-context-wasted

[English](README.md) | 中文

## 概述

`dsh-context-wasted` 提供 `ctx.contextWaste`：面向模型已吸收工具调用与结果的仅日志 `context/wasted` 标记事件、上限为 `maxIds` 的仅宿主 `wastedContext` 投影，以及在下一步 agent 之前追加一条 `context/wasted-drop` 决策事件的冷缓存配对丢弃规则。纯消息投影在派生请求历史时应用每条已记录决策，因此被丢弃的调用/结果配对从不修改持久日志，从日志重建也得到相同字节。该能力默认关闭，在模型标记配对且缓存变冷前不添加模型可见内容。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

将插件与 `ctx.sessions` 和 `ctx.sessionProjections` 一起挂载；`agent/pre-step` 提供在下一步模型之前评估冷度的钩子。通过 `enabled: true` 启用；生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-context-wasted)列出 `maxIds`、`cold_after_seconds` 与 `drop_pair` 的范围。`ctx.contextWaste.enabled` 报告配套 `mark_context_wasted` 工具是否应注册。

### 操作与事件

`ctx.contextWaste.mark(session, { recent?, ids?, reason? })` 解析 `recent`（最近 1–50 个工具结果）或命名工具调用或结果的显式十进制 Session 序号 id，无匹配时抛出 `context_wasted_empty`，并追加一条 `context/wasted` 事件。`stateOf(session)` 在不追加事件的情况下读取 `{ ids, dropped }`。`dropForSession(session)` 评估配置的冷阈值（或适用时的保温路由 TTL），并为符合条件的更早回合配对追加一条包含已排序表面序号 id 的 `context/wasted-drop` 事件；当前回合始终受保护。

`context/wasted-drop` 是 `@messageProjection` 事件。其纯投影从 assistant 消息移除匹配的 tool-call 块并清空配对工具结果，同时保留消息身份和持久事件。投影后的空消息不派生 transcript 条目，因此重复派生和分离的 `foldSurface` 回放产生相同请求字节。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

### 设计概念

`config.ts` 校验范围与未知键，`projection.ts` 在跟踪已丢弃序号 id 的同时为标记 id 去重并限制上限，`wasted-drop.ts` 是从 `./wasted-drop` 导出供分离回放使用的纯消息解释器，`index.ts` 负责 id 解析、冷度评估、当前回合保护和决策记录。读取状态从不追加事件。每项决策只记录一次配对丢弃；符合条件的已标记配对不会被丢弃两次。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `ContextWastedService`：标记、冷度、配对选择、pre-step 钩子 |
| [`src/config.ts`](src/config.ts) | `Config`、默认值、范围与键校验 |
| [`src/types.ts`](src/types.ts) | 事件负载、投影状态、`SessionEventMap` 增强 |
| [`src/projection.ts`](src/projection.ts) | 仅宿主 `wastedContext` 投影工厂 |
| [`src/wasted-drop.ts`](src/wasted-drop.ts) | 纯 `context/wasted-drop` 消息投影 |
| [`src/error.ts`](src/error.ts) | 带稳定错误码的 `ContextWastedError` |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Context 保温子系统](../../../docs/subsystems/context-keepwarm.zh.md)——事件词汇、服务 API 与冷丢弃语义。
- [Context-wasted 投影 Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-context-wasted-projection.zh.md)——设计理由与备选方案。
- [Tool context wasted](../tool-context-wasted/README.zh.md)——面向模型的 `mark_context_wasted` 工具。
- [缓存保温](../../llm/cache-keepwarm/README.zh.md)——启用时用于冷度的有效路由 TTL。

-----

<a id="model-experience"></a>
## 模型体验

### 冷缓存配对丢弃

#### 模型看到的内容

缓存变冷时，来自更早回合的已标记工具调用/结果配对会从模型可见请求历史中省略：匹配的 tool-call 块从 assistant 消息中移除，配对的工具结果消息消失。日志中较早的持久事件与消息身份保持不变；当前回合的配对绝不会被丢弃。

#### Token 影响

丢弃配对会从后续每次请求中移除配对工具结果内容及其工具调用参数，减少已标记内容的提示词 token。`context/wasted-drop` 决策本身是仅日志事件，不增加模型 token。

#### KV 缓存影响

对冷前缀的首次丢弃会有意从最早被丢弃配对起使提供方提示缓存复用失效；缓存温暖的请求保持字节相同。对同一已记录决策的重复派生产生相同字节，后续丢弃只从新配对起改写后缀。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **本包只负责冷缓存配对丢弃**——历史裁剪、垃圾清理、确定性重写和系统提示词冻结位于 [context-optimizer](../context-optimizer/README.zh.md)，它复用本包的投影和丢弃决策。
- **标记 id 是序号**——显式 id 命名当前表面的工具结果或工具调用；未知 id 被忽略。
- **当前回合配对受保护**——即使已标记且缓存变冷，活动回合的配对仍保留在请求中。
- **无 Web UI 或独立存储**——状态只存在于 Session 日志和宿主投影中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
