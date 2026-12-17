import { describe, expect, it } from 'vitest'
import {
  completeStep,
  focusSteps,
  startRun,
  validateOutputSchema,
} from '../src/engine.ts'
import { GraphWorkflowError } from '../src/error.ts'
import type { GraphDefinition, GraphEngineState, GraphStep, GraphStepType } from '../src/types.ts'

function step(slug: string, type: GraphStepType, edges: { to: string; when?: string }[], extra: Partial<GraphStep> = {}): GraphStep {
  return {
    slug,
    type,
    maxAttempts: extra.maxAttempts ?? 10,
    onFail: extra.onFail ?? 'abort',
    edges,
    prose: `${slug} prose`,
    ...extra,
  }
}

function definition(steps: GraphStep[], start = steps[0]?.slug ?? '', maxEvents = 100): GraphDefinition {
  return {
    name: 'test',
    description: 'description',
    start,
    maxEvents,
    steps: Object.fromEntries(steps.map(item => [item.slug, item])),
  }
}

function expectError(fn: () => unknown, code: string, message?: string): void {
  try {
    fn()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(GraphWorkflowError)
    if (error instanceof GraphWorkflowError) {
      expect(error.code).toBe(code)
      if (message !== undefined) expect(error.message).toContain(message)
    }
    return
  }
  throw new Error(`expected GraphWorkflowError ${code}`)
}

