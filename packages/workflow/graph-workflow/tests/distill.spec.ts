import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import {
  createDetachedSession,
  mountAgentLoopTestDependencies,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import AdvisorService from '@deepseek-ai/dsh-advisor'
import { brandString } from '@deepseek-ai/dsh-brand'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import ContextWastedService from '@deepseek-ai/dsh-context-wasted'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'
import type { ContentBlock, ToolCallId } from '@deepseek-ai/dsh-llm/types'
import SandboxPolicyService, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionId, SurfaceEvent } from '@deepseek-ai/dsh-session'
import * as toolJobs from '@deepseek-ai/dsh-tool-jobs'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { MockAdapter, maxTokensResponse, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import GraphWorkflowService from '../src/index.ts'
import type { GraphWorkflowConfigInput as Config } from '../src/index.ts'
import {
  DISTILL_SYSTEM_PROMPT,
  buildDistillUserPrompt,
  extractDistillEnvelopeJson,
  formatDistillNotes,
  isValidDistillStepName,
  normalizeDistillSlug,
  renderRawWorkflow,
  segmentDistillPhases,
  serializeSessionEvidence,
  validateDistillEnvelope,
} from '../src/distill.ts'
import type { DistillEntry, DistillPhase, DistillSource } from '../src/distill.ts'
import { DISTILL_DEFAULTS, resolveDistillConfig } from '../src/distill-config.ts'

let callSeq = 0

function userMessage(text: string): ReturnType<typeof createUserMessage> {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  })
}

function assistantMessage(content: readonly ContentBlock[]): ReturnType<typeof createAssistantMessage> {
  return createAssistantMessage({
    content,
    source: { provider: 'mock', model: 'mock' },
  })
}

function toolResultMessage(callId: ToolCallId, text: string): ReturnType<typeof createToolResultMessage> {
  return createToolResultMessage({
    callId,
    content: [{ type: 'text', text }],
    isError: false,
  })
}

function toolCall(id: ToolCallId, name: string, args: string): Extract<ContentBlock, { type: 'tool-call' }> {
  return { type: 'tool-call', id, name, arguments: args }
}

function entry(seq: number, message: DistillEntry['message']): DistillEntry {
  return { seq: SessionSeq(seq), message }
}

function phase(userText: string, tools: Record<string, number> = { bash: 1 }, notes: string[] = ['done']): DistillPhase {
  return { userText, tools: new Map(Object.entries(tools)), notes }
}

function appendConversation(
  session: Session,
  options: {
    userText?: string
    assistantText?: string
    toolName?: string
    toolArgs?: string
    toolResult?: string
  } = {},
): { resultSeq: number; callId: ToolCallId } {
  const callId = brandString<ToolCallId>(`call-${++callSeq}`)
  const toolName = options.toolName ?? 'bash'
  const toolArgs = options.toolArgs ?? '{"command":"ls"}'
  const turn = 1
  const step = 1
  session.append('user/message', userMessage(options.userText ?? 'Inspect the project and run tests'), { surfaceOp: 'append' })
  session.append('assistant/message', {
    turn,
    step,
    stream: [],
    message: assistantMessage([
      ...options.assistantText === undefined ? [] : [{ type: 'text' as const, text: options.assistantText }],
      toolCall(callId, toolName, toolArgs),
    ]),
  }, { surfaceOp: 'append' })
  session.append('tool/call', { turn, step, callId, name: toolName, arguments: toolArgs })
  const result = session.append('tool/result', {
    turn,
    step,
    message: toolResultMessage(callId, options.toolResult ?? 'tool output'),
  }, { surfaceOp: 'append' })
  return { resultSeq: result.seq, callId }
}

function isSurfaceEvent(event: SessionEvent | undefined): event is SurfaceEvent {
  if (event === undefined) return false
  return event.type === 'system/message'
    || event.type === 'developer/message'
    || event.type === 'user/message'
    || event.type === 'assistant/message'
    || event.type === 'tool/result'
}

function surfaceOf(session: Session): SurfaceEvent[] {
  const events = new Map(session.snapshotEvents().map(event => [event.seq, event]))
  return session.surface.nodes.map(seq => events.get(seq)).filter(isSurfaceEvent)
}

function installSessionQuery(ctx: Context, sessions: ReadonlyMap<SessionId, Session>): void {
  ctx.provide('sessionQuery', {
    readSurface: async (sessionId: SessionId) => {
      const session = sessions.get(sessionId)
      if (session === undefined) throw new Error(`session ${String(sessionId)} not found`)
      return {
        session: session.header,
        inheritedEventCount: 0,
        capturedThroughSeq: session.snapshotEvents().at(-1)?.seq ?? null,
        events: surfaceOf(session),
      }
    },
    readSession: async (sessionId: SessionId) => {
      const session = sessions.get(sessionId)
      if (session === undefined) throw new Error(`session ${String(sessionId)} not found`)
      return {
        session: session.header,
        inheritedEventCount: 0,
        events: session.snapshotEvents(),
      }
    },
    readTitleSnapshots: async () => [],
  } as never)
}

