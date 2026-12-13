// Trusted Desktop host consumers; this is not an Agent tool or Service protocol.

export {
  appVersionForRevision,
  bundledAppVersions,
  canSwitchAppRelease,
  resolveMarketplaceApp,
} from './agent-marketplace-apps';
export { type AgentPluginFiles, agentPluginFilesAtPath } from './agent-plugin-files';
export {
  acquireGithubPlugin,
  cloneGithubPlugin,
  readGitPluginArchive,
  stageGithubPlugin,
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
export type { PluginAuthorizationPort } from './plugin-authorization';
