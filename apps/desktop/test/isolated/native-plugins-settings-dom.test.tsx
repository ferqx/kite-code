import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useState } from 'react';
import type { NativeUserMcpFacts } from '../../src/mcp-bridge';
import type {
  NativeRequest,
  NativeResult,
  NativeSettingsRequestPort,
} from '../../src/native-bridge';
import type {
  NativePluginSettingsRoute,
  NativeSettingsState,
} from '../../src/native-settings-bridge';
import type { NativeInstalledPlugin, NativePluginInspection } from '../../src/plugin-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const repo = 'GoogleChrome/modern-web-guidance';
const inspection: NativePluginInspection = {
  inspectionId: 'inspection',
  source: `https://github.com/${repo}`,
  revision: 'a'.repeat(40),
  manifest: {
    name: 'modern-web-guidance',
    version: '1.0.2',
    author: { name: 'Google Chrome' },
  },
  skills: [
    { name: 'modern-web-guidance', description: 'Web', path: 'skills/modern-web-guidance' },
    { name: 'chrome-extensions', description: 'Extensions', path: 'skills/chrome-extensions' },
  ],
  mcp: [{ name: 'fixture', transport: 'stdio', available: false }],
  diagnostics: [],
};
const plugin: NativeInstalledPlugin = {
  source: inspection.source,
  revision: inspection.revision,
  manifest: inspection.manifest,
  skills: inspection.skills,
  mcp: inspection.mcp,
  diagnostics: [],
  pluginId: 'package',
  enabled: true,
};

