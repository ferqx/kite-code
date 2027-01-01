import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isReadablePreviewText } from '@kite-ai/trajectory';
import { fileIdentity } from './file-preview-range';
import { nativeText } from './native-copy';
import { escapePreviewText, previewDocument } from './static-file-preview';

const pageBytes = 256 * 1024;
const lineLookAhead = 1024;
const rowsPerPage = 200;
const cellsPerPage = 10_000;
type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be';

function decode(bytes: Uint8Array, encoding: Encoding) {
  try {
    const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
    return isReadablePreviewText(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

function readRows(text: string, separator: string, eof: boolean) {
  let cursor = 0;
  let consumed = 0;
  let cells = 0;
  const rows: string[][] = [];
  while (cursor < text.length && rows.length < rowsPerPage) {
    const row: string[] = [];
    for (;;) {
      const start = cursor;
      if (text[cursor] === '"') {
        let quote = text.indexOf('"', cursor + 1);
        while (quote !== -1 && text[quote + 1] === '"') quote = text.indexOf('"', quote + 2);
        if (quote === -1) return { rows, consumed, invalid: eof };
        row.push(text.slice(start + 1, quote).replaceAll('""', '"'));
        cursor = quote + 1;
      } else {
        while (
          cursor < text.length &&
          text[cursor] !== separator &&
          text[cursor] !== '\r' &&
          text[cursor] !== '\n'
        )
          cursor++;
        row.push(text.slice(start, cursor));
      }
      if (cells + row.length > cellsPerPage) return { rows, consumed, invalid: false };
      const next = text[cursor];
      if (next === separator) {
        cursor++;
        continue;
      }
      if (next === undefined && !eof) return { rows, consumed, invalid: false };
      if (next === '\r') {
        if (cursor + 1 === text.length && !eof) return { rows, consumed, invalid: false };
        cursor += text[cursor + 1] === '\n' ? 2 : 1;
      } else if (next === '\n') {
        cursor++;
      } else if (next !== undefined) {
        return { rows, consumed, invalid: true };
      }
      rows.push(row);
      cells += row.length;
      consumed = cursor;
      break;
    }
  }
  return { rows, consumed, invalid: false };
}

export function delimitedPreviewType(name: string, mediaType: string) {
  if (/\.tsv$/i.test(name) || mediaType === 'text/tab-separated-values')
    return 'text/tab-separated-values';
  if (/\.csv$/i.test(name) || mediaType === 'text/csv') return 'text/csv';
  return undefined;
}

/** Only generated navigation can access these bounded windows of the admitted snapshot. */
export async function createPagedTextPreview(
  path: string,
  size: number,
  tableType?: string,
  expectedIdentity?: string,
) {
  async function read(position: number, length: number) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const verify = async () => {
        if (
          expectedIdentity &&
          fileIdentity(await file.stat({ bigint: true })) !== expectedIdentity
        )
          throw Error('local_preview_changed');
      };
      await verify();
      const bytes = Buffer.alloc(length);
      let offset = 0;
      while (offset < length) {
        const { bytesRead } = await file.read(bytes, offset, length - offset, position + offset);
        if (!bytesRead) throw Error('preview_integrity_failed');
        offset += bytesRead;
      }
      await verify();
      return bytes;
    } finally {
      await file.close();
    }
  }
  const header = await read(0, Math.min(3, size));
  let encoding: Encoding = 'utf-8';
  let start = 0;
  if (header[0] === 0xff && header[1] === 0xfe) {
    encoding = 'utf-16le';
    start = 2;
  } else if (header[0] === 0xfe && header[1] === 0xff) {
    encoding = 'utf-16be';
    start = 2;
  } else if (header[0] === 0xef && header[1] === 0xbb && header[2] === 0xbf) {
    start = 3;
  }
  const separator =
    tableType === 'text/tab-separated-values' ? '\t' : tableType === 'text/csv' ? ',' : undefined;
  const total = Math.max(1, Math.ceil((size - start) / pageBytes));
  const tableOffsets: number[] = [start];
  const initial = separator ? 'table-0.html' : 'text-0.html';
  const entryPattern = /^(text|table)-(0|[1-9]\d*)\.html$/;
  const allows = (entry: string) => {
    const match = entryPattern.exec(entry);
    return !!match && Number(match[2]) < (match[1] === 'text' ? total : tableOffsets.length);
  };
  async function window(position: number, end: number, alignedStart = true) {
    const lookAhead = alignedStart ? lineLookAhead + 4 : 4;
    const bytes = await read(position, Math.min(size, end + lookAhead) - position);
    const align = (at: number) => {
      if (position + at >= size) return size - position;
      if (encoding === 'utf-8') {
        const limit = Math.min(at + 3, bytes.length);
        while (at < limit && (bytes[at]! & 0xc0) === 0x80) at++;
      } else if (at + 1 < bytes.length) {
        const code = encoding === 'utf-16le' ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at);
        if (code >= 0xdc00 && code <= 0xdfff) at += 2;
      }
      return at;
    };
    const lineBoundary = (offset: number) => {
      const at = align(offset);
      if (!alignedStart || size - (position + at) < lineLookAhead) return at;
      const stride = encoding === 'utf-8' ? 1 : 2;
      for (let index = at; index + stride <= at + lineLookAhead; index += stride) {
        const code =
          encoding === 'utf-8'
            ? bytes[index]
            : encoding === 'utf-16le'
              ? bytes.readUInt16LE(index)
              : bytes.readUInt16BE(index);
        if (code === 10) return index + stride;
      }
      return at;
    };
    const last = lineBoundary(end - position);
    const text = decode(
      bytes.subarray(alignedStart && position > start ? lineBoundary(0) : 0, last),
      encoding,
    );
    return { text, eof: position + last >= size };
  }
  // Find the end of a long record without materializing a giant cell or
  // treating line breaks inside a quoted field as record boundaries.
  async function nextRecord(position: number, separator: string) {
    let state: 'start' | 'quoted' | 'afterQuote' | 'plain' = 'start';
    let cr = false;
    while (position < size) {
      const { text, eof } = await window(position, Math.min(size, position + pageBytes), false);
      if (!text) return;
      const at = (index: number) =>
        position + (encoding === 'utf-8' ? Buffer.byteLength(text.slice(0, index)) : 2 * index);
      for (let i = 0; i < text.length; i++) {
        const char = text[i]!;
        if (cr) return at(i + Number(char === '\n'));
        if (state === 'quoted') {
          if (char === '"') state = 'afterQuote';
        } else if (char === '\r') cr = true;
        else if (char === '\n') return at(i + 1);
        else if (char === separator) state = 'start';
        else if (char === '"' && state !== 'plain') state = 'quoted';
        else if (state === 'afterQuote') return;
        else state = 'plain';
      }
      if (eof) return state === 'quoted' ? undefined : size;
      position = at(text.length);
    }
    return;
  }
  const navigation = (links: string[], position: string) =>
    `<nav class="preview-pages" aria-label="${nativeText('filePreviewNavigation')}">${links.join('')}<span>${position}</span></nav>`;
  const link = (entry: string, title: string) => `<a href="${entry}">${title}</a>`;
  const pageLink = (entry: string | undefined, title: string) =>
    entry ? link(entry, title) : `<span aria-disabled="true">${title}</span>`;
  async function render(entry: string) {
    const match = entryPattern.exec(entry);
    if (!match || !allows(entry)) throw Error('preview_format_unavailable');
    const index = Number(match[2]);
    if (match[1] === 'text') {
      const position = start + index * pageBytes;
      const { text } = await window(position, Math.min(size, position + pageBytes));
      if (text === undefined && !index) throw Error('preview_text_encoding_unavailable');
      const links = [
        ...(total > 1
          ? [
              pageLink(
                index > 0 ? `text-${index - 1}.html` : undefined,
                nativeText('previousSection'),
              ),
              pageLink(
                index < total - 1 ? `text-${index + 1}.html` : undefined,
                nativeText('nextSection'),
              ),
            ]
          : []),
        ...(index < total - 1
          ? [link(`text-${total - 1}.html#preview-end`, nativeText('end'))]
          : []),
        ...(index > 1 ? [link('text-0.html', nativeText('start'))] : []),
        ...(separator ? [link('table-0.html', nativeText('table'))] : []),
      ];
      return previewDocument(
        navigation(links, nativeText('sourceSection', { n: index + 1, total })) +
          (text === undefined
            ? `<p>${nativeText('couldNotDecodeThisSectionUsingTheFile')}</p>`
            : `<pre>${escapePreviewText(text)}</pre>`) +
          '<span id="preview-end"></span>',
      );
    }
    const position = tableOffsets[index]!;
    const { text, eof } = await window(position, Math.min(size, position + pageBytes), false);
    if (text === undefined && !index) throw Error('preview_text_encoding_unavailable');
    const result = text === undefined ? undefined : readRows(text, separator!, eof);
    const sourceEntry = `text-${Math.min(total - 1, Math.floor((position - start) / pageBytes))}.html`;
    const consumed = result?.consumed ?? 0;
    const oversizedEnd =
      !consumed && result && !result.invalid && position < size
        ? await nextRecord(position, separator!)
        : undefined;
    const next =
      oversizedEnd ??
      position +
        (encoding === 'utf-8' ? Buffer.byteLength(text?.slice(0, consumed) ?? '') : 2 * consumed);
    const more = next > position && next < size;
    if (more && tableOffsets.length === index + 1) tableOffsets.push(next);
    const nextPage = `table-${index + 1}.html`;
    const links = [
      ...(index > 0 || more
        ? [
            pageLink(index > 0 ? `table-${index - 1}.html` : undefined, nativeText('previousPage')),
            pageLink(more && allows(nextPage) ? nextPage : undefined, nativeText('nextPage')),
          ]
        : []),
      link(sourceEntry, nativeText('source')),
    ];
    const cells = (result?.rows ?? [])
      .map((row) => `<tr>${row.map((cell) => `<td>${escapePreviewText(cell)}</td>`).join('')}</tr>`)
      .join('');
    return previewDocument(
      navigation(links, nativeText('tablePage', { n: index + 1 })) +
        (cells
          ? `<div class="table-scroll"><table aria-label="${nativeText('fileData')}"><tbody>${cells}</tbody></table></div>`
          : '') +
        (size === start
          ? `<p>${nativeText('emptyFile')}</p>`
          : oversizedEnd
            ? '<p>… ' + link(sourceEntry, nativeText('source')) + '</p>'
            : result?.invalid || !consumed
              ? `<p>${nativeText('cannotContinueInTableViewOpenTheSource')}</p>`
              : ''),
      'table',
    );
  }
  return { initial, allows, render };
}
