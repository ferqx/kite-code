import { open } from 'node:fs/promises';
import {
  filePreviewHeaderBytes,
  filePreviewHeaderType,
  officePartNameLimit,
  officeTypeFromZipParts,
  previewZipDirectory,
  previewZipDirectoryEntry,
  zipDirectoryEntryBytes,
  zipFooterBytes,
  zipPreviewMediaType,
} from '@kite-ai/trajectory';

export const officePreviewSourceLimit = 128 * 1024 * 1024;

/** Inspect only the header and, for ZIP, the directory of the exact admitted snapshot. */
export async function previewSnapshotType(path: string, size: number, signal: AbortSignal) {
  const file = await open(path, 'r');
  try {
    const read = async (length: number, position: number) => {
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
    const header = filePreviewHeaderType(await read(Math.min(size, filePreviewHeaderBytes), 0));
    if (header !== zipPreviewMediaType) return header;
    if (size > officePreviewSourceLimit) throw Error('preview_office_source_budget');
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
      const entry = previewZipDirectoryEntry(await directoryBytes(cursor, zipDirectoryEntryBytes));
      if (!entry || cursor + entry.length > end) throw Error('preview_office_archive_invalid');
      if (entry.nameLength <= officePartNameLimit)
        members.add(
          (await directoryBytes(cursor + zipDirectoryEntryBytes, entry.nameLength)).toString(
            'utf8',
          ),
        );
      cursor += entry.length;
    }
    if (cursor !== end) throw Error('preview_office_archive_invalid');
    return officeTypeFromZipParts(members) ?? zipPreviewMediaType;
  } finally {
    await file.close();
  }
}
