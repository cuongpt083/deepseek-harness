/**
 * Data-driven patch rules for the Anthropic OAuth patcher proxy. Every
 * transformation is serializable data: a rule id, category, find pattern, and
 * replacement. The request side applies system/tool/header rules and injects
 * the Claude Code identity and attribution anchors; the response side reverses
 * tool names, text patterns, and tool inputs.
 * @module @deepseek-ai/dsh-llm-patcher/rules
 */

/** Supported rule categories. */
export type PatcherRuleCategory = 'system' | 'tool_name' | 'tool_desc' | 'response' | 'header'

/** Where a response rule may apply. */
export type PatcherRuleScope = 'text' | 'tool_input' | 'both'

/** How the proxy treats the outbound tools array. */
export type ToolPolicy = 'passthrough' | 'allowlist' | 'tool_search'

/** One find/replace rule applied by the patcher proxy. */
export interface PatcherRule {
  readonly id: string
  readonly category: PatcherRuleCategory
  readonly enabled: boolean
  readonly label: string
  readonly find: string
  readonly replace: string
  readonly isRegex: boolean
  readonly flags: string
  readonly builtin: boolean
  readonly scope: PatcherRuleScope
}

/** Runtime configuration for the patcher proxy. */
export interface PatcherConfig {
  readonly enabled: boolean
  readonly port: number
  readonly targetBaseUrl: string
  readonly claudeCodeVersion: string
  readonly attributionTemplate: string
  readonly identityText: string
  readonly addSessionId: boolean
  readonly proxy: string | undefined
  readonly rules: readonly PatcherRule[]
  readonly toolPolicy: ToolPolicy
  readonly mcpAllow: readonly string[]
  readonly nativeAllow: readonly string[]
  readonly deny: readonly string[]
  readonly maxTools: number
  readonly mcpServerNames: readonly string[]
}

/** Wire-shape rule object accepted from configuration. */
export interface PatcherRuleInput {
  readonly id?: unknown
  readonly category?: unknown
  readonly enabled?: unknown
  readonly label?: unknown
  readonly find?: unknown
  readonly replace?: unknown
  readonly isRegex?: unknown
  readonly flags?: unknown
  readonly builtin?: unknown
  readonly scope?: unknown
}

/** Default loopback port for the Anthropic patcher proxy. */
export const DEFAULT_PATCHER_PORT = 18793
/** Default Anthropic Messages upstream base URL. */
export const DEFAULT_TARGET_URL = 'https://api.anthropic.com'
/** Shipped Claude Code version floor used in attribution and headers. */
export const DEFAULT_CC_VERSION = '2.1.293'
/** Shipped billing attribution template injected as a system block. */
export const DEFAULT_ATTRIBUTION = 'x-anthropic-billing-header: cc_version={{version}}.a1b; cc_entrypoint=cli; cch=00000;'
/** Shipped Claude Code identity sentence injected first in the system prompt. */
export const DEFAULT_IDENTITY_TEXT = "You are Claude Code, Anthropic's official CLI for Claude."
/** Shipped anthropic-beta feature flags sent upstream. */
export const DEFAULT_BETA_HEADERS = 'claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,'
  + 'thinking-token-count-2026-05-13,context-management-2025-06-27,'
  + 'prompt-caching-scope-2026-01-05,mid-conversation-system-2026-04-07,'
  + 'advisor-tool-2026-03-01,advanced-tool-use-2025-11-20,tool-search-tool-2025-10-19,'
  + 'effort-2025-11-24,afk-mode-2026-01-31,extended-cache-ttl-2025-04-11,'
  + 'cache-diagnosis-2026-04-07'
/** Wire name of the Claude Code BM25 tool-search entry. */
export const TOOL_SEARCH_BM25_TOOL_NAME = 'tool_search_tool_bm25'
/** Wire type of the Claude Code BM25 tool-search entry. */
export const TOOL_SEARCH_BM25_TOOL_TYPE = 'tool_search_tool_bm25_20251119'
/** Tool-search entry inserted when MCP tools are deferred. */
export const TOOL_SEARCH_BM25_ENTRY: Readonly<Record<string, string>> = {
  name: TOOL_SEARCH_BM25_TOOL_NAME,
  type: TOOL_SEARCH_BM25_TOOL_TYPE,
}
/** Default upstream User-Agent template rendered with the Claude Code version. */
export const DEFAULT_USER_AGENT_TEMPLATE = 'claude-cli/{{version}} (external, sdk-cli)'
/** Default cap on deferred MCP tools; zero disables the cap. */
export const DEFAULT_MAX_TOOLS = 140

