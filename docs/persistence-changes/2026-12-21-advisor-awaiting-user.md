---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-21-advisor-awaiting-user

English | [中文](2026-12-21-advisor-awaiting-user.zh.md)

## Summary

Adds an optional awaiting_user flag to the persisted advisor ledger.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-advisor-awaiting-user
baseline: false
changes:
  - root: "event:advisor/ledger"
    previous: "2026-12-17-advisor-events"
    after: "673fb39fd953260279829cc01f716fafafbc844cf3ffd2ec10b74c247fd2922e"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Records written before this change omit the field and read as not awaiting a user decision, preserving the previous completion-gate behavior. Older readers ignore the optional property and keep processing the ledger's existing findings; no required data becomes unreadable. The advisor projection carries the flag through replay and clears it only when a real user message arrives.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/advisor/advisor/tests packages/advisor/advisor-driver/tests packages/advisor/tool-advisor/tests: 55 tests passed; pnpm run build: all 10 gates passed.

<a id="dev-note"></a>
## Dev Note

None.
