/**
 * Host-only `advisor` projection folding `advisor/*` Session events, plus the
 * pure message projection appending byte-stable tool notes to earlier results.
 * @module @deepseek-ai/dsh-advisor/projection
 */

import { z as zod } from 'zod'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { SessionSeq as brandSeq } from '@deepseek-ai/dsh-session'
import { createHash } from 'node:crypto'
import { emptyLedger } from './ledger.ts'
import { isWorkingStep, writePathOfTool } from './policy.ts'
import type {
  AdvisorMode,
  AdvisorNudgeData,
  AdvisorProjectionState,
  AdvisorToolNote,
} from './types.ts'

/**
 * Finding scope digest helper shared with the service.
 * @param parts - goal, root, focus, and evidence components.
 * @returns SHA-256 hex scope digest.
 */
export function scopeDigestOf(parts: {
  goal?: string
  root?: string
  focus?: string
  evidence?: string
}): string {
  return createHash('sha256')
    .update(JSON.stringify([parts.goal ?? '', parts.root ?? '', parts.focus ?? '', parts.evidence ?? '']))
    .digest('hex')
}

/**
 * Initial projection state for a Session with no advisor events.
 * @returns the empty host projection state.
 */
export function emptyAdvisorState(): AdvisorProjectionState {
  return {
    preset: '',
    mode: 'coding',
    epoch: 0,
    used: 0,
    turnUsed: 0,
    declinedEarly: false,
    userRequested: false,
    workSteps: 0,
    cumulativeSteps: 0,
    consultedInRun: false,
    writtenFiles: [],
    ledger: emptyLedger(),
    checkpointFired: {},
    notes: [],
    stuckIds: [],
    history: [],
    lastConsult: null,
    review: null,
    gate: null,
    pendingGate: null,
    approvals: [],
    concluded: [],
    lastNudge: null,
    pendingPrompts: {},
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isProjectionState(value: unknown): value is AdvisorProjectionState {
  if (!isRecord(value)) return false
  return typeof value['preset'] === 'string'
    && (value['mode'] === 'coding' || value['mode'] === 'brainstorm')
    && typeof value['epoch'] === 'number'
    && typeof value['used'] === 'number'
    && isRecord(value['ledger'])
    && Array.isArray(value['notes'])
    && Array.isArray(value['history'])
    && Array.isArray(value['approvals'])
    && Array.isArray(value['concluded'])
    && isRecord(value['pendingPrompts'])
}

const stateSchema = zod.custom<AdvisorProjectionState>(isProjectionState)

function mutable(state: AdvisorProjectionState): AdvisorProjectionState {
  return structuredClone(state)
}

function parseToolCallArguments(raw: unknown): unknown {
  if (typeof raw !== 'string') return undefined
  try {
    return JSON.parse(raw)
  } catch (error: unknown) {
    void error
    return undefined
  }
}


/**
 * Apply one Session event to the advisor projection state.
 * @param state - state covering all prior events.
 * @param event - next committed event.
 * @returns next state, or the same reference when the event is unrelated.
 */
export function applyAdvisorProjection(
  state: AdvisorProjectionState,
  event: SessionEvent,
): AdvisorProjectionState {
  switch (event.type) {
    case 'tool/call': {
      const data = event.data
      if (data.name === 'advisor') {
        const next = mutable(state)
        next.workSteps = 0
        next.writtenFiles = []
        return next
      }
      const isWork = isWorkingStep(data.name)
      const args = parseToolCallArguments(data.arguments)
      const path = writePathOfTool(data.name, args)
      if (!isWork && path === undefined) return state
      const next = mutable(state)
      if (isWork) {
        next.workSteps += 1
        next.cumulativeSteps += 1
      }
      if (path !== undefined && !next.writtenFiles.includes(path)) {
        next.writtenFiles.push(path)
        if (next.writtenFiles.length > 100) next.writtenFiles.shift()
      }
      return next
    }
    case 'user/message': {
      if (event.data.source.kind !== 'user') return state
      const next = mutable(state)
      next.consultedInRun = false
      next.turnUsed = 0
      if (next.ledger.awaiting_user === true) {
        const ledger = { ...next.ledger }
        delete ledger.awaiting_user
        next.ledger = ledger
      }
      return next
    }
    case 'advisor/session': {
      const data = event.data
      const next = mutable(state)
      next.preset = data.preset
      next.mode = data.mode
      next.epoch = data.epoch
      if (data.reasoningEffort === undefined) delete next.reasoningEffort
      else next.reasoningEffort = data.reasoningEffort
      return next
    }
    case 'advisor/mode': {
      const next = mutable(state)
      next.mode = event.data.mode
      next.epoch = event.data.epoch
      return next
    }
    case 'advisor/reset': {
      const next = emptyAdvisorState()
      next.preset = state.preset
      next.mode = state.mode
      next.epoch = state.epoch
      if (state.reasoningEffort !== undefined) next.reasoningEffort = state.reasoningEffort
      next.used = state.used
      next.ledger = structuredClone(state.ledger)
      next.approvals = structuredClone(state.approvals)
      return next
    }
    case 'advisor/consult-prompt': {
      const data = event.data
      const next = mutable(state)
      next.pendingPrompts[data.consultId] = {
        consultId: data.consultId,
        scopeDigest: data.scopeDigest,
        ...data.focus === undefined ? {} : { focus: data.focus },
        files: [...data.files],
        provider: data.provider,
        model: data.model,
        prompt: data.prompt,
        ...data.evidenceText === undefined ? {} : { evidenceText: data.evidenceText },
        transcriptCount: data.transcriptCount,
      }
      const promptEntries = Object.entries(next.pendingPrompts)
      if (promptEntries.length > 8) {
        next.pendingPrompts = Object.fromEntries(promptEntries.slice(promptEntries.length - 8))
      }
      return next
    }
    case 'advisor/consult-result': {
      const data = event.data
      const next = mutable(state)
      const prompt = next.pendingPrompts[data.consultId]
      next.pendingPrompts = Object.fromEntries(
        Object.entries(next.pendingPrompts).filter(([key]) => key !== data.consultId),
      )
      if (!data.ok) return next
      next.used += 1
      next.turnUsed += 1
      next.consultedInRun = true
      next.declinedEarly = false
      next.pendingGate = null
      const model = prompt?.model ?? ''
      const focus = (prompt?.focus ?? '').slice(0, 200)
      const response = (data.response ?? '').slice(0, 6000)
      const time = event.time > 0 ? new Date(event.time).toISOString() : new Date(0).toISOString()
      next.history.push({ focus, response, model, time })
      while (next.history.length > 6) next.history.shift()
      next.lastConsult = { model, focus, time, result: response }
      return next
    }
    case 'advisor/consult-declined': {
      if (event.data.code !== 'insufficient_context') return state
      const next = mutable(state)
      next.declinedEarly = true
      return next
    }
    case 'advisor/ledger': {
      const next = mutable(state)
      next.ledger = structuredClone(event.data.ledger)
      next.checkpointFired = {}
      return next
    }
    case 'advisor/review': {
      const data = event.data
      const next = mutable(state)
      next.review = {
        reviewId: data.reviewId,
        scopeDigest: data.scopeDigest,
        verdict: data.verdict,
        approved: data.approved,
        reasons: [...data.reasons],
        manifestBefore: structuredClone(data.manifestBefore),
        manifestAfter: structuredClone(data.manifestAfter),
        bootId: data.bootId,
        policy: data.policy,
        epoch: data.epoch,
        ...data.goalDigest === undefined ? {} : { goalDigest: data.goalDigest },
        coverage: structuredClone(data.coverage),
        openFindings: [],
      }
      if (data.approved) next.pendingGate = null
      return next
    }
    case 'advisor/user-approval': {
      const data = event.data
      const next = mutable(state)
      const existingIndex = next.approvals.findIndex(item => item.approvalId === data.approvalId)
      const record = {
        approvalId: data.approvalId,
        manifest: structuredClone(data.manifest),
        actionClass: data.actionClass,
        targetKey: data.targetKey,
        bootId: data.bootId,
        grant: data.grant,
      }
      if (existingIndex >= 0) next.approvals[existingIndex] = record
      else next.approvals.push(record)
      if (next.approvals.length > 40) next.approvals.shift()
      return next
    }
    case 'advisor/user-approval-consumed': {
      const data = event.data
      const index = state.approvals.findIndex(item => item.approvalId === data.approvalId)
      if (index < 0) return state
      const existing = state.approvals[index] as NonNullable<typeof state.approvals[number]>
      if (existing.consumedBy !== undefined) return state
      const next = mutable(state)
      next.approvals[index] = { ...existing, consumedBy: data.callKey }
      return next
    }
    case 'advisor/tool-note': {
      const data = event.data
      if (state.notes.some(note => note.noteId === data.noteId)) return state
      const next = mutable(state)
      const note: AdvisorToolNote = {
        noteId: data.noteId,
        targetSeq: brandSeq(data.targetSeq),
        kind: data.kind,
        text: data.text,
      }
      next.notes.push(note)
      while (next.notes.length > 60) next.notes.shift()
      return next
    }
    case 'advisor/nudge': {
      const next = mutable(state)
      next.lastNudge = { ...event.data }
      return next
    }
    case 'advisor/gate': {
      const next = mutable(state)
      next.gate = {
        kind: event.data.kind,
        decision: event.data.decision,
        message: event.data.message,
        ...event.data.findings === undefined ? {} : { findings: [...event.data.findings] },
        ...event.data.reason === undefined ? {} : { reason: event.data.reason },
      }
      next.pendingGate = event.data.kind
      return next
    }
    case 'advisor/stuck': {
      const data = event.data
      if (state.stuckIds.includes(data.callSeq)) return state
      const next = mutable(state)
      next.stuckIds.push(data.callSeq)
      while (next.stuckIds.length > 50) next.stuckIds.shift()
      return next
    }
    case 'advisor/checkpoint': {
      const next = mutable(state)
      next.checkpointFired[event.data.checkpointId] = event.data.fired
      return next
    }
    case 'advisor/scope-concluded': {
      const digest = event.data.scopeDigest
      if (state.concluded.includes(digest)) return state
      const next = mutable(state)
      next.concluded.push(digest)
      while (next.concluded.length > 20) next.concluded.shift()
      return next
    }
    default:
      return state
  }
}

/** Host-only projection definition folded by `ctx.sessionProjections`. */
export const advisorProjection: ProjectionDefinition<'advisor', AdvisorProjectionState> = {
  key: 'advisor',
  stateVersion: 2,
  stateSchema,
  init: () => emptyAdvisorState(),
  apply: applyAdvisorProjection,
}

/**
 * Construct a nudge marker stable across retries.
 * @param kind - nudge category.
 * @param used - successful consult count.
 * @param workSteps - current working-step count.
 * @returns stable marker string.
 */
export function nudgeMarker(kind: AdvisorNudgeData['kind'], used: number, workSteps: number): string {
  return `${kind}:${used}:${workSteps}`
}

/**
 * Validate one advisor mode value.
 * @param value - candidate value.
 * @returns true for coding or brainstorm.
 */
export function isAdvisorMode(value: unknown): value is AdvisorMode {
  return value === 'coding' || value === 'brainstorm'
}
