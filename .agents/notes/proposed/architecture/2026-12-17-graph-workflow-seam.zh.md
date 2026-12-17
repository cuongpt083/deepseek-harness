# Agent Note: 图工作流接缝

Status: proposed

[English](2026-12-17-graph-workflow-seam.md) | 中文

## 问题

v1 coworker 计划增加图结构工作流，其步骤、合流、决策、人工闸门和恢复状态由代码驱动并持久化在 Session 中。现有 `ctx.workflowEngine` 接缝执行模型编写的 JavaScript 编排脚本，负责脚本执行、子代理扇出和 `workflow/*` 进度事件。把第二种数据驱动状态机并入该服务会混用两套生命周期、持久化模式和失败语义，并为一个不执行脚本的能力改动脚本引擎。

## 提案

在 `packages/workflow/graph-workflow` 新增 `@deepseek-ai/dsh-graph-workflow`，作为暴露 `ctx.graphWorkflows` 的同级服务；并新增 `@deepseek-ai/dsh-tool-graph-workflow` 提供面向模型的 `workflow_run` 工具。保持 `ctx.workflowEngine` 不变。图服务负责纯状态机、bundle 格式与校验、`graph_hash` 固定、工作区/技能注册表、持久 run 状态和 agent 生命周期驱动。它复用现有 `workflow/*` 观察事件与 `ctx.jobs` 作业类型，不定义竞争性的进度词汇。

### 归属与边界

- `format.ts` 解析 `workflow.md` 和 `steps/*.md`（frontmatter、`## Next`、`## Output`），校验阻止性错误、警告和严格模式。
- `engine.ts` 是纯函数：激活、合流评估、步骤完成、`graph_hash`、重试与失败传播都不做 I/O，并在修改状态前拒绝非法转换。
- `registry.ts` 解析 `<slug>` 和 `skill:<skill>/<slug>`，工作区 bundle 优先于打包技能 bundle，拒绝隐藏目录，并仍列出损坏 bundle 及其错误。
- `projection.ts` 把 `graph-workflow/*` 仅日志 Session 事件折叠为绑定 run；`driver.ts` 通过 `agent/turn-stopping`、`agent.inject()`、`agent.steer()` 和工具面读写该状态。
- 挂载该注册表时，`ctx.jobs` 在 run 活动期间接收 `graph-workflow` 作业类型。

### 持久状态与模型可见输入

每个 run 与绑定转换都是普通仅日志 Session 事件（`graph-workflow/run-start`、`step-start`、`step-done`、`step-failed`、`step-rejected`、`run-resumed`、`run-paused`、`graph-change-accepted`、`human-answer`、`human-opened`、`premature-human-output`、`run-ended`）。仅宿主 `graphWorkflow` 投影可在任意切点重建完整 run，因此不再保留 `run.json` 或 `trace.jsonl` 文件。每个注入或重载的步骤和引擎错误都是带 `graph-workflow` 来源（携带 run、步骤、尝试和种类）的已记录 `user/message`，满足 M6 和 M7 的可重建性。

新事件类型是同一 Session 格式版本下普通仅日志新增。不含它们的日志行为与原来完全相同；旧读取器会在执行或尾部修复前拒绝包含这类事件的日志；实现 PR 记录该同版本决策，并刷新持久化目录与两个 SDK 的预期输出。

### 驱动集成

`agent/turn-stopping` 是串行的且没有 `next()`：监听器读取最后一个 JSON 块、校验图固定、推进纯引擎、追加持久事件，并调用 `agent.steer()` 携带带来源用户消息继续。`agent.inject()` 把下一步送入后续请求。`agent/pre-step` 只观察批次以确认注入步骤存在，从不改写已认领输入。在 `human` 步骤打开之前到达的用户回答由 `graph-workflow/human-answer` 保存并恰好消费一次。

## 考虑过的替代方案

**把图工作流加入 `ctx.workflowEngine`。** 脚本引擎拥有进程执行、子代理限流和脚本结果物化。共享一个服务会把数据驱动状态机耦合到它从不使用的运行时资源，并使任一功能的生命周期改动影响另一功能。

**像原实现那样把 run 持久化到工作区文件。** 无 fsync 的原子替换和两个文件（`run.json`、`trace.jsonl`）无法共享同一个崩溃切点。Session 事件已经提供单一有序持久源和投影回放，文件会制造第二份事实。

**定义新的进度事件族。** 观察者和作业面已经消费 `workflow/start`、`workflow/log` 和 `workflow/end`。通过现有事件名发出相同负载结构可让 UI 与诊断消费者继续工作，无需并行词汇。

## 验收标准

- AC-40 至 AC-53（除蒸馏 AC-50）由单元、属性和快照覆盖通过。
- 从截断的 `graph-workflow/*` 日志重建的 run 状态匹配每个合法前缀，且绝不丢失已完成步骤。
- 仅当 `graphWorkflows.enabled` 为 true 时，`workflow_run` 启动、恢复、取消、报告状态、回答人工闸门并接受图变更。
- 卸载插件会取消计时器和活动作业、释放绑定面，并保持 Session 日志可读。

## 风险

Session 日志现在携带 run 控制与步骤状态，因此新事件类型必须在声明它们的同一 PR 中于持久化目录获得确认。仅当能力启用时工具才对模型可见；启用工具却缺少服务的错误配置必须在加载时失败。大型步骤输出和用户回答需要来自 `Config` 的大小上限，避免日志无限增长。
