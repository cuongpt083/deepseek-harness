/**
 * Runtime workflow distillation: source-session resolution with workspace
 * authorization, LLM synthesis with shared advisor circuit breaking and raw
 * fallback, sandbox-aware bundle publication through `ctx.fs`, and the
 * `/workflow save` background command.
 * @module @deepseek-ai/dsh-graph-workflow/distill-run
 */

import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import type { Message, RequestMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SurfaceEvent } from '@deepseek-ai/dsh-session'
import type { CommandDefinitionId } from '@deepseek-ai/dsh-commands/types'
import type {} from '@deepseek-ai/dsh-advisor'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-context-wasted'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-workspace'

import { parseWorkflowBundle } from './format.ts'
import type { ResolvedGraphWorkflowConfig } from './driver.ts'
import { DistillWorkflowError, GraphWorkflowError } from './error.ts'
import {
  DISTILL_SYSTEM_PROMPT,
  buildDistillUserPrompt,
  distillRepairMessages,
  distillTruncationMessage,
  extractDistillEnvelopeJson,
  formatDistillNotes,
  normalizeDistillSlug,
  renderRawWorkflow,
  segmentDistillPhases,
  validateDistillEnvelope,
} from './distill.ts'
import type {
  DistillEntry,
  DistillPhase,
  DistillSource,
  GraphWorkflowDistillRequest,
  GraphWorkflowDistillResult,
} from './distill.ts'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'workflow-distill': 'workflow-distill'
  }
}

function renderThrown(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error)
  } catch {
    return '[unrenderable thrown value]'
  }
}

function workspaceCwd(ctx: Context, agent: Agent): string {
  return ctx.get('workingDirectory')?.get(agent.session)
    ?? agent.session.header.cwd
    ?? process.cwd()
}

function messageOfSurfaceEvent(event: SurfaceEvent): Message | null {
  switch (event.type) {
    case 'user/message':
      return event.data
    case 'system/message':
    case 'developer/message':
    case 'assistant/message':
    case 'tool/result':
      return event.data.message
    /* v8 ignore next -- SurfaceEvent is a closed union of the five cases above. */
    default:
      return null
  }
}

