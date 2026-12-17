import { mkdtemp, symlink, unlink, writeFile } from 'node:fs/promises'
import { rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createMessage } from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import {
  collectEvidencePack,
  recentVerificationCommands,
  collectManifest,
  isPathInsideRoot,
  isVerificationCommand,
  parsePorcelainV2,
  runEvidenceCommand,
  truncateWithMarker,
} from '../src/evidence.ts'
import { resolveAdvisorConfig } from '../src/config.ts'
import { manifestsEqual } from '../src/policy.ts'

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  })
}

async function initRepo(): Promise<string> {
  const dir = await tempDir('dsh-advisor-git-')
  git(dir, 'init', '-q')
  await writeFile(join(dir, 'tracked.txt'), 'base\n')
  git(dir, 'add', 'tracked.txt')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

async function subprocessContext(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LocalSubprocessRuntime)
  return ctx
}

describe('evidence helpers', () => {
  it('marks truncation with exact omitted count and checks root containment', () => {
    const result = truncateWithMarker('abcdef', 4)
    expect(result.truncated).toBe(true)
    expect(result.omitted).toBe(2)
    expect(result.text).toContain('2 characters omitted')
    expect(isPathInsideRoot('/tmp/root', 'a/b.ts')).toBe(true)
    expect(isPathInsideRoot('/tmp/root', '../outside')).toBe(false)
    expect(isPathInsideRoot('/tmp/root', '/etc/passwd')).toBe(false)
  })

  it('recognises verification commands and parses porcelain v2 entries', () => {
    expect(isVerificationCommand('pnpm test')).toBe(true)
    expect(isVerificationCommand('pnpm run typecheck')).toBe(true)
    expect(isVerificationCommand('cat package.json')).toBe(false)
    expect(parsePorcelainV2('? a.txt\n1 .M N... 100644 100644 100644 abc abc a.txt\n')).toEqual([
      { path: 'a.txt', deleted: false },
      { path: 'a.txt', deleted: false },
    ])
    expect(parsePorcelainV2('1 .M S..U 160000 160000 160000 abc abc submodule\n')).toBeUndefined()
    expect(parsePorcelainV2('u UU N... 100644 100644 100644 100644 abc def conflict\n')).toEqual([
      { path: 'conflict', deleted: false },
    ])
  })
})

