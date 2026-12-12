import type { Extension, Json, ToolResult } from '../../extensions';
import {
  generatedImageName,
  imageGenerationExtensionId,
  imageGenerationToolId,
} from '../../generated-image';
import { ImageProcessCleanupError, processImage } from './processor';

export type ImageGenerationPort = (request: {
  prompt: string;
  runId: string;
  signal: AbortSignal;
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
          signal.throwIfAborted();
          const result = await generate({ prompt: input.prompt, runId, signal });
          if (result.outcome !== 'succeeded') return failure(result.code, result.outcome);
          signal.throwIfAborted();
          let metadata: Record<string, Json>;
          try {
            // Verify in the isolated decoder, but keep the original PNG, not its resized derivative.
            ({ metadata } = await processImage(async () => ({ bytes: result.bytes }), signal));
            if (metadata.sourceFormat !== 'png' || metadata.animated)
              return failure('image_generation_invalid_image');
          } catch (error) {
            if (error instanceof ImageProcessCleanupError) throw error;
            signal.throwIfAborted();
            return failure('image_generation_invalid_image');
          }
          signal.throwIfAborted();
          const ref = await context.artifacts.publish({
            key: 'generated-image',
            mediaType: 'image/png',
            content: result.bytes,
          });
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
