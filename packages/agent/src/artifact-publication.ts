import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { artifactChunkBytes, artifactPath, verifyPublishedArtifactAsync } from './artifacts-files';
import { assertNoSymlinkPath } from './platform/profile';
import { createWindowsArtifactTemporary } from './platform/windows-artifact-files';
import { AgentError } from './storage/types';

export function artifactPrivateDirectory(path: string): void {
  assertNoSymlinkPath(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    (stat.mode & 0o077) !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new AgentError('artifact_directory_invalid');
}

function syncArtifactDirectory(path: string): void {
  const directory = openSync(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

/** Publish verified immutable bytes before the caller can install any SQLite reference. */
export async function publishPhysicalArtifact(
  profile: string,
  content: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  signal?: AbortSignal,
): Promise<{ hash: string; size: string }> {
  signal?.throwIfAborted();
  let blocks = 0,
    deadline = performance.now() + 8;
  const checkpoint = () => {
    signal?.throwIfAborted();
    if (++blocks < 64 && performance.now() < deadline) return;
    return yieldToEventLoop().then(() => {
      signal?.throwIfAborted();
      blocks = 0;
      deadline = performance.now() + 8;
    });
  };
  if (process.platform === 'win32') {
    const temporary = createWindowsArtifactTemporary(profile);
    const digest = createHash('sha256');
    let size = 0n;
    try {
      for await (const chunk of content) {
        signal?.throwIfAborted();
        if (!(chunk instanceof Uint8Array)) throw new AgentError('artifact_chunk_invalid');
        for (let start = 0; start < chunk.byteLength; start += artifactChunkBytes) {
          signal?.throwIfAborted();
          const part = Uint8Array.from(chunk.subarray(start, start + artifactChunkBytes));
          size += BigInt(part.byteLength);
          if (size > 9223372036854775807n) throw new AgentError('artifact_size_invalid');
          digest.update(part);
          temporary.write(part);
          const pause = checkpoint();
          if (pause) await pause;
        }
      }
      signal?.throwIfAborted();
      const hash = digest.digest('hex');
      for (const _step of temporary.publishSteps(hash, String(size))) {
        const pause = checkpoint();
        if (pause) await pause;
      }
      temporary.close();
      signal?.throwIfAborted();
      await verifyPublishedArtifactAsync(profile, hash, String(size), signal);
      return { hash, size: String(size) };
    } finally {
      temporary.close();
    }
  }
  artifactPrivateDirectory(profile);
  artifactPrivateDirectory(join(profile, 'blobs'));
  const temp = join(profile, 'blobs', `.publish-${randomUUID()}`);
  const fd = openSync(
    temp,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  const digest = createHash('sha256');
  let size = 0n;
  let writerClosed = false;
  let temporaryExists = true;
  try {
    try {
      for await (const chunk of content) {
        signal?.throwIfAborted();
        if (!(chunk instanceof Uint8Array)) throw new AgentError('artifact_chunk_invalid');
        for (let start = 0; start < chunk.byteLength; start += artifactChunkBytes) {
          signal?.throwIfAborted();
          const part = Uint8Array.from(chunk.subarray(start, start + artifactChunkBytes));
          size += BigInt(part.byteLength);
          if (size > 9223372036854775807n) throw new AgentError('artifact_size_invalid');
          digest.update(part);
          let offset = 0;
          while (offset < part.byteLength) {
            const written = writeSync(fd, part, offset, part.byteLength - offset);
            if (!written) throw new AgentError('artifact_write_incomplete');
            offset += written;
          }
          const pause = checkpoint();
          if (pause) await pause;
        }
      }
      signal?.throwIfAborted();
      fchmodSync(fd, 0o400);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
      writerClosed = true;
    }
    const hash = digest.digest('hex');
    const target = artifactPath(profile, hash);
    artifactPrivateDirectory(dirname(target));
    try {
      linkSync(temp, target);
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error;
    }
    // Removing the same-inode temporary changes ctime; finish it before verification/registration.
    unlinkSync(temp);
    temporaryExists = false;
    await verifyPublishedArtifactAsync(profile, hash, String(size), signal);
    // The file, its hash-prefix entry and the blobs root must survive before
    // a compacted legacy source can be released.
    syncArtifactDirectory(dirname(target));
    syncArtifactDirectory(join(profile, 'blobs'));
    syncArtifactDirectory(profile);
    return { hash, size: String(size) };
  } finally {
    if (writerClosed && temporaryExists) unlinkSync(temp);
  }
}
