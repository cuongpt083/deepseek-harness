---
description: "图工作流服务：bundle 格式、纯状态机、持久 Session 投影、注册表与 agent 生命周期驱动。"
kind: "package-reference"
---

# @deepseek-ai/dsh-graph-workflow

[English](README.md) | 中文

## 概述

`dsh-graph-workflow` 运行数据驱动的图工作流：markdown bundle 声明步骤、汇合、决策、人工关卡和结束状态，本服务负责解析、校验、`graph_hash` 固定、工作区与技能查找、持久 Session 事件、agent 生命周期驱动，以及带 `/workflow save` 的 draft 蒸馏。运行状态由 session 事件重建而非工作区文件，因此每个已完成步骤都能跨越崩溃切点保留，恢复不会重跑 `done` 步骤。服务注册为 `ctx.graphWorkflows`，且仅在 `enabled` 为 true 时启用。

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

### Bundle 与校验

一个 bundle 是包含 `workflow.md` 和 `steps/<slug>.md` 的目录。`workflow.md` frontmatter 声明 `start`（如 `[[plan]]` 的 wikilink）、可选 `name`、`description` 和 `max_events`。每个步骤 frontmatter 声明 `type`（`task`、`decision`、`parallel`、`join`、`human` 或 `end`）、可选 `title`、`max_attempts`（默认 10）、`on_fail`（`abort` 或 `continue`）以及 human 关卡可选的 `user_quote`。`## Next` 段列出 `[[slug]]` 边和可选的 `— when: <condition>`，`## Output` 段携带受支持子集的 JSON Schema（`type`、`required`、`properties`、`enum`、`items`、`additionalProperties: false`）。

阻止运行错误包括：缺失或悬空 `start`、未知步骤类型、无效 `on_fail`、schema 语法错误、悬空边、带出边的 `end`、少于两条边的 decision、route enum 值不在边中、少于两条分支的 parallel。警告包括：decision 缺少 `when`、task/human/join 有多条边、非 end 步骤无出边、不可达步骤、同一环上有两个 join。`strict: true` 会把缺少 decision schema 和边不在 route enum 中提升为错误。

图固定哈希覆盖 `start`、`max_events` 以及每个步骤的 `type`、`on_fail`、`max_attempts`、带 `when` 的边和 schema；正文与标题不参与。哈希变化会以 `graph_changed` 拒绝完成，直到 `accept_graph_change` 或恢复接受新图。

### 操作与持久状态

`ctx.graphWorkflows.start(agent, { ref, input? })` 启动绑定到该 Session 的唯一运行；`resume` 重置等待、重试与轮次计数且不重跑 `done` 步骤；`cancel` 以 `cancelled` 关闭运行；`acceptGraphChange` 重新固定变化后的 bundle；`humanAnswer` 把用户回答排队供恰好一个 human 步骤消费；`status` 无副作用读取投影；`list` 枚举工作区和技能 bundle（包含带错误的损坏项）。引用格式为 `workflowsRoot` 下的 `<slug>` 或 `<skill>/<subdir>/<slug>` 下的 `skill:<skill>/<slug>`。同一工作区下工作区查找优先；隐藏目录和路径穿越会被拒绝。运行 id 由时间戳、进程 id 和 UUID 组成。

每次运行转换都是一个仅日志的 `graph-workflow/*` Session 事件（`run-start`、`step-start`、`step-done`、`step-failed`、`step-rejected`、`run-resumed`、`run-paused`、`graph-change-accepted`、`human-answer`、`human-opened`、`premature-human-output`、`run-ended`）。仅宿主 `graphWorkflow` 投影在任意切点折叠这些事件；不含这些事件的日志保持原行为。步骤提示、重试引擎错误和已回答的 human 步骤都是持久 `user/message` 事件，其 `graph-workflow` 来源携带 run、step、attempt 与事件种类。

