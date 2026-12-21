/**
 * Client controller for the generic authorization Remote namespace: follows
 * the pushed flow/attempt snapshot and issues start, answer, cancel, and
 * sign-out calls.
 *
 * @module dsh-client-ui-settings-models/client/authorization
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { RemoteStream } from '@deepseek-ai/dsh-api-gateway/client'
import type { AuthorizationStatusView, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Action currently in flight on one authorization flow. */
export type AuthorizationActionName = 'begin' | 'respond' | 'cancel' | 'sign-out'

/** Named client diagnostic when the status stream cannot be read. */
export type AuthorizationErrorKey = 'connectionLost'

/** Client snapshot of the generic authorization surface. */
export interface AuthorizationClientState {
  /** Latest Host snapshot; absent until the opening stream frame arrives. */
  readonly status: AuthorizationStatusView | undefined
  /** Whether the opening snapshot is still pending. */
  readonly loading: boolean
  /** Stream diagnostic that hides no provider detail. */
  readonly errorKey: AuthorizationErrorKey | undefined
  /** Action currently in flight, if any. */
  readonly action: { readonly key: string; readonly name: AuthorizationActionName } | undefined
  /** Failure of the most recent action, addressed to its flow key. */
  readonly actionError: { readonly key: string; readonly message: string } | undefined
}

/** Actions a configuration surface invokes on the authorization Remote namespace. */
export interface AuthorizationClientActions {
  /**
   * Start one authorization attempt.
   * @param key - credential record key of the flow.
   * @param method - chosen method id.
   */
  start(key: string, method: string): void
  /**
   * Answer the active prompt of a flow.
   * @param key - credential record key of the flow.
   * @param promptId - prompt id from the latest status frame.
   * @param answer - typed value or chosen option id.
   */
  respond(key: string, promptId: string, answer: string): void
  /**
   * Cancel the running attempt of a flow.
   * @param key - credential record key of the flow.
   */
  cancel(key: string): void
  /**
   * Remove the stored credential record of a flow.
   * @param key - credential record key of the flow.
   */
  signOut(key: string): void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Owns the authorization status stream and the action state of the Models page. */
export class AuthorizationClientController {
  /** Observable flow, attempt, and action state for provider controls. */
  readonly store: SnapshotStore<AuthorizationClientState> = createSnapshotStore<AuthorizationClientState>({
    status: undefined,
    loading: true,
    errorKey: undefined,
    action: undefined,
    actionError: undefined,
  })

  /** Action callbacks bound once for the provider controls. */
  readonly actions: AuthorizationClientActions

  private readonly stream: RemoteStream<AuthorizationStatusView>
  private readonly observing: Promise<void>
  private statusRevision = 0
  private disposed = false

  /** @param ctx - Client plugin context carrying `ctx.remote.authorization`. */
  constructor(private readonly ctx: ClientContext) {
    const remote = ctx.remote.authorization
    this.stream = ctx.remote.$stream<AuthorizationStatusView>({
      name: 'Authorization status',
      open: signal => remote.watch(signal),
      ended: () => /* plain-error: stream end is a transport diagnostic rendered by the controls. */ new Error('Authorization status stream ended'),
      carrierFailed: () => { this.patch({ loading: false, errorKey: 'connectionLost' }) },
    })
    this.observing = this.observe()
    this.actions = {
      start: (key, method) => {
        void this.runAction('begin', key, () => this.ctx.remote.authorization.begin(key, method))
      },
      respond: (key, promptId, answer) => {
        void this.runAction('respond', key, () => this.ctx.remote.authorization.respond(key, promptId, answer))
      },
      cancel: (key) => {
        void this.runAction('cancel', key, () => this.ctx.remote.authorization.cancel(key))
      },
      signOut: (key) => {
        void this.runAction('sign-out', key, () => this.ctx.remote.authorization.signOut(key))
      },
    }
  }

  private async observe(): Promise<void> {
    try {
      for await (const frame of this.stream) {
        /* v8 ignore next -- dispose() closes the stream before it yields another frame */
        if (this.isDisposed()) return
        this.statusRevision += 1
        this.patch({ status: frame.value, loading: false, errorKey: undefined })
        frame.accept()
      }
    } catch (error) {
      /* v8 ignore next -- dispose() aborts the stream so its failure is not published */
      if (this.isDisposed()) return
      this.patch({ loading: false, errorKey: 'connectionLost' })
      this.ctx.logger.warn('ui-settings-models: authorization status stream failed: %s', error)
    }
  }

  private async runAction(
    name: AuthorizationActionName,
    key: string,
    operation: () => Promise<RemoteResult<AuthorizationStatusView>>,
  ): Promise<void> {
    if (this.isDisposed()) return
    const revision = this.statusRevision
    this.patch({ action: { key, name }, actionError: undefined, errorKey: undefined })
    try {
      const result = await operation()
      if (!result.ok) {
        throw /* plain-error: the Remote refusal message is rendered verbatim as the action error. */ new Error(result.error.message)
      }
      if (this.isDisposed()) return
      this.patch({
        action: undefined,
        actionError: undefined,
        // A watch frame that arrived while the call was in flight is newer than its answer.
        ...this.statusRevision === revision ? { status: result.value, loading: false } : {},
      })
    } catch (error) {
      if (this.isDisposed()) return
      this.patch({ action: undefined, actionError: { key, message: messageOf(error) } })
    }
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  private patch(patch: Partial<AuthorizationClientState>): void {
    this.store.update((state) => { Object.assign(state, patch) })
  }

  /** Stop the status stream and wait for its observation loop to settle. */
  async dispose(): Promise<void> {
    this.disposed = true
    await this.stream.dispose()
    await this.observing
  }
}