async function settingsFixture(
  run: (fixture: {
    render(
      workspaceId?: string,
      pluginMcpSessionId?: string,
      language?: 'zh' | 'en',
    ): Promise<void>;
    closes(): number;
    send: NativeRequest[];
    button(name: string, scope?: ParentNode): HTMLButtonElement;
    menu(name: string): Promise<void>;
    input(): HTMLInputElement;
    type(value: string): Promise<void>;
    doc: Document;
  }) => Promise<void>,
  middleware?: (input: NativeRequest) => Promise<NativeResult | undefined>,
  seed: NativeInstalledPlugin[] = [],
  inline = false,
  onTryExample?: (text: string) => void,
) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const restoreDom = prepareDesktopDom(dom);
  const previous = {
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
  const { NativePluginsPage } = await import('../../src/native-plugins-page');
  const doc = dom.window.document;
  const root = createRoot(doc.querySelector('#root')!);
  const send: NativeRequest[] = [];
  let installed = seed;
  let closes = 0;
  const bridge: NativeSettingsRequestPort = {
    async request(input) {
      send.push(input);
      if (middleware) {
        const result = await middleware(input);
        if (result !== undefined) return result;
      }
      switch (input.method) {
        case 'settings.plugins.list':
          return { kind: 'settings.plugins.list', plugins: installed };
        case 'settings.plugins.inspect':
          return { kind: 'settings.plugins.inspection', inspection };
        case 'settings.plugins.install':
          installed = [plugin];
          return { kind: 'settings.plugins.list', plugins: installed };
        case 'settings.plugins.remove':
          installed = [];
          return { kind: 'settings.plugins.list', plugins: installed };
        case 'settings.plugins.skill.register':
          return { kind: 'settings.plugins.skill.registered' };
        default:
          return null;
      }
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
  const button = (name: string, scope = doc as ParentNode) =>
    [...scope.querySelectorAll('button')].find(
      (b) => b.textContent === name || b.getAttribute('aria-label') === name,
    )!;
  const menu = async (name: string) => {
    const trigger = button(
      '添加',
      doc.querySelector('.plugin-settings > .native-settings-heading')!,
    );
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await act(async () =>
      [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === name)!
        .click(),
    );
  };
  const input = () => doc.querySelector<HTMLInputElement>('input[placeholder="组织/仓库"]')!;
  const type = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        input(),
        value,
      );
      input().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  function Harness({
    snapshot,
    language,
  }: {
    snapshot: NativeSettingsState;
    language?: 'zh' | 'en';
  }) {
    const [route, setRoute] = useState<NativePluginSettingsRoute>();
    const settings = (
      <NativeSettingsWorkspace
        bridge={bridge}
        state={{ ...snapshot, pluginRoute: route }}
        onClose={() => {
          closes++;
          setRoute(undefined);
        }}
        onThemeChange={() => {}}
        onEditorChange={() => {}}
        onSaved={() => {}}
      />
    );
    return inline ? (
      <>
        <NativePluginsPage
          bridge={bridge}
          state={snapshot}
          language={language}
          settingsOpen={!!route}
          onOpenSettings={(target) =>
            setRoute({
              generation: snapshot.generation,
              storeId: snapshot.storeId!,
              workspaceId: snapshot.workspaceId,
              target,
            })
          }
          onTryExample={onTryExample}
        />
        {route && settings}
      </>
    ) : (
      settings
    );
  }
  try {
    await run({
      send,
      button,
      menu,
      input,
      type,
      doc,
      closes: () => closes,
      render: (workspaceId, pluginMcpSessionId, language) =>
        act(async () => {
          root.render(
            <Harness
              snapshot={{
                ...state,
                workspaceId,
                pluginMcpSessionId,
                workspaceMcpScope:
                  workspaceId && pluginMcpSessionId
                    ? { workspaceId, sessionId: pluginMcpSessionId }
                    : undefined,
              }}
              language={language}
            />,
          );
        }),
    });
  } finally {
    await act(async () => root.unmount());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    restoreDom();
    Object.assign(globalThis, previous);
    dom.window.close();
  }
}

const press = (button: HTMLButtonElement) => act(async () => button.click());

const expectInstallScope = (button: HTMLButtonElement, text: string) => {
  const document = button.ownerDocument;
  const scope = document.getElementById(button.getAttribute('aria-describedby')!);
  expect(scope?.textContent).toBe(text);
  const footer = button.closest<HTMLElement>('footer.right-sidebar-editor-footer');
  const body = footer?.previousElementSibling;
  expect(scope?.closest('footer')).toBe(footer);
  expect(body?.classList.contains('right-sidebar-editor-body')).toBe(true);
  expect(body?.querySelector('input')).not.toBeNull();
  expect(footer?.querySelectorAll('button')).toHaveLength(1);
  expect(button.form).toBe(footer?.closest('form.right-sidebar-editor') ?? null);

  expect(
    (scope!.compareDocumentPosition(button) &
      document.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING) !==
      0,
  ).toBe(true);
};

test('Plugins settings inspects before installation and manages only the selected workspace', () =>
  settingsFixture(async ({ render, send, button, menu, type, doc }) => {
    await render('workspace-a');
    expect(button('MCP')).toBeUndefined();
    expect(button('技能')).toBeUndefined();
    await press(button('插件'));
    expect(button('MCP').getAttribute('aria-pressed')).toBe('true');
    expect(
      [...doc.querySelectorAll('[aria-label="插件分类"] button')].map((entry) => entry.textContent),
    ).toEqual(['MCP', '技能', '插件市场']);
    await menu('从 GitHub 添加插件');
    const editor = doc.querySelector('.settings-editor-panel')!;
    expect(editor.querySelector('form')).not.toBeNull();
    expect(editor.querySelector('h2')?.textContent).toBe('从 GitHub 添加插件');
    const repoInput = editor.querySelector<HTMLInputElement>('input[placeholder="组织/仓库"]')!;
    expect(doc.getElementById(repoInput.getAttribute('aria-describedby')!)?.textContent).toContain(
      '填写公开 GitHub 仓库的链接',
    );
    const version = editor.querySelector('details')!;
    expect(version.open).toBe(false);
    expect(version.querySelector('summary')?.textContent).toBe('指定版本（可选）');
    expect(version.querySelector('input')?.placeholder).toBe('留空使用默认分支');
    expect(button('添加插件', editor)).toBeUndefined();
    await type(repo);
    await press(button('检查仓库', editor));
    expect(send.at(-1)).toEqual({
      method: 'settings.plugins.inspect',
      generation: 1,
      expectedStoreId: 'store',
      workspaceId: 'workspace-a',
      repository: repo,
    });
    expect(button('检查仓库', editor)).toBeUndefined();
    expect(editor.querySelector('.plugin-preview-summary')?.textContent).toContain(
      inspection.source,
    );
    expect(editor.querySelector('.plugin-settings-detail-note')?.textContent).toBe(
      '1 个外部服务暂不可用。',
    );
    const [contents, technical] = editor.querySelectorAll<HTMLDetailsElement>(
      '.plugin-settings-facts details',
    );
    expect(contents?.open).toBe(false);
    expect(technical?.open).toBe(false);
    expect(contents?.textContent).toContain('chrome-extensions');
    expect(contents?.textContent).toContain('fixture · 暂不支持');
    expect(technical?.textContent).toContain(inspection.revision);
    await type('other/repo');
    expect(button('添加插件', editor)).toBeUndefined();
    await type(repo);
    await press(button('检查仓库', editor));
    expectInstallScope(button('添加插件', editor), '添加到所有工作区');
    await press(button('添加插件', editor));
    expect(send.at(-1)).toEqual({
      method: 'settings.plugins.install',
      generation: 1,
      expectedStoreId: 'store',
      workspaceId: 'workspace-a',
      inspectionId: 'inspection',
    });
    expect(editor.childElementCount).toBe(0);
    const skill = () => button('查看 chrome-extensions 详情，来源：modern-web-guidance');
    const mcp = () => button('管理 fixture（来自 modern-web-guidance）');
    await press(button('技能'));
    expect(skill()).toBeDefined();
    await press(skill());
    expect(editor.textContent).toContain('modern-web-guidance');
    expect(send.some(({ method }) => method === 'settings.plugins.mcp.read')).toBe(false);
    await press(button('MCP'));
    expect(mcp()?.textContent).toContain('来源：modern-web-guidance');
    await press(button('插件市场'));
    const row = button('查看插件市场 modern-web-guidance');
    expect(row.textContent).toBe('modern-web-guidance');
    await press(row);
    expect(editor.querySelector('h2')?.textContent).toBe('modern-web-guidance');
    expect(doc.activeElement).toBe(editor.querySelector('h2'));
    expect(editor.querySelector('[role="switch"]')).toBeNull();
    await press(button('移除插件', editor));
    expect(editor.textContent).toContain('所有工作区都不再使用这个插件的 MCP 和技能');
    expect(send.at(-1)?.method).not.toBe('settings.plugins.remove');
    await press(button('确认移除', editor));
    expect(send.at(-1)).toMatchObject({ method: 'settings.plugins.remove', pluginId: 'package' });
    expect(editor.childElementCount).toBe(0);
    expect(doc.querySelector('[aria-label="插件市场列表"]')).toBeNull();
    expect(button('添加 Context7')).toBeDefined();
    await press(button('MCP'));
    expect(mcp()).toBeUndefined();
    await press(button('技能'));
    expect(skill()).toBeUndefined();
    await menu('添加自定义技能');
    expect(send.find(({ method }) => method === 'settings.plugins.skill.register')).toMatchObject({
      generation: 1,
      expectedStoreId: 'store',
      workspaceId: 'workspace-a',
    });
    expect(button('技能').getAttribute('aria-pressed')).toBe('true');
  }));

test('a retired workspace never presents or installs its delayed GitHub inspection', async () => {
  const delayed =
    Promise.withResolvers<Awaited<ReturnType<NativeSettingsRequestPort['request']>>>();
  await settingsFixture(
    async ({ render, send, button, menu, type, doc }) => {
      await render('workspace-a');
      await press(button('插件'));
      await menu('从 GitHub 添加插件');
      await type(repo);
      await press(button('检查仓库'));
      expect(button('检查中…').disabled).toBe(true);
      await render('workspace-b');
      await act(async () => {
        delayed.resolve({ kind: 'settings.plugins.inspection', inspection });
      });
      expect(doc.querySelector('.settings-editor-panel')?.childElementCount).toBe(0);
      expect(button('添加插件')).toBeUndefined();
      expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.list',
        workspaceId: 'workspace-b',
      });
      await render('workspace-a');
      expect(doc.querySelector('.settings-editor-panel')?.childElementCount).toBe(0);
      expect(send.filter(({ method }) => method === 'settings.plugins.inspect')).toHaveLength(1);
    },
    (input) =>
      input.method === 'settings.plugins.inspect' ? delayed.promise : Promise.resolve(undefined),
  );
});

