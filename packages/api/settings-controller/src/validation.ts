/** Request validation shared by the configuration controllers. */

import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { z } from 'zod'

/**
 * Parse one Remote request against its schema and report a refusal as bad-request.
 * @param method - endpoint name for the diagnostic.
 * @param schema - request schema.
 * @param value - wire arguments assembled into the request object.
 * @returns the validated request.
 * @throws {RemoteError} code `gateway/bad-request` when the arguments fail validation.
 */
export function parseRequest<T>(method: string, schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new RemoteError('gateway/bad-request', `invalid payload for ${method}`, { issues: parsed.error.issues })
  }
  return parsed.data
}
