import { describe, expect, it, onTestFinished } from 'vitest'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import CacheKeepWarmService from '../src/index.ts'
import type { CacheKeepWarmConfigInput as Config } from '../src/index.ts'
import { resolveCacheKeepWarmConfig } from '../src/config.ts'
import {
  CACHE_FAMILY_POLICIES,
  evaluateKeepWarm,
  resolveCacheFamily,
  resolveCachePolicy,
} from '../src/policy.ts'

class CapabilityAdapter extends MockAdapter {
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const info = await super.resolveModel(provider, model)
    return {
      ...info,
      cacheCapabilities: provider.startsWith('anthropic')
        ? { retention: ['none', 'short', 'long'], longRetention: true }
        : { retention: ['none', 'short'], longRetention: false },
    }
  }
}

function basePolicy(overrides: Partial<ReturnType<typeof resolveCachePolicy> & object> = {}) {
  return {
    family: 'anthropic' as const,
    enabled: true,
    strategy: 'ping' as const,
    windowMinutes: 30,
    ttlSeconds: 300,
    longTtlSeconds: 3600,
    leadSeconds: 60,
    pingCap: 6,
    guaranteed: true,
    longSupported: true,
    ...overrides,
  }
}

function evalInput(overrides: Partial<Parameters<typeof evaluateKeepWarm>[0]> = {}): Parameters<typeof evaluateKeepWarm>[0] {
  return {
    policy: basePolicy(),
    now: 1_000_000,
    lastTouch: 999_000,
    configUpdatedAt: 900_000,
    pinging: false,
    ttl1hArmed: false,
    realTurnRunning: false,
    pings: 0,
    maxPings: 4,
    failures: 0,
    failureThreshold: 2,
    failureWindowSeconds: 120,
    ...overrides,
  }
}

describe('cache keep-warm policy (AC-90)', () => {
  const config = resolveCacheKeepWarmConfig({})

  it('reproduces the provider-family table and unknown routes', () => {
    expect(resolveCacheFamily('anthropic-direct')).toBe('anthropic')
    expect(resolveCacheFamily('openai')).toBe('openai')
    expect(resolveCacheFamily('gemini')).toBe('gemini')
    expect(resolveCacheFamily('antigravity')).toBe('gemini')
    expect(resolveCacheFamily('xai')).toBe('xai')
    expect(resolveCacheFamily('grok')).toBe('xai')
    expect(resolveCacheFamily('deepseek-official')).toBeUndefined()
    expect(CACHE_FAMILY_POLICIES.anthropic).toEqual({
      ttlSeconds: 300, longTtlSeconds: 3600, leadSeconds: 60, pingCap: 6, guaranteed: true,
    })
    expect(CACHE_FAMILY_POLICIES.openai).toMatchObject({ ttlSeconds: 300, leadSeconds: 60, pingCap: 4, guaranteed: false })
    expect(CACHE_FAMILY_POLICIES.gemini).toMatchObject({ ttlSeconds: 240, leadSeconds: 45, pingCap: 2, guaranteed: false })
    expect(CACHE_FAMILY_POLICIES.xai).toMatchObject({ ttlSeconds: 240, leadSeconds: 45, pingCap: 2, guaranteed: false })
    expect(resolveCachePolicy(config, 'deepseek-official')).toBeUndefined()
  })

  it('applies route mapping, family overrides, ttl override, capability, and session override', () => {
    const configured = resolveCacheKeepWarmConfig({
      route_families: { 'acme-proxy': 'anthropic' },
      family_policies: { anthropic: { ttl_seconds: 400, long_ttl_seconds: 4200, lead_seconds: 30, ping_cap: 3, guaranteed: false } },
      ttl_override_seconds: 600,
    })
    expect(resolveCachePolicy(configured, 'acme-proxy', undefined)?.ttlSeconds).toBe(600)
    expect(resolveCachePolicy(configured, 'acme-proxy', { retention: ['none', 'short'], longRetention: false }, {
      updatedAt: 1, strategy: 'ttl1h', window_minutes: 999, enabled: true,
    })).toMatchObject({
      strategy: 'ttl1h',
      windowMinutes: 120,
      enabled: true,
      longSupported: false,
      leadSeconds: 30,
      pingCap: 3,
    })
    const noOverride = resolveCacheKeepWarmConfig({})
    expect(resolveCachePolicy(noOverride, 'anthropic-direct', { retention: ['none', 'short', 'long'], longRetention: true }, {
      updatedAt: 1, strategy: 'ttl1h',
    })?.ttlSeconds).toBe(3600)
  })

  it('rejects invalid configuration ranges and keys', () => {
    expect(() => resolveCacheKeepWarmConfig({ window_minutes: 0 })).toThrow(/window_minutes/)
    expect(() => resolveCacheKeepWarmConfig({ tick_seconds: 0 })).toThrow(/tick_seconds/)
    expect(() => resolveCacheKeepWarmConfig({ ttl_override_seconds: 10 })).toThrow(/ttl_override_seconds/)
    expect(() => resolveCacheKeepWarmConfig({ family_policies: { unknown: { ttl_seconds: 300 } } })).toThrow(/family_policies/)
    expect(() => resolveCacheKeepWarmConfig({ route_families: { r: 'bogus' as never } })).toThrow(/route_families/)
  })
})

