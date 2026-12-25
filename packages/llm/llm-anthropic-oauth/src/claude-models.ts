/**
 * Claude model-family wire rules for thinking-off requests, ported from
 * nanobot/NGTutorBot's shared `claude_models` compatibility thresholds.
 * @module @deepseek-ai/dsh-llm-anthropic-oauth/claude-models
 */

import type { PiAiRequestPayloadContext } from '@deepseek-ai/dsh-llm-pi-ai'

const CLAUDE_MODEL_VERSION = /claude-(?<family>[a-z]+)-(?<major>\d+)(?:-(?<minor>\d{1,2})(?=-|$))?/u

/** These models cannot turn thinking off; the lowest adaptive effort is the closest match. */
const THINKING_ALWAYS_ON_MIN_VERSIONS: Readonly<Record<string, readonly [number, number]>> = {
  opus: [5, 5],
  fable: [5, 1],
  mythos: [5, 1],
}

/** How one Claude model represents a request to turn thinking off. */
export type ClaudeThinkingOffMode = 'between_tools' | 'adaptive_low'

function atLeast(
  version: { readonly family: string; readonly major: number; readonly minor: number },
  minimums: Readonly<Record<string, readonly [number, number]>>,
): boolean {
  const minimum = minimums[version.family]
  if (minimum === undefined) return false
  return version.major > minimum[0] || (version.major === minimum[0] && version.minor >= minimum[1])
}

/**
 * Resolve the thinking-off wire mode introduced for newer Claude families.
 * @param modelId - provider-owned model id, with or without a vendor prefix.
 * @returns the mode, or `undefined` when the model keeps its existing behavior.
 */
export function claudeThinkingOffMode(modelId: string): ClaudeThinkingOffMode | undefined {
  const match = CLAUDE_MODEL_VERSION.exec(modelId.toLowerCase())
  if (match === null) return undefined
  const family = match.groups?.family
  const major = match.groups?.major
  if (family === undefined || major === undefined) return undefined
  const version = {
    family,
    major: Number(major),
    minor: Number(match.groups?.minor ?? '0'),
  }
  if (Number.isNaN(version.major) || Number.isNaN(version.minor)) return undefined
  if (version.family === 'sonnet' && version.major === 5 && version.minor === 5) return 'between_tools'
  if (version.family === 'sonnet' && version.major === 5 && version.minor === 6) return 'adaptive_low'
  if (atLeast(version, THINKING_ALWAYS_ON_MIN_VERSIONS)) return 'adaptive_low'
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Apply the model-family thinking-off mode to one Anthropic Messages payload.
 * Active reasoning requests keep their existing payload; only the unsupported
 * temperature parameter is removed where these newer models reject it.
 * @param request - immutable routing metadata and resolved reasoning level.
 * @param payload - fresh request body built by pi-ai.
 * @param capabilities - reported thinking support; unknown flags use the model-family rule.
 * @returns a replacement payload, or `undefined` when the model is unchanged.
 */
export function prepareClaudePayload(
  request: PiAiRequestPayloadContext,
  payload: Record<string, unknown>,
  capabilities?: import('./catalog.ts').ModelCapabilities | null,
): Record<string, unknown> | undefined {
  if (request.api !== 'anthropic-messages') return undefined
  let mode = claudeThinkingOffMode(request.model)
  const sonnet56 = /claude-sonnet-5-6(?:-|$)/u.test(request.model.toLowerCase())
  const thinking = capabilities?.thinking
  if (thinking?.disabled === true) mode = undefined
  else if (thinking?.between_tools === true) mode = 'between_tools'
  else if (thinking?.adaptive === true) mode = 'adaptive_low'
  else if (thinking?.between_tools === false && mode === 'between_tools') mode = undefined
  if (mode === undefined && !sonnet56) return undefined
  const next: Record<string, unknown> = { ...payload }
  delete next.temperature
  if (request.reasoning !== undefined && request.reasoning !== 'off') return next
  if (mode === undefined) return next
  if (mode === 'between_tools') {
    next.thinking = { type: 'between_tools' }
    delete next.output_config
  } else {
    next.thinking = { type: 'adaptive' }
    next.output_config = {
      ...(isRecord(next.output_config) ? next.output_config : {}),
      effort: 'low',
    }
  }
  return next
}
