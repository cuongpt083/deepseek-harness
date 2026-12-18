---
description: "The workflow group map: graph workflows that persist step state in the Session and expose the workflow_run tool."
kind: "package-group"
---

# packages/workflow

English | [中文](README.zh.md)

## Summary

The workflow group provides code-driven graph workflows that persist step state in the Session and expose the model-facing `workflow_run` and `workflow_distill` tools. Runs are rebuilt from durable Session events, and the service stays off until enabled.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`graph-workflow`](graph-workflow/README.md) | Runs data-driven graph workflows with durable step state, joins, graph pins, and human gates | `ctx.graphWorkflows` |
| [`tool-graph-workflow`](tool-graph-workflow/README.md) | Gives the model the `workflow_run` and `workflow_distill` tools when graph workflows are enabled | registers on `ctx.tools` |

-----

<a id="related-documentation"></a>
## Related documentation

- [Graph workflow subsystem](../../docs/subsystems/graph-workflow.md) — bundle contracts, durable events, and error text.
- [Generated tool catalog](../../docs/tool-catalog.md#deepseek-aidsh-tool-graph-workflow) — the `workflow_run` tool schema the model receives.
- [Graph workflow seam Agent Note](../../.agents/notes/proposed/architecture/2026-12-17-graph-workflow-seam.md) — why graph workflows are a sibling seam.
- [Generated configuration catalog](../../docs/config-catalog.md#deepseek-aidsh-graph-workflow) — every accepted graph workflow config field.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
