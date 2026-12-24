import { afterAll, afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useCallback, useEffect, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ChildAgentIcon,
  ChildAgentIconSlotsContext,
  childAgentAppearance,
} from '../../src/desktop/ApprovalHeader';
import type {
  SessionChildTabRequest,
  SessionChildTarget,
  SessionTabsModel,
} from '../../src/desktop/SessionTabs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost',
});
Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
const viewport = Object.assign(new dom.window.EventTarget(), {
  matches: false,
  media: '(max-width: 600px)',
});
const matchMedia = (query: string) =>
  (query === viewport.media
    ? viewport
    : Object.assign(new dom.window.EventTarget(), {
        matches: false,
        media: query,
      })) as MediaQueryList;
const observedResizeTargets = new Set<Element>();
class TestResizeObserver {
  observe(target: Element) {
    observedResizeTargets.add(target);
  }
  unobserve() {}
  disconnect() {}
}
Object.assign(dom.window, {
  matchMedia,
  ResizeObserver: TestResizeObserver,
  requestAnimationFrame: (callback: FrameRequestCallback) =>
    dom.window.setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => dom.window.clearTimeout(handle),
});
Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  value: () => {},
});
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLFormElement: dom.window.HTMLFormElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Node: dom.window.Node,
  NodeFilter: dom.window.NodeFilter,
  Element: dom.window.Element,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  MutationObserver: dom.window.MutationObserver,
  DOMRect: dom.window.DOMRect,
  getComputedStyle: dom.window.getComputedStyle,
  matchMedia,
  ResizeObserver: TestResizeObserver,
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries(globals)) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { SessionPage } = await import('../../src/desktop/SessionPage');

const { createRoot } = await import('react-dom/client');
const { createPortal } = await import('react-dom');
const { SessionBrowserToolbar, SessionTabs, useSessionTabs } = await import(
  '../../src/desktop/SessionTabs'
);
let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  viewport.matches = false;
  observedResizeTargets.clear();
});
afterAll(() => {
  dom.window.close();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('split panels only observe child resize when a consumer requests notifications', async () => {
  const { ResizablePanel, ResizablePanelGroup } = await import(
    '../../src/desktop/components/ui/resizable'
  );
  root = createRoot(document.body);
  await act(() =>
    root!.render(
      <ResizablePanelGroup id="resize-observer-test">
        <ResizablePanel id="no-resize-consumer" />
        <ResizablePanel id="explicit-resize-consumer" onResize={() => {}} />
      </ResizablePanelGroup>,
    ),
  );
  expect(observedResizeTargets.has(document.getElementById('resize-observer-test')!)).toBe(true);
  expect(observedResizeTargets.has(document.getElementById('no-resize-consumer')!)).toBe(false);
  expect(observedResizeTargets.has(document.getElementById('explicit-resize-consumer')!)).toBe(
    true,
  );
});

let mounted = 0,
  closed = 0;
const released: string[] = [];
const childChanges: (SessionChildTarget | undefined)[] = [];
let childMounted = 0,
  childClosed = 0;
function Child({ sessionId, executionId }: SessionChildTarget) {
  useEffect(() => {
    childMounted++;
    return () => {
      childClosed++;
    };
  }, []);
  return <p>{`Child ${sessionId} / ${executionId}`}</p>;
}
function Changes() {
  useEffect(() => {
    mounted++;
    return () => {
      closed++;
    };
  }, []);
  return <section aria-label="变更内容">Saved changes</section>;
}
let workspaceMounts = 0,
  workspaceUnmounts = 0;
function Workspace({ visible }: { visible: boolean }) {
  useEffect(() => {
    workspaceMounts++;
    return () => {
      workspaceUnmounts++;
    };
  }, []);
  return <section data-workspace-visible={visible}>Managed browser snapshot</section>;
}
async function render(
  scope = 's',
  hostDetails = false,
  covered = false,
  childTabRequest?: SessionChildTabRequest,
  workspaceTab?: { requestId: number; onClose: () => void },
  closeBrowser: (id: string) => void | Promise<void> = (id) => {
    released.push(id);
  },
) {
  root ??= createRoot(document.body);
  await act(() =>
    root!.render(
      <SessionPage
        workspaces={[]}
        selected={scope}
        readingKey={scope}
        sessionLabel="Conversation"
        messages={[]}
        connected
        connectionLabel=""
        loading={false}
        actions={{}}
        covered={covered}
        workspaceTab={
          workspaceTab
            ? {
                ...workspaceTab,
                label: 'Agent 浏览器',
                render: (visible) => <Workspace visible={visible} />,
              }
            : undefined
        }
        detailPanel={
          hostDetails
            ? { label: 'Host details', content: <p>Host details body</p>, onClose() {} }
            : undefined
        }
        closeBrowser={closeBrowser}
        childTabRequest={childTabRequest}
        renderChildSession={(target) => <Child {...target} />}
        onChildSessionChange={(target) => childChanges.push(target)}
        fileChangesContent={<Changes />}
        renderBrowser={({ id, visible }) => <section data-browser-id={id} data-visible={visible} />}
      />,
    ),
  );
}
async function click(label: string) {
  const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button).not.toBeNull();
  await act(() => button!.click());
}
function browserIds() {
  return [...document.querySelectorAll<HTMLElement>('[data-browser-id]')].map(
    (node) => node.dataset.browserId!,
  );
}

async function selectTab(title: string) {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (tab) => tab.title === title,
  );
  expect(tab).toBeDefined();
  await act(() => {
    tab!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    tab!.click();
  });
}

function closeFixture() {
  let model!: SessionTabsModel;
  const closed: {
    id: string;
    originalPresent: boolean;
    resolve(): void;
    reject(cause: unknown): void;
  }[] = [];
  function Harness({ scope = 'original' }: { scope?: string }) {
    model = useSessionTabs(scope, (id) => {
      const originalPresent = !!document.querySelector(`[data-retained-id="${id}"]`);
      return new Promise<void>((resolve, reject) =>
        closed.push({ id, originalPresent, resolve, reject }),
      );
    });
    return (
      <SessionTabs
        model={model}
        visible
        onClose={() => {}}
        renderBrowser={({ id }) => <p data-retained-id={id}>Page {id}</p>}
      />
    );
  }
  root = createRoot(document.body);
  return {
    closed,
    model: () => model,
    render: (scope = 'original') => act(() => root!.render(<Harness scope={scope} />)),
    mutate: (action: (value: SessionTabsModel) => void) => act(() => action(model)),
  };
}

test('a close captures its target in the click stack and immediately selects the array neighbor', async () => {
  const f = closeFixture();
  await f.render();
  await f.mutate((model) => model.addBrowser());
  await f.mutate((model) => model.addBrowser());
  const [a, b] = f.model().tabs;
  await f.mutate((model) => model.closeTab(b!.id));
  expect(f.closed.map(({ id, originalPresent }) => ({ id, originalPresent }))).toEqual([
    { id: b!.id, originalPresent: true },
  ]);
  expect(f.model().active).toBe(a!.id);
  expect(f.model().tabs.map((tab) => tab.id)).toEqual([a!.id]);
  await act(async () => {
    f.closed[0]!.reject(Error('unknown close'));
    await Promise.resolve();
  });
  expect(f.model().tabs.map((tab) => tab.id)).toEqual([a!.id, b!.id]);
  expect(f.model().active).toBe(b!.id);
  expect(f.closed).toHaveLength(1);
});

test('an unconfirmed last browser close restores its tab without inserting a notice', async () => {
  let rejectClose!: (error: Error) => void;
  const firstClose = new Promise<void>((_resolve, reject) => {
    rejectClose = reject;
  });
  const closed: string[] = [];
  await render('s', false, false, undefined, undefined, (id) => {
    closed.push(id);
    return closed.length === 1 ? firstClose : undefined;
  });
  await click('浏览面板');
  const original = browserIds()[0]!;
  const rail = document.querySelector('#session-tabs')!;
  await click('关闭标签页：新标签页');
  expect(rail.getAttribute('aria-hidden')).toBe('true');
  expect(document.querySelector('[role="alert"]')).toBeNull();

  await act(async () => {
    rejectClose(Error('close not confirmed'));
    await Promise.resolve();
  });
  expect(rail.getAttribute('aria-hidden')).toBe('false');
  expect(browserIds()).toEqual([original]);
  expect(document.querySelector('[role="alert"]')).toBeNull();

  await click('关闭标签页：新标签页');
  expect(closed).toEqual([original, original]);
  expect(rail.querySelector('[role="alert"]')).toBeNull();
  expect(rail.getAttribute('aria-hidden')).toBe('true');
});

