import { afterAll, afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { SessionPageProps } from '../../src/desktop/SessionPage';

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
class TestResizeObserver {
  static observed = new Map<Element, ResizeObserverCallback>();
  private targets = new Set<Element>();
  private callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element) {
    this.targets.add(target);
    TestResizeObserver.observed.set(target, this.callback);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
    TestResizeObserver.observed.delete(target);
  }
  disconnect() {
    for (const target of this.targets) TestResizeObserver.observed.delete(target);
    this.targets.clear();
  }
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
// The panel library sorts registrations by layout position. JSDOM has no layout;
// preserve sibling order when navigation size constraints are re-registered.
Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetLeft', {
  configurable: true,
  get() {
    return this.parentElement?.hasAttribute('data-group')
      ? Array.from(this.parentElement.children).indexOf(this) * 200
      : 0;
  },
});
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLFormElement: dom.window.HTMLFormElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLIFrameElement: dom.window.HTMLIFrameElement,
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
const { ScrollArea } = await import('../../src/desktop/components/ui/scroll-area');
const { FileDiff } = await import('../../src/desktop/FileChanges');
const { ToolActivity } = await import('../../src/desktop/ToolActivity');
const { createPortal } = await import('react-dom');
const { createRoot } = await import('react-dom/client');
let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = undefined;
  dom.window.localStorage.clear();
  document.body.innerHTML = '';
  viewport.matches = false;
});
afterAll(() => {
  dom.window.close();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function render(overrides: Partial<SessionPageProps> = {}) {
  root ??= createRoot(document.body);
  await act(() =>
    root!.render(
      <SessionPage
        workspaces={[]}
        sessionLabel="Conversation"
        readingKey="s"
        selected="s"
        messages={[]}
        connected
        connectionLabel=""
        loading={false}
        actions={{}}
        {...overrides}
      />,
    ),
  );
}
async function resize(narrow: boolean) {
  await act(() => {
    viewport.matches = narrow;
    viewport.dispatchEvent(new dom.window.Event('change'));
  });
}

test('session scroll readers and portalled host content use native scrollbars without replacing readers on refresh', async () => {
  const message = {
    id: 'shell-native',
    role: 'tool' as const,
    toolName: 'shell_execute',
    target: 'bun test',
    status: 'running' as const,
    settled: false,
    text: '',
    toolProgress: { stdout: 'original output' },
  };
  const present = (stdout: string) =>
    render({
      messages: [{ ...message, toolProgress: { stdout } }],
      renderToolActivity: (messages, state) => (
        <ToolActivity messages={messages} {...state} renderChildren={() => null} />
      ),
      detailPanel: {
        label: 'Diff',
        content: <FileDiff message={{ ...message, toolResult: { ok: true, stdout: '+diff' } }} />,
        onClose: () => {},
      },
      overlays: createPortal(
        <ScrollArea viewportProps={{ 'aria-label': 'Portalled reader' }}>Options</ScrollArea>,
        document.body,
      ),
    });
  await present('original output');
  const shell = document.querySelector<HTMLButtonElement>('.shell-activity button')!;
  expect(shell !== null).toBe(true);
  await act(() => shell.click());
  const readers = [...document.querySelectorAll<HTMLElement>('[data-slot="scroll-area-viewport"]')];
  expect(readers.length).toBeGreaterThanOrEqual(4);
  for (const reader of readers) expect(reader.dataset.nativeScrollbars).toBe('true');
  expect(document.querySelector('[data-slot="scroll-area-scrollbar"]') === null).toBe(true);
  expect(document.querySelector('[data-radix-scroll-area-viewport]') === null).toBe(true);
  const output = document.querySelector<HTMLElement>('[aria-label="Shell 执行输出"]')!;
  expect(output !== null).toBe(true);
  Object.defineProperties(output, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 100 },
  });
  output.scrollTop = 420;
  await act(() => output.dispatchEvent(new dom.window.Event('scroll', { bubbles: true })));
  await present('original output\nappended output');
  expect(document.querySelector('[aria-label="Shell 执行输出"]') === output).toBe(true);
  expect(output.scrollTop).toBe(420);
  expect(output.textContent).toContain('appended output');
  expect(document.querySelector('.tool-diff-viewport')?.classList.contains('overflow-auto')).toBe(
    true,
  );
});

