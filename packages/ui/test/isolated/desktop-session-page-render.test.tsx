import { afterAll, expect, mock, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import {
  act,
  Children,
  type ComponentProps,
  isValidElement,
  useContext,
  useLayoutEffect,
} from 'react';
import type { SessionPageProps } from '../../src/desktop/SessionPage';

const dom = new JSDOM('<!doctype html><div id="root"></div>', {
  url: 'http://localhost',
  pretendToBeVisual: true,
});
Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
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
let captureContentLayout = false;
let contentLayoutProps: ComponentProps<typeof OriginalPanelGroup> | undefined;
mock.module('../../src/desktop/components/ui/resizable', () => ({
  ...resizableExports,
  ResizablePanelGroup(props: ComponentProps<typeof OriginalPanelGroup>) {
    if (captureContentLayout && props.id === 'content-layout') contentLayoutProps = props;
    return <OriginalPanelGroup {...props} />;
  },
}));
const { InitialConversationPresentationContext, SessionPage } = await import(
  '../../src/desktop/SessionPage'
);
afterAll(() => {
  dom.window.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('a new page presents its first message tree and composer together, including retained pages and later refreshes', async () => {
  for (const retained of [false, true]) {
    const host = document.getElementById('root')!;
    const root = createRoot(host);
    const show = (
      id: string,
      loading = false,
      grouping = false,
      tasks = false,
      preview = false,
      hold?: 'frame',
      waiting = false,
    ) =>
      act(async () =>
        root.render(
          <SessionPage
            workspaces={[]}
            selected={id}
            sessionLabel={id}
            readingKey={id}
            messages={
              loading && preview && waiting
                ? []
                : [
                    {
                      id: `message-${id}`,
                      role: 'assistant',
                      text: `Body ${id}`,
                      status: 'completed',
                      settled: true,
                    },
                  ]
            }
            loading={loading}
            initialPresentationPending={grouping}
            initialPresentationHold={hold}
            synchronizePresentation
            retainedPresentation={preview}
            waitForCachedHistory={waiting}
            conversationCache={
              retained
                ? { scope: 'store', revision: '1', readActive: !loading && !grouping }
                : undefined
            }
            scheduledTasks={tasks ? { tasks: [], workspaces: [], models: [] } : undefined}
            connected
            connectionLabel=""
            actions={{}}
            composer={{
              draft: `Draft ${id}`,
              scopeKey: id,
              onChange: () => {},
              active: false,
              stopping: false,
              disabled: false,
            }}
          />,
        ),
      );
    const pending = () => !!host.querySelector('[data-presentation-pending]');
    const frames: { history: string; footer: string }[] = [];
    const observer = new MutationObserver(() => {
      const history = host.querySelector<HTMLElement>('.history-panel');
      const footer = host.querySelector<HTMLElement>('.conversation-footer');
      if (history && footer)
        frames.push({ history: history.style.visibility, footer: footer.style.visibility });
    });
    try {
      observer.observe(host, { subtree: true, childList: true, attributes: true });
      await show('a');
      expect(pending()).toBe(false);
      const composer = host.querySelector('.composer');
      if (retained)
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      if (retained) {
        for (const target of ['b', 'a', 'b', 'a']) {
          await show(target, true, false, false, false, undefined, true);
          expect(pending()).toBe(false);
          expect(host.textContent).toContain('Body a');
          expect(host.querySelector('.composer') === composer).toBe(true);
          expect(composer?.closest('[inert]') != null).toBe(true);
        }
        await show('a');
        expect(composer?.closest('[inert]')).toBeNull();
      }
      await show('a', false, false, true);
      await show('b', true, false, false, true);
      expect(pending()).toBe(true);
      expect(host.querySelector('.history-panel')?.hasAttribute('inert')).toBe(true);
      expect(host.querySelector('.conversation-footer')?.hasAttribute('inert')).toBe(true);
      await show('b', false, true);
      expect(pending()).toBe(true);
      await show('b');
      expect(pending()).toBe(false);
      expect(host.querySelector('.conversation-footer')?.hasAttribute('inert')).toBe(false);
      expect(host.textContent).toContain('Body b');
      if (retained)
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      await show('b', false, false, true);
      await show('a', true, false, false, retained);
      expect(pending()).toBe(!retained);
      if (retained) {
        await show('a', true, false, false, true, undefined, true);
        await show('b', true, false, false, false, undefined, true);
        expect(pending()).toBe(false);
        expect(host.querySelector('.history-panel')?.textContent).toContain('Body a');
        expect(host.querySelector('.composer')?.closest('[inert]') != null).toBe(true);
      }
      await show('a', false, true, false, retained);
      expect(pending()).toBe(!retained);
      await show('a');
      expect(pending()).toBe(false);
      expect(host.textContent).toContain('Body a');
      const currentComposer = host.querySelector('.composer');
      expect(currentComposer !== null).toBe(true);
      await show('a', true);
      expect(pending()).toBe(false);
      expect(host.querySelector('.composer') === currentComposer).toBe(true);
      expect(composer !== null).toBe(true);

      await show('reply-ready', false, false, false, false, 'frame');
      expect(pending()).toBe(true);
      expect(host.textContent).toContain('Body reply-ready');
      await show('reply-ready');
      expect(pending()).toBe(false);
      await show('reply-ready', false, false, false, false, 'frame');
      expect(pending()).toBe(false);

      await show('reply-slow', false, false, false, false, 'frame');
      expect(pending()).toBe(true);
      await act(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      expect(pending()).toBe(false);

      await show('reply-warm', false, false, false, true, 'frame');
      expect(pending()).toBe(false);
      expect(frames.every((frame) => frame.history === frame.footer)).toBe(true);
    } finally {
      observer.disconnect();
      await act(async () => root.unmount());
    }
  }
});

test('a warm oversized live viewport keeps its draft visible until authoritative history is ready', async () => {
  const host = document.getElementById('root')!;
  const root = createRoot(host);
  const previousRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    const row = this.closest<HTMLElement>('[data-conversation-layout-row]');
    if (row) {
      const index = Number(row.dataset.conversationLayoutRow?.split('-').at(-1));
      return new DOMRect(40, index * 25, 500, 25);
    }
    if (this.matches('.history-panel,.conversation-viewport,.reading-column'))
      return new DOMRect(0, 0, 700, 180);
    return previousRect.call(this);
  };
  const show = (
    id: string,
    { loading = false, grouping = false, retained = false, fresh = false } = {},
  ) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          selected={id}
          sessionLabel={id}
          readingKey={id}
          messages={
            loading
              ? []
              : Array.from({ length: id === 'a' ? 105 : 1 }, (_, index) => ({
                  id: `${id}-${index}`,
                  role: 'assistant' as const,
                  text: `${fresh ? 'Confirmed' : 'Seen'} ${id} ${index}`,
                  settled: false,
                }))
          }
          renderMessageContent={(message) => (
            <>
              <p>{message.text}</p>
              {id === 'a' && (
                <span hidden>
                  {Array.from({ length: 110 }, (_, index) => (
                    <i key={index} />
                  ))}
                </span>
              )}
            </>
          )}
          loading={loading}
          initialPresentationPending={grouping}
          synchronizePresentation
          retainedPresentation={retained}
          conversationCache={{
            scope: 'store',
            revision: '1',
            warmViewport: true,
            readActive: !loading && !grouping,
          }}
          connected
          connectionLabel=""
          actions={{}}
          composer={{
            draft: `Draft ${id}`,
            scopeKey: id,
            onChange: () => {},
            active: false,
            stopping: false,
            disabled: loading,
          }}
        />,
      ),
    );
  try {
    await show('a');
    const renderedOpening = () => host.querySelector('[data-message-id="a-0"]');
    const deadline = Date.now() + 2000;
    while (!renderedOpening() && Date.now() < deadline) await act(async () => Bun.sleep(25));
    expect(renderedOpening()).not.toBeNull();
    await act(async () => {
      await Bun.sleep(50);
    });
    await show('b');
    expect(host.textContent).not.toContain('Seen a 0');
    await show('a', { loading: true, retained: true });
    const preview = host.querySelector<HTMLElement>('.conversation-viewport-preview')!;
    expect(preview.textContent).toContain('Seen a 0');
    expect(preview.textContent).not.toContain('Seen a 20');
    expect(host.querySelector('.session-view')?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector('[data-presentation-pending]')).toBeNull();
    const composer = host.querySelector('.composer');
    expect(composer?.closest('footer')?.hasAttribute('inert')).toBe(false);
    expect(host.querySelector('.conversation-cache-entry[inert]')).not.toBeNull();
    await show('a', { grouping: true, fresh: true });
    expect(host.querySelector('.conversation-viewport-preview')).toBe(preview);
    await show('a', { fresh: true });
    expect(host.querySelector('.conversation-viewport-preview')).toBeNull();
    expect(host.querySelector('.composer')).toBe(composer);
    expect(host.textContent).toContain('Confirmed a 0');
    expect(host.textContent).not.toContain('Seen a 0');
  } finally {
    await act(async () => root.unmount());
    HTMLElement.prototype.getBoundingClientRect = previousRect;
  }
});

test('mounted history readers join the first reveal without hiding an already readable session', async () => {
  const host = document.getElementById('root')!;
  const root = createRoot(host);
  function Plan({ ready }: { ready: boolean }) {
    const hold = useContext(InitialConversationPresentationContext);
    useLayoutEffect(() => (ready ? undefined : hold?.()), [hold, ready]);
    return ready ? <p>原计划正文</p> : null;
  }
  const show = (id: string, firstReady: boolean, secondReady: boolean) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          selected={id}
          sessionLabel={id}
          readingKey={id}
          messages={[
            {
              id: `${id}-plan-1`,
              role: 'tool',
              toolName: 'planning.review',
              text: '',
              settled: true,
            },
            { id: `${id}-body`, role: 'assistant', text: '已完成的原正文', settled: true },
            {
              id: `${id}-plan-2`,
              role: 'tool',
              toolName: 'planning.review',
              text: '',
              settled: true,
            },
          ]}
          renderToolActivity={([row]) => (
            <Plan ready={row?.id.endsWith('1') ? firstReady : secondReady} />
          )}
          loading={false}
          synchronizePresentation
          connected
          connectionLabel=""
          actions={{}}
        />,
      ),
    );
  const pending = () => !!host.querySelector('[data-presentation-pending]');
  try {
    await show('a', false, false);
    expect(host.querySelector('.history-panel')?.textContent).toContain('已完成的原正文');
    expect(pending()).toBe(true);
    await show('a', true, false);
    expect(pending()).toBe(true);
    await show('a', true, true);
    expect(pending()).toBe(false);
    expect(host.querySelector('.history-panel')?.textContent?.match(/原计划正文/g)).toHaveLength(2);
    await show('a', false, false);
    expect(pending()).toBe(false);
    await show('b', true, false);
    expect(pending()).toBe(true);
    await show('c', false, false);
    expect(pending()).toBe(true);
    await show('c', true, true);
    expect(pending()).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

test('enabling history presentation for an already visible Session does not hide its composer', async () => {
  const host = document.getElementById('root')!;
  const root = createRoot(host);
  const show = (id: string, synchronize: boolean, loading: boolean) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel={id}
          readingKey={id}
          conversationCache={{ scope: 'store', revision: '1', readActive: !loading }}
          messages={[{ id: `user-${id}`, role: 'user', text: '首发正文', settled: true }]}
          loading={loading}
          synchronizePresentation={synchronize}
          connected
          connectionLabel=""
          actions={{}}
          composer={{
            scopeKey: id,
            draft: '下一条草稿',
            onChange: () => {},
            active: false,
            stopping: false,
            disabled: false,
          }}
        />,
      ),
    );
  try {
    await show('a', false, false);
    const editor = host.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')!;
    editor.focus();
    await show('a', true, true);
    expect(host.querySelector('[data-presentation-pending]')).toBeNull();
    expect(host.querySelector('.conversation-footer')?.hasAttribute('inert')).toBe(false);
    expect(host.querySelector<HTMLElement>('.conversation-footer')?.style.visibility).toBe('');
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe('下一条草稿');
    await show('a', true, false);
    expect(host.querySelector('textarea.prompt-editor')).toBe(editor);
    await show('b', false, true);
    await show('b', true, true);
    expect(host.querySelector('[data-presentation-pending]')).not.toBeNull();
    expect(host.querySelector('.conversation-footer')?.hasAttribute('inert')).toBe(true);
    await show('b', true, false);
    expect(host.querySelector('[data-presentation-pending]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

test('tab scope reconciliation preserves the page shell without closing native browser pages', async () => {
  const host = document.getElementById('root')!;
  const root = createRoot(host);
  let directoryEvaluations = 0;
  const workspaces: SessionPageProps['workspaces'] = [
    { id: 'w', label: 'Workspace', state: 'loaded', sessionCount: 0, sessions: [] },
  ];
  const find = workspaces.find.bind(workspaces);
  // The retained page resolves the selected Workspace once per render. Sidebar
  // has no selected Session here, so its independent memo does not call find.
  Object.defineProperty(workspaces, 'find', {
    value: (...args: Parameters<typeof workspaces.find>) => {
      directoryEvaluations++;
      return find(...args);
    },
  });
  const browsers = new Set<string>();
  const closed: string[] = [];
  const renderBrowser: SessionPageProps['renderBrowser'] = ({ id }) => {
    browsers.add(id);
    return <div data-browser={id}>Browser</div>;
  };
  const closeBrowser = (id: string) => closed.push(id);
  const show = (readingKey: string) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={workspaces}
          sessionLabel="Session"
          readingKey={readingKey}
          messages={[]}
          connected
          connectionLabel=""
          loading={false}
          actions={{}}
          renderBrowser={renderBrowser}
          closeBrowser={closeBrowser}
        />,
      ),
    );
  let unmounted = false;
  const openBrowser = () =>
    act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click();
    });
  try {
    await show('a');
    expect(browsers.size).toBe(0);
    await openBrowser();
    await act(async () => {
      const escapeKey = new dom.window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      escapeKey.preventDefault();
      dom.window.dispatchEvent(escapeKey);
    });
    expect(host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    const header = host.querySelector('.session-header');
    const sidebar = host.querySelector('.sidebar');
    directoryEvaluations = 0;
    await show('b');
    expect(directoryEvaluations).toBe(1);
    expect(host.querySelector('.session-header')).toBe(header);
    expect(host.querySelector('.sidebar')).toBe(sidebar);
    expect(closed).toEqual([]);
    await openBrowser();
    expect(browsers.size).toBe(2);
    directoryEvaluations = 0;
    await show('c');
    expect(directoryEvaluations).toBe(1);
    expect(host.querySelector('.session-header')).toBe(header);
    expect(host.querySelector('.sidebar')).toBe(sidebar);
    expect(closed).toEqual([]);
    await openBrowser();
    expect(browsers.size).toBe(3);
    await act(async () => root.unmount());
    unmounted = true;
    expect(closed).toEqual([]);
  } finally {
    if (!unmounted) await act(async () => root.unmount());
  }
});

test('a consumed child navigation never reopens on selection handoff, while a fresh request waits for the actual scope', async () => {
  const root = createRoot(document.getElementById('root')!);
  let closes = 0;
  const show = (readingKey: string, requestId?: number, loading = false, details = false) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="Session"
          readingKey={readingKey}
          messages={[]}
          connected
          connectionLabel=""
          loading={loading}
          actions={{}}
          renderBrowser={() => <div>Browser</div>}
          renderChildSession={() => <div>Original child</div>}
          childTabRequest={
            requestId === undefined ? undefined : { requestId, sessionId: 'child', title: 'Child' }
          }
          detailPanel={
            details
              ? {
                  label: 'Tasks',
                  content: <div>Original task reader</div>,
                  onClose: () => {
                    closes++;
                  },
                }
              : undefined
          }
        />,
      ),
    );
  try {
    await show('a', 1, false, true);
    expect(closes).toBe(1);
    await show('pending', undefined, true, true);
    await show('b', undefined, false, true);
    await show('a', 1, false, true);
    expect(closes).toBe(1);
    expect(document.querySelector('[aria-label="Tasks"]')).not.toBeNull();
    await show('a', 2, true, true);
    expect(closes).toBe(1);
    await show('a', 2, false, true);
    expect(closes).toBe(2);
    await show('b', 1, false, true);
    expect(closes).toBe(2);
  } finally {
    await act(async () => root.unmount());
  }
});

