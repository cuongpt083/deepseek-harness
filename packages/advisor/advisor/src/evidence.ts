/**
 * Evidence collection for advisor consults: git status/diffs, requested files,
 * manifests, commit candidates, verification commands, and bounded truncation.
 * @module @deepseek-ai/dsh-advisor/evidence
 */

import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-subprocess'
import type { ResolvedAdvisorConfig } from './config.ts'
import type { AdvisorManifest } from './types.ts'

/** Result of one bounded subprocess command. */
export interface CommandResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly reason?: string
}

/** Inputs for one evidence pack collection. */
export interface EvidenceInputs {
  /** Session supplying event history and sandbox identity. */
  session: Session
  /** Project root directory. */
  root: string
  /** Files written by the executor in the current run scan. */
  writtenFiles: readonly string[]
  /** Files explicitly requested by the executor. */
  requestedFiles: readonly string[]
  /** Manifest collected before the reviewer call, when available. */
  manifestBefore?: AdvisorManifest
  /** Brainstorm consults read only executor-requested files. */
  brainstorm?: boolean
}

/** Collected evidence pack and coverage facts. */
export interface EvidencePack {
  /** Bounded model-visible evidence text. */
  text: string
  /** Files whose complete contents or diff were sent and survived truncation. */
  coveredFiles: string[]
  /** Files skipped or truncated by a bound. */
  truncatedFiles: string[]
  /** Unavailable evidence reasons. */
  unavailable: string[]
  /** Recent verification commands whose latest exit code is non-zero. */
  failingCommands: string[]
}

/** Truncation result carrying explicit omitted character count. */
export interface TruncatedText {
  text: string
  truncated: boolean
  omitted: number
}

/**
 * Cap text at a character bound with an explicit omitted-character marker.
 * @param text - source text.
 * @param maxChars - maximum retained characters.
 * @returns retained prefix, truncation flag, and omitted count.
 */
export function truncateWithMarker(text: string, maxChars: number): TruncatedText {
  if (maxChars <= 0) return { text: '', truncated: text.length > 0, omitted: text.length }
  if (text.length <= maxChars) return { text, truncated: false, omitted: 0 }
  const omitted = text.length - maxChars
  return {
    text: `${text.slice(0, maxChars)}\n… [truncated: ${omitted} characters omitted]`,
    truncated: true,
    omitted,
  }
}

/**
 * Whether a relative path stays inside the project root.
 * @param root - absolute project root.
 * @param path - relative or absolute candidate path.
 * @returns true when the candidate stays inside root.
 */
