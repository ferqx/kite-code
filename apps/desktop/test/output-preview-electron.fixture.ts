/** Explicit isolated fixture only. Exercises actual Electron views and converter, not product debug UI. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { officePreviewMediaTypes } from '@kite-ai/trajectory';
import { app, nativeImage, type WebContentsView, type WebFrameMain } from 'electron';
import JSZip from 'jszip';
import { createNativeRootWindow, getNativeRootView } from '../electron/native-root-window';
import { NativeOutputPreview, registerOutputPreviewScheme } from '../electron/output-preview';
import { bitmapSample, heicSample, svgSample, tiffSample } from './image-file-formats.fixture';

registerOutputPreviewScheme();
const directory = process.env.KITE_PREVIEW_FIXTURE_DIRECTORY!;
app.setPath('userData', join(directory, 'profile'));
void app.whenReady().then(async () => {
  await mkdir(directory, { recursive: true });
  const root = createNativeRootWindow({
    width: 1000,
    height: 700,
    show: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const primary = getNativeRootView(root);
  assert.ok(primary);
  const html = join(directory, 'host.html');
  await writeFile(
    html,
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src kite-office-preview:"><textarea id="draft">keep draft</textarea><p>conversation retained</p>',
  );
  await root.loadFile(html);
  const window = root;
  const preview = new NativeOutputPreview();
  const bounds = { x: 500, y: 80, width: 480, height: 560, radius: 0 };
  function present(id: string) {
    const view = root.contentView.children.find((view) => view !== primary) as WebContentsView;
    assert.ok(view);
    view.webContents.setBackgroundThrottling(false);
    preview.present({ previewId: id, generation: 1, presentationRevision: 1, bounds });
    return view;
  }
  async function observe(stage: string, view: WebContentsView) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await writeFile(
      join(directory, `${stage}.png`),
      (await view.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
    );
    await writeFile(
      join(directory, 'stage.json'),
      JSON.stringify({ stage, pid: process.pid, url: view.webContents.getURL() }),
    );
    if (process.env.KITE_PREVIEW_FIXTURE_OBSERVE === '1') {
      const deadline = Date.now() + 600_000;
      while (true) {
        try {
          await access(join(directory, `${stage}.continue`));
          break;
        } catch {}
        if (Date.now() > deadline) throw Error(`observation_timeout:${stage}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }
  const target = {
    storeId: 'store',
    sessionId: 'session',
    fileId: 'file',
    locator: { kind: 'delivery' as const, key: 'delivery/00000000000000000001/job/file' },
  };
  const snapshots: string[] = [];
  const timings: { source: string; firstMs: number; repeatedMs: number; katexNodes: number }[] = [];
  try {
    const text = 'A saved report\n中文和空格\n';
    await preview.open({
      id: 'text',
      generation: 1,
      target,
      bounds: { x: 500, y: 80, width: 480, height: 600 },
      window,
      check() {},
      async materialize(path) {
        await writeFile(path, text);
        return {
          ...target,
          name: '报告.pdf',
          mediaType: 'application/pdf',
          size: String(Buffer.byteLength(text)),
          ownerRunId: 'run',
          publishedAt: new Date().toISOString(),
        };
      },
    });
    const view = present('text');
    assert.notEqual(view, primary);
    assert.deepEqual(
      await view.webContents.executeJavaScript(
        '[typeof require,typeof process,typeof window.kiteNative]',
      ),
      ['undefined', 'undefined', 'undefined'],
    );
    assert.match(
      await view.webContents.executeJavaScript('document.body.textContent'),
      /中文和空格/,
    );
    assert.equal(
      await primary.webContents.executeJavaScript('document.querySelector("textarea").value'),
      'keep draft',
    );
    assert.equal(
      await view.webContents.executeJavaScript(
        'fetch("https://example.com").then(()=>false,()=>true)',
      ),
      true,
    );
    assert.equal(
      await view.webContents.executeJavaScript(
        'fetch("http://127.0.0.1:1").then(()=>false,()=>true)',
      ),
      true,
    );
    assert.equal(
      await view.webContents.executeJavaScript(
        'fetch("file:///etc/passwd").then(()=>false,()=>true)',
      ),
      true,
    );
    assert.equal(
      await view.webContents.executeJavaScript('window.open("https://example.com")===null'),
      true,
    );
    const oldURL = view.webContents.getURL();
    await view.webContents.executeJavaScript('location.href="https://example.com"');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(view.webContents.getURL(), oldURL);
    await observe('text', view);
    snapshots.push('text.png');
    preview.close('wrong-id');
    assert.equal(view.webContents.isDestroyed(), false);
    preview.close('text');
    assert.equal(root.contentView.children.length, 1);
    const large = `首段\n${'123456789\n'.repeat(220_000)}文件末尾\n`;
    await preview.open({
      id: 'paged-log',
      generation: 1,
      target,
      bounds: { x: 500, y: 80, width: 480, height: 600 },
      window,
      check() {},
      async materialize(path) {
        await writeFile(path, large);
        return {
          ...target,
          name: '运行日志.log',
          mediaType: 'text/plain',
          size: String(Buffer.byteLength(large)),
          ownerRunId: 'run',
          publishedAt: new Date().toISOString(),
        };
      },
    });
    const paged = present('paged-log');
    assert.match(
      await paged.webContents.executeJavaScript(
        'document.querySelector("pre").textContent.slice(0,10)',
      ),
      /首段/,
    );
    await observe('log-first', paged);
    const loaded = once(paged.webContents, 'did-finish-load', {
      signal: AbortSignal.timeout(5_000),
    });
    void paged.webContents
      .executeJavaScript('document.querySelector(\'nav a[href$="#preview-end"]\').click()')
      .catch(() => {}); // The original document can go away before returning a value.
    await loaded;
    assert.match(
      await paged.webContents.executeJavaScript(
        'document.querySelector("pre").textContent.slice(-20)',
      ),
      /文件末尾/,
    );
    await paged.webContents.executeJavaScript('location.href="text-999999.html"');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.match(paged.webContents.getURL(), /text-8\.html#preview-end$/);
    assert.equal(
      await paged.webContents.executeJavaScript(
        'document.getElementById("preview-end").getBoundingClientRect().bottom <= innerHeight',
      ),
      true,
    );
    await observe('log-last', paged);
    assert.equal(
      await primary.webContents.executeJavaScript('document.querySelector("textarea").value'),
      'keep draft',
    );
    preview.close('paged-log');
    assert.equal(root.contentView.children.length, 1);
    snapshots.push('log-first.png', 'log-last.png');
    const started = Promise.withResolvers<void>();
    const stale = preview
      .open({
        id: 'slow',
        generation: 1,
        target,
        bounds,
        window,
        check() {},
        materialize(_path, signal) {
          started.resolve();
          return new Promise((_, reject) => {
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        },
      })
      .then(
        () => false,
        () => true,
      );
    await started.promise;
    const csv = `"first,cell",second\n${'one,two\n'.repeat(199)}last,record\n`;
    await preview.open({
      id: 'csv',
      generation: 1,
      target,
      bounds,
      window,
      check() {},
      async materialize(path) {
        await writeFile(path, csv);
        return { name: '表格.csv', mediaType: 'text/csv', size: String(Buffer.byteLength(csv)) };
      },
    });
    assert.equal(await stale, true);
    const table = present('csv');
    assert.equal(
      await table.webContents.executeJavaScript('document.querySelector("td").textContent'),
      'first,cell',
    );
    const sourceControlX =
      'document.querySelector(\'nav a[href="text-0.html"]\').getBoundingClientRect().x';
    const firstSourceControlX = await table.webContents.executeJavaScript(sourceControlX);
    await observe('csv-first', table);
    const tableLoaded = once(table.webContents, 'did-finish-load', {
      signal: AbortSignal.timeout(5_000),
    });
    void table.webContents
      .executeJavaScript('document.querySelector(\'nav a[href="table-1.html"]\').click()')
      .catch(() => {});
    await tableLoaded;
    assert.equal(
      await table.webContents.executeJavaScript('document.querySelector("td").textContent'),
      'last',
    );
    assert.equal(await table.webContents.executeJavaScript(sourceControlX), firstSourceControlX);
    await observe('csv-second', table);
    preview.close('csv');
    assert.equal(root.contentView.children.length, 1);
    snapshots.push('csv-first.png', 'csv-second.png');
    const zip = await new JSZip()
      .file('notes.txt', 'archive entry')
      .generateAsync({ type: 'nodebuffer' });
    for (const [name, bytes] of [
      ['archive.docx', zip],
      ['damaged.zip', zip.subarray(0, 30)],
    ] as const) {
      await assert.rejects(
        preview.open({
          id: 'zip',
          generation: 1,
          target,
          bounds,
          window,
          check() {},
          async materialize(path) {
            await writeFile(path, bytes);
            return { name, mediaType: 'application/octet-stream', size: String(bytes.length) };
          },
        }),
        /preview_format_unavailable/,
      );
      assert.equal(root.contentView.children.length, 1);
    }
    if (process.env.KITE_PREVIEW_TEST_MEDIA === '1') {
      async function openMedia(id: string, extension: string) {
        const bytes = await readFile(join(directory, `playback.${extension}`));
        await preview.open({
          id,
          generation: 1,
          target,
          bounds,
          window,
          check() {},
          async materialize(path) {
            await writeFile(path, bytes);
            return {
              name: '样本.bin',
              mediaType: 'application/octet-stream',
              size: String(bytes.length),
            };
          },
        });
        return present(id);
      }
      const movie = await openMedia('mp4', 'mp4');
      const movieContents = movie.webContents;
      const metadata = await movie.webContents.executeJavaScript(`(async () => {
        const video = document.getElementById('video');
        await Promise.race([
          video.readyState >= 1 ? Promise.resolve() : new Promise((resolve,reject) => {
            video.addEventListener('loadedmetadata', resolve, {once:true});
            video.addEventListener('error', () => reject(Error('video error '+video.error?.code)), {once:true});
          }),
          new Promise((_,reject) => setTimeout(() => reject(Error('video metadata timeout '+video.error?.code)), 6000))
        ]);
        return [video.videoWidth,video.videoHeight,video.paused,video.duration];
      })()`);
      assert.deepEqual(metadata, [160, 96, true, 3]);
      await observe('mp4-ready', movie);
      await movie.webContents.executeJavaScript(
        `
        (async () => {
          const video = document.getElementById('video');
          video.muted = true;
          await video.play();
          const deadline = performance.now() + 5000;
          while (video.currentTime < 0.25) {
            if (performance.now() > deadline) throw Error('MP4 did not advance');
            await new Promise(resolve => setTimeout(resolve, 40));
          }
          video.pause();
          video.currentTime = 2;
          while (video.seeking || video.readyState < 2) {
            if (performance.now() > deadline) throw Error('MP4 seek did not finish');
            await new Promise(resolve => setTimeout(resolve, 40));
          }
        })()
      `,
        true,
      );
      assert.equal(
        await movie.webContents.executeJavaScript('document.getElementById("video").currentTime'),
        2,
      );
      await observe('mp4-seeked', movie);
      await movie.webContents.executeJavaScript('document.getElementById("video").play()', true);
      preview.present({ previewId: 'mp4', generation: 1, presentationRevision: 2, bounds: null });
      await movie.webContents.executeJavaScript(`(async () => {
        const deadline = performance.now() + 2500;
        while (!document.getElementById('video').paused) {
          if (performance.now() > deadline) throw Error('hidden MP4 did not pause');
          await new Promise(resolve => setTimeout(resolve, 40));
        }
      })()`);
      const motion = await openMedia('gif', 'gif');
      assert.equal(movieContents.isDestroyed(), true);
      await observe('gif-still', motion);
      await motion.webContents.executeJavaScript(`(async () => {
        const button = document.getElementById('image-animation-toggle');
        button.click();
        const deadline = performance.now() + 6000;
        while (button.getAttribute('aria-pressed') !== 'true') {
          if (performance.now() > deadline) throw Error('GIF playback did not start');
          await new Promise(resolve => setTimeout(resolve, 40));
        }
      })()`);
      const frameHashes = new Set();
      for (let index = 0; index < 8 && frameHashes.size < 2; index++) {
        frameHashes.add(
          createHash('sha256')
            .update((await motion.webContents.capturePage()).toPNG())
            .digest('hex'),
        );
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(frameHashes.size, 2);
      await observe('gif-playing', motion);
      await motion.webContents.executeJavaScript(
        'document.getElementById("image-animation-toggle").click()',
      );
      assert.equal(
        await motion.webContents.executeJavaScript(
          'document.querySelector(".image-animation") === null',
        ),
        true,
      );
      preview.close('gif');
      assert.equal(root.contentView.children.length, 1);
      snapshots.push('mp4-ready.png', 'mp4-seeked.png', 'gif-still.png', 'gif-playing.png');
      const damaged = (await readFile(join(directory, 'playback.mp4'))).subarray(0, 32);
      await preview.open({
        id: 'bad-mp4',
        generation: 1,
        target,
        bounds,
        window,
        check() {},
        async materialize(path) {
          await writeFile(path, damaged);
          return { name: 'damaged.mp4', mediaType: 'video/mp4', size: String(damaged.length) };
        },
      });
      const failed = present('bad-mp4');
      await failed.webContents.executeJavaScript(`(async () => {
        const failure = document.getElementById('video-error');
        const deadline = performance.now() + 5000;
        while (failure.hidden) {
          if (performance.now() > deadline) throw Error('video failure not displayed');
          await new Promise(resolve => setTimeout(resolve, 40));
        }
      })()`);
      assert.equal(
        await failed.webContents.executeJavaScript(
          'getComputedStyle(document.getElementById("video")).visibility',
        ),
        'hidden',
      );
      await observe('mp4-failure', failed);
      preview.close('bad-mp4');
      assert.equal(root.contentView.children.length, 1);
      snapshots.push('mp4-failure.png');
    }
    if (process.env.KITE_PREVIEW_TEST_IMAGE_FORMATS === '1') {
      async function navigate(view: WebContentsView, selector: string) {
        const loaded = once(view.webContents, 'did-finish-load', {
          signal: AbortSignal.timeout(8_000),
        });
        void view.webContents
          .executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`)
          .catch(() => {});
        await loaded;
      }
      async function imageWidth(view: WebContentsView) {
        return view.webContents.executeJavaScript(`(async () => {
          const image = document.getElementById("image-overview");
          await image.decode();
          return Number(image.dataset.sourceWidth);
        })()`);
      }
      for (const [id, bytes, mediaType, width] of [
        ['bmp', bitmapSample(), 'image/bmp', 3],
        ['svg', svgSample, 'image/svg+xml', 31],
        ['heic', heicSample, 'image/heic', 24],
        ['tiff', tiffSample(), 'image/tiff', 20],
      ] as const) {
        const opened = await preview.open({
          id,
          generation: 1,
          target,
          bounds,
          window,
          check() {},
          async materialize(path) {
            await writeFile(path, bytes);
            return {
              name: '源文件.bin',
              mediaType: 'application/octet-stream',
              size: String(bytes.length),
            };
          },
        });
        assert.equal(opened.status, 'ready');
        assert.equal('mediaType' in opened && opened.mediaType, mediaType);
        const picture = present(id);
        assert.equal(await imageWidth(picture), width);
        await observe(`${id}-display`, picture);
        if (id === 'svg') {
          assert.equal(
            await picture.webContents.executeJavaScript(
              'document.querySelectorAll(\'pre, a[href^="text-"]\').length',
            ),
            0,
          );
          const url = picture.webContents.getURL();
          await picture.webContents.executeJavaScript('location.href="text-0.html"');
          assert.equal(picture.webContents.getURL(), url);
          assert.equal(await imageWidth(picture), width);
        }
        if (id === 'tiff') {
          await navigate(picture, 'a[href="tiff-2.html"]');
          assert.equal(await imageWidth(picture), 8);
          await observe('tiff-second', picture);
          await navigate(picture, 'a[href="tiff-1.html"]');
          assert.equal(await imageWidth(picture), width);
        }
        preview.close(id);
        assert.equal(root.contentView.children.length, 1);
        snapshots.push(`${id}-display.png`);
      }
      snapshots.push('tiff-second.png');
      await assert.rejects(
        preview.open({
          id: 'malformed-svg',
          generation: 1,
          target,
          bounds,
          window,
          check() {},
          async materialize(path) {
            const bytes = Buffer.from('<broken-markup>');
            await writeFile(path, bytes);
            return {
              name: 'broken.svg',
              mediaType: 'application/octet-stream',
              size: String(bytes.length),
            };
          },
        }),
        /native_image_display_format_unsupported/,
      );
      assert.equal(root.contentView.children.length, 1);
    }
    const sources: string[] = process.env.KITE_PREVIEW_FIXTURE_SOURCES
      ? JSON.parse(process.env.KITE_PREVIEW_FIXTURE_SOURCES)
      : process.env.KITE_PREVIEW_FIXTURE_SOURCE
        ? [process.env.KITE_PREVIEW_FIXTURE_SOURCE]
        : [];
    for (const [index, source] of sources.entries()) {
      const bytes = await readFile(source);
      const expectedType = source.endsWith('.pdf')
        ? 'application/pdf'
        : source.endsWith('.xlsx')
          ? officePreviewMediaTypes.excel
          : source.endsWith('.pptx')
            ? officePreviewMediaTypes.powerpoint
            : officePreviewMediaTypes.word;
      const request: Parameters<NativeOutputPreview['open']>[0] = {
        id: `office-${index}`,
        generation: 1,
        target: { ...target, fileId: `office-${index}` },
        bounds: { x: 400, y: 80, width: 580, height: 600 },
        window,
        check() {},
        async renderPdfPage() {
          assert.equal(expectedType, 'application/pdf');
          const image = nativeImage.createFromBitmap(Buffer.alloc(64 * 96 * 4, 255), {
            width: 64,
            height: 96,
          });
          return { data: image.toPNG().toString('base64'), totalPages: 1 };
        },
        async materialize(path) {
          await copyFile(source, path);
          return {
            ...target,
            fileId: `office-${index}`,
            name: `文件-${index}`,
            mediaType: 'application/octet-stream',
            size: String(bytes.length),
            sourceHash: createHash('sha256').update(bytes).digest('hex'),
            ownerRunId: 'run',
            publishedAt: new Date().toISOString(),
          };
        },
      };
      const openOffice = async (input: typeof request): Promise<WebFrameMain> => {
        const prepared = await preview.open(input);
        if (prepared.status !== 'frame') throw Error('expected preview frame');
        assert.equal(prepared.mediaType, expectedType);
        await primary.webContents.executeJavaScript(`new Promise(resolve => {
          const frame = document.createElement('iframe');
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.style.cssText = 'position:absolute;inset:80px 10px 10px 400px;width:580px;height:600px;border:0';
          frame.onload = () => resolve();
          frame.src = ${JSON.stringify(prepared.url)};
          document.body.append(frame);
        })`);
        await preview.attachFrame(input.id, input.generation);
        const frame = primary.webContents.mainFrame.frames.find(
          (item) => item.url === prepared.url,
        );
        assert.ok(frame);
        return frame;
      };
      const closeOffice = async (id: string) => {
        preview.close(id);
        await primary.webContents.executeJavaScript("document.querySelector('iframe').remove()");
      };
      const started = performance.now();
      const office = await openOffice(request);
      const firstMs = performance.now() - started;
      assert.match(
        (await office.executeJavaScript('document.documentElement.outerHTML')) as string,
        /<html/i,
      );
      assert.deepEqual(
        await office.executeJavaScript('[typeof require,typeof process,typeof window.kiteNative]'),
        ['undefined', 'undefined', 'undefined'],
      );
      const stage = `office-${index}-${source.split('.').at(-1)}`;
      await writeFile(
        join(directory, `${stage}.html`),
        (await office.executeJavaScript('document.documentElement.outerHTML')) as string,
      );
      await observe(stage, primary);
      const katexNodes = (await office.executeJavaScript(
        'document.querySelectorAll(".katex").length',
      )) as number;
      if (source.includes('math.')) assert.ok(katexNodes > 0, 'offline_math_must_render');
      snapshots.push(`${stage}.png`);
      await closeOffice(`office-${index}`);
      assert.equal(root.contentView.children.length, 1);
      const repeated = performance.now();
      await openOffice({ ...request, id: `repeat-${index}` });
      const repeatedMs = performance.now() - repeated;
      await closeOffice(`repeat-${index}`);
      timings.push({ source, firstMs, repeatedMs, katexNodes });
    }
    assert.equal(
      await primary.webContents.executeJavaScript('document.querySelector("textarea").value'),
      'keep draft',
    );
    await assert.rejects(
      preview.open({
        id: 'unsupported',
        generation: 1,
        target,
        bounds: { x: 400, y: 80, width: 580, height: 600 },
        window,
        check() {},
        async materialize(path) {
          await writeFile(path, Buffer.from([0xff, 0xfe, 0x00]));
          return {
            ...target,
            name: 'data.bin',
            mediaType: 'application/octet-stream',
            size: '3',
            ownerRunId: 'run',
            publishedAt: new Date().toISOString(),
          };
        },
      }),
      /preview_format_unavailable/,
    );
    assert.equal(root.contentView.children.length, 1);
    assert.equal(
      await primary.webContents.executeJavaScript('document.querySelector("textarea").value'),
      'keep draft',
    );
    await observe('closed-retained-draft', primary);
    await writeFile(
      join(directory, 'result.json'),
      JSON.stringify(
        {
          passed: true,
          electron: process.versions.electron,
          snapshots,
          timings,
          checks: [
            'isolated view',
            'native bridge absent',
            'network denied',
            'localhost denied',
            'file denied',
            'new window denied',
            'navigation denied',
            'exact close id',
            'retained draft',
          ],
        },
        null,
        2,
      ),
    );
    root.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    preview.close();
    root.destroy();
    app.exit(1);
  }
});