驱动监听 `agent/turn-stopping`，从本轮 assistant 文本读取最后一个 JSON 块，校验 schema 与路由，应用纯引擎转换，追加持久事件并 steer 下一步。`agent.inject()` 把步骤上下文送入后续请求而不关闭本轮；`agent/pre-step` 只观察已认领的用户回答并在 human 关卡打开时记录 `human-answer`。步骤重试会原样重新注入引擎错误，直到耗尽 `maxRejections`，随后步骤以 `engine rejected output` 失败。达到 `maxTurns` 时暂停等待恢复。

### 蒸馏与 `/workflow save`

`ctx.graphWorkflows.distill(agent, { slug, sessions?, focus?, mode?, signal? })` 与面向模型的 `workflow_distill` 工具把一个或多个源 Session 蒸馏为 `workflowsRoot` 下的 `<slug>-draft`。省略 `sessions` 时使用调用方；显式引用接受 `current`、`this`、`self` 以及其他 header cwd 与调用方相同或与调用方共享工作区的 Session id。`mode: 'raw'` 按真实用户轮次渲染确定性阶段；`mode: 'auto'` 先解析调用方显式非 `off` 顾问 preset 覆盖，再回退到全局 `advisor.preset`，在共享按模型熔断器下调用 `ctx.advisor.callAuxiliaryModel`，允许一次截断或修复重试；未配置 preset 或合成失败时回退到 raw 分段。draft 在发布前校验，从不覆盖已有 `<slug>-draft`，从不注册或启动运行，也不记录新的 Session 事件。发布通过 `ctx.fs` 在调用 Session 的沙箱策略下写入 `workflow.md`、`steps/*.md` 与 `DISTILL_NOTES.md`。挂载 `ctx.commands`、`ctx.jobs` 与作业控制器时，`/workflow save <slug> [--raw] [--from ref1,ref2] [--focus <hint>]` 将同一操作作为后台 `workflow-distill` 作业运行。

### 配置

| 字段 | 默认 | 含义 |
|---|---|---|
| `enabled` | `false` | 启用驱动、`workflow_run` 与 `workflow_distill` 工具以及 `/workflow save`。 |
| `workflowsRoot` | `workflows` | bundle 的工作区相对根目录；不得为空、绝对路径或包含 `..`。 |
| `maxTurns` | `200` | 每次运行注入步骤公告的最大次数，超过后暂停 `max_turns`。 |
| `maxRejections` | `3` | 每个步骤允许的被拒绝模型输出次数，超过后失败关闭。 |
| `strict` | `false` | 将缺少 decision schema 与边不在 route enum 中视为错误。 |
| `defaultMaxEvents` | `1000` | bundle 省略 `max_events` 时使用的事件上限。 |
| `defaultMaxAttempts` | `10` | 步骤省略 `max_attempts` 时使用的尝试上限。 |
| `defaultStepTimeoutSeconds` | `0` | 安全超时字段；`0` 表示无每步截止时间。 |
| `skillBundleSubdir` | `workflows` | 技能内保存其 bundle 子目录的目录名。 |
| `distill` | 默认值 | 嵌套蒸馏限制（`maxSessions`、`maxTokens`、`timeoutSeconds`、transcript/tool-result 预算、`maxAttempts`、`maxSlugLength`、`wastedIdsLimit`）与 `commandEnabled`；配置目录列出每个字段及范围。 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-graph-workflow)是每个接受字段及其范围的完整来源。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计概念

本包将纯引擎与 I/O、生命周期分离。`format.ts` 解析 markdown bundle 并计算固定哈希；`engine.ts` 在修改克隆状态前校验每次转换；`registry.ts` 解析引用并列出损坏 bundle；`projection.ts` 将持久事件折叠为一个仅宿主状态；`driver.ts` 驱动 agent loop 与作业生命周期。服务复用 `workflow/start`、`workflow/log` 和 `workflow/end` 观察事件，不触碰 `ctx.workflowEngine`。

### 生命周期与错误包容

