/** Coworker settings page: four tabs over six Host settings namespaces. */

import { useCallback, useId, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { SettingsForm, SettingsValueField, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CoworkerLocaleKey } from './locales.ts'
import type { CoworkerPageFace } from './coworker-controller.ts'
import type { NamespaceFormState, FieldState, FieldEditValue } from './form-controller.ts'
import { COWORKER_TAB_SPECS, FIELD_ERROR_KEYS, NAMESPACE_SPECS, type FieldGroupSpec, type FieldSpec, type NamespaceKey } from './fields.ts'
import { ModelPresetsField } from './ModelPresetsField.tsx'
import type { ModelCatalogState } from './model-catalog.ts'
import css from './CoworkerPage.module.css'

/** Framework-derived props for the Coworker settings section. */
export type CoworkerPageProps = PropsRuntime<'settings.section'>
  & PropsLocale<'settings.coworker'>
  & InjectFace<CoworkerPageFace>

type TabKey = 'advisor' | 'workflow' | 'keepwarm' | 'context'

const TABS: readonly { key: TabKey; label: CoworkerLocaleKey; namespaces: readonly NamespaceKey[] }[] = COWORKER_TAB_SPECS

function fieldHint(t: CoworkerPageProps['t'], field: FieldSpec): string {
  return field.hint === undefined ? '' : t(field.hint)
}

/** Render one editable field row. */
function FieldRow(props: {
  t: CoworkerPageProps['t']
  fieldKey: string
  field: FieldSpec
  state: FieldState
  catalog: ModelCatalogState
  disabled: boolean
  edit: (field: string, value: FieldEditValue) => void
  reset: (field: string) => void
  retryCatalog: () => void
}) {
  const { t, field, state, disabled } = props
  const id = useId()
  const handleEdit = useCallback(
    (value: FieldEditValue) => { props.edit(props.fieldKey, value) },
    [props.edit, props.fieldKey],
  )
  const handleReset = useCallback(() => { props.reset(props.fieldKey) }, [props.reset, props.fieldKey])
  const handleBoolean = useCallback((next: boolean) => { handleEdit(next) }, [handleEdit])
  const handleText = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement | HTMLSelectElement>) => { handleEdit(event.target.value) },
    [handleEdit],
  )
  const label = t(field.label)
  const hint = fieldHint(t, field)
  const invalidLabel = t(FIELD_ERROR_KEYS[state.errorCode ?? 'invalidValue'])
  const invalidText = state.errorDetail === undefined ? invalidLabel : `${invalidLabel} ${state.errorDetail}`
  let message: ReactNode = null
  if (state.invalid) message = <p className={css.invalid} role="status">{invalidText}</p>
  else if (hint.length > 0) message = <p className={css.hint}>{hint}</p>
  const resetControl = state.overridden
    ? (
      <span className={css.badges}>
        <Tag tone="neutral">{t('overridden')}</Tag>
        <button type="button" className={css.reset} disabled={disabled} onClick={handleReset}>
          {t('reset')}
        </button>
      </span>
    )
    : null
  if (state.kind === 'boolean') {
    return (
      <div className={css.field}>
        <div className={css.fieldHead}>
          <label className={css.label} htmlFor={id}>{label}</label>
          <div className={css.booleanControl}>
            {resetControl}
            <Switch checked={state.checked} label={label} disabled={disabled}
              onChange={handleBoolean} />
          </div>
        </div>
        {hint.length > 0 ? <p className={css.hint}>{hint}</p> : null}
      </div>
    )
  }
  if (state.kind === 'json') {
    return (
      <div className={css.field}>
        <div className={css.fieldHead}>
          <label className={css.label} htmlFor={id}>{label}</label>
          {resetControl}
        </div>
        <textarea
          id={id}
          className={css.textarea}
          rows={Math.min(10, Math.max(3, state.text.split('\n').length))}
          value={state.text}
          disabled={disabled}
          aria-invalid={state.invalid}
          onChange={handleText}
        />
        {message}
      </div>
    )
  }
  if (state.kind === 'modelPresets') {
    const labelId = `${id}-label`
    return (
      <div className={css.field}>
        <div className={css.fieldHead}>
          <span id={labelId} className={css.label}>{label}</span>
          {resetControl}
        </div>
        <ModelPresetsField
          t={t}
          labelledBy={labelId}
          rows={state.modelPresets ?? []}
          catalog={props.catalog}
          disabled={disabled}
          onChange={handleEdit}
          onRetry={props.retryCatalog}
        />
        {message}
      </div>
    )
  }
  if (state.kind === 'enum') {
    return (
      <div className={css.field}>
        <div className={css.fieldHead}>
          <label className={css.label} htmlFor={id}>{label}</label>
          {resetControl}
        </div>
        <select
          id={id}
          className={css.select}
          value={state.text}
          disabled={disabled}
          aria-invalid={state.invalid}
          onChange={handleText}
        >
          {(field.choices ?? []).map(choice => <option key={choice} value={choice}>{choice}</option>)}
        </select>
        {message}
      </div>
    )
  }
  return (
    <SettingsValueField
      id={id}
      label={label}
      hint={hint}
      numeric={state.kind === 'number' || state.kind === 'nullableNumber'}
      overriddenLabel={t('overridden')}
      resetLabel={t('reset')}
      invalidLabel={invalidLabel}
      disabled={disabled}
      text={state.text}
      overridden={state.overridden}
      invalid={state.invalid}
      onEdit={handleEdit}
      onReset={handleReset}
    />
  )
}

