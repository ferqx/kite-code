import {
  AgentError,
  ConfigurationPreparationCleanupError,
  type RunConfiguration,
  type RuntimeOptions,
} from '@kite-ai/agent';
import type { Json } from '@kite-ai/agent/extensions';
import { imageGenerationExtensionId, imageGenerationToolId } from '@kite-ai/agent/files';
import {
  isParentInteractionTaskTool,
  isReadOnlyTaskTool,
  isRootOnlyTaskTool,
} from '@kite-ai/agent/task';
import { webSearchExtensionId, webSearchToolId } from '@kite-ai/agent/tools/web-search';
import { visualOwner, visualTool } from '@kite-ai/client/visualize';
import {
  readInstalledUserSkillBindings,
  readSealedPluginSkills,
  type SealedPluginSkill,
} from './installed-user-skills';
import { mcpSourceRegistrationToolId, mcpSourcesExtensionId } from './mcp-source-configuration';

export interface SkillSelection {
  readonly requested: readonly string[] | null;
  readonly resolvedIds: readonly string[];
  readonly installed?: ReadonlyMap<string, string>;
  readonly sealedPlugins?: readonly SealedPluginSkill[];
}
function skillMarker(value: Json | undefined): SkillSelection {
  const strings = (items: Json | undefined) =>
    Array.isArray(items) &&
    items.every((item) => typeof item === 'string' && item.length > 0 && item.length <= 128);
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'requested,resolvedIds' ||
    (value.requested !== null &&
      (!strings(value.requested) || (value.requested as Json[]).length > 256)) ||
    !strings(value.resolvedIds) ||
    new Set(value.resolvedIds as string[]).size !== (value.resolvedIds as string[]).length
  )
    throw new AgentError('child_skill_selection_unavailable');
  return Object.freeze({
    requested: value.requested === null ? null : Object.freeze([...(value.requested as string[])]),
    resolvedIds: Object.freeze([...(value.resolvedIds as string[])]),
  });
}
/** Only the Runtime-supplied original parent Run supplies this host marker. */
export function readSkillSelection(configuration: Json | undefined): SkillSelection {
  const snapshot =
    configuration && typeof configuration === 'object' && !Array.isArray(configuration)
      ? configuration.snapshot
      : undefined;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
    throw new AgentError('child_skill_selection_unavailable');
  const marker = skillMarker(snapshot.skillSelection);
  const saved = snapshot.configuration;
  const originalSkills =
    typeof snapshot.roleId === 'string' &&
    saved &&
    typeof saved === 'object' &&
    !Array.isArray(saved)
      ? saved.configuration
      : saved;
  const installed = readInstalledUserSkillBindings(originalSkills);
  const sealedPlugins = readSealedPluginSkills(originalSkills);
  if ([...installed.keys()].some((id) => !marker.resolvedIds.includes(id)))
    throw new AgentError('child_skill_selection_unavailable');
  return installed.size
    ? Object.freeze({ ...marker, installed, ...(sealedPlugins.length ? { sealedPlugins } : {}) })
    : marker;
}

/** Trusted host declarations only. Files cannot register roles or grant capabilities. */
export interface ChildRole {
  readonly id: string;
  readonly version: string;
  readonly modelId?: string;
  readonly toolIds?: readonly string[];
  readonly toolPolicy?: 'parent' | 'read_only';
  readonly description?: string;
}
type ChildInput = Parameters<NonNullable<RuntimeOptions['resolveChildRunConfiguration']>>[0];

function isRootOnlyTool(tool: ChildInput['parentTools'][number]): boolean {
  return (
    isRootOnlyTaskTool(tool) ||
    isParentInteractionTaskTool(tool) ||
    (tool.version === '1' &&
      ((tool.extensionId === visualOwner && tool.id === visualTool) ||
        (tool.extensionId === mcpSourcesExtensionId && tool.id === mcpSourceRegistrationToolId)))
  );
}

export interface ChildSelection {
  readonly role: ChildRole;
  readonly modelId: string;
  readonly inheritDynamicMcp: boolean;
  readonly optionalProviderTools: readonly string[];
}

