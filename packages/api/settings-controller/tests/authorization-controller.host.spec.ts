/** Authorization Remote namespace: registry views, interactive prompts, cancellation, sign-out, and stream updates. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import type { AuthorizationFlow, AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import { remoteErrorOf, remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { AuthorizationController } from '../src/authorization.ts'
import type { AuthorizationStatusView } from '../src/types.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'

const KEY = credentialKey('llm-pi-ai', 'openai-codex')
const KEY_TEXT = String(KEY)

/** Mount the controller over the real authorization seam and an in-memory record store. */
async function boot(provider: typeof MemoryCredentials = MemoryCredentials) {
  const ctx = new Context()
  await ctx.plugin(provider)
  await ctx.plugin(AuthorizationService)
  await ctx.plugin(AuthorizationController)
  return { ctx, controller: ctx.authorizationController }
}

/** A flow whose body runs before it commits a grant. */
function flow(
  _ctx: Context,
  body: (session: AuthorizationSession) => Promise<void> = () => Promise.resolve(),
  overrides: Partial<AuthorizationFlow> = {},
): AuthorizationFlow {
  return {
    key: KEY,
    label: 'OpenAI Codex',
    methods: [{ id: 'oauth', label: 'OpenAI (ChatGPT Plus/Pro)' }, { id: 'api-key', label: 'OpenAI API key' }],
    async run(session) {
      await body(session)
      await session.commit({ kind: 'grant', payload: { token: 'granted' } })
    },
    ...overrides,
  }
}

