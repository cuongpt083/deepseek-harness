import { describe, expect, it } from 'vitest'
import {
  ADVISOR_NUDGE_MARKER,
  classifyCommand,
  decideDiscussion,
  decideNudge,
  admit,
  classifyAction,
  evaluateReview,
  failureSignature,
  matchWriteGlob,
  parseCheckpoint,
  READ_ONLY_TOOLS,
  recordStuckCounter,
  refusalPayload,
  renderNudgeText,
  resolvePolicy,
  REVIEW_REJECTION_REASONS,
  effectiveMaxUses,
  isWorkingStep,
} from '../src/policy.ts'
import { resolveAdvisorConfig } from '../src/config.ts'
import {
  applyEvidenceClosures,
  doneGateBlocks,
  emptyLedger,
  findingId,
  ledgerToJson,
  mergeLedger,
  parseAdvisorResponse,
  renderDoneGateMessage,
  renderOpenLedger,
} from '../src/ledger.ts'

describe('advisor config and D17/D18', () => {
  it('keeps first_consult_gap=2 and reconsult_gap=12 by default and rejects incompatible pairs', () => {
    const config = resolveAdvisorConfig({})
    expect(config.first_consult_gap).toBe(2)
    expect(config.reconsult_gap).toBe(12)
    expect(config.review_policy).toBe('legacy')
    expect(config.max_uses).toBe(0)
    expect(config.max_per_turn).toBe(2)
    expect(config.done_gate_max_blocks_per_turn).toBe(3)
    expect(() => resolveAdvisorConfig({ review_policy: 'evidence', ledger: false })).toThrow(/review_policy.*ledger/)
    expect(() => resolveAdvisorConfig({ done_gate_done_when: true, output_template: false }))
      .toThrow(/done_gate_done_when.*output_template/)
    expect(() => resolveAdvisorConfig({ preset: 'missing', models: {} })).toThrow(/preset.*models/)
    expect(() => resolveAdvisorConfig({ executor_profiles: { '*': { unknown: 1 } as never } }))
      .toThrow(/unknown/)
    expect(() => resolveAdvisorConfig({ max_per_turn: 0 })).toThrow(/max_per_turn/)
    expect(() => resolveAdvisorConfig({ done_gate_max_blocks_per_turn: 0 }))
      .toThrow(/done_gate_max_blocks_per_turn/)
    expect(() => resolveAdvisorConfig({ done_gate_max_blocks_per_turn: 21 }))
      .toThrow(/done_gate_max_blocks_per_turn/)
    expect(() => resolveAdvisorConfig({ first_consult_gap: 0 })).toThrow(/first_consult_gap/)
    expect(() => resolveAdvisorConfig({ reconsult_gap: 2 })).toThrow(/reconsult_gap/)
  })

  it('applies model profile override with first matching glob', () => {
    const config = resolveAdvisorConfig({
      executor_profiles: {
        'deepseek-*': { first_consult_gap: 5, max_per_turn: 3 },
        '*': { first_consult_gap: 9 },
      },
    })
    const policy = resolvePolicy(config, 'deepseek-v4')
    expect(policy.first_consult_gap).toBe(5)
    expect(policy.max_per_turn).toBe(3)
    expect(resolvePolicy(config, 'other').first_consult_gap).toBe(9)
    expect(resolvePolicy(resolveAdvisorConfig({}), undefined).first_consult_gap).toBe(2)
  })
})

