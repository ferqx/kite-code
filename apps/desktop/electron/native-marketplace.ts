import {
  createAgentPluginStore,
  downloadClawSkill,
  type MarketplacePluginPublication,
  type MarketplacePluginWithdrawal,
  registryInspection,
} from '@kite-ai/service/agent-plugins';
import { createMarketplaceCatalogueDriver } from './marketplace-catalogue';
import type {
  NativeAgentPluginPackage,
  NativeAgentPluginPorts,
  StoredPlugin,
} from './native-agent-plugins';
import {
  createNativePluginWork,
  finishMarketplaceRemoval,
  prepareClawSkill,
  prepareMarketplaceGitPlugin,
  stageMarketplaceGitUpdate,
  stageMarketplaceRollback,
} from './native-plugin-work';

function registryTarget(component: StoredPlugin['mcp'][number]) {
  if (component.transport === 'streamable-http' && component.endpoint)
    return { kind: 'streamable-http', value: component.endpoint } as const;
  if (component.transport !== 'stdio') return;
  const launch = component.stdio;
  if (launch?.command === 'npx' && launch.args[3] === '--') {
    const reference = launch.args[4];
    const versionAt = reference?.lastIndexOf('@') ?? -1;
    if (reference && versionAt > 0)
      return { kind: 'npm', value: reference.slice(0, versionAt) } as const;
  }
  if (launch?.command === 'uvx' && launch.args[4] === '--from') {
    const reference = launch.args[5];
    const versionAt = reference?.indexOf('==') ?? -1;
    if (reference && versionAt > 0)
      return { kind: 'pypi', value: reference.slice(0, versionAt) } as const;
  }
  return undefined;
}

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
  const catalogue = createMarketplaceCatalogueDriver(options);
  let clawDownloadRetryAt = 0;
  const marketplace: NonNullable<NativeAgentPluginPorts['marketplace']> = {
    async list(query, installed, signal) {
      const { sourceId, search, component, category, offset } = query;
      const page = await catalogue.request(
        { method: 'list', query: { sourceId, search, component, category, offset } },
        signal,
      );
      const installedByEntry = new Map(
        installed().map((plugin) => [plugin.marketplaceEntryId, plugin.id]),
      );
      return {
        ...page,
        entries: page.entries.map(({ previousUpstreamIds, ...entry }) => {
          const installedPluginId =
            installedByEntry.get(entry.id) ??
            previousUpstreamIds
              ?.map((previous) => installedByEntry.get(`${entry.sourceId}:${previous}`))
              .find(Boolean);
          return { ...entry, installedPluginId };
        }),
      };
    },
    refresh: (sourceId, force, signal) =>
      catalogue.request({ method: 'refresh', sourceId, force }, signal),
    describe: (entryId, signal) => catalogue.request({ method: 'describe', entryId }, signal),
    add: (address, { ref, indexPath, registry, signal }) =>
      catalogue.request({ method: 'add', address, ref, indexPath, registry }, signal),
    remove: (sourceId, signal) => catalogue.request({ method: 'remove', sourceId }, signal),
    setSourceEnabled: (sourceId, enabled, signal) =>
      catalogue.request({ method: 'setEnabled', sourceId, enabled }, signal),
    close: catalogue.close,
    async acquire(entryId, optionId, signal, update) {
      const { entry, claudeEntry, registryOptions, sourceType } = await catalogue.request(
        { method: 'resolve', entryId, latest: update !== undefined },
        signal,
      );
      const distribution = entry.distribution;
      if (distribution.type === 'clawhub' || distribution.type === 'skills-sh') {
        if (optionId) throw Error('marketplace_option_unavailable');
        if (distribution.type === 'clawhub' && Date.now() < clawDownloadRetryAt)
          throw Error('marketplace_source_rate_limited');
        const pack =
          distribution.type === 'clawhub'
            ? await prepareClawSkill(
                await downloadClawSkill(distribution, options.fetch ?? fetch, signal).catch(
                  (error: unknown) => {
                    if (
                      error instanceof Error &&
                      error.message === 'marketplace_source_rate_limited'
                    )
                      clawDownloadRetryAt =
                        Date.now() +
                        ('retryAfterMs' in error && typeof error.retryAfterMs === 'number'
                          ? error.retryAfterMs
                          : 60_000);
                    throw error;
                  },
                ),
                entryId,
                options,
                signal,
              )
            : await prepareMarketplaceGitPlugin(
                `https://github.com/${distribution.repository}`,
                distribution.commit,
                {
                  entryId,
                  discoverSkill: distribution.skillName,
                  options: { standaloneSkill: distribution.skillName },
                },
                { ...options, signal },
              );
        return {
          ...pack,
          marketplaceEntryId: entryId,
          ...(distribution.type === 'clawhub' && { marketplaceVersion: distribution.version }),
          ref: null,
        };
      }
      if (distribution.type === 'git') {
        if (optionId) throw Error('marketplace_option_unavailable');
        const pack = await prepareMarketplaceGitPlugin(
          distribution.repository,
          distribution.commit ?? distribution.ref,
          {
            entryId,
            path: distribution.path,
            options: {
              ...(sourceType === 'claude' || sourceType === 'codex' ? { format: sourceType } : {}),
              ...(claudeEntry ? { claudeEntry, claudeSourceAtRoot: !distribution.path } : {}),
            },
          },
          { ...options, signal },
        );
        return { ...pack, marketplaceEntryId: entryId, ref: distribution.ref ?? null };
      }
      if (distribution.type !== 'mcp-registry') throw Error('marketplace_distribution_unsupported');
      const { registryUrl, serverName, version } = distribution;
      const choices = registryOptions ?? [];
      const marketplaceOptions = choices.map((choice) => ({
        id: choice.id,
        kind: choice.kind,
        status: choice.status,
        ...(choice.status === 'ready'
          ? {
              ...(choice.component.registryCredential ? { credentialRequired: true as const } : {}),
              ...(choice.component.registryPackageArguments ||
              choice.component.registryPackageEnvironment
                ? { configurationRequired: true as const }
                : {}),
            }
          : { reason: choice.reason }),
      }));
      let selected = choices.find(({ id }) => id === optionId);
      if (update) {
        // The installed components are revalidated from Store provenance before Main sees them.
        // Option IDs change with each version, so compare the original fixed launch target.
        const target =
          update.source === registryUrl && update.mcp.length === 1
            ? registryTarget(update.mcp[0]!)
            : undefined;
        if (!target) throw Error('marketplace_option_unavailable');
        const equivalents = choices.filter(
          (item) =>
            item.status === 'ready' &&
            item.kind === target.kind &&
            registryTarget(item.component)?.value === target.value,
        );
        if (equivalents.length !== 1) throw Error('marketplace_option_unavailable');
        selected = equivalents[0];
      }
      const common = { source: registryUrl, marketplaceEntryId: entryId, marketplaceOptions };
      if (selected?.status === 'ready' && selected.kind !== 'other') {
        const registry = registryInspection({
          registryUrl,
          serverName,
          version,
          optionId: selected.id,
          kind: selected.kind,
          component: selected.component,
        });
        return {
          ...common,
          registry,
          revision: registry.revision,
          marketplaceOptionId: selected.id,
        };
      }
      if (optionId) throw Error('marketplace_option_unavailable');
      return {
        ...common,
        revision: version,
        registryPreview: {
          manifest: {
            name: entry.displayName ?? entry.name,
            version,
            description: entry.description,
          },
          skills: [],
          mcp: [],
          diagnostics: [],
        },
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
    inspect: (packed) => packed.registry ?? packed.registryPreview ?? git.inspect(packed),
    store: {
      ...git.store,
      marketplaceRegistration: storage.marketplaceRegistration,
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
        let publication: MarketplacePluginPublication | undefined;
        if (packed.registry) {
          const staged = storage.stageMarketplaceUpdate(
            registryInput(packed),
            id,
            revision,
            workspace,
            report,
          );
          if (staged.kind === 'staged') publication = staged.publication;
        } else {
          publication = await stageMarketplaceGitUpdate(packed, id, revision, workspace, report);
        }
        if (!publication) return;
        await beforeCommit?.();
        await options.publishMarketplace(publication);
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
