import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeResult } from '../../src/native-bridge';
import { isNativeSettingsRequest } from '../../src/native-settings-bridge';
import type { NativeInstalledPlugin } from '../../src/plugin-bridge';
import {
  inspection,
  managedServer,
  mcpFacts,
  plugin,
  pluginActions,
  press,
  remotePlugin,
  repo,
  searchMarketplace,
  settingsFixture,
  settingsTab,
} from './native-plugins-settings-dom/fixture';
import { registerMarketplaceTests } from './native-plugins-settings-dom/marketplace.cases';
import { registerRegistryTests } from './native-plugins-settings-dom/registry.cases';

registerMarketplaceTests();
registerRegistryTests();

test('managed MCP rejects a mismatched source and stale Session; only queries the original recovery command', async () => {
  const retired = Promise.withResolvers<NativeResult>();
  let loginSubmitted = false;
  await settingsFixture(
    async ({ render, send, button, doc }) => {
      await render('workspace-a', 'session-a');
      await press(button('应用'));
      await press(settingsTab(doc, 'MCP'));
      await press(button('管理 Docs（来自 modern-web-guidance）'));
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.mcp.read',
        sessionId: 'session-a',
      });
      await render('workspace-a', 'wrong-reply-session');
      await act(async () => retired.resolve(mcpFacts));
      expect(button('连接 MCP')).toBeUndefined();
      expect(doc.body.textContent).toContain('暂时无法读取此 MCP 的状态');
      await render('workspace-a', 'not-selected-session');
      expect(doc.body.textContent).toContain('当前配置未选择此服务。');
      expect(button('连接 MCP')).toBeUndefined();
      expect(button('登录 MCP')).toBeUndefined();
      await render('workspace-a', 'session-b');
      expect(button('连接 MCP')).toBeDefined();
      await press(button('登录 MCP'));
      const login = button('在外部浏览器登录').closest('[role="dialog"]')!;
      expect(login.classList.contains('compact-dialog')).toBe(true);
      expect(login.classList.contains('dialog-prompt')).toBe(true);
      expect(login.querySelector('.dialog-title')?.textContent).toBe('MCP 登录');
      expect(login.querySelector('bdi')?.textContent).toBe('Docs');
      expect(doc.activeElement).toBe(button('稍后登录'));
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBeFalse();
      await press(button('在外部浏览器登录'));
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
      await press(button('关闭', login));
      expect(button('登录 MCP')).toBeUndefined();
      await act(async () => {
        await Bun.sleep(10);
      });
      expect(doc.activeElement).toBe(button('核对原操作'));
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
    async ({ render, back, send, button, doc }) => {
      await render('workspace-a', 'session-a');
      await press(button('应用'));
      await press(settingsTab(doc, 'MCP'));
      const editor = doc.querySelector('.plugin-page-editor')!;
      const open = () => press(button('管理 Docs（来自 modern-web-guidance）'));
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
    async ({ render, back, send, button, doc, toasts }) => {
      await render('workspace-a', 'session-a');
      await press(button('应用'));
      await press(settingsTab(doc, 'MCP'));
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
      const editor = doc.querySelector('.plugin-page-editor')!;
      expect(editor.textContent).toContain('example-fork/modern-web-guidance');
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBe(false);
      await back();
      await press(button('技能'));
      expect(
        button(
          '查看 chrome-extensions 详情，来源：modern-web-guidance · example-fork/modern-web-guidance',
        )?.textContent,
      ).toContain('example-fork/modern-web-guidance');
      await press(settingsTab(doc, 'MCP'));
      await press(settingsTab(doc, '应用'));
      expect(button('管理 Distinct')?.textContent).not.toContain('example-org/distinct');
      await press(button('管理 modern-web-guidance · GoogleChrome/modern-web-guidance'));
      expect(editor.textContent).toContain('GoogleChrome/modern-web-guidance');
      await pluginActions(doc, '移除插件');
      expect(toasts).toEqual(['插件已移除']);
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.remove',
        pluginId: 'package',
        keepData: false,
      });
      expect(button('管理 modern-web-guidance')).toBeDefined();
      expect(button('管理 Distinct')).toBeDefined();
      await press(settingsTab(doc, 'MCP'));
      expect(button('管理 Docs')).toBeDefined();
      await press(button('管理 Docs（来自 modern-web-guidance）'));
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.mcp.read',
        pluginId: 'fork-package',
        serverId: 'fork-server',
      });
      await back();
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
      await press(button('应用'));
      await act(async () => button(`管理 ${plugin.manifest.name}`).click());
      const entry = doc.querySelector('.plugin-entry')!;
      const checkUpdate = button('更多操作');
      checkUpdate.focus();
      expect(entry.querySelector('header')!.contains(checkUpdate)).toBe(true);
      expect(send.some((request) => request.method === 'settings.plugins.checkUpdate')).toBe(false);
      await pluginActions(doc, '检查更新');
      expect(doc.querySelector('[role="status"]')?.textContent).toBe('已是当前来源的最新版本。');
      changed = true;
      await pluginActions(doc, '检查更新');
      expect(doc.querySelector('.plugin-settings-form')?.textContent).toContain('2.0.0');
      expect(doc.querySelector('.plugin-settings-form')?.textContent).toContain(
        `${inspection.revision.slice(0, 8)} → ${next.revision.slice(0, 8)}`,
      );
      expect(doc.querySelector('.plugin-settings-facts details[open]')).not.toBeNull();
      expect(doc.querySelector('.plugin-add-dialog')).toBeNull();
      expect(doc.querySelector('[aria-label="MCP 变更"]')?.textContent).toContain(
        'switching-service · 远程连接改为本地进程，连接后以本机账户运行',
      );
      expect(button('确认更新', entry)).toBeDefined();
      expect(doc.activeElement === button('取消', entry)).toBe(true);
      expect(send.filter((request) => request.method === 'settings.plugins.update')).toBeEmpty();
      await act(async () => button('取消').click());
      expect(button('确认更新')).toBeUndefined();
      await pluginActions(doc, '检查更新');
      await act(async () => button('确认更新').click());
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.update',
        inspectionId: inspection.inspectionId,
      });
      const notice = doc.querySelector('[role="status"]')!;
      expect(notice.textContent).toBe('插件已更新。');
      const originalCount = send.length;
      const host = doc.defaultView!;
      await act(() => {
        Object.defineProperty(host.navigator, 'language', { value: 'en-US', configurable: true });
        host.dispatchEvent(new host.Event('languagechange'));
      });
      expect(doc.querySelector('[role="status"]')).toBe(notice);
      expect(notice.textContent).toBe('Plugin updated.');
      expect(send).toHaveLength(originalCount);
    },
    async (request) => {
      if (request.method === 'settings.plugins.checkUpdate')
        return {
          kind: 'settings.plugins.inspection',
          inspection: changed
            ? {
                ...inspection,
                revision: next.revision,
                manifest: next.manifest,
                mcpChanges: [
                  { name: 'switching-service', before: 'streamable-http', after: 'stdio' },
                ],
              }
            : inspection,
        };
      if (request.method === 'settings.plugins.update')
        return { kind: 'settings.plugins.list', plugins: [next] };
      return undefined;
    },
    [{ ...plugin, ref: null, manifest: originalManifest }],
  );
});

