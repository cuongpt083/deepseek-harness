# Agent Note: 缓存保温与 cache-warm 用途

Status: proposed

[English](2026-12-17-cache-keepwarm-and-cache-warm-purpose.md) | 中文

## 问题

长寿命 agent 会话可能让提供方提示缓存轮次间过期，使下一次请求支付完整输入成本。原保温把捕获的消息与工具留在进程内存中，重启即丢失状态，按名称启发式识别提供方家族，且没有按请求的保留期控制。在 `dsh` 上，辅助模型调用需要声明用途，用量必须进入 `token-meter`，而保留期偏好目前是路由级而非请求级。

## 提案

在 `packages/llm/cache-keepwarm` 新增 `@deepseek-ai/dsh-cache-keepwarm`，暴露 `ctx.cacheKeepWarm`。该服务只为 agent 会话安排周期性保温请求，从 Session 日志重建每个捕获负载，在该会话有真实请求在途时抑制 ping，通过 `token-meter` 记录用量，并把每会话覆盖仅作为仅日志事件持久化。功能默认关闭。

对 LLM 接缝做最小扩展：新增 `GenerateOptions.cacheRetention?: 'none' | 'short' | 'long'` 和适配器能力查询，暴露路由/模型是否接受长保留期。`llm-pi-ai` 解析 `options.cacheRetention ?? profile.cacheRetention` 并从为路由解析的模型兼容字段推导能力；`llm-deepseek` 声明不支持长保留期。保温服务仅在能力允许时应用 `ttl1h`。

### 用途与用量

该包以 `'cache-warm': true` 增强 `LlmRequestPurposeMap`。每个 ping 或 kickstart 都是带 `purpose: 'cache-warm'` 与会话 id 的 `ctx.llm.stream` 调用，读取用量后丢弃响应。适配器已经把未知用途作为模型不可见元数据转发，因此 `llm-pi-ai` 与 `llm-deepseek` 无需线路改动。用量通过现有 `token-meter` 测量路径记录，不修改其 API，也不为 ping 追加合成会话记录。

### 策略与评估

`Config` 定义启用状态、策略（`ping` 或 `ttl1h`）、窗口、提前量、ping 上限、tick 间隔、可选 TTL 覆盖、路由到家族映射、家族策略覆盖、失败阈值/窗口和命令可用性。内置家族默认值复现 AC-90（Anthropic 直连、OpenAI、Gemini/Antigravity、xAI/Grok，未知为无）。`evaluate` 是纯函数，按 AC-91 返回 `none`、`kickstart`、`rewarm` 或 `ping`。错误递增失败计数器并启用退避；仅当路由能力允许时，`ttl1h` kickstart 发送长保留期并设置 `ttl1h_armed`。

### 捕获、抑制与生命周期

运行器位于 `ctx.effect` 下，在卸载或 agent 释放时取消计时器和在途 ping。捕获从会话日志重建（surface 消息、系统节点、工具声明和模型选择），仅把固定 ping 用户轮次追加到外出请求。抑制读取实时 agent/请求状态，确保真实回合总是优先。每会话覆盖（`enabled`、`strategy`、`window_minutes`、重置）写为 `cache-warm/override` 事件并由仅宿主 `cacheWarm` 单元投影；`window_minutes` 限制在 1–120。覆盖面是人工命令 `/cache-keepwarm`；v1 没有模型工具，也没有 Web UI。

## 考虑过的替代方案

**仅在提供方路由配置缓存保留期。** 路由级设置无法服务一个使用 `ttl1h` 而另一个不使用的混合会话，也无法按会话覆盖。一旦策略按会话区分，按请求字段就是必要的。

**在内存中保留捕获负载。** 内存副本无法跨重载存活，并按会话无限增长。从 Session 日志重算请求符合可重建性，并让压缩与消息投影自然影响捕获。

**使用独立保温缓存键或把 ping 藏在真实请求里。** ping 不能改变对话或出现在助手历史中。通过同一 LLM 接缝并以声明用途调用，可保持派发可审计、用量可归属，同时丢弃内容。

**直接通过提供方 SDK 发送 ping。** 直接 SDK 调用绕过重试策略、用量计量、取消和标头扩展。所有模型调用都应经过 `ctx.llm.stream`。

## 验收标准

- AC-90 至 AC-93 通过家族策略、`evaluate`、ping/退避/ttl1h 生命周期和持久每会话覆盖限幅的表驱动测试。
- 在途真实请求抑制到期 ping；卸载插件取消计时器和挂起 ping，不留下后台工作。
- ping 携带 `purpose: 'cache-warm'`，把用量写入 `token-meter`，不追加会话事件，并保持 transcript 逐字节不变。
- `ttl1h` 仅在解析出的路由能力报告长保留期支持时发送长保留期。

## 风险

提供方可能对保温输入计费，即使缓存命中；部署默认关闭功能，ping 上限与窗口是有界 `Config` 值。能力声明依赖路由兼容配置准确；错误声明可能产生误导性空操作或不支持的请求。按请求保留期向共享 LLM 契约增加字段，需要适配器测试覆盖不支持值的拒绝。
