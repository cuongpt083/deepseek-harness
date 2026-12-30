import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import GraphWorkflowService from '../src/index.ts'
import type { GraphWorkflowConfigInput as Config } from '../src/index.ts'

export type Script = ConstructorParameters<typeof MockAdapter>[0]

export async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  return root
}

export async function writeBundle(root: string, slug: string, files: Record<string, string>): Promise<void> {
  const dir = join(root, 'workflows', slug)
  await mkdir(join(dir, 'steps'), { recursive: true })
  await writeFile(join(dir, 'workflow.md'), files['workflow.md'] ?? '')
  for (const [name, content] of Object.entries(files)) {
    if (name === 'workflow.md') continue
    await writeFile(join(dir, 'steps', `${name}.md`), content)
  }
}

export const SIMPLE_WORKFLOW = {
  'workflow.md': '---\nstart: "[[start]]"\nname: demo\ndescription: demo workflow\n---\n# Demo',
  'start': '---\ntype: task\ntitle: Work\n---\nDo the work.\n\n## Next\n- [[end]]\n',
  'end': '---\ntype: end\ntitle: End\n---\nFinish.\n',
}

export const SCHEMA_WORKFLOW = {
  'workflow.md': '---\nstart: "[[start]]"\nname: schema\ndescription: schema workflow\n---\n# Schema',
  'start': `---
type: task
title: Work
---
Do the work.

## Next
- [[end]]

## Output
\`\`\`json
{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"],"additionalProperties":false}
\`\`\``,
  'end': '---\ntype: end\ntitle: End\n---\nFinish.\n',
}

export interface LoopHarness {
  ctx: Context
  adapter: MockAdapter
  agent: Agent
  root: string
  service: GraphWorkflowService
  serviceFiber: Awaited<ReturnType<Context['plugin']>>
}

export async function loopHarness(
  script: Script,
  config: Config = {},
  rootPath?: string,
): Promise<LoopHarness> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const root = rootPath ?? await tempRoot('dsh-graph-workflow-')
  await mountAgentLoopTestDependencies(ctx)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.use(AgentLoop, {})
  const serviceFiber = await ctx.use(GraphWorkflowService, {
    enabled: true,
    workflowsRoot: 'workflows',
    maxTurns: 50,
    maxRejections: 3,
    strict: false,
    defaultMaxEvents: 1000,
    defaultMaxAttempts: 10,
    defaultStepTimeoutSeconds: 0,
    skillBundleSubdir: 'workflows',
    ...config,
  })
  const id = brandString<SessionId>(`graph-${Math.random().toString(36).slice(2)}`)
  const agent = await createTestAgent(ctx, id, { provider: 'mock', model: 'mock' }, { cwd: root })
  return { ctx, adapter, agent, root, service: ctx.graphWorkflows, serviceFiber }
}

export function jsonResponse(value: unknown): ReturnType<typeof textResponse> {
  return textResponse(`\`\`\`json\n${JSON.stringify(value)}\n\`\`\``)
}
