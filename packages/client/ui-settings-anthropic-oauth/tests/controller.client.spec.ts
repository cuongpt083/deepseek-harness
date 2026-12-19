// @vitest-environment jsdom
/** Sign-in browser ownership and live status precedence over action responses. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { AnthropicOAuthStatusView } from '@deepseek-ai/dsh-llm-anthropic-oauth/types'
import { AnthropicOAuthClientController } from '../src/client/controller.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function statusView(overrides: Partial<AnthropicOAuthStatusView> = {}): AnthropicOAuthStatusView {
  return {
    signedIn: false,
    state: 'signed-out',
    patcher: { enabled: true, running: false, port: 18793, targetBaseUrl: 'https://api.anthropic.com', toolPolicy: 'tool_search', maxTools: 0, ruleCount: 44 },
    models: [],
    ...overrides,
  }
}

function waitingStatus(url: string): AnthropicOAuthStatusView {
  return statusView({
    signIn: {
      id: 'attempt',
      phase: 'waiting',
      url,
      message: 'Complete login in your browser.',
      prompt: { kind: 'text', message: 'Paste the authorization code' },
    },
  })
}

function configForm() {
  const snapshot = { status: 'ready' as const, value: {}, base: {}, user: {}, writable: true, revision: 0 }
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    mutate: vi.fn(async () => true),
    set: vi.fn(async () => true),
    unset: vi.fn(async () => true),
  }
}

function describeFace() {
  return {
    ensure: vi.fn(async () => {}),
    getSnapshot: () => ({ status: 'ready' as const, error: null, view: { writable: true, hasDocument: true, namespaces: [] } }),
    subscribe: () => () => {},
    acceptView: vi.fn(),
  }
}

/** One controllable status stream from the Host. */
function controlledWatch(initial: AnthropicOAuthStatusView) {
  const queue: AnthropicOAuthStatusView[] = [initial]
  let wake: (() => void) | undefined
  let ended = false
  return {
    push(value: AnthropicOAuthStatusView): void {
      if (ended) return
      queue.push(value)
      wake?.()
      wake = undefined
    },
    open(signal: AbortSignal): AsyncIterable<AnthropicOAuthStatusView> {
      const stop = (): void => { ended = true; wake?.(); wake = undefined }
      signal.addEventListener('abort', stop, { once: true })
      return (async function* () {
        try {
          while (true) {
            while (queue.length > 0) yield queue.shift()!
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

async function bench(initial: AnthropicOAuthStatusView) {
  const ctx = new Context()
  const form = configForm()
  const watch = controlledWatch(initial)
  const started = Promise.withResolvers<{ ok: true; value: AnthropicOAuthStatusView }>()
  new TestRemote(ctx, {
    anthropicOAuth: {
      watch: (signal: AbortSignal) => watch.open(signal),
      startSignIn: vi.fn(() => started.promise),
    },
  })
  const controller = new AnthropicOAuthClientController(
    ctx,
    { get: () => form },
    describeFace(),
  )
  return { controller, watch, started }
}

type Popup = Pick<Window, 'closed' | 'close' | 'opener'> & { location: Pick<Location, 'replace'> }

describe('Anthropic OAuth sign-in browser', () => {
  it('preopens a tab, navigates it when the Host reports the URL, and keeps newer status over the start response', async () => {
    const replace = vi.fn()
    const popup: Popup = { closed: false, close: vi.fn(), opener: window, location: { replace } }
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as Window)
    const { controller, watch, started } = await bench(statusView())
    await vi.waitFor(() => { expect(controller.statusStore.getSnapshot().status).toBeDefined() })
    const face = controller.inject()
    face.startSignIn()
    expect(open).toHaveBeenCalledWith('about:blank', '_blank')
    const url = 'https://claude.ai/oauth/authorize?code=true'
    watch.push(waitingStatus(url))
    await vi.waitFor(() => { expect(replace).toHaveBeenCalledWith(url) })
    started.resolve({ ok: true, value: statusView({ signIn: { id: 'attempt', phase: 'starting' } }) })
    await vi.waitFor(() => { expect(controller.statusStore.getSnapshot().action).toBeUndefined() })
    expect(controller.statusStore.getSnapshot().status?.signIn).toMatchObject({ phase: 'waiting', url })
    await controller.dispose()
  })

  it('opens the authorization URL directly when the preopened tab is unavailable', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { controller, watch } = await bench(statusView())
    await vi.waitFor(() => { expect(controller.statusStore.getSnapshot().status).toBeDefined() })
    controller.inject().startSignIn()
    expect(open).toHaveBeenCalledWith('about:blank', '_blank')
    const url = 'https://claude.ai/oauth/authorize?code=true'
    watch.push(waitingStatus(url))
    await vi.waitFor(() => { expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer') })
    await controller.dispose()
  })
})
