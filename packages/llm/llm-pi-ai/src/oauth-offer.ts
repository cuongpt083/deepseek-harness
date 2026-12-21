/**
 * Catalog providers whose OAuth login this adapter withholds. pi-ai's Sign in
 * with ChatGPT (`openai`) identifies the installation to OpenAI with a stable
 * UUID supplied through `LoginOptions.getDeviceId`, and refuses to start
 * without one. The harness keeps no installation ID meant for a third-party
 * account sign-in, so the route signs in with an API key.
 */

/** Installed providers whose `auth.oauth` is not offered as a harness flow. */
export const UNSERVED_OAUTH: ReadonlySet<string> = new Set(['openai'])
