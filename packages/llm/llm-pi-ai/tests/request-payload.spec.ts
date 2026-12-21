/** Request payload contributors receive resolved routing metadata and replace one wire body. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '../src/index.ts'
import type { PiAiRequestPayloadContext } from '../src/index.ts'
import { resolveProfiles } from '../src/config.ts'
import { memoryAuth } from './auth-double.ts'
import { assemble } from './assemble.ts'
import { anthropicTextEvents, closeMockServers, mockServer } from './mock-server.ts'

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

it('replaces the protocol body with the resolved reasoning and routing metadata', async () => {
  vi.stubEnv('PI_PAYLOAD_KEY', 'fixture-key')
  const server = await mockServer([{ events: anthropicTextEvents }, { events: anthropicTextEvents }])
  const seen: PiAiRequestPayloadContext[] = []
  const adapter = new PiAiAdapter({
    profiles: () => resolveProfiles({
      'payload-gateway': {
        apiKeyEnv: 'PI_PAYLOAD_KEY',
        api: 'anthropic-messages',
        baseURL: server.url,
        models: [{ id: 'm', reasoningEfforts: { off: null, high: 'high' } }],
      },
    }),
    resolveApiKey: () => Promise.resolve('fixture-key'),
    auth: memoryAuth(),
    preparePayload: (request, payload) => {
      seen.push(request)
      return { ...payload, fixtureReasoning: request.reasoning ?? 'none' }
    },
  })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['payload-gateway'], adapter)

  await assemble(ctx, {
    provider: 'payload-gateway',
    model: 'm',
    reasoningEffort: brandString<ReasoningEffortId>('high'),
    messages: [],
  })
  await assemble(ctx, { provider: 'payload-gateway', model: 'm', messages: [] })

  expect(seen).toEqual([
    { provider: 'payload-gateway', model: 'm', baseURL: server.url, api: 'anthropic-messages', reasoning: 'high' },
    { provider: 'payload-gateway', model: 'm', baseURL: server.url, api: 'anthropic-messages', reasoning: 'off' },
  ])
  expect(server.requests[0]).toMatchObject({ fixtureReasoning: 'high' })
  expect(server.requests[1]).toMatchObject({ fixtureReasoning: 'off' })
})
