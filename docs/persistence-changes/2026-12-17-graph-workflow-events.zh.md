---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-17-graph-workflow-events

[English](2026-12-17-graph-workflow-events.md) | 中文

## 概述

新增普通仅日志的 `graph-workflow/*` Session 事件以及图工作流的 `graph-workflow` 用户消息来源类型。不含这些记录的日志保持原有行为，无需提升 Session 格式版本。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-graph-workflow-events
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "b4dd8c2bbdcd5248241b5bc287008a95b50c6021b48486ec14a87b4dd46cc6a3"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "d73453d875db3f76b37a581bb567f60a2f7e865e3de08f04017c03160605a7ce"
    decision: same-version
  - root: "event:graph-workflow/graph-change-accepted"
    previous: null
    after: "ba79563191fe09989a7d096d5270dc793d24cd27a2ff030b158147015e649cf9"
    decision: same-version
  - root: "event:graph-workflow/human-answer"
    previous: null
    after: "d6e2760ba165c016263e4a06b4109e2a6483d0694ee1dc0817a419de2f36a9ed"
    decision: same-version
  - root: "event:graph-workflow/human-opened"
    previous: null
    after: "d02aa3e01829a06b93ff9f07d5e4ba53f07289706c4d1bcf7fc08143b87dcf29"
    decision: same-version
  - root: "event:graph-workflow/premature-human-output"
    previous: null
    after: "9893f80b167010d2efc99971f2ce4f7b6e7ae3cb6e15d8bba12a10afbde3e237"
    decision: same-version
  - root: "event:graph-workflow/run-ended"
    previous: null
    after: "6485b3525976f190b49da22031e02f6b304b08cf97d3433f7b171ee9f74350be"
    decision: same-version
  - root: "event:graph-workflow/run-paused"
    previous: null
    after: "c3a09d6fccac6360ab228ac197116c93b8d3a83b8e7153276ff9cfcd9f68a2c4"
    decision: same-version
  - root: "event:graph-workflow/run-resumed"
    previous: null
    after: "bb3414f4fb3af3634c5661f3db00b0f09a7decac37dc5703040c5832cbd71e5c"
    decision: same-version
  - root: "event:graph-workflow/run-start"
    previous: null
    after: "efc1bc5ff4ad253af9218d4d2d4dda1e167945164388ed92ba1040e117870742"
    decision: same-version
  - root: "event:graph-workflow/step-done"
    previous: null
    after: "84913b2c30716c550923f334749990f731398f82dd30f4c2710f5ef3be262914"
    decision: same-version
  - root: "event:graph-workflow/step-failed"
    previous: null
    after: "4af2844a0327dc2a0f15d1a1ec930ed2b355692b28b8484657ff349c45c47da0"
    decision: same-version
  - root: "event:graph-workflow/step-rejected"
    previous: null
    after: "8709fcb50f0760faa40cfb6ce48bbff5b0e416c0243c299b52c5203665432f3e"
    decision: same-version
  - root: "event:graph-workflow/step-start"
    previous: null
    after: "d3303f2dc9ce328e7586a1e3f2b29bb38e420869effe59e56b919c019ad315cd"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "a46106d710b062eed7e3a5dce18137100505421394f60953cfea448b4f61d85d"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "6408dd8586b4bedc09d7d267ee6bc10f25193644283a1e8a10516de17248f071"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有日志可通过默认空的 `graphWorkflow` 投影读取。旧读取器会在执行或尾修复前拒绝含有 `graph-workflow/*` 事件或 `graph-workflow` 来源类型的日志，而未启用该特性的日志两者都不含；新读取器用空投影读取旧日志，并在没有生产方时保留新的来源类型。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/workflow/graph-workflow packages/workflow/tool-graph-workflow：61 个测试通过；pnpm run gen-persistence-catalog 重新生成了目录、已知事件类型与 schema 清单。

<a id="dev-note"></a>
## 开发备注

无。
