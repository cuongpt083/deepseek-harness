// @vitest-environment jsdom
/** Provider card and settings page rendering, status states, and field actions. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFieldState, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { AnthropicOAuthCard, type AnthropicOAuthProviderCardProps } from '../src/client/AnthropicOAuthCard.tsx'
import { AnthropicOAuthPage, type AnthropicOAuthPageProps } from '../src/client/AnthropicOAuthPage.tsx'
import type { AnthropicOAuthClientState, PatcherFormView } from '../src/client/controller.ts'
import { PATCHER_FIELDS } from '../src/client/controller.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const t = (key: keyof typeof en) => en[key]

function statusState(overrides: Partial<AnthropicOAuthClientState> = {}): AnthropicOAuthClientState {
  return {
    status: {
      signedIn: false,
      state: 'signed-out',
      patcher: { enabled: true, running: false, port: 18793, targetBaseUrl: 'https://api.anthropic.com', toolPolicy: 'tool_search', maxTools: 0, ruleCount: 44 },
      models: [],
    },
    loading: false,
    error: undefined,
    action: undefined,
    ...overrides,
  }
}

function defaultFieldText(field: string): string {
  if (field === 'patcher.enabled' || field === 'patcher.addSessionId') return 'true'
  if (field === 'patcher.toolPolicy') return 'tool_search'
  if (field === 'patcher.rules' || field === 'patcher.mcpServerNames' || field === 'patcher.mcpAllow' || field === 'patcher.nativeAllow' || field === 'patcher.deny') return '[]'
  if (field === 'patcher.port') return '18793'
  return ''
}

function patcherView(
  overrides: Partial<SettingsFormShell> = {},
  fieldOverrides: Partial<Record<string, Partial<SettingsFieldState>>> = {},
): PatcherFormView {
  const shell: SettingsFormShell = {
    available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false, ...overrides,
  }
  const fields = Object.fromEntries(PATCHER_FIELDS.map(field => [field, {
    text: defaultFieldText(field),
    overridden: false,
    invalid: false,
    ...fieldOverrides[field],
  }]))
  return { shell, fields }
}

function cardProps(
  overrides: Partial<AnthropicOAuthClientState> = {},
  actions: Partial<AnthropicOAuthProviderCardProps> = {},
): AnthropicOAuthProviderCardProps {
  const store = createSnapshotStore(statusState(overrides))
  const patcher = createSnapshotStore(patcherView())
  return {
    t,
    useStatus: bindSnapshotSelector(store),
    usePatcher: bindSnapshotSelector(patcher),
    startSignIn: vi.fn(),
    submitCode: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
    refreshModels: vi.fn(),
    editField: vi.fn(),
    resetField: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
    ...actions,
  } as AnthropicOAuthProviderCardProps
}

function pageProps(
  overrides: Partial<AnthropicOAuthClientState> = {},
  patcherOverrides: Partial<SettingsFormShell> = {},
  fieldOverrides: Partial<Record<string, Partial<SettingsFieldState>>> = {},
): AnthropicOAuthPageProps {
  const store = createSnapshotStore(statusState(overrides))
  const patcher = createSnapshotStore(patcherView(patcherOverrides, fieldOverrides))
  return {
    t,
    useStatus: bindSnapshotSelector(store),
    usePatcher: bindSnapshotSelector(patcher),
    startSignIn: vi.fn(),
    submitCode: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
    refreshModels: vi.fn(),
    editField: vi.fn(),
    resetField: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
  } as AnthropicOAuthPageProps
}

describe('AnthropicOAuthCard', () => {
  it('shows signed-out state and starts sign-in', () => {
    const props = cardProps()
    render(<AnthropicOAuthCard {...props} />)
    expect(screen.getByText('Not signed in')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(props.startSignIn).toHaveBeenCalledOnce()
    expect(screen.getByText(/Patcher: stopped/)).toBeTruthy()
  })

  it('shows signed-in actions and patcher summary', () => {
    const props = cardProps({
      status: {
        signedIn: true,
        state: 'signed-in',
        expiresAt: 2_000_000_000_000,
        patcher: { enabled: true, running: true, port: 18793, targetBaseUrl: 'https://api.anthropic.com', toolPolicy: 'tool_search', maxTools: 0, ruleCount: 44 },
        models: [{ id: 'claude-sonnet-4-6', label: 'Sonnet', description: '', contextWindow: 200_000 }],
        modelSource: 'remote',
      },
    })
    render(<AnthropicOAuthCard {...props} />)
    expect(screen.getByText('Signed in')).toBeTruthy()
    expect(screen.getByText(/Patcher: running/)).toBeTruthy()
    expect(screen.getByText(/1 models/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }))
    expect(props.signOut).toHaveBeenCalledOnce()
    expect(props.refreshModels).toHaveBeenCalledOnce()
  })

  it('shows the authorization link and code prompt during sign-in and submits or cancels', () => {
    const props = cardProps({
      status: {
        signedIn: false,
        state: 'signed-out',
        signIn: {
          id: 'attempt',
          phase: 'waiting',
          url: 'https://claude.ai/oauth/authorize?code=true',
          message: 'Open the browser',
          prompt: { kind: 'text', message: 'Paste code' },
        },
        patcher: { enabled: true, running: false, port: 18793, targetBaseUrl: 'https://api.anthropic.com', toolPolicy: 'tool_search', maxTools: 0, ruleCount: 44 },
        models: [],
      },
    })
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<AnthropicOAuthCard {...props} />)
    expect(screen.getByText('Open the browser')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Anthropic sign-in' }))
    expect(open).toHaveBeenCalledWith('https://claude.ai/oauth/authorize?code=true', '_blank', 'noopener,noreferrer')
    const input = screen.getByLabelText('Paste the authorization code or callback URL')
    fireEvent.change(input, { target: { value: 'http://localhost/callback?code=abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit code' }))
    expect(props.submitCode).toHaveBeenCalledWith('http://localhost/callback?code=abc')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(props.cancelSignIn).toHaveBeenCalledOnce()
    open.mockRestore()
  })
})

describe('AnthropicOAuthPage', () => {
  it('distinguishes reported limits, fallback estimates and unknown capabilities', () => {
    const status = statusState().status!
    render(<AnthropicOAuthPage {...pageProps({
      status: {
        ...status,
        signedIn: true,
        state: 'signed-in',
        models: [
          {
            id: 'reported', label: 'Reported model', description: '', contextWindow: 1_000_000,
            contextWindowSource: 'api', maxOutputTokens: 32_000, defaultMaxOutputTokens: 8192,
            capabilities: {
              thinking: { adaptive: true, enabled: null, disabled: false, between_tools: null },
              effort: { low: true, medium: null, high: false, xhigh: true, max: null },
              imageInput: true, pdfInput: false, contextManagement: null,
            },
          },
          { id: 'fallback', label: 'Fallback model', description: '', contextWindow: 200_000, contextWindowSource: 'fallback' },
        ],
      },
    })} />)
    fireEvent.click(screen.getByText('Reported model'))
    fireEvent.click(screen.getByText('Fallback model'))
    expect(screen.getByText('1,000,000 · Reported by API')).toBeTruthy()
    expect(screen.getByText('200,000 · Fallback estimate')).toBeTruthy()
    expect(screen.getByText('8,192')).toBeTruthy()
    expect(screen.getByText('32,000')).toBeTruthy()
    expect(screen.getByText('adaptive: Supported · enabled: Unknown · disabled: Not supported · between_tools: Unknown')).toBeTruthy()
    expect(screen.getByText('low: Supported · medium: Unknown · high: Not supported · xhigh: Supported · max: Unknown')).toBeTruthy()
    expect(screen.getAllByText('Unknown').length).toBeGreaterThan(0)
  })

  it('renders OAuth controls and every patcher field', () => {
    render(<AnthropicOAuthPage {...pageProps()} />)
    expect(screen.getByRole('heading', { name: 'Anthropic OAuth', level: 2 })).toBeTruthy()
    for (const label of ['Outbound proxy', 'Enable patcher proxy', 'Patcher port', 'Target base URL', 'Claude Code version', 'Attribution template', 'Identity text', 'Add session id', 'Tool policy', 'MCP allow patterns', 'Native allow patterns', 'Deny patterns', 'Max tools', 'Rules (JSON)', 'MCP server names (JSON)']) {
      expect(screen.getByLabelText(label)).toBeTruthy()
    }
  })

  it('stages edits, resets overridden fields, toggles switches, and saves', () => {
    const props = pageProps({}, { dirty: true }, {
      proxy: { text: 'http://proxy:3128', overridden: true },
      'patcher.port': { text: '19000', overridden: true },
    })
    render(<AnthropicOAuthPage {...props} />)
    fireEvent.change(screen.getByLabelText('Outbound proxy'), { target: { value: 'http://new:3128' } })
    expect(props.editField).toHaveBeenCalledWith('proxy', 'http://new:3128')
    const resets = screen.getAllByRole('button', { name: 'Reset to default' })
    fireEvent.click(resets[0]!)
    expect(props.resetField).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('switch', { name: 'Enable patcher proxy' }))
    expect(props.editField).toHaveBeenCalledWith('patcher.enabled', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(props.save).toHaveBeenCalledOnce()
  })

  it('shows validation and save failure messages', () => {
    const props = pageProps({}, { failed: true, invalid: true }, {
      'patcher.port': { text: 'oops', invalid: true },
      'patcher.rules': { text: '[', invalid: true },
    })
    render(<AnthropicOAuthPage {...props} />)
    expect(screen.getByText(en.saveFailed)).toBeTruthy()
    expect(screen.getAllByText(en.invalidNumber).length).toBeGreaterThan(0)
    expect(screen.getAllByText(en.invalidJson).length).toBeGreaterThan(0)
  })

  it('disables editing when the namespace is read-only or unavailable', () => {
    render(<AnthropicOAuthPage {...pageProps({}, { writable: false })} />)
    expect(screen.getByLabelText('Outbound proxy')).toHaveProperty('disabled', true)
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    cleanup()
    render(<AnthropicOAuthPage {...pageProps({}, { available: false })} />)
    expect(screen.getByText(en.unavailable)).toBeTruthy()
  })
})
