/** Provider registration, OAuth sign-in wiring, sign-out, catalog refresh, and patcher lifecycle. */
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import LlmRuntime, { BlockAssembler, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import AnthropicOAuthProvider from '../src/index.ts'
import { Config, resolvePatcherConfig } from '../src/config.ts'
import { ANTHROPIC_OAUTH_KEY } from '../src/oauth.ts'

const contexts: Context[] = []
const dirs: string[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections?.()
  })))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function host(config: Record<string, unknown> = {}): Promise<{ ctx: Context; provider: AnthropicOAuthProvider; fiber: Fiber }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-anthropic-provider-'))
  dirs.push(dir)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LocalCredentialProvider, { path: join(dir, '.credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  await ctx.plugin(LlmRuntime)
  const plugin = ctx.plugin(AnthropicOAuthProvider, config)
  await plugin
  const provider = ctx.anthropicOAuth
  return { ctx, provider, fiber: plugin }
}

async function waitFor<T>(read: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const value = await read()
    if (ready(value)) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('timed out waiting for state')
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

function freePort(): Promise<number> {
  const server = createServer()
  servers.push(server)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') { reject(new Error('no port')); return }
      const port = address.port
      server.close(() => { resolve(port) })
    })
  })
}

describe('config resolution', () => {
  it('defaults to OAuth patcher tool_search with no cap and validates live fields', () => {
    const config = Config({})
    const resolved = resolvePatcherConfig(config)
    expect(resolved.enabled).toBe(true)
    expect(resolved.port).toBe(18793)
    expect(resolved.targetBaseUrl).toBe('https://api.anthropic.com')
    expect(resolved.toolPolicy).toBe('tool_search')
    expect(resolved.maxTools).toBe(0)
    expect(resolved.rules.some(rule => rule.builtin)).toBe(true)
    const legacy = resolvePatcherConfig(Config({ patcher: { port: 18791 } }))
    expect(legacy.port).toBe(18793)
    const custom = resolvePatcherConfig(Config({
      proxy: 'http://127.0.0.1:7890',
      patcher: {
        port: 19001,
        claudeCodeVersion: '2.1.10',
        targetBaseUrl: 'http://127.0.0.1:9000',
        identityText: '',
        attributionTemplate: '',
        rules: [{ id: 'user', category: 'response', find: 'a', replace: 'b', scope: 'text' }],
      },
    }))
    expect(custom.port).toBe(19001)
    expect(custom.proxy).toBe('http://127.0.0.1:7890')
    expect(custom.claudeCodeVersion).toBe('2.1.293')
    expect(custom.identityText).toBe("You are Claude Code, Anthropic's official CLI for Claude.")
    expect(custom.rules.at(-1)?.id).toBe('user')
    expect(() => resolvePatcherConfig(Config({ patcher: { port: 0 } }))).toThrow(/patcher\.port/)
    expect(() => resolvePatcherConfig(Config({ patcher: { maxTools: -1 } }))).toThrow(/patcher\.maxTools/)
    expect(() => resolvePatcherConfig(Config({ patcher: { targetBaseUrl: 'ftp://example.com' } }))).toThrow(/targetBaseUrl/)
  })
})

