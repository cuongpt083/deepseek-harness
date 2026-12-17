/**
 * Pure system-prompt drift detection and bounded warm-cache freeze using
 * prompt-section identities from `ctx.systemPrompt` assemblies.
 * @module @deepseek-ai/dsh-context-optimizer/freeze
 */

import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import type { AssembledSection, PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'

/** One committed effective prompt section recovered from `system/message` events. */
export interface CommittedPromptSection {
  /** Stable section name. */
  readonly name: string
  /** Prompt section order. */
  readonly order: number
  /** Committed rendered section text. */
  readonly text: string
}

/** Effective system-prompt state folded from durable system-message events. */
export interface CommittedSystemState {
  /** Effective active sections keyed by name identity. */
  readonly sections: readonly CommittedPromptSection[]
  /** Whether a complete prompt section is active. */
  readonly complete: boolean
  /** Whether compaction left a rebuilt system prompt pending. */
  readonly needsRebuild: boolean
}

/** Runtime freeze state owned per Session by the optimizer service. */
export interface SystemFreezeState {
  /** First non-system surface sequence seen on the previous evaluation. */
  readonly historyHead: SessionSeq | null | undefined
  /** Time the prompt was frozen or last adopted, in milliseconds. */
  readonly frozenSince: number | undefined
  /** Time soft drift began deferring, in milliseconds. */
  readonly deferSince: number | undefined
}

/** Freeze decision action for one assembly. */
export type SystemFreezeAction = 'none' | 'adopt' | 'hold'

/** Inputs to one pure system-prompt freeze evaluation. */
export interface SystemFreezeInput {
  /** Current final prompt presentation after other assembly listeners. */
  readonly presentation: PromptPresentation
  /** Committed effective sections recovered from the Session log. */
  readonly committed: CommittedSystemState
  /** Current time in milliseconds. */
  readonly now: number
  /** Whether the prompt cache is cold. */
  readonly cold: boolean
  /** Freeze enablement and maximum hold duration. */
  readonly config: {
    readonly freeze_system_prompt: boolean
    readonly freeze_max_hold_minutes: number
  }
  /** Previous runtime freeze state. */
  readonly state: SystemFreezeState
  /** Current first non-system surface sequence, or null when history has no messages. */
  readonly historyHead: SessionSeq | null
}

/** Result of one pure system-prompt freeze evaluation. */
export interface SystemFreezeResult {
  /** Whether the presentation was held, adopted, or unchanged. */
  readonly action: SystemFreezeAction
  /** Presentation to return to `systemPrompt.assemble`. */
  readonly presentation: PromptPresentation
  /** Updated runtime freeze state. */
  readonly state: SystemFreezeState
}

/** Initial runtime freeze state for a Session. */
export const EMPTY_SYSTEM_FREEZE_STATE: SystemFreezeState = {
  historyHead: undefined,
  frozenSince: undefined,
  deferSince: undefined,
}

function textAt(message: { readonly content: readonly { readonly type: string; readonly text?: string }[] }, index: number): string {
  const block = message.content[index]
  return block?.type === 'text' ? block.text ?? '' : ''
}

/**
 * Fold effective committed system-prompt sections from the Session log.
 * @param events - complete Session event log in sequence order.
 * @returns committed active sections, complete flag, and rebuild requirement.
 */
export function committedSystemState(events: readonly SessionEvent[]): CommittedSystemState {
  let sections = new Map<string, CommittedPromptSection>()
  let complete = false
  let needsRebuild = false
  for (const event of events) {
    const type: string = event.type
    if (type === 'compaction/summary') {
      needsRebuild = true
      continue
    }
    if (event.type !== 'system/message') continue
    const message = event.data.message
    const source = message.source
    if (source.sections === undefined) {
      sections = new Map()
      complete = false
      needsRebuild = true
      continue
    }
    if (source.reset !== true && source.sections.length === 0) continue
    const next = source.reset === true ? new Map<string, CommittedPromptSection>() : new Map(sections)
    for (const section of source.sections) {
      if (section.state === 'retired') {
        next.delete(section.name)
        continue
      }
      next.set(section.name, {
        name: section.name,
        order: section.order,
        text: textAt(message, section.contentIndex),
      })
    }
    sections = next
    complete = source.complete === true
    needsRebuild = source.reset === true ? false : needsRebuild
  }
  return { sections: [...sections.values()], complete, needsRebuild }
}

function compareSections(left: { name: string; order: number }, right: { name: string; order: number }): number {
  if (left.order !== right.order) return left.order - right.order
  if (left.name === right.name) return 0
  return left.name < right.name ? -1 : 1
}

function committedPresentation(committed: CommittedSystemState): PromptPresentation {
  const sections: AssembledSection[] = [...committed.sections]
    .sort(compareSections)
    .map(section => ({
      name: section.name,
      order: section.order,
      text: section.text,
      interpolate: false,
      ...committed.complete ? { complete: true } : {},
    }))
  return { sections, contexts: [], variables: {} }
}

function renderPresentation(presentation: PromptPresentation): string {
  return renderPrompt({ ...presentation, tools: [], systemUpdates: () => [] })
}

function sectionIdentity(presentation: PromptPresentation): string {
  const sections = presentation.sections
    .map(section => ({
      name: section.name,
      order: section.order,
      complete: section.complete === true,
      retire: section.retire === true,
    }))
    .sort((left, right): number => {
      if (left.order !== right.order) return left.order - right.order
      if (left.name === right.name) return 0
      return left.name < right.name ? -1 : 1
    })
  return JSON.stringify({ sections })
}

/**
 * Evaluate drift against committed prompt sections and hold it while warm.
 * @param input - assembly presentation, committed state, timing, and runtime state.
 * @returns action, presentation to keep, and updated runtime state.
 */
export function evaluateSystemPromptFreeze(input: SystemFreezeInput): SystemFreezeResult {
  const { presentation, committed, now, cold, config, state, historyHead } = input
  const historyRewritten = state.historyHead !== undefined
    && state.historyHead !== null
    && historyHead !== null
    && state.historyHead !== historyHead
  const frozenSince = state.frozenSince ?? now
  const nextStateBase: SystemFreezeState = {
    historyHead,
    frozenSince,
    deferSince: state.deferSince,
  }
  const committedSections = committed.sections
  const committedView = committedPresentation(committed)
  const currentPrompt = renderPresentation(presentation)
  const committedPrompt = renderPresentation(committedView)
  const identityChanged = sectionIdentity(presentation) !== sectionIdentity(committedView)
  const contentChanged = currentPrompt !== committedPrompt
  if (!identityChanged && !contentChanged) {
    return {
      action: 'none',
      presentation,
      state: { ...nextStateBase, deferSince: undefined },
    }
  }
  if (!config.freeze_system_prompt) {
    return {
      action: 'adopt',
      presentation,
      state: { ...nextStateBase, frozenSince: now, deferSince: undefined },
    }
  }
  const maxHoldMs = config.freeze_max_hold_minutes * 60_000
  const adopt = (): SystemFreezeResult => ({
    action: 'adopt',
    presentation,
    state: { historyHead, frozenSince: now, deferSince: undefined },
  })
  if (cold || historyRewritten || committed.needsRebuild) return adopt()
  if (presentation.sections.some(section => section.complete === true)) return adopt()
  if (!identityChanged) {
    const deferSince = state.deferSince ?? now
    if (now - deferSince > maxHoldMs) return adopt()
    return {
      action: 'hold',
      presentation: { ...presentation, sections: committedView.sections },
      state: { historyHead, frozenSince: nextStateBase.frozenSince, deferSince },
    }
  }
  if (now - frozenSince > maxHoldMs || (committedSections.length === 0 && !committed.complete)) {
    return adopt()
  }
  return {
    action: 'hold',
    presentation: { ...presentation, sections: committedView.sections },
    state: { historyHead, frozenSince: nextStateBase.frozenSince, deferSince: undefined },
  }
}