describe('AC-10 pacing and working steps', () => {
  it('classifies working steps and resets at advisor calls', () => {
    expect(isWorkingStep('write_file')).toBe(true)
    expect(isWorkingStep('read')).toBe(false)
    expect(isWorkingStep('web_search')).toBe(false)
    expect(isWorkingStep('advisor')).toBe(false)
    expect(isWorkingStep('ask_user_question')).toBe(false)
    expect(isWorkingStep('message')).toBe(false)
    expect(READ_ONLY_TOOLS.has('session_list')).toBe(true)
  })

  it('implements the nudge table', () => {
    const policy = resolvePolicy(resolveAdvisorConfig({}), undefined)
    expect(decideNudge({ policy, consultedInRun: false, workSteps: 0, codingResultDone: true })).toBe('coding_result')
    expect(decideNudge({ policy, consultedInRun: false, workSteps: 1 })).toBeNull()
    expect(decideNudge({ policy, consultedInRun: false, workSteps: 2 })).toBe('first')
    expect(decideNudge({ policy, consultedInRun: true, workSteps: 11 })).toBeNull()
    expect(decideNudge({ policy, consultedInRun: true, workSteps: 12 })).toBe('reconsult')
    expect(renderNudgeText('first', { workSteps: 2 }).startsWith(ADVISOR_NUDGE_MARKER)).toBe(true)
  })

  it('implements the discussion gate table', () => {
    const policy = resolvePolicy(resolveAdvisorConfig({}), undefined)
    expect(decideDiscussion({ policy, mode: 'coding', consultedInRun: false, workSteps: 0, draftChars: 900 })).toBeNull()
    expect(decideDiscussion({ policy, mode: 'brainstorm', consultedInRun: false, workSteps: 0, draftChars: 900 })).toBe('discussion')
    expect(decideDiscussion({ policy, mode: 'brainstorm', consultedInRun: false, workSteps: 0, draftChars: 799 })).toBeNull()
    expect(decideDiscussion({ policy, mode: 'brainstorm', consultedInRun: true, workSteps: 0, draftChars: 900 })).toBeNull()
  })
})

describe('AC-11 and AC-29 admission', () => {
  const config = resolveAdvisorConfig({})
  const policy = resolvePolicy(config, undefined)
  const baseState = {
    used: 0,
    turnUsed: 0,
    workSteps: 0,
    cumulativeSteps: 0,
    consultedInRun: false,
    pendingGate: null,
    concluded: [],
  }

  it('legacy max_uses=0 removes turn_limit even with small max_per_turn', () => {
    const tight = resolvePolicy(resolveAdvisorConfig({ max_uses: 0, max_per_turn: 1 }), undefined)
    expect(admit({ policy: tight, state: { ...baseState, turnUsed: 5 } })).toEqual({ allowed: true })
    expect(admit({ policy, state: { ...baseState, used: 10 } })).toEqual({ allowed: true })
  })

  it('legacy max_uses>0 applies total ceiling, turn_limit, and turn refill', () => {
    const limited = resolvePolicy(resolveAdvisorConfig({ max_uses: 2, max_per_turn: 1, turn_refill_steps: 3 }), undefined)
    expect(admit({ policy: limited, state: { ...baseState, used: 2 } })).toEqual({ allowed: false, code: 'max_uses_exceeded' })
    expect(admit({ policy: limited, state: { ...baseState, turnUsed: 1 } })).toEqual({ allowed: false, code: 'turn_limit' })
    expect(admit({ policy: limited, state: { ...baseState, turnUsed: 1, workSteps: 3 } })).toEqual({ allowed: true })
    expect(admit({ policy: limited, state: { ...baseState, turnUsed: 1, pendingGate: 'goal' } })).toEqual({ allowed: true })
    expect(effectiveMaxUses(resolvePolicy(resolveAdvisorConfig({ max_uses: 2, refill_steps: 5 }), undefined), 10)).toBe(4)
  })

  it('evidence uses in_flight, not_needed, budget_exhausted and no turn limit', () => {
    const evidence = resolvePolicy(resolveAdvisorConfig({ review_policy: 'evidence', max_uses: 2, max_per_turn: 1 }), undefined)
    const state = { ...baseState, turnUsed: 9, concluded: ['scope-a'] }
    expect(admit({ policy: evidence, state, inFlight: true, scopeDigest: 'scope-b' })).toEqual({ allowed: false, code: 'in_flight' })
    expect(admit({ policy: evidence, state, scopeDigest: 'scope-a' })).toEqual({ allowed: false, code: 'not_needed' })
    expect(admit({ policy: evidence, state: { ...state, used: 2 }, scopeDigest: 'scope-b' })).toEqual({ allowed: false, code: 'budget_exhausted' })
    expect(admit({ policy: evidence, state, scopeDigest: 'scope-b' })).toEqual({ allowed: true })
    expect(admit({ policy: evidence, state: { ...state, pendingGate: 'goal' }, scopeDigest: 'scope-a' })).toEqual({ allowed: true })
  })
})