async function waitFor<T>(read: () => Promise<T>, accept: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 2000
  for (;;) {
    const value = await read()
    if (accept(value)) return value
    if (Date.now() >= deadline) throw new Error('authorization test condition was not reached')
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
}

describe('authorization Remote namespace', () => {
  it('publishes its namespace and method set from its own service key', async () => {
    const { controller } = await boot()
    expect(controller.typertRemote.serviceKey).toBe('authorizationController')
    expect(controller.typertRemote.namespace).toBe('authorization')
    expect(remoteMethods(controller).map(method => method.method)).toEqual([
      'status', 'watch', 'begin', 'respond', 'cancel', 'signOut',
    ])
  })

  it('reports an absent authorization or credential service with an actionable configuration error', async () => {
    const ctx = new Context()
    await ctx.plugin(AuthorizationController)
    const missingAuthorization = await ctx.authorizationController.status().catch((error: unknown) => error)
    expect(remoteErrorOf(missingAuthorization)).toMatchObject({
      code: 'gateway/internal',
      message: 'authorization service is absent: mount @deepseek-ai/dsh-authorization in the profile composition',
    })
    const noCredentials = new Context()
    noCredentials.provide('authorization', { list: () => [], describe: () => undefined } as never)
    await noCredentials.plugin(AuthorizationController)
    const missingCredentials = await noCredentials.authorizationController.status().catch((error: unknown) => error)
    expect(remoteErrorOf(missingCredentials)).toMatchObject({
      code: 'gateway/internal',
      message: expect.stringContaining('credentials service is absent') as string,
    })
  })

  it('lists flows with redacted record state and prunes attempts whose flow left', async () => {
    const { ctx, controller } = await boot()
    const dispose = ctx.authorization.registerFlow(flow(ctx))
    expect(await controller.status()).toEqual({
      flows: [{
        key: KEY_TEXT,
        label: 'OpenAI Codex',
        methods: [
          { id: 'oauth', label: 'OpenAI (ChatGPT Plus/Pro)' },
          { id: 'api-key', label: 'OpenAI API key' },
        ],
        configured: false,
        writable: true,
      }],
    })

    await ctx.credentials.modifyRecord(KEY, () => Promise.resolve({
      kind: 'grant', payload: { access: 'secret-access', refresh: 'secret-refresh' },
    }))
    const configured = await controller.status()
    expect(configured.flows[0]).toMatchObject({ configured: true, writable: true, kind: 'grant' })
    expect(JSON.stringify(configured)).not.toContain('secret-access')
    expect(JSON.stringify(configured)).not.toContain('secret-refresh')

    await controller.begin(KEY, 'oauth')
    dispose()
    expect(await controller.status()).toEqual({ flows: [] })
  })

  it('relays notices and prompts, enforces select answers, and commits on the final answer', async () => {
    const { ctx, controller } = await boot()
    ctx.authorization.registerFlow(flow(ctx, () => Promise.resolve(), {
      async run(session) {
        session.notify({ message: 'Select a sign-in method.' })
        const method = await session.prompt({
          kind: 'select',
          message: 'Choose how to sign in',
          options: [
            { id: 'browser', label: 'Browser', description: 'Open a browser window' },
            { id: 'device', label: 'Device code' },
          ],
        })
        session.notify({ message: 'Enter this code on the verification page.', url: 'https://verify.example', code: 'ABCD-1234' })
        const code = await session.prompt({ kind: 'secret', message: 'Paste the code', placeholder: 'code' })
        const note = await session.prompt({ kind: 'text', message: 'Optional note' })
        await session.commit({ kind: 'grant', payload: { method, code, note } })
      },
    }))

    const started = await controller.begin(KEY, 'oauth')
    expect(started.flows[0]?.attempt).toMatchObject({
      method: 'oauth',
      phase: 'running',
      notice: { message: 'Select a sign-in method.' },
      prompt: {
        kind: 'select',
        message: 'Choose how to sign in',
        options: [
          { id: 'browser', label: 'Browser', description: 'Open a browser window' },
          { id: 'device', label: 'Device code' },
        ],
      },
    })
    const selectId = started.flows[0]!.attempt!.prompt!.id

    const wrong = await controller.respond(KEY, selectId, 'not-an-option').catch((error: unknown) => error)
    expect(remoteErrorOf(wrong)).toMatchObject({ code: 'authorization/invalid-answer', details: { key: KEY_TEXT } })

    await controller.respond(KEY, selectId, 'device')
    const afterSelect = await waitFor(() => controller.status(), status =>
      status.flows[0]?.attempt?.notice?.code === 'ABCD-1234')
    expect(afterSelect.flows[0]?.attempt).toMatchObject({
      notice: {
        message: 'Enter this code on the verification page.',
        url: 'https://verify.example',
        code: 'ABCD-1234',
      },
      prompt: { kind: 'secret', message: 'Paste the code', placeholder: 'code' },
    })
    const secretId = afterSelect.flows[0]!.attempt!.prompt!.id
    await controller.respond(KEY, secretId, 'typed-code')
    const afterSecret = await waitFor(() => controller.status(), status =>
      status.flows[0]?.attempt?.prompt?.kind === 'text')
    expect(afterSecret.flows[0]?.attempt?.prompt).toMatchObject({ kind: 'text', message: 'Optional note' })
    const textId = afterSecret.flows[0]!.attempt!.prompt!.id
    await controller.respond(KEY, textId, 'note')

    const failed = await controller.respond(KEY, textId, 'again').catch((error: unknown) => error)
    expect(remoteErrorOf(failed)).toMatchObject({ code: 'authorization/no-prompt' })

    const settled = await waitFor(() => controller.status(), status =>
      status.flows[0]?.configured === true && status.flows[0]?.attempt?.phase === 'succeeded')
    expect(settled.flows[0]).toMatchObject({
      configured: true,
      kind: 'grant',
      attempt: { phase: 'succeeded', method: 'oauth' },
    })
    expect(await ctx.credentials.readRecord(KEY)).toEqual({
      kind: 'grant', payload: { method: 'device', code: 'typed-code', note: 'note' },
    })
    expect(JSON.stringify(settled)).not.toContain('typed-code')
    const signedOut = await controller.signOut(KEY)
    expect(signedOut.flows[0]).toMatchObject({ configured: false })
    expect(signedOut.flows[0]?.attempt).toBeUndefined()
  })

  it('reports unknown flows and methods, malformed keys, and already running attempts', async () => {
    const { ctx, controller } = await boot()
    expect(remoteErrorOf(await controller.begin(KEY, 'oauth').catch((error: unknown) => error))).toMatchObject({
      code: 'authorization/unknown-flow', details: { key: KEY_TEXT },
    })
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      await session.prompt({ kind: 'text', message: 'Paste' })
    }))
    expect(remoteErrorOf(await controller.begin(KEY, 'missing').catch((error: unknown) => error))).toMatchObject({
      code: 'authorization/unknown-method', details: { key: KEY_TEXT, method: 'missing' },
    })
    expect(remoteErrorOf(await controller.begin('Not A Key', 'oauth').catch((error: unknown) => error))).toMatchObject({
      code: 'gateway/bad-request',
    })
    await controller.begin(KEY, 'oauth')
    const busy = await controller.begin(KEY, 'oauth').catch((error: unknown) => error)
    expect(remoteErrorOf(busy)).toMatchObject({ code: 'authorization/already-in-flight', details: { key: KEY_TEXT } })
    const status = await controller.cancel(KEY)
    expect(status.flows[0]?.attempt?.phase).toBe('cancelled')
    await controller.cancel(KEY)
    expect(remoteErrorOf(await controller.cancel('llm-pi-ai/missing').catch((error: unknown) => error))).toMatchObject({
      code: 'authorization/unknown-flow',
    })
  })

  it('cancels an attempt waiting on an unsignalled prompt as cancelled, not failed', async () => {
    const { ctx, controller } = await boot()
    const release = Promise.withResolvers<undefined>()
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      await session.prompt({
        kind: 'select',
        message: 'Choose',
        options: [{ id: 'one', label: 'One' }],
      })
      await release.promise
    }))
    const started = await controller.begin(KEY, 'oauth')
    expect(started.flows[0]?.attempt?.prompt?.message).toBe('Choose')
    const cancelled = await controller.cancel(KEY)
    expect(cancelled.flows[0]?.attempt).toMatchObject({ phase: 'cancelled' })
    expect(cancelled.flows[0]?.attempt?.prompt).toBeUndefined()
    release.resolve(undefined)
    await new Promise<void>(resolve => setTimeout(resolve, 10))
    const settled = await controller.status()
    expect(settled.flows[0]?.attempt?.phase).toBe('cancelled')
  })

  it('clears a withdrawn prompt without ending a running attempt', async () => {
    const { ctx, controller } = await boot()
    const gate = Promise.withResolvers<undefined>()
    const abort = new AbortController()
    ctx.authorization.registerFlow(flow(ctx, () => Promise.resolve(), {
      async run(session) {
        const answer = await session.prompt({
          kind: 'text',
          message: 'Paste the callback URL',
          signal: abort.signal,
        }).catch(() => 'withdrawn')
        await gate.promise
        await session.commit({ kind: 'grant', payload: { answer } })
      },
    }))
    const started = await controller.begin(KEY, 'oauth')
    expect(started.flows[0]?.attempt?.prompt?.message).toBe('Paste the callback URL')
    abort.abort()
    const cleared = await waitFor(() => controller.status(), status => status.flows[0]?.attempt?.prompt === undefined)
    expect(cleared.flows[0]?.attempt).toMatchObject({ phase: 'running' })
    expect(cleared.flows[0]?.configured).toBe(false)
    gate.resolve(undefined)
    const settled = await waitFor(() => controller.status(), status => status.flows[0]?.configured === true)
    expect(settled.flows[0]?.attempt?.phase).toBe('succeeded')
    expect(await ctx.credentials.readRecord(KEY)).toEqual({
      kind: 'grant', payload: { answer: 'withdrawn' },
    })
  })

  it('records flow failures without rejecting the request and clears any pending prompt', async () => {
    const { ctx, controller } = await boot()
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      await session.prompt({ kind: 'text', message: 'Paste' })
      throw new Error('provider refused the login')
    }))
    const started = await controller.begin(KEY, 'oauth')
    const promptId = started.flows[0]!.attempt!.prompt!.id
    await controller.respond(KEY, promptId, 'value')
    const failed = await waitFor(() => controller.status(), status => status.flows[0]?.attempt?.phase === 'failed')
    expect(failed.flows[0]?.attempt).toMatchObject({
      phase: 'failed',
      error: 'provider refused the login',
    })
    expect(failed.flows[0]?.attempt?.prompt).toBeUndefined()
    const retry = await controller.begin(KEY, 'oauth')
    expect(retry.flows[0]?.attempt?.phase).toBe('running')
    await controller.cancel(KEY)
  })

  it('signs out by deleting the record and cancels an attempt still running', async () => {
    const { ctx, controller } = await boot()
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      await session.prompt({ kind: 'text', message: 'Paste' })
    }))
    await controller.begin(KEY, 'oauth')
    const signedOut = await controller.signOut(KEY)
    expect(signedOut.flows[0]).toMatchObject({ configured: false })
    expect(signedOut.flows[0]?.attempt).toBeUndefined()
    expect(await ctx.credentials.readRecord(KEY)).toBeUndefined()
    expect(remoteErrorOf(await controller.signOut(credentialKey('llm-pi-ai', 'missing')).catch((error: unknown) => error))).toMatchObject({
      code: 'authorization/unknown-flow',
    })
  })

  it('maps a refused record deletion to authorization/rejected', async () => {
    class RejectingCredentials extends MemoryCredentials {
      override deleteRecord(): Promise<void> {
        return Promise.reject(new Error('storage read-only'))
      }
    }
    const { ctx, controller } = await boot(RejectingCredentials)
    ctx.authorization.registerFlow(flow(ctx))
    const failure = await controller.signOut(KEY).catch((error: unknown) => error)
    expect(remoteErrorOf(failure)).toMatchObject({
      code: 'authorization/rejected',
      message: 'storage read-only',
      details: { key: KEY_TEXT },
    })
  })

  it('truncates and stringifies a flow failure without retaining its payload', async () => {
    const { ctx, controller } = await boot()
    ctx.authorization.registerFlow(flow(ctx, async () => { throw 'x'.repeat(2000) }))
    await controller.begin(KEY, 'oauth')
    const failed = await waitFor(() => controller.status(), status => status.flows[0]?.attempt?.phase === 'failed')
    expect(failed.flows[0]?.attempt?.error).toBe(`${'x'.repeat(1000)}…`)
  })

  it('withdraws a pre-aborted prompt and cancels a running attempt when disposed', async () => {
    const { ctx, controller } = await boot()
    const aborted = new AbortController()
    aborted.abort()
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      await session.prompt({ kind: 'text', message: 'Already withdrawn', signal: aborted.signal }).catch(() => 'withdrawn')
      await session.prompt({ kind: 'text', message: 'Still running' })
    }))
    await controller.begin(KEY, 'oauth')
    const running = await waitFor(() => controller.status(), status =>
      status.flows[0]?.attempt?.prompt?.message === 'Still running')
    expect(running.flows[0]?.attempt?.prompt?.message).toBe('Still running')
    await ctx.fiber.dispose()
  })

  it('ignores notices and prompts a flow sends after the attempt settled', async () => {
    const { ctx, controller } = await boot()
    let captured: AuthorizationSession | undefined
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      captured = session
      await session.prompt({ kind: 'text', message: 'Paste' })
    }))
    await controller.begin(KEY, 'oauth')
    await controller.cancel(KEY)
    captured?.notify({ message: 'late notice' })
    const session = captured
    if (session === undefined) throw new Error('flow did not start')
    await expect(session.prompt({ kind: 'text', message: 'late prompt' }))
      .rejects.toThrow('Authorization attempt is no longer running.')
    const status = await controller.status()
    expect(status.flows[0]?.attempt).toMatchObject({ phase: 'cancelled' })
    expect(status.flows[0]?.attempt?.notice).toBeUndefined()
  })

  it('cancels an attempt started directly on the seam and waits before the next change', async () => {
    const { ctx, controller } = await boot()
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      await session.prompt({ kind: 'text', message: 'Paste' })
    }))
    const interaction = {
      notify: () => {},
      prompt: () => new Promise<string>(() => {}),
    }
    const started = ctx.authorization.begin({ key: KEY, interaction })
    await vi.waitFor(() => { expect(ctx.authorization.describe(KEY)?.inFlight).toBe(true) })
    expect(remoteErrorOf(await controller.begin(KEY, 'oauth').catch((error: unknown) => error))).toMatchObject({
      code: 'authorization/already-in-flight',
    })
    await controller.cancel(KEY)
    await expect(started).resolves.toEqual({ status: 'cancelled' })
    expect(ctx.authorization.describe(KEY)?.inFlight).toBe(false)
  })

  it('waits for an idle change and ends the watch stream when aborted while idle', async () => {
    const { ctx, controller } = await boot()
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      await session.prompt({ kind: 'text', message: 'Paste' })
    }))
    const abort = new AbortController()
    const iterator: AsyncIterator<AuthorizationStatusView> = controller.watch(abort.signal)[Symbol.asyncIterator]()
    const opening = await iterator.next()
    if (opening.done === true) throw new Error('watch ended before its opening frame')
    expect(opening.value.flows[0]?.key).toBe(KEY_TEXT)
    const waitingForAbort = iterator.next()
    await new Promise<void>(resolve => setTimeout(resolve, 5))
    abort.abort()
    await expect(waitingForAbort).resolves.toEqual({ done: true, value: undefined })
  })

  it('disposes a finished attempt without cancelling it', async () => {
    const { ctx, controller } = await boot()
    ctx.authorization.registerFlow(flow(ctx))
    await controller.begin(KEY, 'oauth')
    await waitFor(() => controller.status(), status => status.flows[0]?.attempt?.phase === 'succeeded')
    await ctx.fiber.dispose()
  })

  it('streams the opening snapshot and each change until its signal aborts', async () => {
    const { ctx, controller } = await boot()
    ctx.authorization.registerFlow(flow(ctx, async (session) => {
      await session.prompt({ kind: 'text', message: 'Paste' })
    }))
    const abort = new AbortController()
    const iterator: AsyncIterator<AuthorizationStatusView> = controller.watch(abort.signal)[Symbol.asyncIterator]()
    const nextWhere = async (accept: (value: AuthorizationStatusView) => boolean): Promise<AuthorizationStatusView> => {
      for (;;) {
        const next = await iterator.next()
        if (next.done === true) throw new Error('authorization watch ended before the expected frame')
        if (accept(next.value)) return next.value
      }
    }
    const opening = await nextWhere(() => true)
    expect(opening.flows[0]).toMatchObject({ key: KEY_TEXT, configured: false })
    expect(opening.flows[0]?.attempt).toBeUndefined()

    const pendingBegin = controller.begin(KEY, 'oauth')
    const attemptFrame = await nextWhere(frame => frame.flows[0]?.attempt?.phase === 'running')
    expect(attemptFrame.flows[0]?.attempt).toMatchObject({ phase: 'running' })
    await pendingBegin
    await controller.cancel(KEY)
    const cancelledFrame = await nextWhere(frame => frame.flows[0]?.attempt?.phase === 'cancelled')
    expect(cancelledFrame.flows[0]?.attempt?.phase).toBe('cancelled')

    await ctx.credentials.modifyRecord(KEY, (): Promise<CredentialRecord> => Promise.resolve({ kind: 'grant', payload: { ok: true } }))
    const recordFrame = await nextWhere(frame => frame.flows[0]?.configured === true)
    expect(recordFrame.flows[0]).toMatchObject({ configured: true, kind: 'grant' })
    abort.abort()
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
  })
})
