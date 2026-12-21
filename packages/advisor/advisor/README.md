---
description: "Advisor service: pure pacing, admission, ledger, evidence, consult flow, and durable Session projection."
kind: "package-reference"
---

# @deepseek-ai/dsh-advisor

English | [中文](README.zh.md)

## Summary

`dsh-advisor` provides `ctx.advisor`: a stronger-model consulting capability with pacing and admission policy, a structured ledger, bounded evidence collection, completion and commitment gates, and restart-aware durable state. All advisor state lives in ordinary log-only Session events folded by the host-only `advisor` projection; `advisor/tool-note` appends byte-stable notes to earlier tool results through a message projection. The default preset is empty, so mounting the package alone neither calls a model nor spends tokens.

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

### Configuring a preset and policy

Set `preset` to a key in `models`, where each entry names the concrete `{ provider, model, reasoningEffort? }` route of `ctx.llm`. An empty `preset` disables every consult and returns `advisor_disabled` from the tool. `review_policy` is `legacy` (default) or `evidence`; `evidence` requires `ledger: true`, and `done_gate_done_when: true` requires `output_template: true`. `first_consult_gap` defaults to `2` and `reconsult_gap` defaults to `12`. `max_uses: 0` removes both the total ceiling and the legacy per-turn ceiling; when `max_uses > 0`, `max_per_turn` and `turn_refill_steps` apply under `legacy`, while `evidence` has no per-turn limit. `executor_profiles` maps a model glob to a whitelisted subset of pacing and gate overrides; unknown keys fail load.

Every numeric field is validated at load with an explicit range and message naming the field. Config mistakes fail load instead of silently falling back to defaults. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-advisor) is the exhaustive field list.

`done_gate_max_blocks_per_turn` defaults to `3` and bounds completion-gate blocks in one turn. A repeated done-gate decision with the same open findings and no new work, consult, or ledger update releases the turn after the first block; the per-turn cap releases it even after progress. A ledger `awaiting_user: true` suppresses the done gate's open-finding block and pacing nudges until the next real user message; it does not close findings or bypass commitment, goal, or `done_when` rules.

### Service operations

`ctx.advisor.stateOf(sessionOrAgent)` reads boot-normalized state without appending events; `ledgerOf`, `policyFor`, `admit`, `classifyAction`, `evaluateReview`, and `setMode` expose the pure decisions.

When `ctx.commands` is mounted, the package also registers the `/advisor` slash command for per-session control without changing deployment settings: `/advisor status` (or a bare `/advisor`), `/advisor on [preset]`, `/advisor off`, `/advisor mode coding|brainstorm`, `/advisor preset <name|off|reset>`, and `/advisor reset`. The command writes the same durable `advisor/session` and `advisor/mode` events as `setSession` and `setMode`; `/advisor off` stores the `off` preset override for that Session, while `/advisor on` uses the explicit preset, the current Session preset, or the deployment default. Configured model presets remain in the Coworker Advisor settings; the command validates preset names against that live configuration. `consult(agent, { focus?, files?, signal?, userRequested? })` runs one advisory consult: thin-context refusal, admission, evidence collection, prompt logging, the `purpose: 'advisor'` model call with its circuit breaker, ledger merge, evidence review, and payload formatting. `buildEvidence`, `manifestOf`, `commitCandidateOf`, `reviewCovers`, `approveUserAction`, and `consumeUserApproval` support the driver and tests without reading mutable metadata.

### Events and projections

The durable vocabulary is `advisor/session`, `advisor/mode`, `advisor/reset`, `advisor/consult-prompt`, `advisor/consult-result`, `advisor/consult-declined`, `advisor/ledger`, `advisor/review`, `advisor/user-approval`, `advisor/user-approval-consumed`, `advisor/tool-note`, `advisor/nudge`, `advisor/gate`, `advisor/stuck`, `advisor/checkpoint`, and `advisor/scope-concluded`. All are log-only at the current Session format version; `advisor/tool-note` is the only `@messageProjection` event and is also exported from `./tool-note` for detached replay. `advisor/reset` clears transcript-scoped state while preserving preset, mode, epoch, the ledger, the spent consult count, and stored user approvals. The host-only `advisor` projection has state version 2 and folds every field at any log cut. In-flight scopes and circuit-breaker counters live in process memory and are released on every exit path.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Pure domain modules own configuration resolution, pacing and admission tables, ledger parse/merge/closure, action classification, review evaluation, checkpoint parsing, stuck signatures, and evidence bounds. `consult.ts` builds deterministic reviewer prompts and bounded transcripts; `evidence.ts` runs git and file reads through `ctx.subprocess` under the session sandbox policy and marks failures with `evidence_unavailable`; `projection.ts` and `tool-note.ts` own host state and message derivation.

### Restart and durability

