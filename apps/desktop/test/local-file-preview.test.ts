import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  access,
  link,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { savePreviewOriginal } from '../electron/file-preview-actions';
import { LocalFilePreview } from '../electron/local-file-preview';

async function fixture(run: (root: string, path: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'kite-local-handle-test-'));
  const path = join(root, 'source.md');
  try {
    await writeFile(path, 'original');
    await run(root, path);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test('two PPTX editors cannot overwrite a newer version and repeated saves advance the baseline', async () =>
  fixture(async (root) => {
    const path = join(root, 'deck.pptx');
    const make = (title: string) =>
      new JSZip()
        .file('[Content_Types].xml', '<Types/>')
        .file('_rels/.rels', '<Relationships/>')
        .file('ppt/presentation.xml', title)
        .generateAsync({ type: 'nodebuffer' });
    const first = await make('one'),
      second = await make('two'),
      third = await make('three');
    await writeFile(path, first);
    const hash = createHash('sha256').update(first).digest('hex');
    let revoked = false;
    const openDeck = () =>
      LocalFilePreview.create(
        async (use) => {
          if (revoked) throw Error('revoked');
          await use(path);
        },
        () => {},
      );
    const owner = await openDeck(),
      other = await openDeck();
    const main = new AbortController();
    const save = owner.startSlideSession(main.signal, hash).saveOriginal!;
    const stale = other.startSlideSession(new AbortController().signal, hash).saveOriginal!;
    revoked = true;
    await expect(save(second, () => {})).rejects.toThrow('revoked');
    revoked = false;
    expect((await readFile(path)).equals(first)).toBe(true);
    await save(second, () => {});
    await expect(stale(third, () => {})).rejects.toThrow('local_preview_changed');
    expect(await owner.read()).toEqual(second);
    await save(third, () => {});
    expect(await owner.read()).toEqual(third);
    main.abort();
    await expect(save(first, () => {})).rejects.toThrow();
    expect((await readFile(path)).equals(third)).toBe(true);
  }));
test('PPTX canvas keeps its snapshot if the source changes and export never targets the source', async () =>
  fixture(async (root) => {
    const path = join(root, 'deck.pptx');
    await writeFile(path, 'original');
    let revoked = false;
    const file = await LocalFilePreview.create(
      async (consume) => {
        if (revoked) throw Error('revoked');
        await consume(path);
      },
      () => {},
    );
    const session = new AbortController();
    const { checkDestination } = file.startSlideSession(
      session.signal,
      createHash('sha256').update('original').digest('hex'),
    );
    expect(() => checkDestination(path)).toThrow('invalid_path');
    checkDestination(join(root, 'copy.pptx'));
    revoked = true;
    await expect(file.verifyCanvasAccess()).rejects.toThrow('revoked');
    revoked = false;
    await writeFile(path, 'external');
    await file.verifyCanvasAccess();
    expect(() => checkDestination(path)).toThrow('invalid_path');
    expect(await readFile(path, 'utf8')).toBe('external');
    session.abort();
    expect(() => file.checkCanvas()).toThrow('local_preview_changed');
    expect(() => checkDestination(join(root, 'copy.pptx'))).toThrow();
  }));
test('local handle reauthorizes reads, materializes only snapshot, and release revokes', async () =>
  fixture(async (root, path) => {
    let calls = 0;
    const handle = await LocalFilePreview.create(
      async (consume) => {
        calls++;
        await consume(path);
      },
      () => {},
    );
    const result = await handle.materialize(join(root, 'snapshot'));
    expect(result.name).toBe('source.md');
    expect(await readFile(join(root, 'snapshot'), 'utf8')).toBe('original');
    expect(calls).toBe(3);
    expect('target' in result).toBe(false);
    expect('fileId' in result).toBe(false);
    handle.release();
    await expect(handle.read()).rejects.toThrow('local_preview_released');
  }));
test('local image snapshots identify the encoded format independently of the file extension', async () =>
  fixture(async (root) => {
    const path = join(root, '打印版.jpg');
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQYlWMwaDhCEDGMKgIAdFiLgYhdPEUAAAAASUVORK5CYII=',
      'base64',
    );
    await writeFile(path, png);
    const handle = await LocalFilePreview.create(
      async (consume) => consume(path),
      () => {},
    );
    const snapshot = join(root, 'snapshot');
    expect(await handle.materialize(snapshot)).toMatchObject({
      name: '打印版.jpg',
      mediaType: 'image/png',
    });
    expect(await readFile(snapshot)).toEqual(png);
    expect(await readFile(path)).toEqual(png);
  }));
