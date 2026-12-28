/** Isolated hostile-render fixture: production Chromium/session/IPC boundaries, no converter or user files. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BaseWindow,
  BrowserWindow,
  dialog,
  type IpcMain,
  type IpcMainInvokeEvent,
  nativeImage,
  type WebContents,
  WebContentsView,
  webContents,
} from 'electron';
import JSZip from 'jszip';
import { registerMacTextMenus } from '../electron/macos-context-menu';
import type { NativeCaller } from '../electron/native-caller';
import { registerNativeIpc } from '../electron/native-ipc';
import type { NativeRootWindow } from '../electron/native-root-window';
import { NativeOutputPreview, registerOutputPreviewScheme } from '../electron/output-preview';
import { type NativeReply, type NativeRequest, nativeChannel } from '../src/native-bridge';
import { officePreviewPointerEnterMessage } from '../src/native-preview-layout-bridge';
import { checkMacOfficeMenus } from './macos-office-menus.fixture';
import { checkInline, seedPin, verifySlidePin } from './office-comment.fixture';
import { verifyOfficePreviewTheme, verifyOfficeScrollbar } from './office-preview-theme.fixture';
import {
  canRefreshSlides,
  slideDrag,
  slideKeys,
  verifyMulti,
  verifyOffSlide,
  verifyRotation,
  watchThumbnails,
} from './pptx-geometry.fixture';
import { checkReopenedRange, checkTextRange } from './pptx-text-range.fixture';
import * as slideFiles from './pptx-working-copy.fixture';

const root = resolve(process.argv[2]!);
// The fixture can run on a shared Windows desktop while another window has focus.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
registerOutputPreviewScheme();
if (process.platform === 'darwin') registerMacTextMenus();
// Keep Main alive until the owned teardown receipt has been flushed.
app.on('window-all-closed', () => {});
app.setPath('userData', join(root, 'profile'));
app.setPath('crashDumps', join(root, 'crash'));
app.setPath('downloads', join(root, 'downloads'));
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (message) => {
    if (message.level === 'error') console.error('preview-console', message.message);
  });
});
const checks: string[] = [];
// Electron exposes this diagnostic on the actual object, outside its public TS surface.
// This narrow adapter exists only in the isolated fixture, never product code.
function webPreferences(contents: unknown) {
  return (
    contents as {
      getLastWebPreferences(): {
        sandbox?: boolean;
        contextIsolation?: boolean;
        nodeIntegration?: boolean;
        preload?: string;
      };
    }
  ).getLastWebPreferences();
}
const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
function latch() {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release };
}
async function mountFrame(root: WebContents, url: string) {
  await root.executeJavaScript(`new Promise(resolve => {
    document.querySelector('iframe')?.remove();
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.onload = () => resolve();
    frame.src = ${JSON.stringify(url)};
    frame.style.cssText = 'width:880px;height:560px;border:0';
    document.body.append(frame);
  })`);
  const frame = root.mainFrame.frames.find((child) => child.url === url);
  assert.ok(frame);
  assert.equal(frame.origin, 'null');
  return frame;
}
async function checkPreviewReopen(
  window: NativeRootWindow,
  body: Buffer,
  target: NonNullable<Parameters<NativeOutputPreview['open']>[0]['target']>,
) {
  const generation = 2;
  const oldAdmission = latch();
  const oldArrived = latch();
  const newAdmission = latch();
  const newAdmissionArrived = latch();
  const newMaterialization = latch();
  const newArrived = latch();
  const closingAdmission = latch();
  const closingArrived = latch();
  let admissions = 0;
  let copies = 0;
  const handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, request: NativeRequest) => Promise<NativeReply>
  >();
  const origin = window.webContents;
  const assertGeneration = (value: number) => {
    if (value !== generation) throw Error('native_generation_changed');
  };
  const cleanup = registerNativeIpc({
    ipcMain: {
      handle: (
        channel: string,
        handler: (event: IpcMainInvokeEvent, request: NativeRequest) => Promise<NativeReply>,
      ) => {
        handlers.set(channel, handler);
      },
      removeHandler: (channel: string) => handlers.delete(channel),
    } as unknown as IpcMain,
    window: () => window,
    rendererUrl: origin.getURL(),
    caller: async () =>
      ({
        assertGeneration,
        checkOutputGeneration: assertGeneration,
        startsSelectionActivation: (request: Extract<NativeRequest, { method: 'select' }>) =>
          request.activationId !== 1,
        async invoke(request: NativeRequest) {
          if ('generation' in request) assertGeneration(request.generation);
          if (request.method === 'select') return null;
          assert.fail('Unexpected caller operation');
        },
        async admitOutputTarget(value: number) {
          assertGeneration(value);
          const admission = ++admissions;
          if (admission === 1) {
            oldArrived.release();
            await oldAdmission.opened;
          } else if (admission === 2) {
            newAdmissionArrived.release();
            await newAdmission.opened;
          } else if (admission === 3) {
            closingArrived.release();
            await closingAdmission.opened;
          }
        },
        outputTargetCheck: () => () => {},
        async materializeOutput(
          _generation: number,
          _target: typeof target,
          path: string,
          check: () => void,
        ) {
          if (++copies === 1) {
            newArrived.release();
            await newMaterialization.opened;
          }
          check();
          await writeFile(path, body, { flag: 'wx' });
          return {
            name: 'same-file.pptx',
            mediaType: 'application/octet-stream',
            size: String(body.length),
            sourceHash: hash(body),
          };
        },
      }) as unknown as NativeCaller,
  });
  const dispatch = (request: NativeRequest) =>
    handlers.get(nativeChannel)!(
      { sender: origin, senderFrame: origin.mainFrame } as IpcMainInvokeEvent,
      request,
    );
  const open = (previewId: string, connection = generation) =>
    dispatch({
      method: 'outputs.preview.open',
      generation: connection,
      previewId,
      target,
      bounds: { x: 0, y: 0, width: 900, height: 600 },
    });
  const close = (previewId: string, connection = generation) =>
    dispatch({ method: 'outputs.preview.close', generation: connection, previewId });
  try {
    const earlier = open('earlier');
    await Promise.race([
      oldArrived.opened,
      earlier.then(() => assert.fail('Old read did not reach admission')),
    ]);
    assert.deepEqual(await close('earlier'), { ok: true, value: null });
    const later = open('later');
    await Promise.race([
      newAdmissionArrived.opened,
      later.then(() => assert.fail('New read did not reach admission')),
    ]);
    const invalid = { ok: false, code: 'native_generation_changed' };
    assert.deepEqual(await open('previous-generation', generation - 1), invalid);
    assert.deepEqual(await open('unattached-generation', generation + 1), invalid);
    assert.deepEqual(
      await dispatch({ method: 'select', generation: generation - 1, sessionId: target.sessionId }),
      invalid,
    );
    assert.deepEqual(await dispatch({ method: 'detach', generation: generation - 1 }), invalid);
    assert.deepEqual(await close('later', generation - 1), { ok: true, value: null });
    newAdmission.release();
    await Promise.race([
      newArrived.opened,
      later.then((reply) =>
        assert.fail(`New read did not reach materialization: ${JSON.stringify(reply)}`),
      ),
    ]);
    // A closed request returns from admission while the same file is already opening again.
    oldAdmission.release();
    const earlierReply = await earlier;
    newMaterialization.release();
    const laterReply = await later;
    assert.ok(
      laterReply.ok &&
        laterReply.value &&
        'kind' in laterReply.value &&
        laterReply.value.kind === 'outputs.preview' &&
        laterReply.value.status === 'frame',
    );
    assert.deepEqual(earlierReply, { ok: false, code: 'preview_replaced' });
    assert.equal(copies, 1);
    const frame = await mountFrame(origin, laterReply.value.url);
    assert.deepEqual(
      await dispatch({
        method: 'outputs.preview.frame.ready',
        generation,
        previewId: 'later',
      }),
      { ok: true, value: { kind: 'outputs.preview', status: 'ready' } },
    );
    assert.match(
      (await frame.executeJavaScript('document.body.textContent')) as string,
      /示例（中文标点）/,
    );
    assert.deepEqual(
      await dispatch({
        method: 'select',
        generation,
        sessionId: target.sessionId,
        activationId: 1,
      }),
      {
        ok: true,
        value: null,
      },
    );
    assert.equal(
      await frame.executeJavaScript("fetch('presentation.pptx').then(r=>r.ok,()=>false)"),
      true,
    );
    await close('earlier');
    assert.equal(frame.isDestroyed(), false);
    assert.deepEqual(await close('later'), { ok: true, value: null });
    assert.equal(
      await frame.executeJavaScript("fetch('presentation.pptx').then(()=>false,()=>true)"),
      true,
    );
    await origin.executeJavaScript("document.querySelector('iframe').remove()");
    await pause();
    assert.equal(frame.isDestroyed(), true);

    const closing = open('closed-before-admission');
    await Promise.race([
      closingArrived.opened,
      closing.then(() => assert.fail('Pending read did not reach admission')),
    ]);
    assert.deepEqual(await close('closed-before-admission'), { ok: true, value: null });
    closingAdmission.release();
    assert.deepEqual(await closing, { ok: false, code: 'preview_replaced' });
    assert.equal(copies, 1);
    const next = await open('retired-by-selection');
    assert.ok(
      next.ok &&
        next.value &&
        'kind' in next.value &&
        next.value.kind === 'outputs.preview' &&
        next.value.status === 'frame',
    );
    const retired = await mountFrame(origin, next.value.url);
    assert.deepEqual(
      await dispatch({
        method: 'select',
        generation,
        sessionId: 'another-session',
        activationId: 2,
      }),
      {
        ok: true,
        value: null,
      },
    );
    assert.equal(
      await retired.executeJavaScript("fetch('presentation.pptx').then(()=>false,()=>true)"),
      true,
    );
    await origin.executeJavaScript("document.querySelector('iframe').remove()");
    assert.deepEqual(
      window.contentView.children.map((child) => (child as WebContentsView).webContents),
      [origin],
    );
  } finally {
    oldAdmission.release();
    newAdmission.release();
    newMaterialization.release();
    closingAdmission.release();
    cleanup();
  }
}
async function hostileDeck() {
  const archive = new JSZip();
  const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  archive.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  );
  archive.file(
    '_rels/.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${r}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
  );
  archive.file(
    'ppt/presentation.xml',
    `<p:presentation xmlns:p="${p}" xmlns:r="${r}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="6096000" cy="3429000"/></p:presentation>`,
  );
  archive.file(
    'ppt/_rels/presentation.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${r}/slide" Target="slides/slide1.xml"/></Relationships>`,
  );
  // Hanging punctuation waits for animation frames before the actual slide is ready.
  const punctuation = '<a:p><a:pPr hangingPunct="1"/><a:r><a:t>示例（中文标点）</a:t></a:r></a:p>';
  archive.file(
    'ppt/slides/slide1.xml',
    `<p:sld xmlns:p="${p}" xmlns:a="${a}" showMasterSp="0"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Source shape"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="95250" y="95250"/><a:ext cx="4000000" cy="500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>&lt;script&gt;window.attackStarted=true&lt;/script&gt;</a:t></a:r></a:p>${punctuation}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  );
  archive.file('ppt/private.txt', 'This package member has no preview URL.');
  return archive.generateAsync({ type: 'nodebuffer' });
}
void app
  .whenReady()
  .then(async () => {
    const window = new BaseWindow({ width: 1000, height: 700, show: false });
    const primary = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    window.contentView.addChildView(primary);
    primary.setBounds({ x: 0, y: 0, width: 900, height: 600 });
    const fixtureHtml = join(root, 'host.html');
    await writeFile(
      fixtureHtml,
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src kite-office-preview:"><p>fixture owner</p>`,
      { flag: 'wx' },
    );
    await primary.webContents.loadFile(fixtureHtml);
    Object.defineProperty(window, 'webContents', { value: primary.webContents });
    const preview = new NativeOutputPreview();
    let passed = false;
    let resumedFromHidden = false;
    try {
      assert.equal(app.commandLine.hasSwitch('no-sandbox'), false);
      assert.equal(window.isVisible(), false);
      const body = await hostileDeck();
      const sourceHash = hash(body);
      const target = {
        storeId: 'store',
        sessionId: 'session',
        fileId: 'A',
        locator: { kind: 'delivery' as const, key: 'delivery/A' },
      };
      let originalSnapshot = '';
      const inline = checkInline();
      let latestSlides: Buffer;
      const open = (id: string, deck = body) =>
        preview.open({
          id,
          generation: 1,
          target: { ...target, fileId: id },
          deliverySlides:
            id === 'partial-text' ? slideFiles.linkedSlides(root, latestSlides) : undefined,
          editInline:
            id === 'B' ? inline.multi : id === 'after-delete' ? inline.inserted : inline.edit,
          window: window as NativeRootWindow,
          bounds: { x: 0, y: 0, width: 900, height: 600 },
          check() {},
          async materialize(path) {
            if (id === 'B') originalSnapshot = path;
            await writeFile(path, deck, { flag: 'wx' });
            return {
              ...target,
              fileId: id,
              ownerRunId: 'seed',
              name: `${id}.pptx`,
              mediaType: 'application/octet-stream',
              size: String(deck.length),
              publishedAt: new Date().toISOString(),
              sourceHash: hash(deck),
            };
          },
        });
      const openedFrame = await open('A');
      assert.equal(openedFrame.status, 'frame');
      if (openedFrame.status !== 'frame') throw Error('expected preview frame');
      const contents = await mountFrame(primary.webContents, openedFrame.url);
      let attached = false;
      const attaching = preview.attachFrame('A', 1).then(() => {
        attached = true;
      });
      await pause();
      assert.equal(attached, false);
      assert.equal(window.isVisible(), false);
      window.showInactive();
      await attaching;
      resumedFromHidden = window.isVisible();
      await primary.webContents.executeJavaScript(`(() => {
        const frame = document.querySelector('iframe');
        frame.style.marginTop = '64px';
        window.officePointerEntries = 0;
        window.measureOfficePointer = event => {
          if (event.isTrusted && event.origin === 'null' && event.source === frame.contentWindow &&
              event.data === ${JSON.stringify(officePreviewPointerEnterMessage)})
            window.officePointerEntries++;
        };
        window.addEventListener('message', window.measureOfficePointer);
        // Let Chromium commit the margin change to the iframe's hit-test region.
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })()`);
      const move = (x: number, y: number) =>
        primary.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x,
          y,
        });
      await move(20, 20);
      await move(430, 280);
      await move(440, 290);
      for (let attempt = 0; attempt < 12; attempt++) {
        if (await primary.webContents.executeJavaScript('window.officePointerEntries')) break;
        await pause();
      }
      await contents.executeJavaScript(
        "document.documentElement.dispatchEvent(new PointerEvent('pointerenter',{pointerType:'mouse'}))",
      );
      await pause();
      assert.equal(
        await primary.webContents.executeJavaScript(`(() => {
          document.querySelector('iframe').style.marginTop = '';
          window.removeEventListener('message', window.measureOfficePointer);
          const count = window.officePointerEntries;
          delete window.measureOfficePointer;
          delete window.officePointerEntries;
          return count;
        })()`),
        1,
      );
      checks.push('pointer-entry-crosses-opaque-frame-once');
      assert.equal(
        await contents.executeJavaScript("document.querySelector('dialog.kite-deck').open"),
        true,
      );
      await contents.executeJavaScript("document.querySelector('dialog').focus()");
      for (const type of ['keyDown', 'keyUp'])
        await primary.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type,
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
        });
      await pause();
      assert.equal(
        await contents.executeJavaScript("document.querySelector('dialog.kite-deck').open"),
        false,
      );
      await preview.control('A', 1, { kind: 'zoom', value: 2 });
      await verifyOfficePreviewTheme(
        contents,
        [{ selector: 'html', axis: 'vertical' }, { selector: '.kite-thumbnail-rail' }],
        'html',
        '.slide',
      );
      await preview.control('A', 1, { kind: 'zoom', value: 'fit' });
      checks.push('pptx-scrollbar-theme');
      await preview.control('A', 1, { kind: 'zoom', value: 1 });
      await primary.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: 430,
        y: 280,
        deltaX: 0,
        deltaY: -80,
        modifiers: 2,
      });
      await contents.executeJavaScript(
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
      );
      const { zoom } = await preview.readInteraction('A', 1, false);
      assert.ok(typeof zoom === 'number' && zoom > 1 && zoom < 1.25, String(zoom));
      assert.equal(primary.webContents.getZoomFactor(), 1);
      await preview.control('A', 1, { kind: 'zoom', value: 'fit' });
      checks.push('pptx-scoped-wheel-zoom');
      const origin = openedFrame.url.slice(0, -'/index.html'.length);
      assert.equal(window.contentView.children.length, 1);
      assert.match(
        (await contents.executeJavaScript('document.body.textContent')) as string,
        /示例（中文标点）/,
      );
      const preferences = webPreferences(primary.webContents);
      assert.equal(preferences.sandbox, true);
      assert.equal(preferences.contextIsolation, true);
      assert.equal(preferences.nodeIntegration, false);
      assert.ok(!preferences.preload);
      assert.equal(await contents.executeJavaScript('typeof kiteOfficeInteraction'), 'undefined');
      assert.match(
        (await contents.executeJavaScript(
          'document.querySelector(".slide [data-path]").textContent',
        )) as string,
        /<script>window\.attackStarted=true<\/script>/,
      );
      assert.equal(
        await contents.executeJavaScript('typeof require + ":" + typeof process'),
        'undefined:undefined',
      );
      await contents.executeJavaScript(`(() => {
      const script=document.createElement('script');script.textContent='window.attackStarted=true';document.head.append(script);
      window.kiteOfficeInteraction = {read:()=>({selection:{kind:'powerpoint',slide:999},
        sourceHash:'forged',target:{fileId:'other'},inlineRequest:{requestId:'attack',prompt:'send'}})};
      window.kiteOfficeRequest = {read:()=>({cancelled:false,pending:{serial:1,prompt:'forged'}})};
      const shape=document.querySelector('[data-path]');
      shape.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
      shape.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
      shape.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2}));
      document.querySelectorAll('button').forEach(b=>b.click());
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
      document.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,shiftKey:true,code:'KeyX',bubbles:true}));
      document.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,key:'+',bubbles:true}));
      document.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-120,bubbles:true,cancelable:true}));
      window.postMessage({kind:'kite-office-preview-wheel',delta:-120},'*');
      window.parent.postMessage({kind:'kite-office-preview-wheel',delta:-120},'*');
    })()`);
      assert.equal(await contents.executeJavaScript('typeof window.attackStarted'), 'undefined');
      checks.push('opaque-sandbox-iframe-with-isolated-controller-and-script-free-source');
      const attack = await preview.readInteraction('A', 1);
      assert.equal(
        await contents.executeJavaScript("document.querySelector('dialog').open"),
        false,
      );
      assert.equal(attack.selection, null);
      assert.equal(attack.inlineRequest, undefined);
      assert.equal(attack.requestOpen, false);
      assert.equal(attack.zoom, 'fit');
      assert.equal(attack.target.fileId, 'A');
      assert.equal(attack.sourceHash, sourceHash);
      checks.push('main-world-forged-controller-and-synthetic-input-cannot-request');

      const privateFile = join(root, 'not-in-manifest.txt');
      await writeFile(privateFile, 'fixture-private-marker', { flag: 'wx' });
      for (const url of [
        'https://example.invalid/office-preview',
        'http://127.0.0.1:9/',
        pathToFileURL(privateFile).href,
        'file://preview-test.invalid/share/marker',
        'kite-preview://other-origin/index.html',
        `${origin}/missing`,
        `${origin}/%2e%2e/not-in-manifest.txt`,
        `${origin}/%2Fnot-in-manifest.txt`,
      ]) {
        const blocked = await contents.executeJavaScript(
          `fetch(${JSON.stringify(url)}).then(()=>false,()=>true)`,
        );
        assert.equal(blocked, true, url);
      }
      assert.equal(
        await contents.executeJavaScript(`fetch('${origin}/presentation.pptx')
        .then(r=>r.arrayBuffer()).then(b=>crypto.subtle.digest('SHA-256',b))
        .then(d=>Array.from(new Uint8Array(d), n=>n.toString(16).padStart(2,'0')).join(''))`),
        sourceHash,
      );
      assert.equal(
        (
          await primary.webContents.session
            .fetch(`${origin}/presentation.pptx`)
            .catch(() => undefined)
        )?.ok ?? false,
        false,
      );
      assert.equal(
        await primary.webContents.executeJavaScript(
          `fetch('${origin}/presentation.pptx').then(()=>false,()=>true)`,
        ),
        true,
      );
      for (const [url, method] of [
        [`${origin}/missing`, 'GET'],
        [`${origin}/presentation.pptx`, 'POST'],
        [`${origin}/ppt/private.txt`, 'GET'],
        ['kite-preview://other-origin/index.html', 'GET'],
        [`${origin}/%2e%2e/not-in-manifest.txt`, 'GET'],
      ]) {
        const response = await primary.webContents.session
          .fetch(url!, { method })
          .catch(() => undefined);
        assert.equal(response?.ok ?? false, false);
      }
      assert.equal(
        await contents.executeJavaScript('window.open("https://example.invalid/") === null'),
        true,
      );
      const frameFailures: number[] = [];
      primary.webContents.on('did-fail-load', (_event, code, _message, url, mainFrame) => {
        if (!mainFrame && url === `${origin}/index.html`) frameFailures.push(code);
      });
      await contents.executeJavaScript(`(() => {
      const frame=document.createElement('iframe'); frame.src='${origin}/index.html';document.body.append(frame);
      const link=document.createElement('a');link.href='${origin}/presentation.pptx';link.download='forbidden.pptx';link.click();
    })()`);
      await pause();
      assert.equal(contents.url, `${origin}/index.html`);
      assert.ok(frameFailures.includes(-30), 'iframe rejected with ERR_BLOCKED_BY_CSP');
      checks.push('network-local-file-unc-cross-origin-path-method-popup-frame-denied');

      // An authorized host action may open a form; document scripts still cannot fill/send/read it.
      await preview.control('A', 1, { kind: 'request-edit' });
      const opened = await preview.readInteraction('A', 1);
      assert.equal(opened.requestOpen, true);
      assert.equal(opened.inlineRequest, undefined);
      const trusted = window.contentView.children.at(-1) as WebContentsView;
      const trustedContents = trusted.webContents;
      assert.notEqual(trusted, primary);
      assert.notEqual(trustedContents.session, primary.webContents.session);
      assert.equal(webPreferences(trustedContents).sandbox, true);
      assert.ok(!webPreferences(trustedContents).preload);
      assert.equal(
        await trustedContents.executeJavaScript('typeof kiteOfficeRequest'),
        'undefined',
      );
      const requestBounds = trusted.getBounds();
      const requestLayout = () =>
        trustedContents.executeJavaScript(`(()=>{
        const box=document.querySelector('.request'),input=box.querySelector('textarea');
        return {height:box.offsetHeight,field:input.offsetHeight,width:innerWidth,
          font:getComputedStyle(input).fontSize,buttons:[...box.querySelectorAll('button')].map(el=>[el.dataset.slot,el.querySelector('svg')?.getBoundingClientRect().width])};
      })()`);
      const initialLayout = await requestLayout();
      assert.ok(
        await contents.executeJavaScript(
          `[...document.querySelectorAll('.kite-office-request-trigger,.kite-office-context-menu button,.kite-thumbnail-button')].every(b=>b.dataset.slot==='button'&&getComputedStyle(b).fontSize==='13px')`,
        ),
      );
      trusted.setVisible(true);
      trusted.setBounds({ x: 20, y: 20, width: 420, height: 54 });
      await pause();
      const idle = await requestLayout();
      assert.ok(idle.height >= 70 && idle.height <= 76);
      assert.equal(idle.field, 20);
      trusted.setBounds({ x: 20, y: 20, width: 168, height: 122 });
      await pause();
      await trustedContents.executeJavaScript(`(()=>{
        const input=document.querySelector('textarea');
        input.value='一二三四五六七八九十';input.dispatchEvent(new Event('input'));
      })()`);
      const narrowLayout = await requestLayout();
      trusted.setBounds({ x: 20, y: 20, width: 420, height: 122 });
      await pause();
      const restoredLayout = await requestLayout();
      const diagnostics = JSON.stringify({ initialLayout, narrowLayout, restoredLayout });
      assert.equal(initialLayout.height, idle.height, diagnostics);
      assert.ok(narrowLayout.height >= idle.height && narrowLayout.height <= 120, diagnostics);
      assert.ok(narrowLayout.field <= 40, diagnostics);
      assert.equal(restoredLayout.height, idle.height, diagnostics);
      assert.equal(restoredLayout.font, '13px');
      assert.deepEqual(restoredLayout.buttons, Array(2).fill(['button', 13]));
      await trustedContents.executeJavaScript(
        `document.querySelector('textarea').value='line\\n'.repeat(8)`,
      );
      assert.equal((await requestLayout()).field, 100);
      await verifyOfficeScrollbar(trustedContents, 'textarea');
      await trustedContents.executeJavaScript(`document.querySelector('textarea').value=''`);
      assert.equal((await requestLayout()).height, idle.height);
      trusted.setBounds(requestBounds);
      await trustedContents.executeJavaScript(`(() => {
      const input=document.querySelector('textarea');input.value='trusted-input-marker';
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
      document.querySelector('[data-send]').click();
    })()`);
      await contents.executeJavaScript(`(() => {
      window.kiteOfficeRequest.pending={serial:100,prompt:'forged'};
      window.postMessage({method:'submit',prompt:'forged'},'*');
      document.querySelector('[data-path]').setAttribute('data-path','/slide[999]/evil');
      document.querySelector('[data-path]').textContent='replacement';
    })()`);
      const pending = await preview.readInteraction('A', 1);
      assert.equal(pending.inlineRequest, undefined);
      assert.equal(
        await contents.executeJavaScript(
          'document.body.textContent.includes("trusted-input-marker")',
        ),
        false,
      );
      assert.equal(
        await trustedContents.executeJavaScript('document.querySelector("textarea").value'),
        'trusted-input-marker',
      );
      assert.equal(
        await trustedContents.executeJavaScript(
          'fetch("https://example.invalid/").then(()=>false,()=>true)',
        ),
        true,
      );
      checks.push('separate-script-free-input-not-readable-or-submittable-by-document');

      const oldSession = primary.webContents.session;
      const multi = await JSZip.loadAsync(body);
      const slideXml = await multi.file('ppt/slides/slide1.xml')!.async('string');
      const secondShape = slideXml
        .match(/<p:sp>.*?<\/p:sp>/)![0]
        .replace('id="2"', 'id="3"')
        .replace('y="95250"', 'y="1400000"');
      multi.file(
        'ppt/slides/slide1.xml',
        slideXml.replace('</p:spTree>', secondShape + '</p:spTree>'),
      );
      multi.file('ppt/slides/slide2.xml', slideXml);
      const pres = 'ppt/presentation.xml',
        rels = 'ppt/_rels/presentation.xml.rels';
      multi.file(
        pres,
        (await multi.file(pres)!.async('string')).replace(
          '</p:sldIdLst>',
          '<p:sldId id="257" r:id="rId2"/></p:sldIdLst>',
        ),
      );
      multi.file(
        rels,
        (await multi.file(rels)!.async('string')).replace(
          '</Relationships>',
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>',
        ),
      );
      const editSource = await multi.generateAsync({ type: 'nodebuffer' });
      let prompts = 0;
      const originalSave = dialog.showSaveDialog;
      await mkdir(join(root, 'chosen'));
      const existing = join(root, 'existing.pptx');
      await writeFile(existing, 'untouched');
      dialog.showSaveDialog = async () => ({
        canceled: ++prompts === 1,
        filePath: prompts === 2 ? existing : join(root, 'chosen', `自选 文件 ${prompts}.pptx`),
      });
      const second = await open('B', editSource);
      assert.equal(second.status, 'frame');
      if (second.status !== 'frame') throw Error('expected preview frame');
      assert.equal(trustedContents.isDestroyed(), true);
      assert.equal(
        await contents.executeJavaScript("fetch('presentation.pptx').then(()=>false,()=>true)"),
        true,
      );
      let editFrame = await mountFrame(primary.webContents, second.url);
      await primary.webContents.executeJavaScript(
        "document.querySelector('iframe').scrollIntoView({block:'end'})",
      );
      await preview.attachFrame('B', 1);
      assert.equal(contents.isDestroyed(), true);
      await assert.rejects(preview.readInteraction('A', 1), /preview_replaced/);
      await assert.rejects(
        preview.settleRequest('A', 1, 'attack', { status: 'accepted' }),
        /preview_replaced/,
      );
      const current = await preview.readInteraction('B', 1);
      assert.equal(current.target.fileId, 'B');
      assert.equal(current.inlineRequest, undefined);
      assert.equal(current.requestOpen, false);
      assert.equal(
        (await oldSession.fetch(`${origin}/index.html`).catch(() => undefined))?.ok ?? false,
        false,
      );
      checks.push('replacement-retires-old-document-input-resource-and-request');
      const click = async (selector: string, count = 1) => {
        await editFrame.executeJavaScript(`(() => {
          const el=document.querySelector(${JSON.stringify(selector)});
          if(el?.closest('.deck-panel'))el.scrollIntoView({block:'nearest'});
        })()`);
        // Focusing a format field may scroll the outer fixture viewport.
        await primary.webContents.executeJavaScript(
          'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))',
        );
        const frame = await primary.webContents.executeJavaScript(
          "document.querySelector('iframe').getBoundingClientRect().toJSON()",
        );
        const point = (await editFrame.executeJavaScript(
          `document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().toJSON()`,
        )) as DOMRect;
        if (!point) assert.fail(selector + JSON.stringify(await state()));
        for (let i = 1; i <= count; i++)
          for (const type of ['mousePressed', 'mouseReleased']) {
            await primary.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
              type,
              button: 'left',
              clickCount: i,
              x: frame.x + point.x + point.width / 2,
              y: frame.y + point.y + point.height / 2,
            });
          }
        await pause();
      };
      const state = () =>
        editFrame.executeJavaScript(`({
        open:document.querySelector('dialog').open,
        text:document.querySelector('dialog [data-object="2"]')?.textContent,
        x:parseFloat(document.querySelector('.deck-picture [data-object="2"]')?.style.left),
        error:document.querySelector('dialog [role=alert]')?.textContent,
        active:document.activeElement?.outerHTML.slice(0,120),
        controls:document.querySelector('dialog')?.innerText.slice(0,200)
      })`) as Promise<{ open: boolean; text: string; x: number; error: string }>;
      const action = (name: string) => click('[data-action=' + name + ']');
      const keyStroke = slideKeys(primary.webContents);
      const waitFor = async (predicate: string) => {
        for (let i = 0; i < 45; i++) {
          if (await editFrame.executeJavaScript(predicate)) return;
          await pause();
        }
        assert.fail(predicate + JSON.stringify(await state()));
      };
      const waitPage = (index: number, count: number) =>
        waitFor(
          `document.querySelector('.deck-thumbs [aria-current=true]')?.dataset.page==='${index - 1}'&&document.querySelector('.deck-thumbs').children.length===${count}`,
        );
      const ready = () =>
        waitFor(
          "document.querySelector('dialog [data-object]') && !document.querySelector('.deck-tools').inert && document.querySelector('.deck-picture').ariaBusy==='false'",
        );
      await pause();
      await ready();
      await click('dialog [data-object="2"]');
      const before = await state();
      assert.equal(
        await editFrame.executeJavaScript(`(()=>{
          const deck=document.querySelector('dialog.kite-deck');
          deck.focus({preventScroll:true});
          return document.activeElement===deck && getComputedStyle(deck).outlineStyle==='none';
        })()`),
        true,
      );
      assert.equal(
        await editFrame.executeJavaScript(
          `[...document.querySelectorAll('dialog button,dialog input')].every(el=>el.dataset.slot && getComputedStyle(el).fontSize==='13px') && [...document.querySelectorAll('dialog button svg:not(.deck-thumbnail *)')].every(el=>getComputedStyle(el).width==='13px')`,
        ),
        true,
      );
      assert.equal(
        await editFrame.executeJavaScript(
          "!!document.querySelector('.deck-tools :is([data-action=pages],[data-action=previous],[data-action=next],[data-action=close],[data-action=save])')",
        ),
        false,
      );
      assert.equal(prompts, 0);
      const copyPath = async () => {
        const name = await editFrame.executeJavaScript(
          "document.querySelector('.deck-copy').title",
        );
        return join(root, 'chosen', name as string);
      };
      const saveWorking = async (asNew = false) => {
        if (asNew) {
          await action('save-options');
          await action('save-as');
        } else await keyStroke('KeyS', 83, 2);
        await waitFor(
          "!document.querySelector('.deck-tools').inert && !document.querySelector('.deck-copy').hasAttribute('data-dirty')",
        );
        assert.equal((await state()).error, '');
        return copyPath();
      };
      assert.ok(before.open && before.text.includes('attackStarted'), JSON.stringify(before));
      const replace = async (selector: string, value: string) => {
        await editFrame.executeJavaScript(
          `(()=>{const field=document.querySelector(${JSON.stringify(selector)}); if(field.isContentEditable){field.focus();document.getSelection().selectAllChildren(field);}else field.select()})()`,
        );
        await primary.webContents.debugger.sendCommand('Input.insertText', { text: value });
      };
      const title = 'Kite 中文 & <2026>';
      const first = 'dialog [data-object="2"]';
      const textGeometry = () =>
        editFrame.executeJavaScript(`(()=>{
        const span=document.querySelector('.deck-picture [data-object="2"] span');
        const style=getComputedStyle(span);
        return [span.getBoundingClientRect().toJSON(),style.font,style.color,style.backgroundColor];
      })()`);
      await primary.webContents.executeJavaScript(`
        window.slideEvents=[];
        window.addEventListener('message',event=>{
          if(event.isTrusted && event.origin==='null' && event.source===document.querySelector('iframe').contentWindow &&
            ['kite:slides-dirty','kite:slides-clean'].includes(event.data)) window.slideEvents.push(event.data);
        });
      `);
      const initialText = await textGeometry();
      await click(first, 2);
      await waitFor("!!document.querySelector('.deck-text [data-deck-run]')");
      assert.deepEqual(await textGeometry(), initialText);
      assert.equal(prompts, 0);
      assert.ok(
        await editFrame.executeJavaScript(
          "document.activeElement.isContentEditable && document.getSelection().isCollapsed && !document.querySelector('.deck-text input')",
        ),
      );
      await primary.webContents.debugger.sendCommand('Input.insertText', { text: '光标' });
      await waitFor("document.querySelector('.deck-text').textContent.includes('光标')");
      await keyStroke('Escape', 27);
      for (
        let i = 0;
        i < 20 && !(await primary.webContents.executeJavaScript('window.slideEvents.length>=2'));
        i++
      )
        await pause();
      assert.deepEqual(await primary.webContents.executeJavaScript('window.slideEvents'), [
        'kite:slides-dirty',
        'kite:slides-clean',
      ]);
      assert.equal((await state()).text, before.text);
      await click(first, 2);
      await waitFor("!!document.querySelector('.deck-text [data-deck-run]')");
      await replace('.deck-text [data-deck-run]', title);
      await action('undo');
      await ready();
      assert.equal((await state()).text, before.text);
      await action('redo');
      await waitFor(
        "document.querySelector('dialog [data-object]')?.textContent.includes('Kite 中文')",
      );
      const drag = slideDrag(primary.webContents, () => editFrame, ready, pause);
      const zoomDeck = (id: string, value: number | 'fit') =>
        preview.control(id, 1, { kind: 'zoom', value });
      await zoomDeck('B', 0.5);
      await verifyOffSlide(editFrame, drag, keyStroke, ready);
      await zoomDeck('B', 0.75);
      await verifyMulti(primary.webContents, editFrame, keyStroke, ready);
      await inline.verifyMulti(preview, window as NativeRootWindow, action, ready, waitFor);
      await keyStroke('Escape', 27);
      await drag(first, 30, 15);
      assert.ok(Number((await state()).x) > Number(before.x), JSON.stringify(await state()));
      await drag('[data-grip=se]', 35, 20);
      await drag('dialog [data-object="3"]', 15, 10, 8);
      assert.equal(
        await editFrame.executeJavaScript("document.querySelectorAll('.deck-outline').length"),
        3,
      );
      const width = () =>
        editFrame.executeJavaScript(
          "document.querySelector('.deck-outline').getBoundingClientRect().width",
        ) as Promise<number>;
      const originalWidth = await width();
      await drag('[data-grip=se]', 18, 12);
      assert.ok((await width()) > originalWidth + 15);
      await action('undo');
      await ready();
      assert.equal(await width(), originalWidth);
      await keyStroke('Delete', 46);
      await waitFor(
        "document.querySelector('.deck-picture').ariaBusy==='false' && !document.querySelector('.deck-picture [data-object]')",
      );
      await action('undo');
      await ready();
      assert.equal(
        await editFrame.executeJavaScript(
          "document.querySelectorAll('.deck-picture [data-object]').length",
        ),
        2,
      );
      await click(first);
      assert.equal(
        await editFrame.executeJavaScript(
          "!!document.querySelector('.deck-inspector,[data-axis]')",
        ),
        false,
      );
      const editedX = (await state()).x;
      const thumbnails = () =>
        editFrame.executeJavaScript(`Array.from(document.querySelectorAll('.deck-thumbs .deck-thumbnail'), el=>({
          part:el.dataset.part, text:el.textContent, left:el.getBoundingClientRect().left
        }))`) as Promise<Array<{ part: string; text: string; left: number }>>;
      await waitFor("document.querySelector('.deck-thumbnail').textContent.includes('Kite 中文')");
      const initialThumbs = await thumbnails();
      assert.equal(initialThumbs.length, 2);
      assert.ok(initialThumbs[1]!.text.includes('attackStarted'));
      await zoomDeck('B', 'fit');
      await pause();
      await editFrame.executeJavaScript(`(()=>{
        const viewport=document.querySelector('.deck-scroll');
        const page=document.querySelector('.deck-page');
        const rail=document.querySelector('.deck-rail');
        window.layoutSamples=[];
        function sample(){
          const rect=page.getBoundingClientRect(), frame=viewport.getBoundingClientRect();
          const row=[frame.width,frame.height,rect.x,rect.y,rect.width,rect.height,rail.getBoundingClientRect().top];
          if(String(window.layoutSamples.at(-1))!==String(row))window.layoutSamples.push(row);
          window.sampleId=requestAnimationFrame(sample);
        }
        sample();
      })()`);
      const panelBounds = () =>
        editFrame.executeJavaScript(
          "document.querySelector('.deck-panel').getBoundingClientRect().toJSON()",
        ) as Promise<DOMRect>;
      await action('format-panel');
      const panelOrigin = await panelBounds();
      await verifyOfficeScrollbar(editFrame, '.deck-panel-body');
      await verifyOfficeScrollbar(editFrame, '.deck-font-list');
      assert.ok(
        await editFrame.executeJavaScript(`(()=>{
        const panel=document.querySelector('.deck-panel'),body=panel.querySelector('.deck-panel-body');
        const head=panel.querySelector('.deck-panel-handle'),top=head.getBoundingClientRect().top;
        const outer=panel.getBoundingClientRect(),inner=body.getBoundingClientRect();
        body.scrollTop=body.scrollHeight;
        const stable=body.scrollTop>0 && head.getBoundingClientRect().top===top;
        body.scrollTop=0;
        return stable && inner.top>=head.getBoundingClientRect().bottom && outer.right-inner.right>=4 &&
          outer.bottom-inner.bottom>=8 && body.scrollWidth<=body.clientWidth+1;
      })()`),
      );
      await drag('.deck-panel-handle', -240, 65);
      const movedPanel = await panelBounds();
      assert.ok(
        Math.abs(movedPanel.x - panelOrigin.x + 240) < 1 &&
          Math.abs(movedPanel.y - panelOrigin.y - 65) < 1,
        JSON.stringify({ panelOrigin, movedPanel }),
      );
      await drag('.deck-panel-handle', -120, 30, 0, true);
      assert.deepEqual(await panelBounds(), movedPanel);
      await action('hide-panel');
      await action('format-panel');
      assert.deepEqual(await panelBounds(), movedPanel);
      for (const page of ['page-1', 'page-0']) {
        await action(page);
        await ready();
        const bounds = await panelBounds();
        assert.equal(bounds.x, movedPanel.x);
        assert.equal(bounds.y, movedPanel.y);
      }
      const workspaceLeft = Number(
        await editFrame.executeJavaScript(
          "document.querySelector('.deck-workspace').getBoundingClientRect().left",
        ),
      );
      // Release short of either boundary so ordinary clamping cannot pass this test.
      await drag('.deck-panel-handle', workspaceLeft + 18 - movedPanel.left, 0);
      const dockedLeft = await panelBounds();
      assert.ok(Math.abs(dockedLeft.left - workspaceLeft - 8) < 1);
      assert.equal(dockedLeft.top, movedPanel.top);
      await drag('.deck-panel-handle', 100, 20, 0, true);
      assert.deepEqual(await panelBounds(), dockedLeft);
      await drag('.deck-panel-handle', panelOrigin.left - dockedLeft.left - 10, 0);
      const dockedRight = await panelBounds();
      assert.ok(Math.abs(dockedRight.right - panelOrigin.right) < 1);
      assert.equal(dockedRight.top, movedPanel.top);
      await drag('.deck-panel-handle', -120, 0);
      assert.ok(Math.abs((await panelBounds()).left - panelOrigin.left + 120) < 1);
      await click('.deck-panel-handle', 2);
      const resetPanel = await panelBounds();
      assert.equal(resetPanel.left, panelOrigin.left);
      assert.equal(resetPanel.top, panelOrigin.top);
      await action('hide-panel');
      for (const actionName of ['format-panel', 'hide-panel']) {
        await action(actionName);
        assert.equal(
          await editFrame.executeJavaScript("document.querySelector('.deck-panel').hidden"),
          actionName === 'hide-panel',
        );
      }
      await pause();
      const samples = (await editFrame.executeJavaScript(
        'cancelAnimationFrame(window.sampleId);window.layoutSamples',
      )) as number[][];
      assert.equal(samples.length, 1, JSON.stringify(samples));
      await zoomDeck('B', 1.75);
      const position = () =>
        editFrame.executeJavaScript(
          "(()=>{const el=document.querySelector('.deck-scroll');return [el.scrollLeft,el.scrollTop]})()",
        ) as Promise<number[]>;
      await editFrame.executeJavaScript("document.querySelector('.deck-scroll').scrollTo(110,70)");
      const pan = await position();
      assert.ok(pan[0]! > 0);
      await action('format-panel');
      await drag('.deck-panel-handle', -240, 65);
      await click('.deck-panel-handle', 2);
      assert.ok(Math.abs((await panelBounds()).x - panelOrigin.x) < 1);
      assert.deepEqual(await position(), pan);
      await action('hide-panel');
      assert.deepEqual(await position(), pan);
      await zoomDeck('B', 2);
      await zoomDeck('B', 1.75);
      const restoredPan = await position();
      assert.ok(
        restoredPan.every((v, i) => Math.abs(v - pan[i]!) <= 1),
        JSON.stringify({ pan, restoredPan }),
      );
      await action('page-1');
      await ready();
      assert.deepEqual(await position(), restoredPan, JSON.stringify(samples));
      await action('page-0');
      await ready();
      await zoomDeck('B', 'fit');
      assert.deepEqual(await thumbnails(), initialThumbs);
      await editFrame.executeJavaScript(`(()=>{
        const list=document.querySelector('.deck-thumbs');
        window.thumbReplacements=0;
        window.thumbObserver=new MutationObserver(records=>window.thumbReplacements+=records.length);
        window.thumbObserver.observe(list,{childList:true,subtree:true});
      })()`);
      for (const at of [1, 0, 1, 0]) {
        await action('page-' + at);
        await ready();
        assert.deepEqual(await thumbnails(), initialThumbs);
        assert.equal(
          await editFrame.executeJavaScript(
            "document.querySelector('.deck-thumbs [aria-current=true]').dataset.page",
          ),
          String(at),
        );
      }
      assert.equal(
        await editFrame.executeJavaScript(`(()=>{
        window.thumbObserver.disconnect();
        delete window.thumbObserver;
        return window.thumbReplacements;
      })()`),
        0,
      );
      await keyStroke('PageDown', 34);
      await ready();
      await waitPage(2, 2);
      await click(first, 2);
      await replace('.deck-text [data-deck-run]', 'Second page edited');
      await waitFor(
        "document.querySelector('.deck-text [data-deck-run]')?.textContent==='Second page edited'",
      );
      await action('page-0');
      await ready();
      await waitPage(1, 2);
      assert.ok((await thumbnails())[1]!.text.includes('Second page edited'));
      await action('undo');
      await ready();
      await waitPage(2, 2);
      assert.equal((await state()).text, before.text);
      await action('redo');
      await waitFor(
        "document.querySelector('dialog [data-object]')?.textContent.includes('Second page edited')",
      );
      await action('page-0');
      await ready();
      const count = () => prompts;
      const working = await slideFiles.firstSave(
        count,
        keyStroke,
        waitFor,
        existing,
        action,
        copyPath,
      );
      assert.equal(working, join(root, 'chosen', '自选 文件 3.pptx'));
      const originalDialog = dialog.showSaveDialog;
      const copy = await slideFiles.verifySlideSaves({
        root,
        working,
        original: originalSnapshot,
        input: editSource,
        save: saveWorking,
        exportFile: () => preview.control('B', 1, { kind: 'save-slide-copy' }),
        undo: async () => {
          await action('undo');
          await ready();
        },
        retry: async () => {
          await keyStroke('KeyS', 83, 2);
          await waitFor(
            "document.querySelector('.deck-copy[data-dirty] .deck-save-caption')?.textContent==='保存' && !!document.querySelector('.kite-deck [role=alert]').textContent",
          );
        },
      });
      assert.equal(prompts, 3);
      const output = await JSZip.loadAsync(await readFile(copy), { checkCRC32: true });
      const input = await JSZip.loadAsync(editSource);
      const restored = await JSZip.loadAsync(await readFile(working), { checkCRC32: true });
      for (const [part, reference] of [
        ['ppt/slides/slide1.xml', output],
        ['ppt/slides/slide2.xml', input],
      ] as const) {
        assert.deepEqual(
          await restored.file(part)!.async('nodebuffer'),
          await reference.file(part)!.async('nodebuffer'),
        );
      }
      for (const name of Object.keys(input.files)) {
        if (
          name === 'ppt/slides/slide2.xml' ||
          name === 'ppt/slides/slide1.xml' ||
          input.files[name]!.dir
        )
          continue;
        assert.deepEqual(
          await output.file(name)?.async('nodebuffer'),
          await input.file(name)?.async('nodebuffer'),
        );
      }
      assert.ok(
        (await output.file('ppt/slides/slide2.xml')!.async('string')).includes(
          'Second page edited',
        ),
      );
      const xml = await output.file('ppt/slides/slide1.xml')!.async('string');
      const geometry = (source: string) =>
        Array.from(source.matchAll(/<p:sp>.*?<\/p:sp>/gs), ([shape]) => {
          const offset = shape.match(/<a:off x="(\d+)" y="(\d+)"/)!;
          const extent = shape.match(/<a:ext cx="(\d+)" cy="(\d+)"/)!;
          return {
            x: Number(offset[1]),
            y: Number(offset[2]),
            w: Number(extent[1]),
            h: Number(extent[2]),
          };
        });
      const initial = geometry(await input.file('ppt/slides/slide1.xml')!.async('string'));
      const changed = geometry(xml);
      assert.ok(changed[1]!.y > initial[1]!.y && changed[1]!.x > initial[1]!.x);
      assert.ok(changed[0]!.w > initial[0]!.w && changed[0]!.h > initial[0]!.h);
      assert.ok(changed[0]!.x > initial[0]!.x && Math.abs(changed[0]!.x - editedX * 9525) < 10);
      assert.ok(xml.includes('Kite 中文 &amp; &lt;2026'), xml.slice(0, 1500));
      assert.ok(
        await editFrame.executeJavaScript(
          `document.querySelector('.slide [data-path]').textContent.includes(${JSON.stringify(before.text)})`,
        ),
      );
      const reopened = await open('copy', await readFile(copy));
      if (reopened.status !== 'frame') throw Error('expected copy frame');
      editFrame = await mountFrame(primary.webContents, reopened.url);
      await preview.attachFrame('copy', 1);
      await pause();
      await ready();
      await click('dialog [data-object="2"]');
      const saved = await state();
      assert.ok(saved.text.includes(title));
      assert.equal(saved.x, editedX);
      await drag('[data-grip=rotate]', 46, 12);
      await action('properties');
      await verifyRotation(editFrame, click, ready);
      await action('align-4');
      await ready();
      assert.ok(
        await editFrame.executeJavaScript(`(()=>{
        const page=document.querySelector('.deck-page').getBoundingClientRect();
        const box=document.querySelector('.deck-outline').getBoundingClientRect();
        return Math.abs(page.top+page.height/2-box.top-box.height/2)<1;
      })()`),
      );
      assert.equal(
        await editFrame.executeJavaScript(
          "!!document.querySelector('.deck-layers,[data-action^=layer-],[data-axis=angle]')",
        ),
        false,
      );
      await action('hide-panel');
      const verifyThumbs = await watchThumbnails(editFrame);
      await action('add-slide');
      const settled = () =>
        waitFor(
          "document.querySelector('.deck-picture').ariaBusy==='false' && !document.querySelector('.deck-tools').inert",
        );
      await settled();
      await waitPage(2, 3);
      await verifyThumbs();
      const png = join(root, 'local-picture.png');
      await writeFile(
        png,
        nativeImage
          .createFromBitmap(Buffer.alloc(128 * 64 * 4, 255), { width: 128, height: 64 })
          .toPNG(),
        { flag: 'wx' },
      );
      const port = primary.webContents.debugger;
      const { targetInfos } = await port.sendCommand('Target.getTargets');
      const sub = targetInfos.find(
        (t: { url: string; type: string }) => t.type === 'iframe' && t.url === editFrame.url,
      );
      const session = sub
        ? (
            await port.sendCommand('Target.attachToTarget', {
              targetId: sub.targetId,
              flatten: true,
            })
          ).sessionId
        : undefined;
      const { root: dom } = await port.sendCommand(
        'DOM.getDocument',
        { depth: -1, pierce: true },
        session,
      );
      const docNode = session
        ? dom
        : dom.children.find((n: { nodeName: string }) => n.nodeName === 'HTML');
      const owner = session
        ? docNode
        : (
            await port.sendCommand('DOM.describeNode', {
              nodeId: (
                await port.sendCommand('DOM.querySelector', {
                  nodeId: docNode.nodeId,
                  selector: 'iframe',
                })
              ).nodeId,
              depth: 1,
              pierce: true,
            })
          ).node.contentDocument;
      const { nodeId } = await port.sendCommand(
        'DOM.querySelector',
        { nodeId: owner.nodeId, selector: 'dialog input[type=file]' },
        session,
      );
      await port.sendCommand('DOM.setFileInputFiles', { nodeId, files: [png] }, session);
      await ready();
      await waitFor("!!document.querySelector('.deck-picture img')?.naturalWidth");
      const distance = await editFrame.executeJavaScript(
        'document.querySelector(\'[data-page="0"]\').getBoundingClientRect().left-document.querySelector(\'[data-page="1"]\').getBoundingClientRect().left',
      );
      assert.ok(Number(distance) < 0);
      await drag('[data-page="1"]', Number(distance), 0);
      await waitPage(1, 3);
      await waitFor(
        '!!document.querySelector(\'[data-page="0"] .deck-thumbnail img\')?.naturalWidth',
      );
      assert.ok((await thumbnails())[1]!.text.includes(title));
      await action('undo');
      await ready();
      await waitPage(2, 3);
      await waitFor(
        '!!document.querySelector(\'[data-page="1"] .deck-thumbnail img\')?.naturalWidth',
      );
      assert.ok((await thumbnails())[0]!.text.includes(title));
      const verifyMove = await watchThumbnails(editFrame);
      await action('up-slide');
      await ready();
      await verifyMove();
      await keyStroke('PageDown', 34);
      await ready();
      await keyStroke('PageDown', 34);
      await ready();
      await action('remove-slide');
      await ready();
      await action('undo');
      await ready();
      assert.ok((await state()).text.includes('Second page edited'));
      await action('redo');
      await ready();
      await action('insert-text');
      await waitFor("!!document.querySelector('.deck-text [data-deck-run]')");
      await replace('.deck-text [data-deck-run]', 'Kite 编辑示例');
      await keyStroke('Enter', 13, 8);
      await waitFor("document.querySelectorAll('.deck-text [data-deck-run]').length===2");
      await keyStroke('Backspace', 8);
      await waitFor("document.querySelectorAll('.deck-text [data-deck-run]').length===1");
      await action('format-panel');
      await ready();
      const format = async (key: string, value: string) => {
        const selector = '[data-format="' + key + '"]';
        await editFrame.executeJavaScript(
          `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`,
        );
        await replace(selector, value);
        await waitFor(
          `document.querySelector(${JSON.stringify(selector)}).value===${JSON.stringify(value)}`,
        );
        await port.sendCommand('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
        });
        await port.sendCommand('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
        });
        await ready();
      };
      await format('font', 'Microsoft YaHei');
      await format('size', '24');
      await action('bold');
      await ready();
      await action('paragraph-ctr');
      await ready();
      await format('color', '154578');
      await format('spacing', '32');
      await action('shapes');
      await action('shape-options');
      await action('shape-roundRect');
      await ready();
      await keyStroke('Backspace', 8);
      await ready();
      await waitFor('!document.querySelector(\'.deck-picture [data-object="5"]\')');
      await action('undo');
      await ready();
      await waitFor('!!document.querySelector(\'.deck-picture [data-object="5"]\')');
      await action('undo');
      await ready();
      assert.equal(
        await editFrame.executeJavaScript(
          "document.querySelectorAll('.deck-picture [data-object]').length",
        ),
        3,
      );
      await action('redo');
      await ready();
      await action('hide-panel');
      await click('.deck-picture [data-object="5"]');
      await action('format-panel');
      await format('fill', '7CC8ED');
      await format('fillOpacity', '80');
      await action('expand-radius');
      await format('radius', '25');
      await action('expand-border');
      await format('border', '215781');
      await format('weight', '2');
      await action('dash-dash');
      await ready();
      await action('expand-shadow');
      await action('shadow-2');
      await ready();
      await keyStroke('Escape', 27);
      await format('page', 'ECF3FA');
      await action('undo');
      await ready();
      assert.equal(
        await editFrame.executeJavaScript("document.querySelector('[data-format=page]').value"),
        '',
      );
      await action('redo');
      await ready();
      assert.equal(
        await editFrame.executeJavaScript("document.querySelector('[data-format=page]').value"),
        'ECF3FA',
      );
      const structured = await saveWorking(true);
      const deckZip = await JSZip.loadAsync(await readFile(structured), { checkCRC32: true });
      const styled = await deckZip.file('ppt/slides/slide1.xml')!.async('string');
      for (const token of [
        'Kite 编辑示例',
        'typeface="Microsoft YaHei"',
        'sz="2400"',
        'b="1"',
        'algn="ctr"',
        'val="154578"',
        'val="3200"',
        'val="7CC8ED"',
        'val="80000"',
        'val 25000',
        'val="215781"',
        'w="25400"',
        'val="dash"',
        'blurRad="101600"',
        'val="ECF3FA"',
      ])
        assert.ok(styled.includes(token), token);
      assert.ok(!deckZip.file('ppt/slides/slide2.xml'));
      assert.ok((await deckZip.file('ppt/slides/slide1.xml')!.async('string')).includes('rot="'));
      assert.ok((await deckZip.file('ppt/slides/slide3.xml')!.async('string')).includes('p:pic'));
      assert.equal(deckZip.file(/^ppt\/media\/kite.*png$/).length, 1);
      const finalFrame = await open('final', await readFile(structured));
      if (finalFrame.status !== 'frame') throw Error('expected deck');
      editFrame = await mountFrame(primary.webContents, finalFrame.url);
      await preview.attachFrame('final', 1);
      await waitFor(
        "document.querySelectorAll('.main .slide').length===2&&!!document.querySelector('.main .slide img')?.naturalWidth",
      );
      await ready();
      await keyStroke('PageDown', 34);
      await ready();
      await click('.deck-picture [data-object="5"]');
      await action('format-panel');
      const readField = (key: string) =>
        editFrame.executeJavaScript(`document.querySelector('[data-format="${key}"]').value`);
      assert.equal(await readField('radius'), '25');
      assert.equal(await readField('fill'), '7CC8ED');
      assert.equal(await readField('fillOpacity'), '80');
      assert.equal(await readField('weight'), '2');
      await action('hide-panel');
      const overlap = (await editFrame.executeJavaScript(`(()=>{
        const rect=id=>document.querySelector('.deck-picture [data-object="'+id+'"]').getBoundingClientRect();
        const a=rect(4),b=rect(5);
        return [a.x+a.width/2-b.x-b.width/2,a.y+a.height/2-b.y-b.height/2];
      })()`)) as [number, number];
      await drag('.deck-picture [data-object="5"]', overlap[0], overlap[1]);
      await drag('.deck-picture [data-object="5"]', 0, 0, 1);
      await waitFor("document.querySelector('[data-format=font]').value==='Microsoft YaHei'");
      await action('undo');
      await ready();
      await click('.deck-picture [data-object="5"]');
      assert.equal(
        await editFrame.executeJavaScript(
          "document.querySelector('[data-action=shadow-2]').getAttribute('aria-pressed')",
        ),
        'true',
      );
      await click('.deck-picture [data-object="4"]');
      await action('format-panel');
      assert.equal(await readField('font'), 'Microsoft YaHei');
      assert.equal(await readField('size'), '24');
      assert.equal(await readField('color'), '154578');
      await editFrame.executeJavaScript("document.querySelector('[data-format=font]').select()");
      await keyStroke('Delete', 46);
      assert.equal(await readField('font'), '');
      assert.ok(
        await editFrame.executeJavaScript(
          '!!document.querySelector(\'.deck-picture [data-object="4"]\')',
        ),
      );
      await action('hide-panel');
      await click('.deck-picture [data-object="4"]');
      await keyStroke('Backspace', 8);
      await ready();
      await waitFor('!document.querySelector(\'.deck-picture [data-object="4"]\')');
      await action('undo');
      await ready();
      await waitFor('!!document.querySelector(\'.deck-picture [data-object="4"]\')');
      await action('redo');
      await ready();
      const deletedCopy = await saveWorking(true);
      const deletedDeck = await JSZip.loadAsync(await readFile(deletedCopy), { checkCRC32: true });
      const kept = await deletedDeck.file('ppt/slides/slide1.xml')!.async('string');
      assert.ok(!kept.includes('Kite 编辑示例') && kept.includes('val 25000'));
      assert.equal(
        await (await JSZip.loadAsync(await readFile(structured)))
          .file('ppt/slides/slide1.xml')!
          .async('string'),
        styled,
      );
      await action('undo');
      await ready();
      await click('.deck-picture [data-object="4"]');
      await action('format-panel');
      await drag('.deck-panel-handle', -250, 0);
      await primary.webContents.executeJavaScript(
        "document.querySelector('iframe').style.width='360px'",
      );
      await waitFor("innerWidth<=360 && document.querySelector('.deck-panel').offsetWidth>0");
      await waitFor(`(()=>{
        const rail=document.querySelector('.deck-rail').getBoundingClientRect();
        const active=document.querySelector('.deck-thumbs [aria-current=true]').getBoundingClientRect();
        const list=document.querySelector('.deck-thumbs').getBoundingClientRect();
        const canvas=document.querySelector('.deck-workspace').getBoundingClientRect();
        return Math.abs(rail.top-canvas.bottom)<1 && Math.abs(rail.bottom-innerHeight)<1 && active.left>=list.left-1 && active.right<=list.right+1;
      })()`);
      await waitFor(`(()=>{
        const panel=document.querySelector('.deck-panel').getBoundingClientRect();
        const viewport=document.querySelector('.deck-scroll').getBoundingClientRect();
        return viewport.width===innerWidth && Math.abs(panel.left-viewport.left-8)<1 &&
          panel.top>viewport.top && panel.bottom<viewport.bottom;
      })()`);
      const pageBounds = () =>
        editFrame.executeJavaScript(
          "document.querySelector('.deck-page').getBoundingClientRect().toJSON()",
        );
      const narrowPage = await pageBounds();
      await drag('.deck-panel-handle', -100, 72);
      const clamped = await panelBounds();
      assert.ok(
        Math.abs(clamped.left - 8) < 1 &&
          clamped.bottom <=
            Number(
              await editFrame.executeJavaScript(
                "document.querySelector('.deck-workspace').getBoundingClientRect().bottom",
              ),
            ),
      );
      assert.deepEqual(await pageBounds(), narrowPage);
      await action('hide-panel');
      assert.deepEqual(await pageBounds(), narrowPage);
      await action('slide-tools');
      await action('format-panel');
      assert.deepEqual(await pageBounds(), narrowPage);
      assert.ok(
        await editFrame.executeJavaScript(`['.deck-panel','.deck-tools'].every(selector=>{
        const el=document.querySelector(selector);
        return el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1;
      })`),
      );
      await primary.webContents.executeJavaScript(
        "document.querySelector('iframe').style.width='600px'",
      );
      await waitFor(
        "innerWidth===600 && Math.abs(document.querySelector('.deck-panel').getBoundingClientRect().left-8)<1",
      );
      const widerPage = await pageBounds();
      await click('.deck-panel-handle strong', 2);
      await waitFor(
        "Math.abs(document.querySelector('.deck-panel').getBoundingClientRect().right-innerWidth+8)<1",
      );
      assert.deepEqual(await pageBounds(), widerPage);
      const withNotes = await JSZip.loadAsync(await readFile(deletedCopy));
      const firstRels = 'ppt/slides/_rels/slide3.xml.rels';
      withNotes.file(
        firstRels,
        (await withNotes.file(firstRels)!.async('string')).replace(
          '</Relationships>',
          '<Relationship Id="rNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
        ),
      );
      withNotes.file(
        'ppt/notesSlides/notesSlide1.xml',
        '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Speaker private 42</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
      );
      const deletionFrame = await open(
        'after-delete',
        await withNotes.generateAsync({ type: 'nodebuffer' }),
      );
      if (deletionFrame.status !== 'frame') throw Error('expected saved copy');
      editFrame = await mountFrame(primary.webContents, deletionFrame.url);
      await preview.attachFrame('after-delete', 1);
      assert.equal(
        await editFrame.executeJavaScript(
          "document.querySelectorAll('.main .slide')[1].querySelectorAll('[data-path]').length",
        ),
        3,
      );
      assert.equal(
        await editFrame.executeJavaScript(
          "document.querySelector('.main').textContent.includes('Kite 编辑示例')",
        ),
        false,
      );
      await ready();
      await keyStroke('PageDown', 34);
      await ready();
      await keyStroke('F5', 116);
      const presentationPage = (page: 1 | 2) =>
        waitFor(
          `document.querySelector('.deck-present-controls').textContent.includes('${page} / 2') && !!document.querySelector('.deck-show')`,
        );
      await presentationPage(1);
      assert.equal(
        await editFrame.executeJavaScript(
          "getComputedStyle(document.querySelector('.deck-show .deck-picture')).overflow",
        ),
        'hidden',
      );
      assert.equal((await preview.readInteraction('after-delete', 1, false)).presentation, true);
      const returnToEditor = async (show: BrowserWindow) => {
        for (let i = 0; i < 30 && !show.isDestroyed(); i++) await pause();
        assert.ok(show.isDestroyed());
        // After macOS full-screen playback an occluded editor can suspend new preview frames.
        if (process.platform === 'darwin') window.show();
        window.focus();
        primary.webContents.focus();
      };
      const audience = () =>
        BrowserWindow.getAllWindows().find(
          (w) => w.getTitle() === 'Kite · PowerPoint' && w.isVisible(),
        );
      for (let i = 0; i < 65 && !audience(); i++) await pause();
      const show = audience();
      assert.ok(show, JSON.stringify(await state()));
      if (process.platform === 'win32') assert.ok(show.isFullScreen());
      assert.equal(
        await show.webContents.executeJavaScript(
          'document.images[0].naturalWidth>0 && !document.body.textContent.trim()',
        ),
        true,
      );
      for (const type of ['mouseDown', 'mouseUp'] as const)
        show.webContents.sendInputEvent({ type, x: 80, y: 80, button: 'left', clickCount: 1 });
      await presentationPage(2);
      show.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Home' });
      await presentationPage(1);
      show.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      await waitFor("!document.querySelector('.deck-show')");
      await returnToEditor(show);
      await click('.deck-picture [data-object]');
      await keyStroke('Enter', 13, 11);
      await ready();
      assert.equal(
        await editFrame.executeJavaScript(
          "!!document.querySelector('.deck-show, .deck-speaker, .deck-notes') || document.body.innerText.includes('Speaker private 42')",
        ),
        false,
      );
      assert.equal(audience(), undefined);
      await keyStroke('Enter', 13, 3);
      await waitFor("!!document.querySelector('.deck-show')");
      for (let i = 0; i < 65 && !audience(); i++) await pause();
      const currentShow = audience();
      assert.ok(currentShow);
      currentShow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
      await presentationPage(2);
      await preview.control('after-delete', 1, { kind: 'presentation', value: false });
      await returnToEditor(currentShow);
      await preview.control('after-delete', 1, { kind: 'slide', value: 1 });
      await ready();
      await preview.control('after-delete', 1, { kind: 'zoom', value: 1.5 });
      assert.equal((await preview.readInteraction('after-delete', 1, false)).zoom, 1.5);
      await preview.control('after-delete', 1, { kind: 'zoom', value: 'fit' });
      for (const kind of [
        'bar',
        'line',
        'pie',
        'area',
        'scatter',
        'histogram',
        'waterfall',
        'funnel',
        'treemap',
        'table',
      ]) {
        await action('add-slide');
        await settled();
        await action('shapes');
        if (kind !== 'table') await action('chart-options');
        if (kind === 'bar') await verifyOfficeScrollbar(editFrame, '.deck-choices:not([hidden])');
        await action(kind === 'table' ? 'insert-table' : 'chart-' + kind);
        await waitFor("!!document.querySelector('.deck-data[open]')");
        if (kind === 'bar') await inline.verifyControls(waitFor);
        if (kind === 'histogram') await verifyOfficeScrollbar(editFrame, '.deck-data textarea');
        await action('data-apply');
        await ready();
        assert.equal((await state()).error, '', kind);
        if (kind === 'bar') {
          await inline.verifyInserted(preview, window as NativeRootWindow, action, ready, waitFor);
          await action('format-panel');
          await waitFor(
            "document.querySelector('.deck-panel strong').textContent==='图表' && !document.querySelector('[data-format=font]').offsetWidth",
          );
          await action('chart-type');
          await action('type-line');
          await ready();
          await format('series-0', '0655C9');
          await action('chart-legend');
          await ready();
          await action('chart-grid');
          await ready();
          await format('fill', 'F0F8FF');
          await action('hide-panel');
        }
        assert.equal(
          await editFrame.executeJavaScript(
            "document.querySelectorAll('.deck-picture [data-object]').length",
          ),
          1,
          kind,
        );
      }
      await preview.control('after-delete', 1, { kind: 'slide', value: 2 });
      await waitPage(2, 12);
      await ready();

      const chartCopy = join(root, 'charts.pptx');
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: chartCopy });
      try {
        assert.deepEqual(await preview.control('after-delete', 1, { kind: 'save-slide-copy' }), {
          kind: 'outputs.preview.slideCopy',
          handled: true,
        });
      } finally {
        dialog.showSaveDialog = originalDialog;
      }
      const chartBytes = await readFile(chartCopy);
      const chartZip = await JSZip.loadAsync(chartBytes, { checkCRC32: true });
      const pages = await Promise.all(
        chartZip.file(/^ppt\/slides\/slide\d+\.xml$/).map((f) => f.async('string')),
      );
      assert.equal(pages.filter((xml) => /<p:grpSp[ >]/.test(xml)).length, 9);
      assert.equal(
        pages.filter((xml) => xml.includes('<a:tbl>') && xml.includes('drawingml/2006/table'))
          .length,
        1,
      );
      const charts = await open('charts', await seedPin(chartZip));
      if (charts.status !== 'frame') throw Error('charts');
      editFrame = await mountFrame(primary.webContents, charts.url);
      await preview.attachFrame('charts', 1);
      await ready();
      await Promise.all(
        [11, 7, 1, 12, 4, 9, 11].map((value) =>
          preview.control('charts', 1, { kind: 'slide', value }),
        ),
      );
      await waitPage(11, 12);
      await ready();
      await waitFor(
        "document.querySelector('.deck-thumbs [aria-current=true]').dataset.page==='10' && document.querySelector('.deck-thumbs [aria-current=true] .deck-thumbnail').textContent===document.querySelector('.deck-picture').textContent",
      );
      const railOffset = () =>
        editFrame.executeJavaScript("document.querySelector('.deck-thumbs').scrollLeft");
      const offset = await railOffset();
      await verifyOfficeScrollbar(editFrame, '.deck-thumbs');
      assert.ok(Number(offset) > 0);
      await action('format-panel');
      await zoomDeck('charts', 1.5);
      await action('hide-panel');
      await zoomDeck('charts', 'fit');
      assert.equal(await railOffset(), offset);
      await action('page-9');
      await ready();
      for (const key of ['PageDown', 'PageUp', 'PageUp', 'PageDown'])
        await keyStroke(key, key === 'PageDown' ? 34 : 33);
      await ready();
      await waitPage(10, 12);
      await Promise.all(
        [8, 1, 7, 12, 2].map((value) => preview.control('charts', 1, { kind: 'slide', value })),
      );
      await waitPage(2, 12);
      await ready();
      await verifySlidePin(action, waitFor, replace);
      await click('.deck-picture [data-object]', 2);
      await waitFor("!!document.querySelector('.deck-data[open]')");
      await replace('.deck-data textarea', 'Jan,12\nFeb,23');
      await action('data-apply');
      await ready();
      await waitFor("document.querySelector('.deck-picture').textContent.includes('Jan')");
      await action('format-panel');
      await waitFor(
        "document.querySelector('[data-format=series-0]').value==='0655C9' && document.querySelector('[data-format=fill]').value==='F0F8FF' && document.querySelector('[data-action=chart-legend]').getAttribute('aria-checked')==='true' && document.querySelector('[data-action=chart-grid]').getAttribute('aria-checked')==='false'",
      );
      await action('hide-panel');

      await inline.verify(preview, window as NativeRootWindow, action, ready, waitFor);
      checks.push('pptx-edit-copy');
      assert.equal(await readFile(privateFile, 'utf8'), 'fixture-private-marker');
      assert.deepEqual(await readdir(join(root, 'downloads')), []);
      preview.close();
      // A full-slide background must not push the selected title's tools into a corner.
      const crowded = await JSZip.loadAsync(body);
      const backdrop = secondShape
        .replace('x="95250" y="1400000"', 'x="0" y="0"')
        .replace('cx="4000000" cy="500000"', 'cx="6096000" cy="3429000"')
        .replace('</p:spPr>', '<a:solidFill><a:srgbClr val="154F46"/></a:solidFill></p:spPr>')
        .replace(/<p:txBody>.*?<\/p:txBody>/s, '');
      crowded.file(
        'ppt/slides/slide1.xml',
        slideXml
          .replace('y="95250"', 'y="1400000"')
          .replace(
            '<p:spTree>',
            '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
              backdrop,
          )
          .replace(
            /<p:txBody>.*?<\/p:txBody>/s,
            '<p:txBody><a:bodyPr anchor="ctr"/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>轻享咖啡 | 从需求洞察到试销复盘</a:t></a:r></a:p></p:txBody>',
          ),
      );
      await copyFile(join(root, 'development', 'pptx-preview.js'), join(root, 'pptx-preview.js'));
      const canRefresh = () => canRefreshSlides(primary.webContents);
      const path = join(root, 'anchored.pptx');
      await writeFile(path, await crowded.generateAsync({ type: 'nodebuffer' }));
      const { local, anchored } = await slideFiles.openLocalSlides(
        preview,
        window as NativeRootWindow,
        path,
      );
      const beforeSaves = prompts;
      if (anchored.status !== 'frame') throw Error('expected slide with background');
      editFrame = await mountFrame(primary.webContents, anchored.url);
      await preview.attachFrame('anchored', 1);
      await ready();
      assert.equal(await canRefresh(), true);
      await click('.deck-picture [data-object="2"]');
      const checkToolbar = async () => {
        const geometry = (await editFrame.executeJavaScript(`(()=>{
          const rect=s=>document.querySelector(s).getBoundingClientRect();
          const box=rect('.deck-outline'),tools=rect('.deck-context'),turn=rect('.deck-turn');
          return {dx:tools.left+tools.width/2-box.left-box.width/2,gap:turn.top-tools.bottom,width:tools.width};
        })()`)) as { dx: number; gap: number; width: number };
        assert.ok(
          geometry.width > 0 && Math.abs(geometry.dx) < 2 && Math.abs(geometry.gap - 8) < 1,
          JSON.stringify(geometry),
        );
      };
      await checkToolbar();
      await zoomDeck('anchored', 1.25);
      await checkToolbar();
      const styledTitle = await textGeometry();
      await waitFor(
        "document.querySelector('.deck-thumbnail svg')?.getBoundingClientRect().width>document.querySelector('.deck-thumbnail').clientWidth*0.95",
      );
      await click('.deck-picture [data-object="2"] span', 2);
      await waitFor('document.activeElement.isContentEditable');
      assert.deepEqual(await textGeometry(), styledTitle);
      const offsetInTitle = Number(
        await editFrame.executeJavaScript('document.getSelection().anchorOffset'),
      );
      const originalTitle = '轻享咖啡 | 从需求洞察到试销复盘';
      assert.ok(offsetInTitle > 0 && offsetInTitle < originalTitle.length);
      await port.sendCommand('Input.insertText', { text: '测试' });
      await keyStroke('Enter', 13);
      await ready();
      assert.equal(
        (await state()).text,
        originalTitle.slice(0, offsetInTitle) + '测试' + originalTitle.slice(offsetInTitle),
      );
      assert.equal(await canRefresh(), false);
      await action('undo');
      await ready();
      assert.equal((await state()).text, originalTitle);
      const host = primary.webContents;
      const rangeControls = { host, click, action, format, keyStroke, waitFor, ready };
      const partial = await checkTextRange(
        {
          ...rangeControls,
          frame: editFrame,
          path: join(root, 'chosen', `自选 文件 ${beforeSaves + 1}.pptx`),
        },
        path,
      );
      await local.verifyCanvasAccess();
      assert.equal(prompts, beforeSaves + 1);
      await action('format-panel');
      await drag('.deck-panel-handle', -300, 0);
      await waitFor(`(()=>{
        const tools=document.querySelector('.deck-context').getBoundingClientRect();
        const panel=document.querySelector('.deck-panel').getBoundingClientRect();
        return tools.width>0 && (tools.right<=panel.left || tools.left>=panel.right ||
          tools.bottom<=panel.top || tools.top>=panel.bottom);
      })()`);
      await action('hide-panel');
      await checkToolbar();
      await zoomDeck('anchored', 2);
      await editFrame.executeJavaScript("document.querySelector('.deck-scroll').scrollTo(0,0)");
      await waitFor(`(()=>{
        const tools=document.querySelector('.deck-context').getBoundingClientRect();
        const turn=document.querySelector('.deck-turn').getBoundingClientRect();
        return tools.width>0 && Math.abs(turn.top-tools.bottom-8)<1;
      })()`);
      await editFrame.executeJavaScript("document.querySelector('.deck-scroll').scrollTo(0,280)");
      await waitFor(`(()=>{
        const tools=document.querySelector('.deck-context').getBoundingClientRect();
        const grip=document.querySelector('.deck-outline [data-grip="s"]').getBoundingClientRect();
        return tools.width>0 && Math.abs(tools.top-grip.bottom-8)<1;
      })()`);
      latestSlides = partial.bytes;
      const partialDeck = await open('partial-text', editSource);
      if (partialDeck.status !== 'frame') throw Error('expected styled slide');
      editFrame = await mountFrame(primary.webContents, partialDeck.url);
      await preview.attachFrame('partial-text', 1);
      await ready();
      await waitFor(partial.styled);
      await checkReopenedRange(
        { ...rangeControls, path: join(root, 'partial-text.pptx'), frame: editFrame },
        partial.styled,
        drag,
      );
      assert.equal(prompts, beforeSaves + 1);
      preview.close();
      await primary.webContents.executeJavaScript("document.querySelector('iframe').remove()");
      dialog.showSaveDialog = originalSave;
      await checkPreviewReopen(window as NativeRootWindow, body, target);
      checks.push('late-file-admission-cannot-replace-a-reopened-preview');
      if (process.platform === 'darwin') {
        await checkMacOfficeMenus(root, window as NativeRootWindow, preview, mountFrame, body);
        checks.push('macos-office-inline-context-menus');
      }
      passed = true;
    } catch (error) {
      console.error(error);
    } finally {
      preview.close();
      primary.webContents.close();
      window.destroy();
      await pause();
      const viewsDestroyed = webContents.getAllWebContents().length === 0;
      await writeFile(
        join(root, 'receipt.json'),
        JSON.stringify({
          passed,
          checks,
          viewsDestroyed,
          normalSandbox: !app.commandLine.hasSwitch('no-sandbox'),
          resumedFromHidden,
        }),
      );
      app.exit(passed && viewsDestroyed ? 0 : 1);
    }
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
