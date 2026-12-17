/**
 * Bundle parser and validator for graph workflow markdown bundles: workflow
 * frontmatter, step files, `## Next` edges, `## Output` schema subset, warnings,
 * strict mode, and deterministic `graph_hash`.
 *
 * @module @deepseek-ai/dsh-graph-workflow/format
 */

import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  GraphDefinition,
  GraphEdge,
  GraphOnFail,
  GraphOutputSchema,
  GraphParseOptions,
  GraphStep,
  GraphStepType,
  GraphWorkflowBundle,
} from './types.ts'

const STEP_TYPES: readonly GraphStepType[] = ['task', 'decision', 'parallel', 'join', 'human', 'end']
const ON_FAIL_VALUES: readonly GraphOnFail[] = ['abort', 'continue']
const SCHEMA_TYPES: readonly string[] = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']
const SCHEMA_KEYS: readonly string[] = ['type', 'required', 'properties', 'enum', 'items', 'additionalProperties']

/** Default workflow event budget when frontmatter omits `max_events`. */
export const DEFAULT_MAX_EVENTS = 1000
/** Default step activation ceiling when frontmatter omits `max_attempts`. */
export const DEFAULT_MAX_ATTEMPTS = 10

interface Frontmatter {
  data: Record<string, unknown>
  body: string
}

/** Parse YAML frontmatter from a markdown document. */
function parseFrontmatter(raw: string, label: string, errors: string[]): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (match?.[1] === undefined) {
    errors.push(`${label}: missing YAML frontmatter`)
    return { data: {}, body: raw }
  }
  try {
    const parsed: unknown = parseYaml(match[1])
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      errors.push(`${label}: frontmatter must be a mapping`)
      return { data: {}, body: raw.slice(match[0].length) }
    }
    return { data: parsed as Record<string, unknown>, body: raw.slice(match[0].length) }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    errors.push(`${label}: invalid YAML frontmatter: ${message}`)
    return { data: {}, body: raw.slice(match[0].length) }
  }
}

/** Extract one `## <heading>` section's text, up to the next level-two heading. */
function section(body: string, heading: string): string | undefined {
  const pattern = new RegExp(`^##\\s+${heading}\\b[^\\r\\n]*\\r?\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'imu')
  const match = pattern.exec(body)
  return match?.[1]
}

/** Extract the first wikilink target from a string. */
function parseWikilink(value: string): string | undefined {
  const match = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/u.exec(value)
  return match?.[1]?.trim()
}

/** Accept a string or nested YAML flow-sequence form of a wikilink. */
function parseStartValue(value: unknown): string | undefined {
  if (typeof value === 'string') return parseWikilink(value) ?? value.trim()
  if (Array.isArray(value)) {
    for (const item of value) {
      const parsed = parseStartValue(item)
      if (parsed !== undefined && parsed.length > 0) return parsed
    }
  }
  return undefined
}

/** Parse the bullet list under `## Next` into edges plus warnings. */
function parseNext(sectionText: string, slug: string, warnings: string[]): GraphEdge[] {
  const edges: GraphEdge[] = []
  for (const line of sectionText.split(/\r?\n/u)) {
    const bullet = /^\s*[-*]\s+(.*)$/u.exec(line)
    if (bullet?.[1] === undefined) continue
    const content = bullet[1]
    const links = [...content.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/gu)]
    if (links.length === 0) {
      warnings.push(`step "${slug}": Next line has no wikilink: ${content}`)
      continue
    }
    const first = links[0]
    const to = first?.[1]?.trim()
    if (to === undefined || to.length === 0) {
      warnings.push(`step "${slug}": Next line has an empty wikilink`)
      continue
    }
    if (links.length > 1) {
      warnings.push(`step "${slug}": Next line has more than one wikilink; only the first is an edge`)
    }
    const rest = content.slice((first?.index ?? 0) + (first?.[0]?.length ?? 0))
    const whenMatch = /(?:—|--|-)\s*when\s*:\s*(.*)$/u.exec(rest)
    const when = whenMatch?.[1]?.trim()
    edges.push(when === undefined || when.length === 0 ? { to } : { to, when })
  }
  return edges
}

/** Validate one schema node and its supported subset recursively. */
function validateSchemaNode(value: unknown, path: string, errors: string[]): GraphOutputSchema | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    errors.push(`${path} must be a schema object`)
    return undefined
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!SCHEMA_KEYS.includes(key)) {
      errors.push(`${path}.${key} is not in the supported schema subset`)
    }
  }
  const schema: GraphOutputSchema = {}
  const type = record['type']
  if (type !== undefined) {
    if (typeof type !== 'string' || !SCHEMA_TYPES.includes(type)) {
      errors.push(`${path}.type is invalid`)
    } else {
      schema.type = type as NonNullable<GraphOutputSchema['type']>
    }
  }
  if (record['required'] !== undefined) {
    const required = record['required']
    if (!Array.isArray(required) || required.some(item => typeof item !== 'string')) {
      errors.push(`${path}.required must be an array of strings`)
    } else {
      schema.required = required as string[]
    }
  }
  if (record['properties'] !== undefined) {
    const properties = record['properties']
    if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
      errors.push(`${path}.properties must be an object`)
    } else {
      const next: Record<string, GraphOutputSchema> = {}
      for (const [key, child] of Object.entries(properties as Record<string, unknown>)) {
        const parsed = validateSchemaNode(child, `${path}.properties.${key}`, errors)
        if (parsed !== undefined) next[key] = parsed
      }
      schema.properties = next
    }
  }
  if (record['enum'] !== undefined) {
    const values = record['enum']
    if (!Array.isArray(values)) {
      errors.push(`${path}.enum must be an array`)
    } else {
      schema.enum = values as JsonValue[]
    }
  }
  if (record['items'] !== undefined) {
    const parsed = validateSchemaNode(record['items'], `${path}.items`, errors)
    if (parsed !== undefined) schema.items = parsed
  }
  if (record['additionalProperties'] !== undefined && record['additionalProperties'] !== false) {
    errors.push(`${path}.additionalProperties only accepts false`)
  } else if (record['additionalProperties'] === false) {
    schema.additionalProperties = false
  }
  return schema
}

