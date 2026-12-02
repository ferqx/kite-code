import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useState } from 'react';
import type { NativeUserMcpFacts, NativeUserMcpOperation } from '../../src/mcp-bridge';
import type {
  NativeEvent,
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
    emit(event: NativeEvent): Promise<void>;
  }) => Promise<void>,
  middleware?: (input: NativeRequest) => Promise<NativeResult | undefined>,
  seed: NativeInstalledPlugin[] = [],
  inline = false,
  onTryExample?: (text: string) => void,
  observeProgress = false,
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
  const watchers = new Set<(event: NativeEvent) => void>();
  const bridge: NativeSettingsRequestPort = {
    ...(observeProgress
      ? {
          watch(listener: (event: NativeEvent) => void) {
            watchers.add(listener);
            return () => watchers.delete(listener);
          },
        }
      : {}),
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
      emit: (event) =>
        act(async () => {
          for (const listener of watchers) listener(event);
        }),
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
    expect(doc.querySelector('.plugin-market-picks')).toBeNull();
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
      expect(button('检查仓库').getAttribute('aria-disabled')).toBe('true');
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

test('managed STDIO presents its launcher and waits for an explicit connection after source approval', () => {
  const launch = '["npx","--prefix","${PLUGIN_DATA}","fixture"]';
  const connect = Promise.withResolvers<NativeResult>();
  const local = {
    ...remotePlugin,
    mcp: [{ ...remotePlugin.mcp[0]!, transport: 'stdio' as const }],
  };
  let approved = false;
  return settingsFixture(
    async ({ render, send, button, doc, closes }) => {
      await render('workspace-a');
      await press(button('插件'));
      await press(button('管理 Docs（来自 modern-web-guidance）'));
      expect(doc.body.textContent).toContain('打开一条会话后，即可连接本地 STDIO 服务。');
      await render('workspace-a', 'pending-approval');
      expect(doc.querySelector('.plugin-settings-mcp-controls code')?.textContent).toBe(launch);
      expect(button('连接 MCP')).toBeUndefined();
      expect(button('登录')).toBeUndefined();
      await press(button('确认来源'));
      expect(closes()).toBe(1);
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(1);
      approved = true;
      await render('workspace-a', 'after-approval');
      const target = button('连接 MCP');
      target.focus();
      await press(target);
      expect(target.disabled).toBe(true);
      expect(doc.querySelector('.plugin-settings-mcp-controls')?.getAttribute('aria-busy')).toBe(
        'true',
      );
      expect(doc.body.textContent).not.toContain('此会话的连接请求已完成。');
      await act(async () =>
        connect.resolve({
          kind: 'settings.plugins.mcp.submission',
          submission: { commandId: 'connect-command', phase: 'completed', operation: 'connect' },
        }),
      );
      expect(doc.querySelector('.plugin-settings-mcp-controls')?.getAttribute('aria-busy')).toBe(
        'false',
      );
      expect(doc.body.textContent).toContain('此会话的连接请求已完成。');
      expect(button('连接 MCP')).toBe(target);
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(2);
    },
    async (input) => {
      if (input.method === 'settings.plugins.mcp.read')
        return {
          ...mcpFacts,
          launch,
          admitted: approved,
          canConnect: approved,
          reason: approved ? undefined : mcpFacts.reason,
        };
      if (input.method === 'settings.plugins.mcp.submit')
        return input.operation === 'connect'
          ? connect.promise
          : {
              kind: 'settings.plugins.mcp.submission',
              submission: { commandId: 'approve-command', phase: 'pending', operation: 'approve' },
            };
      return undefined;
    },
    [local],
  );
});

test('managed MCP rejects a mismatched source and stale Session; only queries the original recovery command', async () => {
  const retired = Promise.withResolvers<NativeResult>();
  let loginSubmitted = false;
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
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBeFalse();
      await press(button('在浏览器中登录'));
      expect(send.find(({ method }) => method === 'settings.plugins.mcp.submit')).toMatchObject({
        method: 'settings.plugins.mcp.submit',
        sessionId: 'session-b',
        pluginId: 'package',
        serverId: managedServer,
        operation: 'login',
        observationId: 4,
      });
      expect(doc.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
        '暂时无法确认',
      );
      await press(button('稍后登录'));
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
          submissions: loginSubmitted
            ? [{ commandId: 'login-command', phase: 'outcome_unknown', operation: 'login' }]
            : [],
        };
      }
      if (input.method === 'settings.plugins.mcp.submit') {
        loginSubmitted = true;
        return {
          kind: 'settings.plugins.mcp.submission',
          submission: { commandId: 'login-command', phase: 'outcome_unknown', operation: 'login' },
        };
      }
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
      const footer = doc.querySelector('.settings-editor-panel .right-sidebar-editor-footer')!;
      const checkUpdate = button('检查更新');
      checkUpdate.focus();
      expect(footer.contains(checkUpdate)).toBe(true);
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
      expect(doc.querySelector('.plugin-preview-summary')).toBeNull();
      expect(button('确认更新', footer)).toBe(checkUpdate);
      expect(doc.activeElement).toBe(checkUpdate);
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

test('a pending market update keeps the preview and offers only recovery in the footer', async () => {
  const next = { ...plugin, revision: 'b'.repeat(40) };
  let complete = false;
  await settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace');
      await press(button('插件'));
      await press(button('插件市场'));
      await press(button(`查看插件市场 ${plugin.manifest.name}`));
      const footer = doc.querySelector('.settings-editor-panel .right-sidebar-editor-footer')!;
      await press(button('检查更新', footer));
      await press(button('确认更新', footer));
      expect(footer.querySelector('[role="alert"]')?.textContent).toContain('原注册仍在进行');
      expect(doc.querySelector('.plugin-settings-form')?.textContent).toContain('发现更新');
      expect(footer.querySelectorAll('button')).toHaveLength(1);
      complete = true;
      await press(button('核对注册结果', footer));
      expect(send.filter(({ method }) => method === 'settings.plugins.update')).toHaveLength(1);
      expect(footer.querySelector('[role="status"]')?.textContent).toBe('市场已更新。');
      expect(button('检查更新', footer)).toBeDefined();
    },
    async (request) => {
      if (request.method === 'settings.plugins.checkUpdate')
        return {
          kind: 'settings.plugins.inspection',
          inspection: { ...inspection, revision: next.revision },
        };
      if (request.method === 'settings.plugins.update') throw Error('fixture_lost_ack');
      if (request.method === 'settings.plugins.registration')
        return complete
          ? { kind: 'settings.plugins.registration', state: 'installed', plugin: next }
          : { kind: 'settings.plugins.registration', state: 'pending' };
      return undefined;
    },
    [{ ...plugin, ref: null }],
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
      const body = doc.querySelector('.settings-editor-panel .right-sidebar-editor-body')!;
      expect(body.contains(link)).toBe(true);
      expect(body.querySelector('.plugin-settings-description')?.textContent).toBe('插件简介');
      expect(body.querySelector('details[open]')).toBeNull();
    },
    undefined,
    [{ ...plugin, source: repo, manifest: { ...plugin.manifest, description: '插件简介' } }],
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

test('storefront management opens the installed settings without presenting an add form', () =>
  settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace-a');
      await press(button('管理插件'));
      expect(button('关闭设置')).toBeDefined();
      expect(doc.querySelector('.settings-editor-panel form') === null).toBeTrue();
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
  const { selectPluginEntries } = await import('../../src/native-plugin-storefront');
  const builtin = {
    id: 'builtin:document',
    name: '内置文档预览能力',
    description: '制作办公文件。',
    kind: 'skill',
    work: 'content',
    builtin: true,
    featured: true,
  } as const;
  const items = [builtin];
  expect(
    selectPluginEntries(items, 'all', undefined, '').some((entry) => entry.id === builtin.id),
  ).toBeFalse();
  expect(selectPluginEntries(items, 'skill', 'content', '')).toEqual([]);
  expect(selectPluginEntries(items, 'all', undefined, '内置文档预览能力')).toEqual([]);
  return settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      expect(storefront.textContent).not.toContain('内置文档预览能力');
      await press(button('技能', storefront));
      expect(storefront.textContent).not.toContain('内置文档预览能力');
      expect(storefront.textContent).toContain('Word 文档编辑与修订');
      expect(button('查看 Chrome DevTools MCP 详情', storefront)).toBeUndefined();
    },
    undefined,
    [],
    true,
  );
});