for (const boundary of ['intent', 'scope', 'scope-return'] as const) {
  test(`a failed close preserves newer selection and only restores its current owner: ${boundary}`, async () => {
    const f = closeFixture();
    await f.render();
    await f.mutate((model) => model.addBrowser());
    const a = f.model().active;
    await f.mutate((model) => model.closeTab(a));
    if (boundary !== 'intent') await f.render('successor');
    if (boundary === 'scope-return') await f.render('original');
    await f.mutate((model) => model.addBrowser());
    const successor = f.model().active;
    await act(async () => {
      f.closed[0]!.reject(Error('late close result'));
      await Promise.resolve();
    });
    expect(f.model().active).toBe(successor);
    expect(f.model().tabs.some((tab) => tab.id === a)).toBe(boundary === 'intent');
    expect(f.model().closeReveal).toBe(0);
    expect(f.closed).toHaveLength(1);
  });
}

test('a failed close after selecting another existing tab restores only its page without stealing focus', async () => {
  const f = closeFixture();
  await f.render();
  await f.mutate((model) => model.addBrowser());
  await f.mutate((model) => model.addBrowser());
  const [a, b] = f.model().tabs;
  await f.mutate((model) => model.closeTab(b!.id));
  await f.mutate((model) => model.select(a!.id));
  await f.mutate((model) => model.title(a!.id, 'Updated page'));
  await act(async () => {
    f.closed[0]!.reject(Error('close failed'));
    await Promise.resolve();
  });
  expect(f.model().tabs.map((tab) => tab.id)).toEqual([a!.id, b!.id]);
  expect(f.model().tabs[0]!.title).toBe('Updated page');
  expect(f.model().active).toBe(a!.id);
  expect(f.model().closeReveal).toBe(0);
});

test('concurrent close failures merge exact pages without resurrecting a successful close', async () => {
  const f = closeFixture();
  await f.render();
  for (let index = 0; index < 3; index++) await f.mutate((model) => model.addBrowser());
  const [a, b, c] = f.model().tabs;
  await f.mutate((model) => model.closeTab(a!.id));
  await f.mutate((model) => model.closeTab(b!.id));
  await f.mutate((model) => model.addBrowser());
  const latest = f.model().active;
  await act(async () => {
    f.closed[1]!.resolve();
    f.closed[0]!.reject(Error('original close failed'));
    await Promise.resolve();
  });
  expect(f.model().tabs.map((tab) => tab.id)).toEqual([a!.id, c!.id, latest]);
  expect(f.model().active).toBe(latest);
  expect(f.model().closeReveal).toBe(0);
});

for (const outcome of ['success', 'failure'] as const) {
  test(`new tabs stay open when a pending close settles with ${outcome}`, async () => {
    const f = closeFixture();
    await f.render();
    for (let index = 0; index < 8; index++) await f.mutate((model) => model.addBrowser());
    const original = f.model().active;
    await f.mutate((model) => model.closeTab(original));
    await f.mutate((model) => model.addBrowser());
    expect(f.model().tabs).toHaveLength(8);
    await f.mutate((model) => {
      expect(model.openChild({ sessionId: 'child' }, 'Child')).toBe(true);
      expect(model.openWorkspace('Workspace')).toBe(true);
      expect(model.openChild({ sessionId: 'other-child' }, 'Other child')).toBe(true);
    });
    expect(f.model().tabs).toHaveLength(11);
    await act(async () => {
      if (outcome === 'success') f.closed[0]!.resolve();
      else f.closed[0]!.reject(Error('close failed'));
      await Promise.resolve();
    });
    expect(f.model().tabs).toHaveLength(outcome === 'failure' ? 12 : 11);
    expect(f.model().tabs.find((tab) => tab.id === f.model().active)?.title).toBe('Other child');
    expect(f.model().tabs.some((tab) => tab.id === original)).toBe(outcome === 'failure');
  });
}

test('browser and changes share the dock and close independently', async () => {
  mounted = closed = 0;
  released.length = 0;
  await render();
  const toolbar = document.querySelector('.session-header')!;
  const button = (label: string) => toolbar.querySelector('button[aria-label="' + label + '"]')!;
  const activeRail = () => document.querySelector('.right-sidebar')?.id;
  expect(button('执行轨迹')).toBeNull();
  expect(button('变更').getAttribute('aria-expanded')).toBe('false');
  const icon = () => button('浏览面板').querySelector('svg')!;
  expect(icon().querySelector('g')?.hasAttribute('transform')).toBe(false);
  expect(icon().querySelector('path')?.getAttribute('d')).toBe('M15 3v18');
  await click('浏览面板');
  expect(icon().querySelector('path')?.getAttribute('fill')).toBe('currentColor');
  const heading = document.querySelector('#session-tabs .session-tabs-heading')!;
  expect(heading.firstElementChild?.getAttribute('role')).toBe('tablist');
  expect(heading.querySelector('.session-dock-title')).toBeNull();
  const divider = heading.querySelector('.session-dock-action-divider')!;
  expect(divider.getAttribute('aria-hidden')).toBe('true');
  expect(divider.previousElementSibling?.getAttribute('aria-label')).toBe('新建标签页');
  expect(divider.nextElementSibling?.getAttribute('aria-label')).toBe('关闭浏览面板');
  await click('新建标签页');
  const ids = browserIds();
  expect(ids).toHaveLength(2);
  const browser = document.querySelector('[data-browser-id][data-visible="true"]');
  await click('变更');
  expect(activeRail()).toBe('session-tabs');
  expect(mounted - closed).toBe(1);
  expect(button('浏览面板').getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelector('#session-tabs')!.hasAttribute('inert')).toBe(false);
  expect(document.querySelector('[data-browser-id][data-visible="true"]')).toBe(browser);
  await click('浏览面板');
  expect(activeRail()).toBe('session-changes-panel');
  expect(mounted - closed).toBe(1);
  await click('浏览面板');
  expect(activeRail()).toBe('session-changes-panel');
  expect(document.querySelector('[data-browser-id][data-visible="true"]')).toBe(browser);
  await click('关闭浏览面板');
  expect(activeRail()).toBe('session-changes-panel');
  expect(document.activeElement).toBe(button('浏览面板'));
  await click('关闭变更');
  expect(activeRail()).toBeUndefined();
  expect(document.activeElement).toBe(button('变更'));
  expect(mounted - closed).toBe(0);
  expect(browserIds()).toEqual(ids);
  expect(released).toHaveLength(0);
});

test('opening the browser beside a tool waits for the same pending restore before creating a blank tab', async () => {
  let finishRestore!: (value: null) => void;
  const restore = new Promise<null>((resolve) => {
    finishRestore = resolve;
  });
  root = createRoot(document.body);
  await act(() =>
    root!.render(
      <SessionPage
        workspaces={[]}
        selected="pending-browser"
        readingKey="pending-browser"
        sessionLabel="Conversation"
        messages={[]}
        connected
        connectionLabel=""
        loading={false}
        actions={{}}
        restoreBrowser={() => restore}
        fileChangesContent={<Changes />}
      />,
    ),
  );
  await click('变更');
  await click('浏览面板');
  expect(document.querySelectorAll('#session-tabs [role="tab"]')).toHaveLength(0);
  await act(async () => finishRestore(null));
  expect(document.querySelectorAll('#session-tabs [role="tab"]')).toHaveLength(1);
  expect([...document.querySelectorAll('#details .right-sidebar')].map((pane) => pane.id)).toEqual([
    'session-changes-panel',
    'session-tabs',
  ]);
});

