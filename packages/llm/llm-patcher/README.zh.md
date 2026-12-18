---
description: "Anthropic OAuth patcher 规则引擎、请求/响应转换、SSE 重组器与本地回环代理。"
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-patcher

[English](README.md) | 中文

## 摘要

`dsh-llm-patcher` 是 Anthropic OAuth patcher 代理的传输无关引擎，提供可序列化的查找/替换规则、请求与响应转换、事件感知的 SSE 重组器，以及修补 Anthropic Messages 流量的本地回环 HTTP 代理。它不注册 Cordis 服务或模型可见工具；`dsh-llm-anthropic-oauth` 提供方负责其配置、生命周期与 OAuth 凭据。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发说明](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

导入纯函数可校验规则、转换 Messages 请求、构建上游请求头、反转完整或流式响应，或测试 SSE 重组器。`AnthropicPatcherProxy` 拥有 `127.0.0.1` 上的回环监听器；`start(port?)` 绑定并返回实际端口，`reloadConfig(config)` 替换后续请求使用的规则，`stop()` 关闭监听器与出站 dispatcher。

默认配置禁用代理并使用内置规则集。Anthropic OAuth 提供方启用代理时使用 `tool_policy: tool_search`、`max_tools: 0` 以及 Claude Code 身份与归属锚点。请求头规则从头重建上游请求头；`authorization` 与 `anthropic-version` 从传入请求保留，正文/响应转换映射工具名、系统文本、工具描述与响应内容。

### 转换规则

规则是数据：`system`、`tool_name`、`tool_desc`、`response` 与 `header` 类别，支持字面量或正则匹配。存储规则按 id 覆盖内置规则，但结构字段（`category`、`isRegex`、`flags`、`scope`）跟随内置定义。响应规则声明可作用于助手文本、工具输入或两者；宽泛品牌规则限制在文本范围。

### 代理行为

带 JSON 对象正文的 `POST` 请求会转换后转发到 `targetBaseUrl`；`GET /health` 报告状态与规则数。无效 JSON 或非对象正文返回 HTTP 400。上游连接在收到响应前失败最多重试两次；非流式 JSON 与 `text/event-stream` 响应会被反向修补。400/422 拒绝并提到 `defer_loading` 或 `tool_search_tool` 时，会去掉延迟工具搜索字段重试一次。上游传输头（`content-length`、`transfer-encoding`、`connection`、`content-encoding`）不会复制。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 — 点击展开</summary>

`rules.ts` 负责配置默认值、规则解析与合并、版本下限、模板渲染、工具允许列表与纯请求转换辅助函数。`proxy.ts` 负责请求/响应转换、请求头构建、响应反转、上游错误分类与 `AnthropicPatcherProxy`。`sse.ts` 负责 `SseReframer`，缓冲完整 SSE 事件与累积的工具输入片段，避免反向规则跨越网络分块。

`buildToolNameMaps` 从规则构建请求/响应映射。`transformRequest` 还派生每请求 MCP 线名映射，并保留 DSH 现有的 `mcp__<server>__<tool>` 名称，同时转换 nanobot 的 `mcp_<server>_<tool>` 名称。响应反转优先使用显式请求映射，再回退到配置规则。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Anthropic OAuth 提供方](../llm-anthropic-oauth/README.zh.md) — 配置、OAuth 生命周期与提供方注册。
- [LLM 适配器指南](../../../docs/cookbook/adding-an-llm-adapter.zh.md) — 适配器协议义务。

-----

<a id="model-experience"></a>
## 模型体验

通过 Anthropic OAuth 提供方间接生效：patcher 改变模型收到的请求正文与请求头（系统身份/归属块、工具名/描述、工具策略与延迟工具搜索），并反转响应中的工具名与文本。它自身不拥有模型可见提示词或 schema。

#### KV Cache 影响

注入的前导系统块与工具数组裁剪会在规则、工具策略或身份/版本设置变化时改变请求前缀；设置不变时前缀保持稳定。代理除这些已配置转换外不添加逐请求内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **Patcher 代理仅限回环** — 绑定 `127.0.0.1` 且不认证本地调用者；运行期间其他本地进程可访问该监听器。
- **规则替换是字面量** — 正则规则使用 JavaScript 语法并以字面量替换文本匹配，不支持 Python 风格反向引用。
- **SSE 文本规则按增量应用** — 跨两个 `text_delta` 事件拆分的替换模式不会被匹配；工具输入 JSON 在块级别累积后再应用反向规则。
- **Node fetch 会提供默认 Accept 头** — 删除 `accept` 的请求头规则会从重建的请求头集合中移除它，但出站 `fetch` 调用在该头缺失时会添加 `accept: */*`。

<a id="dev-note"></a>
### 开发说明

<details>
<summary>维护者工作上下文 — 点击展开</summary>

Patcher 用于复现 nanobot 的 Anthropic OAuth 互操作行为。Anthropic 的服务条款限制订阅 OAuth token 仅用于 Anthropic 自有产品；启用代理前请核对账号与条款。内置身份与请求头默认值对应基线快照，可能独立于 harness 变化。

</details>
