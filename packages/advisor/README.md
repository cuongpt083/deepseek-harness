---
description: "The advisor group map: pacing, admission, ledger, evidence, and gates for a second consulting model."
kind: "package-group"
---

# packages/advisor

English | [中文](README.zh.md)

## Summary

The advisor group lets an executor call a stronger consulting model under an explicit pacing policy, durable ledger, evidence pack, and commitment gates. `advisor` owns the service, pure domain, Session event vocabulary, and host projection; `tool-advisor` exposes the model-facing `advisor` tool; `advisor-driver` binds the capability to agent and tool lifecycle hooks. All three rows are disabled by default in the base bundle so existing profiles keep their tool catalog and cost unchanged.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`advisor`](advisor/README.md) | Owns pacing, admission, ledger, evidence collection, consult calls, durable Session projection, and restart-aware state reads | `ctx.advisor` |
| [`tool-advisor`](tool-advisor/README.md) | Gives the model the `advisor` tool for one advisory consult | registers on `ctx.tools` |
| [`advisor-driver`](advisor-driver/README.md) | Binds pacing nudges, completion and commitment gates, checkpoints, stuck detection, and tool-result notes to agent and tool hooks | `agent/*`, `tools/*` |

-----

<a id="related-documentation"></a>
## Related documentation

- [Advisor subsystem](../../docs/subsystems/advisor.md) — events, projection state, and consult contracts.
- [Generated tool catalog](../../docs/tool-catalog.md#deepseek-aidsh-tool-advisor) — the `advisor` tool schema the model receives.
- [Generated configuration catalog](../../docs/config-catalog.md#deepseek-aidsh-advisor) — every accepted advisor config field and range.
- [Advisor service and state Agent Note](../../.agents/notes/proposed/architecture/2026-12-17-advisor-service-and-state.md) — why state is event-sourced and approvals bind the process boot id.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
