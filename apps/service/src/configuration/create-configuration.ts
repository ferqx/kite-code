import {
  AgentError,
  ConfigurationPreparationCleanupError,
  prepareOutputDirectory,
  type RuntimeOptions,
} from '@kite-ai/agent';
import type { ModelConfiguration } from '@kite-ai/agent/config';
import { KnowledgeReadCleanupError } from '@kite-ai/agent/sources';
import { reasoningEfforts } from '@kite-ai/ai';
import type { ReasoningEffort } from '@kite-ai/ai/sdk';
import type { ProcessHostConfiguration } from '../bootstrap';
import { createChildConfiguration, readSkillSelection } from '../child-configuration';
import { createGoogleWorkspace } from '../google-workspace';
import { createDefaultHostStatusSource } from '../host-status';
import { parentAutoReviewContract } from '../permission-configuration';
import { executionRootUnavailable } from '../session-execution-root';
import { createDefaultSkillCatalogueSource } from '../skill-catalogue';
import { createUserMcpManagement } from '../user-mcp-management';
import { inheritedSearchRoute, savedServiceSnapshot } from '../web-search-route';
import type { createBindings } from './create-bindings';
import type { createRunBinding } from './create-run-binding';
import {
  explicitConfiguration,
  type ResolveInput,
  readServiceRecoverySnapshot,
  savedBatchFetch,
} from './shared';

export function createConfiguration(
  processBindings: ReturnType<typeof createBindings>,
  runBindings: ReturnType<typeof createRunBinding>,
): ProcessHostConfiguration {
  const {
    childRoles,
    userConfiguration,
    titles,
    mcpSources,
    configurationDefaults,
    options,
    explicit,
    plugins,
    shellOptions,
    externalPermissionAuthority,
    builtinExtensions,
    searchTest,
    mcp,
    mcpManagement,
    vault,
    configurationManagement,
    permissionConfiguration,
    files,
  } = processBindings;
  const { resolveConfigurationBinding, resolveRunConfiguration } = runBindings;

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
          ? await processBindings.policyRuntime?.getCommand(outerSnapshot.inputCommandId)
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
      processBindings.policyRuntime &&
      (await executionRootUnavailable(
        processBindings.policyRuntime,
        input.session.id,
        input.workspace.rootUri,
      ))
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
            optionalProviderTools: selection.optionalProviderTools,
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
        if (!processBindings.policyRuntime) throw new AgentError('execution_scope_unavailable');
        return prepareOutputDirectory(processBindings.policyRuntime, context, identity);
      },
    },
    sessionInputMetadata: { preserve: (command) => titles.preserveInputFallback(command) },
    childConfigurations: child.childConfigurations ?? [],
    resolveChildRunConfiguration: child.resolveChildRunConfiguration,
    readyPluginMcp: mcpSources.readyPluginMcp,
    skillCatalogue: createDefaultSkillCatalogueSource({
      installerResource: processBindings.installerResource,
      defaults: configurationDefaults,
      userConfiguration,
      profile: options.profile,
      explicit: () => explicitConfiguration(explicit),
      managedPluginSkills: (workspaceId) => plugins.skills(workspaceId),
      allowedCapabilities: options.allowedToolCapabilities,
      computerAccess: options.computerAccess,
    }),
    diagnosticSource: createDefaultHostStatusSource({
      shell: shellOptions,
      externalPermissionAuthority,
    }),
    supportsSelectedSkills: true,
    supportsExtensionInputs: true,
    queryExtensions: processBindings.visuals ? [processBindings.visuals] : [],
    extensions: [
      ...builtinExtensions,
      titles.extension,
      searchTest.extension,
      ...(mcp.extension ? [mcp.extension] : []),
      mcpManagement.extension,
      mcpSources.extension,
    ],
    bindWorkspaceSerialLocks(locks) {
      if (processBindings.oauthSerialLocks && processBindings.oauthSerialLocks !== locks)
        throw new AgentError('resource_host_already_bound');
      processBindings.oauthSerialLocks = locks;
    },
    ...(options.authorizationCheck ? { authorizationCheck: options.authorizationCheck } : {}),
    resolveRunConfiguration,
    resolveRecoveryRunConfiguration,
    registryMcpCredential: mcpSources.manageRegistryMcpCredential,
    registryPackageConfiguration: mcpSources.manageRegistryPackageConfiguration,
    registryPython: options.registryRuntime ? mcpSources.manageRegistryPython : undefined,
    reserveManagedMcpPublication: mcp.reserveManagedPublication,
    pluginCatalogue:
      mcp.pluginCatalogue &&
      ((input, signal) =>
        processBindings.plugins.pluginAccountBinding(input.pluginId, input.serverId)
          ? mcpSources.pluginAuthorization.connections.catalogue(input, signal)
          : mcp.pluginCatalogue!(input, signal)),
    pluginAuthorization: mcpSources.pluginAuthorization,
    googleWorkspace: (runtime, userMcp) =>
      createGoogleWorkspace(
        {
          profile: options.profile,
          runtime: () => runtime,
          credentialVault: vault,
          subjectId: options.observerSubjectId,
          userConfigurationPath: userConfiguration.path,
        },
        userMcp,
      ),
    userMcpManagement: (runtime) =>
      runtime
        ? createUserMcpManagement({
            profile: options.profile,
            runtime: () => runtime,
            credentialVault: vault,
            ...(options.observerSubjectId ? { subjectId: options.observerSubjectId } : {}),
            userConfigurationPath: userConfiguration.path,
            ...processBindings.mcpNetworkOptions,
          })
        : undefined,
    configurationManagement,
    webSearchTest: () => searchTest,
    permissionManagement: permissionConfiguration.permissionManagement,
    permissions: permissionConfiguration.permissions,
    toolBehaviors: files.toolBehaviors,
  };
}