test('an exact child opens during browser recovery and returning reuses its mounted transcript', async () => {
  const host = document.getElementById('root')!;
  const root = createRoot(host);
  let finishBrowser!: (page: { id: string; title: string }) => void;
  const browser = new Promise<{ id: string; title: string }>((resolve) => {
    finishBrowser = resolve;
  });
  const show = (sessionId: string, requestId: number, loading = false, childReady?: true) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="Session"
          readingKey="parent"
          messages={[]}
          connected
          connectionLabel=""
          loading={loading}
          actions={{}}
          renderBrowser={() => <div>Browser page</div>}
          restoreBrowser={() => browser}
          childTabRequest={{
            sessionId,
            executionId: `run-${sessionId}`,
            requestId,
            title: sessionId,
          }}
          childConversationCache={{
            parent: 'parent',
            scope: 'store',
            revision: '1',
            interactive: childReady,
            readActive: () => true,
          }}
          renderChildSession={({ sessionId }) => <div data-child-body={sessionId}>{sessionId}</div>}
        />,
      ),
    );
  try {
    await show('child-a', 1);
    const original = host.querySelector('[data-child-body="child-a"]');
    expect(original).not.toBeNull();
    await act(async () => Bun.sleep(30));
    await show('child-b', 2, true);
    expect(host.querySelector('[data-child-body="child-b"]')).toBeNull();
    await show('child-b', 2, true, true);
    expect(host.querySelector('[data-child-body="child-a"]')).toBeNull();
    expect(host.querySelector('[data-child-body="child-b"]')).not.toBeNull();
    for (const tab of host.querySelectorAll('[role="tab"]')) {
      const panel = document.getElementById(tab.getAttribute('aria-controls')!);
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
      expect(panel?.hasAttribute('hidden')).toBe(tab.getAttribute('aria-selected') !== 'true');
    }
    await act(async () => Bun.sleep(30));
    await show('child-a', 3, true, true);
    expect(host.querySelector('[data-child-body="child-a"]')).toBe(original);
    await act(async () => finishBrowser({ id: 'restored-web', title: 'Restored browser' }));
    expect(host.querySelector('[data-child-body="child-a"]')).toBe(original);
  } finally {
    await act(async () => root.unmount());
  }
});

