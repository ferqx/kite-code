import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  AgentError,
  ConfigurationPreparationCleanupError,
  type ContextSource,
  prepareOutputStaging,
  type RunConfiguration,
  type RuntimeOptions,
} from '@kite-ai/agent';
import {
  ConfigurationError,
  createConfigurationSnapshot,
  type JsonObject,
  resolveConfiguration,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import {
  createImageGenerationExtension,
  type ImageGenerationPort,
  imageGenerationExtensionId,
  imageGenerationToolId,
} from '@kite-ai/agent/files';
import { ProjectPublicationScope } from '@kite-ai/agent/jobs/shell';
import {
  createMcpResourceModelSource,
  McpAdapterError,
  mcpReadToolIds,
  mcpResourceModelToolIds,
} from '@kite-ai/agent/mcp';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { hostReadOnlyTool, toolReviewContract } from '@kite-ai/agent/permissions';
import {
  createShellConfiguration,
  linkedGitWrites,
  shellToolIds,
} from '@kite-ai/agent/permissions/shell';
import { KnowledgeReadCleanupError, skillKnowledgeSourceId } from '@kite-ai/agent/sources';
import type { RunRecord } from '@kite-ai/agent/storage';
import { WebFetchError } from '@kite-ai/agent/web-fetch';
import type { ReasoningEffort } from '@kite-ai/ai/sdk';
import { visualOwner, visualTool } from '@kite-ai/client/visualize';
import { PluginSkillSnapshotUnavailable } from '../agent-plugin-store';
import { createWorkspaceAssembly } from '../assembly';
import type { SkillSelection } from '../child-configuration';
import { createSummaryCompressor } from '../compression-configuration';
import { ordinaryHostConfigurationDefaults } from '../configuration-defaults';
import { readProject } from '../configuration-document';
import { projectCatalogueSkills } from '../control-settings';
import { createDesktopBrowserClient } from '../desktop-browser';
import { readHostState } from '../host-read';
import {
  discoverInstalledUserSkills,
  inheritEnabledPluginSkills,
  isManagedPluginSkillId,
} from '../installed-user-skills';
import { mcpSourceRegistrationToolId } from '../mcp-source-configuration';
import { pluginReferenceSource } from '../mcp-sources/discovery';
import { matchesSourceSelection } from '../mcp-sources/shared';
import { modelBindingDigest, parseModelPreset } from '../model-options';
import {
  isSupportedModelProvider,
  modelProtocol,
  requiresChatToolsWithoutReasoning,
} from '../model-providers';
import { resolveModelTransport } from '../model-transport';
import { readDesktopNetworkPolicy } from '../network-policy';
import { defaultAutoReviewContract, directoryIndependentTool } from '../permission-configuration';
import {
  planningSnapshotDigest,
  readBusinessRunInputs,
  readPlanningIntent,
} from '../planning-configuration';
import { projectSkills } from '../project-skills';
import { sandboxJavaScript } from '../sandbox-javascript';
import { assertSessionModelPreference, sessionModelPreference } from '../session-compression-model';
import {
  resolveDecisionRoot,
  resolveSessionExecutionRoot,
  workspaceExecutionContext,
} from '../session-execution-root';
import { assertSessionModelProtocol } from '../session-model-protocol';
import { disabledUserSkillIds } from '../skill-source';
import { withoutProjectModels } from '../user-configuration';
import { createWebFetchConfiguration } from '../web-fetch-configuration';
import { resolveWebTransport } from '../web-fetch-proxy';
import { type SearchRoute, savedServiceSnapshot } from '../web-search-route';
import {
  rememberShellCheckout,
  workspaceShellEnvironment,
  workspaceShellRoots,
} from '../workspace-shell-environment';
import { childUsesSameCheckout, createWorktreeHost } from '../worktree-host';
import type { createBindings } from './create-bindings';
import { resolveSettings } from './resolve-settings';
import {
  assertSelectedToolVersions,
  commandSkills,
  explicitConfiguration,
  frozenReadOnlyTaskSource,
  type ResolveInput,
  readOnlyTaskGuidanceSource,
  type readServiceRecoverySnapshot,
  recoverProjectSkillCapabilityFacts,
  reviewBindings,
  selectMcpHumanConnectionHandoff,
} from './shared';
import { normalEnvironment, shellInputs } from './shell-inputs';

// The local reader is registered by the host, outside the workspace capability
// snapshot. Only the original Run manifest records its selection.
function selectedLocalReader(manifest: Json, reader: { id: string; version: string }) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  return (
    Array.isArray(manifest.tools) &&
    manifest.tools.some(
      (tool) =>
        tool &&
        typeof tool === 'object' &&
        !Array.isArray(tool) &&
        tool.id === reader.id &&
        tool.extensionId === 'builtin.mcp' &&
        tool.version === reader.version,
    )
  );
}

async function readSessionPreference(
  runtime: ReturnType<typeof createBindings>['policyRuntime'],
  command: ResolveInput['command'],
  session: ResolveInput['session'],
) {
  if (!runtime) throw new AgentError('execution_scope_unavailable');
  const metadata = await runtime.getMetadata();
  // A real model attempt still records the user's choice if the turn was stopped.
  // Compression targets continue to require successfully completed business work.
  const conversationInput = command.kind === 'run.start' || command.kind === 'input.follow_up';
  const preference = await runtime.readLatestBusinessModelPreference({
    expectedStoreId: metadata.storeId,
    sessionId: session.id,
    subjectId: command.subjectId,
    ...(conversationInput ? { includeUnsuccessful: true as const } : {}),
  });
  if (!preference) throw new AgentError('model_selection_required');
  const run = await runtime.getRun(preference.runId);
  if (
    !run ||
    run.sessionId !== session.id ||
    (run.status !== 'completed' &&
      !(conversationInput && (run.status === 'failed' || run.status === 'cancelled')))
  )
    throw new AgentError('session_model_preference_unavailable');
  return sessionModelPreference(run, preference.modelId);
}

