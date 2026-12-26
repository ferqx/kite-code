import { afterAll, expect, mock, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, Children, type ComponentProps, isValidElement } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import type { SessionPageProps } from '../../src/desktop/SessionPage';

const dom = new JSDOM('<!doctype html><div id="root"></div>', {
  url: 'http://localhost',
  pretendToBeVisual: true,
});
Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
class ResizeObserverStub {
  static byTarget = new Map<Element, Set<ResizeObserverStub>>();
  readonly callback: (entries: Partial<ResizeObserverEntry>[]) => void;
  constructor(callback: ResizeObserverStub['callback']) {
    this.callback = callback;
  }
  observe(target: Element) {
    const observers = ResizeObserverStub.byTarget.get(target) ?? new Set();
    observers.add(this);
    ResizeObserverStub.byTarget.set(target, observers);
  }
  unobserve(target: Element) {
    const observers = ResizeObserverStub.byTarget.get(target);
    observers?.delete(this);
    if (!observers?.size) ResizeObserverStub.byTarget.delete(target);
  }
  disconnect() {
    for (const target of ResizeObserverStub.byTarget.keys()) this.unobserve(target);
  }
  static resize(target: Element) {
    for (const observer of [...(ResizeObserverStub.byTarget.get(target) ?? [])])
      observer.callback([{ target, contentRect: target.getBoundingClientRect() }]);
  }
}
const matchMedia = (query: string) =>
  Object.assign(new dom.window.EventTarget(), { matches: false, media: query });