test('storefront keeps source-only plugin package details alongside GitHub recommendations', () =>
  settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      expect(storefront.querySelector('[aria-label="精选"]')).toBeNull();
      expect(button('查看 DeepWiki 详情')).toBeUndefined();
      expect(button('查看 Astro Docs 详情')).toBeUndefined();
      expect(button('查看 JSON Canvas 详情')).toBeUndefined();
      await press(button('研究：更多', storefront));
      await press(button('查看 Web Search 详情', storefront));
      const dialog = doc.querySelector('.kite-storefront-dialog')!;
      expect(dialog.querySelector('h2')?.textContent).toBe('Web Search');
      expect(
        dialog
          .querySelector('.kite-storefront-detail-header [data-kind]')
          ?.getAttribute('data-kind'),
      ).toBe('plugin');
      expect(dialog.querySelector('.kite-storefront-detail-body dt')?.textContent).toBe('来源');
      expect(dialog.querySelector('a')?.href).toStartWith('https://');
      expect(button('添加 MCP', dialog)).toBeUndefined();
      await press(button('关闭详情', dialog));
      await press(button('发现插件', storefront));
      expect(button('研究：更多', storefront)).toBeDefined();
      expect(send.some(({ method }) => method === 'settings.userMcp.submit')).toBeFalse();
    },
    undefined,
    [],
    true,
  ));

