---
description: "顾问的 agent 生命周期驱动：提示、关卡、检查点、卡住检测与工具结果注记。"
kind: "package-reference"
---

# @deepseek-ai/dsh-advisor-driver

[English](README.md) | 中文

## 概述

`dsh-advisor-driver` 将顾问能力绑定到 agent 与工具生命周期钩子。它统计持久工作步骤与已写文件，投递固定标记的提示，在账本仍有未关闭发现时阻止回合完成，在同一状态首次阻止后或达到每回合上限时放行完成关卡，在账本等待用户决定时让出，强制执行提交与目标关卡，触发检查点，按与参数无关的签名检测重复失败，并把字节稳定的注记追加到工具结果。驱动没有自身配置，插件行禁用时不添加任何监听。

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

### 生命周期集成

插件注入 `advisor` 与 `tools`。在 `agent/pre-step` 同步 transcript 缩小重置、清除每回合卡住计数器与完成关卡进度，并在目标 `tool/result` 记录后冲刷排队的工具注记。在 `tools/pre-execute` 在写入工具正文运行前拒绝匹配的 `before_write` 检查点，在没有已批准评审时以 `advisor_review_required` 拒绝 `update_goal` 完成，并对没有覆盖评审或一次性用户授权的高风险动作通过 `ctx.approval` 询问。在 `tools/post-execute` 观察失败与写入以检测卡住签名并触发 `after_exec` 与运行中检查点。在 `agent/turn-stopping` 为未关闭账本发现追加 `advisor/gate` 并 steer，除非账本等待用户或完成关卡本轮已阻止同一状态一次或已达到每回合上限；然后发出至多一条带标记保护的提示并 steer 下一步，账本等待用户时跳过提示。

### 配置

驱动接受空 `Config { }`；任何提供的键都会在加载时失败。完成关卡每回合上限位于顾问插件配置的 `done_gate_max_blocks_per_turn`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计概念

驱动只保存进程内计数器（按签名的失败计数、待处理注记队列、待处理提交审批、一次运行中注记标记与完成关卡进度）；持久计数器与文件来自顾问投影的 `tool/call` 折叠，因此不读写可变 Session metadata。待处理注记等待工具结果事件存在后，追加指向其序列的 `advisor/tool-note`（重复失败还追加 `advisor/stuck`）。来自 `ctx.approval` 的提交关卡批准记录为 `advisor/user-approval` 并由允许的调用立即消费；匹配的持久一次性批准在动作运行前被消费。

### 源映射

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件 name/inject/Config 与 agent/tools 生命周期监听 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [顾问服务](../advisor/README.zh.md)——纯决策、咨询流程、事件与投影。
- [顾问子系统](../../../docs/subsystems/advisor.zh.md)——持久状态与拒绝词汇。
- [组地图](../README.zh.md)——顾问包。

-----

<a id="model-experience"></a>
## 模型体验

间接通过 `dsh-advisor` 记录的提示、关卡消息与工具结果注记影响模型，驱动将其以带来源的 `user/message` 事件、steering 消息、工具拒绝与持久注记事件投递。完成关卡可在同一状态首次阻止后或达到每回合上限时带着未关闭账本发现放行回合；账本等待用户决定时跳过完成关卡与提示，直到真实用户消息到达。

#### KV 缓存影响

提示与关卡消息在后续请求后追加新的用户消息而不改写先前历史；每个工具结果注记由顾问消息投影应用到较早的结果节点，因此只有该节点之后的请求变化，且同一持久事件产生相同的追加字节。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **没有房间或多 agent 关卡**——房间评审与跨 agent 顾问协调不在 v1 内。
- **运行中注记需要工具结果**——排队的注记只在目标 `tool/result` 出现在日志后冲刷；从未产生结果的调用不会留下注记事件。
- **目标关卡针对 `update_goal`**——驱动直接阻止 `update_goal` 完成，不推断任意目标状态工具。
- **提交候选读取依赖 Git**——没有可读索引 manifest 的本地提交关卡会失败关闭，而不是授予批准。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
