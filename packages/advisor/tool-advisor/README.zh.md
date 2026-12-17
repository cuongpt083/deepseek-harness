---
description: "用于请求一次顾问咨询的面向模型的 advisor 工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-advisor

[English](README.md) | 中文

## 概述

`dsh-tool-advisor` 在 `ctx.advisor` 上暴露面向模型的 `advisor` 工具。只要顾问服务已挂载，工具就保持注册：没有配置 preset 时返回 `advisor_disabled` 而不调用模型，因此工具目录在不同配置下保持稳定。它接受可选的 `focus` 与 `files` 参数，并渲染完整的咨询载荷文本，包括拒绝码与建议。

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

`advisor` 接受可选 `focus` 字符串（截断到 500 字符）与可选 `files` 路径数组（最多 5 个非空路径）。它把两者传给 `ctx.advisor.consult()`，转发调用工具的信号以支持取消，并原样返回结果文本。`advisor_disabled`、`advisor_error`、`advisor_unavailable`、`insufficient_context`、`in_flight`、`not_needed`、`budget_exhausted`、`max_uses_exceeded` 与 `turn_limit` 等拒绝码在返回文本中携带固定指引。

### 配置

| 字段 | 默认 | 含义 |
|---|---|---|
| `toolName` | `advisor` | 要注册的面向模型的工具名。 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-advisor)是每个接受字段与范围的完整来源。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计概念

插件注入 `tools` 与 `advisor`。它注册一个独立宿主模式的 `defineTool` 定义，通过工具 schema 校验参数，并把执行委托给顾问服务而不缓冲或改写响应。挂起与完成的 UI 卡片是 `focus` 的通用摘要。

### 源映射

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件 name/inject/Config、工具注册、展示与执行委托 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [顾问服务](../advisor/README.zh.md)——节奏、证据、账本与咨询行为。
- [顾问子系统](../../../docs/subsystems/advisor.zh.md)——持久事件与投影状态。
- [生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-advisor)——模型接收的精确 schema。
- [组地图](../README.zh.md)——顾问包。

-----

<a id="model-experience"></a>
## 模型体验

### `advisor` 工具

#### 模型看到的内容

父请求接收生成的[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-advisor)中记录的 `advisor` 工具 schema：可选 `focus` 与 `files` 参数、使用指引以及拒绝码列表。每次调用返回纯文本，内容要么是带建议、尾注、注记、检查点与预算警告的 `ADVISOR (<model>) — advice ...` 载荷，要么是以机器码开头的拒绝载荷。

#### Token 影响

顾问服务挂载期间每个请求产生固定工具 schema token，每次调用返回一个文本块；失败或拒绝调用返回简短固定模板。建议与证据 token 成本由 `dsh-advisor` 负责。

#### KV 缓存影响

无论是否配置 preset，工具 schema 与描述在请求间保持稳定，因此请求前缀可缓存；只有追加的工具调用与结果变化。建议文本与提示词缓存由顾问服务负责。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **禁用时工具仍可见**——未配置 preset 时在工具结果中返回 `advisor_disabled` 而不是隐藏 schema，以保持目录稳定。
- **没有单独的顾问管理工具**——模式与会话覆盖属于服务操作；只有咨询表面面向模型。
- **没有专用 UI 卡片细节**——通用调用与结果卡片展示焦点摘要与渲染文本。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
