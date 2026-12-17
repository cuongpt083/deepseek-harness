---
description: "基于浪费上下文服务的面向模型 mark_context_wasted 工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-context-wasted

[English](README.md) | 中文

## 概述

`dsh-tool-context-wasted` 仅在 `ctx.contextWaste.enabled` 为 true 时注册面向模型的 `mark_context_wasted` 工具。工具通过浪费上下文服务解析最近或显式工具调用/结果 id，记录一条持久 `context/wasted` 标记，并返回简短计数注记。空选择或无匹配 id 返回模型错误码 `context_wasted_empty`。基础 bundle 在该服务 row 旁提供默认关闭的 row。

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

将插件与 `ctx.tools` 和 `ctx.contextWaste` 一起挂载。`Config` 接受 `toolName`（默认 `mark_context_wasted`）。服务关闭时插件不注册任何内容，因此工具从目录中消失。

### 参数与结果

工具接受 `{ recent?: integer 1..50, ids?: string[], reason?: string }`；`recent` 或 `ids` 至少一个必须标识当前工具结果。显式 `ids` 是十进制 Session 序号，命名当前工具结果或工具调用。成功调用返回 `Marked N context item(s) as wasted`，并在提供时附带裁剪后的原因。无效范围返回工具参数错误；空或无匹配选择返回带相同机器可路由错误码的 `context_wasted_empty`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

### 设计概念

`src/index.ts` 在插件应用时检查 `ctx.contextWaste.enabled`，并通过 `ctx.tools.register` 注册一个 `defineTool` 定义。工具参数委托给 `ctx.contextWaste.mark`，由其执行表面校验、去重、事件记录与上限约束。展示使用带稳定标题的通用卡片。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 工具注册、schema、描述、展示与委托 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [生成工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-context-wasted)——完整的 `mark_context_wasted` schema 与描述。
- [Context 浪费服务](../context-wasted/README.zh.md)——事件词汇、上限与冷缓存丢弃规则。
- [Context 保温子系统](../../../docs/subsystems/context-keepwarm.zh.md)——服务与事件语义。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 `mark_context_wasted`

#### 模型看到的内容

能力启用时看到生成[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-context-wasted)中记录的 schema；`contextWaste.enabled` 为 false 时不在目录中。每次成功调用返回一条简短文本注记，说明已标记项数量与可选原因；每次失败返回 `Error: <message>`，无匹配时携带 `context_wasted_empty`。

#### Token 影响

每次调用有一次受限工具调用与简短文本结果；标记事件本身不增加模型 token。缓存变冷时，被丢弃配对按 context-wasted 服务所述减少后续请求 token。

#### KV 缓存影响

工具调用及其结果追加在既有历史之后，保留先前前缀。后续标记驱动的冷缓存配对丢弃仅从最早丢弃配对起使缓存复用失效。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **关闭时工具不可见**——`contextWaste.enabled` 为 false 时插件不注册内容；请先启用服务 row。
- **id 是表面序号**——来自压缩或被替换表面以及未知的 id 会被忽略。
- **无暂存或提案字段**——v1 没有暂存写入提案集成。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