function foldWastedIds(events: readonly SessionEvent[], limit: number): Set<SessionSeq> {
  const ids: SessionSeq[] = []
  const seen = new Set<number>()
  for (const event of events) {
    if (event.type !== 'context/wasted') continue
    for (const id of event.data.ids) {
      if (seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
  }
  return new Set(ids.slice(-limit))
}

function sameCwd(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined || left.length === 0 || right.length === 0) return false
  return resolve(left) === resolve(right)
}

function sourceAllowed(
  ctx: Context,
  agent: Agent,
  sourceHeader: { readonly id: SessionId; readonly cwd?: string },
  currentCwd: string,
): boolean {
  if (sameCwd(sourceHeader.cwd, currentCwd)) return true
  const workspaces = ctx.get('workspaceRegistry')
  if (workspaces === undefined) return false
  const currentId = agent.session.id
  return workspaces.list().some(workspace =>
    workspace.sessionIds.includes(currentId) && workspace.sessionIds.includes(sourceHeader.id))
}

async function loadCurrentSource(
  ctx: Context,
  config: ResolvedGraphWorkflowConfig,
  agent: Agent,
): Promise<DistillSource> {
  const events = await agent.session.readEvents()
  const entries: DistillEntry[] = []
  for (const seq of agent.session.surface.nodes) {
    const event = events[seq]
    if (event === undefined) continue
    const message = agent.session.deriveEventMessage(event)
    if (message === null) continue
    entries.push({ seq, message })
  }
  const waste = ctx.get('contextWaste')
  const wastedIds = waste === undefined
    ? foldWastedIds(events, config.distill.wastedIdsLimit)
    : new Set(waste.stateOf(agent.session).ids)
  const title = ctx.get('sessionTitle')?.get(agent.session)?.title
  return {
    sessionId: agent.session.id,
    ...title === undefined ? {} : { title },
    entries,
    wastedIds,
  }
}

async function loadOtherSource(
  ctx: Context,
  config: ResolvedGraphWorkflowConfig,
  agent: Agent,
  sessionId: SessionId,
  currentCwd: string,
): Promise<DistillSource> {
  const query = ctx.get('sessionQuery')
  if (query === undefined) {
    throw new DistillWorkflowError(
      'distill_source_not_found: session query is unavailable for cross-session distillation',
      'distill_source_not_found',
    )
  }
  let surface
  try {
    surface = await query.readSurface(sessionId)
  } catch (error: unknown) {
    throw new DistillWorkflowError(
      `distill_source_not_found: session "${String(sessionId)}" not found: ${renderThrown(error)}`,
      'distill_source_not_found',
      { cause: error },
    )
  }
  if (!sourceAllowed(ctx, agent, surface.session, currentCwd)) {
    throw new DistillWorkflowError(
      `distill_source_forbidden: session "${String(sessionId)}" is outside the calling session's workspace or cwd`,
      'distill_source_forbidden',
    )
  }
  let log
  try {
    log = await query.readSession(sessionId)
  } catch (error: unknown) {
    throw new DistillWorkflowError(
      `distill_source_not_found: session "${String(sessionId)}" not found: ${renderThrown(error)}`,
      'distill_source_not_found',
      { cause: error },
    )
  }
  const entries: DistillEntry[] = []
  for (const event of surface.events) {
    const message = messageOfSurfaceEvent(event)
    if (message === null) continue
    entries.push({ seq: event.seq, message })
  }
  const titleObservations = await query.readTitleSnapshots([sessionId])
  const titleObservation = titleObservations[0]
  const title = titleObservation?.status === 'fulfilled'
    ? titleObservation.value.title?.title
    : undefined
  return {
    sessionId,
    ...title === undefined ? {} : { title },
    entries,
    wastedIds: foldWastedIds(log.events, config.distill.wastedIdsLimit),
  }
}

async function loadSources(
  ctx: Context,
  config: ResolvedGraphWorkflowConfig,
  agent: Agent,
  requested: readonly string[] | undefined,
  currentCwd: string,
): Promise<DistillSource[]> {
  const refs = (requested ?? [])
    .map(ref => ref.trim())
    .filter(ref => ref.length > 0)
  const effective = refs.length === 0 ? ['current'] : refs
  if (effective.length > config.distill.maxSessions) {
    throw new GraphWorkflowError(
      `graph-workflow: too many distill sessions (${effective.length}); maximum is ${config.distill.maxSessions}`,
      'invalid_args',
    )
  }
  const sources: DistillSource[] = []
  const seen = new Set<string>()
  for (const rawRef of effective) {
    const lowered = rawRef.toLowerCase()
    const ref = lowered === 'current' || lowered === 'this' || lowered === 'self'
      ? String(agent.session.id)
      : rawRef
    if (seen.has(ref)) continue
    seen.add(ref)
    if (ref === String(agent.session.id)) {
      sources.push(await loadCurrentSource(ctx, config, agent))
      continue
    }
    const sessionId = brandString<SessionId>(ref)
    sources.push(await loadOtherSource(ctx, config, agent, sessionId, currentCwd))
  }
  return sources
}

interface DraftFiles {
  readonly workflowMarkdown: string
  readonly steps: Readonly<Record<string, string>>
  readonly notesMarkdown: string
  readonly strict: boolean
}

async function writeDraft(
  ctx: Context,
  config: ResolvedGraphWorkflowConfig,
  agent: Agent,
  draftRef: string,
  files: DraftFiles,
  signal?: AbortSignal,
): Promise<DraftPublication> {
  const fs = ctx.get('fs')
  if (fs === undefined) {
    throw new DistillWorkflowError(
      'distill_write_failed: filesystem service is unavailable for bundle publication',
      'distill_write_failed',
    )
  }
  const sandbox = ctx.get('sandboxPolicy')
  const policy = sandbox?.resolve({ session: agent.session })
  if (fs.sandboxMode !== undefined && policy === undefined) {
    throw new DistillWorkflowError(
      'distill_write_failed: sandbox policy service is unavailable for a confining filesystem',
      'distill_write_failed',
    )
  }
  const validation = parseWorkflowBundle(files.workflowMarkdown, { ...files.steps }, {
    slug: draftRef,
    strict: files.strict,
    defaultMaxEvents: config.defaultMaxEvents,
    defaultMaxAttempts: config.defaultMaxAttempts,
  })
  if (validation.errors.length > 0) {
    throw new DistillWorkflowError(
      `distill_invalid_envelope: ${validation.errors.join('; ')}`,
      'distill_invalid_envelope',
    )
  }
  const cwd = workspaceCwd(ctx, agent)
  const bundlePath = join(config.workflowsRoot, draftRef)
  const dirTarget = await fs.resolve(bundlePath, { cwd, ...signal === undefined ? {} : { signal } })
  const existing = await fs.stat(dirTarget, signal)
  if (existing !== undefined) {
    throw new DistillWorkflowError(
      `distill_exists: draft already exists: ${dirTarget.displayPath} — pick another slug or delete it first`,
      'distill_exists',
    )
  }
  const fileList: { path: string; content: string }[] = [
    { path: 'workflow.md', content: files.workflowMarkdown },
    ...Object.entries(files.steps).map(([name, content]) => ({
      path: join('steps', `${name}.md`),
      content,
    })),
    { path: 'DISTILL_NOTES.md', content: files.notesMarkdown },
  ]
  const written: FsTarget[] = []
  let notesPath = join(dirTarget.displayPath, 'DISTILL_NOTES.md')
  try {
    for (const file of fileList) {
      const target = await fs.resolve(join(bundlePath, file.path), { cwd, ...signal === undefined ? {} : { signal } })
      await fs.writeText(target, file.content, {
        createMode: 0o644, expected: { kind: 'createIfAbsent' },
      }, signal, policy)
      written.push(target)
      if (file.path === 'DISTILL_NOTES.md') notesPath = target.displayPath
    }
  } catch (error: unknown) {
    for (const target of [...written].reverse()) {
      try {
        await fs.deleteFile(target, undefined, undefined, policy)
      } catch (cleanupError: unknown) {
        // Best-effort rollback: the primary publication error is reported below.
        void cleanupError
      }
    }
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : ''
    if (code === 'FS_NOT_OBSERVED' || code === 'FS_STALE_VERSION') {
      throw new DistillWorkflowError(
        `distill_exists: draft already exists: ${dirTarget.displayPath} — pick another slug or delete it first`,
        'distill_exists',
        { cause: error },
      )
    }
    throw new DistillWorkflowError(
      `distill_write_failed: ${renderThrown(error)}`,
      'distill_write_failed',
      { cause: error },
    )
  }
  return {
    dir: dirTarget.displayPath,
    notesPath,
    validation: { ok: true, errors: [], warnings: validation.warnings },
  }
}

interface DraftPublication {
  readonly dir: string
  readonly notesPath: string
  readonly validation: { ok: boolean; errors: readonly string[]; warnings: readonly string[] }
}

function distillResult(input: {
  draftRef: string
  published: DraftPublication
  steps: number
  phases: number
  mode: GraphWorkflowDistillResult['mode']
  model?: string
  sources: readonly string[]
  fallbackReason?: string
  droppedMessages: number
  droppedWasted: number
}): GraphWorkflowDistillResult {
  return {
    ref: input.draftRef,
    slug: input.draftRef,
    dir: input.published.dir,
    steps: input.steps,
    phases: input.phases,
    mode: input.mode,
    ...input.model === undefined ? {} : { model: input.model },
    sources: input.sources,
    notesPath: input.published.notesPath,
    ...input.fallbackReason === undefined ? {} : { fallbackReason: input.fallbackReason },
    droppedMessages: input.droppedMessages,
    droppedWasted: input.droppedWasted,
    validation: input.published.validation,
  }
}

async function publishRawDraft(
  ctx: Context,
  config: ResolvedGraphWorkflowConfig,
  agent: Agent,
  draftRef: string,
  phases: readonly DistillPhase[],
  notesInput: Parameters<typeof formatDistillNotes>[0],
  signal?: AbortSignal,
): Promise<{ raw: ReturnType<typeof renderRawWorkflow>; written: DraftPublication }> {
  const raw = renderRawWorkflow(draftRef, phases, config.distill.maxSlugLength)
  const notes = formatDistillNotes(notesInput)
  const written = await writeDraft(ctx, config, agent, draftRef, {
    workflowMarkdown: raw.workflowMarkdown,
    steps: raw.steps,
    notesMarkdown: notes,
    strict: false,
  }, signal)
  return { raw, written }
}

interface DistillModel {
  readonly preset: string
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

function resolveDistillModel(ctx: Context, agent: Agent): { model?: DistillModel; fallbackReason?: string } {
  const advisor = ctx.get('advisor')
  if (advisor === undefined) return { fallbackReason: 'advisor service is unavailable' }
  const statePreset = advisor.stateOf(agent.session).preset.trim()
  const globalPreset = advisor.config.preset.trim()
  const candidate = statePreset.length > 0 && statePreset !== 'off' ? statePreset : globalPreset
  if (candidate.length === 0 || candidate === 'off') {
    return { fallbackReason: 'no advisor preset configured (advisor.preset is unset)' }
  }
  const entry = advisor.config.models[candidate]
  if (entry === undefined) {
    return { fallbackReason: `advisor preset ${JSON.stringify(candidate)} could not be loaded: model entry is missing` }
  }
  return {
    model: {
      preset: candidate,
      provider: entry.provider,
      model: entry.model,
      ...entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort },
    },
  }
}

/**
 * Distill one or more source sessions into a validated `<slug>-draft` bundle.
 * @param ctx - plugin context providing optional advisor, query, fs, and workspace services.
 * @param config - resolved graph workflow configuration.
 * @param agent - calling live Agent owning the workspace and permission policy.
 * @param request - slug, source selection, focus, mode, and cancellation.
 * @returns the committed draft result and validation summary.
 */
export async function distillGraphWorkflow(
  ctx: Context,
  config: ResolvedGraphWorkflowConfig,
  agent: Agent,
  request: GraphWorkflowDistillRequest,
): Promise<GraphWorkflowDistillResult> {
  if (typeof request.slug !== 'string' || request.slug.trim().length === 0) {
    throw new DistillWorkflowError('distill_bad_slug: slug must not be empty', 'distill_bad_slug')
  }
  const slug = normalizeDistillSlug(request.slug, config.distill.maxSlugLength)
  const mode = request.mode ?? 'auto'
  const draftRef = `${slug}-draft`
  await assertDraftAbsent(ctx, config, agent, draftRef, request.signal)
  const currentCwd = workspaceCwd(ctx, agent)
  const sources = await loadSources(ctx, config, agent, request.sessions, currentCwd)
  const phases = sources.flatMap(source => segmentDistillPhases(source.entries))
  if (phases.length === 0) {
    throw new DistillWorkflowError(
      'distill_empty: no distillable phases found (no genuine user turns with work in selected sessions)',
      'distill_empty',
    )
  }
  const sourceIds = sources.map(source => String(source.sessionId))

  if (mode === 'raw') {
    const { raw, written } = await publishRawDraft(ctx, config, agent, draftRef, phases, {
      draftRef,
      mode: 'raw',
      sources,
      droppedMessages: 0,
      droppedWasted: 0,
      body: 'Generated with deterministic raw mode (no LLM synthesis).',
    }, request.signal)
    return distillResult({
      draftRef,
      published: written,
      steps: Object.keys(raw.steps).length,
      phases: raw.phases,
      mode: 'raw',
      sources: sourceIds,
      droppedMessages: 0,
      droppedWasted: 0,
    })
  }

  const resolved = resolveDistillModel(ctx, agent)
  let fallbackReason = resolved.fallbackReason
  let userPrompt: ReturnType<typeof buildDistillUserPrompt> | undefined
  if (resolved.model !== undefined) {
    const advisor = ctx.get('advisor')
    if (advisor === undefined) {
      fallbackReason = 'advisor service is unavailable'
    } else {
      userPrompt = buildDistillUserPrompt(draftRef, sources, request.focus, config.distill)
      const sessionTag = `${slug}:${randomUUID().slice(0, 8)}`
      const messages: RequestMessage[] = [{
        role: 'user',
        content: [{ type: 'text', text: userPrompt.text }],
      }]
      for (let attempt = 0; attempt < config.distill.maxAttempts; attempt += 1) {
        const call = await advisor.callAuxiliaryModel({
          provider: resolved.model.provider,
          model: resolved.model.model,
          ...resolved.model.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.model.reasoningEffort },
          maxTokens: config.distill.maxTokens,
          timeoutSeconds: config.distill.timeoutSeconds,
          system: DISTILL_SYSTEM_PROMPT,
          messages: [...messages],
          sessionId: brandString<SessionId>(`workflow-distill:${sessionTag}`),
          purpose: 'workflow-distill',
          ...request.signal === undefined ? {} : { signal: request.signal },
        })
        if (!call.ok) {
          request.signal?.throwIfAborted()
          fallbackReason = call.error ?? call.failureCode ?? 'distill model call failed'
          if (attempt < config.distill.maxAttempts - 1 && call.failureCode === 'truncated') {
            messages.push(distillTruncationMessage())
            continue
          }
          break
        }
        let parsed: ReturnType<typeof validateDistillEnvelope>
        try {
          const envelope = extractDistillEnvelopeJson(call.text)
          parsed = validateDistillEnvelope(envelope)
          const validation = parseWorkflowBundle(parsed.workflowMarkdown, parsed.steps, {
            slug: draftRef,
            strict: true,
            defaultMaxEvents: config.defaultMaxEvents,
            defaultMaxAttempts: config.defaultMaxAttempts,
          })
          if (validation.errors.length > 0) {
            throw new DistillWorkflowError(
              `distill_invalid_envelope: strict validation errors: ${validation.errors.join('; ')}`,
              'distill_invalid_envelope',
            )
          }
        } catch (error: unknown) {
          const message = renderThrown(error)
          fallbackReason = message
          if (attempt < config.distill.maxAttempts - 1) {
            messages.push(
              ...distillRepairMessages(call.text, message, resolved.model.provider, resolved.model.model),
            )
            continue
          }
          break
        }
        const notes = formatDistillNotes({
          draftRef,
          mode: 'llm',
          preset: resolved.model.preset,
          model: resolved.model.model,
          sources,
          droppedMessages: userPrompt.droppedMessages,
          droppedWasted: userPrompt.droppedWasted,
          body: parsed.notes,
        })
        const written = await writeDraft(ctx, config, agent, draftRef, {
          workflowMarkdown: parsed.workflowMarkdown,
          steps: parsed.steps,
          notesMarkdown: notes,
          strict: true,
        }, request.signal)
        return distillResult({
          draftRef,
          published: written,
          steps: Object.keys(parsed.steps).length,
          phases: phases.length,
          mode: 'llm',
          model: resolved.model.model,
          sources: sourceIds,
          droppedMessages: userPrompt.droppedMessages,
          droppedWasted: userPrompt.droppedWasted,
        })
      }
    }
  }

  request.signal?.throwIfAborted()
  const { raw, written } = await publishRawDraft(ctx, config, agent, draftRef, phases, {
    draftRef,
    mode: 'raw_fallback',
    ...resolved.model === undefined ? {} : { preset: resolved.model.preset },
    ...resolved.model === undefined ? {} : { model: resolved.model.model },
    sources,
    droppedMessages: userPrompt?.droppedMessages ?? 0,
    droppedWasted: userPrompt?.droppedWasted ?? 0,
    ...fallbackReason === undefined ? {} : { fallbackReason },
    body: 'Fell back to deterministic transcript segmentation. Review and generalize before running.',
  }, request.signal)
  return distillResult({
    draftRef,
    published: written,
    steps: Object.keys(raw.steps).length,
    phases: raw.phases,
    mode: 'raw_fallback',
    ...resolved.model === undefined ? {} : { model: resolved.model.model },
    sources: sourceIds,
    ...fallbackReason === undefined ? {} : { fallbackReason },
    droppedMessages: userPrompt?.droppedMessages ?? 0,
    droppedWasted: userPrompt?.droppedWasted ?? 0,
  })
}

