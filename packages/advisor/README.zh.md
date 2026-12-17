---
description: "顾问组地图：为第二个咨询模型提供节奏、准入、账本、证据与关卡。"
kind: "package-group"
---

# packages/advisor

[English](README.md) | 中文

## 概述

顾问组让执行器在明确的节奏策略、持久账本、证据包与提交关卡下调用更强的咨询模型。`advisor` 负责服务、纯领域、Session 事件词汇与宿主投影；`tool-advisor` 暴露面向模型的 `advisor` 工具；`advisor-driver` 将该能力绑定到 agent 与工具生命周期钩子。三行在基础 bundle 中默认关闭，因此现有 profile 的工具目录与成本保持不变。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`advisor`](advisor/README.zh.md) | 负责节奏、准入、账本、证据收集、咨询调用、持久 Session 投影与感知重启的状态读取 | `ctx.advisor` |
| [`tool-advisor`](tool-advisor/README.zh.md) | 把 `advisor` 工具交给模型以进行一次顾问咨询 | 注册到 `ctx.tools` |
| [`advisor-driver`](advisor-driver/README.zh.md) | 将节奏提示、完成与提交关卡、检查点、卡住检测与工具结果注记绑定到 agent 与工具钩子 | `agent/*`, `tools/*` |

-----

<a id="related-documentation"></a>
## 相关文档

- [顾问子系统](../../docs/subsystems/advisor.zh.md)——事件、投影状态与咨询约定。
- [生成的工具目录](../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-advisor)——模型接收的 `advisor` 工具 schema。
- [生成的配置目录](../../docs/config-catalog.zh.md#deepseek-aidsh-advisor)——每个受支持的顾问配置字段与范围。
- [顾问服务与状态 Agent Note](../../.agents/notes/proposed/architecture/2026-12-17-advisor-service-and-state.zh.md)——为什么状态采用事件溯源、为什么审批绑定进程启动 id。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
