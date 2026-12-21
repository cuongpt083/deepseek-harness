// @vitest-environment jsdom
/** Sign-in controls: status, method choice, notices, prompts, errors, and actions. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  AuthorizationAttemptView, AuthorizationFlowView, AuthorizationStatusView,
} from '@deepseek-ai/dsh-api-remotes/client'
import { ProviderAuthorization } from '../src/client/ProviderAuthorization.tsx'
import type { AuthorizationClientState } from '../src/client/authorization.ts'
import { en } from '../src/client/locales.ts'

const KEY = 'llm-pi-ai/openai-codex'
const t = (key: keyof typeof en) => en[key]

afterEach(cleanup)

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

function attempt(overrides: Partial<AuthorizationAttemptView> = {}): AuthorizationAttemptView {
  return { id: 'attempt', method: 'oauth', phase: 'running', ...overrides }
}

function status(flows: readonly AuthorizationFlowView[] = [flow()]): AuthorizationStatusView {
  return { flows }
}

function state(overrides: Partial<AuthorizationClientState> = {}): AuthorizationClientState {
  return {
    status: status(),
    loading: false,
    errorKey: undefined,
    action: undefined,
    actionError: undefined,
    ...overrides,
  }
}

interface ActionMocks {
  start: Mock<(key: string, method: string) => void>
  respond: Mock<(key: string, promptId: string, answer: string) => void>
  cancel: Mock<(key: string) => void>
  signOut: Mock<(key: string) => void>
}

function mount(
  initial = state(),
  overrides: Partial<ActionMocks> = {},
): { store: ReturnType<typeof createSnapshotStore<AuthorizationClientState>>; actions: ActionMocks } {
  const store = createSnapshotStore(initial)
  const actions: ActionMocks = {
    start: vi.fn<(key: string, method: string) => void>(),
    respond: vi.fn<(key: string, promptId: string, answer: string) => void>(),
    cancel: vi.fn<(key: string) => void>(),
    signOut: vi.fn<(key: string) => void>(),
    ...overrides,
  }
  render(
    <ProviderAuthorization
      flowKey={KEY}
      t={t}
      actions={actions}
      useAuthorization={bindSnapshotSelector(store)}
    />,
  )
  return { store, actions }
}

describe('ProviderAuthorization', () => {
  it('shows signed-out state and starts the sole login method', () => {
    const { actions } = mount()
    expect(screen.getByText(en.authTitle)).toBeTruthy()
    expect(screen.getByText(en.authSignedOut)).toBeTruthy()
    expect(screen.queryByLabelText(en.authMethod)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.authSignIn }))
    expect(actions.start).toHaveBeenCalledWith(KEY, 'oauth')
  })

  it('lets the user choose among offered methods before signing in', () => {
    const twoMethods = flow({
      methods: [
        { id: 'oauth', label: 'Browser login' },
        { id: 'api-key', label: 'API key' },
      ],
    })
    const { actions } = mount(state({ status: status([twoMethods]) }))
    const select = screen.getByLabelText<HTMLSelectElement>(en.authMethod)
    expect([...select.options].map(option => option.value)).toEqual(['oauth', 'api-key'])
    fireEvent.change(select, { target: { value: 'api-key' } })
    fireEvent.click(screen.getByRole('button', { name: en.authSignIn }))
    expect(actions.start).toHaveBeenCalledWith(KEY, 'api-key')
  })

  it('shows signed-in state, signs out, and disables sign-out for an unwritable record', () => {
    const signedIn = flow({ configured: true, kind: 'grant' })
    const first = mount(state({ status: status([signedIn]) }))
    expect(screen.getByText(en.authSignedIn)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.authSignOut }))
    expect(first.actions.signOut).toHaveBeenCalledWith(KEY)
    cleanup()

    mount(state({ status: status([flow({ configured: true, writable: false })]) }))
    expect(screen.getByRole('button', { name: en.authSignOut })).toHaveProperty('disabled', true)
  })

  it('renders a pending notice with a safe link and code, and waits when nothing is shown yet', () => {
    mount(state({
      status: status([flow({
        attempt: attempt({
          notice: {
            message: 'Enter this code on the verification page.',
            url: 'https://auth.example/device',
            code: 'ABCD-1234',
          },
        }),
      })]),
    }))
    const link = screen.getByRole('link', { name: en.authOpen })
    expect(link.getAttribute('href')).toBe('https://auth.example/device')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(screen.getByText('ABCD-1234').tagName).toBe('CODE')
    cleanup()

    mount(state({
      status: status([flow({
        attempt: attempt({ notice: { message: 'Waiting for browser', url: 'javascript:alert(1)' } }),
      })]),
    }))
    expect(screen.queryByRole('link')).toBeNull()
    cleanup()

    mount(state({
      status: status([flow({
        attempt: attempt({ notice: { message: 'Waiting for browser', url: 'not a url' } }),
      })]),
    }))
    expect(screen.queryByRole('link')).toBeNull()
    cleanup()

    mount(state({ status: status([flow({ attempt: attempt() })]) }))
    expect(screen.getByText(en.authWaiting)).toBeTruthy()
  })

  it('answers select, text, and secret prompts and cancels the attempt', () => {
    const selectPrompt = { id: 'p-select', kind: 'select' as const, message: 'Choose a method', options: [
      { id: 'browser', label: 'Browser login', description: 'Open a browser tab' },
      { id: 'device', label: 'Device code' },
    ] }
    const first = mount(state({
      status: status([flow({ attempt: attempt({ prompt: selectPrompt }) })]),
    }))
    const option = screen.getByRole('button', { name: 'Browser login' })
    expect(option.getAttribute('title')).toBe('Open a browser tab')
    fireEvent.click(option)
    expect(first.actions.respond).toHaveBeenCalledWith(KEY, 'p-select', 'browser')
    cleanup()

    const secretPrompt = {
      id: 'p-secret', kind: 'secret' as const, message: 'Paste the code', placeholder: 'XXXX-XXXX',
    }
    const second = mount(state({
      status: status([flow({ attempt: attempt({ prompt: secretPrompt }) })]),
    }))
    const input = screen.getByLabelText<HTMLInputElement>('Paste the code')
    expect(input.type).toBe('password')
    expect(input.placeholder).toBe('XXXX-XXXX')
    const submit = screen.getByRole('button', { name: en.authSubmit })
    expect(submit).toHaveProperty('disabled', true)
    fireEvent.change(input, { target: { value: 'ABCD-1234' } })
    fireEvent.click(submit)
    expect(second.actions.respond).toHaveBeenCalledWith(KEY, 'p-secret', 'ABCD-1234')
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(second.actions.cancel).toHaveBeenCalledWith(KEY)
    cleanup()

    const third = mount(state({
      status: status([flow({ attempt: attempt({ prompt: { id: 'p-text', kind: 'text', message: 'Note' } }) })]),
    }))
    const text = screen.getByLabelText<HTMLInputElement>('Note')
    expect(text.type).toBe('text')
    expect(text.placeholder).toBe(en.authAnswerPlaceholder)
    fireEvent.keyDown(text, { key: 'a' })
    fireEvent.keyDown(text, { key: 'Enter' })
    expect(third.actions.respond).not.toHaveBeenCalled()
    fireEvent.change(text, { target: { value: 'a note' } })
    fireEvent.keyDown(text, { key: 'Enter' })
    expect(third.actions.respond).toHaveBeenCalledWith(KEY, 'p-text', 'a note')
  })

  it('renders action and attempt failures, cancellation, and busy labels', () => {
    const failed = mount(state({
      status: status([flow({
        attempt: attempt({ phase: 'failed', error: 'provider refused the login' }),
      })]),
      actionError: { key: KEY, message: 'try again later' },
    }))
    expect(screen.getByText('provider refused the login')).toBeTruthy()
    expect(screen.getByText('try again later')).toBeTruthy()
    expect(failed.actions.start).not.toHaveBeenCalled()
    cleanup()

    mount(state({
      status: status([flow({
        attempt: attempt({
          prompt: { id: 'p', kind: 'text', message: 'Paste' },
        }),
      })]),
      actionError: { key: KEY, message: 'active action failed' },
    }))
    expect(screen.getByText('active action failed')).toBeTruthy()
    cleanup()

    mount(state({
      status: status([flow({ attempt: attempt({ phase: 'cancelled' }) })]),
      actionError: { key: 'other/key', message: 'other flow failed' },
    }))
    expect(screen.getByText(en.authCancelled)).toBeTruthy()
    expect(screen.queryByText('other flow failed')).toBeNull()
    cleanup()

    mount(state({
      status: status([flow({
        methods: [{ id: 'oauth', label: 'OAuth' }, { id: 'api-key', label: 'API key' }],
      })]),
      action: { key: KEY, name: 'begin' },
    }))
    expect(screen.getByRole('button', { name: en.authSigningIn })).toHaveProperty('disabled', true)
    expect(screen.getByLabelText(en.authMethod)).toHaveProperty('disabled', true)
    cleanup()

    mount(state({
      status: status([flow({ configured: true })]),
      action: { key: KEY, name: 'sign-out' },
    }))
    expect(screen.getByRole('button', { name: en.authSigningOut })).toHaveProperty('disabled', true)
    cleanup()

    mount(state({
      status: status([flow({
        attempt: attempt({
          prompt: { id: 'p', kind: 'text', message: 'Paste' },
          notice: { message: 'Notice' },
        }),
      })]),
      action: { key: KEY, name: 'respond' },
    }))
    expect(screen.getByRole('button', { name: en.authSubmitting })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.cancel })).toHaveProperty('disabled', true)
    cleanup()

    mount(state({
      status: status([flow({ attempt: attempt({ prompt: { id: 'p', kind: 'text', message: 'Paste' } }) })]),
      action: { key: KEY, name: 'cancel' },
    }))
    expect(screen.getByRole('button', { name: en.authCancelling })).toBeTruthy()
  })

  it('stays empty without an offered flow and reports lost connection status', () => {
    mount(state({ status: undefined }))
    expect(screen.queryByText(en.authTitle)).toBeNull()
    cleanup()

    const missing = mount(state({ status: status([]) }))
    expect(missing.store.getSnapshot().status?.flows).toEqual([])
    expect(screen.queryByText(en.authTitle)).toBeNull()
    cleanup()

    mount(state({ status: undefined, errorKey: 'connectionLost' }))
    expect(screen.getByText(en.authConnectionLost)).toBeTruthy()
    expect(screen.queryByText(en.authTitle)).toBeNull()
    cleanup()

    mount(state({ status: status([]), errorKey: 'connectionLost' }))
    expect(screen.getByText(en.authConnectionLost)).toBeTruthy()
    cleanup()

    mount(state({ status: status([flow()]), errorKey: 'connectionLost' }))
    expect(screen.getByText(en.authConnectionLost)).toBeTruthy()
    cleanup()

    mount(state({ status: status([flow({ methods: [] })]) }))
    expect(screen.getByRole('button', { name: en.authSignIn })).toHaveProperty('disabled', true)
  })
})
