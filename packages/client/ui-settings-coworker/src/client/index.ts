/**
 * The Coworker settings page, browser half: four tabs over the advisor,
 * graph-workflow, tool-graph-workflow, cache-keepwarm, context-wasted, and
 * context-optimizer namespaces. The page registers into the Settings
 * `settings.section` slot while the Host serves at least one namespace.
 */

import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-cache-keepwarm/types'
import cacheKeepWarmRemote from '@deepseek-ai/dsh-cache-keepwarm/remote'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { CoworkerPage } from './CoworkerPage.tsx'
import { CoworkerPageController } from './coworker-controller.ts'
import { COWORKER_NAMESPACES } from './fields.ts'
import { ModelCatalogController } from './model-catalog.ts'
import { KeepWarmControl, type KeepWarmControlInjected } from './KeepWarmControl.tsx'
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
export const inject = ['slots', 'locale', 'remote', 'remote.models', 'configForms', 'settingsSchema']

/**
 * Mount the Coworker settings section while the Host serves any of its namespaces.
 * @param ctx - the browser plugin context.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  const t = ctx.locale.bind(NS)
  const unmountRemote = await ctx.remote.$mount(cacheKeepWarmRemote)
  ctx.effect(() => unmountRemote, 'ui-settings-coworker: remote contribution')
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-settings-coworker: dictionaries')
  const modelCatalog = new ModelCatalogController(ctx)
  modelCatalog.load()
  ctx.effect(() => () => { modelCatalog.dispose() }, 'ui-settings-coworker: model catalog')
  ctx.effect(() => ctx.remote.$on('llm/adapters-updated', () => { modelCatalog.load() }),
    'ui-settings-coworker: adapter invalidations')
  ctx.effect(() => ctx.remote.$on('llm/models-updated', () => { modelCatalog.load() }),
    'ui-settings-coworker: model invalidations')
  ctx.effect(() => ctx.remote.$on('settings/document-updated', () => { modelCatalog.load() }),
    'ui-settings-coworker: settings invalidations')
  ctx.effect(() => ctx.remote.$on('credentials/record-updated', () => { modelCatalog.load() }),
    'ui-settings-coworker: credential invalidations')
  ctx.effect(() => ctx.remote.$on('credentials/reference-updated', () => { modelCatalog.load() }),
    'ui-settings-coworker: credential reference invalidations')
  ctx.effect(() => ctx.on('connection/reset', () => { modelCatalog.reset() }),
    'ui-settings-coworker: connection generation')
  const controller = new CoworkerPageController(ctx.configForms, ctx.settingsSchema, ctx.configForms.describe(), modelCatalog)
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

  const keepwarmForm = ctx.configForms.get<{ enabled?: boolean }>('cache-keepwarm')
  const keepwarmEnabled = createSnapshotStore(keepwarmForm.getSnapshot().value?.enabled === true)
  const refreshKeepwarmEnabled = (): void => {
    keepwarmEnabled.set(keepwarmForm.getSnapshot().value?.enabled === true)
  }
  ctx.effect(() => {
    const unsubscribe = keepwarmForm.subscribe(refreshKeepwarmEnabled)
    refreshKeepwarmEnabled()
    return unsubscribe
  }, 'ui-settings-coworker: keep-warm global preference')
  const toggleKeepwarm = async (sessionId: SessionId, enabled: boolean): Promise<string | undefined> => {
    const result = await ctx.remote.cacheKeepWarm.setSessionEnabled(sessionId, enabled)
    return result.ok ? undefined : `${result.error.message} (${result.error.code})`
  }
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'cache-keepwarm',
    order: 10,
    locale: NS,
    inject: (): KeepWarmControlInjected => ({ hooks: { keepwarmEnabled }, toggleKeepwarm }),
  }, KeepWarmControl))
}