test('tab presentation survives fresh reading identities while actual conversation scope changes retire it', async () => {
  const host = document.getElementById('root')!,
    root = createRoot(host);
  const closed: string[] = [],
    restored: string[] = [];
  const show = (
    readingKey: string,
    tabsScopeKey: string,
    generation: number,
    loading = false,
    requestId?: number,
  ) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="Session"
          readingKey={readingKey}
          tabsScopeKey={tabsScopeKey}
          messages={[]}
          connected
          connectionLabel=""
          loading={loading}
          actions={{}}
          renderBrowser={({ id, visible }) => <div data-browser={id} data-visible={visible} />}
          closeBrowser={(id) => closed.push(id)}
          restoreBrowser={async () => {
            restored.push(`${tabsScopeKey}/${generation}`);
            return { id: `page-${tabsScopeKey}`, title: `Page ${tabsScopeKey}` };
          }}
          browserRestoreKey={`${tabsScopeKey}/${generation}`}
          browserPending={loading}
          browserTabRequest={
            requestId === undefined ? undefined : { requestId, createIfMissing: false }
          }
        />,
      ),
    );
  const expanded = () =>
    host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded');
  try {
    await show('reading-a/1', 'store/a', 1, false, 1);
    expect(expanded()).toBe('true');
    const page = host.querySelector('[data-browser="page-store/a"]'),
      tabs = host.querySelector('.session-tabs');
    expect(page).not.toBeNull();
    await show('reading-unavailable', 'store/a', 2, true, 1);
    expect(expanded()).toBe('true');
    expect(host.querySelector('[data-browser="page-store/a"]')).toBe(page);
    expect(host.querySelector('.session-tabs')).toBe(tabs);
    await show('reading-a/2', 'store/a', 2, false, 1);
    expect(expanded()).toBe('true');
    expect(host.querySelector('[data-browser="page-store/a"]')).toBe(page);
    expect(host.querySelector('.session-tabs')).toBe(tabs);
    expect(restored).toEqual(['store/a/1', 'store/a/2']);
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click());
    expect(expanded()).toBe('false');
    await show('reading-a/3', 'store/a', 3, false, 1);
    expect(expanded()).toBe('false');
    await show('reading-b/3', 'store/b', 3);
    expect(expanded()).toBe('false');
    expect(host.querySelector('[data-browser="page-store/a"]')).toBeNull();
    await show('reading-other-store/3', 'other-store/b', 3);
    expect(host.querySelector('[data-browser="page-store/b"]')).toBeNull();
    expect(closed).toEqual([]);
  } finally {
    await act(() => root.unmount());
  }
});