/** Render one field group, optionally collapsed as an advanced section. */
function FieldGroup(props: {
  t: CoworkerPageProps['t']
  group: FieldGroupSpec
  state: NamespaceFormState
  catalog: ModelCatalogState
  disabled: boolean
  edit: (field: string, value: FieldEditValue) => void
  reset: (field: string) => void
  retryCatalog: () => void
}) {
  const { t, group, state, disabled } = props
  const headingId = useId()
  const fields: ReactNode = group.fields.map(field => (
    <FieldRow
      key={field.key}
      t={t}
      fieldKey={field.key}
      field={field}
      state={state.fields[field.key] ?? {
        kind: field.kind, text: '', checked: false, overridden: false, dirty: false, invalid: false,
      }}
      catalog={props.catalog}
      disabled={disabled}
      edit={props.edit}
      reset={props.reset}
      retryCatalog={props.retryCatalog}
    />
  ))
  if (group.collapsible === true) {
    return (
      <details className={css.collapsible}>
        <summary className={css.summary}>{t(group.title)}</summary>
        <div className={css.groupBody}>{fields}</div>
      </details>
    )
  }
  return (
    <section className={css.group} aria-labelledby={headingId}>
      <h4 className={css.groupTitle} id={headingId}>{t(group.title)}</h4>
      <div className={css.groupBody}>{fields}</div>
    </section>
  )
}

/** Render one namespace section with its own save footer. */
function NamespaceSection(props: {
  t: CoworkerPageProps['t']
  namespaceKey: NamespaceKey
  state: NamespaceFormState
  catalog: ModelCatalogState
  face: Pick<CoworkerPageFace, 'edit' | 'reset' | 'save' | 'discard' | 'reload' | 'retryModelCatalog'>
}) {
  const { t, namespaceKey, state, catalog, face } = props
  const spec = NAMESPACE_SPECS[namespaceKey]
  const headingId = useId()
  const onSave = useCallback(() => { face.save(namespaceKey) }, [face, namespaceKey])
  const onDiscard = useCallback(() => { face.discard(namespaceKey) }, [face, namespaceKey])
  const onReload = useCallback(() => { face.reload(namespaceKey) }, [face, namespaceKey])
  const onEdit = useCallback((field: string, value: FieldEditValue) => { face.edit(namespaceKey, field, value) }, [face, namespaceKey])
  const onReset = useCallback((field: string) => { face.reset(namespaceKey, field) }, [face, namespaceKey])
  if (state.status === 'loading') {
    return (
      <section className={css.section} aria-labelledby={headingId}>
        <h3 className={css.sectionTitle} id={headingId}>{t(spec.title)}</h3>
        <p className={css.status}>…</p>
      </section>
    )
  }
  if (state.status === 'unavailable') {
    return (
      <section className={css.section} aria-labelledby={headingId}>
        <h3 className={css.sectionTitle} id={headingId}>{t(spec.title)}</h3>
        <p className={css.unavailable} role="status">{t('unavailableTab')}</p>
      </section>
    )
  }
  const disabled = !state.writable || state.saving
  return (
    <section className={css.section} aria-labelledby={headingId}>
      <h3 className={css.sectionTitle} id={headingId}>{t(spec.title)}</h3>
      {spec.note === undefined ? null : <p className={css.note}>{t(spec.note)}</p>}
      <SettingsForm
        labels={{
          unavailable: t('unavailable'),
          readOnly: t('readOnly'),
          saveFailed: t('saveFailed'),
          save: t('save'),
          saving: t('saving'),
        }}
        state={state}
        onSave={onSave}
        onDiscard={onDiscard}
      >
        {state.conflicted
          ? (
            <div className={css.conflict} role="status">
              <span>{t('conflict')}</span>
              <button type="button" className={css.reload} disabled={state.saving}
                onClick={onReload}>
                {t('reload')}
              </button>
            </div>
          )
          : null}
        {spec.groups.map(group => (
          <FieldGroup
            key={group.id}
            t={t}
            group={group}
            state={state}
            catalog={catalog}
            disabled={disabled}
            edit={onEdit}
            reset={onReset}
            retryCatalog={face.retryModelCatalog}
          />
        ))}
      </SettingsForm>
    </section>
  )
}

