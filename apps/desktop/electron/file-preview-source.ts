import { type FileHandle, open } from 'node:fs/promises';
import {
  filePreviewHeaderBytes,
  filePreviewHeaderType,
  hasSvgPreviewRoot,
  officeTypeFromZipParts,
  readOfficeParts,
  svgPreviewMediaType,
  zipPreviewMediaType,
} from '@kite-ai/trajectory';

function snapshotReader(file: FileHandle, signal: AbortSignal) {
  return async (length: number, position: number) => {
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
      if (!bytesRead) throw Error('preview_integrity_failed');
      offset += bytesRead;
    }
    return buffer;
  };
}

/** Inspect only the header and, for ZIP, the directory of the exact admitted snapshot. */
export async function previewSnapshotType(path: string, size: number, signal: AbortSignal) {
  const file = await open(path, 'r');
  try {
    const read = snapshotReader(file, signal);
    const head = await read(Math.min(size, filePreviewHeaderBytes), 0);
    const header = filePreviewHeaderType(head);
    if (!header && hasSvgPreviewRoot(await read(Math.min(size, 32 * 1024), 0)))
      return svgPreviewMediaType;
    if (header !== zipPreviewMediaType) return header;
    const office = officeTypeFromZipParts(await readOfficeParts(read, size, signal));
    return office ?? zipPreviewMediaType;
  } finally {
    await file.close();
  }
}

/** The caller first materializes and verifies the exact approved snapshot. Cache only its type. */
export function createPreviewSnapshotTypeCache(inspect = previewSnapshotType) {
  const entries = new Map<string, Awaited<ReturnType<typeof previewSnapshotType>>>();
  return async (path: string, size: number, sourceHash: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const key = `${sourceHash}:${size}`;
    const cached = entries.has(key);
    const type = cached ? entries.get(key) : await inspect(path, size, signal);
    signal.throwIfAborted();
    entries.delete(key);
    entries.set(key, type);
    if (entries.size > 64) entries.delete(entries.keys().next().value!);
    return type;
  };
}
