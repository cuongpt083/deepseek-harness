/** Shared OAuth status and sign-in controls for the provider card and settings page. */

import { useCallback, useId, useState, type ReactNode } from 'react'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AnthropicOAuthClientState, AnthropicOAuthFace } from './controller.ts'
import { hasPendingPrompt } from './controller.ts'
import type { AnthropicOAuthLocaleKey } from './locales.ts'
import css from './AnthropicOAuthPage.module.css'

type Translate = (key: AnthropicOAuthLocaleKey) => string

/** Props for the shared OAuth controls. */
export interface OAuthControlsProps {
  readonly t: Translate
  readonly state: AnthropicOAuthClientState
  readonly face: Pick<AnthropicOAuthFace, 'startSignIn' | 'submitCode' | 'cancelSignIn' | 'signOut' | 'refreshModels'>
}

function phaseLabel(t: Translate, phase: string): string {
  switch (phase) {
    case 'starting': return t('signInStarting')
    case 'waiting': return t('signInWaiting')
    case 'exchanging': return t('signInExchanging')
    case 'succeeded': return t('signInSucceeded')
    case 'failed': return t('signInFailed')
    case 'cancelled': return t('signInCancelled')
    default: return t('signInWaiting')
  }
}

function statusLabel(t: Translate, state: AnthropicOAuthClientState): string {
  if (state.status === undefined) return t('loading')
  if (state.status.state === 'signed-in') return t('statusSignedIn')
  if (state.status.state === 'reauth-required') return t('statusReauth')
  return t('statusSignedOut')
}

function actionLabel(
  t: Translate,
  busy: boolean,
  action: string | undefined,
  name: string,
  idle: AnthropicOAuthLocaleKey,
  active: AnthropicOAuthLocaleKey,
): string {
  if (busy && action === name) return t(active)
  return t(idle)
}

function SignInPanel(props: OAuthControlsProps & { readonly signIn: NonNullable<AnthropicOAuthClientState['status']>['signIn'] }): ReactNode {
  const { t, state, face, signIn } = props
  const inputId = useId()
  const [code, setCode] = useState('')
  const busy = state.action !== undefined
  const submit = useCallback(() => {
    if (code.trim().length === 0) return
    face.submitCode(code)
    setCode('')
  }, [code, face])
  if (signIn === undefined) return null
  const message = signIn.message === undefined ? null : <p className={css.muted}>{signIn.message}</p>
  const url = signIn.url
  const openButton = url === undefined
    ? null
    : (
      <button
        type="button"
        className={css.primaryButton}
        onClick={() => { window.open(url, '_blank', 'noopener,noreferrer') }}
      >
        {t('openSignIn')}
      </button>
    )
  const prompt = hasPendingPrompt(signIn)
    ? (
      <div className={css.codeRow}>
        <label className={css.label} htmlFor={inputId}>{t('codePrompt')}</label>
        <input
          id={inputId}
          className={css.input}
          type="text"
          value={code}
          placeholder={t('codePlaceholder')}
          disabled={busy}
          onChange={(event) => { setCode(event.target.value) }}
          onKeyDown={(event) => { if (event.key === 'Enter') submit() }}
        />
        <button type="button" className={css.secondaryButton} disabled={busy || code.trim().length === 0} onClick={submit}>
          {t('submitCode')}
        </button>
      </div>
    )
    : null
  return (
    <div className={css.signInPanel}>
      <p className={css.muted} role="status">{phaseLabel(t, signIn.phase)}</p>
      {message}
      {openButton}
      {prompt}
      <button type="button" className={css.secondaryButton} disabled={busy} onClick={face.cancelSignIn}>
        {actionLabel(t, busy, state.action, 'cancel', 'cancel', 'cancelBusy')}
      </button>
    </div>
  )
}

function SignedInActions(props: OAuthControlsProps): ReactNode {
  const { t, state, face } = props
  const busy = state.action !== undefined
  return (
    <div className={css.actions}>
      <button type="button" className={css.secondaryButton} disabled={busy} onClick={face.signOut}>
        {actionLabel(t, busy, state.action, 'sign-out', 'signOut', 'signOutBusy')}
      </button>
      <button type="button" className={css.secondaryButton} disabled={busy} onClick={face.refreshModels}>
        {actionLabel(t, busy, state.action, 'refresh-models', 'refreshModels', 'refreshModelsBusy')}
      </button>
    </div>
  )
}

function SignedOutActions(props: OAuthControlsProps): ReactNode {
  const { t, state, face } = props
  const busy = state.action !== undefined
  return (
    <div className={css.actions}>
      <button type="button" className={css.primaryButton} disabled={busy} onClick={face.startSignIn}>
        {actionLabel(t, busy, state.action, 'sign-in', 'signIn', 'signInBusy')}
      </button>
    </div>
  )
}

/**
 * Render sign-in status, authorization link, manual code entry, and action buttons.
 * @param props - copy, status snapshot, and actions.
 * @returns OAuth controls.
 */
export function OAuthControls(props: OAuthControlsProps): ReactNode {
  const { t, state } = props
  const status = state.status
  const signIn = status?.signIn
  const active = signIn !== undefined && ['starting', 'waiting', 'exchanging'].includes(signIn.phase)
  const dotClass = status?.signedIn === true ? `${css.dot} ${css.dotOn}` : css.dot
  const expires = status?.expiresAt === undefined
    ? null
    : <span className={css.muted}>{t('statusExpires').replace('{time}', () => new Date(status.expiresAt ?? 0).toLocaleString())}</span>
  let controls: ReactNode
  if (active) controls = <SignInPanel {...props} signIn={signIn} />
  else if (status?.signedIn === true && status.state !== 'reauth-required') controls = <SignedInActions {...props} />
  else controls = <SignedOutActions {...props} />
  let errorText: string | undefined
  if (state.errorKey !== undefined) errorText = t(state.errorKey)
  else if (state.error !== undefined) errorText = t('actionError').replace('{error}', () => state.error ?? '')
  const error = errorText === undefined
    ? null
    : <p className={css.error} role="alert">{errorText}</p>
  const source = status?.modelSource === undefined
    ? ''
    : ` · ${t('modelsSource').replace('{source}', () => status.modelSource ?? '')}`
  const models = status === undefined
    ? null
    : (
      <p className={css.muted}>
        {t('modelsCount').replace('{count}', () => String(status.models.length))}
        {source}
      </p>
    )
  return (
    <div className={css.oauth}>
      <div className={css.statusRow}>
        <span className={dotClass} aria-hidden="true" />
        <span className={css.statusText} role="status">{statusLabel(t, state)}</span>
        {expires}
      </div>
      {controls}
      {error}
      {models}
    </div>
  )
}

/** Props for the provider card extension. */
export type AnthropicOAuthCardProps = PropsLocale<'settings.anthropicOAuth'> & InjectFace<AnthropicOAuthFace>
