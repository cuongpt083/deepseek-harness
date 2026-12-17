/**
 * Workspace and skill bundle registry: ref parsing, resolution precedence,
 * listing (including broken bundles), and unique run id minting.
 *
 * @module @deepseek-ai/dsh-graph-workflow/registry
 */

import { randomUUID } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SkillRegistry, SkillSummary } from '@deepseek-ai/dsh-skill'
import { GraphWorkflowError } from './error.ts'
import { loadWorkflowBundle } from './format.ts'
import type { GraphWorkflowBundle } from './types.ts'

/** Parsed bundle reference. */
export type GraphBundleRef =
  | { readonly kind: 'workspace'; readonly slug: string }
  | { readonly kind: 'skill'; readonly skill: string; readonly slug: string }

/** One listed bundle, preserving broken entries with their validation errors. */
export interface GraphWorkflowListing {
  /** Canonical ref (`<slug>` or `skill:<skill>/<slug>`). */
  readonly ref: string
  /** Bundle slug. */
  readonly slug: string
  /** Owning source. */
  readonly source: 'workspace' | 'skill'
  /** Skill name for a skill bundle. */
  readonly skill?: string
  /** Absolute bundle directory. */
  readonly dir: string
  /** Workflow display name. */
  readonly name: string
  /** Optional workflow description. */
  readonly description: string
  /** Whether the bundle has no blocking parse/validation errors. */
  readonly valid: boolean
  /** Blocking validation errors. */
  readonly errors: readonly string[]
  /** Non-blocking warnings. */
  readonly warnings: readonly string[]
}

/** Resolved bundle ready for execution. */
export interface ResolvedGraphWorkflow {
  /** Canonical ref. */
  readonly ref: string
  /** Absolute bundle directory. */
  readonly dir: string
  /** Bundle slug. */
  readonly slug: string
  /** Validated bundle. */
  readonly bundle: GraphWorkflowBundle
}

/** Registry lookup options derived from service configuration and Session context. */
export interface GraphRegistryOptions {
  /** Absolute Session workspace root. */
  readonly cwd: string
  /** Optional scope used for skill layer selection. */
  readonly scope?: Agent | undefined
  /** Skill registry when mounted. */
  readonly skills?: Pick<SkillRegistry, 'list' | 'get'> | undefined
  /** Relative bundle root under the workspace. */
  readonly workflowsRoot: string
  /** Relative workflow subdirectory inside a skill. */
  readonly skillBundleSubdir: string
  /** Strict validation mode. */
  readonly strict: boolean
  /** Default `max_events` for bundles without one. */
  readonly defaultMaxEvents: number
  /** Default `max_attempts` for steps without one. */
  readonly defaultMaxAttempts: number
}

/** Whether a path segment is safe as a visible bundle/skill slug. */
function isVisibleSegment(value: string): boolean {
  if (value.length === 0 || value.startsWith('.')) return false
  if (value.includes('/') || value.includes('\\') || value.includes('\0')) return false
  if (value.includes('..')) return false
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value)
}

/**
 * Parse and validate a bundle ref.
 * @param ref - `<slug>` or `skill:<skill>/<slug>`.
 * @returns parsed ref.
 * @throws GraphWorkflowError with code `bad_ref` when malformed or hidden.
 */
export function parseGraphRef(ref: string): GraphBundleRef {
  const trimmed = ref.trim()
  if (trimmed.length === 0) {
    throw new GraphWorkflowError('bad_ref: workflow ref must not be empty', 'bad_ref')
  }
  if (trimmed.startsWith('skill:')) {
    const rest = trimmed.slice('skill:'.length)
    const parts = rest.split('/')
    if (parts.length !== 2) {
      throw new GraphWorkflowError(`bad_ref: skill ref must be "skill:<skill>/<slug>": ${JSON.stringify(ref)}`, 'bad_ref')
    }
    const skill = parts[0] ?? ''
    const slug = parts[1] ?? ''
    if (!isVisibleSegment(skill) || !isVisibleSegment(slug)) {
      throw new GraphWorkflowError(`bad_ref: invalid or hidden workflow ref: ${JSON.stringify(ref)}`, 'bad_ref')
    }
    return { kind: 'skill', skill, slug }
  }
  if (!isVisibleSegment(trimmed)) {
    throw new GraphWorkflowError(`bad_ref: invalid or hidden workflow ref: ${JSON.stringify(ref)}`, 'bad_ref')
  }
  return { kind: 'workspace', slug: trimmed }
}

/**
 * Format a ref from its parsed identity.
 * @param ref - parsed bundle reference.
 * @returns canonical ref string.
 */
export function formatGraphRef(ref: GraphBundleRef): string {
  return ref.kind === 'workspace' ? ref.slug : `skill:${ref.skill}/${ref.slug}`
}

/** Resolve the absolute workspace bundle root. */
function workspaceWorkflowsDirectory(options: GraphRegistryOptions): string {
  return resolve(options.cwd, options.workflowsRoot)
}

/** Resolve the skill's bundle subdirectory when the skill has an instruction path. */
function skillBundleDirectory(path: string | undefined, subdir: string): string | undefined {
  if (path === undefined || path.length === 0) return undefined
  return join(dirname(path), subdir)
}

/** Whether a path exists as a directory. */
async function isDirectory(path: string): Promise<boolean> {
  try {
    const info = await stat(path)
    return info.isDirectory()
  } catch (error: unknown) {
    void error
    return false
  }
}

