/** Anthropic OAuth settings page: sign-in controls and patcher configuration. */

import { useCallback, useId, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { SettingsForm, SettingsValueField, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SettingsFieldState, SettingsFormActions } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AnthropicOAuthModelView } from '@deepseek-ai/dsh-llm-anthropic-oauth/types'
import { OAuthControls } from './OAuthControls.tsx'
import { PATCHER_FIELDS, type AnthropicOAuthFace, type PatcherField } from './controller.ts'
import { PATCHER_FIELD_KEYS, PATCHER_GROUPS } from './fields.ts'
import type { AnthropicOAuthLocaleKey } from './locales.ts'
import css from './AnthropicOAuthPage.module.css'

type Translate = (key: AnthropicOAuthLocaleKey) => string

function supportLabel(t: Translate, value: boolean | null | undefined): string {
  if (value === true) return t('supported')
  if (value === false) return t('notSupported')
  return t('unknown')
}

function ModelDetails(props: { readonly t: Translate; readonly model: AnthropicOAuthModelView }): ReactNode {
  const { t, model } = props
  const caps = model.capabilities
  const context = model.contextWindow.toLocaleString()
  let source = t('unknown')
  if (model.contextWindowSource === 'api') source = t('reported')
  else if (model.contextWindowSource === 'fallback') source = t('estimated')
  const output = model.maxOutputTokens == null ? t('unknown') : model.maxOutputTokens.toLocaleString()
  const defaultOutput = model.defaultMaxOutputTokens === undefined
    ? t('unknown')
    : model.defaultMaxOutputTokens.toLocaleString()
  const thinking = (['adaptive', 'enabled', 'disabled', 'between_tools'] as const)
    .map(name => `${name}: ${supportLabel(t, caps?.thinking[name])}`).join(' · ')
  const effort = (['low', 'medium', 'high', 'xhigh', 'max'] as const)
    .map(name => `${name}: ${supportLabel(t, caps?.effort[name])}`).join(' · ')
  return (
    <li className={css.model}>
      <details>
        <summary className={css.modelName}>{model.label}</summary>
        <div className={css.muted}>{model.id}</div>
        <dl className={css.modelDetails}>
          <div><dt>{t('contextCapacity')}</dt><dd>{context} · {source}</dd></div>
          <div><dt>{t('defaultOutput')}</dt><dd>{defaultOutput}</dd></div>
          <div><dt>{t('maxOutput')}</dt><dd>{output}</dd></div>
          <div><dt>{t('thinkingTypes')}</dt><dd>{thinking}</dd></div>
          <div><dt>{t('effortLevels')}</dt><dd>{effort}</dd></div>
          <div><dt>{t('imageInput')}</dt><dd>{supportLabel(t, caps?.imageInput)}</dd></div>
          <div><dt>{t('pdfInput')}</dt><dd>{supportLabel(t, caps?.pdfInput)}</dd></div>
          <div><dt>{t('contextManagement')}</dt><dd>{supportLabel(t, caps?.contextManagement)}</dd></div>
        </dl>
      </details>
    </li>
  )
}

const BOOLEAN_FIELDS = new Set<PatcherField>(['patcher.enabled', 'patcher.addSessionId'])
const NUMBER_FIELDS = new Set<PatcherField>(['patcher.port', 'patcher.maxTools'])
const JSON_FIELDS = new Set<PatcherField>([
  'patcher.mcpAllow', 'patcher.nativeAllow', 'patcher.deny', 'patcher.rules', 'patcher.mcpServerNames',
])

function invalidLabel(t: Translate, field: PatcherField): string {
  if (NUMBER_FIELDS.has(field)) return t('invalidNumber')
  if (JSON_FIELDS.has(field)) return t('invalidJson')
  return t('invalidValue')
}

function ResetBadge(props: { t: Translate; disabled: boolean; onReset: () => void }): ReactNode {
  return (
    <span className={css.badges}>
      <Tag tone="neutral">{props.t('overridden')}</Tag>
      <button type="button" className={css.reset} disabled={props.disabled} onClick={props.onReset}>
        {props.t('reset')}
      </button>
    </span>
  )
}

function FieldShell(props: {
  id: string
  label: string
  reset: ReactNode
  children: ReactNode
  error?: ReactNode
  inline?: boolean
}): ReactNode {
  const head = props.inline === true
    ? <div className={css.booleanControl}>{props.reset}{props.children}</div>
    : props.reset
  return (
    <div className={css.field}>
      <div className={css.fieldHead}>
        <label className={css.label} htmlFor={props.id}>{props.label}</label>
        {head}
      </div>
      {props.inline === true ? null : props.children}
      {props.error}
    </div>
  )
}

