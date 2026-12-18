import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  computeGraphHash,
  definitionOf,
  parseWorkflowBundle,
} from '../src/format.ts'
import {
  listGraphWorkflows,
  parseGraphRef,
  resolveGraphWorkflow,
  mintGraphRunId,
} from '../src/registry.ts'
import GraphWorkflowService from '../src/index.ts'

const WORKFLOW = `---
start: "[[start]]"
name: demo
description: demo workflow
max_events: 50
---
# Demo`

const TASK = (body: string, next = '- [[end]]') => `---
type: task
title: Work
max_attempts: 3
on_fail: abort
---
${body}

## Next
${next}
`

const END = `---
type: end
title: End
---
Done.
`

const DECISION = (extra = '', output = '```json\n{"type":"object","properties":{"route":{"type":"string","enum":["a","b"]},"reason":{"type":"string"}},"required":["route","reason"],"additionalProperties":false}\n```') => `---
type: decision
title: Choose
---
Pick a branch.

## Next
- [[a]] — when: first
- [[b]] — when: second

## Output
${output}
${extra}`

const A = TASK('A')
const B = TASK('B')

const LINES = (...lines: string[]): string => `${lines.join('\n')}\n`

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  return root
}

async function writeBundle(root: string, slug: string, files: Record<string, string>): Promise<string> {
  const dir = join(root, slug)
  const steps = join(dir, 'steps')
  await mkdir(steps, { recursive: true })
  await writeFile(join(dir, 'workflow.md'), files['workflow.md'] ?? '')
  for (const [name, content] of Object.entries(files)) {
    if (name === 'workflow.md') continue
    await writeFile(join(steps, name), content)
  }
  return dir
}

