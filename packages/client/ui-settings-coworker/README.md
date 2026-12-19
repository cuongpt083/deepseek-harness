---
description: "The Coworker settings page in Settings on the dsh web client: advisor, graph workflow, cache keep-warm, wasted context, and context optimizer parameters."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-coworker

English | [中文](README.zh.md)

## Summary

Open **Settings → Coworker** to configure the coworker capabilities installed by [`@deepseek-ai/dsh-coworker-bundle`](../../bundle/coworker-bundle/README.md): **Advisor**, **Workflow**, **Cache keep-warm**, and **Context**. Each tab edits the Host namespaces it owns, shows the inherited and overridden values, validates drafts against the serialized schema, and writes only on **Save**.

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

Install [`@deepseek-ai/dsh-coworker-bundle`](../../bundle/coworker-bundle/README.md) into a `web` or `desktop` profile to mount this page and its Host packages together. The page appears while the Host serves at least one of the `advisor`, `graph-workflow`, `tool-graph-workflow`, `cache-keepwarm`, `context-wasted`, or `context-optimizer` namespaces; removing the bundle removes the page.

The browser half also contributes a compact **Keep-warm** chip beside the composer's mode controls. It reads the client-visible `cacheWarm` Session projection and the `cache-keepwarm` settings form for the effective state, and toggles the per-session override through `cacheKeepWarm.setSessionEnabled`; it renders only while the Host projects `cacheWarm`.

**Advisor** edits model presets as provider, model, and reasoning-effort rows chosen from the live model catalog, the selected preset, policy and gates, evidence and consult budgets, and executor profiles. **Workflow** edits run limits, distillation limits, and the workflow tool result ceiling; service activation, the distill command, and tool names remain restart-required plugin-row settings. **Cache keep-warm** edits the runner, route-family maps, and failure handling. **Context** edits wasted-context thresholds and the context optimizer's trim, pruning, freeze, and TTL settings.

Each namespace has its own **Save** footer and revision fence. A field overridden in the user layer carries an **Overridden** badge and **Reset to default**; invalid drafts block saving and report the error beside the field. A save the Host refuses keeps the draft, and a newer Host revision is reported as a conflict with **Reload**. Leaving a tab discards unsaved drafts after confirmation when the tab is dirty. Namespaces the Host does not serve show the inactive-capability notice and render no write form.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row the client module system serves the browser half for. The browser half creates one `NamespaceFormController` per namespace over `ctx.configForms.get`, stages drafts by field path, validates each draft against the rehydrated schema from `ctx.settingsSchema`, and submits one revision-fenced `mutate` on save. `CoworkerPageController` composes the six controllers and the Host model catalog into the slot face, and `apply` registers the `settings.section` entry with id `coworker` through `ctx.configForms.whileServed` over all six namespaces. `apply` also mounts the generated `cacheKeepWarm` Remote contribution, mirrors the `cache-keepwarm` settings `enabled` value into a snapshot store, and registers `KeepWarmControl` into `conversation.input.left` as `cache-keepwarm`. The advisor model-preset editor offers the provider, model, and reasoning-effort choices advertised by `remote.models.catalog`, keeps stored routes that the catalog no longer lists, and refreshes on Host model invalidations. Copy lives in this package's `settings.coworker` dictionary in all eight shipped languages.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-settings](../ui-settings/README.md) — shared configuration forms and the served-namespace watch.
- [ui-settings-subagent](../ui-settings-subagent/README.md) — another official settings surface riding `whileServed`.
- [coworker bundle](../../bundle/coworker-bundle/README.md) — the optional bundle that installs this page and its Host packages.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side settings surface that registers no model surface.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Restart-required fields are not editable here** — service activation, command registration, and model-facing tool names are configured through the plugin row or profile patch and take effect after a Host restart.
- **Complex maps other than advisor model presets use JSON editors** — `executor_profiles`, `route_families`, and `family_policies` are edited as JSON objects validated against the Host schema; structured key-value tables are deferred.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
