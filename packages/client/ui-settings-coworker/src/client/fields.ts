/** Coworker settings tabs, groups, and field definitions. */

import type { CoworkerLocaleKey } from './locales.ts'

/** Input control kind for one settings field. */
export type FieldKind = 'text' | 'number' | 'boolean' | 'enum' | 'json' | 'nullableNumber' | 'modelPresets'

/** One editable field addressed by a path inside a Host namespace. */
export interface FieldSpec {
  /** Path segments inside the namespace section. */
  readonly path: readonly string[]
  /** Stable field key used by controller state and actions. */
  readonly key: string
  /** Input control kind. */
  readonly kind: FieldKind
  /** Locale key of the visible label. */
  readonly label: CoworkerLocaleKey
  /** Locale key of the one-line hint, when present. */
  readonly hint?: CoworkerLocaleKey
  /** Finite choices for enum controls. */
  readonly choices?: readonly string[]
}

/** One titled group of fields inside a namespace section. */
export interface FieldGroupSpec {
  /** Stable group id. */
  readonly id: string
  /** Locale key of the group title. */
  readonly title: CoworkerLocaleKey
  /** Fields rendered in order. */
  readonly fields: readonly FieldSpec[]
  /** Whether the group is collapsible as an advanced section. */
  readonly collapsible?: boolean
}

/** One namespace section rendered with its own save footer. */
export interface NamespaceSpec {
  /** Controller key and namespace id. */
  readonly key: NamespaceKey
  /** Host settings namespace id. */
  readonly namespace: string
  /** Locale key of the section title. */
  readonly title: CoworkerLocaleKey
  /** Locale key of a restart-required or activation note. */
  readonly note?: CoworkerLocaleKey
  /** Groups in display order. */
  readonly groups: readonly FieldGroupSpec[]
}

/** Keys of the six Host namespaces the Coworker page edits. */
export type NamespaceKey = 'advisor' | 'workflow' | 'toolWorkflow' | 'keepwarm' | 'wasted' | 'optimizer'

function field(path: readonly string[], kind: FieldKind, label: CoworkerLocaleKey, extra: Partial<FieldSpec> = {}): FieldSpec {
  return { path, key: path.join('.'), kind, label, ...extra }
}

const advisorModels = field(['models'], 'modelPresets', 'advisorModels', { hint: 'advisorModelsHint' })
const advisorPreset = field(['preset'], 'text', 'advisorPreset')
const advisorProfiles = field(['executor_profiles'], 'json', 'advisorExecutorProfiles', { hint: 'advisorExecutorProfilesHint' })