test('a pending market update keeps the preview and offers only recovery on the page', async () => {
  const next = { ...plugin, revision: 'b'.repeat(40) };
  let complete = false;
  await settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace');
      await press(button('应用'));
      await press(button(`管理 ${plugin.manifest.name}`));
      const entry = doc.querySelector('.plugin-entry')!;
      await pluginActions(doc, '检查更新');
      await press(button('确认更新', entry));
      expect(entry.querySelector('[role="alert"]')?.textContent).toContain('原注册仍在进行');
      expect(doc.querySelector('.plugin-settings-form')?.textContent).toContain('发现更新');
      expect(entry.querySelectorAll('.plugin-entry-confirm button')).toHaveLength(1);
      complete = true;
      await press(button('核对注册结果', entry));
      expect(send.filter(({ method }) => method === 'settings.plugins.update')).toHaveLength(1);
      expect(entry.querySelector('[role="status"]')?.textContent).toBe('插件已更新。');
      expect(await pluginActions(doc)).toContain('检查更新');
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

test('a Marketplace update retains the old-connection notice after retrying the exact readback', async () => {
  const installed = { ...plugin, marketplaceEntryId: 'registry:io.example/weather' };
  const next = { ...installed, revision: 'b'.repeat(40) };
  let readable = false;
  await settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace-a');
      await press(button('管理 modern-web-guidance'));
      const entry = doc.querySelector('.plugin-entry')!;
      await pluginActions(doc, '检查更新');
      await press(button('确认更新', entry));
      expect(entry.querySelector('[role="alert"]')?.textContent).toContain('无法确认注册结果');
      expect(entry.textContent).not.toContain('版本已切换');
      readable = true;
      await press(button('核对注册结果', entry));
      expect(entry.querySelector('[role="status"]')?.textContent).toBe(
        '版本已切换，上一版的 MCP 连接关闭结果待核对。',
      );
      expect(send.filter(({ method }) => method === 'settings.plugins.update')).toHaveLength(1);
      expect(
        send.filter(({ method }) => method === 'settings.plugins.marketplace.registration'),
      ).toEqual([
        expect.objectContaining({
          entryId: 'registry:io.example/weather',
          workspaceId: 'workspace-a',
        }),
        expect.objectContaining({
          entryId: 'registry:io.example/weather',
          workspaceId: 'workspace-a',
        }),
      ]);
    },
    async (request) => {
      if (request.method === 'settings.plugins.list')
        return { kind: 'settings.plugins.list', plugins: [installed] };
      if (request.method === 'settings.plugins.checkUpdate')
        return {
          kind: 'settings.plugins.inspection',
          inspection: { ...inspection, revision: next.revision },
        };
      if (request.method === 'settings.plugins.update')
        throw Error('plugin_update_previous_connection_unconfirmed');
      if (request.method === 'settings.plugins.marketplace.registration') {
        if (!readable) throw Error('fixture_readback_unavailable');
        return { kind: 'settings.plugins.registration', state: 'installed', plugin: next };
      }
      return undefined;
    },
    [],
    true,
  );
});

test('an installed market exposes its exact GitHub repository in its detail only', async () => {
  await settingsFixture(
    async ({ render, button, doc }) => {
      await render('workspace');
      await press(button('应用'));
      expect(doc.querySelector('.plugin-settings-repository')).toBeNull();
      await press(button(`管理 ${plugin.manifest.name}`));
      const link = doc.querySelector<HTMLAnchorElement>('a.plugin-settings-repository')!;
      expect(link.getAttribute('href')).toBe(`https://github.com/${repo}`);
      expect(link.textContent).toContain(`github.com/${repo}`);
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener noreferrer');
      expect(doc.querySelectorAll('a.plugin-settings-repository')).toHaveLength(1);
      const body = doc.querySelector('.plugin-page-editor .plugin-entry')!;
      expect(body.contains(link)).toBe(true);
      expect(body.querySelector('.plugin-entry-summary')?.textContent).toBe('插件简介');
      expect(body.querySelector('details[open]')).toBeNull();
    },
    undefined,
    [{ ...plugin, source: repo, manifest: { ...plugin.manifest, description: '插件简介' } }],
  );
});

test.each([
  ['plugin_store_current_damaged', '此插件的本地记录无法读取。原数据已保留，请从备份恢复后重试。'],
  ['plugin_store_current_unsupported', '此插件的本地记录需要更新版本的 Kite，原数据未改动。'],
])('market install reports %s without treating it as a successful install', (code, message) =>
  settingsFixture(
    async ({ render, button, type, doc, send }) => {
      await render('workspace-a');
      await press(button('应用'));
      await press(button('添加插件'));
      await type(repo);
      await press(button('检查仓库'));
      await press(button('添加插件', doc.querySelector('.plugin-add-dialog')!));
      expect(doc.querySelector('.plugin-add-dialog [role="alert"]')?.textContent).toBe(message);
      expect(button('管理 modern-web-guidance')).toBeUndefined();
      expect(send.filter(({ method }) => method === 'settings.plugins.install')).toHaveLength(1);
    },
    async ({ method }) => {
      if (method === 'settings.plugins.install') throw Error(code);
      return undefined;
    },
  ));