function installWorkspaceRegistry(ctx: Context, sessionIds: readonly SessionId[]): void {
  ctx.provide('workspaceRegistry', {
    list: () => [{ id: 'workspace-1', sessionIds: [...sessionIds] }],
  } as never)
}

interface Harness {
  ctx: Context
  adapter: MockAdapter
  agent: Awaited<ReturnType<Context['agentLoop']['create']>>
  root: string
  service: GraphWorkflowService
}

interface HarnessOptions {
  config?: Config
  script?: ConstructorParameters<typeof MockAdapter>[0]
  sandbox?: SandboxMode
  advisor?: boolean
  advisorPreset?: string
  commands?: boolean
  jobs?: boolean
  contextWaste?: boolean
}

async function setup(options: HarnessOptions = {}): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-distill-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  const adapter = new MockAdapter(options.script ?? [])
  ctx.llm.registerAdapter(['mock'], adapter)
  if (options.sandbox === undefined) {
    await ctx.plugin(LocalFileSystem, { cwd: root })
  } else {
    await ctx.plugin(SandboxPolicyService, { mode: options.sandbox, workspaceRoot: root })
    await ctx.plugin(SandboxedFileSystem, { cwd: root })
  }
  if (options.advisor === true) {
    await ctx.plugin(AdvisorService, {
      preset: options.advisorPreset ?? 'strong',
      models: { strong: { provider: 'mock', model: 'strong-model' } },
      consult_failure_threshold: 2,
      consult_model_lock_seconds: 60,
    })
  }
  if (options.commands === true) await ctx.plugin(CommandRuntime)
  if (options.jobs === true) {
    await ctx.plugin(LocalJobRegistry)
    await ctx.plugin(toolJobs)
  }
  if (options.contextWaste === true) await ctx.plugin(ContextWastedService)
  await ctx.plugin(GraphWorkflowService, {
    enabled: true,
    workflowsRoot: 'workflows',
    maxTurns: 50,
    maxRejections: 3,
    strict: false,
    defaultMaxEvents: 1000,
    defaultMaxAttempts: 10,
    defaultStepTimeoutSeconds: 0,
    skillBundleSubdir: 'workflows',
    ...options.config,
  })
  await ctx.plugin(AgentLoop, {})
  const agent = await ctx.agentLoop.create(
    brandString<SessionId>(`distill-caller-${Math.random().toString(36).slice(2)}`),
    { provider: 'mock', model: 'executor-model' },
    { cwd: root },
  )
  return { ctx, adapter, agent, root, service: ctx.graphWorkflows }
}

const VALID_ENVELOPE = {
  workflow_md: '---\nname: demo-draft\ndescription: distilled demo\nstart: "[[collect]]"\n---\n\n# Demo\n',
  steps: {
    collect: '---\ntype: task\ntitle: Collect\n---\nCollect the inputs.\n\n## Next\n- [[finish]]\n',
    finish: '---\ntype: end\ntitle: Finish\n---\nSummarize the result.\n',
  },
  distill_notes: 'Parameterized the project path and removed a failed retry.',
}