test('an explicit back aborts the pending GitHub preview, and an installation without a Workspace still applies globally', async () => {
  const delayed =
    Promise.withResolvers<Awaited<ReturnType<NativeSettingsRequestPort['request']>>>();
  let inspecting = 0;
  await settingsFixture(
    async ({ render, send, button, menu, type, doc }) => {
      await render();
      await press(button('插件'));
      await menu('从 GitHub 添加插件');
      await type(repo);
      await press(button('检查仓库'));
      const back = doc.querySelector<HTMLButtonElement>(
        '.native-settings-topbar [data-back-to="list"]',
      )!;
      await press(back);
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.close',
        generation: 1,
        expectedStoreId: 'store',
      });
      await act(async () => {
        delayed.resolve({ kind: 'settings.plugins.inspection', inspection });
      });
      expect(button('添加插件')).toBeUndefined();
      await menu('从 GitHub 添加插件');
      await type(repo);
      await press(button('检查仓库'));
      expectInstallScope(button('添加插件'), '添加到所有工作区');
      await press(button('添加插件'));
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.install',
        workspaceId: undefined,
      });
      await press(button('查看插件市场 modern-web-guidance'));
      expect(doc.querySelector('.settings-editor-panel [role="switch"]')).toBeNull();
      await render('workspace-b');
      expect(button('查看插件市场 modern-web-guidance')).toBeDefined();
    },
    (input) =>
      input.method === 'settings.plugins.inspect' && ++inspecting === 1
        ? delayed.promise
        : Promise.resolve(undefined),
  );
});

test('switching Workspace keeps the existing Profile-scoped custom MCP form and draft', () =>
  settingsFixture(
    async ({ render, button, menu, doc, send }) => {
      await render('workspace-a');
      await press(button('插件'));
      await menu('添加自定义 MCP');
      const name = doc.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
      expect(name).not.toBeNull();
      await act(async () => {
        const w = doc.defaultView!;
        Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(
          name,
          'test-mcp',
        );
        name.dispatchEvent(new w.Event('input', { bubbles: true }));
      });
      const reads = send.filter(({ method }) => method === 'settings.userMcp.read').length;
      await render('workspace-b');
      expect(doc.querySelector('input[aria-label="Name"]')).toBe(name);
      expect(name.value).toBe('test-mcp');
      expect(send.filter(({ method }) => method === 'settings.userMcp.read')).toHaveLength(reads);
      expect(button('MCP').getAttribute('aria-pressed')).toBe('true');
    },
    async (input) =>
      input.method === 'settings.userMcp.read'
        ? {
            kind: 'settings.userMcp',
            observationId: 1,
            storeId: 'store',
            canWrite: true,
            errors: [],
            sources: [],
          }
        : undefined,
  ));

const managedServer = 'mcp-example';
const remotePlugin: NativeInstalledPlugin = {
  ...plugin,
  mcp: [{ name: 'Docs', transport: 'streamable-http', serverId: managedServer, available: true }],
};
const mcpFacts = {
  kind: 'settings.plugins.mcp',
  serverId: managedServer,
  observationId: 4,
  admitted: false,
  canWrite: true,
  canConnect: false,
  loginAllowed: false,
  credentialPresent: false,
  reason: 'mcp_project_approval_pending',
  submissions: [],
} as const;

test('adding a remote marketplace stays in setup and never submits an implicit approval or connection', () =>
  settingsFixture(
    async ({ render, send, button, menu, type, doc }) => {
      await render('workspace-a', 'session-a');
      await press(button('插件'));
      await menu('从 GitHub 添加插件');
      const editor = doc.querySelector('.settings-editor-panel')!;
      await type(repo);
      await press(button('检查仓库', editor));
      expect(editor.textContent).toContain('添加后可确认外部服务来源并连接');
      await press(button('添加插件', editor));
      expect(editor.querySelector('h2')?.textContent).toBe('modern-web-guidance');
      expect(button('确认来源', editor)).toBeDefined();
      expect(button('连接 MCP', editor)).toBeUndefined();
      expect(send.map(({ method }) => method)).toContain('settings.plugins.mcp.read');
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBe(false);
    },
    async (input) => {
      switch (input.method) {
        case 'settings.plugins.inspect':
          return {
            kind: 'settings.plugins.inspection',
            inspection: { ...inspection, mcp: remotePlugin.mcp },
          };
        case 'settings.plugins.install':
          return { kind: 'settings.plugins.list', plugins: [remotePlugin] };
        case 'settings.plugins.mcp.read':
          return mcpFacts;
        default:
          return undefined;
      }
    },
  ));

