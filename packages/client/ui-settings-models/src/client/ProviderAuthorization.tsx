/** Account sign-in controls for a provider whose adapter exposes an authorization flow. */

import { useCallback, useId, useState, type ReactNode } from 'react'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
import type {
  AuthorizationAttemptView, AuthorizationPromptView,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { AuthorizationClientActions, AuthorizationClientState } from './authorization.ts'
import type { en } from './locales.ts'
import css from './ModelsSection.module.css'

type Translate = (key: keyof typeof en) => string

/** Props of {@link ProviderAuthorization}. */
export interface ProviderAuthorizationProps {
  /** Credential record key of the flow that signs this provider in. */
  readonly flowKey: string
  /** Copy lookup for this section. */
  readonly t: Translate
  /** Actions bound to the Host authorization namespace. */
  readonly actions: AuthorizationClientActions
  /** Framework hook over the authorization controller's snapshot. */
  readonly useAuthorization: SnapshotSelectorHook<AuthorizationClientState>
}

/** Return an external HTTP(S) link, refusing other schemes and malformed text. */
function safeExternalUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined
  } catch (_invalidUrl) {
    return undefined
  }
}

/** Answer one pending prompt, remounted per prompt id so drafts never leak between questions. */
function PromptAnswer({ prompt, t, disabled, busy, actions, flowKey }: {
  readonly prompt: AuthorizationPromptView
  readonly t: Translate
  readonly disabled: boolean
  readonly busy: boolean
  readonly actions: AuthorizationClientActions
  readonly flowKey: string
}): ReactNode {
  const inputId = useId()
  const [value, setValue] = useState('')
  const submitPrompt = useCallback((answer: string): void => {
    actions.respond(flowKey, prompt.id, answer)
  }, [actions, flowKey, prompt.id])
  if (prompt.kind === 'select') {
    return (
      <div className={css['authorizationPrompt']}>
        <p className={css['authorizationMessage']}>{prompt.message}</p>
        <div className={css['authorizationActions']}>
          {prompt.options.map(option => (
            <button
              key={option.id}
              type="button"
              className={css['secondaryButton']}
              disabled={disabled}
              title={option.description}
              onClick={() => { submitPrompt(option.id) }}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
    )
  }
  const submit = (): void => {
    if (value.trim().length > 0) submitPrompt(value)
  }
  return (
    <div className={css['authorizationPrompt']}>
      <label className={css['authorizationMessage']} htmlFor={inputId}>{prompt.message}</label>
      <div className={css['authorizationAnswerRow']}>
        <input
          id={inputId}
          className={css['input']}
          type={prompt.kind === 'secret' ? 'password' : 'text'}
          value={value}
          placeholder={prompt.placeholder ?? t('authAnswerPlaceholder')}
          autoComplete={prompt.kind === 'secret' ? 'new-password' : 'off'}
          disabled={disabled}
          onChange={(event) => { setValue(event.target.value) }}
          onKeyDown={(event) => { if (event.key === 'Enter') submit() }}
        />
        <button
          type="button"
          className={css['secondaryButton']}
          disabled={disabled || value.trim().length === 0}
          onClick={submit}
        >
          {busy ? t('authSubmitting') : t('authSubmit')}
        </button>
      </div>
    </div>
  )
}

function ActiveAttempt({ attempt, t, actions, flowKey, busy, activeAction, actionError }: {
  readonly attempt: AuthorizationAttemptView
  readonly t: Translate
  readonly actions: AuthorizationClientActions
  readonly flowKey: string
  readonly busy: boolean
  readonly activeAction: string | undefined
  readonly actionError: string | undefined
}): ReactNode {
  const notice = attempt.notice
  const prompt = attempt.prompt
  const url = safeExternalUrl(notice?.url)
  return (
    <>
      {notice === undefined && prompt === undefined
        ? <p className={css['advancedHint']}>{t('authWaiting')}</p>
        : null}
      {notice === undefined
        ? null
        : (
          <div className={css['authorizationNotice']}>
            <p className={css['authorizationMessage']}>{notice.message}</p>
            {notice.code === undefined ? null : <code className={css['authorizationCode']}>{notice.code}</code>}
            {url === undefined
              ? null
              : (
                <a className={css['secondaryButton']} href={url} target="_blank" rel="noreferrer">
                  {t('authOpen')}
                </a>
              )}
          </div>
        )}
      {prompt === undefined
        ? null
        : (
          <PromptAnswer
            key={prompt.id}
            prompt={prompt}
            t={t}
            disabled={busy}
            busy={activeAction === 'respond'}
            actions={actions}
            flowKey={flowKey}
          />
        )}
      <div className={css['authorizationActions']}>
        <button
          type="button"
          className={css['secondaryButton']}
          disabled={busy}
          onClick={() => { actions.cancel(flowKey) }}
        >
          {activeAction === 'cancel' ? t('authCancelling') : t('cancel')}
        </button>
      </div>
      {actionError === undefined ? null : <p role="alert" className={css['error']}>{actionError}</p>}
    </>
  )
}

/**
 * Render sign-in status and controls for one provider.
 * @param props - flow key, copy, actions, and authorization snapshot hook.
 * @returns the sign-in section, or null while the flow is not offered.
 */
export function ProviderAuthorization(props: ProviderAuthorizationProps): ReactNode {
  const { flowKey, t, actions, useAuthorization } = props
  const state = useAuthorization(snapshot => snapshot)
  const [selectedMethod, setSelectedMethod] = useState('')
  if (state.status === undefined) {
    return state.errorKey === 'connectionLost'
      ? <div className={css['authorization']}><p className={css['notice']}>{t('authConnectionLost')}</p></div>
      : null
  }
  const flow = state.status.flows.find(candidate => candidate.key === flowKey)
  if (flow === undefined) {
    return state.errorKey === 'connectionLost'
      ? <div className={css['authorization']}><p className={css['notice']}>{t('authConnectionLost')}</p></div>
      : null
  }
  const actionError = state.actionError?.key === flowKey ? state.actionError.message : undefined
  const activeAction = state.action?.key === flowKey ? state.action.name : undefined
  const busy = state.action !== undefined
  const method = flow.methods.some(candidate => candidate.id === selectedMethod)
    ? selectedMethod
    : flow.methods[0]?.id ?? ''
  const attempt = flow.attempt
  const body = attempt !== undefined && attempt.phase === 'running'
    ? (
      <ActiveAttempt
        attempt={attempt}
        t={t}
        actions={actions}
        flowKey={flowKey}
        busy={busy}
        activeAction={activeAction}
        actionError={actionError}
      />
    )
    : (
      <>
        <div className={css['authorizationStatusRow']}>
          <span
            className={`${css['credentialDot']} ${flow.configured ? css['credentialDotConfigured'] : ''}`}
            aria-hidden="true"
          />
          <span role="status">{flow.configured ? t('authSignedIn') : t('authSignedOut')}</span>
        </div>
        {attempt?.phase === 'cancelled' ? <p className={css['advancedHint']}>{t('authCancelled')}</p> : null}
        {attempt?.phase === 'failed' && attempt.error !== undefined
          ? <p role="alert" className={css['error']}>{attempt.error}</p>
          : null}
        <div className={css['authorizationActions']}>
          {flow.configured
            ? (
              <button
                type="button"
                className={css['secondaryButton']}
                disabled={busy || !flow.writable}
                onClick={() => { actions.signOut(flowKey) }}
              >
                {activeAction === 'sign-out' ? t('authSigningOut') : t('authSignOut')}
              </button>
            )
            : (
              <>
                {flow.methods.length > 1
                  ? (
                    <select
                      className={`${css['input']} ${css['selectInput']}`}
                      aria-label={t('authMethod')}
                      value={method}
                      disabled={busy}
                      onChange={(event) => { setSelectedMethod(event.target.value) }}
                    >
                      {flow.methods.map(entry => (
                        <option key={entry.id} value={entry.id}>{entry.label}</option>
                      ))}
                    </select>
                  )
                  : null}
                <button
                  type="button"
                  className={css['primaryButton']}
                  disabled={busy || flow.methods.length === 0}
                  onClick={() => { actions.start(flowKey, method) }}
                >
                  {activeAction === 'begin' ? t('authSigningIn') : t('authSignIn')}
                </button>
              </>
            )}
        </div>
        {actionError === undefined ? null : <p role="alert" className={css['error']}>{actionError}</p>}
      </>
    )
  return (
    <div className={css['authorization']}>
      <span className={css['fieldLabel']}>{t('authTitle')}</span>
      {body}
      {state.errorKey === 'connectionLost' ? <p className={css['notice']}>{t('authConnectionLost')}</p> : null}
    </div>
  )
}
