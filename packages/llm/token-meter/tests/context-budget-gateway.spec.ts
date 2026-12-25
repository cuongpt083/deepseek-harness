import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore, { canonicalHeader } from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import RemoteAccessService, {
  type RemoteAccessBinding,
  type RemoteAccessRole,
} from '@deepseek-ai/dsh-api-remote-access'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller for the budget access check. */
    'test-guest': { readonly kind: 'test-guest'; readonly guest: string }
  }
}

const SID = brandString<SessionId>('gateway-budget-session')
const GUEST: Principal = { kind: 'test-guest', guest: 'budget-reader' }
const READER: RemoteAccessRole<'session'> = {
  name: 'test:budget-reader',
  resource: 'session',
  actions: ['contextBudget/watch'],
}
const BINDING: RemoteAccessBinding = { role: READER, resource: { kind: 'session', id: SID } }

const roots: Context[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function compose(): Promise<{ ctx: Context; held: RemoteAccessBinding[] }> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(Loader)
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
    ['@deepseek-ai/dsh-api-remote-access', RemoteAccessService],
    ['@deepseek-ai/dsh-api-gateway', TypertGatewayService],
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionDataService],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-token-meter', TokenMeter],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      const module = modules.get(specifier)
      if (module === undefined) throw new Error(`unexpected Loader import: ${specifier}`)
      return module
    },
  } as never
  for (const name of modules.keys()) await ctx.loader.create({ name })
  await ctx.loader.await()
  ctx.typert.resources.register('session', { field: 'sessionId' })

  const session = await createLiveSession(ctx, { id: SID })
  session.append('request/header', {
    header: canonicalHeader({ config: { provider: 'provider', model: 'large' } }),
    reason: 'initial',
  })
  const agent: Agent = { id: SID, session, ctx } as never
  const held: RemoteAccessBinding[] = []
  ctx.provide('agents', { get: (id: SessionId) => id === SID ? agent : undefined } as never)
  ctx.provide('compaction', {
    budgetFor: (target: { readonly model: string }) => ({
      budgetTokens: target.model === 'large' ? 128_000 : 64_000,
      automatic: true,
    }),
  } as never)
  ctx.remoteAccess.registerPolicy('test-guest', { bindings: () => held })
  return { ctx, held }
}

describe('contextBudget through the Loader-composed Gateway', () => {
  it('reaches contextBudget/watch and enforces Session access', async () => {
    const { ctx, held } = await compose()
    expect(ctx.get('tokenMeter')).toBeInstanceOf(TokenMeter)
    expect(ctx.get('contextBudget')).toBeDefined()

    const call = (signal: AbortSignal) => ({
      peer: new Peer(ctx, { principal: GUEST }),
      namespace: 'contextBudget',
      method: 'watch',
      args: { sessionId: SID },
      signal,
    })
    await expect(ctx.typertGateway.stream(call(new AbortController().signal)))
      .rejects.toMatchObject({ code: 'remote-access/denied' })

    held.push(BINDING)
    const abort = new AbortController()
    const stream = await ctx.typertGateway.stream(call(abort.signal))
    const iterator = stream[Symbol.asyncIterator]()
    const first = await iterator.next()
    await iterator.return?.()
    abort.abort()
    expect(first.done).toBe(false)
    expect(first.value).toEqual({ budgetTokens: 128_000, automatic: true })
  })
})