test('storefront uses the shared category shelves for presets and keeps source references under All', () =>
  settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      const filters = storefront.querySelector('fieldset[aria-label="插件类型"]')!;
      expect([...filters.querySelectorAll('button')].map((filter) => filter.textContent)).toEqual([
        '全部',
        'MCP',
        '技能',
        '插件',
      ]);
      await press(button('插件', filters));
      expect(storefront.querySelectorAll('fieldset')).toHaveLength(1);
      expect(
        [...storefront.querySelectorAll('.kite-storefront-shelf h2')].map(
          (heading) => heading.textContent,
        ),
      ).toEqual(['开发', '创意', '研究']);
      const development = storefront.querySelector('section[aria-label="开发"]')!;
      const research = storefront.querySelector('section[aria-label="研究"]')!;
      expect(development.querySelectorAll('li')).toHaveLength(4);
      expect(research.querySelectorAll('li')).toHaveLength(1);
      expect(button('安装 Chrome DevTools MCP', development)).toBeDefined();
      expect(button('安装 World Monitor', research)).toBeDefined();
      expect(button('开发：更多', development)).toBeUndefined();
      expect(button('研究：更多', research)).toBeUndefined();
      await press(button('MCP', filters));
      const mcpDevelopment = storefront.querySelector('section[aria-label="开发"]')!;
      expect(mcpDevelopment.querySelectorAll('li')).toHaveLength(4);
      expect(button('查看 GitHub MCP 详情', mcpDevelopment)).toBeUndefined();
      await press(button('开发：更多', mcpDevelopment));
      expect(storefront.querySelector('h1')?.textContent).toBe('开发');
      expect(storefront.querySelectorAll('.kite-storefront-rows')).toHaveLength(1);
      expect(button('查看 GitHub MCP 详情', storefront)).toBeDefined();
      await press(button('发现插件', storefront));
      await press(button('全部', storefront));
      const search = storefront.querySelector<HTMLInputElement>('input[type="search"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
          search,
          'Web Search',
        );
        search.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
      expect(button('查看 Web Search 详情')).toBeDefined();
      await press(button('MCP', storefront));
      expect(button('查看 Web Search 详情')).toBeUndefined();
      expect(storefront.textContent).toContain('没有匹配的插件');
      await press(button('全部', storefront));
      expect(search.value).toBe('Web Search');
      expect(button('查看 Web Search 详情')).toBeDefined();
    },
    undefined,
    [],
    true,
  ));