test('a link waits for the message tab close and reuses it if the host cannot confirm closing', async () => {
  const close = Promise.withResolvers<void>();
  const opened: string[] = [];
  root = createRoot(document.body);
  const show = (scope: string, requestId: number) =>
    act(() =>
      root!.render(
        <SessionPage
          workspaces={[]}
          selected={scope}
          readingKey={scope}
          sessionLabel="Conversation"
          messages={[]}
          connected
          connectionLabel=""
          loading={false}
          actions={{}}
          browserTabRequest={{
            requestId,
            createIfMissing: true,
            onOpen: (id) => opened.push(id),
          }}
          closeBrowser={() => close.promise}
          renderBrowser={({ id }) => <section data-browser-id={id} />}
        />,
      ),
    );
  await show('a', 1);
  const original = opened[0]!;
  expect(browserIds()).toEqual([original]);
  await click('新建标签页');
  const manual = browserIds().find((id) => id !== original)!;
  await show('a', 2);
  expect(opened).toEqual([original, original]);
  await act(() => {
    const active = document.querySelector('[role="tab"][aria-selected="true"]');
    active?.parentElement
      ?.querySelector<HTMLButtonElement>('button[aria-label^="关闭标签页"]')
      ?.click();
  });
  expect(browserIds()).toEqual([manual]);
  await show('a', 3);
  expect(opened).toEqual([original, original]);
  await act(() => close.reject(Error('close_not_confirmed')));
  expect(opened).toEqual([original, original, original]);
  expect(browserIds()).toEqual([original, manual]);
  await show('b', 4);
  expect(browserIds()).toEqual([opened.at(-1)!]);
  expect(opened.at(-1)).not.toBe(original);
  await show('a', 5);
  expect(opened.at(-1)).toBe(original);
  expect(browserIds()).toEqual([original, manual]);
});

test('changes opens directly without creating a browser tab', async () => {
  mounted = closed = 0;
  root = createRoot(document.body);
  await act(() =>
    root!.render(
      <SessionPage
        workspaces={[]}
        selected="web-default"
        readingKey="web-default"
        sessionLabel="Conversation"
        messages={[]}
        connected
        connectionLabel=""
        loading={false}
        actions={{}}
        fileChangesContent={<Changes />}
      />,
    ),
  );
  await click('变更');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
  expect(document.querySelector('#session-changes-panel h2')?.textContent).toBe('变更');
  expect(document.querySelector('.session-changes-content')?.textContent).toBe('Saved changes');
  expect(mounted - closed).toBe(1);
});
test('responsive resize retains tabs; switching session releases readers without closing browser pages', async () => {
  mounted = closed = 0;
  released.length = 0;
  await render();
  await click('浏览面板');
  await click('新建标签页');
  const ids = browserIds();
  for (const narrow of [true, false])
    await act(() => {
      viewport.matches = narrow;
      viewport.dispatchEvent(new dom.window.Event('change'));
    });
  expect(browserIds()).toEqual(ids);
  expect(released).toHaveLength(0);
  await click('变更');
  expect(mounted - closed).toBe(1);
  await render('other');
  expect(released).toEqual([]);
  expect(mounted - closed).toBe(0);
  expect(browserIds()).toHaveLength(0);
  await click('浏览面板');
  expect(browserIds()).toHaveLength(1);
  expect(ids).not.toContain(browserIds()[0]);
  await act(() => root!.unmount());
  root = undefined;
  expect(released).toEqual([]);
});
test('closing the final browser tab collapses the sidebar and reopening leaves a usable new page', async () => {
  released.length = 0;
  await render();
  await click('浏览面板');
  const first = browserIds()[0]!;
  await click('关闭标签页：新标签页');
  expect(released).toContain(first);
  expect(document.querySelector('#session-tabs')!.getAttribute('aria-hidden')).toBe('true');
  expect(
    document.querySelector('[aria-controls="session-tabs"]')!.getAttribute('aria-expanded'),
  ).toBe('false');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('浏览面板');
  expect(document.querySelectorAll('[data-browser-id][data-visible="true"]')).toHaveLength(0);
  await click('浏览面板');
  expect(document.querySelector('#session-tabs')!.getAttribute('aria-hidden')).toBe('false');
  expect(browserIds()).toHaveLength(1);
  expect(browserIds()[0]).not.toBe(first);
  for (let i = 0; i < 9; i++) await click('新建标签页');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(10);
  expect(
    document.querySelector<HTMLButtonElement>('button[aria-label="新建标签页"]')!.disabled,
  ).toBe(false);
  await click('变更');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(10);
});

test('closing the final child tab collapses the sidebar and releases its reader', async () => {
  mounted = closed = childMounted = childClosed = 0;
  childChanges.length = 0;
  await render();
  await click('浏览面板');
  await render('s', false, false, {
    requestId: 1,
    sessionId: 'child',
    executionId: 'task',
    title: 'Child task',
  });
  await click('关闭标签页：新标签页');
  expect(document.querySelector('#session-tabs')!.getAttribute('aria-hidden')).toBe('false');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(mounted - closed + childMounted - childClosed).toBe(1);
  await click('关闭标签页：Child task');
  expect(document.querySelector('#session-tabs')!.getAttribute('aria-hidden')).toBe('true');
  expect(mounted - closed + childMounted - childClosed).toBe(0);
  expect(childChanges.at(-1)).toBeUndefined();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('浏览面板');
  await click('浏览面板');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(document.querySelector('[role="tab"]')!.textContent).toBe('新标签页');
});

test('another host panel or covered page hides the tab shell without retaining its reader', async () => {
  mounted = closed = 0;
  await render();
  await click('浏览面板');
  await click('变更');
  expect(mounted - closed).toBe(1);
  await render('s', true);
  const shell = document.querySelector<HTMLElement>('#session-tabs')!;
  expect(shell.hidden).toBe(true);
  expect(shell.classList.contains('right-sidebar')).toBe(false);
  expect(mounted - closed).toBe(0);
  expect(document.querySelectorAll('.right-sidebar')).toHaveLength(1);
  expect(document.querySelector('.right-sidebar')!.textContent).toContain('Host details body');
  await render();
  await click('浏览面板');
  await render('s', false, true);
  expect(document.querySelector<HTMLElement>('#session-tabs')!.hidden).toBe(true);
  expect(mounted - closed).toBe(0);
});

test('opening tabs replaces the host details panel without losing the open intent', async () => {
  function Surface() {
    const [hostOpen, setHostOpen] = useState(true);
    return (
      <SessionPage
        workspaces={[]}
        readingKey="s"
        sessionLabel="Conversation"
        messages={[]}
        connected
        connectionLabel=""
        loading={false}
        actions={{}}
        fileChangesContent={<Changes />}
        detailPanel={
          hostOpen
            ? {
                label: 'Host details',
                content: <p>Host details body</p>,
                onClose: () => setHostOpen(false),
              }
            : undefined
        }
      />
    );
  }
  root = createRoot(document.body);
  await act(() => root!.render(<Surface />));
  const group = document.querySelector<HTMLElement>('.client-content-panels')!;
  Object.defineProperty(group, 'offsetWidth', { configurable: true, value: 1200 });
  group.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 1200, 800);
  expect(document.querySelector('.right-sidebar')!.textContent).toContain('Host details body');
  await click('浏览面板');
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 25)));
  expect(document.body.textContent).not.toContain('Host details body');
  expect(
    document.querySelector('[aria-controls="session-tabs"]')!.getAttribute('aria-expanded'),
  ).toBe('true');
  expect(document.querySelector('#session-tabs')!.getAttribute('aria-hidden')).toBe('false');
});

test('child requests reuse exact carrier tabs and only the visible selected child owns a reader', async () => {
  childMounted = childClosed = 0;
  childChanges.length = 0;
  released.length = 0;
  const first = {
    requestId: 1,
    sessionId: 'child',
    executionId: 'original',
    title: 'First task',
    childAgentIdentity: JSON.stringify(['store', 'child']),
  };
  await render('s', false, false, first);
  expect(document.querySelector('#session-tabs')!.getAttribute('aria-hidden')).toBe('false');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(browserIds()).toHaveLength(0);
  const icon = document.querySelector('[role="tab"] [data-child-icon]')!;
  const appearance = childAgentAppearance(first.childAgentIdentity);
  expect(icon.getAttribute('data-child-icon')).toBe(String(appearance.icon));
  expect(icon.getAttribute('data-child-color')).toBe(String(appearance.color));
  expect(document.querySelector('.session-tab-child')!.textContent).toBe('Child child / original');
  expect(childMounted - childClosed).toBe(1);
  expect(childChanges.at(-1)).toEqual({ sessionId: 'child', executionId: 'original' });
  await render('s', false, false, { ...first, requestId: 2, title: 'Updated task' });
  expect(document.querySelector('[role="tab"] [data-child-icon]')).toBe(icon);
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(childMounted).toBe(1);

  await render('s', false, false, {
    ...first,
    requestId: 3,
    executionId: 'later',
    title: 'Later task',
  });
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(2);
  for (const decoration of document.querySelectorAll('[role="tab"] [data-child-icon]')) {
    expect(decoration.getAttribute('data-child-icon')).toBe(String(appearance.icon));
    expect(decoration.getAttribute('data-child-color')).toBe(String(appearance.color));
  }
  expect(childMounted - childClosed).toBe(1);
  expect(childChanges.at(-1)).toEqual({ sessionId: 'child', executionId: 'later' });
  await click('新建标签页');
  expect(childMounted - childClosed).toBe(0);
  expect(childChanges.at(-1)).toBeUndefined();
  await selectTab('Updated task');
  expect(childChanges.at(-1)).toEqual({ sessionId: 'child', executionId: 'original' });
  expect(document.querySelector('.session-tab-child')!.textContent).toBe('Child child / original');
  await render('s', false, true);
  expect(childMounted - childClosed).toBe(0);
  expect(childChanges.at(-1)).toBeUndefined();
  await render();
  expect(childMounted - childClosed).toBe(1);
  await click('浏览面板');
  expect(childMounted - childClosed).toBe(0);
  await click('浏览面板');
  expect(childMounted - childClosed).toBe(1);
  await click('关闭标签页：Updated task');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(childChanges.at(-1)).toEqual({ sessionId: 'child', executionId: 'later' });
  await render('other');
  expect(childMounted - childClosed).toBe(0);
  expect(childChanges.at(-1)).toBeUndefined();
  expect(released).toHaveLength(0);
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
});

