---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-17-context-keepwarm-events

English | [中文](2026-12-17-context-keepwarm-events.zh.md)

## Summary

Adds the ordinary log-only `cache-warm/override`, `context/wasted`, and `context/wasted-drop` Session events, the host-only `cacheWarm` and `wastedContext` projections, and the `context/wasted-drop` message projection for the context keep-warm and wasted-context capabilities. Logs without these records keep their existing behavior, and no Session format version bump is needed.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing logs remain readable with empty cacheWarm and wastedContext projections and no message modification. Older readers refuse a log containing any of these new ordinary event types before execution or tail repair, while logs that never enable the capabilities contain none. The new reader derives requests from older logs unchanged and preserves the recorded drop decision byte-for-byte; reading state appends no events.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/llm/cache-keepwarm packages/context/context-wasted packages/session/session-format-catalog passes; pnpm run gen-persistence-catalog regenerates the catalog, known event types, and schema inventory; pnpm run verify-persistence-changes verifies this record.

<a id="dev-note"></a>
## Dev Note

None.
