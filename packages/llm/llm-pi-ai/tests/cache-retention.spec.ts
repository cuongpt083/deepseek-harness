import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '../src/adapter.ts'
import { resolveProfiles } from '../src/config.ts'
import { memoryAuth } from './auth-double.ts'

function adapterOf(providers: Parameters<typeof resolveProfiles>[0]): PiAiAdapter {
  return new PiAiAdapter({
    profiles: () => resolveProfiles(providers),
    resolveApiKey: () => Promise.resolve('test-key'),
    auth: memoryAuth(),
  })
}

const messages = [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })]

describe('pi-ai cache retention', () => {
  it('derives long retention capability from protocol and compat and rejects unsupported requests', async () => {
    const anthropic = adapterOf({
      'anthropic-test': {
        api: 'anthropic-messages',
        baseURL: 'https://example.test',
        models: [{ id: 'claude-test' }],
      },
    })
    expect((await anthropic.resolveModel('anthropic-test', 'claude-test')).cacheCapabilities).toEqual({
      retention: ['none', 'short', 'long'], longRetention: true,
    })
    const openai = adapterOf({
      'openai-test': {
        api: 'openai-completions',
        baseURL: 'https://example.test/v1',
        models: [{ id: 'gpt-test', compat: { supportsLongCacheRetention: false } }],
      },
    })
    expect((await openai.resolveModel('openai-test', 'gpt-test')).cacheCapabilities).toEqual({
      retention: ['none', 'short'], longRetention: false,
    })
    const iterator = openai.stream({
      provider: 'openai-test',
      model: 'gpt-test',
      messages,
      cacheRetention: 'long',
    })[Symbol.asyncIterator]()
    await expect(iterator.next()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPTION' })
  })
})
