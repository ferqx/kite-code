import { createHash } from 'node:crypto';
import {
  AgentError,
  ConfigurationPreparationCleanupError,
  prepareOutputDirectory,
  type RuntimeOptions,
} from '@kite-ai/agent';
import { type ModelConfiguration, resolveConfiguration } from '@kite-ai/agent/config';
import { KnowledgeReadCleanupError } from '@kite-ai/agent/sources';
import { reasoningEfforts } from '@kite-ai/ai';
import type { ReasoningEffort } from '@kite-ai/ai/sdk';
import type { ProcessHostConfiguration } from '../bootstrap';
import { createChildConfiguration, readSkillSelection } from '../child-configuration';
import { createGoogleWorkspace } from '../google-workspace';
import { createDefaultHostStatusSource } from '../host-status';
import { editInline } from '../inline-ai';
import { resolveModelTransport } from '../model-transport';
import { readDesktopNetworkPolicy } from '../network-policy';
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
  savedToolReview,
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
    credentialStores,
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
        // An idle follow-up is a new assignment, not a replay of the previous
        // Run. The Runtime has already verified its stable child identity.
        const restoring =
          !!input.originalConfiguration && input.originalConfigurationPurpose !== 'follow_up';
        const serviceSnapshot = restoring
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
            signal: input.signal,
            followUpSessionId: input.followUpSessionId,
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
            toolReview: input.parentRun
              ? savedToolReview(savedServiceSnapshot(input.parentRun.configuration)?.toolReview)
              : undefined,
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
              restoring || input.parentRun
                ? readSkillSelection(
                    restoring
                      ? input.originalConfiguration!.snapshot
                      : input.parentRun!.configuration,
                  )
                : undefined,
          },
          restoring
            ? {
                ...readServiceRecoverySnapshot(serviceSnapshot).recovery,
                signal: input.signal,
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
      agentsRoot: processBindings.agentsRoot,
      defaults: configurationDefaults,
      userConfiguration,
      profile: options.profile,
      explicit: () => explicitConfiguration(explicit),
      managedPluginSkills: (workspaceId) => plugins.skills(workspaceId),
      allowedCapabilities: [
        ...(options.allowedToolCapabilities ?? []),
        ...(options.desktopBrowser && processBindings.browser.executionAvailable
          ? ['browser.execute']
          : []),
      ],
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
          credentialVault: credentialStores.mcp,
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
            credentialVault: credentialStores.mcp,
            ...(options.observerSubjectId ? { subjectId: options.observerSubjectId } : {}),
            userConfigurationPath: userConfiguration.path,
            ...processBindings.mcpNetworkOptions,
          })
        : undefined,
    configurationManagement,
    webSearchTest: () => searchTest,
    async inlineEditor(input, preference, signal, subjectId, onCache) {
      const effective = resolveConfiguration({
        defaults: configurationDefaults,
        user: userConfiguration.read().value,
        explicit: explicitConfiguration(explicit),
      });
      const selected = effective.models?.find((m) => m.enabled !== false && m.id === preference);
      if (!selected) throw Error('inline_model_unavailable');
      const scope = {
        sessionId: input.sessionId,
        expectedStoreId: input.expectedStoreId,
        subjectId,
      };
      const permission = await permissionConfiguration
        .forModelOnly(selected.id, false, scope)
        .authorize({
          kind: 'model',
          definitionId: selected.id,
          definitionVersion: '1',
          sessionId: input.sessionId,
          runId: null,
          executionId: crypto.randomUUID(),
          signal,
          input: { kind: 'inline-edit' },
        });
      if (!permission.allowed || permission.check) throw Error('inline_permission_denied');
      // Isolate the view from its parent chat and other views, including across model switches.
      const thread = createHash('sha256')
        .update(
          JSON.stringify([
            'inline',
            subjectId,
            input.expectedStoreId,
            input.sessionId,
            selected.id,
            input.threadId ?? crypto.randomUUID(),
          ]),
        )
        .digest('hex');
      const transport = await resolveModelTransport({
        networkPolicy: await readDesktopNetworkPolicy(userConfiguration.path),
      });
      try {
        const { model } = await processBindings.resolveModel(
          selected,
          transport,
          thread,
          effective.models,
        );
        return await editInline(model, selected.id, input, signal, thread, onCache);
      } finally {
        await transport.close();
      }
    },
    permissionManagement: permissionConfiguration.permissionManagement,
    permissions: permissionConfiguration.permissions,
    toolBehaviors: files.toolBehaviors,
  };
}
