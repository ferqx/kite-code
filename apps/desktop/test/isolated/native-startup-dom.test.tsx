import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  NativeBridge,
  NativeDirectory,
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeStartupBridge,
  NativeState,
} from '../../src/native-bridge';
import type { NativeWindowMenuBridge, NativeWindowMenuRequest } from '../../src/native-menu-bridge';
import { prepareDesktopDom, promptValue, setPromptText } from '../native-page-dom.fixture';

const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const originals = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
};
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { createRoot } = await import('react-dom/client');
const { NativeDesktop } = await import('../../src/native');
Object.assign(globalThis, originals);
bootstrap.window.close();

const empty: NativeDirectory = { storeId: 'store', workspaces: [], sessions: [] };
const state = (generation: number, directory?: NativeDirectory): NativeState => ({
  generation,
  directory,
  creationSubmissions: [],
  inputSubmissions: [],
  permissionSubmissions: [],
  interactionSubmissions: [],
});
function fixture(
  read: (request: NativeRequest) => NativeResult | Promise<NativeResult>,
  hostBridge: Partial<NativeStartupBridge & NativeWindowMenuBridge> = {},
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restore = prepareDesktopDom(dom),
    prior = {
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
  const calls: NativeRequest[] = [],
    listeners = new Set<(event: NativeEvent) => void>();
  const bridge: NativeBridge & Partial<NativeStartupBridge & NativeWindowMenuBridge> = {
    ...hostBridge,
    request: async (request) => {
      calls.push(request);
      if (request.method === 'conversation.models.read')
        return {
          kind: 'settings.models',
          observationId: 1,
          scope: 'user',
          storeId: 'store',
          canWrite: false,
          defaultModelId: null,
          errors: ['model_not_configured'],
          models: [],
        };
      return read(request);
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  Object.assign(dom.window, { kiteNative: bridge });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  return {
    dom,
    host,
    root,
    calls,
    render: (testDiagnostics = false, nativeWindow = false) =>
      act(async () =>
        root.render(
          <NativeDesktop testDiagnostics={testDiagnostics} nativeWindow={nativeWindow} />,
        ),
      ),
    notify: (generation: number) =>
      act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation });
      }),
    retry: () =>
      act(async () => {
        const button = [...host.querySelectorAll('button')].find(
          (button) => button.textContent === '重新尝试',
        )!;
        button.click();
        button.click();
      }),
    async close() {
      await act(async () => root.unmount());
      // FocusScope dispatches its unmount event on the next timer turn in this browser realm.
      await new Promise((resolve) => setTimeout(resolve, 0));
      dom.window.close();
      restore();
      Object.assign(globalThis, prior);
    },
  };
}

