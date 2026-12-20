import { createHash } from 'node:crypto';

export const imageGenerationExtensionId = 'builtin.image-generation';
export const imageGenerationToolId = 'image.generate';

// Neither prompts nor remote filenames are filesystem names or delivery identities.
export function generatedImageName(executionId: string) {
  return `image-${createHash('sha256').update(executionId).digest('hex').slice(0, 12)}.png`;
}