test('preset progress rejects a stale event and recovers a lost result before allowing retry', () => {
  const first = Promise.withResolvers<NativeResult>();
  let writeCount = 0;
  let observed: 'pending' | 'absent' | 'installed' = 'pending';
  const chrome = {
    ...plugin,
    source: 'ChromeDevTools/chrome-devtools-mcp',
    manifest: { name: 'chrome-devtools-mcp' },
  };
  return settingsFixture(
    async ({ render, button, doc, emit, send }) => {
      await render('workspace-a');
      await press(button('插件', doc.querySelector('.kite-plugin-storefront')!));
      await press(button('安装 Chrome DevTools MCP'));
      expect(button('安装 Chrome DevTools MCP').getAttribute('aria-busy')).toBe('true');
      expect(doc.querySelector('.kite-storefront-detail')).toBeNull();
      await press(button('查看 Chrome DevTools MCP 详情'));
      expect(button('安装插件').getAttribute('aria-disabled')).toBe('true');
      expect(button('安装插件').getAttribute('aria-busy')).toBe('true');
      expect(doc.querySelector('progress')?.getAttribute('aria-label')).toBe('正在获取插件文件');
      expect(doc.querySelector('.kite-storefront-detail-footer progress')).toBeDefined();
      const request = send.find(({ method }) => method === 'settings.plugins.installPreset');
      if (request?.method !== 'settings.plugins.installPreset') throw Error('missing_install');
      const event = {
        kind: 'settings.plugins.progress',
        generation: 1,
        expectedStoreId: 'store',
        workspaceId: 'workspace-a',
        progressId: request.progressId!,
        progress: { phase: 'verify' },
      } as const;
      await emit({ ...event, progressId: 'retired' });
      expect(doc.querySelector('progress')?.getAttribute('aria-label')).toBe('正在获取插件文件');
      await emit(event);
      expect(doc.querySelector('progress')?.getAttribute('aria-label')).toBe('正在核对插件清单');
      await emit({ ...event, progress: { phase: 'register', completed: 3, total: 5 } });
      expect(doc.querySelector('progress')?.value).toBe(3);
      expect(doc.querySelector('progress')?.max).toBe(5);
      await act(async () => first.reject(Error('reply_lost')));
      expect(doc.querySelector('progress')).toBeNull();
      expect(doc.querySelector('[role="alert"]')?.textContent).toContain('原注册仍在进行');
      expect(button('重试安装')).toBeUndefined();
      await press(button('关闭详情'));
      await press(button('安装 Agent Skills'));
      expect(button('重试安装 Agent Skills')).toBeDefined();
      const presetEntry = button('查看 Chrome DevTools MCP 详情');
      await press(presetEntry);
      expect(button('核对注册结果')).toBeDefined();
      observed = 'absent';
      await press(button('核对注册结果'));
      expect(writeCount).toBe(1);
      expect(doc.querySelector('[role="alert"]')?.textContent).toContain('未找到注册记录');
      await press(button('重试安装'));
      expect(writeCount).toBe(2);
      expect(button('查看插件')).toBeDefined();
      expect(doc.body.textContent).toContain('插件已注册');
      await emit({ ...event, progress: { phase: 'register', completed: 5, total: 5 } });
      expect(doc.querySelector('progress')).toBeNull();
      await press(button('关闭详情'));
      const installedEntry = button('查看 chrome-devtools-mcp 详情');
      const development = doc.querySelector('.kite-storefront-shelf[aria-label="开发"]')!;
      expect(installedEntry).toBe(presetEntry);
      expect(development.contains(installedEntry)).toBe(true);
      expect(button('安装 Chrome DevTools MCP')).toBeUndefined();
      expect(button('chrome-devtools-mcp 更多操作', development)).toBeDefined();
      const search = doc.querySelector<HTMLInputElement>(
        '.kite-plugin-storefront input[type="search"]',
      )!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
          search,
          'Chrome DevTools MCP',
        );
        search.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
      expect(button('查看 chrome-devtools-mcp 详情')).toBeDefined();
    },
    async (input) => {
      if (input.method === 'settings.plugins.installPreset') {
        if (input.presetId === 'addyosmani-agent-skills') throw Error('other_registration_failed');
        if (++writeCount === 1) return first.promise;
        observed = 'installed';
        throw Error('second_reply_lost');
      }
      if (input.method === 'settings.plugins.registration')
        return input.repository === 'addyosmani/agent-skills'
          ? { kind: 'settings.plugins.registration', state: 'absent' }
          : observed === 'installed'
            ? { kind: 'settings.plugins.registration', state: 'installed', plugin: chrome }
            : { kind: 'settings.plugins.registration', state: observed };
      return undefined;
    },
    [],
    true,
    undefined,
    true,
  );
});