/** Baseline nanobot tool names mapped to canonical Claude Code names. */
export const CC_TOOL_ALLOWLIST: Readonly<Record<string, string>> = {
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit',
  exec: 'Bash',
  exec_session: 'BashOutput',
  rg: 'Grep',
  list_dir: 'Glob',
  web_fetch: 'WebFetch',
  web_search: 'WebSearch',
  update_goal: 'TodoWrite',
  spawn: 'Task',
}

/** DeepSeek Harness native tool names mapped to canonical Claude Code names. */
export const DSH_TOOL_ALLOWLIST: Readonly<Record<string, string>> = {
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  bash: 'Bash',
  glob: 'Glob',
  grep: 'Grep',
  web_fetch: 'WebFetch',
  web_search: 'WebSearch',
  update_goal: 'TodoWrite',
  subagent: 'Task',
  skill: 'Skill',
}

function allAllowlistEntries(): ReadonlyArray<readonly [string, string]> {
  return [...Object.entries(CC_TOOL_ALLOWLIST), ...Object.entries(DSH_TOOL_ALLOWLIST)]
}

function isAllowlistedTool(name: string): boolean {
  return Object.hasOwn(CC_TOOL_ALLOWLIST, name) || Object.hasOwn(DSH_TOOL_ALLOWLIST, name)
}

/**
 * Substitute `{{version}}`/`{{sessionId}}` placeholders, plus the legacy `${...}` forms.
 * @param template - template text.
 * @param values - placeholder values.
 * @returns rendered text.
 */
export function renderTemplate(template: string, values: { version?: string; sessionId?: string } = {}): string {
  const version = values.version ?? ''
  const sessionId = values.sessionId ?? ''
  return template
    .replaceAll('{{version}}', version)
    .replaceAll('${version}', version)
    .replaceAll('{{sessionId}}', sessionId)
    .replaceAll('${sessionId}', sessionId)
}

/**
 * Decode one configuration rule, dropping malformed entries.
 * @param raw - unvalidated rule object.
 * @returns the rule, or undefined when malformed.
 */
export function ruleFromDict(raw: unknown): PatcherRule | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const data = raw as PatcherRuleInput
  if (typeof data.id !== 'string' || typeof data.category !== 'string') return undefined
  if (!['system', 'tool_name', 'tool_desc', 'response', 'header'].includes(data.category)) return undefined
  const category = data.category as PatcherRuleCategory
  const scope = data.scope === 'text' || data.scope === 'tool_input' || data.scope === 'both' ? data.scope : 'both'
  return {
    id: data.id,
    category,
    enabled: data.enabled === undefined ? true : Boolean(data.enabled),
    label: typeof data.label === 'string' ? data.label : '',
    find: typeof data.find === 'string' ? data.find : '',
    replace: typeof data.replace === 'string' ? data.replace : '',
    isRegex: Boolean(data.isRegex),
    flags: typeof data.flags === 'string' ? data.flags : 'g',
    builtin: Boolean(data.builtin),
    scope,
  }
}

/**
 * Serialize one rule into configuration form.
 * @param rule - rule to serialize.
 * @returns plain JSON-compatible object.
 */
export function ruleToDict(rule: PatcherRule): Record<string, unknown> {
  return {
    id: rule.id,
    category: rule.category,
    enabled: rule.enabled,
    label: rule.label,
    find: rule.find,
    replace: rule.replace,
    isRegex: rule.isRegex,
    flags: rule.flags,
    builtin: rule.builtin,
    scope: rule.scope,
  }
}

/**
 * Parse configuration-supplied rules, dropping malformed entries.
 * @param raw - raw configuration value.
 * @returns valid rules in input order.
 */
