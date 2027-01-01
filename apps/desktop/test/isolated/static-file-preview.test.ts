import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { officePreviewMediaTypes, textPreviewMediaType } from '@kite-ai/trajectory';
import JSZip from 'jszip';
import { simplePdf } from '../../../../tests/fixtures/pdf';
import {
  createPreviewSnapshotTypeCache,
  previewSnapshotType,
} from '../../electron/file-preview-source';
import { createPagedTextPreview } from '../../electron/paged-text-preview';
import { markdownPreview, previewUtf8 } from '../../electron/static-file-preview';
import { createTiffFilePreview } from '../../electron/tiff-file-preview';
import { filePreviewFormat } from '../../src/file-preview-format';
import type { NativeImageDisplayResult } from '../../src/native-image-display-bridge';

describe('static file preview without document authority', () => {
  test('formats headings, lists, emphasis, code and GFM tables', () => {
    const html = markdownPreview(
      '# 标题\n\n**重点**\n\n- 第一项\n- 第二项\n\n|字段|值|\n|---|---|\n|A|1|\n\n```js\nalert(1)\n```',
    );
    for (const fragment of [
      '<h1>标题</h1>',
      '<strong>重点</strong>',
      '<ul>',
      '<li>',
      '<table>',
      '<thead><tr><th scope="col">字段</th><th scope="col">值</th></tr></thead>',
      '<tbody><tr><td>A</td><td>1</td></tr></tbody>',
      '<td>A</td>',
      '<pre><code>alert(1)',
    ])
      expect(html).toContain(fragment);
  });
  test('HTML, image URLs and links cannot create executable or external resources', () => {
    const html = markdownPreview(
      '<script>fetch("https://secret")</script>\n\n![remote](https://example.com/track)\n\n![local](file:///etc/passwd)\n\n[run](javascript:alert)\n\n[site](https://example.com)\n\n<iframe src="http://localhost"/>',
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href=');
    expect(html).not.toMatch(/<[^>]+\ssrc=/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('remote');
    expect(html).toContain('site');
  });
  test('text detection is distinct from filename classification and read errors', () => {
    expect(previewUtf8(new TextEncoder().encode('中文\n正文\t测试'))).toBe('中文\n正文\t测试');
    expect(previewUtf8(new Uint8Array([0xff, 0x80]))).toBeUndefined();
    expect(previewUtf8(new Uint8Array([0xff, 0xfe, 65, 0]))).toBe('A');
    expect(previewUtf8(new Uint8Array([65, 0, 66]))).toBeUndefined();
    expect(filePreviewFormat('photo.jpg', 'application/octet-stream')).toBe('image');
    expect(filePreviewFormat('notes.md')).toBe('markdown');
    expect(filePreviewFormat('report.pdf')).toBe('pdf');
    expect(filePreviewFormat('x.svg')).toBe('image');
    expect(filePreviewFormat('x.bin', 'image/svg+xml')).toBe('image');
    for (const name of ['x.ts', 'x.xml', 'x.html', 'x.json'])
      expect(filePreviewFormat(name)).toBe('code');
    expect(filePreviewFormat('notes.log')).toBe('text');
    expect(filePreviewFormat('file.bin')).toBe('unknown');
    expect(textPreviewMediaType('plain paragraph', 'report.pdf')).toBe('text/plain');
    expect(textPreviewMediaType('# Heading\n\nParagraph', 'notes')).toBe('text/markdown');
    expect(textPreviewMediaType('{"value":42}', 'notes.pptx')).toBe('application/json');
  });

  test('finds PDF and the Office document kind from bytes despite missing or misleading suffixes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kite-preview-type-'));
    const signal = new AbortController().signal;
    const check = async (name: string, bytes: Uint8Array, mediaType: string) => {
      const path = join(root, name);
      await writeFile(path, bytes);
      expect(await previewSnapshotType(path, bytes.length, signal)).toBe(mediaType);
    };
    try {
      await check('contract.xlsx', Buffer.from(simplePdf()), 'application/pdf');
      const code = Buffer.from('Example header: %PDF-1.4\n');
      const textPath = join(root, 'example.pdf');
      await writeFile(textPath, code);
      expect(await previewSnapshotType(textPath, code.length, signal)).toBeUndefined();
      await check(
        'numbers',
        await readFile(new URL('../fixtures/officecli/created.xlsx', import.meta.url)),
        officePreviewMediaTypes.excel,
      );
      for (const [part, name, type] of [
        ['word/document.xml', 'document.pdf', officePreviewMediaTypes.word],
        ['ppt/presentation.xml', 'slides.docx', officePreviewMediaTypes.powerpoint],
      ] as const) {
        const zip = new JSZip()
          .file('[Content_Types].xml', '<Types/>')
          .file('_rels/.rels', '<Relationships/>')
          .file(part, '<sample/>');
        // Place the central directory start outside the final 64 KiB window.
        for (let index = 0; index < 1000; index++)
          zip.file(`metadata/${'0'.repeat(64)}-${index}`, '');
        await check(name, await zip.generateAsync({ type: 'nodebuffer' }), type);
      }
      const zip = new JSZip().file('word/document.xml', 'plain ZIP payload');
      await check(
        'archive.docx',
        await zip.generateAsync({ type: 'nodebuffer' }),
        'application/zip',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('reuse requires the same verified hash and size, works for an unknown type, and never ignores abort', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kite-preview-type-cache-'));
    const path = join(root, 'report.txt');
    const signal = new AbortController().signal;
    let reads = 0;
    const detect = createPreviewSnapshotTypeCache((...args) => {
      reads++;
      return previewSnapshotType(...args);
    });
    try {
      for (const [source, type, expectedReads] of [
        ['%PDF-1.4', 'application/pdf', 1],
        ['%PDF-1.4', 'application/pdf', 1],
        ['plain123', undefined, 2],
        ['plain123', undefined, 2],
      ] as const) {
        const bytes = Buffer.from(source);
        expect(bytes.length).toBe(8);
        await writeFile(path, bytes);
        const hash = createHash('sha256').update(bytes).digest('hex');
        expect(await detect(path, bytes.length, hash, signal)).toBe(type);
        expect(reads).toBe(expectedReads);
        await expect(detect(path, bytes.length, hash, AbortSignal.abort())).rejects.toThrow();
        expect(reads).toBe(expectedReads);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('large text pages preserve UTF-8 and UTF-16 character boundaries and reach the end', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kite-preview-text-'));
    const path = join(root, 'large.log');
    try {
      for (const bytes of [
        Buffer.from(`${'a'.repeat(256 * 1024 - 1)}😀${'b'.repeat(2 * 1024 * 1024)}末尾`),
        Buffer.from(
          `\ufeff${'a'.repeat(128 * 1024 - 1)}😀${'b'.repeat(1024 * 1024)}末尾`,
          'utf16le',
        ),
      ]) {
        await writeFile(path, bytes);
        const pages = await createPagedTextPreview(path, bytes.length);
        expect(await pages.render(pages.initial)).toContain('😀</pre>');
        expect(await pages.render('text-1.html')).toContain('<pre>bbb');
        const last = /href="(text-\d+\.html)#preview-end">末尾/.exec(
          await pages.render(pages.initial),
        )?.[1];
        expect(last && (await pages.render(last))).toContain('末尾</pre>');
        expect(pages.allows('text-1.html?url=file:///test')).toBe(false);
        expect(pages.allows('text-99.html')).toBe(false);
        const many = await createPagedTextPreview(path, 1000001 * 256 * 1024);
        expect(many.allows('text-1000000.html')).toBe(true);
        expect(many.allows('text-1000001.html')).toBe(false);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('CSV pages preserve logical records, empty cells and escaped content alongside original text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kite-preview-csv-'));
    const path = join(root, 'data.csv');
    try {
      const csv = `"a,b","line\r\n""two""",\r\n${'a,b,c\r\n'.repeat(199)}end,<script>,`;
      await writeFile(path, csv);
      const pages = await createPagedTextPreview(path, Buffer.byteLength(csv), 'text/csv');
      expect(pages.allows('table-1.html')).toBe(false);
      const first = await pages.render(pages.initial);
      expect(first).toContain('<td>a,b</td><td>line\r\n&quot;two&quot;</td><td></td>');
      expect(first).toContain('href="table-1.html"');
      const second = await pages.render('table-1.html');
      expect(second).toContain('<td>end</td><td>&lt;script&gt;</td><td></td>');
      expect(second).not.toContain('<script>');
      expect(await pages.render('text-0.html')).toContain('end,&lt;script&gt;,');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('ordinary and empty ZIP snapshots remain classified as binary archives', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kite-preview-zip-'));
    const path = join(root, 'archive.bin');
    const signal = new AbortController().signal;
    try {
      const zip = new JSZip().file('<notes>.txt', 'Hello');
      const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      await writeFile(path, bytes);
      expect(await previewSnapshotType(path, bytes.length, signal)).toBe('application/zip');
      const empty = await new JSZip().generateAsync({ type: 'nodebuffer' });
      await writeFile(path, empty);
      expect(await previewSnapshotType(path, empty.length, signal)).toBe('application/zip');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('TIFF ignores superseded page reads and retries a failed page within the same preview', async () => {
    const source = new AbortController();
    const started = Promise.withResolvers<void>();
    let lastPageAttempts = 0;
    const display = (index: number): NativeImageDisplayResult => ({
      bytes: Uint8Array.of(index),
      mimeType: 'image/webp',
      width: 10,
      height: 10,
      sourceWidth: 10,
      sourceHeight: 10,
      animated: false,
      frame: 'static',
      page: { index, count: 1001 },
    });
    const preview = createTiffFilePreview(display(1), source.signal, async (page, signal) => {
      if (page === 2) {
        started.resolve();
        await new Promise<void>((_, reject) => {
          if (signal.aborted) reject(signal.reason);
          else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      if (++lastPageAttempts === 1) throw Error('fixture_read_failed');
      return display(page);
    });
    const cancelled = preview.read('tiff-2.html', source.signal).then(
      () => false,
      () => true,
    );
    await started.promise;
    expect((await preview.read('tiff-3.html', source.signal)).html).toContain('此页预览失败');
    expect(await cancelled).toBe(true);
    expect(preview.allows('tiff-2.webp')).toBe(false);
    expect((await preview.read('tiff-3.html', source.signal)).html).toContain('第 3 / 1001 页');
    expect((await preview.read('tiff-3.webp', source.signal)).bytes).toEqual(Uint8Array.of(3));
    expect(preview.allows('tiff-1001.html')).toBe(true);
    expect(preview.allows('tiff-1002.html')).toBe(false);
    source.abort();
    await expect(preview.read('tiff-1.html', source.signal)).rejects.toThrow();
  });
});

test('an oversized multiline CSV record preserves navigation to the following record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kite-long-csv-'));
  try {
    const path = join(root, 'long.csv');
    const csv = '"' + '雪'.repeat(100000) + '\nembedded,""quoted""",42\r\nEND_MARKER,7';
    await writeFile(path, csv);
    const pages = await createPagedTextPreview(path, Buffer.byteLength(csv), 'text/csv');
    expect(await pages.render(pages.initial)).toContain('href="table-1.html"');
    expect(await pages.render('table-1.html')).toContain('<td>END_MARKER</td>');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