test('child navigation after closing the final tab does not create an empty browser page', async () => {
  childMounted = childClosed = 0;
  released.length = 0;
  const child = { requestId: 1, sessionId: 'child', executionId: 'task', title: 'Child task' };
  await render();
  expect(browserIds()).toHaveLength(0);
  for (const requestId of [1, 2]) {
    await render('s', false, false, { ...child, requestId });
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(browserIds()).toHaveLength(0);
    expect(childMounted - childClosed).toBe(1);
    await click('关闭标签页：Child task');
    expect(document.querySelector('#session-tabs')!.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(childMounted - childClosed).toBe(0);
  }
  expect(released).toHaveLength(0);
  await click('浏览面板');
  expect(browserIds()).toHaveLength(1);
  await render('s', false, false, { ...child, requestId: 3 });
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(browserIds()).toHaveLength(1);
});

test('a ninth tab can open a child, and an existing child is selected without duplication', async () => {
  childMounted = childClosed = 0;
  const first = { requestId: 10, sessionId: 'child', executionId: 'original', title: 'First task' };
  await render('s', false, false, first);
  for (let i = 0; i < 7; i++) await click('新建标签页');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(8);
  expect(childMounted - childClosed).toBe(0);
  await render('s', false, false, {
    requestId: 11,
    sessionId: 'other-child',
    executionId: 'other-task',
    title: 'Other task',
  });
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(9);
  expect(childMounted - childClosed).toBe(1);
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
    'Other task',
  );
  await render('s', false, false, { ...first, requestId: 12 });
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(9);
  expect(childMounted - childClosed).toBe(1);
  expect(document.body.textContent).not.toContain('标签页已满');
});

test('managed browser is one retained tab in the existing strip; switching and collapsing only revoke observation', async () => {
  workspaceMounts = workspaceUnmounts = 0;
  let closedWorkspace = 0;
  const request = {
    requestId: 1,
    onClose: () => {
      closedWorkspace++;
    },
  };
  await render('a', false, false, undefined, request);
  expect(document.querySelectorAll('[aria-label="浏览面板标签页"]')).toHaveLength(1);
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  const frame = document.querySelector('[data-workspace-visible]')!;
  expect(frame.closest('#session-tabs')).not.toBeNull();
  expect(frame.getAttribute('data-workspace-visible')).toBe('true');
  await click('新建标签页');
  expect(frame.getAttribute('data-workspace-visible')).toBe('false');
  expect(workspaceMounts).toBe(1);
  expect(workspaceUnmounts).toBe(0);
  await selectTab('Agent 浏览器');
  expect(frame.getAttribute('data-workspace-visible')).toBe('true');
  await click('浏览面板');
  expect(frame.getAttribute('data-workspace-visible')).toBe('false');
  await render('a', false, false, undefined, { ...request, requestId: 2 });
  expect(document.querySelector('[data-workspace-visible]')).toBe(frame);
  expect(frame.getAttribute('data-workspace-visible')).toBe('true');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(closedWorkspace).toBe(0);
  await click('关闭标签页：Agent 浏览器');
  expect(closedWorkspace).toBe(1);
  expect(workspaceUnmounts).toBe(1);
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  await render('b');
  expect(document.querySelector('[data-workspace-visible]')).toBeNull();
});

test('managed browser opens beyond eight tabs and an explicit request reselects it without duplicating', async () => {
  let closed = 0;
  const request = {
    requestId: 1,
    onClose: () => {
      closed++;
    },
  };
  await render();
  await click('浏览面板');
  for (let i = 0; i < 7; i++) await click('新建标签页');
  await render('s', false, false, undefined, request);
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(9);
  expect(
    document.querySelector('[data-workspace-visible]')?.getAttribute('data-workspace-visible'),
  ).toBe('true');
  await selectTab('新标签页');
  await render('s', false, false, undefined, { ...request, requestId: 3 });
  expect(
    document.querySelector('[data-workspace-visible]')?.getAttribute('data-workspace-visible'),
  ).toBe('true');
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(9);
  expect(closed).toBe(0);
});

test('same-commit workspace and child requests both retain their tabs', async () => {
  await render();
  await click('浏览面板');
  for (let i = 0; i < 7; i++) await click('新建标签页');
  await render(
    's',
    false,
    false,
    { requestId: 20, sessionId: 'late-child', title: 'Concurrent child' },
    {
      requestId: 20,
      onClose: () => {},
    },
  );
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(10);
  expect(
    document.querySelector('[data-workspace-visible]')?.getAttribute('data-workspace-visible'),
  ).toBe('true');
  expect(document.querySelector('[role="tab"][title="Concurrent child"]')).not.toBeNull();
});

