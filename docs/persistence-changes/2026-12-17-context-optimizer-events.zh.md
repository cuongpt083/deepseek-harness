---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-17-context-optimizer-events

[English](2026-12-17-context-optimizer-events.md) | 中文

## 概述

为冷缓存上下文优化器新增普通仅日志 `context/optimize` Session 事件、其 `@messageProjection` 以及仅宿主 `contextOptimizer` 投影。不含优化器记录的日志保持既有行为，无需提升 Session 格式版本。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-context-optimizer-events
baseline: false
changes:
  - root: "event:context/optimize"
    previous: null
    after: "2cd84afaa81b236c87d50210ff286852b2d93ef2db659416666d7f6a0c790994"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有日志仍可读取，优化器投影默认为空且请求派生不变。较旧读取器在执行或尾部修复前拒绝包含普通 `context/optimize` 事件的日志，而从未启用优化器的日志不含该事件。记录中的图片引用可包含可选的 `attachment.coordinateSpace`；缺少该字段的旧日志保持原有请求文本和推导结果。新读取器原样派生旧日志请求，并逐字节复现每条已记录的优化器决策；读取状态不追加事件。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/context/context-optimizer packages/context/context-wasted packages/session/session-format-catalog：58 个测试通过；pnpm run gen-persistence-catalog 重新生成目录、已知事件类型与 schema 清单；pnpm run verify-persistence-changes 校验本记录。

<a id="dev-note"></a>
## 开发备注

无。
