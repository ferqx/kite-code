import { expect, test } from 'bun:test';
import type { Execution } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeBridge } from '../../src/native-bridge';
import type {
  NativeBrowserBridge,
  NativeBrowserMenuAction,
  NativeBrowserMenuRequest,
  NativeBrowserState,
} from '../../src/native-browser-bridge';
import { browserFixture } from '../agent-browser.fixture';
import { loadNativeDesktop } from '../native-desktop.fixture';
import { prepareDesktopDom, promptValue, setPromptText } from '../native-page-dom.fixture';
import { sessionSwitchBridge } from '../session-switch-bridge.fixture';

const { createRoot, NativeDesktop } = await loadNativeDesktop();

test('Native discovers owned pages in the background and the task card reveals only the existing tab without replacing a draft', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restore = prepareDesktopDom(dom, { browserPanelIntersects: true });
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const control = sessionSwitchBridge({ active: false, protocol: 'chat-completions' }),
    browser = browserFixture(),
    menus: NativeBrowserMenuRequest[] = [],
    cancelledMenus: string[] = [];
  let resolveMenu!: (action: NativeBrowserMenuAction | null) => void;
  let executions: Execution[] = [];
  const requests: string[] = [];
  const page = (id: string): NativeBrowserState => ({
    id,
    title: id === 'ordinary-a' ? 'Example page' : '新标签页',
    url: id === 'ordinary-a' ? 'http://localhost/fixture' : '',
    loading: false,
    pageToken: `token-${id}`,
    canGoBack: false,
    canGoForward: false,
    ...(id === 'ordinary-a'
      ? {
          control: {
            phase: 'agent' as const,
            sessionId: 'a',
            incarnation: 'page-a',
            browserId: 'browser',
            task: { runId: 'run-a', sequence: 1 },
            navigation: 0,
          },
        }
      : {}),
  });
  const bridge: NativeBridge & NativeBrowserBridge = {
    ...control.bridge,
    showBrowserMenu(input) {
      menus.push(input);
      return new Promise<NativeBrowserMenuAction | null>((resolve) => {
        resolveMenu = resolve;
      });
    },
    cancelBrowserMenu(id) {
      cancelledMenus.push(id);
    },
    async restoreBrowser(scope) {
      return {
        scope: { ...scope },
        page:
          scope.sessionId === 'a' &&
          executions.some((row) => row.sessionId === 'a' && row.originStoreId === 'store')
            ? page('ordinary-a')
            : null,
      };
    },
    async browserRequest(request) {
      requests.push(request.action);
      return request.action === 'state' ? page(request.id) : null;
    },
    watchBrowser() {
      return () => {};
    },
    async request(request) {
      if (request.method.startsWith('extensions.')) return browser.bridge.request(request);
      const value = await control.bridge.request(request);
      if (value && 'generation' in value && 'selection' in value && value.selection) {
        const selection = value.selection;
        browser.scope = {
          generation: value.generation,
          viewSelection: selection.viewSelection ?? selection.viewGeneration,
          historyEpoch: value.historyEpoch ?? 0,
          storeId: selection.storeId,
          sessionId: selection.session.id,
          workspaceId: selection.session.workspaceId,
          contextSelectionId: selection.session.contextSelectionId,
        };
        return {
          ...value,
          selection: {
            ...selection,
            canReadExtensions: true,
            canInvokeExtensions: true,
            executions,
          },
        };
      }
      return value;
    },
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const flush = async (action: () => void = () => {}, ms = 20) =>
    act(async () => {
      action();
      await Bun.sleep(ms);
    });
  const until = async (check: () => boolean) => {
    const end = Date.now() + 3000;
    while (!check()) {
      if (Date.now() > end) throw Error(`Native DOM timeout: ${host.textContent}`);
      await flush();
    }
  };
  const button = (text: string) =>
    [...dom.window.document.querySelectorAll('button')].find(
      (button) => button.textContent === text || button.getAttribute('aria-label') === text,
    )!;
  const card = () => host.querySelector<HTMLButtonElement>('.browser-task-card');
  const active = () => host.querySelector('[role="tab"][data-state="active"]')?.textContent;
  const expanded = () => button('浏览面板').getAttribute('aria-expanded');
  const job = (id: string, sessionId = 'a', originStoreId = 'store') =>
    ({
      id,
      sessionId,
      originStoreId,
      kind: 'job',
      definitionId: 'browser.session',
      definitionVersion: '1',
      status: 'running',
      cancelRequestedAt: null,
    }) as Execution;
  try {
    await flush(() => root.render(<NativeDesktop />));
    await until(
      () =>
        !!button('Session A') && control.requests.some((request) => request.method === 'directory'),
    );
    await flush();
    // Seed the owned-page scenario with a completed foreground selection after
    // startup has established the Store and its draft owner.
    await flush(() => button('Session B').click());
    await until(() => host.querySelector('.breadcrumb strong')?.textContent === 'Session B');
    await until(() => promptValue(host.querySelector('.composer [role="textbox"]')) === 'Draft B');
    await flush(() => button('Session A').click());
    await until(
      () =>
        !!host.querySelector('.composer [role="textbox"]') &&
        !host.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled,
    );
    expect(card()).toBeNull();
    await flush(() => {
      executions = [job('foreign-session', 'b'), job('foreign-store', 'a', 'foreign')];
      control.publish();
    }, 80);
    expect(card()).toBeNull();
    expect(browser.calls.filter((call) => call.method === 'extensions.open')).toHaveLength(0);
    await act(async () =>
      setPromptText(host.querySelector('.composer [role="textbox"]')!, 'Keep my draft'),
    );
    await flush(() => {
      executions = [job('owned-browser')];
      control.publish();
    });
    await until(() => !!card() && !card()!.disabled);
    expect(expanded()).toBe('false');
    expect(host.querySelectorAll('.browser-task-card')).toHaveLength(1);
    expect(card()!.textContent).toContain('Example page');
    expect(card()!.textContent).toContain('内置浏览器');
    expect(button('浏览器控制')).toBeUndefined();
    expect(button('指向注释')).toBeUndefined();
    expect(browser.calls).toHaveLength(0);
    await flush(() => card()!.click());
    await until(() => expanded() === 'true' && active() === 'Example page');
    const original = host.querySelector('.native-browser-page');
    expect(original).not.toBeNull();
    expect(host.querySelectorAll('.native-browser-page')).toHaveLength(1);
    expect(host.querySelectorAll('.session-tab-control-icon')).toHaveLength(1);
    expect(promptValue(host.querySelector('.composer [role="textbox"]'))).toBe('Keep my draft');
    await flush(() => button('新建标签页').click());
    await until(() => active() === '新标签页');
    expect(host.querySelectorAll('.native-browser-page')).toHaveLength(2);
    expect(
      host.querySelector('[role="tab"][data-state="active"] .session-tab-control-icon'),
    ).toBeNull();
    executions = [job('second-owned-browser')];
    await flush(() => control.publish(), 140);
    expect(active()).toBe('新标签页');
    await flush(() => button('浏览面板').click());
    await until(() => expanded() === 'false');
    executions = [job('third-owned-browser')];
    await flush(() => control.publish(), 380);
    expect(expanded()).toBe('false');
    expect(active()).toBe('新标签页');
    await until(() => !!card() && !card()!.disabled);
    await flush(() => card()!.click());
    await until(() => expanded() === 'true' && active() === 'Example page');
    expect(host.querySelector('.native-browser-page')).toBe(original);
    expect(
      requests.some((action) => ['grant', 'navigate', 'reload', 'close'].includes(action)),
    ).toBe(false);
    expect(browser.submitted).toHaveLength(0);
    await flush(() => button('页面选项').click());
    const menu = menus.at(-1)!;
    expect(menu.items.map(({ action }) => action)).toEqual(['back', 'forward', 'reload']);
    await flush(() => button('Session B').click());
    await until(() => host.querySelector('.breadcrumb strong')?.textContent === 'Session B');
    await until(() => promptValue(host.querySelector('.composer [role="textbox"]')) === 'Draft B');
    expect(card()).toBeNull();
    expect(host.querySelector('.browser-note-context')).toBeNull();
    expect(cancelledMenus).toContain(menu.requestId);
    await flush(() => resolveMenu('reload'));
    expect(requests).not.toContain('reload');
    expect(browser.submitted).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    restore();
    Object.assign(globalThis, prior);
  }
});
