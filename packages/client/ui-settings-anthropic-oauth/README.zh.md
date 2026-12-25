---
description: "模型设置页中的 Anthropic OAuth 提供方卡片，以及用于登录和 patcher 选项的独立 Anthropic OAuth 设置分区。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-anthropic-oauth

[English](README.md) | 中文

## 概述

`@deepseek-ai/dsh-client-ui-settings-anthropic-oauth` 是 Anthropic OAuth 界面的浏览器端部分。它在模型设置页注册提供方卡片扩展，并为 `llm-anthropic-oauth` 命名空间注册设置分区。卡片显示登录状态、授权链接、手动输入授权码、退出登录、刷新模型和 patcher 摘要；设置分区通过共享设置表单模型编辑 patcher 字段。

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

将可选的 [`@deepseek-ai/dsh-anthropic-oauth-bundle`](../../bundle/anthropic-oauth-bundle/README.zh.md) 安装到 `web` 或 `desktop` profile，即可与 Host 提供方一起挂载此浏览器插件。插件在 `apply` 期间挂载其生成的 `anthropicOAuth` Remote 贡献，并在挂载后的 `remote.anthropicOAuth` 命名空间服务可用时注册界面；浏览器组合提供 `slots`、`locale`、`remote` 和 `configForms`。在普通浏览器中点击登录会预先打开标签页，并在 Host 给出授权 URL 后导航到该页面；Desktop 则在系统浏览器中打开该 URL。提供方卡片扩展以 `llm-anthropic-oauth` 为键注册到 `settings.models.provider-card`；设置页以 id `anthropic-oauth` 和顺序 `15` 注册到 `settings.section`。页面监听 `llm-anthropic-oauth` 命名空间的实时 patcher 设置，并调用 `anthropicOAuth` Remote 获取状态、登录、取消、退出登录和刷新模型。

页面显示已登录模型的容量、默认和最大输出限制以及已报告的能力，区分 API 提供的上下文容量与后备估计，以及未知值与不支持的能力。页面每个命名空间保留一个保存操作。布尔字段渲染为开关，工具策略渲染为下拉框，列表/规则字段渲染为经过 schema 校验的 JSON 文本域。只读部署显示只读提示并禁用编辑；Host 未提供的命名空间显示不可用提示。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`controller.ts` 拥有可观察状态存储和 patcher 的 `SettingsFormModel`。它将扁平表单字段（`proxy`、`patcher.*`）适配为写入时的嵌套命名空间路径，解析布尔值/数字/枚举/JSON 数组，并保留最新修订版本栅栏。`OAuthControls.tsx` 渲染共享登录控件；`AnthropicOAuthCard.tsx` 为模型设置页包装它们；`AnthropicOAuthPage.tsx` 添加 patcher 字段和分组。`locales.ts` 包含八个随附语言字典，`index.ts` 注册字典和两个插槽条目。

控制器对 `anthropicOAuth.watch` 打开一个 `$stream` 订阅，并在接受每个帧后更新快照；流或操作失败会显示本地化操作错误。插件 fiber 卸载时，设置页释放其表单订阅、流和 Remote 贡献。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Anthropic OAuth 提供方](../../llm/llm-anthropic-oauth/README.zh.md) — Host Remote 服务、OAuth 生命周期和 patcher 默认值。
- [模型设置](../ui-settings-models/README.zh.md) — 提供方卡片插槽所有者与提供方编辑。
- [客户端 UI 原语](../ui-primitives/README.zh.md) — 共享设置表单模型和控件。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器设置界面只编辑 Host 设置，不贡献模型输入。

#### KV 缓存影响

保存修改后的 patcher 字段（身份文本、归属模板、规则、工具策略或最大工具数）会改变下一次模型调用的出站请求前缀；UI 本身不会向请求添加内容。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **Host 接线需要重启** — 安装或移除 Host 提供方插件仍需要常规配置重启；页面只编辑实时易变字段。
- **弹窗被拦截时的回退** — 普通浏览器的弹窗拦截可能拒绝登录标签页；页面仍保留授权链接和手动输入授权码。
- **语言回退** — 非英语字典中部分较少使用的操作消息暂时共享英文文本。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

提供方卡片以 Host 插件命名空间 `llm-anthropic-oauth` 为键，因此模型设置页仅在 Host 暴露该提供方时渲染它。设置页在插件加载时无条件注册；如果 Host 未提供该命名空间，共享表单模型会显示不可用提示。

</details>
