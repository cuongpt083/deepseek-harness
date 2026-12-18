/** Rule engine, allowlists, version floor, and merge semantics for the patcher. */
import { describe, expect, it } from 'vitest'
import {
  CC_TOOL_ALLOWLIST,
  DEFAULT_CC_VERSION,
  DEFAULT_IDENTITY_TEXT,
  DEFAULT_MAX_TOOLS,
  DSH_TOOL_ALLOWLIST,
  applyRules,
  buildMcpWireMaps,
  buildToolNameMaps,
  builtinRules,
  compareVersions,
  defaultConfig,
  effectiveToolNameRules,
  fromCcMcpToolName,
  mergeConfig,
  mergeRules,
  parseRules,
  renderTemplate,
  resolveClaudeCodeVersion,
  responseTextRules,
  responseToolInputRules,
  ruleFromDict,
  ruleToDict,
  rulesByCategory,
  sanitizeMcpServerName,
  toCcMcpToolName,
  type PatcherConfig,
  type PatcherRule,
} from '../src/index.ts'

function rule(overrides: Partial<PatcherRule> = {}): PatcherRule {
  return {
    id: 'r',
    category: 'system',
    enabled: true,
    label: '',
    find: 'a',
    replace: 'b',
    isRegex: false,
    flags: 'g',
    builtin: false,
    scope: 'both',
    ...overrides,
  }
}

function config(overrides: Partial<PatcherConfig> = {}): PatcherConfig {
  return { ...defaultConfig(), enabled: true, ...overrides }
}

