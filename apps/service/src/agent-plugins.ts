// Trusted Desktop host consumers; this is not an Agent tool or Service protocol.

export { createAgentMarketplace, marketplaceSingleComponent } from './agent-marketplace';
export type {
  MarketplaceCatalogue,
  MarketplaceComponent,
  MarketplaceEntry,
  MarketplaceEntryDetail,
  MarketplaceResolvedEntry,
  MarketplaceSource,
  PluginDistribution,
} from './agent-marketplace-types';
export { type AgentPluginFiles, agentPluginFilesAtPath } from './agent-plugin-files';
export {
  acquireGithubPlugin,
  cloneGithubPlugin,
  readGitPluginArchive,
  stageGithubPlugin,
  stageMarketplaceGitPlugin,
} from './agent-plugin-github';
export {
  availableMcp,
  inspectAgentPluginPackage,
  inspectMarketplacePluginPackage,
  type MarketplacePluginPackageOptions,
  marketplacePluginPackageOptions,
  portableSkillMetadata,
} from './agent-plugin-package';
export {
  registryHostLaunch,
  registryHostMirrors,
  registryInspection,
  resolveRegistryMcpOptions,
} from './agent-plugin-registry';
export {
  createAgentPluginStore,
  type MarketplacePluginPublication,
  type MarketplacePluginWithdrawal,
  managedPluginSkillId,
} from './agent-plugin-store';
export {
  type ClawSkillArchive,
  downloadClawSkill,
  selectRepositorySkill,
} from './public-skill-sources';
