/** Compact composer control for per-session cache keep-warm state. */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-cache-keepwarm/types'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './KeepWarmControl.module.css'

/** Business face injected into the composer keep-warm control. */
export interface KeepWarmControlInjected {
  readonly hooks: {
    /** Deployment-level cache keep-warm enabled preference from the settings form. */
    readonly keepwarmEnabled: ObservableSnapshot<boolean>
  }
  /**
   * Toggle the per-session cache keep-warm override through the Host Remote.
   * @param sessionId - Session receiving the override.
   * @param enabled - true to enable, false to disable.
   * @returns failure text, or undefined once applied.
   */
  readonly toggleKeepwarm: (sessionId: SessionId, enabled: boolean) => Promise<string | undefined>
}

/** Full component props. */
export type KeepWarmControlProps = PropsRuntime<'conversation.input.left'>
  & PropsLocale<'settings.coworker'>
  & InjectFace<KeepWarmControlInjected>

/**
 * Render the per-session cache keep-warm chip beside the composer controls.
 * @param props - composed slot props, projection hook, global preference, toggle action, and copy.
 * @returns the chip, or null while the host does not project cache keep-warm state.
 */
export function KeepWarmControl(props: KeepWarmControlProps): ReactNode {
  const { t, sessionId, useProjection, useKeepwarmEnabled, toggleKeepwarm } = props
  const override = useProjection('cacheWarm')
  const globalEnabled = useKeepwarmEnabled(enabled => enabled)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const enabled = override?.enabled ?? globalEnabled
  const toggle = useCallback(() => {
    if (pending) return
    const next = !enabled
    setPending(true)
    setFailure(undefined)
    void toggleKeepwarm(sessionId, next).then((error) => {
      if (!alive.current) return
      setPending(false)
      if (error !== undefined) setFailure(error)
    }, (error: unknown) => {
      if (!alive.current) return
      setPending(false)
      setFailure(error instanceof Error ? error.message : String(error))
    })
  }, [enabled, pending, sessionId, toggleKeepwarm])
  if (override === undefined) return null
  const label = enabled ? t('keepwarmOn') : t('keepwarmOff')
  return (
    <span className={css.wrap}>
      <button
        type="button"
        className={enabled ? `${css.chip} ${css.chipOn}` : css.chip}
        aria-label={label}
        aria-pressed={enabled}
        title={pending ? t('keepwarmPending') : label}
        disabled={pending}
        onClick={toggle}
      >
        <IconRefreshOutlineRegular className={css.icon} size={14} />
        <span className={css.label}>{t('keepwarmChip')}</span>
      </button>
      {failure === undefined
        ? null
        : <span className={css.error} role="alert" title={failure}>{t('keepwarmFailed').replace('{error}', () => failure)}</span>}
    </span>
  )
}
