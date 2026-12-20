import { publishPhysicalArtifact } from '../../artifact-publication';
import { readPublishedArtifactAsync } from '../../artifacts-files';
import { publishModelBodyParts, streamModelBody } from '../../model-body/archive-storage';
import { readIndexedModelOutput } from '../../model-output';
import { isMissingPublishedImage } from '../../published-blob-missing';
import type { RunFileEffect, RunFileEffectResult } from '../../run-file-effects';
import { type StorageWorkerError, serializeStorageError } from './error';

export type RunFileEffectRequest =
  | { kind: 'file-effect'; id: number; work: RunFileEffect }
  | { kind: 'cancel-file-effect'; id: number };

export type RunFileEffectReply = { kind: 'file-effect-result'; id: number } & (
  | { value: RunFileEffectResult<RunFileEffect> }
  | { failure: StorageWorkerError; missingHash?: string; cleanupUnconfirmed?: true }
);

async function execute(work: RunFileEffect, signal: AbortSignal) {
  switch (work.kind) {
    case 'read-artifact': {
      const { profilePath, hash, size, parts } = work;
      if (!parts?.length) return readPublishedArtifactAsync(profilePath, hash, size, signal);
      const chunks: Uint8Array[] = [];
      for await (const chunk of streamModelBody(profilePath, hash, size, parts, signal))
        chunks.push(chunk);
      return Buffer.concat(chunks);
    }
    case 'publish-artifact':
      return publishPhysicalArtifact(work.profilePath, [work.content], signal);
    case 'read-model-output':
      return readIndexedModelOutput(
        work.output,
        work.candidates,
        (reference) =>
          readPublishedArtifactAsync(work.profilePath, reference.hash, reference.size, signal),
        signal,
      );
    case 'publish-model-body': {
      const { buffer, byteOffset, byteLength } = work.content;
      return publishModelBodyParts(
        work.profilePath,
        Buffer.from(buffer, byteOffset, byteLength),
        work.images,
        signal,
        work.compress,
      );
    }
  }
}

/** Physical files only. This thread has no Store, publication transaction, or caller credentials. */
export function createRunFileEffectReceiver(
  send: (reply: RunFileEffectReply, transfer?: ArrayBuffer[]) => void,
) {
  const running = new Map<number, AbortController>();
  return (message: RunFileEffectRequest) => {
    if (message.kind === 'cancel-file-effect') {
      running.get(message.id)?.abort();
      return;
    }
    const { id, work } = message;
    if (running.has(id)) return;
    const controller = new AbortController();
    running.set(id, controller);
    void execute(work, controller.signal)
      .then((value) => {
        if (!(value instanceof Uint8Array)) {
          send({ kind: 'file-effect-result', id, value });
          return;
        }
        const buffer = value.buffer;
        const bytes =
          buffer instanceof ArrayBuffer &&
          value.byteOffset === 0 &&
          value.byteLength === buffer.byteLength
            ? new Uint8Array(buffer)
            : Uint8Array.from(value);
        send({ kind: 'file-effect-result', id, value: bytes }, [bytes.buffer]);
      })
      .catch((error: unknown) => {
        const missingHash =
          work.kind === 'read-artifact'
            ? [work.hash, ...(work.parts?.map(({ hash }) => hash) ?? [])].find((hash) =>
                isMissingPublishedImage(error, hash),
              )
            : undefined;
        const failure = serializeStorageError(error);
        send({
          kind: 'file-effect-result',
          id,
          failure,
          ...(missingHash ? { missingHash } : {}),
          ...(failure.message === 'artifact_snapshot_close_unknown'
            ? { cleanupUnconfirmed: true as const }
            : {}),
        });
      })
      .finally(() => running.delete(id));
  };
}