describe('graph workflow engine', () => {
  it('activates steps, increments attempts, and fails as non-converging past max_attempts', () => {
    const def = definition([
      step('start', 'task', [{ to: 'start' }], { maxAttempts: 2 }),
    ])
    const initial = startRun(def, 'hash', 100)
    expect(initial.steps['start']).toMatchObject({ status: 'focus', attempts: 1 })
    const first = completeStep(initial, def, { step: 'start', output: null, now: 110 })
    expect(first.state.steps['start']).toMatchObject({ status: 'focus', attempts: 2 })
    expect(first.state.status).toBe('running')
    const second = completeStep(first.state, def, { step: 'start', output: null, now: 120 })
    expect(second.state.status).toBe('failed')
    expect(second.state.cancellationReason).toContain('không hội tụ')
    expect(second.state.steps['start']?.attempts).toBe(3)
  })

  it('waits at a join until blockers finish and transfers arrived branches to lastArrived', () => {
    const def = definition([
      step('start', 'parallel', [{ to: 'a' }, { to: 'b' }]),
      step('a', 'task', [{ to: 'join' }]),
      step('b', 'task', [{ to: 'join' }]),
      step('join', 'join', [{ to: 'end' }]),
      step('end', 'end', []),
    ])
    let state = startRun(def, 'h', 0)
    state = completeStep(state, def, { step: 'start', output: null, now: 1 }).state
    expect(state.active.sort()).toEqual(['a', 'b'])
    expect(state.steps['join']?.status).toBe('queued')
    expect(focusSteps(state)).toEqual(['a', 'b'])
    state = completeStep(state, def, { step: 'a', output: null, now: 2 }).state
    expect(state.active.sort()).toEqual(['b', 'join'])
    expect(state.steps['join']?.status).toBe('waiting')
    expect(state.steps['join']?.arrived).toEqual(['a'])
    state = completeStep(state, def, { step: 'b', output: null, now: 3 }).state
    expect(state.steps['join']).toMatchObject({ status: 'focus', arrived: [], lastArrived: ['a', 'b'] })
    state = completeStep(state, def, { step: 'join', output: null, now: 4 }).state
    expect(focusSteps(state)).toEqual(['end'])
    state = completeStep(state, def, { step: 'end', output: null, now: 5 }).state
    expect(state.status).toBe('done')
    expect(state.active).toEqual([])
  })

  it('applies on_fail continue to abandon a branch and re-evaluate joins', () => {
    const def = definition([
      step('start', 'parallel', [{ to: 'a' }, { to: 'b' }]),
      step('a', 'task', [{ to: 'join' }], { onFail: 'continue' }),
      step('b', 'task', [{ to: 'join' }]),
      step('join', 'join', [{ to: 'end' }]),
      step('end', 'end', []),
    ])
    let state = startRun(def, 'h', 0)
    state = completeStep(state, def, { step: 'start', output: null, now: 1 }).state
    const result = completeStep(state, def, { step: 'a', fail: true, failReason: 'boom', now: 2 })
    state = result.state
    expect(state.failedSteps).toEqual(['a'])
    expect(state.steps['join']?.status).toBe('queued')
    state = completeStep(state, def, { step: 'b', output: null, now: 3 }).state
    expect(state.steps['join']?.status).toBe('focus')
  })

  it('applies on_fail abort by failing the run and cancelling active steps', () => {
    const def = definition([
      step('start', 'parallel', [{ to: 'a' }, { to: 'b' }]),
      step('a', 'task', [{ to: 'end' }]),
      step('b', 'task', [{ to: 'end' }]),
      step('end', 'end', []),
    ])
    let state = startRun(def, 'h', 0)
    state = completeStep(state, def, { step: 'start', output: null, now: 1 }).state
    const result = completeStep(state, def, { step: 'a', fail: true, failReason: 'broken', now: 2 })
    expect(result.state.status).toBe('failed')
    expect(result.state.failedSteps).toEqual(['a'])
    expect(result.state.steps['b']?.status).toBe('cancelled')
    expect(result.state.cancellationReason).toContain('broken')
  })

  it('validates every completion precondition before mutating state', () => {
    const schema = {
      type: 'object' as const,
      properties: {
        route: { type: 'string' as const, enum: ['a', 'b'] },
        reason: { type: 'string' as const },
        count: { type: 'integer' as const },
      },
      required: ['route', 'reason', 'count'],
      additionalProperties: false as const,
    }
    const def = definition([
      step('start', 'decision', [{ to: 'a' }, { to: 'b' }], { schema }),
      step('a', 'task', []),
      step('b', 'task', []),
      step('join', 'join', [{ to: 'a' }]),
    ])
    const state = startRun(def, 'h', 0)
    const snapshot = structuredClone(state)
    expectError(() => completeStep(state, def, { step: 'missing', output: null }), 'bad_step')
    expectError(() => completeStep(state, def, { step: 'a', output: null }), 'not_active')
    expectError(() => completeStep(state, def, { step: 'start' }), 'schema_mismatch', 'output is missing')
    expectError(() => completeStep(state, def, { step: 'start', output: { route: 'a', reason: 'r', count: 1.5 } }), 'schema_mismatch', 'output.count')
    expectError(() => completeStep(state, def, { step: 'start', output: { reason: 'r', count: 1 } }), 'schema_mismatch', 'route')
    expectError(() => completeStep(state, def, { step: 'start', output: { route: 'a', count: 1 } }), 'schema_mismatch', 'reason')
    expectError(() => completeStep(state, def, { step: 'start', output: { route: 'a', reason: 'r', count: 1, extra: true } }), 'schema_mismatch', 'extra')
    expectError(() => completeStep(state, def, { step: 'start', output: { route: 'a', reason: 'r', count: 1 }, explicitTarget: 'ghost' }), 'routing_violation', 'ghost')
    expectError(() => completeStep(state, def, { step: 'start', output: { route: 'a', count: 1 } }), 'schema_mismatch')
    expectError(() => completeStep(state, def, { step: 'start', output: { route: 'a', reason: 'r', count: 1 }, route: 'ghost' }), 'routing_violation')
    expect(state).toEqual(snapshot)
  })

  it('requires a route for multi-edge steps and a reason for decision steps', () => {
    const def = definition([
      step('start', 'decision', [{ to: 'a' }, { to: 'b' }]),
      step('a', 'task', []),
      step('b', 'task', []),
    ])
    const state = startRun(def, 'h', 0)
    expectError(() => completeStep(state, def, { step: 'start', output: {} }), 'missing_route', 'choose one of')
    expectError(() => completeStep(state, def, { step: 'start', output: { route: 'a' } }), 'missing_reason')
    const result = completeStep(state, def, { step: 'start', output: { route: 'a', reason: 'because' } })
    expect(result.route).toBe('a')
    expect(result.reason).toBe('because')
    expect(result.state.steps['a']?.status).toBe('focus')
  })

  it('reports join_waiting while another branch is active', () => {
    const def = definition([
      step('start', 'parallel', [{ to: 'a' }, { to: 'b' }]),
      step('a', 'task', [{ to: 'join' }]),
      step('b', 'task', [{ to: 'join' }]),
      step('join', 'join', []),
    ])
    let state = startRun(def, 'h', 0)
    state = completeStep(state, def, { step: 'start', output: null, now: 1 }).state
    state = completeStep(state, def, { step: 'a', output: null, now: 2 }).state
    const snapshot = structuredClone(state)
    expectError(() => completeStep(state, def, { step: 'join', output: null }), 'join_waiting', 'b')
    expect(state).toEqual(snapshot)
  })

  it('cancels a cyclic run with a recorded max_events reason', () => {
    const def = definition([
      step('start', 'task', [{ to: 'loop' }]),
      step('loop', 'task', [{ to: 'start' }], { maxAttempts: 100 }),
    ], 'start', 4)
    let state = startRun(def, 'h', 0)
    while (state.status === 'running' && state.active.length > 0) {
      const next = focusSteps(state)[0]
      if (next === undefined) break
      state = completeStep(state, def, { step: next, output: null }).state
    }
    expect(state.status).toBe('failed')
    expect(state.cancellationReason).toContain('max_events=4')
  })

  it('validates schema subset examples and leaves unmatched graphs callable', () => {
    expect(validateOutputSchema({ type: 'array', items: { type: 'string' } }, ['a'])).toEqual([])
    expect(validateOutputSchema({ type: 'array', items: { type: 'string' } }, [1])).toEqual(['output[0] must be string'])
    expect(validateOutputSchema({ type: 'number' }, 1.5)).toEqual([])
    expect(validateOutputSchema({ type: 'integer' }, 1.5)).toEqual(['output must be an integer'])
  })

  it('never hangs on seeded random valid graphs (AC-48)', () => {
    let seed = 0x1234abcd
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 0x1_0000_0000
    }
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T
    for (let index = 0; index < 80; index++) {
      const count = 2 + Math.floor(rand() * 5)
      const slugs = Array.from({ length: count }, (_, n) => `s${n}`)
      const steps: GraphStep[] = []
      for (let n = 0; n < count; n++) {
        const slug = slugs[n] as string
        if (n === count - 1) {
          steps.push(step(slug, 'end', []))
          continue
        }
        const type: GraphStepType = pick(['task', 'task', 'decision', 'parallel', 'human'] as const)
        if (type === 'parallel') {
          const targets = [pick(slugs.slice(n + 1)), pick(slugs.slice(n + 1))]
          const unique = [...new Set(targets)]
          const edges = unique.length >= 2
            ? unique.map(to => ({ to }))
            : [{ to: pick(slugs.slice(n + 1)) }, { to: pick(slugs.slice(n + 1)) }]
          steps.push(step(slug, type, edges))
        } else if (type === 'decision') {
          const first = pick(slugs)
          const second = pick(slugs)
          steps.push(step(slug, type, [{ to: first }, { to: second }]))
        } else {
          // Random cycles are allowed by choosing any target.
          steps.push(step(slug, type, [{ to: pick(slugs) }], { maxAttempts: 3 }))
        }
      }
      // Ensure parallel has two distinct edges when generated.
      for (const item of steps) {
        if (item.type === 'parallel' && new Set(item.edges.map(edge => edge.to)).size < 2) {
          const fallback = pick(slugs)
          item.edges.push({ to: fallback })
        }
        if (item.type === 'end') item.edges = []
      }
      const def = definition(steps, 's0', 30)
      let state: GraphEngineState = startRun(def, 'h', 0)
      let guard = 0
      while (state.status === 'running' && guard < 200) {
        guard += 1
        const next = focusSteps(state)[0]
        if (next === undefined) break
        const item = def.steps[next]
        if (item === undefined) break
        try {
          if (item.type === 'decision') {
            const target = item.edges[0]?.to ?? ''
            state = completeStep(state, def, { step: next, output: { route: target, reason: 'r' }, explicitTarget: target, reason: 'r', now: guard }).state
          } else if (item.type === 'human') {
            state = completeStep(state, def, { step: next, output: null, now: guard }).state
          } else {
            state = completeStep(state, def, { step: next, output: null, now: guard }).state
          }
        } catch (error: unknown) {
          // A schema/route error leaves the state unchanged; force a failure
          // path to converge without assuming model output.
          if (error instanceof GraphWorkflowError) {
            state = completeStep(state, def, { step: next, fail: true, failReason: error.code, now: guard }).state
          } else {
            throw error
          }
        }
      }
      expect(['done', 'failed']).toContain(state.status)
      expect(guard).toBeLessThan(200)
    }
  })
})
