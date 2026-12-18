// @vitest-environment jsdom
/** The Coworker settings page: tab navigation, field rendering, and unavailable states. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { CoworkerPage, type CoworkerPageProps } from '../src/client/CoworkerPage.tsx'
import type { NamespaceFormState } from '../src/client/form-controller.ts'
import type { NamespaceKey } from '../src/client/fields.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof en) => en[key]

function state(overrides: Partial<NamespaceFormState> = {}): NamespaceFormState {
  return {
    status: 'ready',
    available: true,
    writable: true,
    revision: 1,
    busy: false,
    saving: false,
    failed: false,
    conflicted: false,
    dirty: false,
    invalid: false,
    fields: {},
    ...overrides,
  }
}

function renderPage(overrides: Partial<Record<NamespaceKey, Partial<NamespaceFormState>>> = {}) {
  const states: Record<NamespaceKey, ReturnType<typeof createSnapshotStore<NamespaceFormState>>> = {
    advisor: createSnapshotStore(state(overrides.advisor)),
    workflow: createSnapshotStore(state(overrides.workflow)),
    toolWorkflow: createSnapshotStore(state(overrides.toolWorkflow)),
    keepwarm: createSnapshotStore(state(overrides.keepwarm)),
    wasted: createSnapshotStore(state(overrides.wasted)),
    optimizer: createSnapshotStore(state(overrides.optimizer)),
  }
  const actions = {
    edit: vi.fn(),
    reset: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
    reload: vi.fn(),
  }
  const props = {
    ...actions,
    t,
    close: vi.fn(),
    useAdvisor: bindSnapshotSelector(states.advisor),
    useWorkflow: bindSnapshotSelector(states.workflow),
    useToolWorkflow: bindSnapshotSelector(states.toolWorkflow),
    useKeepwarm: bindSnapshotSelector(states.keepwarm),
    useWasted: bindSnapshotSelector(states.wasted),
    useOptimizer: bindSnapshotSelector(states.optimizer),
  } as CoworkerPageProps
  render(<CoworkerPage {...props} />)
  return { actions, states }
}

describe('CoworkerPage', () => {
  it('renders four tabs and switches between them', () => {
    renderPage()
    expect(screen.getByRole('tab', { name: 'Advisor' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'Cache keep-warm' }))
    expect(screen.getByRole('tab', { name: 'Cache keep-warm' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('heading', { name: 'Cache keep-warm' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Context' }))
    expect(screen.getByRole('heading', { name: 'Wasted context', level: 3 })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Context optimizer', level: 3 })).toBeTruthy()
  })

  it('supports arrow, home, and end keyboard navigation between tabs', () => {
    renderPage()
    const advisor = screen.getByRole('tab', { name: 'Advisor' })
    fireEvent.keyDown(advisor, { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'Workflow' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Workflow' }), { key: 'End' })
    expect(screen.getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Context' }), { key: 'Home' })
    expect(screen.getByRole('tab', { name: 'Advisor' }).getAttribute('aria-selected')).toBe('true')
  })

  it('shows the inactive-capability notice for an unavailable namespace and no write form', () => {
    const { actions } = renderPage({ advisor: { status: 'unavailable', available: false } })
    expect(screen.getByText(en.unavailableTab)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(actions.save).not.toHaveBeenCalled()
  })

  it('stages field edits, boolean switches, resets, and save through the injected face', () => {
    const { actions } = renderPage({
      advisor: {
        dirty: true,
        fields: {
          preset: { kind: 'text', text: 'strong', checked: false, overridden: true, dirty: false, invalid: false },
          ledger: { kind: 'boolean', text: '', checked: true, overridden: false, dirty: false, invalid: false },
        },
      },
    })
    const preset = screen.getByLabelText('Preset')
    fireEvent.change(preset, { target: { value: 'other' } })
    expect(actions.edit).toHaveBeenCalledWith('advisor', 'preset', 'other')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(actions.reset).toHaveBeenCalledWith('advisor', 'preset')
    fireEvent.click(screen.getByRole('switch', { name: 'Ledger' }))
    expect(actions.edit).toHaveBeenCalledWith('advisor', 'ledger', false)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(actions.save).toHaveBeenCalledWith('advisor')
  })

  it('shows a conflict banner and reloads the namespace', () => {
    const { actions } = renderPage({
      advisor: {
        conflicted: true,
        dirty: true,
        fields: {
          preset: { kind: 'text', text: 'draft', checked: false, overridden: false, dirty: true, invalid: false },
        },
      },
    })
    expect(screen.getByText(en.conflict)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(actions.reload).toHaveBeenCalledWith('advisor')
  })

  it('asks before discarding a dirty tab and discards on confirmation', () => {
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(true)
    const { actions } = renderPage({
      advisor: {
        dirty: true,
        fields: {
          preset: { kind: 'text', text: 'draft', checked: false, overridden: false, dirty: true, invalid: false },
        },
      },
    })
    fireEvent.click(screen.getByRole('tab', { name: 'Workflow' }))
    expect(confirm).toHaveBeenCalledWith(en.discardConfirm)
    expect(actions.discard).toHaveBeenCalledWith('advisor')
    expect(screen.getByRole('tab', { name: 'Workflow' }).getAttribute('aria-selected')).toBe('true')
    confirm.mockRestore()
  })
})