test('retained startup hides the entire product until admitted attach and the complete initial directory; empty projects and missing models still enter the original page', async () => {
  let attach!: (value: NativeState) => void, directory!: (value: NativeDirectory) => void;
  const attaching = new Promise<NativeState>((resolve) => {
      attach = resolve;
    }),
    reading = new Promise<NativeDirectory>((resolve) => {
      directory = resolve;
    });
  let recovered!: (value: NativeDirectory) => void, retryStarted!: () => void;
  const retryResponse = new Promise<NativeDirectory>((resolve) => {
      recovered = resolve;
    }),
    retryRequest = new Promise<void>((resolve) => {
      retryStarted = resolve;
    });
  let directoryReads = 0;
  const openedMenus: NativeWindowMenuRequest[] = [];
  const f = fixture(
    (request) => {
      if (request.method === 'attach') return attaching;
      if (request.method === 'directory') {
        if (++directoryReads === 1) return reading;
        retryStarted();
        return retryResponse;
      }
      if (request.method === 'draft.read' && request.sessionId === 'new-conversation')
        return {
          id: 'preparation-draft',
          storeId: 'store',
          workspaceId: 'new-conversation',
          rootSessionId: 'new-conversation',
          content: '',
          revision: 0,
        };
      return null;
    },
    {
      showWindowMenu: async (request) => {
        openedMenus.push(request);
      },
    },
  );
  f.dom.window.document.documentElement.dataset.platform = 'windows';
  try {
    await f.render(false, true);
    const startup = f.host.querySelector('main[aria-label="Kite 启动页"]');
    expect(startup?.getAttribute('aria-busy')).toBe('true');
    expect(startup?.querySelector('h1')?.textContent).toBe('Kite');
    expect(startup?.querySelector('img')).not.toBeNull();
    expect(startup?.querySelector('[data-slot="spinner"]')).toBeNull();
    expect(f.host.textContent).not.toContain('正在准备');
    expect(f.host.querySelector('.shell')).toBeNull();
    expect(f.host.querySelector('[role="textbox"][contenteditable]')).toBeNull();
    expect(f.host.querySelector('.native-window-titlebar')).toBeNull();
    expect(f.host.querySelector('button[aria-label="应用菜单"]')).toBeNull();
    await act(async () => {
      f.dom.window.dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'F10' }));
      f.dom.window.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'h', altKey: true }),
      );
    });
    expect(openedMenus).toEqual([]);
    expect(f.calls.map((request) => request.method)).toEqual(['attach']);
    await act(async () => attach(state(1)));
    expect(f.host.querySelector('.desktop-startup [data-slot="spinner"]')).toBeNull();
    expect(f.host.querySelector('.shell')).toBeNull();
    expect(f.host.querySelector('.native-window-titlebar')).toBeNull();
    expect(f.calls.map((request) => request.method)).toEqual(['attach', 'directory']);
    await act(async () => directory({ ...empty, unavailable: true }));
    expect(f.host.querySelector('.shell')).toBeNull();
    expect(f.host.querySelector('.native-window-titlebar')).toBeNull();
    expect(f.host.querySelector('main[aria-label="Kite 启动页"]')?.getAttribute('aria-busy')).toBe(
      'false',
    );
    expect(f.host.querySelector('[role="alert"]')?.textContent).toContain(
      'native_directory_unavailable',
    );
    expect(
      [...f.host.querySelectorAll('button')].some((button) => button.textContent === '重新尝试'),
    ).toBe(true);
    expect(f.calls.filter((request) => request.method === 'attach')).toHaveLength(1);
    // Synchronize on the original same-generation read rather than racing the
    // recovery timer against a synthetic directory-changed notification.
    await act(async () => retryRequest);
    expect(f.calls).toEqual([
      { method: 'attach' },
      { method: 'directory', generation: 1 },
      { method: 'directory', generation: 1 },
    ]);
    expect(f.host.querySelector('.shell')).toBeNull();
    await act(async () => recovered(empty));
    expect(f.host.querySelector('main[aria-label="Kite 启动页"]')).toBeNull();
    expect(f.host.querySelector('.kite-client.shell')).not.toBeNull();
    expect(f.host.querySelector('.native-window-titlebar')).not.toBeNull();
    expect(f.host.querySelectorAll('button[aria-label="应用菜单"]')).toHaveLength(1);
    expect(f.host.querySelector('[role="textbox"][aria-label="新对话草稿"]')).not.toBeNull();
    expect(f.host.querySelector('.connection')).toBeNull();
    expect(f.host.querySelector('input[aria-label="先审核计划"]')).toBeNull();
    expect(f.host.textContent).not.toContain('本地 Agent');
    expect(f.host.textContent).not.toContain('没有已启用且配置可用的默认模型，请选择模型。');
    const button = (label: string) =>
      [...f.host.querySelectorAll('button')].find(
        (entry) => entry.textContent === label || entry.getAttribute('aria-label') === label,
      );
    const diagnosticSettings = () =>
      [...f.host.querySelectorAll('button:not([aria-label])')].some(
        (entry) => entry.textContent === '设置',
      );
    expect(button('会话工具')).toBeUndefined();
    expect(diagnosticSettings()).toBe(false);
    expect(button('重新读取目录')).toBeUndefined();
    expect(button('打开设置')).toBeDefined();
    expect(button('发送首条消息')?.disabled).toBe(true);
    const ordinaryCalls = [...f.calls];
    await f.render(true, true);
    expect(button('会话工具')).toBeDefined();
    expect(diagnosticSettings()).toBe(true);
    expect(button('重新读取目录')).toBeDefined();
    expect(f.host.querySelector('input[aria-label="先审核计划"]')).not.toBeNull();
    expect(button('选择模型')).toBeDefined();
    expect(f.host.textContent).not.toContain('请选择模型。');
    expect(button('发送首条消息')?.disabled).toBe(true);
    expect(f.calls).toEqual(ordinaryCalls);
    await f.render(false, true);
    expect(f.host.querySelector('.connection')).toBeNull();
    expect(f.host.querySelector('input[aria-label="先审核计划"]')).toBeNull();
    expect(f.host.textContent).not.toContain('请选择模型。');
    expect(f.calls).toEqual(ordinaryCalls);
    expect(f.calls.map(({ method }) => method)).toEqual([
      'attach',
      'directory',
      'directory',
      'conversation.models.read',
      'draft.read',
    ]);
    expect(f.calls.at(-1)).toMatchObject({
      method: 'draft.read',
      generation: 1,
      sessionId: 'new-conversation',
    });
  } finally {
    await f.close();
  }
});

