/**
 * Stable model-visible text rendering and result extraction for graph workflow steps.
 *
 * @module @deepseek-ai/dsh-graph-workflow/prompt
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { GraphDefinition, GraphStep, GraphRunId } from './types.ts'

/** Result of extracting the final JSON value from model text. */
export interface ExtractedJson {
  /** Whether any JSON value was found and parsed. */
  found: boolean
  /** Parsed value when found. */
  value?: JsonValue
}

/**
 * Join the text blocks of message content.
 * @param content - message content blocks.
 * @returns newline-joined text blocks.
 */
export function textOfContent(content: readonly { type?: string; text?: string }[]): string {
  return content
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text ?? '')
    .join('\n')
}

/** Try to parse one candidate string as lossless JSON. */
function parseJson(candidate: string): { ok: true; value: JsonValue } | { ok: false } {
  try {
    const value: unknown = JSON.parse(candidate)
    if (value === undefined) return { ok: false }
    return { ok: true, value: value as JsonValue }
  } catch (error: unknown) {
    void error
    return { ok: false }
  }
}

/** Find balanced top-level JSON object substrings in text. */
function balancedObjects(text: string): string[] {
  const found: string[] = []
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== '{') continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let index = start; index < text.length; index++) {
      const char = text[index]
      if (inString) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') inString = false
        continue
      }
      if (char === '"') inString = true
      else if (char === '{') depth += 1
      else if (char === '}') {
        depth -= 1
        if (depth === 0) {
          found.push(text.slice(start, index + 1))
          start = index
          break
        }
      }
    }
  }
  return found
}

/**
 * Extract the last JSON value from model text, preferring a final ```json
 * fence, then any fenced block, then the last balanced JSON object.
 * @param text - assistant message text.
 * @returns the parsed value and whether one was found.
 */
export function extractLastJson(text: string): ExtractedJson {
  const jsonBlocks: string[] = []
  const anyBlocks: string[] = []
  const fencePattern = /```([^\n`]*)\r?\n([\s\S]*?)```/gu
  for (const match of text.matchAll(fencePattern)) {
    const language = (match[1] ?? '').trim().toLowerCase()
    const content = match[2] ?? ''
    anyBlocks.push(content)
    if (language === 'json') jsonBlocks.push(content)
  }
  for (let index = jsonBlocks.length - 1; index >= 0; index--) {
    const parsed = parseJson(jsonBlocks[index] ?? '')
    if (parsed.ok) return { found: true, value: parsed.value }
  }
  for (let index = anyBlocks.length - 1; index >= 0; index--) {
    const parsed = parseJson(anyBlocks[index] ?? '')
    if (parsed.ok) return { found: true, value: parsed.value }
  }
  const objects = balancedObjects(text)
  for (let index = objects.length - 1; index >= 0; index--) {
    const parsed = parseJson(objects[index] ?? '')
    if (parsed.ok) return { found: true, value: parsed.value }
  }
  return { found: false }
}

/**
 * Normalize text for `user_quote` matching: lowercase, strip quote marks, and
 * collapse whitespace.
 * @param value - raw user answer or declared quote.
 * @returns normalized comparison text.
 */
export function normalizeQuoteText(value: string): string {
  return value
    .toLowerCase()
    .replaceAll(/[\u0022\u0027\u0060\u201c\u201d\u2018\u2019\u2032\u2033]/gu, '')
    .replaceAll(/\s+/gu, ' ')
    .trim()
}

/**
 * Whether the normalized declared quote is contained in the normalized answer.
 * @param quote - declared `user_quote`.
 * @param answer - actual user answer.
 * @returns true when the answer contains the quote.
 */
export function userQuoteMatches(quote: string, answer: string): boolean {
  const normalizedQuote = normalizeQuoteText(quote)
  if (normalizedQuote.length === 0) return true
  return normalizeQuoteText(answer).includes(normalizedQuote)
}

/** Inputs for rendering one injected step prompt. */
export interface StepPromptInput {
  definition: GraphDefinition
  step: GraphStep
  runId: GraphRunId
  input: JsonValue
  attempt: number
  /** Verbatim engine rejection message from a previous attempt. */
  previousError?: string
  /** Actual user answer for an answered human step. */
  userAnswer?: string
}

/**
 * Render the deterministic model-visible step prompt.
 * @param prompt - workflow, step, input, attempt, and retry/answer context.
 * @returns the complete prompt text.
 */
export function renderStepPrompt(prompt: StepPromptInput): string {
  const { definition, step, runId, input, attempt } = prompt
  const lines: string[] = [
    `Workflow: ${definition.name}`,
    `Run: ${runId}`,
    `Attempt: ${attempt}`,
    '',
    'Workflow input (JSON):',
    JSON.stringify(input, null, 2),
    '',
    `Step: ${step.slug} (${step.type}${step.title === undefined ? '' : ` — ${step.title}`})`,
    '',
    step.prose,
  ]
  if (step.type === 'human') {
    if (prompt.userAnswer === undefined) {
      lines.push('', 'This is a human step. The user has not answered yet: wait for the user and do not report a final JSON result until they answer.')
    } else {
      lines.push('', 'The user has answered:', prompt.userAnswer)
      if (step.userQuote !== undefined) {
        lines.push('', `The final JSON result must include the user's answer to this required quote: ${JSON.stringify(step.userQuote)}`)
      }
    }
  }
  if (step.edges.length >= 2) {
    lines.push('', `Required route choices: ${step.edges.map(edge => edge.to).join(', ')}`)
  }
  if (prompt.previousError !== undefined) {
    lines.push('', 'The previous attempt was rejected by the workflow engine with this exact message:', prompt.previousError)
  }
  if (step.schema !== undefined) {
    lines.push(
      '',
      'Output JSON schema:',
      JSON.stringify(step.schema, null, 2),
      '',
      'Example output:',
      JSON.stringify(exampleForPrompt(step), null, 2),
    )
  }
  lines.push('', 'Finish this step by responding with one final JSON object.')
  return lines.join('\n')
}

/** Build a minimal schema example without importing the engine module (kept stable). */
function exampleForPrompt(step: GraphStep): JsonValue {
  if (step.schema?.enum !== undefined && step.schema.enum.length > 0) return step.schema.enum[0] ?? null
  if (step.schema?.type === 'object') {
    const out: Record<string, JsonValue> = {}
    for (const key of step.schema.required ?? []) {
      const child = step.schema.properties?.[key]
      if (child?.type === 'string') out[key] = ''
      else if (child?.type === 'number' || child?.type === 'integer') out[key] = 0
      else if (child?.type === 'boolean') out[key] = false
      else out[key] = null
    }
    return out
  }
  if (step.schema?.type === 'array') return []
  if (step.schema?.type === 'string') return ''
  if (step.schema?.type === 'number' || step.schema?.type === 'integer') return 0
  if (step.schema?.type === 'boolean') return false
  return null
}
