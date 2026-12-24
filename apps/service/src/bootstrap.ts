import type { AgentRuntime, RuntimeOptions } from '@kite-ai/agent';
import type { Json } from '@kite-ai/agent/extensions';
import type { createMcpLifecycle } from '@kite-ai/agent/mcp';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import { z } from 'zod';
import type { ConfigurationManagementPort } from './configuration-management';
import type { HostStatusSource } from './host-status';
import { schemas } from './http/schema';
import type { ServiceOptions } from './index';
import type { PermissionManagementPort } from './permission-management';
import type { RegistryMcpCredentialPort } from './registry-mcp-credentials';
import type { RegistryPackageConfigurationPort } from './registry-mcp-package-config';
import type { RegistryPythonPort } from './registry-python-runtime';
import { parseRuntimeProtection } from './runtime-protection';
import type { SkillCatalogueSource } from './skill-catalogue';
import type { UserMcpManagementPort } from './user-mcp-management';

export const startupLimitBytes = 64 * 1024;
export const bootstrapLimitBytes = 16 * 1024;
const runtimeProtectionSchema = z.unknown().transform((value, context) => {
  try {
    return parseRuntimeProtection(value);
  } catch {
    context.addIssue({ code: 'custom', message: 'Invalid runtime protection.' });
    return z.NEVER;
  }
});
export const privateStartupSchema = z.strictObject({
  profile: z.strictObject({
    dataRoot: z.string().min(1).max(4096),
    profile: z.string().min(1).max(64),
    profileAccessKey: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  instanceId: schemas.Workspace.shape.id,
  buildId: z.string().min(1).max(256),
  token: z.string().min(32).max(256),
  capabilities: z.array(z.string().min(1).max(128)).max(64).optional(),
  hostConfiguration: z.json().optional(),
  /** Windows Desktop's paired host only. The renderer cannot supply startup fields. */
  windowsDesktop: z.literal(true).optional(),
  /** Main-owned ephemeral page endpoint; private paired stdin only, never JSONC/HTTP/model input. */
  desktopBrowser: z
    .strictObject({
      endpoint: z.string().url().max(256),
      token: z.string().regex(/^[a-f0-9-]{72}$/),
    })
    .optional(),
  /** Host-only selected candidate proof; absent from HTTP, JSONC and Model configuration. */
  runtimeProtection: runtimeProtectionSchema.optional(),
});
export type PrivateStartup = z.infer<typeof privateStartupSchema>;
export const isDesktopPairedStartup = (startup: PrivateStartup): boolean =>
  startup.windowsDesktop === true || startup.desktopBrowser !== undefined;
export type PrivateBootstrap = z.infer<typeof schemas.ServerInfo> & {
  endpoint: string;
  eventEndpoint?: string;
  token: string;
};
export type SelectedProfile = Pick<ProfileSelection, 'dataRoot' | 'profile' | 'profileAccessKey'>;
export interface ProcessHostConfiguration {
  diagnosticSource?: HostStatusSource;
  readyPluginMcp?: ServiceOptions['readyPluginMcp'];
  skillCatalogue?: SkillCatalogueSource;
  googleWorkspace?: (
    runtime: AgentRuntime,
    userMcp: UserMcpManagementPort,
  ) => import('./google-workspace-contract').GoogleWorkspacePort;
  userMcpManagement?: (runtime?: AgentRuntime) => UserMcpManagementPort | undefined;
  registryMcpCredential?: RegistryMcpCredentialPort;
  pluginCatalogue?: ServiceOptions['pluginCatalogue'];
  pluginAuthorization?: ServiceOptions['pluginAuthorization'];
  registryPackageConfiguration?: RegistryPackageConfigurationPort;
  registryPython?: RegistryPythonPort;
  reserveManagedMcpPublication?: ReturnType<typeof createMcpLifecycle>['reserveManagedPublication'];
  configurationManagement?: (runtime?: AgentRuntime) => ConfigurationManagementPort;
  inlineEditor?: import('./inline-ai').InlineEditor;
  webSearchTest?: (runtime: AgentRuntime) => ServiceOptions['webSearchTest'];
  permissionManagement?: (runtime?: AgentRuntime) => PermissionManagementPort;
  model?: RuntimeOptions['model'];
  modelId?: string;
  permissions?: RuntimeOptions['permissions'];
  toolBehaviors?: RuntimeOptions['toolBehaviors'];
  authorizationCheck?: RuntimeOptions['authorizationCheck'];
  /** Trusted host construction only; startup JSON and Model configuration cannot set it. */
  maxConcurrentSubagents?: RuntimeOptions['maxConcurrentSubagents'];
  readMaxConcurrentSubagents?: RuntimeOptions['readMaxConcurrentSubagents'];
  conditions?: RuntimeOptions['conditions'];
  initializeRunRequirements?: RuntimeOptions['initializeRunRequirements'];
  /** Trusted same-Session input metadata only; absent from startup JSON and Model configuration. */
  sessionInputMetadata?: RuntimeOptions['sessionInputMetadata'];
  extensions?: RuntimeOptions['extensions'];
  queryExtensions?: RuntimeOptions['queryExtensions'];
  sources?: RuntimeOptions['sources'];
  /** Trusted preparation for the host's own Shell output staging. */
  outputCollections?: RuntimeOptions['outputCollections'];
  workspaceSerialLocks?: RuntimeOptions['workspaceSerialLocks'];
  /** Share the actual host coordinator with private network/credential operations. No new owner. */
  bindWorkspaceSerialLocks?(locks: NonNullable<RuntimeOptions['workspaceSerialLocks']>): void;
  supportsSelectedSkills?: RuntimeOptions['supportsSelectedSkills'];
  supportsExtensionInputs?: RuntimeOptions['supportsExtensionInputs'];
  resolveRunConfiguration?: RuntimeOptions['resolveRunConfiguration'];
  resolveRecoveryRunConfiguration?: RuntimeOptions['resolveRecoveryRunConfiguration'];
  resolveRecoveryJobConfiguration?: RuntimeOptions['resolveRecoveryJobConfiguration'];
  authorizeJobReconcile?: RuntimeOptions['authorizeJobReconcile'];
  childConfigurations?: RuntimeOptions['childConfigurations'];
  resolveChildRunConfiguration?: RuntimeOptions['resolveChildRunConfiguration'];
}
export interface ProcessHostContext {
  readonly subjectId: string;
}
export type ConfigureProcessHost = (
  startup: PrivateStartup & { hostConfiguration?: Json },
  context: Readonly<ProcessHostContext>,
) => Promise<ProcessHostConfiguration> | ProcessHostConfiguration;