Object.assign(dom.window, { ResizeObserver: ResizeObserverStub, matchMedia });
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLFormElement: dom.window.HTMLFormElement,
  HTMLIFrameElement: dom.window.HTMLIFrameElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  NodeFilter: dom.window.NodeFilter,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  DOMRect: dom.window.DOMRect,
  MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  ResizeObserver: ResizeObserverStub,
  matchMedia,
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries(globals)) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createRoot } = await import('react-dom/client');
const actualResizable = await import('../../src/desktop/components/ui/resizable');
const OriginalPanelGroup = actualResizable.ResizablePanelGroup;
const resizableExports = { ...actualResizable };
let contentLayout: ComponentProps<typeof OriginalPanelGroup> | undefined;
mock.module('../../src/desktop/components/ui/resizable', () => ({
  ...resizableExports,
  ResizablePanelGroup(props: ComponentProps<typeof OriginalPanelGroup>) {
    if (props.id === 'content-layout') contentLayout = props;
    return <OriginalPanelGroup {...props} />;
  },
}));
const { SessionPage } = await import('../../src/desktop/SessionPage');
afterAll(() => {
  dom.window.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

// Use the actual SessionPage, tab model and Panel implementation. Only browser
// geometry and frame timing are controlled; this does not certify rendered pixels.
function fixture(nativeChanges = true) {
  const host = document.getElementById('root')!,
    root = createRoot(host),
    frames = new Map<number, FrameRequestCallback>(),
    raf = globalThis.requestAnimationFrame,
    cancel = globalThis.cancelAnimationFrame,
    rect = dom.window.HTMLElement.prototype.getBoundingClientRect,
    offset = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, 'offsetWidth')!,
    left = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, 'offsetLeft')!;
  let serial = 0;
  let groupWidth = 3000;
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++serial, callback);
    return serial;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return ['client-layout', 'content-layout'].includes(this.id)
      ? new dom.window.DOMRect(0, 0, this.id === 'content-layout' ? groupWidth : 3000, 800)
      : rect.call(this);
  };
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      if (this.id === 'content-layout') return groupWidth;
      if (this.id === 'client-layout') return 3000;
      if (['content', 'details'].includes(this.id)) return groupWidth / 2;
      if (['navigation', 'workspace'].includes(this.id)) return 1500;
      return offset.get!.call(this);
    },
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetLeft', {
    configurable: true,
    get() {
      return this.parentElement?.hasAttribute('data-group')
        ? Array.from(this.parentElement.children).indexOf(this) * 1500
        : left.get!.call(this);
    },
  });
  const messages: SessionPageProps['messages'] = [
    { id: 'body', role: 'assistant', text: 'Unchanged conversation', settled: true },
  ];
  const show = (
    options: {
      scope?: string;
      revision?: number;
      covered?: boolean;
      pending?: boolean;
      trajectory?: boolean;
      child?: boolean;
    } = {},
  ) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          readingKey={options.scope ?? 'session-a'}
          tabsScopeKey={options.scope ?? 'session-a'}
          sessionLabel="Review session"
          messages={messages}
          connected
          connectionLabel=""
          loading={options.pending ?? false}
          fileChangesPreview={options.pending}
          trajectoryPreview={options.pending && options.trajectory}
          childTabRequest={
            options.child
              ? { requestId: 1, title: 'Archived child', sessionId: 'child', executionId: 'job' }
              : undefined
          }
          renderChildSession={
            options.child ? () => <div data-child-slot>Archived child transcript</div> : undefined
          }
          renderTrajectory={
            options.trajectory
              ? ({ visible }) => <div data-trajectory-reader={visible}>Trajectory reader</div>
              : undefined
          }
          actions={{}}
          covered={options.covered}
          fileChangesContent={
            nativeChanges ? (
              <div data-changes-revision={options.revision ?? 0}>Changes reader</div>
            ) : undefined
          }
          renderBrowser={({ id, visible }) => (
            <section data-browser-id={id} data-visible={visible} />
          )}
          composer={{
            draft: 'Unsent original draft',
            scopeKey: options.scope ?? 'session-a',
            onChange() {},
            active: false,
            stopping: false,
            disabled: false,
          }}
        />,
      ),
    );
  const click = (label: string) =>
    act(() => {
      const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(button).not.toBeNull();
      button!.click();
    });
  const frame = () =>
    act(() => {
      const batch = [...frames.values()];
      frames.clear();
      for (const callback of batch) callback(0);
    });
  const panel = () => {
    const node = Children.toArray(contentLayout?.children).find(
      (child) => isValidElement(child) && (child.props as { id?: string }).id === 'details',
    );
    if (!isValidElement<{ panelRef: { current: PanelImperativeHandle | null } }>(node))
      throw Error('Missing actual details panel');
    if (!node.props.panelRef.current) throw Error('Missing actual panel handle');
    return node.props.panelRef.current;
  };
  return {
    host,
    show,
    click,
    frame,
    groupWidth: (width: number, duringDrag = false) =>
      act(() => {
        groupWidth = width;
        // A resize may reach the panel library before our observer has committed.
        if (duringDrag)
          contentLayout?.onLayoutChanged?.(
            { content: 100, details: 0 },
            { isUserInteraction: true },
          );
        ResizeObserverStub.resize(host.querySelector('#content-layout')!);
      }),
    width: () => {
      const style = host.querySelector<HTMLElement>('#details')!.style;
      // The dock can reserve a fixed pixel width during its opening transition.
      return style.flexBasis.endsWith('px')
        ? (parseFloat(style.flexBasis) / groupWidth) * 100
        : Number(style.flexGrow);
    },
    resize: (size: string) => act(() => panel().resize(size)),
    dragClosed: () =>
      act(() => {
        panel().collapse();
        contentLayout?.onLayoutChanged?.({ content: 100, details: 0 }, { isUserInteraction: true });
      }),
    userResized: () =>
      act(() =>
        contentLayout?.onLayoutChanged?.({ content: 52, details: 48 }, { isUserInteraction: true }),
      ),
    constraints: () =>
      JSON.parse(host.querySelector('#details')!.getAttribute('data-native-browser-layout')!),
    pending: () => frames.size,
    async open() {
      await click('变更');
    },
    async close() {
      await act(() => root.unmount());
      globalThis.requestAnimationFrame = raf;
      globalThis.cancelAnimationFrame = cancel;
      dom.window.HTMLElement.prototype.getBoundingClientRect = rect;
      Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', offset);
      Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetLeft', left);
      contentLayout = undefined;
    },
  };
}

