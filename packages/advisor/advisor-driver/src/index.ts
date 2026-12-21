/**
 * Agent-lifecycle driver for advisors: durable state synchronization, pacing
 * nudges, completion/commitment/goal gates, checkpoints, stuck detection, and
 * byte-stable tool-result notes.
 *
 * @module @deepseek-ai/dsh-advisor-driver
 */

import type { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import {
  boundContextSummary,
  createUserMessage,
  HarnessError,
} from '@deepseek-ai/dsh-llm'
import type { Message, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import type { PostToolDecision, PreToolDecision } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {
  AdvisorManifest,
  AdvisorProjectionState,
} from '@deepseek-ai/dsh-advisor'
import {
  classifyAction,
  commandOfTool,
  decideDiscussion,
  decideNudge,
  effectiveMaxUses,
  failureSignature,
  manifestsEqual,
  matchExecPattern,
  matchWriteGlob,
  parseCheckpoint,
  recordStuckCounter,
  refusalPayload,
  renderNudgeText,
  userApprovalTargetKey,
  writePathOfTool,
} from '@deepseek-ai/dsh-advisor/policy'
import { doneGateBlocks, openFindings, renderDoneGateMessage } from '@deepseek-ai/dsh-advisor/ledger'
import type { AdvisorActionClass, EffectivePolicy } from '@deepseek-ai/dsh-advisor/policy'

/** Cordis plugin name. */
export const name = 'advisor-driver'

/** Required services. */
export const inject = ['advisor', 'tools']

/** Empty driver configuration; unknown keys fail at load. */
export interface Config {}

/** Schemastery schema for the empty driver config. */
export const Config: z<Config> = z.object({})

interface PendingNote {
  callId: string
  noteId: string
  kind: 'stuck' | 'checkpoint' | 'mid-run'
  text: string
  signature?: string
}

interface PendingCommit {
  manifest: AdvisorManifest
  actionClass: AdvisorActionClass
  targetKey: string
}

interface DoneGateState {
  turn: number
  digest: string
  blocks: number
}

interface AgentRuntimeState {
  lastTurn: number | undefined
  lastBudgetCycle: number
  midRunNotifiedCycle: number | undefined
  stuckCounters: Map<string, number>
  pendingNotes: PendingNote[]
  pendingCommits: Map<string, PendingCommit>
  flushing: Promise<void> | undefined
  doneGate: DoneGateState | undefined
}

function runtimeFor(runtime: WeakMap<Agent, AgentRuntimeState>, agent: Agent): AgentRuntimeState {
  let state = runtime.get(agent)
  if (state === undefined) {
    state = {
      lastTurn: undefined,
      lastBudgetCycle: 0,
      midRunNotifiedCycle: undefined,
      stuckCounters: new Map(),
      pendingNotes: [],
      pendingCommits: new Map(),
      flushing: undefined,
      doneGate: undefined,
    }
    runtime.set(agent, state)
  }
  return state
}

function policyFor(ctx: Context, agent: Agent, state: AdvisorProjectionState): EffectivePolicy {
  const checkpoint = parseCheckpoint(state.ledger.next_checkpoint)
  return ctx.advisor.policyFor(agent.session, checkpoint)
}

function budgetExhausted(state: AdvisorProjectionState, policy: EffectivePolicy): boolean {
  const limit = effectiveMaxUses(policy, state.cumulativeSteps)
  return limit > 0 && state.used >= limit
}

function doneGateDigest(state: AdvisorProjectionState): string {
  // Digest only progress-bearing state, not the gate's own pending marker.
  const openIds = openFindings(state.ledger).map(item => item.id).sort()
  const writtenFiles = [...state.writtenFiles].sort()
  return createHash('sha256').update(JSON.stringify({
    openIds,
    used: state.used,
    ledgerUpdatedAt: state.ledger.updatedAt ?? '',
    workSteps: state.workSteps,
    cumulativeSteps: state.cumulativeSteps,
    writtenFiles,
  })).digest('hex')
}

function argsRecord(args: unknown): Record<string, unknown> | undefined {
  return args !== null && typeof args === 'object' && !Array.isArray(args)
    ? args as Record<string, unknown>
    : undefined
}

function lastAssistantMessage(messages: readonly Message[]): Extract<Message, { role: 'assistant' }> | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role === 'assistant') return message
  }
  return undefined
}