function parseCommandTokens(rawInput: string): string[] {
  const tokens: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/gu
  for (const match of rawInput.matchAll(pattern)) {
    const value = match[1] ?? match[2] ?? match[3]
    if (value !== undefined) tokens.push(value)
  }
  return tokens
}

const COMMAND_USAGE = 'Usage: /workflow save <slug> [--raw] [--from ref1,ref2] [--focus <hint>]'

function parseSaveArgs(rawInput: string): {
  slug: string
  refs: string[]
  mode: 'auto' | 'raw'
  focus?: string
} {
  const tokens = parseCommandTokens(rawInput)
  if (tokens.length === 0) throw new GraphWorkflowError(COMMAND_USAGE, 'invalid_args')
  const slug = tokens[0] as string
  const refs: string[] = []
  let mode: 'auto' | 'raw' = 'auto'
  const focusParts: string[] = []
  let index = 1
  while (index < tokens.length) {
    const token = tokens[index] as string
    if (token === '--raw') {
      mode = 'raw'
      index += 1
    } else if (token === '--from' && index + 1 < tokens.length) {
      refs.push(...(tokens[index + 1] as string).split(',').map(part => part.trim()).filter(Boolean))
      index += 2
    } else if (token.startsWith('--from=')) {
      refs.push(...token.slice('--from='.length).split(',').map(part => part.trim()).filter(Boolean))
      index += 1
    } else if (token === '--focus' && index + 1 < tokens.length) {
      focusParts.push(tokens[index + 1] as string)
      index += 2
    } else if (token.startsWith('--focus=')) {
      focusParts.push(token.slice('--focus='.length))
      index += 1
    } else {
      focusParts.push(token)
      index += 1
    }
  }
  const focus = focusParts.join(' ').trim()
  return {
    slug,
    refs,
    mode,
    ...focus.length === 0 ? {} : { focus },
  }
}