test('the plugin page defaults to discovery and can filter to installed apps', () =>
  settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace-a');
      expect(button('已安装').getAttribute('aria-pressed')).toBe('false');
      expect(doc.querySelector('[data-marketplace-entry]')).not.toBeNull();
      expect(doc.querySelector('[role="dialog"]')).toBeNull();
      expect(button('关闭设置')).toBeUndefined();
      expect(button('连接 Linear')).toBeDefined();
      await press(button('已安装'));
      expect(button('连接 Linear')).toBeUndefined();
      expect(button('已安装').getAttribute('aria-pressed')).toBe('true');
      expect(doc.body.textContent).toContain('还没有安装应用');
      await press(button('已安装'));
      expect(button('连接 Linear')).toBeDefined();
      expect(doc.querySelector('.plugin-page-editor form') === null).toBeTrue();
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

test('the application directory omits guide-only entries and keeps the native Google cards', () =>
  settingsFixture(async ({ render, button, doc, send }) => {
    await render();
    const card = (id: string) => doc.querySelector(`[data-marketplace-entry="${id}"]`)!;
    expect(card('kite-apps:obsidian').querySelector('[data-brand="obsidian"]')).not.toBeNull();
    expect(card('kite-apps:context7').querySelector('[data-brand="context7"]')).not.toBeNull();
    expect(doc.querySelector('[data-marketplace-entry="guide:figma"]')).toBeNull();
    expect(doc.querySelector('[data-marketplace-entry="guide:canva"]')).toBeNull();
    expect(doc.querySelector('[data-marketplace-entry="guide:hugging-face"]')).toBeNull();
    expect(card('kite-apps:hugging-face').textContent).not.toContain('需令牌');
    expect(card('kite-apps:zhihu').textContent).not.toContain('需令牌');
    expect(card('kite-apps:zhihu').textContent).toContain('不提供内容发布');
    expect(card('kite-apps:zhihu').querySelector('[data-brand="zhihu"]')).not.toBeNull();
    for (const id of ['intercom', 'intercom-eu', 'zread', 'guance-hangzhou', 'bailian-search']) {
      expect(card(`kite-apps:${id}`)).toBeNull();
    }
    expect(doc.querySelectorAll('[data-marketplace-entry^="guide:"]')).toHaveLength(3);
    const install = button('连接 Google Drive');
    const standardInstall = button('连接 Context7');
    expect(install.textContent).toBe(standardInstall.textContent);
    expect(install.className).toBe(standardInstall.className);
    expect(install.querySelector('svg')).not.toBeNull();
    expect(install.querySelector('svg')?.outerHTML).toBe(
      standardInstall.querySelector('svg')?.outerHTML,
    );
    expect(button('地图与出行')).toBeUndefined();
    await press(button('开发工具'));
    expect(button('连接 Context7')).toBeDefined();
    expect(button('连接 智谱 ZRead')).toBeUndefined();
    expect(button('连接 阿里云百炼联网搜索')).toBeUndefined();
    expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
  }));

test('the office catalogue retires two recommendations and distinguishes creator connection modes', () =>
  settingsFixture(async ({ render, button, doc }) => {
    await render();
    const catalogue = doc.querySelectorAll(
      '[data-marketplace-entry^="kite-apps:"], [data-marketplace-entry^="guide:"]',
    );
    expect(catalogue.length).toBeGreaterThan(30);
    for (const card of catalogue) {
      const mark = card.querySelector('.kite-plugin-identity[data-brand]');
      expect(mark, card.getAttribute('data-marketplace-entry') ?? '').not.toBeNull();
      expect(mark?.textContent).toBe('');
    }
    expect(button('连接 阿里云云效')).toBeUndefined();
    expect(button('连接 腾讯云开发')).toBeUndefined();
    expect(doc.querySelector('[data-marketplace-entry="guide:minimax-coding-plan"]')).toBeNull();
    await press(button('文档与知识库'));
    expect(button('连接 GitBook')).toBeDefined();
    expect(button('连接 PandaDoc（全球站）')).toBeDefined();
    expect(button('连接 腾讯文档')).toBeDefined();
    expect(
      doc.querySelector('[data-marketplace-entry="kite-apps:tencent-docs"]')?.textContent,
    ).not.toContain('需令牌');
    expect(button('查看 腾讯文档 接入指南')).toBeUndefined();
    await press(button('设计与内容创作'));
    expect(button('连接 Buffer')).toBeDefined();
    expect(button('连接 Pixso')).toBeDefined();
    expect(button('连接 墨刀')).toBeDefined();
    expect(button('连接 稿定设计')).toBeUndefined();
    expect(button('查看 Canva 接入指南')).toBeUndefined();
    expect(button('查看 Gamma 接入指南')).toBeUndefined();
    expect(button('连接 Canva')).toBeUndefined();
    expect(button('连接 Gamma')).toBeUndefined();
  }));

for (const [name, url] of [
  ['Obsidian', 'https://127.0.0.1:27124/mcp/'],
  ['Memos', ''],
  ['Zotero', 'http://127.0.0.1:23120/mcp'],
  ['腾讯文档', 'https://docs.qq.com/openapi/mcp'],
] as const)
  test(`${name} stays in the app with only the endpoint and required key`, () =>
    settingsFixture(async ({ render, button, doc, send }) => {
      await render();
      await press(button('文档与知识库'));
      await press(button('连接 ' + name));
      const form = doc.querySelector<HTMLFormElement>('form.plugin-settings-mcp-controls')!;
      expect(form.querySelector<HTMLInputElement>('input[type=url]')?.value).toBe(url);
      expect(form.querySelectorAll('input')).toHaveLength(name === 'Zotero' ? 1 : 2);
      expect(form.querySelectorAll('input[type=password]')).toHaveLength(name === 'Zotero' ? 0 : 1);
      expect(
        doc.querySelector('.mcp-connection-fields, [name=mcpCertificate],form details'),
      ).toBeNull();
      expect(form.textContent).not.toContain('环境变量');
      expect(
        send.some(
          (x) =>
            x.method === 'settings.plugins.install' ||
            x.method === 'settings.userMcp.submit' ||
            x.method === 'settings.plugins.account',
        ),
      ).toBeFalse();
    }));
test.each([
  ['yuque', '语雀'],
  ['siyuan', '思源笔记 SiYuan'],
  ['joplin', 'Joplin'],
])('%s is not offered as a new connection before provider acceptance', (id, name) =>
  settingsFixture(async ({ render, button, doc, send }) => {
    await render();
    await press(button('文档与知识库'));
    expect(doc.querySelector(`[data-marketplace-entry="kite-apps:${id}"]`)).toBeNull();
    expect(button(`连接 ${name}`)).toBeUndefined();
    expect(doc.querySelector(`[data-marketplace-entry="guide:${id}"]`)).toBeNull();
    await press(button('已安装'));
    expect(button(`管理应用 ${name}`)).toBeUndefined();
    expect(send.some(({ method }) => method === 'settings.plugins.install')).toBeFalse();
  }));

test('retired Yunxiao cannot surface as a pending connection', () =>
  settingsFixture(
    async ({ render, button, doc, send }) => {
      await render();
      const card = '[data-marketplace-entry="kite-apps:yunxiao"]';
      expect(doc.querySelector(card)).toBeNull();
      expect(button('连接 阿里云云效')).toBeUndefined();
      await press(button('已安装'));
      expect(button('管理应用 阿里云云效')).toBeUndefined();
      expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
    },
    undefined,
    [
      {
        ...plugin,
        marketplaceEntryId: 'kite-apps:yunxiao',
        manifest: { name: '阿里云云效' },
        installationComplete: false,
        account: 'missing',
        mcp: [
          {
            name: 'yunxiao',
            serverId: 'test-yunxiao',
            transport: 'streamable-http',
            available: true,
          },
        ],
      },
    ],
  ));

test('retiring a catalogue recommendation keeps existing Yunxiao management', () =>
  settingsFixture(
    async ({ render, button }) => {
      await render();
      await press(button('已安装'));
      expect(button('管理应用 阿里云云效')).toBeDefined();
      expect(button('连接 阿里云云效')).toBeUndefined();
    },
    undefined,
    [
      {
        ...plugin,
        marketplaceEntryId: 'kite-apps:yunxiao',
        manifest: { name: '阿里云云效' },
        installationComplete: true,
        account: 'authorized',
        mcp: [{ name: 'yunxiao', transport: 'streamable-http', available: true, ready: true }],
      },
    ],
  ));

test('custom registration preserves the checked version until the original result can be read', () => {
  let available = false;
  return settingsFixture(
    async ({ render, button, doc, type, send }) => {
      await render('workspace-a');
      await press(button('应用'));
      await press(button('添加插件'));
      await type(repo);
      const editor = doc.querySelector('.plugin-add-dialog')!;
      await press(button('检查仓库', editor));
      await press(button('添加插件', editor));
      expect(button('核对注册结果', editor)).toBeDefined();
      expect(button('修改来源', editor)).toBeUndefined();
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

test('the combined directory keeps a single empty state and returns from custom connection setup', async () => {
  const listing = Promise.withResolvers<void>();
  await settingsFixture(
    async ({ render, back, doc, button, send }) => {
      await render();
      await press(button('应用'));
      expect(button('添加 MCP')).toBeUndefined();
      expect(doc.querySelector('.mcp-settings-empty')).toBeNull();
      await act(async () => listing.resolve());
      expect(doc.querySelector('.mcp-settings-empty')).toBeNull();
      expect(doc.querySelector('.mcp-settings-embedded .provider-directory-heading')).toBeNull();
      expect(button('Refresh MCP settings')).toBeUndefined();
      await press(settingsTab(doc, 'MCP'));
      await press(button('添加 MCP'));
      expect(doc.querySelector('.plugin-page-editor h2')?.textContent).toBe('新增 MCP');
      await back();
      expect(doc.querySelector('.plugin-page-editor h2')).toBeNull();
      expect(doc.activeElement).toBe(button('添加 MCP'));
      expect(send.some(({ method }) => method === 'settings.userMcp.submit')).toBe(false);
    },
    async (request) => {
      if (request.method !== 'settings.userMcp.read') return;
      await listing.promise;
      return {
        kind: 'settings.userMcp',
        storeId: 'store',
        observationId: 1,
        canWrite: true,
        errors: [],
        sources: [],
      };
    },
  );
});

test('Skills joins the initial sources and retains the validated list while reopening the tab', async () => {
  const first = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<void>();
  const newStore = Promise.withResolvers<void>();
  let reads = 0;
  await settingsFixture(
    async ({ render, doc, button }) => {
      await render('workspace-a');
      await press(button('应用'));
      const packaged = () => button('查看 chrome-extensions 详情，来源：modern-web-guidance');
      const original = () => button('查看 Personal notes 详情');
      const directory = () => doc.querySelector('[aria-label="Skills 目录"]');
      await press(settingsTab(doc, '技能'));
      expect(directory()?.getAttribute('aria-busy')).toBe('true');
      expect(packaged()).toBeUndefined();
      expect(directory()?.textContent).not.toContain('暂无技能');
      await act(async () => first.resolve());
      expect(original()).toBeDefined();
      expect(packaged()).toBeDefined();

      await press(settingsTab(doc, '应用'));
      expect(directory()).toBeNull();
      await press(settingsTab(doc, '技能'));
      expect(directory()?.getAttribute('aria-busy')).toBe('true');
      expect(original()).toBeDefined();
      expect(packaged()).toBeDefined();
      expect(original().disabled).toBe(false);
      expect(button('查看 Updated notes 详情')).toBeUndefined();
      await act(async () => refresh.resolve());
      expect(original()).toBeUndefined();
      expect(button('查看 Updated notes 详情')).toBeDefined();
      expect(packaged()).toBeDefined();

      await render('workspace-b', undefined, 'other-store');
      await press(settingsTab(doc, '技能'));
      expect(directory()?.getAttribute('aria-busy')).toBe('true');
      expect(button('查看 Updated notes 详情')).toBeUndefined();
      await act(async () => newStore.resolve());
      expect(button('查看 Other notes 详情')).toBeDefined();
    },
    async (request) => {
      if (request.method !== 'settings.skills.open') return undefined;
      const read = ++reads;
      await [first, refresh, newStore][read - 1]!.promise;
      const storeId = read === 3 ? 'other-store' : 'store';
      return {
        kind: 'settings.skills.page',
        readId: request.readId,
        scope: { generation: request.generation, storeId },
        page: {
          version: 1,
          storeId,
          scope: 'user',
          revision: String(read).repeat(64),
          availability: 'available',
          reason: null,
          entries: [
            {
              id: 'fixture-notes',
              name: ['Personal notes', 'Updated notes', 'Other notes'][read - 1]!,
              description: 'Local test skill',
              source: { scope: 'user', origin: '.agents' },
              version: String(read).repeat(64),
              enabled: true,
              state: 'available',
              reason: null,
              requiredCapabilities: [],
              missingCapabilities: [],
            },
          ],
          nextAfterId: null,
          complete: true,
        },
      };
    },
    [remotePlugin],
  );
});

test('The plugin page requires connection proof and keeps previously connected apps when disabled', async () => {
  const installed: NativeInstalledPlugin = {
    ...remotePlugin,
    pluginId: 'linear',
    marketplaceEntryId: 'kite-apps:linear',
    manifest: { name: 'Linear' },
    account: 'authorized',
    installationComplete: true,
    enabled: false,
  };
  await settingsFixture(
    async ({ render, doc, button }) => {
      await render();
      await press(button('已安装'));
      const list = doc.querySelector('[aria-label="已安装应用"]');
      expect(list?.textContent).toContain('Linear');
      expect(list?.textContent).toContain('已停用');
      expect(list?.textContent).not.toContain('Notion');
      expect(list?.textContent).not.toContain('GitHub');
      expect(list?.textContent).not.toContain('飞书');
      expect(button('启用应用 Linear').getAttribute('aria-checked')).toBe('false');
    },
    undefined,
    [
      installed,
      {
        ...installed,
        pluginId: 'github',
        marketplaceEntryId: 'kite-apps:github',
        manifest: { name: 'GitHub' },
        account: 'authorized',
        installationComplete: false,
        enabled: true,
      },
      {
        ...installed,
        pluginId: 'feishu',
        marketplaceEntryId: 'kite-apps:feishu',
        manifest: { name: '飞书' },
        account: 'pending',
        installationComplete: false,
        enabled: true,
      },
    ],
  );
});

test('toggling a plugin updates its row and ignores unrelated entries in the mutation reply', async () => {
  const other = {
    ...plugin,
    pluginId: 'other-package',
    source: 'https://github.com/example/other',
    manifest: { name: 'Other plugin' },
  };
  await settingsFixture(
    async ({ render, button, send }) => {
      await render();
      await press(button('应用'));
      await press(button('已安装'));
      const target = button('启用应用 modern-web-guidance');
      const sibling = button('启用应用 Other plugin');
      const reads = () => send.filter(({ method }) => method === 'settings.plugins.list').length;
      const initialReads = reads();
      expect(sibling.getAttribute('aria-checked')).toBe('true');
      await press(target);
      expect(target.getAttribute('aria-checked')).toBe('false');
      expect(button('启用应用 Other plugin')).toBe(sibling);
      expect(sibling.getAttribute('aria-checked')).toBe('true');
      expect(reads()).toBe(initialReads);
    },
    async (request) =>
      request.method === 'settings.plugins.setEnabled'
        ? {
            kind: 'settings.plugins.list',
            plugins: [
              { ...remotePlugin, enabled: request.enabled },
              { ...other, enabled: false },
            ],
          }
        : undefined,
    [remotePlugin, other],
  );
});

test('The plugin page offers the existing custom MCP form even when there are no connections', async () =>
  settingsFixture(
    async ({ render, doc, send, button }) => {
      await render();
      await press(button('应用'));
      expect(button('添加 MCP')).toBeUndefined();
      await press(settingsTab(doc, '技能'));
      expect(button('添加 MCP')).toBeUndefined();
      await press(settingsTab(doc, 'MCP'));
      const mcpList = doc.querySelector('[role="tabpanel"]:not([hidden])');
      expect(mcpList?.querySelector('h3')).toBeNull();
      expect(mcpList?.querySelector('[role="status"]')?.textContent).toBe('暂无 MCP 服务。');
      const searchActions = doc.querySelector('.plugin-settings-search-actions')!;
      expect(searchActions.querySelector('input')?.getAttribute('aria-label')).toBe('搜索 MCP');
      expect(button('添加 MCP', searchActions)).toBeUndefined();
      const trigger = button('添加 MCP', doc.querySelector('.utility-page-heading')!);
      expect(trigger.disabled).toBe(false);
      await press(trigger);
      const editor = doc.querySelector('.plugin-page-editor');
      expect(editor?.textContent).toContain('新增 MCP');
      expect(editor?.querySelector('[aria-label="名称"]')).not.toBeNull();
      expect(send.some(({ method }) => method === 'settings.userMcp.submit')).toBe(false);
    },
    undefined,
    [],
  ));

test('The plugin page keeps Profile-wide components separate from the selected workspace MCP directory', async () => {
  let installed = remotePlugin;
  const search = async (doc: Document, value: string) => {
    const input = doc.querySelector<HTMLInputElement>('.kite-marketplace-search input')!;
    const dom = doc.defaultView!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        value,
      );
      input.dispatchEvent(new dom.Event('input', { bubbles: true }));
    });
  };
  return settingsFixture(
    async ({ render, doc, send, button, back }) => {
      await render();
      await press(button('应用'));
      expect(settingsTab(doc, '应用').getAttribute('aria-selected')).toBe('true');
      await press(button('已安装'));
      expect(doc.querySelector('.kite-plugin-page h1')?.textContent).toBe('插件');
      expect(doc.querySelector('.kite-marketplace-search input')?.getAttribute('placeholder')).toBe(
        '搜索应用',
      );
      const pluginRow = () => button('启用应用 modern-web-guidance');
      await search(doc, 'absent');
      expect(pluginRow()).toBeUndefined();
      expect(doc.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain(
        '没有匹配的应用',
      );
      await search(doc, 'MODERN');
      expect(pluginRow()).toBeDefined();
      const toggle = () => button('启用应用 modern-web-guidance');
      expect(toggle().getAttribute('aria-checked')).toBe('true');
      await press(toggle());
      expect(toggle().getAttribute('aria-checked')).toBe('false');
      expect(doc.querySelector('.plugin-page-editor')?.childElementCount).toBe(0);
      await render('a', 'session-a');
      expect(toggle().getAttribute('aria-checked')).toBe('false');
      await press(toggle());
      expect(toggle().getAttribute('aria-checked')).toBe('true');
      await search(doc, '');
      expect(button('启用 Docs（来自 modern-web-guidance）')).toBeUndefined();
      expect(button('启用 Personal Tool')).toBeUndefined();
      await press(settingsTab(doc, 'MCP'));
      expect(button('启用 Personal Tool').getAttribute('aria-checked')).toBe('true');
      await search(doc, 'personal');
      expect(button('启用 Personal Tool')).toBeDefined();
      await render('b', 'session-b');
      expect(button('启用 Personal Tool')).toBeDefined();
      expect(doc.querySelector<HTMLInputElement>('.kite-marketplace-search input')?.value).toBe(
        'personal',
      );
      await search(doc, 'no such server');
      expect(doc.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain(
        '未找到匹配的 MCP 服务',
      );
      await search(doc, '');
      expect(button('启用 Personal Tool')).toBeDefined();
      await press(button('技能'));
      const skill = () => button('查看 chrome-extensions 详情，来源：modern-web-guidance');
      expect(doc.querySelector('.kite-marketplace-grid [role=switch]')).toBeNull();
      await press(skill());
      const skillToggle = () => button('启用 chrome-extensions');
      expect(skillToggle().getAttribute('aria-checked')).toBe('true');
      await press(skillToggle());
      expect(skillToggle().getAttribute('aria-checked')).toBe('false');
      await back();
      expect(doc.querySelector('.plugin-page-editor')?.childElementCount).toBe(0);
      expect(button('搜索公开技能')).toBeUndefined();
      expect(button('搜索 Skills')).toBeUndefined();
      expect(button('刷新 Skills 目录')).toBeUndefined();
      await search(doc, 'modern-web-guidance');
      expect(skill()).toBeDefined();
      await press(settingsTab(doc, '应用'));
      expect(button('启用 Personal Tool')).toBeUndefined();
      expect(pluginRow()).toBeDefined();
      expect(toggle().getAttribute('aria-checked')).toBe('true');
      expect(doc.querySelector<HTMLInputElement>('.kite-marketplace-search input')?.value).toBe('');
      expect(doc.querySelector('[aria-label="工作区 MCP"]')).toBeNull();
      expect(
        send
          .filter(({ method }) => method === 'settings.workspaceMcp.read')
          .map((r) => ('workspaceId' in r ? r.workspaceId : undefined)),
      ).toEqual(['a', 'b']);
      expect(send.filter(({ method }) => method === 'settings.plugins.setEnabled')).toEqual([
        expect.objectContaining({ pluginId: remotePlugin.pluginId, enabled: false }),
        expect.objectContaining({ pluginId: remotePlugin.pluginId, enabled: true }),
      ]);
      expect(
        send.filter(({ method }) => method === 'settings.plugins.setComponentEnabled'),
      ).toEqual([
        expect.objectContaining({ component: 'skill', name: 'chrome-extensions', enabled: false }),
      ]);
      expect(
        isNativeSettingsRequest({
          method: 'settings.workspaceMcp.read',
          generation: 1,
          expectedStoreId: 'store',
          workspaceId: 'b',
          sessionId: 'session-b',
        }),
      ).toBe(false);
    },
    async (request) => {
      if (request.method === 'settings.plugins.setEnabled')
        installed = { ...installed, enabled: request.enabled };
      if (request.method === 'settings.plugins.setComponentEnabled') {
        installed = {
          ...installed,
          disabledComponents: {
            ...installed.disabledComponents,
            [request.component]: request.enabled ? [] : [request.name],
          },
        };
      }
      if (
        request.method === 'settings.plugins.list' ||
        request.method === 'settings.plugins.setEnabled' ||
        request.method === 'settings.plugins.setComponentEnabled'
      )
        return { kind: 'settings.plugins.list', plugins: [installed] };
      if (request.method === 'settings.userMcp.read')
        return {
          kind: 'settings.userMcp',
          storeId: 'store',
          observationId: 1,
          canWrite: true,
          errors: [],
          sources: [
            {
              id: 'personal-tool',
              name: 'Personal Tool',
              configured: true,
              enabled: true,
              transport: 'http',
              address: 'https://fixture.example.invalid/mcp',
              diagnostics: [],
              authentication: { policy: 'none', status: 'none', loginAllowed: false },
              connection: { state: 'disconnected', generation: null, toolCount: null },
            },
          ],
        };
      return undefined;
    },
    [],
  );
});

test('workspace MCP asks for review only from the scoped row and returns to the original session', () => {
  const reviewId = '2417dc7a-d827-44d6-83db-c7e245b23825';
  return settingsFixture(
    async ({ render, doc, send, button, closes }) => {
      await render('a', 'session-a');
      await press(settingsTab(doc, 'MCP'));
      expect(doc.querySelector('[aria-label="工作区 MCP"]')?.textContent).toContain('owned');
      expect(send.some((r) => r.method === 'settings.workspaceMcp.review')).toBe(false);
      await press(button('审查 owned 的来源'));
      expect(send.filter((r) => r.method === 'settings.workspaceMcp.review')).toEqual([
        {
          method: 'settings.workspaceMcp.review',
          expectedStoreId: 'store',
          generation: 1,
          sessionId: 'session-a',
          workspaceId: 'a',
          reviewId,
        },
      ]);
      expect(closes()).toBe(1);
      await render('b', 'session-b');
      expect(button('审查 owned 的来源')).toBeUndefined();
    },
    async (request) => {
      if (request.method === 'settings.workspaceMcp.read') {
        const { method: _method, ...directoryScope } = request;
        return {
          kind: 'settings.workspaceMcp.directory',
          directoryScope,
          sources:
            request.workspaceId === 'a'
              ? [{ name: 'owned', state: 'needs_approval', reviewId }]
              : [],
        };
      }
      if (request.method === 'settings.workspaceMcp.review') {
        return { kind: 'settings.workspaceMcp.reviewRequested' };
      }
      return undefined;
    },
  );
});

test('MCP excludes application entries from the list and search while preserving manual connections', async () => {
  const drive = 'https://drivemcp.googleapis.com/mcp/v1self';
  for (const manual of [false, true]) {
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render();
        await press(settingsTab(doc, 'MCP'));
        expect(button('启用 kite-google-drive')).toBeUndefined();
        expect(doc.querySelector('.mcp-settings')?.textContent).not.toContain('kite-google-drive');
        if (!manual) {
          expect(doc.querySelector('.mcp-settings .provider-directory-heading')).toBeNull();
          expect(doc.body.textContent).toContain('暂无 MCP 服务。');
        } else {
          expect(button('启用 My Drive')).toBeDefined();
          expect(button('启用 kite-google-calendar')).toBeDefined();
          await searchMarketplace(doc, 'kite-google-drive');
          expect(doc.body.textContent).toContain('未找到匹配的 MCP 服务。');
        }
        expect(send.some((request) => request.method === 'settings.userMcp.submit')).toBe(false);
      },
      async (request) => {
        if (request.method !== 'settings.userMcp.read') return undefined;
        return {
          kind: 'settings.userMcp',
          storeId: 'store',
          observationId: 1,
          canWrite: true,
          errors: [],
          sources: [
            { name: 'kite-google-drive', address: drive },
            ...(manual
              ? [
                  { name: 'My Drive', address: drive },
                  { name: 'kite-google-calendar', address: 'https://example.org/custom' },
                ]
              : []),
          ].map((item, i) => ({
            ...item,
            id: 'row-' + i,
            configured: true,
            enabled: true,
            transport: 'http' as const,
            diagnostics: [],
            authentication: {
              policy: 'none' as const,
              status: 'none' as const,
              loginAllowed: false,
            },
            connection: { state: 'disconnected' as const, generation: null, toolCount: null },
          })),
        };
      },
      [],
    );
  }
});
for (const [slug, name, grant] of [
  ['hugging-face', 'Hugging Face', 'fixture-token'],
  ['obsidian', 'Obsidian', 'https://127.0.0.1:27124/mcp/|fixture-token'],
  ['zotero', 'Zotero', 'http://127.0.0.1:23120/mcp|'],
  ['memos', 'Memos', 'https://notes.example.org/mcp|fixture-token'],
] as const)
  test(`${name} submits one explicit grant and waits for the installation receipt`, async () => {
    const connected = Promise.withResolvers<void>();
    let saved = false;
    let registered = false;
    const entryId = `kite-apps:${slug}`;
    const staged: NativeInstalledPlugin = {
      ...plugin,
      pluginId: `plugin-fixture-${slug}`,
      marketplaceEntryId: entryId,
      installationComplete: false,
      manifest: { name, version: '0.1.0' },
      mcp: [
        {
          name: slug,
          transport: 'streamable-http',
          available: true,
          registryCredential: 'authorization',
          serverId: `server-fixture-${slug}`,
        },
      ],
    };
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render();
        await press(button(`连接 ${name}`));
        const form = doc.querySelector<HTMLFormElement>('.plugin-page-editor form')!;
        const field = form.querySelector('input[type=password]');
        const install = button(
          '连接',
          doc.querySelector('.plugin-entry-heading .plugin-entry-actions')!,
        );
        expect(install.form).toBe(form);
        expect(form.contains(install)).toBeFalse();
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBeFalse();
        if (slug === 'memos') {
          const address = form.querySelector<HTMLInputElement>('input[type=url]')!;
          for (const url of ['http://private.example/mcp', 'https://notes.example.org/mcp']) {
            await act(async () => {
              const win = doc.defaultView!;
              Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(
                address,
                url,
              );
              address.dispatchEvent(new win.Event('input', { bubbles: true }));
            });
            expect(address.validity.valid).toBe(url.startsWith('https:'));
          }
        }
        if (field) {
          expect(install.disabled).toBeTrue();
          const input = async (value: string) => {
            await act(async () => {
              const win = doc.defaultView!;
              Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(
                field,
                value,
              );
              field.dispatchEvent(new win.Event('input', { bubbles: true }));
            });
          };
          await input('not a token');
          expect(install.disabled).toBeTrue();
          await input('fixture-token');
        }
        expect(install.disabled).toBeFalse();
        await press(install);
        expect(saved).toBeTrue();
        expect(install.querySelector('[role="timer"]')?.textContent).toBe('60s');
        expect(doc.querySelector('.plugin-page-editor form')).not.toBeNull();
        expect(doc.body.textContent).not.toContain(`已连接 ${name}`);
        await act(async () => connected.resolve());
        expect(doc.querySelector('.plugin-page-editor form')).toBeNull();
        expect(send.filter(({ method }) => method === 'settings.plugins.install')).toHaveLength(1);
        expect(
          send.filter(
            (item) => item.method === 'settings.plugins.account' && item.operation === 'save',
          ),
        ).toHaveLength(1);
        expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBeFalse();
        expect(doc.body.textContent).not.toContain(grant);
        expect(send.some((x) => x.method === 'settings.userMcp.submit')).toBeFalse();
        await press(button('已安装'));
        expect(button('管理应用 ' + name)).toBeDefined();
      },
      async (request) => {
        if (request.method === 'settings.plugins.marketplace.inspect')
          return {
            kind: 'settings.plugins.inspection',
            inspection: {
              ...inspection,
              manifest: staged.manifest,
              mcp: staged.mcp,
              marketplaceInstallable: true,
            },
          };
        if (request.method === 'settings.plugins.install') {
          registered = true;
          return { kind: 'settings.plugins.list', plugins: [staged] };
        }
        if (request.method === 'settings.plugins.account') {
          if (request.operation === 'save') {
            expect(request.secret).toBe(grant);
            saved = true;
          }
          return {
            kind: 'settings.plugins.account',
            serverId: request.serverId,
            observationId: 1,
            credentialPresent: saved,
            requiresLogin: false,
          };
        }
        if (request.method === 'settings.plugins.list')
          return { kind: 'settings.plugins.list', plugins: registered ? [staged] : [] };
        if (request.method === 'settings.plugins.marketplace.registration') {
          await connected.promise;
          return {
            kind: 'settings.plugins.registration',
            state: 'installed',
            plugin: { ...staged, account: 'authorized', installationComplete: true },
          };
        }
        return undefined;
      },
    );
  });