test('a verified retained browser key survives background renders while a new reading scope must restore again', async () => {
  const calls: string[] = [];
  let confirm!: (page: { id: string; title: string }) => void;
  const nextPage = new Promise<{ id: string; title: string }>((resolve) => {
    confirm = resolve;
  });
  root = createRoot(document.body);
  const tree = (loading: boolean, scope = 'original') => (
    <SessionPage
      workspaces={[]}
      selected={scope}
      readingKey={scope}
      sessionLabel="Conversation"
      messages={[]}
      connected
      connectionLabel=""
      loading={loading}
      actions={{}}
      browserRestoreKey={scope}
      restoreBrowser={async () => {
        calls.push(scope);
        return scope === 'original' ? { id: 'retained', title: 'Original page' } : nextPage;
      }}
      renderBrowser={({ id }) => <section data-browser-id={id}>Retained page</section>}
    />
  );
  await act(async () => {
    root!.render(tree(false));
    await Bun.sleep(10);
  });
  const retained = document.querySelector('[data-browser-id="retained"]');
  const originalTab = document.querySelector('[role="tab"]');
  expect(retained).not.toBeNull();
  for (let cycle = 0; cycle < 3; cycle++) {
    for (const loading of [true, false]) {
      await act(async () => {
        root!.render(tree(loading));
        await Bun.sleep(5);
      });
      expect(calls).toEqual(['original']);
      expect(document.body.textContent).not.toContain('正在核对保留页面');
      expect(document.querySelector('[data-browser-id="retained"]')).toBe(retained);
      expect(document.querySelector('[role="tab"]')).toBe(originalTab);
    }
  }
  await act(async () => {
    root!.render(tree(false, 'next'));
    await Bun.sleep(5);
  });
  expect(calls).toEqual(['original', 'next']);
  expect(document.querySelector('[data-browser-id="retained"]')).toBeNull();
  expect(document.body.textContent).toContain('正在核对保留页面');
  await act(async () => {
    confirm({ id: 'next-page', title: 'Next page' });
    await Bun.sleep(5);
  });
  expect(document.querySelector('[data-browser-id="next-page"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain('正在核对保留页面');
});

test('a new browser restore key rechecks the retained tab without inserting a status into its existing layout', async () => {
  const reads: string[] = [];
  let resolve!: (page: { id: string; title: string }) => void;
  const pending = new Promise<{ id: string; title: string }>((done) => {
    resolve = done;
  });
  const tree = (key: string) => (
    <SessionPage
      workspaces={[]}
      selected="session-a"
      readingKey="session-a"
      sessionLabel="Conversation"
      messages={[]}
      connected
      connectionLabel=""
      loading={false}
      actions={{}}
      browserRestoreKey={key}
      restoreBrowser={async () => {
        reads.push(key);
        if (key === 'failed-browser-request') throw Error('retained_page_unconfirmed');
        return key === 'first-browser-request'
          ? { id: 'retained-page', title: 'Existing ordinary page' }
          : pending;
      }}
      renderBrowser={({ id }) => (
        <section data-browser-id={id}>
          <div className="native-browser-toolbar">Existing toolbar</div>
          <div className="native-browser-viewport">Existing page</div>
        </section>
      )}
    />
  );
  root = createRoot(document.body);
  await act(async () => {
    root!.render(tree('first-browser-request'));
    await Bun.sleep(5);
  });
  const page = document.querySelector('[data-browser-id="retained-page"]')!;
  const toolbar = page.querySelector('.native-browser-toolbar')!;
  const viewport = page.querySelector('.native-browser-viewport')!;
  const tab = document.querySelector('[role="tab"]')!;
  const layout = document.querySelector('.session-tabs-root')!;
  const children = [...layout.children];
  expect(reads).toEqual(['first-browser-request']);
  expect(page).not.toBeNull();

  await act(async () => {
    root!.render(tree('new-task-browser-request'));
    await Bun.sleep(5);
  });
  // A changed request key still performs its real read and closes allocation
  // while the exact retained page stays mounted. Only its layout remains quiet.
  expect(reads).toEqual(['first-browser-request', 'new-task-browser-request']);
  expect(document.querySelector<HTMLButtonElement>('[aria-label="新建标签页"]')!.disabled).toBe(
    true,
  );
  expect(document.querySelector('[data-browser-id="retained-page"]')).toBe(page);
  expect(page.querySelector('.native-browser-toolbar')).toBe(toolbar);
  expect(page.querySelector('.native-browser-viewport')).toBe(viewport);
  expect(document.querySelector('[role="tab"]')).toBe(tab);
  expect(layout.children).toHaveLength(children.length);
  for (const [index, child] of children.entries()) expect(layout.children[index]).toBe(child);
  expect([...layout.children].some((node) => node.textContent === '正在核对保留页面…')).toBe(false);

  await act(async () => {
    resolve({ id: 'retained-page', title: 'Existing ordinary page' });
    await Bun.sleep(5);
  });
  expect(document.querySelector('[data-browser-id="retained-page"]')).toBe(page);
  expect(document.querySelector<HTMLButtonElement>('[aria-label="新建标签页"]')!.disabled).toBe(
    false,
  );
  expect(layout.children).toHaveLength(children.length);
  for (const [index, child] of children.entries()) expect(layout.children[index]).toBe(child);

  await act(async () => {
    root!.render(tree('failed-browser-request'));
    await Bun.sleep(5);
  });
  expect(reads).toEqual([
    'first-browser-request',
    'new-task-browser-request',
    'failed-browser-request',
  ]);
  expect(document.body.textContent).not.toContain('保留页面尚未核实');
  expect(document.querySelector('[data-browser-id="retained-page"]')).toBe(page);
  expect(document.querySelector<HTMLButtonElement>('[aria-label="新建标签页"]')!.disabled).toBe(
    true,
  );
  expect(
    [...document.querySelectorAll('button')].some(
      (button) => button.textContent === '重查保留页面',
    ),
  ).toBe(false);
});

test('a fresh browser task adds its restored page beside the original tab and scope restoration keeps the selected page', async () => {
  released.length = 0;
  let pages = [{ id: 'original-page', title: 'Original page' }];
  let activeId = 'original-page';
  let targetId = 'original-page';
  const tree = (scope: string, key: number, request = true) => (
    <SessionPage
      workspaces={[]}
      selected={scope}
      readingKey={scope}
      sessionLabel="Conversation"
      messages={[]}
      connected
      connectionLabel=""
      loading={false}
      actions={{}}
      closeBrowser={(id) => released.push(id)}
      renderBrowser={({ id, visible }) => <section data-browser-id={id} data-visible={visible} />}
      restoreBrowser={async () => {
        if (scope !== 'original') return null;
        const target = pages.find((page) => page.id === targetId)!;
        return { ...target, pages, activeId };
      }}
      browserRestoreKey={`${scope}:${key}`}
      browserTabRequest={request ? { requestId: key, createIfMissing: false } : undefined}
    />
  );
  root = createRoot(document.body);
  await act(async () => root!.render(tree('original', 1)));
  const original = document.querySelector('[data-browser-id="original-page"]');
  expect(original).not.toBeNull();
  pages = [...pages, { id: 'new-task-page', title: 'New task page' }];
  targetId = 'new-task-page';
  await act(async () => root!.render(tree('original', 2)));
  expect(document.querySelector('[data-browser-id="original-page"]')).toBe(original);
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(
    document.querySelector('[role="tab"][title="New task page"]')?.getAttribute('aria-selected'),
  ).toBe('true');
  activeId = 'new-task-page';
  await act(async () => root!.render(tree('other', 3, false)));
  expect(browserIds()).toEqual([]);
  expect(released).toEqual([]);
  await act(async () => root!.render(tree('original', 4, false)));
  expect(browserIds()).toEqual(['original-page', 'new-task-page']);
  expect(
    document.querySelector('[role="tab"][title="New task page"]')?.getAttribute('aria-selected'),
  ).toBe('true');
  await click('关闭标签页：New task page');
  expect(released).toEqual(['new-task-page']);
  await act(() => root!.unmount());
  root = undefined;
  pages = pages.filter((page) => page.id !== 'new-task-page');
  activeId = 'original-page';
  targetId = 'original-page';
  root = createRoot(document.body);
  await act(async () => root!.render(tree('original', 5)));
  expect(browserIds()).toEqual(['original-page']);
  expect(released).toEqual(['new-task-page']);
});

test('browser toolbar keeps navigation separate from portalled annotation forms and agent control', async () => {
  const host = document.createElement('div');
  const popup = document.createElement('div');
  document.body.append(host, popup);
  root = createRoot(host);
  let navigated = 0;
  let annotated = 0;
  const toolbar = (canNavigate: boolean) => (
    <SessionBrowserToolbar
      address="https://example.test"
      loading={false}
      hasPage
      canGoBack
      canGoForward
      canNavigate={canNavigate}
      onAddressChange={() => {}}
      onAddressFocus={() => {}}
      onNavigate={() => navigated++}
      onBack={() => {}}
      onForward={() => {}}
      onReload={() => {}}
      tools={createPortal(
        <form
          aria-label="注释说明"
          onSubmit={(event) => {
            event.preventDefault();
            annotated++;
          }}
        >
          <button type="submit">加入提示词</button>
        </form>,
        popup,
      )}
    />
  );
  await act(() => root!.render(toolbar(true)));
  const submit = (node: Element) =>
    node.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await act(() => {
    submit(popup.querySelector('form')!);
  });
  expect(annotated).toBe(1);
  expect(navigated).toBe(0);
  expect(document.querySelector('form form')).toBeNull();
  await act(() => {
    host.querySelector<HTMLInputElement>('input')!.focus();
    submit(host.querySelector('form')!);
  });
  expect(navigated).toBe(1);
  await act(() => root!.render(toolbar(false)));
  expect(host.querySelector<HTMLInputElement>('input')!.readOnly).toBe(true);
  expect([...host.querySelectorAll('button')].every((button) => button.disabled)).toBe(true);
  await act(() => {
    submit(host.querySelector('form')!);
  });
  expect(navigated).toBe(1);
  expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('https://example.test');
});

test('the original tab header retains document panel associations and keyboard selection', async () => {
  await render();
  await click('浏览面板');
  await click('新建标签页');
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs).toHaveLength(2);
  for (const tab of tabs) {
    const target = tab.getAttribute('aria-controls');
    expect(target).not.toBeNull();
    const panel = document.getElementById(target!);
    expect(panel?.getAttribute('role')).toBe('tabpanel');
    expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
  }
  await act(() => tabs[0]!.focus());
  await act(async () => {
    tabs[0]!.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    await Bun.sleep(10);
  });
  expect(document.activeElement).toBe(tabs[1]!);
  expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
  expect(document.querySelectorAll('.session-tab-content')).toHaveLength(2);
});

test('keyboard close focuses the surviving selected tab but pointer and unrelated closes do not', async () => {
  const f = closeFixture();
  await f.render();
  for (let i = 0; i < 3; i++) await f.mutate((model) => model.addBrowser());
  const [a, b, c] = f.model().tabs;
  const close = (i: number) =>
    document.querySelectorAll<HTMLButtonElement>('.session-tab-close')[i]!;
  const active = () =>
    document.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
  await f.mutate((model) => model.select(b!.id));
  close(1).focus();
  await act(() => close(1).click()); // button activation by keyboard/assistive tech (detail 0)
  expect(f.model().active).toBe(c!.id);
  expect(document.activeElement).toBe(active());
  close(1).focus();
  await act(() => close(1).click()); // rightmost tab falls back to the left
  expect(f.model().active).toBe(a!.id);
  expect(document.activeElement).toBe(active());
  await f.mutate((model) => model.addBrowser());
  close(1).focus();
  await act(() => {
    close(1).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  expect(document.activeElement).not.toBe(active());
  await f.mutate((model) => model.addBrowser());
  const add = document.querySelector<HTMLButtonElement>('.session-tab-add')!;
  add.focus();
  await act(() => close(1).click());
  expect(document.activeElement).toBe(add);
});

test('selection reveals the whole chip in an overflowing strip without stealing focus', async () => {
  const fixture = closeFixture();
  await fixture.render();
  await fixture.mutate((model) => model.addBrowser());
  await fixture.mutate((model) => model.addBrowser());
  const [first, last] = fixture.model().tabs;
  const strip = document.querySelector<HTMLElement>('[aria-label="浏览面板标签页"]')!;
  const chips = [...strip.querySelectorAll<HTMLElement>('.session-tab')];
  Object.defineProperties(strip, { clientWidth: { value: 160 }, scrollWidth: { value: 200 } });
  strip.getBoundingClientRect = () => new dom.window.DOMRect(20, 0, 160, 44);
  for (const [index, chip] of chips.entries()) {
    chip.getBoundingClientRect = () =>
      new dom.window.DOMRect(20 + index * 100 - strip.scrollLeft, 0, 100, 32);
  }
  const add = document.querySelector<HTMLButtonElement>('[aria-label="新建标签页"]')!;
  add.focus();
  await fixture.mutate((model) => model.select(first!.id));
  await fixture.mutate((model) => model.select(last!.id));
  expect(strip.scrollLeft).toBe(40);
  expect(document.activeElement).toBe(add);
  await fixture.mutate((model) => model.select(first!.id));
  expect(strip.scrollLeft).toBe(0);
  expect(document.activeElement).toBe(add);
});

test('trajectory, changes and browser stack in opening order and keep their own readers', async () => {
  let mounts = 0,
    releases = 0;
  function TrajectoryReader({ visible }: { visible: boolean }) {
    useEffect(() => {
      mounts++;
      return () => {
        releases++;
      };
    }, []);
    return <p data-page-trajectory={visible ? 'visible' : 'hidden'}>Original saved trace</p>;
  }
  const renderPage = (scope = 'trajectory-session', requestId?: number) => (
    <SessionPage
      workspaces={[]}
      selected={scope}
      readingKey={scope}
      sessionLabel="Trajectory session"
      messages={[]}
      connected
      connectionLabel=""
      loading={false}
      actions={{}}
      fileChangesContent={<Changes />}
      trajectoryTabRequest={requestId === undefined ? undefined : { requestId }}
      renderTrajectory={({ closeButton, visible }) => (
        <>
          {closeButton}
          <TrajectoryReader visible={visible} />
        </>
      )}
    />
  );
  const panels = () =>
    [...document.querySelectorAll('#details .right-sidebar:not([hidden])')].map((node) => node.id);
  root = createRoot(document.body);
  await act(() => root!.render(renderPage()));
  expect(mounts).toBe(0);
  await click('执行轨迹');
  const trajectory = document.querySelector('[data-page-trajectory]');
  await click('变更');
  await click('浏览面板');
  expect(panels()).toEqual(['session-trajectory-panel', 'session-changes-panel', 'session-tabs']);
  expect(document.querySelector('[data-page-trajectory]')).toBe(trajectory);
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  await act(() => root!.render(renderPage('trajectory-session', 1)));
  expect(mounts).toBe(1);
  expect(releases).toBe(0);
  expect(panels()).toEqual(['session-trajectory-panel', 'session-changes-panel', 'session-tabs']);
  await click('关闭变更');
  expect(panels()).toEqual(['session-trajectory-panel', 'session-tabs']);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('变更');
  expect(releases).toBe(0);
  await click('变更');
  expect(panels()).toEqual(['session-trajectory-panel', 'session-tabs', 'session-changes-panel']);
  await click('关闭执行轨迹');
  expect(panels()).toEqual(['session-tabs', 'session-changes-panel']);
  expect(document.activeElement?.getAttribute('aria-label')).toBe('执行轨迹');
  expect(document.querySelector('[data-page-trajectory="hidden"]')).toBe(trajectory);
  expect(releases).toBe(0);
  await act(() => root!.render(renderPage('trajectory-session', 2)));
  expect(panels()).toEqual(['session-tabs', 'session-changes-panel', 'session-trajectory-panel']);
  expect(document.querySelector('[data-page-trajectory="visible"]')).toBe(trajectory);
  await act(() => root!.render(renderPage('different-session')));
  expect(panels()).toEqual([]);
  expect(releases).toBe(1);
  await act(() => root!.render(renderPage()));
  expect(panels()).toEqual(['session-tabs', 'session-changes-panel', 'session-trajectory-panel']);
  expect(mounts).toBe(2);
  await act(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })));
  expect(panels()).toEqual(['session-tabs', 'session-changes-panel']);
  expect(releases).toBe(1);
});

