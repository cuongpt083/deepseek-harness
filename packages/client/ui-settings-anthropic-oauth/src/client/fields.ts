/** Patcher field metadata shared by the Anthropic OAuth settings page. */

import type { PatcherField } from './controller.ts'
import type { AnthropicOAuthLocaleKey } from './locales.ts'

/** Locale key for each patcher field label. */
export const PATCHER_FIELD_KEYS: Record<PatcherField, AnthropicOAuthLocaleKey> = {
  proxy: 'proxy',
  'patcher.enabled': 'enabled',
  'patcher.port': 'port',
  'patcher.targetBaseUrl': 'targetBaseUrl',
  'patcher.claudeCodeVersion': 'claudeCodeVersion',
  'patcher.attributionTemplate': 'attributionTemplate',
  'patcher.identityText': 'identityText',
  'patcher.addSessionId': 'addSessionId',
  'patcher.toolPolicy': 'toolPolicy',
  'patcher.mcpAllow': 'mcpAllow',
  'patcher.nativeAllow': 'nativeAllow',
  'patcher.deny': 'deny',
  'patcher.maxTools': 'maxTools',
  'patcher.rules': 'rules',
  'patcher.mcpServerNames': 'mcpServerNames',
}

/** Patcher field groups rendered on the settings page. */
export const PATCHER_GROUPS: readonly {
  readonly headingKey: AnthropicOAuthLocaleKey
  readonly fields: readonly PatcherField[]
}[] = [
  { headingKey: 'sectionGeneral', fields: ['proxy', 'patcher.enabled', 'patcher.port', 'patcher.targetBaseUrl'] },
  { headingKey: 'sectionHeaders', fields: ['patcher.claudeCodeVersion', 'patcher.attributionTemplate', 'patcher.identityText', 'patcher.addSessionId'] },
  { headingKey: 'sectionPolicy', fields: ['patcher.toolPolicy', 'patcher.mcpAllow', 'patcher.nativeAllow', 'patcher.deny', 'patcher.maxTools'] },
  { headingKey: 'sectionRules', fields: ['patcher.rules', 'patcher.mcpServerNames'] },
]
