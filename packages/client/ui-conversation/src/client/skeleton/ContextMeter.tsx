/** Composer context-occupancy meter: a ring and percentage below the card fed by the
 * `contextPressure` projection and the live `context-budget` resource, with a
 * click-open panel of the heuristic `contextBreakdown` composition (system
 * prompt, tools, conversation). Renders nothing until a provider reports both
 * pressure and a budget or model capacity. */

import { useCallback, useEffect, useId, useRef, useState } from 'react'
// Type-only: the `contextPressure` / `contextBreakdown` projection key merges.
import type {} from '@deepseek-ai/dsh-token-meter/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import { Tooltip, useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ComposerBarProps } from '../contract/slots.ts'
import { contextBudgetAddress } from '../context-budget.ts'
import { contextOccupancy } from '../context-occupancy.ts'
import css from './ContextMeter.module.css'

/** Ring geometry: 14px viewBox, 2px stroke. */
const RADIUS = 5.5
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

/**
 * Marker the localized occupancy sentence is split on, so the panel headline
 * keeps the reading in its own tone while each locale still owns the word
 * order (`45% of context used` / `上下文已用 45%`).
 */
const READING_SLOT = '\u0000'

/** Panel legend rows, in bar-segment order; each color class carries the shared swatch/segment tint. */
const ROWS = [
  { key: 'systemTokens', label: 'context.system', color: css.colorSystem },
  { key: 'toolsTokens', label: 'context.tools', color: css.colorTools },
  { key: 'messageTokens', label: 'context.messages', color: css.colorMessages },
] as const

/**
 * Format a token count for the compact context panel.
 * @param value - token count.
 * @param t - Conversation locale seat with shared compact-number templates.
 * @returns Compact localized count using K or M when needed.
 */
function formatTokens(value: number, t: ComposerBarProps['t']): string {
  const scaled = (candidate: number): string => candidate >= 100
    ? String(Math.round(candidate))
    : String(Math.round(candidate * 10) / 10)
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return t('number.thousand', { value: scaled(value / 1_000) })
  return t('number.million', { value: scaled(value / 1_000_000) })
}

export interface ContextMeterProps {
  useProjection: ComposerBarProps['useProjection']
  useResource: ComposerBarProps['useResource']
  sessionId: ComposerBarProps['sessionId']
  /** The owning bar's locale seat, passed down as a plain prop. */
  t: ComposerBarProps['t']
  /** The owning bar's application-document portal, which holds the breakdown panel. */
  Portal: ReturnType<ComposerBarProps['useDocumentPortal']>
}