describe('workflow distill pure helpers', () => {
  it('validates and resolves every config default and rejects unknown or inconsistent fields', () => {
    expect(resolveDistillConfig()).toEqual(DISTILL_DEFAULTS)
    expect(resolveDistillConfig({ maxSessions: 2, commandEnabled: false })).toMatchObject({
      maxSessions: 2,
      commandEnabled: false,
    })
    expect(() => resolveDistillConfig({ maxSessions: 0 })).toThrow(/maxSessions/)
    expect(() => resolveDistillConfig({ maxTokens: 255 })).toThrow(/maxTokens/)
    expect(() => resolveDistillConfig({ timeoutSeconds: 9 })).toThrow(/timeoutSeconds/)
    expect(() => resolveDistillConfig({ transcriptMaxChars: 999 })).toThrow(/transcriptMaxChars/)
    expect(() => resolveDistillConfig({ perSessionMinChars: 99 })).toThrow(/perSessionMinChars/)
    expect(() => resolveDistillConfig({ toolResultMaxChars: 99 })).toThrow(/toolResultMaxChars/)
    expect(() => resolveDistillConfig({ maxAttempts: 5 })).toThrow(/maxAttempts/)
    expect(() => resolveDistillConfig({ maxSlugLength: 2 })).toThrow(/maxSlugLength/)
    expect(() => resolveDistillConfig({ maxSlugLength: 65 })).toThrow(/maxSlugLength/)
    expect(() => resolveDistillConfig({ wastedIdsLimit: 0 })).toThrow(/wastedIdsLimit/)
    expect(() => resolveDistillConfig({ commandEnabled: 'yes' as never })).toThrow(/commandEnabled/)
    expect(() => resolveDistillConfig({ toolResultHeadChars: 80, toolResultTailChars: 30, toolResultMaxChars: 100 }))
      .toThrow(/toolResultHeadChars/)
    expect(() => resolveDistillConfig({ extra: true } as never)).toThrow(/unknown distill config key/)
  })

  it('normalizes slugs and validates step names', () => {
    expect(normalizeDistillSlug('  Weekly-Report ', 48)).toBe('weekly-report')
    expect(normalizeDistillSlug('a'.repeat(48), 48)).toBe('a'.repeat(48))
    expect(() => normalizeDistillSlug('a'.repeat(49), 48)).toThrow(/distill_bad_slug/)
    expect(() => normalizeDistillSlug('Bad Slug', 48)).toThrow(/distill_bad_slug/)
    expect(() => normalizeDistillSlug('-leading', 48)).toThrow(/distill_bad_slug/)
    expect(() => normalizeDistillSlug('', 48)).toThrow(/distill_bad_slug/)
    expect(isValidDistillStepName('p01_collect-2')).toBe(true)
    expect(isValidDistillStepName('bad name')).toBe(false)
    expect(isValidDistillStepName('bad/name')).toBe(false)
  })

  it('segments genuine user turns, counts non-work tools only, and drops a trailing distill request', () => {
    const c1 = brandString<ToolCallId>('c1')
    const c2 = brandString<ToolCallId>('c2')
    const entries: DistillEntry[] = [
      entry(1, userMessage('Plan launch')),
      entry(2, assistantMessage([
        { type: 'text', text: 'using bash' },
        toolCall(c1, 'bash', '{}'),
        toolCall(c2, 'workflow_distill', '{}'),
      ])),
      entry(3, assistantMessage([toolCall(brandString<ToolCallId>('c3'), 'advisor', '{}')])),
      entry(4, userMessage('Please save this workflow')),
    ]
    const phases = segmentDistillPhases(entries)
    expect(phases).toHaveLength(1)
    expect(phases[0]?.userText).toBe('Plan launch')
    expect([...phases[0]?.tools.entries() ?? []]).toEqual([['bash', 1]])
    expect(phases[0]?.notes).toEqual(['using bash'])
  })

  it('renders deterministic raw bundles with valid links and bounded step slugs', () => {
    const phases = [
      phase('Triển khai đơn hàng mới', { bash: 2, read: 1 }, ['completed order flow']),
      phase('Verify the order output', { bash: 1 }, []),
    ]
    const first = renderRawWorkflow('order-draft', phases, 48)
    const second = renderRawWorkflow('order-draft', phases, 48)
    expect(first).toEqual(second)
    expect(first.workflowMarkdown).toContain('name: order-draft')
    expect(first.workflowMarkdown).toContain('start: "[[01-trien-khai-don-hang]]"')
    expect(Object.keys(first.steps)).toEqual([
      '01-trien-khai-don-hang',
      '02-verify-the-order-output',
      'finish',
    ])
    expect(Object.keys(first.steps).every(isValidDistillStepName)).toBe(true)
    expect(first.steps['01-trien-khai-don-hang']).toContain('- [[02-verify-the-order-output]]')
    expect(first.steps['02-verify-the-order-output']).toContain('- [[finish]]')
    expect(first.steps['01-trien-khai-don-hang']).toContain('bash ×2')
    expect(first.steps['01-trien-khai-don-hang']).toContain('> completed order flow')
    expect(first.steps['finish']).toContain('type: end')

    const bounded = renderRawWorkflow('x-draft', [phase('A very long phase title for bounds')], 10)
    expect(Object.keys(bounded.steps).every(name => name.length <= 10 && isValidDistillStepName(name))).toBe(true)
    const tight = renderRawWorkflow('x-draft', [phase('Same title'), phase('Same title'), phase('Same title')], 3)
    const tightNames = Object.keys(tight.steps)
    expect(tightNames).toHaveLength(4)
    expect(new Set(tightNames).size).toBe(4)
    expect(tightNames.every(name => (name === 'finish' || name.length <= 3) && isValidDistillStepName(name))).toBe(true)
    expect(() => renderRawWorkflow('x-draft', [], 48)).toThrow(/distill_empty/)
  })

  it('serializes evidence deterministically with wasted/drop tools, codepoint elision, and budget retention', () => {
    const cBash = brandString<ToolCallId>('c-bash')
    const cMark = brandString<ToolCallId>('c-mark')
    const cAdvisor = brandString<ToolCallId>('c-advisor')
    const cDistill = brandString<ToolCallId>('c-distill')
    const hugeArgs = JSON.stringify({ command: 'x'.repeat(500) })
    const emoji = '😀'.repeat(100)
    const entries: DistillEntry[] = [
      entry(1, userMessage('First task')),
      entry(2, assistantMessage([
        { type: 'text', text: 'calling tools' },
        toolCall(cBash, 'bash', hugeArgs),
        toolCall(cMark, 'mark_context_wasted', '{}'),
        toolCall(cAdvisor, 'advisor', '{}'),
        toolCall(cDistill, 'workflow_distill', '{}'),
      ])),
      entry(3, toolResultMessage(cBash, emoji)),
      entry(4, toolResultMessage(cMark, 'marked')),
      entry(5, toolResultMessage(cAdvisor, 'advisor result body')),
      entry(6, toolResultMessage(cDistill, 'distill result body')),
      entry(7, assistantMessage([{ type: 'text', text: 'final answer' }])),
      entry(8, userMessage('save as workflow')),
    ]
    const source: DistillSource = {
      sessionId: brandString<SessionId>('session-evidence'),
      title: 'Evidence',
      entries,
      wastedIds: new Set([SessionSeq(3)]),
    }
    const config = resolveDistillConfig({ toolResultMaxChars: 100, toolResultHeadChars: 20, toolResultTailChars: 20, toolArgsMaxChars: 24 })
    const first = serializeSessionEvidence(source, 50_000, config)
    const second = serializeSessionEvidence(source, 50_000, config)
    expect(first).toEqual(second)
    expect(first.droppedWasted).toBe(1)
    expect(first.droppedMessages).toBe(0)
    expect(first.text).toContain('### Session: Evidence (`session-evidence`)')
    expect(first.text).toContain('First task')
    expect(first.text).toContain('calling tools')
    expect(first.text).not.toContain('bash(')
    expect(first.text).not.toContain('mark_context_wasted')
    expect(first.text).not.toContain('workflow_distill')
    expect(first.text).not.toContain('save as workflow')
    expect(first.text).toContain('#### Advisor review')
    expect(first.text).toContain('advisor result body')
    expect(first.text).toContain('final answer')
    // The wasted bash call/result pair must be absent; only advisor/distill-drop calls remain elided.
    expect(first.text).not.toContain('😀')

    // Codepoint elision on a kept tool result + tool-call argument truncation.
    const cRead = brandString<ToolCallId>('c-read')
    const longResult = '😀'.repeat(120)
    const longArgs = JSON.stringify({ path: 'y'.repeat(500) })
    const elidedSource: DistillSource = {
      sessionId: brandString<SessionId>('session-elided'),
      entries: [
        entry(1, userMessage('Read it')),
        entry(2, assistantMessage([toolCall(cRead, 'read', longArgs)])),
        entry(3, toolResultMessage(cRead, longResult)),
      ],
      wastedIds: new Set(),
    }
    const elided = serializeSessionEvidence(elidedSource, 50_000, config)
    expect(elided.text).toContain('…[elided 80 chars]…')
    expect(elided.text).toContain('y'.repeat(15) + '…')
    expect(elided.droppedWasted).toBe(0)

    // Budget elision keeps the first user anchor and the newest tail deterministically.
    const many: DistillEntry[] = [entry(1, userMessage('Anchor question'))]
    for (let index = 0; index < 40; index += 1) {
      many.push(entry(index + 2, assistantMessage([{ type: 'text', text: `segment-${index} ${'z'.repeat(100)}` }])))
    }
    const largeSource: DistillSource = {
      sessionId: brandString<SessionId>('session-budget'),
      entries: many,
      wastedIds: new Set(),
    }
    const budgeted = serializeSessionEvidence(largeSource, 2500, config)
    expect(budgeted.droppedMessages).toBeGreaterThan(0)
    expect(budgeted.text).toContain('Anchor question')
    expect(budgeted.text).toContain('earlier messages omitted to fit the distill budget')
    expect(budgeted.text).toContain('segment-39')
    expect(budgeted.text).not.toContain('segment-0 ')
    expect(serializeSessionEvidence(largeSource, 2500, config)).toEqual(budgeted)
  })

  it('builds the LLM prompt with focus and aggregated drop counts', () => {
    const source: DistillSource = {
      sessionId: brandString<SessionId>('s-prompt'),
      entries: [
        entry(1, userMessage('Build it')),
        entry(2, assistantMessage([{ type: 'text', text: 'working' }])),
      ],
      wastedIds: new Set(),
    }
    const prompt = buildDistillUserPrompt('demo-draft', [source], 'keep verification steps', resolveDistillConfig())
    expect(prompt.text).toContain('Target draft ref: `demo-draft`')
    expect(prompt.text).toContain('User distillation focus / scope: keep verification steps')
    expect(prompt.text).toContain('<session_transcripts>')
    expect(prompt.text).toContain('Build it')
    expect(prompt.droppedMessages).toBe(0)
    expect(prompt.droppedWasted).toBe(0)
    expect(DISTILL_SYSTEM_PROMPT).toContain('SECURITY & TRUST BOUNDARY')
    expect(DISTILL_SYSTEM_PROMPT).toContain('"workflow_md"')
  })

  it('extracts and validates JSON envelopes and formats notes', () => {
    const valid = JSON.stringify(VALID_ENVELOPE)
    expect(extractDistillEnvelopeJson(valid)).toEqual(VALID_ENVELOPE)
    expect(extractDistillEnvelopeJson(`prefix\n\`\`\`json\n${valid}\n\`\`\`\n`)).toEqual(VALID_ENVELOPE)
    expect(extractDistillEnvelopeJson(`here: ${valid} trailing`)).toEqual(VALID_ENVELOPE)
    expect(() => extractDistillEnvelopeJson('no json')).toThrow(/did not contain/)
    expect(() => extractDistillEnvelopeJson('{"a": broken}')).toThrow(/invalid JSON/)
    expect(() => extractDistillEnvelopeJson('```json\n[1,2,3]\n```')).toThrow(/top-level JSON must be an object/)

    expect(validateDistillEnvelope(VALID_ENVELOPE)).toMatchObject({
      workflowMarkdown: VALID_ENVELOPE.workflow_md,
      steps: VALID_ENVELOPE.steps,
      notes: VALID_ENVELOPE.distill_notes,
    })
    expect(() => validateDistillEnvelope({ ...VALID_ENVELOPE, workflow_md: ' ' })).toThrow(/workflow_md/)
    expect(() => validateDistillEnvelope({ ...VALID_ENVELOPE, steps: {} })).toThrow(/steps/)
    expect(() => validateDistillEnvelope({ ...VALID_ENVELOPE, steps: { 'bad step': 'x' } })).toThrow(/invalid step name/)
    expect(() => validateDistillEnvelope({ ...VALID_ENVELOPE, steps: { ok: '' } })).toThrow(/non-empty markdown/)

    const notes = formatDistillNotes({
      draftRef: 'demo-draft',
      mode: 'raw_fallback',
      preset: 'strong',
      model: 'strong-model',
      sources: [{
        sessionId: brandString<SessionId>('s1'),
        title: 'Session One',
        entries: [],
        wastedIds: new Set(),
      }],
      droppedMessages: 3,
      droppedWasted: 2,
      fallbackReason: 'invalid JSON',
      body: 'body notes',
    })
    expect(notes).toContain('# Distillation Notes — `demo-draft`')
    expect(notes).toContain('**Mode**: `raw_fallback`')
    expect(notes).toContain('`strong` (model: `strong-model`)')
    expect(notes).toContain('`s1` (Session One)')
    expect(notes).toContain('**Fallback reason**: invalid JSON')
    expect(notes).toContain('body notes')
  })
})