test('a preset installs without a form and only prompts for an admitted remote MCP', () => {
  let authorized = false;
  const world: NativeInstalledPlugin = {
    ...plugin,
    source: 'koala73/worldmonitor',
    manifest: { name: 'World Monitor' },
    mcp: [
      { name: 'Unapproved', serverId: 'other', available: true, transport: 'streamable-http' },
      {
        name: 'World Monitor Data',
        serverId: managedServer,
        available: true,
        transport: 'streamable-http',
      },
    ],
  };
  return settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace-a', 'session-a');
      await press(button('插件', doc.querySelector('.kite-plugin-storefront')!));
      await press(button('安装 World Monitor'));
      expect(doc.querySelector('.kite-storefront-detail') === null).toBeTrue();
      expect(doc.querySelector('[role="dialog"] h2')?.textContent).toBe('登录 World Monitor Data');
      expect(doc.querySelector('[role="dialog"] input, [role="dialog"] form') === null).toBeTrue();
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBeFalse();
      await press(button('在浏览器中登录'));
      expect(
        send.flatMap((input) =>
          input.method === 'settings.plugins.mcp.submit' ? [[input.serverId, input.operation]] : [],
        ),
      ).toEqual([
        [managedServer, 'login'],
        [managedServer, 'connect'],
      ]);
      expect(doc.querySelector('[role="dialog"]') === null).toBeTrue();
      expect(button('World Monitor 更多操作')).toBeDefined();
    },
    async (input) => {
      if (input.method === 'settings.plugins.installPreset')
        return { kind: 'settings.plugins.list', plugins: [world] };
      if (input.method === 'settings.plugins.mcp.read')
        return {
          ...mcpFacts,
          serverId: input.serverId,
          admitted: input.serverId === managedServer,
          canConnect: input.serverId === managedServer,
          loginAllowed: input.serverId === managedServer,
          credentialPresent: authorized,
          submissions: [],
        };
      if (input.method === 'settings.plugins.mcp.submit') {
        if (input.operation === 'login') authorized = true;
        return {
          kind: 'settings.plugins.mcp.submission',
          submission: {
            commandId: input.operation,
            operation: input.operation,
            phase: 'completed',
          },
        };
      }
      return undefined;
    },
    [],
    true,
  );
});

test('custom registration preserves the checked version until the original result can be read', () => {
  let available = false;
  return settingsFixture(
    async ({ render, button, doc, menu, type, send }) => {
      await render('workspace-a');
      await press(button('插件'));
      await menu('从 GitHub 添加插件');
      await type(repo);
      const editor = doc.querySelector('.settings-editor-panel')!;
      await press(button('检查仓库', editor));
      await press(button('添加插件', editor));
      expect(button('核对注册结果', editor)).toBeDefined();
      expect(button('添加插件', editor)).toBeUndefined();
      expect(send.find(({ method }) => method === 'settings.plugins.registration')).toMatchObject({
        repository: repo,
      });
      available = true;
      await press(button('核对注册结果', editor));
      expect(button('核对注册结果')).toBeUndefined();
      expect(send.filter(({ method }) => method === 'settings.plugins.install')).toHaveLength(1);
    },
    async (input) => {
      if (input.method === 'settings.plugins.install') throw Error('fixture_lost_ack');
      if (input.method === 'settings.plugins.registration')
        return available
          ? { kind: 'settings.plugins.registration', state: 'installed', plugin }
          : { kind: 'settings.plugins.registration', state: 'pending' };
      return undefined;
    },
  );
});

test('storefront shows registered plugins after settings closes and opens their MCP and skill details', () =>
  settingsFixture(
    async ({ render, button, doc, type, menu, send }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      const registeredTab = () => button('插件', storefront);
      const tab = registeredTab();
      expect(tab).toBeDefined();
      expect(send).toContainEqual({
        method: 'settings.plugins.list',
        generation: 1,
        expectedStoreId: 'store',
        workspaceId: 'workspace-a',
      });
      await press(button('管理插件', storefront));
      await menu('从 GitHub 添加插件');
      const editor = doc.querySelector('.settings-editor-panel')!;
      await type(repo);
      await press(button('检查仓库', editor));
      expect(button('查看 modern-web-guidance 详情', storefront)).toBeUndefined();
      await press(button('添加插件', editor));
      await press(button('关闭设置'));
      expect(registeredTab()).toBe(tab);
      await press(tab);
      expect(tab.getAttribute('aria-pressed')).toBe('true');
      expect(button('查看 Web Search 详情', storefront)).toBeUndefined();
      const creative = storefront.querySelector('section[aria-label="创意"]')!;
      const development = storefront.querySelector('section[aria-label="开发"]')!;
      expect(button('查看 modern-web-guidance 详情', creative)).toBeUndefined();
      const entry = button('查看 modern-web-guidance 详情', development);
      await press(entry);
      const dialog = doc.querySelector('.kite-storefront-dialog')!;
      expect(dialog.querySelector('h2')?.textContent).toBe('modern-web-guidance');
      expect(
        dialog.querySelector('.kite-storefront-detail-body section[aria-label="MCP"]'),
      ).not.toBeNull();
      expect(dialog.querySelector('a')?.href).toBe(inspection.source);
      expect(dialog.querySelector('section[aria-label="MCP"]')?.textContent).toContain(
        'fixtureSTDIO · 此连接方式暂不支持',
      );
      expect(dialog.querySelector('section[aria-label="技能"]')?.textContent).toContain(
        'chrome-extensionsExtensions',
      );
      await press(button('关闭详情', dialog));
      await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      expect(doc.activeElement).toBe(entry);
      expect(storefront.querySelector('h1')?.textContent).toBe('发现插件');
      expect(tab.getAttribute('aria-pressed')).toBe('true');
      expect(send.some(({ method }) => method.startsWith('settings.plugins.mcp.'))).toBe(false);
    },
    undefined,
    [],
    true,
  ));

