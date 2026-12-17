# Agent Note: Advisor 服务与持久状态

Status: proposed

[English](2026-12-17-advisor-service-and-state.md) | 中文

## 问题

v1 advisor 是需要节奏控制、准入、结构化账本、证据收集、完成与承诺闸门、卡住检测、检查点和审查批准的第二次模型咨询。原实现把该状态放在可变 session 元数据中，在 session 存储旁读改写；它通过改写请求历史附加注释，并把批准绑定到进程启动 id。这些机制会丢失并发更新、破坏字节稳定的请求前缀，或无法从持久日志重建。

## 提案

新增 `advisor/` 包组：`@deepseek-ai/dsh-advisor` 提供 `ctx.advisor` 与纯领域，`@deepseek-ai/dsh-tool-advisor` 提供 `advisor` 工具，`@deepseek-ai/dsh-advisor-driver` 把能力绑定到 agent 与工具生命周期钩子。所有 advisor 状态存于普通仅日志 Session 事件，由仅宿主 `advisor` 投影折叠。模型可见的提醒、闸门、工具注释和咨询提示都是已记录的 surface 事件或消息投影。

### 服务与领域

`ctx.advisor` 暴露纯操作（有效策略解析、工作步计数、准入、账本合并/关闭、动作分类、审查评估、检查点解析、卡住签名）以及 `consult`；`consult` 用 `purpose: 'advisor'` 和独立会话缓存键 `advisor:<sessionId>` 调用 `ctx.llm.stream`。预设配置把命名条目映射到具体 `{ provider, model, reasoningEffort? }` 路由，避免隐式依赖 agent 预设系统。配置校验在加载时拒绝每个越界数字和不兼容组合，例如 `review_policy=evidence` 与 `ledger=false`。

### 事件与投影

- `advisor/session` 和 `advisor/mode` 保存预设、模式、推理级别和 epoch；`advisor/reset` 在观察到的 transcript 缩短时清除 transcript 范围状态，同时保留预设、模式和 epoch（AC-23）。
- `advisor/consult-prompt` 和 `advisor/consult-result` 记录精确提示、证据文本、调用参数、响应、解析账本与错误，使 M5 和每个拒绝负载都能从持久数据逐字节重建。
- `advisor/ledger`、`advisor/review`、`advisor/user-approval` 和 `advisor/user-approval-consumed` 承载结构化状态；读取只折叠、从不追加（AC-21）。
- `advisor/tool-note` 是 `@messageProjection` 事件，向较早的 `tool/result` 追加字节稳定注释；`advisor/nudge` 和 `advisor/gate` 记录驱动通过 `agent.inject()` 或 `agent.steer()` 交付的精确模型可见文本。
- `advisor/stuck`、`advisor/checkpoint` 和 `advisor/scope-concluded` 跟踪循环签名、一次性检查点和已结束证据范围。

批准携带进程启动 id。读取时，由另一启动 id 批准的审查报告 `approved=false` 且原因为 `restart: a new review is required`，同时保留覆盖范围；另一启动 id 的用户批准被丢弃（D16）。一次性消费与精确 manifest 匹配是持久事件，因此并发闸门不能重复消费批准。

### 驱动与集成

驱动通过 `tools/pre-execute` 和 `tools/post-execute` 观察工作步与已写文件，通过消息投影附加注释，通过 `tools/pre-execute` 返回 `ask` 交给 `ctx.approval` 阻止不可逆动作，并通过在 `agent/turn-stopping` 追加 `advisor/gate` 与调用 `agent.steer()` 阻止回合结束。检查点 `before_write` 在写工具运行前阻止；`after_exec` 和 `after_steps` 在观察到结果后触发。证据收集在会话沙箱策略下使用 `ctx.subprocess`，并把失败标记为带原因的 `evidence_unavailable`。驱动复用 `ctx.goals`、`ctx.approval`、挂载时的 `auto-review` 以及 `repeat-tool-reminder` 语义，不重建这些能力。

## 考虑过的替代方案

**把 advisor 状态存在可变元数据字段。** 读改写会丢失并发步进且无法从仅追加日志回放。事件溯源加同步投影提供单一写入者和确定性回放。

**通过复制请求历史写注释。** 改写旧消息会改变前缀字节并破坏提示缓存复用。按目标序号键入的消息投影保持原结果不可变，并在每次派生时追加相同字节。

**让批准跨越进程重启有效。** 原实现故意在重启使批准失效。保留启动 id 规则维持该安全行为，同时让失效与覆盖范围保留显式且可测试。

**从插件进程运行证据命令。** 直接生成进程绕过沙箱与取消归属。带显式 argv、cwd、期限和策略的 `ctx.subprocess` 提供单一终止路径和可测试超时。

## 验收标准

- AC-10 至 AC-32（除仅房间 AC-31 和延后的暂存写证据）有单元或快照覆盖；AC-06/27/32 覆盖并发增量与范围释放。
- 在空或未变 session 上读取 advisor 状态不追加事件（AC-21）。
- 每个 M1–M5 输入可从 Session 事件逐字节重建；删除日志会使重建失败。
- 重启测试显示审查批准以精确原因失效而覆盖范围保留，跨启动用户批准被丢弃。
- 一次性配置测试覆盖每个 `Config` 范围、默认值（含 `first_consult_gap=2`、`reconsult_gap=12`）和不兼容组合。

## 风险

咨询提示和证据大于普通事件；有界 transcript 与证据限制是 `Config` 字段，必须在追加前执行。Advisor 增加模型成本与延迟，因此默认预设为空且功能为显式开启。固定消息投影必须跨版本保持确定性；更改追加字节需要投影状态版本审查和更新快照。
