import { expect, spyOn, test } from 'bun:test';
import { rmdirSync } from 'node:fs';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { browserResults } from '../../electron/browser-results';
import { readVisitedIcon, VisitedSiteIcons } from '../../electron/visited-site-icons';
import type {
  NativeBrowserLayout,
  NativeBrowserRestoreResult,
} from '../../src/native-browser-bridge';
import { registerCaptureTests } from './native-browser-capture/capture.cases';
import {
  bounds,
  deferred,
  type FakeView,
  fixture,
  nativeFrame,
  nativeRootWillShowEvent,
  turn,
  views,
} from './native-browser-capture/fixture';
import { registerNavigationTests } from './native-browser-capture/navigation.cases';

registerCaptureTests();
registerNavigationTests();

test('drawable A and B retain their sibling order through switching, restore and resize while first frames still promote', async () => {
  const f = fixture();
  f.state.phase = 'human';
  const a = f.view,
    addChild = spyOn(f.window.contentView, 'addChildView');
  a.webContents.autoPresentationFrame = false;
  try {
    expect(f.present(bounds)).toMatchObject({ ok: true });
    await turn();
    expect(f.aboveRoot(a)).toBe(false);
    addChild.mockClear();
    a.webContents.frame!(nativeFrame(1600, 1200));
    await turn();
    expect(f.aboveRoot(a)).toBe(true);
    expect(addChild.mock.calls.map(([view, index]) => [view === (a as unknown), index])).toEqual([
      [true, 1],
    ]);
    expect(
      f.invoke({ action: 'navigate', id: 'page-b', input: 'https://example.test/same' }),
    ).toMatchObject({ ok: true });
    const b = views.at(-1)!;
    f.setupFrame(b);
    b.webContents.autoPresentationFrame = false;
    f.completeDocument(b, 'https://example.test/same');
    expect(f.presentFor('page-b', bounds)).toMatchObject({ ok: true });
    await turn();
    expect(f.aboveRoot(b)).toBe(false);
    addChild.mockClear();
    b.webContents.frame!(nativeFrame(1600, 1200));
    await turn();
    expect(f.aboveRoot(b)).toBe(true);
    expect(addChild.mock.calls.map(([view, index]) => [view === (b as unknown), index])).toEqual([
      [true, 1],
    ]);
    // B's first frame has legitimately placed it above Root, leaving the already
    // drawable A above B. Hidden siblings do not require A to become adjacent.
    const stableOrder = [...f.window.contentView.children],
      aFrame = a.webContents.mainFrame,
      bFrame = b.webContents.mainFrame;
    expect(stableOrder).toEqual([f.root, b, a] as unknown as Electron.View[]);
    a.webContents.document.value = 'original A';
    b.webContents.document.value = 'original B';
    addChild.mockClear();

    await f.show(bounds);
    expect(a.visible).toBe(true);
    expect(b.visible).toBe(false);
    f.present(null);
    expect(a.visible).toBe(false);
    await f.show(bounds);
    f.windowEvent('hide');
    expect(a.visible).toBe(true); // The hidden parent holds the exact native child off-screen.
    expect(f.presentation.at(-1)).toBe(false);
    f.windowEvent('show');
    expect(a.visible).toBe(false);
    await f.show(bounds);
    f.contentSize.splice(0, 2, 1800, 1300);
    f.window.emit('resize');
    expect(a.visible).toBe(true);
    expect(f.present({ ...bounds, width: 900, height: 700 })).toMatchObject({ ok: true });
    await f.show(bounds, undefined, 'page-b');
    expect(a.visible).toBe(false);
    expect(b.visible).toBe(true);
    await f.show(bounds);
    expect(a.visible).toBe(true);
    expect(b.visible).toBe(false);
    expect(
      addChild.mock.calls
        .filter(([view]) => view === (a as unknown) || view === (b as unknown))
        .map(([view, index]) => ({ page: view === (a as unknown) ? 'A' : 'B', index })),
    ).toEqual([]);
    expect(f.window.contentView.children).toEqual(stableOrder);
    expect(a.webContents.mainFrame).toBe(aFrame);
    expect(b.webContents.mainFrame).toBe(bFrame);
    expect(a.webContents.document.value).toBe('original A');
    expect(b.webContents.document.value).toBe('original B');
    for (const view of [a, b]) {
      expect(view.webContents.frameCallbacks).toHaveLength(1);
      expect(view.webContents.loads).toBe(1);
      expect(view.webContents.closes).toBe(0);
      expect(view.webContents.captureCalls).toBe(0);
    }
  } finally {
    addChild.mockRestore();
    f.close();
  }
});

test('switching, collapsing and window hide preserve the exact original document without repeat first-frame reads', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    f.contents.document.value = 'unsent form A';
    await f.show(bounds);
    const original = f.view,
      originalFrame = f.contents.mainFrame,
      reads = f.contents.frameCallbacks.length;
    expect(
      f.invoke({ action: 'navigate', id: 'page-b', input: 'https://example.test/same' }),
    ).toMatchObject({ ok: true });
    const b = views.at(-1)!;
    f.setupFrame(b);
    f.completeDocument(b, 'https://example.test/same');
    await f.show(bounds, undefined, 'page-b');
    expect(original.visible).toBe(false);
    expect(b.visible).toBe(true);
    expect(f.contents.document.value).toBe('unsent form A');
    await f.show(bounds);
    expect(original.visible).toBe(true);
    expect(b.visible).toBe(false);
    f.present(null);
    await f.show(bounds);
    f.windowEvent('hide');
    expect(original.visible).toBe(true);
    expect(f.presentation.at(-1)).toBe(false);
    f.windowEvent('show');
    expect(original.visible).toBe(false); // reopening itself cannot reuse an old display binding
    await f.show(bounds);
    expect(original.visible).toBe(true);
    expect(f.contents.mainFrame).toBe(originalFrame);
    expect(f.contents.frameCallbacks).toHaveLength(reads);
    expect(f.contents.document.value).toBe('unsent form A');
    expect(f.contents.loads).toBe(1);
    expect(f.contents.closes).toBe(0);
    expect(
      f.invoke({ action: 'close', id: 'page-b', pageToken: f.pageState('page-b').pageToken }),
    ).toMatchObject({ ok: true });
    expect(b.webContents.closes).toBe(1);
    expect(original.visible).toBe(true);
    expect(f.contents.closes).toBe(0);
  } finally {
    f.close();
  }
});

