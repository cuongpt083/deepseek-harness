/** Authorization client controller: pushed status, action state, stale-result guard, and disposal. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  AuthorizationFlowView, AuthorizationStatusView, RemoteResult,
} from '@deepseek-ai/dsh-api-remotes/client'
import { AuthorizationClientController } from '../src/client/authorization.ts'

const KEY = 'llm-pi-ai/openai-codex'

afterEach(() => {
  vi.restoreAllMocks()
})

function flow(overrides: Partial<AuthorizationFlowView> = {}): AuthorizationFlowView {
  return {
    key: KEY,
    label: 'OpenAI Codex',
    methods: [{ id: 'oauth', label: 'OpenAI (ChatGPT Plus/Pro)' }],
    configured: false,
    writable: true,
    ...overrides,
  }
}

function status(flows: readonly AuthorizationFlowView[] = [flow()]): AuthorizationStatusView {
  return { flows }
}

function ok(value: AuthorizationStatusView) {
  return Promise.resolve({ ok: true as const, value })
}

/** A controllable Host stream for one test. */
function controlledWatch(initial: AuthorizationStatusView) {
  const queue: AuthorizationStatusView[] = [initial]
  let wake: (() => void) | undefined
  let failure: unknown
  let failed = false
  let ended = false
  return {
    push(value: AuthorizationStatusView): void {
      if (ended) return
      queue.push(value)
      wake?.()
      wake = undefined
    },
    fail(error: unknown): void {
      failure = error
      failed = true
      ended = true
      wake?.()
      wake = undefined
    },
    finish(): void {
      ended = true
      wake?.()
      wake = undefined
    },
    open(signal: AbortSignal): AsyncIterable<AuthorizationStatusView> {
      const stop = (): void => { ended = true; wake?.(); wake = undefined }
      signal.addEventListener('abort', stop, { once: true })
      return (async function* () {
        try {
          while (true) {
            while (queue.length > 0) yield queue.shift()!
            if (failed) throw failure
            if (ended || signal.aborted) return
            await new Promise<void>((resolve) => { wake = resolve })
          }
        } finally {
          signal.removeEventListener('abort', stop)
        }
      })()
    },
  }
}

async function bench(initial = status()) {
  const ctx = new Context()
  const watch = controlledWatch(initial)
  const remote = {
    watch: vi.fn((signal: AbortSignal) => watch.open(signal)),
    begin: vi.fn((_key: string, _method: string): Promise<RemoteResult<AuthorizationStatusView>> => ok(initial)),
    respond: vi.fn((_key: string, _promptId: string, _answer: string): Promise<RemoteResult<AuthorizationStatusView>> => ok(initial)),
    cancel: vi.fn((_key: string): Promise<RemoteResult<AuthorizationStatusView>> => ok(initial)),
    signOut: vi.fn((_key: string): Promise<RemoteResult<AuthorizationStatusView>> => ok(initial)),
  }
  new TestRemote(ctx, { authorization: remote })
  const controller = new AuthorizationClientController(ctx)
  await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toEqual(initial) })
  return { ctx, controller, watch, remote }
}

