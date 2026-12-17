/**
 * Browser-safe message projection appending durable advisor tool notes to
 * earlier tool results without changing their identity or source events.
 *
 * @module @deepseek-ai/dsh-advisor/tool-note
 */

import type { Message } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session/types'
export type { AdvisorToolNoteData } from './types.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Pure message projection appending each advisor tool note once to its earlier
 * tool/result message, preserving message identity and byte stability.
 */
export const advisorToolNoteProjection: SessionMessageProjection<'advisor/tool-note'> = {
  type: 'advisor/tool-note',
  project(event, context) {
    const data: unknown = event.data
    if (!isRecord(data)
      || typeof data['noteId'] !== 'string' || data['noteId'].length === 0
      || typeof data['targetSeq'] !== 'number' || !Number.isSafeInteger(data['targetSeq']) || data['targetSeq'] < 0
      || typeof data['text'] !== 'string'
      || (data['kind'] !== 'stuck' && data['kind'] !== 'checkpoint' && data['kind'] !== 'mid-run')) {
      throw /* plain-error: malformed durable message projection decision. */ new Error('advisor/tool-note: data must carry noteId, targetSeq, kind, and text')
    }
    const targetSeq = SessionSeq(data['targetSeq'])
    if (!context.nodes.includes(targetSeq)) {
      throw /* plain-error: durable message projection target invariant. */ new Error(`advisor/tool-note: target seq ${targetSeq} is not a current surface node`)
    }
    if (targetSeq >= event.seq) {
      throw /* plain-error: durable message projection ordering invariant. */ new Error(`advisor/tool-note: target seq ${targetSeq} must precede the note event`)
    }
    const source = context.events[targetSeq - context.baseSeq]
    if (source?.type !== 'tool/result') {
      throw /* plain-error: durable message projection target type invariant. */ new Error(`advisor/tool-note: target seq ${targetSeq} must be a tool/result event`)
    }
    const previous: Message = context.messages.get(targetSeq) ?? source.data.message
    const projected: Message = {
      ...previous,
      content: [...previous.content, { type: 'text', text: data['text'] }],
    }
    return new Map([[targetSeq, projected]])
  },
}