function assistantText(message: Extract<Message, { role: 'assistant' }> | undefined): string {
  if (message === undefined) return ''
  const parts: string[] = []
  for (const block of message.content) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('\n')
}

function assistantHasToolCall(message: Extract<Message, { role: 'assistant' }> | undefined): boolean {
  return message !== undefined && message.content.some(block => block.type === 'tool-call')
}

function advisorSource(marker: string, summary: string): {
  kind: 'advisor'
  marker: string
  form: 'notice'
  summary: string
} {
  return {
    kind: 'advisor',
    marker,
    form: 'notice',
    summary: boundContextSummary(summary),
  }
}

function createAdvisorMessage(marker: string, summary: string, text: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: advisorSource(marker, summary),
  })
}

function logWarning(ctx: Context, message: string, error: unknown): void {
  ctx.logger.warn(`advisor-driver: ${message}: ${error instanceof Error ? error.message : String(error)}`)
}

/**
 * Install advisor agent and tool lifecycle listeners.
 * @param ctx - plugin context carrying advisor and tools services.
 * @param config - empty configuration; any key fails at load.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const keys = Object.keys(config)
  if (keys.length > 0) {
    throw new HarnessError(`advisor-driver: unsupported config key "${keys[0] ?? ''}"`, 'invalid_args')
  }
  const runtime = new WeakMap<Agent, AgentRuntimeState>()

  /** Queue a tool note for the eventual logged result of one call. */
  const queueNote = (agent: Agent, note: PendingNote): void => {
    const state = runtimeFor(runtime, agent)
    if (state.pendingNotes.some(item => item.noteId === note.noteId)) return
    state.pendingNotes.push(note)
    while (state.pendingNotes.length > 60) state.pendingNotes.shift()
  }

  /** Append queued notes once their target tool/result exists in the durable log. */
  const flushPendingNotes = async (agent: Agent): Promise<void> => {
    const state = runtimeFor(runtime, agent)
    if (state.flushing !== undefined) {
      await state.flushing
      return
    }
    const run = (async (): Promise<void> => {
      if (state.pendingNotes.length === 0) return
      const session = agent.session
      const events = await session.readEvents()
      const seqByCall = new Map<string, SessionSeq>()
      for (const event of events) {
        if (event.type === 'tool/result') {
          seqByCall.set(event.data.message.source.callId, event.seq)
        }
      }
      const remaining: PendingNote[] = []
      for (const note of state.pendingNotes) {
        const current = ctx.advisor.stateOf(session)
        if (current.notes.some(existing => existing.noteId === note.noteId)) continue
        const targetSeq = seqByCall.get(note.callId)
        if (targetSeq === undefined) {
          remaining.push(note)
          continue
        }
        if (note.kind === 'stuck' && note.signature !== undefined
          && !current.stuckIds.includes(targetSeq) && current.stuckIds.length < 50) {
          session.append('advisor/stuck', {
            callSeq: targetSeq,
            signature: note.signature,
            text: note.text,
          })
        }
        const afterStuck = ctx.advisor.stateOf(session)
        if (!afterStuck.notes.some(existing => existing.noteId === note.noteId)) {
          session.append('advisor/tool-note', {
            noteId: note.noteId,
            targetSeq,
            kind: note.kind,
            text: note.text,
          })
        }
      }
      state.pendingNotes = remaining
    })()
    state.flushing = run
    try {
      await run
    } finally {
      if (state.flushing === run) state.flushing = undefined
    }
  }

  /** Emit one blocking gate and steer the model to continue. */
  const blockWithGate = (
    agent: Agent,
    gate: { kind: 'done' | 'commit' | 'goal'; message: string; findings?: string[]; reason?: string },
    marker: string,
  ): void => {
    agent.session.append('advisor/gate', {
      kind: gate.kind,
      decision: 'block',
      message: gate.message,
      ...gate.findings === undefined ? {} : { findings: gate.findings },
      ...gate.reason === undefined ? {} : { reason: gate.reason },
    })
    agent.steer(createAdvisorMessage(marker, `Advisor ${gate.kind} gate`, gate.message))
  }

  ctx.on('agent/pre-step', async (payload, next): Promise<PreStepDecision> => {
    const { agent, turn, messages } = payload
    try {
      ctx.advisor.synchronizeTranscript(agent.session)
      const state = runtimeFor(runtime, agent)
      if (state.lastTurn !== turn) {
        state.lastTurn = turn
        state.stuckCounters.clear()
        state.doneGate = undefined
      }
      if (messages.some(message => message.source.kind === 'user')) {
        state.stuckCounters.clear()
        state.doneGate = undefined
      }
      await flushPendingNotes(agent)
    } catch (error: unknown) {
      logWarning(ctx, 'pre-step failed', error)
    }
    return next()
  })

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const agent = exec.agent
    if (agent === undefined) return next()
    try {
      const session = agent.session
      ctx.advisor.synchronizeTranscript(session)
      if (!ctx.advisor.enabledFor(session)) return await next()
      const state = ctx.advisor.stateOf(session)
      const policy = policyFor(ctx, agent, state)
      const checkpoint = parseCheckpoint(state.ledger.next_checkpoint)
      if (checkpoint?.kind === 'before_write') {
        const path = writePathOfTool(exec.name, exec.arguments)
        const key = `${state.used}:before_write:${checkpoint.arg}`
        if (path !== undefined && matchWriteGlob(checkpoint.arg, path)
          && !budgetExhausted(state, policy) && state.checkpointFired[key] !== true) {
          const noteId = `before_write:${exec.callId}`
          const text = `Advisor checkpoint (before_write): call the advisor before writing ${path} (matched ${checkpoint.arg}).`
          session.append('advisor/checkpoint', {
            checkpointId: key,
            kind: 'before_write',
            fired: true,
            noteId,
          })
          queueNote(agent, { callId: exec.callId, noteId, kind: 'checkpoint', text })
          return { kind: 'deny', reason: text }
        }
      }
      const actionClass = classifyAction(exec.name, exec.arguments)
      if (policy.goal_complete_gate && ctx.advisor.config.goal_complete_gate
        && exec.name === 'update_goal' && argsRecord(exec.arguments)?.['action'] === 'complete'
        && !budgetExhausted(state, policy)) {
        const manifestResult = await ctx.advisor.manifestOf(agent)
        if (!ctx.advisor.reviewCovers(state, manifestResult.manifest, null, 'other')) {
          const message = refusalPayload('advisor_review_required')
          session.append('advisor/gate', {
            kind: 'goal',
            decision: 'block',
            message,
            reason: 'advisor_review_required',
          })
          return { kind: 'deny', reason: message }
        }
      }
      if (actionClass !== 'other' && ctx.advisor.config.commit_gate) {
        const candidate = actionClass === 'local_commit'
          ? await ctx.advisor.commitCandidateOf(agent)
          : null
        if (actionClass === 'local_commit' && candidate === 'unknown') {
          const message = 'advisor: commit candidate unavailable; refusing the commit without a readable index manifest.'
          session.append('advisor/gate', {
            kind: 'commit',
            decision: 'block',
            message,
            reason: actionClass,
          })
          return { kind: 'deny', reason: message }
        }
        if (actionClass === 'local_commit' && candidate !== null
          && Object.keys(candidate).length === 0) {
          return await next()
        }
        const manifestResult = await ctx.advisor.manifestOf(agent)
        const manifest = manifestResult.manifest
        if (ctx.advisor.reviewCovers(state, manifest, candidate, actionClass)) return await next()
        const targetKey = userApprovalTargetKey(actionClass, manifest, candidate)
        const manifestKnown = manifest !== 'unknown' && manifest.paths !== 'unknown'
        const matching = manifestKnown
          ? ctx.advisor.activeUserApprovals(session).find(approval =>
            approval.actionClass === actionClass && manifestsEqual(approval.manifest, manifest))
          : undefined
        if (matching !== undefined) {
          if (ctx.advisor.consumeUserApproval(session, matching.approvalId, exec.callId)) return await next()
        }
        const message = `ADVISOR GATE (commit): ${actionClass} action requires an approved advisor review or a one-shot user approval before it runs.`
        session.append('advisor/gate', {
          kind: 'commit',
          decision: 'block',
          message,
          reason: actionClass,
        })
        const runtimeState = runtimeFor(runtime, agent)
        runtimeState.pendingCommits.set(exec.callId, { manifest, actionClass, targetKey })
        if (runtimeState.pendingCommits.size > 20) {
          const first = runtimeState.pendingCommits.keys().next().value
          if (first !== undefined) runtimeState.pendingCommits.delete(first)
        }
        return { kind: 'ask', reason: message }
      }
      return await next()
    } catch (error: unknown) {
      logWarning(ctx, `pre-execute failed for ${exec.name}`, error)
      return await next()
    }
  })

  ctx.on('tools/execute', async (exec, next) => {
    const agent = exec.agent
    if (agent !== undefined) {
      try {
        const runtimeState = runtimeFor(runtime, agent)
        const pending = runtimeState.pendingCommits.get(String(exec.callId))
        if (pending !== undefined) {
          runtimeState.pendingCommits.delete(String(exec.callId))
          if (pending.manifest !== 'unknown' && pending.manifest.paths !== 'unknown') {
            const approvalId = ctx.advisor.approveUserAction(agent, {
              manifest: pending.manifest,
              actionClass: pending.actionClass,
              targetKey: pending.targetKey,
            })
            ctx.advisor.consumeUserApproval(agent, approvalId, String(exec.callId))
          }
        }
      } catch (error: unknown) {
        logWarning(ctx, `execute approval recording failed for ${exec.name}`, error)
      }
    }
    return next()
  })

  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    const agent = exec.agent
    if (agent === undefined) return next()
    try {
      const session = agent.session
      const runtimeState = runtimeFor(runtime, agent)
      if (exec.name === 'advisor') {
        runtimeState.stuckCounters.clear()
        runtimeState.midRunNotifiedCycle = undefined
        return await next()
      }
      if (!ctx.advisor.enabledFor(session)) return await next()
      const state = ctx.advisor.stateOf(session)
      const policy = policyFor(ctx, agent, state)
      if (state.used !== runtimeState.lastBudgetCycle) {
        runtimeState.lastBudgetCycle = state.used
        runtimeState.midRunNotifiedCycle = undefined
      }
      const exhausted = budgetExhausted(state, policy)
      if (policy.stuck_detection && state.mode === 'coding' && !exhausted) {
        const signature = failureSignature(exec.name, result)
        if (signature !== null) {
          const { report } = recordStuckCounter(runtimeState.stuckCounters, signature)
          if (report && state.stuckIds.length < 50) {
            const text = 'same failure as an earlier attempt: call the advisor with focus on what fails and what you tried, before trying to fix it again.'
            queueNote(agent, {
              callId: exec.callId,
              noteId: `stuck:${exec.callId}`,
              kind: 'stuck',
              text,
              signature,
            })
          }
        }
      }
      const checkpoint = parseCheckpoint(state.ledger.next_checkpoint)
      const command = commandOfTool(exec.name, exec.arguments)
      if (checkpoint?.kind === 'after_exec' && command !== undefined
        && matchExecPattern(checkpoint.arg, command) && !exhausted) {
        const key = `${state.used}:after_exec:${checkpoint.arg}`
        if (state.checkpointFired[key] !== true) {
          const noteId = `after_exec:${exec.callId}`
          const text = `Advisor checkpoint (after_exec): call the advisor now, after running ${command}.`
          session.append('advisor/checkpoint', {
            checkpointId: key,
            kind: 'after_exec',
            fired: true,
            noteId,
          })
          queueNote(agent, { callId: exec.callId, noteId, kind: 'checkpoint', text })
        }
      }
      const path = writePathOfTool(exec.name, exec.arguments)
      if (!result.isError && path !== undefined && state.mode === 'coding'
        && !exhausted && policy.mid_run_checkpoints
        && policy.review_policy !== 'evidence'
        && (state.workSteps >= policy.reconsult_gap || state.writtenFiles.length >= policy.checkpoint_files)
        && runtimeState.midRunNotifiedCycle !== state.used) {
        runtimeState.midRunNotifiedCycle = state.used
        const noteId = `mid-run:${exec.callId}`
        const text = `Advisor mid-run checkpoint: ${state.workSteps} working steps and ${state.writtenFiles.length} changed files since the last consult. Call the advisor before writing further.`
        queueNote(agent, { callId: exec.callId, noteId, kind: 'mid-run', text })
      }
      return await next()
    } catch (error: unknown) {
      logWarning(ctx, `post-execute failed for ${exec.name}`, error)
      return await next()
    }
  })

  ctx.on('agent/turn-stopping', async ({ agent, turn }): Promise<void> => {
    try {
      const session = agent.session
      ctx.advisor.synchronizeTranscript(session)
      await flushPendingNotes(agent)
      if (!ctx.advisor.enabledFor(session)) return
      const state = ctx.advisor.stateOf(session)
      const policy = policyFor(ctx, agent, state)
      const exhausted = budgetExhausted(state, policy)
      const openFindingBlock = doneGateBlocks(state.ledger, false)
      const doneWhenBlock = ctx.advisor.config.done_gate_done_when
        && (state.ledger.done_when ?? []).some(item => item.status !== 'met')
      if (ctx.advisor.config.ledger && state.mode === 'coding'
        && !exhausted
        && (doneWhenBlock || (openFindingBlock && state.ledger.awaiting_user !== true))) {
        const runtimeState = runtimeFor(runtime, agent)
        const digest = doneGateDigest(state)
        const previous = runtimeState.doneGate
        const sameState = previous?.turn === turn && previous.digest === digest
        const priorBlocks = previous?.turn === turn ? previous.blocks : 0
        const maxBlocks = ctx.advisor.config.done_gate_max_blocks_per_turn
        if (sameState) {
          ctx.logger.warn(`advisor-driver: released done gate without steering because the same ledger state was already blocked in turn ${turn}; open findings remain in the ledger`)
          return
        }
        if (priorBlocks >= maxBlocks) {
          ctx.logger.warn(`advisor-driver: released done gate without steering after ${priorBlocks} blocks in turn ${turn} reached the per-turn cap; open findings remain in the ledger`)
          return
        }
        const message = renderDoneGateMessage(
          state.ledger,
          ctx.advisor.config.done_gate_done_when,
          policy.review_policy === 'evidence',
        )
        const findings = [...state.ledger.must_fix, ...state.ledger.verify]
        const marker = `gate:done:${state.used}:${turn}:${state.ledger.must_fix.length}:${state.ledger.verify.length}`
        blockWithGate(agent, { kind: 'done', message, findings }, marker)
        runtimeState.doneGate = { turn, digest, blocks: priorBlocks + 1 }
        return
      }
      if (state.ledger.awaiting_user === true) return
      const messages = session.deriveMessages()
      const assistant = lastAssistantMessage(messages)
      const text = assistantText(assistant)
      const finalAnswer = assistant !== undefined && !assistantHasToolCall(assistant) && text.trim().length > 0
      if (!finalAnswer) return
      let kind: 'coding_result' | 'first' | 'reconsult' | 'discussion' | 'unreviewed_change' | null = null
      const codingResultDone = state.mode === 'coding' && state.cumulativeSteps > 0
      if (policy.review_policy !== 'evidence' || state.mode === 'coding') {
        kind = decideNudge({
          policy,
          consultedInRun: state.consultedInRun,
          workSteps: state.workSteps,
          codingResultDone,
        })
      }
      if (kind === null) {
        kind = decideDiscussion({
          policy,
          mode: state.mode,
          consultedInRun: state.consultedInRun,
          workSteps: state.workSteps,
          draftChars: text.length,
        })
      }
      if (kind === null && policy.review_nudge && state.mode === 'coding'
        && state.writtenFiles.length > 0 && state.review?.approved !== true) {
        kind = 'unreviewed_change'
      }
      if (kind === null) return
      const marker = `nudge:${kind}:${state.used}:${state.workSteps}:${state.writtenFiles.length}`
      if (state.lastNudge?.marker === marker) return
      const nudgeText = renderNudgeText(kind, {
        workSteps: state.workSteps,
        reconsultGap: policy.reconsult_gap,
        firstGap: policy.first_consult_gap,
      })
      session.append('advisor/nudge', { kind, text: nudgeText, marker })
      agent.steer(createAdvisorMessage(marker, `Advisor ${kind} nudge`, nudgeText))
    } catch (error: unknown) {
      logWarning(ctx, 'turn-stopping failed', error)
    }
  })

}