describe('cache keep-warm evaluate (AC-91)', () => {
  it('returns kickstart, ping, rewarm, and none across the table', () => {
    expect(evaluateKeepWarm(evalInput({ lastTouch: 0, configUpdatedAt: 10 }))).toBe('kickstart')
    expect(evaluateKeepWarm(evalInput({ lastTouch: 900_000, now: 1_140_000 }))).toBe('ping')
    expect(evaluateKeepWarm(evalInput({ lastTouch: 900_000, now: 1_260_000 }))).toBe('rewarm')
    expect(evaluateKeepWarm(evalInput({ lastTouch: 900_000, now: 1_000_001 }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ policy: undefined }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ policy: basePolicy({ enabled: false }) }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ pinging: true }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ realTurnRunning: true }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ lastTouch: 0, configUpdatedAt: 10, failures: 2, lastFailureAt: 1_000_000 - 10_000 }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ lastTouch: 900_000, configUpdatedAt: 800_000, pings: 4 }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ lastTouch: 100_000, configUpdatedAt: 50_000, now: 2_000_000 }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ policy: basePolicy({ strategy: 'ttl1h', longSupported: false }) }))).toBe('none')
    expect(evaluateKeepWarm(evalInput({ policy: basePolicy({ strategy: 'ttl1h' }), ttl1hArmed: false }))).toBe('kickstart')
    expect(evaluateKeepWarm(evalInput({ policy: basePolicy({ strategy: 'ttl1h' }), ttl1hArmed: true }))).toBe('none')
  })
})

async function setup(
  script: ConstructorParameters<typeof MockAdapter>[0],
  config: Config = {},
  options: { provider?: string; commands?: boolean } = {},
): Promise<{
  ctx: Context
  adapter: CapabilityAdapter
  agent: Awaited<ReturnType<Context['agentLoop']['create']>>
  serviceFiber: Awaited<ReturnType<Context['plugin']>>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TokenMeter)
  if (options.commands) await ctx.plugin(CommandRuntime)
  const adapter = new CapabilityAdapter(script)
  ctx.llm.registerAdapter(['anthropic-direct', 'openai', 'mock'], adapter)
  await ctx.plugin(AgentLoop, {})
  const serviceFiber = await ctx.plugin(CacheKeepWarmService, { tick_seconds: 3600, ...config })
  const agent = await ctx.agentLoop.create(
    brandString<SessionId>(`keepwarm-${Math.random().toString(36).slice(2)}`),
    { provider: options.provider ?? 'anthropic-direct', model: 'test-model' },
  )
  return { ctx, adapter, agent, serviceFiber }
}

async function warmSession(_ctx: Context, agent: Awaited<ReturnType<Context['agentLoop']['create']>>): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

