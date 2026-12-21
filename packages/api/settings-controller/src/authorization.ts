/**
 * Host owner of the `authorization` Remote namespace: registered credential
 * flows, their redacted record state, and one interactive attempt per key.
 *
 * @module @deepseek-ai/dsh-api-settings-controller/src/authorization
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { AuthorizationInteraction, AuthorizationNotice, AuthorizationPrompt } from '@deepseek-ai/dsh-authorization'
import type AuthorizationService from '@deepseek-ai/dsh-authorization'
import { parseCredentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialKey, CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type {
  AuthorizationAttemptPhase,
  AuthorizationAttemptView,
  AuthorizationFlowView,
  AuthorizationNoticeView,
  AuthorizationPromptView,
  AuthorizationStatusView,
} from './types.ts'
import { parseRequest } from './validation.ts'

/** Longest flow error text forwarded to a configuration surface. */
const MAX_ERROR_LENGTH = 1000

const credentialKeySchema = z.string().regex(/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/)
const keyRequestSchema = z.object({ key: credentialKeySchema })
const beginRequestSchema = z.object({ key: credentialKeySchema, method: z.string().min(1) })
const respondRequestSchema = z.object({
  key: credentialKeySchema,
  promptId: z.string().min(1),
  answer: z.string(),
})

/** A prompt waiting for the human's answer; its rejection settles the flow's wait. */
interface PendingPrompt {
  readonly view: AuthorizationPromptView
  resolve(value: string): void
  reject(error: Error): void
  detach(): void
}

/** One authorization attempt owned by this controller until its flow settles. */
interface AttemptState {
  readonly id: string
  readonly key: CredentialKey
  readonly method: string
  phase: AuthorizationAttemptPhase
  notice?: AuthorizationNoticeView | undefined
  prompt?: PendingPrompt | undefined
  error?: string | undefined
  /** Resolves after the flow settles or the seam reports withdrawal. */
  done: Promise<void>
}

function errorMessage(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).trim()
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

function copyPrompt(view: AuthorizationPromptView): AuthorizationPromptView {
  const base = { id: view.id, message: view.message }
  if (view.kind === 'select') {
    return {
      ...base,
      kind: 'select',
      options: view.options.map(option => ({
        id: option.id,
        label: option.label,
        ...option.description === undefined ? {} : { description: option.description },
      })),
    }
  }
  return {
    ...base,
    kind: view.kind,
    ...view.placeholder === undefined ? {} : { placeholder: view.placeholder },
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host owner of the `authorization` Remote namespace. */
    authorizationController: AuthorizationController
  }
}

/**
 * Host service backing the generated `ctx.remote.authorization` namespace.
 * It lists flows with redacted record state, starts one attempt per key, relays
 * notices and prompts to the browser, and deletes a grant on sign-out.
 */
export class AuthorizationController extends TypertRemoteService {
  private readonly attempts = new Map<CredentialKey, AttemptState>()
  private readonly watchers = new Set<() => void>()
  private readonly lifetime = new AbortController()

  /** @param ctx - Host context where the authorization and credential services may be mounted. */
  constructor(ctx: Context) {
    super(ctx, 'authorizationController', { namespace: 'authorization' })
    ctx.on('credentials/record-updated', () => { this.changed() })
    ctx.effect(() => () => {
      this.lifetime.abort()
      const authorization = this.ctx.get('authorization')
      for (const [key, attempt] of this.attempts) {
        if (attempt.phase === 'running') {
          authorization?.cancel(key)
          this.rejectPrompt(attempt, new Error('Authorization controller disposed.'))
        }
      }
      this.attempts.clear()
    }, 'authorization-controller: lifetime')
  }

  /**
   * List every registered flow with the stored record state and latest attempt.
   * @returns the status snapshot configuration surfaces render.
   * @throws {RemoteError} when the authorization or credential service is absent.
   */
  @Remote
  async status(): Promise<AuthorizationStatusView> {
    return this.snapshot()
  }

