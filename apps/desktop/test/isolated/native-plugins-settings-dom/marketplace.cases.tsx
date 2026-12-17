import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeInstalledPlugin } from '../../../src/plugin-bridge';
import {
  managedServer,
  mcpFacts,
  plugin,
  pluginActions,
  press,
  remotePlugin,
  searchMarketplace,
  settingsFixture,
  settingsTab,
} from './fixture';

export function registerMarketplaceTests() {
  test('an unconnected app without public tools explains how to view them', () =>
    settingsFixture(async ({ render, button, doc, send }) => {
      await render('workspace-a');
      await press(button('查看 墨刀 详情'));
      const tools = doc.querySelector('.plugin-page-editor .plugin-tools')!;
      expect(tools.textContent).toContain('连接后可查看工具列表');
      expect(tools.textContent).not.toContain('暂时无法获取工具列表');
      expect(tools.querySelector('[role="alert"]')).toBeNull();
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.tools')).toBe(false);
    }));

  test('catalogue failures stay in the active results pane and retry without resetting filters', async () => {
    let reads = 0;
    const retry = Promise.withResolvers<void>();
    await settingsFixture(
      async ({ render, doc, button }) => {
        await render('workspace-a');
        const notice = () => doc.querySelector('.plugin-catalogue-notice');
        expect(notice()?.closest('.plugin-app-results')).toBeTruthy();
        expect(notice()?.querySelector('[role="alert"]')?.textContent).toBe('无法加载插件。');
        expect(doc.querySelector('.kite-marketplace-controls [role="alert"]')).toBeNull();
        await press(settingsTab(doc, '技能'));
        expect(notice()?.textContent).toContain('无法加载插件提供的技能。');
        await press(settingsTab(doc, 'MCP'));
        expect(notice()?.textContent).toContain('无法加载插件提供的 MCP 服务。');
        expect(doc.querySelector('.plugin-settings-empty')).toBeNull();
        await press(settingsTab(doc, '应用'));
        await searchMarketplace(doc, 'Linear');
        const action = button('重试', notice()!);
        await press(action);
        expect(action.disabled).toBe(true);
        expect(doc.querySelector('.kite-plugin-empty')).toBeNull();
        await act(async () => retry.resolve());
        expect(reads).toBe(2);
        expect(notice()).toBeNull();
        expect(doc.querySelector<HTMLInputElement>('.kite-marketplace-search input')?.value).toBe(
          'Linear',
        );
      },
      async (request) => {
        if (request.method !== 'settings.plugins.list') return;
        if (++reads === 1) throw new Error('unavailable');
        await retry.promise;
        return { kind: 'settings.plugins.list', plugins: [] };
      },
    );
  });
  for (const inline of [true, false]) {
    test(`${inline ? 'discovery' : 'installed view'} keeps plugin readiness across session changes within one workspace`, async () => {
      const list = () => ({
        kind: 'settings.plugins.list' as const,
        plugins: [
          {
            ...plugin,
            marketplaceEntryId: 'kite-apps:linear',
            installationComplete: true,
            manifest: { name: 'Linear' },
            account: 'authorized' as const,
            mcp: [
              {
                name: 'linear',
                transport: 'streamable-http' as const,
                available: true,
                ready: true,
                serverId: managedServer,
              },
            ],
          },
        ],
      });
      let reads = 0;
      await settingsFixture(
        async ({ render, button, doc, send }) => {
          await render('workspace-a', 'session-a');
          if (!inline) await press(button('已安装'));
          const row = () =>
            doc.querySelector(
              inline
                ? '[data-marketplace-entry="kite-apps:linear"]'
                : '.plugin-settings-installed .kite-app-status',
            );
          const initial = row();
          if (inline) {
            expect(initial?.querySelector('[data-connected="true"]')?.textContent).toBe('已连接');
            expect(initial?.textContent).not.toContain('已安装');
          }
          expect(initial?.textContent).toContain('已连接');
          await render('workspace-a', 'session-b');
          expect(row() === initial).toBeTrue();
          await render('workspace-a', 'session-c');
          expect(row()?.textContent).toContain('已连接');
          expect(reads).toBe(1);
          expect(
            send.some(
              ({ method }) =>
                method === 'settings.plugins.account' || method.startsWith('settings.plugins.mcp.'),
            ),
          ).toBeFalse();
        },
        async (request) => {
          if (request.method !== 'settings.plugins.list') return undefined;
          reads++;
          return list();
        },
        [],
        inline,
      );
    });
  }

  test('a staged app does not offer installed management before a verified connection', async () => {
    const staged: NativeInstalledPlugin = {
      ...remotePlugin,
      marketplaceEntryId: 'kite-apps:github',
      manifest: { name: 'GitHub', version: '0.1.0' },
      installationComplete: false,
    };
    await settingsFixture(
      async ({ render, button }) => {
        await render('workspace-a', 'session-a');
        await press(button('应用'));
        await press(button('查看 GitHub 详情'));
        expect(button('更多操作')).toBeUndefined();
      },
      undefined,
      [staged],
    );
  });

  test('a bundled app shows the installed release, update preview and actual rollback target', async () => {
    const entryId = 'kite-apps:github';
    const current: NativeInstalledPlugin = {
      ...plugin,
      marketplaceEntryId: entryId,
      installationComplete: true,
      source: 'https://github.com/ferqx/kite-code',
      manifest: { name: 'GitHub', version: '0.1.0' },
      skills: [],
      mcp: [
        {
          name: 'github',
          serverId: managedServer,
          transport: 'streamable-http',
          endpoint: 'https://api.githubcopilot.com',
          registryCredential: 'authorization',
          available: true,
        },
      ],
    };
    const updated: NativeInstalledPlugin = {
      ...current,
      revision: 'b'.repeat(40),
      manifest: { name: 'GitHub', version: '0.10.0' },
      rollbackAvailable: true,
      rollbackRevision: current.revision,
      rollbackVersion: '0.1.0',
    };
    let installed = current;
    let updatedReady = false;
    const list = () => ({
      kind: 'settings.plugins.list' as const,
      plugins: [installed],
      bundledVersions: { [entryId]: '0.10.0' },
    });
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render('workspace-a', 'session-a');
        await press(button('应用'));
        await press(button('查看 GitHub 详情'));
        const panel = () => doc.querySelector('.plugin-page-editor')!;
        expect(button('连接 GitHub', panel())).toBeUndefined();
        const versions = '已安装 0.1.0 · 内置版本 0.10.0';
        expect(panel().textContent).toContain(versions);
        await pluginActions(doc, '检查更新');
        expect(panel().textContent).toContain('0.1.0 → 0.10.0');
        expect(panel().textContent).toContain('个人访问令牌');
        expect(panel().textContent).toContain('https://api.githubcopilot.com');
        expect(doc.activeElement).toBe(button('取消', panel()));
        expect(button('取消', panel()).dataset.variant).toBe('outline');
        expect(panel().textContent).not.toContain('新版名称');
        await press(button('取消', panel()));
        expect(panel().textContent).toContain(versions);
        expect(doc.activeElement === button('更多操作', panel())).toBe(true);
        expect(send.some((req) => req.method === 'settings.plugins.update')).toBe(false);
        await pluginActions(doc, '检查更新');
        expect(button('恢复上一版本', panel())).toBeUndefined();
        expect(send.filter((req) => req.method === 'settings.plugins.mcp.submit')).toHaveLength(0);
        await press(button('确认更新', panel()));
        expect(panel().textContent).toContain('v0.10.0');
        // The paired service owns the connection. A pending readiness read
        // is not a failed Session command and must not initiate another one.
        expect(button('恢复上一版本', panel())).toBeUndefined();
        expect(button('重新连接 GitHub', panel())).toBeUndefined();
        expect(panel().textContent).toContain('已保存令牌');
        updatedReady = true;
        await press(button('刷新连接状态', panel()));
        expect(panel().textContent).toContain('已连接 GitHub');
        expect(send.filter((req) => req.method === 'settings.plugins.mcp.submit')).toHaveLength(0);
        await pluginActions(doc, '回退版本');
        expect(doc.activeElement).toBe(button('取消', panel()));
        expect(panel().textContent).toContain('所有工作区将从 0.10.0 回退到 0.1.0');
        expect(panel().textContent).not.toContain('插件已更新。');
        expect(send.some((req) => req.method === 'settings.plugins.rollback')).toBe(false);
        await press(button('恢复上一版本', panel()));
        expect(send.filter((req) => req.method === 'settings.plugins.rollback')).toHaveLength(1);
        expect(panel().textContent).toContain(versions);
        expect(panel().textContent).toContain('已恢复上一版本。');
      },
      async (req) => {
        if (req.method === 'settings.plugins.list') return list();
        if (req.method === 'settings.plugins.account') {
          expect('workspaceId' in req || 'sessionId' in req).toBeFalse();
          expect(req.revision).toBe(installed.revision);
          return {
            kind: 'settings.plugins.account',
            serverId: managedServer,
            observationId: 23,
            credentialPresent: true,
            requiresLogin: false,
          };
        }
        if (req.method === 'settings.plugins.mcp.read')
          return {
            ...mcpFacts,
            canConnect: true,
            ready: installed.revision === updated.revision ? updatedReady : undefined,
            admitted: true,
            reason: undefined,
            credentialPresent: true,
          };
        if (req.method === 'settings.plugins.checkUpdate')
          return {
            kind: 'settings.plugins.inspection',
            inspection: { ...updated, inspectionId: 'upgrade' },
          };
        if (req.method === 'settings.plugins.update') {
          expect(req.inspectionId).toBe('upgrade');
          installed = updated;
          return list();
        }
        if (req.method === 'settings.plugins.rollback') {
          expect(req.targetRevision).toBe(current.revision);
          installed = current;
          return list();
        }
        return undefined;
      },
    );
  });

  test('settings keeps an installed plugin when its marketplace entry is gone', async () => {
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render('workspace-a');
        await press(button('应用'));
        await press(button(`管理 ${plugin.manifest.name}`));
        const panel = doc.querySelector('.plugin-page-editor')!;
        await pluginActions(doc, '检查更新');
        expect(panel.textContent).toContain('原安装来源已不可用，当前版本仍可管理。');
        expect(await pluginActions(doc)).toEqual(['检查更新', '停用插件', '移除插件']);
        expect(send.filter(({ method }) => method === 'settings.plugins.checkUpdate')).toEqual([
          expect.objectContaining({ pluginId: plugin.pluginId }),
        ]);
      },
      async (request) => {
        if (request.method === 'settings.plugins.checkUpdate')
          throw Error('marketplace_entry_missing');
      },
      [{ ...plugin, marketplaceEntryId: `git:${plugin.manifest.name}` }],
    );
  });

  test('the plugin detail entry point is not replayed when returning from the skills tab', async () => {
    await settingsFixture(
      async ({ render, back, doc, button }) => {
        await render('workspace-a');
        await press(button('管理 modern-web-guidance'));
        expect(doc.querySelector('.plugin-page-editor h2')?.textContent).toBe(
          'modern-web-guidance',
        );
        await back();
        await press(settingsTab(doc, '技能'));
        expect(settingsTab(doc, '技能').getAttribute('aria-selected')).toBe('true');
        await press(settingsTab(doc, '应用'));
        expect(settingsTab(doc, '应用').getAttribute('aria-selected')).toBe('true');
        expect(doc.querySelector('.plugin-page-editor h2')?.textContent).toBeUndefined();
        expect(button('管理 modern-web-guidance')).toBeDefined();
      },
      undefined,
      [{ ...plugin, marketplaceEntryId: 'registry:io.example/example' }],
      true,
    );
  });

  test('installed detail keeps the result of incomplete data cleanup after the plugin is gone', async () => {
    const registered = { ...plugin, marketplaceEntryId: 'registry:io.example/example' };
    const cleanup = Promise.withResolvers<never>();
    let installed = true;
    await settingsFixture(
      async ({ render, back, backLink, send, doc, button, toasts }) => {
        await render();
        await press(button('管理 modern-web-guidance'));
        const detail = doc.querySelector<HTMLElement>('.plugin-entry')!;
        const body = detail;
        const footer = detail.querySelector('.plugin-detail-body')!;
        body.scrollTop = 80;
        await pluginActions(doc, '移除插件');
        expect(button('移除中…', detail).getAttribute('aria-busy')).toBe('true');
        expect(button('移除中…', detail).disabled).toBe(true);
        expect(backLink()?.disabled).toBe(true);
        expect(footer.querySelector('input[type="checkbox"]')).toBeNull();
        expect(footer.querySelector('[role="alert"]')).toBeNull();
        await act(async () => {
          installed = false;
          cleanup.reject(Error('plugin_removed_data_pending'));
        });
        expect(doc.querySelector('.plugin-entry')).toBe(detail);
        expect(body.scrollTop).toBe(80);
        expect(toasts).toHaveLength(1);
        expect(toasts[0]).toBe(footer.querySelector('[role="alert"]')?.textContent);
        expect(footer.querySelectorAll('[role="alert"]')).toHaveLength(1);
        expect(footer.querySelector('[role="alert"]')?.textContent).toContain('插件已移除');
        expect(footer.querySelector('[role="alert"]')?.textContent).toContain('运行数据');
        expect(footer.querySelector('button, input')).toBeNull();
        expect(send.filter(({ method }) => method === 'settings.plugins.remove')).toEqual([
          expect.objectContaining({ pluginId: plugin.pluginId, keepData: false }),
        ]);
        await back();
        expect(doc.querySelector('.plugin-entry')).toBeNull();
        expect(button('管理 modern-web-guidance')).toBeUndefined();
      },
      async (request) => {
        if (request.method === 'settings.plugins.list')
          return { kind: 'settings.plugins.list', plugins: installed ? [registered] : [] };
        if (request.method === 'settings.plugins.remove') return cleanup.promise;
        return undefined;
      },
      [],
      true,
    );
  });

  test('restoring a Marketplace version requires confirmation and keeps the old result on failure', async () => {
    const previousRevision = '0'.repeat(40);
    let registered: NativeInstalledPlugin = {
      ...plugin,
      marketplaceEntryId: 'registry:io.example/example',
      rollbackAvailable: true,
      rollbackRevision: previousRevision,
    };
    let attempts = 0;
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        await press(button('管理 modern-web-guidance'));
        const panel = () => doc.querySelector('.plugin-page-editor')!;
        await pluginActions(doc, '回退版本');
        expect(send.some(({ method }) => method === 'settings.plugins.rollback')).toBe(false);
        await act(async () => button('恢复上一版本', panel()).click());
        expect(panel().textContent).toContain('当前有任务或 MCP 连接尚未结束。');
        expect(panel().textContent).toContain('1.0.2');
        await pluginActions(doc, '回退版本');
        await act(async () => button('恢复上一版本', panel()).click());
        expect(panel().textContent).not.toContain('已恢复上一版本。');
        expect(panel().textContent).toContain('1.0.2');
        await pluginActions(doc, '回退版本');
        await act(async () => button('恢复上一版本', panel()).click());
        expect(panel().textContent).toContain('版本已切换，上一版的 MCP 连接关闭结果待核对。');
        expect(panel().textContent).toContain('1.0.0');
        expect(await pluginActions(doc)).not.toContain('回退版本');
        expect(send.filter(({ method }) => method === 'settings.plugins.rollback')).toEqual([
          expect.objectContaining({
            pluginId: plugin.pluginId,
            revision: plugin.revision,
            targetRevision: previousRevision,
            workspaceId: 'workspace-a',
          }),
          expect.objectContaining({
            pluginId: plugin.pluginId,
            revision: plugin.revision,
            targetRevision: previousRevision,
            workspaceId: 'workspace-a',
          }),
          expect.objectContaining({
            pluginId: plugin.pluginId,
            revision: plugin.revision,
            targetRevision: previousRevision,
            workspaceId: 'workspace-a',
          }),
        ]);
        expect(send.some(({ method }) => method === 'settings.plugins.mcp.submit')).toBe(false);
      },
      async (request) => {
        switch (request.method) {
          case 'settings.plugins.list':
            return { kind: 'settings.plugins.list', plugins: [registered] };
          case 'settings.plugins.marketplace.registration':
            return {
              kind: 'settings.plugins.registration',
              state: 'installed',
              plugin: registered,
            };
          case 'settings.plugins.rollback':
            if (++attempts === 1) throw Error('plugin_update_active_work');
            if (attempts === 2)
              return {
                kind: 'settings.plugins.list',
                plugins: [{ ...registered, revision: 'f'.repeat(40) }],
              };
            registered = {
              ...registered,
              rollbackAvailable: undefined,
              rollbackRevision: undefined,
              revision: previousRevision,
              manifest: { ...registered.manifest, version: '1.0.0' },
            };
            throw Error('plugin_update_previous_connection_unconfirmed');
          default:
            return;
        }
      },
      [],
      true,
    );
  });
}
