import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, createUserMessage } from '../src/index.ts'
import type { GenerateOptions, LlmCacheCapabilities, LlmResolvedModelInfo, StreamChunk } from '../src/index.ts'

class RetentionAdapter extends LlmAdapter {
  constructor(private readonly capabilities?: LlmCacheCapabilities) { super() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...this.capabilities === undefined ? {} : { cacheCapabilities: this.capabilities },
    })
  }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function harness(capabilities?: LlmCacheCapabilities): Promise<Context> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['route'], new RetentionAdapter(capabilities))
  return ctx
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

const baseRequest = {
  provider: 'route',
  model: 'model',
  messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
}

describe('LLM cache-retention capability', () => {
  it('declares only none and short by default and rejects unsupported retention', async () => {
    const ctx = await harness()
    expect((await ctx.llm.resolveModelInfo('route', 'model')).cacheCapabilities).toBeUndefined()
    const chunks = await collect(ctx.llm.stream({ ...baseRequest, cacheRetention: 'long' }))
    const finish = chunks.at(-1)
    expect(finish?.type === 'finish' && finish.reason.kind === 'error' ? finish.reason.failure.code : '').toBe('UNSUPPORTED_OPTION')
    expect((await collect(ctx.llm.stream({ ...baseRequest, cacheRetention: 'short' }))).at(-1)).toMatchObject({
      type: 'finish', reason: { kind: 'stop' },
    })
  })

  it('passes declared long retention through and validates malformed capability declarations', async () => {
    const ctx = await harness({ retention: ['none', 'short', 'long'], longRetention: true })
    expect((await ctx.llm.resolveModelInfo('route', 'model')).cacheCapabilities).toEqual({
      retention: ['none', 'short', 'long'], longRetention: true,
    })
    expect((await collect(ctx.llm.stream({ ...baseRequest, cacheRetention: 'long' }))).at(-1)).toMatchObject({
      type: 'finish', reason: { kind: 'stop' },
    })
    const bad = await harness({ retention: ['short'], longRetention: true })
    await expect(bad.llm.resolveModelInfo('route', 'model')).rejects.toMatchObject({ code: 'INVALID_MODEL_INFO' })
  })
})