describe('provider registration', () => {
  it('keeps a catalog across access-token rotation and refreshes it after a different grant', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(requestUrl(input))
      if (url.pathname.endsWith('/v1/models')) {
        return Response.json({ data: [{ id: 'claude-account-model', display_name: 'Account model', max_input_tokens: 500_000 }] })
      }
      return new Response('unexpected', { status: 500 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { ctx, provider } = await host()
    const writeGrant = (access: string, refresh: string) => ctx.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, async () => ({
      kind: 'grant',
      payload: { access, refresh, expires: Date.now() + 3_600_000 },
    }))
    await writeGrant('access-1', 'refresh-1')
    await provider.refreshModels()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await writeGrant('access-2', 'refresh-1')
    await provider.refreshModels()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await writeGrant('access-3', 'refresh-2')
    const status = await provider.refreshModels()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(status.models).toMatchObject([{ id: 'claude-account-model', contextWindow: 500_000, contextWindowSource: 'api' }])
  })

  it('registers the adapter, configurable provider, and authorization flow with fallback models', async () => {
    const { ctx, provider } = await host()
    expect(ctx.llm.listProviders().map(row => row.id)).toEqual(['anthropic-oauth'])
    expect(ctx.llm.listConfigurableProviders()).toEqual([{
      provider: 'anthropic-oauth',
      displayName: 'Anthropic (OAuth)',
      settingsNs: 'llm-anthropic-oauth',
      settingsPath: [],
      defaultBaseURL: 'https://api.anthropic.com',
      nativeAuth: { env: [], oauth: true },
    }])
    expect(ctx.authorization.list()).toEqual([{
      key: ANTHROPIC_OAUTH_KEY,
      label: 'Anthropic (Claude Pro/Max)',
      methods: [{ id: 'oauth', label: 'Anthropic (Claude Pro/Max)' }],
      inFlight: false,
    }])
    const status = await provider.status()
    expect(status).toMatchObject({ signedIn: false, state: 'signed-out', modelSource: 'fallback' })
    expect(status.models.map(model => model.id)).toEqual(['claude-sonnet-4-6', 'claude-opus-4-5', 'claude-haiku-4-5'])
    expect(status.patcher).toMatchObject({ enabled: true, running: false, port: 18793, toolPolicy: 'tool_search', maxTools: 0 })
  })

  it('refreshes the remote catalog before resolving a model absent from the startup fallback', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(requestUrl(input))
      if (url.pathname.endsWith('/v1/models')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'claude-new-model', display_name: 'Claude New', context_window: 300_000 },
            { id: 'claude-other-model', display_name: 'Claude Other', context_window: 200_000 },
          ],
        }), { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { ctx, provider } = await host({ patcher: { enabled: false, port: 18888 } })
    expect((await provider.status()).models.map(model => model.id))
      .toEqual(['claude-sonnet-4-6', 'claude-opus-4-5', 'claude-haiku-4-5'])
    await ctx.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, async () => ({
      kind: 'grant',
      payload: { access: 'access-1', refresh: 'refresh-1', expires: Date.now() + 3_600_000 },
    }))
    const prepared = await ctx.llm.prepareCall({ provider: 'anthropic-oauth', model: 'claude-new-model', maxTokens: 128 })
    expect(prepared.config).toMatchObject({ provider: 'anthropic-oauth', model: 'claude-new-model' })
    const resolved = await ctx.llm.resolveModelInfo('anthropic-oauth', 'claude-other-model')
    expect(resolved).toMatchObject({ provider: 'anthropic-oauth', id: 'claude-other-model', name: 'Claude Other' })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect((await provider.status()).models.map(model => model.id))
      .toEqual(['claude-new-model', 'claude-other-model'])
  })

  it('uses the new Claude thinking-off modes on OAuth requests', async () => {
    const messageBodies: Record<string, unknown>[] = []
    const messageEvents = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":3,"output_tokens":1}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join('')
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(requestUrl(input))
      if (url.pathname.endsWith('/v1/models')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', context_window: 1_000_000 },
            { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', context_window: 1_000_000 },
            {
              id: 'claude-no-reasoning',
              display_name: 'Claude without reasoning',
              max_input_tokens: 200_000,
              capabilities: {
                thinking: {
                  supported: false,
                  types: {
                    adaptive: { supported: false },
                    enabled: { supported: false },
                    disabled: { supported: false },
                    between_tools: { supported: false },
                  },
                },
                effort: {
                  supported: false,
                  low: { supported: false },
                  medium: { supported: false },
                  high: { supported: false },
                  xhigh: { supported: false },
                  max: { supported: false },
                },
              },
            },
            {
              id: 'claude-sonnet-5-6',
              display_name: 'Claude Sonnet 5.6',
              max_input_tokens: 1_000_000,
              context_window: null,
              max_tokens: 4096,
              capabilities: {
                thinking: {
                  supported: true,
                  types: {
                    adaptive: { supported: true },
                    enabled: { supported: false },
                    disabled: { supported: false },
                    between_tools: { supported: false },
                  },
                },
                effort: {
                  supported: true,
                  low: { supported: true },
                  medium: { supported: true },
                  high: { supported: true },
                  xhigh: { supported: true },
                  max: { supported: true },
                },
              },
            },
          ],
        }), { status: 200 })
      }
      if (url.pathname.endsWith('/v1/messages')) {
        if (typeof init?.body !== 'string') throw new Error('expected a string message body')
        messageBodies.push(JSON.parse(init.body) as Record<string, unknown>)
        return new Response(messageEvents, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response('unexpected', { status: 500 })
    }))
    const { ctx } = await host({ patcher: { enabled: false, port: 18888 } })
    await ctx.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, async () => ({
      kind: 'grant',
      payload: { access: 'access-1', refresh: 'refresh-1', expires: Date.now() + 3_600_000 },
    }))
    const drain = async (model: string, reasoningEffort?: ReasoningEffortId): Promise<string> => {
      const assembler = new BlockAssembler()
      for await (const chunk of ctx.llm.stream({
        provider: 'anthropic-oauth',
        model,
        maxTokens: 64,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      })) assembler.push(chunk)
      return assembler.finish.kind
    }

    expect(await drain('claude-sonnet-5-5')).toBe('stop')
    expect(messageBodies[0]).toMatchObject({ model: 'claude-sonnet-5-5', thinking: { type: 'between_tools' } })
    expect(messageBodies[0]).not.toHaveProperty('temperature')
    expect(messageBodies[0]).not.toHaveProperty('output_config')

    expect(await drain('claude-opus-5-5')).toBe('stop')
    expect(messageBodies[1]).toMatchObject({
      model: 'claude-opus-5-5',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
    })
    expect(messageBodies[1]).not.toHaveProperty('temperature')
    expect(await drain('claude-sonnet-5-6')).toBe('stop')
    expect(messageBodies[2]).toMatchObject({ model: 'claude-sonnet-5-6', thinking: { type: 'adaptive' }, output_config: { effort: 'low' } })
    expect(await drain('claude-sonnet-5-6', brandString<ReasoningEffortId>('xhigh'))).toBe('stop')
    expect(messageBodies[3]).toMatchObject({
      model: 'claude-sonnet-5-6',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'xhigh' },
    })
    const resolved = await ctx.llm.resolveModelInfo('anthropic-oauth', 'claude-sonnet-5-6')
    expect(resolved.defaultMaxTokens).toBe(4096)
    expect(resolved.reasoning?.efforts.map(effort => effort.id)).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect((await ctx.llm.resolveModelInfo('anthropic-oauth', 'claude-no-reasoning')).reasoning).toBeUndefined()
  })

  it('replays signed Sonnet 5.5 thinking blocks on a tool round with thinking off', async () => {
    const messageBodies: Record<string, unknown>[] = []
    const frame = (type: string, data: unknown): string => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
    const messageStart = (id: string): string => frame('message_start', {
      type: 'message_start',
      message: {
        id, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 1 },
      },
    })
    const toolTurn = [
      messageStart('msg_tool'),
      frame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'between update', signature: 'sig-1' } }),
      frame('content_block_stop', { type: 'content_block_stop', index: 0 }),
      frame('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'echo', input: { text: 'hi' } } }),
      frame('content_block_stop', { type: 'content_block_stop', index: 1 }),
      frame('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } }),
      frame('message_stop', { type: 'message_stop' }),
    ].join('')
    const finalTurn = [
      messageStart('msg_final'),
      frame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      frame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }),
      frame('content_block_stop', { type: 'content_block_stop', index: 0 }),
      frame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }),
      frame('message_stop', { type: 'message_stop' }),
    ].join('')
    let responses = 0
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(requestUrl(input))
      if (url.pathname.endsWith('/v1/models')) {
        return new Response(JSON.stringify({
          data: [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', context_window: 1_000_000 }],
        }), { status: 200 })
      }
      if (url.pathname.endsWith('/v1/messages')) {
        if (typeof init?.body !== 'string') throw new Error('expected a string message body')
        messageBodies.push(JSON.parse(init.body) as Record<string, unknown>)
        responses += 1
        return new Response(responses === 1 ? toolTurn : finalTurn, {
          status: 200, headers: { 'content-type': 'text/event-stream' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }))
    const { ctx } = await host({ patcher: { enabled: false, port: 18888 } })
    await ctx.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, async () => ({
      kind: 'grant',
      payload: { access: 'access-1', refresh: 'refresh-1', expires: Date.now() + 3_600_000 },
    }))
    const tools = [{ name: 'echo', description: 'Echo text.', parameters: { type: 'object', properties: { text: { type: 'string' } } } }]
    const user = createUserMessage({ content: [{ type: 'text', text: 'Echo hi.' }], source: { kind: 'user' } })
    const firstAssembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream({
      provider: 'anthropic-oauth', model: 'claude-sonnet-5-5', messages: [user], tools,
    })) firstAssembler.push(chunk)
    const first = firstAssembler.message({
      provider: 'anthropic-oauth',
      model: 'claude-sonnet-5-5',
      ...firstAssembler.replayState === undefined ? {} : { replayState: firstAssembler.replayState },
    })
    const call = first.content.find(block => block.type === 'tool-call')
    if (call?.type !== 'tool-call') throw new Error('expected a tool call')
    const secondAssembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream({
      provider: 'anthropic-oauth',
      model: 'claude-sonnet-5-5',
      messages: [user, first, createToolResultMessage({ callId: call.id, content: [{ type: 'text', text: 'hi' }], isError: false })],
      tools,
    })) secondAssembler.push(chunk)

    expect(secondAssembler.finish).toEqual({ kind: 'stop' })
    expect(messageBodies).toHaveLength(2)
    expect(messageBodies[1]).toMatchObject({ thinking: { type: 'between_tools' } })
    const serialized = JSON.stringify((messageBodies[1] as { messages: unknown }).messages)
    expect(serialized).toContain('"type":"thinking"')
    expect(serialized).toContain('"thinking":"between update"')
    expect(serialized).toContain('"signature":"sig-1"')
  })
})