服务在 `Service.init` 中注册 `graphWorkflow` 投影（状态版本 1）和事件监听。每个 Agent 最多绑定一个运行；变更按 Agent 串行化。`workflow/*` 监听器的同步抛出与异步拒绝按监听器逐个包容、记录日志并计入 `listenerErrors`。存在 `ctx.jobs` 时活动运行注册为 `graph-workflow` 作业；插件卸载会结算活动作业并保持 Session 日志可读。

### 源映射

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `GraphWorkflowService`、配置校验、投影与监听器接线 |
| [`src/types.ts`](src/types.ts) | Session 事件载荷、`graph-workflow` 消息来源、引擎与投影结构 |
| [`src/format.ts`](src/format.ts) | Bundle 解析、校验、严格模式、规范 `graph_hash`、文件系统加载 |
| [`src/engine.ts`](src/engine.ts) | 纯状态机、join 评估、schema 校验、失败策略 |
| [`src/registry.ts`](src/registry.ts) | 引用解析、工作区/技能解析、损坏 bundle 列表、运行 id 生成 |
| [`src/projection.ts`](src/projection.ts) | `graph-workflow/*` 事件的仅宿主折叠 |
| [`src/driver.ts`](src/driver.ts) | turn-stopping 驱动、提示投递、重试、human 关卡、作业 |
| [`src/distill-config.ts`](src/distill-config.ts) | 嵌套蒸馏配置 schema、默认值与加载时校验 |
| [`src/distill.ts`](src/distill.ts) | 纯 slug、分段、raw 渲染、证据序列化、envelope 校验与提示词构建 |
| [`src/distill-run.ts`](src/distill-run.ts) | Session 源授权、带回退的 LLM 合成、感知沙箱的 draft 发布与 `/workflow save` 作业命令 |
| [`src/prompt.ts`](src/prompt.ts) | 稳定步骤提示渲染、JSON 提取、引用规范化 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [工作流子系统](../../../docs/subsystems/graph-workflow.zh.md) — 现有脚本引擎与图工作流契约。
- [图工作流 seam Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-graph-workflow-seam.zh.md) — 为什么它是同级 seam。
- [图工作流工具](../tool-graph-workflow/README.zh.md) — 面向模型的 `workflow_run` 表面。
- [分组地图](../README.zh.md) — 工作流包。

-----

<a id="model-experience"></a>
## 模型体验

### 注入的步骤消息

#### 模型看到什么

每个激活步骤都以来源类型为 `graph-workflow` 的 `user/message` 投递，携带 run id、步骤 slug、尝试次数和事件种类（`step`、`engine-error` 或 `user-answer`）。消息包含工作流名称、run id、尝试次数、工作流输入 JSON、步骤 slug 与类型、步骤正文、适用的 human 关卡规则与用户回答、多边步骤的必需路由选项、重试时原样的上次引擎拒绝文本，以及输出 schema 和生成的示例。重试拒绝复用 `step-rejected` 的精确消息文本。

#### Token 影响

取决于活动运行：每次步骤公告、重试或已回答 human 步骤一条用户消息。每条消息包含工作流输入与步骤正文；重试额外加入原样拒绝文本和 schema 示例。

#### KV Cache 影响

新步骤公告与重试在轮内追加；恢复或接受变化后的图会追加新的步骤消息而非重写早先消息。相同 run 与步骤的工作流输入和步骤正文是确定性的，因此除非追加新步骤或错误消息，重复前缀仍可缓存。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **无 WebUI 或多进程运行控制** — 仅提供宿主侧工具/服务调用；浏览器 UI 和跨进程协调不在 v1 范围。
- **不执行每步截止时间** — `defaultStepTimeoutSeconds` 作为默认 `0` 的配置被接受，但不强制墙钟步骤截止。
- **工作区与技能文件位于本地** — bundle 读取使用宿主文件系统；不解析远程执行宿主的 bundle 目录。
- **每个 Session 一个运行** — 已绑定时再次启动会被拒绝而非排队。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

延后方向：WebUI 运行视图；每步超时强制；远程执行宿主 bundle。

</details>
