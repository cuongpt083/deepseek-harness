/**
 * Pure deterministic payload optimizer transforms: junk classification,
 * deterministic content rewrites, and block-aligned history-trim cuts.
 * @module @deepseek-ai/dsh-context-optimizer/optimizer
 */

import type { ContentBlock, Message, ToolCallBlock } from '@deepseek-ai/dsh-llm'

/** Short standalone acknowledgements whose surrounding exchange is junk. */
export const TRIVIAL_ACKS: ReadonlySet<string> = new Set([
  '',
  'HEARTBEAT_OK',
  'NO_REPLY',
  'REPLY_SKIP',
  'NO FIRINGS',
])

/** Minimum command length before a one-shot heredoc body is elided. */
export const HEREDOC_MIN_CHARS = 1500

/** Minimum tool-result text length before deterministic head/tail elision. */
export const DEFAULT_RESULT_MAX_CHARS = 50_000

/** Retained leading characters when a large tool result is elided. */
export const RESULT_HEAD_CHARS = 3000

/** Retained trailing characters when a large tool result is elided. */
export const RESULT_TAIL_CHARS = 1500

/** Characters removed from the middle count reported in the elision marker. */
export const RESULT_ELIDED_BASE_CHARS = RESULT_HEAD_CHARS + RESULT_TAIL_CHARS

/** Error text emitted by shell/executor tools after a failed invocation. */
const ERROR_HINT = '[Analyze the error above and try a different approach.]'

/** A heredoc body opener inside a shell command. */
const HEREDOC = /<<-?\s*['"]?[A-Za-z_]+/

/** A single stale reminder block embedded in a tool result. */
const NUDGE_PATTERN = '<system-reminder>(?:(?!</system-reminder>)[\\s\\S])*?\\[(?:todo|prune|advisor)-nudge\\](?:(?!</system-reminder>)[\\s\\S])*?</system-reminder>\\s*'
const NUDGE_TEST = new RegExp(NUDGE_PATTERN, 'i')

/** Options controlling junk classification and rewrite thresholds. */
export interface OptimizeMessageOptions {
  /** Number of leading messages eligible for classification; defaults to the last user message index. */
  limit?: number
  /** Text length above which tool results are elided. */
  resultMaxChars?: number
  /** Whether oversized tool results are elided; false leaves them to compaction. */
  elideResults?: boolean
}

/** Result of classifying messages before a live turn. */
export interface JunkClassification {
  /** Indices of messages omitted from the outgoing payload. */
  dropped: ReadonlySet<number>
  /** Indices of messages rewritten in place. */
  rewritten: ReadonlySet<number>
}

function isTextBlock(block: ContentBlock): block is Extract<ContentBlock, { type: 'text' }> {
  return block.type === 'text'
}

function isToolCallBlock(block: ContentBlock): block is ToolCallBlock {
  return block.type === 'tool-call'
}

/**
 * Extract plain text from message content blocks.
 * @param content - message content blocks.
 * @returns text blocks joined with newlines.
 */
export function messageText(content: readonly ContentBlock[]): string {
  return content.filter(isTextBlock).map(block => block.text).join('\n')
}

/**
 * List tool-call blocks of an assistant message.
 * @param message - message to inspect.
 * @returns tool-call blocks in content order.
 */
export function toolCallsOf(message: Message): ToolCallBlock[] {
  return message.content.filter(isToolCallBlock)
}

function isErrorResult(message: Message): boolean {
  if (message.role !== 'tool') return false
  const text = messageText(message.content).replace(/^\s+/u, '')
  return text.startsWith('Error') || text.includes(ERROR_HINT)
}

function hasTrivialAck(text: string): boolean {
  return TRIVIAL_ACKS.has(text) || TRIVIAL_ACKS.has(text.toUpperCase())
}

/**
 * Deterministically shrink a one-shot heredoc command body.
 * @param command - shell command text.
 * @returns reduced command, or null when no rewrite applies.
 */
export function rewriteCommand(command: string): string | null {
  if (command.length <= HEREDOC_MIN_CHARS || !HEREDOC.test(command)) return null
  const firstLine = command.split('\n', 1)[0] ?? ''
  const head = firstLine.slice(0, 400)
  return `${head}\n…[auto-optimize: one-shot script body elided, ${command.length} chars]`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Deterministically shrink a tool-call arguments string containing a heredoc command.
 * @param argumentsText - raw JSON arguments string.
 * @returns replacement arguments string, or null when no rewrite applies.
 */
export function rewriteToolArguments(argumentsText: string): string | null {
  if (argumentsText.length <= HEREDOC_MIN_CHARS) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsText)
  } catch (_invalidJson) {
    // Malformed model tool arguments are not candidates for deterministic rewriting.
    return null
  }
  if (!isRecord(parsed)) return null
  const command = parsed['command']
  if (typeof command !== 'string') return null
  const shrunk = rewriteCommand(command)
  if (shrunk === null) return null
  return JSON.stringify({ ...parsed, command: shrunk })
}

