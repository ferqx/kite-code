import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { readPublishedArtifactChunks } from '../artifacts-files';
import { AgentError } from '../storage/types';
import { assertModelBodyParts, type ModelBodyPart } from './parts';

/** A verified prefix is only a complete Model body after its logical EOF and SHA. */
export function* readModelBodyParts(
  profile: string,
  hash: string,
  size: string,
  parts: readonly ModelBodyPart[],
): Generator<Uint8Array> {
  assertModelBodyParts(parts, size);
  const digest = createHash('sha256');
  const emit = (chunk: Uint8Array) => {
    digest.update(chunk);
    return chunk;
  };
  for (const part of parts) {
    if (part.rawSize !== undefined) {
      // Verify the stored part to EOF before expanding it. A text part is at most 128 KiB.
      const stored = Buffer.concat([
        ...readPublishedArtifactChunks(profile, part.hash, String(part.size)),
      ]);
      let raw: Buffer;
      try {
        raw = inflateRawSync(stored, { maxOutputLength: part.rawSize });
      } catch {
        throw new AgentError('artifact_content_mismatch');
      }
      if (raw.length !== part.rawSize) throw new AgentError('artifact_content_mismatch');
      yield emit(raw);
      continue;
    }
    let pending = Buffer.alloc(0);
    for (const chunk of readPublishedArtifactChunks(profile, part.hash, String(part.size))) {
      if (!part.base64) {
        yield emit(chunk);
        continue;
      }
      const joined = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
      const complete = joined.length - (joined.length % 3);
      if (complete)
        yield emit(Buffer.from(joined.subarray(0, complete).toString('base64'), 'ascii'));
      pending = Buffer.from(joined.subarray(complete));
    }
    if (pending.length) yield emit(Buffer.from(pending.toString('base64'), 'ascii'));
  }
  if (digest.digest('hex') !== hash) throw new AgentError('artifact_content_mismatch');
}
