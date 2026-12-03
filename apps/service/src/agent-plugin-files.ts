import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, writeSync } from 'node:fs';

/** Trusted package readers. Memory-backed fixtures and disk-backed Git archives use the same store. */
export type AgentPluginFiles = Pick<
  ReadonlyMap<string, Uint8Array>,
  'get' | 'has' | 'keys' | 'size'
> & {
  readChunks?(path: string, consume: (chunk: Uint8Array) => void): void;
  fileSize?(path: string): number | undefined;
};

/** Files accepted into a package must be unambiguous on macOS and Windows. */
export function assertAgentPluginFilePath(path: string): void {
  const parts = path.split('/');
  if (
    Buffer.byteLength(path) > 1024 ||
    parts.length > 24 ||
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        Buffer.byteLength(part) > 240 ||
        /[\\\p{Cc}<>:"|?*]/u.test(part) ||
        /[ .]$/u.test(part) ||
        /^\.git$/iu.test(part) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(part),
    )
  )
    throw Error('plugin_archive_invalid');
}

/** Keep the entire selected subtree and preserve streaming access to the original archive. */
export function agentPluginFilesAtPath(
  files: AgentPluginFiles,
  path: string,
  mount?: string,
): AgentPluginFiles {
  assertAgentPluginFilePath(path);
  if (mount !== undefined) assertAgentPluginFilePath(mount);
  const prefix = `${path}/`;
  const selected = new Map<string, string>();
  for (const key of files.keys()) {
    if (!key.startsWith(prefix)) continue;
    const suffix = key.slice(prefix.length);
    const relativePath = mount ? `${mount}/${suffix}` : suffix;
    assertAgentPluginFilePath(relativePath);
    selected.set(relativePath, key);
  }
  if (!selected.size) throw Error('marketplace_plugin_path_missing');
  return {
    size: selected.size,
    has: (name) => selected.has(name),
    keys: () => selected.keys(),
    get: (name) => {
      const fullName = selected.get(name);
      return fullName ? files.get(fullName) : undefined;
    },
    ...(files.fileSize && {
      fileSize: (name: string) => {
        const fullName = selected.get(name);
        return fullName ? files.fileSize!(fullName) : undefined;
      },
    }),
    ...(files.readChunks && {
      readChunks: (name: string, consume: (chunk: Uint8Array) => void) => {
        const fullName = selected.get(name);
        if (!fullName) throw Error('plugin_archive_invalid');
        files.readChunks!(fullName, consume);
      },
    }),
  };
}

export function readPluginMetadata(files: AgentPluginFiles, path: string, limit: number) {
  if ((files.fileSize?.(path) ?? 0) > limit) return;
  const bytes = files.get(path);
  return bytes && bytes.length <= limit ? bytes : undefined;
}

/** Each view is valid until iteration advances to the next chunk. */
export function* fileRangeChunks(fd: number, offset: number, length: number) {
  const buffer = Buffer.allocUnsafe(Math.min(length, 1024 * 1024));
  for (let read = 0; read < length; ) {
    const count = readSync(fd, buffer, 0, Math.min(buffer.length, length - read), offset + read);
    if (!count) throw Error('plugin_archive_invalid');
    yield buffer.subarray(0, count);
    read += count;
  }
}

export function visitFileRange(
  fd: number,
  offset: number,
  length: number,
  consume: (chunk: Uint8Array) => void,
) {
  for (const chunk of fileRangeChunks(fd, offset, length)) consume(chunk);
}

export function digestPluginFile(files: AgentPluginFiles, path: string, destination?: number) {
  const digest = createHash('sha256');
  const consume = (chunk: Uint8Array) => {
    digest.update(chunk);
    if (destination === undefined) return;
    for (let offset = 0; offset < chunk.length; ) {
      const count = writeSync(destination, chunk, offset, chunk.length - offset);
      if (!count) throw Error('plugin_store_unavailable');
      offset += count;
    }
  };
  if (files.readChunks) files.readChunks(path, consume);
  else {
    const bytes = files.get(path);
    if (!bytes) throw Error('plugin_inspection_changed');
    consume(bytes);
  }
  return digest.digest('hex');
}

export function diskPluginFiles(
  archive: string,
  ranges: ReadonlyMap<string, { offset: number; length: number }>,
): AgentPluginFiles {
  const readChunks: NonNullable<AgentPluginFiles['readChunks']> = (path, consume) => {
    const range = ranges.get(path);
    if (!range) throw Error('plugin_archive_invalid');
    const fd = openSync(archive, 'r');
    try {
      visitFileRange(fd, range.offset, range.length, consume);
    } finally {
      closeSync(fd);
    }
  };
  return {
    size: ranges.size,
    has: (path) => ranges.has(path),
    keys: () => ranges.keys(),
    fileSize: (path) => ranges.get(path)?.length,
    readChunks,
    get(path) {
      const range = ranges.get(path);
      if (!range) return;
      const bytes = Buffer.allocUnsafe(range.length);
      let offset = 0;
      readChunks(path, (chunk) => {
        bytes.set(chunk, offset);
        offset += chunk.length;
      });
      return bytes;
    },
  };
}
