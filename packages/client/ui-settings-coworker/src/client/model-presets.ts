/** Advisor model-preset rows and their configuration object conversion. */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** One advisor model preset edited as a row of provider, model, and effort fields. */
export interface ModelPresetRow {
  /** Preset name used as the `models` map key and by the advisor `preset` field. */
  readonly name: string
  /** Registered provider route id. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
  /** Reasoning effort override; an empty string inherits the model default. */
  readonly reasoningEffort: string
}

/** Validation failure for one row set before it can become a configuration object. */
export type ModelPresetErrorCode = 'modelNameRequired' | 'modelNameDuplicate' | 'modelRouteRequired'

/** Result of converting editor rows into the `models` configuration value. */
export type ModelPresetConversion =
  | { readonly ok: true; readonly value: { [key: string]: JsonValue } }
  | { readonly ok: false; readonly errorCode: ModelPresetErrorCode }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read editor rows from one accepted or drafted `models` object.
 * @param value - configuration value keyed by preset name.
 * @returns rows in map insertion order; malformed entries keep their name with blanks.
 */
export function modelPresetRows(value: unknown): ModelPresetRow[] {
  if (!isRecord(value)) return []
  return Object.entries(value).map(([name, entry]) => {
    const record = isRecord(entry) ? entry : {}
    return {
      name,
      provider: typeof record['provider'] === 'string' ? record['provider'] : '',
      model: typeof record['model'] === 'string' ? record['model'] : '',
      reasoningEffort: typeof record['reasoningEffort'] === 'string' ? record['reasoningEffort'] : '',
    }
  })
}

/**
 * Convert editor rows into the object stored under `models`.
 * @param rows - drafted preset rows.
 * @returns the configuration object, or the first validation failure.
 */
export function modelPresetValue(rows: readonly ModelPresetRow[]): ModelPresetConversion {
  const value: Record<string, JsonValue> = {}
  const names = new Set<string>()
  for (const row of rows) {
    const name = row.name.trim()
    if (name.length === 0) return { ok: false, errorCode: 'modelNameRequired' }
    if (names.has(name)) return { ok: false, errorCode: 'modelNameDuplicate' }
    names.add(name)
    const provider = row.provider.trim()
    const model = row.model.trim()
    if (provider.length === 0 || model.length === 0) return { ok: false, errorCode: 'modelRouteRequired' }
    const reasoningEffort = row.reasoningEffort.trim()
    value[name] = {
      provider,
      model,
      ...reasoningEffort.length === 0 ? {} : { reasoningEffort },
    }
  }
  return { ok: true, value }
}
