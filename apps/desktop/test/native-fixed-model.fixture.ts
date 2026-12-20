import { AgentError } from '@kite-ai/agent';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import type { ModelAdapter } from '@kite-ai/ai';
import type { ProcessHostConfiguration } from '@kite-ai/service/bootstrap';

/** Accept the normal composer's extension inputs in the isolated, read-only model catalogue. */
export function fixedNativeModel(model: ModelAdapter): ProcessHostConfiguration {
  return {
    model,
    supportsExtensionInputs: true,
    modelId: 'fixed',
    resolveRunConfiguration: async () => ({
      model,
      modelId: 'fixed',
      snapshot: createConfigurationSnapshot({
        models: [{ id: 'fixed', provider: 'compatible', model: 'fixed' }],
      }) as unknown as Json,
    }),
    configurationManagement(runtime) {
      const readonly = async (): Promise<never> => {
        throw new AgentError('fixture_configuration_readonly');
      };
      return {
        async readModels(input) {
          if (!runtime) throw new AgentError('data_unavailable');
          const { storeId } = await runtime.getMetadata();
          if (input.expectedStoreId !== storeId) throw new AgentError('store_mismatch');
          if (input.scope === 'workspace') {
            if (!input.workspaceId || !(await runtime.getWorkspace(input.workspaceId)))
              throw new AgentError('workspace_missing');
          } else if (input.workspaceId !== undefined)
            throw new AgentError('invalid_configuration_scope');
          return {
            storeId,
            scope: input.scope,
            ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            readSet: null,
            defaultModelId: 'fixed',
            models: [
              {
                id: 'fixed',
                enabled: true,
                configured: true,
                provider: 'compatible',
                model: 'fixed',
                diagnostics: [],
              },
            ],
            errors: [],
          };
        },
        read: readonly,
        updateModels: readonly,
        readProviders: readonly,
        discoverProviders: readonly,
        updateProviders: readonly,
        patch: readonly,
        repair: readonly,
        putCredential: readonly,
        revokeCredential: readonly,
        getMutation: readonly,
      };
    },
  };
}
