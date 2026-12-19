---
description: "可选协作能力组合包：顾问、图工作流、缓存保温、浪费上下文、上下文优化器和协作设置页。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-coworker-bundle

[English](README.md) | 中文

## 概述

将此可选组合包安装到 `web` 或 `desktop` profile，可添加协作能力及**设置 → 协作**页面：顾问、图工作流、缓存保温、浪费上下文标记和上下文优化。没有随附 profile 默认选择它；安装后同时挂载 Host 行和设置页，移除后两者一并消失。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

使用 `dsh plugin --profile <name> add @deepseek-ai/dsh-coworker-bundle` 或插件页将组合包安装到 profile。patch 会以产品默认值插入 `graph-workflow`、`tool-graph-workflow`、`advisor`、`tool-advisor`、`advisor-driver`、`cache-keepwarm`、`context-wasted`、`tool-context-wasted`、`context-optimizer` 和 `ui-settings-coworker` 行：服务行处于活动状态，但其 `enabled` 标志默认为 false（或顾问预设为空），因此安装组合包不会在 profile patch 或协作页面启用能力之前改变任何模型工具或请求。没有 Web 客户端的 profile 只加载 Host 行，不渲染设置页。在 Web profile 中，斜杠命令 `/advisor` 控制当前 Session 的顾问预设以及 coding/brainstorm 模式，输入框控件行中还包含一个紧凑的缓存保温按钮，由 `cacheKeepWarm` Remote 与 `cacheWarm` 投影驱动。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 是组合包唯一的 patch 层，声明所有行；`package.json` 声明其运行时依赖闭包。`ui-settings-coworker` 行通过 `settings.section.view` 将其浏览器半侧注册到设置的 `settings.section` slot。本组合包不在 `DEFAULT_PROFILE_BUNDLES` 或任何随附 profile 模板中；base 和 web-app 组合包不包含这些行或依赖。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [ui-settings-coworker](../../client/ui-settings-coworker/README.zh.md)——本组合包挂载的设置页。
- [advisor](../../advisor/advisor/README.zh.md)——顾问服务和策略。
- [graph-workflow](../../workflow/graph-workflow/README.zh.md)——图工作流服务和蒸馏。
- [cache-keepwarm](../../llm/cache-keepwarm/README.zh.md)——提示缓存保温服务。
- [context-wasted](../../context/context-wasted/README.zh.md) 与 [context-optimizer](../../context/context-optimizer/README.zh.md)——浪费上下文和优化器服务。

-----

<a id="model-experience"></a>
## 模型体验

间接通过组合的能力实现，这些能力拥有模型上下文和结果：顾问工具和提醒、图工作流工具和步骤、浪费上下文标记以及上下文优化。

#### KV 缓存影响

本组合包不直接添加请求内容；缓存影响由各内置服务的工具、提示和结果拥有。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **部分能力启用需要重启**——控制工具注册、命令注册和蒸馏命令可用性的服务 `enabled` 标志需通过插件行或 profile patch 配置，并在 Host 重启后生效。
- **本组合包不随任何默认 profile 提供**——需显式安装；未安装组合包的 profile 不显示协作设置页。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