const advisorGroups: readonly FieldGroupSpec[] = [
  {
    id: 'models', title: 'advisorGroupModels', fields: [
      advisorPreset,
      advisorModels,
    ],
  },
  {
    id: 'policy', title: 'advisorGroupPolicy', fields: [
      field(['review_policy'], 'enum', 'advisorReviewPolicy', { choices: ['legacy', 'evidence'] }),
      field(['max_uses'], 'number', 'advisorMaxUses'),
      field(['max_per_turn'], 'number', 'advisorMaxPerTurn'),
      field(['first_consult_gap'], 'number', 'advisorFirstConsultGap'),
      field(['reconsult_gap'], 'number', 'advisorReconsultGap'),
      field(['ledger'], 'boolean', 'advisorLedger'),
      field(['checkpoint_files'], 'number', 'advisorCheckpointFiles'),
      field(['commit_gate'], 'boolean', 'advisorCommitGate'),
      field(['refill_steps'], 'number', 'advisorRefillSteps'),
      field(['turn_refill_steps'], 'number', 'advisorTurnRefillSteps'),
      field(['review_nudge'], 'boolean', 'advisorReviewNudge'),
      field(['discussion_gate'], 'enum', 'advisorDiscussionGate', { choices: ['off', 'brainstorm', 'always'] }),
      field(['discussion_min_chars'], 'number', 'advisorDiscussionMinChars'),
      field(['stuck_detection'], 'boolean', 'advisorStuckDetection'),
      field(['mid_run_checkpoints'], 'boolean', 'advisorMidRunCheckpoints'),
      field(['goal_complete_gate'], 'boolean', 'advisorGoalCompleteGate'),
    ],
  },
  {
    id: 'evidence', title: 'advisorGroupEvidence', collapsible: true, fields: [
      field(['evidence_pack'], 'boolean', 'advisorEvidencePack'),
      field(['output_template'], 'boolean', 'advisorOutputTemplate'),
      field(['done_gate_done_when'], 'boolean', 'advisorDoneGateDoneWhen'),
      field(['max_tokens'], 'number', 'advisorMaxTokens'),
      field(['timeout_seconds'], 'number', 'advisorTimeoutSeconds'),
      field(['consult_failure_threshold'], 'number', 'advisorConsultFailureThreshold'),
      field(['consult_model_lock_seconds'], 'number', 'advisorConsultModelLockSeconds'),
      field(['consult_transcript_max_chars'], 'number', 'advisorConsultTranscriptMaxChars'),
      field(['consult_tool_result_max_chars'], 'number', 'advisorConsultToolResultMaxChars'),
      field(['consult_tool_result_head_chars'], 'number', 'advisorConsultToolResultHeadChars'),
      field(['consult_tool_result_tail_chars'], 'number', 'advisorConsultToolResultTailChars'),
      field(['consult_tool_args_max_chars'], 'number', 'advisorConsultToolArgsMaxChars'),
      field(['consult_insufficient_context_min_chars'], 'number', 'advisorConsultInsufficientContextMinChars'),
      field(['consult_insufficient_context_min_results'], 'number', 'advisorConsultInsufficientContextMinResults'),
      field(['evidence_total_max_chars'], 'number', 'advisorEvidenceTotalMaxChars'),
      field(['evidence_git_status_max_chars'], 'number', 'advisorEvidenceGitStatusMaxChars'),
      field(['evidence_diff_file_max_chars'], 'number', 'advisorEvidenceDiffFileMaxChars'),
      field(['evidence_diff_file_count'], 'number', 'advisorEvidenceDiffFileCount'),
      field(['evidence_user_file_count'], 'number', 'advisorEvidenceUserFileCount'),
      field(['evidence_user_file_max_chars'], 'number', 'advisorEvidenceUserFileMaxChars'),
      field(['evidence_user_files_total_max_chars'], 'number', 'advisorEvidenceUserFilesTotalMaxChars'),
      field(['evidence_command_timeout_seconds'], 'number', 'advisorEvidenceCommandTimeoutSeconds'),
      field(['evidence_verify_command_count'], 'number', 'advisorEvidenceVerifyCommandCount'),
      field(['evidence_verify_tail_lines'], 'number', 'advisorEvidenceVerifyTailLines'),
      field(['evidence_manifest_max_paths'], 'number', 'advisorEvidenceManifestMaxPaths'),
    ],
  },
  {
    id: 'advanced', title: 'advisorGroupAdvanced', collapsible: true, fields: [advisorProfiles],
  },
]

const distillGroups: readonly FieldGroupSpec[] = [
  {
    id: 'distill', title: 'workflowGroupDistill', fields: [
      field(['distill', 'maxSessions'], 'number', 'distillMaxSessions'),
      field(['distill', 'maxTokens'], 'number', 'distillMaxTokens'),
      field(['distill', 'timeoutSeconds'], 'number', 'distillTimeoutSeconds'),
      field(['distill', 'transcriptMaxChars'], 'number', 'distillTranscriptMaxChars'),
      field(['distill', 'perSessionMinChars'], 'number', 'distillPerSessionMinChars'),
      field(['distill', 'toolArgsMaxChars'], 'number', 'distillToolArgsMaxChars'),
      field(['distill', 'toolResultMaxChars'], 'number', 'distillToolResultMaxChars'),
      field(['distill', 'toolResultHeadChars'], 'number', 'distillToolResultHeadChars'),
      field(['distill', 'toolResultTailChars'], 'number', 'distillToolResultTailChars'),
      field(['distill', 'maxAttempts'], 'number', 'distillMaxAttempts'),
      field(['distill', 'maxSlugLength'], 'number', 'distillMaxSlugLength'),
      field(['distill', 'wastedIdsLimit'], 'number', 'distillWastedIdsLimit'),
    ],
  },
]