The service mints one boot id per process instance. Readings normalize a review from another boot id to `approved: false` with the exact reason `restart: a new review is required` while keeping coverage, and discard user approvals from another boot. Approval consumption is a durable event and concurrent scopes are claimed synchronously after the final admission check.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `AdvisorService`, consult flow, circuit breaker, scope claim, service delegates |
| [`src/config.ts`](src/config.ts) | `Config`, defaults, load-time range and pair validation |
| [`src/types.ts`](src/types.ts) | Event payloads, ledger and projection types, message source and request purpose augmentation |
| [`src/policy.ts`](src/policy.ts) | Effective policy, pacing, admission, action classifier, review evaluation, checkpoints, stuck signatures |
| [`src/ledger.ts`](src/ledger.ts) | Tolerant JSON block parsing, ledger merge, evidence closures, gate rendering |
| [`src/evidence.ts`](src/evidence.ts) | Git status/diff, manifest, commit candidate, requested files, truncation and unavailable markers |
| [`src/consult.ts`](src/consult.ts) | Transcript bounding, prompt construction, thin-context detection, advice helpers |
| [`src/projection.ts`](src/projection.ts) | Host-only `advisor` projection definition |
| [`src/tool-note.ts`](src/tool-note.ts) | Browser-safe `advisor/tool-note` message projection |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Advisor subsystem](../../../docs/subsystems/advisor.md) — events, projection state, and service contract.
- [Advisor service and state Agent Note](../../../.agents/notes/proposed/architecture/2026-12-17-advisor-service-and-state.md) — design rationale for event sourcing, boot-bound approvals, and prompt reconstruction.
- [Tool advisor](../tool-advisor/README.md) — the model-facing `advisor` tool.
- [Advisor driver](../advisor-driver/README.md) — agent and tool lifecycle integration.
- [Group map](../README.md) — advisor packages.

-----

<a id="model-experience"></a>
## Model Experience

### Reviewer consult request

#### What the model sees

`consult()` sends one auxiliary request with a deterministic reviewer system prompt (role instructions, output-template or length rules, and ledger JSON rules, including the optional `awaiting_user` field) and a user prompt ordered as `<executor_context>` (executor system prompt and bounded transcript), optional `<harness_evidence>`, the open advisor ledger, the `Request` focus, a word-limit sentence, and a final JSON-block reminder. The exact user prompt, evidence text, focus, files, provider, model, and transcript count are recorded on `advisor/consult-prompt` before the call, and the complete response is recorded on `advisor/consult-result`. The reviewer system prompt is built from the same config and mode, so the request is byte-reconstructable from durable events.

#### Token effect

Auxiliary and opt-in: zero tokens while `preset` is empty. One request per successful call, bounded by `consult_transcript_max_chars` (per-tool-result elision with `consult_tool_result_head_chars` and `consult_tool_result_tail_chars`, tool arguments capped by `consult_tool_args_max_chars`), `evidence_total_max_chars`, and `max_tokens`; refusals spend no model tokens.

#### KV Cache effect

Independent model request keyed by `advisor:<sessionId>` so reviewer cache does not mix with the executor's cache. The system prompt and leading executor context are stable for unchanged config and transcript; evidence, ledger, and request text follow them, so a changed workspace or ledger only invalidates the suffix while the stable prefix stays reusable when the provider supports prefix caching.

### Advisor nudges, gates, and tool notes

#### What the model sees

Pacing and discussion nudges are `user/message` events whose source kind is `advisor` and whose text starts with the fixed `[advisor-nudge]` marker; the exact text and marker are also recorded in `advisor/nudge`. Completion, commitment, and goal gates steer or deny with the exact recorded `advisor/gate` message, including the full open-finding list for a done gate and `advisor_review_required` for a blocked goal completion. A done gate is skipped while the ledger awaits the user and is released after one unchanged-state block or the configured per-turn cap; the gate message asks the executor to state a user-dependent blocker once and end its turn. `advisor/tool-note` events append byte-stable notes (stuck failure, checkpoint, mid-run) to the derived content of earlier `tool/result` messages without changing the original durable message. Commitment gates may also emit `ctx.approval` asks and record one-shot user approvals.

#### Token effect

Conditional on enabled policy: one bounded text block per scope/config-defined tool note, one user message per nudge or steering gate, and no new tokens on a turn that triggers neither. Nudge and gate text lengths are fixed templates; only the recorded finding list varies with ledger size.

#### KV Cache effect

Nudges and steering gates append new user messages after the existing history, preserving the prior prefix. A tool-note projection changes the derived content of one earlier tool-result node, so requests derived after that note differ from that node onward; the same durable note event always yields the same appended bytes, and notes are never appended twice.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Room review is outside v1** — AC-31 is not applicable because multi-agent rooms are not part of v1; no room-specific nudge or exemption config exists.
- **Staged write proposals are absent** — AC-80 and `file_write_staged` evidence proposals are outside v1, so evidence never contains pending staged proposals.
- **No WebUI or multi-process advisor state** — consult history and review views are durable events, but no browser UI reads them and in-flight scopes/circuit breakers are process-local; `/advisor` provides the Session-scoped command surface when commands are mounted.
- **Evidence depends on local Git and subprocess** — git/manifest/command evidence requires `ctx.subprocess`; unavailable services or timeouts are reported as `evidence_unavailable` markers rather than silently omitted.
- **No optimizer or LLM proxy** — context optimizer behavior belongs to v1.1 and the LLM proxy is explicitly outside v1/v1.1.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Deferred directions: room review, staged-write proposals, WebUI advisor views, and cross-process state coordination.

</details>
