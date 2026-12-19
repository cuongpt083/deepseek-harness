/** Host model catalog view used by the advisor model-preset editor. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Observable lifecycle and provider groups of the Host model catalog. */
export interface ModelCatalogState {
  /** Catalog request lifecycle. */
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  /** Provider routes that currently advertise models. */
  readonly groups: readonly ModelProviderGroup[]
  /** Whether at least one provider's model lookup failed. */
  readonly partial: boolean
}

/** Loads the current Host-generation catalog and coalesces concurrent refreshes. */
export class ModelCatalogController {
  /** Shared catalog snapshot bound by the slot renderer as `useModelCatalog`. */
  readonly store: SnapshotStore<ModelCatalogState> = createSnapshotStore({
    status: 'idle',
    groups: [],
    partial: false,
  })

  private generation = 0
  private disposed = false
  private inflight = false
  private pending = false

  /**
   * @param ctx - the plugin context, whose `remote.models` namespace answers the catalog.
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * Load the current catalog, keeping the previous groups visible while it settles.
   * Repeated calls while a request is in flight coalesce into one follow-up request.
   */
  load(): void {
    if (this.disposed) return
    this.pending = true
    this.flush()
  }

  /** Drop Host-specific groups and reload the catalog for a new connection generation. */
  reset(): void {
    if (this.disposed) return
    this.generation += 1
    this.inflight = false
    this.pending = false
    this.store.set({ status: 'idle', groups: [], partial: false })
    this.load()
  }

  /** Stop accepting catalog refreshes. */
  dispose(): void {
    this.disposed = true
    this.generation += 1
    this.inflight = false
    this.pending = false
  }

  private flush(): void {
    if (this.disposed || this.inflight || !this.pending) return
    this.pending = false
    this.inflight = true
    const generation = ++this.generation
    const snapshot = this.store.getSnapshot()
    this.store.set({ status: 'loading', groups: snapshot.groups, partial: false })
    void this.ctx.remote.models.catalog().then((response) => {
      if (this.disposed || generation !== this.generation) return
      if (response.ok) {
        this.store.set({
          status: 'ready',
          groups: response.value.groups,
          partial: response.value.failures.length > 0,
        })
      } else {
        this.store.set({ status: 'error', groups: this.store.getSnapshot().groups, partial: false })
      }
    }, () => {
      if (this.disposed || generation !== this.generation) return
      this.store.set({ status: 'error', groups: this.store.getSnapshot().groups, partial: false })
    }).finally(() => {
      if (this.disposed || generation !== this.generation) return
      this.inflight = false
      this.flush()
    })
  }
}
