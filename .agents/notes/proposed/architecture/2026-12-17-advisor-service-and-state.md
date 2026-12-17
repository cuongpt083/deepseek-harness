# Agent Note: Advisor service and durable state

Status: proposed

English | [中文](2026-12-17-advisor-service-and-state.zh.md)

## Problem

The v1 advisor is a second model consult with pacing, admission, a structured ledger, evidence collection, completion and commitment gates, stuck detection, checkpoints, and review approval. The original implementation kept this state in mutable session metadata read-modify-written beside the session store, attached notes by rewriting request history, and bound approvals to a process boot id. Those mechanisms either lose concurrent updates, break byte-stable request prefixes, or cannot be reconstructed from the durable log.

## Proposal

Add the `advisor/` package group: `@deepseek-ai/dsh-advisor` providing `ctx.advisor` and the pure domain, `@deepseek-ai/dsh-tool-advisor` providing the `advisor` tool, and `@deepseek-ai/dsh-advisor-driver` binding the capability to agent and tool lifecycle hooks. All advisor state lives in ordinary log-only Session events folded by a host-only `advisor` projection. Model-visible nudges, gates, tool notes, and consult prompts are logged surface events or message projections.

### Service and domain

`ctx.advisor` exposes the pure operations (effective policy resolution, work-step counting, admission, ledger merge/closure, action classification, review evaluation, checkpoint parsing, stuck signatures) plus `consult`, which calls `ctx.llm.stream` with `purpose: 'advisor'` and a separate session cache key `advisor:<sessionId>`. The preset config maps a named entry to a concrete `{ provider, model, reasoningEffort? }` route so there is no hidden dependency on the agent preset system. Config validation rejects every out-of-range number and incompatible pair such as `review_policy=evidence` with `ledger=false` at load.

### Events and projections

- `advisor/session` and `advisor/mode` hold preset, mode, reasoning effort, and epoch; `advisor/reset` clears transcript-scoped state when the observed transcript shrinks while preserving preset, mode, and epoch (AC-23).
- `advisor/consult-prompt` and `advisor/consult-result` record the exact prompt, evidence text, call parameters, response, parsed ledger, and error so M5 and every refusal payload are byte-reproducible from durable data.
- `advisor/ledger`, `advisor/review`, `advisor/user-approval`, and `advisor/user-approval-consumed` carry the structured state; reads fold only and never append (AC-21).
- `advisor/tool-note` is a `@messageProjection` event appending a byte-stable note to an earlier `tool/result`; `advisor/nudge` and `advisor/gate` record the exact model-visible text that the driver delivers through `agent.inject()` or `agent.steer()`.
- `advisor/stuck`, `advisor/checkpoint`, and `advisor/scope-concluded` track loop signatures, one-shot checkpoints, and concluded evidence scopes.

Approvals carry a process boot id. On read, a review approved by another boot id reports `approved=false` with `restart: a new review is required` while coverage is preserved; a user approval from another boot id is discarded (D16). The one-use consumption and exact manifest match are durable events, so concurrent gates cannot double-consume an approval.

### Driver and integration

The driver observes working steps and written files through `tools/pre-execute` and `tools/post-execute`, attaches notes through the message projection, blocks irreversible actions through `tools/pre-execute` returning `ask` into `ctx.approval`, and blocks turn completion by appending `advisor/gate` and calling `agent.steer()` from `agent/turn-stopping`. Checkpoint `before_write` blocks before the write tool runs; `after_exec` and `after_steps` fire after observed results. Evidence collection uses `ctx.subprocess` under the session sandbox policy and marks failures `evidence_unavailable` with a reason. The driver reuses `ctx.goals`, `ctx.approval`, `auto-review` when mounted, and `repeat-tool-reminder` semantics instead of rebuilding those capabilities.

## Alternatives considered

**Keep advisor state in a mutable metadata field.** Read-modify-write loses concurrent step increments and cannot be replayed from the append-only log. Event sourcing plus a synchronous projection gives one writer and deterministic replay.

**Write notes by copying request history.** Rewriting old messages changes the prefix bytes and breaks prompt-cache reuse. A message projection keyed by target sequence keeps the original result immutable and appends the same bytes on every derivation.

**Let approvals survive process restarts.** The original deliberately invalidated approvals on restart. Keeping the boot id rule preserves that safety behavior while making the invalidation and coverage preservation explicit and testable.

**Run evidence commands from the plugin process.** Direct spawning bypasses the sandbox and cancellation ownership. `ctx.subprocess` with explicit argv, cwd, deadline, and policy gives one termination path and a testable timeout.

## Acceptance criteria

- AC-10 through AC-32 (except room-only AC-31 and deferred staged-write evidence) have unit or snapshot coverage; AC-06/27/32 cover concurrent increments and scope release.
- Reading advisor state on an empty or unchanged session appends no event (AC-21).
- Every M1–M5 input is reconstructable byte-for-byte from Session events; a deleted log fails reconstruction.
- Restart tests show review approval invalidated with the exact reason while coverage remains, and cross-boot user approval discarded.
- One-shot config tests cover every `Config` range, default (including `first_consult_gap=2`, `reconsult_gap=12`), and incompatible pair.

## Risks

Consult prompts and evidence are larger than ordinary events; bounded transcript and evidence limits are `Config` fields and must be enforced before append. Advisors add model cost and latency, so the default preset is empty and the feature is opt-in. The fixed message projection must remain deterministic across versions; changes to appended bytes require a projection state version review and updated snapshots.