test('storefront drops registered detail and ignores a retired catalogue response', async () => {
  const pending = Promise.withResolvers<NativeResult>();
  const miscellaneous = {
    ...plugin,
    source: 'example/miscellaneous',
    pluginId: 'uncategorized',
    manifest: { name: 'Miscellaneous' },
    skills: [],
    mcp: [],
  };
  await settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      await press(button('插件', storefront));
      const other = storefront.querySelector('section[aria-label="其他"]')!;
      expect(button('查看 Miscellaneous 详情', other)).toBeDefined();
      await press(button('查看 modern-web-guidance 详情', storefront));
      expect(doc.querySelector('.kite-storefront-dialog')?.textContent).toContain('STDIO');
      await render('workspace-b');
      expect(doc.querySelector('.kite-storefront-dialog')).toBeNull();
      expect(button('插件', storefront).getAttribute('aria-pressed')).toBe('true');
      expect(button('安装 Modern Web Guidance', storefront)).toBeUndefined();
      await render('workspace-c');
      await act(async () =>
        pending.resolve({ kind: 'settings.plugins.list', plugins: [remotePlugin] }),
      );
      expect(button('插件', storefront).getAttribute('aria-pressed')).toBe('true');
      expect(button('查看 modern-web-guidance 详情', storefront)).toBeUndefined();
      expect(storefront.querySelector('section[aria-label="其他"]')).toBeNull();
      expect(button('安装 Modern Web Guidance', storefront)).toBeDefined();
      await press(button('全部', storefront));
      expect(button('查看 Chrome DevTools MCP 详情', storefront)).toBeDefined();
    },
    async (input) => {
      if (input.method !== 'settings.plugins.list') return undefined;
      if (input.workspaceId === 'workspace-a')
        return { kind: 'settings.plugins.list', plugins: [plugin, miscellaneous] };
      if (input.workspaceId === 'workspace-b') return pending.promise;
      return { kind: 'settings.plugins.list', plugins: [] };
    },
    [],
    true,
  );
});

test('storefront uses the same icon type for all entries of each kind', () =>
  settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      const icon = (name: string) =>
        button(`查看 ${name} 详情`, storefront).querySelector('.kite-storefront-icon')!;
      const expectType = (name: string, kind: string) => {
        const item = icon(name);
        expect(item.hasAttribute('data-brand')).toBeFalse();
        expect(item.getAttribute('data-kind')).toBe(kind);
        expect(item.getAttribute('aria-hidden')).toBe('true');
        return item;
      };
      expect(expectType('Context7 版本化 API 文档', 'mcp').childElementCount).toBe(0);
      expect(expectType('Chrome DevTools MCP', 'mcp').childElementCount).toBe(0);
      expect(expectType('Word 文档编辑与修订', 'skill').childElementCount).toBe(0);
      await press(button('开发：更多', storefront));
      expectType('Playwright MCP', 'mcp');
      expectType('GitHub MCP', 'mcp');
      await press(button('发现插件', storefront));
      await press(button('创意：更多', storefront));
      expectType('Penpot 图层与组件编辑', 'mcp');
      expectType('Remotion Render', 'skill');
      await press(button('发现插件', storefront));
      await press(button('研究：更多', storefront));
      expect(expectType('Web Search', 'plugin').querySelector('svg')).not.toBeNull();
    },
    undefined,
    [],
    true,
  ));