test('hidden current intent preserves the exact child while retiring old tokens and screenshot proof, then resumes with the page interactive', async () => {
  const f = fixture();
  try {
    await f.show(bounds);
    const original = f.view,
      frame = f.contents.mainFrame,
      oldLayout = f.layoutRequest('page', bounds),
      reads = f.contents.frameCallbacks.length;
    original.webContents.document.value = 'keep this original form';
    await f.page.send('Page.captureScreenshot', {});
    expect(f.page.captureMeta()).toMatchObject({ metadata: { captureId: expect.any(String) } });
    const shield = f.window.contentView.children.find(
      (view) => view !== (f.root as unknown) && view !== (original as unknown),
    )! as unknown as FakeView;
    expect(shield.visible).toBe(false);
    f.presentation.length = 0;
    f.windowEvent('hide');
    expect(f.window.isVisible()).toBe(false);
    expect(original.visible).toBe(true);
    expect(shield.visible).toBe(false);
    expect(f.page.captureMeta()).toMatchObject({ metadata: null });
    expect(f.sync(oldLayout)).toMatchObject({ ok: false, code: 'browser_page_scope_denied' });
    const current = f.layoutRequest('page', bounds);
    expect(current.pageToken).not.toBe(oldLayout.pageToken);
    expect(f.sync(current)).toMatchObject({ ok: true, value: { id: 'page' } });
    expect(f.presentation.every((visible) => !visible)).toBe(true);
    expect(shield.visible).toBe(false);
    f.window.emit(nativeRootWillShowEvent);
    expect(f.window.isVisible()).toBe(false);
    expect(original.visible).toBe(true);
    expect(shield.visible).toBe(false);
    expect(f.window.contentView.children.filter((view) => view.getVisible()).at(-1)).toBe(
      original as unknown as Electron.View,
    );
    expect(f.presentation.every((visible) => !visible)).toBe(true);
    expect(f.page.captureMeta()).toMatchObject({ metadata: null });
    f.windowEvent('show');
    expect(original.visible).toBe(true);
    expect(shield.visible).toBe(false);
    expect(f.presentation.at(-1)).toBe(true);
    expect(f.contents.mainFrame).toBe(frame);
    expect(f.contents.document.value).toBe('keep this original form');
    expect(f.contents.frameCallbacks).toHaveLength(reads);
    expect(f.contents.loads).toBe(1);
    expect(f.contents.closes).toBe(0);
  } finally {
    f.close();
  }
});

test('late hide and minimize notifications cannot retire a currently visible binding or block direct input', async () => {
  const f = fixture();
  try {
    await f.show(bounds);
    const original = f.view,
      token = f.pageState().pageToken,
      shield = views.at(-1)!;
    expect(shield).not.toBe(original);
    expect(shield.visible).toBe(false);
    for (const event of ['hide', 'minimize']) {
      f.window.emit(event);
      expect(original.visible).toBe(true);
      expect(shield.visible).toBe(false);
      expect(f.pageState().pageToken).toBe(token);
      expect(f.presentation.at(-1)).toBe(true);
    }
  } finally {
    f.close();
  }
});

test('a late show notification cannot consume the current hidden intent before its actual opening', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    await f.show(bounds);
    f.windowEvent('hide');
    expect(f.sync(f.layoutRequest('page', bounds))).toMatchObject({ ok: true });
    const token = f.pageState().pageToken;
    f.window.emit('show');
    expect(f.view.visible).toBe(true);
    expect(f.presentation.at(-1)).toBe(false);
    expect(f.pageState().pageToken).toBe(token);
    f.window.emit(nativeRootWillShowEvent);
    f.windowEvent('show');
    expect(f.view.visible).toBe(true);
    expect(f.presentation.at(-1)).toBe(true);
  } finally {
    f.close();
  }
});

test('a confirmed hidden intent still requires the pre-show hook and a system show withdraws its candidate', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    await f.show(bounds);
    f.windowEvent('hide');
    expect(f.sync(f.layoutRequest('page', bounds))).toMatchObject({ ok: true });
    expect(f.view.visible).toBe(true);
    f.windowEvent('show');
    expect(f.view.visible).toBe(false);
    expect(f.presentation.at(-1)).toBe(false);
    expect(f.contents.loads).toBe(1);
    expect(f.contents.frameCallbacks).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('hidden collapse or overlay cleanup retires the exact resume intent before either show path', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    await f.show(bounds);
    const original = f.view;
    f.windowEvent('hide');
    expect(f.sync(f.layoutRequest('page', bounds))).toMatchObject({ ok: true });
    expect(f.sync(f.layoutRequest('page', null))).toMatchObject({ ok: true });
    expect(original.visible).toBe(false);
    f.window.emit(nativeRootWillShowEvent);
    f.windowEvent('show');
    expect(original.visible).toBe(false);
    expect(f.presentation.at(-1)).toBe(false);
    expect(original.webContents.loads).toBe(1);
    expect(original.webContents.frameCallbacks).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('a different drawable tab can replace hidden intent without exposing the previous tab', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    await f.show(bounds);
    const a = f.view;
    expect(
      f.invoke({ action: 'navigate', id: 'page-b', input: 'https://example.test/b' }),
    ).toMatchObject({ ok: true });
    const b = views.at(-1)!;
    f.setupFrame(b);
    f.completeDocument(b, 'https://example.test/b');
    await f.show(bounds, undefined, 'page-b');
    await f.show(bounds);
    const aFrame = a.webContents.mainFrame,
      bFrame = b.webContents.mainFrame;
    f.windowEvent('hide');
    f.presentation.length = 0;
    expect(f.sync(f.layoutRequest('page-b', bounds))).toMatchObject({ ok: true });
    expect(a.visible).toBe(false);
    expect(b.visible).toBe(false);
    expect(f.presentation.every((visible) => !visible)).toBe(true);
    f.window.emit(nativeRootWillShowEvent);
    expect(a.visible).toBe(false);
    expect(b.visible).toBe(true);
    expect(f.window.isVisible()).toBe(false);
    expect(f.presentation.every((visible) => !visible)).toBe(true);
    f.windowEvent('show');
    expect(a.visible).toBe(false);
    expect(b.visible).toBe(true);
    expect(a.webContents.mainFrame).toBe(aFrame);
    expect(b.webContents.mainFrame).toBe(bFrame);
    for (const page of [a, b]) {
      expect(page.webContents.loads).toBe(1);
      expect(page.webContents.closes).toBe(0);
      expect(page.webContents.frameCallbacks).toHaveLength(1);
    }
  } finally {
    f.close();
  }
});