/** Parse a step's `## Output` JSON schema block. */
function parseOutput(sectionText: string | undefined, slug: string, errors: string[]): GraphOutputSchema | undefined {
  if (sectionText === undefined) return undefined
  const fence = /```(?:json)?\s*\r?\n([\s\S]*?)```/iu.exec(sectionText)
  const raw = fence?.[1] ?? sectionText
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    errors.push(`step "${slug}": Output section is empty`)
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    errors.push(`step "${slug}": invalid Output JSON schema: ${message}`)
    return undefined
  }
  const schemaErrors: string[] = []
  const schema = validateSchemaNode(parsed, `step "${slug}": output schema`, schemaErrors)
  errors.push(...schemaErrors)
  return schema
}

/** Parse one step markdown document. */
function parseStep(
  slug: string,
  raw: string,
  options: Required<Pick<GraphParseOptions, 'defaultMaxAttempts'>>,
  errors: string[],
  warnings: string[],
): GraphStep | undefined {
  const { data, body } = parseFrontmatter(raw, `step "${slug}"`, errors)
  const typeValue = data['type']
  const type = typeof typeValue === 'string' && STEP_TYPES.includes(typeValue as GraphStepType)
    ? typeValue as GraphStepType
    : undefined
  if (type === undefined) {
    errors.push(`step "${slug}": unknown or missing step type ${JSON.stringify(typeValue)}`)
  }
  const onFailValue = data['on_fail'] ?? 'abort'
  const onFail = typeof onFailValue === 'string' && ON_FAIL_VALUES.includes(onFailValue as GraphOnFail)
    ? onFailValue as GraphOnFail
    : undefined
  if (onFail === undefined) {
    errors.push(`step "${slug}": on_fail must be "abort" or "continue"`)
  }
  const maxAttemptsValue = data['max_attempts'] ?? options.defaultMaxAttempts
  const maxAttempts = typeof maxAttemptsValue === 'number' && Number.isSafeInteger(maxAttemptsValue) && maxAttemptsValue >= 1
    ? maxAttemptsValue
    : undefined
  if (maxAttempts === undefined) {
    errors.push(`step "${slug}": max_attempts must be a positive integer`)
  }
  const nextText = section(body, 'Next')
  const edges = nextText === undefined ? [] : parseNext(nextText, slug, warnings)
  const outputText = section(body, 'Output')
  const schema = parseOutput(outputText, slug, errors)
  const title = typeof data['title'] === 'string' ? data['title'] : undefined
  const quoteValue = data['user_quote'] ?? data['userQuote']
  const userQuote = typeof quoteValue === 'string' && quoteValue.trim().length > 0 ? quoteValue : undefined
  if (type === undefined || onFail === undefined || maxAttempts === undefined) return undefined
  return {
    slug,
    type,
    ...title === undefined ? {} : { title },
    maxAttempts,
    onFail,
    edges,
    ...schema === undefined ? {} : { schema },
    ...userQuote === undefined ? {} : { userQuote },
    prose: body.trim(),
  }
}

