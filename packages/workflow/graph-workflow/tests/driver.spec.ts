import { describe, expect, it, vi } from 'vitest'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  jsonResponse,
  loopHarness,
  SCHEMA_WORKFLOW,
  SIMPLE_WORKFLOW,
  writeBundle,
} from './harness.ts'

async function eventsOf(agent: { session: { readEvents: () => Promise<readonly SessionEvent[]> } }): Promise<readonly SessionEvent[]> {
  return agent.session.readEvents()
}

function userSources(events: readonly SessionEvent[], runId: string): string[] {
  return events.flatMap(event => event.type === 'user/message'
    && event.data.source.kind === 'graph-workflow'
    && String(event.data.source.runId) === runId
    ? [`${event.data.source.event}:${event.data.source.step}`]
    : [])
}

describe('graph workflow driver over the real agent loop', () => {
  it('starts a run, injects step content (M6), completes steps, and closes the binding', async () => {
    const test = await loopHarness([
      textResponse('`' + '``json\n{"ok":true}\n```'),
      textResponse('done'),
    ], {}, undefined)
    await writeBundle(test.root, 'schema-demo', SCHEMA_WORKFLOW)
    const started = await test.service.start(test.agent, { ref: 'schema-demo', input: { task: 'x' } })
    const runId = started.binding?.runId
    expect(runId).toBeDefined()
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('done')
    }, { timeout: 5000 })
    const events = await eventsOf(test.agent)
    expect(events.filter(event => event.type === 'graph-workflow/step-done').map(event => event.data.step)).toEqual(['start', 'end'])
    const done = events.find(event => event.type === 'graph-workflow/run-ended')
    expect(done?.type === 'graph-workflow/run-ended' ? done.data.status : undefined).toBe('done')
    expect(test.service.status(test.agent).binding).toBeNull()
    const prompt = events.find(event => event.type === 'user/message' && event.data.source.kind === 'graph-workflow'
      && event.data.source.event === 'step')
    if (prompt?.type !== 'user/message') throw new Error('expected injected step message')
    const text = prompt.data.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(text).toContain('Workflow: schema')
    expect(text).toContain('Do the work.')
    expect(text).toContain('Output JSON schema:')
    expect(userSources(events, String(runId))).toEqual(['step:start', 'step:end'])
  })

  it('retries an engine rejection with the verbatim error message (M7) and succeeds', async () => {
    const test = await loopHarness([
      jsonResponse({ wrong: true }),
      jsonResponse({ ok: true }),
      textResponse('done'),
    ], { maxRejections: 2 })
    await writeBundle(test.root, 'schema-demo', SCHEMA_WORKFLOW)
    await test.service.start(test.agent, { ref: 'schema-demo' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('done')
    }, { timeout: 5000 })
    const events = await eventsOf(test.agent)
    const rejected = events.find(event => event.type === 'graph-workflow/step-rejected')
    if (rejected?.type !== 'graph-workflow/step-rejected') throw new Error('expected step-rejected event')
    expect(rejected.data.code).toBe('schema_mismatch')
    expect(rejected.data.message).toContain('output.ok is required')
    const errorMessage = events.find(event => event.type === 'user/message'
      && event.data.source.kind === 'graph-workflow'
      && event.data.source.event === 'engine-error')
    if (errorMessage?.type !== 'user/message') throw new Error('expected engine-error message')
    const text = errorMessage.data.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(text).toContain(rejected.data.message)
    expect(test.adapter.requests).toHaveLength(3)
  })

  it('closes a step as failed with "engine rejected output" when retries are exhausted', async () => {
    const test = await loopHarness([
      jsonResponse({ wrong: true }),
    ], { maxRejections: 1 })
    await writeBundle(test.root, 'schema-demo', SCHEMA_WORKFLOW)
    await test.service.start(test.agent, { ref: 'schema-demo' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('failed')
    }, { timeout: 5000 })
    const events = await eventsOf(test.agent)
    const failed = events.find(event => event.type === 'graph-workflow/step-failed')
    expect(failed?.type === 'graph-workflow/step-failed' ? failed.data : undefined).toMatchObject({
      step: 'start',
      reason: 'engine rejected output',
      code: 'step_rejected',
    })
    const ended = events.find(event => event.type === 'graph-workflow/run-ended')
    expect(ended?.type === 'graph-workflow/run-ended' ? ended.data.status : undefined).toBe('failed')
  })

  it('pauses on max_turns and resumes without re-running completed steps', async () => {
    const test = await loopHarness([
      textResponse('step one'),
      textResponse('done'),
    ], { maxTurns: 1 })
    await writeBundle(test.root, 'simple', SIMPLE_WORKFLOW)
    await test.service.start(test.agent, { ref: 'simple' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.paused).toBe('max_turns')
    }, { timeout: 5000 })
    const pausedEvents = await eventsOf(test.agent)
    expect(pausedEvents.filter(event => event.type === 'graph-workflow/step-done').map(event => event.data.step)).toEqual(['start'])
    await test.service.resume(test.agent, { ref: 'simple' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('done')
    }, { timeout: 5000 })
    const events = await eventsOf(test.agent)
    expect(events.filter(event => event.type === 'graph-workflow/step-done').map(event => event.data.step)).toEqual(['start', 'end'])
  })

  it('pauses on graph_changed and continues after accept_graph_change', async () => {
    const test = await loopHarness([
      textResponse('first output'),
      textResponse('second output'),
      textResponse('done'),
    ], { maxRejections: 3 })
    await writeBundle(test.root, 'simple', SIMPLE_WORKFLOW)
    await test.service.start(test.agent, { ref: 'simple' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.awaiting).toBe('start')
    }, { timeout: 5000 })
    // Change the graph while the step's model output is pending.
    await writeBundle(test.root, 'simple', {
      ...SIMPLE_WORKFLOW,
      'start': '---\ntype: task\ntitle: Work changed\nmax_attempts: 11\n---\nChanged work.\n\n## Next\n- [[end]]\n',
    })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.paused).toBe('graph_changed')
    }, { timeout: 5000 })
    const changed = await eventsOf(test.agent)
    const rejected = changed.find(event => event.type === 'graph-workflow/step-rejected')
    expect(rejected?.type === 'graph-workflow/step-rejected' ? rejected.data.code : undefined).toBe('graph_changed')
    await test.service.acceptGraphChange(test.agent, { ref: 'simple' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('done')
    }, { timeout: 5000 })
  })

  it('queues a human answer arriving before a human step opens and consumes it exactly once', async () => {
    const test = await loopHarness([
      textResponse('task done'),
      jsonResponse({ answer: 'yes' }),
      textResponse('done'),
    ], { maxRejections: 5 })
    const workflow = {
      'workflow.md': '---\nstart: "[[start]]"\nname: human-flow\ndescription: human flow\n---\n# Human',
      'start': '---\ntype: task\n---\nDo task.\n\n## Next\n- [[ask]]\n',
      'ask': '---\ntype: human\ntitle: Ask\nuser_quote: "YES please"\n---\nWait for the user.\n\n## Next\n- [[end]]\n',
      'end': '---\ntype: end\n---\nDone.\n',
    }
    await writeBundle(test.root, 'human-flow', workflow)
    await test.service.start(test.agent, { ref: 'human-flow' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.awaiting).toBe('start')
    }, { timeout: 5000 })
    // Answer arrives while the first task step is still active (before human opens).
    await test.service.humanAnswer(test.agent, 'I say YES please, go ahead')
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('done')
    }, { timeout: 5000 })
    const events = await eventsOf(test.agent)
    expect(events.filter(event => event.type === 'graph-workflow/human-answer')).toHaveLength(1)
    expect(events.filter(event => event.type === 'graph-workflow/human-opened')).toHaveLength(1)
    expect(events.filter(event => event.type === 'graph-workflow/step-done').map(event => event.data.step)).toEqual(['start', 'ask', 'end'])
    expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'graph-workflow'
      && event.data.source.event === 'user-answer')).toHaveLength(1)
  })

  it('records premature human output, waits, then completes after the real answer', async () => {
    const test = await loopHarness([
      jsonResponse({ answer: 'premature' }),
      jsonResponse({ answer: 'real' }),
      textResponse('done'),
    ], { maxRejections: 5 })
    await writeBundle(test.root, 'human-flow', {
      'workflow.md': '---\nstart: "[[ask]]"\nname: human-flow\ndescription: human flow\n---\n# Human',
      'ask': '---\ntype: human\ntitle: Ask\n---\nWait for the user.\n\n## Next\n- [[end]]\n',
      'end': '---\ntype: end\n---\nDone.\n',
    })
    await test.service.start(test.agent, { ref: 'human-flow' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.paused).toBe('human_wait')
    }, { timeout: 5000 })
    const before = await eventsOf(test.agent)
    expect(before.filter(event => event.type === 'graph-workflow/premature-human-output')).toHaveLength(1)
    expect(test.service.status(test.agent).run?.status).toBe('running')
    await test.service.humanAnswer(test.agent, 'real answer')
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('done')
    }, { timeout: 5000 })
  })

  it('rejects an answer that does not contain the required user_quote', async () => {
    const test = await loopHarness([
      textResponse('wait'),
      textResponse('not a quote'),
    ], { maxRejections: 1 })
    await writeBundle(test.root, 'human-quote', {
      'workflow.md': '---\nstart: "[[ask]]"\nname: quote\ndescription: quote flow\n---\n# Quote',
      'ask': '---\ntype: human\nuser_quote: "approve deploy"\n---\nWait.\n\n## Next\n- [[end]]\n',
      'end': '---\ntype: end\n---\nDone.\n',
    })
    await test.service.start(test.agent, { ref: 'human-quote' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.paused).toBe('human_wait')
    }, { timeout: 5000 })
    await test.service.humanAnswer(test.agent, 'no thanks')
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.status).toBe('failed')
    }, { timeout: 5000 })
    const events = await eventsOf(test.agent)
    const rejected = events.find(event => event.type === 'graph-workflow/step-rejected')
    expect(rejected?.type === 'graph-workflow/step-rejected' ? rejected.data.code : undefined).toBe('invalid_user_quote')
  })

  it('cancels the run with the default reason and closes the binding', async () => {
    const test = await loopHarness([textResponse('first')], { maxTurns: 1 })
    await writeBundle(test.root, 'simple', SIMPLE_WORKFLOW)
    await test.service.start(test.agent, { ref: 'simple' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.paused).toBe('max_turns')
    }, { timeout: 5000 })
    await test.service.cancel(test.agent)
    const state = test.service.status(test.agent)
    expect(state.binding).toBeNull()
    expect(state.run?.status).toBe('cancelled')
    expect(state.run?.endReason).toBe('cancelled by user')
  })

  it('continues the run when a workflow/* listener throws and counts contained failures', async () => {
    const test = await loopHarness([textResponse('first')], { maxTurns: 1 })
    await writeBundle(test.root, 'simple', SIMPLE_WORKFLOW)
    test.ctx.on('workflow/start', () => { throw new Error('bad observer') })
    await test.service.start(test.agent, { ref: 'simple' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.paused).toBe('max_turns')
    }, { timeout: 5000 })
    expect(test.service.listenerErrors).toBe(1)
  })

  it('rejects a second run while one is bound and lists bundles including broken ones', async () => {
    const test = await loopHarness([textResponse('first')], { maxTurns: 1 })
    await writeBundle(test.root, 'simple', SIMPLE_WORKFLOW)
    await writeBundle(test.root, 'broken', {
      'workflow.md': '---\nname: broken\n---\n',
      'start': '---\ntype: task\n---\nX.\n',
    })
    await test.service.start(test.agent, { ref: 'simple' })
    await vi.waitFor(() => {
      expect(test.service.status(test.agent).run?.paused).toBe('max_turns')
    }, { timeout: 5000 })
    await expect(test.service.start(test.agent, { ref: 'simple' })).rejects.toMatchObject({ code: 'run_active' })
    const listings = await test.service.list(test.agent)
    expect(listings.map(item => item.ref)).toEqual(['broken', 'simple'])
    expect(listings.find(item => item.ref === 'broken')?.valid).toBe(false)
  })
})
