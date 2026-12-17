import { describe, expect, it, vi } from 'vitest'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import { applyGraphWorkflowEvent, emptyProjectionState } from '../src/projection.ts'
import { definitionOf, parseWorkflowBundle } from '../src/format.ts'
import type { GraphRunId, GraphWorkflowProjectionState } from '../src/types.ts'
import { loopHarness, SIMPLE_WORKFLOW, writeBundle } from './harness.ts'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

const RUN_ID = brandString<GraphRunId>('run-test')

function event(
  seq: number,
  type: SessionEvent['type'],
  data: unknown,
): SessionEvent {
  return {
    type,
    seq: SessionSeq(seq),
    time: 1000 + seq,
    data,
  } as SessionEvent
}

describe('graph workflow projection', () => {
  it('rebuilds the complete run state from every prefix of a driver log (AC-44)', async () => {
    const test = await loopHarness([
      textResponse('one'),
      textResponse('done'),
    ])
    await writeBundle(test.root, 'simple', SIMPLE_WORKFLOW)
    await test.service.start(test.agent, { ref: 'simple' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('done')
    }, { timeout: 5000 })
    const events = await test.agent.session.readEvents()
    const full = events.reduce<GraphWorkflowProjectionState>(
      (state, item) => applyGraphWorkflowEvent(state, item),
      emptyProjectionState(),
    )
    expect(full).toEqual(test.service.status(test.agent))
    expect(full.binding).toBeNull()
    expect(full.run?.status).toBe('done')
    expect(full.run?.failedSteps).toEqual([])
    expect(full.run?.engine?.steps['start']?.status).toBe('done')
    expect(full.run?.engine?.steps['end']?.status).toBe('done')

    const completed = new Set<string>()
    for (let length = 0; length <= events.length; length++) {
      const prefix = events.slice(0, length)
      const state = prefix.reduce<GraphWorkflowProjectionState>(
        (current, item) => applyGraphWorkflowEvent(current, item),
        emptyProjectionState(),
      )
      if (state.binding !== null) {
        expect(state.run).not.toBeNull()
        expect(state.run?.runId).toBe(state.binding.runId)
      }
      if (state.run !== null) {
        for (const [slug, step] of Object.entries(state.run.engine?.steps ?? {})) {
          if (step.status === 'done') completed.add(slug)
          if (completed.has(slug)) {
            expect(['done', 'failed', 'cancelled']).toContain(step.status)
          }
        }
      }
      expect(JSON.stringify(state)).toBeTypeOf('string')
    }
    expect([...completed].sort()).toEqual(['end', 'start'])
  })

  it('queues an early human answer and consumes it exactly once at human-opened', () => {
    const bundle = parseWorkflowBundle(
      '---\nstart: "[[start]]"\nname: h\ndescription: d\n---\n',
      {
        start: '---\ntype: task\n---\nS.\n\n## Next\n- [[ask]]\n',
        ask: '---\ntype: human\n---\nAsk.\n\n## Next\n- [[end]]\n',
        end: '---\ntype: end\n---\nEnd.\n',
      },
    )
    expect(bundle.errors).toEqual([])
    const graph = definitionOf(bundle)
    const startSeq = event(0, 'graph-workflow/run-start', {
      runId: RUN_ID,
      ref: 'h',
      dir: '/tmp/h',
      workflowName: 'h',
      input: null,
      graphHash: 'hash',
      startedAt: '2026-01-01T00:00:00.000Z',
      graph,
    })
    const stepStart = event(1, 'graph-workflow/step-start', { runId: RUN_ID, step: 'start', attempt: 1, turn: 1 })
    const early = event(2, 'graph-workflow/human-answer', { runId: RUN_ID, answer: 'yes', receivedSeq: SessionSeq(2) })
    const stepDone = event(3, 'graph-workflow/step-done', {
      runId: RUN_ID,
      step: 'start',
      output: null,
      durationMs: 5,
    })
    // Step-done activates `ask` as focus; the driver then announces it.
    const askStart = event(4, 'graph-workflow/step-start', { runId: RUN_ID, step: 'ask', attempt: 1, turn: 1 })
    const opened = event(5, 'graph-workflow/human-opened', { runId: RUN_ID, step: 'ask' })

    let state = emptyProjectionState()
    for (const item of [startSeq, stepStart, early]) {
      state = applyGraphWorkflowEvent(state, item)
    }
    expect(state.run?.humanAnswers).toEqual([{ answer: 'yes', receivedSeq: 2 }])
    expect(state.run?.humanAnswer).toBeNull()
    for (const item of [stepDone, askStart, opened]) {
      state = applyGraphWorkflowEvent(state, item)
    }
    expect(state.run?.humanStep).toBe('ask')
    expect(state.run?.humanAnswer).toBe('yes')
    expect(state.run?.humanAnswers).toEqual([])
    // A second answer queues behind the consumed one rather than replacing it.
    state = applyGraphWorkflowEvent(state, event(6, 'graph-workflow/human-answer', {
      runId: RUN_ID,
      answer: 'second',
      receivedSeq: SessionSeq(6),
    }))
    expect(state.run?.humanAnswer).toBe('yes')
    expect(state.run?.humanAnswers).toEqual([{ answer: 'second', receivedSeq: 6 }])
  })

  it('records premature output counts and pauses without ending the run', () => {
    let state = emptyProjectionState()
    state = applyGraphWorkflowEvent(state, event(0, 'graph-workflow/run-start', {
      runId: RUN_ID,
      ref: 'h',
      dir: '/tmp/h',
      workflowName: 'h',
      input: null,
      graphHash: 'hash',
      startedAt: '2026-01-01T00:00:00.000Z',
    }))
    state = applyGraphWorkflowEvent(state, event(1, 'graph-workflow/premature-human-output', { runId: RUN_ID, step: 'ask' }))
    state = applyGraphWorkflowEvent(state, event(2, 'graph-workflow/run-paused', { runId: RUN_ID, reason: 'human_wait' }))
    expect(state.run?.prematureCount).toBe(1)
    expect(state.run?.prematureStep).toBe('ask')
    expect(state.run?.paused).toBe('human_wait')
    expect(state.run?.status).toBe('running')
    expect(state.binding).not.toBeNull()
  })
})
