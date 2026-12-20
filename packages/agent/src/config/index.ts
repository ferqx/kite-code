/** Explicit host-only configuration/credential leaf. Import does not discover or open files. */

export { defaultAuthorizationCheckTimeoutMs } from '../execution/authorization-timing';
export {
  type CredentialBackend,
  type CredentialReference,
  createCredentialVault,
  createTemporaryCredentialBackend,
  type OwnedCredentialScope,
  type OwnedCredentialStatus,
} from './credentials';
export { createConfigurationSnapshot, resolveConfiguration } from './effective';
export {
  type ConfigurationDocument,
  type ConfigurationEdit,
  type ConfigurationFileOptions,
  inspectConfigurationFile,
  readConfigurationFile,
  repairConfigurationFile,
  updateConfigurationFile,
} from './files';
export {
  type McpSourceEntry,
  managedPluginMcpServerId,
  registryApplicationStageVariable,
  validateMcpSourceEntry,
} from './mcp-entry';
export {
  type McpRegistry,
  type McpSelectionReadSet,
  mcpCanonical,
  readMcpSelection,
  updateMcpSelection,
} from './mcp-selection';
export {
  deriveMcpSourceReadSet,
  type ManagedPluginMcpSource,
  type McpPrivateSourceEntry,
  type McpSourceApproval,
  type McpSourceBinding,
  type McpSourceCredentialBinding,
  type McpSourceDecisionProof,
  type McpSourceDocument,
  type McpSourceEntryDeclaration,
  type McpSourceEntryMutation,
  type McpSourceEntryPreview,
  type McpSourceEntryReceipt,
  type McpSourceIdentity,
  type McpSourceOptions,
  type McpSourceReadSet,
  type McpSourceScope,
  type McpSourceServer,
  type McpUserSourceCredentialBinding,
  type McpUserSourceScope,
  mcpProfileRootIdentity,
  readMcpSourceEntryPreview,
  readMcpSources,
  userMcpSourceBinding,
  validateMcpMigration,
  writeMcpSourceEntry,
  writeMcpSourceMetadata,
  writeUserMcpSourceCredentialBinding,
} from './mcp-sources';
export { migrateConfigurationFile } from './migration';
export { validInitialModelSettings, validRemovedModelNames } from './model-settings';
export {
  createOsCredentialBackend,
  type NativeCredentialEntry,
  type NativeCredentialFactory,
} from './os-credentials';
export {
  isResourceSelector,
  type ResourceRules,
  type ResourceSelector,
  readSelector,
  resourceFilter,
  resourceSelectionEdit,
  selectedSources,
  sourceReference,
  toggleResource,
} from './resource-selection';
export {
  ConfigurationError,
  type ConfigurationSnapshot,
  type EffectiveConfiguration,
  type JsonObject,
  type ModelConfiguration,
  type ModelRoleConfiguration,
  type ModelRoleMapConfiguration,
  type ModelRoleTargetConfiguration,
  type NamedConfiguration,
} from './types';