test('staged OAuth and new OAuth apps share an install-only card without exposing setup states', () =>
  settingsFixture(
    async ({ render, button, doc }) => {
      await render();
      for (const [id, name] of [
        ['monday', 'monday.com'],
        ['atlassian', 'Atlassian Rovo'],
      ]) {
        const card = doc.querySelector(`[data-marketplace-entry="kite-apps:${id}"]`)!;
        expect(button(`连接 ${name}`, card)).toBeDefined();
        expect(card.textContent).not.toMatch(/浏览器授权|待连接|配置/);
        expect(card.querySelectorAll('button')).toHaveLength(2);
      }
    },
    undefined,
    [
      {
        ...remotePlugin,
        marketplaceEntryId: 'kite-apps:monday',
        manifest: { name: 'monday.com' },
        installationComplete: false,
        account: 'missing',
      },
    ],
  ));

for (const outcome of ['cancelled', 'completed', 'outcome_unknown', 'failed'] as const) {
  test(`MCP login cancellation only acts on its original command and handles ${outcome}`, async () => {
    const stop = Promise.withResolvers<NativeResult>();
    const receipt = (phase: typeof outcome | 'pending'): NativeResult => ({
      kind: 'settings.plugins.mcp.submission',
      submission: {
        commandId: 'login-command',
        operation: 'login',
        phase,
        ...(phase === 'pending' && { cancellable: true as const }),
      },
    });
    await settingsFixture(
      async ({ render, send, button, doc }) => {
        await render('workspace-a', 'session-b');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
        await press(button('管理 Docs（来自 modern-web-guidance）'));
        await press(button('登录 MCP'));
        const modal = doc.querySelector('.native-mcp-login-dialog')!;
        await press(button('在外部浏览器登录', modal));
        const cancel = button('取消登录', modal);
        expect(cancel.disabled).toBe(false);
        await act(async () => {
          cancel.click();
          cancel.click();
        });
        expect(cancel.disabled).toBe(true);
        expect(cancel.textContent).toBe('取消登录');
        expect(modal.querySelector('[data-button-spinner][data-active]')).toBeNull();
        expect(button('在外部浏览器登录', modal).disabled).toBe(true);
        expect(send.filter((r) => r.method === 'settings.plugins.mcp.cancel')).toMatchObject([
          {
            sessionId: 'session-b',
            serverId: managedServer,
            commandId: 'login-command',
          },
        ]);
        await act(async () => {
          if (outcome === 'completed') stop.reject(Error('already_completed'));
          else stop.resolve(receipt(outcome));
        });
        if (outcome === 'cancelled') expect(modal.isConnected).toBe(false);
        else {
          expect(modal.isConnected).toBe(true);
          if (outcome === 'failed') expect(button('重新登录', modal).disabled).toBe(false);
          else {
            expect(modal.textContent).toContain(
              outcome === 'completed' ? '登录已完成' : '核对原操作',
            );
            expect(button('重新登录', modal)).toBeUndefined();
            await press(button('关闭', modal));
          }
        }
        expect(send.filter((r) => r.method === 'settings.plugins.mcp.submit')).toHaveLength(1);
      },
      async (input) => {
        if (input.method === 'settings.plugins.mcp.read')
          return {
            ...mcpFacts,
            admitted: true,
            canConnect: true,
            loginAllowed: true,
            reason: undefined,
            submissions: [],
          };
        if (input.method === 'settings.plugins.mcp.submit') return receipt('pending');
        if (input.method === 'settings.plugins.mcp.cancel') return stop.promise;
        if (input.method === 'settings.plugins.mcp.lookup') return receipt(outcome);
        return undefined;
      },
      [remotePlugin],
    );
  });
}