/** Options used while loading one bundle. */
function loadOptions(options: GraphRegistryOptions, slug: string) {
  return {
    slug,
    strict: options.strict,
    defaultMaxEvents: options.defaultMaxEvents,
    defaultMaxAttempts: options.defaultMaxAttempts,
  }
}

/**
 * Resolve one bundle ref against workspace and skill sources.
 * @param ref - canonical or user-supplied workflow ref.
 * @param options - registry lookup options.
 * @returns the resolved directory and validated bundle.
 * @throws GraphWorkflowError with `bad_ref`, `not_found`, or `bundle_invalid`.
 */
export async function resolveGraphWorkflow(
  ref: string,
  options: GraphRegistryOptions,
): Promise<ResolvedGraphWorkflow> {
  const parsed = parseGraphRef(ref)
  let directory: string | undefined
  if (parsed.kind === 'workspace') {
    const workspaceDirectory = join(workspaceWorkflowsDirectory(options), parsed.slug)
    shouldResolve: {
      if (await isDirectory(workspaceDirectory)) {
        directory = workspaceDirectory
        break shouldResolve
      }
      if (options.skills === undefined) break shouldResolve
      const summaries = await options.skills.list({
        cwd: options.cwd,
        ...options.scope === undefined ? {} : { scope: options.scope },
      })
      for (const summary of [...summaries].sort((left, right) => left.name.localeCompare(right.name))) {
        const base = skillBundleDirectory(summary.path, options.skillBundleSubdir)
        if (base === undefined) continue
        const candidate = join(base, parsed.slug)
        if (await isDirectory(candidate)) {
          directory = candidate
          break
        }
      }
    }
  } else {
    if (options.skills === undefined) {
      throw new GraphWorkflowError(`not_found: workflow ${JSON.stringify(ref)} not found`, 'not_found')
    }
    const skill = await options.skills.get(parsed.skill, {
      cwd: options.cwd,
      ...options.scope === undefined ? {} : { scope: options.scope },
    })
    if (skill === undefined) {
      throw new GraphWorkflowError(`not_found: workflow ${JSON.stringify(ref)} not found`, 'not_found')
    }
    const base = skillBundleDirectory(skill.path, options.skillBundleSubdir)
    if (base === undefined) {
      throw new GraphWorkflowError(`not_found: workflow ${JSON.stringify(ref)} not found`, 'not_found')
    }
    directory = join(base, parsed.slug)
  }
  if (directory === undefined) {
    throw new GraphWorkflowError(`not_found: workflow ${JSON.stringify(ref)} not found`, 'not_found')
  }
  if (!(await isDirectory(directory))) {
    throw new GraphWorkflowError(`not_found: workflow ${JSON.stringify(ref)} not found`, 'not_found')
  }
  const bundle = await loadWorkflowBundle(directory, loadOptions(options, parsed.slug))
  if (bundle.errors.length > 0) {
    throw new GraphWorkflowError(
      `bundle_invalid: ${bundle.errors.join('; ')}`,
      'bundle_invalid',
    )
  }
  return { ref: formatGraphRef(parsed), dir: directory, slug: parsed.slug, bundle }
}

/** List visible bundle directories under a root, preserving broken entries. */
async function listUnder(
  root: string,
  options: GraphRegistryOptions,
  source: 'workspace' | 'skill',
  skill?: string,
): Promise<GraphWorkflowListing[]> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error: unknown) {
    void error
    return []
  }
  const listings: GraphWorkflowListing[] = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    if (!isVisibleSegment(entry.name)) continue
    const dir = join(root, entry.name)
    const bundle = await loadWorkflowBundle(dir, loadOptions(options, entry.name))
    listings.push({
      ref: source === 'skill' ? `skill:${skill ?? ''}/${entry.name}` : entry.name,
      slug: entry.name,
      source,
      ...skill === undefined ? {} : { skill },
      dir,
      name: bundle.name,
      description: bundle.description,
      valid: bundle.errors.length === 0,
      errors: bundle.errors,
      warnings: bundle.warnings,
    })
  }
  return listings
}

/**
 * List workspace bundles followed by skill bundles. Broken bundles remain
 * listed with their errors; hidden directories are skipped.
 * @param options - registry lookup options.
 * @returns ordered bundle listings.
 */
export async function listGraphWorkflows(options: GraphRegistryOptions): Promise<GraphWorkflowListing[]> {
  const workspace = await listUnder(workspaceWorkflowsDirectory(options), options, 'workspace')
  const skills: GraphWorkflowListing[] = []
  if (options.skills !== undefined) {
    let summaries: SkillSummary[] = []
    try {
      summaries = await options.skills.list({
        cwd: options.cwd,
        ...options.scope === undefined ? {} : { scope: options.scope },
      })
    } catch (error: unknown) {
      void error
      summaries = []
    }
    for (const summary of summaries) {
      const base = skillBundleDirectory(summary.path, options.skillBundleSubdir)
      if (base === undefined) continue
      skills.push(...await listUnder(base, options, 'skill', summary.name))
    }
  }
  return [...workspace, ...skills]
}

/**
 * Mint a run id that is unique across concurrent starts and processes.
 * @returns a fresh run id string.
 */
export function mintGraphRunId(): string {
  return `${Date.now()}-${process.pid}-${randomUUID()}`
}

/**
 * Extract a bundle slug from a directory path and return a display name.
 * @param dir - absolute bundle directory.
 * @returns the basename.
 */
export function slugOfDirectory(dir: string): string {
  const parts = dir.split(/[\\/]/u).filter(part => part.length > 0)
  return parts.at(-1) ?? ''
}