  /**
   * Follow flow and attempt changes, starting with the current snapshot.
   * @param signal - subscription lifetime.
   * @returns status snapshots whenever a flow, record, or attempt changes.
   * @throws {RemoteError} when the authorization or credential service is absent.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<AuthorizationStatusView> {
    this.authorizationService()
    this.credentialsService()
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    let pending = 0
    let wake: (() => void) | undefined
    const notify = (): void => {
      pending += 1
      wake?.()
    }
    this.watchers.add(notify)
    const abort = (): void => { wake?.() }
    lifetime.addEventListener('abort', abort, { once: true })
    try {
      yield await this.snapshot()
      while (!lifetime.aborted) {
        if (pending === 0) await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
        if (isAborted(lifetime)) return
        pending = 0
        yield await this.snapshot()
      }
    } finally {
      this.watchers.delete(notify)
      lifetime.removeEventListener('abort', abort)
    }
  }

  /**
   * Start one authorization attempt and return immediately with its opening view.
   * @param key - credential record key the flow owns.
   * @param method - method id the flow offers.
   * @returns status including the new running attempt.
   * @throws {RemoteError} when the key or method is unknown or an attempt is already running.
   */
  @Remote
  async begin(key: string, method: string): Promise<AuthorizationStatusView> {
    const request = parseRequest('authorization.begin', beginRequestSchema, { key, method })
    const parsedKey = parseCredentialKey(request.key)
    const authorization = this.authorizationService()
    const flow = authorization.describe(parsedKey)
    if (flow === undefined) {
      throw new RemoteError('authorization/unknown-flow', `no authorization flow is registered for "${request.key}"`, { key: request.key })
    }
    if (!flow.methods.some(candidate => candidate.id === request.method)) {
      throw new RemoteError(
        'authorization/unknown-method',
        `authorization flow for "${request.key}" offers no method "${request.method}"`,
        { key: request.key, method: request.method },
      )
    }
    if (flow.inFlight || this.attempts.get(parsedKey)?.phase === 'running') {
      throw new RemoteError(
        'authorization/already-in-flight',
        `an authorization attempt for "${request.key}" is already running`,
        { key: request.key },
      )
    }
    const attempt: AttemptState = {
      id: randomUUID(),
      key: parsedKey,
      method: request.method,
      phase: 'running',
      done: Promise.resolve(),
    }
    this.attempts.set(parsedKey, attempt)
    const interaction: AuthorizationInteraction = {
      notify: (notice) => { this.notify(attempt, notice) },
      prompt: prompt => this.prompt(attempt, prompt),
    }
    attempt.done = authorization.begin({ key: parsedKey, method: request.method, interaction }).then(
      (outcome) => {
        this.rejectPrompt(attempt, new Error('Authorization attempt settled without answering its prompt.'))
        attempt.phase = outcome.status === 'authorized' ? 'succeeded' : 'cancelled'
        this.changed()
      },
      (error: unknown) => {
        this.rejectPrompt(attempt, new Error('Authorization attempt failed.'))
        attempt.phase = 'failed'
        attempt.error = errorMessage(error)
        this.changed()
      },
    )
    this.changed()
    return this.snapshot()
  }

  /**
   * Answer the active prompt of one running attempt.
   * @param key - credential record key of the attempt.
   * @param promptId - id of the prompt the answer addresses.
   * @param answer - typed text or chosen option id.
   * @returns status after the prompt was answered.
   * @throws {RemoteError} when the prompt is absent or the answer is not an offered option.
   */
  @Remote
  async respond(key: string, promptId: string, answer: string): Promise<AuthorizationStatusView> {
    const request = parseRequest('authorization.respond', respondRequestSchema, { key, promptId, answer })
    const parsedKey = parseCredentialKey(request.key)
    const attempt = this.attempts.get(parsedKey)
    const pending = attempt?.prompt
    if (attempt === undefined || attempt.phase !== 'running' || pending === undefined
      || pending.view.id !== request.promptId) {
      throw new RemoteError(
        'authorization/no-prompt',
        `authorization flow for "${request.key}" is not waiting for prompt "${request.promptId}"`,
        { key: request.key, promptId: request.promptId },
      )
    }
    if (pending.view.kind === 'select'
      && !pending.view.options.some(option => option.id === request.answer)) {
      throw new RemoteError('authorization/invalid-answer', `answer is not an option of prompt "${request.promptId}"`, {
        key: request.key,
      })
    }
    attempt.prompt = undefined
    pending.resolve(request.answer)
    this.changed()
    return this.snapshot()
  }

  /**
   * Withdraw the running attempt for one key, if any.
   * @param key - credential record key of the attempt.
   * @returns status after cancellation settled.
   * @throws {RemoteError} when no flow owns the key.
   */
  @Remote
  async cancel(key: string): Promise<AuthorizationStatusView> {
    const request = parseRequest('authorization.cancel', keyRequestSchema, { key })
    const parsedKey = parseCredentialKey(request.key)
    const authorization = this.authorizationService()
    if (authorization.describe(parsedKey) === undefined) {
      throw new RemoteError('authorization/unknown-flow', `no authorization flow is registered for "${request.key}"`, { key: request.key })
    }
    const attempt = this.attempts.get(parsedKey)
    if (attempt !== undefined && attempt.phase === 'running') {
      authorization.cancel(parsedKey)
      this.rejectPrompt(attempt, new Error('Authorization cancelled.'))
      this.changed()
      await attempt.done
    } else if (attempt === undefined && authorization.describe(parsedKey)?.inFlight === true) {
      authorization.cancel(parsedKey)
    }
    return this.snapshot()
  }