const keepwarmGroups: readonly FieldGroupSpec[] = [
  {
    id: 'runner', title: 'keepwarmGroupRunner', fields: [
      field(['enabled'], 'boolean', 'keepwarmEnabled'),
      field(['strategy'], 'enum', 'keepwarmStrategy', { choices: ['ping', 'ttl1h'] }),
      field(['window_minutes'], 'number', 'keepwarmWindowMinutes'),
      field(['max_pings'], 'number', 'keepwarmMaxPings'),
      field(['lead_seconds'], 'number', 'keepwarmLeadSeconds'),
      field(['tick_seconds'], 'number', 'keepwarmTickSeconds'),
      field(['ttl_override_seconds'], 'nullableNumber', 'keepwarmTtlOverrideSeconds'),
    ],
  },
  {
    id: 'policy', title: 'keepwarmGroupPolicy', fields: [
      field(['route_families'], 'json', 'keepwarmRouteFamilies', { hint: 'keepwarmMapHint' }),
      field(['family_policies'], 'json', 'keepwarmFamilyPolicies', { hint: 'keepwarmFamilyPoliciesHint' }),
    ],
  },
  {
    id: 'failure', title: 'keepwarmGroupFailure', fields: [
      field(['failure_threshold'], 'number', 'keepwarmFailureThreshold'),
      field(['failure_window_seconds'], 'number', 'keepwarmFailureWindowSeconds'),
    ],
  },
]

const wastedGroups: readonly FieldGroupSpec[] = [
  {
    id: 'wasted', title: 'contextGroupWasted', fields: [
      field(['maxIds'], 'number', 'wastedMaxIds'),
      field(['cold_after_seconds'], 'number', 'wastedColdAfterSeconds'),
      field(['drop_pair'], 'boolean', 'wastedDropPair'),
    ],
  },
]

const optimizerGroups: readonly FieldGroupSpec[] = [
  {
    id: 'optimizer', title: 'contextGroupOptimizer', fields: [
      field(['enabled'], 'boolean', 'optimizerEnabled'),
      field(['optimize'], 'boolean', 'optimizerOptimize'),
    ],
  },
  {
    id: 'trim', title: 'contextGroupTrim', fields: [
      field(['trim', 'enabled'], 'boolean', 'optimizerTrimEnabled'),
      field(['trim', 'max_turns'], 'number', 'optimizerTrimMaxTurns'),
    ],
  },
  {
    id: 'pruning', title: 'contextGroupPruning', fields: [
      field(['pruning', 'enabled'], 'boolean', 'optimizerPruningEnabled'),
      field(['pruning', 'keep_last_assistants'], 'number', 'optimizerPruningKeepLastAssistants'),
      field(['pruning', 'soft_trim_ratio'], 'number', 'optimizerPruningSoftTrimRatio'),
      field(['pruning', 'hard_clear_ratio'], 'number', 'optimizerPruningHardClearRatio'),
      field(['pruning', 'min_prunable_tool_chars'], 'number', 'optimizerPruningMinPrunableToolChars'),
    ],
  },
  {
    id: 'freeze', title: 'contextGroupFreeze', fields: [
      field(['freeze_system_prompt'], 'boolean', 'optimizerFreezeSystemPrompt'),
      field(['freeze_max_hold_minutes'], 'number', 'optimizerFreezeMaxHoldMinutes'),
      field(['cache_ttl_seconds'], 'nullableNumber', 'optimizerCacheTtlSeconds'),
    ],
  },
]