export function ContextMeter({ useProjection, useResource, sessionId, t, Portal }: ContextMeterProps) {
  const pressure = useProjection('contextPressure')
  const breakdown = useProjection('contextBreakdown')
  const budgetResource = useResource<'context-budget'>(sessionId === undefined ? '' : contextBudgetAddress(sessionId))
  const budget = budgetResource.status === 'live' ? budgetResource.value : undefined
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const context = contextOccupancy(pressure, budget)
  const available = context !== null
  const anchorName = `--dsh-context-${useId().replace(/[^\w-]/g, '')}`
  useDismissOnOutsidePointer(rootRef, open && available, setOpen, panelRef)

  // A model switch can temporarily remove capacity while this component stays
  // mounted. Close the now-unavailable panel instead of preserving stale UI.
  useEffect(() => {
    if (!available && open) setOpen(false)
  }, [available, open])

  const closeOnEscape = useCallback((e: KeyboardEvent): void => {
    if (e.key === 'Escape') setOpen(false)
  }, [])

  if (context === null) return null
  const percent = context.percent
  const reading = `${percent}%`
  const budgetDriven = context.limitKind === 'budget'
  const ariaKey = budgetDriven ? 'context.budgetAria' : 'context.aria'
  const usedKey = budgetDriven ? 'context.budgetUsed' : 'context.used'
  const [headBefore = '', headAfter = ''] = t(ariaKey, { percent: READING_SLOT })
    .split(READING_SLOT)
    .map(part => part.trim())

  // The bar's overall length stays the clamped percent; the heuristic
  // breakdown only proportions its colored parts. A zero-width part is dropped
  // instead of rendered: `.segment`'s min-width keeps a hairline part visible,
  // which at 0% occupancy would draw a filled bar over an empty context.
  const breakdownTotal = breakdown === undefined
    ? 0
    : breakdown.systemTokens + breakdown.toolsTokens + breakdown.messageTokens
  const parts = breakdown === undefined || breakdownTotal === 0
    ? [{ key: 'total', color: undefined, width: context.fill }]
    : ROWS.map(row => ({ key: row.key, color: row.color, width: context.fill * breakdown[row.key] / breakdownTotal }))
  const segments = parts.filter(part => part.width > 0)

  const metaRows: Array<{ key: string; label: string; value: string }> = []
  const budgetTokens = budget?.budgetTokens !== undefined && budget.budgetTokens > 0
    ? budget.budgetTokens
    : undefined
  if (budgetTokens !== undefined) {
    let value = formatTokens(budgetTokens, t)
    if (!budgetDriven) {
      const budgetPercent = Math.max(0, Math.round(context.usedTokens / budgetTokens * 100))
      value = `${value} · ${t('context.percent', { percent: budgetPercent })}`
    }
    metaRows.push({ key: 'budget', label: t('context.budget'), value })
    metaRows.push({
      key: 'threshold',
      label: t('context.threshold'),
      value: budget?.automatic === true ? t('context.thresholdAutomatic') : t('context.thresholdManual'),
    })
  }
  const capacity = pressure?.contextWindow !== undefined && pressure.contextWindow > 0
    ? pressure.contextWindow
    : undefined
  if (capacity !== undefined) {
    metaRows.push({ key: 'capacity', label: t('context.capacity'), value: formatTokens(capacity, t) })
  }

  return (
    <span ref={rootRef} style={{ anchorName }} className={css.root}>
      <Tooltip label={t(ariaKey, { percent: reading })} side="top" delayMs={200} disabled={open} portal>
        <button
          type="button"
          className={css.trigger}
          aria-label={t(ariaKey, { percent: reading })}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => { setOpen(!open) }}
        >
          <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden>
            <circle className={css.track} cx="7" cy="7" r={RADIUS} />
            <circle
              className={css.fill}
              cx="7"
              cy="7"
              r={RADIUS}
              strokeDasharray={`${CIRCUMFERENCE * context.fill / 100} ${CIRCUMFERENCE}`}
              transform="rotate(-90 7 7)"
            />
          </svg>
          <span>{reading}</span>
        </button>
      </Tooltip>
      {/* Escape anywhere closes the panel. */}
      {open && <Portal onKeyDown={closeOnEscape}>
        <div
          ref={panelRef}
          className={css.panel}
          style={{ positionAnchor: anchorName }}
          role="dialog"
          aria-label={t(usedKey)}
        >
          <div className={css.header}>
            {/* Empty sides collapse through `.headline:empty` so the locale that
                needs no leading (or trailing) text spends no header gap. */}
            <span className={css.headline}>{headBefore}</span>
            <span className={css.percent}>{reading}</span>
            <span className={css.headline}>{headAfter}</span>
            {/* `~`: usedTokens prefers projectedTokens, whose surface delta is
                heuristically repriced on top of the provider-anchored sample. */}
            <span className={css.figures}>
              {`~${formatTokens(context.usedTokens, t)} / ${formatTokens(context.limitTokens, t)}`}
            </span>
          </div>
          <div className={css.bar}>
            {segments.map(segment => (
              <div
                key={segment.key}
                className={segment.color === undefined ? css.segment : `${css.segment} ${segment.color}`}
                style={{ width: `${segment.width}%` }}
              />
            ))}
          </div>
          {breakdown !== undefined && (
            <dl className={css.rows}>
              {ROWS.map(row => (
                <div key={row.key} className={css.row}>
                  <dt>
                    <span className={`${css.swatch} ${row.color}`} aria-hidden />
                    {t(row.label)}
                  </dt>
                  <dd>{`~${formatTokens(breakdown[row.key], t)}`}</dd>
                </div>
              ))}
            </dl>
          )}
          {metaRows.length > 0 && (
            <dl className={`${css.rows} ${css.meta}`}>
              {metaRows.map(row => (
                <div key={row.key} className={css.row}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </Portal>}
    </span>
  )
}
