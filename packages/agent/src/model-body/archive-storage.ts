import { createHash } from 'node:crypto';
import { lstatSync, statfsSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { publishPhysicalArtifact } from '../artifact-publication';
import { artifactPath } from '../artifacts-files';
import { assertNoSymlinkPath } from '../platform/profile';
import { AgentError } from '../storage/types';
import { readModelBodyParts } from './archive-files';
import { assertModelBodyParts, type ModelBodyPart, splitModelBody } from './parts';

const storageHeadroom = 4 * 1024 * 1024;

export function modelBodyPartExists(profile: string, part: ModelBodyPart): boolean {
  const path = artifactPath(profile, part.hash);
  assertNoSymlinkPath(path);
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size !== part.size)
      throw new AgentError('artifact_content_mismatch');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function requireModelBodySpace(profile: string, newBytes: number) {
  const fs = statfsSync(profile, { bigint: true });
  if (fs.bavail * fs.bsize < BigInt(newBytes + storageHeadroom))
    throw new AgentError('model_body_storage_full');
}

/** Existing binary artifacts and earlier parts are reused before allocating storage. */
export async function publishModelBodyParts(
  profile: string,
  content: Buffer,
  images: readonly string[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const hash = createHash('sha256').update(content).digest('hex');
  const size = String(content.length);
  const unique = new Map<string, Buffer>();
  const parts: ModelBodyPart[] = [];
  let newBytes = 0;
  for (const item of splitModelBody(content, images)) {
    signal?.throwIfAborted();
    parts.push(item.part);
    if (unique.has(item.part.hash)) continue;
    if (!modelBodyPartExists(profile, item.part)) {
      newBytes += item.part.size;
      unique.set(item.part.hash, item.bytes);
    }
  }
  assertModelBodyParts(parts, size);
  requireModelBodySpace(profile, newBytes);
  try {
    for (const [expected, bytes] of unique) {
      const written = await publishPhysicalArtifact(profile, [bytes], signal);
      if (written.hash !== expected) throw new AgentError('artifact_content_mismatch');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC')
      throw new AgentError('model_body_storage_full');
    throw error;
  }
  return { hash, size, ...(parts.some((part) => part.hash === hash) ? {} : { parts }) };
}

export async function* streamModelBody(
  profile: string,
  hash: string,
  size: string,
  parts: readonly ModelBodyPart[],
  signal?: AbortSignal,
) {
  let deadline = performance.now() + 8;
  signal?.throwIfAborted();
  for (const part of readModelBodyParts(profile, hash, size, parts)) {
    signal?.throwIfAborted();
    if (performance.now() >= deadline) {
      await setImmediate();
      deadline = performance.now() + 8;
      signal?.throwIfAborted();
    }
    yield part;
  }
  signal?.throwIfAborted();
}