test('market rows never project a retired Workspace response into either capability list', async () => {
  const older = Promise.withResolvers<NativeResult>();
  const later = Promise.withResolvers<NativeResult>();
  let workspaceVisits = 0;
  await settingsFixture(
    async ({ render, send, button }) => {
      await render('workspace-a');
      await press(button('插件'));
      const mcp = () => button('管理 Docs（来自 modern-web-guidance）');
      const skill = () => button('查看 chrome-extensions 详情，来源：modern-web-guidance');
      expect(mcp()).toBeDefined();
      await render('workspace-b');
      expect(mcp()).toBeUndefined();
      await render('workspace-a');
      expect(mcp()).toBeUndefined();
      await act(async () =>
        older.resolve({ kind: 'settings.plugins.list', plugins: [remotePlugin] }),
      );
      expect(mcp()).toBeUndefined();
      await press(button('技能'));
      expect(skill()).toBeUndefined();
      await act(async () =>
        later.resolve({
          kind: 'settings.plugins.list',
          plugins: [remotePlugin],
        }),
      );
      expect(skill()).toBeDefined();
      await press(button('MCP'));
      expect(mcp()).toBeDefined();
      expect(send.filter(({ method }) => method === 'settings.plugins.list')).toHaveLength(3);
      expect(send.some(({ method }) => method.startsWith('settings.plugins.mcp.'))).toBe(false);
    },
    async (input) => {
      if (input.method !== 'settings.plugins.list') return undefined;
      if (input.workspaceId === 'workspace-b') return older.promise;
      if (++workspaceVisits === 1) return undefined;
      return later.promise;
    },
    [remotePlugin],
  );
});

test('managed MCP asks only the exact observed source and returns to native conversation approval', () =>
  settingsFixture(
    async ({ render, send, button, doc, closes }) => {
      await render('workspace-a');
      await press(button('插件'));
      await press(button('管理 Docs（来自 modern-web-guidance）'));
      expect(doc.body.textContent).toContain('打开一条会话后，即可连接外部服务。');
      expect(send.some(({ method }) => method.startsWith('settings.plugins.mcp.'))).toBe(false);
      await render('workspace-a', 'session-a');
      const scope = {
        generation: 1,
        expectedStoreId: 'store',
        workspaceId: 'workspace-a',
        sessionId: 'session-a',
        pluginId: 'package',
        serverId: managedServer,
      };
      expect(send.at(-1)).toEqual({ ...scope, method: 'settings.plugins.mcp.read' });
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBe(false);
      expect(button('连接 MCP')).toBeUndefined();
      await press(button('确认来源'));
      expect(send.at(-1)).toEqual({
        ...scope,
        method: 'settings.plugins.mcp.submit',
        observationId: 4,
        operation: 'approve',
      });
      expect(closes()).toBe(1);
      expect(button('确认来源')).toBeUndefined();
    },
    async (input) => {
      if (input.method === 'settings.plugins.mcp.read') return mcpFacts;
      if (input.method === 'settings.plugins.mcp.submit')
        return {
          kind: 'settings.plugins.mcp.submission',
          submission: { commandId: 'approve-command', phase: 'pending', operation: 'approve' },
        };
      return undefined;
    },
    [remotePlugin],
  ));

test('managed MCP rejects a mismatched source and stale Session; only queries the original recovery command', async () => {
  const retired = Promise.withResolvers<NativeResult>();
  await settingsFixture(
    async ({ render, send, button, doc }) => {
      await render('workspace-a', 'session-a');
      await press(button('插件'));
      await press(button('管理 Docs（来自 modern-web-guidance）'));
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.mcp.read',
        sessionId: 'session-a',
      });
      await render('workspace-a', 'wrong-reply-session');
      await act(async () => retired.resolve(mcpFacts));
      expect(button('确认来源')).toBeUndefined();
      expect(button('连接 MCP')).toBeUndefined();
      expect(doc.body.textContent).toContain('暂时无法读取此 MCP 的状态');
      await render('workspace-a', 'not-selected-session');
      expect(doc.body.textContent).toContain('当前配置未选择此服务。');
      expect(button('连接 MCP')).toBeUndefined();
      expect(button('登录 MCP')).toBeUndefined();
      await render('workspace-a', 'session-b');
      expect(button('确认来源')).toBeUndefined();
      await press(button('登录 MCP'));
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.mcp.submit',
        sessionId: 'session-b',
        pluginId: 'package',
        serverId: managedServer,
        operation: 'login',
        observationId: 4,
      });
      expect(button('登录 MCP')).toBeUndefined();
      await press(button('核对原操作'));
      expect(
        send
          .slice()
          .reverse()
          .find(({ method }) => method === 'settings.plugins.mcp.lookup'),
      ).toMatchObject({
        commandId: 'login-command',
        sessionId: 'session-b',
        serverId: managedServer,
      });
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(1);
    },
    async (input) => {
      if (input.method === 'settings.plugins.mcp.read') {
        if (input.sessionId === 'session-a') return retired.promise;
        if (input.sessionId === 'wrong-reply-session')
          return { ...mcpFacts, serverId: 'unrelated-source' };
        if (input.sessionId === 'not-selected-session')
          return {
            ...mcpFacts,
            admitted: true,
            canConnect: false,
            reason: 'mcp_server_not_selected',
          };
        return {
          ...mcpFacts,
          admitted: true,
          canConnect: true,
          loginAllowed: true,
          reason: undefined,
        };
      }
      if (input.method === 'settings.plugins.mcp.submit')
        return {
          kind: 'settings.plugins.mcp.submission',
          submission: { commandId: 'login-command', phase: 'outcome_unknown', operation: 'login' },
        };
      if (input.method === 'settings.plugins.mcp.lookup')
        return {
          kind: 'settings.plugins.mcp.submission',
          submission: { commandId: 'login-command', phase: 'completed', operation: 'login' },
        };
      return undefined;
    },
    [remotePlugin],
  );
});