test('a hidden target adopted before showing remains the selected exact page across immediate Root replacement', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    await f.show(bounds);
    const a = f.view;
    expect(
      f.invoke({ action: 'navigate', id: 'page-b', input: 'https://example.test/b' }),
    ).toMatchObject({ ok: true });
    const b = views.at(-1)!;
    f.setupFrame(b);
    f.completeDocument(b, 'https://example.test/b');
    await f.show(bounds, undefined, 'page-b');
    await f.show(bounds);
    const aFrame = a.webContents.mainFrame,
      bFrame = b.webContents.mainFrame;
    a.webContents.document.value = 'original form A';
    b.webContents.document.value = 'original form B';
    f.windowEvent('hide');
    expect(f.sync(f.layoutRequest('page-b', bounds))).toMatchObject({ ok: true });
    f.window.emit(nativeRootWillShowEvent);
    f.windowEvent('show');
    expect(a.visible).toBe(false);
    expect(b.visible).toBe(true);
    // The new Renderer has not sent another positive placement: adopting B
    // before showing must itself preserve the page-selection recovery facts.
    f.owner.mainFrame = { url: 'http://localhost/' };
    f.owner.emit('did-start-navigation', {}, 'http://localhost/', false, true);
    const restored = f.invoke({ action: 'restore', scope: { ...f.scope } }) as {
      ok: boolean;
      value: NativeBrowserRestoreResult;
    };
    expect(restored.ok).toBe(true);
    expect(restored.value.activeId).toBe('page-b');
    expect(restored.value.page?.id).toBe('page-b');
    expect(restored.value.reveal).toBe(true);
    expect(a.webContents.mainFrame).toBe(aFrame);
    expect(b.webContents.mainFrame).toBe(bFrame);
    expect(a.webContents.document.value).toBe('original form A');
    expect(b.webContents.document.value).toBe('original form B');
    for (const page of [a, b]) {
      expect(page.webContents.loads).toBe(1);
      expect(page.webContents.closes).toBe(0);
      expect(page.webContents.frameCallbacks).toHaveLength(1);
      expect(page.webContents.captureCalls).toBe(0);
    }
  } finally {
    f.close();
  }
});

for (const boundary of [
  'unconfirmed',
  'scope',
  'root-frame',
  'root-navigation',
  'close',
  'same-id-successor',
  'page-frame',
  'document-navigation',
  'in-page-navigation',
  'host-incarnation',
  'host-navigation',
  'window-size',
  'zoom',
] as const) {
  test(`hidden resume refuses ${boundary} without refreshing, allocating or reading a frame`, async () => {
    const f = fixture();
    f.state.phase = 'human';
    try {
      await f.show(bounds);
      const original = f.view;
      f.windowEvent('hide');
      if (boundary !== 'unconfirmed')
        expect(f.sync(f.layoutRequest('page', bounds))).toMatchObject({ ok: true });
      if (boundary === 'scope') f.scope.viewSelection++;
      if (boundary === 'root-frame') f.owner.mainFrame = { url: 'http://localhost/' };
      if (boundary === 'root-navigation')
        f.owner.emit('did-start-navigation', {}, 'http://localhost/reloaded', false, true);
      if (boundary === 'close' || boundary === 'same-id-successor') {
        expect(
          f.invoke({ action: 'close', id: 'page', pageToken: f.pageState().pageToken }),
        ).toMatchObject({ ok: true });
        if (boundary === 'same-id-successor') {
          expect(
            f.invoke({ action: 'navigate', id: 'page', input: 'http://localhost/successor' }),
          ).toMatchObject({ ok: true });
          const successor = views.at(-1)!;
          f.setupFrame(successor);
          f.completeDocument(successor);
          expect(successor).not.toBe(original);
        }
      }
      if (boundary === 'page-frame')
        original.webContents.mainFrame = { url: original.webContents.actualUrl };
      if (boundary === 'document-navigation')
        original.webContents.emit('did-start-navigation', {}, 'http://localhost/next', false, true);
      if (boundary === 'in-page-navigation')
        original.webContents.emit(
          'did-navigate-in-page',
          {},
          'http://localhost/page#changed',
          true,
        );
      if (boundary === 'host-incarnation') f.state.incarnation = 'successor-incarnation';
      if (boundary === 'host-navigation') f.state.navigation++;
      if (boundary === 'window-size') f.contentSize[0] = 1500;
      if (boundary === 'zoom') f.owner.zoom = 1.25;
      const inventory = [...views],
        activity = () =>
          inventory.map((view) => ({
            loads: view.webContents.loads,
            closes: view.webContents.closes,
            frames: view.webContents.frameCallbacks.length,
            captures: view.webContents.captureCalls,
          })),
        before = activity();
      f.presentation.length = 0;
      f.window.emit(nativeRootWillShowEvent);
      expect(original.visible).toBe(false);
      expect(f.window.isVisible()).toBe(false);
      f.windowEvent('show');
      expect(views.every((view) => !view.visible)).toBe(true);
      expect(f.presentation.every((visible) => !visible)).toBe(true);
      expect(views).toEqual(inventory);
      expect(activity()).toEqual(before);
    } finally {
      f.close();
    }
  });
}

test('minimize withdraws the native child and never retains an optimized system-restore intent', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    await f.show(bounds);
    const old = f.layoutRequest('page', bounds);
    f.windowEvent('minimize');
    expect(f.view.visible).toBe(false);
    expect(f.presentation.at(-1)).toBe(false);
    expect(f.sync(old)).toMatchObject({ ok: false, code: 'browser_page_scope_denied' });
    expect(f.sync(f.layoutRequest('page', bounds))).toMatchObject({
      ok: false,
      code: 'invalid_browser_request',
    });
    f.window.emit(nativeRootWillShowEvent);
    f.windowEvent('restore');
    expect(f.view.visible).toBe(false);
    expect(f.presentation.at(-1)).toBe(false);
    expect(f.contents.loads).toBe(1);
    expect(f.contents.frameCallbacks).toHaveLength(1);
    expect(f.contents.closes).toBe(0);
  } finally {
    f.close();
  }
});

