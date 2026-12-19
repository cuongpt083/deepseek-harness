/** The Anthropic OAuth bundle manifest, patch row closure, and ownership split from base and web-app. */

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

const EXPECTED_ROWS = ['llm-anthropic-oauth', 'ui-settings-anthropic-oauth'] as const
const EXPECTED_DEPENDENCIES = [
  '@deepseek-ai/dsh-llm-anthropic-oauth',
  '@deepseek-ai/dsh-llm-patcher',
  '@deepseek-ai/dsh-client-ui-settings-anthropic-oauth',
] as const

describe('dsh-anthropic-oauth-bundle', () => {
  it('declares a parseable patch and depends on every mounted package plus the patcher engine', () => {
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
    for (const dependency of EXPECTED_DEPENDENCIES) expect(manifest.dependencies).toHaveProperty(dependency)
    for (const row of rows) expect(row.disabled).toBeUndefined()
  })

  it('keeps every plugin row and dependency outside the base and web-app bundles and default runtime', () => {
    const ids = new Set<string>(EXPECTED_ROWS)
    const baseRows = rowsOf(resolve(repo, 'packages/bundle/base/cordis.patch.yml'))
    const webRows = rowsOf(resolve(repo, 'packages/bundle/web-app/cordis.patch.yml'))
    expect(baseRows.filter(row => ids.has(row.id ?? ''))).toEqual([])
    expect(webRows.filter(row => ids.has(row.id ?? ''))).toEqual([])
    const baseDeps = (JSON.parse(readFileSync(resolve(repo, 'packages/bundle/base/package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies
    const webDeps = (JSON.parse(readFileSync(resolve(repo, 'packages/bundle/web-app/package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies
    for (const name of EXPECTED_DEPENDENCIES) {
      expect(baseDeps).not.toHaveProperty(name)
      expect(webDeps).not.toHaveProperty(name)
    }
    const runtimeDeps = (JSON.parse(readFileSync(resolve(repo, 'python/sdk-runtime/package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies
    for (const name of EXPECTED_DEPENDENCIES) expect(runtimeDeps).not.toHaveProperty(name)
  })
})