test('a standard MCP app connects without a token form or a browser prompt', async () => {
  const name = 'Microsoft Learn';
  const app: NativeInstalledPlugin = {
    ...plugin,
    pluginId: 'plugin-learn',
    marketplaceEntryId: 'kite-apps:microsoft-learn',
    installationComplete: false,
    manifest: { name, version: '0.1.0' },
    mcp: [
      {
        name: 'microsoft-learn',
        available: true,
        transport: 'streamable-http',
        serverId: 'learn-server',
      },
    ],
  };
  let connected = false;
  let installed = false;
  const gate = Promise.withResolvers<void>();
  await settingsFixture(
    async ({ render, doc, button, send, back }) => {
      await render();
      await press(button('开发工具'));
      await press(button('查看 Microsoft Learn 详情'));
      expect(doc.querySelector('.plugin-page-editor input[type=password]')).toBeNull();
      expect(doc.querySelector('.plugin-page-editor')?.textContent).not.toContain('浏览器授权');
      expect(send.some((x) => x.method === 'settings.plugins.install')).toBe(false);
      await press(button('连接', doc.querySelector('.plugin-page-editor')!));
      expect(doc.querySelector('.plugin-page-editor')?.textContent).not.toContain('打开默认浏览器');
      await act(async () => gate.resolve());
      expect(connected).toBe(true);
      expect(doc.querySelector('.plugin-page-editor')?.textContent).toContain(
        '已连接 Microsoft Learn',
      );
      expect(
        send.filter((x) => x.method === 'settings.plugins.account' && x.operation === 'login'),
      ).toHaveLength(1);
      expect(send.some((x) => x.method === 'settings.userMcp.submit')).toBe(false);
      await back();
      expect(
        doc.querySelector('[data-marketplace-entry="kite-apps:microsoft-learn"]')?.textContent,
      ).toContain('已连接');
      await render('workspace', 'session');
      await press(button('开发工具'));
      await press(button('查看 Microsoft Learn 详情'));
      expect(send.some((x) => x.method === 'settings.plugins.mcp.read')).toBe(true);
      expect(doc.querySelector('.plugin-page-editor')?.textContent).not.toContain(
        '已连接 Microsoft Learn',
      );
      expect(doc.querySelector('.kite-app-ready')?.textContent).toContain('已授权');
      expect(
        send.filter((x) => x.method === 'settings.plugins.account' && x.operation === 'login'),
      ).toHaveLength(1);
    },
    async (input) => {
      if (input.method === 'settings.plugins.mcp.read')
        return {
          ...mcpFacts,
          serverId: input.serverId,
          ready: false,
          reason: 'mcp_server_not_selected',
        };
      if (input.method === 'settings.plugins.list')
        return {
          kind: 'settings.plugins.list',
          plugins: installed
            ? [
                {
                  ...app,
                  installationComplete: connected,
                  mcp: app.mcp.map((item) => ({ ...item, ready: connected })),
                  account: connected ? ('authorized' as const) : ('missing' as const),
                },
              ]
            : [],
        };
      if (input.method === 'settings.plugins.marketplace.inspect')
        return {
          kind: 'settings.plugins.inspection',
          inspection: {
            ...inspection,
            manifest: app.manifest,
            mcp: app.mcp,
            marketplaceInstallable: true,
          },
        };
      if (input.method === 'settings.plugins.install') {
        installed = true;
        return { kind: 'settings.plugins.list', plugins: [app] };
      }
      if (input.method === 'settings.plugins.account') {
        if (input.operation === 'login') {
          await gate.promise;
          connected = true;
          return {
            kind: 'settings.plugins.mcp.submission',
            submission: { commandId: 'plugin-oauth-learn', operation: 'login', phase: 'completed' },
          };
        }
        if (input.operation === 'status')
          return {
            kind: 'settings.plugins.account',
            serverId: input.serverId,
            credentialPresent: false,
            observationId: 1,
            requiresLogin: !connected,
            ...(connected && { anonymousReady: true as const }),
          };
      }
      return undefined;
    },
  );
});