export function createRunBinding(processBindings: ReturnType<typeof createBindings>) {
  const {
    mcpSources,
    options,
    planningOptions,
    plugins,
    userConfiguration,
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
    builtinExtensions,
    compressor,
  } = processBindings;

  const resolveConfigurationBinding = async (
    { command, session, workspace, modelSelection, activeRun }: ResolveInput,
    selection?: {
      modelId: string;
      inheritedModelPreset?: { options?: JsonObject };
      modelOnly?: boolean;

      titleSource?: RunRecord;
      signal?: AbortSignal;
      followUpSessionId?: string;
      toolIds?: readonly string[];
      inheritedModelHiddenToolIds?: readonly string[];
      parentSearch?: SearchRoute | null;
      allowChildNative?: boolean;
      skillSelection?: SkillSelection;
      mcpParent?: Parameters<typeof mcpSources.deriveChildSelection>[0];
      parentTools?: Parameters<
        NonNullable<RuntimeOptions['resolveChildRunConfiguration']>
      >[0]['parentTools'];
      inheritDynamicMcp?: boolean;
      inheritReadMcp?: boolean;
      optionalProviderTools?: readonly string[];
      readOnlyTask?: boolean;
      readOnlyTaskDescription?: string;
      defaultAutoReview?: 'dangerous_shell' | null;
    },
    recovery?: ReturnType<typeof readServiceRecoverySnapshot>['recovery'] & {
      signal: AbortSignal;
      originalManifest: Json;
      runIdentity?: { runId: string; sessionId: string };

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
      const builtinPolicy = !options.permissions;
      if (!builtinPolicy && (recovery?.defaultAutoReview || selection?.defaultAutoReview))
        throw new AgentError('recovery_configuration_changed');
      const activeSnapshot = savedServiceSnapshot(activeRun?.configuration);
      let defaultAutoReview: ReturnType<typeof defaultAutoReviewContract>;
      if (recovery) defaultAutoReview = recovery.defaultAutoReview;
      else if (builtinPolicy && selection?.defaultAutoReview !== null)
        defaultAutoReview = activeSnapshot
          ? defaultAutoReviewContract(activeSnapshot)
          : 'dangerous_shell';
      const businessInputs = readBusinessRunInputs(command.request);
      const mcpConnectionReviewHandoff = true;
      const mcpHumanConnectionReviewHandoff = selectMcpHumanConnectionHandoff(
        !!existingRunIdentity,
        activeSnapshot?.mcpHumanConnectionReviewHandoff,
        recovery?.mcpHumanConnectionReviewHandoff,
      );
      // Existing Runs keep their original connection consent boundary.
      const mcpSessionConnection =
        recovery?.mcpSessionConnection ??
        (!existingRunIdentity || activeSnapshot?.mcpSessionConnection === true);
      const mcpHttpHandoff =
        recovery?.mcpHttpHandoff ??
        (!existingRunIdentity || activeSnapshot?.mcpHttpHandoff === true);
      const shellReviewEquivalence = true;
      const frozenCapabilities = recovery?.actualCapabilities ?? activeSnapshot?.actualCapabilities;
      const hasFrozenTool = (id: string, extensionId: string) =>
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
      const restoringOriginal = !!recovery?.runIdentity;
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
      const userDocument = await readHostState(() => userConfiguration.read(), signal);
      const user = userDocument.value;
      // Validate preferences without using a mutable switch to shape the model prefix.
      if (!restoringOriginal) disabledUserSkillIds(user);
      const frozenUnavailable =
        recovery?.pendingWebApprovalTools !== undefined ||
        recovery?.workspaceUnavailable === true ||
        (!selection && activeSnapshot?.workspaceUnavailable === true);
      const canChatWithoutWorkspace =
        !selection &&
        !recovery &&
        !activeRun &&
        session.parentSessionId === null &&
        (command.kind === 'context.compress' ||
          ((command.kind === 'run.start' || command.kind === 'input.follow_up') && !requirePlan));
      const workspaceContext =
        processBindings.policyRuntime && !frozenUnavailable
          ? await workspaceExecutionContext(
              processBindings.policyRuntime,
              workspace.rootUri,
              {
                sessionId: selection?.followUpSessionId ?? session.id,
                ...(recovery?.executionRoot &&
                typeof recovery.executionRoot === 'object' &&
                !Array.isArray(recovery.executionRoot) &&
                typeof recovery.executionRoot.epoch === 'string'
                  ? { epoch: recovery.executionRoot.epoch, requireCurrent: false }
                  : {}),
              },
              canChatWithoutWorkspace || !!selection?.followUpSessionId,
            )
          : undefined;
      // Only an unavailable project limits the Run. Loss of the active
      // checkout limits the Step until an explicit exit publishes a new root.
      const workspaceUnavailable =
        frozenUnavailable || workspaceContext?.state === 'project_unavailable';
      let currentState = workspaceContext?.state;
      const withoutWorkspace = () =>
        workspaceUnavailable || (currentState !== undefined && currentState !== 'available');
      const rootSelection = workspaceContext?.active;
      let root: string;
      try {
        const uri = new URL(workspace.rootUri);
        if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost'))
          throw new Error();
        root = rootSelection?.root ?? fileURLToPath(uri);
      } catch {
        throw new ConfigurationError('workspace_configuration_unavailable');
      }
      // A recovered read-only task requires its original source.
      const readOnlyTaskSource = recovery
        ? recovery.readOnlyTaskSource === undefined
          ? undefined
          : frozenReadOnlyTaskSource(root, recovery.readOnlyTaskSource)
        : selection?.readOnlyTask
          ? readOnlyTaskGuidanceSource(root, selection.readOnlyTaskDescription)
          : undefined;
      if (Boolean(readOnlyTaskSource) !== Boolean(selection?.readOnlyTask))
        throw new AgentError('recovery_configuration_unavailable');
      const project = withoutWorkspace()
        ? {}
        : await readHostState(() => readProject(root, userConfiguration.path), signal);
      if (project.webFetch !== undefined)
        throw new ConfigurationError('web_configuration_user_only');
      if (user.browser !== undefined || project.browser !== undefined)
        throw new ConfigurationError('browser_configuration_host_owned');
      const current = explicitConfiguration(explicit);
      const request =
        modelSelection ??
        (command.request as { modelId?: string; reasoningEffort?: ReasoningEffort });
      // A child or a recovery already carries an exact selection. Only a fresh
      // command with no explicit model may inherit this subject's session choice.
      const explicitModelId = modelSelection?.modelId ?? selection?.modelId ?? request.modelId;
      const inheritedPreference =
        !recovery && explicitModelId === undefined
          ? await readSessionPreference(processBindings.policyRuntime, command, session)
          : undefined;
      if (explicitModelId !== undefined) current.modelId = explicitModelId;
      else if (inheritedPreference) current.modelId = inheritedPreference.modelId;
      const runShellOptions = await shellForSession(session.rootSessionId);
      const scopeHostEnvironment = !!(options.ordinaryHostTools || options.shellForSession);
      const workspaceRoots =
        scopeHostEnvironment &&
        runShellOptions &&
        processBindings.policyRuntime &&
        !workspaceUnavailable
          ? await workspaceShellRoots(
              runShellOptions.platform,
              processBindings.policyRuntime,
              signal,
            )
          : undefined;
      const runDefaults =
        options.ordinaryHostTools && options.shellForSession
          ? ordinaryHostConfigurationDefaults(
              runShellOptions !== undefined,
              task.extension !== undefined,
              browser.available,
              !!options.desktopBrowser,
              gitWorktreeAvailable(runShellOptions),
              computerAvailable(runShellOptions),
            )
          : configurationDefaults;
      const settings = resolveSettings({
        defaults: runDefaults,
        user: userDocument,
        project,
        explicit: current,
      });
      const { effective, allowedTool, allowedSkill } = settings;
      const toolsForRun = settings.runTools(() => [
        ...fileTools.keys(),
        ...browserTools.keys(),
        ...webTools.keys(),
        ...task.tools.keys(),
        ...(options.knownToolIds ?? []),
        'skills.load',
        'skills.search',
        ...(runShellOptions ? shellToolIds : []),
      ]);
      if (toolsForRun) effective.tools = toolsForRun;
      if (
        effective.tools?.some(
          ({ id }) => id === 'files.reinspect_images' || id === mcpSourceRegistrationToolId,
        )
      )
        throw new ConfigurationError('tool_definition_version_unavailable');
      const selected = effective.models?.find((model) => model.id === effective.modelId);
      if (!selected || selected.enabled === false)
        throw new ConfigurationError('model_unavailable');
      if (inheritedPreference) assertSessionModelPreference(inheritedPreference, selected);
      if (!isSupportedModelProvider(selected.provider))
        throw new ConfigurationError('model_provider_unsupported');
      if (!selected.baseURL || !selected.model)
        throw new ConfigurationError('invalid_model_configuration');
      const contextTokenModelBindingDigest = modelBindingDigest(selected);
      if (
        !selection ||
        workspaceUnavailable ||
        selection.followUpSessionId ||
        (recovery && !selection.modelOnly)
      )
        await assertSessionModelProtocol(
          processBindings.policyRuntime,
          selection?.followUpSessionId ?? session.id,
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
        inheritedPreference?.reasoningEffort !== undefined &&
        request.reasoningEffort === undefined
      )
        selected.options = {
          ...selected.options,
          reasoningEffort: inheritedPreference.reasoningEffort,
        };
      if (!selection?.modelOnly && !recovery && requiresChatToolsWithoutReasoning(selected)) {
        const effort = parseModelPreset(selected.options).reasoningEffort;
        if (effort !== undefined && effort !== 'none')
          throw new AgentError('model_reasoning_effort_unsupported');
        selected.options = { ...selected.options, reasoningEffort: 'none' };
      }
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
      modelTransport = await resolveModelTransport(
        options.desktopVisuals === true
          ? { networkPolicy: await readDesktopNetworkPolicy(userConfiguration.path) }
          : undefined,
      );
      signal?.throwIfAborted();
      // A Codex binding also uses account endpoints. Preserve its full transport,
      // and retain the old representation for an unchanged legacy manifest.
      const modelRoute =
        selected.provider === 'codex'
          ? modelTransport.snapshot
          : modelTransport.snapshotFor(selected.baseURL);
      const transportSnapshot = isDeepStrictEqual(
        recovery?.modelTransportSnapshot ?? activeSnapshot?.modelTransport,
        modelTransport.snapshot,
      )
        ? modelTransport.snapshot
        : modelRoute;
      if (selection?.modelOnly) {
        if (selection?.titleSource) {
          const manifest = selection.titleSource.configuration as {
            modelId?: string;
            snapshot?: Json;
          };
          const saved = manifest.snapshot as Record<string, Json> | undefined;
          const savedValid =
            !!saved &&
            saved.version === 1 &&
            typeof saved.digest === 'string' &&
            !!saved.configuration &&
            typeof saved.configuration === 'object' &&
            !Array.isArray(saved.configuration) &&
            createConfigurationSnapshot(saved.configuration).digest === saved.digest;
          const transportMatches =
            isDeepStrictEqual(saved?.modelTransport, modelRoute) ||
            isDeepStrictEqual(saved?.modelTransport, modelTransport.snapshot);
          if (
            manifest.modelId !== selected.id ||
            !savedValid ||
            saved!.modelBindingDigest !== modelBindingDigest(selected) ||
            !transportMatches
          )
            throw new AgentError('session_title_configuration_changed');
        }
        const snapshot = {
          ...createConfigurationSnapshot({ ...effective, tools: [], skills: [] }),
          modelTransport: transportSnapshot,
          ...(workspaceUnavailable
            ? {
                workspaceUnavailable: true,
                modelBindingDigest: modelBindingDigest(selected),
                contextTokenModelBindingDigest,
                ...(modelSelection ? { modelSelection } : {}),
              }
            : {}),
        } as unknown as JsonObject;
        const resolved = await resolveModel(selected, modelTransport, session.id);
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
      if (recovery && !recovery.searchRoute)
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
          allowedTool('web.search') &&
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
      // Keep the original tool set on resume. Delegated work and maintenance have no visual surface.
      const visualExtension =
        allowedTool(visualTool) &&
        !session.parentSessionId &&
        // A new child is bound against its parent's Session, even if a
        // custom role omitted toolIds. Only child bindings carry parentTools.
        !selection?.parentTools &&
        !selection?.readOnlyTask &&
        !selection?.modelOnly &&
        !selection?.toolIds &&
        !command.kind.startsWith('context.') &&
        !recovery?.pendingWebApprovalTools &&
        !effective.tools?.some((tool) => tool.id === visualTool && tool.enabled === false) &&
        (!existingRunIdentity || hasFrozenTool(visualTool, visualOwner))
          ? processBindings.visuals
          : undefined;
      const childTask = !!selection?.parentTools || !!session.parentSessionId;
      const currentTool = (id: string) =>
        // Old Run identities remain reconstructible; the live child capability denies control.
        (!!existingRunIdentity ||
          !childTask ||
          (!browserTools.has(id) && id !== 'computer.execute')) &&
        id !== visualTool &&
        !['skills.resource', 'skills.install', 'skills.register.github'].includes(id) &&
        id !== mcpSourceRegistrationToolId;
      const imageSetting = effective.tools?.find((tool) => tool.id === imageGenerationToolId);
      // Resolve credentials only after the original Run's configuration has passed preflight.
      let generateImage: ImageGenerationPort | undefined;
      const imageExtension =
        (selected.provider === 'openai' || selected.provider === 'codex') &&
        allowedTool(imageGenerationToolId) &&
        (options.ordinaryHostTools ||
          imageSetting ||
          settings.explicitlyRequestsTool(imageGenerationToolId)) &&
        imageSetting?.enabled !== false &&
        !command.kind.startsWith('context.') &&
        !selection?.readOnlyTask &&
        !recovery?.pendingWebApprovalTools &&
        (!recovery || hasFrozenTool(imageGenerationToolId, imageGenerationExtensionId)) &&
        (!selection?.toolIds || selection.toolIds.includes(imageGenerationToolId))
          ? createImageGenerationExtension((request) => {
              if (!generateImage) throw new AgentError('image_generation_unavailable');
              return generateImage(request);
            })
          : undefined;
      const managedMcp =
        mcpSources.pluginAuthorization.connections.managesUserSources() &&
        !mcpRegistry.servers.length;
      const toolIds = (effective.tools ?? [])
        .filter(
          (tool) =>
            tool.enabled !== false &&
            (!managedMcp || tool.id !== 'mcp.connect') &&
            tool.id !== 'web.search' &&
            tool.id !== imageGenerationToolId &&
            currentTool(tool.id) &&
            (!recovery?.pendingWebApprovalTools ||
              recovery.pendingWebApprovalTools.includes(tool.id)) &&
            (!workspaceUnavailable || directoryIndependentTool(tool.id)),
        )
        .map((tool) => tool.id);
      // This host-owned reader survives losing the checkout or all live transports.
      // It still requires the original successful registration and scoped artifact.
      const manifest = recovery?.originalManifest ?? activeRun?.configuration;
      const localReader = mcp.tools.get('mcp.result.read');
      if (
        processBindings.policyRuntime &&
        localReader &&
        !selection?.readOnlyTask &&
        !recovery?.pendingWebApprovalTools &&
        allowedTool(localReader.id) &&
        !toolIds.includes(localReader.id) &&
        (!selection?.toolIds || selection.toolIds.includes(localReader.id)) &&
        !effective.tools?.some((t) => t.id === localReader.id && t.enabled === false) &&
        (manifest === undefined || selectedLocalReader(manifest, localReader))
      )
        toolIds.push(localReader.id);
      if (searchBinding.extension) toolIds.push('web.search');
      if (imageExtension) toolIds.push(imageGenerationToolId);
      if (visualExtension) toolIds.push(visualTool);
      if (
        toolIds.includes('skills.load') &&
        !toolIds.includes('skills.search') &&
        !effective.tools?.some((t) => t.id === 'skills.search' && t.enabled === false) &&
        (selection?.toolIds
          ? selection.toolIds.includes('skills.search')
          : !existingRunIdentity || hasFrozenTool('skills.search', 'builtin.skills'))
      )
        toolIds.push('skills.search');
      if (selection?.toolIds) {
        const parentTools = selection.parentTools ?? [];
        assertSelectedToolVersions(selection.toolIds, effective.tools, [parentTools]);
        // A fresh unrestricted child may use a different provider from its parent.
        const selectedToolIds = selection.toolIds.filter(
          (id) =>
            currentTool(id) &&
            (!selection.optionalProviderTools?.includes(id) || toolIds.includes(id)),
        );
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
              : ['mcp.connect', 'mcp.result.read', ...mcpReadToolIds].includes(id)
                ? mcp.extension?.id === 'builtin.mcp' && mcp.extension.version === '1'
                  ? mcp.extension
                  : undefined
                : selection.toolIds?.includes('browser.execute') &&
                    browser.executionAvailable &&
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
          processBindings.policyRuntime &&
          !effective.tools?.some(
            (tool) => planningTools.includes(tool.id) && tool.enabled === false,
          )
            ? await processBindings.policyRuntime.queryExtension({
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
        for (const id of planningTools) {
          if (effective.tools?.some((tool) => tool.id === id && tool.enabled === false))
            throw new AgentError('planning_tool_unavailable');
          if (!toolIds.includes(id)) toolIds.push(id);
        }
      }
      const unifiedBrowser = toolIds.includes('browser.execute');
      const browserRunSnapshot = unifiedBrowser
        ? { ...browser.snapshot, execution: 'isolated-browser-code-1' }
        : browser.snapshot;
      const browserInternalTools = browser.toolIds.filter((id) => id !== 'browser.execute');
      const browserCodeVisible =
        !!options.desktopBrowser && (recovery?.browserCodeVisible ?? browser.executionAvailable);
      const modelHiddenToolIds = [
        ...new Set([
          ...(selection?.inheritedModelHiddenToolIds ?? []).filter((id) => toolIds.includes(id)),
          ...(toolIds.includes('computer.execute') &&
          !processBindings.controls.enabled('computer-use')
            ? ['computer.execute']
            : []),
          ...(unifiedBrowser && !browserCodeVisible ? ['browser.execute'] : []),
          ...browserInternalTools.filter((id) => unifiedBrowser || toolIds.includes(id)),
          ...(toolIds.includes('task.events') ? ['task.events'] : []),
        ]),
      ];
      const agentCompletionWake =
        toolIds.includes('task.spawn') || toolIds.includes('task.follow_up')
          ? 'after_parent_turn'
          : undefined;
      const agentCompletionBatchStatus = agentCompletionWake === 'after_parent_turn';
      if (unifiedBrowser) {
        for (const id of browserInternalTools) {
          if (effective.tools?.some((tool) => tool.id === id && tool.enabled === false))
            throw new AgentError('browser_dependency_disabled');
          if (!toolIds.includes(id)) toolIds.push(id);
        }
      }
      for (const id of [...toolIds]) if (!allowedTool(id)) toolIds.splice(toolIds.indexOf(id), 1);
      task.validateSelection(toolIds);
      const sourceSelection = { ...settings.sourceSelection, toolIds };
      const selectedSources =
        processBindings.policyRuntime && !workspaceUnavailable
          ? selection?.mcpParent
            ? await mcpSources.deriveChildSelection(selection.mcpParent, sourceSelection)
            : mcpSources.select(
                await mcpSources.capture({ command, session, workspace }),
                sourceSelection,
              )
          : mcpSources.unboundSelection({ command, session, workspace }, sourceSelection);
      const discoverMcp =
        !!processBindings.policyRuntime &&
        !workspaceUnavailable &&
        !selection?.readOnlyTask &&
        !selection?.toolIds;
      if (discoverMcp || selectedSources.servers.length) {
        for (const id of managedMcp
          ? [selectedSources.directoryToolId]
          : [selectedSources.directoryToolId, 'mcp.connect'])
          if (
            allowedTool(id) &&
            !toolIds.includes(id) &&
            !effective.tools?.some((t) => t.id === id && t.enabled === false) &&
            (!selection?.toolIds || selection.toolIds.includes(id))
          )
            toolIds.push(id);
      }
      const appIds = selectedSources.servers.length
        ? mcpSources.clientApps(workspace.id)
        : new Map<string, string>();
      const pluginServers = new Set(
        selectedSources.servers.length
          ? plugins
              .mcpSources(workspace.id)
              .map((entry) => managedPluginMcpServerId(entry.pluginId, entry.name))
          : [],
      );
      const readOnlyMcp = selection?.readOnlyTask === true;
      const parentCatalogue =
        readOnlyMcp &&
        selection?.inheritReadMcp &&
        builtinPolicy &&
        savedServiceSnapshot(selection.mcpParent?.parentRun?.configuration)?.modelBindingDigest ===
          contextTokenModelBindingDigest &&
        selection.parentTools?.some(
          (tool) =>
            tool.extensionId === 'builtin.mcp.discovery' &&
            tool.id === 'mcp.tools.search' &&
            tool.version === '1',
        ) &&
        allowedTool('mcp.tools.search') &&
        !effective.tools?.some((t) => t.id === 'mcp.tools.search' && t.enabled === false)
          ? selection.parentTools
          : [];
      const selectedMcp = mcp.select(
        workspaceUnavailable ? [] : settings.programmaticMcp(mcpRegistry.servers),
        toolIds,
        selectedSources.servers.map((server) => ({
          ...server,
          plugin: pluginServers.has(server.id),
        })),
        appIds,
        mcpSources.pluginAuthorization.connections,
        {
          readOnly: readOnlyMcp,
          delegation: selection?.inheritDynamicMcp
            ? selectedSources.snapshot.inheritance
            : undefined,
          recipient: contextTokenModelBindingDigest,
          readBindings: selectedSources.readBindings,
          allowed(extensionId, id, version) {
            return (
              allowedTool(id) &&
              !effective.tools?.some((t) => t.id === id && t.enabled === false) &&
              (!readOnlyMcp
                ? !selection?.toolIds ||
                  selection.toolIds.includes(id) ||
                  selection.inheritDynamicMcp === true
                : parentCatalogue.some(
                    (tool) =>
                      tool.id === id &&
                      tool.version === version &&
                      tool.extensionId === extensionId,
                  ))
            );
          },
        },
      );
      const toolLabels =
        readOnlyMcp || recovery || !appIds.size
          ? []
          : await mcpSources.pluginAuthorization.connections.displayNames(
              command.originStoreId,
              selectedMcp.snapshot.servers.map(({ id }) => id),
              appIds,
              new Map(
                selectedMcp.snapshot.servers.map((server) => [server.id, server.configDigest]),
              ),
            );
      const worktreeHost = createWorktreeHost(() => processBindings.policyRuntime);
      const publish =
        options.desktopBrowser && ['darwin', 'win32'].includes(process.platform)
          ? createDesktopBrowserClient(options.desktopBrowser)
          : undefined;
      const previewId = crypto.randomUUID();
      const fileOwner = Symbol();
      const projectPublication = new ProjectPublicationScope();
      const makeShell = async (workspaceRoot: string, selection: typeof rootSelection) => {
        if (workspaceRoots && selection && runShellOptions && processBindings.policyRuntime) {
          await rememberShellCheckout(
            workspaceRoots,
            runShellOptions.platform,
            processBindings.policyRuntime,
            selection.binding,
            workspaceRoot,
            signal,
          );
          signal?.throwIfAborted();
        }
        return createShellConfiguration({
          temporaryRoots: processBindings.temporaryRoots,
          reviewComputer: defaultAutoReview === 'dangerous_shell',
          automaticShellReview: defaultAutoReview === 'dangerous_shell',
          scriptEngine: sandboxJavaScript(),
          projectPublication,
          ...shellInputs(() => processBindings.policyRuntime, command, options.profile.profilePath),
          computerExecutor: browser.computerExecutor,
          desktopVisual: publish
            ? (event, signal) =>
                publish(
                  { ...event, op: 'computerVisual', storeId: command.originStoreId, previewId },
                  signal,
                )
            : undefined,
          desktopPreview: publish
            ? async (event) => {
                await publish(
                  { op: 'computerPreview', storeId: command.originStoreId, previewId, ...event },
                  AbortSignal.timeout(1800),
                );
              }
            : undefined,
          desktopEnabled: () => processBindings.controls.enabled('computer-use'),
          desktopAccess: options.computerAccess,
          workspaceRoot,
          bundledScript: processBindings.options.systemSkills?.installerScript,
          reviewProjectRoot: workspaceContext?.projectRoot,
          async hasShellCreation(scope) {
            if (scope.shellInspection.rootWorkCommandId !== command.rootWorkCommandId) return false;
            return (await processBindings.policyRuntime?.hasWorktreeCreation(scope)) ?? false;
          },
          readGitWrites: (cwd) => linkedGitWrites(workspaceContext?.projectRoot, cwd),
          toolIds,
          options:
            runShellOptions && !workspaceUnavailable
              ? {
                  ...runShellOptions,
                  env: normalEnvironment(
                    scopeHostEnvironment
                      ? workspaceShellEnvironment(
                          runShellOptions.platform,
                          runShellOptions.env,
                          workspaceRoot,
                          workspaceRoots,
                          workspaceContext?.projectRoot,
                          options.macosTools,
                          runShellOptions.bundledToolDirectory,
                        )
                      : runShellOptions.env,
                  ),
                  scratch: undefined,
                  outputCollection: undefined,
                  host: {
                    controlBase: options.profile.coordinationPath,
                    ...runShellOptions.host,
                    temporaryRoot: prepareOutputStaging(
                      join(options.profile.coordinationPath, 'shell-staging'),
                    ),
                  },
                }
              : undefined,
          signal,
          worktreeHost,
        });
      };
      const shell = await makeShell(root, rootSelection);
      const shellSnapshot = shell.snapshot as unknown as Json;
      // Returning to the same directory can have a different set of inherited
      // tools. Authorization and dispatch must share that exact checkout revision.
      const shellsByRevision = new Map<string, Promise<typeof shell>>();
      if (rootSelection) shellsByRevision.set(rootSelection.revision, Promise.resolve(shell));
      const shellForRoot = (scoped: NonNullable<typeof rootSelection>) => {
        let candidate = shellsByRevision.get(scoped.revision);
        if (!candidate) {
          candidate =
            scoped.binding.epoch === '0' && childUsesSameCheckout(rootSelection, scoped)
              ? Promise.resolve(shell)
              : makeShell(scoped.root, scoped);
          shellsByRevision.set(scoped.revision, candidate);
        }
        return candidate;
      };
      const shellForRequest = async (
        request: import('@kite-ai/agent/extensions').AuthorizationRequest,
      ) => {
        if (!processBindings.policyRuntime || withoutWorkspace()) return shell;
        // A parent policy still constrains a child, but must describe that child's
        // exact, Store-bound filesystem root rather than the parent's old cwd.
        const scoped = await resolveDecisionRoot(processBindings.policyRuntime, {
          sessionId: request.sessionId,
          executionId: request.executionId,
        });
        return shellForRoot(scoped);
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
        imageExtension?.tools ?? [],
        visualExtension?.tools ?? [],
        browserTools.values(),
        mcp.tools.values(),
      ]);
      const managedSkills =
        workspaceUnavailable || skillSelection?.length === 0
          ? []
          : (recoveredManagedSkills ??
            (inheritedSkills
              ? inheritEnabledPluginSkills(
                  plugins.skills(workspace.id, 'catalogue'),
                  inheritedSkills.sealedPlugins ?? [],
                )
              : plugins.skills(workspace.id, 'catalogue')));
      const managedIds = new Set(managedSkills.map((skill) => skill.id));
      // A child cannot gain a new package or version from the current catalogue.
      // Only restoring the original Run reuses its historical selection.
      const inheritedSkillIds = restoringOriginal
        ? inheritedSkills?.resolvedIds
        : inheritedSkills?.resolvedIds.filter(
            (id) => !isManagedPluginSkillId(id) || managedIds.has(id),
          );
      const installedUserSkills =
        workspaceUnavailable || skillSelection?.length === 0
          ? []
          : [
              ...(await discoverInstalledUserSkills(
                dirname(userConfiguration.path),
                processBindings.agentsRoot,
                inheritedSkills ? (inheritedSkills.installed ?? new Map()) : undefined,
              )),
              ...managedSkills,
            ];
      signal?.throwIfAborted();
      const instructionRuntime = processBindings.policyRuntime;
      const localSkills =
        withoutWorkspace() || skillSelection?.length === 0
          ? effective.skills
          : projectSkills(root, userConfiguration.path, effective.skills);
      const configured = new Map(localSkills?.map((skill) => [skill.id, skill]));
      const configuredIds = new Set(effective.skills?.map(({ id }) => id));
      const discoveredProjectSkills = new Set(
        localSkills?.filter(({ id }) => !configuredIds.has(id)).map(({ id }) => id),
      );
      const modelSkills = options.desktopVisuals
        ? projectCatalogueSkills(localSkills, root, settings.workspace, current)
        : localSkills;
      const skillAvailable = (id: string, latestUser: JsonObject) => {
        if (!allowedSkill(id)) return false;
        if (managedIds.has(id))
          return plugins.skills(workspace.id).some((skill) => skill.id === id);
        const original = configured.get(id);
        if (!original) return true;
        const latest = resolveConfiguration({
          defaults: runDefaults,
          user: latestUser,
          workspace: withoutProjectModels(readProject(root, userConfiguration.path)),
          explicit: current,
        });
        return (
          projectSkills(root, userConfiguration.path, latest.skills).some(
            (skill) => skill.id === id && skill.enabled !== false && skill.path === original.path,
          ) === true
        );
      };
      const remoteSkills =
        instructionRuntime &&
        !workspaceUnavailable &&
        !selection?.readOnlyTask &&
        !inheritedSkills &&
        skillSelection === undefined &&
        mcpResourceModelToolIds.every(
          (id) =>
            !effective.tools?.some((tool) => tool.id === id && tool.enabled === false) &&
            (!selection?.toolIds || selection.toolIds.includes(id)),
        )
          ? selectedMcp.skills
          : undefined;
      const makeAssembly = (
        workspaceRoot: string,
        scopedShell: typeof shell,
        binding?: NonNullable<typeof rootSelection>['binding'],
      ) =>
        createWorkspaceAssembly({
          systemSkills: processBindings.options.systemSkills,
          skillRefusal: (id) =>
            processBindings.controls.refusal(id, (latestUser) => skillAvailable(id, latestUser)),
          workspaceRoot,
          workspaceUnavailable: withoutWorkspace(),
          globalInstructionDirectory: dirname(userConfiguration.path),
          instructionEpoch: binding?.epoch,
          alternateInstructionRoot: !!binding && binding.effectiveRootUri !== workspace.rootUri,
          instructionRootIdentity:
            binding?.identity && binding.effectiveRootUri !== workspace.rootUri
              ? JSON.stringify([binding.identity.dev, binding.identity.ino])
              : undefined,
          ...(instructionRuntime
            ? {
                sessionProjectInstructions: async (request, capture, snapshotKey, instructionRun) =>
                  instructionRuntime.sessionProjectInstructions(
                    {
                      snapshotKey,
                      instructionRun,
                      expectedStoreId: (await instructionRuntime.getMetadata()).storeId,
                      sessionId: request.sessionId,
                      workspaceId: request.workspaceId,
                    },
                    capture,
                  ),
              }
            : {}),
          workingEnvironment: scopedShell.workingEnvironment,
          projectRoot: fileURLToPath(workspace.rootUri),
          readPermissionMode: () =>
            permissionConfiguration.readEnvironmentMode({
              expectedStoreId: command.originStoreId,
              subjectId: command.subjectId,
              sessionId: session.id,
            }),
          profile: options.profile,
          profileSkillsAllowed: () =>
            permissionConfiguration.profileSkillsAllowed({
              expectedStoreId: command.originStoreId,
              subjectId: command.subjectId,
              workspaceId: workspace.id,
            }),
          externallyRegisteredFileTools: files.tools,
          externallyRegisteredExtensions: [
            askUser,
            browser.extension,
            ...(searchBinding.extension ? [searchBinding.extension] : []),
            ...(imageExtension ? [imageExtension] : []),
            ...(visualExtension ? [visualExtension] : []),
          ],
          toolIds,
          toolConfigurations: effective.tools,
          skillAllowed: allowedSkill,
          skills: modelSkills,
          diagnosticSkills: localSkills,
          discoveredProjectSkills,
          // Only a new, unrestricted root Run can discover additions through
          // explicit reads. The sealed Run and inherited bindings stay fixed.
          projectSkillAdditions:
            options.desktopVisuals &&
            !selection &&
            !recovery &&
            !session.parentSessionId &&
            skillSelection === undefined
              ? () => {
                  if (withoutWorkspace()) return [];
                  const latest = resolveSettings({
                    defaults: runDefaults,
                    user: userConfiguration.read(),
                    project: readProject(workspaceRoot, userConfiguration.path),
                    explicit: current,
                  });
                  // Neither a previously bound location nor a new configuration
                  // alias can become an implicit installation during this Run.
                  const reserved = [...(localSkills ?? []), ...(latest.effective.skills ?? [])];
                  return projectSkills(workspaceRoot, userConfiguration.path, reserved)
                    .slice(reserved.length)
                    .filter(({ id }) => allowedSkill(id) && latest.allowedSkill(id));
                }
              : undefined,
          installedUserSkills,
          remoteSkills,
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
          ],
          allowedCapabilities: [
            ...(options.allowedToolCapabilities ?? []),
            ...(unifiedBrowser && browser.executionAvailable ? ['browser.execute'] : []),
          ],
        });
      const assembly = await makeAssembly(root, shell, rootSelection?.binding);
      const epochAssemblies = new Set([assembly]);
      const ownedRuns = new Set<string>();
      let webBinding: ReturnType<typeof web.bind> | undefined;
      let runWeb = web;
      let disposal: Promise<void> | undefined;
      const dispose = () =>
        (disposal ??= Promise.allSettled([
          Promise.resolve().then(async () => {
            selectedMcp.dispose();
            projectPublication.closePublication();
            for (const runId of ownedRuns)
              if (runFileBindings.get(runId)?.owner === fileOwner) runFileBindings.delete(runId);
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
        if (imageExtension) assembly.extensions.push(imageExtension);
        if (visualExtension) assembly.extensions.push(visualExtension);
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
              planningSnapshotDigest(processBindings.automaticWeb.snapshot as unknown as Json)
            )
              processBindings.automaticWeb = candidate;
            runWeb = processBindings.automaticWeb;
          } else if (user.webFetch !== undefined)
            throw new ConfigurationError('web_configuration_host_owned');
          webBinding = runWeb.bind();
          assembly.extensions.push(webBinding.extension);
        }
        // The original selection and parent fence narrow the catalogue before credential reads.
        const modelIds = new Set([
          selected.id,
          ...processBindings.childRoles.map((role) => role.modelId),
          ...(recovery?.modelIds ?? []),
        ]);
        const snapshot = createConfigurationSnapshot({
          ...effective,
          models: effective.models!.filter((model) => modelIds.has(model.id)),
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
              planningSnapshotDigest(searchBinding.route) ===
                planningSnapshotDigest(recovery.searchRoute),
            shell:
              !!pendingWeb ||
              !options.shellForSession ||
              recovery.shellSnapshot === undefined ||
              planningSnapshotDigest(shellSnapshot) ===
                planningSnapshotDigest(recovery.shellSnapshot),
            transport:
              planningSnapshotDigest(transportSnapshot) ===
              planningSnapshotDigest(recovery.modelTransportSnapshot),
            web:
              (pendingWeb && !pendingWeb.includes('web_fetch')) ||
              planningSnapshotDigest(
                (assembly.toolIds.includes('web_fetch')
                  ? runWeb.snapshot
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
            mcp:
              !!pendingWeb ||
              matchesSourceSelection(selectedSources.snapshot, recovery.mcpSourceSnapshot),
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
        const resolved = await resolveModel(selected, modelTransport, session.id);
        const { model } = resolved;
        generateImage = resolved.generateImage;
        const authorizationCheckPreset = recovery?.authorizationCheckPreset ?? {
          kind: 'disabled',
        };
        const review = reviewBindings(
          { model, modelId: selected.id, binding: modelBindingDigest(selected) },
          searchBinding.route,
          imageExtension ? selected.provider : undefined,
        );
        const runPermissions = permissionConfiguration.forRun({
          ...review,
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
          mcpConnectionReviewHandoff,
          mcpHumanConnectionReviewHandoff,
          mcpSessionConnection,
          mcpHttpHandoff,
          shellReviewEquivalence,
          ...(defaultAutoReview ? { defaultAutoReview } : {}),
          childTask,
          trustedExtensions: runExtensions,
          readOnlyTask: selection?.readOnlyTask === true,
          workspaceUnavailable: withoutWorkspace,
        });
        const sourcesFor = (
          assembly: Awaited<ReturnType<typeof makeAssembly>>,
          readOnlyTaskSource: ContextSource | undefined,
          mcpResourceSource?: ContextSource | null,
          reference?: ContextSource,
          finalFile?: NonNullable<RunConfiguration['sources']>['finalFile'],
        ): NonNullable<RunConfiguration['sources']> => ({
          freezeSessionSystem: true,
          finalFile,
          discoverInstructions: assembly.sources.discoverInstructions,
          verifyWorktreeActivity: assembly.sources.verifyWorktreeActivity,
          modelEnvironment: assembly.sources.modelEnvironment,
          async capture(
            request: Parameters<NonNullable<RunConfiguration['sources']>['capture']>[0],
            sourceSelection,
          ) {
            return [
              ...(await assembly.sources.capture(request, sourceSelection)),
              ...(await selectedSources.sources.capture(request)),
              ...(reference ? [reference] : []),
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
            // This MCP source verifies only the Session/Run/Workspace lineage.
            // Core binds each request to the same Run. Never share across scopes.
            const first = requests[0];
            if (
              first &&
              first.runId &&
              requests.every(
                (request) =>
                  request.sessionId === first.sessionId &&
                  request.runId === first.runId &&
                  request.workspaceId === first.workspaceId,
              )
            )
              append(await selectedSources.sources.capture(first));
            else
              for (const request of requests)
                append(await selectedSources.sources.capture(request));
            if (reference) append([reference]);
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
              // The child ID is allocated after this Run's initial Shell capture.
              // Epochs are local to a session. Keep the child assembly and policy distinct
              // even when it starts on the same checkout as its parent.
              const nextShell = await shellForRoot(bound);
              const nextAssembly = await makeAssembly(bound.root, nextShell, bound.binding);
              epochAssemblies.add(nextAssembly);
              nextAssembly.extensions.push(...nextShell.extensions);
              if (searchBinding.extension) nextAssembly.extensions.push(searchBinding.extension);
              if (imageExtension) nextAssembly.extensions.push(imageExtension);
              if (visualExtension) nextAssembly.extensions.push(visualExtension);
              if (webBinding) nextAssembly.extensions.push(webBinding.extension);
              const extensions = [...builtinExtensions, ...nextAssembly.extensions];
              const permissions = permissionConfiguration.forRun({
                ...review,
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
                mcpConnectionReviewHandoff,
                mcpHumanConnectionReviewHandoff,
                mcpSessionConnection,
                mcpHttpHandoff,
                shellReviewEquivalence,
                ...(defaultAutoReview ? { defaultAutoReview } : {}),
                childTask,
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
          processBindings.policyRuntime &&
          rootSelection &&
          recovery.projectSkillBindings !== undefined &&
          planningSnapshotDigest(recovery.projectSkillBindings) ===
            planningSnapshotDigest(assembly.projectSkillBindings as unknown as Json) &&
          planningSnapshotDigest(recovery.executionRoot ?? null) ===
            planningSnapshotDigest(rootSelection.binding as unknown as Json)
        ) {
          const currentRoot = await resolveSessionExecutionRoot(processBindings.policyRuntime, {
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
              // Skill versions hash the document. The sealed source hashes the rendered
              // content, including its directory and any mapped resource paths.
              const skillReads = assembly.projectSkillBindings.flatMap(({ id }) => {
                const entry = assembly.snapshotFacts.skills.find((skill) => skill.id === id);
                return entry && sealedSkills.get(skillKnowledgeSourceId(id))?.kind === 'skill'
                  ? [{ skillId: id, version: entry.version }]
                  : [];
              });
              const currentSources = await assembly.sources.capture(
                {
                  sessionId: session.id,
                  workspaceId: workspace.id,
                  definitionId: 'runtime.workspace_context',
                  input: null,
                },
                { skillReads, skillResourceIds: new Set() },
              );
              const sameCatalogue = isDeepStrictEqual(catalogues(currentSources), sealedCatalogues);
              matchesSealedSkill = (id) => {
                const loaded = sealedSkills.get(skillKnowledgeSourceId(id));
                if (loaded?.kind !== 'skill') return sameCatalogue;
                const current = currentSources.find(({ id }) => id === loaded.id);
                if (!isDeepStrictEqual(current, loaded))
                  throw new AgentError('run_configuration_mismatch');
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
          conditions: planning.conditions,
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
            const stepContext =
              processBindings.policyRuntime && !workspaceUnavailable
                ? await workspaceExecutionContext(
                    processBindings.policyRuntime,
                    workspace.rootUri,
                    {
                      sessionId: input.session.id,
                      ...(savedRoot && typeof savedRoot.epoch === 'string'
                        ? { epoch: savedRoot.epoch, requireCurrent: false }
                        : {}),
                    },
                  )
                : undefined;
            const bound = stepContext?.active;
            currentState = stepContext?.state;
            if (stepContext && currentState !== 'available')
              return {
                extensions: assembly.extensions,
                toolIds: assembly.toolIds.filter(
                  (id) =>
                    directoryIndependentTool(id) ||
                    (currentState === 'checkout_unavailable' && id === 'git.worktree'),
                ),
                snapshot: { workspaceUnavailable: true },
                sources: {
                  freezeSessionSystem: true,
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
            ownedRuns.add(input.run.id);
            runFileBindings.set(input.run.id, {
              sessionId: input.session.id,
              owner: fileOwner,
              directory: bundle.assembly.skillDirectory,
            });
            const step = await selectedMcp.readStepCapabilities({
              ...input,
              ...(saved ? { originalSnapshot: saved.catalogue } : {}),
            });
            if (instructionRuntime)
              remoteSkills?.bind(
                {
                  runtime: instructionRuntime,
                  sessionId: input.session.id,
                  storeId: input.command.originStoreId,
                  runId: input.run.id,
                  subjectId: input.command.subjectId,
                },
                selectedMcp.skillSources,
              );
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
                ...(discoverMcp || mcpResourceSource || selectedMcp.snapshot.servers.length
                  ? (options.ordinaryHostTools ? mcpReadToolIds : mcpResourceModelToolIds).filter(
                      (id) =>
                        allowedTool(id) &&
                        !bundle.assembly.toolIds.includes(id) &&
                        !effective.tools?.some((t) => t.id === id && t.enabled === false) &&
                        (!selection?.toolIds || selection.toolIds.includes(id)),
                    )
                  : []),
                ...(step.toolIds ?? []),
              ],
              snapshot: {
                catalogue: step.snapshot,
                ...(workspaceUnavailable ? { workspaceUnavailable: true } : {}),
                shell: bundle.shell.snapshot as unknown as Json,
                ...(bound ? { executionRoot: bound.binding as unknown as Json } : {}),
              },
              ...(bound ? { executionRoot: bound.binding } : {}),
              sources: sourcesFor(
                bundle.assembly,
                bundle.role,
                mcpResourceSource,
                pluginReferenceSource(
                  input.command.request,
                  input.run.id,
                  input.session.workspaceId,
                  step.snapshot,
                  () => plugins.mcpSources(workspace.id),
                ),
                !bundle.role &&
                  bound &&
                  input.session.parentSessionId === null &&
                  bundle.assembly.toolIds.includes('files.read')
                  ? async (href, signal, seen, aliasesOnly, changedDuring, maxBytes) => {
                      const owner = {
                        expectedStoreId: input.command.originStoreId,
                        subjectId: input.command.subjectId,
                        sessionId: input.session.id,
                        workspaceId: input.session.workspaceId,
                      };
                      const permission = await permissionConfiguration.deliveryWorkspace(owner);
                      if (!permission) return;
                      const result = await files.readFinalFile(
                        bound,
                        href,
                        signal,
                        permission.mode === 'full',
                        seen,
                        aliasesOnly,
                        changedDuring,
                        maxBytes,
                      );
                      if (
                        !result ||
                        !isDeepStrictEqual(
                          permission,
                          await permissionConfiguration.deliveryWorkspace(owner),
                        )
                      )
                        return;
                      return {
                        ...result,
                        guard: {
                          epoch: bound.binding.epoch,
                          workspaceId: owner.workspaceId,
                          revision: permission.revision,
                          defaultRevision: permission.defaultRevision,
                          trust: permission.trust,
                        },
                      };
                    }
                  : undefined,
              ),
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
            mcpConnectionReviewHandoff: true,
            ...(mcpSessionConnection ? { mcpSessionConnection: true } : {}),
            ...(mcpHttpHandoff ? { mcpHttpHandoff: true } : {}),
            ...(mcpHumanConnectionReviewHandoff ? { mcpHumanConnectionReviewHandoff: 1 } : {}),
            shellReviewEquivalence: 1,
            shellReviewWorktree: 1,
            ...(defaultAutoReview === 'dangerous_shell' ? { toolReview: toolReviewContract } : {}),
            contextTokenModelBindingDigest:
              recovery?.contextTokenModelBindingDigest ?? contextTokenModelBindingDigest,
            ...(modelSelection ? { modelSelection } : {}),
            webSearch: searchBinding.route,
            authorizationCheckPreset,
            defaultAutoReview: defaultAutoReview ?? null,
            ...(readOnlyTaskSource ? { readOnlyTaskSource } : {}),
            modelTransport: transportSnapshot,
            skillSelection: {
              requested: selection
                ? (selection.skillSelection?.requested ?? null)
                : (skillSelection ?? null),
              resolvedIds: assembly.snapshotFacts.skills.map((entry) => entry.id),
            },
            actualCapabilities,
            projectSkillBindings: assembly.projectSkillBindings,
            ...(modelHiddenToolIds.length ? { modelHiddenToolIds } : {}),
            ...(agentCompletionWake ? { agentCompletionWake } : {}),
            ...(agentCompletionBatchStatus ? { agentCompletionBatchStatus: true } : {}),
            mcp: {
              ...selectedMcp.snapshot,
              sources: recovery?.mcpSourceSnapshot ?? selectedSources.snapshot,
              ...(toolLabels.length ? { toolLabels } : {}),
            },
            shell: shellSnapshot,
            web: assembly.toolIds.includes('web_fetch') ? runWeb.snapshot : null,
            browser: assembly.toolIds.some((id) => browserTools.has(id))
              ? browserRunSnapshot
              : null,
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
        error instanceof ConfigurationError ||
          error instanceof WebFetchError ||
          (error instanceof McpAdapterError &&
            [
              'mcp_source_scope_invalid',
              'mcp_source_capture_unavailable',
              'mcp_source_stale',
            ].includes(error.code))
          ? error.code
          : 'configuration_unavailable',
      );
    }
  };
  const resolveRunConfiguration: NonNullable<RuntimeOptions['resolveRunConfiguration']> = (input) =>
    resolveConfigurationBinding(input);
  return { resolveConfigurationBinding, resolveRunConfiguration };
}
