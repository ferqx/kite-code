import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import * as formats from '@kite-ai/trajectory';
import { JSDOM } from 'jsdom';
import { createPreviewSnapshotTypeCache } from '../../electron/file-preview-source';
import {
  imageDisplayDocument,
  imageDisplayReadingEdge,
} from '../../electron/image-display-document';
import { imageDisplayViewportScript } from '../../electron/image-display-viewport';
import { LocalFilePreview } from '../../electron/local-file-preview';
import type { NativeOutputPreview } from '../../electron/output-preview';
import { createTiffFilePreview } from '../../electron/tiff-file-preview';
import { validateImageZoom } from '../../src/image-zoom';
import {
  isNativeImageDisplayMediaType,
  nativeImageDisplayOutputByteLimit,
} from '../../src/native-image-display-bridge';

function png(width: number, height: number) {
  const chunk = (name: string, data: Buffer) => {
    const bytes = Buffer.concat([Buffer.from(name), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(bytes));
    return Buffer.concat([length, bytes, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Production open/control code, actual PNG files and hosted DOM script, controlled Electron ports. */
function fixture() {
  let respond: ((request: Request) => Promise<Response>) | undefined;
  let dom: JSDOM | undefined;
  const documents: string[] = [];
  class View {
    webContents = {
      isDestroyed: () => false,
      once() {},
      on() {},
      setWindowOpenHandler() {},
      close() {
        dom?.window.close();
        dom = undefined;
      },
      async loadURL(url: string) {
        const response = await respond!(new Request(url));
        if (!response.ok) throw Error('fixture_manifest_read_failed');
        const html = await response.text();
        documents.push(html);
        dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
        Object.defineProperty(dom.window, 'innerWidth', { value: 400 });
        dom.window.scrollTo = () => {};
      },
      async executeJavaScriptInIsolatedWorld(_world: number, scripts: { code: string }[]) {
        return dom!.window.eval(scripts[0]!.code);
      },
    };
    setVisible() {}
  }
  const source = readFileSync(
    resolve(import.meta.dir, '../../electron/output-preview.ts'),
    'utf8',
  ).replace(/^import[\s\S]*?;\r?\n/gm, '');
  const compiled = new Bun.Transpiler({ loader: 'ts' })
    .transformSync(source)
    .replace(/^export /gm, '');
  const deps = {
    ...formats,
    createHash,
    randomUUID,
    createReadStream,
    mkdtemp,
    readFile,
    rm,
    writeFile,
    tmpdir,
    join,
    createPreviewSnapshotTypeCache,
    createTiffFilePreview,
    imageDisplayDocument,
    imageDisplayReadingEdge,
    imageDisplayViewportScript,
    isNativeImageDisplayMediaType,
    nativeImageDisplayOutputByteLimit,
    validateImageZoom,
    delimitedPreviewType: () => undefined,
    screen: { getDisplayMatching: () => ({ scaleFactor: 1 }) },
    async renderImageDisplay(input: { source: { path: string }; mediaType: string }) {
      let bytes = await readFile(input.source.path);
      if (input.mediaType === 'image/svg+xml') {
        if (!bytes.toString().includes('<svg')) throw Error('preview_format_unavailable');
        bytes = png(1600, 200);
      }
      if (input.mediaType === 'image/tiff') bytes = png(800, 200);
      const sourceWidth = bytes.readUInt32BE(16),
        sourceHeight = bytes.readUInt32BE(20);
      return {
        bytes,
        sourceWidth,
        sourceHeight,
        width: sourceWidth,
        height: sourceHeight,
        mimeType: 'image/png',
        animated: false,
        ...(input.mediaType === 'image/tiff' ? { page: { index: 1, count: 2 } } : {}),
      };
    },
    createImageDisplayRegionResource: () => ({ accepts: () => false }),
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        on() {},
        webRequest: { onBeforeRequest() {} },
        protocol: {
          async handle(_scheme: string, handler: typeof respond) {
            respond = handler;
          },
        },
      }),
    },
    WebContentsView: View,
    officeInteractionWorld: 1004,
    getNativeRootView: () => undefined,
    watchNativeContentWindow: () => () => {},
    addNativeWindowView() {},
    escapePreviewText: (text: string) => text,
    previewDocument: (body: string) => `<!DOCTYPE html><body>${body}</body>`,
  };
  const names = Object.keys(deps);
  const Class = new Function(...names, `${compiled}; return NativeOutputPreview;`)(
    ...Object.values(deps),
  ) as new () => NativeOutputPreview;
  const preview = new Class();
  const window = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    getContentSize: () => [800, 600],
    isVisible: () => true,
    isMinimized: () => false,
    webContents: { getZoomFactor: () => 1 },
    contentView: { removeChildView() {} },
  } as unknown as Parameters<NativeOutputPreview['open']>[0]['window'];
  return { preview, window, documents };
}

test('actual admitted local and generated same-name bitmap previews share hosted zoom and reject stale scopes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kite-image-controls-'));
  const f = fixture();
  try {
    await mkdir(join(root, 'local'));
    await mkdir(join(root, 'generated'));
    const localPath = join(root, 'local', 'same.png'),
      outputPath = join(root, 'generated', 'same.png');
    await writeFile(localPath, png(1600, 200));
    await writeFile(outputPath, png(800, 200));
    let authorized = true;
    const local = await LocalFilePreview.create(
      async (consume) => consume(localPath),
      () => {
        if (!authorized) throw Error('scope_changed');
      },
    );
    const bounds = { x: 0, y: 0, width: 400, height: 300 };
    const target = {
      storeId: 'store',
      sessionId: 'session',
      fileId: 'same-id',
      locator: { kind: 'delivery' as const, key: 'same.png' },
    };
    const openOutput = () =>
      f.preview.open({
        id: 'out-preview',
        generation: 1,
        window: f.window,
        bounds,
        target,
        check: () => {},
        materialize: async (path) => {
          const bytes = await readFile(outputPath);
          await writeFile(path, bytes);
          return { name: 'same.png', mediaType: 'image/png', size: String(bytes.length) };
        },
      });
    const openLocal = () =>
      f.preview.open({
        id: 'local-preview',
        generation: 1,
        window: f.window,
        bounds,
        localHandleId: local.id,
        check: () => local.check(),
        materialize: (path, signal) => local.materialize(path, signal),
      });
    const output = await openOutput();
    expect(output).toMatchObject({ status: 'ready', mediaType: 'image/png', imageZoom: true });
    expect(f.documents.at(-1)).not.toContain('id="image-zoom"');
    expect(
      await f.preview.control('out-preview', 1, { kind: 'image-zoom', value: 'state' }),
    ).toMatchObject({ kind: 'outputs.preview.imageZoom', zoom: { fit: true, scale: 0.5 } });
    expect(
      await f.preview.control('out-preview', 1, { kind: 'image-zoom', value: '1' }),
    ).toMatchObject({ zoom: { fit: false, scale: 1 } });
    const result = await openLocal();
    expect(result).toMatchObject({ status: 'ready', mediaType: 'image/png', imageZoom: true });
    expect(f.documents.at(-1)).not.toContain('id="image-zoom"');
    expect(f.preview.isLocal('local-preview', 1)).toBe(true);
    await expect(
      f.preview.control('out-preview', 1, { kind: 'image-zoom', value: 'fit' }),
    ).rejects.toThrow('preview_replaced');
    await expect(
      f.preview.control('local-preview', 2, { kind: 'image-zoom', value: 'fit' }),
    ).rejects.toThrow('preview_replaced');
    expect(
      await f.preview.control('local-preview', 1, { kind: 'image-zoom', value: '1' }),
    ).toMatchObject({ zoom: { fit: false, scale: 1 } });
    expect(
      await f.preview.control('local-preview', 1, { kind: 'image-zoom', value: 'fit' }),
    ).toMatchObject({ zoom: { fit: true, scale: 0.25 } });
    authorized = false;
    await expect(
      f.preview.control('local-preview', 1, { kind: 'image-zoom', value: '1' }),
    ).rejects.toThrow('scope_changed');
    authorized = true;
    local.release();
    await expect(
      f.preview.control('local-preview', 1, { kind: 'image-zoom', value: '1' }),
    ).rejects.toThrow('local_preview_released');
    f.preview.close();
    // Non-image local previews retain their existing rendering and lack image capability.
    const text = await f.preview.open({
      id: 'text-preview',
      generation: 1,
      window: f.window,
      bounds,
      localHandleId: 'text',
      check: () => {},
      materialize: async (path) => {
        await writeFile(path, 'hello');
        return { name: 'notes.txt', mediaType: 'text/plain', size: '5' };
      },
    });
    expect(text).toMatchObject({ status: 'ready', mediaType: 'text/plain' });
    expect('imageZoom' in text).toBe(false);
    await expect(
      f.preview.control('text-preview', 1, { kind: 'image-zoom', value: 'fit' }),
    ).rejects.toThrow('preview_control_invalid');
  } finally {
    f.preview.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Execute the exact production IPC branch with the controlled native host port. The rest
// of renderer admission/sender decoding is covered by existing native IPC suites.
test('local preview IPC returns the same numeric receipt while generated scope validation remains mandatory', async () => {
  const file = readFileSync(resolve(import.meta.dir, '../../electron/native-ipc.ts'), 'utf8');
  const start = file.indexOf("} else if (request.method === 'outputs.preview.control') {");
  const end = file.indexOf("} else if (request.method === 'outputs.preview.bounds') {", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const body = file.slice(start, end).split('\n').slice(1).join('\n');
  const request = {
    previewId: 'active',
    generation: 3,
    control: { kind: 'image-zoom', value: 'fit' },
  };
  const receipt = {
    kind: 'outputs.preview.imageZoom',
    zoom: { fit: true, scale: 0.5, minimum: 0.01 },
  };
  const execute = new Function(
    'request',
    'preview',
    'caller',
    `return (async()=>{let value; ${body}; return {ok:true,value};})()`,
  );
  for (const local of [true, false]) {
    const calls: string[] = [];
    const preview = {
      isLocal: (id: string, generation: number) => {
        expect([id, generation]).toEqual(['active', 3]);
        return local;
      },
      async readInteraction() {
        calls.push('target');
        return { target: 'verified-target' };
      },
      async control() {
        calls.push('control');
        return receipt;
      },
    };
    const caller = {
      checkOutputGeneration(generation: number) {
        expect(generation).toBe(3);
        calls.push('generation');
      },
      checkOutputScope(generation: number, target: string) {
        expect([generation, target]).toEqual([3, 'verified-target']);
        calls.push('scope');
      },
    };
    expect(await execute(request, preview, caller)).toEqual({ ok: true, value: receipt });
    expect(calls).toEqual(
      local ? ['generation', 'control'] : ['generation', 'target', 'scope', 'control'],
    );
  }
});

test('actual SVG derivative receives hosted capability only after successful render; TIFF remains separate pages', async () => {
  const f = fixture();
  try {
    const bounds = { x: 0, y: 0, width: 400, height: 300 };
    const open = (id: string, name: string, mediaType: string, bytes: Buffer) =>
      f.preview.open({
        id,
        generation: 1,
        window: f.window,
        bounds,
        localHandleId: id,
        check: () => {},
        materialize: async (path) => {
          await writeFile(path, bytes);
          return { name, mediaType, size: String(bytes.length) };
        },
      });
    const svg = await open(
      'svg',
      'image.svg',
      'image/svg+xml',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="200"/>'),
    );
    expect(svg).toMatchObject({ status: 'ready', mediaType: 'image/svg+xml', imageZoom: true });
    expect(await f.preview.control('svg', 1, { kind: 'image-zoom', value: 'fit' })).toMatchObject({
      zoom: { scale: 0.25 },
    });
    await expect(
      open('bad-svg', 'bad.svg', 'image/svg+xml', Buffer.from('not a vector')),
    ).rejects.toThrow('preview_format_unavailable');
    await expect(
      f.preview.control('bad-svg', 1, { kind: 'image-zoom', value: 'fit' }),
    ).rejects.toThrow('preview_replaced');
    const tiff = await open(
      'tiff',
      'pages.tiff',
      'image/tiff',
      Buffer.from('49492a0008000000', 'hex'),
    );
    expect(tiff).toMatchObject({ status: 'ready', mediaType: 'image/tiff' });
    expect('imageZoom' in tiff).toBe(false);
    expect(f.documents.at(-1)).toContain('tiff-2.html');
    await expect(
      f.preview.control('tiff', 1, { kind: 'image-zoom', value: 'fit' }),
    ).rejects.toThrow('preview_control_invalid');
  } finally {
    f.preview.close();
  }
});
