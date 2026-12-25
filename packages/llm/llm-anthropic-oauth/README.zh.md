---
description: "Anthropic 订阅 OAuth 提供方，可选本地 patcher 代理、模型发现和 Remote 设置界面。"
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-anthropic-oauth

[English](README.md) | 中文

## 概述

`@deepseek-ai/dsh-llm-anthropic-oauth` 使用 Anthropic Claude Pro/Max 订阅 OAuth 令牌注册 `anthropic-oauth` 模型路由。它负责授权码 + PKCE 登录流程、带跨进程凭据锁的令牌刷新、带内置回退列表的 `/v1/models` 发现，以及可选的本地 patcher 代理。该提供方暴露一个 `TypertRemoteService`（`anthropicOAuth`），用于状态、交互式登录、退出登录和刷新模型。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发说明](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

可选的 [`@deepseek-ai/dsh-anthropic-oauth-bundle`](../../bundle/anthropic-oauth-bundle/README.zh.md) 会安装此 Host 插件行及浏览器设置插件；没有随附 profile 默认挂载它。本插件在 `@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-credentials` 和 `@deepseek-ai/dsh-authorization` 之后挂载。提供方注册一个 LLM 适配器路由、一个带 `nativeAuth.oauth: true` 的可配置提供方条目、一个针对 `llm-anthropic-oauth/anthropic` 的授权流程，以及 `anthropicOAuth` Remote 命名空间。

`proxy` 字段是可选的出站 HTTP(S) 代理，用于令牌交换、刷新、模型列表和 patcher 上游流量。`patcher` 配置块可通过设置接口实时编辑。其默认值遵循 Anthropic OAuth 提供方工厂：`enabled: true`、`port: 18793`、`targetBaseUrl: https://api.anthropic.com`、`toolPolicy: tool_search`、`maxTools: 0`、Claude Code 版本 `2.1.293`，以及内置的身份和归属锚点。将 `patcher.enabled` 设为 `false` 可直接使用订阅 bearer 令牌向 Anthropic 发送请求。

登录流程在 `http://localhost:<port>/callback` 打开本地回环回调，并接受浏览器回调或粘贴的授权码/回调 URL。访问令牌和刷新令牌以 grant 记录形式存储在凭据接口的 `llm-anthropic-oauth/anthropic` 下；刷新在 `modifyRecord` 内执行，因此另一个进程无法同时轮换同一个刷新令牌。永久性 grant 失败会将路由标记为需要重新登录；`/v1/models` 返回 401 会使模型目录失效。

生成的[配置目录](../../../docs/config-catalog.zh.md)列出了所有接受的字段。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`oauth.ts` 负责 PKCE、JSON 令牌交换和刷新调用、永久性 grant 失败分类、凭据记录读写、已轮换访问令牌映射、状态监听器，以及带 5/10/20/40/60 分钟退避的主动刷新循环。`login.ts` 负责回环回调服务器和手动完成。`catalog.ts` 负责 `/v1/models` 解析、新鲜/过期/失败缓存以及回退模型。`config.ts` 校验易变的 patcher 字段并解析运行时 `PatcherConfig`；旧端口 `18791` 迁移到 `18793`。`index.ts` 连接 pi-ai 适配器、模型发现、授权流程、Remote 方法和 patcher 生命周期。请求的模型不在启动目录中时，适配器会在解析路由前刷新 `/v1/models` 并重建模型档案，因此已保存的远端目录预设重启后仍可使用。

`claude-models.ts` 在可用时应用记录的思考能力标志；未知时保留现有系列兼容规则。缺少元数据时 Sonnet 5.5 使用 `between_tools`；Sonnet 5.6 以及常开思考的 Opus 5.5、Fable 5.1+ 和 Mythos 5.1+ 将关闭思考请求映射为 adaptive 低 effort。其他未知版本保持不变。适配器在直接发送或经 patcher 发送之前通过 pi-ai 的请求体钩子应用该修正。

适配器通过 pi-ai 的 `resolveApiKey` 钩子传递 OAuth 访问令牌。启用 patcher 时，配置文件的 base URL 指向 `http://127.0.0.1:<patcher.port>`，适配器在 Authorization 头中发送令牌；代理在第一个需要令牌的请求时延迟启动，并在 `loader/volatile-update` 时重新加载或停止。当在途请求携带已被取代的 bearer 时，代理还会通过轮换映射解析最近轮换的访问令牌。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Patcher 引擎](../llm-patcher/README.zh.md) — 规则、变换、SSE 重组和回环代理。
- [授权接口](../../credentials/authorization/README.zh.md) — 注册流程、提示和提交确认。
- [LLM 适配器指南](../../../docs/cookbook/adding-an-llm-adapter.zh.md) — 适配器注册和发现约定。

-----

<a id="model-experience"></a>
## 模型体验

### Anthropic Messages 请求

#### 模型看到的内容

`anthropic-oauth` 路由的请求发往 Anthropic Messages API。启用 patcher 时，模型会看到 Claude Code 身份句、计费归属头和转换后的工具描述/名称；在 `tool_search` 下还会看到延迟加载的 MCP 工具定义、BM25 搜索条目以及列出延迟工具的 system 提示。禁用 patcher 时，请求携带订阅 bearer 令牌，模型列表使用标准 Messages API。

#### Token 影响

提供方自身不添加 token 估算；由提供方分词统计转换后的请求体。发现过程在可用时使用报告的输入和输出限制；否则上下文窗口使用内置值或 200,000 token 回退值。默认输出为 8192 token，且不超过报告的更低上限。报告的 effort 档位（包括 `xhigh`）会成为可选档位；模型没有报告任何非 off effort 时，不公开可选推理档位。当能力信息报告支持 adaptive thinking 但不支持 enabled thinking 时，模型档案会为主动 effort 选择使用 adaptive thinking，而不是基于 token 预算的 thinking。

#### KV 缓存影响

只要 patcher 配置和模型目录不变，注入的身份/归属块和工具列表就保持稳定。修改规则、Claude Code 版本、身份文本或工具策略会改变请求前缀；仅在目录变化时刷新模型发现。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **Anthropic 订阅条款** — Anthropic 的条款将订阅 OAuth 令牌限制在 Anthropic 自有产品内；第三方使用应使用 Console API 密钥。本实现复现 nanobot 兼容行为，不构成法律建议；启用前请审查账户和条款。
- **本地代理无身份验证** — patcher 绑定 `127.0.0.1` 且不校验调用方；运行时本机其他进程可以访问它。
- **单一 OAuth 账户** — 一个凭据记录（`llm-anthropic-oauth/anthropic`）支撑该路由；重新登录会替换已存 grant。
- **模型目录回退** — 如果 `/v1/models` 不可用，会在刷新成功前提供内置回退模型。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

提供方默认值复现 nanobot Anthropic OAuth 工厂，使迁移后的配置保持 patcher 启用并使用 `tool_search`。patcher 代理按提供方实例进程本地运行；每个插件实例在首次使用时绑定其配置端口。`llm-patcher` 包含纯变换和 HTTP 监听器，本包负责凭据生命周期和设置。

</details>