function PatcherFieldRow(props: {
  readonly t: Translate
  readonly field: PatcherField
  readonly state: SettingsFieldState
  readonly disabled: boolean
  readonly actions: SettingsFormActions
}): ReactNode {
  const { t, field, state, disabled, actions } = props
  const id = useId()
  const label = t(PATCHER_FIELD_KEYS[field])
  const handleReset = useCallback(() => { actions.resetField(field) }, [actions, field])
  const handleEdit = useCallback((text: string) => { actions.edit(field, text) }, [actions, field])
  const handleBoolean = useCallback((next: boolean) => { actions.edit(field, next ? 'true' : 'false') }, [actions, field])
  const reset = state.overridden
    ? <ResetBadge t={t} disabled={disabled} onReset={handleReset} />
    : null
  if (BOOLEAN_FIELDS.has(field)) {
    return (
      <FieldShell id={id} label={label} reset={reset} inline>
        <Switch
          checked={state.text === 'true'}
          label={label}
          disabled={disabled}
          onChange={handleBoolean}
        />
      </FieldShell>
    )
  }
  if (field === 'patcher.toolPolicy') {
    return (
      <FieldShell
        id={id}
        label={label}
        reset={reset}
        error={state.invalid ? <p className={css.error}>{invalidLabel(t, field)}</p> : null}
      >
        <select
          id={id}
          className={css.select}
          value={state.text}
          disabled={disabled}
          aria-invalid={state.invalid}
          onChange={(event) => { actions.edit(field, event.target.value) }}
        >
          <option value="passthrough">{t('policyPassthrough')}</option>
          <option value="allowlist">{t('policyAllowlist')}</option>
          <option value="tool_search">{t('policyToolSearch')}</option>
        </select>
      </FieldShell>
    )
  }
  if (JSON_FIELDS.has(field)) {
    return (
      <FieldShell
        id={id}
        label={label}
        reset={reset}
        error={state.invalid ? <p className={css.error}>{invalidLabel(t, field)}</p> : null}
      >
        <textarea
          id={id}
          className={css.textarea}
          rows={Math.min(12, Math.max(3, state.text.split('\n').length))}
          value={state.text}
          disabled={disabled}
          aria-invalid={state.invalid}
          onChange={(event) => { actions.edit(field, event.target.value) }}
        />
      </FieldShell>
    )
  }
  return (
    <SettingsValueField
      id={id}
      label={label}
      hint=""
      numeric={NUMBER_FIELDS.has(field)}
      overriddenLabel={t('overridden')}
      resetLabel={t('reset')}
      invalidLabel={invalidLabel(t, field)}
      disabled={disabled}
      text={state.text}
      overridden={state.overridden}
      invalid={state.invalid}
      onEdit={handleEdit}
      onReset={handleReset}
    />
  )
}

/** Props for the Anthropic OAuth settings section. */
export type AnthropicOAuthPageProps = PropsRuntime<'settings.section'>
  & PropsLocale<'settings.anthropicOAuth'>
  & InjectFace<AnthropicOAuthFace>

/**
 * Render the Anthropic OAuth settings page.
 * @param props - locale copy, status/patcher hooks, and actions.
 * @returns settings section content.
 */
export function AnthropicOAuthPage(props: AnthropicOAuthPageProps): ReactNode {
  const { t } = props
  const statusState = props.useStatus(snapshot => snapshot)
  const patcher = props.usePatcher(snapshot => snapshot)
  const actions: SettingsFormActions = {
    edit: props.editField,
    resetField: props.resetField,
    save: props.save,
    discard: props.discard,
  }
  const disabled = !patcher.shell.writable || patcher.shell.saving
  return (
    <div className={css.page}>
      <h2 className={css.title}>{t('title')}</h2>
      <p className={css.description}>{t('description')}</p>
      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t('providerCardTitle')}</h3>
        <OAuthControls t={t} state={statusState} face={props} />
      </section>
      {statusState.status?.signedIn === true && statusState.status.models.length > 0 ? (
        <section className={css.section}>
          <h3 className={css.sectionTitle}>{t('modelDetails')}</h3>
          <p className={css.note}>{t('modelDetailsHint')}</p>
          <ul className={css.models}>
            {statusState.status.models.map(model => <ModelDetails key={model.id} t={t} model={model} />)}
          </ul>
        </section>
      ) : null}
      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t('sectionGeneral')}</h3>
        <p className={css.note}>{t('patcherSettingsHint')}</p>
        <SettingsForm
          labels={{
            unavailable: t('unavailable'),
            readOnly: t('readOnly'),
            saveFailed: t('saveFailed'),
            save: t('save'),
            saving: t('saving'),
          }}
          state={patcher.shell}
          onSave={props.save}
          onDiscard={props.discard}
        >
          {PATCHER_GROUPS.map(group => (
            <section key={group.headingKey} className={css.group}>
              <h4 className={css.groupTitle}>{t(group.headingKey)}</h4>
              {group.fields.map(field => (
                <PatcherFieldRow
                  key={field}
                  t={t}
                  field={field}
                  state={patcher.fields[field] ?? { text: '', overridden: false, invalid: false }}
                  disabled={disabled}
                  actions={actions}
                />
              ))}
            </section>
          ))}
        </SettingsForm>
      </section>
    </div>
  )
}

export { PATCHER_FIELDS }
