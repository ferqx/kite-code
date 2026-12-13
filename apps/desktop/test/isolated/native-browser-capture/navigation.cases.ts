import { expect, spyOn, test } from 'bun:test';
import type { NativeBrowserLayout, NativeBrowserState } from '../../../src/native-browser-bridge';
import {
  bounds,
  deferred,
  type FakePlainView,
  FakeView,
  fixture,
  nativeFrame,
  turn,
  views,
} from './fixture';

export function registerNavigationTests() {
  test.skipIf(process.platform !== 'win32')(
    'Windows keeps a single full-height highlighted seam aligned to the accepted page geometry',
    async () => {
      const f = fixture();
      f.state.phase = 'human';
      const panel = {
        size: 0,
        min: 0,
        minUnit: 'px',
        max: 100,
        maxUnit: '%',
        preserve: 'relative',
        collapsible: false,
      } as const;
      const layout: NativeBrowserLayout = {
        windowWidth: 1600,
        windowHeight: 1200,
        insetLeft: 1,
        insetRight: 1,
        groups: [
          {
            left: 0,
            right: 0,
            gap: 1,
            panels: [
              { ...panel, size: 599 },
              { ...panel, size: 1000 },
            ],
          },
        ],
        frame: {
          top: 38,
          bottom: 6,
          width: 1,
          color: [255, 255, 255, 0.08],
          grip: {
            left: -1,
            width: 3,
            height: 28,
            color: [181, 181, 181, 0.55],
            visible: true,
          },
        },
      };
      const bounds = { x: 601, y: 100, width: 998, height: 1094, radius: 0 };
      const decorations = () =>
        (f.window.contentView.children as unknown as FakePlainView[]).filter(
          (v) => !(v instanceof FakeView),
        );
      try {
        await f.show(bounds, layout);
        const [seam] = decorations();
        expect(decorations()).toHaveLength(1);
        expect(seam!.visible).toBe(true);
        expect(seam!.bounds).toEqual({ x: 600, y: 38, width: 1, height: 1156 });
        expect(seam!.radiusWrites).toEqual([]); // Tiny native strips must not be clipped away.
        const retired = f.layoutRequest('page', bounds, layout);
        const nextLayout = {
          ...layout,
          frame: { ...layout.frame!, width: 3, color: [38, 132, 237, 1] as const },
          groups: [
            {
              ...layout.groups[0]!,
              panels: [
                { ...panel, size: 549 },
                { ...panel, size: 1050 },
              ] as const,
            },
          ],
        };
        expect(
          f.sync(f.layoutRequest('page', { ...bounds, x: 551, width: 1048 }, nextLayout)),
        ).toMatchObject({ ok: true });
        expect(Math.abs(f.view.bounds.x - 551)).toBeLessThanOrEqual(1);
        expect(seam!.bounds).toEqual({ x: f.view.bounds.x - 3, y: 38, width: 3, height: 1156 });
        expect(seam!.backgrounds.at(-1)).toBe('rgba(38,132,237,1)');
        const accepted = [seam!.bounds.x, f.view.bounds.x];
        f.sync(retired);
        expect([seam!.bounds.x, f.view.bounds.x]).toEqual(accepted);
        f.contentSize[0] = 1800;
        f.window.emit('resize');
        expect(f.view.bounds.x - seam!.bounds.x).toBeGreaterThanOrEqual(3);
        expect(f.view.bounds.x - seam!.bounds.x).toBeLessThanOrEqual(4);
        expect(views).toHaveLength(1);
        expect(f.contents.loads).toBe(1);
        expect(f.contents.captureCalls).toBe(0);
        f.windowEvent('hide');
        expect(decorations().every((v) => !v.visible)).toBe(true);
        f.sync(retired);
        expect(decorations().every((v) => !v.visible)).toBe(true);
      } finally {
        f.close();
      }
      expect(decorations()).toEqual([]);
    },
  );

  for (const previous of [true, false])
    for (const outcome of ['ready', 'cancelled', 'failed'] as const)
      test.skipIf(process.platform !== 'win32')(
        `Windows first-frame preparation restores background throttling=${previous} after ${outcome}`,
        async () => {
          const f = fixture();
          f.contents.backgroundThrottling = previous;
          f.contents.autoPresentationFrame = false;
          try {
            f.present(bounds);
            await turn();
            expect(f.contents.backgroundThrottling).toBe(false);
            expect(f.aboveRoot()).toBe(false);
            const late = f.contents.frame!;
            if (outcome === 'ready') {
              late(nativeFrame(1600, 1200));
              await turn();
              expect(f.pageState().display).toBe('ready');
            } else if (outcome === 'cancelled') {
              f.present(null);
            } else {
              f.contents.emit('did-fail-load', {}, -105, 'failed', f.contents.getURL(), true);
            }
            expect(f.contents.backgroundThrottling).toBe(previous);
            late(nativeFrame(1600, 1200));
            await turn();
            expect(f.contents.backgroundThrottling).toBe(previous);
            if (outcome !== 'ready') expect(f.aboveRoot()).toBe(false);
            expect(f.contents.captureCalls).toBe(0);
          } finally {
            f.close();
          }
        },
      );

  test('a hidden new page really has no capture surface, but a full native frame under Root promotes the exact committed document', async () => {
    const f = fixture({ ready: false });
    f.state.phase = 'human';
    f.contents.autoPresentationFrame = false;
    try {
      await expect(f.contents.capturePage()).rejects.toThrow(
        'Current display surface not available for capture',
      );
      const copies = f.contents.captureCalls;
      expect(f.present(bounds)).toMatchObject({ ok: true });
      expect(f.view.visible).toBe(false);
      expect(f.aboveRoot()).toBe(false);
      expect(f.root.bounds).toEqual({ x: 0, y: 0, width: 1600, height: 1200 });
      expect(f.pageState().display).toBe('loading');
      expect(f.presentation).not.toContain(true);
      f.contents.emit('did-finish-load');
      f.contents.emit('dom-ready');
      await turn();
      expect(f.contents.frameCallbacks).toHaveLength(0);
      f.completeDocument(f.view, 'https://example.test/form', false);
      await turn();
      expect(f.contents.frameCallbacks).toHaveLength(1);
      expect(f.view.visible).toBe(true);
      expect(f.contents.frameOnlyDirty).toBe(false);
      expect(f.contents.invalidations).toBe(1);
      expect(f.aboveRoot()).toBe(false);
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
      f.contents.frame!(nativeFrame(1600, 1200));
      await turn();
      expect(f.aboveRoot()).toBe(true);
      expect(f.pageState().display).toBe('ready');
      expect(f.contents.frame).toBeUndefined();
      expect(f.contents.captureCalls).toBe(copies);
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
      expect(f.armed).toEqual([]);
      expect(f.contents.loads).toBe(1);
    } finally {
      f.close();
    }
  });

  for (const invalid of ['empty', 'small', 'wrong-aspect'] as const)
    test(`a ${invalid} native frame cannot promote the page, while the next complete current frame can`, async () => {
      const f = fixture();
      f.state.phase = 'human';
      f.contents.autoPresentationFrame = false;
      try {
        f.present(bounds);
        await turn();
        const receive = f.contents.frame!;
        expect(typeof receive).toBe('function');
        receive(
          invalid === 'empty'
            ? nativeFrame(0, 0)
            : invalid === 'small'
              ? nativeFrame(799, 600)
              : nativeFrame(1600, 1000),
        );
        await turn();
        expect(f.aboveRoot()).toBe(false);
        expect(f.pageState().display).toBe('loading');
        expect(f.contents.frame).toBe(receive);
        receive(nativeFrame(1600, 1200));
        await turn();
        expect(f.aboveRoot()).toBe(true);
        expect(f.pageState().display).toBe('ready');
        expect(f.contents.captureCalls).toBe(0);
        expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
      } finally {
        f.close();
      }
    });

  for (const detach of ['host', 'debugger'] as const)
    test(`${detach} detach retires Agent reads while the same pending document can still display`, async () => {
      const f = fixture({ ready: false });
      try {
        const reader = f.page.waitForDocument!(new AbortController().signal);
        f.present(bounds);
        await turn();
        if (detach === 'host') await f.page.detach();
        else f.contents.debugger.emit('detach');
        expect(await reader).toBe(false);
        await turn();
        expect(f.pageState().display).toBe('loading');
        f.state.phase = 'human';
        f.page.changed();
        f.completeDocument(f.view, f.contents.actualUrl, false);
        await turn();
        expect(f.pageState().display).toBe('ready');
        expect(f.aboveRoot()).toBe(true);
        expect(f.contents.loads).toBe(1);
        expect(f.contents.reloads).toBe(0);
      } finally {
        f.close();
      }
    });

  test('a stop-loading notification does not fail a document whose DOM-ready arrives later', async () => {
    const f = fixture({ ready: false });
    f.state.phase = 'human';
    try {
      f.contents.emit('did-navigate', {}, f.contents.actualUrl);
      f.present(bounds);
      await turn();
      f.contents.emit('did-stop-loading');
      await turn();
      expect(f.pageState().display).toBe('loading');
      f.contents.emit('dom-ready');
      await turn();
      expect(f.pageState().display).toBe('ready');
      expect(f.aboveRoot()).toBe(true);
      expect(f.contents.loads).toBe(1);
    } finally {
      f.close();
    }
  });

  test('explicit stop before commit remains a neutral stopped page and a later new navigation can display', async () => {
    const f = fixture({ ready: false });
    f.state.phase = 'human';
    try {
      f.present(bounds);
      await turn();
      f.invoke({ action: 'stop', id: 'page' });
      f.contents.emit('did-stop-loading');
      await turn();
      expect(f.pageState()).toMatchObject({ display: 'stopped', loading: false });
      expect(f.pageState().error).toBeUndefined();
      expect(f.contents.frameCallbacks).toHaveLength(0);
      expect(f.contents.stops).toBe(1);
      f.completeDocument(f.view, 'https://example.test/successor');
      f.present(bounds);
      await turn();
      expect(f.pageState().display).toBe('ready');
      expect(f.aboveRoot()).toBe(true);
      expect(f.contents.reloads).toBe(0);
    } finally {
      f.close();
    }
  });

  test('explicit stop owns its generic engine cancellation while a successor generic failure remains real', async () => {
    const f = fixture({ ready: false });
    f.state.phase = 'human';
    try {
      f.invoke({ action: 'stop', id: 'page' });
      for (const event of ['did-fail-provisional-load', 'did-fail-load'])
        f.contents.emit(event, {}, -2, 'ERR_FAILED', f.contents.actualUrl, true);
      f.contents.emit('did-stop-loading');
      await turn();
      expect(f.pageState()).toMatchObject({ display: 'stopped', loading: false });
      expect(f.pageState().error).toBeUndefined();
      f.contents.emit('did-start-navigation', {}, f.contents.actualUrl, false, true);
      f.contents.emit('did-fail-load', {}, -2, 'ERR_FAILED', f.contents.actualUrl, true);
      expect(f.pageState()).toMatchObject({ display: 'failed', error: 'load_failed' });
    } finally {
      f.close();
    }
  });

  test('a loadURL rejection caused by explicit stop cannot replace its neutral stopped state', async () => {
    const f = fixture();
    f.state.phase = 'human';
    const load = deferred<void>();
    f.contents.loadResult = () => load.promise;
    try {
      const url = 'http://localhost/stopping';
      f.invoke({ action: 'navigate', id: 'page', input: url });
      f.contents.actualUrl = url;
      f.contents.emit('did-start-navigation', {}, url, false, true);
      f.invoke({ action: 'stop', id: 'page' });
      load.reject(Object.assign(Error('ERR_FAILED'), { errno: -2, code: 'ERR_FAILED' }));
      await turn();
      expect(f.pageState()).toMatchObject({ display: 'stopped', loading: false });
      expect(f.pageState().error).toBeUndefined();
      expect(f.contents.stops).toBe(1);
    } finally {
      f.close();
    }
  });

  test('a stopped committed document can display its actual completed DOM without another DOM-ready', async () => {
    const f = fixture({ ready: false });
    f.state.phase = 'human';
    f.contents.readDocumentState = async () => 'complete';
    try {
      f.contents.emit('did-navigate', {}, f.contents.actualUrl);
      f.present(bounds);
      await turn();
      f.invoke({ action: 'stop', id: 'page' });
      f.contents.emit('did-stop-loading');
      await turn();
      expect(f.pageState().display).toBe('ready');
      expect(f.aboveRoot()).toBe(true);
      expect(f.contents.loads).toBe(1);
      expect(f.contents.reloads).toBe(0);
      expect(f.contents.frameCallbacks).toHaveLength(1);
    } finally {
      f.close();
    }
  });

  for (const retire of ['navigation', 'failure', 'close'] as const)
    test(`a stopped-document readiness reply after ${retire} cannot authorize a successor`, async () => {
      const f = fixture({ ready: false });
      f.state.phase = 'human';
      const reply = deferred<unknown>();
      f.contents.readDocumentState = () => reply.promise;
      try {
        f.contents.emit('did-navigate', {}, f.contents.actualUrl);
        f.present(bounds);
        await turn();
        f.contents.emit('did-stop-loading');
        await turn();
        if (retire === 'navigation')
          f.contents.emit('did-start-navigation', {}, 'https://example.test/new', false, true);
        if (retire === 'failure')
          f.contents.emit(
            'did-fail-provisional-load',
            {},
            -102,
            'ERR_CONNECTION_REFUSED',
            f.contents.actualUrl,
            true,
          );
        if (retire === 'close') f.close();
        reply.resolve('complete');
        await turn();
        expect(f.view.visible).toBe(false);
        expect(f.contents.frameCallbacks).toHaveLength(0);
        expect(f.contents.loads).toBe(1);
        if (retire !== 'close') expect(f.pageState().display).not.toBe('ready');
      } finally {
        if (retire !== 'close') f.close();
      }
    });

  test('a real provisional failure goes directly to its bounded engine error without a generic display failure', async () => {
    const f = fixture({ ready: false });
    f.state.phase = 'human';
    try {
      f.present(bounds);
      await turn();
      f.contents.emit(
        'did-fail-provisional-load',
        {},
        -102,
        'ERR_CONNECTION_REFUSED',
        f.contents.actualUrl,
        true,
      );
      await turn();
      expect(f.pageState()).toMatchObject({
        display: 'failed',
        error: 'load_failed',
        failure: { kind: 'connection' },
      });
      f.contents.emit('did-start-loading');
      f.contents.emit('did-stop-loading');
      expect(f.pageState().error).toBe('load_failed');
      f.completeDocument(f.view, f.contents.actualUrl, false);
      await turn();
      expect(f.view.visible).toBe(false);
      expect(f.contents.frameCallbacks).toHaveLength(0);
      expect(
        f.owner.sent.some(
          ({ value }) =>
            (value as NativeBrowserState).display === 'failed' &&
            (value as NativeBrowserState).error !== 'load_failed',
        ),
      ).toBe(false);
    } finally {
      f.close();
    }
  });

  test('a delayed Root layout keeps the document loading and resumes on its actual bounds change', async () => {
    const f = fixture({ ready: false });
    f.state.phase = 'human';
    f.contents.document.value = 'retained input';
    try {
      f.present(bounds);
      await turn();
      const original = { ...f.root.bounds };
      f.root.setBounds({ ...original, width: original.width - 1 });
      f.completeDocument(f.view, 'https://example.test/late-layout', false);
      await turn();
      expect(f.pageState().display).toBe('loading');
      expect(f.view.visible).toBe(false);
      expect(f.contents.frameCallbacks).toHaveLength(0);
      f.root.setBounds(original);
      f.root.emit('bounds-changed');
      await turn();
      expect(f.pageState().display).toBe('ready');
      expect(f.aboveRoot()).toBe(true);
      expect(f.contents.document.value).toBe('retained input');
      expect(f.contents.loads).toBe(1);
      expect(f.contents.reloads).toBe(0);
      expect(f.contents.stops).toBe(0);
      expect(f.contents.captureCalls).toBe(0);
      expect(
        f.owner.sent.some(({ value }) => (value as NativeBrowserState).display === 'failed'),
      ).toBe(false);
      f.present(null);
      f.root.emit('bounds-changed');
      await turn();
      expect(f.view.visible).toBe(false);
      expect(f.contents.loads).toBe(1);
    } finally {
      f.close();
      expect(f.root.listenerCount('bounds-changed')).toBe(0);
    }
  });

  test('native frame subscription failure withdraws its underlay without replay or automatic retry', async () => {
    const f = fixture();
    f.state.phase = 'human';
    f.contents.subscriptionError = Error('native frame observer unavailable');
    try {
      f.present(bounds);
      await turn();
      expect(f.pageState().display).toBe('failed');
      expect(f.view.visible).toBe(false);
      expect(f.contents.captureCalls).toBe(0);
      f.window.emit('resize');
      f.present(bounds);
      await turn();
      expect(f.contents.frameCallbacks).toHaveLength(0);
      expect(f.contents.loads).toBe(1);
      expect(f.contents.stops).toBe(0);
      expect(f.armed).toEqual([]);
    } finally {
      f.close();
    }
  });

  test('a real frame subscription cleanup failure remains a failure when its paint is retired', async () => {
    const f = fixture();
    f.state.phase = 'human';
    f.contents.autoPresentationFrame = false;
    try {
      f.present(bounds);
      await turn();
      f.contents.subscriptionEndError = Error('native frame cleanup failed');
      f.root.setBounds({ ...f.root.bounds, width: 800 });
      f.contents.frame!(nativeFrame(1600, 1200));
      await turn();
      expect(f.pageState().display).toBe('failed');
      expect(f.view.visible).toBe(false);
      expect(f.contents.loads).toBe(1);
      expect(f.contents.reloads).toBe(0);
    } finally {
      f.contents.subscriptionEndError = undefined;
      f.close();
    }
  });

  test('the first native frame waits for the engine past two seconds without failing or replaying the page', async () => {
    const f = fixture();
    f.state.phase = 'human';
    f.contents.autoPresentationFrame = false;
    try {
      f.present(bounds);
      await turn();
      const receive = f.contents.frame!;
      expect(typeof receive).toBe('function');
      expect(f.aboveRoot()).toBe(false);
      await Bun.sleep(2050);
      expect(f.pageState().display).toBe('loading');
      expect(f.aboveRoot()).toBe(false);
      expect(f.contents.frame).toBe(receive);
      receive(nativeFrame(1600, 1200));
      await turn();
      expect(f.view.visible).toBe(true);
      expect(f.pageState().display).toBe('ready');
      expect(f.contents.frame).toBeUndefined();
      expect(f.contents.stops).toBe(0);
      expect(f.contents.captureCalls).toBe(0);
      expect(f.contents.loads).toBe(1);
    } finally {
      f.close();
    }
  });

  test('a first document waits for engine readiness past twelve seconds and can still display the same page', async () => {
    const f = fixture({ ready: false });
    f.state.phase = 'human';
    try {
      f.present(bounds);
      await turn();
      expect(f.contents.frameCallbacks).toHaveLength(0);
      expect(f.aboveRoot()).toBe(false);
      expect(f.pageState().display).toBe('loading');
      await Bun.sleep(12050);
      expect(f.pageState().display).toBe('loading');
      expect(f.view.visible).toBe(false);
      f.completeDocument(f.view, 'https://example.test/late', false);
      await turn();
      expect(f.contents.frameCallbacks).toHaveLength(1);
      expect(f.contents.captureCalls).toBe(0);
      expect(f.view.visible).toBe(true);
      expect(f.pageState().display).toBe('ready');
      expect(f.contents.loads).toBe(1);
      expect(f.invoke({ action: 'stop', id: 'page' })).toMatchObject({ ok: true });
      expect(f.contents.stops).toBe(1);
    } finally {
      f.close();
    }
  }, 15000);

  test('a drawable agent page accepts input and an unresolved handoff still blocks it', async () => {
    const f = fixture();
    try {
      f.present(bounds);
      await turn();
      expect(f.pageState().display).toBe('ready');
      expect(f.view.visible).toBe(true);
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
      expect(f.armed).toEqual([]);
      f.state.phase = 'acquiring';
      await f.page.attach();
      f.state.phase = 'agent';
      f.present(bounds);
      const shield = views.at(-1)!;
      expect(f.aboveRoot()).toBe(true);
      expect(shield.visible).toBe(false);
      expect(f.view.visible).toBe(true);
      f.state.phase = 'revoking';
      f.present(bounds);
      expect(shield.visible).toBe(true);
      expect(shield.bounds).toEqual(f.view.bounds);
      expect(f.window.contentView.children.at(-1)).toBe(shield as unknown as Electron.View);
      expect(f.contents.captureCalls).toBe(0);
      expect(f.contents.frameCallbacks).toHaveLength(1);
    } finally {
      f.close();
    }
  });

  for (const boundary of [
    'withdraw',
    'window-hide',
    'minimize',
    'scope',
    'navigation',
    'root',
    'close',
    'same-id-successor',
  ] as const)
    test(`a first native frame arriving after ${boundary} cannot promote the old page or mutate its successor`, async () => {
      const f = fixture();
      f.state.phase = 'human';
      f.contents.autoPresentationFrame = false;
      try {
        const original = f.view,
          contents = f.contents,
          originalToken = f.pageState().pageToken;
        f.present(bounds);
        await turn();
        const old = contents.frame!;
        expect(typeof old).toBe('function');
        if (boundary === 'withdraw') f.present(null);
        if (boundary === 'window-hide') f.windowEvent('hide');
        if (boundary === 'minimize') f.windowEvent('minimize');
        if (boundary === 'scope') {
          f.scope.viewSelection++;
          f.window.emit('resize');
        }
        if (boundary === 'navigation')
          contents.emit('did-start-navigation', {}, 'https://example.test/new', false, true);
        if (boundary === 'root') {
          f.owner.mainFrame = { url: 'http://localhost/' };
          f.owner.emit('did-start-navigation', {}, 'http://localhost/', false, true);
        }
        if (boundary === 'close' || boundary === 'same-id-successor')
          expect(f.invoke({ action: 'close', id: 'page', pageToken: originalToken })).toMatchObject(
            {
              ok: true,
            },
          );
        if (boundary === 'same-id-successor') {
          expect(
            f.invoke({ action: 'navigate', id: 'page', input: 'https://example.test/new' }),
          ).toMatchObject({ ok: true });
          const next = views.at(-1)!;
          f.setupFrame(next);
          f.completeDocument(next, 'https://example.test/new');
          f.present(bounds);
          await turn();
          expect(f.aboveRoot(next)).toBe(true);
        }
        old(nativeFrame(1600, 1200));
        await turn();
        expect(original.visible).toBe(false);
        expect(contents.captureCalls).toBe(0);
        expect(contents.loads).toBe(1);
        expect(f.armed).toEqual([]);
        if (boundary === 'same-id-successor') {
          const next = views.at(-1)!;
          expect(f.aboveRoot(next)).toBe(true);
          expect(next.webContents.closes).toBe(0);
          expect(f.pageState().display).toBe('ready');
        }
      } finally {
        f.close();
      }
    });

  test('old geometry cannot end its successor subscription and only the current full frame may promote the page', async () => {
    const f = fixture();
    f.state.phase = 'human';
    f.contents.autoPresentationFrame = false;
    try {
      f.present(bounds);
      await turn();
      const old = f.contents.frame!;
      f.present({ ...bounds, width: 600 });
      await turn();
      const latest = f.contents.frame!;
      expect(latest).not.toBe(old);
      expect(f.contents.frameCallbacks).toHaveLength(2);
      const ended = f.contents.subscriptionEnds;
      old(nativeFrame(1600, 1200));
      await turn();
      expect(f.contents.frame).toBe(latest);
      expect(f.contents.subscriptionEnds).toBe(ended);
      expect(f.aboveRoot()).toBe(false);
      expect(f.pageState().display).toBe('loading');
      latest(nativeFrame(1200, 1200));
      await turn();
      expect(f.aboveRoot()).toBe(true);
      expect(f.view.bounds.width).toBe(600);
      expect(f.pageState().display).toBe('ready');
      expect(f.contents.frame).toBeUndefined();
      expect(f.contents.captureCalls).toBe(0);
      expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
    } finally {
      f.close();
    }
  });

  for (const missing of ['hidden', 'cropped', 'absent'] as const)
    test(`a ${missing} Root cannot authorize a first-page underlay or native frame observer`, async () => {
      const f = fixture();
      f.state.phase = 'human';
      try {
        if (missing === 'hidden') f.root.setVisible(false);
        if (missing === 'cropped') f.root.setBounds({ ...f.root.bounds, width: 800 });
        if (missing === 'absent')
          f.window.contentView.removeChildView(f.root as unknown as Electron.View);
        f.present(bounds);
        await turn();
        expect(f.view.visible).toBe(false);
        expect(f.contents.frameCallbacks).toHaveLength(0);
        expect(f.pageState().display).toBe(missing === 'absent' ? 'failed' : 'loading');
        expect(f.contents.captureCalls).toBe(0);
        expect(f.armed).toEqual([]);
        expect(f.contents.loads).toBe(1);
        if (missing !== 'absent') {
          f.root.setVisible(true);
          f.root.setBounds({ x: 0, y: 0, width: 1600, height: 1200 });
          f.present(bounds);
          await turn();
          expect(f.pageState().display).toBe('ready');
          expect(f.aboveRoot()).toBe(true);
          expect(f.contents.loads).toBe(1);
        }
      } finally {
        f.close();
      }
    });

  for (const boundary of [
    'root-hidden',
    'root-cropped',
    'root-absent',
    'root-below-page',
    'page-frame',
  ] as const)
    test(`a full native frame after ${boundary} cannot bypass the current Root cover or document identity`, async () => {
      const f = fixture();
      f.state.phase = 'human';
      f.contents.autoPresentationFrame = false;
      try {
        f.present(bounds);
        await turn();
        const old = f.contents.frame!;
        expect(typeof old).toBe('function');
        expect(f.view.visible).toBe(true);
        expect(f.aboveRoot()).toBe(false);
        if (boundary === 'root-hidden') f.root.setVisible(false);
        if (boundary === 'root-cropped') f.root.setBounds({ ...f.root.bounds, width: 800 });
        if (boundary === 'root-absent')
          f.window.contentView.removeChildView(f.root as unknown as Electron.View);
        if (boundary === 'root-below-page')
          f.window.contentView.addChildView(f.root as unknown as Electron.View, 0);
        if (boundary === 'page-frame')
          f.contents.mainFrame = { url: 'https://example.test/successor' };
        old(nativeFrame(1600, 1200));
        await turn();
        expect(f.view.visible).toBe(false);
        expect(f.contents.frame).toBeUndefined();
        expect(f.pageState().display).toBe('loading');
        expect(f.contents.captureCalls).toBe(0);
        expect(f.armed).toEqual([]);
        expect(f.contents.loads).toBe(1);
        f.root.setVisible(true);
        f.root.setBounds({ x: 0, y: 0, width: 1600, height: 1200 });
        f.window.contentView.addChildView(f.root as unknown as Electron.View);
        if (boundary === 'page-frame') f.completeDocument(f.view);
        f.present(bounds);
        await turn();
        const current = f.contents.frame!;
        expect(current).not.toBe(old);
        old(nativeFrame(1600, 1200));
        expect(f.contents.frame).toBe(current);
        expect(f.aboveRoot()).toBe(false);
        current(nativeFrame(1600, 1200));
        await turn();
        expect(f.pageState().display).toBe('ready');
        expect(f.aboveRoot()).toBe(true);
        expect(f.contents.loads).toBe(1);
      } finally {
        f.close();
      }
    });

  test('native invalidate failure ends only its own subscription and withdraws the prepared underlay', async () => {
    const f = fixture();
    f.state.phase = 'human';
    f.contents.invalidateError = Error('native invalidate failed');
    try {
      f.present(bounds);
      await turn();
      expect(f.contents.frameCallbacks).toHaveLength(1);
      expect(f.contents.subscriptionEnds).toBe(1);
      expect(f.contents.frame).toBeUndefined();
      expect(f.view.visible).toBe(false);
      expect(f.pageState().display).toBe('failed');
      expect(f.contents.captureCalls).toBe(0);
      expect(f.contents.loads).toBe(1);
    } finally {
      f.close();
    }
  });

  test('a provider-only selection change cancels the old underlay without poisoning its original page on return', async () => {
    const f = fixture();
    f.state.phase = 'human';
    f.contents.autoPresentationFrame = false;
    try {
      f.contents.document.value = 'unsent original A';
      const originalFrame = f.contents.mainFrame,
        originalPage = f.view;
      f.present(bounds);
      await turn();
      const old = f.contents.frame!;
      expect(typeof old).toBe('function');
      expect(f.aboveRoot()).toBe(false);
      expect(f.pageState().display).toBe('loading');
      // Only the authority provider changes. No Renderer withdrawal or native
      // resize gets a chance to cancel the old observer before its frame arrives.
      f.scope.sessionId = 'session-b';
      f.scope.viewSelection++;
      old(nativeFrame(1600, 1200));
      await turn();
      const cancelledDisplay = f.pageState().display;
      expect(f.contents.frame).toBeUndefined();
      expect(f.aboveRoot()).toBe(false);
      expect(f.contents.mainFrame).toBe(originalFrame);
      expect(f.contents.document.value).toBe('unsent original A');
      expect(f.contents.loads).toBe(1);
      expect(f.contents.closes).toBe(0);
      f.scope.sessionId = 'session';
      f.scope.viewSelection++;
      expect(f.present(bounds)).toMatchObject({ ok: true });
      await turn();
      // A cancellation belongs to the old display attempt. The exact original
      // document must be allowed to prepare under this fresh selection/revision.
      expect(cancelledDisplay).not.toBe('failed');
      expect(f.contents.frameCallbacks).toHaveLength(2);
      const current = f.contents.frame!;
      expect(current).not.toBe(old);
      current(nativeFrame(1600, 1200));
      await turn();
      expect(f.view).toBe(originalPage);
      expect(f.contents.mainFrame).toBe(originalFrame);
      expect(f.contents.document.value).toBe('unsent original A');
      expect(f.pageState().display).toBe('ready');
      expect(f.aboveRoot()).toBe(true);
      expect(f.contents.loads).toBe(1);
      expect(f.contents.closes).toBe(0);
      expect(f.contents.captureCalls).toBe(0);
      expect(f.armed).toEqual([]);
    } finally {
      f.close();
    }
  });

  for (const transport of ['sync', 'async', 'request'] as const)
    test(`the ${transport} layout stream rejects old page tokens, stale revisions, old Root frames and noncurrent scope`, async () => {
      const f = fixture();
      f.state.phase = 'human';
      try {
        await f.show(bounds);
        const send = async (input: unknown, frame = f.owner.mainFrame, sender = f.owner) =>
          transport === 'sync'
            ? f.sync(input, frame, sender)
            : transport === 'async'
              ? f.asyncLayout(input, frame, sender)
              : f.invokeFromFrame(input, frame, sender);
        const first = f.layoutRequest('page', bounds);
        expect(await send(first)).toMatchObject({ ok: true });
        for (const invalid of [
          { ...first, pageToken: 'same-url-is-not-the-page', presentationRevision: 1000 },
          { ...first, pageToken: undefined, presentationRevision: 1000 },
          { ...first, scope: { ...f.scope, sessionId: 'other' }, presentationRevision: 1000 },
          { ...first, scope: { ...f.scope, viewSelection: 100 }, presentationRevision: 1000 },
          { ...first, bounds: null },
          { ...first, presentationRevision: first.presentationRevision - 1 },
        ]) {
          expect(await send(invalid)).toMatchObject({ ok: false });
          expect(f.view.visible).toBe(true);
          expect(f.view.bounds).toEqual({
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
          });
        }
        expect(
          await send({ ...first, presentationRevision: 999 }, { url: f.owner.mainFrame.url }),
        ).toMatchObject({ ok: false });
        expect(
          await send({ ...first, presentationRevision: 999 }, f.owner.mainFrame, f.contents),
        ).toMatchObject({ ok: false });
        const hide = f.layoutRequest('page', null);
        expect(await send(hide)).toMatchObject({ ok: true });
        expect(f.view.visible).toBe(false);
        expect(await send(first)).toMatchObject({ ok: false });
        expect(f.view.visible).toBe(false);
        expect(f.contents.loads).toBe(1);
        expect(f.contents.closes).toBe(0);
        expect(f.armed).toEqual([]);
      } finally {
        f.close();
      }
    });

  test('missing-page positive layouts are refused while exact cleanup remains harmless', async () => {
    const f = fixture({ initialPage: false });
    try {
      const children = [...f.window.contentView.children];
      for (const transport of ['sync', 'async', 'request'] as const) {
        const send = (input: unknown) =>
          transport === 'sync'
            ? f.sync(input)
            : transport === 'async'
              ? f.asyncLayout(input)
              : f.invoke(input);
        expect(
          await send({
            ...f.layoutRequest('missing-page', bounds),
            pageToken: 'retired-page-token',
          }),
        ).toMatchObject({
          ok: false,
          code: 'browser_page_scope_denied',
        });
        expect(
          await send({ ...f.layoutRequest('missing-page', null), pageToken: 'retired-page-token' }),
        ).toEqual({ ok: true, value: null });
        expect(f.window.contentView.children).toEqual(children);
        expect(views).toHaveLength(0);
        expect(f.presentation).toEqual([]);
      }
    } finally {
      f.close();
    }
  });

  test('retained page switches show the exact target before hiding the source in either direction', async () => {
    const f = fixture();
    f.state.phase = 'human';
    const a = f.view;
    try {
      await f.show(bounds);
      expect(
        f.invoke({ action: 'navigate', id: 'page-b', input: 'https://example.test/b' }),
      ).toMatchObject({ ok: true });
      const b = views.at(-1)!;
      f.setupFrame(b);
      f.completeDocument(b, 'https://example.test/b');
      await f.show(bounds, undefined, 'page-b');
      const aFrame = a.webContents.mainFrame,
        bFrame = b.webContents.mainFrame,
        visibility: { id: string; visible: boolean }[] = [];
      a.webContents.document.value = 'retained A';
      b.webContents.document.value = 'retained B';
      const setA = a.setVisible.bind(a),
        setB = b.setVisible.bind(b);
      const spyA = spyOn(a, 'setVisible').mockImplementation((visible) => {
          visibility.push({ id: 'a', visible });
          setA(visible);
        }),
        spyB = spyOn(b, 'setVisible').mockImplementation((visible) => {
          visibility.push({ id: 'b', visible });
          setB(visible);
        });
      try {
        expect(f.present(bounds)).toMatchObject({
          ok: true,
          value: { id: 'page', display: 'ready' },
        });
        expect(visibility).toEqual([
          { id: 'a', visible: true },
          { id: 'b', visible: false },
        ]);
        expect(a.visible).toBe(true);
        expect(b.visible).toBe(false);
        visibility.length = 0;
        expect(f.presentFor('page-b', bounds)).toMatchObject({
          ok: true,
          value: { id: 'page-b', display: 'ready' },
        });
        expect(visibility).toEqual([
          { id: 'b', visible: true },
          { id: 'a', visible: false },
        ]);
        expect(a.visible).toBe(false);
        expect(b.visible).toBe(true);
        expect(a.webContents.mainFrame).toBe(aFrame);
        expect(b.webContents.mainFrame).toBe(bFrame);
        expect(a.webContents.document.value).toBe('retained A');
        expect(b.webContents.document.value).toBe('retained B');
        for (const view of [a, b]) {
          expect(view.webContents.loads).toBe(1);
          expect(view.webContents.closes).toBe(0);
          expect(view.webContents.frameCallbacks).toHaveLength(1);
        }
      } finally {
        spyA.mockRestore();
        spyB.mockRestore();
      }
    } finally {
      f.close();
    }
  });
}
