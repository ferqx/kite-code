import { createHash } from 'node:crypto';
import type { ArtifactReference, InputFileReference, InputImage } from './storage/types';

/** Stable new input identities, referencing the same immutable bytes. */
export function messageEditAttachments(
  commandId: string,
  sessionId: string,
  images: readonly InputImage[],
  files: readonly InputFileReference[],
) {
  const alias = <T extends ArtifactReference>(ref: T, index: number, prefix: string): T => ({
    ...ref,
    id:
      prefix +
      createHash('sha256')
        .update(JSON.stringify([commandId, ref.id, index]))
        .digest('hex'),
    sessionId,
    scope: { kind: 'session', id: sessionId },
  });
  return {
    images: images.map(({ name, reference }, index) => ({
      name,
      reference: alias(reference, index, 'input-image-'),
    })),
    files: files.map(({ name, uri, reference }, index) => ({
      name,
      uri,
      ...(reference && { reference: alias(reference, index, 'input-file-') }),
    })),
  };
}
