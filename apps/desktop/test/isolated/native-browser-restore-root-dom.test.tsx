import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeBridge } from '../../src/native-bridge';
import type {
  NativeBrowserBridge,
  NativeBrowserRequest,
  NativeBrowserRestoreScope,
  NativeBrowserState,
} from '../../src/native-browser-bridge';
import { prepareDesktopDom, promptValue, setPromptText } from '../native-page-dom.fixture';
import { sessionSwitchBridge } from '../session-switch-bridge.fixture';

const bootstrap = new JSDOM('<!doctype html><div></div>', { pretendToBeVisual: true });
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { createRoot } = await import('react-dom/client');
const { NativeDesktop } = await import('../../src/native');
bootstrap.window.close();

test('close captures the exact Main token in its invocation stack and never closes a same-ID successor', async () => {
  const dom = new JSDOM('<!doctype html><main>Root</main>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const restoreDom = prepareDesktopDom(dom),
    draft = '00112233445566778899aabbccddeeff';
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
  });
  const requests: NativeBrowserRequest[] = [];
  const original: NativeBrowserState = {
    id: 'page',
    title: 'Original',
    url: 'https://example.test',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    pageToken: 'original-main-object',
    display: 'ready',
  };
  const successor = { ...original, title: 'Successor', pageToken: 'same-id-successor-object' };
  let rejectClose!: (cause: unknown) => void;
  Object.assign(window, {
    kiteNative: {
      async restoreBrowserDraft() {
        return { pages: [original], activeId: original.id };
      },
      async browserRequest(input: NativeBrowserRequest) {
        requests.push(input);
        if (input.action === 'close')
          return new Promise((_resolve, reject) => {
            rejectClose = reject;
          });
        return successor;
      },
    },
  });
  const session = await import('../../src/native-browser-session');
  const cache = await import('../../src/native-browser-display-state');
  try {
    await session.restoreNativeBrowserDraft(draft);
    const closing = session.closeNativeBrowserTab(original.id, draft);
    expect(requests).toEqual([
      { action: 'close', id: original.id, draft, pageToken: original.pageToken },
    ]);
    cache.rememberNativeBrowserState(successor, undefined, draft);
    rejectClose(Error('reply unknown'));
    await expect(closing).rejects.toThrow('browser_close_unconfirmed');
    expect(requests).toEqual([
      { action: 'close', id: original.id, draft, pageToken: original.pageToken },
      { action: 'state', id: original.id, draft },
    ]);
    expect(session.nativeBrowserDisplayHint(original.id, undefined, draft)).toEqual(successor);
    expect(document.querySelector('canvas, img')).toBeNull();
  } finally {
    restoreDom();
    dom.window.close();
  }
});

test('an unknown close queries once without replay, while a pure empty Root tab dispatches no close', async () => {
  const dom = new JSDOM('<!doctype html><main>Root</main>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const restoreDom = prepareDesktopDom(dom),
    draft = '00112233445566778899aabbccddeeff';
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
  });
  const requests: NativeBrowserRequest[] = [];
  const original: NativeBrowserState = {
    id: 'page',
    title: 'Original',
    url: 'https://example.test',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    pageToken: 'main-object',
    display: 'ready',
  };
  Object.assign(window, {
    kiteNative: {
      async restoreBrowserDraft() {
        return { pages: [original], activeId: original.id };
      },
      async browserRequest(input: NativeBrowserRequest) {
        requests.push(input);
        if (input.action === 'close') throw Error('unknown');
        return null;
      },
    },
  });
  const session = await import('../../src/native-browser-session');
  try {
    await session.restoreNativeBrowserDraft(draft);
    await session.closeNativeBrowserTab(original.id, draft);
    expect(requests.map((request) => request.action)).toEqual(['close', 'state']);
    requests.length = 0;
    await session.closeNativeBrowserTab('empty', draft);
    expect(requests).toEqual([{ action: 'state', id: 'empty', draft }]);
  } finally {
    restoreDom();
    dom.window.close();
  }
});

