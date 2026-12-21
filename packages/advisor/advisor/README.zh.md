---
description: "顾问服务：纯节奏、准入、账本、证据、咨询流程与持久 Session 投影。"
kind: "package-reference"
---

# @deepseek-ai/dsh-advisor

[English](README.md) | 中文

## 概述

`dsh-advisor` 提供 `ctx.advisor`：带节奏与准入策略、结构化账本、有界证据收集、完成与提交关卡以及感知重启的持久状态的更强模型咨询能力。所有顾问状态都是普通仅日志 Session 事件，由仅宿主的 `advisor` 投影折叠；`advisor/tool-note` 通过消息投影把字节稳定的注记追加到较早的工具结果。默认 preset 为空，因此仅挂载本包不会调用模型也不会消耗 token。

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

### 配置 preset 与策略

将 `preset` 设为 `models` 中的一个键，每个条目命名 `ctx.llm` 的具体 `{ provider, model, reasoningEffort? }` 路由。空 `preset` 禁用所有咨询，工具返回 `advisor_disabled`。`review_policy` 为 `legacy`（默认）或 `evidence`；`evidence` 需要 `ledger: true`，`done_gate_done_when: true` 需要 `output_template: true`。`first_consult_gap` 默认为 `2`，`reconsult_gap` 默认为 `12`。`max_uses: 0` 同时移除总上限与 legacy 每回合上限；`max_uses > 0` 时，`legacy` 应用 `max_per_turn` 与 `turn_refill_steps`，`evidence` 没有每回合限制。`executor_profiles` 将模型 glob 映射到白名单内的节奏与关卡覆盖字段；未知键使加载失败。

每个数字字段都在加载时校验并给出带字段名的明确范围与消息。配置错误使加载失败而不是静默回退到默认值。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-advisor)是完整字段列表。

`done_gate_max_blocks_per_turn` 默认值为 `3`，限制单个回合内的完成关卡阻止次数。若账本仍开放同一组发现且没有新的工作、咨询或账本更新，重复的完成关卡在首次阻止后即放行回合；达到每回合上限时即使有新进展也放行。账本中的 `awaiting_user: true` 会抑制完成关卡的开放发现阻止与节奏提示，直到下一条真实用户消息；它不会关闭发现，也不会绕过提交、目标或 `done_when` 规则。

### 服务操作

`ctx.advisor.stateOf(sessionOrAgent)` 无副作用读取按启动归一化的状态；`ledgerOf`、`policyFor`、`admit`、`classifyAction`、`evaluateReview` 与 `setMode` 暴露纯决策。

当挂载 `ctx.commands` 时，本包还会注册 `/advisor` 斜杠命令，用于在不改部署设置的情况下按 Session 控制：`/advisor status`（或 `/advisor`）、`/advisor on [preset]`、`/advisor off`、`/advisor mode coding|brainstorm`、`/advisor preset <name|off|reset>` 与 `/advisor reset`。命令写入与 `setSession`、`setMode` 相同的持久 `advisor/session`、`advisor/mode` 事件；`/advisor off` 为该 Session 存储 `off` 预设覆盖，`/advisor on` 使用显式预设、当前 Session 预设或部署默认值。模型预设仍在 Coworker 的 Advisor 设置中配置，命令按该实时配置校验预设名。`consult(agent, { focus?, files?, signal?, userRequested? })` 执行一次顾问咨询：薄上下文拒绝、准入、证据收集、提示词记录、带熔断的 `purpose: 'advisor'` 模型调用、账本合并、证据评审与载荷格式化。`buildEvidence`、`manifestOf`、`commitCandidateOf`、`reviewCovers`、`approveUserAction` 与 `consumeUserApproval` 为驱动与测试提供支持，且不读取可变 metadata。

### 事件与投影

持久词汇为 `advisor/session`、`advisor/mode`、`advisor/reset`、`advisor/consult-prompt`、`advisor/consult-result`、`advisor/consult-declined`、`advisor/ledger`、`advisor/review`、`advisor/user-approval`、`advisor/user-approval-consumed`、`advisor/tool-note`、`advisor/nudge`、`advisor/gate`、`advisor/stuck`、`advisor/checkpoint` 与 `advisor/scope-concluded`。所有事件在当前 Session 格式版本下都是仅日志；`advisor/tool-note` 是唯一的 `@messageProjection` 事件，并从 `./tool-note` 导出以供分离回放使用。`advisor/reset` 清除按 transcript 作用域的状态，同时保留 preset、模式、epoch、账本、已用咨询次数与已存用户授权。仅宿主的 `advisor` 投影状态版本为 2，在任意日志切点折叠所有字段。进行中的 scope 与熔断计数器保存在进程内存中，并在每条退出路径释放。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计概念

纯领域模块负责配置解析、节奏与准入表、账本解析/合并/关闭、动作分类、评审评估、检查点解析、卡住签名与证据边界。`consult.ts` 构建确定性评审提示词与有界 transcript；`evidence.ts` 通过 `ctx.subprocess` 在 session 沙箱策略下运行 git 与文件读取，并用 `evidence_unavailable` 标记失败；`projection.ts` 与 `tool-note.ts` 负责宿主状态与消息推导。

### 重启与持久性

服务为每个进程实例生成一个启动 id。读取时将其他启动 id 的评审归一化为 `approved: false` 并带精确原因 `restart: a new review is required`，同时保留覆盖范围；其他启动的用户授权被丢弃。授权消费是持久事件，并发 scope 在最终准入检查后同步占用。