function elideResultText(text: string, resultMaxChars: number): string {
  if (text.length <= resultMaxChars) return text
  const elided = text.length - RESULT_ELIDED_BASE_CHARS
  return `${text.slice(0, RESULT_HEAD_CHARS)}\n…[auto-optimize: ${elided} chars elided]…\n${text.slice(-RESULT_TAIL_CHARS)}`
}

/**
 * Rewrite one message deterministically for cold-cache elision and old-reminder cleanup.
 * @param message - projected message to rewrite.
 * @param options - result elision threshold and enablement.
 * @returns the rewritten message, or null when no change applies.
 */
export function rewriteMessage(message: Message, options: OptimizeMessageOptions = {}): Message | null {
  const resultMaxChars = options.resultMaxChars ?? DEFAULT_RESULT_MAX_CHARS
  const elideResults = options.elideResults ?? true
  if (message.role === 'tool') {
    const allText = message.content.every(isTextBlock)
    if (allText) {
      const original = message.content.map(block => isTextBlock(block) ? block.text : '').join('\n')
      const stripped = original.replace(new RegExp(NUDGE_PATTERN, 'gi'), '')
      const modified = stripped !== original
      const text = modified ? stripped.trim() : original
      const output = elideResults ? elideResultText(text, resultMaxChars) : text
      if (!modified && output === original) return null
      return { ...message, content: [{ type: 'text', text: output }] }
    }
    const replacements = new Map<number, ContentBlock>()
    for (const [index, block] of message.content.entries()) {
      if (!isTextBlock(block)) continue
      const stripped = block.text.replace(new RegExp(NUDGE_PATTERN, 'gi'), '')
      if (stripped === block.text) continue
      replacements.set(index, { ...block, text: stripped.trim() })
    }
    if (replacements.size === 0) return null
    const content = message.content.map((block, index): ContentBlock => replacements.get(index) ?? block)
    return { ...message, content }
  }
  if (message.role !== 'assistant') return null
  const replacements = new Map<number, ContentBlock>()
  for (const [index, block] of message.content.entries()) {
    if (!isToolCallBlock(block)) continue
    const rewritten = rewriteToolArguments(block.arguments)
    if (rewritten === null) continue
    replacements.set(index, { ...block, arguments: rewritten })
  }
  if (replacements.size === 0) return null
  const content = message.content.map((block, index): ContentBlock => replacements.get(index) ?? block)
  return { ...message, content }
}

/**
 * Select messages dropped or rewritten from the prefix before the live turn.
 * @param messages - projected messages in model-visible order.
 * @param options - eligible limit and result-rewrite settings.
 * @returns indices to omit and indices to rewrite in place.
 */