  /**
   * Cancel any running attempt and delete the stored credential record for a flow.
   * @param key - credential record key to clear.
   * @returns status after the record was removed.
   * @throws {RemoteError} when no flow owns the key or the credential store refuses the deletion.
   */
  @Remote
  async signOut(key: string): Promise<AuthorizationStatusView> {
    const request = parseRequest('authorization.signOut', keyRequestSchema, { key })
    const parsedKey = parseCredentialKey(request.key)
    const authorization = this.authorizationService()
    if (authorization.describe(parsedKey) === undefined) {
      throw new RemoteError('authorization/unknown-flow', `no authorization flow is registered for "${request.key}"`, { key: request.key })
    }
    const attempt = this.attempts.get(parsedKey)
    if (attempt !== undefined && attempt.phase === 'running') {
      authorization.cancel(parsedKey)
      this.rejectPrompt(attempt, new Error('Authorization cancelled for sign-out.'))
      await attempt.done
    }
    const credentials = this.credentialsService()
    try {
      await credentials.deleteRecord(parsedKey)
    } catch (error: unknown) {
      throw new RemoteError('authorization/rejected', errorMessage(error), { key: request.key }, { cause: error })
    }
    this.attempts.delete(parsedKey)
    this.changed()
    return this.snapshot()
  }

  private authorizationService(): AuthorizationService {
    const service = this.ctx.get('authorization')
    if (service === undefined) {
      throw new RemoteError(
        'gateway/internal',
        'authorization service is absent: mount @deepseek-ai/dsh-authorization in the profile composition',
        {},
      )
    }
    return service
  }

  private credentialsService(): CredentialProvider {
    const service = this.ctx.get('credentials')
    if (service === undefined) {
      throw new RemoteError(
        'gateway/internal',
        'credentials service is absent: this deployment does not mount a credential provider (e.g. @deepseek-ai/dsh-credentials-local) in its composition',
        {},
      )
    }
    return service
  }

  private async snapshot(): Promise<AuthorizationStatusView> {
    const authorization = this.authorizationService()
    const credentials = this.credentialsService()
    const flows = authorization.list()
    const live = new Set(flows.map(flow => flow.key))
    for (const key of this.attempts.keys()) {
      if (!live.has(key)) this.attempts.delete(key)
    }
    const views = await Promise.all(flows.map(async (flow): Promise<AuthorizationFlowView> => {
      const record = await credentials.describeRecord(flow.key)
      const attempt = this.attempts.get(flow.key)
      return {
        key: flow.key,
        label: flow.label,
        methods: flow.methods.map(method => ({ id: method.id, label: method.label })),
        configured: record.configured,
        writable: record.writable,
        ...record.kind === undefined ? {} : { kind: record.kind },
        ...attempt === undefined ? {} : { attempt: this.attemptView(attempt) },
      }
    }))
    return { flows: views }
  }

  private attemptView(attempt: AttemptState): AuthorizationAttemptView {
    return {
      id: attempt.id,
      method: attempt.method,
      phase: attempt.phase,
      ...attempt.notice === undefined ? {} : { notice: { ...attempt.notice } },
      ...attempt.prompt === undefined ? {} : { prompt: copyPrompt(attempt.prompt.view) },
      ...attempt.error === undefined ? {} : { error: attempt.error },
    }
  }

  private notify(attempt: AttemptState, notice: AuthorizationNotice): void {
    if (attempt.phase !== 'running') return
    attempt.notice = {
      message: notice.message,
      ...notice.url === undefined ? {} : { url: notice.url },
      ...notice.code === undefined ? {} : { code: notice.code },
    }
    this.changed()
  }

  private prompt(attempt: AttemptState, prompt: AuthorizationPrompt): Promise<string> {
    if (attempt.phase !== 'running') {
      return Promise.reject(new Error('Authorization attempt is no longer running.'))
    }
    this.rejectPrompt(attempt, new Error('Authorization prompt superseded.'))
    const id = randomUUID()
    let view: AuthorizationPromptView
    if (prompt.kind === 'select') {
      view = {
        id,
        kind: 'select',
        message: prompt.message,
        options: prompt.options.map(option => ({
          id: option.id,
          label: option.label,
          ...option.description === undefined ? {} : { description: option.description },
        })),
      }
    } else {
      view = {
        id,
        kind: prompt.kind,
        message: prompt.message,
        ...prompt.placeholder === undefined ? {} : { placeholder: prompt.placeholder },
      }
    }
    return new Promise<string>((resolve, reject) => {
      const entry: PendingPrompt = {
        view,
        resolve: (value) => {
          entry.detach()
          resolve(value)
        },
        reject: (error) => {
          entry.detach()
          reject(error)
        },
        detach: () => { prompt.signal?.removeEventListener('abort', onAbort) },
      }
      const onAbort = (): void => {
        attempt.prompt = undefined
        entry.reject(new Error('Authorization prompt withdrawn.'))
        this.changed()
      }
      attempt.prompt = entry
      if (prompt.signal?.aborted === true) {
        onAbort()
        return
      }
      prompt.signal?.addEventListener('abort', onAbort, { once: true })
      this.changed()
    })
  }

  private rejectPrompt(attempt: AttemptState, error: Error): void {
    const pending = attempt.prompt
    if (pending === undefined) return
    attempt.prompt = undefined
    pending.reject(error)
  }

  private changed(): void {
    for (const wake of [...this.watchers]) wake()
  }
}
