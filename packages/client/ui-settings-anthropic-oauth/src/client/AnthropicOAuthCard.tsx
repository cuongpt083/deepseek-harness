/** Provider card extension on the Models settings page. */

import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { OAuthControls, type AnthropicOAuthCardProps } from './OAuthControls.tsx'
import css from './AnthropicOAuthPage.module.css'

/** Props delivered to the Models provider-card extension. */
export type AnthropicOAuthProviderCardProps = PropsRuntime<'settings.models.provider-card'> & AnthropicOAuthCardProps

/**
 * Render the Anthropic OAuth provider card controls inside the Models page.
 * @param props - runtime row props, copy, hooks, and actions.
 * @returns provider card extension.
 */
export function AnthropicOAuthCard(props: AnthropicOAuthProviderCardProps): ReactNode {
  const { t } = props
  const state = props.useStatus(snapshot => snapshot)
  const status = state.status
  const patcher = status?.patcher
  const summary = patcher === undefined
    ? t('patcherSettingsHint')
    : t('patcherSummary')
      .replace('{state}', () => t(patcher.running ? 'patcherRunning' : 'patcherStopped'))
      .replace('{port}', () => String(patcher.port))
      .replace('{policy}', () => patcher.toolPolicy)
      .replace('{maxTools}', () => String(patcher.maxTools))
  return (
    <div className={css.card}>
      <div className={css.cardHead}>
        <span className={css.cardTitle}>{t('providerCardTitle')}</span>
      </div>
      <OAuthControls t={t} state={state} face={props} />
      <p className={css.muted}>{summary}</p>
      <p className={css.muted}>{t('openSettingsHint')}</p>
    </div>
  )
}