describe('rule engine', () => {
  it('applies all occurrences and ignores disabled or empty rules', () => {
    expect(applyRules('cat cat catalog', [rule({ find: 'cat', replace: 'dog' })])).toBe('dog dog dogalog')
    expect(applyRules('x', [
      rule({ id: 'd', enabled: false, find: 'x', replace: 'y' }),
      rule({ id: 'e', find: '', replace: 'y' }),
    ])).toBe('x')
  })

  it('orders specific rules before broad rules and handles regex flags', () => {
    expect(applyRules('HEARTBEAT.md', [
      rule({ id: 'specific', find: 'HEARTBEAT.md', replace: 'HEALTHCHECK.md' }),
      rule({ id: 'broad', find: 'HEARTBEAT', replace: 'HEALTHCHECK' }),
    ])).toBe('HEALTHCHECK.md')
    expect(applyRules('the subagents run', [
      rule({ id: 're', isRegex: true, flags: 'g', find: '\\bsubagents\\b', replace: 'Subagents' }),
    ])).toBe('the Subagents run')
    expect(applyRules('unchanged', [rule({ id: 'bad', isRegex: true, find: '(', replace: 'x' })])).toBe('unchanged')
    expect(applyRules('ABC abc', [rule({ id: 're', isRegex: true, flags: 'gi', find: 'abc', replace: 'x' })])).toBe('x x')
  })

  it('builds bidirectional tool-name maps and skips disabled rules', () => {
    const rules = [
      rule({ id: 't1', category: 'tool_name', find: 'sessions_list', replace: 'Sessions_list' }),
      rule({ id: 't2', category: 'tool_name', find: 'memory_search', replace: 'Memory_search' }),
      rule({ id: 'off', category: 'tool_name', enabled: false, find: 'a', replace: 'b' }),
    ]
    const [request, response] = buildToolNameMaps(rules)
    expect(request).toEqual({ sessions_list: 'Sessions_list', memory_search: 'Memory_search' })
    expect(response).toEqual({ Sessions_list: 'sessions_list', Memory_search: 'memory_search' })
  })

  it('round-trips rule dictionaries and drops malformed entries', () => {
    const builtin = builtinRules()[0]!
    expect(ruleFromDict(ruleToDict(builtin))).toEqual(builtin)
    expect(ruleFromDict({ id: 1 })).toBeUndefined()
    expect(ruleFromDict({ id: 'r', category: 'response', scope: 'nope' })?.scope).toBe('both')
    const parsed = parseRules([
      { id: 'ok', category: 'system', find: 'a', replace: 'b', isRegex: true },
      { id: 'unknown-category', category: 'nope', find: 'a', replace: 'b' },
      { category: 'system' },
      'not-a-rule',
      42,
    ])
    expect(parsed.map(item => item.id)).toEqual(['ok'])
    expect(parsed[0]?.isRegex).toBe(true)
    expect(parsed[0]?.scope).toBe('both')
    expect(parseRules(undefined)).toEqual([])
    expect(parseRules('sys-brand-upper')).toEqual([])
    expect(parseRules({ id: 'ok', category: 'system' })).toEqual([])
  })

  it('splits response rules by scope', () => {
    const rules = [
      rule({ id: 't', category: 'response', scope: 'text' }),
      rule({ id: 'i', category: 'response', scope: 'tool_input' }),
      rule({ id: 'b', category: 'response', scope: 'both' }),
    ]
    expect(responseTextRules(rules).map(item => item.id)).toEqual(['t', 'b'])
    expect(responseToolInputRules(rules).map(item => item.id)).toEqual(['i', 'b'])
  })

  it('compares versions and enforces the shipped version floor', () => {
    expect(compareVersions('2.1.280', '2.1.258')).toBeGreaterThan(0)
    expect(compareVersions('2.1.251', '2.1.258')).toBeLessThan(0)
    expect(compareVersions('2.1.1', '2.1.1')).toBe(0)
    expect(compareVersions('custom-tag', '2.1.1')).toBe(0)
    expect(resolveClaudeCodeVersion('2.1.200', DEFAULT_CC_VERSION)).toBe(DEFAULT_CC_VERSION)
    expect(resolveClaudeCodeVersion('2.2.0', DEFAULT_CC_VERSION)).toBe('2.2.0')
    expect(resolveClaudeCodeVersion('custom-tag', DEFAULT_CC_VERSION)).toBe('custom-tag')
    expect(resolveClaudeCodeVersion(undefined, DEFAULT_CC_VERSION)).toBe(DEFAULT_CC_VERSION)
    expect(compareVersions(DEFAULT_CC_VERSION, '2.1.293')).toBeGreaterThanOrEqual(0)
  })

  it('ships disabled default runtime config with built-in rules and the identity anchor', () => {
    const defaults = defaultConfig()
    expect(defaults.enabled).toBe(false)
    expect(defaults.port).toBe(18793)
    expect(defaults.toolPolicy).toBe('passthrough')
    expect(defaults.maxTools).toBe(DEFAULT_MAX_TOOLS)
    expect(defaults.identityText).toBe(DEFAULT_IDENTITY_TEXT)
    expect(defaults.rules.some(item => item.builtin)).toBe(true)
    expect(defaults.rules.some(item => item.id === 'sys-remove-intro')).toBe(false)
    expect(defaults.rules.some(item => item.find.includes('running inside OpenClaw'))).toBe(false)
    const descFinds = new Set(defaults.rules.filter(item => item.category === 'tool_desc').map(item => item.find))
    expect(['nanobot', 'Nanobot', 'OpenClaw', 'openclaw'].every(marker => descFinds.has(marker))).toBe(true)
    const branded = defaults.rules.find(item => item.id === 'resp-claude-code-branded')
    expect(branded).toMatchObject({ find: 'Claude Code', replace: 'nanobot', scope: 'text' })
    const path = defaults.rules.find(item => item.id === 'resp-claude-code-path')
    expect(path).toMatchObject({ find: '.Claude Code', replace: '.nanobot', scope: 'tool_input' })
    expect(defaults.rules.filter(item => item.category === 'response' && item.replace.toLowerCase().includes('openclaw'))).toEqual([])
  })

  it('merges stored config while keeping user enabled state, legacy port migration, and floors', () => {
    const defaults = defaultConfig()
    const stored = config({
      enabled: true,
      port: 18791,
      claudeCodeVersion: '2.1.10',
      proxy: 'http://user:pass@proxy.internal:3128',
      rules: [
        rule({ id: 'sys-brand-upper', category: 'system', enabled: false, find: 'OpenClaw', replace: 'Claude Code', builtin: true }),
        rule({ id: 'user-rule', category: 'response', find: 'foo', replace: 'bar' }),
      ],
    })
    const merged = mergeConfig(defaults, stored)
    expect(merged.enabled).toBe(true)
    expect(merged.port).toBe(18793)
    expect(merged.claudeCodeVersion).toBe(DEFAULT_CC_VERSION)
    expect(merged.proxy).toBe('http://user:pass@proxy.internal:3128')
    const brand = merged.rules.find(item => item.id === 'sys-brand-upper')
    expect(brand?.enabled).toBe(false)
    expect(merged.rules.some(item => item.id === 'user-rule')).toBe(true)
    expect(merged.rules.some(item => item.id === 'hdr-beta' && item.enabled)).toBe(true)
    expect(mergeConfig(defaults, config({ proxy: '' })).proxy).toBeUndefined()
    expect(mergeConfig(defaults, undefined)).toBe(defaults)
  })

  it('keeps shipped structure and scope for overridden built-in rule ids', () => {
    const defaults = builtinRules()
    const shipped = defaults.find(item => item.id === 'sys-brand-upper')!
    const stored = rule({
      id: 'sys-brand-upper',
      category: 'header',
      enabled: false,
      find: 'OpenClaw',
      replace: 'Claude Code',
      scope: 'both',
      builtin: false,
    })
    const merged = mergeRules(defaults, [stored])
    const brand = merged.find(item => item.id === 'sys-brand-upper')
    expect(brand).toMatchObject({ enabled: false, category: shipped.category, scope: shipped.scope, find: 'OpenClaw', builtin: true })
    expect(merged.filter(item => item.id === 'sys-brand-upper')).toHaveLength(1)
    expect(merged).toHaveLength(defaults.length)
    const wide = mergeConfig(defaultConfig(), config({
      rules: [rule({ id: 'resp-claude-code-branded', category: 'response', find: 'Claude Code', replace: 'nanobot', scope: 'both', builtin: true })],
    }))
    expect(wide.rules.find(item => item.id === 'resp-claude-code-branded')?.scope).toBe('text')
  })

  it('appends user rules after shipped rules', () => {
    const defaults = builtinRules()
    const user = rule({ id: 'user-tag', category: 'response', find: 'nanobot', replace: 'assistant' })
    const merged = mergeRules(defaults, [user])
    expect(merged.slice(0, defaults.length)).toEqual(defaults)
    expect(merged.at(-1)).toBe(user)
  })

  it('renders both template placeholder forms and sanitizes server names', () => {
    expect(renderTemplate('v={{version}} s={{sessionId}}', { version: '1.2', sessionId: 'abc' })).toBe('v=1.2 s=abc')
    expect(renderTemplate('v=${version}', { version: '1.2' })).toBe('v=1.2')
    expect(sanitizeMcpServerName('my server.name')).toBe('my_server_name')
  })
})

