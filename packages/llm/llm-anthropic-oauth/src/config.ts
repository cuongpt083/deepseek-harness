/**
 * Anthropic OAuth provider configuration and explicit patcher resolution.
 * @module @deepseek-ai/dsh-llm-anthropic-oauth/config
 */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_ATTRIBUTION,
  DEFAULT_CC_VERSION,
  DEFAULT_IDENTITY_TEXT,
  DEFAULT_PATCHER_PORT,
  DEFAULT_TARGET_URL,
  builtinRules,
  mergeRules,
  parseRules,
  resolveClaudeCodeVersion,
  type PatcherConfig,
  type ToolPolicy,
} from '@deepseek-ai/dsh-llm-patcher'
import { AnthropicOAuthError } from './oauth.ts'

/** Nested patcher settings with live fields. */
export interface PatcherSettingsConfig {
  /** Whether requests route through the local patcher proxy. */
  enabled: Volatile<boolean>
  /** Loopback port for the patcher proxy. */
  port: Volatile<number>
  /** Upstream Anthropic Messages base URL the proxy forwards to. */
  targetBaseUrl: Volatile<string>
  /** Claude Code version reported in headers and attribution. */
  claudeCodeVersion: Volatile<string>
  /** Billing attribution template injected as a system block; empty restores the shipped template. */
  attributionTemplate: Volatile<string>
  /** Claude Code identity sentence injected into the system prompt; empty restores the shipped anchor. */
  identityText: Volatile<string>
  /** Whether to add a per-proxy Claude Code session id header. */
  addSessionId: Volatile<boolean>
  /** Tool curtailment policy: passthrough, allowlist, or tool_search. */
  toolPolicy: Volatile<ToolPolicy>
  /** MCP tool allow patterns; empty allows all MCP tools under tool_search. */
  mcpAllow: Volatile<string[]>
  /** Native tool allow patterns. */
  nativeAllow: Volatile<string[]>
  /** Tool name deny patterns; deny takes precedence over allowlists. */
  deny: Volatile<string[]>
  /** Cap on deferred MCP tools; zero disables the cap. */
  maxTools: Volatile<number>
  /** Stored patcher rule overrides and custom rules. */
  rules: Volatile<unknown[]>
  /** Configured MCP server names used to split mcp_<server>_<tool> wire names. */
  mcpServerNames: Volatile<string[]>
}

/** Provider configuration. */
export interface Config {
  /** Optional outbound HTTP(S) proxy for token exchange, model discovery, and patcher upstream traffic. */
  proxy: Volatile<string | undefined>
  /** Anthropic OAuth patcher proxy settings. */
  patcher: PatcherSettingsConfig
}

const patcherSchema = z.object({
  enabled: z.boolean().default(true).volatile(),
  port: z.number().step(1).min(1).max(65_535).default(DEFAULT_PATCHER_PORT).volatile(),
  targetBaseUrl: z.string().default(DEFAULT_TARGET_URL).volatile(),
  claudeCodeVersion: z.string().default(DEFAULT_CC_VERSION).volatile(),
  attributionTemplate: z.string().default(DEFAULT_ATTRIBUTION).volatile(),
  identityText: z.string().default(DEFAULT_IDENTITY_TEXT).volatile(),
  addSessionId: z.boolean().default(true).volatile(),
  toolPolicy: z.union(['passthrough', 'allowlist', 'tool_search'] as const).default('tool_search').volatile(),
  mcpAllow: z.array(z.string()).default([]).volatile(),
  nativeAllow: z.array(z.string()).default([]).volatile(),
  deny: z.array(z.string()).default([]).volatile(),
  maxTools: z.number().step(1).min(0).default(0).volatile(),
  rules: z.array(z.any()).default([]).volatile(),
  mcpServerNames: z.array(z.string()).default([]).volatile(),
})

/** Runtime schema for {@link Config}. */
export const Config = z.object({
  proxy: z.string().volatile(),
  patcher: patcherSchema,
})

/**
 * Resolve the explicit patcher configuration from live fields.
 * @param config - live provider configuration.
 * @returns validated runtime patcher configuration.
 */
export function resolvePatcherConfig(config: Config): PatcherConfig {
  const patcher = config.patcher
  const port = patcher.port.get()
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new AnthropicOAuthError(`llm-anthropic-oauth: patcher.port must be an integer from 1 through 65535, received ${String(port)}`, 'INVALID_CONFIG')
  }
  const maxTools = patcher.maxTools.get()
  if (!Number.isInteger(maxTools) || maxTools < 0) {
    throw new AnthropicOAuthError(`llm-anthropic-oauth: patcher.maxTools must be a non-negative integer, received ${String(maxTools)}`, 'INVALID_CONFIG')
  }
  const targetBaseUrl = patcher.targetBaseUrl.get()
  let parsed: URL
  try {
    parsed = new URL(targetBaseUrl)
  } catch (error) {
    throw new AnthropicOAuthError(`llm-anthropic-oauth: patcher.targetBaseUrl must be an HTTP(S) URL, received ${JSON.stringify(targetBaseUrl)}`, 'INVALID_CONFIG', { cause: error })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AnthropicOAuthError(`llm-anthropic-oauth: patcher.targetBaseUrl must be an HTTP(S) URL, received ${JSON.stringify(targetBaseUrl)}`, 'INVALID_CONFIG')
  }
  const proxy = config.proxy.get()
  const storedRules = parseRules(patcher.rules.get())
  return {
    enabled: patcher.enabled.get(),
    port: port === 18_791 ? DEFAULT_PATCHER_PORT : port,
    targetBaseUrl,
    claudeCodeVersion: resolveClaudeCodeVersion(patcher.claudeCodeVersion.get(), DEFAULT_CC_VERSION),
    attributionTemplate: patcher.attributionTemplate.get() || DEFAULT_ATTRIBUTION,
    identityText: patcher.identityText.get() || DEFAULT_IDENTITY_TEXT,
    addSessionId: patcher.addSessionId.get(),
    proxy: proxy === undefined || proxy.length === 0 ? undefined : proxy,
    rules: mergeRules(builtinRules(), storedRules),
    toolPolicy: patcher.toolPolicy.get(),
    mcpAllow: [...patcher.mcpAllow.get()],
    nativeAllow: [...patcher.nativeAllow.get()],
    deny: [...patcher.deny.get()],
    maxTools,
    mcpServerNames: [...patcher.mcpServerNames.get()],
  }
}