describe('manifest and evidence collection (AC-15, AC-25, AC-30)', () => {
  it('collects clean {}, untracked, deleted, and unknown symlink manifests', async () => {
    const ctx = await subprocessContext()
    const root = await initRepo()
    const config = resolveAdvisorConfig({ preset: '', evidence_command_timeout_seconds: 6 })
    const clean = await collectManifest(ctx, config, undefined, root)
    expect(clean.manifest).not.toBe('unknown')
    if (clean.manifest !== 'unknown') {
      expect(clean.manifest.head).toMatch(/^[0-9a-f]{40}$/)
      expect(clean.manifest.paths).toEqual({})
    }
    await writeFile(join(root, 'new.txt'), 'new\n')
    const untracked = await collectManifest(ctx, config, undefined, root)
    if (untracked.manifest !== 'unknown' && untracked.manifest.paths !== 'unknown') {
      expect(Object.keys(untracked.manifest.paths)).toEqual(['new.txt'])
      expect(untracked.manifest.paths['new.txt']).toMatch(/^[0-9a-f]{40}$/)
    } else {
      throw new Error('expected known manifest')
    }
    await unlink(join(root, 'tracked.txt'))
    const deleted = await collectManifest(ctx, config, undefined, root)
    if (deleted.manifest !== 'unknown' && deleted.manifest.paths !== 'unknown') {
      expect(deleted.manifest.paths['tracked.txt']).toBe('deleted')
    } else {
      throw new Error('expected known manifest')
    }
    await writeFile(join(root, 'real.txt'), 'x')
    await symlink(join(root, 'real.txt'), join(root, 'link.txt'))
    const linked = await collectManifest(ctx, config, undefined, root)
    expect(linked.manifest !== 'unknown' && linked.manifest.paths === 'unknown').toBe(true)
    await unlink(join(root, 'link.txt'))
    const limited = await collectManifest(ctx, resolveAdvisorConfig({ preset: '', evidence_manifest_max_paths: 1 }), undefined, root)
    expect(limited.manifest !== 'unknown' && limited.manifest.paths === 'unknown').toBe(true)
    expect(manifestsEqual(clean.manifest, clean.manifest)).toBe(true)
  })

  it('truncates large diffs/files with explicit markers and reports unavailable commands (AC-15, AC-25)', async () => {
    const ctx = await subprocessContext()
    const root = await initRepo()
    const deps = new Context()
    onTestFinished(async () => { await deps.fiber.dispose() })
    await mountAgentLoopTestDependencies(deps)
    await deps.plugin(LocalSubprocessRuntime)
    const session = await createLiveSession(deps, { id: SessionId('evidence-session'), meta: { cwd: root } })
    const config = resolveAdvisorConfig({
      preset: '',
      evidence_total_max_chars: 5000,
      evidence_diff_file_max_chars: 100,
      evidence_diff_file_count: 12,
      evidence_user_file_max_chars: 100,
      evidence_user_files_total_max_chars: 500,
      evidence_command_timeout_seconds: 1,
    })
    const large = 'x'.repeat(900)
    await writeFile(join(root, 'large.txt'), large)
    await writeFile(join(root, 'large2.txt'), 'y'.repeat(900))
    await writeFile(join(root, 'small.txt'), 'small requested content')
    const pack = await collectEvidencePack(ctx, config, {
      session,
      root,
      writtenFiles: ['large.txt'],
      requestedFiles: ['large.txt', 'large2.txt'],
    })
    expect(pack.truncatedFiles).toContain('large.txt')
    expect(pack.truncatedFiles).toContain('large2.txt')
    expect(pack.coveredFiles).toEqual([])
    expect(pack.text).toContain('truncated:')
    expect(pack.text).toContain('large.txt')
    // Untracked small file full content with a budget that allows it is covered.
    const smallPack = await collectEvidencePack(ctx, resolveAdvisorConfig({
      preset: '',
      evidence_total_max_chars: 5000,
      evidence_user_file_max_chars: 1000,
      evidence_user_files_total_max_chars: 5000,
    }), {
      session,
      root,
      writtenFiles: [],
      requestedFiles: ['small.txt'],
    })
    expect(smallPack.coveredFiles).toContain('small.txt')
    expect(smallPack.text).toContain('small requested content')
  })

  it('reports evidence_unavailable when the subprocess service is unavailable or a command times out', async () => {
    const noSubprocess = new Context()
    onTestFinished(async () => { await noSubprocess.fiber.dispose() })
    await mountAgentLoopTestDependencies(noSubprocess)
    const session = await createLiveSession(noSubprocess, { id: SessionId('no-subprocess') })
    const pack = await collectEvidencePack(noSubprocess, resolveAdvisorConfig({ preset: '' }), {
      session,
      root: '/tmp',
      writtenFiles: [],
      requestedFiles: [],
    })
    expect(pack.text).toContain('evidence_unavailable')
    expect(pack.unavailable.length).toBeGreaterThan(0)

    const ctx = await subprocessContext()
    const timed = await runEvidenceCommand(
      ctx,
      undefined,
      [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
      process.cwd(),
      50,
    )
    expect(timed.ok).toBe(false)
    expect(timed.reason).toBe('timeout')
  })

  it('extracts recent verification commands and failing exit codes', async () => {
    const deps = new Context()
    onTestFinished(async () => { await deps.fiber.dispose() })
    await mountAgentLoopTestDependencies(deps)
    const session = await createLiveSession(deps, { id: SessionId('verify-session') })
    const callId = brandString<ToolCallId>('c1')
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{"command":"pnpm test"}' })
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'tool',
        source: { kind: 'tool', callId },
        toolCallId: callId,
        content: [{ type: 'text', text: 'line1\nline2\nExit code: 1' }],
      }),
    }, { surfaceOp: 'append' })
    const shellCall = brandString<ToolCallId>('c2')
    session.append('tool/call', { turn: 1, step: 2, callId: shellCall, name: 'bash', arguments: '{"command":"pnpm run typecheck"}' })
    session.append('tool/result', {
      turn: 1,
      step: 2,
      message: createMessage({
        role: 'tool',
        source: { kind: 'tool', callId: shellCall },
        toolCallId: shellCall,
        content: [{ type: 'text', text: 'type error\n[exit code: 2]' }],
      }),
    }, { surfaceOp: 'append' })
    const records = recentVerificationCommands(session.snapshotEvents(), 2)
    expect(records).toHaveLength(2)
    expect(records[0]?.command).toBe('pnpm test')
    expect(records[0]?.exitCode).toBe(1)
    expect(records[0]?.tail).toContain('line2')
    expect(records[1]).toMatchObject({ command: 'pnpm run typecheck', exitCode: 2 })
    expect(records[1]?.tail).toContain('[exit code: 2]')
  })
})