test('opening an application from details keeps credentials local and returning clears them', () =>
  settingsFixture(async ({ render, button, doc, send, back }) => {
    await render();
    await press(button('查看 Obsidian 详情'));
    const field = doc.querySelector<HTMLInputElement>('.plugin-page-editor input[type=password]')!;
    expect(field).not.toBeNull();
    field.value = 'private-fixture';
    await back();
    await press(button('连接 Obsidian'));
    expect(
      doc.querySelector<HTMLInputElement>('.plugin-page-editor input[type=password]')?.value,
    ).toBe('');
    expect(
      send.some(
        (x) => x.method === 'settings.plugins.install' || x.method === 'settings.userMcp.submit',
      ),
    ).toBeFalse();
  }));

test('a failed app handshake stops the timer, keeps input and retries on the corrected endpoint', async () => {
  const staged: NativeInstalledPlugin = {
    ...plugin,
    pluginId: 'plugin-fixture-obsidian',
    marketplaceEntryId: 'kite-apps:obsidian',
    installationComplete: false,
    manifest: { name: 'Obsidian', version: '0.1.0' },
    mcp: [
      {
        name: 'obsidian',
        transport: 'streamable-http',
        available: true,
        registryCredential: 'authorization',
        serverId: 'server-fixture-obsidian',
      },
    ],
  };
  const failed = Promise.withResolvers<void>();
  let attempts = 0;
  await settingsFixture(
    async ({ render, button, doc, send }) => {
      await render();
      await press(button('连接 Obsidian'));
      const form = doc.querySelector<HTMLFormElement>('.plugin-page-editor form')!;
      const address = form.querySelector<HTMLInputElement>('input[type=url]')!;
      const key = form.querySelector<HTMLInputElement>('input[type=password]')!;
      const connect = button(
        '连接',
        doc.querySelector('.plugin-entry-heading .plugin-entry-actions')!,
      );
      const fill = async (field: HTMLInputElement, value: string) =>
        act(async () => {
          const win = doc.defaultView!;
          Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(
            field,
            value,
          );
          field.dispatchEvent(new win.Event('input', { bubbles: true }));
        });
      await fill(address, 'http://127.0.0.1:27123/');
      await fill(key, 'fixture-key');
      await press(connect);
      expect(connect.disabled).toBeTrue();
      expect(connect.querySelector('[role=timer]')).not.toBeNull();
      await act(async () => failed.resolve());
      expect(connect.querySelector('[role=timer]')).toBeNull();
      expect(connect.disabled).toBeFalse();
      expect(form.querySelector('[role=alert]')?.textContent).toContain('HTTP 404');
      expect(form.textContent).toContain('http://127.0.0.1:27123/mcp/');
      expect(form.textContent).not.toContain('fixture-key');
      expect(key.value).toBe('fixture-key');
      expect(address.value).toBe('http://127.0.0.1:27123/');
      expect(
        send.some((x) => x.method === 'settings.plugins.marketplace.registration'),
      ).toBeFalse();
      await fill(address, 'http://127.0.0.1:27123/mcp/');
      expect(form.querySelector('[role=alert]')).toBeNull();
      await press(connect);
      expect(attempts).toBe(2);
      expect(send.filter((x) => x.method === 'settings.plugins.install')).toHaveLength(1);
      expect(
        send.filter((x) => x.method === 'settings.plugins.marketplace.registration'),
      ).toHaveLength(1);
      expect(form.isConnected).toBeFalse();
    },
    async (request) => {
      if (request.method === 'settings.plugins.marketplace.inspect')
        return {
          kind: 'settings.plugins.inspection',
          inspection: {
            ...inspection,
            manifest: staged.manifest,
            mcp: staged.mcp,
            marketplaceInstallable: true,
          },
        };
      if (request.method === 'settings.plugins.install')
        return { kind: 'settings.plugins.list', plugins: [staged] };
      if (request.method === 'settings.plugins.account') {
        if (request.operation === 'save') {
          attempts++;
          if (attempts === 1) await failed.promise;
          else expect(request.secret).toBe('http://127.0.0.1:27123/mcp/|fixture-key');
        }
        return {
          kind: 'settings.plugins.account',
          serverId: request.serverId,
          observationId: 1,
          credentialPresent: attempts > 0,
          requiresLogin: false,
          ...(request.operation === 'save' &&
            attempts === 1 && { connectionError: 'mcp_http_not_found' }),
        };
      }
      if (request.method === 'settings.plugins.marketplace.registration')
        return {
          kind: 'settings.plugins.registration',
          state: 'installed',
          plugin: { ...staged, account: 'authorized', installationComplete: true },
        };
      return undefined;
    },
  );
});

