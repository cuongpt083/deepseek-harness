---
description: "workflow 组地图：把步骤状态持久化到 Session 并暴露 workflow_run 工具的图工作流。"
kind: "package-group"
---

# packages/workflow

[English](README.md) | 中文

## 概述

workflow 组提供代码驱动的图工作流，把步骤状态持久化到 Session，并向模型暴露 `workflow_run` 与 `workflow_distill` 工具。运行从持久 Session 事件重建，服务在启用前保持关闭。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`graph-workflow`](graph-workflow/README.zh.md) | 运行带持久步骤状态、汇合、图固定与人工关卡的数据驱动图工作流 | `ctx.graphWorkflows` |
| [`tool-graph-workflow`](tool-graph-workflow/README.zh.md) | 在图工作流启用时把 `workflow_run` 与 `workflow_distill` 工具交给模型 | 注册到 `ctx.tools` |

-----

<a id="related-documentation"></a>
## 相关文档

- [图工作流子系统](../../docs/subsystems/graph-workflow.zh.md)——bundle 契约、持久事件与错误文本。
- [生成的工具目录](../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-graph-workflow)——模型接收的 `workflow_run` 工具 schema。
- [图工作流 seam Agent Note](../../.agents/notes/proposed/architecture/2026-12-17-graph-workflow-seam.zh.md)——为什么图工作流是同级 seam。
- [生成的配置目录](../../docs/config-catalog.zh.md#deepseek-aidsh-graph-workflow)——每个受支持的图工作流配置字段。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