describe('workflow distill service', () => {
  it('writes a raw draft, validates it, lists it, and never starts or binds a run', async () => {
    const test = await setup()
    appendConversation(test.agent.session, { userText: 'Inspect repo', assistantText: 'checking files' })
    const result = await test.service.distill(test.agent, { slug: 'Weekly-Report', mode: 'raw' })
    expect(result.ref).toBe('weekly-report-draft')
    expect(result.mode).toBe('raw')
    expect(result.sources).toEqual([String(test.agent.id)])
    expect(result.steps).toBe(2)
    expect(result.validation.ok).toBe(true)
    const workflow = await readFile(join(test.root, 'workflows', 'weekly-report-draft', 'workflow.md'), 'utf8')
    expect(workflow).toContain('name: weekly-report-draft')
    expect(workflow).toContain('start: "[[01-inspect-repo]]"')
    const step = await readFile(join(test.root, 'workflows', 'weekly-report-draft', 'steps', '01-inspect-repo.md'), 'utf8')
    expect(step).toContain('> Inspect repo')
    expect(step).toContain('bash ×1')
    const notes = await readFile(result.notesPath, 'utf8')
    expect(notes).toContain('**Mode**: `raw`')
    expect(notes).toContain('Generated with deterministic raw mode')
    const listed = await test.service.list(test.agent)
    const draft = listed.find(item => item.ref === 'weekly-report-draft')
    expect(draft).toMatchObject({ source: 'workspace', valid: true })
    expect(test.service.status(test.agent).binding).toBeNull()
    expect(test.adapter.requests).toHaveLength(0)
  })

  it('rejects an existing draft without overwriting it and rejects empty or malformed slugs', async () => {
    const test = await setup()
    appendConversation(test.agent.session)
    const first = await test.service.distill(test.agent, { slug: 'existing', mode: 'raw' })
    const workflowPath = join(test.root, 'workflows', 'existing-draft', 'workflow.md')
    const original = await readFile(workflowPath, 'utf8')
    await writeFile(workflowPath, `${original}\n<!-- marker -->\n`)
    await expect(test.service.distill(test.agent, { slug: 'existing', mode: 'raw' }))
      .rejects.toMatchObject({ code: 'distill_exists' })
    expect(await readFile(workflowPath, 'utf8')).toContain('<!-- marker -->')
    expect(first.ref).toBe('existing-draft')
    await expect(test.service.distill(test.agent, { slug: 'Bad Slug', mode: 'raw' }))
      .rejects.toMatchObject({ code: 'distill_bad_slug' })
    expect(existsSync(join(test.root, 'workflows', 'bad-slug-draft'))).toBe(false)
  })

  it('throws distill_empty for a session without genuine work phases', async () => {
    const test = await setup()
    await expect(test.service.distill(test.agent, { slug: 'empty', mode: 'raw' }))
      .rejects.toMatchObject({ code: 'distill_empty' })
    test.agent.session.append('user/message', userMessage('Please save this as a workflow'), { surfaceOp: 'append' })
    await expect(test.service.distill(test.agent, { slug: 'empty2', mode: 'raw' }))
      .rejects.toMatchObject({ code: 'distill_empty' })
  })

  it('rejects sessions beyond the configured maxSessions limit', async () => {
    const test = await setup({ config: { distill: { maxSessions: 2 } } })
    appendConversation(test.agent.session)
    await expect(test.service.distill(test.agent, { slug: 'too-many', mode: 'raw', sessions: ['current', 'a', 'b'] }))
      .rejects.toMatchObject({ code: 'invalid_args' })
  })

  it('uses the shared advisor breaker and repairs a failed LLM envelope on the second attempt', async () => {
    const test = await setup({
      advisor: true,
      script: [
        textResponse('not json at all'),
        textResponse(JSON.stringify(VALID_ENVELOPE)),
      ],
    })
    appendConversation(test.agent.session, { userText: 'Prepare the report' })
    const result = await test.service.distill(test.agent, { slug: 'llm-repair', mode: 'auto', focus: 'keep gates' })
    expect(result.mode).toBe('llm')
    expect(result.model).toBe('strong-model')
    expect(result.validation.ok).toBe(true)
    expect(test.adapter.requests).toHaveLength(2)
    const firstRequest = test.adapter.requests[0]
    expect(firstRequest?.provider).toBe('mock')
    expect(firstRequest?.model).toBe('strong-model')
    expect(firstRequest?.purpose).toBe('workflow-distill')
    expect(firstRequest?.system).toBe(DISTILL_SYSTEM_PROMPT)
    expect(firstRequest?.messages).toHaveLength(1)
    expect(String(firstRequest?.sessionId)).toMatch(/^workflow-distill:llm-repair:/)
    const secondRequest = test.adapter.requests[1]
    expect(secondRequest?.messages).toHaveLength(3)
    expect(secondRequest?.messages[1]?.role).toBe('assistant')
    expect(secondRequest?.messages[2]?.role).toBe('user')
    const repairText = secondRequest?.messages[2]?.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('') ?? ''
    expect(repairText).toContain('failed strict validation')
    const notes = await readFile(result.notesPath, 'utf8')
    expect(notes).toContain('**Mode**: `llm`')
    expect(notes).toContain('`strong` (model: `strong-model`)')
    expect(notes).toContain('Parameterized the project path')
    const workflow = await readFile(join(test.root, 'workflows', 'llm-repair-draft', 'workflow.md'), 'utf8')
    expect(workflow).toContain('description: distilled demo')
  })

  it('retries once after truncated LLM output and falls back to raw after repeated invalid envelopes', async () => {
    const truncated = await setup({
      advisor: true,
      script: [
        maxTokensResponse('{"workflow_md":'),
        textResponse(JSON.stringify(VALID_ENVELOPE)),
      ],
    })
    appendConversation(truncated.agent.session)
    const repaired = await truncated.service.distill(truncated.agent, { slug: 'truncated', mode: 'auto' })
    expect(repaired.mode).toBe('llm')
    expect(truncated.adapter.requests).toHaveLength(2)
    expect(truncated.adapter.requests[1]?.messages).toHaveLength(2)
    const truncationText = truncated.adapter.requests[1]?.messages[1]?.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('') ?? ''
    expect(truncationText).toContain('truncated')

    const fallback = await setup({
      advisor: true,
      script: [
        textResponse('not a valid envelope'),
        textResponse('still not a valid envelope'),
      ],
    })
    appendConversation(fallback.agent.session)
    const raw = await fallback.service.distill(fallback.agent, { slug: 'fallback', mode: 'auto' })
    expect(raw.mode).toBe('raw_fallback')
    expect(raw.fallbackReason).toBeTruthy()
    expect(fallback.adapter.requests).toHaveLength(2)
    expect(raw.validation.ok).toBe(true)
    const notes = await readFile(raw.notesPath, 'utf8')
    expect(notes).toContain('**Fallback reason**:')
    expect(notes).toContain('Fell back to deterministic transcript segmentation')
  })

  it('resolves the advisor preset and falls back when unconfigured or absent', async () => {
    const unconfigured = await setup({ advisor: true, advisorPreset: '', script: [] })
    appendConversation(unconfigured.agent.session)
    const noPreset = await unconfigured.service.distill(unconfigured.agent, { slug: 'no-preset', mode: 'auto' })
    expect(noPreset.mode).toBe('raw_fallback')
    expect(noPreset.fallbackReason).toContain('no advisor preset configured')
    expect(unconfigured.adapter.requests).toHaveLength(0)

    const absent = await setup({ script: [] })
    appendConversation(absent.agent.session)
    const noAdvisor = await absent.service.distill(absent.agent, { slug: 'no-advisor', mode: 'auto' })
    expect(noAdvisor.mode).toBe('raw_fallback')
    expect(noAdvisor.fallbackReason).toContain('advisor service is unavailable')
    expect(absent.adapter.requests).toHaveLength(0)

    const off = await setup({ advisor: true, script: [textResponse(JSON.stringify(VALID_ENVELOPE))] })
    appendConversation(off.agent.session)
    off.ctx.advisor.setSession(off.agent, 'off', 'coding')
    const stillUsesGlobal = await off.service.distill(off.agent, { slug: 'session-off', mode: 'auto' })
    expect(stillUsesGlobal.mode).toBe('llm')
    expect(off.adapter.requests).toHaveLength(1)
  })

  it('shares the advisor circuit breaker across distillation failures and advisor consults', async () => {
    const test = await setup({
      advisor: true,
      script: [
        textResponse(''),
        textResponse(''),
        textResponse('should not be consumed'),
      ],
    })
    appendConversation(test.agent.session)
    const first = await test.service.distill(test.agent, { slug: 'breaker-one', mode: 'auto' })
    expect(first.mode).toBe('raw_fallback')
    const second = await test.service.distill(test.agent, { slug: 'breaker-two', mode: 'auto' })
    expect(second.mode).toBe('raw_fallback')
    expect(test.adapter.requests).toHaveLength(2)
    const third = await test.service.distill(test.agent, { slug: 'breaker-three', mode: 'auto' })
    expect(third.mode).toBe('raw_fallback')
    expect(third.fallbackReason).toContain('circuit breaker open')
    expect(test.adapter.requests).toHaveLength(2)
    const consult = await test.ctx.advisor.consult(test.agent, { userRequested: true })
    expect(consult.ok).toBe(false)
    expect(consult.code).toBe('advisor_unavailable')
    expect(test.adapter.requests).toHaveLength(2)
  })

  it('drops wasted tool pairs and distill/self tools from LLM evidence', async () => {
    const test = await setup({
      advisor: true,
      contextWaste: true,
      script: [textResponse(JSON.stringify(VALID_ENVELOPE))],
    })
    const callId = brandString<ToolCallId>('wasted-bash')
    const markId = brandString<ToolCallId>('mark-call')
    const distillId = brandString<ToolCallId>('distill-call')
    const session = test.agent.session
    session.append('user/message', userMessage('Keep the useful work'), { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: assistantMessage([
        { type: 'text', text: 'trying paths' },
        toolCall(callId, 'bash', '{"command":"wasted-command"}'),
        toolCall(markId, 'mark_context_wasted', '{"recent":1}'),
        toolCall(distillId, 'workflow_distill', '{"slug":"noise"}'),
      ]),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{"command":"wasted-command"}' })
    const wasted = session.append('tool/result', {
      turn: 1,
      step: 1,
      message: toolResultMessage(callId, 'WASTED-OUTPUT-SECRET'),
    }, { surfaceOp: 'append' })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: toolResultMessage(markId, 'marked'),
    }, { surfaceOp: 'append' })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: toolResultMessage(distillId, 'SELF-DISTILL-OUTPUT'),
    }, { surfaceOp: 'append' })
    await test.ctx.contextWaste.mark(session, { ids: [String(wasted.seq)], reason: 'dead end' })
    const result = await test.service.distill(test.agent, { slug: 'evidence-clean', mode: 'auto' })
    expect(result.mode).toBe('llm')
    expect(result.droppedWasted).toBe(1)
    const promptText = test.adapter.requests[0]?.messages[0]?.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('') ?? ''
    expect(promptText).toContain('Keep the useful work')
    expect(promptText).not.toContain('WASTED-OUTPUT-SECRET')
    expect(promptText).not.toContain('wasted-command')
    expect(promptText).not.toContain('SELF-DISTILL-OUTPUT')
    expect(promptText).not.toContain('mark_context_wasted')
    expect(promptText).not.toContain('workflow_distill')
  })

  it('allows same-cwd and shared-workspace sessions but rejects unrelated or missing sessions', async () => {
    const test = await setup()
    appendConversation(test.agent.session, { userText: 'Caller work' })
    const sameCwdId = brandString<SessionId>('same-cwd')
    const otherCwdId = brandString<SessionId>('other-cwd')
    const sameCwd = await createDetachedSession(test.ctx, { id: sameCwdId, meta: { cwd: test.root } })
    appendConversation(sameCwd, { userText: 'Peer work' })
    const otherCwd = await createDetachedSession(test.ctx, { id: otherCwdId, meta: { cwd: join(test.root, 'other') } })
    appendConversation(otherCwd, { userText: 'Workspace work' })
    installSessionQuery(test.ctx, new Map<SessionId, Session>([
      [sameCwdId, sameCwd],
      [otherCwdId, otherCwd],
    ]))
    const same = await test.service.distill(test.agent, { slug: 'same', sessions: [String(sameCwdId)], mode: 'raw' })
    expect(same.sources).toEqual([String(sameCwdId)])
    expect(same.phases).toBe(1)
    await expect(test.service.distill(test.agent, { slug: 'denied', sessions: [String(otherCwdId)], mode: 'raw' }))
      .rejects.toMatchObject({ code: 'distill_source_forbidden' })
    const missingId = brandString<SessionId>('missing-session')
    await expect(test.service.distill(test.agent, { slug: 'missing', sessions: [String(missingId)], mode: 'raw' }))
      .rejects.toMatchObject({ code: 'distill_source_not_found' })
    installWorkspaceRegistry(test.ctx, [test.agent.id, otherCwdId])
    const shared = await test.service.distill(test.agent, { slug: 'shared', sessions: [String(otherCwdId)], mode: 'raw' })
    expect(shared.sources).toEqual([String(otherCwdId)])
  })

  it('publishes through ctx.fs under the session sandbox policy', async () => {
    const readOnly = await setup({ sandbox: 'read-only' })
    appendConversation(readOnly.agent.session)
    await expect(readOnly.service.distill(readOnly.agent, { slug: 'blocked', mode: 'raw' }))
      .rejects.toMatchObject({ code: 'distill_write_failed' })
    expect(existsSync(join(readOnly.root, 'workflows', 'blocked-draft'))).toBe(false)

    const write = await setup({ sandbox: 'workspace-write' })
    appendConversation(write.agent.session)
    setSandboxMode(write.agent.session, 'read-only')
    await expect(write.service.distill(write.agent, { slug: 'session-blocked', mode: 'raw' }))
      .rejects.toMatchObject({ code: 'distill_write_failed' })
    expect(existsSync(join(write.root, 'workflows', 'session-blocked-draft'))).toBe(false)
    setSandboxMode(write.agent.session, 'workspace-write')
    const allowed = await write.service.distill(write.agent, { slug: 'allowed', mode: 'raw' })
    expect(allowed.mode).toBe('raw')
    expect(existsSync(join(write.root, 'workflows', 'allowed-draft', 'workflow.md'))).toBe(true)
  })

  it('registers /workflow save and runs raw and LLM modes as background jobs', async () => {
    const test = await setup({
      commands: true,
      jobs: true,
      advisor: true,
      script: [textResponse(JSON.stringify(VALID_ENVELOPE))],
    })
    appendConversation(test.agent.session)
    const executed = await test.ctx.commands.execute(
      test.agent,
      '/workflow save command-demo --raw',
      [],
      new AbortController().signal,
    )
    expect(executed?.result.kind).toBe('success')
    expect(executed?.result.text).toContain('command-demo-draft')
    const jobs = test.ctx.jobs.list(test.agent.id).filter(job => job.kind === 'workflow-distill')
    expect(jobs).toHaveLength(1)
    const job = jobs[0]
    if (job === undefined) throw new Error('expected background job')
    const settled = await test.ctx.jobs.wait(job.id, 5000, test.agent.id)
    expect(settled.status).toBe('completed')
    const read = test.ctx.jobs.read(job.id, test.agent.id)
    expect(read.result).toContain('command-demo-draft')
    expect(existsSync(join(test.root, 'workflows', 'command-demo-draft', 'workflow.md'))).toBe(true)

    const llmExecution = await test.ctx.commands.execute(
      test.agent,
      '/workflow save command-llm --from current --focus "keep gates"',
      [],
      new AbortController().signal,
    )
    expect(llmExecution?.result.kind).toBe('success')
    const allJobs = test.ctx.jobs.list(test.agent.id).filter(item => item.kind === 'workflow-distill')
    const llmJob = allJobs.find(item => item.id !== job.id)
    expect(llmJob).toBeDefined()
    if (llmJob === undefined) throw new Error('expected second background job')
    const llmSettled = await test.ctx.jobs.wait(llmJob.id, 5000, test.agent.id)
    expect(llmSettled.status).toBe('completed')
    const llmRead = test.ctx.jobs.read(llmJob.id, test.agent.id)
    expect(llmRead.result).toContain('"mode":"llm"')
    expect(test.adapter.requests).toHaveLength(1)
    const promptText = test.adapter.requests[0]?.messages[0]?.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('') ?? ''
    expect(promptText).toContain('User distillation focus / scope: keep gates')
    expect(promptText).toContain(`Source sessions (1): \`${String(test.agent.id)}\``)

    const usage = await test.ctx.commands.execute(test.agent, '/workflow', [], new AbortController().signal)
    expect(usage?.result.kind).toBe('error')
    expect(usage?.result.text).toContain('Usage: /workflow save')
    const bad = await test.ctx.commands.execute(test.agent, '/workflow save Bad_Slug --raw', [], new AbortController().signal)
    expect(bad?.result.kind).toBe('error')
    expect(bad?.result.text).toContain('distill_bad_slug')
    const duplicate = await test.ctx.commands.execute(test.agent, '/workflow save command-demo --raw', [], new AbortController().signal)
    expect(duplicate?.result.kind).toBe('error')
    expect(duplicate?.result.text).toContain('distill_exists')
  })

  it('cancels an in-flight /workflow save job without publishing a draft', async () => {
    const test = await setup({
      commands: true,
      jobs: true,
      advisor: true,
      script: ['hang'],
    })
    appendConversation(test.agent.session)
    const executed = await test.ctx.commands.execute(
      test.agent,
      '/workflow save cancel-demo',
      [],
      new AbortController().signal,
    )
    expect(executed?.result.kind).toBe('success')
    const job = test.ctx.jobs.list(test.agent.id).find(item => item.kind === 'workflow-distill')
    if (job === undefined) throw new Error('expected background distill job')
    const killed = test.ctx.jobs.kill(job.id, test.agent.id, 'stop now')
    expect(killed).toBe('requested')
    const settled = await test.ctx.jobs.wait(job.id, 5000, test.agent.id)
    expect(settled.status).toBe('killed')
    expect(existsSync(join(test.root, 'workflows', 'cancel-demo-draft'))).toBe(false)
  })
})
