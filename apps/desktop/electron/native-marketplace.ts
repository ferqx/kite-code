import { pluginApp } from '@kite-ai/plugins';
import {
  canSwitchAppRelease,
  createAgentPluginStore,
  type MarketplacePluginPublication,
  type MarketplacePluginWithdrawal,
  resolveMarketplaceApp,
} from '@kite-ai/service/agent-plugins';
import type { NativeAgentPluginPackage, NativeAgentPluginPorts } from './native-agent-plugins';
import {
  createNativePluginWork,
  finishMarketplaceRemoval,
  stageMarketplaceRollback,
} from './native-plugin-work';

/** The renderer selects catalogue identities. Only Main resolves an installation candidate. */
export function createNativeMarketplace(
  options: Parameters<typeof createNativePluginWork>[0] & {
    publishMarketplace?(
      publication: MarketplacePluginPublication | MarketplacePluginWithdrawal,
    ): Promise<void>;
  },
): Omit<NativeAgentPluginPorts, 'registerSkill'> {
  const git = createNativePluginWork(options);
  const storage = createAgentPluginStore(options.profilePath);
  const marketplace: NonNullable<NativeAgentPluginPorts['marketplace']> = {
    async acquire(entryId, signal, update) {
      signal.throwIfAborted();
      if (!update && pluginApp(entryId)?.retired) throw Error('marketplace_entry_missing');
      const registry = resolveMarketplaceApp(entryId);
      if (
        update &&
        (update.source !== registry.context.registryUrl || update.marketplaceEntryId !== entryId)
      )
        throw Error('marketplace_option_unavailable');
      if (update && !canSwitchAppRelease(entryId, update, registry, 'update'))
        throw Error('plugin_app_connection_changed');
      return {
        source: registry.context.registryUrl,
        marketplaceEntryId: entryId,
        registry,
        revision: registry.revision,
      };
    },
  };

  function registryInput(packed: NativeAgentPluginPackage) {
    if (!packed.marketplaceEntryId || !packed.registry) throw Error('plugin_inspection_expired');
    return {
      source: packed.source,
      revision: packed.registry.revision,
      files: new Map<string, Uint8Array>(),
      marketplace: { entryId: packed.marketplaceEntryId, registry: packed.registry.context },
    };
  }

  return {
    ...git,
    marketplace,
    inspect: (packed) => packed.registry ?? git.inspect(packed),
    store: {
      ...git.store,
      marketplaceRegistration: storage.marketplaceRegistration,
      pluginAccountBinding: storage.pluginAccountBinding,
      appInstallationConnected: (pluginId, serverId) =>
        storage.appInstallationConnected(pluginId, serverId),
      async setComponentEnabled(pluginId, revision, component, name, enabled) {
        const selection = storage.stageComponentToggle(
          pluginId,
          revision,
          component,
          name,
          enabled,
        );
        if (!selection) return;
        if (!options.publishMarketplace) throw Error('plugin_update_unavailable');
        await options.publishMarketplace(selection);
      },
      async setEnabled(pluginId, enabled) {
        const withdrawal = enabled
          ? undefined
          : storage.stageMarketplaceWithdrawal(pluginId, 'disable');
        if (!withdrawal) {
          storage.setEnabled(pluginId, enabled);
          return;
        }
        if (!options.publishMarketplace) throw Error('plugin_update_unavailable');
        await options.publishMarketplace(withdrawal);
      },
      async remove(pluginId, keepData) {
        const withdrawal = storage.stageMarketplaceWithdrawal(pluginId, 'remove', keepData);
        if (!withdrawal) {
          await git.store.remove(pluginId, keepData);
          return;
        }
        if (withdrawal.kind !== 'remove') throw Error('plugin_update_changed');
        if (!options.publishMarketplace) throw Error('plugin_update_unavailable');
        await options.publishMarketplace(withdrawal);
        await finishMarketplaceRemoval(options, withdrawal);
      },
      install: (packed, workspace, report) =>
        packed.registry
          ? storage.install(registryInput(packed), workspace, report)
          : git.store.install(packed, workspace, report),
      async update(packed, id, revision, workspace, report, beforeCommit) {
        if (!packed.marketplaceEntryId) {
          await git.store.update!(packed, id, revision, workspace, report, beforeCommit);
          return;
        }
        if (!options.publishMarketplace) throw Error('plugin_update_unavailable');
        const staged = storage.stageMarketplaceUpdate(
          registryInput(packed),
          id,
          revision,
          workspace,
          report,
        );
        if (staged.kind !== 'staged') return;
        await beforeCommit?.();
        await options.publishMarketplace(staged.publication);
      },
      async rollback(pluginId, previousRevision, beforeCommit, targetRevision) {
        if (!options.publishMarketplace) throw Error('plugin_update_unavailable');
        const publication = await stageMarketplaceRollback(
          options,
          pluginId,
          previousRevision,
          targetRevision,
        );
        await beforeCommit();
        await options.publishMarketplace(publication);
      },
    },
  };
}