export function classifyJunk(
  messages: readonly Message[],
  options: OptimizeMessageOptions = {},
): JunkClassification {
  const resultMaxChars = options.resultMaxChars ?? DEFAULT_RESULT_MAX_CHARS
  const elideResults = options.elideResults ?? true
  let defaultLimit = messages.length
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') {
      defaultLimit = index
      break
    }
  }
  const limit = Math.max(0, Math.min(options.limit ?? defaultLimit, messages.length))
  const dropped = new Set<number>()
  const rewritten = new Set<number>()
  const resultsByCall = new Map<string, { index: number; message: Message }>()
  for (let index = 0; index < limit; index += 1) {
    const message = messages[index]
    if (message?.role === 'tool') {
      resultsByCall.set(message.toolCallId, { index, message })
    }
  }
  for (let index = 0; index < limit; index += 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (message.role === 'system' || message.role === 'developer') continue
    const text = messageText(message.content).trim()
    const calls = toolCallsOf(message)
    if (message.role === 'user' && index + 1 < limit) {
      const next = messages[index + 1]
      if (next?.role === 'assistant') {
        const nextText = messageText(next.content).trim()
        if (toolCallsOf(next).length === 0 && nextText.length > 0 && hasTrivialAck(nextText)) {
          dropped.add(index)
          dropped.add(index + 1)
          continue
        }
      }
    }
    if (message.role === 'assistant' && calls.length === 0 && text.length === 0) {
      dropped.add(index)
      continue
    }
    if (message.role === 'assistant' && calls.length > 0 && text.length === 0) {
      const results = calls.map(call => resultsByCall.get(call.id))
      if (results.every(result => result !== undefined && isErrorResult(result.message))) {
        dropped.add(index)
        for (const result of results) {
          if (result !== undefined) dropped.add(result.index)
        }
        continue
      }
    }
    if (message.role === 'assistant' && calls.some(call => rewriteToolArguments(call.arguments) !== null)) {
      rewritten.add(index)
      continue
    }
    if (message.role === 'tool') {
      const raw = messageText(message.content)
      if ((elideResults && raw.length > resultMaxChars) || NUDGE_TEST.test(raw)) {
        rewritten.add(index)
      }
    }
  }
  return { dropped, rewritten }
}

/**
 * Pick a block-aligned trim cut at a turn-start index.
 * @param messages - candidate effective messages in model-visible order.
 * @param starts - ascending indices of turn-start messages.
 * @param maxTurns - maximum retained turns.
 * @param keepLastAssistants - minimum assistant messages retained after the cut.
 * @returns the cut index (a turn start), or null when no cut applies.
 */
export function selectTrimCutFromStarts(
  messages: readonly Message[],
  starts: readonly number[],
  maxTurns: number,
  keepLastAssistants: number,
): number | null {
  if (starts.length <= maxTurns) return null
  const block = Math.max(1, Math.floor(maxTurns / 2))
  let dropTurns = Math.ceil((starts.length - maxTurns) / block) * block
  if (dropTurns >= starts.length) return null
  while (dropTurns > 0) {
    const cut = starts[dropTurns]
    if (cut === undefined) return null
    const assistantsAfter = messages.slice(cut).filter(message => message.role === 'assistant').length
    if (assistantsAfter >= keepLastAssistants) return cut
    dropTurns -= 1
  }
  return null
}

/**
 * Pick a block-aligned trim cut at user-message boundaries.
 * @param messages - candidate messages in model-visible order.
 * @param maxTurns - maximum retained user turns.
 * @param keepLastAssistants - minimum assistant messages retained after the cut.
 * @returns the cut index (a user message), or null when no cut applies.
 */
export function selectTrimCut(
  messages: readonly Message[],
  maxTurns: number,
  keepLastAssistants: number,
): number | null {
  const starts: number[] = []
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') starts.push(index)
  }
  return selectTrimCutFromStarts(messages, starts, maxTurns, keepLastAssistants)
}
