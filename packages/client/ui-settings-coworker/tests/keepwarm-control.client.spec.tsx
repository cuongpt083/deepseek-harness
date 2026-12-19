// @vitest-environment jsdom
/** Composer cache keep-warm control: projection state, toggling, and failure display. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { KeepWarmControl, type KeepWarmControlProps } from '../src/client/KeepWarmControl.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const t = (key: keyof typeof en) => en[key]

function props(options: {
  readonly override?: { enabled?: boolean; updatedAt: number; revision: number } | undefined
  readonly globalEnabled?: boolean
  readonly toggleKeepwarm?: (sessionId: SessionId, enabled: boolean) => Promise<string | undefined>
} = {}): KeepWarmControlProps {
  const override = 'override' in options ? options.override : { updatedAt: 0, revision: 0 }
  return {
    t,
    sessionId: brandString<SessionId>('s1'),
    useProjection: () => override,
    useKeepwarmEnabled: (selector: (value: boolean) => unknown) => selector(options.globalEnabled ?? false),
    toggleKeepwarm: options.toggleKeepwarm ?? vi.fn(async () => undefined),
  } as KeepWarmControlProps
}

describe('KeepWarmControl', () => {
  it('hides when the host does not project cacheWarm', () => {
    render(<KeepWarmControl {...props({ override: undefined })} />)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows the effective state from the session override and global preference', () => {
    const { rerender } = render(<KeepWarmControl {...props({ globalEnabled: false })} />)
    expect(screen.getByRole('button')).toHaveProperty('ariaPressed', 'false')
    rerender(<KeepWarmControl {...props({ globalEnabled: true })} />)
    expect(screen.getByRole('button')).toHaveProperty('ariaPressed', 'true')
    rerender(<KeepWarmControl {...props({ globalEnabled: true, override: { enabled: false, updatedAt: 1, revision: 1 } })} />)
    expect(screen.getByRole('button')).toHaveProperty('ariaPressed', 'false')
  })

  it('toggles through the injected action and disables while pending', async () => {
    const pending = Promise.withResolvers<string | undefined>()
    const toggle = vi.fn(() => pending.promise)
    const sessionId = brandString<SessionId>('s1')
    render(<KeepWarmControl {...props({ override: { enabled: false, updatedAt: 0, revision: 0 }, toggleKeepwarm: toggle })} />)
    const button = screen.getByRole('button')
    expect(button).toHaveProperty('title', en.keepwarmOff)
    fireEvent.click(button)
    expect(toggle).toHaveBeenCalledWith(sessionId, true)
    expect(button).toHaveProperty('disabled', true)
    pending.resolve('failed to run')
    await waitFor(() => { expect(button).toHaveProperty('disabled', false) })
    expect(screen.getByRole('alert').textContent).toBe(en.keepwarmFailed.replace('{error}', 'failed to run'))
  })

  it('turns an enabled session off', async () => {
    const toggle = vi.fn(async () => undefined)
    render(<KeepWarmControl {...props({ override: { enabled: true, updatedAt: 1, revision: 1 }, toggleKeepwarm: toggle })} />)
    fireEvent.click(screen.getByRole('button'))
    expect(toggle).toHaveBeenCalledWith(brandString<SessionId>('s1'), false)
  })
})
