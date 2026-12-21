---
description: "Agent-lifecycle driver for advisors: nudges, gates, checkpoints, stuck detection, and tool-result notes."
kind: "package-reference"
---

# @deepseek-ai/dsh-advisor-driver

English | [中文](README.zh.md)

## Summary

`dsh-advisor-driver` binds the advisor capability to agent and tool lifecycle hooks. It counts durable working steps and written files, delivers fixed-marker nudges, blocks turn completion while a ledger has open findings, releases the done gate after one unchanged-state block or the configured per-turn cap, yields while the ledger awaits a user decision, enforces commitment and goal gates, fires checkpoints, detects repeated failures by argument-independent signatures, and appends byte-stable notes to tool results. The driver has no configuration of its own and adds no listeners while its plugin row is disabled.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Lifecycle integration

The plugin injects `advisor` and `tools`. At `agent/pre-step` it synchronizes transcript shrink resets, clears per-turn stuck counters and done-gate progress, and flushes queued tool notes once their target `tool/result` is logged. At `tools/pre-execute` it denies a matching `before_write` checkpoint before the write body runs, denies `update_goal` completion with `advisor_review_required` without an approved review, and asks through `ctx.approval` for high-risk actions without a covering review or one-shot user approval. At `tools/post-execute` it observes failures and writes to detect stuck signatures and fire `after_exec` and mid-run checkpoints. At `agent/turn-stopping` it appends `advisor/gate` and steers for open ledger findings unless the ledger awaits the user or the done gate has already blocked the same state once or reached its per-turn cap; it then emits at most one marker-guarded nudge and steers the next step, skipping nudges while the ledger awaits the user.

### Config

The driver accepts an empty `Config { }`; any supplied key fails at load. The done-gate per-turn cap is `done_gate_max_blocks_per_turn` in the advisor plugin configuration.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The driver keeps only process-local counters (per-signature failure counts, pending note queue, pending commit approvals, one mid-run note flag, and done-gate progress); durable counters and files come from the advisor projection's `tool/call` fold, so no mutable Session metadata is read or written. Pending notes wait until the tool result event exists, then append an `advisor/tool-note` (and `advisor/stuck` for repeated failures) targeting its sequence. Commitment-gate approvals from `ctx.approval` are recorded as `advisor/user-approval` and immediately consumed by the allowed call; matching durable one-shot approvals are consumed before the action runs.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin name/inject/Config and agent/tools lifecycle listeners |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Advisor service](../advisor/README.md) — pure decisions, consult flow, events, and projection.
- [Advisor subsystem](../../../docs/subsystems/advisor.md) — durable state and refusal vocabulary.
- [Group map](../README.md) — advisor packages.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-advisor`'s logged nudges, gate messages, and tool-result notes, which the driver delivers as sourced `user/message` events, steering messages, tool denials, and durable note events. A done gate may release a turn with open ledger findings after one unchanged-state block or the per-turn cap, and a ledger awaiting a user decision suppresses done gates and nudges until a real user message.

#### KV Cache effect

Nudges and gate messages append new user messages to later requests without rewriting earlier history; each tool-result note is applied by the advisor message projection to an earlier result node, so only requests after that node change and the same durable event produces identical appended bytes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No room or multi-agent gate** — room review and cross-agent advisor coordination are outside v1.
- **Mid-run notes require tool results** — queued notes are flushed only after their target `tool/result` exists in the log; a call that never produces a result leaves no note event.
- **Goal gate targets `update_goal`** — the driver blocks `update_goal` completion directly and does not infer arbitrary goal-state tools.
- **Commit candidate reading depends on Git** — a local commit gate without a readable index manifest fails closed instead of granting an approval.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