describe('tool naming and allowlists', () => {
  it('maps MCP names bidirectionally with configured server names', () => {
    const servers = ['n8n-mcp-vps-23', 'stitch']
    expect(toCcMcpToolName('mcp_stitch_list_projects', servers)).toBe('mcp__stitch__list_projects')
    expect(toCcMcpToolName('mcp_n8n-mcp-vps-23_list_workflows', servers)).toBe('mcp__n8n-mcp-vps-23__list_workflows')
    expect(toCcMcpToolName('mcp_foo_bar_baz', ['foo', 'foo_bar'])).toBe('mcp__foo_bar__baz')
    expect(toCcMcpToolName('mcp_unknown_do_thing', [])).toBe('mcp__unknown__do_thing')
    expect(toCcMcpToolName('read_file', ['read_file'])).toBe('read_file')
    expect(toCcMcpToolName('mcp__stitch__x', ['stitch'])).toBe('mcp__stitch__x')
    expect(fromCcMcpToolName('mcp__stitch__list_projects')).toBe('mcp_stitch_list_projects')
    expect(fromCcMcpToolName('mcp__lonely')).toBe('mcp_lonely')
    expect(fromCcMcpToolName('read_file')).toBe('read_file')
    const [request, response] = buildMcpWireMaps(['mcp_stitch_a', 'read_file'], ['stitch'])
    expect(request).toEqual({ mcp_stitch_a: 'mcp__stitch__a' })
    expect(response).toEqual({ mcp__stitch__a: 'mcp_stitch_a' })
  })

  it('merges CC and DSH native allowlists and lets stored renames override generated names', () => {
    const rules = effectiveToolNameRules(config({ toolPolicy: 'allowlist' }))
    const [request, response] = buildToolNameMaps(rules)
    for (const source of [...Object.keys(CC_TOOL_ALLOWLIST), ...Object.keys(DSH_TOOL_ALLOWLIST)]) expect(request[source]).toBeDefined()
    expect(request.read).toBe('Read')
    expect(request.read_file).toBe('Read')
    expect(response.Read).toBe('read')
    expect(response.Bash).toBe('bash')
    expect(response.WebFetch).toBe('web_fetch')
    const [overrideRequest, overrideResponse] = buildToolNameMaps(effectiveToolNameRules(config({
      toolPolicy: 'allowlist',
      rules: [rule({ id: 'user-read', category: 'tool_name', find: 'read_file', replace: 'ReadFileCc' })],
    })))
    expect(overrideRequest.read_file).toBe('ReadFileCc')
    expect(overrideResponse.ReadFileCc).toBe('read_file')
    const [passthrough] = buildToolNameMaps(effectiveToolNameRules(config({ toolPolicy: 'passthrough', rules: [] })))
    expect(passthrough).toEqual({})
  })

  it('keeps built-in tool description rules in the allowlist category', () => {
    const rules = builtinRules()
    expect(rulesByCategory(rules, 'tool_desc').length).toBeGreaterThan(0)
  })
})