describe('graph workflow format and validation', () => {
  it('parses a valid bundle and computes a stable graph hash that excludes prose', () => {
    const bundle = parseWorkflowBundle(WORKFLOW, {
      start: TASK('start prose'),
      a: A,
      b: B,
      end: END,
    })
    expect(bundle.errors).toEqual([])
    expect(bundle.name).toBe('demo')
    expect(bundle.maxEvents).toBe(50)
    expect(bundle.steps['start']?.maxAttempts).toBe(3)
    expect(bundle.steps['start']?.onFail).toBe('abort')
    expect(bundle.steps['start']?.edges).toEqual([{ to: 'end' }])
    const hash = computeGraphHash(definitionOf(bundle))
    const changedProse = parseWorkflowBundle(WORKFLOW, {
      start: TASK('much different prose'),
      a: A,
      b: B,
      end: END,
    })
    expect(computeGraphHash(definitionOf(changedProse))).toBe(hash)
    const changedEdge = parseWorkflowBundle(WORKFLOW, {
      start: TASK('start prose', '- [[end]] — when: changed'),
      a: A,
      b: B,
      end: END,
    })
    expect(computeGraphHash(definitionOf(changedEdge))).not.toBe(hash)
    expect(hash).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('reports every blocking bundle error', () => {
    const missingStart = parseWorkflowBundle('---\nname: broken\n---\n', { a: A })
    expect(missingStart.errors.join('\n')).toContain('missing start')

    const badStart = parseWorkflowBundle('---\nstart: "[[missing]]"\n---\n', { a: A })
    expect(badStart.errors.join('\n')).toContain('start step "missing" does not exist')

    const unknownType = parseWorkflowBundle(WORKFLOW, {
      start: TASK('s').replace('type: task', 'type: bogus'),
      end: END,
    })
    expect(unknownType.errors.join('\n')).toContain('unknown or missing step type')

    const badOnFail = parseWorkflowBundle(WORKFLOW, {
      start: TASK('s').replace('on_fail: abort', 'on_fail: explode'),
      end: END,
    })
    expect(badOnFail.errors.join('\n')).toContain('on_fail must be')

    const badSchemaSyntax = parseWorkflowBundle(WORKFLOW, {
      start: TASK('s').replace('## Next', '## Output\n```json\n{"type":\n```\n\n## Next'),
      end: END,
    })
    expect(badSchemaSyntax.errors.join('\n')).toContain('invalid Output JSON schema')

    const badSchemaType = parseWorkflowBundle(WORKFLOW, {
      start: TASK('s').replace('## Next', '## Output\n```json\n{"type":"nonsense"}\n```\n\n## Next'),
      end: END,
    })
    expect(badSchemaType.errors.join('\n')).toContain('output schema.type is invalid')

    const badEdge = parseWorkflowBundle(WORKFLOW, {
      start: TASK('s', '- [[ghost]]'),
      end: END,
    })
    expect(badEdge.errors.join('\n')).toContain('edge target "ghost" does not exist')

    const endEdge = parseWorkflowBundle(WORKFLOW, {
      start: TASK('s'),
      end: `${END}\n## Next\n- [[start]]\n`,
    })
    expect(endEdge.errors.join('\n')).toContain('end step must not have outgoing edges')

    const decisionOne = parseWorkflowBundle(WORKFLOW, {
      start: LINES('---', 'type: decision', '---', 'Pick.', '', '## Next', '- [[a]]', '', '## Output',
        '```json', '{"type":"object","properties":{"route":{"type":"string","enum":["a"]}}}', '```'),
      a: A,
      end: END,
    })
    expect(decisionOne.errors.join('\n')).toContain('decision step requires at least 2 edges')

    const decisionEnumMismatch = parseWorkflowBundle(WORKFLOW, {
      start: DECISION('', '```json\n{"type":"object","properties":{"route":{"type":"string","enum":["a","ghost"]}}}\n```'),
      a: A,
      b: B,
      end: END,
    })
    expect(decisionEnumMismatch.errors.join('\n')).toContain('route enum value "ghost" is not an edge target')

    const parallelOne = parseWorkflowBundle(WORKFLOW, {
      start: LINES('---', 'type: parallel', '---', 'Fan out.', '', '## Next', '- [[a]]'),
      a: A,
      end: END,
    })
    expect(parallelOne.errors.join('\n')).toContain('parallel step requires at least 2 branches')
  })

  it('reports every non-blocking warning and promotes strict-only issues', () => {
    const bundle = parseWorkflowBundle(WORKFLOW, {
      start: LINES('---', 'type: decision', 'title: Choose', '---', 'Pick.', '', '## Next', '- [[a]]', '- [[b]] — when: second', '- [[shared]]'),
      a: A,
      b: B,
      shared: TASK('multi', '- [[a]] — when: x\n- [[b]] — when: y'),
      parallel: LINES('---', 'type: parallel', '---', 'Fan.', '', '## Next', '- [[a]]', '- [[b]]'),
      end: END,
      orphan: '---\ntype: task\n---\nNo edges.\n',
    })
    expect(bundle.errors).toEqual([])
    const text = bundle.warnings.join('\n')
    expect(text).toContain('has no when condition')
    expect(text).toContain('task step has multiple outgoing edges')
    expect(text).toContain('non-end step has no outgoing edges')
    expect(text).toContain('decision step has no output schema')
    expect(text).toContain('unreachable from start')
  })

  it('strict mode promotes missing decision schema and edge outside enum to errors', () => {
    const missingSchema = parseWorkflowBundle(WORKFLOW, {
      start: LINES('---', 'type: decision', '---', 'Pick.', '', '## Next', '- [[a]] — when: x', '- [[b]] — when: y'),
      a: A,
      b: B,
      end: END,
    }, { strict: true })
    expect(missingSchema.errors.join('\n')).toContain('decision step has no output schema')

    const outsideEnum = parseWorkflowBundle(WORKFLOW, {
      start: DECISION('', '```json\n{"type":"object","properties":{"route":{"type":"string","enum":["a"]}}}\n```'),
      a: A,
      b: B,
      end: END,
    }, { strict: true })
    expect(outsideEnum.errors.join('\n')).toContain('edge "b" is not in the route enum')
  })

  it('warns when two joins share one cycle', () => {
    const join1 = '---\ntype: join\n---\nJoin.\n\n## Next\n- [[j2]]\n'
    const join2 = '---\ntype: join\n---\nJoin.\n\n## Next\n- [[j1]]\n'
    const bundle = parseWorkflowBundle('---\nstart: "[[j1]]"\nname: joins\n---\n', { j1: join1, j2: join2 })
    expect(bundle.warnings.join('\n')).toContain('cycle contains multiple join steps')
  })
})

describe('graph workflow registry', () => {
  const options = (cwd: string) => ({
    cwd,
    workflowsRoot: 'workflows',
    skillBundleSubdir: 'workflows',
    strict: false,
    defaultMaxEvents: 1000,
    defaultMaxAttempts: 10,
  })

  it('parses refs and rejects invalid or hidden refs', () => {
    expect(parseGraphRef('demo')).toEqual({ kind: 'workspace', slug: 'demo' })
    expect(parseGraphRef('skill:alpha/demo')).toEqual({ kind: 'skill', skill: 'alpha', slug: 'demo' })
    for (const ref of ['', '..', '.hidden', 'a/b', 'skill:a', 'skill:a/b/c', 'skill:.a/b', 'skill:a/.b']) {
      expect(() => parseGraphRef(ref), ref).toThrow()
    }
  })

  it('lists workspace and skill bundles, keeps broken entries, and prefers workspace lookups', async () => {
    const root = await tempDir('dsh-graph-registry-')
    await writeBundle(join(root, 'workflows'), 'good', {
      'workflow.md': WORKFLOW,
      'start.md': TASK('start'),
      'end.md': END,
    })
    await writeBundle(join(root, 'workflows'), 'broken', {
      'workflow.md': '---\nname: broken\n---\n',
      'start.md': TASK('start'),
    })
    await mkdir(join(root, 'workflows', '.hidden'), { recursive: true })
    const listings = await listGraphWorkflows(options(root))
    expect(listings.map(item => item.ref)).toEqual(['broken', 'good'])
    expect(listings.find(item => item.ref === 'broken')?.valid).toBe(false)
    expect(listings.find(item => item.ref === 'broken')?.errors.join('\n')).toContain('missing start')
    const resolved = await resolveGraphWorkflow('good', options(root))
    expect(resolved.ref).toBe('good')
    expect(resolved.bundle.errors).toEqual([])
    await expect(resolveGraphWorkflow('missing', options(root))).rejects.toThrow('not_found')
  })

  it('lists skill bundles and resolves skill refs through the skill registry', async () => {
    const root = await tempDir('dsh-graph-skill-')
    const skillDir = join(root, 'skill-alpha')
    await mkdir(skillDir, { recursive: true })
    const skillFile = join(skillDir, 'SKILL.md')
    await writeFile(skillFile, '# skill')
    await writeBundle(join(skillDir, 'workflows'), 'flow', {
      'workflow.md': WORKFLOW,
      'start.md': TASK('start'),
      'end.md': END,
    })
    const skills = {
      list: async () => [{
        name: 'alpha',
        path: skillFile,
        description: 'alpha',
        invocation: { modelInvocable: true, userInvocable: true },
        source: 'project-dsh',
        provider: 'test',
      }],
      get: async (name: string) => name === 'alpha'
        ? {
          name: 'alpha',
          path: skillFile,
          description: 'alpha',
          content: '# skill',
          invocation: { modelInvocable: true, userInvocable: true },
          source: 'project-dsh',
          provider: 'test',
        }
        : undefined,
    }
    const opts = { ...options(root), skills }
    const listings = await listGraphWorkflows(opts)
    expect(listings.map(item => item.ref)).toEqual(['skill:alpha/flow'])
    const resolved = await resolveGraphWorkflow('skill:alpha/flow', opts)
    expect(resolved.ref).toBe('skill:alpha/flow')
    const fallback = await resolveGraphWorkflow('flow', opts)
    expect(fallback.ref).toBe('flow')
    expect(fallback.dir).toBe(join(skillDir, 'workflows', 'flow'))
  })

  it('mints distinct run ids concurrently', () => {
    const ids = new Set(Array.from({ length: 50 }, () => mintGraphRunId()))
    expect(ids.size).toBe(50)
  })
})


describe('graph workflow config (AC-03)', () => {
  it('fails load on invalid ranges and unsafe roots', () => {
    expect(() => new GraphWorkflowService(new Context(), GraphWorkflowService.Config({ maxTurns: 0 })))
      .toThrow(/maxTurns/)
    expect(() => new GraphWorkflowService(new Context(), GraphWorkflowService.Config({ maxRejections: 21 })))
      .toThrow(/maxRejections/)
    expect(() => new GraphWorkflowService(new Context(), GraphWorkflowService.Config({ workflowsRoot: '../outside' })))
      .toThrow(/workflowsRoot/)
    expect(() => new GraphWorkflowService(new Context(), GraphWorkflowService.Config({ skillBundleSubdir: 'a/b' })))
      .toThrow(/skillBundleSubdir/)
    expect(() => new GraphWorkflowService(new Context(), GraphWorkflowService.Config({ defaultStepTimeoutSeconds: -1 })))
      .toThrow(/defaultStepTimeoutSeconds/)
  })
})