test('retained navigation calls the latest committed host callbacks and removes withdrawn operations', async () => {
  const calls: string[] = [];
  const workspaces: SessionPageProps['workspaces'] = [
    {
      id: 'w',
      label: 'Workspace',
      state: 'loaded',
      sessionCount: 2,
      sessions: [
        { sessionId: 'a', displayName: 'Session A', status: 'idle' },
        { sessionId: 'b', displayName: 'Session B', status: 'idle' },
      ],
    },
  ];
  const present = (revision: number) =>
    render({
      workspaces,
      selected: 'a',
      onOpen: (id) => calls.push(`${revision}:open:${id}`),
      actions: {
        newSession: () => calls.push(`${revision}:new`),
        newWorkspaceSession: (id) => calls.push(`${revision}:workspace:${id}`),
      },
    });
  await present(1);
  const other = document.querySelector<HTMLButtonElement>('[aria-label="Session B"]')!;
  const create = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === '新对话',
  )!;
  const workspaceCreate = document.querySelector<HTMLButtonElement>(
    '[aria-label="在 Workspace 中新建对话"]',
  )!;
  await act(() => {
    other.click();
    create.click();
    workspaceCreate.click();
  });
  expect(calls).toEqual(['1:open:b', '1:new', '1:workspace:w']);
  await present(2);
  expect(document.querySelector('[aria-label="Session B"]')).toBe(other);
  expect(document.querySelector('[aria-label="在 Workspace 中新建对话"]')).toBe(workspaceCreate);
  await act(() => {
    other.click();
    create.click();
    workspaceCreate.click();
  });
  expect(calls.slice(3)).toEqual(['2:open:b', '2:new', '2:workspace:w']);
  await render({ workspaces, selected: 'a', actions: {} });
  expect(document.querySelector('[aria-label="在 Workspace 中新建对话"]')).toBeNull();
  expect(
    [...document.querySelectorAll('button')].some((button) => button.textContent === '新对话'),
  ).toBe(false);
  expect(other.disabled).toBe(true);
  await act(() => other.click());
  expect(calls).toHaveLength(6);
});
async function click(label: string) {
  const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button).not.toBeNull();
  await act(() => button!.click());
}
function expectDesktopSidebar(open: boolean) {
  const navigation = document.querySelector('#navigation .collapsible-sidebar-content');
  expect(navigation).not.toBeNull();
  expect(navigation!.getAttribute('aria-hidden')).toBe(String(!open));
  expect(navigation!.hasAttribute('inert')).toBe(!open);
  expect(document.querySelector('.kite-client')!.classList.contains('sidebar-visible')).toBe(open);
  const toggles = document.querySelectorAll<HTMLButtonElement>('.sidebar-toggle');
  expect(toggles).toHaveLength(1);
  expect(toggles[0]!.getAttribute('aria-label')).toBe(open ? '收起侧栏' : '展开侧栏');
  expect(toggles[0]!.getAttribute('aria-expanded')).toBe(String(open));
  expect(toggles[0]!.closest('[inert]')).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
}

test('empty Native notice fragments preserve the full-height surface and visible notices precede it', async () => {
  const overlaySelector =
    '.client-main-panel[data-header-overlay]:has(> main > .session-body:first-child)';
  await render({ notices: <>{false && <p>hidden</p>}</> });
  expect(document.querySelector(overlaySelector)).not.toBeNull();
  const header = document.querySelector('.session-header')!;
  const footer = document.querySelector('.conversation-footer')!;
  expect(TestResizeObserver.observed.has(header)).toBe(true);
  expect(TestResizeObserver.observed.has(footer)).toBe(true);

  await render({
    notices: (
      <>
        <p role="alert">可见提示</p>
      </>
    ),
  });
  expect(document.querySelector(overlaySelector)).toBeNull();
  await render({ notices: <>{null}</>, workbench: true });
  expect(document.querySelector(overlaySelector)).toBeNull();
  expect(TestResizeObserver.observed.has(footer)).toBe(false);
  await render({ notices: <>{null}</> });
  expect(document.querySelector(overlaySelector)).not.toBeNull();
  const returnedFooter = document.querySelector('.conversation-footer')!;
  expect(TestResizeObserver.observed.has(returnedFooter)).toBe(true);
  await act(() => root!.unmount());
  root = undefined;
  expect(TestResizeObserver.observed.has(header)).toBe(false);
  expect(TestResizeObserver.observed.has(returnedFooter)).toBe(false);
});

