// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ContextBudgetView } from '@deepseek-ai/dsh-token-meter/client'
import {
  contextBudgetAddress,
  contextBudgetResourceProvider,
  type ContextBudgetRemote,
} from '../src/client/context-budget.ts'

const SID = 'session-1' as SessionId

function remoteWith(views: readonly ContextBudgetView[]): {
  remote: ContextBudgetRemote
  watch: ReturnType<typeof vi.fn>
} {
  const watch = vi.fn(() => (async function* () {
    for (const view of views) yield view
  })())
  const remote = {
    $stream: vi.fn((options: { open: (signal: AbortSignal) => AsyncIterable<ContextBudgetView> }) => ({
      async *[Symbol.asyncIterator]() {
        for await (const value of options.open(new AbortController().signal)) {
          yield { value, accept: vi.fn() }
        }
      },
      dispose: async () => {},
    })),
    contextBudget: { watch },
  } as never
  return { remote, watch }
}

describe('contextBudgetResourceProvider', () => {
  it('maps one Session address to the live Host stream and yields its budget views', async () => {
    const view = { budgetTokens: 128_000, automatic: true }
    const { remote, watch } = remoteWith([view])
    const provider = contextBudgetResourceProvider(remote)
    const frames: unknown[] = []
    for await (const frame of provider.open(contextBudgetAddress(SID), { signal: new AbortController().signal })) {
      frames.push(frame)
    }
    expect(watch).toHaveBeenCalledWith(SID, expect.any(AbortSignal))
    expect(frames).toEqual([{ ok: true, value: view }])
  })

  it('reports an invalid address without opening a Host stream', async () => {
    const { remote, watch } = remoteWith([])
    const provider = contextBudgetResourceProvider(remote)
    const frames: unknown[] = []
    for await (const frame of provider.open('dsh-resource://context-budget/session/', { signal: new AbortController().signal })) {
      frames.push(frame)
    }
    expect(watch).not.toHaveBeenCalled()
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ ok: false, error: { code: 'context-budget/invalid-address' } })
  })

  it('consumes a reopened stream generation', async () => {
    let generation = 0
    const watch = vi.fn(() => (async function* () {
      generation += 1
      yield generation === 1
        ? { budgetTokens: 128_000, automatic: true }
        : { budgetTokens: 96_000, automatic: false }
    })())
    const dispose = vi.fn(async () => {})
    const remote = {
      $stream: vi.fn((options: { open: (signal: AbortSignal) => AsyncIterable<ContextBudgetView> }) => ({
        async *[Symbol.asyncIterator]() {
          for (let opens = 0; opens < 2; opens++) {
            for await (const value of options.open(new AbortController().signal)) {
              yield { value, accept: vi.fn() }
            }
          }
        },
        dispose,
      })),
      contextBudget: { watch },
    } as never
    const provider = contextBudgetResourceProvider(remote)
    const frames = []
    for await (const frame of provider.open(contextBudgetAddress(SID), { signal: new AbortController().signal })) {
      frames.push(frame)
    }
    expect(watch).toHaveBeenCalledTimes(2)
    expect(frames).toEqual([
      { ok: true, value: { budgetTokens: 128_000, automatic: true } },
      { ok: true, value: { budgetTokens: 96_000, automatic: false } },
    ])
    expect(dispose).toHaveBeenCalled()
  })

  it('disposes the supervised stream when the caller aborts', async () => {
    const gate = Promise.withResolvers<boolean>()
    const dispose = vi.fn(async () => { gate.resolve(true) })
    const remote = {
      $stream: vi.fn(() => ({
        async *[Symbol.asyncIterator]() {
          yield {
            value: { budgetTokens: 128_000, automatic: true },
            accept: vi.fn(),
          }
          await gate.promise
        },
        dispose,
      })),
      contextBudget: { watch: vi.fn() },
    } as never
    const controller = new AbortController()
    const iterator = contextBudgetResourceProvider(remote)
      .open(contextBudgetAddress(SID), { signal: controller.signal })[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({
      value: { ok: true, value: { budgetTokens: 128_000, automatic: true } },
      done: false,
    })
    const pending = iterator.next()
    await Promise.resolve()
    controller.abort()
    await expect(pending).resolves.toEqual({ value: undefined, done: true })
    expect(dispose).toHaveBeenCalled()
  })
})
