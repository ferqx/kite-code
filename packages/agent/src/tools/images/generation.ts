import type { Extension, Json, ToolResult } from '../../extensions';
import {
  generatedImageName,
  imageGenerationExtensionId,
  imageGenerationToolId,
} from '../../generated-image';
import {
  canValidateGeneratedImage,
  ImageProcessCleanupError,
  prepareImageGeneration,
  processImage,
} from './processor';

export type ImageGenerationPort = (request: {
  prompt: string;
  runId: string;
  signal: AbortSignal;
  /** Recheck immediately before sending when provider discovery was asynchronous. */
  canValidate?: () => boolean;
}) => Promise<
  | { outcome: 'succeeded'; bytes: Uint8Array; requestedModel: string }
  | { outcome: 'failed' | 'outcome_unknown' | 'cancelled'; code: string }
>;

function failure(
  code: string,
  outcome: 'failed' | 'outcome_unknown' | 'cancelled' = 'failed',
): ToolResult {
  return {
    outcome,
    content:
      outcome === 'outcome_unknown'
        ? `${code}. The provider may have processed and billed this request. Check the original request before trying again.`
        : code,
    details: { code },
  };
}

function localFailure(code: string, stage: 'preflight' | 'validation' | 'publication'): ToolResult {
  const received = stage !== 'preflight';
  const unknown = stage === 'publication' || code === 'image_generation_cleanup_unconfirmed';
  return {
    outcome: unknown ? 'outcome_unknown' : 'failed',
    content: stage === 'preflight' ? 'image_generation_processor_unavailable' : code,
    details: { code, stage, providerRequested: received, providerSucceeded: received },
  };
}

export function createImageGenerationExtension(generate: ImageGenerationPort): Extension {
  return {
    id: imageGenerationExtensionId,
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: imageGenerationToolId,
        version: '1',
        model: { name: 'generate_image' },
        description:
          'Generate one new PNG from a text description when the user requests an image. This sends the prompt to the selected provider and may incur image generation charges. The original is delivered as a conversation attachment. No workspace file is written. Do not repeat a failed or uncertain request automatically.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['prompt'],
          properties: {
            prompt: {
              type: 'string',
              minLength: 1,
              maxLength: 32000,
              description:
                'A complete description of the desired image, including any exact text to draw.',
            },
          },
        },
        resources: { slot: 'model' },
        async execute(input, context) {
          if (!context.artifacts || !context.runId) return failure('image_generation_unavailable');
          if (
            !input ||
            typeof input !== 'object' ||
            Array.isArray(input) ||
            typeof input.prompt !== 'string' ||
            !input.prompt.trim() ||
            input.prompt.length > 32000 ||
            Object.keys(input).length !== 1
          )
            return failure('image_generation_invalid_prompt');
          const { signal, runId } = context;
          try {
            await prepareImageGeneration(signal);
          } catch (error) {
            if (signal.aborted) return failure('image_generation_cancelled', 'cancelled');
            return localFailure(
              error instanceof ImageProcessCleanupError
                ? error.code
                : 'image_generation_processor_unavailable',
              'preflight',
            );
          }
          if (signal.aborted) return failure('image_generation_cancelled', 'cancelled');
          if (!canValidateGeneratedImage())
            return localFailure('image_process_exit_unconfirmed', 'preflight');
          const result = await generate({
            prompt: input.prompt,
            runId,
            signal,
            canValidate: canValidateGeneratedImage,
          });
          if (result.outcome !== 'succeeded')
            return result.code === 'image_process_exit_unconfirmed' && result.outcome === 'failed'
              ? localFailure(result.code, 'preflight')
              : failure(result.code, result.outcome);
          let metadata: Record<string, Json>;
          try {
            // Verify in the isolated decoder, but keep the original PNG, not its resized derivative.
            ({ metadata } = await processImage(async () => ({ bytes: result.bytes }), signal));
            if (metadata.sourceFormat !== 'png' || metadata.animated)
              return localFailure('image_generation_invalid_image', 'validation');
          } catch (error) {
            if (error instanceof ImageProcessCleanupError)
              return localFailure('image_generation_cleanup_unconfirmed', 'validation');
            if (signal.aborted)
              return localFailure('image_generation_validation_interrupted', 'validation');
            return localFailure('image_generation_invalid_image', 'validation');
          }
          if (signal.aborted)
            return localFailure('image_generation_validation_interrupted', 'validation');
          let ref: Awaited<ReturnType<typeof context.artifacts.publish>>;
          try {
            ref = await context.artifacts.publish({
              key: 'generated-image',
              mediaType: 'image/png',
              content: result.bytes,
            });
          } catch {
            return localFailure('image_generation_delivery_unconfirmed', 'publication');
          }
          const name = generatedImageName(context.executionId);
          return {
            outcome: 'succeeded',
            content: JSON.stringify({
              attachment: name,
              mediaType: ref.mediaType,
              width: metadata.sourceWidth,
              height: metadata.sourceHeight,
              bytes: result.bytes.byteLength,
            }),
            artifactRefs: [ref],
            details: { requestedModel: result.requestedModel },
          };
        },
      },
    ],
  };
}
