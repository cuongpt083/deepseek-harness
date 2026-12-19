/**
 * Anthropic OAuth settings surface: the provider card extension on the Models
 * page and the dedicated settings section with sign-in and patcher fields.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import remote from '@deepseek-ai/dsh-llm-anthropic-oauth/remote'
import { AnthropicOAuthCard } from './AnthropicOAuthCard.tsx'
import { AnthropicOAuthPage } from './AnthropicOAuthPage.tsx'
import { ANTHROPIC_OAUTH_NS, AnthropicOAuthClientController, type AnthropicOAuthFace } from './controller.ts'
import { de, en, es, fr, ja, pt, ru, zh, type AnthropicOAuthLocaleKey } from './locales.ts'

export type { AnthropicOAuthPageProps } from './AnthropicOAuthPage.tsx'
export type { AnthropicOAuthProviderCardProps } from './AnthropicOAuthCard.tsx'
export type { AnthropicOAuthClientState, AnthropicOAuthFace, PatcherFormView } from './controller.ts'
export type { AnthropicOAuthLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Anthropic OAuth settings copy. */
    'settings.anthropicOAuth': AnthropicOAuthLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.anthropicOAuth'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'remote', 'configForms']

/**
 * Mount the Anthropic OAuth provider card and settings page.
 * @param ctx - browser plugin context.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-settings-anthropic-oauth: dictionaries')
  const unmountRemote = await ctx.remote.$mount(remote)
  const controller = new AnthropicOAuthClientController(ctx, ctx.configForms, ctx.configForms.describe())
  const face: AnthropicOAuthFace = controller.inject()
  ctx.slots.inject('settings.models.provider-card', () => ctx.slots.register({
    name: 'settings.models.provider-card',
    key: ANTHROPIC_OAUTH_NS,
    locale: NS,
    inject: () => face,
  }, AnthropicOAuthCard))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'anthropic-oauth',
    order: 15,
    label: () => ctx.locale.bind(NS)('nav'),
    locale: NS,
    inject: () => face,
  }, AnthropicOAuthPage))
  return async () => {
    await controller.dispose()
    await unmountRemote()
  }
}