test('trajectory details keep as-of materials and exact replay cursor strings', async () => {
  const { trajectoryEventSchema, projectTrajectory } = await import('@kite-ai/trajectory');
  const { TrajectoryPanel } = await import('../../src/desktop/trajectory/TrajectoryPanel');
  const { initialTrajectoryViewState } = await import('../../src/desktop/trajectory/view-state');
  const integrity = {
    facts: 'complete' as const,
    identityConfidence: 'verified_origin' as const,
    reasons: [],
  };
  const descriptor = {
    storeId: 'store',
    sessionId: 'session',
    upperCursor: '9007199254740993',
    formatVersion: 1 as const,
    historyCoverage: {
      enabledAfterCursor: '0',
      upperCursor: '9007199254740993',
      status: 'retained' as const,
      integrity,
    },
  };
  const first = trajectoryEventSchema.parse({
    schema: 'kite.trajectory',
    schemaVersion: 1,
    eventId: `te_${'1'.padStart(64, '0')}`,
    sequence: '1',
    origin: { storeId: 'store', cursor: '1' },
    sessionId: 'session',
    workspaceId: 'workspace',
    executionId: 'model',
    sourceEventType: 'execution.running',
    sourceRecordRevision: '1',
    kind: 'model',
    phase: 'running',
    recordedStatus: 'running',
    occurredAt: null,
    identityConfidence: 'verified_origin',
    attributes: { usage: { inputTokens: '11', outputTokens: '2' } },
    evidenceRefs: [
      {
        evidenceId: 'evidence-old',
        contentVersion: 'old-head',
        kind: 'model_output',
        availability: 'partial',
        mediaType: 'text/plain',
      },
      {
        evidenceId: 'input-old',
        contentVersion: 'old-request',
        kind: 'model_input',
        availability: 'available',
        mediaType: 'application/json',
      },
    ],
  });
  const later = trajectoryEventSchema.parse({
    ...first,
    sequence: '3',
    origin: { storeId: 'store', cursor: '3' },
    eventId: `te_${'3'.padStart(64, '0')}`,
    phase: 'completed',
    recordedStatus: 'succeeded',
    attributes: { usage: { inputTokens: '111', outputTokens: '20' } },
    evidenceRefs: [
      { ...first.evidenceRefs[0], evidenceId: 'evidence-later', contentVersion: 'latest-head' },
      { ...first.evidenceRefs[1], evidenceId: 'input-later', contentVersion: 'latest-request' },
    ],
  });
  const opened: { eventId: string; evidenceId: string; version: string }[] = [];
  const batches: (typeof opened)[] = [];
  const sought: string[] = [];
  const exported: (boolean | 'diagnostic')[] = [];
  let paused = 0,
    evidenceClosed = 0;
  let setView!: (cursor: string) => void;
  function Harness({ futureBody = false }: { futureBody?: boolean }) {
    const [state, setState] = useState({
      ...initialTrajectoryViewState(descriptor),
      cursor: '1',
      listMode: 'all_events' as const,
    });
    const [materials, setMaterials] = useState<
      NonNullable<Parameters<typeof TrajectoryPanel>[0]['materials']>
    >([]);
    const requestMaterials = useCallback<
      NonNullable<Parameters<typeof TrajectoryPanel>[0]['onMaterialsChange']>
    >((targets) => {
      batches.push(
        targets.map(({ event, reference }) => ({
          eventId: event.eventId,
          evidenceId: reference.evidenceId,
          version: reference.contentVersion,
        })),
      );
      for (const { event, reference } of targets)
        opened.push({
          eventId: event.eventId,
          evidenceId: reference.evidenceId,
          version: reference.contentVersion,
        });
      setMaterials(
        targets.map(({ event, reference }) => ({
          eventId: event.eventId,
          evidenceId: reference.evidenceId,
          contentVersion: reference.contentVersion,
          kind: reference.kind,
          status: 'available',
          data:
            reference.kind === 'model_input'
              ? {
                  request: { messages: [], tools: [] },
                  metadata: {
                    adapter: {
                      availability: 'available',
                      provider: {
                        availability: 'available',
                        family: 'openai-compatible',
                        modelId: event.eventId === first.eventId ? 'old-model' : 'latest-model',
                      },
                      settings: { reasoningEffort: 'high' },
                    },
                  },
                }
              : {
                  reasoning: event.eventId === first.eventId ? 'ORIGINAL PREFIX' : 'LATEST OUTPUT',
                  content:
                    event.eventId === first.eventId ? 'OLD PUBLIC OUTPUT' : 'LATEST PUBLIC OUTPUT',
                  complete: event.phase === 'completed',
                },
        })),
      );
    }, []);
    setView = (cursor) => setState((old) => ({ ...old, cursor }));
    return (
      <TrajectoryPanel
        state={state}
        onStateChange={(value) => setState({ ...value, listMode: 'all_events' })}
        events={[]}
        projection={projectTrajectory([first, later], {
          atCursor: state.cursor,
          completePrefix: true,
        })}
        integrity={integrity}
        closeButton={null}
        mode="history"
        playing={false}
        exhausted
        newEventsAvailable
        onSeek={(cursor) => sought.push(cursor)}
        onStep={() => {}}
        onPlay={() => {}}
        onPause={() => {
          paused++;
        }}
        onReturnToLatest={() => {}}
        onExport={(includeEvidence, diagnostics) =>
          exported.push(diagnostics && !includeEvidence ? 'diagnostic' : includeEvidence)
        }
        onMaterialsChange={requestMaterials}
        onEvidenceClose={() => {
          evidenceClosed++;
        }}
        materials={
          futureBody
            ? [
                {
                  eventId: later.eventId,
                  evidenceId: 'evidence-later',
                  contentVersion: 'latest-head',
                  status: 'available',
                  data: { reasoning: 'FUTURE CONTENT', complete: true },
                },
              ]
            : materials
        }
      />
    );
  }
  root = createRoot(document.body);
  await act(() => root!.render(<Harness />));
  expect(document.querySelector('.trajectory-heading')).toBeNull();
  expect(document.querySelector('.trajectory-search + button')?.getAttribute('aria-label')).toBe(
    '更多轨迹操作',
  );
  const thinkingId = 'execution:model:part:thinking';
  expect(document.querySelectorAll(`[data-trajectory-row="${thinkingId}"]`)).toHaveLength(1);
  expect(document.querySelector('[data-trajectory-row="execution:model"]')).toBeNull();
  expect(document.querySelectorAll('.trajectory-event')).toHaveLength(0);
  expect(document.querySelector('[role="tab"]')).toBeNull();
  expect(document.querySelector('[aria-label="选中节点详情"]')).toBeNull();
  expect(document.querySelector('[aria-label="轨迹证据"]')).toBeNull();
  expect(document.body.textContent).not.toContain('已完成');
  expect(document.body.textContent).toContain('当前阅读位置保持不变');
  expect(opened).toEqual([]);
  const model = document.querySelector<HTMLButtonElement>(
    `[data-trajectory-row="${thinkingId}"] .trajectory-node-select`,
  )!;
  expect(model).not.toBeNull();
  await act(() => model.click());
  expect(document.querySelector('[role="tab"][data-state="active"]')?.textContent).toBe('思考');
  expect([...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual([
    '思考',
  ]);
  expect(document.body.textContent).not.toContain('生命周期');
  const oldRead = { eventId: first.eventId, evidenceId: 'evidence-old', version: 'old-head' };
  const latestRead = {
    eventId: later.eventId,
    evidenceId: 'evidence-later',
    version: 'latest-head',
  };
  const oldInput = { eventId: first.eventId, evidenceId: 'input-old', version: 'old-request' };
  const latestInput = {
    eventId: later.eventId,
    evidenceId: 'input-later',
    version: 'latest-request',
  };
  expect(opened).toEqual([oldRead]);
  expect(document.body.textContent).toContain('ORIGINAL PREFIX');
  await act(() => root!.render(<Harness futureBody />));
  expect(document.body.textContent).not.toContain('FUTURE CONTENT');
  expect(opened).toEqual([oldRead]);
  await act(() => root!.render(<Harness />));
  const point = document.querySelector<HTMLButtonElement>('.trajectory-request-marker')!;
  expect(point).not.toBeNull();
  await act(() => point.click());
  const request = () => document.querySelector<HTMLElement>('[aria-label="模型请求详情"]')!;
  const requestTab = async (label: string) => {
    const selected = [...request().querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (tab) => tab.textContent === label,
    )!;
    expect(selected).toBeDefined();
    await act(() => {
      selected.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
      selected.click();
    });
  };
  expect(document.querySelector('[aria-label="选中节点详情"]')).toBeNull();
  expect([...request().querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual([
    '概述',
    '选项',
    '用量',
    '计时',
  ]);
  expect(batches.at(-1)).toEqual([oldInput, oldRead]);
  expect(request().textContent).toContain('old-model');
  expect(request().textContent).not.toContain('latest-model');
  expect(request().textContent).not.toContain('ORIGINAL PREFIX');
  await requestTab('选项');
  expect(batches.at(-1)).toEqual([oldInput]);
  expect(request().textContent).toContain('old-model');
  const oldBodyReads = opened.length;
  await requestTab('用量');
  expect(request().querySelector('[aria-label="本次请求用量"]')?.textContent).toContain('11');
  await requestTab('计时');
  expect(opened).toHaveLength(oldBodyReads);
  await act(() => setView('9007199254740993'));
  const more = document.querySelector<HTMLButtonElement>('button[aria-label="更多轨迹操作"]')!;
  await act(() =>
    more.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 })),
  );
  const replay = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((item) =>
    item.textContent?.includes('显示回放控制'),
  )!;
  expect(replay).toBeDefined();
  expect(
    [...document.querySelectorAll('[role="menuitemcheckbox"]')].map((item) =>
      item.getAttribute('data-selection-indicator'),
    ),
  ).toEqual(['end', 'end', 'end']);
  await act(() => replay.click());
  const jump = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === '跳转',
  )!;
  await act(() => jump.click());
  expect(sought).toEqual(['9007199254740993']);
  expect(document.querySelectorAll(`[data-trajectory-row="${thinkingId}"]`)).toHaveLength(1);
  await requestTab('概述');
  expect(batches.at(-1)).toEqual([latestInput, latestRead]);
  expect(request().textContent).toContain('latest-model');
  expect(request().textContent).toContain('已完成');
  expect(request().textContent).not.toContain('old-model');
  await requestTab('选项');
  expect(batches.at(-1)).toEqual([latestInput]);
  expect(request().textContent).toContain('latest-model');
  const latestBodyReads = opened.length;
  await requestTab('用量');
  expect(request().querySelector('[aria-label="本次请求用量"]')?.textContent).toContain('111');
  await requestTab('计时');
  expect(opened).toHaveLength(latestBodyReads);
  expect(exported).toEqual([]);
  for (const [label, includeEvidence] of [
    ['导出事件', false],
    ['导出含证据', true],
    ['导出脱敏诊断包', 'diagnostic'],
  ] as const) {
    await act(() =>
      more.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 })),
    );
    const submenu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent === '导出轨迹',
    )!;
    expect(document.querySelector('[data-slot="dropdown-menu-sub-content"]')).toBeNull();
    await act(() => submenu.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent === label,
    )!;
    expect(item).toBeDefined();
    await act(() => item.click());
    expect(exported.at(-1)).toBe(includeEvidence);
  }
  expect(exported).toEqual([false, true, 'diagnostic']);
  expect(opened).toHaveLength(latestBodyReads);
  await act(() => root!.unmount());
  root = undefined;
  expect(paused).toBeGreaterThan(0);
  expect(evidenceClosed).toBeGreaterThan(0);
});