test('startup failures retry explicitly once; a late previous observation and post-ready connection failure preserve the entered page and draft with zero work', async () => {
  let mode = 'attach-fails',
    generation = 0;
  let release!: (value: NativeState) => void;
  const held = new Promise<NativeState>((resolve) => {
    release = resolve;
  });
  const f = fixture((request) => {
    if (request.method === 'attach') {
      if (mode === 'attach-fails') throw Error('native_connection_unavailable');
      return state(++generation);
    }
    if (request.method === 'directory') {
      if (mode === 'directory-fails') throw Error('session_directory_unavailable');
      return empty;
    }
    if (request.method === 'state') {
      if (mode === 'late') return held;
      if (mode === 'connection-fails') throw Error('native_connection_unavailable');
      return state(generation, empty);
    }
    if (request.method === 'draft.read' && request.sessionId === 'new-conversation')
      return {
        id: 'preparation-draft',
        storeId: 'store',
        workspaceId: 'new-conversation',
        rootSessionId: 'new-conversation',
        content: '',
        revision: 0,
      };
    return null;
  });
  try {
    await f.render(false, true);
    expect(f.host.querySelector('[role="alert"]')?.textContent).toContain(
      'native_connection_unavailable',
    );
    expect(f.host.querySelector('.shell')).toBeNull();
    expect(f.host.querySelector('.native-window-titlebar')).toBeNull();
    mode = 'directory-fails';
    await f.retry();
    expect(f.calls.filter((request) => request.method === 'attach').length).toBe(2);
    expect(f.host.querySelector('[role="alert"]')?.textContent).toContain(
      'session_directory_unavailable',
    );
    expect(f.host.querySelector('.shell')).toBeNull();
    expect(f.host.querySelector('.native-window-titlebar')).toBeNull();
    mode = 'late';
    await f.notify(generation);
    mode = 'ready';
    await f.retry();
    expect(f.calls.filter((request) => request.method === 'attach').length).toBe(3);
    expect(f.host.querySelector('.kite-client.shell')).not.toBeNull();
    expect(f.host.querySelector('.native-window-titlebar')).not.toBeNull();
    await act(async () =>
      release(
        state(1, {
          storeId: 'obsolete',
          workspaces: [{ id: 'old', name: 'old scope', rootUri: 'file:///old' }],
          sessions: [],
        }),
      ),
    );
    expect(f.host.textContent).not.toContain('old scope');
    expect(f.host.querySelector('main[aria-label="Kite 启动页"]')).toBeNull();
    const draft = () =>
      f.host.querySelector<HTMLTextAreaElement>('[role="textbox"][aria-label="新对话草稿"]')!;
    expect(draft().readOnly).toBe(false);
    await act(async () => {
      await setPromptText(draft(), '保留原草稿\n雪🙂');
    });
    expect(promptValue(draft())).toBe('保留原草稿\n雪🙂');
    mode = 'connection-fails';
    await f.notify(generation);
    expect(f.host.querySelector('main[aria-label="Kite 启动页"]')).toBeNull();
    expect(f.host.querySelector('.kite-client.shell')).not.toBeNull();
    expect(f.host.querySelector('.native-window-titlebar')).not.toBeNull();
    expect(promptValue(draft())).toBe('保留原草稿\n雪🙂');
    expect(f.calls.filter((request) => request.method === 'attach').length).toBe(3);
    expect(
      f.calls.every((request) =>
        request.method === 'draft.read'
          ? request.sessionId === 'new-conversation' && request.generation === generation
          : ['attach', 'directory', 'state', 'detach', 'conversation.models.read'].includes(
              request.method,
            ),
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('retained save button requires the Service diagnostic; fixed save failure and explicit retry preserve startup boundaries', async () => {
  let failed = true,
    saves = 0;
  const f = fixture(
    (request) => {
      if (request.method === 'attach') {
        if (failed) throw Error('required_capability_missing');
        return state(1);
      }
      if (request.method === 'directory') return empty;
      return null;
    },
    {
      startupStatus: async () => ({ diagnosticAvailable: true }),
      saveStartupDiagnostic: async () => {
        saves++;
        if (saves === 1) throw Error('/private/user credential session-content');
        return false;
      },
    },
  );
  const save = () =>
    act(async () => {
      [...f.host.querySelectorAll('button')]
        .find((button) => button.textContent === '保存诊断')!
        .click();
    });
  try {
    await f.render();
    expect(f.host.textContent).toContain('保存诊断');
    await save();
    expect(f.host.textContent).toContain('保存启动诊断失败，请选择新的文件名并重试。');
    expect(f.host.textContent).not.toContain('credential');
    await save();
    expect(f.host.textContent).not.toContain('保存启动诊断失败');
    expect(saves).toBe(2);
    expect(f.calls.map((call) => call.method)).toEqual(['attach']);
    failed = false;
    await f.retry();
    expect(f.host.querySelector('main[aria-label="Kite 启动页"]')).toBeNull();
    expect(f.host.textContent).not.toContain('保存诊断');
    expect(f.calls.filter((call) => call.method === 'attach').length).toBe(2);
  } finally {
    await f.close();
  }
});
