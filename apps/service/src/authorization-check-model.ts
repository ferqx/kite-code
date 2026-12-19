import { createSdkModelAdapter, type ReasoningEffort, type SdkModelPreset } from '@kite-ai/ai/sdk';

/** Business and checker adapters share one transport binding, never mutable presets. */
export function createRunModelAdapters(options: {
  modelId: string;
  models: Parameters<typeof createSdkModelAdapter>[0]['models'];
  preset: SdkModelPreset;
  supportsCheckReasoning: boolean;
  /** Explicit role override; when absent the existing low-if-supported policy applies. */
  checkReasoningEffort?: ReasoningEffort;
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
  const checkReasoningEffort =
    options.checkReasoningEffort ?? (options.supportsCheckReasoning ? ('low' as const) : undefined);
  const checkOptions: SdkModelPreset = {
    ...baseOptions,
    ...(checkReasoningEffort === undefined ? {} : { reasoningEffort: checkReasoningEffort }),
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