test('real NativeDesktop keeps manual draft pages separate and restores the same draft after Session changes or a Root remount', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
      url: 'http://localhost/',
      pretendToBeVisual: true,
    }),
    restoreDom = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const control = sessionSwitchBridge({ active: false }),
    requests: NativeBrowserRequest[] = [],
    methods: string[] = [],
    drafts: string[] = [],
    inventory = new Map<string, NativeBrowserState[]>(),
    listeners = new Set<(page: NativeBrowserState) => void>();
  dom.window.sessionStorage.setItem(
    'kite.browserDraft:"foreign-store"',
    'ffeeddccbbaa99887766554433221100',
  );
  dom.window.sessionStorage.setItem('kite.browserDraft:"store"', 'invalid-token');
  const bridge = {
    ...control.bridge,
    async request(input: Parameters<NativeBridge['request']>[0]) {
      methods.push(input.method);
      return control.bridge.request(input);
    },
    async restoreBrowser(scope: NativeBrowserRestoreScope) {
      return { scope, page: null };
    },
    async restoreBrowserDraft(draft: string) {
      drafts.push(draft);
      const pages = inventory.get(draft) ?? [];
      return { pages, ...(pages[0] ? { activeId: pages[0].id } : {}) };
    },
    async browserRequest(input: NativeBrowserRequest) {
      requests.push(input);
      if (!('draft' in input) || !input.draft) return null;
      const pages = inventory.get(input.draft) ?? [];
      let page = 'id' in input ? pages.find((page) => page.id === input.id) : undefined;
      if (input.action === 'navigate') {
        page = {
          id: input.id,
          title: '草稿百度',
          pageToken: 'draft-main-page',
          display: 'ready',
          url: input.input,
          loading: false,
          canGoBack: false,
          canGoForward: false,
        };
        inventory.set(input.draft, [...pages.filter((page) => page.id !== input.id), page]);
        for (const listener of listeners) listener(page);
      }
      if (input.action === 'close')
        inventory.set(
          input.draft,
          pages.filter((page) => page.id !== input.id),
        );
      return page ?? null;
    },
    watchBrowser(listener: (page: NativeBrowserState) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge, writable: true });
  const host = document.getElementById('root')!;
  let root = createRoot(host);
  const flush = (action: () => void = () => {}) =>
    act(async () => {
      action();
      await Bun.sleep(35);
    });
  const until = async (check: () => boolean) => {
    const end = Date.now() + 2500;
    while (!check()) {
      if (Date.now() > end) throw Error('draft_root_transition_timeout');
      await flush();
    }
  };
  const button = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === label,
    )!;
  try {
    await flush(() => root.render(<NativeDesktop />));
    await until(() => !!button('新对话'));
    await flush(() => button('新对话').click());
    await until(() => drafts.length > 0);
    const draft = drafts[0]!;
    expect(draft).toMatch(/^[a-f0-9]{32}$/);
    expect(draft).not.toBe('ffeeddccbbaa99887766554433221100');
    await flush(() =>
      host.querySelector<HTMLButtonElement>('button[aria-label="浏览面板"]')!.click(),
    );
    await until(() => !!host.querySelector('.native-browser-address'));
    await flush(() => {
      const address = host.querySelector<HTMLInputElement>('.native-browser-address')!;
      address.focus();
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        address,
        'https://www.baidu.com/',
      );
      address.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      address
        .closest('form')!
        .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
    await until(() => host.textContent?.includes('草稿百度') === true);
    const navigation = requests.find((request) => request.action === 'navigate')!;
    expect(navigation).toMatchObject({ draft, input: 'https://www.baidu.com/' });
    expect('scope' in navigation).toBe(false);
    expect(inventory.get(draft)?.[0]?.control).toBeUndefined();
    await flush(() => button('Session A').click());
    await until(() => !host.querySelector('.new-conversation-welcome'));
    expect(
      requests.some(
        (request) =>
          request.action === 'present' && request.bounds === null && request.draft === draft,
      ),
    ).toBe(true);
    expect(host.textContent).not.toContain('草稿百度');
    await flush(() => button('新对话').click());
    await until(() => host.textContent?.includes('草稿百度') === true);
    expect(new Set(drafts).size).toBe(1);
    expect(requests.filter((request) => request.action === 'navigate')).toHaveLength(1);
    expect(methods).not.toContain('conversation.send');
    expect(methods).not.toContain('session.create');
    expect(requests.some((request) => request.action === 'grant')).toBe(false);
    expect(dom.window.sessionStorage.getItem('kite.browserDraft:"store"')).toBe(draft);
    await act(() => root.unmount());
    root = createRoot(host);
    await flush(() => root.render(<NativeDesktop />));
    await until(() => !!button('新对话'));
    await flush(() => button('新对话').click());
    await until(() => host.textContent?.includes('草稿百度') === true);
    expect(new Set(drafts).size).toBe(1);
    expect(requests.filter((request) => request.action === 'navigate')).toHaveLength(1);
    expect(methods).not.toContain('conversation.send');
    await flush(() =>
      host.querySelector<HTMLButtonElement>('button[aria-label="关闭标签页：草稿百度"]')!.click(),
    );
    expect(requests.filter((request) => request.action === 'close')).toEqual([
      {
        action: 'close',
        id: inventory.get(draft)?.[0]?.id ?? ('id' in navigation ? navigation.id : ''),
        draft,
        pageToken: 'draft-main-page',
      },
    ]);
    expect(inventory.get(draft)).toHaveLength(0);
  } finally {
    await act(() => root.unmount());
    restoreDom();
    dom.window.close();
  }
});

