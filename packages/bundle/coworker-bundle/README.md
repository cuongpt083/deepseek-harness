---
description: "Optional coworker capabilities bundle: advisor, graph workflows, cache keep-warm, wasted context, context optimizer, and the Coworker settings page."
kind: "package-bundle"
---

# @deepseek-ai/dsh-coworker-bundle

English | [中文](README.zh.md)

## Summary

Install this optional bundle into a `web` or `desktop` profile to add the coworker capabilities and the **Settings → Coworker** page: advisor, graph workflows, cache keep-warm, wasted-context marking, and context optimization. No shipped profile selects it by default; installing it mounts the Host rows and the settings page together, and removing it removes both.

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

Install the bundle into a profile with `dsh plugin --profile <name> add @deepseek-ai/dsh-coworker-bundle` or the Plugins page. The patch inserts the `graph-workflow`, `tool-graph-workflow`, `advisor`, `tool-advisor`, `advisor-driver`, `cache-keepwarm`, `context-wasted`, `tool-context-wasted`, `context-optimizer`, and `ui-settings-coworker` rows with their product defaults: services are active but their `enabled` flags start false (or the advisor preset is empty), so installing the bundle changes no model tool or request until a profile patch or the Coworker page enables a capability. Profiles without a Web client load only the Host rows and render no settings page. On a Web profile, `/advisor` (slash command) controls the Session's advisor preset and coding/brainstorm mode, and the composer's reachable-control row includes a compact cache keep-warm chip backed by the `cacheKeepWarm` Remote and `cacheWarm` projection.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) is the bundle's single patch layer and declares every row plus its runtime dependency closure in `package.json`. The `ui-settings-coworker` row registers its browser half into the Settings `settings.section` slot through `settings.section.view`. The bundle is not in `DEFAULT_PROFILE_BUNDLES` or any shipped profile template; the base and web-app bundles carry none of these rows or dependencies.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-settings-coworker](../../client/ui-settings-coworker/README.md) — the settings page the bundle mounts.
- [advisor](../../advisor/advisor/README.md) — advisor service and policy.
- [graph-workflow](../../workflow/graph-workflow/README.md) — graph workflow service and distillation.
- [cache-keepwarm](../../llm/cache-keepwarm/README.md) — prompt-cache keep-warm service.
- [context-wasted](../../context/context-wasted/README.md) and [context-optimizer](../../context/context-optimizer/README.md) — wasted-context and optimizer services.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the bundled capabilities, which own model context and results: the advisor tools and nudges, graph workflow tools and steps, wasted-context marking, and context optimization.

#### KV Cache effect

The bundle adds no request content directly; the bundled services own cache effects from their tools, prompts, and results.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Capability activation is restart-required for some features** — service `enabled` flags that control tool registration, command registration, and distill command availability apply after a Host restart through the plugin row or profile patch.
- **The bundle is not shipped in any default profile** — install it explicitly; a profile without the bundle shows no Coworker settings page.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