describe('cache keep-warm service lifecycle (AC-92, AC-93)', () => {
  it('sends a purpose cache-warm ping with the reconstructed prefix and fixed user turn, without logging', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('hello'), textResponse('OK')], { enabled: true })
    await warmSession(ctx, agent)
    const eventsBefore = agent.session.snapshotEvents().length
    agent.session.append('cache-warm/override', { enabled: true })
    await ctx.cacheKeepWarm.tick()
    expect(adapter.requests).toHaveLength(2)
    const ping = adapter.requests[1]!
    expect(ping.purpose).toBe('cache-warm')
    expect(String(ping.sessionId)).toBe(String(agent.session.id))
    expect(ping.messages.at(-1)?.content).toEqual([{ type: 'text', text: '[cache-warm] Reply with OK.' }])
    expect(ping.messages.slice(0, -1)).toEqual(agent.session.deriveMessages())
    expect(agent.session.snapshotEvents().length).toBe(eventsBefore + 1)
    expect(agent.session.snapshotEvents().some(event => event.type === 'cache-warm/override')).toBe(true)
    const status = ctx.cacheKeepWarm.statusFor(agent.session)
    expect(status.pings).toBe(1)
    expect(status.failures).toBe(0)
    expect(status.tokens.inputTokens).toBe(10)
    expect(ctx.cacheKeepWarm.stateOf(agent.session).enabled).toBe(true)
  })

  it('increments failures, backs off after the threshold, and recovers on a later success', async () => {
    const failureChunks = [
      { type: 'finish' as const, reason: { kind: 'error' as const, failure: { message: 'boom', code: 'SERVER' } } },
    ]
    const { ctx, adapter, agent } = await setup([textResponse('hello'), failureChunks, failureChunks, textResponse('OK')], {
      enabled: true,
    })
    await warmSession(ctx, agent)
    agent.session.append('cache-warm/override', { enabled: true })
    await ctx.cacheKeepWarm.tick()
    expect(ctx.cacheKeepWarm.statusFor(agent.session).failures).toBe(1)
    await ctx.cacheKeepWarm.tick()
    expect(ctx.cacheKeepWarm.statusFor(agent.session).failures).toBe(2)
    await ctx.cacheKeepWarm.tick()
    expect(ctx.cacheKeepWarm.statusFor(agent.session).failures).toBe(2)
    expect(adapter.requests).toHaveLength(3)
    // After the backoff window (default 120 s), another failed/retry attempt is possible.
    const originalNow = Date.now
    Date.now = () => originalNow() + 400_000
    try {
      await ctx.cacheKeepWarm.tick()
    } finally {
      Date.now = originalNow
    }
    expect(ctx.cacheKeepWarm.statusFor(agent.session).pings).toBe(1)
    expect(ctx.cacheKeepWarm.statusFor(agent.session).failures).toBe(0)
  })

  it('ttl1h kickstart sends long retention and arms the flag only when capability allows it', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('hello'), textResponse('OK')], {
      enabled: true,
      strategy: 'ttl1h',
    })
    await warmSession(ctx, agent)
    await ctx.cacheKeepWarm.tick()
    expect(adapter.requests).toHaveLength(2)
    expect(adapter.requests[1]?.cacheRetention).toBe('long')
    expect(ctx.cacheKeepWarm.statusFor(agent.session).ttl1hArmed).toBe(true)
    await ctx.cacheKeepWarm.tick()
    expect(adapter.requests).toHaveLength(2)
  })

  it('suppresses pings while a real request is in flight and while the agent is running', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('hello'), 'hang'])
    await warmSession(ctx, agent)
    const controller = new AbortController()
    const iterator = ctx.llm.stream({
      provider: 'anthropic-direct',
      model: 'test-model',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'real' }] }],
      sessionId: agent.session.id,
      signal: controller.signal,
    })[Symbol.asyncIterator]()
    await iterator.next()
    agent.session.append('cache-warm/override', { enabled: true })
    await ctx.cacheKeepWarm.tick()
    expect(adapter.requests).toHaveLength(2)
    controller.abort()
    await iterator.next().catch(() => undefined)
    expect(ctx.cacheKeepWarm.statusFor(agent.session).pinging).toBe(false)
  })

  it('persists per-session overrides through the command, clamps window, and resets kickstart', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('hello'), textResponse('OK'), textResponse('OK2')], {
      enabled: true, command_enabled: true,
    }, { commands: true })
    await warmSession(ctx, agent)
    const execution = await ctx.commands.execute(agent, '/cache-keepwarm window 999', [], new AbortController().signal)
    expect(execution?.result.kind).toBe('success')
    const state = ctx.cacheKeepWarm.stateOf(agent.session)
    expect(state.window_minutes).toBe(120)
    await ctx.cacheKeepWarm.tick()
    expect(adapter.requests).toHaveLength(2)
    const reset = await ctx.commands.execute(agent, '/cache-keepwarm reset', [], new AbortController().signal)
    expect(reset?.result.kind).toBe('success')
    expect(ctx.cacheKeepWarm.stateOf(agent.session).window_minutes).toBeUndefined()
    await ctx.cacheKeepWarm.tick()
    expect(adapter.requests).toHaveLength(3)
    expect(ctx.cacheKeepWarm.statusFor(agent.session).pings).toBe(2)
  })

  it('sets a per-session enabled override through its Remote method', async () => {
    const { ctx, agent } = await setup([])
    expect(ctx.cacheKeepWarm.setSessionEnabled(agent.session.id, true)).toEqual({ enabled: true })
    expect(ctx.cacheKeepWarm.stateOf(agent.session).enabled).toBe(true)
    expect(ctx.cacheKeepWarm.setSessionEnabled(agent.session.id, false)).toEqual({ enabled: false })
    expect(ctx.cacheKeepWarm.stateOf(agent.session).enabled).toBe(false)
    expect(() => ctx.cacheKeepWarm.setSessionEnabled(brandString<SessionId>('missing-session'), true))
      .toThrow(expect.objectContaining({ code: 'session_unavailable' }))
  })

  it('cancels the runner timer and aborts an in-flight ping on unload', async () => {
    const { ctx, agent, serviceFiber } = await setup([textResponse('hello'), 'hang'], { enabled: true })
    await warmSession(ctx, agent)
    const service = ctx.cacheKeepWarm
    agent.session.append('cache-warm/override', { enabled: true })
    const tick = service.tick()
    await Promise.resolve()
    await serviceFiber.dispose()
    await tick
    expect(service.statusFor(agent.session).pinging).toBe(false)
  })

  it('reads override state without appending events and starts disabled by default', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('hello')])
    const before = agent.session.seq
    const first = ctx.cacheKeepWarm.stateOf(agent.session)
    const second = ctx.cacheKeepWarm.stateOf(agent.session)
    expect(first).toEqual(second)
    expect(agent.session.seq).toBe(before)
    await ctx.cacheKeepWarm.tick()
    expect(adapter.requests).toHaveLength(0)
  })
})

describe('cache keep-warm live settings', () => {
  it('reads volatile policy changes live and rejects an invalid family key on update', async () => {
    const { ctx, serviceFiber } = await setup([], { enabled: false, strategy: 'ping' })
    const config = serviceFiber.effectiveConfig as import('../src/config.ts').Config
    updateVolatile(config.enabled, createVolatile(true))
    updateVolatile(config.strategy, createVolatile('ttl1h'))
    updateVolatile(config.window_minutes, createVolatile(12))
    serviceFiber.ctx.emit('loader/volatile-update', [['enabled'], ['strategy'], ['window_minutes']])
    expect(ctx.cacheKeepWarm.config).toMatchObject({ enabled: true, strategy: 'ttl1h', window_minutes: 12 })
    expect(() => serviceFiber.resolveConfig({
      tick_seconds: 3600,
      family_policies: { unknown: { ttl_seconds: 300 } },
    })).toThrow(/family_policies/)
  })
})