test('file tabs deduplicate full Store Session file identity beyond eight tabs', async () => {
  let allowLeave = true;
  let model!: SessionTabsModel;
  function Harness() {
    model = useSessionTabs(
      'outputs',
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      () => allowLeave,
    );
    return (
      <SessionTabs
        model={model}
        visible
        onClose={() => {}}
        renderFile={({ target }) => (
          <p
            data-file={
              'fileId' in target
                ? target.fileId
                : 'handleId' in target
                  ? target.handleId
                  : undefined
            }
          >
            {target.sessionId}
          </p>
        )}
      />
    );
  }
  root = createRoot(document.body);
  await act(() => root!.render(<Harness />));
  const target = {
    storeId: 'store',
    sessionId: 'session',
    fileId: 'file',
    locator: { kind: 'delivery' as const, key: 'delivery/00000000000000000001/job/file' },
  };
  await act(() => {
    expect(model.openFile(target, 'report.docx')).toBe(true);
    expect(model.openFile(target, 'report.docx')).toBe(true);
  });
  expect(model.tabs).toHaveLength(1);
  await act(() => {
    expect(model.openFile({ ...target, sessionId: 'other' }, 'report.docx')).toBe(true);
  });
  expect(model.tabs).toHaveLength(2);
  await act(() => {
    for (let index = 0; index < 6; index++)
      expect(model.openFile({ ...target, fileId: `other-${index}` }, 'report.docx')).toBe(true);
    expect(model.openFile({ ...target, fileId: 'ninth' }, 'report.docx')).toBe(true);
  });
  expect(model.tabs).toHaveLength(9);
  allowLeave = false;
  const editing = model.active;
  await act(() => {
    model.select(model.tabs[0]!.id);
    model.closeTab(editing);
    expect(model.openFile(target, 'report.docx')).toBe(false);
  });
  expect(model.active).toBe(editing);
  expect(model.tabs).toHaveLength(9);
  allowLeave = true;
  await act(() => {
    expect(model.openFile(target, 'report.docx')).toBe(true);
  });
  expect(document.querySelectorAll('[data-file]')).toHaveLength(1);
  expect(document.querySelector('[data-file]')?.getAttribute('data-file')).toBe('file');
});

