import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  type AfterTurnPolicy,
  AgentError,
  type AgentRuntime,
  agentLoopThreadAsset,
  ConfigurationPreparationCleanupError,
  type ContextCompressor,
  type ContextSource,
  prepareOutputDirectory,
  prepareOutputStaging,
  type RunConfiguration,
  type RuntimeOptions,
} from '@kite-ai/agent';
import { createAskUserExtension } from '@kite-ai/agent/ask-user';
import { browserObservePagesToolId, browserStructuredToolIds } from '@kite-ai/agent/browser';
import {
  ConfigurationError,
  type CredentialBackend,
  createConfigurationSnapshot,
  createCredentialVault,
  createOsCredentialBackend,
  type JsonObject,
  type McpRegistry,
  type ModelConfiguration,
  type NamedConfiguration,
  readConfigurationFile,
  resolveConfiguration,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { filesNativeAssets, imageAssets, pdfAssets } from '@kite-ai/agent/files';
import { ripgrepAsset } from '@kite-ai/agent/jobs/shell';
import {
  createMcpResourceModelSource,
  type McpLifecycleOptions,
  mcpResourceModelToolIds,
  mcpSchemaWorkerAssets,
} from '@kite-ai/agent/mcp';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import {
  builtinSkillInstallToolId,
  hostReadOnlyTool,
  type PermissionPolicyOptions,
  shellRiskReviewContractDigest,
} from '@kite-ai/agent/permissions';
import {
  createShellCommandPolicy,
  createShellConfiguration,
  readOnlySearchCommand,
  type ShellConfigurationOptions,
  shellToolIds,
} from '@kite-ai/agent/permissions/shell';
import {
  createPlanFiles,
  createPlanningValidation,
  type PlanningOptions,
} from '@kite-ai/agent/planning';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import { createSessionTitleExtension } from '@kite-ai/agent/session-title';
import { KnowledgeReadCleanupError, skillKnowledgeSourceId } from '@kite-ai/agent/sources';
import { sqliteStorageAssets } from '@kite-ai/agent/sqlite';
import type { RunRecord } from '@kite-ai/agent/storage';
import { WebFetchError, webExtractorAssets, webFetchBatchLimits } from '@kite-ai/agent/web-fetch';
import { reasoningEfforts } from '@kite-ai/ai';
import { createCompatibleModelBinding, type ReasoningEffort } from '@kite-ai/ai/sdk';
import { createAgentPluginStore, PluginSkillSnapshotUnavailable } from './agent-plugin-store';
import { createWorkspaceAssembly, legacySkillResourceToolId } from './assembly';
import { createRunModelAdapters } from './authorization-check-model';
import type { ProcessHostConfiguration } from './bootstrap';
import {
  type BrowserConfigurationOptions,
  createBrowserConfiguration,
} from './browser-configuration';
import {
  type ChildRole,
  createChildConfiguration,
  readSkillSelection,
  type SkillSelection,
} from './child-configuration';
import { CODEX_BASE_URL, createCodexLocalSource } from './codex-auth';
import {
  createSummaryCompressor,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
} from './compression-configuration';
import { defaultConfiguration, ordinaryHostConfigurationDefaults } from './configuration-defaults';
import { createConfigurationManagement } from './configuration-management';
import { createConversationSkillInstallCompletion } from './conversation-skill-install-completion';
import {
  conversationSkillRegistrationExtensionId,
  conversationSkillToolId,
  createConversationSkillRegistration,
} from './conversation-skill-registration';
import type { DesktopBrowserEndpoint } from './desktop-browser';
import { rememberDesktopModelBinding } from './desktop-model-host';
import { createDefaultFileCheckpointConfiguration } from './file-checkpoint-configuration';
import { readHostState } from './host-read';
import { createDefaultHostStatusSource } from './host-status';
import {
  discoverInstalledUserSkills,
  inheritEnabledPluginSkills,
  isManagedPluginSkillId,
} from './installed-user-skills';
import { createMcpConfiguration } from './mcp-configuration';
import { createMcpManagement } from './mcp-management';
import {
  createMcpSourceConfiguration,
  type McpSourceConfigurationOptions,
  mcpSourceRegistrationToolId,
  mcpSourcesExtensionId,
} from './mcp-source-configuration';
import { modelBindingDigest, parseModelPreset } from './model-options';
import {
  isSupportedModelProvider,
  modelProtocol,
  providerConnectionId,
  providerModelFetch,
} from './model-providers';
import { modelRequestCompression } from './model-request-compression';
import { resolveModelTransport } from './model-transport';
import {
  createDefaultPermissionConfiguration,
  defaultAutoReviewContract,
  directoryIndependentTool,
  parentAutoReviewContract,
} from './permission-configuration';
import {
  planningSnapshotDigest,
  readBusinessRunInputs,
  readPlanningIntent,
} from './planning-configuration';
import type { RegistryRuntime } from './registry-python-runtime';
import { acquireRemoteSkillDocument } from './remote-skill-document';
import {
  assertCompressionModelPreference,
  compressionModelPreference,
  hasCompressionArchiveTools,
} from './session-compression-model';
import {
  executionRootUnavailable,
  inspectExecutionRoot,
  isUnavailableExecutionRoot,
  resolveSessionExecutionRoot,
} from './session-execution-root';
import { assertSessionModelProtocol } from './session-model-protocol';
import { createDefaultSkillCatalogueSource } from './skill-catalogue';
import { disabledUserSkillIds } from './skill-source';
import { createTaskConfiguration, defaultTaskRoles } from './task-configuration';
import { createUserConfiguration, withoutProjectModels } from './user-configuration';
import { createUserMcpManagement } from './user-mcp-management';
import { disabledUserMcpSources } from './user-mcp-selection';
import {
  createWebFetchConfiguration,
  type WebFetchConfigurationOptions,
} from './web-fetch-configuration';
import { resolveWebTransport } from './web-fetch-proxy';
import { createSearchBindings } from './web-search-bindings';
import {
  inheritedSearchRoute,
  type SearchRoute,
  savedSearchRoute,
  savedServiceSnapshot,
} from './web-search-route';
import { createWebSearchTest } from './web-search-test';
import { createWorktreeHost, readOnlyWorktreeBoundary } from './worktree-host';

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

function savedBatchFetch(web: Json | undefined) {
  if (!web || typeof web !== 'object' || Array.isArray(web) || !Object.hasOwn(web, 'batch'))
    return false;
  if (planningSnapshotDigest(web.batch!) !== planningSnapshotDigest(webFetchBatchLimits))
    throw new AgentError('recovery_configuration_changed');
  return true;
}

/** Decode the same saved Service binding after each caller verifies its own outer identity. */
function readServiceRecoverySnapshot(snapshot: Json | undefined) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    snapshot.version !== 1 ||
    typeof snapshot.digest !== 'string' ||
    !snapshot.configuration ||
    typeof snapshot.configuration !== 'object' ||
    Array.isArray(snapshot.configuration) ||
    createConfigurationSnapshot(snapshot.configuration).digest !== snapshot.digest ||
    !snapshot.authorizationCheckPreset ||
    typeof snapshot.authorizationCheckPreset !== 'object' ||
    Array.isArray(snapshot.authorizationCheckPreset) ||
    !Object.hasOwn(snapshot, 'defaultAutoReview')
  )
    throw new AgentError('recovery_configuration_unavailable');
  const defaultAutoReview = defaultAutoReviewContract(
    snapshot.defaultAutoReview,
    snapshot.defaultAutoReviewDigest,
  );
  const capabilities = snapshot.actualCapabilities;
  return {
    snapshot,
    recovery: {
      digest: snapshot.digest,
      workspaceUnavailable: snapshot.workspaceUnavailable === true,
      contextTokenModelBindingDigest: snapshot.contextTokenModelBindingDigest,
      authorizationCheckPreset: snapshot.authorizationCheckPreset,
      planningSnapshot: snapshot.planning ?? null,
      mcpSourceSnapshot:
        snapshot.mcp && typeof snapshot.mcp === 'object' && !Array.isArray(snapshot.mcp)
          ? (snapshot.mcp.sources ?? null)
          : null,
      searchRoute: savedSearchRoute(snapshot.webSearch) ?? null,
      searchPresent: Object.hasOwn(snapshot, 'webSearch'),
      webSnapshot: snapshot.web ?? null,
      browserSnapshot: snapshot.browser ?? null,
      browserSnapshotPresent: Object.hasOwn(snapshot, 'browser'),
      browserCodeVisible:
        snapshot.modelHiddenToolIds === undefined ||
        (Array.isArray(snapshot.modelHiddenToolIds) &&
          !snapshot.modelHiddenToolIds.includes('browser.execute')),
      agentWaitHidden:
        Array.isArray(snapshot.modelHiddenToolIds) &&
        snapshot.modelHiddenToolIds.includes('task.events'),
      planningReadHidden:
        Array.isArray(snapshot.modelHiddenToolIds) &&
        snapshot.modelHiddenToolIds.includes('planning.read'),
      planningReadSelected:
        !!capabilities &&
        typeof capabilities === 'object' &&
        !Array.isArray(capabilities) &&
        Array.isArray(capabilities.tools) &&
        capabilities.tools.some(
          (tool) =>
            tool && typeof tool === 'object' && !Array.isArray(tool) && tool.id === 'planning.read',
        ),
      agentCompletionWake:
        snapshot.agentCompletionWake === 'after_parent_turn' ||
        snapshot.agentCompletionWake === 'per_result'
          ? snapshot.agentCompletionWake
          : undefined,
      agentCompletionBatchStatus:
        snapshot.agentCompletionWake === 'after_parent_turn' &&
        snapshot.agentCompletionBatchStatus === true,
      browserObservePagesSelected:
        !!capabilities &&
        typeof capabilities === 'object' &&
        !Array.isArray(capabilities) &&
        Array.isArray(capabilities.tools) &&
        capabilities.tools.some(
          (tool) =>
            tool &&
            typeof tool === 'object' &&
            !Array.isArray(tool) &&
            tool.id === browserObservePagesToolId &&
            tool.definitionVersion === '1' &&
            tool.extensionId === 'builtin.browser',
        ),
      shellSnapshot: snapshot.shell,
      executionRoot: snapshot.executionRoot,
      actualCapabilities: snapshot.actualCapabilities,
      projectSkillBindings: snapshot.projectSkillBindings,
      modelTransportSnapshot: snapshot.modelTransport ?? null,
      ...(Object.hasOwn(snapshot, 'readOnlyTaskSource')
        ? { readOnlyTaskSource: snapshot.readOnlyTaskSource }
        : {}),
      ...(defaultAutoReview ? { defaultAutoReview } : {}),
    },
  };
}

function recoverProjectSkillCapabilityFacts(
  assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>>,
  saved: Json | undefined,
  matchesSealedSkill?: (id: string, version: string) => boolean,
) {
  const { snapshotFacts, projectSkillBindings } = assembly;
  if (
    !saved ||
    typeof saved !== 'object' ||
    Array.isArray(saved) ||
    !Array.isArray(saved.skills) ||
    saved.skills.length !== snapshotFacts.skills.length
  )
    return snapshotFacts;
  const mutable = new Set(projectSkillBindings.map(({ id }) => id));
  const { digest: _currentDigest, ...facts } = snapshotFacts;
  const skills = facts.skills.map((entry, index) => {
    const original = (saved.skills as Json[])[index];
    if (
      !mutable.has(entry.id) ||
      !original ||
      typeof original !== 'object' ||
      Array.isArray(original) ||
      original.id !== entry.id ||
      typeof original.version !== 'string' ||
      !/^[a-f0-9]{64}$/.test(original.version) ||
      (matchesSealedSkill && !matchesSealedSkill(entry.id, entry.version))
    )
      return entry;
    return { ...entry, version: original.version };
  });
  const original = { ...facts, skills };
  const exact = {
    ...original,
    digest: createHash('sha256').update(JSON.stringify(original)).digest('hex'),
  };
  return planningSnapshotDigest(exact as unknown as Json) === planningSnapshotDigest(saved)
    ? exact
    : snapshotFacts;
}