export function isPathInsideRoot(root: string, path: string): boolean {
  const resolvedRoot = resolve(root)
  const resolved = isAbsolute(path) ? resolve(path) : resolve(resolvedRoot, path)
  const rel = relative(resolvedRoot, resolved)
  return rel.length === 0 || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Run one argv command through ctx.subprocess under the session sandbox policy.
 * @param ctx - plugin context carrying optional subprocess and sandbox services.
 * @param session - optional session supplying sandbox identity.
 * @param argv - exact command argv.
 * @param cwd - working directory.
 * @param timeoutMs - command timeout in milliseconds.
 * @param stdin - optional stdin data.
 * @returns bounded command outcome and failure reason.
 */
export async function runEvidenceCommand(
  ctx: Context,
  session: Session | undefined,
  argv: readonly string[],
  cwd: string,
  timeoutMs: number,
  stdin?: string,
): Promise<CommandResult> {
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) {
    return { ok: false, stdout: '', stderr: 'subprocess service unavailable', exitCode: null, reason: 'subprocess unavailable' }
  }
  let spawnArgv: readonly string[] = argv
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const sandbox = ctx.get('sandbox')
  if (sandboxPolicy !== undefined && sandbox !== undefined) {
    try {
      const policy = sandboxPolicy.resolve(session === undefined ? {} : { session })
      if (policy.mode !== 'danger-full-access') {
        const confined = await sandbox.confine(argv, {
          mode: policy.mode,
          workspaceRoot: policy.workspaceRoot,
          ...policy.additionalWritableRoots === undefined ? {} : { additionalWritableRoots: policy.additionalWritableRoots },
          ...policy.sessionId === undefined ? {} : { sessionId: policy.sessionId },
        }, AbortSignal.timeout(timeoutMs))
        spawnArgv = confined.argv
      }
    } catch (error: unknown) {
      return {
        ok: false,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        exitCode: null,
        reason: 'sandbox confinement failed',
      }
    }
  }
  const controller = new AbortController()
  const timing = { timedOut: false }
  const timer = setTimeout(() => {
    timing.timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const handle = subprocess.spawn({
      argv: spawnArgv,
      cwd,
      stdio: {
        stdin: stdin === undefined ? 'ignore' : { data: stdin },
        stdout: { maxBytes: 2_000_000 },
        stderr: { maxBytes: 2_000_000 },
      },
      graceMs: Math.max(1, Math.min(1000, timeoutMs)),
      signal: controller.signal,
    })
    let outcome: { exitCode: number | null; signal: string | null } | undefined
    let spawnError: unknown
    try {
      outcome = await handle.done
    } catch (error: unknown) {
      spawnError = error
    }
    const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
    const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
    if (timing.timedOut) {
      return { ok: false, stdout, stderr, exitCode: null, reason: 'timeout' }
    }
    if (spawnError !== undefined) {
      let reason = 'spawn failed'
      if (spawnError instanceof Error) reason = spawnError.message
      else if (typeof spawnError === 'string') reason = spawnError
      return { ok: false, stdout, stderr, exitCode: null, reason }
    }
    return {
      ok: outcome?.exitCode === 0,
      stdout,
      stderr,
      exitCode: outcome?.exitCode ?? null,
      ...outcome?.exitCode === 0 ? {} : { reason: `exit code ${String(outcome?.exitCode)}` },
    }
  } catch (error: unknown) {
    return {
      ok: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: null,
      reason: error instanceof Error ? error.message : String(error),
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Run one git command in the project root with the configured evidence timeout. */
async function runGit(
  ctx: Context,
  config: ResolvedAdvisorConfig,
  session: Session | undefined,
  root: string,
  args: readonly string[],
  stdin?: string,
): Promise<CommandResult> {
  return runEvidenceCommand(
    ctx,
    session,
    ['git', ...args],
    root,
    config.evidence_command_timeout_seconds * 1000,
    stdin,
  )
}

/** Parsed porcelain status entry before blob resolution. */
export interface PorcelainEntry {
  path: string
  deleted: boolean
}

/**
 * Parse `git status --porcelain=v2` text; returns undefined when an unsafe or
 * unsupported entry (submodule, quoted/odd path) requires an unknown manifest.
 * @param text - stdout from `git status --porcelain=v2 --untracked-files=all`.
 * @returns parsed entries, or undefined for an unknown manifest.
 */
export function parsePorcelainV2(text: string): PorcelainEntry[] | undefined {
  const entries: PorcelainEntry[] = []
  for (const line of text.split(/\r?\n/u)) {
    if (line.length === 0) continue
    if (line.startsWith('? ')) {
      const path = line.slice(2)
      if (path.length === 0 || /["\u0000-\u001f]/u.test(path)) return undefined
      entries.push({ path, deleted: false })
      continue
    }
    if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const isRename = line.startsWith('2 ')
      const fields = line.split(' ')
      const metaCount = isRename ? 9 : 8
      if (fields.length < metaCount + 1) return undefined
      const xy = fields[1] ?? ''
      const sub = fields[2] ?? ''
      if (sub.includes('S')) return undefined
      let path = fields.slice(metaCount).join(' ')
      if (isRename) {
        const tab = path.indexOf('\t')
        if (tab >= 0) path = path.slice(0, tab)
      }
      if (path.length === 0 || /["\u0000-\u001f]/u.test(path)) return undefined
      entries.push({ path, deleted: xy.includes('D') })
      continue
    }
    if (line.startsWith('! ')) continue
    if (line.startsWith('u ')) {
      const fields = line.split(' ')
      if (fields.length < 10) return undefined
      const path = fields.slice(9).join(' ')
      if (path.length === 0 || /["\u0000-\u001f]/u.test(path)) return undefined
      entries.push({ path, deleted: fields[1]?.includes('D') ?? false })
      continue
    }
    return undefined
  }
  return entries
}

/**
 * Collect the working-tree manifest from git status and blob hashes.
 * @param ctx - plugin context with subprocess and optional sandbox services.
 * @param config - resolved advisor config.
 * @param session - calling session for sandbox identity.
 * @param root - project root.
 * @returns manifest and an optional unavailable reason when git failed.
 */
export async function collectManifest(
  ctx: Context,
  config: ResolvedAdvisorConfig,
  session: Session | undefined,
  root: string,
): Promise<{ manifest: AdvisorManifest; unavailable?: string }> {
  const status = await runGit(ctx, config, session, root, ['status', '--porcelain=v2', '--untracked-files=all'])
  if (!status.ok) {
    const manifest: AdvisorManifest = { root: resolve(root), head: null, paths: 'unknown' }
    if (status.reason === 'timeout') return { manifest, unavailable: 'manifest: timeout' }
    return { manifest, unavailable: `manifest: ${status.reason ?? 'git status failed'}` }
  }
  const entries = parsePorcelainV2(status.stdout)
  if (entries === undefined || entries.length > config.evidence_manifest_max_paths) {
    return { manifest: { root, head: null, paths: 'unknown' } }
  }
  const toplevel = await runGit(ctx, config, session, root, ['rev-parse', '--show-toplevel'])
  if (!toplevel.ok && toplevel.reason === 'timeout') {
    return { manifest: { root: resolve(root), head: null, paths: 'unknown' }, unavailable: 'manifest: timeout' }
  }
  const manifestRoot = toplevel.ok && toplevel.stdout.trim().length > 0 ? toplevel.stdout.trim() : resolve(root)
  const headResult = await runGit(ctx, config, session, manifestRoot, ['rev-parse', '--verify', 'HEAD'])
  if (!headResult.ok && headResult.reason === 'timeout') {
    return { manifest: { root: manifestRoot, head: null, paths: 'unknown' }, unavailable: 'manifest: timeout' }
  }
  const head = headResult.ok ? headResult.stdout.trim() : null
  const paths: Record<string, string> = {}
  const existing: string[] = []
  for (const entry of entries) {
    const full = isAbsolute(entry.path) ? entry.path : join(manifestRoot, entry.path)
    try {
      const stat = await lstat(full)
      if (stat.isSymbolicLink()) return { manifest: { root: manifestRoot, head, paths: 'unknown' } }
      if (!entry.deleted) existing.push(entry.path)
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        paths[entry.path] = 'deleted'
        continue
      }
      return { manifest: { root: manifestRoot, head, paths: 'unknown' } }
    }
    if (entry.deleted) paths[entry.path] = 'deleted'
  }
  if (existing.length > 0) {
    const hashResult = await runGit(ctx, config, session, manifestRoot, ['hash-object', '--stdin-paths'], `${existing.join('\n')}\n`)
    if (!hashResult.ok) {
      if (hashResult.reason === 'timeout') {
        return { manifest: { root: manifestRoot, head, paths: 'unknown' }, unavailable: 'manifest: timeout' }
      }
      return { manifest: { root: manifestRoot, head, paths: 'unknown' } }
    }
    const hashes = hashResult.stdout.split(/\r?\n/u).filter(line => line.length > 0)
    if (hashes.length !== existing.length) return { manifest: { root: manifestRoot, head, paths: 'unknown' } }
    for (const [index, path] of existing.entries()) paths[path] = hashes[index] as string
  }
  const sorted: Record<string, string> = {}
  for (const key of Object.keys(paths).sort()) sorted[key] = paths[key] as string
  return { manifest: { root: manifestRoot, head, paths: sorted } }
}

/**
 * Collect staged entries a plain `git commit` would record.
 * @param ctx - plugin context with subprocess.
 * @param config - resolved config.
 * @param session - calling session for sandbox identity.
 * @param root - project root.
 * @returns path-to-index-blob map, `unknown`, or null when git is unavailable/not a repo.
 */
export async function collectCommitCandidate(
  ctx: Context,
  config: ResolvedAdvisorConfig,
  session: Session | undefined,
  root: string,
): Promise<Record<string, string> | 'unknown' | null> {
  // Commit candidate: staged index entries that differ from HEAD (or every index entry on an unborn branch).
  const staged = await runGit(ctx, config, session, root, ['diff', '--cached', '--raw', '--no-renames', 'HEAD'])
  if (staged.ok) {
    const paths: Record<string, string> = {}
    let count = 0
    for (const line of staged.stdout.split(/\r?\n/u)) {
      if (line.length === 0) continue
      const tab = line.indexOf('\t')
      if (tab < 0 || !line.startsWith(':')) return 'unknown'
      const meta = line.slice(1, tab).split(' ')
      const path = line.slice(tab + 1)
      if (path.length === 0 || /["\u0000-\u001f]/u.test(path) || meta.length < 5) return 'unknown'
      const newBlob = meta[3] ?? ''
      if (newBlob.length === 0) return 'unknown'
      paths[path] = /^0+$/u.test(newBlob) ? 'deleted' : newBlob
      count += 1
      if (count > config.evidence_manifest_max_paths) return 'unknown'
    }
    const sorted: Record<string, string> = {}
    for (const key of Object.keys(paths).sort()) sorted[key] = paths[key] as string
    return sorted
  }
  if (staged.reason === 'timeout') return 'unknown'
  if (staged.stderr.toLowerCase().includes('not a git repository')) return null
  // Unborn HEAD or an otherwise unavailable diff: fall back to the complete index.
  const listed = await runGit(ctx, config, session, root, ['ls-files', '--stage'])
  if (!listed.ok) {
    if (listed.reason === 'timeout') return 'unknown'
    if (listed.stderr.toLowerCase().includes('not a git repository')) return null
    return 'unknown'
  }
  const paths: Record<string, string> = {}
  let count = 0
  for (const line of listed.stdout.split(/\r?\n/u)) {
    if (line.length === 0) continue
    const tab = line.indexOf('\t')
    if (tab < 0) return 'unknown'
    const meta = line.slice(0, tab).split(' ')
    const path = line.slice(tab + 1)
    if (path.length === 0 || /[\u0000-\u001f]/u.test(path)) return 'unknown'
    if (meta[2] !== '0') continue
    const blob = meta[1]
    if (blob === undefined || blob.length === 0) return 'unknown'
    paths[path] = blob
    count += 1
    if (count > config.evidence_manifest_max_paths) return 'unknown'
  }
  const sorted: Record<string, string> = {}
  for (const key of Object.keys(paths).sort()) sorted[key] = paths[key] as string
  return sorted
}


/** Whether a tool name executes a shell command used for verification commands. */
function isExecToolName(name: string): boolean {
  return ['bash', 'pwsh', 'powershell', 'exec', 'exec_session', 'shell'].includes(name)
}

const VERIFY_COMMAND_PATTERN = new RegExp(
  '(?:^|[\\s;&|()])(?:pytest|ruff|mypy|basedpyright|ts[c]|vitest|eslint|jest|'
  + '(?:bun|npm|pnpm|yarn)\\s+(?:run\\s+\\S+|x\\s+\\S+|test\\b)|'
  + 'cargo\\s+(?:test|check|build|clippy)\\b|go\\s+(?:test|vet|build)\\b|make\\s+test\\b)',
  'u',
)

/**
 * Whether a shell command is a verification command per the advisor contract.
 * @param command - raw shell command.
 * @returns true when the command matches a known checker/test runner.
 */
export function isVerificationCommand(command: string): boolean {
  return VERIFY_COMMAND_PATTERN.test(command)
}

/** Extract text content from a session event message. */
function eventText(event: SessionEvent): string {
  if (event.type === 'tool/result') {
    const parts: string[] = []
    for (const block of event.data.message.content) {
      if (block.type === 'text') parts.push(block.text)
    }
    return parts.join('\n')
  }
  return ''
}

/** Parsed verification command record. */
export interface VerificationRecord {
  command: string
  exitCode: number | null
  tail: string
}

/**
 * Extract the latest verification command results from session events.
 * @param events - complete session event log in order.
 * @param tailLines - number of trailing output lines retained per command.
 * @returns latest verification command records in chronological order.
 */
export function recentVerificationCommands(events: readonly SessionEvent[], tailLines: number): VerificationRecord[] {
  const commands = new Map<string, string>()
  const records: VerificationRecord[] = []
  for (const event of events) {
    if (event.type === 'tool/call') {
      if (!isExecToolName(event.data.name)) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(event.data.arguments)
      } catch (error: unknown) {
        void error
        continue
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const record = parsed as Record<string, unknown>
      const command = record['command'] ?? record['cmd'] ?? record['script']
      if (typeof command === 'string' && isVerificationCommand(command)) {
        commands.set(event.data.callId, command)
      } else {
        commands.delete(event.data.callId)
      }
      continue
    }
    if (event.type === 'tool/result') {
      const callId = event.data.message.source.callId
      const command = commands.get(callId)
      if (command === undefined) continue
      commands.delete(callId)
      const text = eventText(event)
      const shellExit = /(?:^|\n)\[exit code: (-?\d+|null)\]\s*$/u.exec(text)
      const shellSignal = /(?:^|\n)\[killed by signal: [^\]\n]+\]\s*$/u.test(text)
      let exitCode: number | null = null
      if (shellExit !== null) {
        exitCode = shellExit[1] === 'null' ? null : Number(shellExit[1])
      } else if (!shellSignal) {
        const exitMatch = /Exit code:\s*(-?\d+)\s*$/gmu
        let match: RegExpExecArray | null
        while (true) {
          match = exitMatch.exec(text)
          if (match === null) break
          exitCode = Number(match[1])
        }
      }
      const lines = text.split(/\r?\n/u)
      const tail = tailLines === 0 ? '' : lines.slice(-tailLines).join('\n')
      records.push({ command, exitCode, tail })
    }
  }
  return records
}

/** Bounded writer tracking the total evidence budget. */
class EvidenceSink {
  private readonly chunks: string[] = []
  private remaining: number
  truncated = false

  constructor(total: number) {
    this.remaining = total
  }

  get left(): number {
    return this.remaining
  }

  canFit(text: string): boolean {
    return text.length <= this.remaining
  }

  append(text: string): boolean {
    if (text.length === 0) return true
    if (text.length <= this.remaining) {
      this.chunks.push(text)
      this.remaining -= text.length
      return true
    }
    const cut = truncateWithMarker(text, Math.max(0, this.remaining))
    this.chunks.push(cut.text)
    this.remaining = 0
    this.truncated = true
    return false
  }

  appendTruncated(text: string): void {
    if (this.remaining <= 0) {
      this.truncated = true
      return
    }
    const cut = truncateWithMarker(text, this.remaining)
    this.chunks.push(cut.text)
    this.remaining -= Math.min(text.length, this.remaining)
    this.truncated = true
  }

  text(): string {
    return this.chunks.join('\n\n').trim()
  }
}

/**
 * Collect bounded evidence for one consult. Missing subprocess services and
 * failed/timed-out commands are reported as explicit `evidence_unavailable`
 * markers rather than swallowed.
 * @param ctx - plugin context.
 * @param config - resolved advisor config.
 * @param inputs - session, root, written/requested files, and optional manifest.
 * @returns evidence text, coverage lists, unavailable markers, and failing commands.
 */
export async function collectEvidencePack(
  ctx: Context,
  config: ResolvedAdvisorConfig,
  inputs: EvidenceInputs,
): Promise<EvidencePack> {
  const sink = new EvidenceSink(config.evidence_total_max_chars)
  const coveredFiles = new Set<string>()
  const truncatedFiles = new Set<string>()
  const unavailable: string[] = []
  let diffBudget = Math.min(
    Math.floor(config.evidence_total_max_chars / 2),
    sink.left,
  )
  const brainstorm = inputs.brainstorm === true
  const status = brainstorm
    ? { ok: true, stdout: '', stderr: '', exitCode: 0 } as CommandResult
    : await runGit(ctx, config, inputs.session, inputs.root, ['status', '--short'])
  let statusText = ''
  if (!status.ok) {
    if (status.reason === 'timeout') {
      unavailable.push('evidence_unavailable: git status (timeout)')
    } else if (status.stderr.toLowerCase().includes('not a git repository')) {
      statusText = ''
    } else {
      unavailable.push(`evidence_unavailable: git status (${status.reason ?? 'git failed'})`)
    }
  } else {
    statusText = status.stdout.trim()
  }
  let statText = ''
  if (!brainstorm && !unavailable.some(item => item.startsWith('evidence_unavailable: git status'))) {
    const stat = await runGit(ctx, config, inputs.session, inputs.root, ['diff', '--stat', 'HEAD'])
    if (stat.ok) statText = stat.stdout.trim()
    else if (stat.reason === 'timeout') unavailable.push('evidence_unavailable: git diff --stat (timeout)')
  }
  const statusBody = [statusText, statText].filter(Boolean).join('\n')
  if (statusBody.length > 0) {
    const capped = truncateWithMarker(statusBody, config.evidence_git_status_max_chars)
    sink.append(`Git status:\n${capped.text}`)
    if (capped.truncated) truncatedFiles.add('git-status')
  } else if (!brainstorm && !unavailable.some(item => item.startsWith('evidence_unavailable: git status'))) {
    sink.append('Git status:\n(clean or not a git work tree)')
  }
  const manifestPaths: string[] = inputs.manifestBefore !== undefined
    && inputs.manifestBefore !== 'unknown'
    && inputs.manifestBefore.paths !== 'unknown'
    ? Object.keys(inputs.manifestBefore.paths)
    : []
  const diffOrder: string[] = []
  const addDiffPath = (path: string): void => {
    if (path.length > 0 && !diffOrder.includes(path)) diffOrder.push(path)
  }
  for (const path of [...inputs.writtenFiles].reverse()) addDiffPath(path)
  for (const path of manifestPaths) addDiffPath(path)
  const diffPaths = brainstorm ? [] : diffOrder.slice(0, config.evidence_diff_file_count)
  if (diffPaths.length > 0) {
    sink.append('Changed files (diff or head of untracked file):')
    for (const path of diffPaths) {
      if (sink.left <= 0 || diffBudget <= 0) {
        truncatedFiles.add(path)
        continue
      }
      if (!isPathInsideRoot(inputs.root, path)) {
        truncatedFiles.add(path)
        continue
      }
      let diffResult = await runGit(ctx, config, inputs.session, inputs.root, ['diff', '--no-color', 'HEAD', '--', path])
      if (!diffResult.ok) {
        if (diffResult.reason === 'timeout') {
          unavailable.push(`evidence_unavailable: git diff ${path} (timeout)`)
          truncatedFiles.add(path)
          continue
        }
        if (!diffResult.stderr.toLowerCase().includes('not a git repository')) {
          unavailable.push(`evidence_unavailable: git diff ${path} (${diffResult.reason ?? 'git failed'})`)
          truncatedFiles.add(path)
          continue
        }
        diffResult = { ...diffResult, ok: true, stdout: '' }
      }
      let body = diffResult.stdout
      if (body.trim().length === 0) {
        const full = resolve(inputs.root, path)
        try {
          const stat = await lstat(full)
          if (stat.isSymbolicLink()) {
            unavailable.push(`evidence_unavailable: ${path} (symlink)`)
            truncatedFiles.add(path)
            continue
          }
          const raw = await readFile(full)
          if (raw.subarray(0, 4096).includes(0)) {
            sink.append(`File ${path}:\n(binary; not shown)`)
            truncatedFiles.add(path)
            continue
          }
          body = raw.toString('utf8')
        } catch (error: unknown) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT') {
            body = '(deleted or missing)'
          } else {
            unavailable.push(`evidence_unavailable: ${path} (${error instanceof Error ? error.message : String(error)})`)
            truncatedFiles.add(path)
            continue
          }
        }
      }
      const perFile = truncateWithMarker(body, config.evidence_diff_file_max_chars)
      let section = `File ${path}:\n${perFile.text}`
      let truncated = perFile.truncated
      if (section.length > diffBudget) {
        const cut = truncateWithMarker(section, diffBudget)
        section = cut.text
        truncated = true
      }
      const appended = sink.append(section)
      diffBudget -= Math.min(section.length, diffBudget)
      if (truncated || !appended) {
        truncatedFiles.add(path)
      } else {
        coveredFiles.add(path)
      }
    }
  }
  const requested = inputs.requestedFiles
    .filter(path => path.trim().length > 0)
    .slice(0, config.evidence_user_file_count)
  if (requested.length > 0) {
    sink.append('Requested files:')
    let requestedBudget = config.evidence_user_files_total_max_chars
    for (const rawPath of requested) {
      if (requestedBudget <= 0 || sink.left <= 0) {
        truncatedFiles.add(rawPath)
        continue
      }
      if (!isPathInsideRoot(inputs.root, rawPath)) {
        sink.append(`Requested ${rawPath}: (outside scope)`)
        truncatedFiles.add(rawPath)
        continue
      }
      const full = resolve(inputs.root, rawPath)
      try {
        const stat = await lstat(full)
        if (stat.isSymbolicLink()) {
          sink.append(`Requested ${rawPath}: (symlink not read)`)
          truncatedFiles.add(rawPath)
          continue
        }
        const raw = await readFile(full)
        if (raw.subarray(0, 4096).includes(0)) {
          sink.append(`Requested ${rawPath}: (binary; not shown)`)
          truncatedFiles.add(rawPath)
          continue
        }
        const text = raw.toString('utf8')
        const perFile = truncateWithMarker(text, Math.min(config.evidence_user_file_max_chars, requestedBudget))
        const section = `Requested ${rawPath}:\n${perFile.text}`
        const appended = sink.append(section)
        requestedBudget -= Math.min(section.length, requestedBudget)
        if (perFile.truncated || !appended) truncatedFiles.add(rawPath)
        else coveredFiles.add(rawPath)
      } catch (error: unknown) {
        sink.append(`Requested ${rawPath}: (unreadable: ${error instanceof Error ? error.message : String(error)})`)
        unavailable.push(`evidence_unavailable: requested file ${rawPath}`)
        truncatedFiles.add(rawPath)
      }
    }
  }
  const recent = brainstorm
    ? []
    : recentVerificationCommands(
      await inputs.session.readEvents(),
      config.evidence_verify_tail_lines,
    ).slice(-config.evidence_verify_command_count)
  if (recent.length > 0) {
    const lines: string[] = ['Recent verification commands:']
    for (const record of recent) {
      lines.push(`Command: ${record.command}`)
      lines.push(`Exit code: ${record.exitCode === null ? 'unknown' : String(record.exitCode)}`)
      if (record.tail.length > 0) lines.push(record.tail)
    }
    sink.append(lines.join('\n'))
  }
  if (unavailable.length > 0) sink.append(unavailable.join('\n'))
  const failingCommands = recent
    .filter(record => record.exitCode !== null && record.exitCode !== 0)
    .map(record => record.command)
  return {
    text: sink.text(),
    coveredFiles: [...coveredFiles],
    truncatedFiles: [...truncatedFiles].filter(path => !coveredFiles.has(path)),
    unavailable,
    failingCommands,
  }
}

/**
 * Render completion context appended under the evidence policy.
 * @param parts - goal, step state, and failing verification commands.
 * @returns concise evidence context text.
 */
export function renderCompletionContext(parts: {
  goal?: string
  doneWhen?: readonly { text: string; status: string }[]
  failingCommands?: readonly string[]
}): string {
  const lines: string[] = ['Completion context:']
  lines.push(`Goal: ${parts.goal ?? '(none)'}`)
  if (parts.doneWhen !== undefined && parts.doneWhen.length > 0) {
    lines.push('Done when:')
    for (const item of parts.doneWhen) lines.push(`- [${item.status}] ${item.text}`)
  }
  if (parts.failingCommands !== undefined && parts.failingCommands.length > 0) {
    lines.push('Failing verification commands:')
    for (const command of parts.failingCommands) lines.push(`- ${command}`)
  }
  return lines.join('\n')
}