test('a width-hidden dock retains only its previously visible file, until retirement', async () => {
  let model!: SessionTabsModel;
  function Harness({ visible, retain }: { visible: boolean; retain: boolean }) {
    model = useSessionTabs('outputs');
    return (
      <SessionTabs
        model={model}
        visible={visible}
        present={visible}
        retainSelectedFile={retain}
        onClose={() => {}}
        renderFile={({ visible: shown }) => <input aria-label="draft" data-visible={shown} />}
      />
    );
  }
  root = createRoot(document.body);
  const render = (visible: boolean, retain: boolean) =>
    act(() => root!.render(<Harness visible={visible} retain={retain} />));
  const target = {
    storeId: 'store',
    sessionId: 's',
    fileId: 'a',
    locator: { kind: 'delivery' as const, key: 'a' },
  };
  const input = () => document.querySelector<HTMLInputElement>('[aria-label="draft"]');
  await render(true, true);
  await act(() => {
    model.openFile(target, 'a.xlsx');
  });
  const original = input()!;
  original.value = 'unsent';
  await render(false, true);
  expect(input()).toBe(original);
  expect(input()?.closest('[hidden][inert]')).not.toBeNull();
  expect(input()?.dataset.visible).toBe('false');
  await render(true, true);
  expect(input()).toBe(original);
  expect(input()?.value).toBe('unsent');
  await render(false, true);
  await act(() => {
    model.openFile({ ...target, fileId: 'b' }, 'b.xlsx');
  });
  expect(input()).toBeNull();
  await act(() => {
    model.openFile(target, 'a.xlsx');
  });
  expect(input()).toBeNull();
  await render(true, true);
  expect(input()).not.toBe(original);
  await render(false, false);
  expect(input()).toBeNull();
  await render(true, true);
  await render(false, true);
  await act(() => {
    model.closeTab(model.active);
  });
  expect(input()).toBeNull();
});

test('local read handles remain distinct from deliveries and release only on explicit tab close', async () => {
  let model!: SessionTabsModel;
  const released: string[] = [];
  function Harness() {
    model = useSessionTabs('local-preview', undefined, undefined, undefined, false, (target) => {
      if ('handleId' in target) released.push(target.handleId);
    });
    return (
      <SessionTabs
        model={model}
        visible
        onClose={() => {}}
        renderFile={({ target }) => (
          <p>
            {'handleId' in target
              ? target.handleId
              : 'fileId' in target
                ? target.fileId
                : undefined}
          </p>
        )}
      />
    );
  }
  root = createRoot(document.body);
  await act(() => root!.render(<Harness />));
  const local = {
    kind: 'local-preview' as const,
    storeId: 's',
    sessionId: 'session',
    handleId: 'same',
    name: 'report.pdf',
    mediaType: 'application/pdf',
  };
  await act(() => {
    expect(model.openFile(local, local.name)).toBe(true);
  });
  const id = model.active;
  await act(() => {
    model.openFile(
      {
        storeId: 's',
        sessionId: 'session',
        fileId: 'same',
        locator: { kind: 'delivery', key: 'delivery/same' },
      },
      'saved.pdf',
    );
  });
  expect(model.tabs).toHaveLength(2);
  expect(released).toEqual([]);
  await act(() => model.select(id));
  expect(released).toEqual([]);
  await act(() => model.closeTab(id));
  expect(released).toEqual(['same']);
  await act(() => model.closeTab(id));
  expect(released).toEqual(['same']);
});

test('verified child appearance uses ten colors and keeps glyphs distinct beyond the icon library', () => {
  const entries = Array.from({ length: 18 }, (_, index) => [`child-${index}`, index] as const);
  const slots = new Map(entries);
  const template = document.createElement('template');
  template.innerHTML = renderToStaticMarkup(
    <ChildAgentIconSlotsContext.Provider value={slots}>
      {entries.map(([identity]) => (
        <ChildAgentIcon key={identity} identity={identity} />
      ))}
      <ChildAgentIcon identity="unverified-child" />
    </ChildAgentIconSlotsContext.Provider>,
  );
  const icons = [...template.content.querySelectorAll('[data-child-icon]')];
  expect(icons.map((element) => element.getAttribute('data-child-icon'))).toEqual(
    entries.map(([, index]) => String(index)),
  );
  expect(
    new Set(icons.slice(0, 10).map((icon) => icon.getAttribute('data-child-color'))).size,
  ).toBe(10);
  const shapeMarkup = icons.slice(0, 16).map((icon) => icon.querySelector('svg')?.innerHTML);
  expect(shapeMarkup.every((shape) => Boolean(shape))).toBe(true);
  expect(new Set(shapeMarkup).size).toBe(16);
  expect(icons.slice(16).map((icon) => icon.textContent)).toEqual(['17', '18']);
  expect(template.content.lastElementChild?.innerHTML).toBe('');
});

test('computer preview reuses one tab, follows the target and cannot close a retained web page', async () => {
  const f = closeFixture();
  await f.render();
  await f.mutate((model) => model.addBrowser());
  const browser = f.model().active;
  await f.mutate((model) => model.openComputer('Calculator'));
  expect(f.model().active).toBe('computer');
  await f.mutate((model) => model.openComputer('TextEdit'));
  expect(
    f
      .model()
      .tabs.filter((tab) => tab.kind === 'computer')
      .map((t) => t.title),
  ).toEqual(['TextEdit']);
  await f.mutate((model) => model.closeTab('computer'));
  expect(f.model().active).toBe(browser);
  expect(f.closed).toHaveLength(0);
  await f.mutate((model) => model.openComputer('Calculator'));
  await f.render('another-session');
  expect(f.model().tabs.some((tab) => tab.kind === 'computer')).toBe(false);
});
