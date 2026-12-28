import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AfterTurnPolicy,
  AgentError,
  type AgentRuntime,
  agentLoopThreadAsset,
  type ContextCompressor,
  type RuntimeOptions,
} from '@kite-ai/agent';
import { createAskUserExtension } from '@kite-ai/agent/ask-user';
import {
  ConfigurationError,
  type CredentialBackend,
  type McpRegistry,
  type ModelConfiguration,
  resolveConfiguration,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { filesNativeAssets, imageAssets, pdfAssets } from '@kite-ai/agent/files';
import { bundledRipgrepPath, type ShellScratch } from '@kite-ai/agent/jobs/shell';
import { type McpLifecycleOptions, mcpSchemaWorkerAssets } from '@kite-ai/agent/mcp';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import type { PermissionPolicyOptions } from '@kite-ai/agent/permissions';
import {
  createShellCommandPolicy,
  readOnlySearchCommand,
  type ShellConfigurationOptions,
} from '@kite-ai/agent/permissions/shell';
import {
  createPlanFiles,
  createPlanningValidation,
  type PlanningOptions,
} from '@kite-ai/agent/planning';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import { createSessionTitleExtension } from '@kite-ai/agent/session-title';
import { sqliteStorageAssets } from '@kite-ai/agent/sqlite';
import { webExtractorAssets } from '@kite-ai/agent/web-fetch';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { createAgentPluginStore } from '../agent-plugin-store';
import type { createWorkspaceAssembly } from '../assembly';
import {
  type BrowserConfigurationOptions,
  createBrowserConfiguration,
} from '../browser-configuration';
import type { ChildRole } from '../child-configuration';
import { CODEX_BASE_URL, createCodexLocalSource } from '../codex-auth';
import { defaultConfiguration, ordinaryHostConfigurationDefaults } from '../configuration-defaults';
import { readProject } from '../configuration-document';
import { createConfigurationManagement } from '../configuration-management';
import { controlSettings } from '../control-settings';
import type { DesktopBrowserEndpoint } from '../desktop-browser';
import { rememberDesktopModelBinding } from '../desktop-model-host';
import { createDefaultFileCheckpointConfiguration } from '../file-checkpoint-configuration';
import { imageGenerationBinding } from '../image-generation';
import { createMcpConfiguration } from '../mcp-configuration';
import { createMcpManagement } from '../mcp-management';
import {
  createMcpSourceConfiguration,
  type McpSourceConfigurationOptions,
} from '../mcp-source-configuration';
import { parseModelPreset } from '../model-options';
import { modelProtocol, providerConnectionId, providerModelFetch } from '../model-providers';
import { createCompressionSessions, modelRequestCompression } from '../model-request-compression';
import type { resolveModelTransport } from '../model-transport';
import { readDesktopNetworkPolicy } from '../network-policy';
import { createDefaultPermissionConfiguration } from '../permission-configuration';
import { decisionExecution } from '../permission-observation';
import type { RegistryRuntime } from '../registry-python-runtime';
import { responsesSteering } from '../responses-steering';
import { resolveSessionExecutionRoot } from '../session-execution-root';
import { createTaskConfiguration, defaultTaskRoles } from '../task-configuration';
import { createUserConfiguration } from '../user-configuration';
import { createVisualizeExtension } from '../visualize';
import {
  createWebFetchConfiguration,
  type WebFetchConfigurationOptions,
} from '../web-fetch-configuration';
import { createSearchBindings } from '../web-search-bindings';
import { createWebSearchTest } from '../web-search-test';
import { readOnlyWorktreeBoundary } from '../worktree-host';
import type { createRunBinding } from './create-run-binding';
import { createCredentialStores } from './credential-vaults';
import { resolveSettings } from './resolve-settings';
import { explicitConfiguration, type McpHostFactory } from './shared';

export function createBindings(
  options: {
    /** Same immutable identity as the actual HTTP Service; absent denies history queries. */
    observerSubjectId?: string;
    profile: ProfileSelection;
    /** Explicit owned configuration file for embedded hosts and tests; formal clients use the user directory. */
    userConfigurationPath?: string;
    /** Host-owned .agents directory. Custom configurations must opt in explicitly. */
    agentsRoot?: string;
    systemSkills?: import('../system-skills').SystemSkills;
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
    /** Private discovery metadata, never passed to commands. */
    macosTools?: import('../macos-tool-directories').MacToolDiscovery;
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
    desktopVisuals?: boolean;
    knownToolIds?: readonly string[];
    allowedToolCapabilities?: readonly string[];
    computerAccess?: () => Promise<boolean>;
  },
  getRunBindings: () => Pick<ReturnType<typeof createRunBinding>, 'resolveConfigurationBinding'>,
  // Internal composition seam for isolated tests; not supplied via host configuration or HTTP.
  createStores: typeof createCredentialStores = createCredentialStores,
) {
  const localCodex =
    options.localCodex === false
      ? undefined
      : (options.localCodex ??
        (options.userConfigurationPath === undefined ? createCodexLocalSource() : undefined));
  const userConfiguration = createUserConfiguration(options.userConfigurationPath, localCodex);
  const controls = controlSettings(() => userConfiguration.read(), options.computerAccess);
  const codexProtectionPath = localCodex?.protectedAuthPath;
  const externalPermissionAuthority =
    options.permissions !== undefined || options.permissionPolicy !== undefined;
  const explicit = structuredClone(options.hostConfiguration);
  explicitConfiguration(explicit);
  const planningOptions = structuredClone({ completionGuidance: true, ...options.planning });
  const childRoles = structuredClone(options.child ?? defaultTaskRoles);
  const classifyDefaultTasks = !options.child;
  const browser = createBrowserConfiguration({
    controlRefusal: () => controls.refusal('browser-use'),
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
  const computerAvailable = (shell: ShellConfigurationOptions | undefined) =>
    !!browser.computerExecutor &&
    ((shell?.platform === 'win32' && !!shell.host?.desktopCliDigest) ||
      (shell?.platform === 'darwin' && !!shell.host?.macosGui)) &&
    !!shell.host?.desktopCli &&
    !shell.host.protectedRoots.length &&
    !shell.host.protectedFiles?.length;
  const configurationDefaults = options.ordinaryHostTools
    ? ordinaryHostConfigurationDefaults(
        options.shell !== undefined,
        task.extension !== undefined,
        browser.available,
        options.desktopBrowser !== undefined,
        gitWorktreeAvailable(shellOptions),
        computerAvailable(shellOptions),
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
        if (!session || !policyRuntime) return false;
        workspace = (await resolveSessionExecutionRoot(policyRuntime, { sessionId: session.id }))
          .root;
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
  const credentialStores = createStores({
    profileAccessKey: options.profile.profileAccessKey,
    userConfigurationPath: options.userConfigurationPath,
    credentialBackend: options.credentialBackend,
  });
  const mcpOptions =
    typeof options.mcp === 'function'
      ? options.mcp({
          profile: Object.freeze({ ...options.profile }),
          credentialVault: credentialStores.mcp,
        })
      : options.mcp;
  let policyRuntime: AgentRuntime | undefined;
  // Discover the installed dependencies once per Service, not once per file
  // authorization. Files still resolves each protected path in the current workspace.
  let mediaPaths: readonly string[] | undefined;
  const mediaAssetPaths = () => {
    const pdf = pdfAssets();
    const image = imageAssets();
    return [
      pdf.worker,
      pdf.checksum,
      ...pdf.dependencies,
      image.child,
      image.checksum,
      ...image.dependencies,
    ];
  };
  const runtimeAssets = () => {
    mediaPaths ??= mediaAssetPaths();
    const storage = sqliteStorageAssets();
    const extractor = webExtractorAssets();
    const compilers = [mcpSchemaWorkerAssets()];
    return [
      ...(codexProtectionPath === undefined ? [] : [codexProtectionPath]),
      process.execPath,
      fileURLToPath(import.meta.url),
      bundledRipgrepPath(),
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
      ...mediaPaths,
      browser.privateDirectory,
      ...browser.runtimeAssets,
      ...(options.runtimeAssets ?? []),
    ];
  };
  const runFileBindings = new Map<
    string,
    {
      sessionId: string;
      storeId: string;
      task: string;
      scratch: ShellScratch;
      read: Awaited<ReturnType<typeof createWorkspaceAssembly>>['readSkillFile'];
    }
  >();
  // Configuration data follows ordinary file policy. The host alone classifies
  // independently deployed resources, before supplying them to Files.
  const configRoot = dirname(userConfiguration.path);
  const home = basename(configRoot) === '.kite-code' ? configRoot : join(homedir(), '.kite-code');
  const { dataRoot, profilePath, coordinationPath } = options.profile;
  const isolatedRoots = [dataRoot, profilePath, coordinationPath].filter((path) => {
    const rel = relative(home, path);
    return isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
  });
  const files = createDefaultFileCheckpointConfiguration({
    profile: options.profile,
    isolatedRoots,
    runtimeAssets,
    systemResource: options.systemSkills?.resource,
    readSkillFile(context, path) {
      const reader = context.runId ? runFileBindings.get(context.runId) : undefined;
      if (!reader || reader.sessionId !== context.sessionId)
        throw new AgentError('skill_resource_denied');
      return reader.read(path);
    },
    async scratchRoot(request) {
      const { runId, sessionId } = request;
      if (!policyRuntime || !runId) return null;
      const owner = runFileBindings.get(runId);
      if (!owner || owner.sessionId !== sessionId) return null;
      const execution = await decisionExecution(policyRuntime, request.executionId);
      if (
        !execution ||
        execution.sessionId !== sessionId ||
        execution.runId !== runId ||
        execution.originStoreId !== owner.storeId ||
        execution.rootWorkCommandId !== owner.task ||
        execution.kind !== 'tool' ||
        !(
          (execution.definitionId === 'files.view_images' && execution.definitionVersion === '1') ||
          (execution.definitionId === 'files.read' && execution.definitionVersion === '5')
        )
      )
        return null;
      const workspace = await resolveSessionExecutionRoot(policyRuntime, request);
      if (runFileBindings.get(runId) !== owner) return null;
      const root = owner.scratch.existingDirectory(sessionId, workspace.root);
      return root
        ? {
            root: root.canonical,
            expectedRootIdentity: { dev: root.device, ino: root.inode },
            revision: JSON.stringify([owner.storeId, owner.task, workspace.revision]),
          }
        : null;
    },
    runtime: () => {
      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
      return policyRuntime;
    },
  });
  const fileTools = new Map(files.tools.map((tool) => [tool.id, tool]));
  const visuals = options.desktopVisuals
    ? createVisualizeExtension(() => {
        if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
        return policyRuntime;
      })
    : undefined;
  const builtinExtensions = [
    askUser,
    planning.extension,
    files.extension,
    browser.extension,
    ...(task.extension ? [task.extension] : []),
  ];
  const sourceOptions = options.mcpSources;
  const desktopMcpPolicy = options.desktopVisuals
    ? () => readDesktopNetworkPolicy(userConfiguration.path)
    : undefined;
  const mcpNetworkOptions = desktopMcpPolicy
    ? {
        ...sourceOptions,
        http: {
          ...sourceOptions?.http,
          trustProfile: options.profile.profilePath,
          networkPolicy: desktopMcpPolicy,
        },
        oauth: {
          ...sourceOptions?.oauth,
          network: { ...sourceOptions?.oauth?.network, networkPolicy: desktopMcpPolicy },
        },
      }
    : sourceOptions;
  const plugins = createAgentPluginStore(
    options.profile.profilePath,
    undefined,
    options.registryRuntime,
  );
  let oauthSerialLocks: NonNullable<RuntimeOptions['workspaceSerialLocks']> | undefined;
  const readSettings = (root: string) =>
    resolveSettings({
      defaults: configurationDefaults,
      user: userConfiguration.read(),
      project: readProject(root, userConfiguration.path),
      explicit: explicitConfiguration(explicit),
    });
  const mcpSources = createMcpSourceConfiguration({
    userRoot: dirname(userConfiguration.path),
    ...(options.observerSubjectId === undefined
      ? {}
      : { observerSubjectId: options.observerSubjectId }),
    profile: options.profile,
    runtime: () => {
      if (!policyRuntime) throw new AgentError('execution_scope_unavailable');
      return policyRuntime;
    },
    credentialVault: credentialStores.mcp,
    pluginMcpSources: (workspaceId) => plugins.mcpSources(workspaceId),
    pluginDescriptions: (workspaceId) => {
      const descriptions = new Map<string, string>();
      for (const plugin of plugins.list(workspaceId)) {
        const description = plugin.manifest.description?.trim().slice(0, 256);
        if (!description) continue;
        for (const component of plugin.mcp)
          descriptions.set(managedPluginMcpServerId(plugin.id, component.name), description);
      }
      return descriptions;
    },
    profileApps: plugins.profileApps,
    pluginAccountBinding: plugins.pluginAccountBinding,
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
    ...(mcpNetworkOptions?.http ? { http: mcpNetworkOptions.http } : {}),
    ...(sourceOptions?.stdio ? { stdio: sourceOptions.stdio } : {}),
    oauth: { ...mcpNetworkOptions?.oauth, serialLocks: () => oauthSerialLocks },
    programmaticServerIds: (mcpOptions?.servers ?? []).map((server) => server.id),
    selection: (_scope, root) => readSettings(root).sourceSelection,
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
      modelVault: credentialStores.models,
      profileVault: credentialStores.profile,
      ...(localCodex ? { checkLocalCodexAuth: localCodex.checkLocalAuth } : {}),
      persistence: options.credentialBackend?.kind ?? 'os',
      ...(options.desktopVisuals === true
        ? { networkPolicy: () => readDesktopNetworkPolicy(userConfiguration.path) }
        : {}),
      explicit: () => explicitConfiguration(explicit),
    });
  const compressionSession = createCompressionSessions();
  const search = createSearchBindings({
    compressionSession,
    runtime: runtimeForSearch,
    modelVault: credentialStores.models,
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
      const id = scope.modelId ?? (await runtime.readLatestBusinessModelPreference(scope))?.modelId;
      const host = explicitConfiguration(explicit);
      const effective = resolveConfiguration({
        defaults: configurationDefaults,
        user,
        explicit: host,
      });
      const model = effective.models?.find((m) => m.id === id && m.enabled !== false);
      if (id !== undefined && !model) throw new AgentError('model_choice_unavailable');
      return search.test(user, model, scope, model?.id);
    },
  });
  const businessTools = new Map((planning.extension.tools ?? []).map((tool) => [tool.id, tool]));
  const permissionConfiguration = createDefaultPermissionConfiguration({
    profile: options.profile,
    authority: options,
    browserEnabled: () => controls.enabled('browser-use'),
    webSearchTestExtension: searchTest.extension,
    externalPermissionAuthority,
    afterTurn,
    childRoles,
    defaultTaskRoles: classifyDefaultTasks,
    defaultAutoReview: !options.permissions,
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
      const settings = readSettings(root);
      const execution = await policyRuntime.getExecution(request.executionId);
      const command = execution && (await policyRuntime.getCommand(execution.originCommandId));
      if (!session || !command) return 'execution_scope_unavailable';
      const selectedSources = mcpSources.select(
        await mcpSources.capture({ command, session, workspace }),
        settings.sourceSelection,
      );
      const error =
        selectedSources.admissionError(request) ??
        mcp
          .select(settings.programmaticMcp(mcpRegistry.servers), [], selectedSources.servers)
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
      getRunBindings().resolveConfigurationBinding(input, {
        modelId,
        modelOnly: true,
        titleSource: run,
        signal,
      }),
  });
  const resolveModel = async (
    selected: ModelConfiguration,
    transport: Awaited<ReturnType<typeof resolveModelTransport>>,
    sessionId: string,
    models: readonly ModelConfiguration[] = [],
  ) => {
    if (selected.provider === 'codex') {
      if (!localCodex) throw new ConfigurationError('codex_auth_required');
      if (selected.baseURL !== CODEX_BASE_URL || typeof selected.providerName !== 'string')
        throw new ConfigurationError('invalid_model_configuration');
      const preset = parseModelPreset(selected.options);
      if (preset.maxOutputTokens !== undefined)
        throw new ConfigurationError('codex_model_options_unsupported');
      const { generateImage, ...credentials } = await localCodex.binding(
        selected.providerName,
        transport.fetch,
      );
      const binding = createCompatibleModelBinding({
        name: 'codex',
        protocol: modelProtocol(selected.provider, selected.protocol),
        baseURL: CODEX_BASE_URL,
        modelId: selected.model,
        ...credentials,
      });
      const adapters = {
        model: createSdkModelAdapter({
          models: new Map([[selected.id, binding]]),
          presets: new Map([[selected.id, preset]]),
        }),
      };
      return { ...adapters, generateImage };
    }
    const apiKey =
      selected.credentialRef === undefined
        ? undefined
        : await credentialStores.models.resolve(selected.credentialRef);
    const provider = {
      name: selected.provider,
      protocol: modelProtocol(selected.provider, selected.protocol),
      baseURL: selected.baseURL!,
      modelId: selected.model,
      apiKey,
      ...(selected.provider === 'deepseek' ? { accountId: providerConnectionId(selected) } : {}),
    };
    const compressionState =
      selected.provider === 'openai' && selected.protocol === 'responses'
        ? compressionSession(sessionId)
        : undefined;
    const steeringFetch =
      provider.name === 'openai' &&
      provider.protocol === 'responses' &&
      /^https:\/\/api\.openai\.com\/v1\/?$/.test(provider.baseURL) &&
      /^gpt-6(?:[-.]|$)/.test(provider.modelId) &&
      apiKey &&
      !options.openAIResponsesFetch &&
      transport.openResponsesSocket
        ? responsesSteering(
            createHash('sha256')
              .update(
                JSON.stringify([
                  sessionId,
                  selected.id,
                  selected.providerName,
                  selected.credentialRef,
                  apiKey,
                  transport.snapshot.digest,
                ]),
              )
              .digest('hex'),
            transport.openResponsesSocket,
          )
        : undefined;
    const binding = createCompatibleModelBinding({
      ...provider,
      steeringFetch,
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
        compressionState,
      ),
    });
    const preset = parseModelPreset(selected.options);
    const adapters = {
      model: createSdkModelAdapter({
        models: new Map([[selected.id, binding]]),
        presets: new Map([[selected.id, preset]]),
      }),
    };
    // The worker pool transfers each attempt independently. A live socket
    // stays with its owning step in the Service across adapter replacement.
    if (
      !steeringFetch &&
      !(
        options.openAIResponsesFetch &&
        selected.provider === 'openai' &&
        provider.protocol === 'responses' &&
        /^https:\/\/api\.openai\.com\/v1\/?$/.test(provider.baseURL)
      )
    )
      rememberDesktopModelBinding(adapters.model, {
        compressionState,
        provider,
        preset,
        transport: transport.workerBinding,
      });
    return {
      ...adapters,
      generateImage:
        selected.provider === 'openai'
          ? imageGenerationBinding({
              provider: 'openai',
              baseURL: provider.baseURL,
              transport: transport.fetch,
              apiKey,
              disabledModels: new Set(
                models
                  .filter(
                    (candidate) =>
                      candidate.enabled === false &&
                      candidate.provider === 'openai' &&
                      providerConnectionId(candidate) === providerConnectionId(selected),
                  )
                  .map((candidate) => candidate.model),
              ),
            })
          : undefined,
    };
  };
  return {
    mcpSources,
    mcpNetworkOptions,
    options,
    planningOptions,
    plugins,
    userConfiguration,
    agentsRoot:
      options.agentsRoot ??
      (options.userConfigurationPath === undefined ? join(homedir(), '.agents') : undefined),
    controls,
    get policyRuntime() {
      return policyRuntime;
    },
    set policyRuntime(value) {
      policyRuntime = value;
    },
    explicit,
    browser,
    shellForSession,
    task,
    gitWorktreeAvailable,
    computerAvailable,
    configurationDefaults,
    resolveModel,
    permissionConfiguration,
    search,
    mcp,
    businessTools,
    planning,
    mcpRegistry,
    builtinReadTools,
    fileTools,
    webTools,
    browserTools,
    files,
    askUser,
    web,
    runFileBindings,
    get automaticWeb() {
      return automaticWeb;
    },
    set automaticWeb(value) {
      automaticWeb = value;
    },
    builtinExtensions,
    visuals,
    compressor,
    childRoles,
    titles,
    shellOptions,
    externalPermissionAuthority,
    searchTest,
    mcpManagement,
    get oauthSerialLocks() {
      return oauthSerialLocks;
    },
    set oauthSerialLocks(value) {
      oauthSerialLocks = value;
    },
    credentialStores,
    configurationManagement,
  };
}