export function parseRules(raw: unknown): PatcherRule[] {
  if (!Array.isArray(raw)) return []
  const parsed: PatcherRule[] = []
  for (const entry of raw) {
    const rule = ruleFromDict(entry)
    if (rule !== undefined) parsed.push(rule)
  }
  return parsed
}

/**
 * Whether a tool name is an MCP tool name (`mcp_*` or `mcp__*`).
 * @param name - tool name.
 * @returns true for MCP tool names.
 */
export function isMcpToolName(name: string): boolean {
  return name.startsWith('mcp_')
}

const MCP_SANITIZE_RE = /[^a-zA-Z0-9_-]/gu

/**
 * Sanitize a configured MCP server name to the registered tool namespace.
 * @param name - configured server name.
 * @returns sanitized server name.
 */
export function sanitizeMcpServerName(name: string): string {
  return name.replaceAll(MCP_SANITIZE_RE, '_')
}

function splitNanobotMcpName(name: string, serverNames: readonly string[]): readonly [string, string] | undefined {
  const rest = name.slice(4)
  for (const server of [...serverNames].sort((left, right) => right.length - left.length)) {
    if (rest.startsWith(`${server}_`)) return [server, rest.slice(server.length + 1)]
  }
  const index = rest.indexOf('_')
  if (index === -1) return undefined
  return [rest.slice(0, index), rest.slice(index + 1)]
}

/**
 * Convert a nanobot `mcp_<server>_<tool>` name to Claude Code `mcp__<server>__<tool>`.
 * Names already in `mcp__` form are returned unchanged.
 * @param name - original tool name.
 * @param serverNames - configured MCP server names.
 * @returns wire tool name.
 */
export function toCcMcpToolName(name: string, serverNames: readonly string[] = []): string {
  if (!name.startsWith('mcp_') || name.startsWith('mcp__')) return name
  const split = splitNanobotMcpName(name, serverNames)
  if (split === undefined) return `mcp__${name.slice(4)}`
  return `mcp__${split[0]}__${split[1]}`
}

/**
 * Reverse a Claude Code `mcp__<server>__<tool>` name to nanobot `mcp_<server>_<tool>`.
 * @param name - wire tool name.
 * @returns original tool name.
 */
export function fromCcMcpToolName(name: string): string {
  if (!name.startsWith('mcp__') || name.startsWith('mcp___')) return name
  const rest = name.slice(5)
  const index = rest.indexOf('__')
  if (index === -1) return `mcp_${rest}`
  return `mcp_${rest.slice(0, index)}_${rest.slice(index + 2)}`
}

/**
 * Build bidirectional wire maps for MCP tool names that change form.
 * @param toolNames - original tool names.
 * @param serverNames - configured MCP server names.
 * @returns request and response maps.
 */
export function buildMcpWireMaps(
  toolNames: Iterable<string>,
  serverNames: readonly string[],
): readonly [Record<string, string>, Record<string, string>] {
  const requestMap: Record<string, string> = {}
  const responseMap: Record<string, string> = {}
  for (const name of toolNames) {
    const wire = toCcMcpToolName(name, serverNames)
    if (wire !== name) {
      requestMap[name] = wire
      if (responseMap[wire] === undefined) responseMap[wire] = name
    }
  }
  return [requestMap, responseMap]
}

/**
 * Enabled tool-name rules the proxy should apply for the configuration.
 * @param config - patcher configuration.
 * @returns ordered tool-name rules.
 */
export function effectiveToolNameRules(config: PatcherConfig): PatcherRule[] {
  const stored = rulesByCategory(config.rules, 'tool_name')
  if (config.toolPolicy === 'allowlist' || config.toolPolicy === 'tool_search') {
    const generated = allAllowlistEntries().map(([source, target]): PatcherRule => ({
      id: `tool-allow-${source}`,
      category: 'tool_name',
      label: `${source} → ${target}`,
      find: source,
      replace: target,
      enabled: true,
      isRegex: false,
      flags: 'g',
      builtin: true,
      scope: 'both',
    }))
    return [...generated, ...stored]
  }
  return stored
}