test('real NativeDesktop never restores A into the immediately presented B tree before Main select B is confirmed', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const restoreDom = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const control = sessionSwitchBridge({ active: false, protocol: 'chat-completions' });
  const events: string[] = [];
  const pageListeners = new Set<(page: NativeBrowserState) => void>();
  let current: NativeBrowserRestoreScope = {
    storeId: 'store',
    sessionId: 'a',
    generation: 1,
    viewSelection: 1,
  };
  let holdB = false,
    releaseB!: () => void,
    failRestore = false,
    withholdSelection = false;
  let unavailable: 'caller' | 'background' | undefined;
  const gate = new Promise<void>((resolve) => {
    releaseB = resolve;
  });
  const page = (sessionId: string): NativeBrowserState => ({
    id: `page-${sessionId}`,
    title: `RETAINED PAGE ${sessionId.toUpperCase()}`,
    pageToken: `main-page-${sessionId}`,
    display: 'ready',
    url: `http://localhost/${sessionId}`,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    control: {
      sessionId,
      phase: 'human',
      incarnation: `inc-${sessionId}`,
      browserId: `browser-${sessionId}`,
      navigation: 0,
    },
  });
  const bridge = {
    ...control.bridge,
    async request(request: Parameters<NativeBridge['request']>[0]) {
      if (request.method === 'select') {
        events.push(`select-start:${request.sessionId}`);
        if (request.sessionId === 'b' && holdB) await gate;
      }
      const value = await control.bridge.request(request);
      if (value && 'generation' in value && 'selection' in value && value.selection) {
        current = {
          storeId: value.selection.storeId,
          sessionId: value.selection.session.id,
          generation: value.generation,
          viewSelection: value.selection.viewSelection ?? value.selection.viewGeneration,
        };
        if (request.method === 'select') events.push(`select-confirmed:${current.sessionId}`);
      }
      if (value && 'generation' in value && withholdSelection)
        return { ...value, selection: undefined };
      return value && 'generation' in value && 'selection' in value && unavailable
        ? { ...value, [`${unavailable}Unavailable`]: true }
        : value;
    },
    async restoreBrowser(scope: NativeBrowserRestoreScope) {
      events.push(`restore:${scope.sessionId}/main:${current.sessionId}`);
      if (failRestore) {
        failRestore = false;
        throw Error('browser_page_scope_denied');
      }
      if (
        Object.keys(scope).some(
          (key) =>
            scope[key as keyof NativeBrowserRestoreScope] !==
            current[key as keyof NativeBrowserRestoreScope],
        )
      )
        throw Error('browser_page_scope_denied');
      return { scope: { ...scope }, page: page(scope.sessionId) };
    },
    async browserRequest(request: NativeBrowserRequest) {
      if (request.action === 'state') return page(request.id.replace('page-', ''));
      return null;
    },
    watchBrowser(listener: (page: NativeBrowserState) => void) {
      pageListeners.add(listener);
      return () => pageListeners.delete(listener);
    },
  } as NativeBridge;
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge, writable: true });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const flush = async (action: () => void = () => {}) =>
    act(async () => {
      action();
      await Bun.sleep(35);
    });
  const until = async (check: () => boolean) => {
    const end = Date.now() + 3500;
    while (!check()) {
      if (Date.now() >= end) throw Error(`root_restore_timeout:${host.textContent}`);
      await flush();
    }
  };
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((row) => row.textContent === text)!;
  const tabTitle = (text: string) =>
    [...host.querySelectorAll('[role="tab"]')].some((row) => row.textContent === text);
  try {
    control.refresh(true);
    await flush(() => root.render(<NativeDesktop />));
    await until(() => !!button('Session A'));
    expect(events.some((value) => value.startsWith('restore:'))).toBe(false);
    expect(host.textContent).toContain('正在核对保留页面');
    await flush(() => control.refresh(false));
    await flush(() => button('Session A').click());
    await until(() => tabTitle('RETAINED PAGE A'));
    const originalTab = [...host.querySelectorAll('[role="tab"]')].find(
      (node) => node.textContent === 'RETAINED PAGE A',
    );
    const originalPage = host.querySelector('.native-browser-page'),
      originalViewport = host.querySelector('.native-browser-viewport');
    expect(originalPage).not.toBeNull();
    expect(originalViewport).not.toBeNull();
    let settledRestores = events.filter((value) => value.startsWith('restore:')).length;
    const insertedStatuses: string[] = [];
    const insertedRestoreIssues: string[] = [];
    const observer = new dom.window.MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (node instanceof dom.window.Element && node.textContent?.includes('正在核对保留页面'))
            insertedStatuses.push(node.textContent);
          if (node instanceof dom.window.Element && node.textContent?.includes('保留页面尚未核实'))
            insertedRestoreIssues.push(node.textContent);
        }
    });
    observer.observe(host, { childList: true, subtree: true });
    for (let cycle = 0; cycle < 3; cycle++) {
      await flush(() => control.refresh(true));
      expect(current.sessionId).toBe('a');
      expect(host.textContent).not.toContain('正在核对保留页面');
      expect(
        [...host.querySelectorAll('[role="tab"]')].find(
          (node) => node.textContent === 'RETAINED PAGE A',
        ),
      ).toBe(originalTab);
      await flush(() => control.refresh(false));
      expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(settledRestores);
      expect(host.textContent).not.toContain('正在核对保留页面');
      expect(host.textContent).not.toContain('保留页面尚未核实');
      expect(host.querySelector('.native-browser-page')).toBe(originalPage);
      expect(host.querySelector('.native-browser-viewport')).toBe(originalViewport);
    }
    if (host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded') !== 'true')
      await flush(() => host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click());
    withholdSelection = true;
    await flush(() => control.refresh(true));
    expect(host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(host.querySelector('.native-browser-page')).toBe(originalPage);
    expect(tabTitle('RETAINED PAGE A')).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="新建标签页"]')?.disabled).toBe(true);
    withholdSelection = false;
    await flush(() => control.refresh(false));
    expect(host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(host.querySelector('.native-browser-page')).toBe(originalPage);
    expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(
      settledRestores + 1,
    );
    settledRestores++;
    const newLease = {
      ...page('a'),
      control: { ...page('a').control!, phase: 'agent' as const, browserId: 'new-lease-a' },
    };
    await flush(() => {
      for (const listener of pageListeners) listener(newLease);
    });
    expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(
      settledRestores + 1,
    );
    settledRestores++;
    expect(
      [...host.querySelectorAll('[role="tab"]')].find(
        (node) => node.textContent === 'RETAINED PAGE A',
      ),
    ).toBe(originalTab);
    await flush(() => {
      for (const listener of pageListeners) {
        listener(newLease);
        listener({
          ...page('b'),
          control: { ...page('b').control!, phase: 'agent', browserId: 'background-lease-b' },
        });
      }
    });
    expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(settledRestores);
    observer.disconnect();
    expect(insertedStatuses).toEqual([]);
    expect(insertedRestoreIssues).toEqual([]);
    expect(host.querySelector('.native-browser-page')).toBe(originalPage);
    expect(host.querySelector('.native-browser-viewport')).toBe(originalViewport);
    failRestore = true;
    await flush(() => {
      for (const listener of pageListeners)
        listener({
          ...newLease,
          control: { ...newLease.control!, browserId: 'failed-read-lease-a' },
        });
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('保留页面尚未核实');
    expect(host.querySelector('.native-browser-page')).toBe(originalPage);
    const retry = [...host.querySelectorAll('button')].find(
      (node) => node.textContent === '重查保留页面',
    );
    expect(retry).toBeDefined();
    await flush(() => retry!.click());
    await until(() => !host.textContent?.includes('保留页面尚未核实'));
    settledRestores += 2;
    expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(settledRestores);
    expect(host.querySelector('.native-browser-page')).toBe(originalPage);
    const retainedButBlocked = () => {
      expect(host.textContent).not.toContain('正在核对保留页面');
      expect(host.querySelector<HTMLButtonElement>('[aria-label="新建标签页"]')?.disabled).toBe(
        true,
      );
      expect(
        [...host.querySelectorAll('[role="tab"]')].find(
          (node) => node.textContent === 'RETAINED PAGE A',
        ),
      ).toBe(originalTab);
    };
    for (const failure of ['caller', 'background'] as const) {
      unavailable = failure;
      await flush(() => control.refresh(true));
      retainedButBlocked();
      expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(settledRestores);
      unavailable = undefined;
      await flush(() => control.refresh(false));
      await until(
        () => tabTitle('RETAINED PAGE A') && !host.textContent?.includes('正在核对保留页面'),
      );
      expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(
        settledRestores + 1,
      );
      settledRestores++;
    }
    await flush(() => control.fail(true));
    retainedButBlocked();
    expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(settledRestores);
    await flush(() => control.fail(false));
    await until(
      () => tabTitle('RETAINED PAGE A') && !host.textContent?.includes('正在核对保留页面'),
    );
    expect(events.filter((value) => value.startsWith('restore:'))).toHaveLength(
      settledRestores + 1,
    );
    // A cached tab can render optimistically, before Main confirms the new selection.
    let switchStart = events.length;
    await flush(() => button('Session B').click());
    await until(
      () => tabTitle('RETAINED PAGE B') && events.slice(switchStart).includes('restore:b/main:b'),
    );
    switchStart = events.length;
    await flush(() => button('Session A').click());
    await until(
      () => tabTitle('RETAINED PAGE A') && events.slice(switchStart).includes('restore:a/main:a'),
    );
    expect(current.sessionId).toBe('a');
    const before = events.length;
    holdB = true;
    await flush(() => button('Session B').click());
    await until(() => events.slice(before).includes('select-start:b'));
    expect(current.sessionId).toBe('a');
    expect(host.textContent).toContain('Reply b');
    expect(tabTitle('RETAINED PAGE A')).toBe(false);
    expect(tabTitle('RETAINED PAGE B')).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="新建标签页"]')?.disabled).toBe(true);
    expect(events.slice(before).some((value) => value.startsWith('restore:'))).toBe(false);
    releaseB();
    await until(() => events.slice(before).includes('restore:b/main:b'));
    const tail = events.slice(before);
    expect(tail).toContain('select-confirmed:b');
    expect(tail.indexOf('restore:b/main:b')).toBeGreaterThan(tail.indexOf('select-confirmed:b'));
    expect(tail.filter((value) => value === 'restore:b/main:b')).toHaveLength(1);
    expect(tail.some((value) => value === 'restore:a/main:a')).toBe(false);
    expect(tabTitle('RETAINED PAGE A')).toBe(false);
    expect(current.sessionId).toBe('b');
  } finally {
    releaseB();
    await act(() => root.unmount());
    restoreDom();
    dom.window.close();
  }
});