test('only a fresh host reveal restores the exact visible page once, without overriding later user closure or another panel', async () => {
  const host = document.getElementById('root')!,
    root = createRoot(host);
  let release!: () => void,
    detailCloses = 0;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const show = (key: string, reveal: boolean, wait = false, details = false, scope = 'store/a') =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="Session"
          readingKey={scope}
          messages={[]}
          connected
          connectionLabel=""
          loading={false}
          actions={{}}
          renderBrowser={({ id, visible }) => <div data-browser={id} data-visible={visible} />}
          restoreBrowser={async () => {
            if (wait) await pending;
            return {
              id: 'page-one',
              title: 'Page one',
              pages: [
                { id: 'page-one', title: 'Page one' },
                { id: 'page-two', title: 'Page two' },
              ],
              activeId: 'page-two',
              ...(reveal ? { reveal: true as const } : {}),
            };
          }}
          browserRestoreKey={key}
          detailPanel={
            details
              ? {
                  label: 'Current task',
                  content: <div>Current task details</div>,
                  onClose: () => {
                    detailCloses++;
                  },
                }
              : undefined
          }
        />,
      ),
    );
  const expanded = () =>
    host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded');
  try {
    await show('initial', false);
    expect(expanded()).toBe('false');
    await show('fresh-replacement', true, true, true);
    expect(expanded()).toBe('false');
    await act(async () => {
      release();
      await Bun.sleep(0);
    });
    expect(expanded()).toBe('false');
    expect(detailCloses).toBe(0);
    await show('fresh-replacement', true);
    expect(expanded()).toBe('true');
    expect(host.querySelector('[data-browser="page-two"]')?.getAttribute('data-visible')).toBe(
      'true',
    );
    expect(host.querySelector('[data-browser="page-one"]')?.getAttribute('data-visible')).toBe(
      'false',
    );
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click());
    expect(expanded()).toBe('false');
    await show('same-pending-reveal-again', true);
    expect(expanded()).toBe('false');
    await show('other-conversation', false, false, false, 'store/b');
    expect(expanded()).toBe('false');
    await show('original-conversation-again', true);
    expect(expanded()).toBe('false');
    expect(detailCloses).toBe(0);
    // A later explicit reopen replaces the old user-close intent. Returning
    // from another scope must restore that latest visible original page.
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click());
    expect(expanded()).toBe('true');
    await show('other-after-reopen', false, false, false, 'store/b');
    expect(expanded()).toBe('false');
    await show('original-after-reopen', true);
    expect(expanded()).toBe('true');
    expect(host.querySelector('[data-browser="page-two"]')?.getAttribute('data-visible')).toBe(
      'true',
    );
    expect(detailCloses).toBe(0);
  } finally {
    release();
    await act(() => root.unmount());
  }
});