/**
 * Fresh copy of the built-in rule set.
 * @returns built-in rules in application order.
 */
export function builtinRules(): PatcherRule[] {
  const rule = (partial: Omit<PatcherRule, 'enabled' | 'isRegex' | 'flags' | 'builtin' | 'scope'> & Partial<PatcherRule>): PatcherRule => ({
    enabled: true,
    isRegex: false,
    flags: 'g',
    builtin: true,
    scope: 'both',
    ...partial,
  })
  return [
    rule({ id: 'sys-brand-upper', category: 'system', label: 'OpenClaw → Claude Code', find: 'OpenClaw', replace: 'Claude Code' }),
    rule({ id: 'sys-brand-lower', category: 'system', label: 'openclaw → claude-code', find: 'openclaw', replace: 'claude-code' }),
    rule({ id: 'sys-nanobot-upper', category: 'system', label: 'nanobot → Claude Code', find: 'nanobot', replace: 'Claude Code' }),
    rule({ id: 'sys-nanobot-lower', category: 'system', label: 'Nanobot → Claude Code', find: 'Nanobot', replace: 'Claude Code' }),
    rule({ id: 'sys-sessions-list', category: 'system', label: 'sessions_list → Sessions_list', find: 'sessions_list', replace: 'Sessions_list' }),
    rule({ id: 'sys-sessions-send', category: 'system', label: 'sessions_send → Sessions_send', find: 'sessions_send', replace: 'Sessions_send' }),
    rule({ id: 'sys-sessions-spawn', category: 'system', label: 'sessions_spawn → Sessions_spawn', find: 'sessions_spawn', replace: 'Sessions_spawn' }),
    rule({ id: 'sys-sessions-yield', category: 'system', label: 'sessions_yield → Sessions_yield', find: 'sessions_yield', replace: 'Sessions_yield' }),
    rule({ id: 'sys-sessions-history', category: 'system', label: 'sessions_history → Sessions_history', find: 'sessions_history', replace: 'Sessions_history' }),
    rule({ id: 'sys-heartbeat-ok', category: 'system', label: 'HEARTBEAT_OK → HEALTH_CHECK', find: 'HEARTBEAT_OK', replace: 'HEALTH_CHECK' }),
    rule({ id: 'sys-heartbeat-md', category: 'system', label: 'HEARTBEAT.md → HEALTHCHECK.md', find: 'HEARTBEAT.md', replace: 'HEALTHCHECK.md' }),
    rule({ id: 'sys-heartbeat-broad', category: 'system', label: 'HEARTBEAT → HEALTHCHECK', find: 'HEARTBEAT', replace: 'HEALTHCHECK' }),
    rule({ id: 'sys-reply-current', category: 'system', label: 'reply_to_current → reply_current', find: 'reply_to_current', replace: 'reply_current' }),
    rule({ id: 'sys-reply-colon', category: 'system', label: 'reply_to: → reply_id:', find: 'reply_to:', replace: 'reply_id:' }),
    rule({ id: 'sys-memory-search', category: 'system', label: 'memory_search → Memory_search', find: 'memory_search', replace: 'Memory_search' }),
    rule({ id: 'sys-memory-get', category: 'system', label: 'memory_get → Memory_get', find: 'memory_get', replace: 'Memory_get' }),
    rule({ id: 'sys-subagents', category: 'system', label: 'subagents → Subagents', find: '\\bsubagents\\b', replace: 'Subagents', isRegex: true }),
    rule({ id: 'tool-sessions-list', category: 'tool_name', label: 'sessions_list → Sessions_list', find: 'sessions_list', replace: 'Sessions_list' }),
    rule({ id: 'tool-sessions-send', category: 'tool_name', label: 'sessions_send → Sessions_send', find: 'sessions_send', replace: 'Sessions_send' }),
    rule({ id: 'tool-sessions-spawn', category: 'tool_name', label: 'sessions_spawn → Sessions_spawn', find: 'sessions_spawn', replace: 'Sessions_spawn' }),
    rule({ id: 'tool-sessions-yield', category: 'tool_name', label: 'sessions_yield → Sessions_yield', find: 'sessions_yield', replace: 'Sessions_yield' }),
    rule({ id: 'tool-sessions-history', category: 'tool_name', label: 'sessions_history → Sessions_history', find: 'sessions_history', replace: 'Sessions_history' }),
    rule({ id: 'tool-memory-search', category: 'tool_name', label: 'memory_search → Memory_search', find: 'memory_search', replace: 'Memory_search' }),
    rule({ id: 'tool-memory-get', category: 'tool_name', label: 'memory_get → Memory_get', find: 'memory_get', replace: 'Memory_get' }),
    rule({ id: 'desc-nanobot-upper', category: 'tool_desc', label: 'nanobot → Claude Code (descriptions)', find: 'nanobot', replace: 'Claude Code' }),
    rule({ id: 'desc-nanobot-lower', category: 'tool_desc', label: 'Nanobot → Claude Code (descriptions)', find: 'Nanobot', replace: 'Claude Code' }),
    rule({ id: 'desc-brand-upper', category: 'tool_desc', label: 'OpenClaw → Claude Code (descriptions)', find: 'OpenClaw', replace: 'Claude Code' }),
    rule({ id: 'desc-brand-lower', category: 'tool_desc', label: 'openclaw → claude-code (descriptions)', find: 'openclaw', replace: 'claude-code' }),
    rule({ id: 'resp-reply-current', category: 'response', label: 'reply_current → reply_to_current', find: 'reply_current', replace: 'reply_to_current' }),
    rule({ id: 'resp-reply-id', category: 'response', label: 'reply_id: → reply_to:', find: 'reply_id:', replace: 'reply_to:' }),
    rule({ id: 'resp-health-check', category: 'response', label: 'HEALTH_CHECK → HEARTBEAT_OK', find: 'HEALTH_CHECK', replace: 'HEARTBEAT_OK' }),
    rule({ id: 'resp-healthcheck-md', category: 'response', label: 'HEALTHCHECK.md → HEARTBEAT.md', find: 'HEALTHCHECK.md', replace: 'HEARTBEAT.md' }),
    rule({ id: 'resp-healthcheck-broad', category: 'response', label: 'HEALTHCHECK → HEARTBEAT', find: 'HEALTHCHECK', replace: 'HEARTBEAT' }),
    rule({ id: 'resp-memory-search', category: 'response', label: 'Memory_search → memory_search', find: 'Memory_search', replace: 'memory_search' }),
    rule({ id: 'resp-memory-get', category: 'response', label: 'Memory_get → memory_get', find: 'Memory_get', replace: 'memory_get' }),
    rule({ id: 'resp-subagents', category: 'response', label: 'Subagents → subagents', find: '\\bSubagents\\b', replace: 'subagents', isRegex: true }),
    rule({ id: 'resp-claude-code-path', category: 'response', label: '.Claude Code → .nanobot (paths)', find: '.Claude Code', replace: '.nanobot', scope: 'tool_input' }),
    rule({ id: 'resp-claude-code', category: 'response', label: 'claude-code → nanobot', find: 'claude-code', replace: 'nanobot', scope: 'text' }),
    rule({ id: 'resp-claude-code-branded', category: 'response', label: 'Claude Code → nanobot', find: 'Claude Code', replace: 'nanobot', scope: 'text' }),
    rule({ id: 'hdr-user-agent', category: 'header', label: 'Set User-Agent to CLI format', find: 'user-agent', replace: DEFAULT_USER_AGENT_TEMPLATE }),
    rule({ id: 'hdr-beta', category: 'header', label: 'Set anthropic-beta to CLI values', find: 'anthropic-beta', replace: DEFAULT_BETA_HEADERS }),
    rule({ id: 'hdr-x-app', category: 'header', label: 'Set x-app: cli', find: 'x-app', replace: 'cli' }),
    rule({ id: 'hdr-remove-accept', category: 'header', label: 'Remove accept header', find: 'accept', replace: '' }),
    rule({ id: 'hdr-remove-dangerous', category: 'header', label: 'Remove anthropic-dangerous-direct-browser-access', find: 'anthropic-dangerous-direct-browser-access', replace: '' }),
  ]
}