test('a same-ID successor refuses old close callbacks and old layout tokens even at a newer revision', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    await f.show(bounds);
    const old = f.layoutRequest('page', bounds),
      oldContents = f.contents;
    expect(f.invoke({ action: 'close', id: 'page', pageToken: old.pageToken })).toMatchObject({
      ok: true,
    });
    expect(
      f.invoke({ action: 'navigate', id: 'page', input: 'http://localhost/page' }),
    ).toMatchObject({ ok: true });
    const successor = views.at(-1)!;
    f.setupFrame(successor);
    f.completeDocument(successor);
    f.present(bounds);
    await turn();
    expect(f.pageState().pageToken).not.toBe(old.pageToken);
    expect(f.invoke({ action: 'close', id: 'page', pageToken: old.pageToken })).toMatchObject({
      ok: false,
    });
    expect(f.sync({ ...old, presentationRevision: 9999 })).toMatchObject({ ok: false });
    expect(successor.webContents.closes).toBe(0);
    expect(successor.visible).toBe(true);
    expect(oldContents.closes).toBe(1);
  } finally {
    f.close();
  }
});

test('native resize projects the current panel allocation immediately and keeps the exact page interactive', async () => {
  const f = fixture();
  const panel = (size: number) => ({
    size,
    min: 0,
    minUnit: 'px' as const,
    max: 100,
    maxUnit: '%' as const,
    preserve: 'relative' as const,
    collapsible: false,
  });
  const measured = { x: 961, y: 100, width: 640, height: 1000, radius: 8 };
  const layout: NativeBrowserLayout = {
    windowWidth: 1601,
    windowHeight: 1200,
    insetLeft: 0,
    insetRight: 0,
    groups: [{ left: 0, right: 0, gap: 1, panels: [panel(960), panel(640)] }],
  };
  try {
    f.contentSize.splice(0, 2, 1601, 1200);
    f.window.emit('resize');
    f.state.phase = 'acquiring';
    await f.page.attach();
    f.state.phase = 'agent';
    const shield = views.at(-1)!;
    await f.show(measured, layout);
    const reads = f.contents.frameCallbacks.length,
      loads = f.contents.loads;
    f.view.visibility.length = 0;
    shield.visibility.length = 0;
    f.presentation.length = 0;
    for (const [width, height, x, pageWidth, pageHeight] of [
      [1001, 900, 601, 400, 700],
      [2001, 1400, 1201, 800, 1200],
      [1601, 1200, 961, 640, 1000],
    ]) {
      f.contentSize.splice(0, 2, width!, height!);
      f.window.emit('resize');
      expect(f.view.bounds).toEqual({ x: x!, y: 100, width: pageWidth!, height: pageHeight! });
      expect(f.window.contentView.children.filter((view) => view.getVisible()).at(-1)).toBe(
        f.view as unknown as Electron.View,
      );
      expect(f.view.visible).toBe(true);
      expect(shield.visible).toBe(false);
    }
    expect(f.view.visibility).not.toContain(false);
    expect(shield.visibility).not.toContain(true);
    expect(f.presentation).not.toContain(false);
    expect(f.contents.frameCallbacks).toHaveLength(reads);
    expect(f.contents.loads).toBe(loads);
    expect(f.contents.closes).toBe(0);
    f.present(null);
    expect(f.view.visible).toBe(false);
    expect(shield.visible).toBe(false);
  } finally {
    f.close();
  }
});

test('live sidebar animation accepts measured intermediate widths while rejecting mismatched viewport bounds', async () => {
  const f = fixture();
  try {
    f.contentSize.splice(0, 2, 1000, 800);
    f.window.emit('resize');
    f.state.phase = 'human';
    await f.show({ x: 201, y: 100, width: 799, height: 600, radius: 0 });
    const loads = f.contents.loads;
    const reads = f.contents.frameCallbacks.length;
    f.view.visibility.length = 0;
    for (const size of [200, 150, 100, 50, 0]) {
      const layout: NativeBrowserLayout = {
        windowWidth: 1000,
        windowHeight: 800,
        insetLeft: 0,
        insetRight: 0,
        groups: [
          {
            left: 0,
            right: 0,
            gap: 1,
            panels: [
              {
                size,
                min: 0,
                max: 0,
                minUnit: 'px',
                maxUnit: 'px',
                preserve: 'pixel',
                collapsible: false,
              },
              {
                size: 999 - size,
                min: 200,
                max: 100,
                minUnit: 'px',
                maxUnit: '%',
                preserve: 'relative',
                collapsible: false,
              },
            ],
          },
        ],
      };
      const measured = { x: size + 1, y: 100, width: 999 - size, height: 600, radius: 0 };
      expect(await f.asyncLayout(f.layoutRequest('page', measured, layout))).toMatchObject({
        ok: true,
      });
      expect(f.view.bounds).toEqual({ x: measured.x, y: 100, width: measured.width, height: 600 });
      expect(f.view.visible).toBe(true);
      expect(f.present({ ...measured, x: measured.x + 10 }, layout)).toMatchObject({ ok: false });
      expect(f.view.bounds.x).toBe(measured.x);
    }
    expect(f.view.visibility).not.toContain(false);
    expect(f.contents.loads).toBe(loads);
    expect(f.contents.frameCallbacks).toHaveLength(reads);
    expect(f.contents.closes).toBe(0);
  } finally {
    f.close();
  }
});

for (const inset of ['content-frame', 'outer-shell'] as const)
  test(`a Windows ${inset} inset remains inside the same panel through native resize without another first-frame read`, async () => {
    const f = fixture();
    const panel = (size: number, preserve: 'relative' | 'pixel' = 'relative') => ({
      size,
      min: 0,
      minUnit: 'px' as const,
      max: 100,
      maxUnit: '%' as const,
      preserve,
      collapsible: false,
    });
    const layout: NativeBrowserLayout = {
      windowWidth: 1600,
      windowHeight: 1200,
      insetLeft: 0,
      insetRight: 0,
      groups: [
        {
          left: inset === 'outer-shell' ? 6 : 0,
          right: inset === 'outer-shell' ? 6 : 0,
          gap: 1,
          panels: [panel(200, 'pixel'), panel(inset === 'outer-shell' ? 1387 : 1399)],
        },
        {
          left: inset === 'content-frame' ? 6 : 0,
          right: inset === 'content-frame' ? 6 : 0,
          gap: 1,
          panels: [panel(600), panel(786)],
        },
      ],
    };
    try {
      await f.show({ x: 808, y: 132, width: 786, height: 1061, radius: 8 }, layout);
      expect(f.view.visible).toBe(true);
      const frames = f.contents.frameCallbacks.length,
        loads = f.contents.loads;
      f.contentSize.splice(0, 2, 1700, 1300);
      f.window.emit('resize');
      expect(f.view.bounds.x + f.view.bounds.width).toBe(1694);
      expect(f.view.bounds.y + f.view.bounds.height).toBe(1293);
      expect(f.view.visible).toBe(true);
      expect(f.contents.frameCallbacks).toHaveLength(frames);
      expect(f.contents.loads).toBe(loads);
    } finally {
      f.close();
    }
  });