test('reopening managed MCP details shows verified history without hiding an unresolved original', () => {
  let unresolved = false;
  return settingsFixture(
    async ({ render, send, button, doc }) => {
      await render('workspace-a', 'session-a');
      await press(button('插件'));
      const editor = doc.querySelector('.settings-editor-panel')!;
      const open = () => press(button('管理 Docs（来自 modern-web-guidance）'));
      const back = () =>
        press(
          doc.querySelector<HTMLButtonElement>('.native-settings-topbar [data-back-to="list"]')!,
        );
      await open();
      expect(editor.textContent).toContain('此会话的连接请求已完成。');
      expect(editor.textContent).not.toContain('已连接');
      await back();
      await open();
      expect(editor.textContent).toContain('此会话的连接请求已完成。');
      await back();

      unresolved = true;
      await open();
      expect(editor.textContent).not.toContain('此会话的连接请求已完成。');
      expect(editor.textContent).toContain('尚未确认结果');
      expect(button('连接 MCP', editor)).toBeUndefined();
      expect(button('核对原操作', editor)).toBeDefined();
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBe(false);
    },
    async (input) =>
      input.method === 'settings.plugins.mcp.read'
        ? {
            ...mcpFacts,
            admitted: true,
            canConnect: true,
            reason: undefined,
            submissions: [
              ...(unresolved
                ? [
                    {
                      commandId: 'not-yet-confirmed',
                      phase: 'outcome_unknown',
                      operation: 'login',
                    } as const,
                  ]
                : []),
              { commandId: 'verified-connect', phase: 'completed', operation: 'connect' },
            ],
          }
        : undefined,
    [remotePlugin],
  );
});

test('same-name markets expose their exact origin without changing standalone entries', async () => {
  const fork: NativeInstalledPlugin = {
    ...remotePlugin,
    source: 'https://github.com/example-fork/modern-web-guidance',
    pluginId: 'fork-package',
    mcp: [{ ...remotePlugin.mcp[0]!, serverId: 'fork-server' }],
  };
  const standalone: NativeInstalledPlugin = {
    ...remotePlugin,
    source: 'https://github.com/example-org/distinct',
    pluginId: 'distinct-package',
    manifest: { name: 'Distinct' },
    mcp: [],
    skills: [],
  };
  let installed = [remotePlugin, fork, standalone];
  await settingsFixture(
    async ({ render, send, button, doc }) => {
      await render('workspace-a', 'session-a');
      await press(button('插件'));
      const originalMcp =
        '管理 Docs（来自 modern-web-guidance · GoogleChrome/modern-web-guidance）';
      const forkMcp = '管理 Docs（来自 modern-web-guidance · example-fork/modern-web-guidance）';
      expect(button(originalMcp)?.textContent).toContain('GoogleChrome/modern-web-guidance');
      expect(button(forkMcp)?.textContent).toContain('example-fork/modern-web-guidance');
      expect(button('管理 Docs')?.textContent).toContain('https://example.com/mcp');
      await press(button(forkMcp));
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.mcp.read',
        pluginId: 'fork-package',
        serverId: 'fork-server',
        sessionId: 'session-a',
      });
      expect(button('连接 MCP')).toBeDefined();
      const editor = doc.querySelector('.settings-editor-panel')!;
      expect(editor.textContent).toContain('example-fork/modern-web-guidance');
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBe(false);
      await press(button('技能'));
      expect(
        button(
          '查看 chrome-extensions 详情，来源：modern-web-guidance · example-fork/modern-web-guidance',
        )?.textContent,
      ).toContain('example-fork/modern-web-guidance');
      await press(button('插件市场'));
      expect(button('查看插件市场 Distinct')?.textContent).not.toContain('example-org/distinct');
      await press(button('查看插件市场 modern-web-guidance · GoogleChrome/modern-web-guidance'));
      expect(editor.textContent).toContain('GoogleChrome/modern-web-guidance');
      await press(button('移除插件'));
      await press(button('确认移除'));
      expect(send.at(-1)).toMatchObject({ method: 'settings.plugins.remove', pluginId: 'package' });
      expect(button('查看插件市场 modern-web-guidance')).toBeDefined();
      expect(button('查看插件市场 Distinct')).toBeDefined();
      await press(button('MCP'));
      expect(button('管理 Docs')).toBeDefined();
      await press(button('管理 Docs（来自 modern-web-guidance）'));
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.mcp.read',
        pluginId: 'fork-package',
        serverId: 'fork-server',
      });
      await press(button('技能'));
      expect(button('查看 chrome-extensions 详情，来源：modern-web-guidance')).toBeDefined();
    },
    async (input) => {
      if (input.method === 'settings.plugins.list')
        return { kind: 'settings.plugins.list', plugins: installed };
      if (input.method === 'settings.plugins.remove') {
        installed = installed.filter(({ pluginId }) => pluginId !== input.pluginId);
        return { kind: 'settings.plugins.list', plugins: installed };
      }
      if (input.method === 'settings.plugins.mcp.read')
        return { ...mcpFacts, serverId: input.serverId, admitted: true, canConnect: true };
      if (input.method === 'settings.userMcp.read')
        return {
          kind: 'settings.userMcp',
          observationId: 1,
          storeId: 'store',
          canWrite: true,
          errors: [],
          sources: [
            {
              id: 'custom-docs',
              name: 'Docs',
              transport: 'http',
              address: 'https://example.com/mcp',
              enabled: true,
              configured: true,
              diagnostics: [],
              authentication: { policy: 'oauth', status: 'unknown', loginAllowed: true },
              connection: { state: 'ready', generation: 2, toolCount: 1 },
            },
          ],
        };
      return undefined;
    },
    installed,
  );
});

