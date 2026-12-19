/** Structured editor for advisor model presets over the live Host model catalog. */

import { useCallback, type ReactNode } from 'react'
import type { ModelCatalogModel, ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import { Button, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CoworkerLocaleKey } from './locales.ts'
import type { ModelCatalogState } from './model-catalog.ts'
import type { ModelPresetRow } from './model-presets.ts'
import css from './ModelPresetsField.module.css'

/** Props of {@link ModelPresetsField}. */
export interface ModelPresetsFieldProps {
  /** Locale lookup owned by the Coworker page. */
  t: (key: CoworkerLocaleKey) => string
  /** Id of the field label naming the row group. */
  labelledBy: string
  /** Current preset rows, including staged drafts. */
  rows: readonly ModelPresetRow[]
  /** Host model catalog with provider groups and reasoning metadata. */
  catalog: ModelCatalogState
  /** Prevent edits while the namespace is read-only or saving. */
  disabled: boolean
  /** Replace the complete row list. */
  onChange: (rows: readonly ModelPresetRow[]) => void
  /** Retry the model catalog request. */
  onRetry: () => void
}

interface Choice {
  readonly value: string
  readonly label: string
}

function modelOf(
  groups: readonly ModelProviderGroup[],
  provider: string,
  model: string,
): ModelCatalogModel | undefined {
  return groups.find(group => group.id === provider)?.models.find(candidate => candidate.id === model)
}

function withCurrent(choices: readonly Choice[], value: string, label: string): readonly Choice[] {
  if (value === '' || choices.some(choice => choice.value === value)) return choices
  return [...choices, { value, label }]
}

function reasoningChoices(
  groups: readonly ModelProviderGroup[],
  provider: string,
  model: string,
  current: string,
): readonly Choice[] {
  const efforts = modelOf(groups, provider, model)?.reasoning?.efforts ?? []
  const choices = efforts.map(effort => ({ value: effort.id, label: effort.name }))
  return withCurrent(choices, current, current)
}

/**
 * Render one advisor model-preset row set with provider, model, and effort selectors.
 * @param props - current rows, catalog snapshot, locale lookup, and edit actions.
 * @returns the structured preset editor.
 */
export function ModelPresetsField(props: ModelPresetsFieldProps): ReactNode {
  const { t, rows, catalog, disabled, onChange, labelledBy } = props
  const update = useCallback((index: number, next: ModelPresetRow): void => {
    onChange(rows.map((row, at) => at === index ? next : row))
  }, [rows, onChange])
  const add = useCallback((): void => {
    const group = catalog.groups[0]
    const model = group?.models[0]
    onChange([...rows, {
      name: '',
      provider: group?.id ?? '',
      model: model?.id ?? '',
      reasoningEffort: '',
    }])
  }, [rows, catalog.groups, onChange])
  const remove = useCallback((index: number): void => {
    onChange(rows.filter((_row, at) => at !== index))
  }, [rows, onChange])
  const canAdd = catalog.groups.length > 0
  return (
    <div className={css.root}>
      {catalog.status === 'loading'
        ? <p className={css.notice} role="status">{t('advisorModelsLoading')}</p>
        : null}
      {catalog.status === 'error'
        ? (
          <div className={css.catalogError} role="alert">
            <span>{t('advisorModelsLoadFailed')}</span>
            <button type="button" className={css.linkButton} disabled={disabled} onClick={props.onRetry}>
              {t('advisorModelsRetry')}
            </button>
          </div>
        )
        : null}
      {catalog.partial && catalog.status !== 'error'
        ? <p className={css.notice}>{t('advisorModelsPartial')}</p>
        : null}
      <div className={css.rows} role="group" aria-labelledby={labelledBy}>
        {rows.length === 0
          ? <p className={css.empty}>{t('advisorModelsEmpty')}</p>
          : rows.map((row, index) => {
            const providerChoices = catalog.groups.map(group => ({ value: group.id, label: group.name }))
            const group = catalog.groups.find(candidate => candidate.id === row.provider)
            const modelChoices = (group?.models ?? []).map(model => ({ value: model.id, label: model.name }))
            const effortChoices = reasoningChoices(catalog.groups, row.provider, row.model, row.reasoningEffort)
            const title = `${t('advisorModelPreset')} ${String(index + 1)}`
            return (
              <div key={index} className={css.row} role="group" aria-label={title}>
                <div className={css.rowHead}>
                  <span className={css.rowTitle}>{title}</span>
                  <button
                    type="button"
                    className={css.iconButton}
                    aria-label={`${t('advisorRemovePreset')} ${String(index + 1)}`}
                    title={t('advisorRemovePreset')}
                    disabled={disabled}
                    onClick={() => { remove(index) }}
                  >
                    <IconTrashOutlineRegular size={14} />
                  </button>
                </div>
                <div className={css.fields}>
                  <label className={css.control}>
                    <span className={css.controlLabel}>{t('advisorPresetName')}</span>
                    <input
                      className={css.input}
                      type="text"
                      value={row.name}
                      disabled={disabled}
                      onChange={(event) => { update(index, { ...row, name: event.target.value }) }}
                    />
                  </label>
                  <label className={css.control}>
                    <span className={css.controlLabel}>{t('advisorProvider')}</span>
                    <select
                      className={css.input}
                      value={row.provider}
                      disabled={disabled}
                      onChange={(event) => {
                        const provider = event.target.value
                        const models = catalog.groups.find(candidate => candidate.id === provider)?.models ?? []
                        const model = models.some(candidate => candidate.id === row.model)
                          ? row.model
                          : models[0]?.id ?? ''
                        const efforts = modelOf(catalog.groups, provider, model)?.reasoning?.efforts ?? []
                        const reasoningEffort = efforts.some(effort => effort.id === row.reasoningEffort)
                          ? row.reasoningEffort
                          : ''
                        update(index, { ...row, provider, model, reasoningEffort })
                      }}
                    >
                      {row.provider === '' ? <option value="" disabled>{t('advisorSelectProvider')}</option> : null}
                      {withCurrent(providerChoices, row.provider, row.provider)
                        .map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                    </select>
                  </label>
                  <label className={css.control}>
                    <span className={css.controlLabel}>{t('advisorModel')}</span>
                    <select
                      className={css.input}
                      value={row.model}
                      disabled={disabled}
                      onChange={(event) => {
                        const model = event.target.value
                        const efforts = modelOf(catalog.groups, row.provider, model)?.reasoning?.efforts ?? []
                        const reasoningEffort = efforts.some(effort => effort.id === row.reasoningEffort)
                          ? row.reasoningEffort
                          : ''
                        update(index, { ...row, model, reasoningEffort })
                      }}
                    >
                      {row.model === '' ? <option value="" disabled>{t('advisorSelectModel')}</option> : null}
                      {withCurrent(modelChoices, row.model, row.model)
                        .map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                    </select>
                  </label>
                  <label className={css.control}>
                    <span className={css.controlLabel}>{t('advisorReasoningEffort')}</span>
                    <select
                      className={css.input}
                      value={row.reasoningEffort}
                      disabled={disabled}
                      onChange={(event) => { update(index, { ...row, reasoningEffort: event.target.value }) }}
                    >
                      <option value="">{t('advisorReasoningDefault')}</option>
                      {effortChoices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                    </select>
                  </label>
                </div>
              </div>
            )
          })}
      </div>
      {catalog.status === 'ready' && !canAdd
        ? <p className={css.notice}>{t('advisorModelsNoProviders')}</p>
        : null}
      <div>
        <Button variant="outline" size="sm" disabled={disabled || !canAdd} onClick={add}>
          {t('advisorAddPreset')}
        </Button>
      </div>
    </div>
  )
}
