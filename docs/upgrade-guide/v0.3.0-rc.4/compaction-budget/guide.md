---
kind: upgrade-guide
description: "The default compaction trigger now includes a token budget."
---

# Compaction budget changes the default trigger

English | [中文](guide.zh.md)

## Change

Automatic compaction previously used the model's context window, threshold ratio, output reservation, and headroom to determine its trigger. It now also caps that trigger at `budgetTokens`, which defaults to 128,000. Models with sufficiently large windows can compact earlier, and the default retained tail can be shorter even when headroom triggers first. The budget does not change the model's technical context window or classify a request as an overflow.

Explicit retention settings can now exceed the smaller trigger. For an invalid target, normal pre-step compaction warns and continues, while a model switch fails. See the [compaction reference](../../../../packages/compaction/compaction-basic/README.md) for configuration and recovery details.

## Migration

1. Review the `compaction-basic` configuration in your active composition. If the new default is suitable, no change is required. In Web and Desktop presets, edit the selected preset's `compaction-basic` entry inside its isolated `compaction` group, not the disabled Host row. Use the [preset composition instructions](../../../../packages/preset/agent-preset/skills/dsh-doc/references/compositions.md#change-a-shipped-preset); other compositions may mount the backend at Host scope.
2. There is no disable value for the budget. To keep the previous ratio and headroom governing the trigger, set `budgetTokens` to a positive integer at least as large as the relevant model context windows. Alternatively, set `budgetTokens` on a `modelPolicies` entry with the exact `provider` and `model` IDs. Preserve other settings in the existing override.
3. If you set `retainTokens` or `retainRatio`, ensure the resolved retained token count is below the trigger for each route. Raise `budgetTokens` or lower the retention setting if it is not. Check request warnings, and retry a model switch after correcting any reported target configuration error.