test('market checks explicitly, previews without writing, and publishes only on confirmation', async () => {
  let changed = false;
  const originalManifest = { ...inspection.manifest, version: '2.0.0' };
  const next = {
    ...plugin,
    revision: 'b'.repeat(40),
    manifest: originalManifest,
  };
  await settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace');
      await press(button('插件'));
      await act(async () => button('插件市场').click());
      await act(async () => button(`查看插件市场 ${plugin.manifest.name}`).click());
      expect(send.some((request) => request.method === 'settings.plugins.checkUpdate')).toBe(false);
      await act(async () => button('检查更新').click());
      expect(doc.querySelector('[role="status"]')?.textContent).toBe('已是当前来源的最新版本。');
      changed = true;
      await act(async () => button('检查更新').click());
      expect(doc.querySelector('.plugin-settings-form')?.textContent).toContain('2.0.0');
      expect(doc.querySelector('.plugin-settings-form')?.textContent).toContain(
        `${inspection.revision.slice(0, 8)} → ${next.revision.slice(0, 8)}`,
      );
      expect(doc.querySelector('.plugin-settings-facts details[open]')).not.toBeNull();
      expect(send.filter((request) => request.method === 'settings.plugins.update')).toBeEmpty();
      await act(async () => button('取消').click());
      expect(button('确认更新')).toBeUndefined();
      await act(async () => button('检查更新').click());
      await act(async () => button('确认更新').click());
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.update',
        inspectionId: inspection.inspectionId,
      });
      expect(doc.querySelector('[role="status"]')?.textContent).toBe('市场已更新。');
    },
    async (request) => {
      if (request.method === 'settings.plugins.checkUpdate')
        return {
          kind: 'settings.plugins.inspection',
          inspection: changed
            ? { ...inspection, revision: next.revision, manifest: next.manifest }
            : inspection,
        };
      if (request.method === 'settings.plugins.update')
        return { kind: 'settings.plugins.list', plugins: [next] };
      return undefined;
    },
    [{ ...plugin, ref: null, manifest: originalManifest }],
  );
});

test('an installed market exposes its exact GitHub repository in its detail only', async () => {
  await settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace');
      await press(button('插件'));
      await press(button('插件市场'));
      expect(doc.querySelector('.plugin-settings-repository')).toBeNull();
      await press(button(`查看插件市场 ${plugin.manifest.name}`));
      const link = doc.querySelector<HTMLAnchorElement>('a.plugin-settings-repository')!;
      expect(link.getAttribute('href')).toBe(`https://github.com/${repo}`);
      expect(link.textContent).toContain(`github.com/${repo}`);
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener noreferrer');
      expect(doc.querySelectorAll('a.plugin-settings-repository')).toHaveLength(1);
    },
    undefined,
    [{ ...plugin, source: repo }],
  );
});

test.each([
  ['plugin_store_current_damaged', '此市场的本地记录无法读取。原数据已保留，请从备份恢复后重试。'],
  ['plugin_store_current_unsupported', '此市场的本地记录需要更新版本的 Kite，原数据未改动。'],
])('market install reports %s without treating it as a successful install', (code, message) =>
  settingsFixture(
    async ({ render, button, menu, type, doc, send }) => {
      await render('workspace-a');
      await press(button('插件'));
      await menu('从 GitHub 添加插件');
      await type(repo);
      await press(button('检查仓库'));
      await press(button('添加插件'));
      expect(doc.querySelector('.settings-editor-panel [role="alert"]')?.textContent).toBe(message);
      expect(button('查看插件市场 modern-web-guidance')).toBeUndefined();
      expect(send.filter(({ method }) => method === 'settings.plugins.install')).toHaveLength(1);
    },
    async ({ method }) => {
      if (method === 'settings.plugins.install') throw Error(code);
      return undefined;
    },
  ));

test('featured MCP is available without a catalogue download and uses the scoped add editor', () => {
  const sources: NativeUserMcpFacts['sources'] = [];
  return settingsFixture(
    async ({ render, send, button, doc }) => {
      await render('workspace-a');
      await press(button('插件'));
      await press(button('插件市场'));
      expect(button('添加 Microsoft Learn')).toBeDefined();
      await press(button('添加 Context7'));
      const editor = doc.querySelector('.settings-editor-panel')!;
      expect(editor.querySelector('h2')?.textContent).toBe('新增 MCP');
      const [name, address] = editor.querySelectorAll<HTMLInputElement>('form input');
      expect(name?.value).toBe('Context7');
      expect(address?.value).toBe('https://mcp.context7.com/mcp');
      expect(doc.activeElement).toBe(name ?? null);
      expect(send.some(({ method }) => method === 'settings.userMcp.submit')).toBe(false);

      await press(button('取消', editor));
      expect(editor.querySelector('h2')).toBeNull();
      expect(send.some(({ method }) => method === 'settings.userMcp.submit')).toBe(false);
      await press(button('插件市场'));
      await press(button('添加 Context7'));
      await press(button('添加', editor));

      const submissions = () => send.filter(({ method }) => method === 'settings.userMcp.submit');
      expect(submissions()).toEqual([
        {
          method: 'settings.userMcp.submit',
          generation: 1,
          observationId: 1,
          operation: {
            kind: 'add',
            name: 'Context7',
            entry: { type: 'http', url: 'https://mcp.context7.com/mcp' },
          },
        },
      ]);
      expect(editor.querySelector('h2')).toBeNull();
      expect(button('管理 Context7')).toBeDefined();
      await press(button('插件市场'));
      await press(button('添加 Context7'));
      expect(editor.querySelector('h2')?.textContent).toBe('Context7');
      expect(submissions()).toHaveLength(1);
    },
    async (request) => {
      if (request.method === 'settings.userMcp.read')
        return {
          kind: 'settings.userMcp',
          storeId: 'store',
          observationId: 1,
          canWrite: true,
          errors: [],
          sources: [...sources],
        };
      if (request.method === 'settings.userMcp.submit' && request.operation.kind === 'add') {
        sources.push({
          id: `mcp-${'f'.repeat(64)}`,
          name: request.operation.name,
          transport: 'http',
          address: 'https://mcp.context7.com/mcp',
          enabled: true,
          configured: true,
          diagnostics: [],
          authentication: { policy: 'auto', status: 'unknown', loginAllowed: false },
          connection: { state: 'disconnected', generation: null, toolCount: null },
        });
        return {
          kind: 'settings.userMcp.submission',
          commandId: 'market-add',
          storeId: 'store',
          operation: request.operation,
          phase: 'completed',
          association: 'current',
        };
      }
      return undefined;
    },
  );
});

