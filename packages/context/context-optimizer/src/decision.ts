/**
 * Pure message projection applying complete cold-cache optimizer decisions:
 * restores, deterministic rewrites, and omitted messages. Durable events and
 * message identities are preserved.
 * @module @deepseek-ai/dsh-context-optimizer/decision
 */

import { freezeMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent, SessionMessageProjection } from '@deepseek-ai/dsh-session/types'
import type { ContextOptimizeData, OptimizerRestoreEntry, OptimizerRewriteEntry } from './types.ts'
export type { ContextOptimizeData, OptimizerRestoreEntry, OptimizerRewriteEntry } from './types.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSeq(value: unknown): value is SessionSeq {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
}

function isContent(value: unknown): value is ContentBlock[] {
  return Array.isArray(value) && value.every(block => isRecord(block) && typeof block['type'] === 'string')
}

function malformed(message: string): never {
  throw /* plain-error: malformed durable message projection decision. */ new Error(`context/optimize: ${message}`)
}

function validateStrictSeqs(value: unknown, label: string): SessionSeq[] {
  if (!Array.isArray(value)) malformed(`${label} must be an array`)
  const result: SessionSeq[] = []
  let previous = -1
  for (const raw of value) {
    if (!isSeq(raw)) malformed(`${label} must contain non-negative safe integers`)
    if (raw <= previous) malformed(`${label} must be strictly increasing and unique`)
    previous = raw
    result.push(raw)
  }
  return result
}

function validateRestored(value: unknown): OptimizerRestoreEntry[] {
  if (!Array.isArray(value)) malformed('restored must be an array')
  const entries: OptimizerRestoreEntry[] = []
  let previous = -1
  for (const raw of value) {
    if (!isRecord(raw) || !isSeq(raw['seq']) || !isContent(raw['content'])) {
      malformed('restored entries must contain a seq and content blocks')
    }
    if (raw['seq'] <= previous) malformed('restored seqs must be strictly increasing and unique')
    previous = raw['seq']
    entries.push({ seq: raw['seq'], content: raw['content'] })
  }
  return entries
}

function validateRewritten(value: unknown): OptimizerRewriteEntry[] {
  if (!Array.isArray(value)) malformed('rewritten must be an array')
  const entries: OptimizerRewriteEntry[] = []
  let previous = -1
  for (const raw of value) {
    if (!isRecord(raw) || !isSeq(raw['seq']) || !isContent(raw['content'])) {
      malformed('rewritten entries must contain a seq and content blocks')
    }
    if (raw['seq'] <= previous) malformed('rewritten seqs must be strictly increasing and unique')
    previous = raw['seq']
    entries.push({ seq: raw['seq'], content: raw['content'] })
  }
  return entries
}

function validateData(value: unknown): ContextOptimizeData {
  if (!isRecord(value)) malformed('data must be an object')
  if (typeof value['decisionId'] !== 'string' || value['decisionId'].length === 0
    || value['reason'] !== 'cache-cold'
    || typeof value['marker'] !== 'string' || value['marker'].length === 0) {
    malformed('data must carry decisionId, reason cache-cold, and marker')
  }
  const policy = value['policy']
  if (!isRecord(policy) || typeof policy['optimize'] !== 'boolean' || typeof policy['trim'] !== 'boolean') {
    malformed('policy must carry boolean optimize and trim flags')
  }
  const anchor = value['trimAnchorSeq']
  if (anchor !== null && !isSeq(anchor)) malformed('trimAnchorSeq must be a non-negative safe integer or null')
  const droppedSeq = validateStrictSeqs(value['droppedSeq'], 'droppedSeq')
  const rewritten = validateRewritten(value['rewritten'])
  const restored = validateRestored(value['restored'])
  return {
    decisionId: value['decisionId'],
    reason: 'cache-cold',
    marker: value['marker'],
    policy: { optimize: policy['optimize'], trim: policy['trim'] },
    trimAnchorSeq: anchor === null ? null : anchor,
    droppedSeq,
    rewritten,
    restored,
  }
}

function sourceMessage(event: SessionEvent): Message {
  switch (event.type) {
    case 'user/message':
      return event.data
    case 'system/message':
    case 'developer/message':
    case 'assistant/message':
    case 'tool/result':
      return event.data.message
    default:
      malformed(`sequence ${event.seq} is not a message-producing surface event`)
  }
}

function resolveNode(
  seq: SessionSeq,
  candidate: SessionEvent,
  context: Parameters<SessionMessageProjection['project']>[1],
): Message {
  if (!context.nodes.includes(seq)) malformed(`target seq ${seq} is not a current surface node`)
  if (seq >= candidate.seq) malformed(`target seq ${seq} must precede the decision event`)
  const source = context.events[seq - context.baseSeq]
  if (source === undefined) malformed(`target seq ${seq} is outside the replay window`)
  const previous = context.messages.get(seq)
  return previous ?? sourceMessage(source)
}

/**
 * Pure message projection applying a complete `context/optimize` decision.
 */
export const optimizerDecisionProjection: SessionMessageProjection<'context/optimize'> = {
  type: 'context/optimize',
  project(event, context) {
    const data = validateData(event.data)
    const updates = new Map<SessionSeq, Message>()
    const restoredSeqs = new Set(data.restored.map(entry => entry.seq))
    const rewrittenSeqs = new Set(data.rewritten.map(entry => entry.seq))
    const droppedSeqs = new Set(data.droppedSeq)
    for (const seq of restoredSeqs) {
      if (rewrittenSeqs.has(seq) || droppedSeqs.has(seq)) {
        malformed(`seq ${seq} cannot be restored and changed by the same decision`)
      }
    }
    for (const entry of data.restored) {
      const previous = resolveNode(entry.seq, event, context)
      updates.set(entry.seq, freezeMessage({ ...previous, content: entry.content }))
    }
    for (const entry of data.rewritten) {
      const previous = resolveNode(entry.seq, event, context)
      updates.set(entry.seq, freezeMessage({ ...previous, content: entry.content }))
    }
    for (const seq of data.droppedSeq) {
      const previous = resolveNode(seq, event, context)
      updates.set(seq, freezeMessage({ ...previous, content: [] }))
    }
    return updates
  },
}