export function createChildConfiguration(options: {
  roles?: readonly ChildRole[];
  resolve(input: ChildInput, selection: ChildSelection): Promise<RunConfiguration>;
}): Pick<RuntimeOptions, 'childConfigurations' | 'resolveChildRunConfiguration'> {
  const roles = new Map<string, ChildRole>();
  if ((options.roles?.length ?? 0) > 128) throw new AgentError('invalid_child_configuration');
  for (const input of options.roles ?? []) {
    if (
      !input ||
      Object.keys(input).some(
        (key) =>
          !['id', 'version', 'modelId', 'toolIds', 'toolPolicy', 'description'].includes(key),
      ) ||
      !/^[A-Za-z0-9_.-]{1,128}$/.test(input.id) ||
      roles.has(input.id) ||
      typeof input.version !== 'string' ||
      !input.version ||
      input.version.length > 128 ||
      (input.toolPolicy !== undefined && !['parent', 'read_only'].includes(input.toolPolicy)) ||
      (input.description !== undefined &&
        (typeof input.description !== 'string' ||
          !input.description.trim() ||
          input.description.length > 4096)) ||
      (input.modelId !== undefined &&
        (typeof input.modelId !== 'string' || !input.modelId || input.modelId.length > 256)) ||
      (input.toolIds !== undefined &&
        (!Array.isArray(input.toolIds) ||
          input.toolIds.length > 512 ||
          input.toolIds.some((id) => typeof id !== 'string' || !id || id.length > 256) ||
          new Set(input.toolIds).size !== input.toolIds.length))
    )
      throw new AgentError('invalid_child_configuration');
    roles.set(
      input.id,
      Object.freeze({
        ...input,
        ...(input.toolIds ? { toolIds: Object.freeze([...input.toolIds]) } : {}),
      }),
    );
  }
  if (!roles.size) return {};
  return {
    childConfigurations: [...roles.values()].map((role) => ({
      id: role.id,
      version: role.version,
      modelId: role.modelId ?? 'child.unresolved',
      model: {
        stream() {
          throw new AgentError('child_configuration_unresolved');
        },
      },
      toolIds: [],
      inputSchema: {
        type: 'object',
        required: ['content'],
        additionalProperties: false,
        properties: {
          content: { type: 'string' },
          name: { type: 'string', minLength: 1, maxLength: 120 },
        },
      },
      snapshot: { roleId: role.id, roleVersion: role.version, unresolved: true },
    })),
    async resolveChildRunConfiguration(input) {
      input.signal.throwIfAborted();
      let role = roles.get(input.configurationId);
      if (!role) throw new AgentError('child_configuration_unavailable');
      const original = input.parentRun?.configuration;
      const parentModelId =
        original && typeof original === 'object' && !Array.isArray(original)
          ? original.modelId
          : undefined;
      const saved = input.originalConfiguration?.snapshot;
      const marker =
        saved && typeof saved === 'object' && !Array.isArray(saved) ? saved.snapshot : undefined;
      const restoring =
        !!input.originalConfiguration && input.originalConfigurationPurpose !== 'follow_up';
      if (
        input.originalConfiguration &&
        (!saved ||
          typeof saved !== 'object' ||
          Array.isArray(saved) ||
          !marker ||
          typeof marker !== 'object' ||
          Array.isArray(marker) ||
          input.originalConfiguration.id !== role.id ||
          marker.roleId !== role.id ||
          marker.roleVersion !== input.originalConfiguration.version ||
          (restoring &&
            (input.originalConfiguration.version !== role.version ||
              marker.roleModelId !== (role.modelId ?? null))))
      )
        throw new AgentError('child_configuration_unavailable');
      // Preserve the original task's read-only ceiling independently of current
      // catalogue shape. A fresh assignment cannot resurrect older privileges.
      if (input.originalConfigurationPurpose === 'follow_up') {
        if (!marker || typeof marker !== 'object' || Array.isArray(marker))
          throw new AgentError('child_configuration_unavailable');
        const service = marker.configuration;
        if (!service || typeof service !== 'object' || Array.isArray(service))
          throw new AgentError('child_configuration_unavailable');
        const planning = service.planning;
        const binding =
          planning && typeof planning === 'object' && !Array.isArray(planning)
            ? planning.binding
            : undefined;
        if (
          !binding ||
          typeof binding !== 'object' ||
          Array.isArray(binding) ||
          typeof binding.readOnlyTask !== 'boolean' ||
          binding.readOnlyTask !== Object.hasOwn(service, 'readOnlyTaskSource')
        )
          throw new AgentError('child_configuration_unavailable');
        if (binding.readOnlyTask) role = { ...role, toolPolicy: 'read_only' };
      }
      const modelId =
        restoring && saved && typeof saved === 'object' && !Array.isArray(saved)
          ? saved.modelId
          : (role.modelId ?? parentModelId);
      if (typeof modelId !== 'string' || !modelId) throw new AgentError('child_model_unavailable');
      let selectedRole = role;
      if (role.toolPolicy) {
        const parentTools = input.parentTools;
        if (
          !Array.isArray(parentTools) ||
          parentTools.some(
            (tool) =>
              !tool ||
              typeof tool.id !== 'string' ||
              typeof tool.version !== 'string' ||
              (tool.extensionId !== null && typeof tool.extensionId !== 'string'),
          )
        )
          throw new AgentError('child_tool_source_unavailable');
        let toolIds = parentTools
          .filter(
            (tool) =>
              // Preserve frozen identities for old Runs, not their execution permission.
              (!isRootOnlyTool(tool) || (restoring && isParentInteractionTaskTool(tool))) &&
              (role.toolPolicy !== 'read_only' ||
                isReadOnlyTaskTool(tool as Record<string, Json>)) &&
              (!role.toolIds || role.toolIds.includes((tool as { id: string }).id)),
          )
          .map((tool) => (tool as { id: string }).id);
        if (restoring && marker && typeof marker === 'object' && !Array.isArray(marker)) {
          const frozenIds = marker.roleToolIds;
          if (
            !Array.isArray(frozenIds) ||
            frozenIds.some((id) => typeof id !== 'string') ||
            new Set(frozenIds).size !== frozenIds.length ||
            frozenIds.some((id) => !toolIds.includes(id as string))
          )
            throw new AgentError('child_tool_unavailable');
          toolIds = frozenIds as string[];
        }
        selectedRole = Object.freeze({ ...role, toolIds: Object.freeze([...new Set(toolIds)]) });
      }
      const inheritsParentTools = role.toolPolicy === 'parent' && role.toolIds === undefined;
      const optionalProviderTools =
        inheritsParentTools && !restoring
          ? input.parentTools
              .filter(
                (tool) =>
                  tool.version === '1' &&
                  ((tool.id === webSearchToolId && tool.extensionId === webSearchExtensionId) ||
                    (tool.id === imageGenerationToolId &&
                      tool.extensionId === imageGenerationExtensionId)),
              )
              .map((tool) => tool.id)
          : [];
      const configuration = await options.resolve(input, {
        role: selectedRole,
        modelId,
        inheritDynamicMcp: inheritsParentTools,
        optionalProviderTools,
      });
      try {
        input.signal.throwIfAborted();
        if (
          role.toolPolicy &&
          (!Array.isArray(configuration.toolIds) ||
            configuration.toolIds.some((id) => !selectedRole.toolIds!.includes(id)))
        )
          throw new AgentError('child_tool_binding_mismatch');
        if (!configuration.model) throw new AgentError('child_model_unavailable');
        if (configuration.modelId !== modelId) throw new AgentError('child_model_binding_mismatch');
        return {
          ...configuration,
          snapshot: {
            ...(configuration.snapshot &&
            typeof configuration.snapshot === 'object' &&
            !Array.isArray(configuration.snapshot) &&
            configuration.snapshot.skillSelection !== undefined
              ? {
                  skillSelection: skillMarker(
                    configuration.snapshot.skillSelection,
                  ) as unknown as Json,
                }
              : {}),
            roleId: role.id,
            roleVersion: role.version,
            roleModelId: role.modelId ?? null,
            roleToolIds:
              selectedRole.toolIds?.filter(
                (id) => !optionalProviderTools.includes(id) || configuration.toolIds?.includes(id),
              ) ?? null,
            configuration: configuration.snapshot,
          },
        };
      } catch (error) {
        try {
          await configuration.dispose?.();
        } catch (cleanupError) {
          throw new ConfigurationPreparationCleanupError({
            originalError: error,
            cleanupError,
            resources: configuration,
          });
        }
        throw error;
      }
    },
  };
}
