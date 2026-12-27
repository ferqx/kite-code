import type { AfterTurnPolicy, ContextCompressor, RuntimeOptions } from '@kite-ai/agent';
import type { CredentialBackend } from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import type { McpLifecycleOptions } from '@kite-ai/agent/mcp';
import type { PermissionPolicyOptions } from '@kite-ai/agent/permissions';
import type { ShellConfigurationOptions } from '@kite-ai/agent/permissions/shell';
import type { PlanningOptions } from '@kite-ai/agent/planning';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import type { ProcessHostConfiguration } from './bootstrap';
import type { BrowserConfigurationOptions } from './browser-configuration';
import type { ChildRole } from './child-configuration';
import type { createCodexLocalSource } from './codex-auth';
import { createBindings } from './configuration/create-bindings';
import { createConfiguration } from './configuration/create-configuration';
import { createRunBinding } from './configuration/create-run-binding';
import type { McpHostFactory } from './configuration/shared';
import type { DesktopBrowserEndpoint } from './desktop-browser';
import type { McpSourceConfigurationOptions } from './mcp-source-configuration';
import type { RegistryRuntime } from './registry-python-runtime';
import type { WebFetchConfigurationOptions } from './web-fetch-configuration';

export type { ShellConfigurationOptions } from '@kite-ai/agent/permissions/shell';
export type { BrowserConfigurationOptions } from './browser-configuration';
export type { ChildRole } from './child-configuration';
export type { SummaryCompressionOptions } from './compression-configuration';
export { createSummaryCompressor } from './compression-configuration';
export type {
  ConfigurationManagementPort,
  ConfigurationRead,
  ManagementMutation,
} from './configuration-management';
export { createMcpManagement } from './mcp-management';
export { parseModelPreset } from './model-options';
export type {
  ModeState,
  PermissionManagementPort,
  PermissionMutation,
  TrustState,
} from './permission-management';
export { createUserConfiguration } from './user-configuration';
export { userConfigurationPath } from './user-configuration-path';
export type { WebFetchConfigurationOptions } from './web-fetch-configuration';
/** New scoped configuration only; reading/binding happens per new Run, never during startup. */
export function createDefaultProcessConfiguration(options: {
  /** Same immutable identity as the actual HTTP Service; absent denies history queries. */
  observerSubjectId?: string;
  profile: ProfileSelection;
  /** Explicit owned configuration file for embedded hosts and tests; formal clients use the user directory. */
  userConfigurationPath?: string;
  /** Host-owned .agents directory. Custom configurations must opt in explicitly. */
  agentsRoot?: string;
  systemSkills?: import('./system-skills').SystemSkills;
  /** Trusted local source. Embedded hosts with a custom user file opt in explicitly. */
  localCodex?: ReturnType<typeof createCodexLocalSource> | false;
  /** Verified host runtime closure deny paths; never supplied by JSONC, Model or public API. */
  runtimeAssets?: readonly string[];
  registryRuntime?: RegistryRuntime;
  hostConfiguration?: Json;
  /** Trusted packaged clients select everyday tools; embedded hosts keep explicit selection. */
  ordinaryHostTools?: true;
  credentialBackend?: CredentialBackend;
  /** Trusted host policy; configuration files cannot supply permissions or capability grants. */
  permissions?: RuntimeOptions['permissions'];
  /** Optional trusted authorization checker override, also available to runless Actions. JSONC cannot supply it. */
  authorizationCheck?: RuntimeOptions['authorizationCheck'];
  /** Programmatic current host policy only; JSONC never grants execution authority. */
  permissionPolicy?: Pick<PermissionPolicyOptions, 'readPolicy'>;
  /** Trusted host business constraints; JSONC selects tools, never these permission/requirement options. */
  planning?: PlanningOptions;
  /** Trusted server/transport admission only; JSONC selects allowlisted IDs. */
  mcp?: McpLifecycleOptions | McpHostFactory;
  /** Trusted source transport assets and network policy; raw JSON never supplies these ports. */
  mcpSources?: Pick<McpSourceConfigurationOptions, 'variables' | 'http' | 'stdio' | 'oauth'>;
  /** Trusted finite child roles, never supplied by JSONC. */
  child?: readonly ChildRole[];
  /** Trusted explicit continuation authority. JSONC never registers an authorizer or enables it. */
  afterTurn?: AfterTurnPolicy;
  /** Trusted pure single compression slot. JSONC cannot provide callbacks or automatic authority. */
  compressor?: ContextCompressor;
  /** Explicit qualified host Shell assets/environment; JSONC cannot provide these. */
  shell?: ShellConfigurationOptions;
  /** Private metadata from the macOS desktop's installation scan. */
  macosTools?: import('./macos-tool-directories').MacToolDiscovery;
  /** Paired Windows Desktop only. Resolve the Store's pinned root-session backend. */
  shellForSession?: (rootSessionId: string) => Promise<ShellConfigurationOptions | undefined>;
  /** Trusted per-hop network policy/admission; JSONC can only select the ordinary Tool. */
  webFetch?: WebFetchConfigurationOptions;
  /** Trusted host transport, used for local protocol fixtures. */
  webSearchFetch?: typeof fetch;
  /** Trusted transport override scoped to the official OpenAI Responses model binding. */
  openAIResponsesFetch?: typeof fetch;
  /** Trusted browser assets and host ceiling; JSONC may only select existing Tool IDs. */
  browser?: BrowserConfigurationOptions | false;
  desktopBrowser?: DesktopBrowserEndpoint;
  /** Paired desktop renderer with a sandboxed visual surface. */
  desktopVisuals?: boolean;
  knownToolIds?: readonly string[];
  allowedToolCapabilities?: readonly string[];
  computerAccess?: () => Promise<boolean>;
}): ProcessHostConfiguration {
  const processBindings = createBindings(options, () => runBindings);
  const runBindings = createRunBinding(processBindings);
  return createConfiguration(processBindings, runBindings);
}
export type { McpHostFactory } from './configuration/shared';
