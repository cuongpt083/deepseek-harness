/**
 * Pure message projection applying durable cold-cache call/result pair drops
 * without mutating earlier durable events or message identities.
 * @module @deepseek-ai/dsh-context-wasted/wasted-drop
 */

import type { Message } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session/types'
export type { ContextWastedDropData } from './types.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

/**
 * Pure message projection dropping marked tool-call blocks from assistant
 * messages and emptying their paired tool-result messages.
 */
export const wastedDropProjection: SessionMessageProjection<'context/wasted-drop'> = {
  type: 'context/wasted-drop',
  project(event, context) {
    const data: unknown = event.data
    if (!isRecord(data)) {
      throw /* plain-error: malformed durable message projection decision. */ new Error('context/wasted-drop: data must carry decisionId, droppedSeq, reason cache-cold, and marker')
    }
    const droppedSeq = data['droppedSeq']
    if (typeof data['decisionId'] !== 'string' || data['decisionId'].length === 0
      || data['reason'] !== 'cache-cold'
      || typeof data['marker'] !== 'string' || data['marker'].length === 0
      || !isUnknownArray(droppedSeq) || droppedSeq.length === 0) {
      throw /* plain-error: malformed durable message projection decision. */ new Error('context/wasted-drop: data must carry decisionId, droppedSeq, reason cache-cold, and marker')
    }
    const currentNodes = new Set(context.nodes)
    const resultTargets: SessionSeq[] = []
    const assistantTargets: SessionSeq[] = []
    let previousSeq = -1
    for (const raw of droppedSeq) {
      if (!isIndex(raw)) {
        throw /* plain-error: durable message projection index invariant. */ new Error('context/wasted-drop: droppedSeq must contain non-negative safe integers')
      }
      const seq = SessionSeq(raw)
      if (seq <= previousSeq) {
        throw /* plain-error: durable message projection ordering invariant. */ new Error('context/wasted-drop: droppedSeq must be strictly increasing and unique')
      }
      previousSeq = seq
      if (seq >= event.seq) {
        throw /* plain-error: durable message projection ordering invariant. */ new Error(`context/wasted-drop: dropped seq ${seq} must precede the decision event`)
      }
      if (!currentNodes.has(seq)) {
        throw /* plain-error: durable message projection target invariant. */ new Error(`context/wasted-drop: dropped seq ${seq} is not a current surface node`)
      }
      const index = seq - context.baseSeq
      const source = index >= 0 && index < context.events.length ? context.events[index] : undefined
      if (source === undefined) {
        throw /* plain-error: durable message projection window invariant. */ new Error(`context/wasted-drop: dropped seq ${seq} is outside the replay window`)
      }
      if (source.type === 'tool/result') resultTargets.push(seq)
      else if (source.type === 'assistant/message') assistantTargets.push(seq)
      else {
        throw /* plain-error: durable message projection target-type invariant. */ new Error(`context/wasted-drop: dropped seq ${seq} must be assistant/message or tool/result`)
      }
    }
    const droppedCallIds = new Set<string>()
    const updates = new Map<SessionSeq, Message>()
    for (const seq of resultTargets) {
      const source = context.events[seq - context.baseSeq]
      if (source?.type !== 'tool/result') continue
      droppedCallIds.add(source.data.message.toolCallId)
      const previous = context.messages.get(seq) ?? source.data.message
      updates.set(seq, { ...previous, content: [] })
    }
    for (const seq of assistantTargets) {
      const source = context.events[seq - context.baseSeq]
      if (source?.type !== 'assistant/message') continue
      const previous = context.messages.get(seq) ?? source.data.message
      const content = previous.content.filter(block => !(block.type === 'tool-call' && droppedCallIds.has(block.id)))
      if (content.length === previous.content.length) {
        throw /* plain-error: durable message projection pairing invariant. */ new Error(`context/wasted-drop: assistant seq ${seq} has no dropped tool-call block`)
      }
      updates.set(seq, { ...previous, content })
    }
    return updates
  },
}
