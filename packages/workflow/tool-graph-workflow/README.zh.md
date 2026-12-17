---
description: "面向模型的 workflow_run 工具，用于启动、控制和回答图工作流。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-graph-workflow

[English](README.md) | 中文

## 概述

`dsh-tool-graph-workflow` 在 `ctx.graphWorkflows.enabled` 为 true 时暴露面向模型的 `workflow_run` 工具。它为调用方 Session 绑定的单个图工作流执行启动、查看、恢复、取消、接受变化后的图以及排队人工回答。能力关闭时工具不注册任何内容；缺少图工作流服务而加载本包会在加载时失败。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 调用工具

`workflow_run` 接受可选 `action`（默认 `start`）、可选 `ref`、可选 `input` 和可选 `reason`：

- `start` 启动 `ref` 指定的 bundle；`input` 成为工作流输入，并注入第一条步骤消息开始运行。
- `resume` 要求 `ref` 匹配当前绑定，并重置等待、重试和轮次计数。
- `cancel` 关闭绑定的运行；`reason` 默认为 `cancelled by user`。
- `status` 返回 Session 的投影运行状态而不写入事件。
- `accept_graph_change` 在 `graph_changed` 拒绝后重新固定磁盘上的 bundle 并继续。
- `human_answer` 把 `input`（省略 `input` 时用 `reason`）携带的回答排队供恰好一个 human 步骤消费；步骤打开前到达的回答会保留到其打开。

每个结果都渲染为纯文本：动作标题后跟投影运行状态 JSON，并按 `maxResultChars` 字符上限截断并给出截断提示。工具错误保留图工作流错误码与精确消息（例如 `run ... still active` 或 `ref is required for action start`）。

### 配置

| 字段 | 默认 | 含义 |
|---|---|---|
| `toolName` | `workflow_run` | 要注册的面向模型工具名。 |
| `maxResultChars` | `50000` | 渲染结果文本的字符上限。 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-graph-workflow)是每个接受字段及其范围的完整来源。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计概念

插件注入 `tools` 与 `graphWorkflows`。当服务的 `enabled` 为 false 时，`apply` 直接返回而不注册任何内容，因此默认 profile 的工具目录保持不变。每个动作都在 `execute` 中校验必填字段、从工具运行时解析调用 agent、委托给图工作流服务，并把结果投影渲染为受限 JSON 文本。

### 源映射

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件 name/inject/Config、工具注册、参数校验、渲染 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [图工作流服务](../graph-workflow/README.zh.md) — 持久事件、投影、注册表和驱动。
- [工作流子系统](../../../docs/subsystems/workflow.zh.md) — 工作流契约与事件。
- [生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-graph-workflow) — 模型收到的精确 schema。
- [分组地图](../README.zh.md) — 工作流包。

-----

<a id="model-experience"></a>
## 模型体验

### `workflow_run` 工具

#### 模型看到什么

当 `graphWorkflows.enabled` 为 true 时，每个父请求都会收到生成的[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-graph-workflow)中的 `workflow_run` 工具 schema：action 枚举、可选 ref、input 与 reason 字段，以及说明每个动作和步骤结果 JSON 协议的描述。每次调用返回带动作标题和投影运行状态的文本结果；步骤提示本身由 `dsh-graph-workflow` 作为带来源用户消息投递。

#### Token 影响

启用时每个请求固定工具 schema token，加上每次调用一份受限结果文本（最多 `maxResultChars` 字符）。步骤提示 token 由 `dsh-graph-workflow` 负责。

#### KV Cache 影响

启用期间工具 schema 在请求间保持稳定，因此保留早先提示前缀。工具调用与结果正常追加到历史；按 `maxResultChars` 截断的结果把提示包含在追加的结果文本内。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **无独立管理命令** — 启动、状态、恢复、取消、接受图变化与人工回答共用 `workflow_run` 工具。
- **每个 Session 一个绑定运行** — 第二次 `start` 以 `run ... still active` 失败而非排队。
- **关闭时隐藏工具** — 需要启用图工作流服务后工具才接受调用；缺少该服务时本包加载失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

延后方向：在工具已覆盖所有操作的情况下暂不需要独立管理命令表面。

</details>
