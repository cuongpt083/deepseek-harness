---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-21-advisor-awaiting-user

[English](2026-12-21-advisor-awaiting-user.md) | 中文

## 概述

为持久化的顾问账本增加可选的 awaiting_user 标志。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

此变更之前写入的记录不含该字段，读取为未在等待用户决定，保持原有完成关卡行为。旧读取方忽略该可选属性，并继续处理账本中已有的发现；不会让必需数据变得不可读。顾问投影在回放中保留该标志，且只在真实用户消息到达时清除它。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/advisor/advisor/tests packages/advisor/advisor-driver/tests packages/advisor/tool-advisor/tests：55 个测试通过；pnpm run build：10 个门禁全部通过。

<a id="dev-note"></a>
## 开发备注

无。
