---
description: "提示缓存保温服务：按提供方家族策略、从日志重建的 ping、真实请求抑制、持久的每会话覆盖，以及 /cache-keepwarm 命令。"
kind: "package-reference"
---

# @deepseek-ai/dsh-cache-keepwarm

[English](README.md) | 中文

## 概述

`dsh-cache-keepwarm` 提供 `ctx.cacheKeepWarm`，在空闲 agent 会话回合之间保持提供方提示缓存温暖。它解析路由家族 TTL 策略，从持久 Session 日志重建每次 ping 请求而不是在内存中保留负载副本，在真实请求或回合运行时抑制 ping，把 `purpose: 'cache-warm'` 流报告的用量记入运行时计数器，并仅将每会话覆盖作为仅日志 `cache-warm/override` 事件持久化。该功能默认关闭，不向模型可见 transcript 添加任何内容。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

将插件与 `ctx.sessions`、`ctx.llm`、`ctx.tokenMeter` 和 `ctx.sessionProjections` 一起挂载。基础 bundle 带有一个默认关闭的 row；profile patch 通过 `enabled: true` 及可选策略覆盖启用它。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-cache-keepwarm)列出全部可接受字段及范围。

### 策略与动作

`resolveCacheFamily` 通过 `route_families` 或提供方 id 前缀（`anthropic`、`openai`、`gemini`/`antigravity`、`xai`/`grok`）映射提供方路由；未知路由没有保温策略。内置家族表匹配 AC-90，并可通过 `family_policies`、`ttl_override_seconds` 和路由能力（`cacheCapabilities.longRetention`）按家族覆盖。`evaluateKeepWarm` 是返回 `none`、`kickstart`、`rewarm` 或 `ping` 的纯决策函数；`ttl1h` 以长保留期 kickstart，且仅 ping 策略会话发送周期 ping。

`ctx.cacheKeepWarm.policyFor(session)` 解析有效策略，`tick()` 运行一次调度步骤，`stateOf(session)` 在不追加事件的情况下读取投影覆盖，`statusFor(session)` 返回运行时计数器（`lastTouch`、`pings`、`warmHits`、`failures`、`ttl1hArmed`、`pinging`、`tokens`）。当保温策略适用时，`coldWindowSeconds(session)` 暴露有效 TTL 供 context-wasted 冷缓存检查使用。

### 覆盖与运行器生命周期

人类命令 `/cache-keepwarm` 接受 `on`、`off`、`strategy ping|ttl1h`、`window <1..120>` 与 `reset`。本服务还绑定 `cacheKeepWarm` Remote 命名空间，提供 `setSessionEnabled(sessionId, enabled)`，并发布客户端可见的 `cacheWarm` 覆盖投影（不进入 Session 摘要），因此聊天与设置控件可以读写按 Session 的覆盖，而无需添加命令行记录。每个命令追加一个 `cache-warm/override` 事件；客户端可见的 `cacheWarm` 投影把 `window_minutes` 限制在 1–120，并将最新 reset 作为下一次 tick kickstart 的新配置时间。运行器定时器、请求跟踪和在途 ping 控制器都位于 `ctx.effect` 之下；卸载插件会清除定时器并中止待处理 ping。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

### 设计概念

`policy.ts` 负责纯家族表与评估，`capture.ts` 从 `Session.requestHeader()`、`deriveMessages()` 和 `toolHistory()` 重建请求后追加一个固定的仅请求 user 回合，`projection.ts` 折叠覆盖事件，`index.ts` 负责运行器、抑制计数、ping 生命周期、命令与运行时状态。ping 始终是带 `purpose: 'cache-warm'`、会话自身 id 的 `ctx.llm.stream` 调用，且仅当 `ttl1h` 会话的已解析能力允许时带 `cacheRetention: 'long'`。ping 不追加 Session 事件，丢弃响应内容，同时把提供方用量（或缺少用量时 token-meter 的估算）累计到运行时总计。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `CacheKeepWarmService`：运行器、抑制、ping 生命周期、命令、运行时状态 |
| [`src/config.ts`](src/config.ts) | `Config`、默认值、范围与键校验 |
| [`src/policy.ts`](src/policy.ts) | 家族表、策略解析、纯 `evaluateKeepWarm` |
| [`src/capture.ts`](src/capture.ts) | 从日志重建的保温请求构造器 |
| [`src/projection.ts`](src/projection.ts) | 客户端可见的 `cacheWarm` 投影 |
| [`src/types.ts`](src/types.ts) | 覆盖事件负载、投影类型、`cache-warm` 用途声明 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Context 保温子系统](../../../docs/subsystems/context-keepwarm.zh.md)——事件词汇、服务 API 与投影语义。
- [缓存保温 Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-cache-keepwarm-and-cache-warm-purpose.zh.md)——设计理由与备选方案。
- [Token 计量](../token-meter/README.zh.md)——回退估算所用的用量计量约定。
- [Context 浪费](../../context/context-wasted/README.zh.md)——消费有效 TTL 的冷缓存配对丢弃。

-----

<a id="model-experience"></a>
## 模型体验

### 保温 ping 请求

#### 模型看到的内容

每次 ping 发送从 Session 日志重建的持久历史、已记录的工具声明与工具历史，以及固定的仅请求 user 回合 `[cache-warm] Reply with OK.`。响应内容被丢弃且不添加 transcript 事件，因此对话模型永远看不到 ping 输出。

#### Token 影响

以启用保温策略为条件：每个到期 tick 发送一次 `purpose: 'cache-warm'` 辅助请求，受 `max_pings`、按家族 `ping_cap`、`window_minutes`、失败退避和真实回合抑制限制。ping 携带与最近真实请求相同的前缀及固定的尾部 user 回合，因此其提示词 token 作为提供方请求计费，缓存部分通过运行时 token 总计报告。

#### KV 缓存影响

ping 有意使用会话自身缓存键（`sessionId`），并从持久历史（包括消息投影）重建相同前缀，因此在不改变模型可见 transcript 的情况下刷新提供方提示缓存。`ttl1h` kickstart 仅在已解析路由能力允许时请求长保留期；transcript 或投影变化会使前缀从该处起改变。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **运行时状态为进程本地**——`lastTouch`、ping 上限、缓存命中、失败、退避与 `ttl1hArmed` 有意只存在内存中；重启会从持久历史与覆盖重新推导状态。
- **路由能力必须准确**——服务信任适配器的 `cacheCapabilities`；声明不支持长保留期的路由不会收到长保留 kickstart。
- **未知提供方家族不保温**——启用前请用 `route_families` 映射额外路由。
- **无 transcript 或 Web UI 表面**——保温不添加工具、模型消息或浏览器视图。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