test('scope loss and permission revocation reject before source is delivered', async () =>
  fixture(async (_root, path) => {
    let scope = true,
      allowed = true;
    const handle = await LocalFilePreview.create(
      async (consume) => {
        if (!allowed) throw Error('permission_revoked');
        await consume(path);
      },
      () => {
        if (!scope) throw Error('scope_changed');
      },
    );
    allowed = false;
    await expect(handle.read()).rejects.toThrow('permission_revoked');
    await expect(handle.verifyAccess()).rejects.toThrow('permission_revoked');
    allowed = true;
    scope = false;
    await expect(handle.read()).rejects.toThrow('scope_changed');
  }));
test('file replacement, mutation, and substituted authorized path invalidate handle', async () =>
  fixture(async (root, path) => {
    let authorized = path;
    const create = () =>
      LocalFilePreview.create(
        async (consume) => consume(authorized),
        () => {},
      );
    const original = await create();
    await rename(path, join(root, 'old'));
    await writeFile(path, 'original');
    await expect(original.read()).rejects.toThrow('local_preview_changed');
    const changed = await create();
    await writeFile(path, 'modified');
    await expect(changed.read()).rejects.toThrow('local_preview_changed');
    const redirected = await create();
    authorized = join(root, 'old');
    await expect(redirected.read()).rejects.toThrow('local_preview_changed');
  }));
test('symlink replacement and release during authorization cannot deliver bytes', async () =>
  fixture(async (root, path) => {
    const handle = await LocalFilePreview.create(
      async (consume) => consume(path),
      () => {},
    );
    await rename(path, join(root, 'old'));
    await symlink(join(root, 'old'), path);
    await expect(handle.read()).rejects.toThrow();
    let revoke: (() => void) | undefined;
    const late = await LocalFilePreview.create(
      async (consume) => {
        revoke?.();
        await consume(join(root, 'old'));
      },
      () => {},
    );
    revoke = () => late.release();
    await expect(late.read()).rejects.toThrow('local_preview_released');
  }));

test('PDF receives only authorized bytes and rechecks revoked access after rendering', async () =>
  fixture(async (_root, path) => {
    let allowed = true;
    const handle = await LocalFilePreview.create(
      async (consume) => {
        if (!allowed) throw Error('permission_revoked');
        await consume(path);
      },
      () => {},
    );
    await expect(
      handle.renderPdf(1, new AbortController().signal, async (bytes, hash, page) => {
        expect(Buffer.from(bytes).toString()).toBe('original');
        expect(hash).toHaveLength(64);
        expect(page).toBe(1);
        allowed = false;
        return { data: 'PNG', totalPages: 1 };
      }),
    ).rejects.toThrow('permission_revoked');
  }));

test('Main-only original reference verifies source hash and never creates output identity', async () =>
  fixture(async (_root, path) => {
    const { createHash } = await import('node:crypto');
    const handle = await LocalFilePreview.create(
      async (consume) => consume(path),
      () => {},
    );
    const hash = createHash('sha256').update('original').digest('hex');
    expect(await handle.reference(hash)).toEqual({ path, name: 'source.md', sourceHash: hash });
    await expect(handle.reference('0'.repeat(64))).rejects.toThrow('local_preview_changed');
    handle.release();
    await expect(handle.reference(hash)).rejects.toThrow('local_preview_released');
  }));

test(
  'large snapshots stream and PDFs can use the authorized range source',
  async () =>
    fixture(async (root) => {
      const path = join(root, 'large.unrecognized');
      const file = await open(path, 'wx');
      await file.write(Buffer.from('89504e470d0a1a0a', 'hex'));
      await file.truncate(65 * 1024 * 1024);
      await file.close();
      const handle = await LocalFilePreview.create(
        async (consume) => consume(path),
        () => {},
      );
      const output = join(root, 'large-snapshot');
      const result = await handle.materialize(output);
      expect(result.size).toBe(String(65 * 1024 * 1024));
      const { createHash } = await import('node:crypto');
      const { createReadStream } = await import('node:fs');
      const hashFile = async (name: string) => {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(name)) hash.update(chunk);
        return hash.digest('hex');
      };
      expect(await hashFile(output)).toBe(await hashFile(path));
      expect(result.sourceHash).toBe(await hashFile(path));
      await expect(handle.read()).rejects.toThrow('local_preview_unavailable');
      const pdfPath = join(root, 'large.png');
      const pdf = await open(pdfPath, 'wx');
      await pdf.write('%PDF-1.7');
      await pdf.truncate(65 * 1024 * 1024);
      await pdf.close();
      const pdfHandle = await LocalFilePreview.create(
        async (consume) => consume(pdfPath),
        () => {},
      );
      const pdfPreview = join(root, 'pdf-preview');
      expect((await pdfHandle.rangeSource())?.path).toBe(pdfPath);
      expect((await pdfHandle.materialize(pdfPreview)).sourceHash).toBe(await hashFile(pdfPath));
      const saved = join(root, 'saved.pdf');
      await savePreviewOriginal(
        pdfHandle,
        async () => saved,
        () => {},
      );
      expect(await hashFile(saved)).toBe(await hashFile(pdfPath));
    }),
  15_000,
);

