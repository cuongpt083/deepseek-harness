/**
 * Pure advisor ledger parsing, merging, closure, and model-visible rendering.
 * @module @deepseek-ai/dsh-advisor/ledger
 */

import { createHash } from 'node:crypto'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  AdvisorClosure,
  AdvisorDoneWhen,
  AdvisorLedger,
  AdvisorVerdict,
} from './types.ts'

/** Parsed ledger coming from one reviewer response before merge. */
export interface ParsedLedger {
  verdict?: AdvisorVerdict
  awaiting_user?: boolean
  must_fix?: string[]
  verify?: string[]
  do_not?: string[]
  pitfalls?: string[]
  goal?: string
  done_when?: { text: string; check: string; status?: 'open' | 'met' | 'unknown' }[]
  steps?: string[]
  unverified?: string[]
  closed?: AdvisorClosure[]
  next_checkpoint?: string
}

/** Result of splitting a reviewer response into advice text and its final JSON block. */
export interface ParsedAdvisorResponse {
  /** Advice text with the trailing JSON fence removed. */
  adviceText: string
  /** Explicit verdict from the parsed block, or null when absent or unparsed. */
  verdict: AdvisorVerdict | null
  /** Parsed ledger fields, or undefined when no valid JSON object block exists. */
  ledger?: ParsedLedger
}

/**
 * Empty durable ledger.
 * @returns fresh empty ledger snapshot.
 */
export function emptyLedger(): AdvisorLedger {
  return {
    must_fix: [],
    verify: [],
    do_not: [],
    pitfalls: [],
    closed: [],
  }
}

/**
 * Stable content hash used as finding identity.
 * @param text - finding text.
 * @returns SHA-256 hex identity.
 */
export function findingId(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Validate one verdict token.
 * @param value - candidate verdict value.
 * @returns true for proceed, revise, or stop.
 */
export function isVerdict(value: unknown): value is AdvisorVerdict {
  return value === 'proceed' || value === 'revise' || value === 'stop'
}

function parseStringList(value: unknown, max: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (text.length === 0) continue
    out.push(text)
    if (out.length >= max) break
  }
  return out
}

function parseDoneWhen(value: unknown): { text: string; check: string; status?: 'open' | 'met' | 'unknown' }[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: { text: string; check: string; status?: 'open' | 'met' | 'unknown' }[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      const text = item.trim()
      if (text.length > 0) out.push({ text, check: '' })
      continue
    }
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (typeof record['text'] !== 'string' || record['text'].trim().length === 0) continue
    const check = typeof record['check'] === 'string' ? record['check'].trim() : ''
    const status = record['status']
    out.push({
      text: record['text'].trim(),
      check,
      ...status === 'open' || status === 'met' || status === 'unknown' ? { status } : {},
    })
    if (out.length >= 20) break
  }
  return out
}

function parseClosed(value: unknown): AdvisorClosure[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: AdvisorClosure[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (typeof record['id'] !== 'string' || typeof record['evidence'] !== 'string') continue
    out.push({ id: record['id'], evidence: record['evidence'] })
  }
  return out
}

/**
 * Parse one raw JSON object into tolerant ledger fields.
 * @param value - parsed JSON value.
 * @returns ledger fields, or undefined for a non-object.
 */
export function parseLedgerObject(value: unknown): ParsedLedger | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const parsed: ParsedLedger = {}
  if (isVerdict(record['verdict'])) parsed.verdict = record['verdict']
  if (typeof record['awaiting_user'] === 'boolean') parsed.awaiting_user = record['awaiting_user']
  const mustFix = parseStringList(record['must_fix'], 6)
  if (mustFix !== undefined) parsed.must_fix = mustFix
  const verify = parseStringList(record['verify'], 6)
  if (verify !== undefined) parsed.verify = verify
  const doNot = parseStringList(record['do_not'], 8)
  if (doNot !== undefined) parsed.do_not = doNot
  const pitfalls = parseStringList(record['pitfalls'], 8)
  if (pitfalls !== undefined) parsed.pitfalls = pitfalls
  if (typeof record['goal'] === 'string' && record['goal'].trim().length > 0) parsed.goal = record['goal'].trim()
  const doneWhen = parseDoneWhen(record['done_when'])
  if (doneWhen !== undefined) parsed.done_when = doneWhen
  const steps = parseStringList(record['steps'], 8)
  if (steps !== undefined) parsed.steps = steps
  const unverified = parseStringList(record['unverified'], 12)
  if (unverified !== undefined) parsed.unverified = unverified
  const closed = parseClosed(record['closed'])
  if (closed !== undefined) parsed.closed = closed
  if (typeof record['next_checkpoint'] === 'string') {
    parsed.next_checkpoint = record['next_checkpoint'].trim().slice(0, 160)
  }
  return parsed
}