/** Static reachability from one step slug over all edges. */
function reachableFrom(def: GraphDefinition, start: string): Set<string> {
  const seen = new Set<string>()
  const queue = [start]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined || seen.has(current)) continue
    seen.add(current)
    const step = def.steps[current]
    if (step === undefined) continue
    for (const edge of step.edges) {
      if (!seen.has(edge.to)) queue.push(edge.to)
    }
  }
  return seen
}

/** Find strongly connected components to detect joins sharing one cycle. */
function cyclesWithMultipleJoins(def: GraphDefinition): string[][] {
  let index = 0
  const indices = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const found: string[][] = []

  const visit = (slug: string): void => {
    indices.set(slug, index)
    low.set(slug, index)
    index += 1
    stack.push(slug)
    onStack.add(slug)
    const step = def.steps[slug]
    for (const edge of step?.edges ?? []) {
      if (def.steps[edge.to] === undefined) continue
      if (!indices.has(edge.to)) {
        visit(edge.to)
        low.set(slug, Math.min(low.get(slug) ?? 0, low.get(edge.to) ?? 0))
      } else if (onStack.has(edge.to)) {
        low.set(slug, Math.min(low.get(slug) ?? 0, indices.get(edge.to) ?? 0))
      }
    }
    if (low.get(slug) === indices.get(slug)) {
      const component: string[] = []
      while (stack.length > 0) {
        const item = stack.pop()
        if (item === undefined) break
        onStack.delete(item)
        component.push(item)
        if (item === slug) break
      }
      const joins = component.filter(item => def.steps[item]?.type === 'join')
      const cyclic = component.length > 1 || (def.steps[slug]?.edges ?? []).some(edge => edge.to === slug)
      if (cyclic && joins.length > 1) found.push(joins.sort())
    }
  }
  for (const slug of Object.keys(def.steps).sort()) {
    if (!indices.has(slug)) visit(slug)
  }
  return found
}

