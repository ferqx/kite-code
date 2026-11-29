import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeSettingsRequestPort } from '../../src/native-bridge';
import { isNativeSettingsReply, type NativeSettingsState } from '../../src/native-settings-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

test('MCP settings expose a separate read-only workspace directory only with a current scope', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const restoreDom = prepareDesktopDom(dom);
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT'),
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  const { NativeSettingsWorkspace } = await import('../../src/native-settings-workspace');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const calls: string[] = [];
  const bridge: NativeSettingsRequestPort = {
    async request(request) {
      calls.push(request.method);
      if (request.method === 'settings.workspaceMcp.read') {
        const { method: _, ...directoryScope } = request;
        const reply: unknown = structuredClone({
          ok: true,
          value: {
            kind: 'settings.workspaceMcp.directory',
            directoryScope,
            sources: [{ name: 'qa-workspace', state: 'needs_approval' }],
          },
        });
        // The native Settings host and preload both apply this IPC reply validator.
        if (!isNativeSettingsReply(reply)) throw Error('invalid_native_settings_reply');
        if (!reply.ok) throw Error(reply.code);
        return reply.value;
      }
      return null;
    },
  };
  const state: NativeSettingsState = {
    instanceId: 'settings',
    generation: 1,
    storeId: 'store',
    canReadWebSearch: false,
    windowsShell: false,
    editor: 'vscode',
    appearance: 'light',
    theme: 'light',
  };
  const render = (workspaceMcpScope?: NativeSettingsState['workspaceMcpScope']) =>
    act(async () => {
      root.render(
        <NativeSettingsWorkspace
          bridge={bridge}
          state={{
            ...state,
            workspaceMcpScope,
            selection: workspaceMcpScope
              ? { storeId: 'store', session: { id: workspaceMcpScope.sessionId } }
              : undefined,
          }}
          onClose={() => {}}
          onThemeChange={() => {}}
          onEditorChange={() => {}}
          onSaved={() => {}}
        />,
      );
    });
  const selector = 'details[aria-label="工作区 MCP"]';
  const document = dom.window.document;
  try {
    await render();
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'MCP')!;
    await act(async () => button.click());
    expect(document.querySelector(selector)).toBeNull();
    await render({ workspaceId: 'workspace', sessionId: 'session' });
    const details = document.querySelector<HTMLDetailsElement>(selector)!;
    expect(details).not.toBeNull();
    expect(calls).not.toContain('settings.workspaceMcp.read');
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new dom.window.Event('toggle'));
    });
    expect(details.textContent).toContain('qa-workspace · 待确认来源');
    expect(details.textContent).not.toContain('已连接');
    expect(calls.filter((m) => m === 'settings.workspaceMcp.read')).toHaveLength(1);
    expect(calls).toContain('settings.userMcp.read');
    await render({ workspaceId: 'other', sessionId: 'elsewhere' });
    expect(document.querySelector(selector)?.textContent).not.toContain('qa-workspace');
    await render();
    expect(document.querySelector(selector)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    await Bun.sleep(10);
    Object.assign(globalThis, prior);
    restoreDom();
    dom.window.close();
  }
});
