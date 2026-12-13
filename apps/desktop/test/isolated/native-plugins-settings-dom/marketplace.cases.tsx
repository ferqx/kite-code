import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeInstalledPlugin } from '../../../src/plugin-bridge';
import { managedServer, mcpFacts, plugin, press, settingsFixture, settingsTab } from './fixture';

export function registerMarketplaceTests() {
  for (const inline of [true, false]) {
    test(`${inline ? 'storefront' : 'settings'} retains app rows and drops stale session status within one workspace`, async () => {
      const list = (sessionConnected: boolean) => ({
        kind: 'settings.plugins.list' as const,
        plugins: [
          {
            ...plugin,
            marketplaceEntryId: 'kite-apps:linear',
            manifest: { name: 'Linear' },
            account: 'authorized' as const,
            sessionConnected,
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
      const retired = Promise.withResolvers<ReturnType<typeof list>>();
      await settingsFixture(
        async ({ render, button, doc, send }) => {
          await render('workspace-a', 'session-a');
          if (!inline) await press(button('插件'));
          const row = () =>
            doc.querySelector(
              inline
                ? '[data-marketplace-entry="kite-apps:linear"]'
                : '.plugin-settings-installed .kite-app-status',
            );
          const initial = row();
          expect(initial?.textContent).toContain('已连接');
          await render('workspace-a', 'session-b');
          expect(row() === initial).toBeTrue();
          await render('workspace-a', 'session-c');
          expect(row()?.textContent).toContain('已授权');
          await act(async () => retired.resolve(list(true)));
          expect(row()?.textContent).toContain('已授权');
          expect(reads).toBe(3);
          expect(
            send.some(
              ({ method }) =>
                method === 'settings.plugins.account' || method.startsWith('settings.plugins.mcp.'),
            ),
          ).toBeFalse();
        },
        async (request) => {
          if (request.method !== 'settings.plugins.list') return undefined;
          if (++reads === 2) return retired.promise;
          return list(reads === 1);
        },
        [],
        inline,
      );
    });
  }

  test('a bundled app shows the installed release, update preview and actual rollback target', async () => {
    const entryId = 'kite-apps:github';
    const current: NativeInstalledPlugin = {
      ...plugin,
      marketplaceEntryId: entryId,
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
    const list = () => ({
      kind: 'settings.plugins.list' as const,
      plugins: [installed],
      bundledVersions: { [entryId]: '0.10.0' },
    });
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render('workspace-a', 'session-a');
        await press(button('插件'));
        await press(button('管理插件 GitHub'));
        const panel = () => doc.querySelector('.settings-editor-panel')!;
        const versions = '已安装 0.1.0 · 内置版本 0.10.0';
        expect(panel().textContent).toContain(versions);
        await press(button('检查更新', panel()));
        expect(panel().textContent).toContain('0.1.0 → 0.10.0');
        expect(panel().textContent).toContain('个人访问令牌');
        expect(panel().textContent).toContain('https://api.githubcopilot.com');
        expect(doc.activeElement).toBe(button('取消', panel()));
        expect(button('取消', panel()).dataset.variant).toBe('outline');
        expect(panel().textContent).not.toContain('新版名称');
        await press(button('取消', panel()));
        expect(panel().textContent).toContain(versions);
        expect(doc.activeElement).toBe(button('检查更新', panel()));
        expect(send.some((req) => req.method === 'settings.plugins.update')).toBe(false);
        await press(button('检查更新', panel()));
        await press(button('确认更新', panel()));
        expect(panel().textContent).toContain('插件版本 0.10.0');
        expect(button('恢复上一版本', panel())).toBeUndefined();
        await press(button('连接 GitHub', panel()));
        expect(panel().querySelector('[role="alert"]')).not.toBeNull();
        await press(button('恢复上一版本', panel()));
        expect(doc.activeElement).toBe(button('取消', panel()));
        expect(panel().textContent).toContain('所有工作区将从 0.10.0 回退到 0.1.0');
        expect(panel().textContent).not.toContain('插件已更新。');
        expect(send.some((req) => req.method === 'settings.plugins.rollback')).toBe(false);
        await press(button('恢复上一版本', panel()));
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
            admitted: true,
            reason: undefined,
            credentialPresent: true,
          };
        if (req.method === 'settings.plugins.mcp.submit')
          return {
            kind: 'settings.plugins.mcp.submission',
            submission: {
              commandId: 'new-connection',
              operation: 'connect',
              phase: 'failed',
              error: 'mcp_connection_failed',
            },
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
        await press(button('插件'));
        await press(button(`管理插件 ${plugin.manifest.name}`));
        const panel = doc.querySelector('.settings-editor-panel')!;
        await press(button('检查更新', panel));
        expect(panel.textContent).toContain('原安装来源已不可用，当前版本仍可管理。');
        expect(button('停用插件', panel)).toBeDefined();
        expect(button('移除插件', panel)).toBeDefined();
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
      async ({ render, doc, button }) => {
        await render('workspace-a');
        await press(button('管理 modern-web-guidance'));
        expect(doc.querySelector('.settings-editor-panel h2')?.textContent).toBe(
          'modern-web-guidance',
        );
        await press(
          doc.querySelector<HTMLButtonElement>('.native-settings-back[data-back-to="list"]')!,
        );
        await press(settingsTab(doc, '技能'));
        expect(settingsTab(doc, '技能').getAttribute('aria-selected')).toBe('true');
        await press(settingsTab(doc, '插件'));
        expect(settingsTab(doc, '插件').getAttribute('aria-selected')).toBe('true');
        expect(doc.querySelector('.settings-editor-panel h2')?.textContent).toBeUndefined();
        expect(button('管理插件 modern-web-guidance')).toBeDefined();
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
      async ({ render, send, doc, button }) => {
        await render();
        await press(button('管理 modern-web-guidance'));
        const detail = doc.querySelector('.native-settings-detail')!;
        const body = detail.querySelector<HTMLElement>('.right-sidebar-editor-body')!;
        const footer = detail.querySelector('.right-sidebar-editor-footer')!;
        body.scrollTop = 80;
        await act(async () => button('移除插件', footer).click());
        expect(button('移除中…', footer).getAttribute('aria-busy')).toBe('true');
        expect(button('移除中…', footer).disabled).toBe(true);
        expect(button('关闭设置').disabled).toBe(true);
        expect(footer.querySelector('input[type="checkbox"]')).toBeNull();
        expect(footer.querySelector('[role="alert"]')).toBeNull();
        await act(async () => {
          installed = false;
          cleanup.reject(Error('plugin_removed_data_pending'));
        });
        expect(doc.querySelector('.native-settings-detail')).toBe(detail);
        expect(body.scrollTop).toBe(80);
        expect(footer.querySelectorAll('[role="alert"]')).toHaveLength(1);
        expect(footer.querySelector('[role="alert"]')?.textContent).toContain('插件已移除');
        expect(footer.querySelector('[role="alert"]')?.textContent).toContain('运行数据');
        expect(footer.querySelector('button, input')).toBeNull();
        expect(send.filter(({ method }) => method === 'settings.plugins.remove')).toEqual([
          expect.objectContaining({ pluginId: plugin.pluginId, keepData: false }),
        ]);
        await act(async () => button('关闭设置').click());
        expect(doc.querySelector('.native-settings-detail')).toBeNull();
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
        const panel = () => doc.querySelector('.settings-editor-panel')!;
        await act(async () => button('回退版本', panel()).click());
        expect(send.some(({ method }) => method === 'settings.plugins.rollback')).toBe(false);
        await act(async () => button('恢复上一版本', panel()).click());
        expect(panel().textContent).toContain('当前有任务或 MCP 连接尚未结束。');
        expect(panel().textContent).toContain('1.0.2');
        await act(async () => button('回退版本', panel()).click());
        await act(async () => button('恢复上一版本', panel()).click());
        expect(panel().textContent).not.toContain('已恢复上一版本。');
        expect(panel().textContent).toContain('1.0.2');
        await act(async () => button('回退版本', panel()).click());
        await act(async () => button('恢复上一版本', panel()).click());
        expect(panel().textContent).toContain('版本已切换，上一版的 MCP 连接关闭结果待核对。');
        expect(panel().textContent).toContain('1.0.0');
        expect(!!button('回退版本', panel())).toBe(false);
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
