---
description: "Optional Anthropic OAuth and patcher bundle: subscription OAuth provider, local patcher proxy, and the Anthropic OAuth settings page."
kind: "package-bundle"
---

# @deepseek-ai/dsh-anthropic-oauth-bundle

English | [中文](README.zh.md)

## Summary

Install this optional bundle into a `web` or `desktop` profile to add the Anthropic subscription OAuth provider plugin, its local patcher engine (`@deepseek-ai/dsh-llm-patcher`), and the Anthropic OAuth provider card/settings page. No shipped profile selects it by default; installing it only adds plugin rows, and removing it removes the provider and settings surface without touching `dsh-base` or `dsh-web-app`.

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

Install the bundle into a profile with `dsh plugin --profile <name> add @deepseek-ai/dsh-anthropic-oauth-bundle` or the Plugins page; from a local checkout, install the `packages/bundle/anthropic-oauth-bundle` directory path. The patch inserts two plugin rows: `llm-anthropic-oauth` mounts the Host provider from `@deepseek-ai/dsh-llm-anthropic-oauth`, and `ui-settings-anthropic-oauth` mounts the browser provider card and settings page from `@deepseek-ai/dsh-client-ui-settings-anthropic-oauth`. The bundle lists `@deepseek-ai/dsh-llm-patcher` as a dependency of the provider plugin.

Installing the bundle makes the Anthropic (OAuth) route and the Anthropic OAuth settings surface available, but does not sign in or send any model request until the user completes OAuth sign-in. The provider row and browser row are ordinary Loader entries, so switching the bundle off or removing it unloads them without editing the shipped base or web-app bundles.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) is the bundle's single patch layer and declares both plugin rows. `@deepseek-ai/dsh-llm-patcher` is a library dependency of the provider row rather than a separate plugin row: the provider plugin owns the proxy lifecycle and exposes the patcher configuration through the settings namespace. The browser plugin mounts its generated `anthropicOAuth` Remote contribution itself, so `@deepseek-ai/dsh-api-remotes` does not need a static import of this optional package. The bundle is not in `DEFAULT_PROFILE_BUNDLES` or any shipped profile template; the base and web-app bundles carry none of these rows or dependencies.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [llm-anthropic-oauth](../../llm/llm-anthropic-oauth/README.md) — OAuth lifecycle, provider route, Remote service, and patcher configuration.
- [llm-patcher](../../llm/llm-patcher/README.md) — rule engine, request/response transforms, SSE re-framer, and loopback proxy.
- [ui-settings-anthropic-oauth](../../client/ui-settings-anthropic-oauth/README.md) — provider card and settings page mounted by the client row.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the Anthropic OAuth provider plugin, which owns the subscription authentication, outbound Anthropic Messages transforms, patcher proxy, and model discovery.

#### KV Cache effect

The bundle adds no request content directly; the provider plugin and its patcher configuration own any prefix changes to outbound requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Explicit installation** — no shipped profile includes the bundle; profiles without it show no Anthropic OAuth card or settings page.
- **Anthropic subscription terms** — Anthropic's terms restrict subscription OAuth tokens to Anthropic products; review the account and terms before enabling the provider (not legal advice).
- **Profile restart for activation changes** — installing or removing the bundle changes a profile's plugin rows and applies after the profile restarts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
