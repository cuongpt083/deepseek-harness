---
description: "可选的 Anthropic OAuth 与 patcher 组合包：订阅 OAuth 提供方、本地 patcher 代理和 Anthropic OAuth 设置页。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-anthropic-oauth-bundle

[English](README.md) | 中文

## 概述

将此可选组合包安装到 `web` 或 `desktop` profile，可添加 Anthropic 订阅 OAuth 提供方插件、本地 patcher 引擎（`@deepseek-ai/dsh-llm-patcher`）以及 Anthropic OAuth 提供方卡片/设置页。没有随附 profile 默认选择它；安装只会添加插件行，移除时会移除提供方和设置界面，无需修改 `dsh-base` 或 `dsh-web-app`。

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

使用 `dsh plugin --profile <name> add @deepseek-ai/dsh-anthropic-oauth-bundle` 或插件页将组合包安装到 profile；从本地检出安装时使用 `packages/bundle/anthropic-oauth-bundle` 目录路径。patch 插入两个插件行：`llm-anthropic-oauth` 挂载来自 `@deepseek-ai/dsh-llm-anthropic-oauth` 的 Host 提供方，`ui-settings-anthropic-oauth` 挂载来自 `@deepseek-ai/dsh-client-ui-settings-anthropic-oauth` 的浏览器提供方卡片和设置页。组合包将 `@deepseek-ai/dsh-llm-patcher` 列为提供方插件的依赖。

安装组合包后 Anthropic (OAuth) 路由和 Anthropic OAuth 设置界面可用，但在用户完成 OAuth 登录前不会登录或发送任何模型请求。提供方行和浏览器行都是普通 Loader 条目，因此关闭或移除组合包会卸载它们，无需编辑随附的 base 或 web-app 组合包。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 是组合包唯一的 patch 层，声明两个插件行。`@deepseek-ai/dsh-llm-patcher` 是提供方行的库依赖，而非独立插件行：提供方插件拥有代理生命周期，并通过设置命名空间暴露 patcher 配置。浏览器插件自行挂载其生成的 `anthropicOAuth` Remote 贡献，因此 `@deepseek-ai/dsh-api-remotes` 无需静态导入该可选包。该组合包不在 `DEFAULT_PROFILE_BUNDLES` 或任何随附 profile 模板中；base 和 web-app 组合包不包含这些行或依赖。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [llm-anthropic-oauth](../../llm/llm-anthropic-oauth/README.zh.md) — OAuth 生命周期、提供方路由、Remote 服务和 patcher 配置。
- [llm-patcher](../../llm/llm-patcher/README.zh.md) — 规则引擎、请求/响应变换、SSE 重组和回环代理。
- [ui-settings-anthropic-oauth](../../client/ui-settings-anthropic-oauth/README.zh.md) — 由客户端行挂载的提供方卡片和设置页。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 Anthropic OAuth 提供方插件实现；该插件拥有订阅认证、出站 Anthropic Messages 变换、patcher 代理和模型发现。

#### KV 缓存影响

组合包本身不直接添加请求内容；提供方插件及其 patcher 配置拥有出站请求前缀的变化。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **需要显式安装** — 没有随附 profile 包含该组合包；未安装的 profile 不显示 Anthropic OAuth 卡片或设置页。
- **Anthropic 订阅条款** — Anthropic 的条款将订阅 OAuth 令牌限制在 Anthropic 产品内；启用提供方前请审查账户和条款（不构成法律建议）。
- **激活变更需要重启 profile** — 安装或移除组合包会改变 profile 的插件行，并在 profile 重启后生效。

<a id="dev-note"></a>
### 开发说明

<details>
<summary>维护者上下文 — 点击展开</summary>

无。

</details>