test('Save As leaves the original intact and aborts on cancel or revoked access', async () =>
  fixture(async (root, path) => {
    const alias = join(root, 'alias.md');
    await link(path, alias);
    const handle = await LocalFilePreview.create(
      async (consume) => consume(path),
      () => {},
    );
    await expect(
      savePreviewOriginal(
        handle,
        async () => path,
        () => {},
      ),
    ).rejects.toThrow('preview_save_original');
    await expect(
      savePreviewOriginal(
        handle,
        async () => alias,
        () => {},
      ),
    ).rejects.toThrow('preview_save_original');
    await savePreviewOriginal(
      handle,
      async () => undefined,
      () => {},
    );
    const destination = join(root, 'export.md');
    await expect(
      savePreviewOriginal(
        handle,
        async () => {
          handle.release();
          return destination;
        },
        () => {},
      ),
    ).rejects.toThrow('local_preview_released');
    await expect(access(destination)).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe('original');
  }));

test('streaming cancellation and post-copy permission revocation remove only owned snapshots', async () =>
  fixture(async (root, path) => {
    await writeFile(path, Buffer.alloc(192 * 1024));
    const abort = new AbortController();
    let reads = 0;
    let copying = false;
    const handle = await LocalFilePreview.create(
      async (consume) => consume(path),
      () => {
        if (copying && ++reads === 4) abort.abort();
      },
    );
    copying = true;
    const canceled = join(root, 'canceled');
    await expect(handle.materialize(canceled, abort.signal)).rejects.toThrow();
    await expect(access(canceled)).rejects.toThrow();
    let allowed = true;
    let revokeAfterRead = false;
    const revoked = await LocalFilePreview.create(
      async (consume) => {
        if (!allowed) throw Error('permission_revoked');
        await consume(path);
        if (revokeAfterRead) allowed = false;
      },
      () => {},
    );
    revokeAfterRead = true;
    const rejected = join(root, 'revoked');
    await expect(revoked.materialize(rejected)).rejects.toThrow('permission_revoked');
    await expect(access(rejected)).rejects.toThrow();
    const existing = join(root, 'existing');
    await writeFile(existing, 'preserve');
    await expect(handle.materialize(existing)).rejects.toThrow();
    expect(await readFile(existing, 'utf8')).toBe('preserve');
  }));

test('a multi-gigabyte video can open at its original path without materializing a preview copy', async () =>
  fixture(async (root) => {
    const path = join(root, 'large.mp4');
    const handle = await open(path, 'wx');
    try {
      await handle.truncate(5 * 1024 ** 3);
    } finally {
      await handle.close();
    }
    const file = await LocalFilePreview.create(
      async (consume) => consume(path),
      () => {},
    );
    const destination = join(root, 'snapshot');
    const { createPreviewRangeSource, previewRangeResponse } = await import(
      '../electron/file-preview-range'
    );
    const original = (await file.rangeSource())!;
    const source = await createPreviewRangeSource(
      original.path,
      Number(original.size),
      original.identity,
    );
    const response = await previewRangeResponse(
      source,
      new Request('https://preview/video.mp4', { headers: { Range: 'bytes=-8' } }),
      new AbortController().signal,
      '',
    );
    expect(response.headers.get('content-range')).toBe('bytes 5368709112-5368709119/5368709120');
    expect((await response.arrayBuffer()).byteLength).toBe(8);
    await expect(access(destination)).rejects.toThrow();
    await file.withOriginal(async (actual) => {
      expect(actual).toBe(path);
    });
    file.release();
  }));
