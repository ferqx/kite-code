import type { NativeSettingsCommit, NativeState } from './native-bridge';

/** Invalidate the picker only for confirmed mutations in the active Store.
 * Normal save notices and Main watcher receipts share the same applied command IDs. */
export class NativeModelCatalogueRevision {
  private scope?: { generation: number; storeId: string };
  private applied = new Set<string>();

  observe(state: NativeState | undefined, storeId: string | undefined) {
    if (!state || !storeId) return false;
    const ids = [
      ...(state.providerSettingsSubmissions ?? []),
      ...(state.modelSettingsSubmissions ?? []).filter(
        (entry) => entry.scope === 'user' && entry.workspaceId === undefined,
      ),
    ]
      .filter((entry) => entry.storeId === storeId && entry.phase === 'applied')
      .map((entry) => entry.commandId);
    if (this.scope?.generation !== state.generation || this.scope.storeId !== storeId) {
      this.scope = { generation: state.generation, storeId };
      // Cold navigation already reads the catalogue. Historical receipts are not new saves.
      this.applied = new Set(ids);
      return false;
    }
    return this.commit({ generation: state.generation, storeId, commandIds: ids });
  }

  commit(change: NativeSettingsCommit) {
    if (this.scope?.generation !== change.generation || this.scope.storeId !== change.storeId)
      return false;
    let changed = false;
    for (const id of change.commandIds) {
      if (this.applied.has(id)) continue;
      this.applied.add(id);
      // Main keeps a bounded journal; do not retain unlimited UI notifications.
      if (this.applied.size > 4096) this.applied.delete(this.applied.values().next().value!);
      changed = true;
    }
    return changed;
  }
}