test('scope retirement settles before a frame, cancels old panel work and preserves pending original-page reveal', async () => {
  const host = document.getElementById('root')!,
    root = createRoot(host);
  const raf = globalThis.requestAnimationFrame,
    cancel = globalThis.cancelAnimationFrame,
    rect = dom.window.HTMLElement.prototype.getBoundingClientRect,
    offset = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, 'offsetWidth')!;
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.id === 'client-layout' || this.id === 'content-layout'
      ? new dom.window.DOMRect(0, 0, 1200, 600)
      : rect.call(this);
  };
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      return this.id === 'client-layout' || this.id === 'content-layout'
        ? 1200
        : offset.get!.call(this);
    },
  });
  const closed: string[] = [];
  let release!: (value: { id: string; title: string; reveal: true } | null) => void;
  const pending = new Promise<{ id: string; title: string; reveal: true } | null>((resolve) => {
    release = resolve;
  });
  const show = (scope: string, wait = false, details = false, empty = false) =>
    act(() =>
      root.render(
        <SessionPage
          workspaces={[]}
          readingKey={scope}
          sessionLabel="Session"
          messages={[]}
          connected
          connectionLabel=""
          loading={false}
          actions={{}}
          renderBrowser={({ id, visible }) => <div data-original={id} data-visible={visible} />}
          closeBrowser={(id) => closed.push(id)}
          restoreBrowser={() =>
            wait
              ? pending
              : Promise.resolve(empty ? null : { id: `page-${scope}`, title: scope, reveal: true })
          }
          browserRestoreKey={scope}
          detailPanel={
            details
              ? { label: 'Target details', content: 'Target details', onClose() {} }
              : undefined
          }
        />,
      ),
    );
  const flushFrame = () =>
    act(() => {
      const batch = [...frames];
      frames.clear();
      for (const [, callback] of batch) callback(0);
    });
  const expanded = () =>
    host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded');
  const animating = () => host.querySelector('#content-layout')?.getAttribute('data-animate-width');
  try {
    await show('a');
    expect(expanded()).toBe('true');
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click());
    // Leave while the previous owner's manual close is still queued.
    expect(frames.size).toBeGreaterThan(0);
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="收起侧栏"]')!.click());
    await show('b', true);
    expect(animating()).toBeNull();
    expect(host.querySelector('[data-original="page-a"]')).toBeNull();
    await flushFrame();
    expect(animating()).toBeNull();
    expect(host.querySelector('#client-layout')?.getAttribute('data-animate-width')).toBe('true');
    await act(() => release({ id: 'page-b', title: 'Original B', reveal: true }));
    expect(expanded()).toBe('true');
    expect(animating()).toBeNull();
    expect(host.querySelector('[data-original="page-b"]')?.getAttribute('data-visible')).toBe(
      'true',
    );
    await flushFrame();
    expect(expanded()).toBe('true');
    expect(animating()).toBeNull();
    await show('c', false, true);
    expect(Number(host.querySelector<HTMLElement>('#details')!.style.flexGrow)).toBeGreaterThan(0);
    await flushFrame();
    expect(host.textContent).toContain('Target details');
    expect(animating()).toBeNull();
    // B was not recorded as user-dismissed by the scope retirement.
    await show('b');
    expect(expanded()).toBe('true');
    expect(host.querySelector('[data-original="page-b"]')?.getAttribute('data-visible')).toBe(
      'true',
    );
    await show('empty', false, false, true);
    expect(expanded()).toBe('false');
    expect(Number(host.querySelector<HTMLElement>('#details')!.style.flexGrow)).toBe(0);
    expect(animating()).toBeNull();
    await flushFrame();
    expect(animating()).toBeNull();
    await show('b');
    expect(expanded()).toBe('true');
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click());
    await flushFrame();
    expect(animating()).toBeNull();
    expect(Number(host.querySelector<HTMLElement>('#details')!.style.flexGrow)).toBe(0);
    await show('c', false, true);
    expect(animating()).toBeNull();
    await show('b');
    expect(expanded()).toBe('false');
    expect(closed).toEqual([]);
  } finally {
    release(null);
    await act(() => root.unmount());
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancel;
    dom.window.HTMLElement.prototype.getBoundingClientRect = rect;
    Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', offset);
  }
});

