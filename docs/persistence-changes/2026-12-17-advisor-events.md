---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-17-advisor-events

English | [中文](2026-12-17-advisor-events.zh.md)

## Summary

Adds the ordinary log-only `advisor/*` Session events, the host-only `advisor` projection, the `advisor/tool-note` message projection, the `advisor` user-message source kind, and the `advisor` auxiliary request purpose for the advisor capability. Logs without these records keep their existing behavior, and no Session format version bump is needed.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
    after: "8087992a868a9755e4f431744214d6a861c7c0c4ac459e39f90bc9ef6ae25bd5"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-17-graph-workflow-events"
    after: "b6a9ed9c50a0b1006d0476b9b563ef78af1c2bbd3f8f06cf5e35712f54e73d7e"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-17-graph-workflow-events"
    after: "62a8234b30f9586468d089aadee36066ef03ab8137d39289972bc6535746bfd5"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-17-graph-workflow-events"
    after: "c1d8680f5fae19a15ce22a2046ec51b6db8b9e249987ca74cb3f5ba2918be5bd"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs remain readable with the default empty `advisor` projection. Older readers refuse a log containing an `advisor/*` event or an `advisor` message source kind before execution or tail repair, while logs that never enable the advisor contain neither; the new reader reads older logs with the empty projection and preserves the new attribution kind without the producer. Reading advisor state appends no event, and restart normalization keeps review coverage while invalidating approvals by process boot id.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/advisor packages/session/session-format-catalog passes; pnpm exec tsx scripts/gen-persistence-catalog.ts regenerated persistence catalogs, known event types, and the schema inventory; pnpm exec tsx scripts/persistence-changes.ts --check verifies this record.

<a id="dev-note"></a>
## Dev Note

None.