/** Validate cross-step rules and return warnings/errors. */
function validateGraph(
  def: GraphDefinition,
  strict: boolean,
  errors: string[],
  warnings: string[],
): void {
  if (def.start.length === 0) {
    errors.push('workflow: missing start')
  } else if (def.steps[def.start] === undefined) {
    errors.push(`workflow: start step "${def.start}" does not exist`)
  }
  for (const step of Object.values(def.steps)) {
    if (step.type === 'end' && step.edges.length > 0) {
      errors.push(`step "${step.slug}": end step must not have outgoing edges`)
    }
    if (step.type === 'decision' && step.edges.length < 2) {
      errors.push(`step "${step.slug}": decision step requires at least 2 edges`)
    }
    if (step.type === 'parallel' && step.edges.length < 2) {
      errors.push(`step "${step.slug}": parallel step requires at least 2 branches`)
    }
    for (const edge of step.edges) {
      if (def.steps[edge.to] === undefined) {
        errors.push(`step "${step.slug}": edge target "${edge.to}" does not exist`)
      }
    }
    if ((step.type === 'task' || step.type === 'human' || step.type === 'join') && step.edges.length > 1) {
      warnings.push(`step "${step.slug}": ${step.type} step has multiple outgoing edges`)
    }
    if (step.type !== 'end' && step.edges.length === 0) {
      warnings.push(`step "${step.slug}": non-end step has no outgoing edges`)
    }
    if (step.type === 'decision') {
      const edgeTargets = new Set(step.edges.map(edge => edge.to))
      for (const edge of step.edges) {
        if (edge.when === undefined) {
          warnings.push(`step "${step.slug}": decision edge "${edge.to}" has no when condition`)
        }
      }
      const routeEnum = routeEnumOf(step)
      if (step.schema === undefined) {
        const message = `step "${step.slug}": decision step has no output schema`
        if (strict) errors.push(message)
        else warnings.push(message)
      } else if (routeEnum !== undefined) {
        for (const value of routeEnum) {
          if (!edgeTargets.has(value)) {
            errors.push(`step "${step.slug}": route enum value "${value}" is not an edge target`)
          }
        }
        for (const target of edgeTargets) {
          if (!routeEnum.includes(target)) {
            const message = `step "${step.slug}": edge "${target}" is not in the route enum`
            if (strict) errors.push(message)
            else warnings.push(message)
          }
        }
      }
    }
  }
  if (def.start.length > 0 && def.steps[def.start] !== undefined) {
    const reachable = reachableFrom(def, def.start)
    for (const slug of Object.keys(def.steps).sort()) {
      if (!reachable.has(slug)) warnings.push(`step "${slug}": unreachable from start`)
    }
  }
  for (const joins of cyclesWithMultipleJoins(def)) {
    warnings.push(`workflow: cycle contains multiple join steps: ${joins.join(', ')}`)
  }
}

/** Read the `route` enum from a decision step's output schema when present. */
function routeEnumOf(step: GraphStep): string[] | undefined {
  const route = step.schema?.properties?.['route']
  if (route?.enum === undefined) return undefined
  return route.enum.filter((value): value is string => typeof value === 'string')
}

/** Convert a schema node to JSON data without an unchecked cast. */
function schemaToJson(schema: GraphOutputSchema | undefined): JsonValue {
  if (schema === undefined) return null
  const out: { [key: string]: JsonValue } = {}
  if (schema.type !== undefined) out['type'] = schema.type
  if (schema.required !== undefined) out['required'] = [...schema.required]
  if (schema.properties !== undefined) {
    const properties: { [key: string]: JsonValue } = {}
    for (const [key, child] of Object.entries(schema.properties)) properties[key] = schemaToJson(child)
    out['properties'] = properties
  }
  if (schema.enum !== undefined) out['enum'] = schema.enum
  if (schema.items !== undefined) out['items'] = schemaToJson(schema.items)
  if (schema.additionalProperties !== undefined) out['additionalProperties'] = schema.additionalProperties
  return out
}

/** Sort object keys recursively so structurally equal schemas hash identically. */
function canonicalJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(item => canonicalJson(item))
  if (typeof value !== 'object' || value === null) return value
  const sorted: { [key: string]: JsonValue } = {}
  for (const key of Object.keys(value).sort()) {
    const child = value[key]
    if (child !== undefined) sorted[key] = canonicalJson(child)
  }
  return sorted
}

/**
 * Compute the deterministic graph pin covering start, max_events, and each
 * step's type, on_fail, max_attempts, edges with `when`, and schema. Prose,
 * titles, and descriptions are excluded.
 * @param definition - parsed workflow definition.
 * @returns lowercase SHA-256 hex digest.
 */
