import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeUserMcpFacts, NativeUserMcpOperation } from '../../src/mcp-bridge';
import type { NativeResult } from '../../src/native-bridge';
import { isNativeSettingsRequest } from '../../src/native-settings-bridge';
import type { NativeInstalledPlugin } from '../../src/plugin-bridge';
import {
  inspection,
  managedServer,
  mcpFacts,
  plugin,
  press,
  remotePlugin,
  repo,
  searchMarketplace,
  settingsFixture,
  settingsTab,
  shopEntry,
  shopFacts,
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
      await press(button('插件'));
      await press(button('MCP'));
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
      await press(button('MCP'));
      const editor = doc.querySelector('.settings-editor-panel')!;
      const open = () => press(button('管理 Docs（来自 modern-web-guidance）'));
      const back = () =>
        press(doc.querySelector<HTMLButtonElement>('.native-settings-back[data-back-to="list"]')!);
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
      await press(button('MCP'));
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
      await press(settingsTab(doc, '插件'));
      expect(button('管理插件 Distinct')?.textContent).not.toContain('example-org/distinct');
      await press(button('管理插件 modern-web-guidance · GoogleChrome/modern-web-guidance'));
      expect(editor.textContent).toContain('GoogleChrome/modern-web-guidance');
      await press(button('移除插件'));
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.remove',
        pluginId: 'package',
        keepData: false,
      });
      expect(button('管理插件 modern-web-guidance')).toBeDefined();
      expect(button('管理插件 Distinct')).toBeDefined();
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
      await act(async () => button(`管理插件 ${plugin.manifest.name}`).click());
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
      expect(doc.querySelector('[aria-label="MCP 变更"]')?.textContent).toContain(
        'switching-service · 远程连接改为本地进程，连接后以本机账户运行',
      );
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