describe('OAuth sign-in through the Remote service', () => {
  it('completes sign-in with a pasted callback URL, refreshes models, and signs out', async () => {
    const { ctx, provider } = await host({ patcher: { enabled: false, port: 18888 } })
    const tokenBodies: Array<Record<string, unknown>> = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(requestUrl(input))
      if (url.pathname.endsWith('/oauth/token')) {
        if (typeof init?.body !== 'string') throw new Error('expected a string request body')
        tokenBodies.push(JSON.parse(init.body) as Record<string, unknown>)
        return new Response(JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 }), { status: 200 })
      }
      if (url.pathname.endsWith('/v1/models')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6', context_window: 200_000 },
            { id: 'claude-new-model', display_name: 'Claude New', context_window: 300_000 },
          ],
        }), { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    }))
    const started = await provider.startSignIn()
    expect(started.signIn?.phase).toBe('starting')
    const waiting = await waitFor(() => provider.status(), value => value.signIn?.prompt !== undefined)
    const signIn = waiting.signIn!
    expect(signIn.url).toContain('https://claude.ai/oauth/authorize?')
    expect(signIn.prompt?.kind).toBe('text')
    const state = new URL(signIn.url ?? '').searchParams.get('state') ?? ''
    const exchanging = await provider.submitSignInCode(`http://localhost/callback?code=abc&state=${state}`)
    expect(exchanging.signIn?.phase).toBe('exchanging')
    const signedIn = await waitFor(() => provider.status(), value => value.signIn?.phase === 'succeeded')
    expect(signedIn).toMatchObject({ signedIn: true, state: 'signed-in', signIn: { phase: 'succeeded' } })
    expect(tokenBodies[0]).toMatchObject({ grant_type: 'authorization_code', code: 'abc', state })
    expect(await ctx.credentials.readRecord(ANTHROPIC_OAUTH_KEY)).toMatchObject({ kind: 'grant', payload: { access: 'access-1', refresh: 'refresh-1' } })

    const refreshed = await provider.refreshModels()
    expect(refreshed.models.map(model => model.id)).toEqual(['claude-sonnet-4-6', 'claude-new-model'])
    expect(refreshed.modelSource).toBe('cache')
    expect((await ctx.llm.listModels('anthropic-oauth')).map(model => model.id)).toEqual(['claude-sonnet-4-6', 'claude-new-model'])

    const signedOut = await provider.signOut()
    expect(signedOut).toMatchObject({ signedIn: false, state: 'signed-out' })
    expect(await ctx.credentials.readRecord(ANTHROPIC_OAUTH_KEY)).toBeUndefined()
  })

  it('cancels a pending sign-in attempt', async () => {
    const { provider } = await host({ patcher: { enabled: false, port: 18888 } })
    await provider.startSignIn()
    await waitFor(() => provider.status(), value => value.signIn?.prompt !== undefined)
    const cancelled = await provider.cancelSignIn()
    expect(cancelled.signIn?.phase).toBe('cancelled')
    expect((await provider.status()).signedIn).toBe(false)
  })
})

