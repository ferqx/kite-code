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
import { markdownPreview, previewUtf8 } from '../../electron/static-file-preview';
import { filePreviewFormat } from '../../src/file-preview-format';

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
    for (const name of ['x.ts', 'x.svg', 'x.xml', 'x.html', 'x.json'])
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
});
