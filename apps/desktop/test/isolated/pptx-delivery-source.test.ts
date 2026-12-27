import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import type { NativeCaller } from '../../electron/native-caller';
import { deliverySlideSource } from '../../electron/pptx-delivery-source';

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const deck = (title: string, document = 'ppt/presentation.xml') =>
  new JSZip()
    .file('[Content_Types].xml', '<Types/>')
    .file('_rels/.rels', '<Relationships/>')
    .file(document, title)
    .generateAsync({ type: 'nodebuffer' });

test.each([
  ['powerpoint', 'pptx', 'ppt/presentation.xml'],
  ['word', 'docx', 'word/document.xml'],
  ['excel', 'xlsx', 'xl/workbook.xml'],
] as const)('%s delivery binds only the proven file and never replaces a newer source', async (kind, extension, part) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kite-slide-origin-')));
  try {
    const info = await lstat(root, { bigint: true });
    const key = digest(JSON.stringify([root, String(info.dev), String(info.ino)]));
    const folder = join(root, 'slides');
    await mkdir(folder);
    const name = '设计 演示.' + extension;
    const original = join(folder, name),
      decoy = join(root, name);
    const bytes = await deck('initial', part),
      edited = await deck('manual', part),
      newer = await deck('agent', part);
    await writeFile(original, bytes);
    await writeFile(decoy, bytes);
    const hash = digest(bytes);
    const target = {
      sessionId: 'current',
      storeId: 'store',
      fileId: 'a'.repeat(64),
      locator: { kind: 'delivery' as const, key: 'delivery' },
    };
    const signal = new AbortController().signal;
    const expected = key + '.' + encodeURIComponent('slides/' + name);
    let proof: string | undefined = expected,
      revision = 'r1',
      sessionId = 'current';
    const protectedRoots: string[] = [];
    let latest = target.fileId;
    const caller = {
      localFileReferences: true,
      referenceProtectedRoots: protectedRoots,
      messagePreviewScope: () => ({ storeId: 'store', sessionId }),
      messageReadSnapshot: () => ({ view: { session: { workspaceId: 'project' } } }),
      client: {
        async queryOutputFiles() {
          return { items: [{ ...target, name, fileId: latest }] };
        },
        async resolveOutputFile(
          _: unknown,
          options: {
            slideOrigin?: (value: string) => void;
            outputOrigin?: (value: string) => void;
          },
        ) {
          if (proof) (kind === 'powerpoint' ? options.slideOrigin : options.outputOrigin)!(proof);
          return { summary: { name, size: String(bytes.length) }, reference: { hash } };
        },
        async getSessionExecutionRoot() {
          return { rootUri: pathToFileURL(root).href, revision };
        },
      },
    } as unknown as NativeCaller;
    const check = () => {};
    let snapshotPath = '';
    const open = () => {
      snapshotPath = join(root, crypto.randomUUID() + '.' + extension);
      return deliverySlideSource(caller, 1, target, hash, signal, check, snapshotPath, kind);
    };
    for (proof of [
      undefined,
      'b'.repeat(64) + expected.slice(64),
      key + '.' + encodeURIComponent('../' + name),
    ]) {
      await expect(open()).rejects.toThrow('local_preview_changed');
    }
    proof = expected;
    protectedRoots.push(folder);
    await expect(open()).rejects.toThrow('local_preview_changed');
    protectedRoots.pop();
    sessionId = 'different';
    await expect(open()).rejects.toThrow('local_preview_replaced');
    sessionId = target.sessionId;
    const save = (await open())!.saveOriginal!;
    revision = 'r2';
    await expect(save(edited, check)).rejects.toThrow('local_preview_changed');
    revision = 'r1';
    const live = (await open())!.saveOriginal!;
    await live(edited, check);
    expect((await readFile(original)).equals(edited)).toBe(true);
    expect((await readFile(decoy)).equals(bytes)).toBe(true);
    latest = 'b'.repeat(64);
    expect(await open()).toBeUndefined();
    latest = target.fileId;
    const reopened = await open();
    expect(reopened?.snapshot.sourceHash).toBe(digest(edited));
    expect((await readFile(snapshotPath)).equals(edited)).toBe(true);
    if (kind !== 'powerpoint') {
      latest = 'b'.repeat(64);
      await expect(reopened!.saveOriginal!(bytes, check)).rejects.toThrow('local_preview_changed');
      expect((await readFile(original)).equals(edited)).toBe(true);
      latest = target.fileId;
    }
    await reopened!.saveOriginal!(bytes, check);
    await writeFile(original, newer);
    await expect(reopened!.saveOriginal!(edited, check)).rejects.toThrow('local_preview_changed');
    expect((await readFile(original)).equals(newer)).toBe(true);
    expect((await readFile(decoy)).equals(bytes)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
