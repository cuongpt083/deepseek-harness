import type { ContextBudgetView, ContextPressureProjection } from '@deepseek-ai/dsh-token-meter/client'

/** Context usage rendered by conversation and Chat status surfaces. */
export interface ContextOccupancy {
  /** Display percentage; active budgets keep their raw value above 100. */
  percent: number
  /** Clamped percentage for ring and bar geometry. */
  fill: number
  usedTokens: number
  /** Denominator the reading measures against: the active budget or model capacity. */
  limitTokens: number
  /** Which limit that denominator represents. */
  limitKind: 'budget' | 'capacity'
}

/**
 * Resolve display occupancy from independently updated pressure and budget fields.
 * An active automatic budget below capacity is the denominator and keeps raw
 * values above 100; otherwise known technical capacity is used and clamped. A
 * configured budget gives the reading a denominator when capacity is absent.
 * @param pressure - latest token-meter projection.
 * @param budget - latest live context-budget view, when available.
 * @returns occupancy, or null until a numerator and denominator are known.
 */
export function contextOccupancy(
  pressure: ContextPressureProjection | undefined,
  budget?: ContextBudgetView,
): ContextOccupancy | null {
  const usedTokens = pressure?.projectedTokens ?? pressure?.pressureTokens
  if (usedTokens === undefined) return null
  const capacity = pressure?.contextWindow !== undefined && pressure.contextWindow > 0
    ? pressure.contextWindow
    : undefined
  const budgetTokens = budget?.budgetTokens !== undefined && budget.budgetTokens > 0
    ? budget.budgetTokens
    : undefined
  const activeBudget = budget?.automatic === true ? budgetTokens : undefined
  if (activeBudget !== undefined && (capacity === undefined || activeBudget < capacity)) {
    const percent = Math.max(0, Math.round(usedTokens / activeBudget * 100))
    return {
      percent,
      fill: Math.min(100, percent),
      usedTokens,
      limitTokens: activeBudget,
      limitKind: 'budget',
    }
  }
  if (capacity === undefined && budgetTokens !== undefined) {
    const percent = Math.max(0, Math.round(usedTokens / budgetTokens * 100))
    return {
      percent,
      fill: Math.min(100, percent),
      usedTokens,
      limitTokens: budgetTokens,
      limitKind: 'budget',
    }
  }
  if (capacity === undefined) return null
  const percent = Math.min(100, Math.round(usedTokens / capacity * 100))
  return {
    percent,
    fill: percent,
    usedTokens,
    limitTokens: capacity,
    limitKind: 'capacity',
  }
}
