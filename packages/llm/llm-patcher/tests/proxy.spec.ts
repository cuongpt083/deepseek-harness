/** Request/response transforms, headers, SSE reframing, and the loopback proxy. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AnthropicPatcherProxy,
  DEFAULT_ATTRIBUTION,
  DEFAULT_IDENTITY_TEXT,
  PatcherError,
  TOOL_SEARCH_BM25_TOOL_NAME,
  TOOL_SEARCH_BM25_TOOL_TYPE,
  applyRules,
  buildUpstreamHeaders,
  builtinRules,
  collectErrorCodes,
  createAnthropicSseReframer,
  defaultConfig,
  describeUpstreamError,
  isDeferLoadingRefusal,
  isRetryableConnectError,
  responseTextRules,
  responseToolInputRules,
  reverseFullResponse,
  reverseSseEvent,
  stripDeferredToolSearchShape,
  transformRequest,
  type PatcherConfig,
  type PatcherRule,
} from '../src/index.ts'

function config(overrides: Partial<PatcherConfig> = {}): PatcherConfig {
  return { ...defaultConfig(), enabled: true, ...overrides }
}

function rule(overrides: Partial<PatcherRule> = {}): PatcherRule {
  return {
    id: 'r', category: 'system', enabled: true, label: '', find: 'a', replace: 'b',
    isRegex: false, flags: 'g', builtin: false, scope: 'both', ...overrides,
  }
}

function tool(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name, description: `${name} description`, input_schema: { type: 'object', properties: {} }, ...extra }
}

function names(body: Record<string, unknown>): string[] {
  const tools = body.tools
  if (!Array.isArray(tools)) return []
  return tools.flatMap(entry => typeof entry === 'object' && entry !== null && typeof (entry as Record<string, unknown>).name === 'string'
    ? [String((entry as Record<string, unknown>).name)]
    : [])
}

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections?.()
  })))
})

async function upstream(handler: (request: IncomingMessage, body: string, response: ServerResponse) => void): Promise<{ origin: string; requests: Array<{ body: string; headers: IncomingMessage['headers'] }> }> {
  const requests: Array<{ body: string; headers: IncomingMessage['headers'] }> = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => { chunks.push(chunk as Buffer) })
    request.once('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ body, headers: request.headers })
      handler(request, body, response)
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { origin: `http://127.0.0.1:${address.port}`, requests }
}

describe('request transforms', () => {
  it('injects identity then attribution before the prompt and avoids duplicates', () => {
    const cfg = config({
      claudeCodeVersion: '2.1.293',
      attributionTemplate: DEFAULT_ATTRIBUTION,
      identityText: DEFAULT_IDENTITY_TEXT,
      rules: [rule({ id: 'brand', find: 'OpenClaw', replace: 'Claude Code' })],
    })
    const result = transformRequest(cfg, { system: [{ type: 'text', text: 'Hello OpenClaw' }], messages: [] })
    const system = result.system as Array<Record<string, unknown>>
    expect(system[0]?.text).toBe(DEFAULT_IDENTITY_TEXT)
    expect(String(system[1]?.text).startsWith('x-anthropic-billing-header')).toBe(true)
    expect(String(system[1]?.text)).toContain('cc_version=2.1.293.a1b')
    expect(system[2]?.text).toBe('Hello Claude Code')

    const disabled = transformRequest(config({ claudeCodeVersion: '2.1.293', identityText: '', rules: [] }), {
      system: [{ type: 'text', text: 'hello' }],
    })
    expect((disabled.system as Array<Record<string, unknown>>).map(block => block.text)).toEqual([
      'x-anthropic-billing-header: cc_version=2.1.293.a1b; cc_entrypoint=cli; cch=00000;',
      'hello',
    ])

    const existing = transformRequest(config({ claudeCodeVersion: '2.1.293', rules: [] }), {
      system: [{ type: 'text', text: `${DEFAULT_IDENTITY_TEXT}\nBody` }],
    })
    const anchors = (existing.system as Array<Record<string, unknown>>)
      .filter(block => String(block.text).startsWith(DEFAULT_IDENTITY_TEXT))
    expect(anchors).toHaveLength(1)
    expect(anchors[0]?.text).not.toBe(DEFAULT_IDENTITY_TEXT)

    const attribution = transformRequest(config({ claudeCodeVersion: '2.1.293', identityText: '', rules: [] }), {
      system: [{ type: 'text', text: 'x-anthropic-billing-header: already' }],
    })
    expect(attribution.system).toHaveLength(1)
  })

  it('renames tools, cleans descriptions, and leaves no product brand under builtin rules', () => {
    const cfg = config({ rules: builtinRules() })
    const result = transformRequest(cfg, {
      system: [{ type: 'text', text: '# Soul\n\nI am nanobot, a personal AI assistant.\nWorkspace: C:\\Users\\Admin\\.nanobot\\workspace\nNanobot serves OpenClaw too.' }],
      tools: [tool('sessions_list', { description: 'List nanobot sessions. nanobot keeps no telemetry.' })],
    })
    const payload = JSON.stringify(result)
    for (const marker of ['nanobot', 'Nanobot', 'OpenClaw', 'openclaw']) expect(payload).not.toContain(marker)
    expect((result.system as Array<Record<string, unknown>>)[0]?.text).toBe(DEFAULT_IDENTITY_TEXT)
    expect(names(result)).toEqual(['Sessions_list'])
  })

  it('builds upstream headers from scratch with header rules and rotation resolution', () => {
    const cfg = config({
      claudeCodeVersion: '2.1.280',
      addSessionId: true,
      rules: [
        rule({ id: 'ua', category: 'header', find: 'user-agent', replace: 'claude-cli/${version}' }),
        rule({ id: 'accept', category: 'header', find: 'accept', replace: '' }),
      ],
    })
    const headers = buildHeaders(cfg, {
      Authorization: 'Bearer old-token',
      'Anthropic-Version': '2023-06-01',
      accept: 'application/json',
      'anthropic-dangerous-direct-browser-access': 'true',
      'content-type': 'application/json',
    }, 'session-123', header => header.replace('old-token', 'new-token'))
    expect(headers.authorization).toBe('Bearer new-token')
    expect(headers['anthropic-version']).toBe('2023-06-01')
    expect(headers['user-agent']).toBe('claude-cli/2.1.280')
    expect(headers.accept).toBeUndefined()
    expect(headers['anthropic-dangerous-direct-browser-access']).toBeUndefined()
    expect(headers['x-claude-code-session-id']).toBe('session-123')
    const noSession = buildHeaders(config({ addSessionId: false, rules: [] }), {}, 's')
    expect(noSession['x-claude-code-session-id']).toBeUndefined()
  })

  it('classifies errors and retryable connection failures', () => {
    const osError = Object.assign(new Error('no route'), { code: 'ENETUNREACH' })
    const wrapped = Object.assign(new Error('reset'), { code: 'ECONNRESET', cause: osError })
    const codes = collectErrorCodes(wrapped)
    expect(codes).toContain('ECONNRESET')
    expect(codes).toContain('ENETUNREACH')
    const [type, message] = describeUpstreamError(Object.assign(new Error('no route'), { code: 'ENETUNREACH' }), 'api.anthropic.com')
    expect(type).toBe('network_error')
    expect(message).toContain('api.anthropic.com')
    expect(message).toContain('no route to the internet')
    expect(describeUpstreamError(new Error('weird'), 'host')).toEqual(['proxy_error', 'weird'])
    expect(isRetryableConnectError(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))).toBe(true)
    expect(isRetryableConnectError(new Error('nope'))).toBe(false)
  })
})

function buildHeaders(
  cfg: PatcherConfig,
  incoming: Record<string, string>,
  sessionId: string,
  resolve?: (header: string) => string,
): Record<string, string> {
  return buildUpstreamHeaders(cfg, incoming, sessionId, resolve)
}

describe('tool policies', () => {
  it('keeps every tool in passthrough mode', () => {
    const body = transformRequest(config({ toolPolicy: 'passthrough' }), {
      tools: [tool('read'), tool('bash'), tool('mcp_notebook_query'), tool('cron'), tool('web_search')],
    })
    expect(names(body)).toEqual(['read', 'bash', 'mcp_notebook_query', 'cron', 'web_search'])
  })

  it('curtails and renames tools under allowlist, preserving schemas and handling tool_choice', () => {
    const cfg = config({ toolPolicy: 'allowlist' })
    const schema = { type: 'object', properties: { path: { type: 'string' } } }
    const body = transformRequest(cfg, {
      tools: [tool('read'), tool('bash'), tool('mcp_notebook_query'), tool('cron'), tool('web_search', { input_schema: schema })],
      tool_choice: { type: 'tool', name: 'read' },
    })
    expect(names(body)).toEqual(['Read', 'Bash', 'WebSearch'])
    expect((body.tools as Array<Record<string, unknown>>)[2]?.input_schema).toEqual(schema)
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'Read' })

    const dropped = transformRequest(cfg, {
      tools: [tool('read'), tool('cron')],
      tool_choice: { type: 'tool', name: 'cron' },
    })
    expect(dropped.tool_choice).toBeUndefined()
    expect(names(transformRequest(cfg, { tools: [tool('mcp_notebook_query'), tool('cron')] }))).toEqual([])
    expect(transformRequest(cfg, { messages: [] }).tools).toBeUndefined()
    expect(transformRequest(cfg, { tools: [tool('read')], tool_choice: { type: 'auto' } }).tool_choice).toEqual({ type: 'auto' })
  })

  it('keeps matched MCP tools, honors maxTools caps, native allow, and deny precedence', () => {
    const mixed = [tool('read'), tool('bash'), tool('mcp_notebook_query'), tool('cron'), tool('web_search')]
    const mcpAllowed = transformRequest(config({
      toolPolicy: 'allowlist',
      mcpAllow: ['mcp_notebook_*', 'mcp_n8n-mcp-vps-23_*'],
    }), { tools: [...mixed, tool('mcp_n8n-mcp-vps-23_execute_workflow'), tool('mcp_stitch_generate_screen')] })
    expect(names(mcpAllowed)).toEqual(['Read', 'Bash', 'mcp_notebook_query', 'WebSearch', 'mcp_n8n-mcp-vps-23_execute_workflow'])

    const capped = transformRequest(config({ toolPolicy: 'allowlist', mcpAllow: ['mcp_*'], maxTools: 5 }), {
      tools: [...mixed, tool('mcp_notebook_batch'), tool('mcp_notebook_create'), tool('mcp_notebook_delete')],
    })
    expect(names(capped)).toEqual(['Read', 'Bash', 'mcp_notebook_query', 'WebSearch', 'mcp_notebook_batch'])

    const uncapped = transformRequest(config({ toolPolicy: 'allowlist', mcpAllow: ['mcp_*'], maxTools: 0 }), {
      tools: Array.from({ length: 12 }, (_, index) => tool(`mcp_srv_tool_${index}`)),
    })
    expect(names(uncapped)).toHaveLength(12)

    const nativeAllowed = transformRequest(config({
      toolPolicy: 'allowlist',
      nativeAllow: ['cron', 'apply_patch', 'room_*'],
      deny: ['room_delegate'],
    }), { tools: [...mixed, tool('apply_patch'), tool('room_state'), tool('room_delegate'), tool('advisor')] })
    expect(names(nativeAllowed)).toEqual(['Read', 'Bash', 'cron', 'WebSearch', 'apply_patch', 'room_state'])

    const denied = transformRequest(config({ toolPolicy: 'allowlist', mcpAllow: ['mcp_notebook_*'], deny: ['bash', 'mcp_notebook_*'] }), { tools: mixed })
    expect(names(denied)).toEqual(['Read', 'WebSearch'])

    const keptChoice = transformRequest(config({ toolPolicy: 'allowlist', nativeAllow: ['cron'] }), {
      tools: [...mixed],
      tool_choice: { type: 'tool', name: 'cron' },
    })
    expect(keptChoice.tool_choice).toEqual({ type: 'tool', name: 'cron' })
    const deniedChoice = transformRequest(config({ toolPolicy: 'allowlist', nativeAllow: ['*'], deny: ['cron'] }), {
      tools: [...mixed],
      tool_choice: { type: 'tool', name: 'cron' },
    })
    expect(deniedChoice.tool_choice).toBeUndefined()
  })

  it('follows stored renames in tool_choice and drops choices for dropped tools', () => {
    const cfg = config({
      toolPolicy: 'allowlist',
      rules: [rule({ id: 'user-read', category: 'tool_name', find: 'read', replace: 'ReadFileCc' })],
    })
    const body = transformRequest(cfg, { tools: [tool('read'), tool('bash')], tool_choice: { type: 'tool', name: 'read' } })
    expect(names(body)).toEqual(['ReadFileCc', 'Bash'])
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'ReadFileCc' })
    const dropped = transformRequest(config({
      toolPolicy: 'allowlist',
      rules: [rule({ id: 'user-cron', category: 'tool_name', find: 'cron', replace: 'CronJob' })],
    }), { tools: [tool('cron')], tool_choice: { type: 'tool', name: 'cron' } })
    expect(names(dropped)).toEqual([])
    expect(dropped.tool_choice).toBeUndefined()
  })

  it('keeps tool description rules under allowlist', () => {
    const body = transformRequest(config({
      toolPolicy: 'allowlist',
      rules: [rule({ id: 'desc-brand', category: 'tool_desc', find: 'nanobot', replace: 'Claude Code' })],
    }), { tools: [tool('read', { description: 'nanobot reads a file' })] })
    expect((body.tools as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'Read', description: 'Claude Code reads a file' })
  })
})

describe('tool_search policy', () => {
  const cfg = (overrides: Partial<PatcherConfig> = {}): PatcherConfig => config({
    toolPolicy: 'tool_search',
    maxTools: 0,
    mcpServerNames: ['stitch', 'n8n-mcp-vps-23'],
    ...overrides,
  })

  it('defers MCP tools, keeps natives eager, and inserts BM25 once', () => {
    const body = transformRequest(cfg(), {
      tools: [tool('read'), tool('cron'), tool('mcp_stitch_list_projects'), tool('mcp_n8n-mcp-vps-23_list_workflows')],
    })
    const tools = new Map((body.tools as Array<Record<string, unknown>>).map(item => [String(item.name), item]))
    expect(tools.get('mcp__stitch__list_projects')?.defer_loading).toBe(true)
    expect(tools.get('mcp__n8n-mcp-vps-23__list_workflows')?.defer_loading).toBe(true)
    expect(tools.get('Read')).not.toHaveProperty('defer_loading')
    expect(tools.get('cron')).not.toHaveProperty('defer_loading')
    expect(names(body)[0]).toBe(TOOL_SEARCH_BM25_TOOL_NAME)
    expect(names(body).filter(name => name === TOOL_SEARCH_BM25_TOOL_NAME)).toHaveLength(1)
    expect((body.tools as Array<Record<string, unknown>>)[0]?.type).toBe(TOOL_SEARCH_BM25_TOOL_TYPE)
    expect(names(transformRequest(cfg(), { tools: [tool('read'), tool('cron')] }))).not.toContain(TOOL_SEARCH_BM25_TOOL_NAME)
  })

  it('strips cache_control only from deferred tools and honors deny and mcpAllow', () => {
    const body = transformRequest(cfg(), {
      tools: [
        tool('mcp_stitch_a', { cache_control: { type: 'ephemeral' } }),
        tool('cron', { cache_control: { type: 'ephemeral' } }),
      ],
    })
    const tools = new Map((body.tools as Array<Record<string, unknown>>).map(item => [String(item.name), item]))
    expect(tools.get('mcp__stitch__a')).not.toHaveProperty('cache_control')
    expect(tools.get('cron')?.cache_control).toEqual({ type: 'ephemeral' })
    const denied = transformRequest(cfg({ deny: ['mcp_stitch_*', 'cron'] }), {
      tools: [tool('mcp_stitch_a'), tool('cron'), tool('read')],
    })
    expect(names(denied)).toEqual(['Read'])
    const allowed = transformRequest(cfg({ mcpAllow: ['mcp__stitch__*'] }), {
      tools: [tool('mcp_stitch_a'), tool('mcp_n8n-mcp-vps-23_b')],
    })
    expect(names(allowed)).toContain('mcp__stitch__a')
    expect(names(allowed)).not.toContain('mcp__n8n-mcp-vps-23__b')
  })

  it('rewrites tool_choice, history tool_use, filters stale refs, and adds deferred hint', () => {
    const body = transformRequest(cfg({ identityText: '', attributionTemplate: '' }), {
      system: [{ type: 'text', text: 'You are helpful.' }],
      tools: [tool('mcp_stitch_a')],
      tool_choice: { type: 'tool', name: 'mcp_stitch_a' },
      messages: [{
        role: 'assistant',
        content: [
          { type: 'tool_use', name: 'mcp_stitch_a', input: {} },
          {
            type: 'tool_search_tool_result',
            content: {
              type: 'tool_search_tool_search_result',
              tool_references: [
                { type: 'tool_reference', tool_name: 'mcp__stitch__a' },
                { type: 'tool_reference', tool_name: 'mcp__gone__tool' },
                { type: 'tool_reference' },
              ],
            },
          },
        ],
      }],
    })
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'mcp__stitch__a' })
    const content = (body.messages as Array<Record<string, unknown>>)[0]?.content as Array<Record<string, unknown>>
    expect(content[0]?.name).toBe('mcp__stitch__a')
    const refs = ((content[1]?.content as Record<string, unknown>).tool_references as Array<Record<string, unknown>>)
    expect(refs.map(ref => ref.tool_name)).toContain('mcp__stitch__a')
    expect(refs.map(ref => ref.tool_name)).not.toContain('mcp__gone__tool')
    const system = body.system as Array<Record<string, unknown>>
    expect(String(system.at(-1)?.text)).toContain('tool_search_tool_bm25')
    expect(String(system.at(-1)?.text)).toContain('mcp__stitch__a')
  })

  it('reverses MCP names and refs in full responses and SSE events, with CC fallback', () => {
    const response = {
      content: [
        { type: 'text', text: 'ok' },
        { type: 'tool_use', name: 'mcp__stitch__list_projects', input: { q: 1 } },
        {
          type: 'tool_search_tool_result',
          content: { tool_references: [{ type: 'tool_reference', tool_name: 'mcp__stitch__list_projects' }] },
        },
      ],
    }
    const patched = reverseFullResponse(response, { mcp__stitch__list_projects: 'mcp_stitch_list_projects' }, [], [], { toolSearch: true })
    const content = patched.content as Array<Record<string, unknown>>
    expect(content[1]?.name).toBe('mcp_stitch_list_projects')
    expect(((content[2]?.content as Record<string, unknown>).tool_references as Array<Record<string, unknown>>)[0]?.tool_name).toBe('mcp_stitch_list_projects')
    const start = reverseSseEvent({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'mcp__stitch__a' } }, { mcp__stitch__a: 'mcp_stitch_a' }, [], [], { toolSearch: true })
    expect((start.content_block as Record<string, unknown>).name).toBe('mcp_stitch_a')
    const refsEvent = reverseSseEvent({
      type: 'content_block_start', index: 2,
      content_block: { type: 'tool_search_tool_result', content: { tool_references: [{ type: 'tool_reference', tool_name: 'mcp__stitch__a' }] } },
    }, { mcp__stitch__a: 'mcp_stitch_a' }, [], [], { toolSearch: true })
    expect((((refsEvent.content_block as Record<string, unknown>).content as Record<string, unknown>).tool_references as Array<Record<string, unknown>>)[0]?.tool_name).toBe('mcp_stitch_a')
    const fallback = reverseFullResponse({ content: [{ type: 'tool_use', name: 'mcp__stitch__b', input: {} }] }, {}, [], [], { toolSearch: true, legacyMcpFallback: true })
    expect((fallback.content as Array<Record<string, unknown>>)[0]?.name).toBe('mcp_stitch_b')
    const preserved = reverseFullResponse({ content: [{ type: 'tool_use', name: 'mcp__stitch__b', input: {} }] }, {}, [], [], { toolSearch: true })
    expect((preserved.content as Array<Record<string, unknown>>)[0]?.name).toBe('mcp__stitch__b')
  })

  it('recognizes and strips deferred tool-search refusal shapes', () => {
    expect(isDeferLoadingRefusal(400, new TextEncoder().encode('{"error":"defer_loading not supported"}'))).toBe(true)
    expect(isDeferLoadingRefusal(422, new TextEncoder().encode('{"error":"unknown tool_search_tool"}'))).toBe(true)
    expect(isDeferLoadingRefusal(400, new TextEncoder().encode('{"error":"extra usage"}'))).toBe(false)
    expect(isDeferLoadingRefusal(429, new TextEncoder().encode('{"error":"defer_loading"}'))).toBe(false)
    const stripped = stripDeferredToolSearchShape({
      tools: [
        { name: TOOL_SEARCH_BM25_TOOL_NAME, type: TOOL_SEARCH_BM25_TOOL_TYPE },
        { name: 'Read', input_schema: {} },
        { name: 'mcp__stitch__a', defer_loading: true, input_schema: {} },
      ],
      messages: [{
        role: 'assistant',
        content: [
          { type: 'server_tool_use', name: TOOL_SEARCH_BM25_TOOL_NAME },
          { type: 'tool_search_tool_result', content: {} },
          { type: 'text', text: 'done' },
        ],
      }],
    })
    expect(names(stripped)).toEqual(['Read', 'mcp__stitch__a'])
    expect((stripped.tools as Array<Record<string, unknown>>).every(item => !Object.hasOwn(item, 'defer_loading'))).toBe(true)
    expect(((stripped.messages as Array<Record<string, unknown>>)[0]?.content as Array<Record<string, unknown>>).map(block => block.type)).toEqual(['text'])
  })
})

describe('response reversal and SSE reframing', () => {
  it('keeps broad brand rules out of tool inputs and reverts names and inputs', () => {
    const rules = [
      rule({ id: 'path', category: 'response', find: '.Claude Code', replace: '.nanobot', scope: 'tool_input' }),
      rule({ id: 'broad-lower', category: 'response', find: 'claude-code', replace: 'nanobot', scope: 'text' }),
      rule({ id: 'broad-branded', category: 'response', find: 'Claude Code', replace: 'nanobot', scope: 'text' }),
    ]
    const result = reverseFullResponse({
      content: [
        { type: 'text', text: 'see .Claude Code and claude-code' },
        { type: 'tool_use', name: 'read_file', input: { path: 'C:\\Users\\x\\.Claude Code\\workspace\\claude-code.json' } },
      ],
    }, {}, responseTextRules(rules), responseToolInputRules(rules))
    const content = result.content as Array<Record<string, unknown>>
    expect(content[0]?.text).toBe('see .nanobot and nanobot')
    expect((content[1]?.input as Record<string, unknown>).path).toBe('C:\\Users\\x\\.nanobot\\workspace\\claude-code.json')
    const noContent = { content: 'not-a-list' }
    expect(reverseFullResponse(noContent, {}, [], [])).toBe(noContent)
  })

  it('reframes chunked SSE, accumulates tool input per block, and preserves frame headers', () => {
    const frames: string[] = []
    const reframer = createAnthropicSseReframer((chunk) => { frames.push(chunk) }, {
      reverseEvent: event => reverseSseEvent(event, { Sessions_list: 'sessions_list' }, responseTextRules([rule({ id: 'txt', category: 'response', find: 'HEALTHCHECK', replace: 'HEARTBEAT', scope: 'text' })]), responseToolInputRules([rule({ id: 'inp', category: 'response', find: '.Claude Code', replace: '.nanobot', scope: 'tool_input' })]), { toolSearch: true }),
      reverseToolInput: value => applyRules(value, responseToolInputRules([rule({ id: 'inp', category: 'response', find: '.Claude Code', replace: '.nanobot', scope: 'tool_input' })])),
    })
    const upstream = [
      'event: message_start\ndata: {"type":"message_start","message":{"content":[{"type":"tool_use","name":"Sessions_list","input":{"path":".Claude Code/x"}}]}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"Sessions_list"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\".Claude Co"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"de/x\\"}"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"HEALTHCHECK"}}\n\n',
    ].join('')
    for (let index = 0; index < upstream.length; index += 7) reframer.onData(upstream.slice(index, index + 7))
    reframer.onEnd()
    const output = frames.join('')
    expect(output).not.toContain('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\".Claude Co"}}')
    const parsedFrames = output.trim().split('\n\n').map((frame) => {
      const lines = frame.split('\n')
      return { event: lines[0]?.replace('event: ', ''), data: JSON.parse(lines[1]?.replace('data: ', '') ?? '{}') as Record<string, unknown> }
    })
    expect(parsedFrames[0]?.event).toBe('message_start')
    const messageContent = ((parsedFrames[0]?.data.message as Record<string, unknown>).content as Array<Record<string, unknown>>)
    expect(messageContent[0]?.name).toBe('sessions_list')
    expect((messageContent[0]?.input as Record<string, unknown>).path).toBe('.nanobot/x')
    const startFrame = parsedFrames.find(frame => frame.event === 'content_block_start')
    expect((startFrame?.data.content_block as Record<string, unknown>).name).toBe('sessions_list')
    const deltaFrame = parsedFrames.find(frame => frame.event === 'content_block_delta' && (frame.data.delta as Record<string, unknown>).type === 'input_json_delta')
    expect((deltaFrame?.data.delta as Record<string, unknown>).partial_json).toBe('{"path":".nanobot/x"}')
    expect(parsedFrames.find(frame => frame.event === 'content_block_stop')).toBeDefined()
    expect(parsedFrames.at(-1)?.data.delta).toMatchObject({ type: 'text_delta', text: 'HEARTBEAT' })
  })
})

describe('loopback proxy', () => {
  it('serves health, transforms JSON requests, and forwards only selected headers', async () => {
    const target = await upstream((_request, body, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      void body
      response.end(JSON.stringify({ content: [{ type: 'text', text: 'HEALTHCHECK' }] }))
    })
    const proxy = new AnthropicPatcherProxy(config({
      targetBaseUrl: target.origin,
      rules: [
        ...builtinRules(),
        rule({ id: 'response', category: 'response', find: 'HEALTHCHECK', replace: 'HEARTBEAT', scope: 'text' }),
      ],
    }))
    await proxy.start(0)
    try {
      const health = await fetch(`http://127.0.0.1:${proxy.port}/health`)
      expect(health.status).toBe(200)
      expect(await health.json()).toMatchObject({ status: 'ok' })
      const response = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages?beta=true`, {
        method: 'POST',
        headers: { authorization: 'Bearer tok', 'anthropic-version': '2023-06-01', accept: 'application/json' },
        body: JSON.stringify({ system: [{ type: 'text', text: 'hello' }], messages: [{ role: 'user', content: 'hi' }], stream: false }),
      })
      expect(response.status).toBe(200)
      const body = await response.json() as Record<string, unknown>
      expect((body.content as Array<Record<string, unknown>>)[0]?.text).toBe('HEARTBEAT')
      expect(target.requests).toHaveLength(1)
      const forwarded = target.requests[0]!
      expect(forwarded.headers.authorization).toBe('Bearer tok')
      expect(forwarded.headers['anthropic-version']).toBe('2023-06-01')
      expect(forwarded.headers['x-claude-code-session-id']).toBeTypeOf('string')
      expect(forwarded.headers['user-agent']).toMatch(/^claude-cli\//)
      expect(forwarded.headers['anthropic-beta']).toContain('oauth-2025-04-20')
      const sent = JSON.parse(forwarded.body) as Record<string, unknown>
      expect((sent.system as Array<Record<string, unknown>>)[0]?.text).toBe(DEFAULT_IDENTITY_TEXT)
    } finally {
      await proxy.stop()
    }
  })

  it('reuses its listener, reports bind conflicts, and stops cleanly', async () => {
    const proxy = new AnthropicPatcherProxy(config())
    const first = await proxy.start(0)
    expect(await proxy.start(0)).toBe(first)
    const conflict = new AnthropicPatcherProxy(config())
    await expect(conflict.start(first)).rejects.toBeInstanceOf(PatcherError)
    await proxy.stop()
    expect(proxy.isRunning).toBe(false)
    const restarted = new AnthropicPatcherProxy(config())
    await restarted.start(first)
    await restarted.stop()
  })

  it('retries once without deferred tools on a 400 refusal, but not on billing errors', async () => {
    const seen: Array<Record<string, unknown>> = []
    const target = await upstream((_request, body, response) => {
      const payload = JSON.parse(body) as Record<string, unknown>
      seen.push(payload)
      const tools = payload.tools
      const hasDefer = Array.isArray(tools) && tools.some(item => typeof item === 'object' && item !== null && (item as Record<string, unknown>).defer_loading === true)
      if (hasDefer) {
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'defer_loading is not supported' } }))
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }))
    })
    const proxy = new AnthropicPatcherProxy(config({
      targetBaseUrl: target.origin,
      toolPolicy: 'tool_search',
      maxTools: 0,
      mcpServerNames: ['stitch'],
    }))
    await proxy.start(0)
    try {
      const response = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tools: [tool('mcp_stitch_a'), tool('read')], messages: [{ role: 'user', content: 'hi' }], stream: false }),
      })
      expect(response.status).toBe(200)
      expect(seen).toHaveLength(2)
      const firstTools = seen[0]?.tools as Array<Record<string, unknown>>
      expect(firstTools.some(item => item.defer_loading === true)).toBe(true)
      const second = seen[1]?.tools as Array<Record<string, unknown>>
      expect(second.every(item => !Object.hasOwn(item, 'defer_loading'))).toBe(true)
      expect(second.map(item => item.name)).not.toContain(TOOL_SEARCH_BM25_TOOL_NAME)
      expect(second.map(item => item.name)).toContain('mcp__stitch__a')
    } finally {
      await proxy.stop()
    }
  })

  it('does not retry on billing errors and forwards streaming responses with reversed frames', async () => {
    const seen: Array<Record<string, unknown>> = []
    const target = await upstream((_request, body, response) => {
      const payload = JSON.parse(body) as Record<string, unknown>
      seen.push(payload)
      if (payload.stream === true) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"mcp__stitch__a"}}\n\n')
        response.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"x\\":\\"ok\\"}"}}\n\n')
        response.write('event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n')
        response.end()
        return
      }
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Third-party apps now draw from your extra usage' } }))
    })
    const proxy = new AnthropicPatcherProxy(config({
      targetBaseUrl: target.origin,
      toolPolicy: 'tool_search',
      maxTools: 0,
      mcpServerNames: ['stitch'],
    }))
    await proxy.start(0)
    try {
      const billing = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tools: [tool('mcp_stitch_a')], messages: [], stream: false }),
      })
      expect(billing.status).toBe(400)
      expect(seen).toHaveLength(1)
      seen.length = 0
      const streamed = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tools: [tool('mcp_stitch_a')], messages: [], stream: true }),
      })
      expect(streamed.status).toBe(200)
      const text = await streamed.text()
      expect(text).toContain('"name":"mcp_stitch_a"')
      expect(text).toContain('content_block_stop')
    } finally {
      await proxy.stop()
    }
  })

  it('returns 400 for invalid JSON and non-object bodies and 405 for unsupported methods', async () => {
    const proxy = new AnthropicPatcherProxy(config({ targetBaseUrl: 'http://127.0.0.1:1' }))
    await proxy.start(0)
    try {
      const bad = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, { method: 'POST', body: 'not-json' })
      expect(bad.status).toBe(400)
      const array = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, { method: 'POST', body: '[]' })
      expect(array.status).toBe(400)
      const method = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, { method: 'PUT' })
      expect(method.status).toBe(405)
      const failure = await fetch(`http://127.0.0.1:${proxy.port}/v1/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [] }),
      })
      expect(failure.status).toBe(502)
    } finally {
      await proxy.stop()
    }
  })
})