test('rejected stale and mixed panel measurements cannot replace the current native projection or invalidate a valid page-coordinate proof', async () => {
  const f = fixture();
  const panel = (size: number) => ({
    size,
    min: 0,
    minUnit: 'px' as const,
    max: 100,
    maxUnit: '%' as const,
    preserve: 'relative' as const,
    collapsible: false,
  });
  const layout: NativeBrowserLayout = {
    windowWidth: 1600,
    windowHeight: 1200,
    insetLeft: 0,
    insetRight: 0,
    groups: [{ left: 0, right: 0, gap: 1, panels: [panel(799), panel(800)] }],
  };
  const measured = { x: 800, y: 100, width: 800, height: 600, radius: 8 };
  try {
    await f.show(measured, layout);
    await f.page.send('Page.captureScreenshot', {});
    const proof = f.page.captureMeta() as { metadata: { captureId: string } };
    const current = { ...f.view.bounds };
    for (const changed of [
      { ...layout, windowWidth: 1000 },
      { ...layout, windowHeight: 700 },
      { ...layout, groups: [{ ...layout.groups[0]!, gap: 20 }] },
      { ...layout, groups: [{ ...layout.groups[0]!, right: 200 }] },
      { ...layout, groups: [{ ...layout.groups[0]!, panels: [panel(700), panel(500)] as const }] },
    ]) {
      expect(f.present(measured, changed)).toMatchObject({ ok: false });
      expect(f.view.bounds).toEqual(current);
      expect(f.view.visible).toBe(true);
      expect(await f.page.validateCapture!(proof.metadata.captureId)).toBe(true);
      f.window.emit('resize');
      expect(f.view.bounds).toEqual(current);
    }
    const writes = f.view.boundsWrites.length;
    f.present(measured, layout);
    f.window.emit('resize');
    expect(f.view.boundsWrites).toHaveLength(writes);
    expect(await f.page.validateCapture!(proof.metadata.captureId)).toBe(true);
  } finally {
    f.close();
  }
});

for (const replacement of ['navigation', 'crash', 'preload'] as const)
  test(`Root ${replacement} restores the exact inventory before any fresh presentation and refuses the old Root's late positive or cleanup`, async () => {
    const f = fixture();
    f.state.phase = 'human';
    try {
      f.contents.document.value = 'original A';
      await f.show(bounds);
      const old = f.layoutRequest('page', bounds),
        oldRoot = f.owner.mainFrame,
        originalFrame = f.contents.mainFrame,
        reads = f.contents.frameCallbacks.length;
      f.owner.mainFrame = { url: 'http://localhost/' };
      if (replacement === 'navigation')
        f.owner.emit('did-start-navigation', {}, 'http://localhost/', false, true);
      if (replacement === 'crash') f.owner.emit('render-process-gone');
      if (replacement === 'preload') f.owner.emit('preload-error');
      expect(f.view.visible).toBe(false);
      const restored = f.invoke({ action: 'restore', scope: { ...f.scope } }) as {
        ok: boolean;
        value: NativeBrowserRestoreResult;
      };
      expect(restored.ok).toBe(true);
      expect(restored.value.pages).toHaveLength(1);
      expect(restored.value.activeId).toBe('page');
      expect(restored.value.page!.pageToken).not.toBe(old.pageToken);
      expect(f.view.visible).toBe(false);
      const fresh = { ...f.layoutRequest('page', bounds), presentationRevision: 1 };
      expect(f.sync(fresh)).toMatchObject({ ok: true });
      expect(f.view.visible).toBe(true);
      for (const stale of [
        { ...old, presentationRevision: 999 },
        { ...old, bounds: null, presentationRevision: 1000 },
      ]) {
        expect(f.sync(stale, oldRoot)).toMatchObject({ ok: false });
        expect(f.sync(stale)).toMatchObject({ ok: false });
        expect(f.view.visible).toBe(true);
      }
      expect(f.contents.mainFrame).toBe(originalFrame);
      expect(f.contents.document.value).toBe('original A');
      expect(f.contents.frameCallbacks).toHaveLength(reads);
      expect(f.contents.loads).toBe(1);
      expect(f.contents.closes).toBe(0);
    } finally {
      f.close();
    }
  });