function marketSource(id: string, address: string): NativeUserMcpFacts['sources'][number] {
  return {
    id,
    address,
    name: 'Same name',
    transport: 'http',
    enabled: true,
    configured: true,
    diagnostics: [],
    authentication: { policy: 'auto', status: 'unknown', loginAllowed: false },
    connection: { state: 'disconnected', generation: null, toolCount: null },
  };
}

const learnAddress = 'https://learn.microsoft.com/api/mcp';
const storefrontMcpFacts = (sources: NativeUserMcpFacts['sources']): NativeUserMcpFacts => ({
  kind: 'settings.userMcp',
  storeId: 'store',
  observationId: 7,
  canWrite: true,
  errors: [],
  sources,
});

test('storefront offers preset detail and opens the existing prefilled MCP editor without writing', () =>
  settingsFixture(
    async ({ render, send, button, doc }) => {
      await render('workspace-a');
      expect(button('已添加')).toBeUndefined();
      expect(send.some(({ method }) => method === 'settings.plugins.list')).toBe(false);
      const entry = button('查看 Microsoft Learn 详情');
      const row = entry.closest('li')!;
      expect([...row.querySelectorAll('button')]).toEqual([entry]);
      expect(entry.textContent).toContain('Microsoft Learn');
      await press(entry);
      const dialog = doc.querySelector('.kite-storefront-dialog')!;
      expect(dialog.querySelector('h2')?.textContent).toBe('Microsoft Learn');
      expect(dialog.textContent).not.toContain('可以这样问');
      expect(dialog.querySelector('.kite-storefront-source')).not.toBeNull();
      await press(button('添加 MCP', dialog));
      expect(doc.querySelector('.kite-storefront-dialog')).toBeNull();
      const panel = doc.querySelector('.settings-editor-panel')!;
      expect(panel.querySelector('h2')?.textContent).toBe('插件详情');
      expect(panel.textContent).toContain(learnAddress);
      expect(button('添加到 Kite', panel)).toBeDefined();
      expect(send.some(({ method }) => method === 'settings.userMcp.submit')).toBe(false);
    },
    async (request) =>
      request.method === 'settings.userMcp.read' ? storefrontMcpFacts([]) : undefined,
    [],
    true,
  ));

test.each([
  false,
  true,
])('storefront manage resolves observed identity after delayed settings read (removed=%s)', (removed) => {
  const target = marketSource('mcp-' + 'f'.repeat(64), learnAddress);
  const other = marketSource('mcp-' + 'b'.repeat(64), 'https://example.com/mcp');
  const delayed = Promise.withResolvers<NativeResult>();
  let reads = 0;
  return settingsFixture(
    async ({ render, send, button, doc }) => {
      await render('workspace-a');
      const search = doc.querySelector<HTMLInputElement>('input[aria-label="搜索插件"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
          search,
          'Microsoft',
        );
        search.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
      await press(button('查看 Microsoft Learn 详情'));
      await press(button('管理', doc.querySelector('.kite-storefront-dialog')!));
      const panel = doc.querySelector('.settings-editor-panel')!;
      expect(panel.querySelector('h2')).toBeNull();
      await act(async () =>
        delayed.resolve(storefrontMcpFacts(removed ? [other] : [other, target])),
      );
      if (removed) expect(panel.querySelector('h2')).toBeNull();
      else {
        expect(panel.querySelector('h2')?.textContent).toBe('Same name');
        expect(panel.textContent).toContain(learnAddress);
        expect(panel.textContent).not.toContain(other.address);
      }
      expect(search.isConnected).toBeTrue();
      expect(search.value).toBe('Microsoft');
      expect(send.some(({ method }) => method === 'settings.userMcp.submit')).toBe(false);
    },
    async (request) =>
      request.method === 'settings.userMcp.read'
        ? ++reads === 1
          ? storefrontMcpFacts([target, other])
          : delayed.promise
        : undefined,
    [],
    true,
  );
});

test('storefront 添加插件 opens the existing GitHub editor without inspection or writes', () =>
  settingsFixture(
    async ({ render, button, doc, type, send }) => {
      await render('workspace-a');
      await press(button('添加插件'));
      const panel = doc.querySelector('.settings-editor-panel')!;
      expect(panel.querySelector('h2')?.textContent).toBe('从 GitHub 添加插件');
      await type('GoogleChrome/modern-web-guidance');
      expect(panel.querySelector<HTMLInputElement>('input')?.value).toBe(repo);
      expect(
        send.some(
          ({ method }) =>
            method === 'settings.plugins.inspect' || method === 'settings.plugins.install',
        ),
      ).toBe(false);
    },
    undefined,
    [],
    true,
  ));