function retainedSidebarFixture(restored = true) {
  const host = document.getElementById('root')!,
    root = createRoot(host),
    frames = new Map<number, FrameRequestCallback>(),
    raf = globalThis.requestAnimationFrame,
    cancel = globalThis.cancelAnimationFrame,
    rect = dom.window.HTMLElement.prototype.getBoundingClientRect,
    offset = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, 'offsetWidth')!;
  let serial = 0,
    groupWidth = 1200;
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++serial, callback);
    return serial;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return ['client-layout', 'content-layout'].includes(this.id)
      ? new dom.window.DOMRect(0, 0, groupWidth, 600)
      : rect.call(this);
  };
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      return ['client-layout', 'content-layout'].includes(this.id)
        ? groupWidth
        : offset.get!.call(this);
    },
  });
  const closed: string[] = [];
  const restoreBrowser: SessionPageProps['restoreBrowser'] = async () =>
    restored ? { id: 'retained-page', title: 'Original browser', reveal: true } : null;
  const renderBrowser: SessionPageProps['renderBrowser'] = ({ id, visible }) => (
    <div data-retained-page={id} data-visible={visible}>
      <input aria-label="Original field" defaultValue="Original form" />
    </div>
  );
  const show = (
    options: {
      request?: number;
      child?: number;
      details?: boolean;
      scope?: string;
      covered?: boolean;
      onOpen?: (id: string) => void;
    } = {},
  ) =>
    act(async () =>
      root.render(
        <SessionPage
          workspaces={[]}
          readingKey={options.scope ?? 'retained-animation'}
          covered={options.covered}
          sessionLabel="Original session"
          messages={[]}
          connected
          connectionLabel=""
          loading={false}
          actions={{}}
          renderBrowser={renderBrowser}
          closeBrowser={(id) => closed.push(id)}
          restoreBrowser={restoreBrowser}
          browserRestoreKey="original"
          browserTabRequest={
            options.request === undefined
              ? undefined
              : { requestId: options.request, createIfMissing: true, onOpen: options.onOpen }
          }
          childTabRequest={
            options.child === undefined
              ? undefined
              : { requestId: options.child, sessionId: 'child', title: 'Child details' }
          }
          renderChildSession={() => <div>Child reader</div>}
          detailPanel={
            options.details
              ? { label: 'Ordinary details', content: 'Original details reader', onClose() {} }
              : undefined
          }
        />,
      ),
    );
  return {
    host,
    closed,
    show,
    click: (label: string) =>
      act(() => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click()),
    pendingFrames: () => [...frames.values()],
    frame: (callbacks?: FrameRequestCallback[]) =>
      act(() => {
        const batch = callbacks ?? [...frames.values()];
        if (!callbacks) frames.clear();
        for (const callback of batch) callback(0);
      }),
    layout: (available: boolean) => {
      groupWidth = available ? 1200 : 0;
    },
    width: () => Number(host.querySelector<HTMLElement>('#details')!.style.flexGrow),
    animating: () => host.querySelector('#content-layout')!.getAttribute('data-animate-width'),
    async close() {
      await act(() => root.unmount());
      globalThis.requestAnimationFrame = raf;
      globalThis.cancelAnimationFrame = cancel;
      dom.window.HTMLElement.prototype.getBoundingClientRect = rect;
      Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', offset);
    },
  };
}

