---
description: "Host Remote owner for settings, credential, model, and authorization configuration surfaces, including redacted reads, writes, interactive sign-in, and native document opening."
kind: "package-reference"
---
# Settings Controller

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-api-settings-controller` exposes generated `ctx.remote.settings`, `ctx.remote.credentials`, `ctx.remote.models`, and `ctx.remote.authorization` namespaces for browser configuration surfaces. It returns redacted settings and credential metadata, supports settings and credential writes without returning secret values, relays interactive authorization flows, and opens provider-owned settings or Agent preset locations on the Host desktop. The model controller requires the LLM registry and Agent default-model service.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this package as a Loader entry in a profile that serves browser configuration. The entry registers the settings and credentials namespaces independently of their providers so a missing provider produces a named configuration error at invocation. Its generated descriptors enter the strict Typert registry, while the settings and credential Definitions remain plain Cordis Services with no wire obligations of their own.

`describe(refs)` answers one map keyed by the requested names, so a settings page describing every reference its rows carry settles those rows together. It accepts at most 64 names per call, reports an invalid name or empty write value as `bad-request`, and copies each answer field by field — a provider returning more than `CredentialInfo` declares cannot widen what crosses. The view may include a provider-generated `masked` preview, never the full stored value. Valid `set(ref, value)` and `unset(ref)` calls report a provider refusal as `credential-rejected`, carrying the provider's message with only the reference in its details. Full secret values cross in this direction only: no method here returns one.

`models.catalog()` lists routable providers and models, the deployment default, reasoning options, active auxiliary tasks when the profile provides them, and per-provider failures. The Automatic preview uses the same provider listings and reports a blocked lookup separately from a fallback to the primary model. `models.initializeDefaultModel()` saves the first available account model after login when no other provider has a configured API key, and retains a saved default that names a listed account model together with its reasoning effort; credential checks use configured references independently of model availability. A provider with no available models rejects initialization with `models/provider-models-unavailable`; missing settings or credential services reject it with `models/provider-credentials-unavailable`.

`authorization` exposes the harness authorization seam to configuration surfaces. `status()` lists every registered flow with its methods, redacted record state (`configured`, `writable`, and `kind`), and latest attempt; `watch(signal)` streams that snapshot, starting with the current state and reopening with fresh state on reconnect. `begin(key, method)` starts one attempt and returns the opening snapshot; the attempt's notices and one pending prompt appear on the stream. `respond(key, promptId, answer)` answers the pending prompt, with a select prompt accepting only an offered option id, `cancel(key)` withdraws a running attempt, and `signOut(key)` cancels any running attempt and deletes the stored record. Unary results are point-in-time snapshots and may precede the flow's next step, so consumers follow `watch` for authoritative updates. Notices, prompts, and flow errors cross the wire; credential records never do. Unknown keys and methods, a second running attempt, a stale prompt, and invalid select answers report `authorization/unknown-flow`, `authorization/unknown-method`, `authorization/already-in-flight`, `authorization/no-prompt`, and `authorization/invalid-answer`; a refused record deletion reports `authorization/rejected`. Missing authorization or credential services report `gateway/internal`. The namespace registers no non-owner access policy, so only the owner Peer may start, answer, cancel, or sign out a flow.

`settings.describe()` returns deployment facts and every namespace under `redactSecrets: true`. `settings.update`, `settings.replace`, and `settings.mutate` expose the settings service's three write operations and return the namespace's new redacted view; stale writes use `settings-conflict` and other provider refusals use `settings-rejected`.

`settings.openSettingsDocument()` prepares the provider-owned document and opens it with the native text editor; it accepts no browser-supplied filesystem target.

-----

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-api-settings-controller) is the exhaustive source for accepted fields and their JSDoc.

-----

<a id="model-experience"></a>
## Model Experience

None, as settings and credential configuration are browser and Host state and register no prompt, tool, or session event.

#### KV Cache effect

No direct effect; reading or writing these configuration values does not alter model requests already in flight.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The batch bound is fixed at 64 references and is not a deployment-configurable field.
- Authorization attempts live only in the running Host process: a reload abandons an attempt, and signing out deletes the local record without revoking it at the issuer.
- The `authorization` namespace grants no non-owner Peer access; every method, including the status stream, is owner-only.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
