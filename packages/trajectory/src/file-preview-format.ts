export const pdfPreviewMediaType = 'application/pdf';
export const zipPreviewMediaType = 'application/zip';
export const svgPreviewMediaType = 'image/svg+xml';
export const tiffPreviewMediaType = 'image/tiff';
export const mp4PreviewMediaType = 'video/mp4';
export const officePreviewMediaTypes = {
  word: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  powerpoint: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;
export const filePreviewHeaderBytes = 1024;
export const zipFooterBytes = 22 + 65535;

export function officeKindFromMediaType(mediaType: string) {
  if (mediaType === officePreviewMediaTypes.word) return 'word';
  if (mediaType === officePreviewMediaTypes.excel) return 'excel';
  if (mediaType === officePreviewMediaTypes.powerpoint) return 'powerpoint';
  return undefined;
}

export function filePreviewHeaderType(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength >= 4) {
    const start = view.getUint32(0);
    if (start === 0x89504e47 && bytes.byteLength >= 8 && view.getUint32(4) === 0x0d0a1a0a)
      return 'image/png';
    if (view.getUint16(0) === 0xffd8) return 'image/jpeg';
    if (start === 0x52494646 && bytes.byteLength >= 12 && view.getUint32(8) === 0x57454250)
      return 'image/webp';
    if (
      start === 0x47494638 &&
      bytes.byteLength >= 6 &&
      (view.getUint16(4) === 0x3761 || view.getUint16(4) === 0x3961)
    )
      return 'image/gif';
    if (start === 0x504b0304 || start === 0x504b0506) return zipPreviewMediaType;
    if (
      start === 0x49492a00 ||
      start === 0x4d4d002a ||
      start === 0x49492b00 ||
      start === 0x4d4d002b
    )
      return tiffPreviewMediaType;
    if (view.getUint16(0) === 0x424d && bytes.byteLength >= 18) {
      const offset = view.getUint32(10, true);
      const headerSize = view.getUint32(14, true);
      if ([12, 40, 52, 56, 108, 124].includes(headerSize) && offset >= 14 + headerSize)
        return 'image/bmp';
    }
    if (
      start >= 16 &&
      start <= bytes.byteLength &&
      start <= filePreviewHeaderBytes &&
      view.getUint32(4) === 0x66747970 &&
      start % 4 === 0
    ) {
      let heic = false;
      let mp4 = false;
      for (let offset = 8; offset < start; offset += offset === 8 ? 8 : 4) {
        const brand = view.getUint32(offset);
        if (brand === 0x61766966 || brand === 0x61766973) return 'image/avif';
        if (
          [0x68656963, 0x68656978, 0x6865696d, 0x68656973, 0x68657663, 0x68657678].includes(brand)
        )
          heic = true; // heic, heix, heim, heis, hevc, hevx
        if (
          [
            0x69736f6d, 0x69736f32, 0x69736f35, 0x69736f36, 0x6d703431, 0x6d703432, 0x61766331,
            0x4d345620,
          ].includes(brand)
        )
          mp4 = true; // isom, iso2, iso5, iso6, mp41, mp42, avc1, M4V
      }
      if (heic) return 'image/heic';
      const major = view.getUint32(8);
      if (mp4 && major !== 0x4d344120 && major !== 0x71742020) return mp4PreviewMediaType;
    }
  }
  const end = Math.min(filePreviewHeaderBytes, bytes.byteLength);
  let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (at < end && [0x09, 0x0a, 0x0d, 0x20].includes(bytes[at]!)) at++;
  if (
    at + 8 <= end &&
    view.getUint32(at) === 0x25504446 &&
    bytes[at + 4] === 0x2d &&
    (bytes[at + 5] === 0x31 || bytes[at + 5] === 0x32) &&
    bytes[at + 6] === 0x2e &&
    bytes[at + 7]! >= 0x30 &&
    bytes[at + 7]! <= 0x39
  )
    return pdfPreviewMediaType;
  return undefined;
}

/** Recognize an XML SVG root within a bounded prefix, without following XML resources. */
export function hasSvgPreviewRoot(bytes: Uint8Array) {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  try {
    let text = new TextDecoder(encoding, { fatal: true })
      .decode(bytes, { stream: true })
      .trimStart();
    if (text.startsWith('<?xml')) {
      const end = text.indexOf('?>');
      if (end === -1) return false;
      text = text.slice(end + 2).trimStart();
    }
    while (text.startsWith('<!--')) {
      const end = text.indexOf('-->');
      if (end === -1) return false;
      text = text.slice(end + 3).trimStart();
    }
    // The complete XML still goes through the isolated codec.
    return /^<svg(?=[\s/>])/u.test(text) || /^<!DOCTYPE\s+svg\b/u.test(text);
  } catch {
    return false;
  }
}