### 源映射

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `AdvisorService`、咨询流程、熔断、scope 占用、服务委托 |
| [`src/config.ts`](src/config.ts) | `Config`、默认值、加载时范围与配对校验 |
| [`src/types.ts`](src/types.ts) | 事件载荷、账本与投影类型、消息来源与请求 purpose 增强 |
| [`src/policy.ts`](src/policy.ts) | 有效策略、节奏、准入、动作分类器、评审评估、检查点、卡住签名 |
| [`src/ledger.ts`](src/ledger.ts) | 容错 JSON 块解析、账本合并、证据关闭、关卡渲染 |
| [`src/evidence.ts`](src/evidence.ts) | git 状态/差异、manifest、提交候选、请求文件、截断与不可用标记 |
| [`src/consult.ts`](src/consult.ts) | transcript 边界、提示词构建、薄上下文检测、建议辅助 |
| [`src/projection.ts`](src/projection.ts) | 仅宿主的 `advisor` 投影定义 |
| [`src/tool-note.ts`](src/tool-note.ts) | 浏览器安全的 `advisor/tool-note` 消息投影 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [顾问子系统](../../../docs/subsystems/advisor.zh.md)——事件、投影状态与服务约定。
- [顾问服务与状态 Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-advisor-service-and-state.zh.md)——事件溯源、绑定启动的审批与提示词重建的设计理由。
- [顾问工具](../tool-advisor/README.zh.md)——面向模型的 `advisor` 工具。
- [顾问驱动](../advisor-driver/README.zh.md)——agent 与工具生命周期集成。
- [组地图](../README.zh.md)——顾问包。

-----

<a id="model-experience"></a>
## 模型体验

### 评审咨询请求

#### 模型看到的内容

`consult()` 发送一次辅助请求，包含确定性评审系统提示词（角色说明、输出模板或长度规则、账本 JSON 规则，包括可选的 `awaiting_user` 字段）与按顺序排列的用户提示词：`<executor_context>`（执行器系统提示词与有界 transcript）、可选 `<harness_evidence>`、打开的顾问账本、`Request` 焦点、字数限制句与最终 JSON 块提醒。精确的用户提示词、证据文本、焦点、文件、provider、模型与 transcript 计数在调用前记录在 `advisor/consult-prompt`，完整响应记录在 `advisor/consult-result`。评审系统提示词由相同配置与模式构建，因此请求可从持久事件逐字节重建。

#### Token 影响

辅助且按需开启：`preset` 为空时不消耗 token。每次成功调用产生一次请求，其大小受 `consult_transcript_max_chars`（单个工具结果用 `consult_tool_result_head_chars` 与 `consult_tool_result_tail_chars` 截断省略，工具参数受 `consult_tool_args_max_chars` 限制）、`evidence_total_max_chars` 与 `max_tokens` 约束；拒绝不消耗模型 token。

#### KV 缓存影响

独立模型请求，使用 `advisor:<sessionId>` 作为缓存键，避免评审缓存与执行器缓存混合。配置和 transcript 不变时系统提示词与前置执行器上下文稳定；证据、账本与请求文本排在后面，因此工作区或账本变化只使后缀失效，而提供方支持前缀缓存时稳定前缀仍可复用。

### 顾问提示、关卡与工具注记

#### 模型看到的内容

节奏与讨论提示是来源类型为 `advisor` 的 `user/message` 事件，文本以固定 `[advisor-nudge]` 标记开头；精确文本与标记也记录在 `advisor/nudge`。完成、提交与目标关卡以记录的精确 `advisor/gate` 消息 steer 或拒绝，其中完成关卡列出全部未关闭发现，目标完成被阻止时返回 `advisor_review_required`。账本等待用户时跳过完成关卡；同一状态首次阻止后或达到每回合上限时放行回合。关卡消息要求执行器在发现依赖用户决定时说明一次阻碍并结束回合。`advisor/tool-note` 事件将字节稳定的注记（卡住失败、检查点、运行中）追加到较早 `tool/result` 消息的推导内容，而不改变原持久消息。提交关卡也可能发出 `ctx.approval` 询问并记录一次性用户授权。

#### Token 影响

按启用的策略有条件产生：每个 scope/配置定义的边界工具注记一个文本块，每次提示或 steer 关卡一条用户消息，未触发时不会新增 token。提示与关卡文本是固定模板；只有记录的发现列表随账本大小变化。

#### KV 缓存影响

提示与 steer 关卡在现有历史后追加新用户消息，保留先前前缀。工具注记投影会修改某个较早工具结果节点的推导内容，因此在该注记之后推导的请求从该节点起不同；同一持久注记事件总是产生相同的追加字节，且注记不会追加两次。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **房间评审不在 v1 内**——多 agent 房间不属于 v1，因此 AC-31 不适用；不存在房间专用提示或豁免配置。
- **没有暂存写提案**——AC-80 与 `file_write_staged` 证据提案不在 v1 内，证据不会包含待审暂存提案。
- **没有 WebUI 或多进程顾问状态**——咨询历史与评审视图是持久事件，但没有浏览器 UI 读取它们，进行中的 scope 与熔断器属于进程内；挂载命令服务时由 `/advisor` 提供按 Session 的命令界面。
- **证据依赖本地 Git 与 subprocess**——git/manifest/命令证据需要 `ctx.subprocess`；不可用服务或超时以 `evidence_unavailable` 标记报告，而不是静默省略。
- **没有 optimizer 或 LLM proxy**——上下文 optimizer 属于 v1.1，LLM proxy 明确不在 v1/v1.1 范围内。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

延后方向：房间评审、暂存写提案、WebUI 顾问视图与跨进程状态协调。

</details>