test('workspace review recovery only reloads the directory until a fresh review is chosen', () => {
  let reads = 0;
  return settingsFixture(
    async ({ render, doc, send, button, closes }) => {
      await render('a', 'session-a');
      await press(settingsTab(doc, 'MCP'));
      expect(doc.body.textContent).toContain('无法读取 MCP 配置');
      await press(button('重试读取 MCP'));
      expect(doc.body.textContent).toContain('另一会话有待处理的来源审查');
      expect(button('返回会话')).toBeUndefined();
      await press(button('重试读取 MCP'));
      expect(doc.body.textContent).toContain('操作结果待确认');
      expect(button('审查 second 的来源')).toBeUndefined();
      await press(button('重试读取 MCP'));
      expect(doc.body.textContent).not.toContain('操作结果待确认');
      expect(button('返回会话')).toBeDefined();
      expect(button('审查 second 的来源')).toBeUndefined();
      await press(button('重试读取 MCP'));
      expect(button('返回会话')).toBeUndefined();
      expect(send.filter((r) => r.method === 'settings.workspaceMcp.review')).toHaveLength(0);
      await press(button('审查 second 的来源'));
      expect(closes()).toBe(1);
      expect(send.filter((r) => r.method === 'settings.workspaceMcp.review')).toEqual([
        {
          method: 'settings.workspaceMcp.review',
          expectedStoreId: 'store',
          generation: 1,
          sessionId: 'session-a',
          workspaceId: 'a',
          reviewId: '253ee853-40d4-49d5-a38b-944505eabaef',
        },
      ]);
    },
    async (request) => {
      if (request.method === 'settings.workspaceMcp.read') {
        const { method: _method, ...directoryScope } = request;
        reads++;
        if (reads === 1) throw Error('directory_unavailable');
        const reviewStatus = (['other_session', 'unknown', 'pending'] as const)[reads - 2];
        return {
          kind: 'settings.workspaceMcp.directory',
          directoryScope,
          ...(reviewStatus ? { reviewStatus } : {}),
          sources: [
            {
              name: 'second',
              state: 'needs_approval',
              ...(reads === 5 ? { reviewId: '253ee853-40d4-49d5-a38b-944505eabaef' } : {}),
            },
          ],
        };
      }
      if (request.method === 'settings.workspaceMcp.review')
        return { kind: 'settings.workspaceMcp.reviewRequested' };
      return undefined;
    },
  );
});