describe('AuthorizationClientController', () => {
  it('opens the status stream and follows pushed frames', async () => {
    const { controller, watch } = await bench()
    expect(controller.store.getSnapshot()).toMatchObject({ loading: false, errorKey: undefined })
    const signedIn = status([flow({ configured: true, kind: 'grant' })])
    watch.push(signedIn)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toEqual(signedIn) })
  })

  it('issues each action with its flow key and patches the result when no newer frame arrived', async () => {
    const { controller, remote } = await bench()
    const next = status([flow({ attempt: { id: 'a', method: 'oauth', phase: 'running' } })])
    remote.begin.mockImplementationOnce(() => ok(next))
    controller.actions.start(KEY, 'oauth')
    await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toEqual(next) })

    const answered = status([flow({ configured: true, kind: 'grant' })])
    remote.respond.mockImplementationOnce(() => ok(answered))
    controller.actions.respond(KEY, 'prompt-1', 'ABC')
    await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toEqual(answered) })

    remote.cancel.mockImplementationOnce(() => ok(status()))
    controller.actions.cancel(KEY)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toEqual(status()) })

    remote.signOut.mockImplementationOnce(() => ok(status()))
    controller.actions.signOut(KEY)
    await vi.waitFor(() => {
      expect(remote.respond).toHaveBeenCalledWith(KEY, 'prompt-1', 'ABC')
      expect(remote.cancel).toHaveBeenCalledWith(KEY)
      expect(remote.signOut).toHaveBeenCalledWith(KEY)
    })
  })

  it('drops an action result older than a frame received while the action was in flight', async () => {
    const { controller, remote, watch } = await bench()
    const pending = Promise.withResolvers<{ ok: true; value: AuthorizationStatusView }>()
    remote.begin.mockImplementationOnce(() => pending.promise)
    controller.actions.start(KEY, 'oauth')
    expect(controller.store.getSnapshot().action).toEqual({ key: KEY, name: 'begin' })
    const newer = status([flow({ attempt: { id: 'a', method: 'oauth', phase: 'running' } })])
    watch.push(newer)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().status).toEqual(newer) })
    pending.resolve({ ok: true, value: status() })
    await vi.waitFor(() => { expect(controller.store.getSnapshot().action).toBeUndefined() })
    expect(controller.store.getSnapshot().status).toEqual(newer)
    expect(controller.store.getSnapshot().actionError).toBeUndefined()
  })

  it('reports a Remote refusal and a thrown failure as the action error without changing status', async () => {
    const { controller, remote } = await bench()
    const initial = controller.store.getSnapshot().status
    remote.begin.mockImplementationOnce(() => Promise.resolve({
      ok: false as const,
      error: new RemoteError('authorization/unknown-flow', 'no authorization flow is registered', { key: KEY }),
    }))
    controller.actions.start(KEY, 'oauth')
    await vi.waitFor(() => {
      expect(controller.store.getSnapshot().actionError).toEqual({
        key: KEY,
        message: 'no authorization flow is registered',
      })
    })
    expect(controller.store.getSnapshot().status).toEqual(initial)

    remote.respond.mockImplementationOnce(() => { throw 'plain refusal' })
    controller.actions.respond(KEY, 'prompt', 'value')
    await vi.waitFor(() => {
      expect(controller.store.getSnapshot().actionError).toEqual({ key: KEY, message: 'plain refusal' })
    })
    expect(controller.store.getSnapshot().action).toBeUndefined()
    expect(controller.store.getSnapshot().errorKey).toBeUndefined()
  })

  it('marks the status connection lost when the stream fails', async () => {
    const { controller, watch } = await bench()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    watch.fail(new Error('stream broken'))
    await vi.waitFor(() => { expect(controller.store.getSnapshot().errorKey).toBe('connectionLost') })
    expect(controller.store.getSnapshot().loading).toBe(false)
  })

  it('marks the status connection lost when the stream ends unexpectedly', async () => {
    const { controller, watch } = await bench()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    watch.finish()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().errorKey).toBe('connectionLost') })
  })

  it('marks the status connection lost after a retryable carrier failure', async () => {
    const ctx = new Context()
    let opens = 0
    new TestRemote(ctx, {
      authorization: {
        watch: (signal: AbortSignal) => {
          opens += 1
          if (opens === 1) {
            return (async function* (): AsyncGenerator<AuthorizationStatusView> {
              throw new RemoteStreamCarrierError('carrier lost')
            })()
          }
          return (async function* (): AsyncGenerator<AuthorizationStatusView> {
            await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
          })()
        },
        begin: vi.fn(),
        respond: vi.fn(),
        cancel: vi.fn(),
        signOut: vi.fn(),
      },
    })
    const controller = new AuthorizationClientController(ctx)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().errorKey).toBe('connectionLost') })
    expect(opens).toBeGreaterThanOrEqual(2)
    await controller.dispose()
  })

  it('stops accepting actions and settles the stream when disposed', async () => {
    const { controller, remote } = await bench()
    const pending = Promise.withResolvers<{ ok: true; value: AuthorizationStatusView }>()
    remote.begin.mockImplementationOnce(() => pending.promise)
    controller.actions.start(KEY, 'oauth')
    const failing = Promise.withResolvers<{ ok: true; value: AuthorizationStatusView }>()
    remote.respond.mockImplementationOnce(() => failing.promise)
    controller.actions.respond(KEY, 'prompt', 'answer')
    const disposing = controller.dispose()
    pending.resolve({ ok: true, value: status() })
    failing.reject(new Error('late failure'))
    await disposing
    const settled = controller.store.getSnapshot()
    expect(settled.status).toEqual(status())
    controller.actions.cancel(KEY)
    expect(remote.cancel).not.toHaveBeenCalled()
    await expect(controller.dispose()).resolves.toBeUndefined()
  })
})
