/**
 * The Coworker settings page, browser half: four tabs over the advisor,
 * graph-workflow, tool-graph-workflow, cache-keepwarm, context-wasted, and
 * context-optimizer namespaces. The page registers into the Settings
 * `settings.section` slot while the Host serves at least one namespace.
 */

import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { CoworkerPage } from './CoworkerPage.tsx'
import { CoworkerPageController } from './coworker-controller.ts'
import { COWORKER_NAMESPACES } from './fields.ts'
import { en, ja, es, fr, de, ru, pt, zh, type CoworkerLocaleKey } from './locales.ts'

export type { CoworkerPageProps } from './CoworkerPage.tsx'
export type { CoworkerPageFace } from './coworker-controller.ts'
export type { CoworkerLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Coworker settings page copy. */
    'settings.coworker': CoworkerLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.coworker'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms', 'settingsSchema']

/**
 * Mount the Coworker settings section while the Host serves any of its namespaces.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-settings-coworker: dictionaries')
  const controller = new CoworkerPageController(ctx.configForms, ctx.settingsSchema, ctx.configForms.describe())
  ctx.effect(() => () => { controller.dispose() }, 'ui-settings-coworker: form subscriptions')
  const face = controller.inject()
  ctx.effect(() => ctx.configForms.whileServed([...COWORKER_NAMESPACES], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'coworker',
    order: 30,
    label: () => t('coworkerTitle'),
    locale: NS,
    inject: () => face,
  }, CoworkerPage))), 'ui-settings-coworker: page')
}
