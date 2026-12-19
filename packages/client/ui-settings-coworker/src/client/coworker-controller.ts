/** Controller composition for the six Host namespaces of the Coworker settings page. */

import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm, SettingsSchemaService } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import { NamespaceFormController, type FieldEditValue, type NamespaceFormState } from './form-controller.ts'
import { NAMESPACE_KEYS, NAMESPACE_SPECS, type NamespaceKey } from './fields.ts'
import type { ModelCatalogController, ModelCatalogState } from './model-catalog.ts'

/** Injected face shared by the Coworker page and its tab components. */
export interface CoworkerPageFace {
  /** One observable section snapshot per namespace. */
  readonly hooks: Readonly<Record<NamespaceKey, SnapshotStore<NamespaceFormState>>>
    & { readonly modelCatalog: SnapshotStore<ModelCatalogState> }
  /** Stage one field draft. */
  readonly edit: (key: NamespaceKey, field: string, value: FieldEditValue) => void
  /** Stage a clear for one field. */
  readonly reset: (key: NamespaceKey, field: string) => void
  /** Save one namespace section. */
  readonly save: (key: NamespaceKey) => void
  /** Discard one namespace section's draft. */
  readonly discard: (key: NamespaceKey) => void
  /** Reload one namespace section after a conflict. */
  readonly reload: (key: NamespaceKey) => void
  /** Retry loading the Host model catalog. */
  readonly retryModelCatalog: () => void
}

/** Owns the six namespace controllers and their subscriptions. */
export class CoworkerPageController {
  private readonly controllers = new Map<NamespaceKey, NamespaceFormController>()
  private readonly hooks: Record<NamespaceKey, SnapshotStore<NamespaceFormState>>

  /**
   * @param configForms - shared configuration form provider.
   * @param schemaService - settings-owned schema validation.
   * @param describe - shared describe face carrying namespace schemas.
   * @param modelCatalog - Host model catalog shared by the advisor preset editor.
   */
  constructor(
    configForms: { get(entryId: string): ConfigForm<Record<string, unknown>> },
    schemaService: SettingsSchemaService,
    describe: SettingsDescribeFace,
    private readonly modelCatalog: ModelCatalogController,
  ) {
    const hooks = {} as Record<NamespaceKey, SnapshotStore<NamespaceFormState>>
    for (const key of NAMESPACE_KEYS) {
      const spec = NAMESPACE_SPECS[key]
      const fields = spec.groups.flatMap(group => group.fields)
      const controller = new NamespaceFormController(spec.namespace, fields, configForms, schemaService, describe)
      this.controllers.set(key, controller)
      hooks[key] = controller.store
    }
    this.hooks = hooks
  }

  /**
   * Build the injected face bound by the slot registration.
   * @returns hooks and actions for every namespace section.
   */
  inject(): CoworkerPageFace {
    return {
      hooks: { ...this.hooks, modelCatalog: this.modelCatalog.store },
      edit: (key, field, value) => { this.controller(key).edit(field, value) },
      reset: (key, field) => { this.controller(key).reset(field) },
      save: (key) => { void this.controller(key).save() },
      discard: (key) => { this.controller(key).discard() },
      reload: (key) => { this.controller(key).reload() },
      retryModelCatalog: () => { this.modelCatalog.load() },
    }
  }

  /**
   * Whether one namespace section holds an unsaved draft.
   * @param key - namespace key.
   * @returns true while a draft exists.
   */
  dirty(key: NamespaceKey): boolean {
    return this.controller(key).getSnapshot().dirty
  }

  /** Release every namespace subscription. */
  dispose(): void {
    for (const controller of this.controllers.values()) controller.dispose()
    this.controllers.clear()
  }

  private controller(key: NamespaceKey): NamespaceFormController {
    const controller = this.controllers.get(key)
    if (controller === undefined) throw /* plain-error: missing internal controller wiring. */ new Error(`coworker settings has no namespace ${key}`)
    return controller
  }
}
