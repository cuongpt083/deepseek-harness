import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUnpublishedSession, MemorySessionDataService, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import GraphWorkflowService from '@deepseek-ai/dsh-graph-workflow'
import { brandString as brandCallId } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as toolGraphWorkflow from '../src/index.ts'

const signal = new AbortController().signal

async function setup(enabled: boolean, config: { maxResultChars?: number } = {}): Promise<{
  ctx: Context
  agent: Agent
  injected: UserMessage[]
  steered: UserMessage[]
  root: string
  toolFiber: Awaited<ReturnType<Context['plugin']>>
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tool-graph-workflow-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const dir = join(root, 'workflows', 'demo')
  await mkdir(join(dir, 'steps'), { recursive: true })
  await writeFile(join(dir, 'workflow.md'), '---\nstart: "[[start]]"\nname: demo\ndescription: demo\n---\n')
  await writeFile(join(dir, 'steps', 'start.md'), '---\ntype: task\n---\nDo work.\n\n## Next\n- [[end]]\n')
  await writeFile(join(dir, 'steps', 'end.md'), '---\ntype: end\n---\nDone.\n')
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(GraphWorkflowService, {
    enabled,
    workflowsRoot: 'workflows',
    maxTurns: 50,
    maxRejections: 3,
    strict: false,
    defaultMaxEvents: 1000,
    defaultMaxAttempts: 10,
    defaultStepTimeoutSeconds: 0,
    skillBundleSubdir: 'workflows',
  })
  const toolFiber = await ctx.plugin(toolGraphWorkflow, { toolName: 'workflow_run', maxResultChars: config.maxResultChars ?? 50_000 })
  const session = await createUnpublishedSession(ctx, {
    id: brandString<SessionId>('tool-agent'),
    meta: { cwd: root },
  })
  const injected: UserMessage[] = []
  const steered: UserMessage[] = []
  const agent: Agent = {
    id: session.id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'running',
    ctx,
    followup: () => {},
    steer: (message) => { steered.push(message) },
    inject: (message) => { injected.push(message) },
    send: () => {},
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  return { ctx, agent, injected, steered, root, toolFiber }
}

function runTool(
  ctx: Context,
  agent: Agent,
  name: string,
  args: unknown,
): ReturnType<typeof executeToolFixture> {
  return executeToolFixture(ctx, {
    signal,
    callId: brandCallId<ToolCallId>('call-1'),
    name,
    arguments: args,
    agent,
  })
}

function run(ctx: Context, agent: Agent, args: unknown): ReturnType<typeof executeToolFixture> {
  return runTool(ctx, agent, 'workflow_run', args)
}

function textOf(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

describe('dsh-tool-graph-workflow', () => {
  it('registers no tool while the capability is disabled', async () => {
    const test = await setup(false)
    expect(test.ctx.tools.get('workflow_run')).toBeUndefined()
    expect(test.ctx.tools.get('workflow_distill')).toBeUndefined()
  })

  it('starts, reports status, rejects a second start, and cancels through the tool', async () => {
    const test = await setup(true)
    expect(test.ctx.tools.get('workflow_run')).toBeDefined()
    const missing = await run(test.ctx, test.agent, { action: 'start' })
    expect(missing.isError).toBe(true)
    expect(missing.content.map(block => block.type === 'text' ? block.text : '').join('')).toContain('ref is required')

    const status = await run(test.ctx, test.agent, { action: 'status' })
    expect(status.isError).toBe(false)
    const started = await run(test.ctx, test.agent, { action: 'start', ref: 'demo', input: { x: 1 } })
    expect(started.isError).toBe(false)
    expect(test.injected).toHaveLength(1)
    const prompt = test.injected[0]?.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(prompt).toContain('Workflow: demo')
    expect(prompt).toContain('Do work.')

    const again = await run(test.ctx, test.agent, { action: 'start', ref: 'demo' })
    expect(again.isError).toBe(true)
    expect(again.content.map(block => block.type === 'text' ? block.text : '').join('')).toContain('still active')

    const cancelled = await run(test.ctx, test.agent, { action: 'cancel', reason: 'stop now' })
    expect(cancelled.isError).toBe(false)
    expect(test.ctx.graphWorkflows.status(test.agent).binding).toBeNull()
    expect(test.ctx.graphWorkflows.status(test.agent).run?.status).toBe('cancelled')
  })

  it('queues human answers through the tool and reports them without an open run as errors', async () => {
    const test = await setup(true)
    const noRun = await run(test.ctx, test.agent, { action: 'human_answer', input: 'answer' })
    expect(noRun.isError).toBe(true)
    const started = await run(test.ctx, test.agent, { action: 'start', ref: 'demo' })
    expect(started.isError).toBe(false)
    const empty = await run(test.ctx, test.agent, { action: 'human_answer' })
    expect(empty.isError).toBe(true)
    const answered = await run(test.ctx, test.agent, { action: 'human_answer', input: 'yes' })
    expect(answered.isError).toBe(false)
    const queued = test.ctx.graphWorkflows.status(test.agent).run?.humanAnswers
    expect(queued?.[0]?.answer).toBe('yes')
    expect(queued?.[0]?.receivedSeq).toBeTypeOf('number')
  })

  it('truncates rendered results to maxResultChars', async () => {
    const test = await setup(true, { maxResultChars: 48 })
    const result = await run(test.ctx, test.agent, { action: 'status' })
    expect(result.isError).toBe(false)
    const text = result.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(text.startsWith('workflow_run status completed.\n')).toBe(true)
    expect(text).toContain('… [truncated:')
    expect(text.split('\n… [truncated:')[0]?.length).toBe(48)
  })

  it('distills the calling session into a draft through workflow_distill without starting a run', async () => {
    const test = await setup(true)
    expect(test.ctx.tools.get('workflow_distill')).toBeDefined()
    const seedCallId = brandCallId<ToolCallId>('seed-call')
    test.agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Inspect the repository' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    test.agent.session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: createAssistantMessage({
        content: [
          { type: 'text', text: 'checking files' },
          { type: 'tool-call', id: seedCallId, name: 'bash', arguments: '{"command":"ls"}' },
        ],
        source: { provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    test.agent.session.append('tool/call', {
      turn: 1, step: 1, callId: seedCallId, name: 'bash', arguments: '{"command":"ls"}',
    })
    test.agent.session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: seedCallId,
        content: [{ type: 'text', text: 'file list' }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })

    const result = await runTool(test.ctx, test.agent, 'workflow_distill', { slug: 'weekly', mode: 'raw' })
    expect(result.isError).toBe(false)
    const rendered = textOf(result)
    expect(rendered).toContain('"ref": "weekly-draft"')
    expect(rendered).toContain('"mode": "raw"')
    expect(rendered).toContain('Review DISTILL_NOTES.md')
    expect(await readFile(join(test.root, 'workflows', 'weekly-draft', 'workflow.md'), 'utf8'))
      .toContain('name: weekly-draft')
    expect(existsSync(join(test.root, 'workflows', 'weekly-draft', 'DISTILL_NOTES.md'))).toBe(true)
    const listed = await test.ctx.graphWorkflows.list(test.agent)
    expect(listed.some(item => item.ref === 'weekly-draft' && item.valid)).toBe(true)
    expect(test.ctx.graphWorkflows.status(test.agent).binding).toBeNull()
    expect(test.ctx.graphWorkflows.status(test.agent).run).toBeNull()

    const bad = await runTool(test.ctx, test.agent, 'workflow_distill', { slug: 'Bad Slug', mode: 'raw' })
    expect(bad.isError).toBe(true)
    expect(textOf(bad)).toContain('distill_bad_slug')
    const duplicate = await runTool(test.ctx, test.agent, 'workflow_distill', { slug: 'weekly', mode: 'raw' })
    expect(duplicate.isError).toBe(true)
    expect(textOf(duplicate)).toContain('distill_exists')
  })
})

describe('tool-graph-workflow live settings', () => {
  it('applies maxResultChars changes to the next tool call', async () => {
    const { ctx, agent, toolFiber } = await setup(true)
    const config = toolFiber.effectiveConfig as import('../src/index.ts').Config
    updateVolatile(config.maxResultChars, createVolatile(24))
    toolFiber.ctx.emit('loader/volatile-update', [['maxResultChars']])
    const result = await runTool(ctx, agent, 'workflow_run', { action: 'status' })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    const text = result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
    expect(text.length).toBeLessThanOrEqual(24 + 60)
    expect(text).toContain('[truncated:')
  })
})
