import { afterAll, expect, mock, test } from 'bun:test';
import { Folder01Icon, Folder02Icon } from '@hugeicons/core-free-icons';
import { JSDOM } from 'jsdom';
import { act, type ComponentProps } from 'react';
import type { DirectoryProps, PageActions } from '../../src/desktop/Sidebar';
import type { SidebarContextMenuRequest } from '../../src/desktop/sidebar-menu';
import type { WorkspaceSummary } from '../../src/desktop/types';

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
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  ResizeObserver: ResizeObserverStub,
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
};
Object.assign(dom.window, { ResizeObserver: ResizeObserverStub });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries(globals)) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const hugeicons = await import('@hugeicons/react');
const OriginalIcon = hugeicons.HugeiconsIcon;
let headerRenders = 0;
// Preserve the actual icon renderer while counting the folder render owned only
// by each Workspace header. No component internals or React Fiber are inspected.
mock.module('@hugeicons/react', () => ({
  ...hugeicons,
  HugeiconsIcon: (props: ComponentProps<typeof OriginalIcon>) => {
    if (props.icon === Folder01Icon || props.icon === Folder02Icon) headerRenders++;
    return <OriginalIcon {...props} />;
  },
}));
const { createRoot } = await import('react-dom/client');
const { Sidebar } = await import('../../src/desktop/Sidebar');
const { SidebarContextMenuHost } = await import('../../src/desktop/sidebar-menu');
const { ErrorFeedbackContext } = await import('../../src/desktop/error-feedback');
afterAll(() => {
  mock.restore();
  dom.window.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function fixture(showMenu?: (request: SidebarContextMenuRequest) => Promise<number | null>) {
  const host = document.getElementById('root')!;
  const root = createRoot(host);
  const rowReads = new Map<string, number>();
  const calls: string[] = [];
  const report = (message: string) => calls.push(`error:${message}`);
  const session = (id: string, pendingInteractions = 0) => ({
    sessionId: id,
    status: 'idle',
    pendingInteractions,
    get displayName() {
      rowReads.set(id, (rowReads.get(id) ?? 0) + 1);
      return `Session ${id}`;
    },
  });
  let workspaces: WorkspaceSummary[] = ['a', 'b', 'c'].map((id) => ({
    id,
    label: `Workspace ${id}`,
    state: 'loaded',
    sessionCount: 5,
    sessions: Array.from({ length: 5 }, (_, index) => session(`${id}${index}`)),
  }));
  const defaultOpen = (id: string) => calls.push(`open:${id}`);
  const props: DirectoryProps & { actions: PageActions; connectionLabel: string } = {
    workspaces,
    actions: {},
    connectionLabel: '',
    selected: 'a0',
    onOpen: defaultOpen,
  };
  return {
    host,
    calls,
    rowReads,
    row: (id: string) => host.querySelector<HTMLButtonElement>(`[aria-label="Session ${id}"]`)!,
    reset() {
      headerRenders = 0;
      rowReads.clear();
    },
    changePending(id: string) {
      workspaces = workspaces.map((workspace) =>
        workspace.sessions.some((entry) => entry.sessionId === id)
          ? {
              ...workspace,
              sessions: workspace.sessions.map((entry) =>
                entry.sessionId === id ? session(id, 2) : entry,
              ),
            }
          : workspace,
      );
      props.workspaces = workspaces;
    },
    changeSession(id: string, updates: Partial<WorkspaceSummary['sessions'][number]>) {
      workspaces = workspaces.map((workspace) =>
        workspace.sessions.some((entry) => entry.sessionId === id)
          ? {
              ...workspace,
              sessions: workspace.sessions.map((entry) =>
                entry.sessionId === id ? { ...entry, ...updates } : entry,
              ),
            }
          : workspace,
      );
      props.workspaces = workspaces;
    },
    async render(updates: Partial<typeof props> = {}) {
      Object.assign(props, updates);
      await act(async () =>
        root.render(
          <SidebarContextMenuHost value={showMenu}>
            <ErrorFeedbackContext value={report}>
              <Sidebar {...props} />
            </ErrorFeedbackContext>
          </SidebarContextMenuHost>,
        ),
      );
    },
    async close() {
      await act(async () => root.unmount());
    },
  };
}

test('overlapping first sends keep their order across an older reply until their own replies finish', async () => {
  const f = await fixture();
  const order = () =>
    Array.from(f.host.querySelectorAll('.session-row'))
      .map((row) => row.getAttribute('aria-label'))
      .filter((name) => name?.startsWith('Session a'));
  try {
    for (const [id, sentAt] of [
      ['a1', 1000],
      ['a2', 2000],
    ] as const)
      f.changeSession(id, {
        pendingFirstSend: true,
        localFirstSort: { sentAt, earlierSessions: new Set(['a0']) },
      });
    f.changeSession('a0', { updatedAt: new Date(3000).toISOString() });
    await f.render();
    expect(order().slice(0, 3)).toEqual(['Session a2', 'Session a1', 'Session a0']);
    f.changeSession('a3', { updatedAt: new Date(4000).toISOString() });
    await f.render();
    expect(order().slice(0, 4)).toEqual(['Session a3', 'Session a2', 'Session a1', 'Session a0']);
    f.changeSession('a1', { pendingFirstSend: false, updatedAt: new Date(1500).toISOString() });
    f.changeSession('a2', { pendingFirstSend: false, updatedAt: new Date(2200).toISOString() });
    await f.render();
    expect(order().slice(0, 4)).toEqual(['Session a3', 'Session a2', 'Session a1', 'Session a0']);
    f.changeSession('a1', { localFirstSort: undefined });
    await f.render();
    expect(order().slice(0, 4)).toEqual(['Session a3', 'Session a2', 'Session a0', 'Session a1']);
  } finally {
    await f.close();
  }
});

test('confirmed organization displays each session once in top-level pin, section or project order', async () => {
  const f = await fixture();
  const sections = [
    { id: 'review', name: '待复查' },
    { id: 'shipped', name: '已交付' },
  ];
  f.changeSession('a0', { sectionId: 'review', pinned: true, hasUnreadTurn: true });
  f.changeSession('a1', { sectionId: 'review' });
  f.changeSession('b0', { sectionId: 'review' });
  f.changeSession('b1', { sectionId: 'review', pinned: true, pendingFirstSend: true });
  f.changeSession('b2', { sectionId: 'unknown' });
  const groups = () =>
    Array.from(f.host.querySelectorAll('.workspace-directory-content > section')).map((group) =>
      group.getAttribute('aria-label'),
    );
  const groupOf = (id: string) =>
    f.row(id).closest('section.sidebar-organization-group')?.getAttribute('aria-label');
  try {
    await f.render();
    const source = f.row('a0');
    const unaffected = f.row('b2');
    expect(source.parentElement?.querySelector('.session-pin-action')).toBeNull();

    await f.render({
      actions: { sessionSections: sections, sessionMenu: { permanentDelete: true } },
    });
    expect(groups()).toEqual(['置顶', '待复查', '已交付', '项目']);
    expect(groupOf('a0')).toBe('置顶');
    expect(groupOf('a1')).toBe('待复查');
    expect(groupOf('b0')).toBe('待复查');
    expect(groupOf('b1')).toBe('项目');
    expect(groupOf('b2')).toBe('项目');
    expect(f.row('b2')).toBe(unaffected);
    expect(f.row('b1').disabled).toBe(true);
    expect(f.row('a0').getAttribute('aria-current')).toBe('page');
    expect(f.row('a0').getAttribute('aria-description')).toContain('未读');
    expect(
      f.row('a0').parentElement?.querySelector('button[aria-label="取消置顶 Session a0"]'),
    ).not.toBeNull();
    expect(f.host.querySelectorAll('.session-row[aria-current="page"]')).toHaveLength(1);
    expect(f.host.querySelectorAll('.session-heading[data-session-id="a0"]')).toHaveLength(1);

    for (const [group, session] of [
      ['置顶', 'a0'],
      ['待复查', 'a1'],
      ['项目', 'b2'],
    ] as const) {
      const toggle = f.host.querySelector<HTMLButtonElement>(
        `section[aria-label="${group}"] .session-section-toggle`,
      )!;
      const sessionRow = f.row(session);
      const content = document.getElementById(toggle.getAttribute('aria-controls')!);
      expect(content?.contains(sessionRow)).toBe(true);
      await act(() => toggle.click());
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(sessionRow.closest('[inert]')).toBe(content);
      await act(() => toggle.click());
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(sessionRow.closest('[inert]')).toBeNull();
      expect(f.row(session)).toBe(sessionRow);
    }
    await act(() => {
      f.row('a1').focus();
      f.row('a1').dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(f.row('b0'));

    f.changeSession('a0', { pinned: false });
    await f.render();
    expect(groups()).toEqual(['待复查', '已交付', '项目']);
    expect(groupOf('a0')).toBe('待复查');
    expect(f.row('a0').getAttribute('aria-current')).toBe('page');
    expect(f.host.querySelectorAll('.session-heading[data-session-id="a0"]')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('right-click and keyboard context requests act on their own row and await the host layout', async () => {
  const f = await fixture();
  const actions: PageActions = {
    manageSession: (id, kind) => f.calls.push(`${kind}:${id}`),
    sessionMenu: {
      setPinned: (id, pinned) => f.calls.push(`pin:${id}:${pinned}`),
      setUnread: (id, unread) => f.calls.push(`unread:${id}:${unread}`),
      permanentDelete: true,
    },
    sessionSections: [],
  };
  const menu = () => document.querySelector('[role="menu"]');
  const contextClick = (row: HTMLButtonElement) =>
    row.dispatchEvent(
      new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
    );
  const openWithKeyboard = (row: HTMLButtonElement) => {
    row.focus();
    row.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { bubbles: true, shiftKey: true, key: 'F10' }),
    );
  };
  const select = (text: string) =>
    Array.from(menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((item) => item.textContent?.trim() === text)!
      .click();
  try {
    await f.render({ actions, selected: 'a0' });
    const target = f.row('a3');
    await act(() => {
      expect(contextClick(target)).toBe(false);
    });
    expect(menu()?.getAttribute('aria-label')).toBe('Session a3 更多操作');
    expect(
      Array.from(menu()!.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent),
    ).toEqual(['重命名', '置顶', '标记为未读', '永久删除']);
    expect(menu()!.querySelectorAll('[role="menuitem"] svg')).toHaveLength(4);
    await act(() => select('置顶'));
    expect(f.calls).toEqual(['pin:a3:true']);
    expect(f.row('a3')).toBe(target);
    expect(f.host.querySelector('[aria-label="置顶"]')).toBeNull();
    expect(f.row('a0').getAttribute('aria-current')).toBe('page');

    f.changeSession('a3', { pinned: true, hasUnreadTurn: true });
    await f.render();
    expect(f.row('a3').closest('[aria-label="置顶"]')).not.toBeNull();
    expect(document.activeElement).toBe(f.row('a3'));
    await act(() => openWithKeyboard(f.row('a3')));
    await act(() => select('标记为已读'));
    expect(f.calls).toEqual(['pin:a3:true', 'unread:a3:false']);
    expect(f.row('a3').querySelector('[aria-label="未读"]')).not.toBeNull();

    await f.render({ actions: { ...actions, pendingSessionMutationIds: new Set(['a3']) } });
    await act(() => {
      contextClick(f.row('a3'));
      openWithKeyboard(f.row('a3'));
    });
    expect(menu()).toBeNull();
    expect(f.row('a3').disabled).toBe(false);
    expect(f.row('a3').getAttribute('aria-keyshortcuts')).toBeNull();
    const unpin = f
      .row('a3')
      .parentElement?.querySelector<HTMLButtonElement>('.session-pin-action');
    expect(unpin?.disabled).toBe(true);
  } finally {
    await f.close();
  }
});

test('native sidebar choices retain their original target across refresh, cancellation and retry', async () => {
  const menus: SidebarContextMenuRequest[] = [];
  let reply = Promise.withResolvers<number | null>();
  const f = await fixture((request) => {
    menus.push(request);
    reply = Promise.withResolvers<number | null>();
    return reply.promise;
  });
  const sections = [
    { id: 'a', name: '同名' },
    { id: 'b', name: '同名' },
  ];
  const actions: PageActions = {
    sessionSections: sections,
    manageSession: (id, action) => f.calls.push(`${id}:${action}`),
    sessionMenu: {
      moveToSection: (id, section) => f.calls.push(`${id}:move:${section}`),
      setUnread: (id, value) => f.calls.push(`${id}:unread:${value}`),
    },
  };
  const open = async () => {
    await act(() => {
      f.row('a3').dispatchEvent(
        new dom.window.MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 83,
          clientY: 123,
        }),
      );
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    return menus.at(-1)!;
  };
  const choose = async (index: number | null) => {
    await act(async () => reply.resolve(index));
  };
  try {
    await f.render({ actions });
    const first = await open();
    expect(first.sectionMenu).toEqual({ label: '分区', start: 3, count: 2 });
    expect(first.x).toBe(83);
    expect(first.y).toBe(123);
    expect(first.items.map((item) => item?.label ?? null)).toEqual([
      '重命名',
      '标记为未读',
      null,
      '移动到「同名」',
      '移动到「同名」',
      null,
      '删除',
    ]);
    expect(first.items.map((item) => item?.icon ?? null)).toEqual([
      'edit',
      'unread',
      null,
      'section',
      'section',
      null,
      'trash',
    ]);
    expect(
      first.items.every(
        (item) =>
          !item ||
          Object.keys(item).every((key) => ['label', 'icon', 'checked', 'disabled'].includes(key)),
      ),
    ).toBe(true);
    await f.render({ actions: { ...actions, sessionSections: [...sections].reverse() } });
    await choose(4);
    expect(f.calls).toEqual(['a3:move:b']);
    await open();
    f.changeSession('a3', { hasUnreadTurn: true });
    await f.render();
    await choose(1);
    expect((await open()).items[1]?.icon).toBe('read');
    await f.render({ actions: { ...actions, pendingSessionMutationIds: new Set(['a3']) } });
    await f.render({ actions });
    await choose(6);
    await open();
    await choose(null);
    await open();
    await choose(2);
    expect(f.calls).toEqual(['a3:move:b']);
    await open();
    await act(async () => reply.reject(Error('internal native failure')));
    expect(f.calls.at(-1)).toBe('error:无法打开菜单，请重试。');
    await open();
    const closing = reply;
    await open();
    expect(reply).not.toBe(closing);
    await act(async () => closing.resolve(6));
    expect(f.calls).toHaveLength(2);
    await choose(0);
    expect(f.calls.at(-1)).toBe('a3:rename');
    expect(f.row('a0').getAttribute('aria-current')).toBe('page');
    await open();
    await f.render({ workspaces: [] });
    await choose(6);
    expect(f.calls).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('session selection renders only the previous and next rows without rebuilding Workspace headers', async () => {
  const f = await fixture();
  try {
    f.reset();
    await f.render();
    expect(headerRenders).toBe(3);
    const originalA = f.row('a0');
    const originalB = f.row('b3');
    f.reset();
    await f.render({ selected: 'a1' });
    expect([...f.rowReads.keys()].sort()).toEqual(['a0', 'a1']);
    expect(headerRenders).toBe(0);
    expect(f.row('a0')).toBe(originalA);
    expect(f.row('a0').getAttribute('aria-current')).toBeNull();
    expect(f.row('a1').getAttribute('aria-current')).toBe('page');
    f.reset();
    await f.render({ selected: 'b3' });
    expect([...f.rowReads.keys()].sort()).toEqual(['a1', 'b3']);
    expect(headerRenders).toBe(0);
    expect(f.row('b3')).toBe(originalB);
    expect(f.row('b3').getAttribute('aria-current')).toBe('page');
    f.changePending('a2');
    f.reset();
    await f.render();
    expect([...f.rowReads.keys()]).toEqual(['a2']);
    expect(headerRenders).toBe(0);
    expect(f.row('a2').getAttribute('aria-description')).toBe('待用户输入');
    expect(f.row('a2').textContent).toContain('待用户输入');
  } finally {
    await f.close();
  }
});

test('row and header memo boundaries preserve current callbacks, keyboard navigation and withdrawn operations', async () => {
  const f = await fixture();
  try {
    await f.render({ actions: { newWorkspaceSession: (id) => f.calls.push(`old-new:${id}`) } });
    const row = f.row('a0');
    const create = f.host.querySelector<HTMLButtonElement>(
      '[aria-label="在 Workspace a 中新建对话"]',
    )!;
    await f.render({
      onOpen: (id) => f.calls.push(`latest:${id}`),
      actions: { newWorkspaceSession: (id) => f.calls.push(`latest-new:${id}`) },
    });
    expect(f.row('a0')).toBe(row);
    expect(f.host.querySelector('[aria-label="在 Workspace a 中新建对话"]')).toBe(create);
    await act(async () => {
      row.focus();
      row.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(f.row('a1'));
    await act(async () => {
      f.row('a1').dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      create.click();
    });
    expect(f.calls).toEqual(['latest:a1', 'latest-new:a']);
    await f.render({ onOpen: undefined, actions: {} });
    expect(row.disabled).toBe(true);
    expect(f.host.querySelector('[aria-label="在 Workspace a 中新建对话"]')).toBeNull();
    await act(async () => row.click());
    expect(f.calls).toEqual(['latest:a1', 'latest-new:a']);
  } finally {
    await f.close();
  }
});

test('worktree preparation hands off to running, input and unread states', async () => {
  const f = await fixture();
  const marker = '[role="img"][aria-label="已创建 Git 工作树"]';
  try {
    await f.render();
    const originalRow = f.row('a0');
    expect(f.host.querySelector(marker)).toBeNull();
    f.changeSession('a0', { worktreePreparation: 'creating' });
    await f.render();
    const spinner = originalRow.querySelector('[data-slot="spinner"]');
    expect(spinner?.getAttribute('aria-label')).toBe('正在创建工作树');
    f.changeSession('a0', { worktreePreparation: undefined, status: 'running' });
    await f.render();
    expect(originalRow.querySelector('[data-slot="spinner"]')).toBe(spinner);
    expect(spinner?.getAttribute('aria-label')).toBe('会话运行中');
    expect(originalRow.querySelector(marker)).toBeNull();

    expect(f.row('a0')).toBe(originalRow);
    expect(originalRow.querySelector('[role="status"]')).not.toBeNull();

    f.changeSession('a0', { status: 'waiting_execution' });
    await f.render({ selected: 'b0' });
    expect(f.row('a0')).toBe(originalRow);
    expect(originalRow.querySelector(marker)).toBeNull();
    f.changeSession('a0', { pendingInteractions: 1, hasUnreadTurn: true });
    await f.render();
    expect(originalRow.textContent).toContain('待用户输入');
    expect(originalRow.querySelector(marker)).toBeNull();
    expect(originalRow.querySelector('.session-unread-dot')).not.toBeNull();
    expect(originalRow.getAttribute('aria-description')).toBe('待用户输入，有新结束的回复');
    f.changeSession('a0', { status: 'completed', pendingInteractions: 0 });
    await f.render();
    expect(originalRow.querySelector('[role="status"]')).toBeNull();
    expect(originalRow.querySelector(marker)).toBeNull();
    await act(() => originalRow.focus());
    expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).not.toContain(
      '已创建 Git 工作树',
    );
  } finally {
    await f.close();
  }
});

test('unread status updates preserve the session row and its keyboard shortcut', async () => {
  const f = await fixture();
  try {
    await f.render({ actions: { manageSession: () => {} } });
    const row = f.row('a0');
    expect(row.getAttribute('aria-keyshortcuts')).toBe('Shift+F10');
    expect(row.parentElement!.querySelectorAll('button')).toHaveLength(1);

    f.changeSession('a0', { hasUnreadTurn: true });
    await f.render();
    expect(f.row('a0')).toBe(row);
    expect(row.querySelector('.session-unread-dot')).not.toBeNull();
    expect(row.getAttribute('aria-keyshortcuts')).toBe('Shift+F10');
    await act(async () => row.click());
    expect(f.calls).toEqual(['open:a0']);

    f.changeSession('a0', { hasUnreadTurn: false });
    await f.render();
    expect(row.querySelector('.session-unread-dot')).toBeNull();
    expect(f.row('a0')).toBe(row);
  } finally {
    await f.close();
  }
});

test('a long directory group keeps bounded rows while scrolling and keyboard focus reaches both ends', async () => {
  const f = await fixture();
  const { prototype } = dom.window.Element;
  const height = Object.getOwnPropertyDescriptor(prototype, 'clientHeight')!;
  const originalBounds = prototype.getBoundingClientRect;
  Object.defineProperty(prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches('[data-slot="scroll-area-viewport"]') ? 340 : height.get!.call(this);
    },
  });
  prototype.getBoundingClientRect = function () {
    const viewport = this.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport && this.matches('.sidebar-navigation-list'))
      return new dom.window.DOMRect(0, -viewport.scrollTop, 260, 500 * 34 - 2);
    return originalBounds.call(this);
  };
  const sessions: WorkspaceSummary['sessions'] = Array.from({ length: 500 }, (_, index) => ({
    sessionId: String(index),
    displayName: `Session ${index}`,
    sectionId: 'long',
    status: 'idle',
    pendingFirstSend: index === 498,
  }));
  const press = (button: HTMLButtonElement, key: string) =>
    button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
  try {
    await f.render({
      workspaces: [{ id: 'a', label: 'Workspace a', state: 'loaded', sessionCount: 500, sessions }],
      selected: '250',
      actions: { sessionSections: [{ id: 'long', name: '长目录' }] },
    });
    const list =
      f.host.querySelector('[aria-label="长目录 会话"]') ??
      f.row('0').closest('.sidebar-navigation-list')!;
    const mounted = () => list.querySelectorAll('.session-heading').length;
    const viewport = list.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    expect(mounted()).toBeLessThan(25);
    expect(f.row('250').getAttribute('aria-current')).toBe('page');
    expect(f.row('499')).toBeNull();
    await act(async () => {
      f.row('0').focus();
      press(f.row('0'), 'End');
    });
    expect(document.activeElement).toBe(f.row('499'));
    await act(async () => press(f.row('499'), 'ArrowUp'));
    expect(document.activeElement).toBe(f.row('497'));
    await act(async () => press(f.row('497'), 'Home'));
    expect(document.activeElement).toBe(f.row('0'));
    const focused = f.row('0');
    await act(async () => {
      viewport.scrollTop = 34 * 320;
      viewport.dispatchEvent(new dom.window.Event('scroll'));
    });
    expect(mounted()).toBeLessThan(28);
    expect(f.row('320')).not.toBeNull();
    expect(f.row('0')).toBe(focused);
    expect(f.row('250').getAttribute('aria-current')).toBe('page');
    await act(async () => f.row('320').click());
    expect(f.calls).toContain('open:320');
  } finally {
    await f.close();
    Object.defineProperty(prototype, 'clientHeight', height);
    prototype.getBoundingClientRect = originalBounds;
  }
});

test('a large project directory retains headings and offscreen height without mounting every short group', async () => {
  const f = await fixture();
  const { prototype } = dom.window.Element;
  const height = Object.getOwnPropertyDescriptor(prototype, 'clientHeight')!;
  const originalBounds = prototype.getBoundingClientRect;
  const originalObserver = globalThis.ResizeObserver;
  const observers = new Map<ResizeObserverCallback, Set<Element>>();
  class Observer {
    private readonly targets = new Set<Element>();
    private readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      observers.set(callback, this.targets);
    }
    observe(target: Element) {
      this.targets.add(target);
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      observers.delete(this.callback);
    }
  }
  Object.assign(globalThis, { ResizeObserver: Observer });
  Object.defineProperty(prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches('[data-slot="scroll-area-viewport"]') ? 168 : height.get!.call(this);
    },
  });
  let visibleProject = 0;
  prototype.getBoundingClientRect = function () {
    const group = this.closest<HTMLElement>('[data-workspace-id]');
    if (group && this.matches('.sidebar-navigation-list')) {
      const project = Number(group.dataset.workspaceId?.slice(1));
      return new dom.window.DOMRect(0, (project - visibleProject) * 400, 260, 168);
    }
    return originalBounds.call(this);
  };
  const workspaces: WorkspaceSummary[] = Array.from({ length: 30 }, (_, index) => ({
    id: `p${index}`,
    label: `Project ${index}`,
    state: 'loaded',
    sessionCount: 5,
    sessions: Array.from({ length: 5 }, (_, rank) => ({
      sessionId: `p${index}-${rank}`,
      displayName: `Session p${index}-${rank}`,
      status: 'idle',
    })),
  }));
  try {
    await f.render({ workspaces, selected: 'p29-4' });
    const fold = f.host.querySelector('[data-workspace-id="p0"] .sidebar-fold')!;
    const directoryObservers = [...observers].filter(([, targets]) => targets.has(fold));
    expect(directoryObservers).toHaveLength(1);
    expect(f.host.querySelectorAll('[data-workspace-id]')).toHaveLength(30);
    const selected = f.row('p29-4');
    expect(f.host.querySelectorAll('.session-heading')).toHaveLength(10);
    expect(f.row('p29-4')).toBe(selected);
    expect(selected.getAttribute('aria-current')).toBe('page');
    expect(f.row('p5-0')).toBeNull();
    expect(
      f.host.querySelector<HTMLElement>('[data-workspace-id="p5"] nav > [aria-hidden="true"]')
        ?.style.height,
    ).toBe('168px');
    // An ancestor fold moves groups into view even when the viewport does not scroll.
    visibleProject = 5;
    await act(async () => {
      directoryObservers[0]![0]([], {} as ResizeObserver);
    });
    expect(f.row('p5-0')).not.toBeNull();
    expect(f.row('p0-0')).toBeNull();
  } finally {
    await f.close();
    Object.assign(globalThis, { ResizeObserver: originalObserver });
    Object.defineProperty(prototype, 'clientHeight', height);
    prototype.getBoundingClientRect = originalBounds;
  }
});

test('an expanded project reveals the empty state after its first page is confirmed', async () => {
  const f = await fixture();
  const workspace: WorkspaceSummary = {
    id: 'empty',
    label: 'Empty project',
    state: 'idle',
    sessionCount: 0,
    sessions: [],
  };
  const render = (state: WorkspaceSummary['state'], hasMoreSessions = false) =>
    f.render({
      workspaces: [{ ...workspace, state, hasMoreSessions }],
      onExpand: (id) => f.calls.push(`expand:${id}`),
    });
  try {
    await render('idle');
    const toggle = f.host.querySelector<HTMLButtonElement>('.space-row')!;
    const fold = toggle.closest('.workspace-group')!.querySelector<HTMLElement>('.sidebar-fold')!;
    const empty = () => fold.querySelector('.empty-list');
    await act(async () => toggle.click());
    expect(f.calls).toContain('expand:empty');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(fold.dataset.state).toBe('closed');
    await render('loading');
    expect(empty()).toBeNull();
    expect(fold.dataset.state).toBe('closed');
    await render('loaded');
    expect(empty()?.textContent).toBe('暂无聊天');
    expect(fold.dataset.state).toBe('open');
    await render('loaded', true);
    expect(empty()).toBeNull();
    expect(fold.querySelector('.session-load-more')).not.toBeNull();
    await act(async () => toggle.click());
    expect(fold.dataset.state).toBe('closed');
  } finally {
    await f.close();
  }
});