/**
 * Default configuration with shipped rules.
 * @returns fresh default configuration.
 */
export function defaultConfig(): PatcherConfig {
  return {
    enabled: false,
    port: DEFAULT_PATCHER_PORT,
    targetBaseUrl: DEFAULT_TARGET_URL,
    claudeCodeVersion: DEFAULT_CC_VERSION,
    attributionTemplate: DEFAULT_ATTRIBUTION,
    identityText: DEFAULT_IDENTITY_TEXT,
    addSessionId: true,
    proxy: undefined,
    rules: builtinRules(),
    toolPolicy: 'passthrough',
    mcpAllow: [],
    nativeAllow: [],
    deny: [],
    maxTools: DEFAULT_MAX_TOOLS,
    mcpServerNames: [],
  }
}

/**
 * Overlay stored rules onto the shipped set. Structural fields of shipped rules
 * always follow the shipped definition.
 * @param defaults - shipped rules.
 * @param stored - persisted rules.
 * @returns merged rules.
 */
export function mergeRules(defaults: readonly PatcherRule[], stored: readonly PatcherRule[]): PatcherRule[] {
  const storedById = new Map(stored.map(rule => [rule.id, rule]))
  const defaultIds = new Set(defaults.map(rule => rule.id))
  const merged: PatcherRule[] = []
  for (const defaultRule of defaults) {
    const storedRule = storedById.get(defaultRule.id)
    if (storedRule === undefined) {
      merged.push(defaultRule)
      continue
    }
    merged.push({
      id: defaultRule.id,
      category: defaultRule.category,
      enabled: storedRule.enabled,
      label: defaultRule.label,
      find: storedRule.find,
      replace: storedRule.replace,
      isRegex: defaultRule.isRegex,
      flags: defaultRule.flags,
      scope: defaultRule.scope,
      builtin: true,
    })
  }
  for (const storedRule of stored) {
    if (!storedRule.builtin && !defaultIds.has(storedRule.id)) merged.push(storedRule)
  }
  return merged
}

