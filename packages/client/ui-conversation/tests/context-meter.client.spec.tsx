// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'
import { en as commonEn, zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/index.ts'
import { ContextMeter, type ContextMeterProps } from '../src/client/skeleton/ContextMeter.tsx'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { contextOccupancy } from '../src/client/context-occupancy.ts'
import css from '../src/client/skeleton/ContextMeter.module.css'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { contextBudgetAddress } from '../src/client/context-budget.ts'

afterEach(cleanup)

/** The renderer's portal into this test document, as a mounted Slot receives it. */
const Portal = createDocumentPortal(document)

const t = makeTranslate(zh, commonZh) as ContextMeterProps['t']
const tEn = makeTranslate(en, commonEn) as ContextMeterProps['t']

const BREAKDOWN = { systemTokens: 120, toolsTokens: 21_500, messageTokens: 477_000 }
const SID = 's1' as SessionId

const segmentClass = css.segment
if (segmentClass === undefined) throw new Error('segment class missing from ContextMeter.module.css')

function projections(values: Record<string, unknown>): ContextMeterProps['useProjection'] {
  return (key: string) => values[key]
}

function resources(values: Record<string, unknown>): ContextMeterProps['useResource'] {
  return ((key: string) => {
    if (key === '' || values.contextBudget === undefined) {
      return { status: 'none', value: undefined, failure: undefined }
    }
    if (values.contextBudgetStatus === 'failed') {
      return { status: 'failed', value: values.contextBudget, failure: undefined }
    }
    return { status: 'live', value: values.contextBudget, failure: undefined }
  }) as ContextMeterProps['useResource']
}

function meter(values: Record<string, unknown>, translate: ContextMeterProps['t'] = t) {
  return render(
    <ContextMeter
      useProjection={projections(values)}
      useResource={resources(values)}
      sessionId={SID}
      t={translate}
      Portal={Portal}
    />,
  )
}

describe('ContextMeter', () => {
  it('computes occupancy only when both a numerator and capacity are known', () => {
    expect(contextOccupancy({ pressureTokens: 32_000, projectedTokens: 6_000, contextWindow: 128_000 }))
      .toEqual({ percent: 5, fill: 5, usedTokens: 6_000, limitTokens: 128_000, limitKind: 'capacity' })
    expect(contextOccupancy({ pressureTokens: 32_000, contextWindow: 128_000 }))
      .toEqual({ percent: 25, fill: 25, usedTokens: 32_000, limitTokens: 128_000, limitKind: 'capacity' })
    expect(contextOccupancy({ pressureTokens: 32_000 })).toBeNull()
    expect(contextOccupancy({ contextWindow: 128_000 })).toBeNull()
    expect(contextOccupancy(undefined)).toBeNull()
    expect(contextOccupancy({ pressureTokens: 300_000, contextWindow: 128_000 }))
      .toEqual({ percent: 100, fill: 100, usedTokens: 300_000, limitTokens: 128_000, limitKind: 'capacity' })
  })

  it('uses an active automatic budget as the denominator and keeps raw values above 100', () => {
    expect(contextOccupancy(
      { pressureTokens: 76_800, contextWindow: 1_000_000 },
      { budgetTokens: 128_000, automatic: true },
    )).toEqual({ percent: 60, fill: 60, usedTokens: 76_800, limitTokens: 128_000, limitKind: 'budget' })
    expect(contextOccupancy(
      { pressureTokens: 150_000, contextWindow: 1_000_000 },
      { budgetTokens: 128_000, automatic: true },
    )).toEqual({ percent: 117, fill: 100, usedTokens: 150_000, limitTokens: 128_000, limitKind: 'budget' })
    expect(contextOccupancy(
      { pressureTokens: 150_000, contextWindow: 200_000 },
      { budgetTokens: 300_000, automatic: true },
    )).toEqual({ percent: 75, fill: 75, usedTokens: 150_000, limitTokens: 200_000, limitKind: 'capacity' })
  })

  it('keeps technical capacity as the denominator when automatic compaction is off', () => {
    expect(contextOccupancy(
      { pressureTokens: 150_000, contextWindow: 1_000_000 },
      { budgetTokens: 128_000, automatic: false },
    )).toEqual({ percent: 15, fill: 15, usedTokens: 150_000, limitTokens: 1_000_000, limitKind: 'capacity' })
    expect(contextOccupancy(
      { pressureTokens: 150_000 },
      { budgetTokens: 128_000, automatic: false },
    )).toEqual({ percent: 117, fill: 100, usedTokens: 150_000, limitTokens: 128_000, limitKind: 'budget' })
  })

  it('renders nothing until both pressure and capacity are known', () => {
    expect(meter({}).container.textContent).toBe('')
    expect(meter({ contextPressure: { pressureTokens: 32_000 } }).container.textContent).toBe('')
    expect(meter({ contextPressure: { contextWindow: 128_000 } }).container.textContent).toBe('')
  })

  it('shows the occupancy ring and opens the breakdown panel on click', () => {
    const view = meter({
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    })
    const trigger = view.getByRole('button', { name: '上下文已用 25%' })
    expect(view.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    const panel = view.queryByRole('dialog')!
    // The panel leaves the composer subtree, so its overflow clips cannot crop it.
    expect(view.container.contains(panel)).toBe(false)
    expect(document.body.contains(panel)).toBe(true)
    expect(panel.textContent).toContain('~32K / 128K')
    expect(panel.textContent).toContain('25%')
    expect(panel.textContent).toContain('上下文已用')
    expect(panel.textContent).toContain('系统提示词~120')
    expect(panel.textContent).toContain('工具定义~21.5K')
    expect(panel.textContent).toContain('对话消息~477K')
    // The occupancy bar splits into one colored segment per composition row.
    expect(panel.getElementsByClassName(segmentClass)).toHaveLength(3)
    // Clicking the trigger again toggles the panel shut.
    fireEvent.click(trigger)
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('renders its reading tooltip outside the composer subtree', () => {
    vi.useFakeTimers()
    try {
      const view = meter({ contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 } })
      fireEvent.pointerEnter(view.getByRole('button', { name: '上下文已用 25%' }))
      act(() => { vi.advanceTimersByTime(200) })
      const tooltip = view.getByRole('tooltip')
      expect(view.container.contains(tooltip)).toBe(false)
      expect(document.body.contains(tooltip)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets each locale own the headline word order around the reading', () => {
    const values = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    }
    const zhView = meter(values)
    fireEvent.click(zhView.getByRole('button', { name: '上下文已用 25%' }))
    // The reading follows the label in Chinese and leads it in English; both
    // headers read as one sentence rather than a concatenated fragment.
    expect(zhView.queryByRole('dialog')!.textContent)
      .toMatch(/^上下文已用25%/)
    const enView = meter(values, tEn)
    fireEvent.click(enView.getByRole('button', { name: '25% of context used' }))
    expect(enView.queryByRole('dialog', { name: 'of context used' })!.textContent)
      .toMatch(/^25%of context used/)
  })

  it('draws no bar segment at zero occupancy', () => {
    const view = meter({
      contextPressure: { pressureTokens: 0, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    })
    fireEvent.click(view.getByRole('button', { name: '上下文已用 0%' }))
    const panel = view.queryByRole('dialog')!
    // `.segment` carries a min-width, so a zero-width part would still paint a
    // filled sliver over an empty context.
    expect(panel.getElementsByClassName(segmentClass)).toHaveLength(0)
    expect(panel.textContent).toContain('~0 / 128K')
  })

  it('reads the ring from the projected figure so a compaction shows at once', () => {
    // Same provider sample, a surface a compaction just shrank: the ring must
    // follow the projection rather than the sample it is anchored to.
    const view = meter({
      contextPressure: { pressureTokens: 32_000, projectedTokens: 3_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    })
    const trigger = view.getByRole('button', { name: '上下文已用 2%' })
    fireEvent.click(trigger)
    expect(view.queryByRole('dialog')!.textContent).toContain('~3K / 128K')
  })

  it('omits the composition rows while the contextBreakdown projection is absent', () => {
    const view = meter({ contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 } })
    fireEvent.click(view.getByRole('button', { name: '上下文已用 25%' }))
    const panel = view.queryByRole('dialog')!
    expect(panel.textContent).toContain('~32K / 128K')
    expect(panel.textContent).not.toContain('系统提示词')
    expect(panel.textContent).not.toContain('对话消息')
    // Without composition shares, the bar falls back to one plain segment.
    expect(panel.getElementsByClassName(segmentClass)).toHaveLength(1)
  })

  it('closes when capacity disappears and stays closed when it returns', () => {
    let values: Record<string, unknown> = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    }
    const view = render(
      <ContextMeter
        useProjection={(key: string) => values[key]}
        useResource={resources(values)}
        sessionId={SID}
        t={t}
        Portal={Portal}
      />,
    )
    fireEvent.click(view.getByRole('button', { name: '上下文已用 25%' }))
    expect(view.queryByRole('dialog')).not.toBeNull()

    values = { contextPressure: { pressureTokens: 32_000 }, contextBreakdown: BREAKDOWN }
    view.rerender(
      <ContextMeter
        useProjection={(key: string) => values[key]}
        useResource={resources(values)}
        sessionId={SID}
        t={t}
        Portal={Portal}
      />,
    )
    expect(view.container.textContent).toBe('')

    values = {
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    }
    view.rerender(
      <ContextMeter
        useProjection={(key: string) => values[key]}
        useResource={resources(values)}
        sessionId={SID}
        t={t}
        Portal={Portal}
      />,
    )
    expect(view.getByRole('button', { name: '上下文已用 25%' }).getAttribute('aria-expanded')).toBe('false')
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('shows the live budget ratio, raw >100%, and separate budget, threshold, and capacity rows', () => {
    const view = meter({
      contextPressure: { pressureTokens: 150_000, contextWindow: 1_000_000 },
      contextBudget: { budgetTokens: 128_000, automatic: true },
      contextBreakdown: BREAKDOWN,
    })
    const trigger = view.getByRole('button', { name: '上下文预算已用 117%' })
    fireEvent.click(trigger)
    const panel = view.queryByRole('dialog')!
    expect(panel.textContent).toContain('~150K / 128K')
    expect(panel.textContent).toContain('117%')
    expect(panel.textContent).toContain('上下文预算128K')
    expect(panel.textContent).toContain('压缩阈值自动；可能在预算前触发')
    expect(panel.textContent).toContain('模型容量1M')
  })

  it('shows the configured budget and its raw ratio while capacity stays the headline when automatic compaction is off', () => {
    const view = meter({
      contextPressure: { pressureTokens: 150_000, contextWindow: 1_000_000 },
      contextBudget: { budgetTokens: 128_000, automatic: false },
    })
    fireEvent.click(view.getByRole('button', { name: '上下文已用 15%' }))
    const panel = view.queryByRole('dialog')!
    expect(panel.textContent).toContain('~150K / 1M')
    expect(panel.textContent).toContain('上下文预算128K · 117%')
    expect(panel.textContent).toContain('压缩阈值自动压缩已关闭')
    expect(panel.textContent).toContain('模型容量1M')
  })

  it('ignores a failed budget resource and falls back to technical capacity', () => {
    const view = meter({
      contextPressure: { pressureTokens: 150_000, contextWindow: 1_000_000 },
      contextBudget: { budgetTokens: 128_000, automatic: true },
      contextBudgetStatus: 'failed',
    })
    fireEvent.click(view.getByRole('button', { name: '上下文已用 15%' }))
    const panel = view.queryByRole('dialog')!
    expect(panel.textContent).toContain('~150K / 1M')
    expect(panel.textContent).not.toContain('上下文预算128K')
  })

  it('re-reads the live budget when the Session changes', () => {
    const sessionA = 'session-a' as SessionId
    const sessionB = 'session-b' as SessionId
    const budgets = new Map([
      [contextBudgetAddress(sessionA), { budgetTokens: 128_000, automatic: true }],
      [contextBudgetAddress(sessionB), { budgetTokens: 256_000, automatic: true }],
    ])
    const useResource = ((address: string) => {
      const value = budgets.get(address)
      return value === undefined
        ? { status: 'none', value: undefined, failure: undefined }
        : { status: 'live', value, failure: undefined }
    }) as ContextMeterProps['useResource']
    const pressure = { pressureTokens: 150_000, contextWindow: 1_000_000 }
    const view = render(
      <ContextMeter
        useProjection={projections({ contextPressure: pressure })}
        useResource={useResource}
        sessionId={sessionA}
        t={t}
        Portal={Portal}
      />,
    )
    expect(view.getByRole('button', { name: '上下文预算已用 117%' })).toBeTruthy()
    view.rerender(
      <ContextMeter
        useProjection={projections({ contextPressure: pressure })}
        useResource={useResource}
        sessionId={sessionB}
        t={t}
        Portal={Portal}
      />,
    )
    expect(view.getByRole('button', { name: '上下文预算已用 59%' })).toBeTruthy()
  })

  it('renders a budget ratio when capacity is missing and omits the capacity row', () => {
    const view = meter({
      contextPressure: { pressureTokens: 150_000 },
      contextBudget: { budgetTokens: 128_000, automatic: true },
    })
    fireEvent.click(view.getByRole('button', { name: '上下文预算已用 117%' }))
    const panel = view.queryByRole('dialog')!
    expect(panel.textContent).toContain('~150K / 128K')
    expect(panel.textContent).toContain('上下文预算128K')
    expect(panel.textContent).not.toContain('模型容量')
  })

  it('defines the context budget copy in all eight locales', () => {
    const dictionaries = [zh, en, ja, es, fr, de, ru, pt]
    const keys = [
      'context.budgetAria',
      'context.budgetUsed',
      'context.budget',
      'context.capacity',
      'context.threshold',
      'context.thresholdAutomatic',
      'context.thresholdManual',
      'context.percent',
    ] as const
    for (const dictionary of dictionaries) {
      for (const key of keys) {
        expect(dictionary[key]).toBeTruthy()
      }
    }
  })

  it('closes on outside pointerdown and Escape — but not inside clicks', () => {
    const view = meter({
      contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 },
      contextBreakdown: BREAKDOWN,
    })
    const trigger = view.getByRole('button', { name: '上下文已用 25%' })
    const openPanel = () => {
      fireEvent.click(trigger)
      return view.queryByRole('dialog')!
    }
    // A pointerdown inside the panel keeps it open; outside closes it.
    const again = openPanel()
    fireEvent.pointerDown(again)
    expect(view.queryByRole('dialog')).not.toBeNull()
    fireEvent.pointerDown(document.body)
    expect(view.queryByRole('dialog')).toBeNull()
    // Escape.
    openPanel()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.queryByRole('dialog')).toBeNull()
  })
})
