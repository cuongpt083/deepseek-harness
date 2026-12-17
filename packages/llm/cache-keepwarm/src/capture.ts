/**
 * Reconstruct the last real request from the Session log for a keep-warm ping.
 * @module @deepseek-ai/dsh-cache-keepwarm/capture
 */

import type { GenerateOptions, RequestUserInput } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from './types.ts'

/** Fixed user turn appended only to outgoing keep-warm requests. */
export const KEEP_WARM_PING_TEXT = '[cache-warm] Reply with OK.'

const PING_USER_INPUT: RequestUserInput = Object.freeze({
  role: 'user',
  content: Object.freeze([Object.freeze({ type: 'text' as const, text: KEEP_WARM_PING_TEXT })]),
})

/** Reconstructed keep-warm request and exact route it targets. */
export interface KeepWarmCapture {
  /** Request payload ready for `ctx.llm.stream`, without a retention override. */
  readonly request: GenerateOptions
  /** Provider route named by the latest request header. */
  readonly provider: string
  /** Model id named by the latest request header. */
  readonly model: string
}

/**
 * Build one keep-warm request from the Session's durable request header and derived history.
 * @param session - live Session whose log supplies every model-visible input.
 * @returns the reconstructed capture, or undefined before the first request header.
 */
export function captureKeepWarmRequest(session: Session): KeepWarmCapture | undefined {
  const header = session.requestHeader()
  if (header === undefined) return undefined
  const config = header.config
  const derived = session.deriveMessages()
  const messages = [...derived, PING_USER_INPUT]
  const tools = header.tools === undefined ? undefined : [...header.tools]
  const request: GenerateOptions = {
    provider: config.provider,
    model: config.model,
    ...config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort },
    ...config.temperature === undefined ? {} : { temperature: config.temperature },
    ...config.maxTokens === undefined ? {} : { maxTokens: config.maxTokens },
    ...config.stop === undefined ? {} : { stop: [...config.stop] },
    messages,
    toolHistory: session.toolHistory(),
    ...tools === undefined ? {} : { tools },
    sessionId: session.id,
    purpose: 'cache-warm',
  }
  return { request, provider: config.provider, model: config.model }
}