test('retained browser collapse hides the original page and sets the final width in one layout', async () => {
  const f = retainedSidebarFixture();
  try {
    await f.show();
    await f.frame();
    const page = f.host.querySelector('[data-retained-page="retained-page"]')!,
      field = page.querySelector<HTMLInputElement>('input')!,
      width = f.width();
    field.value = 'User original form';
    expect(width).toBeGreaterThan(0);
    expect(f.animating()).toBeNull();

    await f.click('浏览面板');
    // The close intent is immediate, while its pending layout keeps the
    // original page and ancestors visible until the panel commits its closed width.
    expect(f.host.querySelector('[aria-label="浏览面板"]')!.getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect({
      visible: page.getAttribute('data-visible'),
      width: f.width(),
      animating: f.animating(),
    }).toEqual({ visible: 'true', width, animating: null });
    expect(page.closest('[hidden], [aria-hidden="true"], [inert]')).toBeNull();
    expect(f.host.querySelector('[data-retained-page="retained-page"]')).toBe(page);
    expect(page.querySelector('input')).toBe(field);
    expect(field.value).toBe('User original form');

    await f.frame();
    expect({
      visible: page.getAttribute('data-visible'),
      width: f.width(),
      animating: f.animating(),
    }).toEqual({ visible: 'false', width: 0, animating: null });
    expect(page.closest('[hidden]')).not.toBeNull();

    await f.click('浏览面板');
    expect(f.animating()).toBeNull();
    await f.frame();
    expect(f.width()).toBe(width);
    expect(f.animating()).toBeNull();
    expect(page.getAttribute('data-visible')).toBe('true');
    expect(f.host.querySelector('[data-retained-page="retained-page"]')).toBe(page);
    expect(page.querySelector('input')).toBe(field);
    expect(field.value).toBe('User original form');
    expect(f.closed).toEqual([]);
  } finally {
    await f.close();
  }
});

for (const closing of ['pending', 'completed'] as const)
  test(`retained browser header reopens directly after ${closing} collapse`, async () => {
    const f = retainedSidebarFixture();
    try {
      await f.show();
      await f.frame();
      const page = f.host.querySelector('[data-retained-page="retained-page"]')!,
        field = page.querySelector<HTMLInputElement>('input')!,
        width = f.width();
      field.value = 'User original form';
      expect(width).toBeGreaterThan(0);
      expect(f.animating()).toBeNull();
      await f.click('浏览面板');
      const pendingFrames = f.pendingFrames();
      if (closing !== 'pending') {
        await f.frame();
        expect(f.width()).toBe(0);
        expect(f.animating()).toBeNull();
      }
      await f.click('浏览面板');
      if (closing === 'pending') expect(f.width()).toBe(width);
      expect(f.animating()).toBeNull();
      expect(f.host.querySelector('[data-retained-page="retained-page"]')).toBe(page);
      expect(field.value).toBe('User original form');
      await f.frame(pendingFrames); // A cancelled callback cannot close the reopened page.
      await f.frame();
      expect(f.width()).toBe(width);
      expect(f.animating()).toBeNull();
      expect(page.getAttribute('data-visible')).toBe('true');
      expect(f.closed).toEqual([]);
      await f.click('收起侧栏');
      await f.frame();
      expect(f.host.querySelector('#client-layout')!.getAttribute('data-animate-width')).toBe(
        'true',
      );
    } finally {
      await f.close();
    }
  });

for (const replacement of ['scope', 'covered', 'details', 'child'] as const)
  test(`pending browser collapse retires before ${replacement} replaces its presentation`, async () => {
    const f = retainedSidebarFixture();
    try {
      await f.show();
      await f.frame();
      const page = f.host.querySelector<HTMLElement>('[data-retained-page="retained-page"]')!;
      await f.click('浏览面板');
      expect(page.dataset.visible).toBe('true');
      const pendingFrames = f.pendingFrames();
      expect(pendingFrames.length).toBeGreaterThan(0);
      await f.show(
        replacement === 'scope'
          ? { scope: 'replacement' }
          : replacement === 'child'
            ? { child: 1 }
            : { [replacement]: true },
      );
      expect(page.isConnected && page.dataset.visible === 'true').toBe(false);
      await f.frame(pendingFrames);
      await f.frame();
      expect(page.isConnected && page.dataset.visible === 'true').toBe(false);
      if (replacement === 'scope') {
        const next = f.host.querySelector<HTMLElement>('[data-retained-page="retained-page"]')!;
        expect(next).not.toBe(page);
        expect(next.dataset.visible).toBe('true');
        expect(f.width()).toBeGreaterThan(0);
        expect(f.animating()).toBeNull();
      } else if (replacement === 'covered') {
        await f.show();
        await f.frame();
        expect(page.dataset.visible).toBe('false');
        expect(f.width()).toBe(0);
        expect(f.host.querySelector('[aria-label="浏览面板"]')!.getAttribute('aria-expanded')).toBe(
          'false',
        );
      } else {
        expect(f.width()).toBeGreaterThan(0);
        expect(f.host.textContent).toContain(
          replacement === 'details' ? 'Original details reader' : 'Child reader',
        );
      }
      expect(f.closed).toEqual([]);
    } finally {
      await f.close();
    }
  });

for (const unavailable of ['before-close', 'before-frame'] as const)
  test(`browser collapse cannot retain a visible page when layout disappears ${unavailable}`, async () => {
    const f = retainedSidebarFixture();
    try {
      await f.show();
      await f.frame();
      const page = f.host.querySelector<HTMLElement>('[data-retained-page="retained-page"]')!;
      if (unavailable === 'before-close') f.layout(false);
      await f.click('浏览面板');
      expect(page.dataset.visible).toBe(unavailable === 'before-close' ? 'false' : 'true');
      f.layout(false);
      await f.frame();
      expect(page.dataset.visible).toBe('false');
      expect(page.closest('[hidden]')).not.toBeNull();
      expect(f.animating()).toBeNull();
      f.layout(true);
      await f.show();
      await f.frame();
      expect(page.dataset.visible).toBe('false');
      expect(f.closed).toEqual([]);
    } finally {
      await f.close();
    }
  });

for (const target of ['missing', 'collapsed'] as const)
  test(`pending browser collapse retires when its panel target is ${target}`, async () => {
    captureContentLayout = true;
    const f = retainedSidebarFixture();
    let restoreTarget: (() => void) | undefined;
    try {
      await f.show();
      await f.frame();
      const page = f.host.querySelector<HTMLElement>('[data-retained-page="retained-page"]')!;
      await f.click('浏览面板');
      expect(page.dataset.visible).toBe('true');
      const pendingFrames = f.pendingFrames();
      const details = Children.toArray(contentLayoutProps?.children).find(
        (child) =>
          isValidElement<ComponentProps<typeof actualResizable.ResizablePanel>>(child) &&
          child.props.id === 'details',
      );
      if (!isValidElement<ComponentProps<typeof actualResizable.ResizablePanel>>(details))
        throw Error('details_panel_missing');
      const panelRef = details.props.panelRef;
      if (!panelRef || typeof panelRef !== 'object' || !panelRef.current)
        throw Error('details_handle_missing');
      const handle = panelRef.current;
      if (target === 'missing') {
        panelRef.current = null;
        restoreTarget = () => {
          panelRef.current = handle;
        };
      } else await act(() => handle.collapse());
      await f.frame(pendingFrames);
      await f.frame();
      expect(page.dataset.visible).toBe('false');
      expect(page.closest('[hidden]')).not.toBeNull();
      expect(f.animating()).toBeNull();
      expect(f.closed).toEqual([]);
    } finally {
      restoreTarget?.();
      await f.close();
      captureContentLayout = false;
      contentLayoutProps = undefined;
    }
  });

test('retained browser requests, new browser and ordinary details open without a transition', async () => {
  const f = retainedSidebarFixture();
  try {
    await f.show();
    await f.frame();
    const original = f.host.querySelector('[data-retained-page="retained-page"]'),
      width = f.width();
    await f.click('浏览面板');
    await f.frame();
    await f.show({ request: 1 });
    expect(f.animating()).toBeNull();
    await f.frame();
    expect(f.width()).toBe(width);
    expect(f.animating()).toBeNull();
    expect(f.host.querySelector('[data-retained-page="retained-page"]')).toBe(original);
    await f.click('浏览面板');
    await f.frame();
    await f.show({ child: 1 });
    expect(f.animating()).toBeNull();
    await f.frame();
    expect(f.width()).toBeGreaterThan(0);
    expect(f.animating()).toBeNull();
    expect(f.host.textContent).toContain('Child reader');
    await f.click('浏览面板');
    await f.frame();
    await f.click('浏览面板');
    await f.frame();
    expect(f.animating()).toBeNull();
    await f.click('浏览面板');
    await f.frame();
    expect(f.width()).toBe(0);
    expect(f.host.textContent).not.toContain('Child reader');
    await f.show({ details: true });
    expect(f.animating()).toBeNull();
    await f.frame();
    expect(f.width()).toBeGreaterThan(0);
    expect(f.animating()).toBeNull();
    expect(f.host.textContent).toContain('Original details reader');
    expect(f.closed).toEqual([]);
  } finally {
    await f.close();
  }
  const fresh = retainedSidebarFixture(false);
  try {
    await fresh.show();
    await fresh.frame();
    await fresh.click('浏览面板');
    expect(fresh.animating()).toBeNull();
    await fresh.frame();
    expect(fresh.width()).toBeGreaterThan(0);
    expect(fresh.animating()).toBeNull();
    expect(fresh.host.querySelectorAll('[data-retained-page]')).toHaveLength(1);
  } finally {
    await fresh.close();
  }
});

/** Real Group/Panel rendering with controlled notifications, not a pointer-drag simulation. */
function collapseNotificationFixture(
  environmentInformation?: SessionPageProps['environmentInformation'],
) {
  const host = document.getElementById('root')!;
  const root = createRoot(host);
  let groupWidth = 0;
  let groupReads = 0;
  const closed: string[] = [];
  const originalRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
  const originalOffset = Object.getOwnPropertyDescriptor(
    dom.window.HTMLElement.prototype,
    'offsetWidth',
  )!;
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.id === 'content-layout') {
      groupReads++;
      return new dom.window.DOMRect(0, 0, groupWidth, 600);
    }
    return originalRect.call(this);
  };
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      return this.id === 'content-layout' ? groupWidth : originalOffset.get!.call(this);
    },
  });
  captureContentLayout = true;
  contentLayoutProps = undefined;
  const flush = (action: () => void = () => {}) =>
    act(async () => {
      action();
      await Bun.sleep(30);
    });
  const layout = (collapsed: boolean) => ({
    content: collapsed ? 100 : 50,
    details: collapsed ? 0 : 50,
  });
  return {
    host,
    closed,
    async open() {
      await flush(() =>
        root.render(
          <SessionPage
            workspaces={[]}
            readingKey="controlled-collapse"
            sessionLabel="Controlled collapse"
            messages={[]}
            connected
            connectionLabel=""
            loading={false}
            actions={{}}
            environmentInformation={environmentInformation}
            renderBrowser={({ id, visible }) => (
              <div data-collapse-browser={id} data-visible={visible} />
            )}
            closeBrowser={(id) => closed.push(id)}
          />,
        ),
      );
      await flush(() => host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click());
    },
    setWidth(width: number) {
      groupWidth = width;
    },
    reads() {
      return groupReads;
    },
    resetReads() {
      groupReads = 0;
    },
    notify(collapsed: boolean, count = 1) {
      return flush(() => {
        const callback = contentLayoutProps?.onLayoutChange;
        expect(typeof callback).toBe('function');
        for (let index = 0; index < count; index++) callback!(layout(collapsed));
      });
    },
    complete(collapsed: boolean, isUserInteraction: boolean) {
      return flush(() =>
        contentLayoutProps?.onLayoutChanged?.(layout(collapsed), { isUserInteraction }),
      );
    },
    browser() {
      return host.querySelector<HTMLElement>('[data-collapse-browser]')!;
    },
    expanded() {
      return host.querySelector('[aria-label="浏览面板"]')!.getAttribute('aria-expanded');
    },
    flush,
    async close() {
      await flush(() => root.unmount());
      captureContentLayout = false;
      contentLayoutProps = undefined;
      dom.window.HTMLElement.prototype.getBoundingClientRect = originalRect;
      Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', originalOffset);
    },
  };
}