const assemblyKeys = ['modelId', 'models', 'tools', 'skills', 'mcp'];
function readOnlyTaskGuidanceSource(root: string, description?: string): ContextSource {
  const content = [
    'This is a read-only task assignment: do not create, modify, or delete business files, make unauthorized network connections, or disclose task data outside its authorized scope.',
    'Necessary exploration may create temporary scripts and temporary artifacts within the inherited tool permissions, preferably in the private temporary directory. Keep business source, configuration and data unchanged; a temporary-looking name does not establish safety or permission.',
    'Read-only is a task constraint, not a separate approval mode or execution sandbox. You inherit the current parent permission mode and ordinary Shell sandbox; the actual permission checks and host restrictions still apply.',
    'Complete read-only Shell commands, including cat, command chains such as &&, and pipelines may be used when they fit the authorized task and current permissions. Command names or the number of commands do not establish their actual effects. Inspect the complete command, including scripts, substitutions, redirects, hooks, targets, and outgoing data.',
    'Use the actual Tool feedback to distinguish a task restriction, an approval refusal, a sandbox limit, and a technical failure. Do not replay unknown effects or bypass a real refusal. Correct a known unexecuted request only within the original authorized task and the applicable restriction.',
    ...(description ? [`Role assignment: ${description}`] : []),
  ].join('\n');
  return {
    id: 'builtin.task:read-only-assignment',
    kind: 'task_role',
    scope: root,
    role: 'system',
    content,
    digest: createHash('sha256').update(content).digest('hex'),
  };
}
function frozenReadOnlyTaskSource(root: string, value: Json): ContextSource {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !['id', 'kind', 'scope', 'role', 'content', 'digest'].includes(key),
    ) ||
    value.id !== 'builtin.task:read-only-assignment' ||
    value.kind !== 'task_role' ||
    value.scope !== root ||
    value.role !== 'system' ||
    typeof value.content !== 'string' ||
    value.digest !== createHash('sha256').update(value.content).digest('hex')
  )
    throw new AgentError('recovery_configuration_unavailable');
  return structuredClone(value) as unknown as ContextSource;
}
function assertSelectedToolVersions(
  toolIds: readonly string[],
  configurations: readonly NamedConfiguration[] | undefined,
  registrations: readonly Iterable<{ readonly id: string; readonly version: string }>[],
) {
  const tools = registrations.flatMap((definitions) => [...definitions]);
  for (const selected of configurations ?? []) {
    if (!toolIds.includes(selected.id)) continue;
    const actual = tools.find((tool) => tool.id === selected.id);
    if (
      actual &&
      selected.definitionVersion !== undefined &&
      selected.definitionVersion !== actual.version
    )
      throw new AgentError('tool_definition_version_unavailable');
  }
}
function explicitConfiguration(value: Json | undefined): JsonObject {
  if (value === undefined) return {};
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== 'configuration')
  )
    throw new ConfigurationError('invalid_host_configuration');
  const configuration = value.configuration ?? {};
  if (
    !configuration ||
    typeof configuration !== 'object' ||
    Array.isArray(configuration) ||
    Object.keys(configuration).some((key) => !assemblyKeys.includes(key))
  )
    throw new ConfigurationError('invalid_host_configuration');
  return structuredClone(configuration);
}
function commandSkills(value: Json): readonly string[] | undefined {
  const selection =
    value && typeof value === 'object' && !Array.isArray(value) ? value.selectedSkills : undefined;
  if (selection === undefined) return undefined;
  if (
    !Array.isArray(selection) ||
    selection.length > 256 ||
    selection.some((item) => typeof item !== 'string' || !item.length || item.length > 128)
  )
    throw new AgentError('invalid_skill_selection');
  return Object.freeze([...(selection as string[])]);
}
export type McpHostFactory = (host: {
  readonly profile: ProfileSelection;
  readonly credentialVault: ReturnType<typeof createCredentialVault>;
}) => McpLifecycleOptions;
/** New scoped configuration only; reading/binding happens per new Run, never during startup. */
export function createDefaultProcessConfiguration(options: {
  /** Same immutable identity as the actual HTTP Service; absent denies history queries. */
  observerSubjectId?: string;
  profile: ProfileSelection;
  /** Explicit owned configuration file for embedded hosts and tests; formal clients use the user directory. */
  userConfigurationPath?: string;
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
  knownToolIds?: readonly string[];
  allowedToolCapabilities?: readonly string[];
}): ProcessHostConfiguration {
  const localCodex =
    options.localCodex === false
      ? undefined
      : (options.localCodex ??
        (options.userConfigurationPath === undefined ? createCodexLocalSource() : undefined));
  const userConfiguration = createUserConfiguration(options.userConfigurationPath, localCodex);
  const codexProtectionPath = localCodex?.protectedAuthPath;
  const externalPermissionAuthority =
    options.permissions !== undefined || options.permissionPolicy !== undefined;
  const explicit = structuredClone(options.hostConfiguration);
  explicitConfiguration(explicit);
  const planningOptions = structuredClone({ completionGuidance: true, ...options.planning });
  const childRoles = structuredClone(options.child ?? defaultTaskRoles);
  const classifyDefaultTasks = !options.child;
  const browser = createBrowserConfiguration({
    runtime: () => {
      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
      return policyRuntime;
    },
    configuration: options.browser,
    desktopBrowser: options.desktopBrowser,
    resolveDesktopStoreId: async (context) => {
      if (!policyRuntime) throw Error('desktop_browser_store_unbound');
      const execution = await policyRuntime.getExecution(context.executionId);
      if (!execution || execution.sessionId !== context.sessionId || !execution.originStoreId)
        throw Error('desktop_browser_store_unbound');
      return execution.originStoreId;
    },
    privateDirectory: join(
      process.platform === 'win32'
        ? tmpdir()
        : process.platform === 'darwin'
          ? realpathSync('/tmp')
          : '/tmp',
      `kite-ab-${process.getuid?.() ?? 'user'}-${options.profile.profileAccessKey.slice(0, 16)}`,
    ),
  });
  const browserTools = new Map((browser.extension.tools ?? []).map((tool) => [tool.id, tool]));
  const shellOptions = options.shell ? structuredClone(options.shell) : undefined;
  const shellForSession = (rootSessionId: string) =>
    options.shellForSession
      ? options.shellForSession(rootSessionId)
      : Promise.resolve(shellOptions);
  const afterTurn = options.afterTurn
    ? Object.freeze({
        authorize: options.afterTurn.authorize.bind(options.afterTurn),
        ...(options.afterTurn.reuseDispatchAuthorization
          ? { reuseDispatchAuthorization: true as const }
          : {}),
      })
    : undefined;
  const selectedCompressor = options.compressor;
  const compressor: ContextCompressor | undefined =
    selectedCompressor &&
    Object.freeze({
      id: selectedCompressor.id,
      version: selectedCompressor.version,
      ...(selectedCompressor.windowBudget
        ? { windowBudget: Object.freeze({ ...selectedCompressor.windowBudget }) }
        : {}),
      prepare: selectedCompressor.prepare.bind(selectedCompressor),
      ...(selectedCompressor.shouldCompress
        ? { shouldCompress: selectedCompressor.shouldCompress.bind(selectedCompressor) }
        : {}),
      ...(selectedCompressor.validateSummary
        ? { validateSummary: selectedCompressor.validateSummary.bind(selectedCompressor) }
        : {}),
      ...(selectedCompressor.validateSummaryReport
        ? {
            validateSummaryReport:
              selectedCompressor.validateSummaryReport.bind(selectedCompressor),
          }
        : {}),
      ...(selectedCompressor.validateExpanded
        ? { validateExpanded: selectedCompressor.validateExpanded.bind(selectedCompressor) }
        : {}),
    });
  const task = createTaskConfiguration(childRoles);
  const gitWorktreeAvailable = (shell: ShellConfigurationOptions | undefined) =>
    shell?.windows?.kind !== 'powershell' || !!shell.windows.gitExecutable;
  const configurationDefaults = options.ordinaryHostTools
    ? ordinaryHostConfigurationDefaults(
        options.shell !== undefined,
        task.extension !== undefined,
        browser.available,
        options.desktopBrowser !== undefined,
        gitWorktreeAvailable(shellOptions),
      )
    : defaultConfiguration;
  const planning = createPlanningValidation(
    planningOptions,
    createPlanFiles(options.profile.profilePath),
    async (id) => {
      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
      const execution = await policyRuntime.getExecution(id);
      if (!execution) throw new AgentError('execution_scope_unavailable');
      return execution.input;
    },
    async (input, execution) => {
      if (
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        typeof input.command !== 'string'
      )
        return false;
      const session =
        options.shellForSession || shellOptions?.windows?.kind === 'powershell'
          ? await policyRuntime?.getSession(execution.sessionId)
          : undefined;
      const sessionShell = options.shellForSession
        ? session && (await shellForSession(session.rootSessionId))
        : shellOptions;
      if (!sessionShell) return false;
      const powerShell =
        sessionShell.windows?.kind === 'powershell' ? sessionShell.windows.powerShell : undefined;
      let workspace = options.profile.profilePath;
      let workdir: string | undefined;
      if (powerShell) {
        const selected = session && (await policyRuntime?.getWorkspace(session.workspaceId));
        if (!selected) return false;
        workspace = realpathSync.native(fileURLToPath(selected.rootUri));
        if (typeof input.workdir === 'string') {
          const path = resolve(workspace, input.workdir);
          if (path.startsWith('\\\\')) return false;
          workdir = realpathSync.native(path);
        }
      }
      const policy = await createShellCommandPolicy({
        cwd: workspace,
        shellExecutable: sessionShell.shellExecutable,
        powerShell,
      });
      const result = await policy.classify(input.command, undefined, workdir);
      if (result.powerShell) return result.powerShell.readOnly;
      return (
        !result.hardDenied &&
        readOnlySearchCommand(result, sessionShell.shellExecutable) !== undefined
      );
    },
    (execution, input) =>
      readOnlyWorktreeBoundary(policyRuntime, shellForSession, execution, input),
  );
  const askUser = createAskUserExtension();
  const builtinReadTools = new Map((askUser.tools ?? []).map((tool) => [tool.id, tool]));
  const vault = createCredentialVault({
    backend:
      options.credentialBackend ??
      createOsCredentialBackend({
        service: 'kite-agent',
        accountNamespace: `profile-${options.profile.profileAccessKey}`,
      }),
  });
  const userModelVault = options.credentialBackend
    ? vault
    : createCredentialVault({
        backend: createOsCredentialBackend({
          service: 'kite-agent',
          accountNamespace: 'user-models',
        }),
      });
  const modelVault: typeof vault = {
    ...userModelVault,
    async resolve(reference) {
      return (
        userConfiguration.resolveCredential(
          typeof reference === 'string' ? reference : reference.id,
        ) ?? (await userModelVault.resolve(reference))
      );
    },
  };
  const mcpOptions =
    typeof options.mcp === 'function'
      ? options.mcp({ profile: Object.freeze({ ...options.profile }), credentialVault: vault })
      : options.mcp;
  let policyRuntime: AgentRuntime | undefined;
  const runtimeAssets = () => {
    const storage = sqliteStorageAssets();
    const extractor = webExtractorAssets();
    const pdf = pdfAssets();
    const image = imageAssets();
    const compilers = [mcpSchemaWorkerAssets()];
    return [
      ...(codexProtectionPath === undefined ? [] : [codexProtectionPath]),
      process.execPath,
      fileURLToPath(import.meta.url),
      ripgrepAsset(),
      ...filesNativeAssets().map((asset) => fileURLToPath(asset)),
      fileURLToPath(storage.module),
      fileURLToPath(storage.worker),
      fileURLToPath(agentLoopThreadAsset()),
      ...storage.migrations.map((migration) => fileURLToPath(migration)),
      fileURLToPath(storage.preload),
      ...storage.observerModules.map((module) => fileURLToPath(module)),
      ...compilers.flatMap((assets) => [
        assets.worker,
        assets.checksum,
        assets.preload,
        ...assets.observerModules,
      ]),
      ...(options.shell
        ? [options.shell.supervisorPath, options.shell.bunExecutable, options.shell.shellExecutable]
        : []),
      ...(options.mcpSources?.stdio
        ? [options.mcpSources.stdio.guardianPath, options.mcpSources.stdio.bunExecutable]
        : []),
      ...(options.webFetch?.extractor ? [] : [extractor.worker, extractor.checksum]),
      pdf.worker,
      pdf.checksum,
      ...pdf.dependencies,
      image.child,
      image.checksum,
      ...image.dependencies,
      browser.privateDirectory,
      ...browser.runtimeAssets,
      ...(options.runtimeAssets ?? []),
    ];
  };
  const skillFileReaders = new Map<
    string,
    {
      sessionId: string;
      read: Awaited<ReturnType<typeof createWorkspaceAssembly>>['readSkillFile'];
    }
  >();
  const files = createDefaultFileCheckpointConfiguration({
    profile: options.profile,
    userConfigurationRoot: dirname(userConfiguration.path),
    runtimeAssets,
    readSkillFile(context, path) {
      const reader = context.runId ? skillFileReaders.get(context.runId) : undefined;
      if (!reader || reader.sessionId !== context.sessionId)
        throw new AgentError('skill_resource_denied');
      return reader.read(path);
    },
    runtime: () => {
      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
      return policyRuntime;
    },
  });
  const skillInstallCompletion = createConversationSkillInstallCompletion(() => {
    if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
    return policyRuntime;
  });
  const conversationSkillRegistration = options.desktopBrowser
    ? createConversationSkillRegistration({
        userSkillRoot: join(dirname(userConfiguration.path), 'skills'),
        completion: skillInstallCompletion.extension,
        bindLocalRead: files.bindSkillRead,
        async readAvailableCapabilities(context) {
          const runtime = policyRuntime;
          if (!runtime || !context.runId) return [];
          const tool = await runtime.getExecution(context.executionId);
          if (
            !tool ||
            tool.kind !== 'tool' ||
            tool.sessionId !== context.sessionId ||
            tool.runId !== context.runId ||
            tool.definitionId !== conversationSkillToolId
          )
            return [];
          const source = tool.decisionSource;
          if (
            !source ||
            typeof source !== 'object' ||
            Array.isArray(source) ||
            source.kind !== 'model_decision' ||
            typeof source.modelExecutionId !== 'string'
          )
            return [];
          const command = await runtime.getCommand(tool.originCommandId);
          const model = await runtime.getExecution(source.modelExecutionId);
          if (
            !command ||
            !model ||
            model.kind !== 'model' ||
            model.status !== 'succeeded' ||
            model.originCommandId !== command.id ||
            command.originStoreId !== tool.originStoreId ||
            command.sessionId !== tool.sessionId ||
            model.originStoreId !== tool.originStoreId ||
            model.sessionId !== tool.sessionId ||
            model.runId !== tool.runId
          )
            return [];
          const snapshot = await runtime.readModelInput({
            expectedStoreId: tool.originStoreId,
            sessionId: tool.sessionId,
            subjectId: command.subjectId,
            executionId: model.id,
            signal: context.signal,
          });
          if (snapshot.confirmation !== 'succeeded' || snapshot.runId !== tool.runId) return [];
          const selected = new Set(snapshot.metadata.assembly?.tools.map(({ id }) => id) ?? []);
          return [
            ...new Set([
              ...(options.allowedToolCapabilities ?? []),
              ...(browser.structuredAvailable ? ['browser.execute'] : []),
            ]),
          ].filter((id) => selected.has(id));
        },
        async remote(url, binding, scoped) {
          const explicit = options.webFetch?.network;
          if (options.webFetch?.unavailableReason)
            throw new WebFetchError(options.webFetch.unavailableReason);
          const transport =
            explicit ?? (await resolveWebTransport(userConfiguration.read().value.webFetch));
          if ('unavailableReason' in transport && typeof transport.unavailableReason === 'string')
            throw new WebFetchError(transport.unavailableReason);
          return acquireRemoteSkillDocument(url, binding, {
            ...scoped,
            network: { ...transport, policy: explicit?.policy ?? { mode: 'public' } },
            async admitHop(hop, request) {
              const owner = await scoped.admitHop(hop, request);
              if (!owner.allowed || !explicit) return owner;
              const host = await explicit.admitHop(hop, request);
              return {
                allowed: host.allowed === true && !!host.revision,
                revision: owner.revision,
              };
            },
          });
        },
        runtime: () => {
          if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
          return policyRuntime;
        },
      })
    : undefined;
  const fileTools = new Map(files.tools.map((tool) => [tool.id, tool]));
  const builtinExtensions = [
    askUser,
    ...(conversationSkillRegistration ? [conversationSkillRegistration] : []),
    planning.extension,
    files.extension,
    browser.extension,
    ...(task.extension ? [task.extension] : []),
  ];
  const sourceOptions = options.mcpSources;
  const plugins = createAgentPluginStore(
    options.profile.profilePath,
    undefined,
    options.registryRuntime,
  );
  let oauthSerialLocks: NonNullable<RuntimeOptions['workspaceSerialLocks']> | undefined;
  const mcpSources = createMcpSourceConfiguration({
    ...(options.observerSubjectId === undefined
      ? {}
      : { observerSubjectId: options.observerSubjectId }),
    profile: options.profile,
    runtime: () => {
      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
      return policyRuntime;
    },
    credentialVault: vault,
    pluginMcpSources: (workspaceId) => plugins.mcpSources(workspaceId),
    registryPluginCredential: plugins.registryCredential,
    registryPackageConfiguration: plugins.registryPackageConfiguration,
    writeRegistryPackageConfiguration: plugins.writeRegistryPackageConfiguration,
    publishRegistryPackageEnvironment: plugins.publishRegistryPackageEnvironment,
    registryPackageEnvironment: plugins.registryPackageEnvironment,
    registryRuntime: options.registryRuntime,
    registryPluginPythonRevision: plugins.registryPythonRevision,
    preparePluginStdio: plugins.prepareStdio,
    isRegistryStdioSource: plugins.isRegistryStdioSource,
    pluginConnectionChecks: plugins,
    ...(sourceOptions?.variables ? { variables: sourceOptions.variables.bind(sourceOptions) } : {}),
    ...(sourceOptions?.http ? { http: sourceOptions.http } : {}),
    ...(sourceOptions?.stdio ? { stdio: sourceOptions.stdio } : {}),
    oauth: { ...sourceOptions?.oauth, serialLocks: () => oauthSerialLocks },
    programmaticServerIds: (mcpOptions?.servers ?? []).map((server) => server.id),
    selection: (_scope, workspaceRoot) => {
      const user = userConfiguration.read().value;
      const workspace = readConfigurationFile({
        path: join(workspaceRoot, 'kite-agent.jsonc'),
      }).value;
      const current = explicitConfiguration(explicit);
      return {
        present: [user, workspace, current].some((layer) => Object.hasOwn(layer, 'mcp')),
        disabledUserServerIds: disabledUserMcpSources(user),
        configurations:
          resolveConfiguration({
            defaults: configurationDefaults,
            user,
            workspace: withoutProjectModels(workspace),
            explicit: current,
          }).mcp ?? [],
      };
    },
  });
  if (mcpOptions?.scopedSources) throw new AgentError('mcp_source_host_conflict');
  const mcp = createMcpConfiguration({
    ...(mcpOptions ?? { servers: [] }),
    scopedSources: mcpSources.sourcePort,
  });
  const registeredMcp = (mcpOptions?.servers ?? []).map((server) => {
    const connection = mcp
      .listCapabilities()
      .find(
        (capability) =>
          capability.kind === 'job' && capability.definitionId === `mcp.connection.${server.id}`,
      );
    if (!connection) throw new AgentError('mcp_server_unavailable');
    return {
      id: server.id,
      configDigest: connection.definitionVersion,
      transport: server.transport.type,
      source: {
        kind: 'programmatic' as const,
        id: `host:${server.id}`,
        revision: connection.definitionVersion,
      },
      admitted: !!mcpOptions?.transportPort,
    };
  });
  const mcpRegistry: McpRegistry = {
    revision: createHash('sha256').update(JSON.stringify(registeredMcp)).digest('hex'),
    servers: registeredMcp,
  };
  const web = createWebFetchConfiguration(
    options.webFetch ?? {
      network: {
        policy: { mode: 'public' },
        admitHop: async () => ({ allowed: true, revision: 'default-public-network-1' }),
      },
    },
  );
  const webTools = new Map((web.extension.tools ?? []).map((tool) => [tool.id, tool]));
  let automaticWeb = web;
  const mcpManagement = createMcpManagement({
    userConfigurationPath: userConfiguration.path,
    runtime: () => {
      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
      return policyRuntime;
    },
    profile: options.profile,
    explicit: () => explicitConfiguration(explicit),
    managedPluginMcpIds: ({ workspaceId }) =>
      new Set(
        plugins
          .mcpSources(workspaceId)
          .map((entry) => managedPluginMcpServerId(entry.pluginId, entry.name)),
      ),
    registry: (scope) => {
      const sources = mcpSources.registry(scope);
      const servers = [
        ...mcpRegistry.servers,
        ...sources.servers.filter(
          (source) => !mcpRegistry.servers.some((server) => server.id === source.id),
        ),
      ];
      return {
        revision: createHash('sha256')
          .update(
            JSON.stringify({ static: mcpRegistry.revision, sources: sources.revision, servers }),
          )
          .digest('hex'),
        servers,
      };
    },
  });
  const runtimeForSearch = () => {
    if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
    return policyRuntime;
  };
  const configurationManagement = (runtime: AgentRuntime | undefined) =>
    createConfigurationManagement({
      userConfiguration,
      profile: options.profile,
      runtime,
      vault: modelVault,
      persistence: options.credentialBackend?.kind ?? 'os',
      explicit: () => explicitConfiguration(explicit),
    });
  const search = createSearchBindings({
    runtime: runtimeForSearch,
    modelVault,
    profileAccessKey: options.profile.profileAccessKey,
    fetch: options.webSearchFetch,
    localCodex: localCodex || undefined,
    allowNative: (scope) => permissionConfiguration.nativeSearchAllowed(scope),
    qualified: (scope) => searchTest.isNativeQualified(scope),
  });
  const searchTest = createWebSearchTest({
    runtime: runtimeForSearch,
    readSettings: (expectedStoreId) =>
      configurationManagement(runtimeForSearch()).readWebSearch({ expectedStoreId }),
    async resolveRoute(scope) {
      const runtime = runtimeForSearch();
      const user = userConfiguration.read().value;
      const preference = await runtime.readLatestBusinessModelPreference(scope);
      const host = explicitConfiguration(explicit);
      const effective = resolveConfiguration({
        defaults: configurationDefaults,
        user,
        explicit: host,
      });
      const id = preference?.modelId ?? effective.modelId;
      const model = effective.models?.find((m) => m.id === id && m.enabled !== false);
      // A completed Run identifies the model, even when list order supplied it. Only an explicit
      // model selection on its original command can override the configured search default.
      const run = preference && (await runtime.getRun(preference.runId));
      const command = run && (await runtime.getCommand(run.originCommandId));
      const requested = command?.request;
      const selectedModelId =
        requested &&
        typeof requested === 'object' &&
        !Array.isArray(requested) &&
        typeof requested.modelId === 'string' &&
        requested.modelId === id
          ? requested.modelId
          : typeof host.modelId === 'string'
            ? host.modelId
            : undefined;
      return search.test(user, model, scope, selectedModelId);
    },
  });
  const businessTools = new Map((planning.extension.tools ?? []).map((tool) => [tool.id, tool]));
  const permissionConfiguration = createDefaultPermissionConfiguration({
    profile: options.profile,
    authority: options,
    webSearchTestExtension: searchTest.extension,
    externalPermissionAuthority,
    afterTurn,
    nativeShellRead: shellOptions?.platform === 'darwin' && process.platform === 'darwin',
    childRoles,
    defaultTaskRoles: classifyDefaultTasks,
    defaultAutoReview: !options.authorizationCheck && !options.permissions,
    readRuntime: () => policyRuntime,
    bindRuntime: (runtime) => {
      policyRuntime = runtime;
    },
    planning,
    files,
    task,
    browser,
    mcp,
    mcpManagement,
    mcpSources,
    authorizeTitle: (request) => titles.authorize(request),
    async readGlobalMcpAdmissionError(request) {
      if (!policyRuntime) return 'execution_scope_unavailable';
      const session = await policyRuntime.getSession(request.sessionId);
      const workspace = session && (await policyRuntime.getWorkspace(session.workspaceId));
      if (!workspace) return 'execution_scope_unavailable';
      const root = fileURLToPath(workspace.rootUri);
      const user = userConfiguration.read().value;
      const project = readConfigurationFile({ path: join(root, 'kite-agent.jsonc') }).value;
      const current = explicitConfiguration(explicit);
      const effective = resolveConfiguration({
        defaults: configurationDefaults,
        user,
        workspace: withoutProjectModels(project),
        explicit: current,
      });
      const execution = await policyRuntime.getExecution(request.executionId);
      const command = execution && (await policyRuntime.getCommand(execution.originCommandId));
      if (!session || !command) return 'execution_scope_unavailable';
      const selectedSources = mcpSources.select(
        await mcpSources.capture({ command, session, workspace }),
        {
          present: [user, project, current].some((layer) => Object.hasOwn(layer, 'mcp')),
          disabledUserServerIds: disabledUserMcpSources(user),
          configurations: effective.mcp ?? [],
        },
      );
      const error =
        selectedSources.admissionError(request) ??
        mcp
          .select(
            effective.mcp?.filter(
              (server) =>
                mcpRegistry.servers.some((registered) => registered.id === server.id) ||
                !/^mcp-[a-f0-9]{64}$/.test(server.id),
            ),
            [],
            selectedSources.servers,
          )
          .admissionError(request);
      return error;
    },
  });
  const titles = createSessionTitleExtension({
    runtime: () => {
      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
      return policyRuntime;
    },
    resolveModel: ({ modelId, run, signal, ...input }) =>
      resolveConfigurationBinding(input, { modelId, modelOnly: true, titleSource: run, signal }),
  });
  const resolveModel = async (
    selected: ModelConfiguration,
    transport: Awaited<ReturnType<typeof resolveModelTransport>>,
    sessionId: string,
    defaultShellReview: boolean,
  ) => {
    if (selected.provider === 'codex') {
      if (!localCodex) throw new ConfigurationError('codex_auth_required');
      if (selected.baseURL !== CODEX_BASE_URL || typeof selected.providerName !== 'string')
        throw new ConfigurationError('invalid_model_configuration');
      const preset = parseModelPreset(selected.options);
      if (preset.maxOutputTokens !== undefined)
        throw new ConfigurationError('codex_model_options_unsupported');
      const credentials = await localCodex.binding(selected.providerName, transport.fetch);
      const binding = createCompatibleModelBinding({
        name: 'codex',
        protocol: modelProtocol(selected.provider, selected.protocol),
        baseURL: CODEX_BASE_URL,
        modelId: selected.model,
        ...credentials,
      });
      return createRunModelAdapters({
        modelId: selected.id,
        models: new Map([[selected.id, binding]]),
        preset,
        limitCheckOutput: false,
        supportsCheckReasoning: true,
      });
    }
    const apiKey =
      selected.credentialRef === undefined
        ? undefined
        : await modelVault.resolve(selected.credentialRef);
    const provider = {
      name: selected.provider,
      protocol: modelProtocol(selected.provider, selected.protocol),
      baseURL: selected.baseURL!,
      modelId: selected.model,
      apiKey,
      ...(selected.provider === 'deepseek' ? { accountId: providerConnectionId(selected) } : {}),
    };
    const binding = createCompatibleModelBinding({
      ...provider,
      fetch: modelRequestCompression(
        {
          provider: selected.provider,
          protocol: modelProtocol(selected.provider, selected.protocol),
          baseURL: selected.baseURL!,
        },
        providerModelFetch(
          selected.baseURL!,
          sessionId,
          selected.provider === 'openai' &&
            selected.protocol === 'responses' &&
            /^https:\/\/api\.openai\.com\/v1\/?$/.test(selected.baseURL!)
            ? (options.openAIResponsesFetch ?? transport.fetch)
            : transport.fetch,
        ),
      ),
    });
    const preset = parseModelPreset(selected.options);
    const adapters = createRunModelAdapters({
      modelId: selected.id,
      models: new Map([[selected.id, binding]]),
      preset,
      limitCheckOutput: !defaultShellReview,
      supportsCheckReasoning: preset.reasoningEffort !== undefined,
    });
    if (
      !(
        options.openAIResponsesFetch &&
        selected.provider === 'openai' &&
        provider.protocol === 'responses' &&
        /^https:\/\/api\.openai\.com\/v1\/?$/.test(provider.baseURL)
      )
    )
      rememberDesktopModelBinding(adapters.model, {
        provider,
        preset,
        transport: transport.workerBinding,
      });
    return adapters;
  };
  type ResolveInput = Parameters<NonNullable<RuntimeOptions['resolveRunConfiguration']>>[0];
  const resolveConfigurationBinding = async (
    { command, session, workspace, modelSelection, activeRun }: ResolveInput,
    selection?: {
      modelId: string;
      inheritedModelPreset?: { options?: JsonObject };
      modelOnly?: boolean;
      unavailableWorkspaceSnapshot?: JsonObject;
      titleSource?: RunRecord;
      signal?: AbortSignal;
      toolIds?: readonly string[];
      inheritedModelHiddenToolIds?: readonly string[];
      parentSearch?: SearchRoute | null;
      parentBatchFetch?: boolean;
      allowChildNative?: boolean;
      skillSelection?: SkillSelection;
      mcpParent?: Parameters<typeof mcpSources.deriveChildSelection>[0];
      parentTools?: Parameters<
        NonNullable<RuntimeOptions['resolveChildRunConfiguration']>
      >[0]['parentTools'];
      inheritDynamicMcp?: boolean;
      allowMissingInheritedSearch?: boolean;
      readOnlyTask?: boolean;
      readOnlyTaskDescription?: string;
      defaultAutoReview?: 'shell_risk' | null;
    },
    recovery?: ReturnType<typeof readServiceRecoverySnapshot>['recovery'] & {
      signal: AbortSignal;
      runIdentity?: { runId: string; sessionId: string };
      manifestTools?: Json;
      newChildTurn?: boolean;
      allowProjectSkillContentChange?: true;
      sealedSkillSources?: readonly ContextSource[];
      pendingWebApprovalTools?: readonly string[];
      originalModelBindingDigest?: Json;
    },
  ) => {
    let modelTransport: Awaited<ReturnType<typeof resolveModelTransport>> | undefined;
    const signal = recovery?.signal ?? selection?.signal;
    try {
      signal?.throwIfAborted();
      const existingRunIdentity =
        recovery?.runIdentity ??
        (activeRun ? { runId: activeRun.id, sessionId: activeRun.sessionId } : undefined);
      const inheritedReview = recovery
        ? recovery.defaultAutoReview
        : selection?.defaultAutoReview === null
          ? undefined
          : (selection?.defaultAutoReview ?? 'shell_risk');
      if (
        (options.authorizationCheck || options.permissions) &&
        ((recovery && inheritedReview) || selection?.defaultAutoReview === 'shell_risk')
      )
        throw new AgentError('recovery_configuration_changed');
      const defaultAutoReview =
        !options.authorizationCheck && !options.permissions ? inheritedReview : undefined;
      const businessInputs = readBusinessRunInputs(command.request);
      const activeSnapshot = savedServiceSnapshot(activeRun?.configuration);
      const frozenCapabilities = recovery?.actualCapabilities ?? activeSnapshot?.actualCapabilities;
      const hasFrozenSkillTool = (id: string, extensionId: string) =>
        frozenCapabilities &&
        typeof frozenCapabilities === 'object' &&
        !Array.isArray(frozenCapabilities) &&
        Array.isArray(frozenCapabilities.tools) &&
        frozenCapabilities.tools.some(
          (tool) =>
            tool &&
            typeof tool === 'object' &&
            !Array.isArray(tool) &&
            tool.id === id &&
            tool.definitionVersion === '1' &&
            tool.extensionId === extensionId,
        );
      const keepLegacySkillResource = hasFrozenSkillTool(
        legacySkillResourceToolId,
        'builtin.skills',
      );
      const keepFrozenSkillRegistration =
        !!conversationSkillRegistration &&
        hasFrozenSkillTool(conversationSkillToolId, conversationSkillRegistrationExtensionId);
      const keepFrozenSkillInstall =
        !!conversationSkillRegistration &&
        hasFrozenSkillTool(builtinSkillInstallToolId, conversationSkillRegistrationExtensionId);
      // MCP source tools are owned by the process extension, so their frozen selection
      // is recorded in the Run manifest rather than the workspace assembly's facts.
      const activeManifest = activeRun?.configuration;
      const frozenTools = recovery
        ? recovery.manifestTools
        : activeManifest && typeof activeManifest === 'object' && !Array.isArray(activeManifest)
          ? activeManifest.tools
          : undefined;
      const keepLegacyMcpRegistration =
        Array.isArray(frozenTools) &&
        frozenTools.some(
          (tool) =>
            tool &&
            typeof tool === 'object' &&
            !Array.isArray(tool) &&
            tool.id === mcpSourceRegistrationToolId &&
            tool.version === '1' &&
            tool.extensionId === mcpSourcesExtensionId,
        );
      let planningIntent =
        recovery || activeSnapshot
          ? readPlanningIntent(recovery?.planningSnapshot ?? activeSnapshot?.planning ?? null)
          : selection
            ? null
            : businessInputs.planning;
      const interactivePlan = planningIntent?.mode === 'plan';
      const requirePlan = planningOptions.requirePlan === true || interactivePlan;
      const skillSelection = selection
        ? (selection.skillSelection?.requested ?? undefined)
        : commandSkills(command.request);
      const inheritedSkills = selection?.skillSelection;
      const restoringOriginal = !!recovery?.runIdentity || recovery?.newChildTurn === true;
      let recoveredManagedSkills: ReturnType<typeof plugins.recoverSkills> | undefined;
      if (restoringOriginal && skillSelection?.length !== 0)
        recoveredManagedSkills = (inheritedSkills?.sealedPlugins ?? []).flatMap((pin) => {
          try {
            return plugins.recoverSkills([pin]);
          } catch (error) {
            if (error instanceof PluginSkillSnapshotUnavailable) return [];
            throw error;
          }
        });
      const user = (await readHostState(() => userConfiguration.read(), signal)).value;
      const disabledSkills = restoringOriginal ? undefined : disabledUserSkillIds(user);
      let workspaceUnavailable =
        selection?.unavailableWorkspaceSnapshot !== undefined ||
        recovery?.pendingWebApprovalTools !== undefined ||
        recovery?.workspaceUnavailable === true ||
        (!selection && activeSnapshot?.workspaceUnavailable === true);
      const legacyUnavailableRun =
        selection?.unavailableWorkspaceSnapshot !== undefined ||
        (!selection &&
          activeSnapshot?.workspaceUnavailable === true &&
          !Object.hasOwn(activeSnapshot, 'authorizationCheckPreset'));
      let lostExecutionRoot = false;
      const withoutWorkspace = () => workspaceUnavailable || lostExecutionRoot;
      const canChatWithoutWorkspace =
        !selection &&
        !recovery &&
        !activeRun &&
        session.parentSessionId === null &&
        (command.kind === 'context.compress' ||
          ((command.kind === 'run.start' || command.kind === 'input.follow_up') && !requirePlan));
      const rootSelection =
        policyRuntime && !workspaceUnavailable
          ? await resolveSessionExecutionRoot(policyRuntime, {
              sessionId: session.id,
              ...(recovery?.executionRoot &&
              typeof recovery.executionRoot === 'object' &&
              !Array.isArray(recovery.executionRoot) &&
              typeof recovery.executionRoot.epoch === 'string'
                ? { epoch: recovery.executionRoot.epoch, requireCurrent: false }
                : {}),
            })
              .then(async (selectedRoot) => {
                if (
                  canChatWithoutWorkspace &&
                  selectedRoot.binding.effectiveRootUri !== workspace.rootUri
                )
                  await inspectExecutionRoot(workspace.rootUri);
                return selectedRoot;
              })
              .catch((error: unknown) => {
                if (!canChatWithoutWorkspace || !isUnavailableExecutionRoot(error)) throw error;
                workspaceUnavailable = true;
                return undefined;
              })
          : undefined;
      let root: string;
      try {
        const uri = new URL(workspace.rootUri);
        if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost'))
          throw new Error();
        root = rootSelection?.root ?? fileURLToPath(uri);
      } catch {
        throw new ConfigurationError('workspace_configuration_unavailable');
      }
      // A recovered binding uses its original source, never today's role text. Old runs retain absence.
      const readOnlyTaskSource = recovery
        ? recovery.readOnlyTaskSource === undefined
          ? undefined
          : frozenReadOnlyTaskSource(root, recovery.readOnlyTaskSource)
        : selection?.readOnlyTask
          ? readOnlyTaskGuidanceSource(root, selection.readOnlyTaskDescription)
          : undefined;
      if (readOnlyTaskSource && !selection?.readOnlyTask)
        throw new AgentError('recovery_configuration_unavailable');
      const project = workspaceUnavailable
        ? {}
        : (
            await readHostState(
              () => readConfigurationFile({ path: join(root, 'kite-agent.jsonc') }),
              signal,
            )
          ).value;
      if (project.webFetch !== undefined)
        throw new ConfigurationError('web_configuration_user_only');
      if (user.browser !== undefined || project.browser !== undefined)
        throw new ConfigurationError('browser_configuration_host_owned');
      const current = explicitConfiguration(explicit);
      const request =
        modelSelection ??
        (command.request as { modelId?: string; reasoningEffort?: ReasoningEffort });
      let compressionPreference: ReturnType<typeof compressionModelPreference> | undefined;
      let historicalCompressionTarget: ReturnType<typeof compressionModelPreference> | undefined;
      const implicitCompressionModel =
        current.modelId === undefined && request.modelId === undefined;
      if (
        !selection &&
        !recovery &&
        (command.kind === 'context.compress' || command.kind === 'context.compression.reset')
      ) {
        if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
        const metadata = await policyRuntime.getMetadata();
        const preference = await policyRuntime.readLatestBusinessModelPreference({
          expectedStoreId: metadata.storeId,
          sessionId: session.id,
          subjectId: command.subjectId,
        });
        if (preference) {
          const run = await policyRuntime.getRun(preference.runId);
          if (!run || run.sessionId !== session.id || run.status !== 'completed')
            throw new AgentError('session_model_preference_unavailable');
          historicalCompressionTarget = compressionModelPreference(run, preference.modelId);
          if (implicitCompressionModel) {
            compressionPreference = historicalCompressionTarget;
            current.modelId = compressionPreference.modelId;
          }
        }
      }
      if (modelSelection) current.modelId = modelSelection.modelId;
      else if (selection) current.modelId = selection.modelId;
      else if (request.modelId !== undefined) current.modelId = request.modelId;
      const explicitBrowser = [user, project, current]
        .flatMap((layer) => (Array.isArray(layer.tools) ? layer.tools : []))
        .filter((tool) => tool && typeof tool === 'object' && !Array.isArray(tool)) as JsonObject[];
      const legacyBrowser =
        explicitBrowser.some(
          (tool) =>
            typeof tool.id === 'string' &&
            browser.toolIds.includes(tool.id) &&
            tool.id !== 'browser.execute' &&
            tool.enabled !== false,
        ) &&
        !explicitBrowser.some((tool) => tool.id === 'browser.execute' && tool.enabled !== false);
      const legacyRecovery =
        recovery?.browserSnapshot &&
        typeof recovery.browserSnapshot === 'object' &&
        !Array.isArray(recovery.browserSnapshot) &&
        recovery.browserSnapshot.execution === undefined;
      const runShellOptions = await shellForSession(session.rootSessionId);
      const runDefaults =
        options.ordinaryHostTools &&
        (options.shellForSession || (options.desktopBrowser && (legacyBrowser || legacyRecovery)))
          ? ordinaryHostConfigurationDefaults(
              runShellOptions !== undefined,
              task.extension !== undefined,
              browser.available,
              !!options.desktopBrowser && !legacyBrowser && !legacyRecovery,
              gitWorktreeAvailable(runShellOptions),
            )
          : configurationDefaults;
      const effective = resolveConfiguration({
        defaults: keepLegacySkillResource
          ? {
              ...runDefaults,
              tools: runDefaults.tools.flatMap((tool) =>
                tool.id === 'skills.load' ? [tool, { id: legacySkillResourceToolId }] : [tool],
              ),
            }
          : runDefaults,
        user,
        workspace: withoutProjectModels(project),
        explicit: current,
      });
      const selected = effective.models?.find((model) => model.id === effective.modelId);
      if (!selected || selected.enabled === false)
        throw new ConfigurationError('model_unavailable');
      if (compressionPreference) assertCompressionModelPreference(compressionPreference, selected);
      if (!isSupportedModelProvider(selected.provider))
        throw new ConfigurationError('model_provider_unsupported');
      if (!selected.baseURL || !selected.model)
        throw new ConfigurationError('invalid_model_configuration');
      const contextTokenModelBindingDigest = modelBindingDigest(selected);
      if (!selection || workspaceUnavailable || (recovery && !selection.modelOnly))
        await assertSessionModelProtocol(
          policyRuntime,
          session.id,
          modelProtocol(selected.provider, selected.protocol),
        );
      // Default child roles use the settings that actually bound the parent's model.
      // Explicit role models and their persisted recovery retain their own preset.
      if (selection?.inheritedModelPreset) {
        if (selection.inheritedModelPreset.options === undefined) delete selected.options;
        else selected.options = structuredClone(selection.inheritedModelPreset.options);
      }
      if (
        (!selection || workspaceUnavailable || recovery?.runIdentity || selection.titleSource) &&
        request.reasoningEffort !== undefined
      ) {
        selected.options = { ...selected.options, reasoningEffort: request.reasoningEffort };
      }
      if (
        compressionPreference?.reasoningEffort !== undefined &&
        request.reasoningEffort === undefined
      )
        selected.options = {
          ...selected.options,
          reasoningEffort: compressionPreference.reasoningEffort,
        };
      const actualOptions = parseModelPreset(selected.options);
      if (
        recovery?.pendingWebApprovalTools &&
        modelBindingDigest(selected) !== recovery.originalModelBindingDigest
      )
        throw new AgentError('recovery_configuration_changed');
      // Preserve the non-Skill credential/shape preflight before constructing any
      // adapters. Skill rows are validated locally by discovery, then the exact
      // selected subset is included in the final immutable snapshot below.
      createConfigurationSnapshot({ ...effective, skills: [] });
      modelTransport = await resolveModelTransport();
      signal?.throwIfAborted();
      if (selection?.modelOnly || legacyUnavailableRun) {
        if (selection?.titleSource) {
          const manifest = selection.titleSource.configuration as {
            modelId?: string;
            snapshot?: Json;
          };
          let saved = manifest.snapshot as Record<string, Json> | undefined;
          if (saved?.kind === 'human_input_processing')
            saved = saved.originalConfiguration as Record<string, Json>;
          const digest = modelBindingDigest(selected);
          // Older seals included the maintenance estimate when the model declared no window.
          if (
            manifest.modelId !== selected.id ||
            !saved ||
            saved.version !== 1 ||
            !saved.configuration ||
            typeof saved.configuration !== 'object' ||
            Array.isArray(saved.configuration) ||
            createConfigurationSnapshot(saved.configuration).digest !== saved.digest ||
            (saved.modelBindingDigest !== digest &&
              (selected.modelCapabilities?.contextWindowTokens !== undefined ||
                saved.modelBindingDigest !==
                  modelBindingDigest({
                    ...selected,
                    modelCapabilities: {
                      ...selected.modelCapabilities,
                      contextWindowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
                    },
                  }))) ||
            planningSnapshotDigest(saved.modelTransport ?? null) !==
              planningSnapshotDigest(modelTransport.snapshot)
          )
            throw new AgentError('session_title_configuration_changed');
        }
        const snapshot = {
          ...createConfigurationSnapshot({ ...effective, tools: [], skills: [] }),
          modelTransport: modelTransport.snapshot,
          ...(workspaceUnavailable
            ? {
                workspaceUnavailable: true,
                modelBindingDigest: modelBindingDigest(selected),
                contextTokenModelBindingDigest,
                ...(modelSelection ? { modelSelection } : {}),
              }
            : {}),
        } as unknown as JsonObject;
        if (
          selection?.unavailableWorkspaceSnapshot &&
          !isDeepStrictEqual(snapshot, selection.unavailableWorkspaceSnapshot)
        )
          throw new AgentError('recovery_configuration_changed');
        const resolved = await resolveModel(
          selected,
          modelTransport,
          session.id,
          defaultAutoReview === 'shell_risk',
        );
        signal?.throwIfAborted();
        return {
          model: resolved.model,
          modelId: selected.id,
          dispose: modelTransport.close,
          toolIds: [],
          extensions: [],
          permissions: permissionConfiguration.forModelOnly(selected.id, workspaceUnavailable),
          snapshot,
        } satisfies RunConfiguration;
      }
      if (recovery?.searchPresent && !recovery.searchRoute)
        throw new AgentError('recovery_configuration_unavailable');
      const searchBinding = await search.bind({
        user,
        model: selected,
        // current holds an explicit host, command, child or reconstructed Run choice; the
        // effective business-model fallback alone cannot pick between independent search accounts.
        selectedModelId: typeof current.modelId === 'string' ? current.modelId : undefined,
        scope: {
          sessionId: session.id,
          expectedStoreId: command.originStoreId,
          subjectId: command.subjectId,
          workspaceId: workspace.id,
        },
        parent: selection?.parentSearch,
        enabled:
          !command.kind.startsWith('context.') &&
          (!recovery?.pendingWebApprovalTools ||
            recovery.pendingWebApprovalTools.includes('web.search')) &&
          !effective.tools?.some((t) => t.id === 'web.search' && t.enabled === false) &&
          (!selection?.toolIds ||
            selection.toolIds.includes('web.search') ||
            selection.allowChildNative === true),
        nativeAllowed:
          !workspaceUnavailable &&
          !requirePlan &&
          !selection?.readOnlyTask &&
          selection?.allowChildNative !== false,
        modelFetch: modelTransport.fetch,
        ...(recovery &&
        (!recovery.pendingWebApprovalTools ||
          recovery.pendingWebApprovalTools.includes('web.search'))
          ? { restore: { route: recovery.searchRoute } }
          : {}),
      });
      const installerSelected =
        skillSelection === undefined ||
        skillSelection.some((id) => id === 'kite.skill-installer' || id === 'skill-installer');
      const canStartSkillInstallation =
        !!conversationSkillRegistration &&
        !existingRunIdentity &&
        !selection &&
        !session.parentSessionId &&
        !workspaceUnavailable &&
        !requirePlan &&
        effective.tools?.some((tool) => tool.id === 'skills.load' && tool.enabled !== false) &&
        !effective.tools?.some(
          ({ id, enabled }) => id === conversationSkillToolId && enabled === false,
        ) &&
        installerSelected &&
        !disabledSkills?.has('kite.skill-installer');
      const skillToolId = keepFrozenSkillRegistration
        ? conversationSkillToolId
        : keepFrozenSkillInstall || canStartSkillInstallation
          ? builtinSkillInstallToolId
          : undefined;
      const currentTool = (id: string) =>
        (id !== legacySkillResourceToolId || keepLegacySkillResource) &&
        ((id !== conversationSkillToolId && id !== builtinSkillInstallToolId) ||
          id === skillToolId) &&
        (id !== mcpSourceRegistrationToolId || keepLegacyMcpRegistration);
      const toolIds = (effective.tools ?? [])
        .filter(
          (tool) =>
            tool.enabled !== false &&
            tool.id !== 'web.search' &&
            currentTool(tool.id) &&
            (!recovery?.pendingWebApprovalTools ||
              recovery.pendingWebApprovalTools.includes(tool.id)) &&
            (!workspaceUnavailable || directoryIndependentTool(tool.id)),
        )
        .map((tool) => tool.id);
      if (searchBinding.extension) toolIds.push('web.search');
      if (selection?.toolIds) {
        const parentTools = selection.parentTools ?? [];
        assertSelectedToolVersions(selection.toolIds, effective.tools, [parentTools]);
        // A root turn's temporary model preset can change its search binding.
        // An unrestricted fresh child uses its own preset and can start without that search tool.
        const selectedToolIds = (
          selection.allowMissingInheritedSearch && !searchBinding.extension
            ? selection.toolIds.filter((id) => id !== 'web.search')
            : selection.toolIds
        ).filter(currentTool);
        const inheritedDynamic = (id: string) =>
          selection.inheritDynamicMcp === true &&
          !effective.tools?.some((tool) => tool.id === id && tool.enabled === false) &&
          parentTools.some(
            (tool) =>
              tool.id === id &&
              ((tool.extensionId?.startsWith('builtin.mcp.remote.') &&
                tool.extensionId.length > 'builtin.mcp.remote.'.length) ||
                (tool.extensionId === 'builtin.mcp.discovery' &&
                  tool.id === 'mcp.tools.search' &&
                  tool.version === '1')),
          );
        const inheritedBuiltin = (id: string) => {
          const sourceExtension =
            id === 'mcp.sources.list'
              ? mcpSources.extension.id === 'builtin.mcp.sources' &&
                mcpSources.extension.version === '1'
                ? mcpSources.extension
                : undefined
              : ['mcp.connect', ...mcpResourceModelToolIds].includes(id)
                ? mcp.extension?.id === 'builtin.mcp' && mcp.extension.version === '1'
                  ? mcp.extension
                  : undefined
                : selection.toolIds?.includes('browser.execute') &&
                    browser.structuredAvailable &&
                    browser.toolIds.includes(id) &&
                    browser.extension.id === 'builtin.browser' &&
                    browser.extension.version === '1'
                  ? browser.extension
                  : undefined;
          const definition =
            businessTools.get(id) ??
            sourceExtension?.tools?.find((tool) => tool.id === id && tool.version === '1');
          const owner = businessTools.has(id) ? planning.extension.id : sourceExtension?.id;
          return (
            definition !== undefined &&
            !effective.tools?.some((tool) => tool.id === id && tool.enabled === false) &&
            parentTools.some(
              (tool) =>
                tool &&
                typeof tool === 'object' &&
                !Array.isArray(tool) &&
                tool.id === id &&
                tool.version === definition.version &&
                tool.extensionId === owner,
            )
          );
        };
        if (
          selectedToolIds.some(
            (id) => !toolIds.includes(id) && !inheritedBuiltin(id) && !inheritedDynamic(id),
          )
        )
          throw new AgentError('child_tool_unavailable');
        toolIds.splice(0, toolIds.length, ...selectedToolIds.filter((id) => !inheritedDynamic(id)));
      }
      // Root recovery also carries a persisted Model/Skill selection. Only a new child
      // binding suppresses the root human question capability.
      if (selection && !recovery) {
        const index = toolIds.indexOf('ask_user');
        if (index >= 0) toolIds.splice(index, 1);
      }
      const planningTools = ['planning.write', 'planning.review', 'planning.update'];
      if (workspaceUnavailable && !recovery?.pendingWebApprovalTools) planningIntent = null;
      if (!recovery && !activeRun && planningIntent?.mode === 'revision') {
        const current =
          !session.parentSessionId &&
          policyRuntime &&
          !effective.tools?.some(
            (tool) => planningTools.includes(tool.id) && tool.enabled === false,
          )
            ? await policyRuntime.queryExtension({
                expectedStoreId: command.originStoreId,
                subjectId: command.subjectId,
                sessionId: session.id,
                extensionId: planning.extension.id,
                queryId: 'planning.status',
                input: {},
              })
            : [];
        if (!current[0]?.payload) planningIntent = null;
      }
      const revisionOnly = planningIntent?.mode === 'revision' && !requirePlan;
      if (planningIntent && !recovery?.pendingWebApprovalTools) {
        for (const id of recovery?.planningReadSelected
          ? ['planning.read', ...planningTools]
          : planningTools) {
          if (effective.tools?.some((tool) => tool.id === id && tool.enabled === false))
            throw new AgentError('planning_tool_unavailable');
          if (!toolIds.includes(id)) toolIds.push(id);
        }
      }
      const unifiedBrowser = toolIds.includes('browser.execute');
      const browserRunSnapshot = unifiedBrowser
        ? { ...browser.snapshot, execution: 'isolated-browser-code-1' }
        : browser.snapshot;
      const structuredBrowserTools = new Set<string>(browserStructuredToolIds);
      const browserInternalTools = browser.toolIds.filter(
        (id) => id !== 'browser.execute' && !structuredBrowserTools.has(id),
      );
      const browserCodeVisible =
        !!options.desktopBrowser && (recovery?.browserCodeVisible ?? browser.executionAvailable);
      const modelHiddenToolIds = [
        ...new Set([
          ...(selection?.inheritedModelHiddenToolIds ?? []).filter((id) => toolIds.includes(id)),
          ...(unifiedBrowser && !browserCodeVisible ? ['browser.execute'] : []),
          ...(unifiedBrowser ? browserInternalTools : []),
          ...((!recovery || recovery.agentWaitHidden) && toolIds.includes('task.events')
            ? ['task.events']
            : []),
          ...((!recovery || recovery.planningReadHidden) && toolIds.includes('planning.read')
            ? ['planning.read']
            : []),
        ]),
      ];
      const agentCompletionWake = recovery
        ? recovery.agentCompletionWake
        : toolIds.includes('task.spawn') || toolIds.includes('task.follow_up')
          ? 'after_parent_turn'
          : undefined;
      const agentCompletionBatchStatus =
        agentCompletionWake === 'after_parent_turn' &&
        (!recovery || recovery.agentCompletionBatchStatus);
      if (unifiedBrowser) {
        for (const id of browserInternalTools) {
          if (effective.tools?.some((tool) => tool.id === id && tool.enabled === false))
            throw new AgentError('browser_dependency_disabled');
          if (!toolIds.includes(id)) toolIds.push(id);
        }
        for (const id of structuredBrowserTools) {
          if (
            id === browserObservePagesToolId &&
            (recovery
              ? !recovery.browserObservePagesSelected
              : selection?.toolIds
                ? !selection.toolIds.includes(id)
                : !options.desktopBrowser || !browser.structuredAvailable)
          )
            continue;
          if (
            !effective.tools?.some((tool) => tool.id === id && tool.enabled === false) &&
            !toolIds.includes(id)
          )
            toolIds.push(id);
        }
      }
      task.validateSelection(toolIds);
      const sourceSelection = {
        present: [user, project, current].some((layer) => Object.hasOwn(layer, 'mcp')),
        disabledUserServerIds: disabledUserMcpSources(user),
        configurations: effective.mcp ?? [],
        toolIds,
      };
      const selectedSources =
        policyRuntime && !workspaceUnavailable
          ? selection?.mcpParent
            ? await mcpSources.deriveChildSelection(selection.mcpParent, sourceSelection)
            : mcpSources.select(
                await mcpSources.capture({ command, session, workspace }),
                sourceSelection,
              )
          : mcpSources.unboundSelection({ command, session, workspace }, sourceSelection);
      if (
        keepLegacyMcpRegistration &&
        policyRuntime &&
        !selection?.toolIds &&
        !selection?.readOnlyTask &&
        !effective.tools?.some(
          (tool) => tool.id === mcpSourceRegistrationToolId && tool.enabled === false,
        ) &&
        !toolIds.includes(mcpSourceRegistrationToolId)
      )
        toolIds.push(mcpSourceRegistrationToolId);
      if (selectedSources.servers.length) {
        for (const id of [selectedSources.directoryToolId, 'mcp.connect'])
          if (!toolIds.includes(id) && (!selection?.toolIds || selection.toolIds.includes(id)))
            toolIds.push(id);
      }
      if (
        skillToolId &&
        !selection?.toolIds &&
        !requirePlan &&
        !selection?.readOnlyTask &&
        !effective.tools?.some((tool) => tool.id === skillToolId && tool.enabled === false) &&
        !toolIds.includes(skillToolId)
      )
        toolIds.push(skillToolId);
      const selectedMcp = mcp.select(
        workspaceUnavailable
          ? []
          : effective.mcp?.filter(
              (server) =>
                mcpRegistry.servers.some((registered) => registered.id === server.id) ||
                !/^mcp-[a-f0-9]{64}$/.test(server.id),
            ),
        toolIds,
        selectedSources.servers,
      );
      const worktreeHost = createWorktreeHost(() => policyRuntime);
      const makeShell = (workspaceRoot: string) =>
        createShellConfiguration({
          workspaceRoot,
          toolIds,
          options:
            runShellOptions && !workspaceUnavailable
              ? {
                  ...runShellOptions,
                  host: {
                    controlBase: options.profile.coordinationPath,
                    protectedRoots: [],
                    readonlyAssets: [],
                    runtimeReadOnlyRoots: [],
                    ...runShellOptions.host,
                    temporaryRoot: prepareOutputStaging(
                      join(options.profile.coordinationPath, 'shell-staging'),
                    ),
                  },
                  outputCollection: {
                    prepare(context, identity) {
                      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
                      return policyRuntime.prepareOutputCollection(context, identity);
                    },
                  },
                }
              : undefined,
          signal: recovery?.signal,
          worktreeHost,
        });
      const shell = await makeShell(root);
      const policyShells = new Map<string, Promise<typeof shell>>([[root, Promise.resolve(shell)]]);
      const shellForRequest = async (
        request: import('@kite-ai/agent/extensions').AuthorizationRequest,
      ) => {
        if (!policyRuntime) return shell;
        // A parent policy still constrains a child, but must describe that child's
        // exact, Store-bound filesystem root rather than the parent's old cwd.
        const scoped = await resolveSessionExecutionRoot(policyRuntime, {
          sessionId: request.sessionId,
          executionId: request.executionId,
        });
        let candidate = policyShells.get(scoped.root);
        if (!candidate) {
          candidate = makeShell(scoped.root);
          policyShells.set(scoped.root, candidate);
        }
        return candidate;
      };
      const shellTools = new Map(
        shell.extensions.flatMap((extension) =>
          (extension.tools ?? []).map((tool) => [tool.id, tool] as const),
        ),
      );
      assertSelectedToolVersions(toolIds, effective.tools, [
        builtinReadTools.values(),
        businessTools.values(),
        fileTools.values(),
        task.tools.values(),
        shellTools.values(),
        webTools.values(),
        browserTools.values(),
        mcp.tools.values(),
      ]);
      const managedSkills =
        workspaceUnavailable || skillSelection?.length === 0
          ? []
          : (recoveredManagedSkills ??
            (inheritedSkills
              ? inheritEnabledPluginSkills(
                  plugins.skills(workspace.id),
                  inheritedSkills.sealedPlugins ?? [],
                )
              : plugins.skills(workspace.id)));
      const managedIds = new Set(managedSkills.map((skill) => skill.id));
      // A newly prepared child may not gain or keep disabled managed knowledge.
      // Restoring the original Run or following up its sealed child keeps that selection.
      const inheritedSkillIds = restoringOriginal
        ? inheritedSkills?.resolvedIds
        : inheritedSkills?.resolvedIds.filter(
            (id) => !disabledSkills?.has(id) && (!isManagedPluginSkillId(id) || managedIds.has(id)),
          );
      const installedUserSkills =
        workspaceUnavailable || skillSelection?.length === 0
          ? []
          : [
              ...(await discoverInstalledUserSkills(
                dirname(userConfiguration.path),
                inheritedSkills ? (inheritedSkills.installed ?? new Map()) : undefined,
              )),
              ...managedSkills,
            ];
      signal?.throwIfAborted();
      const instructionRuntime = policyRuntime;
      const makeAssembly = (workspaceRoot: string, scopedShell: typeof shell) =>
        createWorkspaceAssembly({
          workspaceRoot,
          workspaceUnavailable,
          ...(instructionRuntime
            ? {
                sessionProjectInstructions: async (request, capture) =>
                  instructionRuntime.sessionProjectInstructions(
                    {
                      expectedStoreId: (await instructionRuntime.getMetadata()).storeId,
                      sessionId: request.sessionId,
                      workspaceId: request.workspaceId,
                    },
                    capture,
                  ),
              }
            : {}),
          workingEnvironment: scopedShell.workingEnvironment,
          profile: options.profile,
          externallyRegisteredFileTools: files.tools,
          externallyRegisteredExtensions: [
            askUser,
            ...(skillToolId && toolIds.includes(skillToolId) && conversationSkillRegistration
              ? [conversationSkillRegistration]
              : []),
            browser.extension,
            ...(searchBinding.extension ? [searchBinding.extension] : []),
          ],
          toolIds,
          toolConfigurations: effective.tools,
          skills: effective.skills,
          disabledSkills,
          installedUserSkills,
          selectedSkills: skillSelection,
          inheritedSkillIds,
          inheritedInstalledSkills: inheritedSkills?.installed,
          ...(restoringOriginal
            ? {
                recoveredPluginSkills: {
                  pins: inheritedSkills?.sealedPlugins ?? [],
                  actualCapabilities: recovery?.actualCapabilities,
                },
              }
            : {}),
          knownToolIds: [
            ...(options.knownToolIds ?? []),
            ...businessTools.keys(),
            ...task.tools.keys(),
            ...shellToolIds,
            ...web.toolIds,
            ...browser.toolIds,
            ...mcp.tools.keys(),
            selectedSources.directoryToolId,
            mcpSourceRegistrationToolId,
          ],
          allowedCapabilities: [
            ...(options.allowedToolCapabilities ?? []),
            ...(unifiedBrowser && browser.structuredAvailable ? ['browser.execute'] : []),
          ],
        });
      const assembly = await makeAssembly(root, shell);
      const epochAssemblies = new Set([assembly]);
      const ownSkillFileReaders = new Map<string, typeof assembly.readSkillFile>();
      let webBinding: ReturnType<typeof web.bind> | undefined;
      let runWeb = web;
      const batchFetch =
        (selection?.parentBatchFetch ?? true) &&
        (!recovery || savedBatchFetch(recovery.webSnapshot));
      let disposal: Promise<void> | undefined;
      const dispose = () =>
        (disposal ??= Promise.allSettled([
          Promise.resolve().then(async () => {
            for (const [runId, read] of ownSkillFileReaders)
              if (skillFileReaders.get(runId)?.read === read) skillFileReaders.delete(runId);
            await Promise.all([...epochAssemblies].map((entry) => entry.dispose()));
          }),
          Promise.resolve().then(() => webBinding?.dispose()),
          Promise.resolve().then(() => browser.disposeCommand(session.id, command.id)),
          Promise.resolve().then(() => modelTransport?.close()),
        ]).then((results) => {
          const failures = results.flatMap((result) =>
            result.status === 'rejected' ? [result.reason] : [],
          );
          if (failures.length === 1) throw failures[0];
          if (failures.length > 1)
            throw new AggregateError(failures, 'Run configuration cleanup failed.', {
              cause: failures[0],
            });
        }));
      try {
        assembly.extensions.push(...shell.extensions);
        if (searchBinding.extension) assembly.extensions.push(searchBinding.extension);
        if (toolIds.some((id) => webTools.has(id))) {
          if (!options.webFetch) {
            const { unavailableReason, ...transport } = await resolveWebTransport(user.webFetch);
            const candidate = createWebFetchConfiguration({
              ...(unavailableReason ? { unavailableReason } : {}),
              network: {
                policy: { mode: 'public' },
                admitHop: async () => ({ allowed: true, revision: 'default-public-network-1' }),
                ...transport,
              },
            });
            if (
              planningSnapshotDigest(candidate.snapshot as unknown as Json) !==
              planningSnapshotDigest(automaticWeb.snapshot as unknown as Json)
            )
              automaticWeb = candidate;
            runWeb = automaticWeb;
          } else if (user.webFetch !== undefined)
            throw new ConfigurationError('web_configuration_host_owned');
          webBinding = runWeb.bind(batchFetch);
          assembly.extensions.push(webBinding.extension);
        }
        // The original selection and parent fence narrow the catalogue before credential reads.
        const snapshot = createConfigurationSnapshot({
          ...effective,
          ...(workspaceUnavailable
            ? { tools: effective.tools?.filter((tool) => toolIds.includes(tool.id)), mcp: [] }
            : {}),
          skills: assembly.skillConfigurations,
        });
        const runExtensions = [...builtinExtensions, ...assembly.extensions];
        const readOnlyDefinitions = [...runExtensions, mcpSources.extension].flatMap((extension) =>
          (extension.tools ?? [])
            .filter(
              (tool) =>
                assembly.toolIds.includes(tool.id) && hostReadOnlyTool(extension.id, tool.id),
            )
            .map((tool) => ({
              kind: 'tool' as const,
              definitionId: tool.id,
              definitionVersion: tool.version,
            })),
        );
        const planningBinding = {
          version: '1',
          readOnlyTask: selection?.readOnlyTask === true,
          intent: planningIntent,
          requirePlan,
          readOnlyDefinitions,
          policy: {
            completionGuidance: planningOptions.completionGuidance === true,
            approval: 'human-business',
          },
          tools: runExtensions.flatMap((extension) =>
            (extension.tools ?? [])
              .filter((tool) => assembly.toolIds.includes(tool.id))
              .map((tool) => ({
                extensionId: extension.id,
                extensionVersion: extension.version,
                definitionId: tool.id,
                definitionVersion: tool.version,
              })),
          ),
        };
        // Reopening a binding is explicit and must reproduce the original supported
        // configuration before credentials are read. Core also verifies its complete
        // tool/extension/reviewer manifest before publishing any continuation.
        recovery?.signal.throwIfAborted();
        if (recovery) {
          const pendingWeb = recovery.pendingWebApprovalTools;
          const matches = {
            configuration: !!pendingWeb || snapshot.digest === recovery.digest,
            search:
              (pendingWeb && !pendingWeb.includes('web.search')) ||
              !recovery.searchPresent ||
              planningSnapshotDigest(searchBinding.route) ===
                planningSnapshotDigest(recovery.searchRoute),
            shell:
              !!pendingWeb ||
              !options.shellForSession ||
              recovery.shellSnapshot === undefined ||
              planningSnapshotDigest(shell.snapshot as unknown as Json) ===
                planningSnapshotDigest(recovery.shellSnapshot),
            transport:
              recovery.modelTransportSnapshot === null ||
              planningSnapshotDigest(modelTransport.snapshot) ===
                planningSnapshotDigest(recovery.modelTransportSnapshot),
            web:
              (pendingWeb && !pendingWeb.includes('web_fetch')) ||
              planningSnapshotDigest(
                (assembly.toolIds.includes('web_fetch')
                  ? runWeb.snapshotFor(batchFetch)
                  : null) as unknown as Json,
              ) === planningSnapshotDigest(recovery.webSnapshot),
            browser:
              !!pendingWeb ||
              planningSnapshotDigest(
                (assembly.toolIds.some((id) => browserTools.has(id))
                  ? browserRunSnapshot
                  : null) as Json,
              ) === planningSnapshotDigest(recovery.browserSnapshot),
            planning:
              !!pendingWeb ||
              (!!recovery.planningSnapshot &&
                typeof recovery.planningSnapshot === 'object' &&
                !Array.isArray(recovery.planningSnapshot) &&
                planningSnapshotDigest(planningBinding as unknown as Json) ===
                  planningSnapshotDigest(recovery.planningSnapshot.binding ?? null)),
            mcp: (() => {
              if (pendingWeb) return true;
              const authority = (value: Json) => {
                if (
                  !recovery.newChildTurn ||
                  !value ||
                  typeof value !== 'object' ||
                  Array.isArray(value)
                )
                  return value;
                // A follow-up has a new, independently verified causal derivation.
                // The selected servers, scopes and read sets must still be identical.
                const { inheritance: _lineage, ...rest } = value;
                return rest;
              };
              return (
                planningSnapshotDigest(authority(selectedSources.snapshot as unknown as Json)) ===
                planningSnapshotDigest(authority(recovery.mcpSourceSnapshot))
              );
            })(),
          };
          const changed = Object.entries(matches)
            .filter(([, same]) => !same)
            .map(([part]) => part);
          if (changed.length)
            throw new AgentError(
              'recovery_configuration_changed',
              `Original binding changed: ${changed.join(', ')}.`,
            );
        }
        const { model, checkModel, checkOptions } = await resolveModel(
          selected,
          modelTransport,
          session.id,
          defaultAutoReview === 'shell_risk',
        );
        const authorizationCheck = {
          ...(options.authorizationCheck ?? {
            id: 'builtin.auto',
            version: createHash('sha256')
              .update(
                JSON.stringify({
                  provider: selected.provider,
                  id: selected.id,
                  model: selected.model,
                  baseURL: selected.baseURL,
                  credentialRef: selected.credentialRef ?? null,
                  options: checkOptions,
                  ...(defaultAutoReview
                    ? { defaultAutoReview, defaultAutoReviewDigest: shellRiskReviewContractDigest }
                    : {}),
                }),
              )
              .digest('hex'),
            modelId: selected.id,
            model: checkModel,
          }),
          timeoutMs:
            options.authorizationCheck?.timeoutMs ??
            snapshot.configuration.autoApproval?.timeoutMs ??
            8000,
        };
        const authorizationCheckPreset = {
          checker: {
            id: authorizationCheck.id,
            version: authorizationCheck.version,
            modelId: authorizationCheck.modelId,
          },
          options: options.authorizationCheck ? null : checkOptions,
          timeoutMs: authorizationCheck.timeoutMs,
        };
        if (
          recovery &&
          planningSnapshotDigest(authorizationCheckPreset as unknown as Json) !==
            planningSnapshotDigest(recovery.authorizationCheckPreset)
        )
          throw new AgentError('recovery_configuration_changed');
        const runPermissions = permissionConfiguration.forRun({
          command,
          modelId: selected.id,
          models: effective.models,
          extensions: runExtensions,
          toolIds: assembly.toolIds,
          shell,
          shellForRequest,
          web: runWeb,
          selectedMcp,
          selectedSources,
          requirePlan,
          interactivePlan,
          revisionOnly,
          readOnlyDefinitions,
          recoveryRunIdentity: existingRunIdentity,
          ...(defaultAutoReview ? { defaultAutoReview } : {}),
          trustedExtensions: runExtensions,
          readOnlyTask: selection?.readOnlyTask === true,
          workspaceUnavailable: withoutWorkspace,
        });
        const sourcesFor = (
          assembly: Awaited<ReturnType<typeof makeAssembly>>,
          readOnlyTaskSource: ContextSource | undefined,
          mcpResourceSource?: ContextSource | null,
        ): NonNullable<RunConfiguration['sources']> => ({
          async capture(
            request: Parameters<NonNullable<RunConfiguration['sources']>['capture']>[0],
            sourceSelection,
          ) {
            return [
              ...(await assembly.sources.capture(request, sourceSelection)),
              ...(await selectedSources.sources.capture(request)),
              ...(mcpResourceSource ? [mcpResourceSource] : []),
              ...(readOnlyTaskSource ? [structuredClone(readOnlyTaskSource)] : []),
            ];
          },
          async captureBatch(
            requests: readonly Parameters<NonNullable<RunConfiguration['sources']>['capture']>[0][],
            sourceSelection,
          ) {
            const sources = new Map<string, ContextSource>();
            const append = (values: ContextSource[]) => {
              if (!Array.isArray(values)) throw new AgentError('context_source_invalid');
              for (const source of values) {
                const previous = sources.get(source.id);
                if (previous && previous.digest !== source.digest)
                  throw new AgentError('context_refresh_required');
                sources.set(source.id, source);
              }
            };
            if (assembly.sources.captureBatch)
              append(await assembly.sources.captureBatch(requests, sourceSelection));
            else
              for (const request of requests)
                append(await assembly.sources.capture(request, sourceSelection));
            for (const request of requests) append(await selectedSources.sources.capture(request));
            if (mcpResourceSource) append([mcpResourceSource]);
            if (readOnlyTaskSource) append([structuredClone(readOnlyTaskSource)]);
            return [...sources.values()];
          },
        });
        type EpochBundle = {
          assembly: Awaited<ReturnType<typeof makeAssembly>>;
          shell: Awaited<ReturnType<typeof makeShell>>;
          permissions: typeof runPermissions;
          role: ContextSource | undefined;
        };
        const epochBundles = new Map<string, Promise<EpochBundle>>();
        if (rootSelection)
          epochBundles.set(
            `${rootSelection.binding.sessionId}:${rootSelection.binding.epoch}`,
            Promise.resolve({
              assembly,
              shell,
              permissions: runPermissions,
              role: readOnlyTaskSource,
            }),
          );
        const epochBundle = (
          bound: NonNullable<typeof rootSelection>,
          input: Parameters<NonNullable<RunConfiguration['readStepCapabilities']>>[0],
        ) => {
          const key = `${bound.binding.sessionId}:${bound.binding.epoch}`;
          let pending = epochBundles.get(key);
          if (!pending) {
            pending = (async () => {
              const nextShell = await makeShell(bound.root);
              const nextAssembly = await makeAssembly(bound.root, nextShell);
              epochAssemblies.add(nextAssembly);
              nextAssembly.extensions.push(...nextShell.extensions);
              if (searchBinding.extension) nextAssembly.extensions.push(searchBinding.extension);
              if (webBinding) nextAssembly.extensions.push(webBinding.extension);
              const extensions = [...builtinExtensions, ...nextAssembly.extensions];
              const permissions = permissionConfiguration.forRun({
                command,
                modelId: selected.id,
                models: effective.models,
                extensions,
                toolIds: nextAssembly.toolIds,
                shell: nextShell,
                shellForRequest,
                web: runWeb,
                selectedMcp,
                selectedSources,
                requirePlan,
                interactivePlan,
                revisionOnly,
                readOnlyDefinitions,
                recoveryRunIdentity: { runId: input.run.id, sessionId: input.session.id },
                ...(defaultAutoReview ? { defaultAutoReview } : {}),
                trustedExtensions: extensions,
                readOnlyTask: selection?.readOnlyTask === true,
              });
              const role = readOnlyTaskSource
                ? { ...structuredClone(readOnlyTaskSource), scope: bound.root }
                : undefined;
              return {
                assembly: nextAssembly,
                shell: nextShell,
                permissions,
                role,
              };
            })();
            epochBundles.set(key, pending);
          }
          return pending;
        };
        let actualCapabilities = assembly.snapshotFacts;
        if (
          recovery &&
          (recovery.allowProjectSkillContentChange || recovery.sealedSkillSources) &&
          policyRuntime &&
          rootSelection &&
          recovery.projectSkillBindings !== undefined &&
          planningSnapshotDigest(recovery.projectSkillBindings) ===
            planningSnapshotDigest(assembly.projectSkillBindings as unknown as Json) &&
          planningSnapshotDigest(recovery.executionRoot ?? null) ===
            planningSnapshotDigest(rootSelection.binding as unknown as Json)
        ) {
          const currentRoot = await resolveSessionExecutionRoot(policyRuntime, {
            sessionId: session.id,
          });
          if (currentRoot.revision === rootSelection.revision) {
            let matchesSealedSkill: ((id: string, version: string) => boolean) | undefined;
            if (!recovery.allowProjectSkillContentChange && recovery.sealedSkillSources) {
              const sealedSkills = new Map(
                recovery.sealedSkillSources.map((source) => [source.id, source]),
              );
              const catalogues = (sources: readonly ContextSource[]) =>
                sources.filter(({ kind }) => kind === 'skill_catalogue');
              const sealedCatalogues = catalogues(recovery.sealedSkillSources);
              const sameCatalogue =
                sealedCatalogues.length > 0 &&
                isDeepStrictEqual(
                  catalogues(
                    await assembly.sources.capture({
                      sessionId: session.id,
                      workspaceId: workspace.id,
                      definitionId: 'runtime.workspace_context',
                      input: null,
                    }),
                  ),
                  sealedCatalogues,
                );
              matchesSealedSkill = (id, version) => {
                const loaded = sealedSkills.get(skillKnowledgeSourceId(id));
                if (loaded?.kind !== 'skill') return sameCatalogue;
                // Project document versions are the SHA-256 of the loaded UTF-8 body.
                if (loaded.digest !== version) throw new AgentError('run_configuration_mismatch');
                return true;
              };
            }
            actualCapabilities = recoverProjectSkillCapabilityFacts(
              assembly,
              recovery.actualCapabilities,
              matchesSealedSkill,
            );
          }
        }
        return {
          ...runPermissions,
          ...(recovery?.pendingWebApprovalTools
            ? { recoverWebApprovalsWithoutWorkspace: true as const }
            : {}),
          ...(searchBinding.nativeWebSearch
            ? { nativeWebSearch: searchBinding.nativeWebSearch }
            : {}),
          ...(command.kind === 'context.compress' &&
          historicalCompressionTarget?.bindingDigest === modelBindingDigest(selected) &&
          hasCompressionArchiveTools(runExtensions, assembly.toolIds, modelHiddenToolIds)
            ? { verifiedSessionCompressionTarget: true as const }
            : {}),
          ...(permissionConfiguration.afterTurn
            ? { afterTurn: permissionConfiguration.afterTurn }
            : {}),
          compressor:
            compressor ??
            createSummaryCompressor({
              automatic: {
                ...selected.modelCapabilities,
                thresholdTokens: snapshot.configuration.compression?.thresholdTokens,
                requestMaxOutputTokens: actualOptions.maxOutputTokens,
                tools: assembly.extensions.flatMap((extension) =>
                  (extension.tools ?? [])
                    .filter((tool) => assembly.toolIds.includes(tool.id))
                    .map((tool) => ({
                      id: tool.id,
                      definitionVersion: tool.version,
                      description: tool.description,
                      inputSchema: tool.inputSchema,
                    })),
                ),
              },
            }),
          authorizationCheck,
          conditions: planning.conditions,
          ...(skillToolId === builtinSkillInstallToolId && assembly.toolIds.includes(skillToolId)
            ? {
                initializeRequirements: async (
                  input: Parameters<NonNullable<RunConfiguration['initializeRequirements']>>[0],
                ) => [
                  ...((await runPermissions.initializeRequirements?.(input)) ?? []),
                  ...(await skillInstallCompletion.initialize(input)),
                ],
              }
            : {}),
          model,
          modelId: selected.id,
          toolIds: assembly.toolIds,
          modelHiddenToolIds,
          extensions: assembly.extensions,
          readStepCapabilities: async (
            input: Parameters<NonNullable<RunConfiguration['readStepCapabilities']>>[0],
          ): ReturnType<NonNullable<RunConfiguration['readStepCapabilities']>> => {
            const saved =
              input.originalSnapshot &&
              typeof input.originalSnapshot === 'object' &&
              !Array.isArray(input.originalSnapshot)
                ? input.originalSnapshot
                : undefined;
            const savedRoot =
              saved?.executionRoot &&
              typeof saved.executionRoot === 'object' &&
              !Array.isArray(saved.executionRoot)
                ? saved.executionRoot
                : undefined;
            const bound =
              policyRuntime && !workspaceUnavailable
                ? await resolveSessionExecutionRoot(policyRuntime, {
                    sessionId: input.session.id,
                    ...(savedRoot && typeof savedRoot.epoch === 'string'
                      ? { epoch: savedRoot.epoch, requireCurrent: false }
                      : {}),
                  })
                    .then(async (selectedRoot) => {
                      if (selectedRoot.binding.effectiveRootUri !== workspace.rootUri)
                        await inspectExecutionRoot(workspace.rootUri);
                      return selectedRoot;
                    })
                    .catch((error: unknown) => {
                      if (!isUnavailableExecutionRoot(error)) throw error;
                      lostExecutionRoot = true;
                      return undefined;
                    })
                : undefined;
            if (bound) lostExecutionRoot = false;
            if (lostExecutionRoot)
              return {
                extensions: assembly.extensions,
                toolIds: assembly.toolIds.filter(directoryIndependentTool),
                snapshot: { workspaceUnavailable: true },
                sources: {
                  async capture() {
                    return [];
                  },
                },
                permissions: runPermissions.permissions,
                conditions: planning.conditions,
                toolBehaviors: runPermissions.toolBehaviors,
              };
            const bundle = bound
              ? await epochBundle(bound, input)
              : {
                  assembly,
                  shell,
                  permissions: runPermissions,
                  role: readOnlyTaskSource,
                };
            const readSkillFile = bundle.assembly.readSkillFile;
            ownSkillFileReaders.set(input.run.id, readSkillFile);
            skillFileReaders.set(input.run.id, {
              sessionId: input.session.id,
              read: readSkillFile,
            });
            const step = await selectedMcp.readStepCapabilities({
              ...input,
              ...(saved ? { originalSnapshot: saved.catalogue } : {}),
            });
            const mcpResourceSource = createMcpResourceModelSource({
              storeId: input.command.originStoreId,
              sessionId: input.session.id,
              runId: input.run.id,
              facts:
                step.snapshot && typeof step.snapshot === 'object' && !Array.isArray(step.snapshot)
                  ? (step.snapshot.cached ?? [])
                  : [],
            });
            return {
              extensions: [...bundle.assembly.extensions, ...(step.extensions ?? [])],
              toolIds: [
                ...bundle.assembly.toolIds,
                ...(mcpResourceSource
                  ? mcpResourceModelToolIds.filter(
                      (id) =>
                        !bundle.assembly.toolIds.includes(id) &&
                        (!selection?.toolIds || selection.toolIds.includes(id)),
                    )
                  : []),
                ...(step.toolIds ?? []).filter(
                  (id) =>
                    (!selection?.toolIds ||
                      selection.toolIds.includes(id) ||
                      selection.inheritDynamicMcp === true) &&
                    !effective.tools?.some((tool) => tool.id === id && tool.enabled === false),
                ),
              ],
              snapshot: {
                catalogue: step.snapshot,
                shell: bundle.shell.snapshot as unknown as Json,
                ...(bound ? { executionRoot: bound.binding as unknown as Json } : {}),
              },
              ...(bound ? { executionRoot: bound.binding } : {}),
              sources: sourcesFor(bundle.assembly, bundle.role, mcpResourceSource),
              permissions: bundle.permissions.permissions,
              conditions: planning.conditions,
              toolBehaviors: bundle.permissions.toolBehaviors,
            };
          },
          sources: sourcesFor(assembly, readOnlyTaskSource),
          dispose,
          snapshot: {
            ...snapshot,
            ...(workspaceUnavailable ? { workspaceUnavailable: true } : {}),
            ...(rootSelection ? { executionRoot: rootSelection.binding as unknown as Json } : {}),
            modelBindingDigest: modelBindingDigest(selected),
            ...(!recovery || recovery.newChildTurn
              ? { contextTokenModelBindingDigest }
              : recovery.contextTokenModelBindingDigest === undefined
                ? {}
                : { contextTokenModelBindingDigest: recovery.contextTokenModelBindingDigest }),
            ...(modelSelection ? { modelSelection } : {}),
            ...(!recovery || recovery.searchPresent ? { webSearch: searchBinding.route } : {}),
            authorizationCheckPreset,
            defaultAutoReview: defaultAutoReview ?? null,
            ...(defaultAutoReview
              ? { defaultAutoReview, defaultAutoReviewDigest: shellRiskReviewContractDigest }
              : {}),
            ...(readOnlyTaskSource ? { readOnlyTaskSource } : {}),
            modelTransport: modelTransport.snapshot,
            skillSelection: {
              requested: selection
                ? (selection.skillSelection?.requested ?? null)
                : (skillSelection ?? null),
              resolvedIds: assembly.snapshotFacts.skills.map((entry) => entry.id),
            },
            actualCapabilities,
            ...(!recovery || recovery.projectSkillBindings !== undefined
              ? { projectSkillBindings: assembly.projectSkillBindings }
              : {}),
            ...(modelHiddenToolIds.length ? { modelHiddenToolIds } : {}),
            ...(agentCompletionWake ? { agentCompletionWake } : {}),
            ...(agentCompletionBatchStatus ? { agentCompletionBatchStatus: true } : {}),
            mcp: { ...selectedMcp.snapshot, sources: selectedSources.snapshot },
            shell: shell.snapshot,
            web: assembly.toolIds.includes('web_fetch') ? runWeb.snapshotFor(batchFetch) : null,
            ...(recovery && !recovery.browserSnapshotPresent
              ? {}
              : {
                  browser: assembly.toolIds.some((id) => browserTools.has(id))
                    ? browserRunSnapshot
                    : null,
                }),
            task: {
              ...task.snapshot,
              tools: task.snapshot.tools.filter((tool) => assembly.toolIds.includes(tool.id)),
            },
            planning: {
              intent: planningIntent,
              binding: planningBinding,
              requirePlan,
              approval: 'human-business',
              tools: [...businessTools.values()]
                .filter((tool) => assembly.toolIds.includes(tool.id))
                .map((tool) => ({ id: tool.id, definitionVersion: tool.version })),
              extensionId: planning.extension.id,
              definitionVersion: planning.extension.version,
            },
          } as unknown as Json,
        };
      } catch (error) {
        try {
          await dispose();
        } catch (cleanupError) {
          throw new ConfigurationPreparationCleanupError({
            originalError: error,
            cleanupError,
            resources: { assembly, webBinding, modelTransport },
          });
        }
        throw error;
      }
    } catch (error) {
      if (!(error instanceof ConfigurationPreparationCleanupError))
        try {
          await modelTransport?.close();
        } catch (cleanupError) {
          throw new ConfigurationPreparationCleanupError({
            originalError: error,
            cleanupError,
            resources: { modelTransport },
          });
        }
      if (error instanceof KnowledgeReadCleanupError)
        throw new ConfigurationPreparationCleanupError({
          originalError: error,
          cleanupError: error.cause.cleanupError,
          resources: error.cause.resources,
        });
      if (error instanceof AgentError) throw error;
      throw new AgentError(
        error instanceof ConfigurationError || error instanceof WebFetchError
          ? error.code
          : 'configuration_unavailable',
      );
    }
  };
  const resolveRunConfiguration: NonNullable<RuntimeOptions['resolveRunConfiguration']> = (input) =>
    resolveConfigurationBinding(input);
  const resolveRecoveryRunConfiguration: NonNullable<
    RuntimeOptions['resolveRecoveryRunConfiguration']
  > = async (input) => {
    const manifest = input.run.configuration;
    const outerSnapshot =
      manifest && typeof manifest === 'object' && !Array.isArray(manifest)
        ? manifest.snapshot
        : undefined;
    let sourceSnapshot = outerSnapshot;
    if (
      outerSnapshot &&
      typeof outerSnapshot === 'object' &&
      !Array.isArray(outerSnapshot) &&
      outerSnapshot.kind === 'human_input_processing'
    ) {
      const raw =
        typeof outerSnapshot.inputCommandId === 'string'
          ? await policyRuntime?.getCommand(outerSnapshot.inputCommandId)
          : null;
      if (
        raw?.kind !== 'human.input' ||
        raw.originStoreId !== input.run.originStoreId ||
        raw.sessionId !== input.run.sessionId ||
        raw.subjectId !== input.command.subjectId ||
        raw.requestDigest !== outerSnapshot.inputDigest ||
        (raw.receipt as { processingCommandId?: string }).processingCommandId !== input.command.id
      )
        throw new AgentError('recovery_configuration_unavailable');
      sourceSnapshot = outerSnapshot.originalConfiguration;
    }
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      Array.isArray(manifest) ||
      typeof manifest.modelId !== 'string'
    )
      throw new AgentError('recovery_configuration_unavailable');
    if (
      sourceSnapshot &&
      typeof sourceSnapshot === 'object' &&
      !Array.isArray(sourceSnapshot) &&
      sourceSnapshot.workspaceUnavailable === true &&
      !Object.hasOwn(sourceSnapshot, 'authorizationCheckPreset')
    ) {
      if (!Array.isArray(manifest.tools) || manifest.tools.length !== 0)
        throw new AgentError('recovery_configuration_unavailable');
      return resolveConfigurationBinding(
        {
          ...input,
          modelSelection: sourceSnapshot.modelSelection as ResolveInput['modelSelection'],
        },
        {
          modelId: manifest.modelId,
          unavailableWorkspaceSnapshot: sourceSnapshot,
          signal: input.signal,
        },
      );
    }
    const { snapshot, recovery } = readServiceRecoverySnapshot(sourceSnapshot);
    let pendingWebApprovalTools: readonly string[] | undefined;
    if (
      !recovery.workspaceUnavailable &&
      input.pendingWebApprovalTools?.length &&
      policyRuntime &&
      (await executionRootUnavailable(policyRuntime, input.session.id, input.workspace.rootUri))
    )
      pendingWebApprovalTools = input.pendingWebApprovalTools;
    const modelSelection = snapshot.modelSelection;
    if (
      modelSelection !== undefined &&
      (!modelSelection ||
        typeof modelSelection !== 'object' ||
        Array.isArray(modelSelection) ||
        modelSelection.modelId !== manifest.modelId ||
        (modelSelection.reasoningEffort !== undefined &&
          !reasoningEfforts.includes(modelSelection.reasoningEffort as ReasoningEffort)) ||
        Object.keys(modelSelection).some((key) => key !== 'modelId' && key !== 'reasoningEffort'))
    )
      throw new AgentError('recovery_configuration_unavailable');
    return resolveConfigurationBinding(
      { ...input, modelSelection: modelSelection as ResolveInput['modelSelection'] },
      {
        modelId: manifest.modelId,
        skillSelection: pendingWebApprovalTools
          ? { requested: [], resolvedIds: [] }
          : readSkillSelection({ ...manifest, snapshot }),
        readOnlyTask:
          !!snapshot.planning &&
          typeof snapshot.planning === 'object' &&
          !Array.isArray(snapshot.planning) &&
          !!snapshot.planning.binding &&
          typeof snapshot.planning.binding === 'object' &&
          !Array.isArray(snapshot.planning.binding) &&
          snapshot.planning.binding.readOnlyTask === true,
      },
      {
        ...recovery,
        signal: input.signal,
        runIdentity: { runId: input.run.id, sessionId: input.run.sessionId },
        manifestTools: manifest.tools,
        allowProjectSkillContentChange: input.allowProjectSkillContentChange,
        sealedSkillSources: input.sealedSkillSources,
        pendingWebApprovalTools,
        originalModelBindingDigest: snapshot.modelBindingDigest,
      },
    );
  };
  const child = createChildConfiguration({
    roles: childRoles,
    resolve: async (input, selection) => {
      try {
        const original = input.originalConfiguration?.snapshot;
        const marker =
          original && typeof original === 'object' && !Array.isArray(original)
            ? original.snapshot
            : undefined;
        const serviceSnapshot = input.originalConfiguration
          ? marker && typeof marker === 'object' && !Array.isArray(marker)
            ? marker.configuration
            : undefined
          : savedServiceSnapshot(input.parentRun?.configuration);
        const inherited =
          selection.role.modelId === undefined && serviceSnapshot
            ? (
                readServiceRecoverySnapshot(serviceSnapshot).snapshot.configuration as {
                  models?: ModelConfiguration[];
                }
              ).models?.find(({ id }) => id === selection.modelId)
            : undefined;
        return await resolveConfigurationBinding(
          { command: input.command, session: input.parentSession, workspace: input.workspace },
          {
            modelId: selection.modelId,
            inheritedModelPreset: inherited,
            toolIds: selection.role.toolIds,
            parentSearch: inheritedSearchRoute(input.parentRun?.configuration),
            parentBatchFetch: savedBatchFetch(
              savedServiceSnapshot(input.parentRun?.configuration)?.web,
            ),
            allowChildNative: childRoles.some(
              (role) =>
                role.id === selection.role.id &&
                ((role.toolPolicy === 'parent' && !role.toolIds) ||
                  role.toolIds?.includes('web.search')),
            ),
            readOnlyTask: selection.role.toolPolicy === 'read_only',
            readOnlyTaskDescription: selection.role.description,
            defaultAutoReview: input.parentRun
              ? parentAutoReviewContract(input.parentRun.configuration)
              : undefined,
            parentTools: input.parentTools,
            inheritedModelHiddenToolIds: (() => {
              if (!selection.role.toolPolicy) return undefined;
              const original = input.parentRun?.configuration;
              if (!original || typeof original !== 'object' || Array.isArray(original))
                return undefined;
              const snapshot = original.snapshot;
              if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
                return undefined;
              const hidden = snapshot.modelHiddenToolIds;
              if (hidden === undefined) return undefined;
              if (
                !Array.isArray(hidden) ||
                hidden.some(
                  (id) =>
                    typeof id !== 'string' || !input.parentTools.some((tool) => tool.id === id),
                )
              )
                throw new AgentError('child_tool_source_unavailable');
              return hidden as string[];
            })(),
            inheritDynamicMcp: selection.inheritDynamicMcp,
            allowMissingInheritedSearch: selection.allowMissingInheritedSearch,
            mcpParent: {
              parentExecution: input.parentExecution,
              parentRun: input.parentRun,
              parentSession: input.parentSession,
              workspace: input.workspace,
              command: input.command,
            },
            skillSelection:
              input.originalConfiguration || input.parentRun
                ? readSkillSelection(
                    input.originalConfiguration?.snapshot ?? input.parentRun!.configuration,
                  )
                : undefined,
          },
          input.originalConfiguration
            ? {
                ...readServiceRecoverySnapshot(serviceSnapshot).recovery,
                signal: input.signal,
                newChildTurn: input.originalConfigurationPurpose === 'follow_up',
                ...(input.originalRun
                  ? {
                      runIdentity: {
                        runId: input.originalRun.id,
                        sessionId: input.originalRun.sessionId,
                      },
                    }
                  : {}),
              }
            : undefined,
        );
      } catch (error) {
        if (error instanceof KnowledgeReadCleanupError)
          throw new ConfigurationPreparationCleanupError({
            originalError: error,
            cleanupError: error.cause.cleanupError,
            resources: error.cause.resources,
          });
        throw error;
      }
    },
  });
  return {
    ...child,
    readMaxConcurrentSubagents() {
      const value = userConfiguration.readChildConcurrency();
      if (value !== undefined && typeof value !== 'number')
        throw new AgentError('invalid_child_capacity');
      return value;
    },
    outputCollections: {
      prepare(context, identity) {
        if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
        return prepareOutputDirectory(policyRuntime, context, identity);
      },
    },
    sessionInputMetadata: { preserve: (command) => titles.preserveInputFallback(command) },
    childConfigurations: child.childConfigurations ?? [],
    resolveChildRunConfiguration: child.resolveChildRunConfiguration,
    readyPluginMcp: mcpSources.readyPluginMcp,
    skillCatalogue: createDefaultSkillCatalogueSource({
      defaults: configurationDefaults,
      userConfiguration,
      profile: options.profile,
      explicit: () => explicitConfiguration(explicit),
      managedPluginSkills: (workspaceId) => plugins.skills(workspaceId),
      allowedCapabilities: options.allowedToolCapabilities,
    }),
    diagnosticSource: createDefaultHostStatusSource({
      shell: shellOptions,
      externalPermissionAuthority,
    }),
    supportsSelectedSkills: true,
    supportsExtensionInputs: true,
    extensions: [
      ...builtinExtensions,
      titles.extension,
      searchTest.extension,
      ...(mcp.extension ? [mcp.extension] : []),
      mcpManagement.extension,
      mcpSources.extension,
    ],
    bindWorkspaceSerialLocks(locks) {
      if (oauthSerialLocks && oauthSerialLocks !== locks)
        throw new AgentError('resource_host_already_bound');
      oauthSerialLocks = locks;
    },
    ...(options.authorizationCheck ? { authorizationCheck: options.authorizationCheck } : {}),
    resolveRunConfiguration,
    resolveRecoveryRunConfiguration,
    registryMcpCredential: mcpSources.manageRegistryMcpCredential,
    registryPackageConfiguration: mcpSources.manageRegistryPackageConfiguration,
    registryPython: options.registryRuntime ? mcpSources.manageRegistryPython : undefined,
    reserveManagedMcpPublication: mcp.reserveManagedPublication,
    userMcpManagement: (runtime) =>
      runtime
        ? createUserMcpManagement({
            profile: options.profile,
            runtime: () => runtime,
            credentialVault: vault,
            ...(options.observerSubjectId ? { subjectId: options.observerSubjectId } : {}),
            userConfigurationPath: userConfiguration.path,
            ...options.mcpSources,
          })
        : undefined,
    configurationManagement,
    webSearchTest: () => searchTest,
    permissionManagement: permissionConfiguration.permissionManagement,
    permissions: permissionConfiguration.permissions,
    toolBehaviors: files.toolBehaviors,
  };
}