export function computeGraphHash(definition: GraphDefinition): string {
  const steps = Object.keys(definition.steps).sort().map((slug) => {
    const step = definition.steps[slug]
    if (step === undefined) return { slug }
    return {
      slug,
      type: step.type,
      onFail: step.onFail,
      maxAttempts: step.maxAttempts,
      edges: step.edges.map(edge => edge.when === undefined ? { to: edge.to } : { to: edge.to, when: edge.when }),
      schema: canonicalJson(schemaToJson(step.schema)),
    }
  })
  const payload: JsonValue = {
    start: definition.start,
    maxEvents: definition.maxEvents,
    steps,
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

/**
 * Parse and validate a workflow bundle from its markdown texts.
 * @param workflowMarkdown - contents of `workflow.md`.
 * @param stepMarkdown - map of step slug to `steps/<slug>.md` contents.
 * @param options - slug, strict mode, and default limits.
 * @returns the bundle with blocking errors and warnings.
 */
export function parseWorkflowBundle(
  workflowMarkdown: string,
  stepMarkdown: Record<string, string>,
  options: GraphParseOptions = {},
): GraphWorkflowBundle {
  const errors: string[] = []
  const warnings: string[] = []
  const { data, body } = parseFrontmatter(workflowMarkdown, 'workflow', errors)
  const defaults = {
    defaultMaxEvents: options.defaultMaxEvents ?? DEFAULT_MAX_EVENTS,
    defaultMaxAttempts: options.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS,
  }
  const start = parseStartValue(data['start'])
  if (start === undefined || start.length === 0) {
    errors.push('workflow: missing start')
  }
  const maxEventsValue = data['max_events'] ?? defaults.defaultMaxEvents
  let maxEvents = defaults.defaultMaxEvents
  if (typeof maxEventsValue === 'number' && Number.isSafeInteger(maxEventsValue) && maxEventsValue >= 1) {
    maxEvents = maxEventsValue
  } else {
    errors.push('workflow: max_events must be a positive integer')
  }
  const steps: Record<string, GraphStep> = {}
  for (const slug of Object.keys(stepMarkdown).sort()) {
    const raw = stepMarkdown[slug]
    if (raw === undefined) continue
    const step = parseStep(slug, raw, { defaultMaxAttempts: defaults.defaultMaxAttempts }, errors, warnings)
    if (step !== undefined) steps[slug] = step
  }
  const name = typeof data['name'] === 'string' && data['name'].trim().length > 0
    ? data['name']
    : options.slug ?? ''
  const description = typeof data['description'] === 'string' ? data['description'] : ''
  const definition: GraphDefinition = {
    name,
    description,
    start: start ?? '',
    maxEvents,
    steps,
  }
  validateGraph(definition, options.strict === true, errors, warnings)
  void body
  return {
    ...definition,
    errors,
    warnings,
  }
}

/**
 * Read `workflow.md` and `steps/*.md` from a bundle directory. Missing or
 * unreadable files are reported as blocking errors instead of throwing.
 * @param directory - absolute bundle directory.
 * @param options - slug, strict mode, and default limits.
 * @returns the parsed bundle with blocking errors and warnings.
 */
export async function loadWorkflowBundle(
  directory: string,
  options: GraphParseOptions = {},
): Promise<GraphWorkflowBundle> {
  const errors: string[] = []
  const warnings: string[] = []
  let workflowMarkdown = ''
  try {
    workflowMarkdown = await readFile(join(directory, 'workflow.md'), 'utf8')
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    errors.push(`workflow: cannot read workflow.md: ${message}`)
  }
  const stepMarkdown: Record<string, string> = {}
  try {
    const entries = await readdir(join(directory, 'steps'), { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const slug = entry.name.slice(0, -3)
      if (slug.startsWith('.')) continue
      try {
        stepMarkdown[slug] = await readFile(join(directory, 'steps', entry.name), 'utf8')
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        errors.push(`step "${slug}": cannot read step file: ${message}`)
      }
    }
  } catch (error: unknown) {
    if (!errors.some(item => item.includes('cannot read workflow.md'))) {
      const message = error instanceof Error ? error.message : String(error)
      errors.push(`workflow: cannot read steps directory: ${message}`)
    }
  }
  const parsed = parseWorkflowBundle(workflowMarkdown, stepMarkdown, options)
  return {
    ...parsed,
    errors: [...errors, ...parsed.errors],
    warnings: [...warnings, ...parsed.warnings],
  }
}

/**
 * Build a graph definition from a parsed bundle without parse diagnostics.
 * @param bundle - parsed bundle.
 * @returns the JSON-serializable definition stored in run-start.
 */
export function definitionOf(bundle: GraphWorkflowBundle): GraphDefinition {
  return {
    name: bundle.name,
    description: bundle.description,
    start: bundle.start,
    maxEvents: bundle.maxEvents,
    steps: bundle.steps,
  }
}