test('a pending market update keeps the preview and offers only recovery in the footer', async () => {
  const next = { ...plugin, revision: 'b'.repeat(40) };
  let complete = false;
  await settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace');
      await press(button('插件'));
      await press(button(`管理插件 ${plugin.manifest.name}`));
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

test('a Marketplace update retains the old-connection notice after retrying the exact readback', async () => {
  const installed = { ...plugin, marketplaceEntryId: shopEntry.id };
  const next = { ...installed, revision: 'b'.repeat(40) };
  let readable = false;
  await settingsFixture(
    async ({ render, button, doc, send }) => {
      await render('workspace-a');
      await searchMarketplace(doc, 'Weather');
      await press(button('查看 Weather 详情'));
      await press(button('管理插件', doc.querySelector('.kite-marketplace-detail')!));
      const footer = doc.querySelector('.settings-editor-panel .right-sidebar-editor-footer')!;
      await press(button('检查更新', footer));
      await press(button('确认更新', footer));
      expect(footer.querySelector('[role="alert"]')?.textContent).toContain('无法确认注册结果');
      expect(footer.textContent).not.toContain('版本已切换');
      readable = true;
      await press(button('核对注册结果', footer));
      expect(footer.querySelector('[role="status"]')?.textContent).toBe(
        '版本已切换，上一版的 MCP 连接关闭结果待核对。',
      );
      expect(send.filter(({ method }) => method === 'settings.plugins.update')).toHaveLength(1);
      expect(
        send.filter(({ method }) => method === 'settings.plugins.marketplace.registration'),
      ).toEqual([
        expect.objectContaining({ entryId: shopEntry.id, workspaceId: 'workspace-a' }),
        expect.objectContaining({ entryId: shopEntry.id, workspaceId: 'workspace-a' }),
      ]);
    },
    async (request) => {
      if (
        request.method === 'settings.plugins.marketplace.list' ||
        request.method === 'settings.plugins.marketplace.refresh'
      )
        return shopFacts;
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
      await press(button('插件'));
      expect(doc.querySelector('.plugin-settings-repository')).toBeNull();
      await press(button(`管理插件 ${plugin.manifest.name}`));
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
      expect(button('管理插件 modern-web-guidance')).toBeUndefined();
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
      expect(storefront.textContent).toContain('MinerU Document Reading');
      expect(storefront.textContent).not.toContain('Word 文档编辑与修订');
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

test('storefront keeps the retired presets out of the legacy shop and supports source search', () =>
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
      expect(button('安装 Chrome DevTools MCP', storefront)).toBeUndefined();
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

test('the fallback catalog keeps registered plugin management in settings', () =>
  settingsFixture(
    async ({ render, button, doc, type, menu, send }) => {
      await render('workspace-a');
      const storefront = doc.querySelector('.kite-plugin-storefront')!;
      await press(button('管理插件', storefront));
      await menu('从 GitHub 添加插件');
      const editor = doc.querySelector('.settings-editor-panel')!;
      await type(repo);
      await press(button('检查仓库', editor));
      expect(button('查看 modern-web-guidance 详情', storefront)).toBeUndefined();
      await press(button('添加插件', editor));
      await press(button('关闭设置'));
      await press(button('插件', storefront));
      expect(button('查看 modern-web-guidance 详情', storefront)).toBeUndefined();
      expect(button('查看 Web Search 详情', storefront)).toBeDefined();
      await press(button('管理插件', storefront));
      await press(button('管理插件 modern-web-guidance'));
      const detail = doc.querySelector('.settings-editor-panel')!;
      expect(detail.querySelector('h2')?.textContent).toBe('modern-web-guidance');
      expect(detail.textContent).toContain('chrome-extensions');
      expect(detail.textContent).toContain('fixture');
      expect(send.some(({ method }) => method.startsWith('settings.plugins.mcp.'))).toBe(false);
    },
    undefined,
    [],
    true,
  ));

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
      await press(button('开发：更多', storefront));
      expectType('Playwright MCP', 'mcp');
      expectType('GitHub MCP', 'mcp');
      await press(button('发现插件', storefront));
      await press(button('创意：更多', storefront));
      expectType('Penpot 图层与组件编辑', 'mcp');
      expect(expectType('Remotion Render', 'skill').childElementCount).toBe(0);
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

test('MCP settings shows an add action after an empty read and restores its focus on return', async () => {
  const listing = Promise.withResolvers<void>();
  await settingsFixture(
    async ({ render, doc, button, send }) => {
      await render();
      await press(button('插件'));
      await press(settingsTab(doc, 'MCP'));
      expect(button('添加 MCP')).toBeUndefined();
      expect(doc.querySelector('.mcp-settings-empty')).toBeNull();
      await act(async () => listing.resolve());
      expect(doc.querySelector('.mcp-settings-empty')?.textContent).toContain('还没有 MCP 服务器');
      expect(doc.querySelector('.mcp-settings-embedded .provider-directory-heading')).toBeNull();
      expect(button('Refresh MCP settings')).toBeUndefined();
      const add = button('添加 MCP');
      await act(async () => add.focus());
      await press(add);
      expect(doc.querySelector('.settings-editor-panel h2')?.textContent).toBe('新增 MCP');
      await press(
        doc.querySelector<HTMLButtonElement>('.native-settings-back[data-back-to="list"]')!,
      );
      expect(doc.querySelector('.settings-editor-panel h2')).toBeNull();
      expect(doc.activeElement).toBe(add);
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
      await press(button('插件'));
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

      await press(settingsTab(doc, '插件'));
      expect(directory()).toBeNull();
      await press(settingsTab(doc, '技能'));
      expect(directory()?.getAttribute('aria-busy')).toBe('true');
      expect(original()).toBeDefined();
      expect(packaged()).toBeDefined();
      expect(button('启用 Personal notes').disabled).toBe(false);
      expect(button('查看 Updated notes 详情')).toBeUndefined();
      await act(async () => refresh.resolve());
      expect(original()).toBeUndefined();
      expect(button('查看 Updated notes 详情')).toBeDefined();
      expect(packaged()).toBeDefined();

      await render('workspace-b', undefined, undefined, 'other-store');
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

test('Plugin settings filters and manages Profile-wide components without reading a workspace directory', async () => {
  let installed = remotePlugin;
  const search = async (doc: Document, value: string) => {
    const input = doc.querySelector<HTMLInputElement>('.plugin-settings-search input')!;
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
    async ({ render, doc, send, button }) => {
      await render();
      await press(button('插件'));
      expect(settingsTab(doc, '插件').getAttribute('aria-selected')).toBe('true');
      const pluginRow = () => button('管理插件 modern-web-guidance');
      expect(pluginRow()).toBeDefined();
      const installedRow = pluginRow();
      const installedList = doc.querySelector('.settings-content');
      expect(installedRow.hasAttribute('aria-haspopup')).toBe(false);
      await press(installedRow);
      expect(doc.querySelector('.native-settings-detail-dialog')).toBeNull();
      const inlineDetail = doc.querySelector('.settings-editor-panel > .native-settings-detail')!;
      expect(inlineDetail.querySelector('h2')?.textContent).toBe('modern-web-guidance');
      expect(installedRow.getAttribute('aria-controls')).toBe(inlineDetail.id);
      await press(
        doc.querySelector<HTMLButtonElement>('.native-settings-back[data-back-to="list"]')!,
      );
      expect(doc.querySelector('.settings-editor-panel > .native-settings-detail')).toBeNull();
      expect(doc.querySelector('.settings-content')).toBe(installedList);
      expect(doc.activeElement).toBe(installedRow);
      const closeDetail = async (trigger: HTMLButtonElement, title: string) => {
        const list = doc.querySelector('.settings-content');
        const search = doc.querySelector('.plugin-settings-search input');
        expect(trigger.hasAttribute('aria-haspopup')).toBe(false);
        trigger.focus();
        await press(trigger);
        const detail = doc.querySelector('.settings-editor-panel > .native-settings-detail')!;
        expect(detail.querySelector('h2')?.textContent).toBe(title);
        expect(doc.activeElement).toBe(detail.querySelector('h2'));
        expect(trigger.getAttribute('aria-controls')).toBe(detail.id);
        expect(doc.querySelector('.native-settings-floating [role="dialog"]')).toBeNull();
        expect(doc.querySelector('.settings-content')).toBe(list);
        expect(doc.querySelector('.plugin-settings-search input')).toBe(search);
        await press(
          doc.querySelector<HTMLButtonElement>('.native-settings-back[data-back-to="list"]')!,
        );
        expect(doc.querySelector('.settings-editor-panel > .native-settings-detail')).toBeNull();
        expect(doc.activeElement).toBe(trigger);
      };
      await search(doc, 'absent');
      expect(pluginRow()).toBeUndefined();
      expect(doc.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain(
        '没有匹配的插件',
      );
      await search(doc, 'MODERN');
      expect(pluginRow()).toBeDefined();
      const toggle = () => button('启用插件 modern-web-guidance');
      expect(toggle().getAttribute('aria-checked')).toBe('true');
      await press(toggle());
      expect(toggle().getAttribute('aria-checked')).toBe('false');
      expect(doc.querySelector('.settings-editor-panel')?.childElementCount).toBe(0);
      await render('a', 'session-a');
      expect(toggle().getAttribute('aria-checked')).toBe('false');
      await press(toggle());
      expect(toggle().getAttribute('aria-checked')).toBe('true');
      await press(button('MCP'));
      const mcp = () => button('管理 Docs（来自 modern-web-guidance）');
      expect(mcp().closest('[aria-label="来自插件"]')).not.toBeNull();
      expect(button('管理 Personal Tool')).toBeDefined();
      await closeDetail(mcp(), 'Docs');
      await closeDetail(button('管理 Personal Tool'), 'Personal Tool');
      const mcpToggle = () => button('启用 Docs（来自 modern-web-guidance）');
      expect(mcpToggle().getAttribute('aria-checked')).toBe('true');
      await press(mcpToggle());
      expect(mcpToggle().getAttribute('aria-checked')).toBe('false');
      expect(button('启用 Personal Tool').getAttribute('aria-checked')).toBe('true');
      expect(doc.querySelector('.settings-editor-panel')?.childElementCount).toBe(0);
      await search(doc, 'docs');
      expect(mcp()).toBeDefined();
      expect(button('管理 Personal Tool')).toBeUndefined();
      await render('b', 'session-b');
      expect(mcp()).toBeDefined();
      expect(doc.querySelector<HTMLInputElement>('.plugin-settings-search input')?.value).toBe(
        'docs',
      );
      await search(doc, 'no such server');
      expect(doc.querySelector('.mcp-settings-empty')?.textContent).toContain(
        '没有匹配的 MCP 服务器',
      );
      await press(button('清除搜索'));
      expect(button('管理 Personal Tool')).toBeDefined();
      expect(doc.activeElement).toBe(doc.querySelector('.plugin-settings-search input'));
      await press(button('技能'));
      const skill = () => button('查看 chrome-extensions 详情，来源：modern-web-guidance');
      expect(skill()).toBeDefined();
      await closeDetail(skill(), 'chrome-extensions');
      const skillToggle = () => button('启用 chrome-extensions（来自 modern-web-guidance）');
      expect(skillToggle().getAttribute('aria-checked')).toBe('true');
      await press(skillToggle());
      expect(skillToggle().getAttribute('aria-checked')).toBe('false');
      expect(doc.querySelector('.settings-editor-panel')?.childElementCount).toBe(0);
      expect(button('搜索公开技能')).toBeUndefined();
      expect(button('搜索 Skills')).toBeUndefined();
      expect(button('刷新 Skills 目录')).toBeUndefined();
      await search(doc, 'modern-web-guidance');
      expect(skill()).toBeDefined();
      await press(settingsTab(doc, 'MCP'));
      expect(mcpToggle().getAttribute('aria-checked')).toBe('false');
      await press(mcpToggle());
      expect(mcpToggle().getAttribute('aria-checked')).toBe('true');
      await press(settingsTab(doc, '插件'));
      expect(pluginRow()).toBeDefined();
      expect(toggle().getAttribute('aria-checked')).toBe('true');
      expect(doc.querySelector<HTMLInputElement>('.plugin-settings-search input')?.value).toBe(
        'MODERN',
      );
      expect(doc.querySelector('[aria-label="工作区 MCP"]')).toBeNull();
      expect(send.some(({ method }) => method === 'settings.workspaceMcp.read')).toBe(false);
      expect(send.some(({ method }) => method === 'settings.skills.search')).toBe(false);
      expect(send.filter(({ method }) => method === 'settings.plugins.setEnabled')).toEqual([
        expect.objectContaining({ pluginId: remotePlugin.pluginId, enabled: false }),
        expect.objectContaining({ pluginId: remotePlugin.pluginId, enabled: true }),
      ]);
      expect(
        send.filter(({ method }) => method === 'settings.plugins.setComponentEnabled'),
      ).toEqual([
        expect.objectContaining({ component: 'mcp', name: 'Docs', enabled: false }),
        expect.objectContaining({ component: 'skill', name: 'chrome-extensions', enabled: false }),
        expect.objectContaining({ component: 'mcp', name: 'Docs', enabled: true }),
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
  );
});
