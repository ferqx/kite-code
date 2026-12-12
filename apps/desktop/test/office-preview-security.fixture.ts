/** Isolated hostile-render fixture: production Chromium/session/IPC boundaries, no converter or user files. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BaseWindow,
  type IpcMain,
  type IpcMainInvokeEvent,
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
import { verifyOfficePreviewTheme } from './office-preview-theme.fixture';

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
      const open = (id: string) =>
        preview.open({
          id,
          generation: 1,
          target: { ...target, fileId: id },
          window: window as NativeRootWindow,
          bounds: { x: 0, y: 0, width: 900, height: 600 },
          check() {},
          async materialize(path) {
            await writeFile(path, body, { flag: 'wx' });
            return {
              ...target,
              fileId: id,
              ownerRunId: 'seed',
              name: `${id}.pptx`,
              mediaType: 'application/octet-stream',
              size: String(body.length),
              publishedAt: new Date().toISOString(),
              sourceHash,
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
      const second = await open('B');
      assert.equal(second.status, 'frame');
      if (second.status !== 'frame') throw Error('expected preview frame');
      assert.equal(trustedContents.isDestroyed(), true);
      assert.equal(
        await contents.executeJavaScript("fetch('presentation.pptx').then(()=>false,()=>true)"),
        true,
      );
      await mountFrame(primary.webContents, second.url);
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
      assert.equal(await readFile(privateFile, 'utf8'), 'fixture-private-marker');
      assert.deepEqual(await readdir(join(root, 'downloads')), []);
      preview.close();
      await primary.webContents.executeJavaScript("document.querySelector('iframe').remove()");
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