async function assertDraftAbsent(
  ctx: Context,
  config: ResolvedGraphWorkflowConfig,
  agent: Agent,
  draftRef: string,
  signal?: AbortSignal,
): Promise<void> {
  const fs = ctx.get('fs')
  if (fs === undefined) {
    throw new DistillWorkflowError('distill_write_failed: filesystem service is unavailable', 'distill_write_failed')
  }
  const target = await fs.resolve(join(config.workflowsRoot, draftRef), {
    cwd: workspaceCwd(ctx, agent),
    ...signal === undefined ? {} : { signal },
  })
  if (await fs.stat(target, signal) !== undefined) {
    throw new DistillWorkflowError(
      `distill_exists: draft already exists: ${target.displayPath} — pick another slug or delete it first`,
      'distill_exists',
    )
  }
}

/**
 * Register the human `/workflow save` command when commands are mounted.
 * @param ctx - service context.
 * @param configSource - resolved graph workflow configuration, or a live reader.
 */
export function installDistillCommand(
  ctx: Context,
  configSource: ResolvedGraphWorkflowConfig | (() => ResolvedGraphWorkflowConfig),
): void {
  const initial = typeof configSource === 'function' ? configSource() : configSource
  if (!initial.distill.commandEnabled) return
  const current = (): ResolvedGraphWorkflowConfig => typeof configSource === 'function' ? configSource() : configSource
  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.effect(() => commandCtx.commands.register({
      definitionId: brandString<CommandDefinitionId>('@deepseek-ai/dsh-graph-workflow'),
      name: 'workflow',
      description: 'Save a session run as a draft graph workflow',
      input: { hint: 'save <slug> [--raw] [--from ref1,ref2] [--focus <hint>]' },
      handler: async ({ agent, rawInput, signal }) => {
        const trimmed = rawInput.trim()
        const action = trimmed.split(/\s+/u, 1)[0]?.toLowerCase() ?? ''
        if (action !== 'save') {
          return { kind: 'error', text: COMMAND_USAGE }
        }
        const rest = trimmed.slice(action.length).trim()
        const config = current()
        try {
          const args = parseSaveArgs(rest)
          const slug = normalizeDistillSlug(args.slug, config.distill.maxSlugLength)
          const draftRef = `${slug}-draft`
          const refs = args.refs.length === 0 ? ['current'] : args.refs
          if (refs.length > config.distill.maxSessions) {
            throw new GraphWorkflowError(
              `graph-workflow: too many distill sessions (${refs.length}); maximum is ${config.distill.maxSessions}`,
              'invalid_args',
            )
          }
          await assertDraftAbsent(ctx, config, agent, draftRef, signal)
          const jobs = ctx.get('jobs')
          if (jobs === undefined) {
            return {
              kind: 'error',
              text: 'background jobs unavailable: load @deepseek-ai/dsh-jobs-local and @deepseek-ai/dsh-tool-jobs',
            }
          }
          const jobId = jobs.start({
            kind: 'workflow-distill',
            label: `distill ${draftRef}`,
            owner: agent.id,
            run: (job) => {
              const controller = new AbortController()
              job.updateProgress(`distilling ${draftRef}`)
              const done = distillGraphWorkflow(ctx, config, agent, {
                slug,
                sessions: refs,
                ...args.focus === undefined ? {} : { focus: args.focus },
                mode: args.mode,
                signal: controller.signal,
              }).then((result) => {
                job.updateProgress(`${result.steps} steps`)
                return {
                  status: 'completed' as const,
                  detail: `${result.steps} steps (${result.mode})`,
                  result: JSON.stringify(result),
                }
              }, (error: unknown) => {
                if (controller.signal.aborted) {
                  return { status: 'killed' as const, detail: 'cancelled' }
                }
                const message = renderThrown(error)
                job.append(`${message}\n`)
                return { status: 'failed' as const, detail: message }
              })
              return {
                cancel: (reason?: string) => { controller.abort(reason ?? 'workflow distill job cancelled') },
                done,
              }
            },
          })
          return {
            kind: 'success',
            text: `Distilling \`${draftRef}\` from ${refs.length} session(s) in the background as job ${jobId}.`,
          }
        } catch (error: unknown) {
          return { kind: 'error', text: `Workflow distill failed: ${renderThrown(error)}` }
        }
      },
    }))
  })
}