/** Interpret the ordinary ZIP footer without expanding entries. The input may be only the tail. */
export function previewZipDirectory(tail: Uint8Array, fileSize = tail.byteLength) {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const floor = Math.max(0, view.byteLength - zipFooterBytes);
  let end = view.byteLength - 4;
  while (end >= floor && view.getUint32(end, true) !== 0x06054b50) end--;
  if (
    end < floor ||
    end + 22 > view.byteLength ||
    end + 22 + view.getUint16(end + 20, true) !== view.byteLength ||
    view.getUint32(end + 4, true) !== 0
  )
    return undefined;
  const count = view.getUint16(end + 10, true);
  const offset = view.getUint32(end + 16, true);
  const size = view.getUint32(end + 12, true);
  if (
    count * 46 > size ||
    (!count && size !== 0) ||
    count !== view.getUint16(end + 8, true) ||
    offset + size !== fileSize - tail.byteLength + end
  )
    return undefined;
  return { count, offset, size };
}

export const zipDirectoryEntryBytes = 46;
export const officePartNameLimit = 'ppt/presentation.xml'.length;

export function previewZipDirectoryEntry(data: Uint8Array, offset = 0) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (
    offset + zipDirectoryEntryBytes > view.byteLength ||
    view.getUint32(offset, true) !== 0x02014b50
  )
    return undefined;
  const nameLength = view.getUint16(offset + 28, true);
  const length =
    zipDirectoryEntryBytes +
    nameLength +
    view.getUint16(offset + 30, true) +
    view.getUint16(offset + 32, true);
  return { nameLength, length };
}

export function officeTypeFromZipParts(members: ReadonlySet<string>) {
  if (!members.has('[Content_Types].xml') || !members.has('_rels/.rels')) return undefined;
  const kinds = [
    members.has('word/document.xml') && officePreviewMediaTypes.word,
    members.has('xl/workbook.xml') && officePreviewMediaTypes.excel,
    members.has('ppt/presentation.xml') && officePreviewMediaTypes.powerpoint,
  ].filter(Boolean);
  return kinds.length === 1 ? kinds[0] || undefined : undefined;
}

export function officeTypeFromZipDirectory(directory: Uint8Array, count: number) {
  const decoder = new TextDecoder();
  const members = new Set<string>();
  let offset = 0;
  for (let index = 0; index < count; index++) {
    const entry = previewZipDirectoryEntry(directory, offset);
    if (!entry || offset + entry.length > directory.byteLength) return undefined;
    const start = offset + zipDirectoryEntryBytes;
    if (entry.nameLength <= officePartNameLimit)
      members.add(decoder.decode(directory.subarray(start, start + entry.nameLength)));
    offset += entry.length;
  }
  if (offset !== directory.byteLength) return undefined;
  return officeTypeFromZipParts(members);
}

/** Read only the footer and a sliding window of the central directory. */
export async function readOfficeParts(
  read: (length: number, position: number) => Promise<Uint8Array>,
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
  const decoder = new TextDecoder();
  const members = new Set<string>();
  let cursor = directory.offset;
  for (let i = 0; i < directory.count; i++) {
    signal.throwIfAborted();
    const header = await directoryBytes(cursor, zipDirectoryEntryBytes);
    const entry = previewZipDirectoryEntry(header);
    if (!entry || cursor + entry.length > end) throw Error('preview_office_archive_invalid');
    if (entry.nameLength <= officePartNameLimit)
      members.add(
        decoder.decode(await directoryBytes(cursor + zipDirectoryEntryBytes, entry.nameLength)),
      );
    cursor += entry.length;
  }
  if (cursor !== end) throw Error('preview_office_archive_invalid');
  return members;
}

export const textPreviewByteLimit = 2 * 1024 * 1024;

export function isReadablePreviewText(text: string) {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return false;
  }
  return true;
}

export function previewUtf8(bytes: Uint8Array): string | undefined {
  try {
    const encoding =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : 'utf-8';
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return isReadablePreviewText(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

export function textPreviewMediaType(text: string, name: string) {
  if (/^[\s]*[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return 'application/json';
    } catch {}
  }
  if (
    /\.(?:md|mdown|markdown)$/i.test(name) ||
    /^ {0,3}#{1,6}[ \t]+\S/m.test(text) ||
    /^ {0,3}(?:```|~~~)[^\n]*\n[\s\S]+?^ {0,3}(?:```|~~~)/m.test(text)
  )
    return 'text/markdown';
  return 'text/plain';
}