test('live collapsed Group notification withdraws browser presentation before a user resize completes', async () => {
  const f = collapseNotificationFixture();
  try {
    await f.open();
    f.setWidth(1000);
    await f.notify(false);
    const browser = f.browser();
    const id = browser.dataset.collapseBrowser;
    expect(browser.dataset.visible).toBe('true');
    await f.notify(true); // no final pointer-release/onLayoutChanged notification yet
    expect(f.expanded()).toBe('true'); // visibility and user intent are separate
    expect(f.browser()).toBe(browser);
    expect(browser.dataset.visible).toBe('false');
    expect(f.closed).toEqual([]);
    await f.complete(true, true);
    expect(f.expanded()).toBe('false');
    f.setWidth(1400);
    await f.notify(false);
    expect(f.expanded()).toBe('false');
    expect(browser.dataset.visible).toBe('false');
    await f.flush(() =>
      f.host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click(),
    );
    await f.notify(false);
    expect(f.browser()).toBe(browser);
    expect(f.browser().dataset.collapseBrowser).toBe(id);
    expect(f.browser().dataset.visible).toBe('true');
    expect(f.closed).toEqual([]);
  } finally {
    await f.close();
  }
});

test('automatic collapse preserves open intent and repeated positive Group notices do not reread geometry', async () => {
  const f = collapseNotificationFixture();
  try {
    await f.open();
    const browser = f.browser();
    expect(browser.dataset.visible).toBe('true');
    await f.notify(true); // zero-width hidden Group cannot replace the initial unknown state
    expect(browser.dataset.visible).toBe('true');
    f.setWidth(1000);
    await f.notify(false);
    expect(browser.dataset.visible).toBe('true');
    f.resetReads();
    await f.notify(false, 25);
    expect(f.reads()).toBe(0);
    await f.notify(true);
    await f.complete(true, false); // window constraints, not an explicit user dismissal
    expect(f.expanded()).toBe('true');
    expect(browser.dataset.visible).toBe('false');
    await f.notify(false);
    expect(f.expanded()).toBe('true');
    expect(f.browser()).toBe(browser);
    expect(browser.dataset.visible).toBe('true');
    f.setWidth(0);
    await f.notify(true);
    expect(browser.dataset.visible).toBe('true'); // invalid hidden Group retains last valid result
    expect(f.closed).toEqual([]);
  } finally {
    await f.close();
  }
});

test('the summary reconciles docking with each committed right-sidebar split', async () => {
  const f = collapseNotificationFixture(<aside className="environment-information">Summary</aside>);
  const mode = () =>
    f.host.querySelector<HTMLElement>('.client-main-panel')?.dataset.environmentMode;
  try {
    await f.open();
    f.setWidth(1460);
    await f.notify(true);
    expect(mode()).toBe('docked');
    await f.notify(false);
    expect(mode()).toBe('overlay');
    await f.notify(true);
    expect(mode()).toBe('docked');
    f.setWidth(2280);
    await f.notify(false);
    expect(mode()).toBe('docked');
  } finally {
    await f.close();
  }
});

test('web link reveals one actual browser tab and navigation callback does not replay', async () => {
  const f = retainedSidebarFixture(false);
  const opened: string[] = [];
  const onOpen = (id: string) => opened.push(id);
  try {
    await f.show({ request: 1, onOpen });
    expect(opened).toHaveLength(1);
    expect(f.host.querySelector(`[data-retained-page="${opened[0]}"]`)).not.toBeNull();
    await f.show({ request: 1, onOpen });
    expect(opened).toHaveLength(1);
    await f.show({ request: 2, onOpen });
    expect(opened).toEqual([opened[0]!, opened[0]!]);
  } finally {
    await f.close();
  }
});