/**
 * Render the Coworker settings page with its tab list and active tab panel.
 * @param props - locale copy, section face hooks, and actions.
 * @returns the Coworker settings section.
 */
export function CoworkerPage(props: CoworkerPageProps) {
  const { t } = props
  const [active, setActive] = useState<TabKey>('advisor')
  const baseId = useId()
  const states = {
    advisor: props.useAdvisor(snapshot => snapshot),
    workflow: props.useWorkflow(snapshot => snapshot),
    toolWorkflow: props.useToolWorkflow(snapshot => snapshot),
    keepwarm: props.useKeepwarm(snapshot => snapshot),
    wasted: props.useWasted(snapshot => snapshot),
    optimizer: props.useOptimizer(snapshot => snapshot),
  }
  const dirtyTabs = new Set<TabKey>()
  for (const tab of TABS) {
    if (tab.namespaces.some(key => states[key].dirty)) dirtyTabs.add(tab.key)
  }
  const switchTab = (next: TabKey): void => {
    if (next === active) return
    if (dirtyTabs.has(active) && !globalThis.confirm(t('discardConfirm'))) return
    if (dirtyTabs.has(active)) {
      const current = TABS.find(tab => tab.key === active)
      for (const key of current?.namespaces ?? []) props.discard(key)
    }
    setActive(next)
  }
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let nextIndex: number | undefined
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TABS.length - 1
    if (nextIndex === undefined) return
    event.preventDefault()
    const next = TABS[nextIndex]
    if (next !== undefined) {
      switchTab(next.key)
      const element = document.getElementById(`${baseId}-tab-${next.key}`)
      element?.focus()
    }
  }
  const activeTab = TABS.find(tab => tab.key === active) ?? TABS[0]
  const catalog = props.useModelCatalog(snapshot => snapshot)
  return (
    <div className={css.page}>
      <h2 className={css.title}>{t('coworkerTitle')}</h2>
      <p className={css.description}>{t('coworkerDescription')}</p>
      <div className={css.tabs} role="tablist" aria-label={t('coworkerTitle')}>
        {TABS.map((tab, index) => (
          <button
            key={tab.key}
            id={`${baseId}-tab-${tab.key}`}
            type="button"
            role="tab"
            aria-selected={active === tab.key}
            aria-controls={`${baseId}-panel-${tab.key}`}
            tabIndex={active === tab.key ? 0 : -1}
            className={active === tab.key ? `${css.tab} ${css.tabActive}` : css.tab}
            onClick={() => { switchTab(tab.key) }}
            onKeyDown={(event) => { onTabKeyDown(event, index) }}
          >
            {t(tab.label)}
          </button>
        ))}
      </div>
      {activeTab === undefined ? null : (
        <div
          id={`${baseId}-panel-${activeTab.key}`}
          className={css.panel}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${activeTab.key}`}
        >
          {activeTab.namespaces.map(key => (
            <NamespaceSection key={key} t={t} namespaceKey={key} state={states[key]} catalog={catalog} face={props} />
          ))}
        </div>
      )}
    </div>
  )
}