test('sidebar selection follows the visible page without highlighting a retained conversation', async () => {
  const shared: Partial<SessionPageProps> = {
    workspaces: [
      {
        id: 'w',
        label: '工作区',
        state: 'loaded',
        sessionCount: 1,
        sessions: [{ sessionId: 's', displayName: '已有会话', status: 'idle' }],
      },
      { id: 'other', label: '另一空间', state: 'loaded', sessionCount: 0, sessions: [] },
    ],
    selected: 's',
    onOpen: () => {},
    actions: { newSession: () => {}, scheduledTasks: () => {}, workbench: () => {} },
  };
  const newConversation = {
    projects: [
      { path: 'w', label: '工作区' },
      { path: 'other', label: '另一空间' },
    ],
    workspace: '',
    busy: false,
    onProject: () => {},
    onAddProject: () => {},
    onBranch: () => {},
    onRefreshBranch: () => {},
  };
  const pages: { label: string; props: Partial<SessionPageProps> }[] = [
    { label: '已有会话', props: {} },
    {
      label: '新对话',
      props: {
        newConversation,
      },
    },
    { label: '工作区', props: { newConversation: { ...newConversation, workspace: 'w' } } },
    { label: '另一空间', props: { newConversation: { ...newConversation, workspace: 'other' } } },
    {
      label: '工作区',
      props: { newConversation: { ...newConversation, workspace: 'w', busy: true } },
    },
    { label: '新对话', props: { newConversation: { ...newConversation, workspace: 'removed' } } },
    { label: '新对话', props: { newConversation } },
    {
      label: '定时任务',
      props: {
        newConversation: { ...newConversation, workspace: 'w' },
        scheduledTasks: { tasks: [], workspaces: shared.workspaces! },
      },
    },
    { label: '工作台', props: { workbench: true } },
    { label: '已有会话', props: {} },
  ];
  for (const page of pages) {
    await render({ ...shared, ...page.props });
    const current = document.querySelectorAll('.sidebar [aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]!.textContent).toBe(page.label);
    if (page.props.scheduledTasks) {
      const paths = (icon: Element) =>
        Array.from(icon.querySelectorAll('path'), (path) => path.getAttribute('d'));
      const emptyIcon = paths(document.querySelector('.scheduled-empty-icon svg')!);
      expect(emptyIcon.length).toBeGreaterThan(0);
      expect(paths(current[0]!.querySelector('svg')!)).toEqual(emptyIcon);
    }
    const flatAction = ['新对话', '定时任务', '工作台'].includes(page.label);
    expect(current[0]!.classList.contains('sidebar-navigation-action')).toBe(flatAction);
    if (flatAction) {
      expect(current[0]!.getAttribute('data-variant')).toBe('plain');
      expect(current[0]!.classList.contains('transition-none')).toBe(true);
      expect(current[0]!.className).not.toContain('hover:');
    }
    expect(Boolean(current[0]!.closest('.selected'))).toBe(!flatAction);
    const highlighted = [...document.querySelectorAll('.sidebar .selected')];
    expect(highlighted.length > 0).toBe(!flatAction);
    expect(highlighted.every((element) => element.contains(current[0]!))).toBe(true);
  }
});

test('workspace removal is only selected through More, respects busy state and keeps its workspace identity', async () => {
  const removed: string[] = [];
  const props: Partial<SessionPageProps> = {
    workspaces: [
      { id: 'w', label: '工作区', state: 'loaded', sessionCount: 0, sessions: [] },
      { id: 'other', label: '另一空间', state: 'loaded', sessionCount: 0, sessions: [] },
    ],
    actions: { newWorkspaceSession: () => {}, removeWorkspace: (id) => removed.push(id) },
  };
  const openMenu = async (label: string) => {
    const trigger = document.querySelector<HTMLButtonElement>(`[aria-label="${label} 更多操作"]`)!;
    await act(() => {
      trigger.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return trigger;
  };
  const dismissMenu = async () => {
    const trigger = document.querySelector<HTMLButtonElement>('.space-more[data-state="open"]')!;
    const heading = trigger.closest('.space-heading')!;
    let restoredFocus = 0;
    const observeFocus = () => restoredFocus++;
    trigger.addEventListener('focus', observeFocus);
    await act(async () => {
      document.querySelector('[role="menu"]')!.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    trigger.removeEventListener('focus', observeFocus);
    expect(trigger.getAttribute('data-state')).toBe('closed');
    expect(restoredFocus).toBe(0);
    expect(heading.contains(document.activeElement)).toBe(false);
    expect(heading.hasAttribute('data-menu-active')).toBe(false);
  };
  await render(props);
  expect(document.querySelector('.space-heading .space-remove')).toBeNull();
  await act(() => {
    document.querySelector<HTMLButtonElement>('[aria-label="工作区 更多操作"]')!.focus();
  });
  expect(document.querySelector('[data-slot="tooltip-content"]') !== null).toBe(true);
  const trigger = await openMenu('工作区');
  expect(trigger.getAttribute('data-state')).toBe('open');
  expect(document.querySelector('[data-slot="tooltip-content"]') === null).toBe(true);
  expect(document.querySelector('[role="menuitem"][aria-label="移除 工作区"]')).not.toBeNull();
  expect(removed).toEqual([]);
  await render({ ...props, mutationBusy: true });
  const item = document.querySelector<HTMLElement>('[role="menuitem"][aria-label="移除 工作区"]')!;
  expect(trigger.disabled).toBe(true);
  expect(item.getAttribute('aria-disabled')).toBe('true');
  await act(() => item.click());
  expect(removed).toEqual([]);
  await dismissMenu();
  expect(document.querySelector('[role="menu"]') === null).toBe(true);
  await render(props);
  await act(() => trigger.focus());
  await openMenu('工作区');
  await dismissMenu();
  expect(document.activeElement === trigger).toBe(false);
  expect(document.querySelector('[data-slot="tooltip-content"]') === null).toBe(true);
  const heading = trigger.closest('.space-heading')!;
  const edit = heading.querySelector('.space-new-session');
  await openMenu('工作区');
  await act(async () => {
    document.body.dispatchEvent(
      new dom.window.PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerType: 'mouse',
        button: 0,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.querySelector('[role="menu"]') === null).toBe(true);
  expect(heading.hasAttribute('data-menu-active')).toBe(false);
  expect(heading.contains(document.activeElement)).toBe(false);
  expect(heading.querySelector('.space-new-session') === edit).toBe(true);
  expect(heading.querySelector('.space-more') === trigger).toBe(true);
  expect(document.querySelector('[data-slot="tooltip-content"]') === null).toBe(true);
  expect(removed).toEqual([]);
  const movePointer = () =>
    act(async () => {
      trigger.dispatchEvent(
        new dom.window.PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
      );
      await new Promise((resolve) => setTimeout(resolve, 550));
    });
  await movePointer();
  expect(document.querySelector('[data-slot="tooltip-content"]') === null).toBe(true);
  await act(() => {
    heading.dispatchEvent(
      new dom.window.PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
    );
    document.body.dispatchEvent(
      new dom.window.PointerEvent('pointerout', { bubbles: true, relatedTarget: heading }),
    );
  });
  await movePointer();
  expect(document.querySelector('[data-slot="tooltip-content"]') !== null).toBe(true);
  await openMenu('另一空间');
  await act(async () => {
    const item = document.querySelector<HTMLElement>(
      '[role="menuitem"][aria-label="移除 另一空间"]',
    )!;
    item.dispatchEvent(
      new dom.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }),
    );
    item.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(removed).toEqual(['other']);
  expect(document.querySelector('[role="menu"]') === null).toBe(true);
});

test('resizing across the old narrow breakpoint keeps the open sidebar and content mounted', async () => {
  await render();
  const navigation = document.querySelector('#navigation');
  const conversation = document.querySelector('.conversation-container');
  expectDesktopSidebar(true);
  for (let cycle = 0; cycle < 3; cycle++) {
    for (const narrow of [true, false]) {
      await resize(narrow);
      expectDesktopSidebar(true);
      expect(document.querySelector('#navigation')).toBe(navigation);
      expect(document.querySelector('.conversation-container')).toBe(conversation);
    }
  }
});

test('only the toggle changes sidebar visibility across window widths', async () => {
  await render();
  await click('收起侧栏');
  expectDesktopSidebar(false);
  await resize(true);
  expectDesktopSidebar(false);
  await click('展开侧栏');
  expectDesktopSidebar(true);
  await resize(false);
  expectDesktopSidebar(true);
  await resize(true);
  await click('收起侧栏');
  expectDesktopSidebar(false);
  await resize(false);
  expectDesktopSidebar(false);
});

test('a narrow startup keeps navigation open; selection, new chat and Escape do not close it', async () => {
  viewport.matches = true;
  let selected: string | undefined;
  let created = 0;
  await render({
    workspaces: [
      {
        id: 'w',
        label: '工作区',
        state: 'loaded',
        sessionCount: 1,
        sessions: [{ sessionId: 'other', displayName: '已有会话', status: 'idle' }],
      },
    ],
    onOpen: (id) => {
      selected = id;
    },
    actions: {
      newSession: () => {
        created++;
      },
    },
  });
  expectDesktopSidebar(true);
  await click('已有会话');
  expect(selected).toBe('other');
  expectDesktopSidebar(true);
  const newSession = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === '新对话',
  )!;
  await act(() => newSession.click());
  expect(created).toBe(1);
  await act(() => window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' })));
  expectDesktopSidebar(true);
  await resize(false);
  expectDesktopSidebar(true);
});

test('the title toggle and sidebar state change in the panel animation frame without replacing the title', async () => {
  await render();
  const group = document.querySelector<HTMLElement>('.client-panels')!;
  Object.defineProperty(group, 'offsetWidth', { configurable: true, value: 1000 });
  group.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 1000, 800);
  const title = document.querySelector('.session-header .breadcrumb strong');
  const frames = new Map<number, FrameRequestCallback>();
  let id = 10000;
  const queue = (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  };
  const cancel = (frame: number) => {
    frames.delete(frame);
  };
  const original = [
    globalThis.requestAnimationFrame,
    globalThis.cancelAnimationFrame,
    dom.window.requestAnimationFrame,
    dom.window.cancelAnimationFrame,
  ] as const;
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame = queue;
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame = cancel;
  const flush = () =>
    act(() => {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(0);
    });
  try {
    const control = document.querySelector<HTMLButtonElement>('.sidebar-toggle')!;
    control.focus();
    await click('收起侧栏');
    expectDesktopSidebar(true);
    await flush();
    expectDesktopSidebar(false);
    expect(document.querySelector('.session-header .breadcrumb strong')).toBe(title);
    expect(group.dataset.animateWidth).toBe('true');
    expect(document.querySelector('.sidebar-toggle')).toBe(control);
    expect(document.activeElement).toBe(control);
    await click('展开侧栏');
    expectDesktopSidebar(false);
    await flush();
    expectDesktopSidebar(true);
    expect(document.querySelector('.session-header .breadcrumb strong')).toBe(title);
    expect(document.querySelector('.sidebar-toggle')).toBe(control);
    expect(document.activeElement).toBe(control);
  } finally {
    await act(() => root?.unmount());
    root = undefined;
    [
      globalThis.requestAnimationFrame,
      globalThis.cancelAnimationFrame,
      dom.window.requestAnimationFrame,
      dom.window.cancelAnimationFrame,
    ] = original;
  }
});

test('window resize leaves the fixed scrollbar probe alone while a track change realigns the footer', async () => {
  await render({});
  const view = document.querySelector<HTMLElement>('.session-view')!;
  const probe = view.querySelector<HTMLElement>('.conversation-scrollbar-probe')!;
  let width = 100;
  let clientWidth = 92;
  let measured = 0;
  Object.defineProperties(probe, {
    offsetWidth: {
      get() {
        measured++;
        return width;
      },
    },
    clientWidth: { get: () => clientWidth },
  });
  const trackChanged = TestResizeObserver.observed.get(probe)!;
  const gutter = () => view.style.getPropertyValue('--conversation-scrollbar-width');
  await act(() => trackChanged([], {} as ResizeObserver));
  expect(gutter()).toBe('8px');

  const beforeResize = measured;
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(view.querySelector('.conversation-scrollbar-probe')).toBe(probe);
  expect(measured).toBe(beforeResize);
  expect(gutter()).toBe('8px');

  width = 0;
  await act(() => trackChanged([], {} as ResizeObserver));
  expect(gutter()).toBe('8px');
  width = 100;
  clientWidth = 100;
  await act(() => trackChanged([], {} as ResizeObserver));
  expect(gutter()).toBe('0px');
});

test('the summary uses the undivided main width to dock and respects manual toggles', async () => {
  const originalRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
  let width = 1140;
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains('client-main-panel'))
      return new dom.window.DOMRect(0, 0, width, 800);
    if (this.classList.contains('session-view')) {
      const panel = this.closest<HTMLElement>('.client-main-panel')!;
      const docked = panel.dataset.environmentMode === 'docked';
      const summaryWidth = Number.parseFloat(panel.style.getPropertyValue('--environment-width'));
      return new dom.window.DOMRect(0, 48, width - (docked ? summaryWidth : 0), 752);
    }
    return originalRect.call(this);
  };
  const card =
    (text: string): SessionPageProps['environmentInformation'] =>
    (_openChanges, closeButton) => (
      <aside className="environment-information">
        {text}
        {closeButton}
      </aside>
    );
  const summaryClose = () => document.querySelector('[aria-label="关闭会话摘要"]');
  const sessionView = () => document.querySelector<HTMLElement>('.session-view')!;
  const resizePanel = async (nextWidth: number) => {
    width = nextWidth;
    await act(() => {
      const element = document.querySelector<HTMLElement>('.client-main-panel')!;
      TestResizeObserver.observed.get(element)!(
        [
          { target: element, borderBoxSize: [{ inlineSize: width, blockSize: 800 }] },
        ] as unknown as ResizeObserverEntry[],
        {} as ResizeObserver,
      );
    });
  };
  try {
    await render({ environmentInformation: card('') });
    const panel = document.querySelector<HTMLElement>('.client-main-panel')!;
    expect(panel.dataset.environmentMode).toBe('docked');
    expect(summaryClose()).not.toBeNull();
    expect(panel.style.getPropertyValue('--environment-width')).toBe('320px');
    const originalCard = document.querySelector('.environment-information');
    await render({ environmentInformation: card('已读取会话摘要') });
    expect(document.querySelector('.environment-information')).toBe(originalCard);
    expect(panel.dataset.environmentMode).toBe('docked');

    await resizePanel(1140);
    expect(panel.dataset.environmentMode).toBe('docked');
    expect(sessionView().getBoundingClientRect().width).toBe(820);

    await resizePanel(1139);
    expect(panel.dataset.environmentMode).toBe('overlay');
    expect(document.querySelector('.environment-information')).toBe(originalCard);
    expect(sessionView().getBoundingClientRect().width).toBe(1139);
    await resizePanel(1140);
    expect(panel.dataset.environmentMode).toBe('docked');
    await resizePanel(1000);
    expect(panel.dataset.environmentMode).toBe('overlay');
    expect(panel.style.getPropertyValue('--environment-overlay-block-start')).toBe('48px');
    expect(summaryClose()).toBeNull();
    await click('隐藏会话摘要');
    expect(panel.dataset.environmentMode).toBe('closed');
    await render({ readingKey: 'other-session', environmentInformation: card('另一会话摘要') });
    await resizePanel(1140);
    expect(panel.dataset.environmentMode).toBe('closed');
    await click('显示会话摘要');
    expect(panel.dataset.environmentMode).toBe('docked');
    await render({ readingKey: 'original-session', environmentInformation: card('原会话摘要') });
    expect(panel.dataset.environmentMode).toBe('docked');

    await resizePanel(1000);
    expect(panel.dataset.environmentMode).toBe('overlay');
    await act(() => document.querySelector<HTMLElement>('.environment-information')!.click());
    expect(panel.dataset.environmentMode).toBe('overlay');
    const outside = document.createElement('button');
    document.body.append(outside);
    let outsideClicks = 0;
    outside.addEventListener('click', () => outsideClicks++);
    await act(() => outside.click());
    expect(outsideClicks).toBe(1);
    expect(panel.dataset.environmentMode).toBe('overlay');
    expect(document.querySelector('.environment-information')).not.toBeNull();
    await click('隐藏会话摘要');
    expect(panel.dataset.environmentMode).toBe('closed');
    await click('显示会话摘要');
    expect(panel.dataset.environmentMode).toBe('overlay');
    await resizePanel(1140);
    await act(() => outside.click());
    expect(panel.dataset.environmentMode).toBe('docked');
    await click('关闭会话摘要');
    expect(panel.dataset.environmentMode).toBe('closed');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('显示会话摘要');
    outside.remove();
    await act(() => root!.unmount());
    root = undefined;
    await render({ environmentInformation: card('关闭后重开窗口') });
    expect(document.querySelector<HTMLElement>('.client-main-panel')?.dataset.environmentMode).toBe(
      'closed',
    );
    await click('显示会话摘要');
    await act(() => root!.unmount());
    root = undefined;
    await render({ environmentInformation: card('显示后重开窗口') });
    expect(document.querySelector<HTMLElement>('.client-main-panel')?.dataset.environmentMode).toBe(
      'docked',
    );
  } finally {
    dom.window.HTMLElement.prototype.getBoundingClientRect = originalRect;
  }
});

test('the overlay summary ends at the actual composer top as the composer changes height', async () => {
  const props = {
    environmentInformation: <aside className="environment-information">会话摘要</aside>,
    interaction: <div>Interaction above the composer</div>,
    interactionHidesPrompt: false,
    composer: { draft: '', onChange() {}, active: false, stopping: false, disabled: false },
  } satisfies Partial<SessionPageProps>;
  await render(props);
  const panel = document.querySelector<HTMLElement>('.client-main-panel')!;
  expect(panel.dataset.environmentMode).toBe('overlay');
  const footer = panel.querySelector<HTMLElement>('.conversation-footer')!;
  const composer = footer.querySelector<HTMLFormElement>('form.composer')!;
  const inset = () => panel.style.getPropertyValue('--conversation-composer-top-inset');
  let height = 112;
  footer.getBoundingClientRect = () => new DOMRect(0, 500, 800, 300);
  composer.getBoundingClientRect = () => new DOMRect(0, 776 - height, 740, height);

  const resize = TestResizeObserver.observed.get(composer)!;
  await act(() => resize([], {} as ResizeObserver));
  expect(inset()).toBe('136px');
  expect(panel.style.getPropertyValue('--conversation-footer-height')).toBe('300px');
  height = 200;
  await act(() => resize([], {} as ResizeObserver));
  expect(inset()).toBe('224px');

  await render({ ...props, composer: { ...props.composer, promptHidden: true } });
  expect(inset()).toBe('');
  expect(TestResizeObserver.observed.has(composer)).toBe(false);
});

test('the shared welcome layout floats a supplied summary until both columns fit', async () => {
  const originalRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
  let width = 1200;
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.matches('.client-main-panel, .session-view'))
      return new dom.window.DOMRect(0, 0, width, 800);
    return originalRect.call(this);
  };
  try {
    for (width of [390, 1092, 1200, 1235, 1236, 1800]) {
      await render({
        readingKey: 'new-conversation',
        selected: undefined,
        composer: { draft: '', onChange() {}, active: false, stopping: false, disabled: false },
        newConversation: {
          projects: [],
          workspace: '',
          busy: false,
          onProject: () => {},
          onAddProject: () => {},
          onBranch: () => {},
          onRefreshBranch: () => {},
        },
        environmentInformation: <aside className="environment-information">会话摘要</aside>,
      });
      const panel = document.querySelector<HTMLElement>('.client-main-panel')!;
      expect(panel.dataset.environmentMode).toBe(width >= 1236 ? 'docked' : 'overlay');
      expect(panel.querySelector('.session-header')).toBeNull();
      expect(panel.style.getPropertyValue('--session-header-height')).toBe('0px');
      await act(() => root!.unmount());
      root = undefined;
    }
  } finally {
    dom.window.HTMLElement.prototype.getBoundingClientRect = originalRect;
  }
});
