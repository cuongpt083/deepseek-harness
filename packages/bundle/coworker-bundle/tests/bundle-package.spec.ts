/** The coworker bundle manifest, patch row closure, and ownership split from base and web-app. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

interface Row {
  id?: string
  name?: string
  disabled?: boolean
}

interface Patch {
  insert?: Row[]
  id?: string
}

function rowsOf(path: string): Row[] {
  const parsed = parseEntryYaml(readFileSync(path, 'utf8')) as Patch[]
  return parsed.flatMap(patch => patch.insert ?? [])
}

const root = fileURLToPath(new URL('..', import.meta.url))
const repo = resolve(root, '../../..')

const EXPECTED_ROWS = [
  'graph-workflow', 'tool-graph-workflow', 'advisor', 'tool-advisor', 'advisor-driver',
  'cache-keepwarm', 'context-wasted', 'tool-context-wasted', 'context-optimizer', 'ui-settings-coworker',
] as const

describe('dsh-coworker-bundle', () => {
  it('declares a parseable patch and depends on every package its rows mount', () => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dsh?: { bundle?: { patch?: string } }
      dependencies?: Record<string, string>
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const rows = rowsOf(resolve(root, manifest.dsh!.bundle!.patch!))
    expect(rows.map(row => row.id).sort()).toEqual([...EXPECTED_ROWS].sort())
    for (const row of rows) {
      expect(row.name).toBeDefined()
      expect(manifest.dependencies).toHaveProperty(row.name!)
    }
    for (const row of rows) expect(row.disabled).toBeUndefined()
  })

  it('owns every coworker row and dependency outside the base and web-app bundles', () => {
    const coworkerIds = new Set<string>(EXPECTED_ROWS)
    const baseRows = rowsOf(resolve(repo, 'packages/bundle/base/cordis.patch.yml'))
    const webRows = rowsOf(resolve(repo, 'packages/bundle/web-app/cordis.patch.yml'))
    expect(baseRows.filter(row => coworkerIds.has(row.id ?? ''))).toEqual([])
    expect(webRows.filter(row => coworkerIds.has(row.id ?? ''))).toEqual([])
    const baseDeps = (JSON.parse(readFileSync(resolve(repo, 'packages/bundle/base/package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies
    for (const name of [
      '@deepseek-ai/dsh-advisor', '@deepseek-ai/dsh-advisor-driver', '@deepseek-ai/dsh-tool-advisor',
      '@deepseek-ai/dsh-graph-workflow', '@deepseek-ai/dsh-tool-graph-workflow',
      '@deepseek-ai/dsh-cache-keepwarm', '@deepseek-ai/dsh-context-wasted',
      '@deepseek-ai/dsh-tool-context-wasted', '@deepseek-ai/dsh-context-optimizer',
    ]) expect(baseDeps).not.toHaveProperty(name)
  })
})