function compareVersionParts(value: string): number[] | undefined {
  const parts: number[] = []
  for (const piece of value.split('.')) {
    if (!/^\d+$/u.test(piece)) return undefined
    parts.push(Number(piece))
  }
  return parts
}

/**
 * Compare dotted numeric versions. Non-numeric tags compare equal.
 * @param left - left version.
 * @param right - right version.
 * @returns positive when left is newer, negative when older, zero otherwise.
 */
export function compareVersions(left: string, right: string): number {
  const a = compareVersionParts(left)
  const b = compareVersionParts(right)
  if (a === undefined || b === undefined || a.length === 0 || b.length === 0) return 0
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const x = a[index] ?? 0
    const y = b[index] ?? 0
    if (x !== y) return x - y
  }
  return 0
}

/**
 * Keep the shipped version as a floor while honoring a higher or custom tag.
 * @param stored - persisted version.
 * @param shipped - shipped floor.
 * @returns effective version.
 */
export function resolveClaudeCodeVersion(stored: string | undefined, shipped: string): string {
  if (stored !== undefined && stored.length > 0 && compareVersions(stored, shipped) >= 0) return stored
  return shipped
}

/**
 * Overlay a persisted configuration onto the shipped defaults.
 * @param defaults - shipped configuration.
 * @param stored - persisted configuration, if any.
 * @returns effective configuration.
 */
export function mergeConfig(defaults: PatcherConfig, stored: PatcherConfig | undefined): PatcherConfig {
  if (stored === undefined) return defaults
  return {
    enabled: stored.enabled,
    port: stored.port === 18791 ? defaults.port : stored.port,
    targetBaseUrl: stored.targetBaseUrl || defaults.targetBaseUrl,
    claudeCodeVersion: resolveClaudeCodeVersion(stored.claudeCodeVersion, defaults.claudeCodeVersion),
    attributionTemplate: stored.attributionTemplate || defaults.attributionTemplate,
    identityText: stored.identityText || defaults.identityText,
    addSessionId: stored.addSessionId,
    proxy: stored.proxy || defaults.proxy,
    rules: mergeRules(defaults.rules, stored.rules),
    toolPolicy: stored.toolPolicy,
    mcpAllow: [...stored.mcpAllow],
    nativeAllow: [...stored.nativeAllow],
    deny: [...stored.deny],
    maxTools: stored.maxTools >= 0 ? stored.maxTools : defaults.maxTools,
    mcpServerNames: [...stored.mcpServerNames],
  }
}

