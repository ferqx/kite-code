import { type FileHandle, open } from 'node:fs/promises';
import {
  filePreviewHeaderBytes,
  filePreviewHeaderType,
  hasSvgPreviewRoot,
  officePartNameLimit,
  officeTypeFromZipParts,
  previewZipDirectory,
  previewZipDirectoryEntry,
  svgPreviewMediaType,
  zipDirectoryEntryBytes,
  zipFooterBytes,
  zipPreviewMediaType,
} from '@kite-ai/trajectory';

export const officePreviewSourceLimit = 128 * 1024 * 1024;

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

async function readOfficeParts(
  read: ReturnType<typeof snapshotReader>,
  size: number,
  signal: AbortSignal,
) {
  const tailOffset = Math.max(0, size - zipFooterBytes);
  const tail = await read(size - tailOffset, tailOffset);
  const directory = previewZipDirectory(tail, size);
  if (!directory) throw Error('preview_office_archive_invalid');
  const end = directory.offset + directory.size;
  let window = tail;
  let windowStart = tailOffset;
  const directoryBytes = async (position: number, length: number) => {
    if (position + length > end) throw Error('preview_office_archive_invalid');
    if (position < windowStart || position + length > windowStart + window.length) {
      window = await read(Math.min(64 * 1024, end - position), position);
      windowStart = position;
    }
    return window.subarray(position - windowStart, position - windowStart + length);
  };
  const members = new Set<string>();
  let cursor = directory.offset;
  for (let i = 0; i < directory.count; i++) {
    signal.throwIfAborted();
    const header = await directoryBytes(cursor, zipDirectoryEntryBytes);
    const entry = previewZipDirectoryEntry(header);
    if (!entry || cursor + entry.length > end) throw Error('preview_office_archive_invalid');
    if (entry.nameLength <= officePartNameLimit)
      members.add(
        (await directoryBytes(cursor + zipDirectoryEntryBytes, entry.nameLength)).toString('utf8'),
      );
    cursor += entry.length;
  }
  if (cursor !== end) throw Error('preview_office_archive_invalid');
  return members;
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
    if (office && size > officePreviewSourceLimit) throw Error('preview_office_source_budget');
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
