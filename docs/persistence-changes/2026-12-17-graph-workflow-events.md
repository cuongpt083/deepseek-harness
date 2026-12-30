---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-17-graph-workflow-events

English | [中文](2026-12-17-graph-workflow-events.zh.md)

## Summary

Adds the ordinary log-only `graph-workflow/*` Session events and the `graph-workflow` user-message source kind for graph workflows. Logs without these records keep their existing behavior, and no Session format version bump is needed.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing logs remain readable with the default empty `graphWorkflow` projection. Older readers refuse a log containing a `graph-workflow/*` event or `graph-workflow` source kind before execution or tail repair, while logs that never enable the feature contain neither; the new reader reads older logs with the empty projection and preserves the new attribution kind without the producer.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/workflow/graph-workflow packages/workflow/tool-graph-workflow: 61 tests passed; pnpm run gen-persistence-catalog regenerated the catalogs, known event types, and schema inventory.

<a id="dev-note"></a>
## Dev Note

None.
