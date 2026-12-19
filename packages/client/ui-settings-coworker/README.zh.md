---
description: "dsh Web 客户端设置中的协作设置页：顾问、图工作流、缓存保温、浪费上下文和上下文优化器参数。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-coworker

[English](README.md) | 中文

## 概述

打开**设置 → 协作**可配置由 [`@deepseek-ai/dsh-coworker-bundle`](../../bundle/coworker-bundle/README.zh.md) 安装的协作能力：**顾问**、**工作流**、**缓存保温**和**上下文**。每个标签页编辑对应的 Host 命名空间，显示继承值和覆盖值，按序列化 schema 校验草稿，并仅在**保存**时写入。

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

将 [`@deepseek-ai/dsh-coworker-bundle`](../../bundle/coworker-bundle/README.zh.md) 安装到 `web` 或 `desktop` profile 即可同时挂载本页面及其 Host 包。只要 Host 提供 `advisor`、`graph-workflow`、`tool-graph-workflow`、`cache-keepwarm`、`context-wasted` 或 `context-optimizer` 中的任一命名空间，页面就会出现；移除组合包后页面也会消失。

浏览器半侧还会在输入框模式控件旁贡献一个紧凑的**保温**按钮。它读取客户端可见的 `cacheWarm` Session 投影与 `cache-keepwarm` 设置表单来得到有效状态，并通过 `cacheKeepWarm.setSessionEnabled` 切换每会话覆盖；仅当 Host 投影 `cacheWarm` 时渲染。

**顾问**使用实时模型目录以提供方、模型和推理强度行编辑模型预设，并编辑当前预设、策略与门控、证据与咨询预算以及执行器配置。**工作流**编辑运行限制、蒸馏限制和工作流工具结果上限；服务启用、蒸馏命令和工具名称仍是需要重启的插件行设置。**缓存保温**编辑运行器、路由家族映射和失败处理。**上下文**编辑浪费上下文阈值以及上下文优化器的裁剪、清理、冻结和 TTL 设置。

每个命名空间有独立的**保存**区域和修订栅栏。用户层覆盖的字段显示**已覆盖**标记和**恢复默认**；无效草稿会阻止保存并在字段旁显示错误。Host 拒绝保存时保留草稿，较新的 Host 修订会报告冲突并提供**重新加载**。离开标签页时，若存在未保存草稿会先确认再放弃。Host 未提供的命名空间显示能力未启用提示，不渲染写入表单。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

宿主半侧是空的 `apply`，只为让本包占一条 Loader 行，客户端模块系统据此送出浏览器半侧。浏览器半侧通过 `ctx.configForms.get` 为每个命名空间创建一个 `NamespaceFormController`，按字段路径暂存草稿，使用 `ctx.settingsSchema` 重建的 schema 校验每个草稿，并在保存时提交一次带修订栅栏的 `mutate`。`CoworkerPageController` 把六个控制器和 Host 模型目录组合成 slot face，`apply` 通过 `ctx.configForms.whileServed` 监视六个命名空间并注册 id 为 `coworker` 的 `settings.section` 条目。`apply` 还会挂载生成的 `cacheKeepWarm` Remote 贡献，把 `cache-keepwarm` 设置中的 `enabled` 值镜像到快照 store，并将 `KeepWarmControl` 以 `cache-keepwarm` 注册到 `conversation.input.left`。顾问模型预设编辑器提供 `remote.models.catalog` 公布的提供方、模型和推理强度选项，保留目录不再列出的已保存路由，并在 Host 模型变更时刷新。文案位于本包 `settings.coworker` 字典的八种随附语言中。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [ui-settings](../ui-settings/README.zh.md)——共享配置表单和已服务命名空间监视。
- [ui-settings-subagent](../ui-settings-subagent/README.zh.md)——另一个使用 `whileServed` 的官方设置页。
- [协作组合包](../../bundle/coworker-bundle/README.zh.md)——安装本页面及其 Host 包的可选组合包。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包是浏览器侧设置界面，不注册任何模型表面。

#### KV 缓存影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **需要重启的字段无法在此编辑**——服务启用、命令注册和模型可见工具名称通过插件行或 profile patch 配置，并在 Host 重启后生效。
- **除顾问模型预设外的复杂映射使用 JSON 编辑器**——`executor_profiles`、`route_families` 和 `family_policies` 以 JSON 对象编辑并按 Host schema 校验；结构化键值表延期。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