test('changes open at up to 960px by default and retain the manually selected width and conversation', async () => {
  const f = fixture();
  try {
    await f.show();
    const conversation = f.host.querySelector('.conversation-viewport'),
      composer = f.host.querySelector('textarea.prompt-editor');
    await f.open();
    await f.frame();
    expect(f.width()).toBeCloseTo(32, 5);
    expect(f.constraints()).toMatchObject({ minSize: '320px', maxSize: '85%' });
    await f.resize('90%');
    expect(f.width()).toBeCloseTo(85, 5);
    await f.resize('48%');
    await f.userResized();
    expect(f.width()).toBeCloseTo(48, 5);
    await f.show({ revision: 1 });
    await f.frame();
    expect(f.width()).toBeCloseTo(48, 5);
    await f.click('浏览面板');
    await f.click('浏览面板');
    await f.frame();
    expect(f.width()).toBeCloseTo(48, 5);
    await f.click('变更');
    await f.frame();
    expect(f.width()).toBe(0);
    await f.click('变更');
    await f.frame();
    expect(f.width()).toBeCloseTo(48, 5);
    expect(f.host.querySelector('.conversation-viewport') === conversation).toBe(true);
    expect(f.host.querySelector('textarea.prompt-editor') === composer).toBe(true);
    expect((composer as HTMLTextAreaElement).value).toBe('Unsent original draft');
    expect(f.host.textContent?.match(/Unchanged conversation/g)).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('automatic changes opening uses the available width and reapplies the cap after a window resize while closed', async () => {
  const f = fixture();
  try {
    await f.show();
    await f.groupWidth(1400);
    await f.open();
    await f.frame();
    expect(f.width()).toBeCloseTo(62, 5);
    await f.click('变更');
    await f.frame();
    await f.groupWidth(2400);
    await f.open();
    await f.frame();
    expect(f.width()).toBeCloseTo(40, 5);
  } finally {
    await f.close();
  }
});

test('returning to an open changes and trajectory dock restores both previews before the readers are ready', async () => {
  const f = fixture();
  try {
    await f.show({ trajectory: true });
    await f.open();
    await f.click('执行轨迹');
    await f.frame();
    await f.show({ scope: 'session-b', trajectory: true });
    await f.frame();
    expect(f.host.querySelector('#session-changes-panel')).toBeNull();
    await f.show({ pending: true, trajectory: true });
    expect(f.host.querySelector('#session-changes-panel')).not.toBeNull();
    expect(f.host.querySelector('#session-trajectory-panel')?.hasAttribute('hidden')).toBe(false);
    expect(
      f.host.querySelector('[data-trajectory-reader]')?.getAttribute('data-trajectory-reader'),
    ).toBe('false');
    await f.show({ trajectory: true });
    expect(
      f.host.querySelector('[data-trajectory-reader]')?.getAttribute('data-trajectory-reader'),
    ).toBe('true');
  } finally {
    await f.close();
  }
});

for (const interruption of ['close', 'scope', 'covered', 'tab'] as const)
  test(`pending first changes resize is cancelled on ${interruption}, with a fresh capped opening still available`, async () => {
    const f = fixture();
    try {
      await f.show();
      await f.open();
      expect(f.pending()).toBeGreaterThan(0);
      if (interruption === 'close') await f.click('变更');
      else if (interruption === 'scope') await f.show({ scope: 'session-b' });
      else if (interruption === 'covered') await f.show({ covered: true });
      else await f.click('浏览面板');
      await f.frame();
      expect(f.width()).not.toBeCloseTo(32, 5);
      if (interruption === 'scope') await f.open();
      else if (interruption === 'tab') await f.click('浏览面板');
      else if (interruption === 'covered') await f.show();
      else await f.click('变更');
      await f.frame();
      await f.frame();
      expect(f.width()).toBeCloseTo(32, 5);
    } finally {
      await f.close();
    }
  });

test('browser-only details share the preview minimum and retain their own maximum and user width', async () => {
  const f = fixture(false);
  try {
    await f.show();
    await f.click('浏览面板');
    await f.frame();
    expect(f.constraints()).toMatchObject({ minSize: '320px', maxSize: '640px' });
    expect(f.width()).not.toBeCloseTo(62, 5);
    await f.resize('500px');
    const width = f.width();
    await f.show({ revision: 1 });
    await f.click('浏览面板');
    await f.frame();
    await f.click('浏览面板');
    await f.frame();
    expect(f.width()).toBeCloseTo(width, 5);
  } finally {
    await f.close();
  }
});

test('dragging the dock closed dismisses the most recently opened pane and restores its remaining width', async () => {
  const f = fixture();
  try {
    await f.show();
    await f.click('浏览面板');
    await f.frame();
    await f.click('变更');
    await f.frame();
    await f.resize('48%');
    await f.userResized();
    expect([...f.host.querySelectorAll('.right-sidebar')].map((pane) => pane.id)).toEqual([
      'session-tabs',
      'session-changes-panel',
    ]);
    await f.dragClosed();
    await f.frame();
    expect(f.width()).toBeCloseTo(48, 5);
    expect(f.host.querySelector('.right-sidebar')?.id).toBe('session-tabs');
  } finally {
    await f.close();
  }
});

test('an exact child keeps its slot through a delayed collapsed-layout notification', async () => {
  const f = fixture();
  try {
    await f.show();
    await f.groupWidth(1000);
    await f.show({ child: true });
    await f.frame();
    const width = f.width();
    expect(width).toBeGreaterThan(0);
    const slot = f.host.querySelector('[data-child-slot]');
    expect(slot).not.toBeNull();
    // A late notification describes the closed split from before the child
    // opened, while the actual panel already has its allocated width.
    await act(() => contentLayout?.onLayoutChange?.({ content: 100, details: 0 }));
    expect(f.width()).toBe(width);
    expect(f.host.querySelector('#session-tabs')?.hasAttribute('hidden')).toBe(false);
    expect(f.host.querySelector('[data-child-slot]')).toBe(slot);
  } finally {
    await f.close();
  }
});

test('opening changes alongside a browser caps an inherited automatic width', async () => {
  const f = fixture();
  try {
    await f.show();
    await f.click('浏览面板');
    await f.frame();
    // A browser workspace request can have already prepared a wide dock.
    await f.resize('62%');
    expect(f.width()).toBeCloseTo(62, 5);
    await f.open();
    await f.frame();
    expect(f.width()).toBeCloseTo(32, 5);
  } finally {
    await f.close();
  }
});

test('an explicit user resize before the initial changes frame wins over automatic preparation', async () => {
  const f = fixture();
  try {
    await f.show();
    await f.open();
    expect(f.pending()).toBeGreaterThan(0);
    await f.resize('48%');
    await f.userResized();
    await f.frame();
    await f.frame();
    expect(f.width()).toBeCloseTo(48, 5);
    await f.show({ revision: 1 });
    await f.click('变更');
    await f.frame();
    await f.click('变更');
    await f.frame();
    expect(f.width()).toBeCloseTo(48, 5);
  } finally {
    await f.close();
  }
});

test('a selected tab waits for enough room, survives resizing during a drag, and honors explicit dismissal', async () => {
  const f = fixture(false);
  try {
    await f.show();
    await f.click('浏览面板');
    await f.frame();
    const toggle = f.host.querySelector<HTMLButtonElement>('button[aria-label="浏览面板"]')!;
    const browserId = f.host.querySelector<HTMLElement>('[data-browser-id]')!.dataset.browserId;
    const handle = f.host.querySelector<HTMLElement>('#details-resize')!;
    await act(() => handle.focus());
    expect(document.activeElement).toBe(handle);
    await f.groupWidth(679, true);
    await f.frame();
    expect(f.width()).toBe(0);
    expect(f.constraints()).toMatchObject({ minSize: '0px', maxSize: '0px' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    await f.click('浏览面板');
    await f.groupWidth(680);
    await f.frame();
    await f.frame();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(f.width() * 6.8).toBeCloseTo(320, 1);
    expect(f.host.querySelector<HTMLElement>('[data-browser-id]')!.dataset.browserId).toBe(
      browserId,
    );
    expect(document.activeElement).toBe(toggle);
    await f.groupWidth(599);
    await f.frame();
    await act(() => {
      window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await f.groupWidth(1200);
    await f.frame();
    expect(f.width()).toBe(0);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  } finally {
    await f.close();
  }
});

test('the user-selected dock hides until both its width and the conversation minimum fit', async () => {
  const f = fixture(false);
  try {
    await f.show();
    await f.groupWidth(1000);
    await f.click('浏览面板');
    await f.frame();
    await f.resize('48%');
    await f.userResized();
    for (const [available, expected] of [
      [630, 0],
      [720, 0],
      [839, 0],
      [840, 480],
      [865, 480],
      [1000, 480],
    ] as const) {
      await f.groupWidth(available);
      await f.frame();
      await f.frame();
      expect((f.width() * available) / 100).toBeCloseTo(expected, 1);
    }
  } finally {
    await f.close();
  }
});
