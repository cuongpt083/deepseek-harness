/**
 * Human command for one Session's advisor preset and mode. The command writes
 * the same durable `advisor/session` and `advisor/mode` events the service API
 * owns; it never changes the deployment-level Coworker settings.
 * @module @deepseek-ai/dsh-advisor/command
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands/types'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ResolvedAdvisorConfig } from './config.ts'
import type { AdvisorMode, AdvisorProjectionState } from './types.ts'

const USAGE = 'Usage: /advisor status | on [preset] | off | mode coding|brainstorm | preset <name|off|reset> | reset'

/** Service operations the command needs without importing the service class. */
export interface AdvisorCommandHost {
  /** Deployment-level resolved advisor configuration. */
  readonly config: ResolvedAdvisorConfig
  /**
   * Effective preset for one Session, including session overrides and the
   * deployment default.
   * @param session - Session whose preset is read.
   * @returns effective preset name; empty means disabled.
   */
  effectivePreset(session: Session): string
  /**
   * Whether the advisor is enabled for one Session.
   * @param session - Session whose effective preset is checked.
   * @returns true when a non-empty, non-off preset applies.
   */
  enabledFor(session: Session): boolean
  /**
   * Read boot-normalized state for one Session or Agent.
   * @param target - Session or Agent to read.
   * @returns current projected state.
   */
  stateOf(target: Session | Agent): AdvisorProjectionState
  /**
   * Write a per-Session preset/mode override event.
   * @param target - Session or Agent to update.
   * @param preset - preset name, `off`, or empty to inherit deployment config.
   * @param mode - coding or brainstorm.
   * @param reasoningEffort - optional effort override.
   * @returns updated projected state.
   */
  setSession(target: Session | Agent, preset: string, mode: AdvisorMode, reasoningEffort?: string): AdvisorProjectionState
  /**
   * Write a per-Session mode override event.
   * @param target - Session or Agent to update.
   * @param mode - coding or brainstorm.
   * @returns updated projected state.
   */
  setMode(target: Session | Agent, mode: AdvisorMode): AdvisorProjectionState
}

function textResult(kind: 'success' | 'error', text: string): CommandResult {
  return { kind, text }
}

function usageError(detail?: string): CommandResult {
  return textResult('error', detail === undefined ? USAGE : `${detail}\n${USAGE}`)
}

function splitVerb(input: string): readonly [string, string] {
  const trimmed = input.trim()
  const match = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(trimmed)
  if (match === null) return ['', '']
  return [match[1] ?? '', (match[2] ?? '').trim()]
}

function presetNames(config: ResolvedAdvisorConfig): string[] {
  return Object.keys(config.models).sort()
}

function presetList(config: ResolvedAdvisorConfig): string {
  const names = presetNames(config)
  return names.length === 0 ? '(none configured)' : names.join(', ')
}

function statusText(host: AdvisorCommandHost, agent: Agent): string {
  const state = host.stateOf(agent)
  const enabled = host.enabledFor(agent.session)
  const effective = host.effectivePreset(agent.session)
  const deployment = host.config.preset.length === 0 ? '(none)' : host.config.preset
  const preset = effective.length === 0 ? '(none)' : effective
  const mode = state.mode
  const effort = state.reasoningEffort ?? 'model default'
  return [
    `Advisor: ${enabled ? 'enabled' : 'disabled'} for this session.`,
    `Effective preset: ${preset} (deployment default: ${deployment}).`,
    `Mode: ${mode}.`,
    `Reasoning effort: ${effort}.`,
    `Configured presets: ${presetList(host.config)}.`,
  ].join('\n')
}

function enable(host: AdvisorCommandHost, agent: Agent, requested: string): CommandResult {
  const state = host.stateOf(agent)
  let preset = requested
  if (preset.length === 0) {
    if (state.preset.length > 0 && state.preset !== 'off' && Object.hasOwn(host.config.models, state.preset)) {
      preset = state.preset
    } else if (host.config.preset.length > 0 && host.config.preset !== 'off' && Object.hasOwn(host.config.models, host.config.preset)) {
      preset = host.config.preset
    } else {
      const names = presetNames(host.config)
      return textResult('error', names.length === 0
        ? 'No advisor model preset is configured. Add one in Settings → Coworker → Advisor, or run /advisor on <preset>.'
        : `No default advisor preset is configured. Run /advisor on <preset>. Available presets: ${names.join(', ')}.`)
    }
  }
  if (preset === 'off') return textResult('error', 'Use /advisor off to disable the advisor for this session.')
  if (!Object.hasOwn(host.config.models, preset)) {
    return textResult('error', `Unknown advisor preset "${preset}". Available presets: ${presetList(host.config)}.`)
  }
  host.setSession(agent, preset, state.mode, state.reasoningEffort)
  return textResult('success', `Advisor enabled for this session with preset "${preset}" in ${state.mode} mode.`)
}