describe('patcher lifecycle', () => {
  it('routes a streamed model call through the patcher with OAuth headers and reversed SSE', async () => {
    const port = await freePort()
    const requests: Array<{
      url: string | undefined
      headers: Record<string, string | string[] | undefined>
      body: Record<string, unknown>
    }> = []
    const upstream = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk) => { chunks.push(chunk as Buffer) })
      request.on('end', () => {
        requests.push({ url: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> })
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write('event: message_start\ndata: {"type":"message_start","message":{"id":"m1","type":"message","role":"assistant","content":[],"model":"claude-sonnet-4-6","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":1}}}\n\n')
        response.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n')
        response.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"HEALTHCHECK"}}\n\n')
        response.write('event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n')
        response.write('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\n')
        response.write('event: message_stop\ndata: {"type":"message_stop"}\n\n')
        response.end()
      })
    })
    servers.push(upstream)
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    const { ctx } = await host({ patcher: { enabled: true, port, targetBaseUrl: `http://127.0.0.1:${address.port}` } })
    await ctx.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, async () => ({
      kind: 'grant',
      payload: { access: 'tok', refresh: 'ref', expires: Date.now() + 3_600_000 },
    }))
    const assembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream({
      provider: 'anthropic-oauth',
      model: 'claude-sonnet-4-6',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
    })) assembler.push(chunk)
    expect(assembler.finish).toEqual({ kind: 'stop' })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe('/v1/messages?beta=true')
    expect(requests[0]?.headers.authorization).toBe('Bearer tok')
    expect(String(requests[0]?.headers['user-agent'])).toMatch(/^claude-cli\//)
    expect(requests[0]?.headers['anthropic-beta']).toContain('oauth-2025-04-20')
  })

  it('forwards the Claude 5.5 thinking-off mode through the patcher', async () => {
    const port = await freePort()
    const requests: Array<{ body: Record<string, unknown> }> = []
    const upstream = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk) => { chunks.push(chunk as Buffer) })
      request.on('end', () => {
        requests.push({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> })
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write('event: message_start\ndata: {"type":"message_start","message":{"id":"m1","type":"message","role":"assistant","content":[],"model":"claude-sonnet-5-5","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":1}}}\n\n')
        response.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n')
        response.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n')
        response.write('event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n')
        response.write('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\n')
        response.write('event: message_stop\ndata: {"type":"message_stop"}\n\n')
        response.end()
      })
    })
    servers.push(upstream)
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(requestUrl(input))
      if (url.hostname === 'api.anthropic.com' && url.pathname.endsWith('/v1/models')) {
        return new Response(JSON.stringify({
          data: [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', context_window: 1_000_000 }],
        }), { status: 200 })
      }
      return realFetch(input, init)
    }))
    const { ctx } = await host({ patcher: { enabled: true, port, targetBaseUrl: `http://127.0.0.1:${address.port}` } })
    await ctx.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, async () => ({
      kind: 'grant',
      payload: { access: 'tok', refresh: 'ref', expires: Date.now() + 3_600_000 },
    }))
    const assembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream({
      provider: 'anthropic-oauth',
      model: 'claude-sonnet-5-5',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
    })) assembler.push(chunk)
    expect(assembler.finish).toEqual({ kind: 'stop' })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.body).toMatchObject({ model: 'claude-sonnet-5-5', thinking: { type: 'between_tools' } })
    expect(requests[0]?.body).not.toHaveProperty('temperature')
  })

  it('starts lazily when a request needs the token and reloads or stops on volatile updates', async () => {
    const port = await freePort()
    const upstream = createServer((_request, response) => {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'not found' }))
    })
    servers.push(upstream)
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    const target = `http://127.0.0.1:${address.port}`
    const { ctx, provider, fiber } = await host({ patcher: { enabled: true, port, targetBaseUrl: target } })
    await ctx.credentials.modifyRecord(ANTHROPIC_OAUTH_KEY, async () => ({
      kind: 'grant',
      payload: { access: 'tok', refresh: 'ref', expires: Date.now() + 3_600_000 },
    }))
    expect((await provider.status()).patcher).toMatchObject({ enabled: true, running: false, port })
    await ctx.llm.listModels('anthropic-oauth')
    const running = await provider.status()
    expect(running.patcher).toMatchObject({ enabled: true, running: true, port })
    const config = fiber.effectiveConfig as Config
    updateVolatile(config.patcher.enabled, createVolatile(false))
    ctx.emit('loader/volatile-update', [['patcher', 'enabled']])
    await waitFor(() => provider.status(), value => !value.patcher.running && !value.patcher.enabled)
    updateVolatile(config.patcher.enabled, createVolatile(true))
    const secondPort = await freePort()
    updateVolatile(config.patcher.port, createVolatile(secondPort))
    ctx.emit('loader/volatile-update', [['patcher', 'enabled'], ['patcher', 'port']])
    await waitFor(() => provider.status(), value => value.patcher.enabled && value.patcher.port === secondPort)
  })
})