test('storefront adds a remote MCP, prompts only after the server requires login, and reconnects', () => {
  let source: NativeUserMcpFacts['sources'][number] | undefined;
  return settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      expect(storefront.querySelectorAll('.kite-storefront-shelf')).toHaveLength(9);
      expect(storefront.querySelector('.kite-storefront-entry data')).toBeNull();
      await press(button('法律：更多', storefront));
      expect(storefront.querySelector('nav')).toBeNull();
      expect(storefront.querySelectorAll('.kite-storefront-rows')).toHaveLength(1);
      expect(button('查看 美国民事案件要件与证据对照 详情', storefront)).toBeDefined();
      const entry = button('查看 欧盟 AI Act 系统分类 详情', storefront);
      expect(entry.querySelector('data')).toBeNull();
      await press(entry);
      const dialog = doc.querySelector('.kite-storefront-dialog')!;
      expect(dialog.querySelector('a')?.href).toEndWith('/eu-ai-act-specialist/SKILL.md');
      expect(dialog.querySelector('data')).toBeNull();
      expect(
        dialog.querySelector('.kite-storefront-detail-header [data-kind="skill"]'),
      ).not.toBeNull();
      expect(dialog.querySelector('.kite-storefront-detail-metadata')?.textContent).toContain(
        '欧盟',
      );
      await press(button('关闭详情', dialog));
      expect(button('查看 欧盟 AI Act 系统分类 详情', storefront)).toBeDefined();
      await press(button('发现插件', storefront));
      await press(button('开发：更多', storefront));
      await press(button('查看 GitHub MCP 详情', storefront));
      const mcp = doc.querySelector('.kite-storefront-dialog')!;
      expect(mcp.querySelector('.kite-storefront-detail-header [data-kind="mcp"]')).not.toBeNull();
      expect(button('查看 Dify 应用工作流调用 详情', storefront)).toBeUndefined();
      expect(button('安装 GitHub MCP', storefront)).toBeDefined();
      await press(button('添加 MCP', mcp));
      expect(send.find(({ method }) => method === 'settings.userMcp.submit')).toMatchObject({
        operation: {
          kind: 'add',
          entry: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
        },
      });
      expect(doc.querySelector('input[aria-label="URL or command"]')).toBeNull();
      const operations = () =>
        send.flatMap((input) =>
          input.method === 'settings.userMcp.submit' ? [input.operation.kind] : [],
        );
      expect(operations()).toEqual(['add', 'connect']);
      expect(button('在浏览器中登录')).toBeDefined();
      await press(button('稍后登录'));
      expect(button('在浏览器中登录')).toBeUndefined();
      await press(button('登录 MCP', mcp));
      expect(operations()).toEqual(['add', 'connect']);
      await press(button('在浏览器中登录'));
      expect(operations()).toEqual(['add', 'connect', 'login', 'connect']);
      expect(button('在浏览器中登录')).toBeUndefined();
      expect(button('登录 MCP', mcp)).toBeUndefined();
      expect(button('GitHub MCP 更多操作', storefront)).toBeDefined();
    },
    async (input) => {
      if (input.method === 'settings.userMcp.read')
        return {
          kind: 'settings.userMcp',
          observationId: 1,
          storeId: 'store',
          canWrite: true,
          errors: [],
          sources: source ? [source] : [],
        };
      if (input.method !== 'settings.userMcp.submit') return undefined;
      const operation = input.operation;
      let error: string | undefined;
      if (operation.kind === 'add' && operation.entry.type === 'http')
        source = {
          id: 'github-source',
          name: operation.name,
          transport: 'http',
          address: operation.entry.url,
          enabled: true,
          configured: true,
          diagnostics: [],
          authentication: { policy: 'auto', status: 'missing', loginAllowed: false },
          connection: { state: 'disconnected', generation: null, toolCount: null },
        };
      if (source && operation.kind === 'connect') {
        if (source.authentication.status === 'present')
          source = { ...source, connection: { state: 'ready', generation: 1, toolCount: 3 } };
        else {
          error = 'mcp_oauth_login_required';
          source = { ...source, authentication: { ...source.authentication, loginAllowed: true } };
        }
      }
      if (source && operation.kind === 'login')
        source = { ...source, authentication: { ...source.authentication, status: 'present' } };
      return {
        kind: 'settings.userMcp.submission',
        storeId: 'store',
        commandId: 'new-source',
        operation,
        phase: error ? 'failed' : 'completed',
        association: 'current',
        error,
      };
    },
    [],
    true,
  );
});

