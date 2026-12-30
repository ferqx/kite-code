import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { nativeImage, type WebContents, type WebFrameMain } from 'electron';
import type { NativeRootWindow } from '../electron/native-root-window';
import type { NativeOutputPreview } from '../electron/output-preview';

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
  // Cancel and record any unexpected native popup, including one racing the inline control.
  probe('');
  const pdfPage = nativeImage
    .createFromBitmap(Buffer.alloc(300 * 400 * 4, 255), { width: 300, height: 400 })
    .toPNG()
    .toString('base64');
  for (const [id, selector, expected] of [
    ['pptx', '.kite-thumbnail-button', { kind: 'powerpoint', slide: 1 }],
    ['pptx', '.main .slide [data-path]', { kind: 'powerpoint', slide: 1 }],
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
    preview.present({
      previewId: id,
      generation: 1,
      presentationRevision: 1,
      bounds: { x: 0, y: 0, width: 880, height: 560, radius: 0 },
    });
    // Presentation sets the viewport. A pending resize would clear a PDF drag.
    if (id === 'pdf') await frame.executeJavaScript('document.querySelector("main img").decode()');
    await frame.executeJavaScript(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    const offset = await contents.executeJavaScript(
      'document.querySelector("iframe").getBoundingClientRect().toJSON()',
    );
    const locate = (target: string) =>
      until<Electron.Point | undefined>(
        () =>
          frame.executeJavaScript(`(() => {
      const element = document.querySelector(${JSON.stringify(target)});
      if (!element?.checkVisibility({visibilityProperty: true}) || document.querySelector('main img')?.complete === false) return;
      const r = element.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const x = r.x + Math.min(r.width/2, 50), y = r.y + Math.min(r.height/2, 50);
      if (element.contains(document.elementFromPoint(x, y))) return { x, y };
    })()`) as Promise<Electron.Point | undefined>,
        `${id} ${target}`,
      );
    const click = async (point: Electron.Point, button: 'left' | 'right') => {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', {
          type,
          x: offset.x + point.x,
          y: offset.y + point.y,
          button,
          buttons: type === 'mousePressed' ? (button === 'right' ? 2 : 1) : 0,
          clickCount: 1,
        });
      }
      await frame.executeJavaScript(
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
      );
      assert.equal(probe(), '', `Unexpected AppKit menu in ${id} preview`);
    };
    if (id === 'pptx') {
      await frame.executeJavaScript("document.querySelector('dialog').focus()");
      for (const type of ['keyDown', 'keyUp'])
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
        });
    }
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
      await click(point, 'right');
      assert.equal(await frame.executeJavaScript('String(getSelection())'), 'Actual page text');
    }
    if (id === 'xlsx') await click(await locate('.xlsx-cell[role="gridcell"]'), 'left');
    const thumbnail = selector === '.kite-thumbnail-button';
    if (thumbnail) await click(await locate('.main .slide [data-path]'), 'left');
    const selected = id === 'xlsx' || id === 'docx' || thumbnail;
    if (selected) await locate('.kite-office-request-trigger');
    if (expected.kind === 'pdf' && expected.scope === 'region') {
      const point = await locate(selector);
      assert.ok(
        await frame.executeJavaScript(`[-25,25].every(delta =>
        document.querySelector('.page .text').contains(
          document.elementFromPoint(${point.x} + delta, ${point.y} + delta)))`),
      );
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
      await locate('button.request');
    }
    const object = id === 'pptx' && !thumbnail;
    const action =
      id === 'pdf'
        ? 'button.request'
        : object
          ? '.kite-office-request-trigger'
          : '.kite-office-context-menu [role="menuitem"]';
    const before = await preview.readInteraction(id, 1, false);
    if (expected.kind === 'pdf' && expected.scope === 'region') {
      assert.ok(before.selection?.kind === 'pdf' && before.selection.scope === 'region');
      assert.equal(before.selection.rects.length, 1);
    }
    await click(await locate(selector), 'right');
    if (expected.kind === 'pdf' && expected.page === 2)
      await until(
        () =>
          frame.executeJavaScript(
            `document.querySelector('main img[alt="第 2 页"]')?.naturalWidth === 300`,
          ),
        'second PDF page',
      );
    await locate(action);
    const visibleActions = () =>
      frame.executeJavaScript(`[...document.querySelectorAll(
      '.kite-office-request-trigger, .kite-office-context-menu [role=menuitem], button.request'
    )].filter(el => el.checkVisibility({visibilityProperty:true})).length`);
    assert.equal(await visibleActions(), 1);
    assert.equal(
      await frame.executeJavaScript(`document.querySelector('${action}').textContent`),
      '请求修改',
    );
    const pending = await preview.readInteraction(id, 1);
    assert.equal(pending.requestOpen, false);
    assert.equal(pending.inlineRequest, undefined);
    if (id !== 'pdf' && !object) {
      for (const type of ['keyDown', 'keyUp'])
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
        });
      await until(
        () =>
          frame.executeJavaScript(`!document.querySelector('${action}')?.getClientRects().length`),
        `${id} cancel`,
      );
      const cancelled = await preview.readInteraction(id, 1);
      assert.equal(cancelled.requestOpen, false);
      assert.equal(cancelled.floatingRequest, undefined);
      assert.equal(cancelled.inlineRequest, undefined);
      if (selected) {
        assert.ok(before.selection);
        assert.deepEqual(cancelled.selection, before.selection);
        await locate('.kite-office-request-trigger');
      }
      await click(await locate(selector), 'right');
      assert.equal(await visibleActions(), 1);
    }
    await click(await locate(action), 'left');
    assert.equal(await visibleActions(), 0);
    await until(
      async () => (await preview.readInteraction(id, 1, false)).floatingRequest,
      `${id} selection`,
    );
    const request = await preview.readInteraction(id, 1);
    assert.ok(request.requestOpen && request.floatingSelection);
    assert.equal(request.inlineRequest, undefined);
    if (expected.kind === 'pdf' && expected.scope === 'region')
      assert.deepEqual(request.floatingSelection, before.selection);
    if (request.floatingSelection.kind === 'powerpoint')
      assert.equal(!!request.floatingSelection.objectPath, object);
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
  assert.equal(probe(), '');
}