/** Namespace sections the Coworker page renders in its four tabs. */
export const NAMESPACE_SPECS: Readonly<Record<NamespaceKey, NamespaceSpec>> = {
  advisor: {
    key: 'advisor', namespace: 'advisor', title: 'advisorSectionTitle', groups: advisorGroups,
  },
  workflow: {
    key: 'workflow', namespace: 'graph-workflow', title: 'workflowSectionTitle', note: 'workflowRestartNote',
    groups: [
      {
        id: 'limits', title: 'workflowGroupLimits', fields: [
          field(['workflowsRoot'], 'text', 'workflowWorkflowsRoot'),
          field(['maxTurns'], 'number', 'workflowMaxTurns'),
          field(['maxRejections'], 'number', 'workflowMaxRejections'),
          field(['strict'], 'boolean', 'workflowStrict'),
          field(['defaultMaxEvents'], 'number', 'workflowDefaultMaxEvents'),
          field(['defaultMaxAttempts'], 'number', 'workflowDefaultMaxAttempts'),
          field(['defaultStepTimeoutSeconds'], 'number', 'workflowDefaultStepTimeoutSeconds'),
          field(['skillBundleSubdir'], 'text', 'workflowSkillBundleSubdir'),
        ],
      },
      ...distillGroups,
    ],
  },
  toolWorkflow: {
    key: 'toolWorkflow', namespace: 'tool-graph-workflow', title: 'toolWorkflowSectionTitle', note: 'toolWorkflowRestartNote',
    groups: [
      {
        id: 'tool', title: 'toolWorkflowGroup', fields: [
          field(['maxResultChars'], 'number', 'toolWorkflowMaxResultChars'),
        ],
      },
    ],
  },
  keepwarm: {
    key: 'keepwarm', namespace: 'cache-keepwarm', title: 'keepwarmSectionTitle', note: 'keepwarmRestartNote',
    groups: keepwarmGroups,
  },
  wasted: {
    key: 'wasted', namespace: 'context-wasted', title: 'wastedSectionTitle', note: 'wastedRestartNote',
    groups: wastedGroups,
  },
  optimizer: {
    key: 'optimizer', namespace: 'context-optimizer', title: 'optimizerSectionTitle',
    groups: optimizerGroups,
  },
}


/** Tab keys and their locale labels, in display order. */
export const COWORKER_TAB_SPECS = [
  { key: 'advisor', label: 'tabAdvisor', namespaces: ['advisor'] },
  { key: 'workflow', label: 'tabWorkflow', namespaces: ['workflow', 'toolWorkflow'] },
  { key: 'keepwarm', label: 'tabKeepwarm', namespaces: ['keepwarm'] },
  { key: 'context', label: 'tabContext', namespaces: ['wasted', 'optimizer'] },
] as const satisfies readonly {
  key: string
  label: CoworkerLocaleKey
  namespaces: readonly NamespaceKey[]
}[]

/** Locale key of each field validation failure code. */
export const FIELD_ERROR_KEYS = {
  invalidNumber: 'invalidNumber',
  invalidJson: 'invalidJson',
  invalidObject: 'invalidObject',
  invalidValue: 'invalidValue',
  modelNameRequired: 'modelNameRequired',
  modelNameDuplicate: 'modelNameDuplicate',
  modelRouteRequired: 'modelRouteRequired',
} as const satisfies Record<string, CoworkerLocaleKey>

/** Namespace keys in registration order. */
export const NAMESPACE_KEYS: readonly NamespaceKey[] = ['advisor', 'workflow', 'toolWorkflow', 'keepwarm', 'wasted', 'optimizer']

/** Host namespace ids watched by the page. */
export const COWORKER_NAMESPACES: readonly string[] = NAMESPACE_KEYS.map(key => NAMESPACE_SPECS[key].namespace)
