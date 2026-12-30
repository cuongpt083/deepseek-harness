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
    after: "2cd84afaa81b236c87d50210ff286852b2d93ef2db659416666d7f6a0c790994"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs remain readable with the default empty optimizer projection and unchanged request derivation. Older readers refuse a log containing the ordinary `context/optimize` event before execution or tail repair, while logs that never enable the optimizer contain none. Recorded image references may carry the optional `attachment.coordinateSpace`; older logs without it retain their existing request text and derived decisions. The new reader derives requests from older logs unchanged and reproduces each recorded optimizer decision byte-for-byte; reading state appends no events.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/context/context-optimizer packages/context/context-wasted packages/session/session-format-catalog: 58 tests passed; pnpm run gen-persistence-catalog regenerates the catalog, known event types, and schema inventory; pnpm run verify-persistence-changes verifies this record.

<a id="dev-note"></a>
## Dev Note

None.
