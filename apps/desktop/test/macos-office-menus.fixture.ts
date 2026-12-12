import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { nativeImage, type WebContents, type WebFrameMain } from 'electron';
import type { NativeRootWindow } from '../electron/native-root-window';
import type { NativeOutputPreview } from '../electron/output-preview';
import type { MenuSnapshot } from './macos-context-menu.fixture';

async function until<T>(read: () => Promise<T>, label: string) {
  const deadline = Date.now() + 5000;
  do {
    const result = await read();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  throw Error(`Missing ${label}`);
}

export async function checkMacOfficeMenus(
  root: string,
  window: NativeRootWindow,
  preview: NativeOutputPreview,
  mount: (root: WebContents, url: string) => Promise<WebFrameMain>,
  deck: Buffer,
) {
  const addon = join(root, 'context-menu.node');
  const probe = createRequire(addon)(addon) as (title?: string) => string;
  const contents = window.webContents;
  window.show();
  window.focus();
  contents.focus();
  const pdfPage = nativeImage
    .createFromBitmap(Buffer.alloc(300 * 400 * 4, 255), { width: 300, height: 400 })
    .toPNG()
    .toString('base64');
  for (const [id, selector, expected] of [
    ['pptx', '.kite-thumbnail-button', { kind: 'powerpoint', slide: 1 }],
    ['docx', '.kite-word-page-button', { kind: 'word', scope: 'page', page: 1 }],
    ['xlsx', '.xlsx-tabs button:nth-child(2)', { kind: 'excel', scope: 'sheet', sheet: 'Second' }],
    ['pdf', 'nav button[data-page="2"]', { kind: 'pdf', scope: 'page', page: 2 }],
    ['pdf', '.page .text', { kind: 'pdf', scope: 'page', page: 1 }],
    ['pdf', '.page .text', { kind: 'pdf', scope: 'region', page: 1 }],
  ] as const) {
    const bytes =
      id === 'pptx'
        ? deck
        : id === 'pdf'
          ? Buffer.from('%PDF-1.4\n% view fixture')
          : await readFile(join(root, `menu.${id}`));
    const opened = await preview.open({
      id,
      generation: 1,
      window,
      target: {
        storeId: 'store',
        sessionId: 'session',
        fileId: id,
        locator: { kind: 'delivery', key: `delivery/${id}` },
      },
      bounds: { x: 0, y: 0, width: 880, height: 560 },
      check() {},
      materialize: async (path) => {
        await writeFile(path, bytes, { flag: 'wx' });
        return {
          name: `menu.${id}`,
          size: String(bytes.length),
          mediaType: 'application/octet-stream',
        };
      },
      renderPdfPage: async () => ({ data: pdfPage, totalPages: 2 }),
    });
    assert.equal(opened.status, 'frame');
    if (opened.status !== 'frame') throw Error('missing_preview_frame');
    const frame = await mount(contents, opened.url);
    await contents.executeJavaScript(
      'document.querySelector("iframe").style.cssText += ";position:fixed;top:0;left:0"',
    );
    await preview.attachFrame(id, 1);
    await preview.readInteraction(id, 1, false);
    await frame.executeJavaScript(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    preview.present({
      previewId: id,
      generation: 1,
      presentationRevision: 1,
      bounds: { x: 0, y: 0, width: 880, height: 560, radius: 0 },
    });
    assert.equal(await frame.executeJavaScript('typeof window.kiteOfficeContextMenu'), 'undefined');
    const offset = await contents.executeJavaScript(
      'document.querySelector("iframe").getBoundingClientRect().toJSON()',
    );
    const locate = () =>
      until<Electron.Point | undefined>(
        () =>
          frame.executeJavaScript(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element || document.querySelector('main img')?.complete === false) return;
      const r = element.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const x = r.x + Math.min(r.width/2, 50), y = r.y + Math.min(r.height/2, 50);
      if (element.contains(document.elementFromPoint(x, y))) return { x, y };
    })()`) as Promise<Electron.Point | undefined>,
        `${id} ${selector}`,
      );
    const click = async (choice: string, textPoint?: Electron.Point) => {
      const point = textPoint ?? (await locate());
      probe(choice);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', {
          type,
          x: offset.x + point.x,
          y: offset.y + point.y,
          button: 'right',
          buttons: type === 'mousePressed' ? 2 : 0,
          clickCount: 1,
        });
      }
      const receipt = await until(async () => probe(), `AppKit menu for ${id} ${selector}`);
      const items = JSON.parse(receipt) as MenuSnapshot;
      assert.ok(items.length && items.every((item) => item.hasIcon), receipt);
      if (textPoint)
        assert.deepEqual(
          items.map((item) => item.label),
          ['复制'],
        );
      else
        assert.ok(
          items.some((item) => item.label === '请求修改' && item.enabled),
          receipt,
        );
      assert.equal(
        await frame.executeJavaScript('document.querySelectorAll("[role=menu]").length'),
        0,
      );
    };
    if (id === 'docx') {
      const point = (await frame.executeJavaScript(`(() => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector('.page-body [data-path]'));
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const rect = range.getBoundingClientRect();
        return {x: rect.left + 4, y: rect.top + rect.height / 2};
      })()`)) as Electron.Point;
      await click('', point);
      assert.equal(await frame.executeJavaScript('String(getSelection())'), 'Actual page text');
    }
    if (expected.kind === 'pdf' && expected.scope === 'region') {
      const point = await locate();
      for (const type of ['mousePressed', 'mouseMoved', 'mouseReleased']) {
        const delta = type === 'mousePressed' ? -25 : 25;
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', {
          type,
          x: offset.x + point.x + delta,
          y: offset.y + point.y + delta,
          modifiers: 1,
          button: 'left',
          buttons: type === 'mouseReleased' ? 0 : 1,
          clickCount: 1,
        });
      }
    }
    await click('');
    const cancelled = await preview.readInteraction(id, 1);
    assert.equal(cancelled.requestOpen, false);
    assert.equal(cancelled.inlineRequest, undefined);
    if (expected.kind === 'pdf') {
      assert.equal(cancelled.selection?.kind, 'pdf');
      assert.equal(cancelled.selection.page, 1);
      assert.equal(cancelled.selection.scope, expected.scope);
    }
    await click('请求修改');
    if (expected.kind === 'pdf' && expected.page === 2)
      await until(
        () =>
          frame.executeJavaScript(
            `document.querySelector('main img[alt="第 2 页"]')?.naturalWidth === 300`,
          ),
        'second PDF page',
      );
    await until(
      async () => (await preview.readInteraction(id, 1, false)).floatingRequest,
      `${id} selection`,
    );
    const request = await preview.readInteraction(id, 1);
    assert.ok(request.requestOpen && request.floatingSelection);
    assert.equal(request.inlineRequest, undefined);
    if (expected.kind === 'pdf' && expected.scope === 'region')
      assert.deepEqual(request.floatingSelection, cancelled.selection);
    for (const [key, value] of Object.entries(expected))
      assert.equal(Reflect.get(request.floatingSelection, key), value);
    assert.equal(window.contentView.children.length, 2);
    assert.equal(window.contentView.children.at(-1)?.getVisible(), true);
    if (id === 'xlsx')
      assert.equal(
        await frame.executeJavaScript('document.querySelector("[aria-selected=true]").textContent'),
        'First',
      );
    preview.close();
    await contents.executeJavaScript('document.querySelector("iframe").remove()');
  }
}
