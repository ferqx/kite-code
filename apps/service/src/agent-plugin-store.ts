import { createPluginFiles } from './plugin-store/create-plugin-files';
import { createPublication } from './plugin-store/create-publication';
import { createStore } from './plugin-store/create-store';

/** Trusted Plugin host only. Paths derive from the selected Profile and verified identities. */
export function createAgentPluginStore(...args: Parameters<typeof createPluginFiles>) {
  const pluginFiles = createPluginFiles(...args);
  const publication = createPublication(pluginFiles);
  return createStore(pluginFiles, publication);
}
export {
  type AgentPluginInstallation,
  type MarketplacePluginPublication,
  type MarketplacePluginWithdrawal,
  managedPluginSkillId,
  type PluginConnectionCheck,
  PluginSkillSnapshotUnavailable,
} from './plugin-store/shared';
