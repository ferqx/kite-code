import { createSdkModelAdapter, type SdkModelPreset } from '@kite-ai/ai/sdk';

/** Business and checker adapters share one transport binding, never mutable presets. */
export function createRunModelAdapters(options: {
  modelId: string;
  models: Parameters<typeof createSdkModelAdapter>[0]['models'];
  preset: SdkModelPreset;
  supportsCheckReasoning: boolean;
}) {
  const model = createSdkModelAdapter({
    models: options.models,
    presets: new Map([[options.modelId, options.preset]]),
  });
  const {
    reasoningEffort: _businessReasoning,
    maxOutputTokens: _businessOutputTokens,
    ...baseOptions
  } = options.preset;
  const checkOptions: SdkModelPreset = {
    ...baseOptions,
    ...(options.supportsCheckReasoning ? { reasoningEffort: 'low' as const } : {}),
  };
  return {
    model,
    checkOptions,
    checkModel: createSdkModelAdapter({
      models: options.models,
      presets: new Map([[options.modelId, checkOptions]]),
    }),
  };
}
