---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-17-advisor-events

[English](2026-12-17-advisor-events.md) | 中文

## 概述

为顾问能力新增普通仅日志的 `advisor/*` Session 事件、仅宿主的 `advisor` 投影、`advisor/tool-note` 消息投影、`advisor` 用户消息来源类型以及 `advisor` 辅助请求 purpose。不含这些记录的日志保持原行为，且不需要提升 Session 格式版本。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-advisor-events
baseline: false
changes:
  - root: "event:advisor/checkpoint"
    previous: null
    after: "00ecc377a9e5262bd2726daa9a71ee6f4d34895b6f4a88189ff854fbb642e21d"
    decision: same-version
  - root: "event:advisor/consult-declined"
    previous: null
    after: "91b1c3dd01e07e3f7098363da8709f6ac45d98044454edf4abc445a857f4b446"
    decision: same-version
  - root: "event:advisor/consult-prompt"
    previous: null
    after: "fbae22545eb0b47633eb147169b7cb40422d6c357f2cd2ec9329bccf9b5d06a7"
    decision: same-version
  - root: "event:advisor/consult-result"
    previous: null
    after: "c936958a3446f625b44f1e08cfbf5a76c11bf4300a1c1626afcf985918bbed14"
    decision: same-version
  - root: "event:advisor/gate"
    previous: null
    after: "0fb517882458c011ab2b3e668f6f71e53e6c2e3948d2b8b36bc7ebd827ff8a1a"
    decision: same-version
  - root: "event:advisor/ledger"
    previous: null
    after: "b1b21e10ad6c6c073fc2487e9b5956b266179aa18147bda12a7df8925683e40f"
    decision: same-version
  - root: "event:advisor/mode"
    previous: null
    after: "ff5865fb388939bfdc811d6fb009bbb20781a45244e7ccb9a58db95ae17a0a98"
    decision: same-version
  - root: "event:advisor/nudge"
    previous: null
    after: "17ce0aa3f5dde915da20035112a69dd7edcca58398b1ec78fa55cdeeccfcc411"
    decision: same-version
  - root: "event:advisor/reset"
    previous: null
    after: "6d6f9ecce2fcb0a4d999f8f8d5a77e6f6ff7521ac45521ac298d5fbd1da328e7"
    decision: same-version
  - root: "event:advisor/review"
    previous: null
    after: "b6ce03b2953c0d000dd794e418279cc0348124268a42ce537b6136b4fd23bda9"
    decision: same-version
  - root: "event:advisor/scope-concluded"
    previous: null
    after: "d15ec979d21d97f9df8c9a0c9682fd7ed1e310172a990ebc5f57ae95e1264815"
    decision: same-version
  - root: "event:advisor/session"
    previous: null
    after: "bbb52bb8dd39b41bcb37a30cb8deb8e14ee43dcd7da9ff1bd1c9afb971a2c939"
    decision: same-version
  - root: "event:advisor/stuck"
    previous: null
    after: "d3fb4b9f87f0fc18e5aa4fbb75291ecafd6b528f716569852dcfb6cba32762f1"
    decision: same-version
  - root: "event:advisor/tool-note"
    previous: null
    after: "8044a8151d1a866d9945f7bdecd53a00abe2718590b9004871d3e76ba4e752e6"
    decision: same-version
  - root: "event:advisor/user-approval"
    previous: null
    after: "c8d7c54690bb4dacd18446c633b209a3cdcc8020aaeccec18875829c59b2dbf6"
    decision: same-version
  - root: "event:advisor/user-approval-consumed"
    previous: null
    after: "db8a17477bfb5903f3d8fce091f6953fec3f00747770330c2398f0a7a8d4e672"
    decision: same-version
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-17-graph-workflow-events"
    after: "6f448c185b4c6e271abac3ac84c77b4fb8e85d76940af2596b1b4c9c0173bf10"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-17-graph-workflow-events"
    after: "56a841a486f0fcef6ae90ba1e4e101eeac5beef35b5b68dd8cda265f999d235e"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-17-graph-workflow-events"
    after: "fc2fcce28c1c98f212cc886ad9d56adb844af423db028fa5d3f15f82bedd25e5"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-17-graph-workflow-events"
    after: "7ca00dfe061a58c1b442e52ff8435c7d5b37a266b6e6a354690bfd97828eb720"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

现有日志以默认空的 `advisor` 投影保持可读。旧读取器会在执行或尾部修复前拒绝包含 `advisor/*` 事件或 `advisor` 消息来源类型的日志，而未启用顾问的日志两者都不包含；新读取器用空投影读取旧日志，并在无生产者时保留新的归属类型。读取顾问状态不追加事件，重启归一化在按进程启动 id 使审批失效的同时保留评审覆盖范围。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/advisor packages/session/session-format-catalog：90 个测试通过；pnpm run gen-persistence-catalog 重新生成持久目录、已知事件类型与 schema 清单；pnpm run verify-persistence-changes 校验本记录。

<a id="dev-note"></a>
## 开发备注

无。
