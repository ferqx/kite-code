import { createHash } from 'node:crypto';
import { lstatSync, statfsSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { deflateRawSync } from 'node:zlib';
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
  compress = false,
) {
  signal?.throwIfAborted();
  const hash = createHash('sha256').update(content).digest('hex');
  const size = String(content.length);
  if (compress && modelBodyPartExists(profile, { hash, size: content.length, base64: false }))
    return { hash, size };
  const unique = new Map<string, Buffer>();
  const parts: ModelBodyPart[] = [];
  let newBytes = 0;
  for (const item of splitModelBody(content, images)) {
    signal?.throwIfAborted();
    let { part, bytes } = item;
    if (unique.has(part.hash) || modelBodyPartExists(profile, part)) {
      parts.push(part);
      continue;
    }
    if (compress && !part.base64 && bytes.length >= 4096) {
      const packed = deflateRawSync(bytes, { level: 1 });
      if (packed.length <= bytes.length * 0.75) {
        part = {
          hash: createHash('sha256').update(packed).digest('hex'),
          size: packed.length,
          rawSize: bytes.length,
          base64: false,
        };
        bytes = packed;
      }
    }
    parts.push(part);
    if (
      part.rawSize === undefined ||
      (!unique.has(part.hash) && !modelBodyPartExists(profile, part))
    ) {
      newBytes += part.size;
      unique.set(part.hash, bytes);
    }
  }
  assertModelBodyParts(parts, size);
  if (newBytes) requireModelBodySpace(profile, newBytes);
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