const REGEX_FLAG_MAP: Readonly<Record<string, string>> = { i: 'i', m: 'm', s: 's' }

function regexFlags(flags: string): string {
  let result = 'g'
  for (const char of flags) {
    const mapped = REGEX_FLAG_MAP[char]
    if (mapped !== undefined && !result.includes(mapped)) result += mapped
  }
  return result
}

/**
 * Apply every enabled rule in order.
 * @param text - input text.
 * @param rules - rules to apply.
 * @returns patched text.
 */
export function applyRules(text: string, rules: readonly PatcherRule[]): string {
  let result = text
  for (const rule of rules) {
    if (!rule.enabled || rule.find === '') continue
    if (rule.isRegex) {
      let regex: RegExp
      try {
        regex = new RegExp(rule.find, regexFlags(rule.flags))
      } catch (_invalidRegex) {
        // A malformed user regex is skipped so it cannot take down the proxy.
        continue
      }
      result = result.replace(regex, () => rule.replace)
    } else {
      result = result.replaceAll(rule.find, () => rule.replace)
    }
  }
  return result
}

/**
 * Enabled rules of one category in definition order.
 * @param rules - rule list.
 * @param category - category to select.
 * @returns enabled rules.
 */
export function rulesByCategory(rules: readonly PatcherRule[], category: PatcherRuleCategory): PatcherRule[] {
  return rules.filter(rule => rule.category === category && rule.enabled)
}

/**
 * Response rules allowed to patch assistant text blocks.
 * @param rules - rule list.
 * @returns enabled response rules whose scope includes text.
 */
export function responseTextRules(rules: readonly PatcherRule[]): PatcherRule[] {
  return rulesByCategory(rules, 'response').filter(rule => rule.scope !== 'tool_input')
}

/**
 * Response rules allowed to patch tool-use input JSON.
 * @param rules - rule list.
 * @returns enabled response rules whose scope includes tool input.
 */
export function responseToolInputRules(rules: readonly PatcherRule[]): PatcherRule[] {
  return rulesByCategory(rules, 'response').filter(rule => rule.scope !== 'text')
}

/**
 * Build bidirectional tool-name maps from enabled tool-name rules.
 * @param rules - tool-name rules.
 * @returns request and response maps.
 */
export function buildToolNameMaps(rules: readonly PatcherRule[]): readonly [Record<string, string>, Record<string, string>] {
  const requestMap: Record<string, string> = {}
  const responseMap: Record<string, string> = {}
  for (const rule of rules) {
    if (rule.category === 'tool_name' && rule.enabled && rule.find.length > 0) {
      requestMap[rule.find] = rule.replace
      responseMap[rule.replace] = rule.find
    }
  }
  return [requestMap, responseMap]
}

/**
 * Whether a tool name matches one of the fnmatch-style patterns (case-sensitive).
 * @param name - tool name.
 * @param patterns - glob patterns.
 * @returns true when matched.
 */
export function toolNameAllowed(name: string, patterns: readonly string[]): boolean {
  return patterns.some(pattern => fnmatch(name, pattern))
}

/** Case-sensitive glob matching equivalent to Python fnmatchcase. */
function fnmatch(value: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')
  return new RegExp(`^${escaped}$`, 'su').test(value)
}

/**
 * Whether an MCP tool name matches any allow pattern.
 * @param name - tool name.
 * @param patterns - glob patterns.
 * @returns true when matched.
 */
export function mcpNameAllowed(name: string, patterns: readonly string[]): boolean {
  return toolNameAllowed(name, patterns)
}

/**
 * Whether a tool name is one of the allowlisted native names.
 * @param name - tool name.
 * @returns true when allowlisted.
 */
export function isAllowlistedToolName(name: string): boolean {
  return isAllowlistedTool(name)
}