function disable(host: AdvisorCommandHost, agent: Agent): CommandResult {
  const state = host.stateOf(agent)
  host.setSession(agent, 'off', state.mode, state.reasoningEffort)
  return textResult('success', 'Advisor disabled for this session.')
}

function setMode(host: AdvisorCommandHost, agent: Agent, mode: string): CommandResult {
  if (mode !== 'coding' && mode !== 'brainstorm') {
    return usageError(`Unknown advisor mode "${mode}". Use coding or brainstorm.`)
  }
  host.setMode(agent, mode)
  const enabled = host.enabledFor(agent.session)
  return textResult('success', `Advisor mode set to ${mode} for this session.${enabled ? '' : ' Advisor is currently disabled; run /advisor on [preset] to enable it.'}`)
}

function setPreset(host: AdvisorCommandHost, agent: Agent, name: string): CommandResult {
  if (name.length === 0) return usageError('A preset name, "off", or "reset" is required.')
  const state = host.stateOf(agent)
  if (name === 'reset') {
    host.setSession(agent, '', state.mode, state.reasoningEffort)
    return textResult('success', `Advisor preset override cleared; effective preset is ${host.effectivePreset(agent.session) || '(none)'}.`)
  }
  if (name === 'off') return disable(host, agent)
  if (!Object.hasOwn(host.config.models, name)) {
    return textResult('error', `Unknown advisor preset "${name}". Available presets: ${presetList(host.config)}.`)
  }
  host.setSession(agent, name, state.mode, state.reasoningEffort)
  return textResult('success', `Advisor preset set to "${name}" in ${state.mode} mode for this session.`)
}

function resetSession(host: AdvisorCommandHost, agent: Agent): CommandResult {
  host.setSession(agent, '', 'coding')
  return textResult('success', 'Advisor session overrides reset to deployment defaults.')
}

/**
 * Execute one `/advisor` command line against one calling Agent.
 * @param host - advisor operations exposed by the service.
 * @param agent - calling Agent and owning Session.
 * @param rawInput - text following `/advisor`, including separator whitespace.
 * @returns command result rendered by the chat UI.
 */
export function runAdvisorCommand(host: AdvisorCommandHost, agent: Agent, rawInput: string): CommandResult {
  const [verb, rest] = splitVerb(rawInput)
  switch (verb) {
    case '':
    case 'status':
      return textResult('success', statusText(host, agent))
    case 'help':
    case '?':
      return textResult('success', USAGE)
    case 'on':
      return enable(host, agent, rest)
    case 'off':
      if (rest.length > 0) return usageError('The off action takes no argument.')
      return disable(host, agent)
    case 'mode':
      return setMode(host, agent, rest)
    case 'preset':
      return setPreset(host, agent, rest)
    case 'reset':
      if (rest.length > 0) return usageError('The reset action takes no argument.')
      return resetSession(host, agent)
    default:
      return usageError(`Unknown /advisor action "${verb}".`)
  }
}

/**
 * Register `/advisor` while an optional commands service is mounted.
 * @param ctx - owning advisor plugin context.
 * @param host - advisor operations backing the command.
 */
export function installAdvisorCommand(ctx: Context, host: AdvisorCommandHost): void {
  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.effect(() => commandCtx.commands.register({
      name: 'advisor',
      description: 'Inspect or change this Session’s advisor preset and coding/brainstorm mode',
      input: { hint: 'status | on [preset] | off | mode coding|brainstorm | preset <name|off|reset> | reset' },
      recordInput: false,
      handler: ({ agent, rawInput }) => runAdvisorCommand(host, agent, rawInput),
    }), 'advisor: command')
  })
}