test('catalogue MCP adds complete local settings directly and allows retry after a missing runtime', () => {
  const sources: NativeUserMcpFacts['sources'][number][] = [];
  let fail = true;
  return settingsFixture(
    async ({ render, doc, send, button }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      await press(button('MCP', storefront));
      await press(button('安装 Chrome DevTools MCP', storefront));
      expect(doc.querySelector('[role="dialog"]')).toBeNull();
      expect(doc.querySelector('[role="alert"]')?.textContent).toContain('找不到启动命令');
      fail = false;
      await press(button('查看 Chrome DevTools MCP 详情', storefront));
      await press(button('添加 MCP', doc.querySelector('.kite-storefront-detail')!));
      const write: NativeUserMcpOperation = {
        kind: 'add',
        name: 'chrome-devtools-mcp',
        entry: { type: 'stdio', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] },
      };
      expect(
        send.flatMap((input) =>
          input.method === 'settings.userMcp.submit' ? [input.operation] : [],
        ),
      ).toEqual([write, write, { kind: 'connect', serverId: 'chrome-source' }]);
      expect(doc.querySelector('.settings-editor-panel')).toBeNull();
      expect(button('Chrome DevTools MCP 更多操作', storefront)).toBeDefined();
      expect(button('添加 MCP')).toBeUndefined();
    },
    async (input) => {
      if (input.method === 'settings.userMcp.read')
        return {
          kind: 'settings.userMcp',
          observationId: 1,
          storeId: 'store',
          canWrite: true,
          errors: [],
          sources,
        };
      if (input.method === 'settings.userMcp.submit') {
        if (!fail && input.operation.kind === 'add')
          sources.push({
            id: 'chrome-source',
            name: input.operation.name,
            transport: 'stdio',
            address: 'C:/Program Files/nodejs/node.exe',
            enabled: true,
            configured: true,
            diagnostics: [],
            authentication: { policy: 'none', status: 'none', loginAllowed: false },
            connection: { state: 'disconnected', generation: null, toolCount: null },
          });
        if (input.operation.kind === 'connect' && sources[0])
          sources[0] = {
            ...sources[0],
            connection: { state: 'ready', generation: 1, toolCount: 3 },
          };
        return {
          kind: 'settings.userMcp.submission',
          storeId: 'store',
          commandId: 'new-mcp',
          operation: input.operation,
          phase: fail ? 'failed' : 'completed',
          association: 'current',
          error: fail ? 'mcp_command_not_found' : undefined,
        };
      }
      return undefined;
    },
    [],
    true,
  );
});

test('an installed skill replaces the plus with trial and confirmed deletion in the same list', () => {
  const name = 'Baoyu 信息图';
  const id = 'user-skill.baoyu-infographic';
  const version = 'b'.repeat(64);
  let installed = false;
  const trials: string[] = [];
  return settingsFixture(
    async ({ render, doc, send, button }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      await press(button('技能', storefront));
      await press(button('创意：更多', storefront));
      const plus = () => button(`安装 ${name}`, storefront);
      const trigger = () => button(`${name} 更多操作`, storefront);
      const menu = async (label: string) => {
        await act(async () => {
          trigger().focus();
          trigger().dispatchEvent(
            new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        });
        const item = [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (element) => element.textContent === label,
        );
        expect(item).toBeDefined();
        await act(async () => item!.click());
      };
      expect(trigger()).toBeUndefined();
      await press(plus());
      expect(send.find(({ method }) => method === 'settings.skills.install')).toMatchObject({
        selection: { source: 'JimLiu/baoyu-skills', skillId: 'baoyu-infographic' },
      });
      expect(plus()).toBeUndefined();
      await menu('立即试用');
      expect(trials).toHaveLength(1);
      expect(trials[0]).toContain(name);
      await menu('删除');
      expect(send.some(({ method }) => method === 'settings.skills.uninstall')).toBe(false);
      await press(button('删除', doc.querySelector('[role="dialog"]')!));
      expect(send.find(({ method }) => method === 'settings.skills.uninstall')).toMatchObject({
        selection: { skillId: id, skillVersion: version },
      });
      expect(plus()).toBeDefined();
      expect(trigger()).toBeUndefined();
    },
    async (input) => {
      if (input.method === 'settings.skills.open')
        return {
          kind: 'settings.skills.page',
          readId: input.readId,
          scope: { generation: input.generation, storeId: 'store' },
          page: {
            version: 1,
            scope: 'user',
            storeId: 'store',
            revision: version,
            availability: 'available',
            reason: null,
            nextAfterId: null,
            complete: true,
            entries: installed
              ? [
                  {
                    id,
                    name,
                    version,
                    description: '信息图',
                    source: { scope: 'user', origin: '.kite-code' },
                    enabled: true,
                    state: 'available',
                    reason: null,
                    requiredCapabilities: [],
                    missingCapabilities: [],
                  },
                ]
              : [],
          },
        };
      if (input.method === 'settings.skills.install') {
        installed = true;
        return {
          kind: 'settings.skills.install',
          result: { status: 'installed', name: input.selection.skillId },
        };
      }
      if (input.method === 'settings.skills.uninstall') {
        installed = false;
        return {
          kind: 'settings.skills.uninstall',
          result: { status: 'uninstalled', skillId: input.selection.skillId },
        };
      }
      return undefined;
    },
    [],
    true,
    (trial) => trials.push(trial),
  );
});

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
