// Trusted Desktop host consumers; this is not an Agent tool or Service protocol.

export type { AgentPluginFiles } from './agent-plugin-files';
export {
  acquireGithubPlugin,
  cloneGithubPlugin,
  readGitPluginArchive,
  stageGithubPlugin,
} from './agent-plugin-github';
export { inspectAgentPluginPackage } from './agent-plugin-package';
export { createAgentPluginStore, managedPluginSkillId } from './agent-plugin-store';
