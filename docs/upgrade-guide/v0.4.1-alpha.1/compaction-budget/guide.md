---
kind: upgrade-guide
description: "The default compaction trigger now includes a token budget."
---

# Compaction budget changes the default trigger

English | [中文](guide.zh.md)

## Change

Automatic compaction previously used the model's context window, threshold ratio, and headroom to determine its trigger. It now also caps that trigger at `budgetTokens`, which defaults to 128,000. Models with sufficiently large windows can compact earlier. When `retainTail` is enabled, the default retained tail can be shorter even when headroom triggers first. The budget does not change the model's technical context window or classify a request as an overflow.

With `retainTail` enabled, retention settings can reach or exceed a trigger reduced by the budget or the window. Some conflicts are rejected when the plugin loads: `retainRatio` must be below the resolved `thresholdRatio`, and an absolute `retainTokens` must be below `budgetTokens`. A target can still fail on its first route-specific check when its context window or headroom leaves a trigger at or below the resolved retained count, or when reserved output leaves no message budget for `retainRatio`. For such an invalid target, normal pre-step compaction warns and continues, while a model switch fails. See the [compaction reference](../../../../packages/compaction/compaction-basic/README.md) for configuration and recovery details.

## Migration

1. Review the `compaction-basic` configuration in your active composition. If the new default is suitable, no change is required. In Web and Desktop presets, edit the selected preset's `compaction-basic` entry inside its isolated `compaction` group, not the disabled Host row. Use the [preset composition instructions](../../../../packages/preset/agent-preset/skills/dsh-doc/references/compositions.md#change-a-shipped-preset); other compositions may mount the backend at Host scope.
2. There is no disable value for the budget. To keep the previous ratio and headroom governing the trigger, set `budgetTokens` to a positive integer at least as large as the relevant model context windows. Alternatively, set `budgetTokens` on a `modelPolicies` entry with the exact `provider` and `model` IDs. Preserve other settings in the existing override.
3. If `retainTail` is true, ensure the resolved retained token count is below the trigger for each route; `retainTokens` and `retainRatio` have no effect while it is false. At load, the configuration rejects a `retainRatio` at or above `thresholdRatio` and an absolute `retainTokens` at or above `budgetTokens`. Per-route checks can still reject a retained count at or above the trigger after the window or headroom reduces it, and reject a `retainRatio` when reserved output leaves no message budget. Adjust the check that fails: raise `budgetTokens` when the budget limits the trigger, lower `headroomTokens`, use a larger context window or smaller reserved output, or lower the retention setting. Check request warnings, and retry a model switch after correcting any reported target configuration error.
