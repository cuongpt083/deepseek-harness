---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-17-context-keepwarm-events

[English](2026-12-17-context-keepwarm-events.md) | 中文

## 概述

为 context 保温与浪费上下文能力新增普通仅日志 `cache-warm/override`、`context/wasted` 与 `context/wasted-drop` Session 事件、仅宿主 `cacheWarm` 与 `wastedContext` 投影，以及 `context/wasted-drop` 消息投影。不含这些记录的日志保持既有行为，无需提升 Session 格式版本。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-context-keepwarm-events
baseline: false
changes:
  - root: "event:cache-warm/override"
    previous: null
    after: "7449700bd59d0121fe3b46a6269268c7e5dc0f9fbe561ddf4da0a173336455c6"
    decision: same-version
  - root: "event:context/wasted"
    previous: null
    after: "2931a6161ab8a84a51845cf57b9dcfdf51ece69cd607c690b87ac044558d212a"
    decision: same-version
  - root: "event:context/wasted-drop"
    previous: null
    after: "e63d708fabd07e60fae16b45773e809f3bc46473c5bef76bb8d7103b950e2d15"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有日志仍可读取，cacheWarm 与 wastedContext 投影为空且不修改消息。较旧读取器在执行或尾部修复前拒绝包含任一新增普通事件类型的日志，而从未启用这些能力的日志不含它们。新读取器原样派生旧日志请求，并逐字节保留已记录的丢弃决策；读取状态不追加事件。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/llm/cache-keepwarm packages/context/context-wasted packages/session/session-format-catalog 通过；pnpm run gen-persistence-catalog 重新生成目录、已知事件类型与 schema 清单；pnpm run verify-persistence-changes 校验本记录。

<a id="dev-note"></a>
## 开发备注

无。
