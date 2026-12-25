/**
 * Live context-budget resource for the composer meter.
 *
 * The resource address names one Session explicitly; the Host stream follows
 * that Session's configured soft budget. The provider only maps the supervised
 * stream to resource frames.
 */
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ContextBudgetView } from '@deepseek-ai/dsh-token-meter/client'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap {
    /** Configured soft budget of one Session's routed model. */
    'context-budget': ContextBudgetView
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The resource URL does not identify one Session budget. */
    'context-budget/invalid-address': { readonly address: string }
    /** The Host budget stream failed before a usable value arrived. */
    'context-budget/unavailable': {}
  }
}

/** The slice of the generated Remote face this resource reads. */
export type ContextBudgetRemote = Pick<ClientRemote, '$stream' | 'contextBudget'>

/**
 * Build the resource address of one Session's configured context budget.
 * @param sessionId - Session identity the Host reads.
 * @returns a `dsh-resource://context-budget/session/<id>` address.
 */
export function contextBudgetAddress(sessionId: SessionId): string {
  return `dsh-resource://context-budget/session/${encodeURIComponent(sessionId)}`
}

/**
 * Resolve one budget address to the Session it names.
 * @param address - full resource address.
 * @returns the Session identity, or undefined for another shape or invalid encoding.
 */
function parseContextBudgetAddress(address: string): SessionId | undefined {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    // The URL parser rejects strings without a scheme; they name no budget.
    return undefined
  }
  if (url.protocol !== 'dsh-resource:' || url.hostname.toLowerCase() !== 'context-budget') return undefined
  const parts = url.pathname.split('/').filter(segment => segment !== '')
  const encoded = parts[1]
  if (parts.length !== 2 || parts[0] !== 'session' || encoded === undefined) return undefined
  try {
    const decoded = decodeURIComponent(encoded)
    return decoded === '' ? undefined : decoded as SessionId
  } catch {
    // A malformed percent escape names no Session identity.
    return undefined
  }
}

/**
 * Create the `context-budget` provider over the generated Remote face.
 * @param remote - Client Remote carrying the supervised stream and budget namespace.
 * @returns a provider that streams one Session's budget changes.
 */
export function contextBudgetResourceProvider(remote: ContextBudgetRemote): ResourceProvider<'context-budget'> {
  return {
    protocol: 'context-budget',
    async *open(address, { signal }): AsyncIterable<RemoteResult<ContextBudgetView>> {
      const aborted = (): boolean => signal.aborted
      if (aborted()) return
      const sessionId = parseContextBudgetAddress(address)
      if (sessionId === undefined) {
        yield {
          ok: false,
          error: new RemoteError(
            'context-budget/invalid-address',
            `${address} is not a dsh-resource://context-budget/session/<sessionId> address`,
            { address },
          ),
        }
        return
      }
      const stream = remote.$stream<ContextBudgetView>({
        name: `context budget of ${sessionId}`,
        open: lifetime => remote.contextBudget.watch(sessionId, lifetime),
        ended: () => new Error(`Context budget stream for ${sessionId} ended`),
      })
      const abort = (): void => { void stream.dispose() }
      signal.addEventListener('abort', abort, { once: true })
      try {
        for await (const item of stream) {
          if (aborted()) return
          item.accept()
          yield { ok: true, value: item.value }
        }
      } catch (error) {
        if (!aborted()) {
          yield {
            ok: false,
            error: remoteErrorOf(error) ?? new RemoteError(
              'context-budget/unavailable',
              `Context budget could not be read: ${String(error)}`,
              {},
            ),
          }
        }
      } finally {
        signal.removeEventListener('abort', abort)
        await stream.dispose()
      }
    },
  }
}