test('a fresh Root rebuilds the selected conversation and retained page from the new Caller generation', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const restoreDom = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const control = sessionSwitchBridge({ active: false });
  const page: NativeBrowserState = {
    id: 'original-tab',
    title: 'ORIGINAL RETAINED PAGE',
    url: 'https://example.com/original',
    loading: false,
    canGoBack: true,
    canGoForward: false,
    control: { sessionId: 'a', phase: 'human', incarnation: 'original-incarnation', navigation: 4 },
  };
  let generation = 0,
    selectedGeneration = 0,
    reveal = false;
  const events: string[] = [];
  const rebase = (value: unknown, current: number): unknown => {
    if (Array.isArray(value)) return value.map((item) => rebase(item, current));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === 'generation' ? current : rebase(item, current),
      ]),
    );
  };
  const bridge: NativeBridge & NativeBrowserBridge = {
    ...control.bridge,
    watch(listener) {
      return control.bridge.watch((event) =>
        listener(event.kind === 'changed' ? { ...event, generation } : event),
      );
    },
    async request(request) {
      if (request.method === 'attach') generation++;
      if (request.method === 'detach') {
        events.push(`detach:${request.generation}`);
        generation++;
        return null;
      }
      const current = generation;
      events.push(`${request.method}:${current}`);
      if (request.method === 'draft.read' && request.sessionId === 'new-conversation')
        return {
          id: 'preparation-draft',
          storeId: 'store',
          workspaceId: 'new-conversation',
          rootSessionId: 'new-conversation',
          revision: 1,
          content: '',
        };
      const value = await control.bridge.request(request);
      if (
        request.method === 'select' ||
        (request.method === 'attach' && value && 'generation' in value && value.selection)
      )
        selectedGeneration = current;
      return rebase(value, current) as Awaited<ReturnType<NativeBridge['request']>>;
    },
    async restoreBrowser(scope) {
      expect(scope.generation).toBe(generation);
      expect(selectedGeneration).toBe(generation);
      expect(scope.sessionId).toBe('a');
      events.push(`restore:${scope.generation}`);
      return {
        scope: { ...scope },
        page,
        activeId: page.id,
        ...(reveal ? { reveal: true as const } : {}),
      };
    },
    async browserRequest(request) {
      events.push(`browser:${request.action}`);
      return request.action === 'state' ? page : null;
    },
    watchBrowser: () => () => {},
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge, writable: true });
  const host = dom.window.document.getElementById('root')!;
  let root = createRoot(host);
  const flush = async (action: () => void = () => {}) =>
    act(async () => {
      action();
      await Bun.sleep(35);
    });
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 3500;
    while (!check()) {
      if (Date.now() >= deadline) throw Error(`reattach_root_timeout:${host.textContent}`);
      await flush();
    }
  };
  const restored = () =>
    [...host.querySelectorAll('[role="tab"]')].some((node) => node.textContent === page.title) &&
    host.textContent?.includes('Reply a') === true;
  try {
    await flush(() => root.render(<NativeDesktop />));
    await until(restored);
    await flush(() => host.querySelector<HTMLButtonElement>('[aria-label="浏览面板"]')!.click());
    expect(host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    const oldGeneration = generation;
    const before = events.length;
    await act(() => root.unmount());
    reveal = true;
    root = createRoot(host);
    await flush(() => root.render(<NativeDesktop />));
    await until(restored);
    await until(
      () => host.querySelector('[aria-label="浏览面板"]')?.getAttribute('aria-expanded') === 'true',
    );
    expect(generation).toBeGreaterThan(oldGeneration);
    const tail = events.slice(before);
    expect(tail.indexOf(`restore:${generation}`)).toBeGreaterThan(
      tail.indexOf(`attach:${generation}`),
    );
    expect(tail).not.toContain(`select:${generation}`);
    expect(tail).toContain(`messages:${generation}`);
    expect(tail).toContain(`draft.read:${generation}`);
    expect(tail).toContain(`input.models.read:${generation}`);
    expect(events).not.toContain('browser:navigate');
    expect(events).not.toContain('browser:create');
    expect(host.textContent).not.toContain('准备新对话');
    expect(page.control?.incarnation).toBe('original-incarnation');
    expect(page.control?.navigation).toBe(4);
    await flush(() =>
      [...host.querySelectorAll('button')].find((node) => node.textContent === '新对话')!.click(),
    );
    const preparation = () =>
      host.querySelector<HTMLTextAreaElement>('[role="textbox"][aria-label="新对话草稿"]');
    await until(() => {
      const input = preparation();
      return !!input && !input.disabled && !input.readOnly;
    });
    await act(() => setPromptText(preparation()!, 'keep this unsent preparation'));
    expect(promptValue(preparation())).toBe('keep this unsent preparation');
    const beforePreparation = events.length,
      beforeGeneration = generation;
    // Bridge replacement restarts Root effects while React preserves its local
    // preparation, as Fast Refresh does. It must not select the old conversation.
    await flush(() => {
      Object.defineProperty(dom.window, 'kiteNative', { value: { ...bridge }, writable: true });
      root.render(<NativeDesktop />);
    });
    await until(() => generation > beforeGeneration && !!preparation());
    expect(promptValue(preparation())).toBe('keep this unsent preparation');
    expect(events.slice(beforePreparation)).not.toContain(`select:${generation}`);
  } finally {
    await act(() => root.unmount());
    restoreDom();
    dom.window.close();
  }
});