describe('AC-12 ledger', () => {
  it('parses the trailing JSON block and strips it from advice text', () => {
    const response = 'Advice here.\n```json\n{"verdict":"revise","awaiting_user":true,"must_fix":["a"],"do_not":["x"],"verify":["b"],"pitfalls":["p"],"next_checkpoint":"after_steps:5"}\n```'
    const parsed = parseAdvisorResponse(response)
    expect(parsed.adviceText).toBe('Advice here.')
    expect(parsed.verdict).toBe('revise')
    expect(parsed.ledger?.awaiting_user).toBe(true)
    expect(parsed.ledger?.must_fix).toEqual(['a'])
    expect(parseAdvisorResponse('no block').ledger).toBeUndefined()
    expect(parseAdvisorResponse('```json\n{bad}\n```').ledger).toBeUndefined()
    expect(parseAdvisorResponse('```json\n{"must_fix":["a"]}\n```').verdict).toBeNull()
  })

  it('replaces must_fix/verify, accumulates do_not/pitfalls case-insensitively capped at 8, and inherits done_when status', () => {
    const initial = {
      ...emptyLedger(),
      must_fix: ['old'],
      verify: ['oldv'],
      do_not: ['One', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'],
      pitfalls: ['p'],
      done_when: [{ text: 'tests', check: 'run', status: 'met' as const }],
    }
    const merged = mergeLedger(initial, {
      must_fix: ['new'],
      verify: [],
      do_not: ['ninth', 'two'],
      pitfalls: ['P'],
      done_when: [{ text: 'tests', check: 'run' }, { text: 'other', check: 'x', status: 'unknown' }],
      goal: 'g',
    })
    expect(merged.must_fix).toEqual(['new'])
    expect(merged.verify).toEqual([])
    expect(merged.do_not).toEqual(['three', 'four', 'five', 'six', 'seven', 'eight', 'ninth', 'two'])
    expect(merged.pitfalls).toEqual(['P'])
    expect(merged.done_when).toEqual([
      { text: 'tests', check: 'run', status: 'met' },
      { text: 'other', check: 'x', status: 'unknown' },
    ])
    expect(merged.goal).toBe('g')
    expect(mergeLedger(initial, undefined)).toBe(initial)
  })

  it('keeps awaiting_user out of finding closure and clears it when a later ledger omits it', () => {
    const waiting = mergeLedger(emptyLedger(), { must_fix: ['blocked on user'], awaiting_user: true })
    expect(waiting.awaiting_user).toBe(true)
    expect(doneGateBlocks(waiting, false)).toBe(true)
    expect(renderOpenLedger(waiting)).toContain('Awaiting user: true')
    expect(ledgerToJson(waiting)).toMatchObject({ awaiting_user: true })
    const resumed = mergeLedger(waiting, { must_fix: ['blocked on user'], awaiting_user: false })
    expect(resumed.awaiting_user).toBeUndefined()
    expect(mergeLedger(waiting, { must_fix: ['blocked on user'] }).awaiting_user).toBeUndefined()
  })

  it('closes findings only when approved with matching id, nonempty evidence, and no restatement', () => {
    const old = { ...emptyLedger(), must_fix: ['finding'] }
    const id = findingId('finding')
    const merged = mergeLedger(old, { must_fix: [], closed: [{ id, evidence: 'proof' }] }, { evidencePolicy: true })
    const previous = new Set([id])
    const restated = new Set<string>()
    const rejected = applyEvidenceClosures(merged, previous, restated, false)
    expect(rejected.ledger.must_fix).toEqual(['finding'])
    expect(rejected.ledger.closed).toEqual([])
    const approved = applyEvidenceClosures(merged, previous, restated, true)
    expect(approved.ledger.must_fix).toEqual([])
    expect(approved.closedIds.has(id)).toBe(true)
    const restatedResult = applyEvidenceClosures(merged, previous, new Set([id]), true)
    expect(restatedResult.ledger.must_fix).toEqual(['finding'])
  })

  it('renders completion gate messages with each finding and evidence-policy wording', () => {
    const ledger = { ...emptyLedger(), must_fix: ['fix A'], verify: ['verify B'] }
    expect(doneGateBlocks(ledger, false)).toBe(true)
    const legacy = renderDoneGateMessage(ledger, false, false)
    expect(legacy).toContain('fix A')
    expect(legacy).toContain('verify B')
    expect(legacy).toContain('requires a user decision')
    expect(legacy).not.toContain('state explicitly that you will not address')
    const evidence = renderDoneGateMessage(ledger, false, true)
    expect(evidence).toContain('not yet reviewed')
    expect(evidence).toContain('requires a user decision')
    expect(doneGateBlocks({ ...emptyLedger(), done_when: [{ text: 'x', check: '', status: 'open' }] }, true)).toBe(true)
    expect(doneGateBlocks({ ...emptyLedger(), done_when: [{ text: 'x', check: '', status: 'met' }] }, true)).toBe(false)
  })
})

describe('AC-14, AC-24 classification and review', () => {
  it('assigns every action class and picks highest risk for compounds', () => {
    expect(classifyCommand('git commit -m "message"')).toBe('local_commit')
    expect(classifyCommand('git push origin main')).toBe('publication')
    expect(classifyCommand('git reset --hard HEAD~1')).toBe('destructive')
    expect(classifyCommand('rm -rf build')).toBe('destructive')
    expect(classifyCommand('git clean -fd')).toBe('destructive')
    expect(classifyCommand('git commit -a -m message')).toBe('unsupported_commit_form')
    expect(classifyCommand('git commit --amend -m message')).toBe('unsupported_commit_form')
    expect(classifyCommand('git -C dir commit -m message')).toBe('unsupported_commit_form')
    expect(classifyCommand('FOO=1 git commit -m message')).toBe('unsupported_commit_form')
    expect(classifyCommand('ls -la')).toBe('other')
    expect(classifyCommand('git status && git push origin main')).toBe('publication')
    expect(classifyCommand("sudo sh -c 'git push'")).toBe('publication')
    expect(classifyCommand('bash -c "git commit -m x"')).toBe('local_commit')
    expect(classifyCommand('env git reset --hard')).toBe('destructive')
    expect(classifyAction('git_commit', {})).toBe('unsupported_commit_form')
    expect(classifyAction('bash', { command: 'git push' })).toBe('publication')
  })

  it('evaluates the five review conditions with verbatim reasons', () => {
    const manifest = { root: '/r', head: 'abc', paths: { 'a.ts': 'blob' } }
    expect(evaluateReview({ verdict: 'proceed', openFindingCount: 0, manifestBefore: manifest, manifestAfter: manifest })).toEqual({ approved: true, reasons: [] })
    const reasons = evaluateReview({
      verdict: null,
      openFindingCount: 1,
      manifestBefore: manifest,
      manifestAfter: manifest,
      uncoveredFiles: ['a.ts'],
    }).reasons
    expect(reasons).toContain(REVIEW_REJECTION_REASONS.verdict)
    expect(reasons).toContain(REVIEW_REJECTION_REASONS.openFindings)
    expect(reasons).toContain(REVIEW_REJECTION_REASONS.filesNotReviewed)
    expect(evaluateReview({ verdict: 'proceed', openFindingCount: 0, manifestBefore: 'unknown', manifestAfter: manifest }).reasons)
      .toContain(REVIEW_REJECTION_REASONS.manifestUnknown)
    expect(evaluateReview({ verdict: 'proceed', openFindingCount: 0, manifestBefore: manifest, manifestAfter: { ...manifest, head: 'def' } }).reasons)
      .toContain(REVIEW_REJECTION_REASONS.projectOrHeadChanged)
    expect(evaluateReview({ verdict: 'proceed', openFindingCount: 0, manifestBefore: manifest, manifestAfter: { ...manifest, paths: { 'a.ts': 'other' } } }).reasons)
      .toContain(REVIEW_REJECTION_REASONS.filesChanged)
  })
})

describe('AC-19 checkpoints and AC-20 stuck signatures', () => {
  it('parses checkpoints and matches globs/regex', () => {
    expect(parseCheckpoint('`before_write:**/*.ts`')).toEqual({ kind: 'before_write', arg: '**/*.ts' })
    expect(parseCheckpoint('AFTER_EXEC:pnpm test')).toEqual({ kind: 'after_exec', arg: 'pnpm test' })
    expect(parseCheckpoint('after_steps:5')).toEqual({ kind: 'after_steps', arg: 5 })
    expect(parseCheckpoint('after_steps:1')).toBeNull()
    expect(parseCheckpoint('after_exec:[')).toBeNull()
    expect(parseCheckpoint('before_write:')).toBeNull()
    expect(parseCheckpoint('weird:5')).toBeNull()
    expect(matchWriteGlob('**/*.ts', 'src/a/b.ts')).toBe(true)
    expect(matchWriteGlob('b/c.ts', 'a/b/c.ts')).toBe(true)
    expect(matchWriteGlob('*.md', 'a/b.ts')).toBe(false)
  })

  it('ignores arguments in failure signatures and reports only the second repeat', () => {
    const first = failureSignature('bash', {
      isError: true,
      error: { message: 'exit 1', info: { name: 'ToolError', code: 'EXEC_FAILED' } },
      content: [{ type: 'text', text: 'src/main.ts:12: error: expected value\nExit code: 1' }],
    })
    const second = failureSignature('bash', {
      isError: true,
      error: { message: 'exit 1', info: { name: 'ToolError', code: 'EXEC_FAILED' } },
      content: [{ type: 'text', text: 'src/other.ts:99: error: expected value\nExit code: 1' }],
    })
    expect(first).toBe(second)
    const success = failureSignature('bash', {
      isError: false,
      content: [{ type: 'text', text: 'Exit code: 0' }],
    })
    expect(success).toBeNull()
    const shellFirst = failureSignature('bash', {
      isError: false,
      content: [{ type: 'text', text: 'src/main.ts:12: error: expected value\n[exit code: 1]' }],
    })
    const shellSecond = failureSignature('bash', {
      isError: false,
      content: [{ type: 'text', text: 'src/other.ts:99: error: expected value\n[exit code: 1]' }],
    })
    expect(shellFirst).toBe(shellSecond)
    expect(shellFirst).toMatch(/^exec:exit:1:/u)
    expect(failureSignature('bash', {
      isError: false,
      content: [{ type: 'text', text: '(no output)\n[exit code: 0]' }],
    })).toBeNull()
    expect(failureSignature('bash', {
      isError: false,
      content: [{ type: 'text', text: 'interrupted\n[killed by signal: SIGTERM]' }],
    })).toMatch(/^exec:signal:SIGTERM:/u)
    const counters = new Map<string, number>()
    const signature = first as string
    expect(recordStuckCounter(counters, signature)).toEqual({ count: 1, report: false })
    expect(recordStuckCounter(counters, signature)).toEqual({ count: 2, report: true })
    expect(recordStuckCounter(counters, signature)).toEqual({ count: 3, report: false })
  })
})


describe('AC-02 refusal payload contract', () => {
  it('keeps every model-facing refusal payload verbatim and code-prefixed', () => {
    expect(refusalPayload('advisor_disabled')).toBe('advisor_disabled: The advisor is disabled (no preset configured); continue on your own.')
    expect(refusalPayload('insufficient_context')).toBe('insufficient_context: Orient first: read the main files, fetch sources, reproduce the failure, then call the advisor again.')
    expect(refusalPayload('advisor_review_required')).toBe('advisor_review_required: An advisor review is required before marking the goal complete.')
    expect(refusalPayload('turn_limit')).toContain('turn_limit: The per-request consult limit is reached;')
    expect(refusalPayload('max_uses_exceeded', 'Used 2 of 2.')).toBe('max_uses_exceeded: The advisor total max_uses ceiling is reached; continue without further consults. Used 2 of 2.')
    expect(refusalPayload('unknown_code')).toBe('unknown_code: The advisor call was refused; continue on your own.')
  })
})