test('storefront never offers bundled abilities in featured, category or search', async () => {
  const { curatedPluginEntries, selectPluginEntries } = await import(
    '../../src/native-plugin-storefront'
  );
  const builtin = {
    id: 'builtin:document',
    name: '演示文稿',
    description: '制作办公文件。',
    kind: 'skill',
    work: 'content',
    builtin: true,
    featured: true,
  } as const;
  const items = [...curatedPluginEntries, builtin];
  expect(curatedPluginEntries.some((entry) => entry.builtin)).toBeFalse();
  expect(
    selectPluginEntries(items, 'all', undefined, '').some((entry) => entry.id === builtin.id),
  ).toBeFalse();
  expect(selectPluginEntries(items, 'skill', 'content', '')).toEqual([]);
  expect(selectPluginEntries(items, 'all', undefined, '演示文稿')).toEqual([]);
  expect(selectPluginEntries(items, 'mcp', 'development', 'Microsoft')).toHaveLength(1);
  return settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      expect(storefront.textContent).not.toContain('演示文稿');
      await press(button('技能', storefront));
      expect(storefront.textContent).not.toContain('演示文稿');
      expect(storefront.querySelectorAll('.kite-storefront-row').length).toBeGreaterThan(0);
    },
    undefined,
    [],
    true,
  );
});

test('storefront home shows featured entries once but keeps them in categories and search', () =>
  settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      const microsoft = () =>
        storefront.querySelectorAll('[aria-label="查看 Microsoft Learn 详情"]');
      expect(storefront.querySelector('[aria-label="精选"]')?.textContent).toContain(
        'Microsoft Learn',
      );
      expect(microsoft()).toHaveLength(1);
      await press(button('开发与调试：更多', storefront));
      expect(microsoft()).toHaveLength(1);
      await press(button('发现插件', storefront));
      const search = storefront.querySelector<HTMLInputElement>('input[type="search"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
          search,
          'Microsoft Learn',
        );
        search.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
      expect(microsoft()).toHaveLength(1);
      expect(storefront.querySelector('[aria-label="精选"]')).toBeNull();
    },
    undefined,
    [],
    true,
  ));

test('storefront descriptions follow the app language without adding a local control', () =>
  settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace-a');
      const chrome = button('查看 Chrome DevTools 详情');
      expect(chrome?.textContent).toContain('检查和调试 Chrome 页面');
      await press(chrome);
      const dialog = doc.querySelector('.kite-storefront-dialog')!;
      expect(dialog.textContent).toContain('查看控制台、网络请求和性能记录');
      expect(button('EN', dialog)).toBeUndefined();
      expect(button('中文', dialog)).toBeUndefined();
      await render('workspace-a', undefined, 'en');
      expect(dialog.querySelector('p')?.lang).toBe('en');
      expect(dialog.textContent).toContain('Use console logs, network requests');
      expect(dialog.textContent).toContain('需按来源说明在本机配置。');
      expect(dialog.querySelector('a')?.href).toContain('github.com/ChromeDevTools');
      await press(button('关闭详情', dialog));
      expect(button('查看 Chrome DevTools 详情')?.textContent).toContain(
        'Inspect and debug Chrome',
      );
      expect(doc.querySelector('[aria-label="简介语言"]')).toBeNull();
    },
    undefined,
    [],
    true,
  ));

test('skill descriptions share the language choice but keep the original install handoff', () =>
  settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace-a');
      await press(button('技能'));
      const search = doc.querySelector<HTMLInputElement>('input[aria-label="搜索插件"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
          search,
          'Internal Comms',
        );
        search.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
      const entry = button('查看 Internal Comms 详情');
      expect(entry.textContent).toContain('起草团队内部沟通稿');
      await press(entry);
      const dialog = doc.querySelector('.kite-storefront-dialog')!;
      expect(dialog.textContent).toContain('参考示例起草项目更新');
      expect(dialog.querySelector('a')?.href).toContain('anthropics/skills');
      expect(button('EN', dialog)).toBeUndefined();
      await render('workspace-a', undefined, 'en');
      expect(dialog.querySelector('p')?.lang).toBe('en');
      expect(dialog.textContent).toContain('Use examples to draft project updates');
      await press(button('添加技能', dialog));
      const panel = doc.querySelector('.settings-editor-panel')!;
      expect(panel.textContent).toContain('anthropics/skills');
      expect(send.some(({ method }) => method === 'settings.skills.install')).toBe(false);
    },
    async (request) => {
      if (request.method !== 'settings.skills.open') return;
      return {
        kind: 'settings.skills.page',
        readId: request.readId,
        scope: { generation: request.generation, storeId: 'store' },
        page: {
          version: 1,
          storeId: 'store',
          scope: 'user',
          revision: 'b'.repeat(64),
          availability: 'available',
          reason: null,
          entries: [],
          nextAfterId: null,
          complete: true,
        },
      };
    },
    [],
    true,
  ));

test('workspace MCP is separate from the global list, scoped to a current session and clear on switch', async () => {
  return settingsFixture(
    async ({ render, doc, send, button }) => {
      await render();
      await press(button('插件'));
      expect(doc.querySelector('details[aria-label="工作区 MCP"]')).toBeNull();
      await render('workspace', 'session');
      const details = doc.querySelector<HTMLDetailsElement>('details[aria-label="工作区 MCP"]')!;
      expect(details).not.toBeNull();
      expect(send.some((r) => r.method === 'settings.workspaceMcp.read')).toBe(false);
      await act(async () => {
        details.open = true;
        details.dispatchEvent(new doc.defaultView!.Event('toggle'));
      });
      expect(details.textContent).toContain('qa-workspace · 待确认来源');
      expect(details.textContent).not.toContain('已连接');
      expect(send.find((r) => r.method === 'settings.workspaceMcp.read')).toMatchObject({
        workspaceId: 'workspace',
        sessionId: 'session',
      });
      await render('other', 'elsewhere');
      expect(doc.body.textContent).not.toContain('qa-workspace');
    },
    async (request) => {
      if (request.method !== 'settings.workspaceMcp.read') return;
      const { method: _, ...scope } = request;
      return {
        kind: 'settings.workspaceMcp.directory',
        directoryScope: scope,
        sources: [{ name: 'qa-workspace', state: 'needs_approval' }],
      };
    },
  );
});
