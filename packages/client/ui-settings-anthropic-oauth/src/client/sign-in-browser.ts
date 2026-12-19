/** Browser tab ownership for one Anthropic OAuth sign-in attempt. */

import type { AnthropicOAuthSignInView } from '@deepseek-ai/dsh-llm-anthropic-oauth/types'

const TERMINAL_PHASES = new Set<AnthropicOAuthSignInView['phase']>(['succeeded', 'failed', 'cancelled'])

/** Opens the authorization page on a user click and follows that attempt until the Host finishes it. */
export class SignInBrowser {
  private popup: Window | null = null
  private armed = false
  private attempt: string | undefined
  private navigated = false

  /**
   * Claim the user's click: preopen a blank tab where popups are available, then follow the next sign-in
   * attempt's authorization page.
   */
  arm(): void {
    this.dispose()
    this.armed = true
    this.popup = window.open('about:blank', '_blank')
    if (this.popup) this.popup.opener = null
  }

  /**
   * Follow the sign-in view reported by Host status.
   * @param view - active sign-in view, when present.
   */
  update(view: AnthropicOAuthSignInView | undefined): void {
    if (view === undefined) {
      if (this.attempt !== undefined) this.dispose()
      return
    }
    if (this.armed) {
      this.armed = false
      this.attempt = view.id
    }
    if (view.id !== this.attempt) return
    if (TERMINAL_PHASES.has(view.phase)) {
      // A tab that never reached the authorization page stays blank; the Host finished without it.
      if (view.phase === 'succeeded') {
        if (!this.navigated) this.popup?.close()
        this.popup = null
        this.attempt = undefined
        this.navigated = false
      } else {
        this.dispose()
      }
      return
    }
    if (view.url === undefined || this.navigated) return
    this.navigated = true
    if (this.popup !== null && !this.popup.closed) {
      this.popup.location.replace(view.url)
    } else {
      window.open(view.url, '_blank', 'noopener,noreferrer')
    }
  }

  /** Close the owned authorization tab and stop following its attempt. */
  dispose(): void {
    this.popup?.close()
    this.popup = null
    this.armed = false
    this.attempt = undefined
    this.navigated = false
  }
}