test('session return reuses the original document and an old selection cannot present over the current one', async () => {
  const f = fixture();
  f.state.phase = 'human';
  try {
    await f.show(bounds);
    const old = f.layoutRequest('page', bounds),
      frame = f.contents.mainFrame;
    f.scope.sessionId = 'other';
    f.scope.viewSelection++;
    f.window.emit('resize');
    expect(f.view.visible).toBe(false);
    expect(f.sync({ ...old, presentationRevision: 999 })).toMatchObject({ ok: false });
    expect(f.view.visible).toBe(false);
    f.scope.sessionId = 'session';
    f.scope.viewSelection++;
    const restored = f.invoke({ action: 'restore', scope: { ...f.scope } }) as {
      value: NativeBrowserRestoreResult;
    };
    expect(restored.value.pages?.map((page) => page.id)).toEqual(['page']);
    await f.show(bounds);
    expect(f.view.visible).toBe(true);
    expect(f.contents.mainFrame).toBe(frame);
    expect(f.contents.loads).toBe(1);
    expect(f.contents.frameCallbacks).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('manual draft reload restores only the possessed inventory and never grants a session or Agent page', async () => {
  const draft = 'a'.repeat(32),
    f = fixture({ draft, automation: false });
  try {
    await f.show(bounds);
    const frame = f.contents.mainFrame,
      token = f.pageState().pageToken;
    f.owner.mainFrame = { url: 'http://localhost/' };
    f.owner.emit('did-start-navigation', {}, 'http://localhost/', false, true);
    expect(f.view.visible).toBe(false);
    expect(f.invoke({ action: 'restoreDraft', draft: 'b'.repeat(32) })).toMatchObject({
      ok: true,
      value: { pages: [] },
    });
    expect(f.invoke({ action: 'restoreDraft', draft })).toMatchObject({
      ok: true,
      value: { activeId: 'page', pages: [{ id: 'page' }] },
    });
    expect(f.sync({ ...f.layoutRequest('page', bounds), pageToken: token })).toMatchObject({
      ok: false,
    });
    await f.show(bounds);
    expect(f.view.visible).toBe(true);
    expect(f.contents.mainFrame).toBe(frame);
    expect(f.contents.loads).toBe(1);
    expect(f.contents.frameCallbacks).toHaveLength(1);
    expect(f.ports.size).toBe(0);
    expect(f.armed).toEqual([]);
  } finally {
    f.close();
  }
});

test('a new manual navigation cannot allocate an ownerless page while the current Caller selection is unavailable', () => {
  const f = fixture({ initialPage: false });
  try {
    f.selectScope(false);
    expect(
      f.invoke({ action: 'navigate', id: 'orphan', input: 'https://example.org/' }),
    ).toMatchObject({
      ok: false,
      code: 'browser_page_scope_denied',
    });
    expect(views).toHaveLength(0);
    expect(f.ports.size).toBe(0);
    expect(f.invoke({ action: 'state', id: 'orphan' })).toEqual({ ok: true, value: null });
  } finally {
    f.close();
  }
});

test('an explicit withdrawal after Root replacement retires its reveal intent across the next Root replacement', async () => {
  const f = fixture();
  try {
    await f.show(bounds);
    f.owner.emit('render-process-gone');
    expect(f.invoke({ action: 'restore', scope: f.scope })).toMatchObject({
      ok: true,
      value: { reveal: true },
    });
    expect(f.present(null)).toMatchObject({ ok: true });
    f.owner.emit('render-process-gone');
    const restored = f.invoke({ action: 'restore', scope: f.scope }) as {
      ok: boolean;
      value: { reveal?: true };
    };
    expect(restored.ok).toBe(true);
    expect(restored.value.reveal).toBeUndefined();
    expect(f.contents.closes).toBe(0);
    expect(f.view.visible).toBe(false);
  } finally {
    f.close();
  }
});

test('site icons belong to one manually opened document and its original caller and selection', async () => {
  let icons = new VisitedSiteIcons();
  const f = fixture({ initialPage: false, automation: false, visitedSiteIcons: () => icons });
  const pixels = Buffer.alloc(1024, 200).toString('base64');
  const calls: ReturnType<typeof deferred<string>>[] = [];
  const navigate = (url: string) => {
    expect(f.invoke({ action: 'navigate', id: 'page', input: url })).toMatchObject({ ok: true });
  };
  try {
    const first = 'https://one.example/start';
    navigate(first);
    const contents = f.contents;
    const execute = contents.executeJavaScriptInIsolatedWorld.bind(contents);
    contents.executeJavaScriptInIsolatedWorld = async (world, scripts) => {
      if (world !== 1004 || scripts[0]?.code.includes('/favicon.ico'))
        return execute(world, scripts);
      expect(scripts).toEqual([{ code: readVisitedIcon }]);
      const call = deferred<string>();
      calls.push(call);
      return call.promise;
    };
    const loaded = (url: string) => {
      f.completeDocument(f.view, url);
      contents.emit('did-finish-load');
      contents.emit('page-favicon-updated');
    };
    loaded(first);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve(pixels);
    await turn();
    expect(icons.get(f.scope, first)).toBe(pixels);
    loaded('https://one.example/later');
    expect(calls).toHaveLength(1);
    for (const change of ['document', 'selection', 'caller'] as const) {
      const url = `https://${change}.example/page`;
      const original = icons;
      navigate(url);
      loaded(url);
      const callCount = calls.length;
      if (change === 'document') loaded(`${url}/other`);
      if (change === 'selection') f.scope.viewSelection++;
      if (change === 'caller') icons = new VisitedSiteIcons();
      calls.at(-1)!.resolve(pixels);
      await turn();
      contents.emit('page-favicon-updated');
      expect(calls).toHaveLength(callCount);
      expect(original.get(f.scope, url)).toBeUndefined();
      expect(icons.get(f.scope, url)).toBeUndefined();
    }
    expect(calls).toHaveLength(4);
  } finally {
    f.close();
  }
});

test('a tab only displays the latest fixed icon for the same native document', async () => {
  const f = fixture();
  const pending: ReturnType<typeof deferred<string>>[] = [];
  const first = Buffer.alloc(1024, 10).toString('base64');
  const last = Buffer.alloc(1024, 20).toString('base64');
  try {
    const execute = f.contents.executeJavaScriptInIsolatedWorld.bind(f.contents);
    f.contents.executeJavaScriptInIsolatedWorld = (world, scripts) => {
      if (!scripts[0]?.code.includes('OffscreenCanvas')) return execute(world, scripts);
      expect(world).toBe(1004);
      expect(scripts[0]!.code).not.toContain('attacker.test');
      const read = deferred<string>();
      pending.push(read);
      return read.promise;
    };
    const icon = () => f.contents.emit('page-favicon-updated', {}, ['https://attacker.test/icon']);
    icon();
    f.contents.emit('did-finish-load');
    expect(pending).toHaveLength(1);
    icon();
    expect(pending).toHaveLength(2);
    pending[1]!.resolve(last);
    await turn();
    pending[0]!.resolve(first);
    await turn();
    expect(f.pageState().siteIconPixels).toBe(last);
    f.selectScope(false);
    expect(f.pageState().siteIconPixels).toBeUndefined();
    f.selectScope(true);
    expect(f.pageState().siteIconPixels).toBe(last);
    icon();
    f.completeDocument(f.view, 'http://localhost/another');
    pending.at(-1)!.resolve(first);
    await turn();
    expect(f.pageState().siteIconPixels).toBeUndefined();
    const before = pending.length;
    f.contents.emit('did-finish-load');
    f.contents.emit('did-finish-load');
    expect(pending).toHaveLength(before + 1);
    pending.at(-1)!.resolve(`data:image/png;base64,${last}`);
    await turn();
    expect(f.pageState().siteIconPixels).toBeUndefined();
    icon();
    pending.at(-1)!.resolve(last);
    await turn();
    expect(f.pageState().siteIconPixels).toBe(last);
    f.contents.emit('page-favicon-updated', {}, []);
    expect(f.pageState().siteIconPixels).toBeUndefined();
    expect(f.contents.captureCalls).toBe(0);
  } finally {
    f.close();
  }
});

function previewImage(jpeg = '/9j/2Q==', size = { width: 1200, height: 600 }) {
  return {
    isEmpty: () => false,
    getSize: () => size,
    resize: (target: Electron.Size) => {
      expect(target).toEqual(
        size.width === 1200 ? { width: 768, height: 384 } : { width: 230, height: 432 },
      );
      return { toJPEG: () => Buffer.from(jpeg, 'base64') };
    },
  } as unknown as Electron.NativeImage;
}

test('a bounded preview shares one read per live page without promoting it or minting screenshot proof', async () => {
  const f = fixture();
  const reads: ReturnType<typeof deferred<Electron.NativeImage>>[] = [];
  const task = (sequence: number) => {
    Object.assign(f.state, { task: { runId: `run-${sequence}`, sequence } });
    f.page.changed();
    return { id: 'page', scope: { ...f.scope }, pageToken: f.pageState().pageToken, sequence };
  };
  try {
    f.contents.nativeSurface = true;
    f.contents.captureVisible = () => {
      const read = deferred<Electron.NativeImage>();
      reads.push(read);
      return read.promise;
    };
    const first = task(1);
    const stale = f.preview(first);
    f.page.changed();
    f.contents.emit('did-finish-load');
    expect(f.contents.captureArguments).toEqual([[undefined, { stayHidden: true }]]);
    const current = task(2);
    const pending = f.preview(current);
    expect(reads).toHaveLength(1);
    reads[0]!.resolve(previewImage());
    expect(await stale).toBeNull();
    await turn();
    expect(reads).toHaveLength(2);
    reads[1]!.resolve(previewImage());
    expect(await pending).toEqual({ jpeg: '/9j/2Q==' });
    expect(await f.preview(first)).toBeNull();
    expect(f.pageState().control?.task).toEqual({ runId: 'run-2', sequence: 2 });
    expect(JSON.stringify(f.pageState())).not.toContain('/9j/');
    expect(f.view.getVisible()).toBe(false);
    expect(f.page.captureMeta()).toEqual({ metadata: null, navigation: 0 });
    await expect(f.preview(current, { ...f.owner.mainFrame })).rejects.toThrow(
      'native_sender_denied',
    );
    await expect(f.preview(current, f.owner.mainFrame, f.contents)).rejects.toThrow(
      'native_sender_denied',
    );
    await expect(f.preview({ ...current, command: 'navigate' })).rejects.toThrow(
      'invalid_browser_request',
    );
    for (const patch of [
      { id: 'missing' },
      { pageToken: 'other' },
      { sequence: 4 },
      { scope: { ...f.scope, generation: 2 } },
      { scope: { ...f.scope, viewSelection: 2 } },
      { scope: { ...f.scope, sessionId: 'other' } },
    ])
      expect(await f.preview({ ...current, ...patch })).toBeNull();
    f.selectScope(false);
    expect(f.pageState().control?.task).toBeUndefined();
    expect(await f.preview(current)).toBeNull();
    f.selectScope(true);
    f.state.phase = 'human';
    f.page.changed();
    expect(await f.preview(current)).toEqual({ jpeg: '/9j/2Q==' });
    f.completeDocument(f.view, 'http://localhost/private');
    f.contents.emit('did-finish-load');
    expect(await f.preview(current)).toBeNull();
    expect(await f.preview({ ...current, pageToken: f.pageState().pageToken })).toBeNull();
    expect(reads).toHaveLength(2);
    f.state.phase = 'agent';
    const late = task(3);
    const releasing = f.preview(late);
    f.state.phase = 'human';
    f.page.changed();
    reads[2]!.resolve(previewImage());
    expect(await releasing).toBeNull();
    expect(await f.preview(late)).toBeNull();
    f.state.phase = 'agent';
    const failed = task(4);
    reads[3]!.reject(Error('no surface'));
    expect(await f.preview(failed)).toBeNull();
    expect(f.pageState().error).toBeUndefined();
    expect(f.contents.loads).toBe(1);
    const replacing = task(5);
    const oldSelection = f.preview(replacing);
    f.selectScope(false);
    reads[4]!.resolve(previewImage());
    expect(await oldSelection).toBeNull();
    f.selectScope(true);
    f.windowEvent('minimize');
    expect(await f.preview({ ...replacing, pageToken: f.pageState().pageToken })).toBeNull();
  } finally {
    f.close();
  }
});

test('a large preview retries at lower resolution with the full viewport and no second capture', async () => {
  const f = fixture();
  try {
    const encodings: number[][] = [];
    f.contents.nativeSurface = true;
    f.contents.captureVisible = async () =>
      ({
        isEmpty: () => false,
        getSize: () => ({ width: 1200, height: 800 }),
        resize: ({ width, height }: Electron.Size) => ({
          toJPEG(quality: number) {
            encodings.push([width, height, quality]);
            return encodings.length === 1
              ? Buffer.alloc(80 * 1024)
              : Buffer.from('/9j/2Q==', 'base64');
          },
        }),
      }) as unknown as Electron.NativeImage;
    Object.assign(f.state, { task: { runId: 'run', sequence: 1 } });
    f.page.changed();
    const request = { id: 'page', scope: f.scope, pageToken: f.pageState().pageToken, sequence: 1 };
    expect(await f.preview(request)).toEqual({ jpeg: '/9j/2Q==' });
    expect(encodings).toEqual([
      [648, 432, 76],
      [432, 288, 60],
    ]);
    expect(f.contents.captureCalls).toBe(1);
  } finally {
    f.close();
  }
});

test('only a released matching document can persist a read-only result for this session', async () => {
  const root = temporaryDirectory('kite-browser-results-');
  const storage = browserResults(root);
  const f = fixture({ browserResults: () => storage });
  const key = JSON.stringify(['native-tool', 'store', 'session', 'run', 'execution']);
  try {
    f.contents.nativeSurface = true;
    f.contents.captureVisible = async () => previewImage();
    Object.assign(f.state, { task: { runId: 'run', sequence: 1 } });
    f.page.changed();
    const source = { pageToken: f.pageState().pageToken, sequence: 1 };
    await f.preview({ id: 'page', scope: f.scope, ...source });
    await f.result(key, source);
    expect(await f.result(key)).toBeNull();
    Object.assign(f.state, { phase: 'human', browserId: undefined });
    f.page.changed();
    await f.result(key, { ...source, sequence: 2 });
    await f.result(key, { ...source, pageToken: 'old' });
    expect(await f.result(key)).toBeNull();
    await f.result(key, source);
    const result = { title: f.pageState().title, jpeg: '/9j/2Q==' };
    expect(await f.result(key)).toEqual(result);
    expect(browserResults(root).session('store', 'session').read(key)).toEqual(result);
    expect(await f.result(key.replace('execution', 'other'))).toBeNull();
    expect(browserResults(root).session('store', 'other').read(key)).toBeNull();
    f.selectScope(false);
    expect(await f.result(key)).toBeNull();
    expect(f.contents.captureCalls).toBe(1);
    storage.deleteSession('store', 'session');
    expect(storage.session('store', 'session').read(key)).toBeNull();
  } finally {
    f.close();
    storage.deleteSession('store', 'session');
    rmdirSync(root);
  }
});

test('a committed DOM supplies a preview before slow resources finish loading', async () => {
  const f = fixture({ ready: false });
  try {
    f.contents.nativeSurface = true;
    f.contents.loadingMain = true;
    f.contents.captureVisible = async () => previewImage();
    Object.assign(f.state, { task: { runId: 'run', sequence: 1 } });
    f.page.changed();
    f.contents.emit('did-navigate', {}, f.contents.actualUrl);
    const request = { id: 'page', scope: f.scope, pageToken: f.pageState().pageToken, sequence: 1 };
    expect(await f.preview(request)).toBeNull();
    expect(f.contents.captureCalls).toBe(0);
    f.contents.emit('dom-ready');
    expect(f.contents.captureCalls).toBe(1);
    expect(await f.preview(request)).toEqual({ jpeg: '/9j/2Q==' });
    expect(f.contents.loadingMain).toBe(true);
    f.contents.emit('did-start-navigation', {}, f.contents.actualUrl, false, true);
    expect(await f.preview({ ...request, pageToken: f.pageState().pageToken })).toBeNull();
    expect(f.contents.captureCalls).toBe(1);
  } finally {
    f.close();
  }
});

test('actions keep the entire tall viewport and normalized cursor when no card is polling', async () => {
  const f = fixture({ ready: false });
  try {
    f.contents.nativeSurface = true;
    f.contents.loadingMain = true;
    f.contents.captureVisible = async () => previewImage();
    Object.assign(f.state, { task: { runId: 'run', sequence: 1 } });
    const request = { id: 'page', scope: f.scope, pageToken: f.pageState().pageToken, sequence: 1 };
    f.page.changed();
    expect(f.contents.captureCalls).toBe(0);
    f.contents.loadingMain = false;
    f.contents.emit('did-finish-load');
    expect(f.contents.captureCalls).toBe(1);
    expect(await f.preview(request)).toEqual({ jpeg: '/9j/2Q==' });
    f.view.setBounds({ x: 300, y: 30, width: 320, height: 600 });
    f.contents.zoom = 1.25;
    f.contents.captureVisible = async () => previewImage('/9j/AQ==', { width: 640, height: 1200 });
    const point = (phase: 'press' | 'move' | 'type') => {
      f.page.decorate({
        agent: true,
        visible: false,
        navigation: 0,
        cursor: { x: 64, y: 312, phase, navigation: 0 },
      });
      f.page.changed();
    };
    point('press');
    point('move');
    // A selection withdrawal changes presentation epochs, not actual viewport size.
    expect(f.present(null)).toMatchObject({ ok: true });
    expect(f.contents.captureCalls).toBe(1);
    await Bun.sleep(265);
    expect(f.contents.captureCalls).toBe(2);
    expect(await f.preview(request)).toEqual({
      jpeg: '/9j/AQ==',
      cursor: { x: 0.25, y: 0.65, phase: 'press' },
    });
    point('type');
    await Bun.sleep(265);
    expect(await f.preview(request)).toMatchObject({ cursor: { x: 0.25, y: 0.65, phase: 'type' } });
    point('move');
    f.state.phase = 'human';
    f.page.changed();
    await Bun.sleep(255);
    expect(await f.preview(request)).toEqual({ jpeg: '/9j/AQ==' });
    expect(f.contents.captureCalls).toBe(3);
    expect(f.view.getVisible()).toBe(false);
    expect(
      f.contents.captureArguments.every(
        ([rect, opts]) => rect === undefined && (opts as { stayHidden: boolean }).stayHidden,
      ),
    ).toBe(true);
  } finally {
    f.close();
  }
});

test('visible pointer feedback never burns into the saved image or replays on tab reveal', async () => {
  const f = fixture();
  try {
    f.contents.nativeSurface = true;
    f.contents.captureVisible = async () => previewImage();
    const paints: boolean[] = [];
    f.contents.paintWorld = async (scripts) => {
      paints.push(scripts[0]!.code.includes('"cursor":{"x":'));
    };
    const position = { x: 480, y: 270, phase: 'move' as const, navigation: 0 };
    const action = (visible: boolean, cursor: typeof position) => {
      f.page.decorate({ visible, cursor, agent: true, navigation: 0 });
      f.page.changed();
    };
    Object.assign(f.state, { task: { runId: 'run', sequence: 1 } });
    const request = { id: 'page', scope: f.scope, pageToken: f.pageState().pageToken, sequence: 1 };
    action(false, position);
    await turn();
    action(true, position);
    await turn();
    expect(paints).toEqual([false, false]);
    const initial = await f.preview(request);
    expect(initial?.cursor?.y).toBe(0.5);
    const second = { ...position, y: 135 };
    action(true, second);
    await turn();
    expect(paints.at(-1)).toBe(true);
    await Bun.sleep(240);
    expect(await f.preview(request)).toEqual(initial);
    await Bun.sleep(600);
    expect(paints.at(-1)).toBe(true);
    await Bun.sleep(760);
    expect(paints.at(-1)).toBe(false);
    expect((await f.preview(request))?.cursor?.y).toBe(0.25);
    f.state.phase = 'human';
    f.page.changed();
    expect(await f.preview(request)).toEqual({ jpeg: '/9j/2Q==' });
  } finally {
    f.close();
  }
});

test('manual browser navigation during automation keeps the unresolved release and unknown input barriers', () => {
  const f = fixture();
  try {
    for (const phase of ['acquiring', 'agent', 'revoking', 'unknown', 'human']) {
      f.state.phase = phase;
      const blocked = phase === 'unknown' || phase === 'revoking';
      const before = f.contents.reloads;
      expect(f.invoke({ action: 'reload', id: 'page' })).toMatchObject(
        blocked ? { ok: false, code: 'browser_page_control_required' } : { ok: true },
      );
      expect(f.contents.reloads).toBe(before + (blocked ? 0 : 1));
      expect(f.armed).toHaveLength(0);
    }
  } finally {
    f.close();
  }
});
