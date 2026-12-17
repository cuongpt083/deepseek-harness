import { expect, it } from 'vitest'
import { resolveAdapterOptions } from '../src/config.ts'
import { modelInfo } from '../src/model-info.ts'

it('declares short-only cache retention capability for DeepSeek models', () => {
  const connection = resolveAdapterOptions({})
  expect(modelInfo(connection, 'deepseek-official', 'deepseek-flash').cacheCapabilities).toEqual({
    retention: ['none', 'short'], longRetention: false,
  })
})
