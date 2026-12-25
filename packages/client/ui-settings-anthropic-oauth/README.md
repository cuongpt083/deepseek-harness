---
description: "Anthropic OAuth provider card on the Models settings page and a dedicated Anthropic OAuth settings section for sign-in and patcher options."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-anthropic-oauth

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-client-ui-settings-anthropic-oauth` is the browser half of the Anthropic OAuth surface. It registers a provider-card extension under the Models page and a settings section for the `llm-anthropic-oauth` namespace. The card shows sign-in status, the authorization link, manual code entry, sign-out, model refresh, and a patcher summary; the settings section edits the patcher fields through the shared settings form model.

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

Install the optional [`@deepseek-ai/dsh-anthropic-oauth-bundle`](../../bundle/anthropic-oauth-bundle/README.md) into a `web` or `desktop` profile to mount this browser plugin beside its Host provider. The plugin mounts its generated `anthropicOAuth` Remote contribution during `apply` and registers its UI once the mounted `remote.anthropicOAuth` namespace service is available; the browser composition supplies `slots`, `locale`, `remote`, and `configForms`. Clicking Sign in preopens a browser tab in a plain browser and navigates it to the authorization URL once the Host reports one; Desktop opens that URL in the system browser. The provider-card extension registers under `settings.models.provider-card` keyed by `llm-anthropic-oauth`; the settings page registers under `settings.section` with id `anthropic-oauth` and order `15`. The page watches the `llm-anthropic-oauth` namespace for live patcher settings and calls the `anthropicOAuth` Remote for status, sign-in, cancellation, sign-out, and model refresh.

The page shows signed-in model capacities, default and maximum output limits, and reported capabilities, distinguishing fallback estimates from API-reported context capacity and unknown values from unsupported capabilities. The page keeps one save action per namespace. Boolean fields render as switches, the tool policy renders as a select, and list/rule fields render as schema-validated JSON textareas. Read-only deployments show the read-only notice and disable edits; a namespace the Host does not serve shows the unavailable notice.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`controller.ts` owns the observable status store and the patcher `SettingsFormModel`. It adapts the flat form fields (`proxy`, `patcher.*`) to the nested namespace path on write, parses booleans/numbers/enums/JSON arrays, and keeps the latest revision fence. `OAuthControls.tsx` renders the shared sign-in controls; `AnthropicOAuthCard.tsx` wraps them for the Models page; `AnthropicOAuthPage.tsx` adds the patcher fields and groups. `locales.ts` carries the eight shipped locale dictionaries, and `index.ts` registers the dictionaries and both slot entries.

The controller opens one `$stream` subscription to `anthropicOAuth.watch` and updates its snapshot after each accepted frame; stream or action failures surface as the localized action error. The settings page disposes its form subscriptions, stream, and Remote contribution when the plugin fiber unloads.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Anthropic OAuth provider](../../llm/llm-anthropic-oauth/README.md) — Host Remote service, OAuth lifecycle, and patcher defaults.
- [Models settings](../ui-settings-models/README.md) — provider-card slot owner and provider editing.
- [Client UI primitives](../ui-primitives/README.md) — shared settings form model and controls.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser settings surface edits Host settings without contributing model input.

#### KV Cache effect

Saving a changed patcher field (identity text, attribution template, rules, tool policy, or max tools) changes the outbound request prefix on the next model call; the UI itself adds no content to requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Restart-required host wiring** — installing or removing the Host provider plugin still requires the usual profile restart; the page only edits live volatile fields.
- **Popup-blocked fallback** — a plain browser's popup blocker can refuse the sign-in tab; the page keeps the authorization link and manual code entry available.
- **Locale fallback** — non-English dictionaries share some English text for less common action messages until translated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The provider card is keyed by the Host plugin namespace `llm-anthropic-oauth`, so the Models page renders it only when the Host exposes that provider. The settings page is registered unconditionally when the plugin loads; the shared form model renders the unavailable notice if the Host does not serve the namespace.

</details>