const JSON_FENCE = /```json[ \t]*\r?\n([\s\S]*?)```/gu

/**
 * Split a reviewer response into advice text and its final ```json block.
 * @param text - complete reviewer response text.
 * @returns advice text, explicit verdict, and tolerated parsed ledger fields.
 */
export function parseAdvisorResponse(text: string): ParsedAdvisorResponse {
  let lastStart = -1
  let lastEnd = -1
  let lastContent = ''
  for (const match of text.matchAll(JSON_FENCE)) {
    lastStart = match.index
    lastEnd = lastStart + match[0].length
    lastContent = match[1] ?? ''
  }
  if (lastStart < 0) {
    return { adviceText: text.trim(), verdict: null }
  }
  const advice = `${text.slice(0, lastStart)}${text.slice(lastEnd)}`.trim()
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(lastContent)
  } catch (error: unknown) {
    void error
    return { adviceText: advice, verdict: null }
  }
  const ledger = parseLedgerObject(parsedJson)
  if (ledger === undefined) {
    return { adviceText: advice, verdict: null }
  }
  return {
    adviceText: advice,
    verdict: ledger.verdict ?? null,
    ledger,
  }
}

function unionCaseInsensitive(current: readonly string[], incoming: readonly string[], limit: number): string[] {
  const all: string[] = []
  for (const item of [...current, ...incoming]) {
    const text = item.trim()
    if (text.length > 0) all.push(text)
  }
  const lastIndex = new Map<string, number>()
  for (const [index, text] of all.entries()) lastIndex.set(text.toLowerCase(), index)
  const merged: string[] = []
  for (const [index, text] of all.entries()) {
    if (lastIndex.get(text.toLowerCase()) !== index) continue
    merged.push(text)
  }
  while (merged.length > limit) merged.shift()
  return merged
}


function mergeDoneWhen(
  current: readonly AdvisorDoneWhen[] | undefined,
  incoming: NonNullable<ParsedLedger['done_when']>,
): AdvisorDoneWhen[] {
  return incoming.map((item) => {
    if (item.status !== undefined) {
      return { text: item.text, check: item.check, status: item.status }
    }
    const previous = current?.find(entry => entry.text === item.text)
    return {
      text: item.text,
      check: item.check,
      status: previous?.status ?? 'open',
    }
  })
}

/**
 * Merge parsed ledger fields into the current durable ledger.
 * @param current - current durable ledger.
 * @param incoming - parsed ledger from one response, or undefined when none parsed.
 * @param options - evidence-policy mode preserves old open findings until closure.
 * @returns merged ledger; the original reference when nothing parsed.
 */
