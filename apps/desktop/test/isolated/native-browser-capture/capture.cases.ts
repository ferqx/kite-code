import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { NativeBrowserMenuRequest } from '../../../src/native-browser-bridge';
import {
  bounds,
  deferred,
  FakeImage,
  fixture,
  image,
  metrics,
  pendingPopupCloses,
  popup,
  popupCloses,
  popupOptions,
  popupTemplate,
  turn,
  views,
  windowOwners,
} from './fixture';

export function registerCaptureTests() {
  test('the address popup is limited to focused Root history and drops stale selections on update, blur and disposal', async () => {
    const saved = ['https://example.test/one', 'https://example.test/two'];
    const clicks: Array<(index: number) => void> = [];
    let closes = 0;
    const f = fixture({
      initialPage: false,
      addressHistory: { read: () => saved, remember() {} },
      addressSuggestions(_handle, ...args) {
        if (args.length === 0) closes++;
        else {
          expect(args[0]).toMatchObject({ x: 80, y: 40, width: 400, height: 72, dark: true });
          clicks.push(args[1]);
        }
        return true;
      },
    });
    const request = {
      field: 'history',
      x: 40,
      y: 20,
      width: 200,
      height: 36,
      active: -1,
      entries: [...saved],
    };
    Object.assign(f.window, {
      isFocused: () => true,
      getNativeWindowHandle: () => Buffer.alloc(8),
    });
    Object.assign(f.owner, { isFocused: () => true, getZoomFactor: () => 2 });
    try {
      expect(() => f.suggestions(request, { url: 'http://localhost/' })).toThrow(
        'native_sender_denied',
      );
      expect(() => f.suggestions({ ...request, entries: ['a', 'a'] })).toThrow(
        'invalid_browser_request',
      );
      expect(f.suggestions({ ...request, entries: ['not in history'] })).toBeNull();
      expect(f.suggestions({ ...request, x: 9000 })).toBeNull();
      expect(clicks).toHaveLength(0);
      const older = f.suggestions(request);
      const current = f.suggestions({ ...request, entries: [saved[1]] });
      expect(await older).toBeNull();
      expect(closes).toBe(0);
      clicks[0]!(0);
      expect(f.suggestions({ field: 'inactive' })).toBeNull();
      expect(closes).toBe(0);
      clicks[1]!(0);
      expect(await current).toBe(0);
      expect(closes).toBe(1);
      const blurred = f.suggestions(request);
      f.owner.emit('blur');
      expect(await blurred).toBeNull();
      clicks[2]!(0);
      expect(closes).toBe(2);
      const last = f.suggestions(request);
      f.close();
      expect(await last).toBeNull();
      expect(closes).toBe(3);
    } finally {
      f.close();
    }
  });

  test('Native waits for the owned main document DOM-ready while hide and resources do not decide readiness', async () => {
    const f = fixture(),
      signal = new AbortController().signal;
    try {
      expect(await f.page.waitForDocument!(signal)).toBe(true);
      f.contents.emit('did-start-navigation', {}, 'http://localhost/next', false, false);
      expect(await f.page.waitForDocument!(signal)).toBe(true); // subframe only
      f.contents.emit('did-start-navigation', {}, 'http://localhost/page#hash', true, true);
      f.contents.emit('did-navigate-in-page', {}, 'http://localhost/page#hash', true);
      expect(await f.page.waitForDocument!(signal)).toBe(true); // no new document
      const loads = f.contents.loads;
      f.contents.emit('did-start-navigation', {}, 'http://localhost/next', false, true);
      let settled = false;
      const waiting = f.page.waitForDocument!(signal).then((value) => {
        settled = true;
        return value;
      });
      f.window.emit('hide');
      f.contents.emit('did-finish-load');
      f.contents.emit('dom-ready'); // previous/uncommitted document cannot release this read
      await Promise.resolve();
      expect(settled).toBe(false);
      f.contents.emit('did-navigate', {}, 'http://localhost/next');
      await Promise.resolve();
      expect(settled).toBe(false);
      const committedFrame = f.contents.mainFrame;
      f.contents.mainFrame = { url: 'http://localhost/another-frame' };
      f.contents.emit('dom-ready');
      await Promise.resolve();
      expect(settled).toBe(false);
      f.contents.mainFrame = committedFrame;
      f.contents.emit('dom-ready');
      expect(await waiting).toBe(true);
      expect(f.contents.loads).toBe(loads);
    } finally {
      f.close();
    }
  });

  test('a failed navigation publishes bounded human-readable metadata without granting document readiness or copying pixels', async () => {
    const f = fixture();
    f.state.phase = 'human';
    const failed = 'http://localhost/unavailable';
    try {
      f.contents.emit('did-start-navigation', {}, failed, false, true);
      f.contents.actualUrl = failed;
      f.contents.mainFrame = { url: failed, processId: 41, routingId: 7 };
      f.present(bounds);
      await turn();
      f.contents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', failed, true, 41, 7);
      expect(f.view.visible).toBe(false);
      f.contents.emit('dom-ready');
      await turn();
      expect(f.pageState()).toMatchObject({
        url: failed,
        error: 'load_failed',
        display: 'failed',
        loading: false,
        failure: { kind: 'connection', code: 'ERR_CONNECTION_REFUSED' },
      });
      expect(f.aboveRoot()).toBe(false);
      f.state.phase = 'agent';
      expect(await f.page.waitForDocument!(new AbortController().signal)).toBe(false);
      expect(f.page.captureMeta()).toMatchObject({ metadata: null });
      f.state.phase = 'human';
      expect(f.contents.frameCallbacks).toHaveLength(0);
      expect(f.contents.captureCalls).toBe(0);
      const loads = f.contents.loads;
      f.invoke({ action: 'reload', id: 'page' });
      expect(f.contents.reloads).toBe(1);
      expect(f.pageState().failure).toBeUndefined();
      f.contents.emit('did-start-navigation', {}, failed, false, true);
      expect(f.view.visible).toBe(false);
      f.contents.mainFrame = { url: failed, processId: 42, routingId: 8 };
      f.completeDocument(f.view, failed, false);
      await f.show(bounds);
      expect(f.pageState().error).toBeUndefined();
      expect(f.aboveRoot()).toBe(true);
      f.state.phase = 'agent';
      expect(await f.page.waitForDocument!(new AbortController().signal)).toBe(true);
      expect(f.contents.loads).toBe(loads);
    } finally {
      f.close();
    }
  });

  for (const [code, description, kind] of [
    [-105, 'ERR_NAME_NOT_RESOLVED', 'dns'],
    [-106, 'ERR_INTERNET_DISCONNECTED', 'offline'],
    [-118, 'ERR_CONNECTION_TIMED_OUT', 'timeout'],
    [-202, 'ERR_CERT_AUTHORITY_INVALID', 'certificate'],
    [-107, 'ERR_SSL_PROTOCOL_ERROR', 'secure_connection'],
    [-379, 'ERR_HTTP_RESPONSE_CODE_FAILURE', 'other'],
    [-2, 'private stack\n and logs', 'other'],
  ] as const)
    test(`native load failure ${code} publishes only its bounded reason and code`, () => {
      const f = fixture(),
        url = 'http://localhost/failed';
      try {
        f.contents.emit('did-start-navigation', {}, url, false, true);
        f.contents.mainFrame = { url, processId: 41, routingId: 7 };
        f.contents.emit('did-fail-load', {}, code, description, url, true, 41, 7);
        expect(f.pageState().failure).toEqual({
          kind,
          ...(description.startsWith('ERR_') ? { code: description } : {}),
        });
        expect(f.view.visible).toBe(false);
      } finally {
        f.close();
      }
    });

  for (const stale of ['url', 'frame', 'subframe', 'aborted'] as const)
    test(`a ${stale} failure cannot poison the current document`, async () => {
      const f = fixture();
      f.state.phase = 'human';
      const url = 'http://localhost/unavailable';
      try {
        f.contents.emit('did-start-navigation', {}, url, false, true);
        f.contents.actualUrl = url;
        f.contents.mainFrame = { url, processId: 41, routingId: 7 };
        f.contents.emit(
          'did-fail-load',
          {},
          stale === 'aborted' ? -3 : -102,
          'failure',
          stale === 'url' ? 'http://localhost/old' : url,
          stale !== 'subframe',
          stale === 'frame' ? 40 : 41,
          7,
        );
        f.contents.emit('dom-ready');
        await f.show(bounds);
        expect(f.aboveRoot()).toBe(false);
        expect(f.pageState().display).not.toBe('ready');
        expect(f.pageState().error).toBeUndefined();
      } finally {
        f.close();
      }
    });

  test('late failures from an old URL and same-URL abort do not poison the current document', async () => {
    const f = fixture(),
      signal = new AbortController().signal;
    try {
      f.contents.emit('did-start-navigation', {}, 'http://localhost/old', false, true);
      const old = f.page.waitForDocument!(signal);
      f.contents.emit('did-start-navigation', {}, 'http://localhost/new', false, true);
      expect(await old).toBe(false);
      let settled = false;
      const current = f.page.waitForDocument!(signal).then((value) => {
        settled = true;
        return value;
      });
      f.contents.emit('did-fail-load', {}, -2, 'old failed', 'http://localhost/old', true);
      f.contents.emit(
        'did-fail-provisional-load',
        {},
        -3,
        'old cancelled',
        'http://localhost/old',
        true,
      );
      f.contents.emit(
        'did-fail-provisional-load',
        {},
        -3,
        'same URL old cancelled',
        'http://localhost/new',
        true,
      );
      f.contents.loadingMain = true;
      f.contents.emit('did-stop-loading');
      await Promise.resolve();
      expect(settled).toBe(false);
      f.contents.emit('did-navigate', {}, 'http://localhost/new');
      f.contents.emit('dom-ready');
      expect(await current).toBe(true);
    } finally {
      f.close();
    }
  });

  for (const end of [
    'supersede',
    'revoke',
    'close',
    'crash',
    'failure',
    'abort',
    'stop',
    'detach',
  ] as const)
    test(`Native document wait wakes on ${end} without navigation or replay`, async () => {
      const f = fixture(),
        owner = new AbortController();
      try {
        f.contents.emit('did-start-navigation', {}, 'http://localhost/next', false, true);
        const waiting = f.page.waitForDocument!(owner.signal);
        const loads = f.contents.loads;
        if (end === 'supersede')
          f.contents.emit('did-start-navigation', {}, 'http://localhost/newer', false, true);
        if (end === 'revoke') {
          f.state.phase = 'revoking';
          f.page.changed();
        }
        if (end === 'close') f.close();
        if (end === 'crash') f.contents.emit('render-process-gone');
        if (end === 'failure')
          f.contents.emit('did-fail-load', {}, -2, 'failed', 'http://localhost/next', true);
        if (end === 'stop') {
          f.contents.emit(
            'did-fail-provisional-load',
            {},
            -3,
            'stopped',
            'http://localhost/next',
            true,
          );
          f.contents.loadingMain = false;
          f.contents.emit('did-stop-loading');
        }
        if (end === 'detach') f.contents.debugger.emit('detach');
        if (end === 'abort') {
          owner.abort(Error('cancel original read'));
          await expect(waiting).rejects.toThrow('cancel original read');
        } else expect(await waiting).toBe(false);
        expect(f.contents.loads).toBe(loads);
      } finally {
        owner.abort();
        f.close();
      }
    });

  test('an exact accepted or dismissed controlled dialog never opens the native UI or answers twice', async () => {
    for (const accept of [true, false]) {
      const f = fixture();
      try {
        const decision = deferred<unknown>();
        const events: string[] = [];
        f.contents.emit('-run-dialog', { dialogType: 'confirm' }, (accepted: boolean) =>
          expect(accepted).toBe(false),
        );
        f.contents.on('-cancel-dialogs', () => events.push('native-ui-cancelled'));
        f.contents.screenshot = async (params) => {
          expect(params).toEqual({ accept });
          events.push('cdp-decision');
          return decision.promise;
        };
        const handling = f.page.send('Page.handleJavaScriptDialog', { accept });
        expect(events).toEqual(['cdp-decision']);
        decision.resolve({});
        expect(await handling).toEqual({});
        expect(events).toEqual(['cdp-decision']);
        expect(f.contents.nativeDialogs).toBe(0);
        expect(f.view.visible).toBe(false);
        expect(windowOwners.get(f.contents)).toBe(f.window);
      } finally {
        f.close();
      }
    }
  });

  test('a late dialog decision never clears native UI after its page or control changes', async () => {
    for (const change of [
      'navigation',
      'session',
      'browser',
      'incarnation',
      'phase',
      'attachment',
      'dialog',
      'owner',
      'closed',
    ]) {
      const f = fixture();
      try {
        const decision = deferred<unknown>();
        let decisions = 0,
          nativeCancellations = 0;
        f.contents.emit('-run-dialog', { dialogType: 'confirm' }, (accepted: boolean) =>
          expect(accepted).toBe(false),
        );
        f.contents.on('-cancel-dialogs', () => ++nativeCancellations);
        f.contents.screenshot = async () => {
          ++decisions;
          return decision.promise;
        };
        const handling = f.page.send('Page.handleJavaScriptDialog', { accept: true });
        if (change === 'navigation') ++f.state.navigation;
        if (change === 'session') f.state.sessionId = 'other-session';
        if (change === 'browser') f.state.browserId = 'other-browser';
        if (change === 'incarnation') f.state.incarnation = 'other-page';
        if (change === 'phase') f.state.phase = 'human';
        if (change === 'attachment') {
          await f.page.detach();
          f.contents.attached = true;
        }
        if (change === 'dialog')
          f.contents.emit('-run-dialog', { dialogType: 'confirm' }, (accepted: boolean) =>
            expect(accepted).toBe(false),
          );
        if (change === 'owner') windowOwners.delete(f.contents);
        if (change === 'closed') f.contents.destroyed = true;
        decision.resolve({});
        await expect(handling).rejects.toThrow('browser_page_dialog_cleanup_unknown');
        expect(decisions).toBe(1);
        expect(nativeCancellations).toBe(0);
      } finally {
        f.close();
      }
    }
  });

  test('an unconfirmed CDP dialog decision never cancels native UI or replays the decision', async () => {
    const f = fixture();
    try {
      let decisions = 0,
        nativeCancellations = 0;
      f.contents.on('-cancel-dialogs', () => ++nativeCancellations);
      f.contents.screenshot = async () => {
        ++decisions;
        throw Error('dialog_response_lost');
      };
      await expect(f.page.send('Page.handleJavaScriptDialog', { accept: true })).rejects.toThrow(
        'dialog_response_lost',
      );
      expect(decisions).toBe(1);
      expect(nativeCancellations).toBe(0);
    } finally {
      f.close();
    }
  });

  test('only the original owner may decide a dialog, without a native cancellation listener', async () => {
    for (const owned of [true, false]) {
      const f = fixture();
      try {
        let decisions = 0;
        f.contents.screenshot = async () => {
          ++decisions;
          return {};
        };
        f.contents.emit('-run-dialog', { dialogType: 'confirm' }, () => {
          throw Error('unexpected native response');
        });
        if (!owned) windowOwners.delete(f.contents);
        const decision = f.page.send('Page.handleJavaScriptDialog', { accept: true });
        if (owned) await expect(decision).resolves.toEqual({});
        else await expect(decision).rejects.toThrow('browser_page_dialog_stale');
        expect(decisions).toBe(owned ? 1 : 0);
      } finally {
        f.close();
      }
    }
  });

  test('a background page has a nonzero viewport before its first Renderer presentation', async () => {
    const f = fixture();
    try {
      expect(f.view.getVisible()).toBe(false);
      expect(f.view.getBounds()).toEqual({ x: 0, y: 0, width: 960, height: 540 });
      f.contents.readMetrics = async () => ({ ...metrics, ...f.view.getBounds() });
      f.contents.screenshot = async () => ({
        data: Buffer.from(JSON.stringify({ width: 1920, height: 1080 })).toString('base64'),
      });
      const capture = await f.page.send('Page.captureScreenshot', { format: 'png' });
      expect(capture).toMatchObject({ data: expect.any(String) });
      expect(f.view.getVisible()).toBe(false);
    } finally {
      f.close();
    }
  });

  test('a redundant hidden layout does not retire a background screenshot, but a real withdrawal still does', async () => {
    const f = fixture();
    try {
      f.contents.readMetrics = async () => ({ ...metrics, ...f.view.getBounds() });
      f.contents.screenshot = async () => ({
        data: Buffer.from(
          JSON.stringify({
            width: f.view.getBounds().width * 2,
            height: f.view.getBounds().height * 2,
          }),
        ).toString('base64'),
      });
      await f.page.send('Page.captureScreenshot', { format: 'png' });
      const proof = f.page.captureMeta();
      expect(proof).toMatchObject({ metadata: { captureId: expect.any(String) } });
      expect(f.present(null)).toMatchObject({ ok: true });
      expect(f.page.captureMeta()).toEqual(proof);
      expect(f.present(null)).toMatchObject({ ok: true });
      expect(f.page.captureMeta()).toEqual(proof);
      await f.show({ x: 10, y: 20, width: 800, height: 600, radius: 8 });
      await f.page.send('Page.captureScreenshot', { format: 'png' });
      expect(f.page.captureMeta()).toMatchObject({ metadata: { captureId: expect.any(String) } });
      expect(f.present(null)).toMatchObject({ ok: true });
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
    } finally {
      f.close();
    }
  });

  test('capture rejects an in-flight viewport size change but accepts an equal-size position change', async () => {
    for (const changed of [true, false]) {
      const f = fixture();
      try {
        await f.show({ x: 10, y: 20, width: 800, height: 600, radius: 8 });
        const entered = deferred<void>(),
          gate = deferred<void>();
        f.contents.screenshot = async () => {
          entered.resolve();
          await gate.promise;
          return image;
        };
        const pending = f.page.send('Page.captureScreenshot', {}).catch((error: Error) => error);
        await entered.promise;
        await f.show({ x: 20, y: 30, width: changed ? 801 : 800, height: 600, radius: 8 });
        gate.resolve();
        const result = await pending;
        if (changed) {
          expect(result).toEqual(Error('browser_page_read_stale'));
          expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
        } else expect(result).toHaveProperty('data');
      } finally {
        f.close();
      }
    }
  });

  test('a resized viewport invalidates published proof while movement preserves it and an unresolved handoff still fails closed', async () => {
    const f = fixture();
    try {
      f.state.phase = 'acquiring';
      await f.page.attach();
      f.state.phase = 'agent';
      await f.show({ x: 10, y: 20, width: 800, height: 600, radius: 8 });
      await f.page.send('Page.captureScreenshot', {});
      const proof = f.page.captureMeta();
      await f.show({ x: 30, y: 40, width: 800, height: 600, radius: 8 });
      expect(f.page.captureMeta()).toEqual(proof);
      await f.show({ x: 30, y: 40, width: 800, height: 601, radius: 8 });
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
      views.at(-1)!.webContents.destroyed = true;
      f.window.emit('resize');
      expect(f.view.getVisible()).toBe(true);
      f.state.phase = 'unknown';
      f.window.emit('resize');
      expect(f.view.getVisible()).toBe(false);
      expect(views.at(-1)!.getVisible()).toBe(false);
    } finally {
      f.close();
    }
  });

  test('raw screenshot pixels must match the CSS metrics and DPR rather than stretch an obsolete viewport', async () => {
    const f = fixture();
    try {
      f.contents.screenshot = async () => ({
        data: Buffer.from(JSON.stringify({ width: 1700, height: 1200 })).toString('base64'),
      });
      await expect(f.page.send('Page.captureScreenshot', {})).rejects.toThrow(
        'browser_page_read_stale',
      );
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
    } finally {
      f.close();
    }
  });

  test('screenshot never sends a visible-page clip and bounds DPR pixels only after capture', async () => {
    const f = fixture();
    try {
      let params: Record<string, unknown> | undefined;
      f.contents.screenshot = async (input) => {
        params = input;
        return image;
      };
      const result = (await f.page.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 35,
        clip: { x: 10, y: 20, width: 30, height: 40, scale: 0.5 },
        captureBeyondViewport: true,
        fromSurface: false,
      })) as { data: string };
      expect(params).toEqual({
        format: 'png',
        captureBeyondViewport: false,
        fromSurface: true,
      });
      expect(JSON.parse(Buffer.from(result.data, 'base64').toString())).toEqual({
        width: 800,
        height: 600,
        format: 'jpeg',
        quality: 35,
      });
      expect(f.page.captureMeta()).toMatchObject({
        metadata: {
          sha256: createHash('sha256').update(Buffer.from(result.data, 'base64')).digest('hex'),
          navigation: 0,
          width: 800,
          height: 600,
          imageWidth: 800,
          imageHeight: 600,
        },
        navigation: 0,
      });
      const proof = f.page.captureMeta() as { metadata: { captureId: string } };
      expect(proof.metadata.captureId).toMatch(/^[0-9a-f-]{36}$/);
      expect(await f.page.validateCapture!(proof.metadata.captureId)).toBe(true);
      f.contents.readMetrics = async () => ({ ...metrics, y: metrics.y + 1 });
      expect(await f.page.validateCapture!(proof.metadata.captureId)).toBe(false);
      expect(await f.page.validateCapture!(proof.metadata.captureId, true)).toBe(true);
      for (const delta of [{ width: metrics.width + 1 }, { dpr: metrics.dpr + 1 }, { x: NaN }]) {
        f.contents.readMetrics = async () => ({ ...metrics, ...delta });
        expect(await f.page.validateCapture!(proof.metadata.captureId, true)).toBe(false);
      }
      f.state.phase = 'revoking';
      expect(await f.page.validateCapture!(proof.metadata.captureId, true)).toBe(false);
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
    } finally {
      f.close();
    }
  });

  test('large viewports are bounded on CPU while default PNG and JPEG quality remain exact', async () => {
    const f = fixture();
    try {
      f.contents.readMetrics = async () => ({ ...metrics, width: 4000, height: 3000 });
      f.contents.screenshot = async (params) => {
        expect(params).not.toHaveProperty('clip');
        return {
          data: Buffer.from(JSON.stringify({ width: 8000, height: 6000 })).toString('base64'),
        };
      };
      for (const [params, expected] of [
        [{}, { format: 'png' }],
        [
          { format: 'jpeg', quality: 73 },
          { format: 'jpeg', quality: 73 },
        ],
      ] as const) {
        const result = (await f.page.send('Page.captureScreenshot', params)) as { data: string };
        expect(JSON.parse(Buffer.from(result.data, 'base64').toString())).toEqual({
          width: 1440,
          height: 1080,
          ...expected,
        });
        expect(f.page.captureMeta()).toMatchObject({ metadata: { width: 4000, height: 3000 } });
      }
    } finally {
      f.close();
    }
  });

  test('DPR never becomes a visible capture scale and unsupported image input cannot publish proof', async () => {
    const f = fixture();
    try {
      for (const dpr of [1, 2, 3]) {
        f.contents.readMetrics = async () => ({ ...metrics, dpr });
        f.contents.screenshot = async (params) => {
          expect(params).toEqual({
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: false,
          });
          return {
            data: Buffer.from(JSON.stringify({ width: 800 * dpr, height: 600 * dpr })).toString(
              'base64',
            ),
          };
        };
        const result = (await f.page.send('Page.captureScreenshot', { format: 'jpeg' })) as {
          data: string;
        };
        expect(JSON.parse(Buffer.from(result.data, 'base64').toString())).toEqual({
          width: 800,
          height: 600,
          format: 'jpeg',
          quality: 80,
        });
      }
      let dispatched = false;
      f.contents.screenshot = async () => {
        dispatched = true;
        return image;
      };
      await expect(f.page.send('Page.captureScreenshot', { format: 'invalid' })).rejects.toThrow(
        'browser_capture_format_invalid',
      );
      expect(dispatched).toBe(false);
      f.contents.screenshot = async () => ({
        data: Buffer.from('{"width":0,"height":0}').toString('base64'),
      });
      await expect(f.page.send('Page.captureScreenshot', {})).rejects.toThrow(
        'browser_capture_image_invalid',
      );
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
    } finally {
      f.close();
    }
  });

  for (const boundary of ['metrics', 'screenshot'] as const)
    for (const change of ['navigation', 'revoking', 'human', 'unknown', 'incarnation'] as const)
      test(`${boundary} in flight rejects a late capture after ${change}`, async () => {
        const f = fixture();
        try {
          const entered = deferred<void>();
          const gate = deferred<void>();
          let screenshots = 0;
          f.contents.readMetrics = async () => {
            if (boundary === 'metrics') {
              entered.resolve();
              await gate.promise;
            }
            return metrics;
          };
          f.contents.screenshot = async () => {
            screenshots++;
            if (boundary === 'screenshot') {
              entered.resolve();
              await gate.promise;
            }
            return image;
          };
          const capture = f.page.send('Page.captureScreenshot', {}).catch((error: Error) => error);
          await entered.promise;
          if (change === 'navigation') ++f.state.navigation;
          else if (change === 'incarnation') f.state.incarnation = 'replacement';
          else f.state.phase = change;
          gate.resolve();
          expect(await capture).toEqual(Error('browser_page_read_stale'));
          expect(screenshots).toBe(boundary === 'metrics' ? 0 : 1);
          expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: f.state.navigation });
        } finally {
          f.close();
        }
      });

  test('an older completion cannot overwrite metadata published by a newer capture', async () => {
    const f = fixture();
    try {
      const entered = deferred<void>();
      const gate = deferred<void>();
      let reads = 0;
      f.contents.screenshot = async () => {
        if (++reads === 1) {
          entered.resolve();
          await gate.promise;
          return { data: Buffer.from('old').toString('base64') };
        }
        return image;
      };
      const old = f.page.send('Page.captureScreenshot', {}).catch((error: Error) => error);
      await entered.promise;
      await f.page.send('Page.captureScreenshot', {});
      const newerMetadata = f.page.captureMeta();
      gate.resolve();
      expect(await old).toEqual(Error('browser_page_read_stale'));
      expect(f.page.captureMeta()).toEqual(newerMetadata);
    } finally {
      f.close();
    }
  });

  test('a handoff and reacquisition cannot revive an old capture even with identical public state', async () => {
    const f = fixture();
    try {
      const entered = deferred<void>();
      const gate = deferred<void>();
      f.contents.screenshot = async () => {
        entered.resolve();
        await gate.promise;
        return image;
      };
      const old = f.page.send('Page.captureScreenshot', {}).catch((error: Error) => error);
      await entered.promise;
      expect(await f.page.detach()).toBe(true);
      f.state.phase = 'acquiring';
      await f.page.attach();
      f.state.phase = 'agent';
      gate.resolve();
      expect(await old).toEqual(Error('browser_page_read_stale'));
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
    } finally {
      f.close();
    }
  });

  test('invalid viewport data never dispatches a screenshot or publishes metadata', async () => {
    const f = fixture();
    try {
      let screenshots = 0;
      f.contents.screenshot = async () => {
        screenshots++;
        return image;
      };
      for (const invalid of [null, { ...metrics, dpr: 0 }, { ...metrics, width: Number.NaN }]) {
        f.contents.readMetrics = async () => invalid;
        await expect(f.page.send('Page.captureScreenshot', {})).rejects.toThrow('metrics_invalid');
      }
      expect(screenshots).toBe(0);
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
    } finally {
      f.close();
    }
  });

  test('handoff clears the agent decoration queued behind a failed old painting', async () => {
    const f = fixture();
    try {
      const entered = deferred<void>();
      const gate = deferred<void>();
      const painted: boolean[] = [];
      let attempts = 0;
      f.contents.paintWorld = async (scripts) => {
        if (++attempts === 2) {
          entered.resolve();
          await gate.promise;
        }
        painted.push(scripts[0]!.code.includes('"agent":true'));
      };
      const decoration = { agent: true, visible: true, navigation: 0, cursor: null };
      f.page.decorate(decoration);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(painted).toEqual([true]);
      f.page.decorate(decoration);
      await entered.promise;
      f.page.decorate({ ...decoration, agent: false });
      gate.reject(Error('old_paint_context_destroyed'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(attempts).toBe(3);
      expect(painted).toEqual([true, false]);
    } finally {
      f.close();
    }
  });

  test('a failed painting without a newer update never retries itself', async () => {
    const f = fixture();
    try {
      let attempts = 0;
      f.contents.paintWorld = async () => {
        ++attempts;
        throw Error('permanent_paint_failure');
      };
      f.page.decorate({ agent: true, visible: true, navigation: 0, cursor: null });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(attempts).toBe(1);
      f.page.decorate({ agent: false, visible: true, navigation: 0, cursor: null });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(attempts).toBe(2);
    } finally {
      f.close();
    }
  });

  test('retired display-snapshot requests cannot read pixels or withdraw the real page', async () => {
    const f = fixture();
    f.state.phase = 'human';
    try {
      await f.show(bounds);
      const reads = f.contents.captureCalls;
      for (const request of [
        { action: 'capturePresentation', id: 'page' },
        { action: 'present', id: 'page', bounds: null, presentationKey: 'old-display-snapshot' },
        { ...f.layoutRequest('page', null), presentationKey: 'old-display-snapshot' },
      ]) {
        expect(await f.invoke(request)).toMatchObject({
          ok: false,
          code: 'invalid_browser_request',
        });
        expect(f.view.visible).toBe(true);
        expect(f.contents.captureCalls).toBe(reads);
        expect(f.contents.closes).toBe(0);
      }
    } finally {
      f.close();
    }
  });

  test('the actual PageHost observer capture retains its independent bounded JPEG path without publishing model coordinate proof', async () => {
    const f = fixture();
    try {
      f.contents.nativeSurface = true;
      f.contents.captureVisible = async () =>
        new FakeImage(1600, 1200) as unknown as Electron.NativeImage;
      const observed = (await f.page.capture()) as {
        frame: { mimeType: string; data: string; width: number; height: number };
        annotations: unknown[];
        url: string;
        title: string;
      };
      expect(observed).toMatchObject({
        frame: { mimeType: 'image/jpeg', width: 1440, height: 1080 },
        annotations: [],
        url: f.contents.getURL(),
        title: 'Local page',
      });
      expect(JSON.parse(Buffer.from(observed.frame.data, 'base64').toString())).toEqual({
        width: 1440,
        height: 1080,
        format: 'jpeg',
        quality: 35,
      });
      expect(f.contents.captureCalls).toBe(1);
      expect(f.view.visible).toBe(false);
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
      expect(f.armed).toEqual([]);
    } finally {
      f.close();
    }
  });

  test('real model screenshot coordinates are rejected by the input proof check after a page scroll during capture', async () => {
    const f = fixture(),
      entered = deferred<void>(),
      release = deferred<void>();
    let scrollY = 100;
    try {
      f.contents.readMetrics = async () => ({ ...metrics, y: scrollY });
      f.contents.screenshot = async () => {
        entered.resolve();
        await release.promise;
        return image;
      };
      const capture = f.page.send('Page.captureScreenshot', {}).catch((error: Error) => error);
      await entered.promise;
      scrollY = 101;
      release.resolve();
      expect(await capture).toHaveProperty('data');
      const proof = f.page.captureMeta() as { metadata: { captureId: string } };
      expect(proof.metadata.captureId).toEqual(expect.any(String));
      expect(await f.page.validateCapture!(proof.metadata.captureId)).toBe(false);
      expect(f.contents.loads).toBe(1);
    } finally {
      release.resolve();
      f.close();
    }
  });

  for (const boundary of ['withdraw', 'hide', 'owner', 'close'] as const)
    test(`a stale native menu after ${boundary} cancels without a popup and a current successor can still open`, async () => {
      const f = fixture(),
        bounds = { x: 50, y: 60, width: 800, height: 600, radius: 8 };
      f.state.phase = 'human';
      try {
        await f.show(bounds);
        const request: NativeBrowserMenuRequest = {
          requestId: 'stale-lifecycle-menu',
          id: 'page',
          scope: { ...f.scope },
          incarnation: 'incarnation',
          navigation: 0,
          x: 850,
          y: 60,
          details: [],
          items: [{ action: 'reload', enabled: true }],
        };
        const template = popupTemplate,
          options = popupOptions,
          loads = f.contents.loads;
        if (boundary === 'withdraw') f.present(null);
        if (boundary === 'hide') f.windowEvent('hide');
        if (boundary === 'owner') f.scope.viewSelection++;
        if (boundary === 'close')
          f.invoke({ action: 'close', id: 'page', pageToken: f.pageState().pageToken });
        expect(await f.menu(request)).toBeNull();
        expect(popupTemplate).toBe(template);
        expect(popupOptions).toBe(options);
        expect(f.contents.loads).toBe(loads);
        expect(f.contents.stops).toBe(0);
        expect(f.state.navigation).toBe(0);
        expect(f.armed).toEqual([]);
        if (boundary === 'hide') f.windowEvent('show');
        const id = boundary === 'close' ? 'successor' : 'page';
        if (boundary === 'close')
          expect(
            f.invoke({ action: 'navigate', id, input: 'http://localhost/page' }),
          ).toMatchObject({
            ok: true,
          });
        expect(await f.show(bounds, undefined, id)).toMatchObject({ ok: true });
        const response = f.menu({
          ...request,
          requestId: 'current-successor-menu',
          id,
          scope: { ...f.scope },
        });
        expect(popupTemplate).not.toBe(template);
        expect(popupTemplate.map((row) => row.label)).toEqual(['刷新网页']);
        popupTemplate[0]!.click!({} as Electron.MenuItem, f.window, {} as Electron.KeyboardEvent);
        popupOptions!.callback!();
        expect(await response).toBe('reload');
        expect(f.contents.loads).toBe(loads); // Returning a menu choice executes no page action itself.
        expect(f.armed).toEqual([]);
      } finally {
        f.close();
      }
    });

  test('native menus still reject invalid senders, malformed requests and actual native failures', async () => {
    const f = fixture();
    f.state.phase = 'human';
    const request: NativeBrowserMenuRequest = {
      requestId: 'strict-menu',
      id: 'page',
      scope: { ...f.scope },
      incarnation: 'incarnation',
      navigation: 0,
      x: 850,
      y: 60,
      details: [],
      items: [{ action: 'reload', enabled: true }],
    };
    try {
      await f.show({ x: 50, y: 60, width: 800, height: 600, radius: 8 });
      const template = popupTemplate;
      await expect(f.menu(request, f.owner.mainFrame, f.contents)).rejects.toThrow(
        'native_sender_denied',
      );
      await expect(f.menu(request, { url: f.owner.mainFrame.url })).rejects.toThrow(
        'native_sender_denied',
      );
      await expect(f.menu({ ...request, x: -1 })).rejects.toThrow('invalid_browser_request');
      expect(popupTemplate).toBe(template);
      popup.buildError = Error('native menu construction failed');
      await expect(f.menu(request)).rejects.toThrow('native menu construction failed');
      expect(popupTemplate).toBe(template);
      expect(f.contents.loads).toBe(1);
      expect(f.contents.stops).toBe(0);
      expect(f.armed).toEqual([]);
    } finally {
      popup.buildError = undefined;
      f.close();
    }
  });

  test('native menu stays over the same page and returns only an enabled current action', async () => {
    const f = fixture();
    try {
      f.state.phase = 'human';
      await f.show({ x: 50, y: 60, width: 800, height: 600, radius: 8 });
      const request: NativeBrowserMenuRequest = {
        requestId: 'menu-current',
        id: 'page',
        scope: { ...f.scope },
        incarnation: 'incarnation',
        navigation: 0,
        x: 850,
        y: 60,
        details: ['Preserved manual reason', 'Preserved error detail'],
        items: [
          { action: 'back', enabled: true },
          { action: 'forward', enabled: false },
        ],
      };
      const original = f.view.getBounds(),
        captures = f.contents.captureCalls;
      const response = f.menu(request);
      expect(popupTemplate.map((row) => row.label).filter(Boolean)).toEqual([
        'Preserved manual reason',
        'Preserved error detail',
        '后退',
        '前进',
      ]);
      expect(f.view.getVisible()).toBe(true);
      expect(f.view.getBounds()).toEqual(original);
      expect(f.contents.captureCalls).toBe(captures);
      popupTemplate.find((row) => row.label === '后退')!.click!(
        {} as Electron.MenuItem,
        f.window,
        {} as Electron.KeyboardEvent,
      );
      popupOptions!.callback!();
      expect(await response).toBe('back');
      const old = f.menu({ ...request, requestId: 'menu-old' });
      f.scope.viewSelection++;
      popupTemplate.find((row) => row.label === '后退')!.click!(
        {} as Electron.MenuItem,
        f.window,
        {} as Electron.KeyboardEvent,
      );
      popupOptions!.callback!();
      expect(await old).toBeNull();
      f.scope.viewSelection--;
      const cancelled = f.menu({ ...request, requestId: 'menu-cancel' });
      const closed = popupCloses;
      f.cancelMenu('menu-cancel');
      expect(popupCloses).toBe(closed + 1);
      expect(await cancelled).toBeNull();
      expect(f.view.getVisible()).toBe(true);
      expect(f.contents.captureCalls).toBe(captures);
    } finally {
      f.close();
    }
  });

  test('cancelled native popup waits for its real asynchronous close callback and cannot act or reopen during resize', async () => {
    const f = fixture();
    popup.deferClose = true;
    try {
      f.state.phase = 'human';
      await f.show({ x: 50, y: 60, width: 800, height: 600, radius: 8 });
      const request: NativeBrowserMenuRequest = {
        requestId: 'async-menu',
        id: 'page',
        scope: { ...f.scope },
        incarnation: 'incarnation',
        navigation: 0,
        x: 850,
        y: 60,
        details: [],
        items: [{ action: 'forward', enabled: true }],
      };
      const response = f.menu(request);
      let settled = false;
      void Promise.resolve(response).then(() => {
        settled = true;
      });
      const oldOptions = popupOptions!,
        oldClick = popupTemplate[0]!.click!,
        before = popupCloses;
      oldClick({} as Electron.MenuItem, f.window, {} as Electron.KeyboardEvent);
      f.window.emit('resize');
      f.window.emit('resize');
      f.cancelMenu(request.requestId);
      expect(popupCloses).toBe(before + 1);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      oldClick({} as Electron.MenuItem, f.window, {} as Electron.KeyboardEvent);
      expect(await f.menu({ ...request, requestId: 'must-not-reopen' })).toBeNull();
      expect(popupOptions).toBe(oldOptions);
      expect(pendingPopupCloses).toHaveLength(1);
      pendingPopupCloses.shift()!();
      expect(await response).toBeNull();
      expect(settled).toBe(true);
      const next = f.menu({ ...request, requestId: 'next-explicit-menu' });
      let nextSettled = false;
      void Promise.resolve(next).then(() => {
        nextSettled = true;
      });
      expect(popupOptions).not.toBe(oldOptions);
      oldOptions.callback!(); // a duplicate old callback cannot close the new owner
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(nextSettled).toBe(false);
      popupTemplate[0]!.click!({} as Electron.MenuItem, f.window, {} as Electron.KeyboardEvent);
      popupOptions!.callback!();
      expect(await next).toBe('forward');
      expect(f.view.getVisible()).toBe(true);
    } finally {
      popup.deferClose = false;
      for (const close of pendingPopupCloses.splice(0)) close();
      f.close();
    }
  });

  test('Main routes only the pending native popup Escape sequence and restores ordinary input after keyup', async () => {
    const f = fixture();
    try {
      f.state.phase = 'human';
      await f.show({ x: 50, y: 60, width: 800, height: 600, radius: 8 });
      const request: NativeBrowserMenuRequest = {
        requestId: 'escape-menu',
        id: 'page',
        scope: { ...f.scope },
        incarnation: 'incarnation',
        navigation: 0,
        x: 850,
        y: 60,
        details: [],
        items: [{ action: 'forward', enabled: true }],
      };
      const input = (type: string, target = f.owner, key = 'Escape') => {
        let prevented = false;
        target.emit(
          'before-input-event',
          {
            preventDefault() {
              prevented = true;
            },
          },
          { type, key },
        );
        return prevented;
      };
      const result = f.menu(request),
        before = popupCloses;
      expect(input('keyDown', f.owner, 'a')).toBe(false);
      expect(input('keyDown')).toBe(true);
      expect(popupCloses).toBe(before + 1);
      expect(await result).toBeNull();
      expect(f.view.getVisible()).toBe(true);
      expect(input('keyDown')).toBe(true); // same held press/repeat
      expect(input('keyUp')).toBe(true);
      expect(input('keyDown')).toBe(false); // new ordinary Escape
      expect(input('keyUp')).toBe(false);
      const pointer = f.menu({ ...request, requestId: 'pointer-dismiss' });
      popupOptions!.callback!();
      expect(await pointer).toBeNull();
      expect(input('keyDown')).toBe(false);
      const scope = f.menu({ ...request, requestId: 'scope-dismiss' });
      f.scope.viewSelection++;
      expect(input('keyDown')).toBe(false);
      expect(await scope).toBeNull();
      f.scope.viewSelection--;
      const page = f.menu({ ...request, requestId: 'page-input' });
      expect(input('keyDown', f.contents)).toBe(true);
      expect(await page).toBeNull();
      expect(input('keyUp', f.contents)).toBe(true);
      expect(input('keyDown', f.contents)).toBe(false);
    } finally {
      f.close();
    }
  });
}
