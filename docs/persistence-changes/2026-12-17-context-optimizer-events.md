---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-17-context-optimizer-events

English | [中文](2026-12-17-context-optimizer-events.zh.md)

## Summary

Adds the ordinary log-only `context/optimize` Session event, its `@messageProjection`, and the host-only `contextOptimizer` projection for the cold-cache context optimizer. Logs without optimizer records keep existing behavior, and no Session format version bump is needed.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-context-optimizer-events
baseline: false
changes:
  - root: "event:context/optimize"
    previous: null
    after: "7cbb0acfa6fd5792724cb41da4f4c26116c17ae887c00c99d04b20b07a89b783"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs remain readable with the default empty optimizer projection and unchanged request derivation. Older readers refuse a log containing the ordinary `context/optimize` event before execution or tail repair, while logs that never enable the optimizer contain none. The new reader derives requests from older logs unchanged and reproduces each recorded optimizer decision byte-for-byte; reading state appends no events.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/context/context-optimizer packages/context/context-wasted packages/session/session-format-catalog passes; pnpm run gen-persistence-catalog regenerates the catalog, known event types, and schema inventory; pnpm run verify-persistence-changes verifies this record.

<a id="dev-note"></a>
## Dev Note

None.