export function mergeLedger(
  current: AdvisorLedger,
  incoming: ParsedLedger | undefined,
  options: { evidencePolicy?: boolean } = {},
): AdvisorLedger {
  if (incoming === undefined) return current
  const evidence = options.evidencePolicy === true
  const incomingMustFix = incoming.must_fix ?? []
  const incomingVerify = incoming.verify ?? []
  const merged: AdvisorLedger = {
    ...current,
    must_fix: evidence
      ? [...new Set([...current.must_fix, ...incomingMustFix])]
      : incomingMustFix,
    verify: evidence
      ? [...new Set([...current.verify, ...incomingVerify])]
      : incomingVerify,
    do_not: incoming.do_not === undefined
      ? [...current.do_not]
      : unionCaseInsensitive(current.do_not, incoming.do_not, 8),
    pitfalls: incoming.pitfalls === undefined
      ? [...current.pitfalls]
      : unionCaseInsensitive(current.pitfalls, incoming.pitfalls, 8),
    closed: incoming.closed ?? [],
    ...incoming.verdict === undefined ? {} : { verdict: incoming.verdict },
  }
  if (incoming.awaiting_user === true) merged.awaiting_user = true
  else delete merged.awaiting_user
  if (incoming.goal !== undefined) merged.goal = incoming.goal
  if (incoming.done_when !== undefined) merged.done_when = mergeDoneWhen(current.done_when, incoming.done_when)
  if (incoming.steps !== undefined) merged.steps = incoming.steps
  if (incoming.unverified !== undefined) merged.unverified = incoming.unverified
  if (incoming.next_checkpoint !== undefined) {
    if (incoming.next_checkpoint.length === 0) delete merged.next_checkpoint
    else merged.next_checkpoint = incoming.next_checkpoint
  }
  return merged
}

/** Result of applying evidence closures to an open ledger. */
export interface ClosureResult {
  ledger: AdvisorLedger
  closedIds: Set<string>
}

/**
 * Apply proposed evidence closures only when the review is approved.
 * @param merged - merged ledger before closure, containing old and new open findings.
 * @param previousOpenIds - finding ids open before the response.
 * @param restatedIds - ids restated by the current response.
 * @param approved - whether the review passed all approval conditions.
 * @returns ledger with approved closures removed and the applied ids.
 */
export function applyEvidenceClosures(
  merged: AdvisorLedger,
  previousOpenIds: ReadonlySet<string>,
  restatedIds: ReadonlySet<string>,
  approved: boolean,
): ClosureResult {
  if (!approved) return { ledger: { ...merged, closed: [] }, closedIds: new Set() }
  const valid = new Set<string>()
  for (const closure of merged.closed) {
    if (closure.id.length === 0 || closure.evidence.trim().length === 0) continue
    if (!previousOpenIds.has(closure.id) || restatedIds.has(closure.id)) continue
    valid.add(closure.id)
  }
  const keep = (item: string): boolean => !valid.has(findingId(item))
  const ledger: AdvisorLedger = {
    ...merged,
    must_fix: merged.must_fix.filter(keep),
    verify: merged.verify.filter(keep),
  }
  return { ledger, closedIds: valid }
}

/**
 * Open findings as id/text pairs in list order.
 * @param ledger - durable ledger.
 * @returns open findings with content-hash ids.
 */
export function openFindings(ledger: AdvisorLedger): { id: string; text: string }[] {
  return [...ledger.must_fix, ...ledger.verify].map(text => ({ id: findingId(text), text }))
}

/**
 * Count open must-fix and verify items.
 * @param ledger - durable ledger.
 * @returns number of open findings.
 */
export function ledgerOpenCount(ledger: AdvisorLedger): number {
  return ledger.must_fix.length + ledger.verify.length
}

/**
 * Whether the completion gate must block for this ledger.
 * @param ledger - durable ledger.
 * @param doneGateDoneWhen - whether unmet done_when criteria also block.
 * @returns true when any required finding or criterion remains open.
 */
export function doneGateBlocks(ledger: AdvisorLedger, doneGateDoneWhen: boolean): boolean {
  if (ledgerOpenCount(ledger) > 0) return true
  if (!doneGateDoneWhen) return false
  return (ledger.done_when ?? []).some(item => item.status !== 'met')
}

/**
 * Render the open ledger block for the reviewer prompt.
 * @param ledger - durable ledger.
 * @returns deterministic prompt section text.
 */
export function renderOpenLedger(ledger: AdvisorLedger): string {
  const lines: string[] = ['Open advisor ledger:']
  const findings = openFindings(ledger)
  if (findings.length === 0) lines.push('- (no open findings)')
  for (const finding of findings) lines.push(`- [${finding.id}] ${finding.text}`)
  if (ledger.do_not.length > 0) {
    lines.push('Do not:')
    for (const item of ledger.do_not) lines.push(`- ${item}`)
  }
  if (ledger.pitfalls.length > 0) {
    lines.push('Pitfalls:')
    for (const item of ledger.pitfalls) lines.push(`- ${item}`)
  }
  if (ledger.goal !== undefined) lines.push(`Goal: ${ledger.goal}`)
  if (ledger.awaiting_user === true) {
    lines.push('Awaiting user: true (the next step needs a user decision; do not request executor work until the user answers)')
  }
  if (ledger.done_when !== undefined && ledger.done_when.length > 0) {
    lines.push('Done when:')
    for (const item of ledger.done_when) {
      lines.push(`- [${item.status}] ${item.text}${item.check.length > 0 ? ` (check: ${item.check})` : ''}`)
    }
  }
  if (ledger.steps !== undefined && ledger.steps.length > 0) {
    lines.push('Steps:')
    for (const item of ledger.steps) lines.push(`- ${item}`)
  }
  if (ledger.unverified !== undefined && ledger.unverified.length > 0) {
    lines.push('Unverified:')
    for (const item of ledger.unverified) lines.push(`- ${item}`)
  }
  if (ledger.next_checkpoint !== undefined && ledger.next_checkpoint.length > 0) {
    lines.push(`Next checkpoint: ${ledger.next_checkpoint}`)
  }
  return lines.join('\n')
}

/**
 * Render the completion-gate message listing every open item.
 * @param ledger - durable ledger.
 * @param doneGateDoneWhen - whether unmet done_when criteria also block.
 * @param evidencePolicy - whether the evidence policy is active.
 * @returns model-visible gate message.
 */
export function renderDoneGateMessage(
  ledger: AdvisorLedger,
  doneGateDoneWhen: boolean,
  evidencePolicy: boolean,
): string {
  const findings = openFindings(ledger)
  const lines = ['ADVISOR GATE (done): open advisor ledger findings remain.']
  for (const finding of findings) lines.push(`- [${finding.id}] ${finding.text}`)
  if (doneGateDoneWhen) {
    for (const item of ledger.done_when ?? []) {
      if (item.status !== 'met') lines.push(`- [${item.status}] ${item.text}`)
    }
  }
  if (evidencePolicy) {
    lines.push('Evidence you submit moves an item to repaired but not yet reviewed; only the advisor can close findings and an approved review is required before this gate clears. If an item requires a user decision, state the blocker once and end your turn.')
  } else {
    lines.push('Address each finding with evidence. If an item requires a user decision, state the blocker once and end your turn. Only the advisor can close ledger items.')
  }
  return lines.join('\n')
}

/**
 * Serialize parsed ledger to lossless JSON for the consult-result event.
 * @param ledger - merged ledger snapshot.
 * @returns JSON-compatible object.
 */
export function ledgerToJson(ledger: AdvisorLedger): JsonValue {
  const out: Record<string, JsonValue> = {
    must_fix: [...ledger.must_fix],
    verify: [...ledger.verify],
    do_not: [...ledger.do_not],
    pitfalls: [...ledger.pitfalls],
    closed: ledger.closed.map(item => ({ id: item.id, evidence: item.evidence })),
  }
  if (ledger.verdict !== undefined) out['verdict'] = ledger.verdict
  if (ledger.awaiting_user === true) out['awaiting_user'] = true
  if (ledger.goal !== undefined) out['goal'] = ledger.goal
  if (ledger.done_when !== undefined) {
    out['done_when'] = ledger.done_when.map(item => ({ text: item.text, check: item.check, status: item.status }))
  }
  if (ledger.steps !== undefined) out['steps'] = [...ledger.steps]
  if (ledger.unverified !== undefined) out['unverified'] = [...ledger.unverified]
  if (ledger.next_checkpoint !== undefined) out['next_checkpoint'] = ledger.next_checkpoint
  if (ledger.updatedAt !== undefined) out['updatedAt'] = ledger.updatedAt
  return out
}
