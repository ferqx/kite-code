import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeResult, NativeSettingsRequestPort } from '../../../src/native-bridge';
import type {
  NativeInstalledPlugin,
  NativePluginPythonPreparation,
} from '../../../src/plugin-bridge';
import {
  expectInstallScope,
  inspection,
  managedServer,
  mcpFacts,
  plugin,
  pluginActions,
  press,
  remotePlugin,
  repo,
  selectAction,
  settingsFixture,
  settingsTab,
} from './fixture';

export function registerRegistryTests() {
  test('workspace additions, completed runs and returning to Kite update skills before opening plugins', async () => {
    let reads = 0;
    await settingsFixture(
      async ({ prepareProjects, render, button, doc }) => {
        await prepareProjects('first');
        expect(reads).toBe(1);
        await prepareProjects('projects');
        expect(reads).toBe(2);
        await prepareProjects('projects', 1);
        expect(reads).toBe(3);
        await act(async () => {
          window.dispatchEvent(new window.Event('focus'));
        });
        expect(reads).toBe(4);
        await render();
        await press(button('技能'));
        expect(doc.body.textContent).toContain('added-guide');
        expect(reads).toBe(4);
      },
      async (input) => {
        if (input.method !== 'settings.skills.projects') return undefined;
        reads++;
        return {
          kind: input.method,
          projects:
            reads !== 4
              ? []
              : [
                  {
                    id: 'new',
                    name: 'New',
                    revision: 'b'.repeat(64),
                    entries: [{ id: 'added-guide', name: 'added-guide', enabled: true }],
                  },
                ],
        };
      },
    );
  });

  test('project discovery starts outside plugins and never gates other skills or repeats on reopen', async () => {
    let reads = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await settingsFixture(
      async ({ hide, render, button, doc }) => {
        await hide();
        expect(reads).toBe(1);
        await render();
        await press(button('技能'));
        expect(doc.querySelectorAll('.skill-section')).toHaveLength(2);
        await act(async () => release());
        expect(doc.querySelectorAll('.skill-section')).toHaveLength(4);
        await hide();
        await render();
        await press(button('技能'));
        expect(doc.querySelectorAll('.skill-section')).toHaveLength(4);
        expect(reads).toBe(1);
      },
      async (input) => {
        if (input.method === 'settings.skills.projects') {
          reads++;
          await pending;
        }
        return undefined;
      },
    );
  });

  test('project skill actions stay in details, preserve matching names and confirm folder removal', async () => {
    let background = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let enabled = true;
    let removed = false;
    const changes: string[] = [];
    await settingsFixture(
      async ({ render, button, doc, back }) => {
        await render();
        await press(button('技能'));
        const card = () => button('查看 guide 详情，来源：Alpha 项目');
        expect(doc.querySelectorAll('.skill-section')).toHaveLength(4);
        expect(card().querySelector('.kite-skill-icon')).not.toBeNull();
        expect(card().querySelector('.kite-marketplace-description')?.textContent).toBe('Guide');
        expect(doc.querySelector('.kite-marketplace-grid [role=switch]')).toBeNull();
        await press(card());
        expect(doc.querySelector('.skill-document')?.textContent).toContain('Body');
        await act(async () => {
          for (let i = 0; i < 4; i++) window.dispatchEvent(new window.Event('focus'));
        });
        expect(background).toBe(2);
        await press(button('启用 guide'));
        expect(button('启用 guide').getAttribute('aria-checked')).toBe('false');
        await act(async () => release());
        expect(background).toBe(3);
        expect(button('启用 guide').getAttribute('aria-checked')).toBe('false');
        await back();
        expect(card().textContent).toContain('已禁用');
        expect(button('查看 guide 详情，来源：Beta 项目').textContent).not.toContain('已禁用');
        await press(card());
        await press(button('启用 guide'));
        expect(button('删除')).toBeUndefined();
        await selectAction(button('更多技能操作'), '删除');
        expect(doc.querySelector('[role=alertdialog]')?.textContent).toContain('skills/guide');
        expect(changes).toEqual(['disable', 'enable']);
        await press(button('取消'));
        await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
        expect(doc.activeElement).toBe(button('更多技能操作'));
        expect(changes).toEqual(['disable', 'enable']);
        expect(button('删除')).toBeUndefined();
        await selectAction(button('更多技能操作'), '删除');
        await press(button('确认删除'));
        expect(changes).toEqual(['disable', 'enable', 'remove']);
        expect(card()).toBeUndefined();
        expect(button('查看 guide 详情，来源：Beta 项目')).toBeDefined();
        expect(doc.querySelectorAll('.skill-section')).toHaveLength(3);
      },
      async (input) => {
        if (input.method === 'settings.skills.projects') {
          if (input.refreshWorkspace) expect(input.refreshWorkspace).toBe('Alpha');
          else if (++background === 2) {
            await pending;
            return { kind: input.method, projects: [] };
          }
          return {
            kind: input.method,
            projects: ['Alpha', 'Beta']
              .filter((id) => id !== 'Alpha' || !removed)
              .map((id) => ({
                id,
                name: id,
                revision: 'a'.repeat(64),
                entries: [
                  {
                    id: 'guide',
                    name: 'guide',
                    detail: 'Guide',
                    enabled: id === 'Beta' || enabled,
                  },
                ],
              })),
          };
        }
        if (input.method === 'settings.skills.project.document')
          return {
            kind: input.method,
            body: 'Body',
            folderLabel: 'skills/guide',
            target: 'd'.repeat(64),
          };
        if (input.method === 'settings.skills.project.change') {
          expect(input.workspaceId).toBe('Alpha');
          changes.push(input.operation);
          enabled = input.operation === 'enable';
          removed = input.operation === 'remove';
          if (removed) expect(input.target).toBe('d'.repeat(64));
          return null;
        }
        return undefined;
      },
    );
  });

  test('GitHub inspection errors replace the matching field hint and restore focus', () =>
    settingsFixture(
      async ({ render, button, type, doc }) => {
        await render();
        await press(button('应用'));
        await press(button('添加插件'));
        const modal = doc.querySelector('.plugin-add-dialog')!;
        const toggle = button('指定版本', modal);
        await press(toggle);
        await type('3332');
        await press(button('检查仓库', modal));
        const address = modal.querySelector<HTMLInputElement>('input[id$="-repo"]')!;
        const version = modal.querySelector<HTMLInputElement>('input[id$="-ref"]')!;
        expect(doc.activeElement).toBe(address);
        expect(address.getAttribute('aria-invalid')).toBe('true');
        expect(modal.querySelectorAll('[role="alert"]')).toHaveLength(1);
        expect(
          doc.getElementById(address.getAttribute('aria-describedby')!)?.textContent,
        ).toContain('请输入公开 GitHub 仓库地址');
        await type(repo);
        expect(address.hasAttribute('aria-invalid')).toBe(false);
        expect(modal.querySelector('[role="alert"]')).toBeNull();
        await press(toggle);
        await press(button('检查仓库', modal));
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(doc.activeElement).toBe(version);
        expect(version.getAttribute('aria-invalid')).toBe('true');
        expect(
          doc.getElementById(version.getAttribute('aria-describedby')!)?.textContent,
        ).toContain('版本无效');
      },
      async (input) => {
        if (input.method === 'settings.plugins.inspect')
          throw Error(
            input.repository === '3332'
              ? 'plugin_github_source_invalid'
              : 'plugin_github_ref_invalid',
          );
      },
    ));

  test('The plugin page confirms a GitHub install and presents its Profile-wide components', () =>
    settingsFixture(async ({ render, back, backLink, send, button, type, doc }) => {
      await render('workspace-a');
      expect(button('MCP')).toBeDefined();
      expect(button('技能')).toBeDefined();
      await press(button('应用'));
      expect(settingsTab(doc, '应用').getAttribute('aria-selected')).toBe('true');
      expect(
        [...doc.querySelectorAll('[aria-label="插件分类"] button')].map(
          (entry) => entry.textContent,
        ),
      ).toEqual(['应用', '技能', 'MCP']);
      await press(button('添加插件'));
      const modal = doc.querySelector('.plugin-add-dialog[role="dialog"]')!;
      const editor = doc.querySelector('.plugin-page-editor')!;
      expect(editor.childElementCount).toBe(0);
      expect(backLink()).toBeUndefined();
      expect(modal.classList.contains('native-management-dialog')).toBe(true);
      expect(modal.querySelector('form')).not.toBeNull();
      expect(button('取消', modal).getAttribute('data-variant')).toBe('outline');
      expect(button('检查仓库', modal).getAttribute('data-variant')).toBe('default');
      expect(modal.querySelector('h2')?.textContent).toBe('从 GitHub 添加插件');
      const repoInput = modal.querySelector<HTMLInputElement>('input[id$="-repo"]')!;
      const repoHint = doc.getElementById(repoInput.getAttribute('aria-describedby')!)!;
      expect(repoHint.closest('[hidden], .sr-only')).toBeNull();
      expect(repoInput.required).toBe(true);
      const repoLabel = repoInput.labels![0]!;
      expect(repoLabel.closest('[hidden], .sr-only')).toBeNull();
      expect(repoLabel.textContent).toBe('仓库地址 *');
      expect(repoLabel.querySelector('[aria-hidden="true"]')?.textContent).toBe('*');
      expect(repoInput.placeholder).toBe('仓库链接或 owner/repo');
      expect(repoHint.textContent).toBe('公开仓库根目录需包含 plugin.json');
      const toggle = button('指定版本', modal);
      const version = doc.getElementById(toggle.getAttribute('aria-controls')!)!;
      expect(version.hidden).toBe(true);
      await press(toggle);
      expect(version.hidden).toBe(false);
      const versionInput = version.querySelector('input')!;
      expect(versionInput.required).toBe(false);
      expect(versionInput.labels![0]!.closest('[hidden], .sr-only')).toBeNull();
      expect(versionInput.labels![0]!.textContent).toBe('分支、标签或完整提交编号');
      expect(versionInput.placeholder).toBe('分支、标签或 40 位提交编号');
      const versionHint = doc.getElementById(versionInput.getAttribute('aria-describedby')!)!;
      expect(version.contains(versionHint)).toBe(true);
      expect(doc.activeElement).toBe(versionInput);
      await press(toggle);
      expect(version.hidden).toBe(true);
      expect(versionHint.textContent).toContain('留空使用默认分支');
      expect(button('添加插件', modal)).toBeUndefined();
      await type(repo);
      await press(button('检查仓库', modal));
      expect(send.at(-1)).toEqual({
        method: 'settings.plugins.inspect',
        generation: 1,
        expectedStoreId: 'store',
        workspaceId: 'workspace-a',
        repository: repo,
      });
      expect(button('检查仓库', modal)).toBeUndefined();
      expect(modal.querySelector('input')).toBeNull();
      expect(modal.querySelector('h2')?.textContent).toBe(inspection.manifest.name);
      expect(doc.activeElement).toBe(modal.querySelector('h2'));
      expect(doc.getElementById(modal.getAttribute('aria-describedby')!)?.textContent).toBe(
        inspection.source,
      );
      expect(modal.querySelector('.plugin-settings-detail-note')?.textContent).toBe(
        '1 个外部服务暂不可用。',
      );
      const [contents, technical] = modal.querySelectorAll<HTMLDetailsElement>(
        '.plugin-settings-facts details',
      );
      expect(contents?.open).toBe(false);
      expect(technical?.open).toBe(false);
      expect(contents?.textContent).toContain('chrome-extensions');
      expect(contents?.textContent).toContain('fixture · 暂不支持');
      expect(technical?.textContent).toContain(inspection.revision);
      expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
      await press(button('修改来源', modal));
      const editable = modal.querySelector<HTMLInputElement>('input[id$="-repo"]')!;
      expect(editable.value).toBe(repo);
      expect(doc.activeElement).toBe(editable);
      await type('other/repo');
      expect(button('添加插件', modal)).toBeUndefined();
      await type(repo);
      await press(button('检查仓库', modal));
      expectInstallScope(button('添加插件', modal), '添加到所有工作区');
      await press(button('添加插件', modal));
      expect(send.at(-1)).toEqual({
        method: 'settings.plugins.install',
        generation: 1,
        expectedStoreId: 'store',
        workspaceId: 'workspace-a',
        inspectionId: 'inspection',
      });
      expect(doc.querySelector('.plugin-add-dialog')).toBeNull();
      expect(editor.childElementCount).toBe(0);
      const skill = () => button('查看 chrome-extensions 详情，来源：modern-web-guidance');
      const mcp = () => button('管理 fixture（来自 modern-web-guidance）');
      await press(button('技能'));
      expect(skill()).toBeDefined();
      expect(
        Array.from(doc.querySelectorAll('.skill-section h3'), (node) => node.textContent),
      ).toEqual(['kite-code 项目', 'demo 项目', '内置', '个人']);
      const grid = doc.querySelector('.kite-marketplace-grid');
      expect(grid?.textContent).toContain('project-guide');
      expect(grid?.textContent?.match(/project-guide/g)).toHaveLength(2);
      const skillCard = skill();
      await press(skillCard);
      expect(doc.querySelector('[role="dialog"]')).toBeNull();
      expect(doc.activeElement).toBe(editor.querySelector('h2'));
      expect(editor.textContent).toContain('modern-web-guidance');
      expect(backLink()?.label).toBe('返回技能');
      await back();
      expect(doc.activeElement).toBe(skillCard);
      expect(send.some(({ method }) => method === 'settings.plugins.mcp.read')).toBe(false);
      await press(settingsTab(doc, 'MCP'));
      expect(mcp()?.textContent).toContain('来源：modern-web-guidance');
      await press(settingsTab(doc, '应用'));
      const row = button('查看 modern-web-guidance 详情');
      expect(row.querySelector('strong')?.textContent).toBe('modern-web-guidance');
      await press(row);
      expect(editor.querySelector('h2')?.textContent).toBe('modern-web-guidance');
      expect(doc.activeElement).toBe(editor.querySelector('h2'));
      expect(editor.querySelector('[role="switch"]')).toBeNull();
      await pluginActions(doc, '移除插件');
      expect(send.at(-1)).toMatchObject({
        method: 'settings.plugins.remove',
        pluginId: 'package',
        keepData: false,
      });
      expect(editor.childElementCount).toBe(0);
      expect(doc.querySelector('[aria-label="已安装应用"]')).toBeNull();
      expect(doc.querySelector('.plugin-market-picks')).toBeNull();
      await press(settingsTab(doc, 'MCP'));
      expect(mcp()).toBeUndefined();
      await press(button('技能'));
      expect(skill()).toBeUndefined();
      await selectAction(button('添加技能'), '从本地导入');
      expect(send.find(({ method }) => method === 'settings.plugins.skill.register')).toMatchObject(
        {
          generation: 1,
          expectedStoreId: 'store',
          workspaceId: 'workspace-a',
        },
      );
      expect(button('技能').getAttribute('aria-selected')).toBe('true');
    }));

  test('closing the GitHub dialog keeps the draft until discard is confirmed', () =>
    settingsFixture(async ({ render, send, button, type, doc }) => {
      await render('workspace-a');
      await press(button('应用'));
      await press(button('添加插件'));
      const modal = doc.querySelector('.plugin-add-dialog')!;
      const input = modal.querySelector<HTMLInputElement>('input[id$="-repo"]')!;
      await type(repo);
      await press(button('取消', modal));
      expect(doc.querySelector('.native-settings-discard')).not.toBeNull();
      await press(button('继续编辑'));
      expect(doc.querySelector('.plugin-add-dialog')).toBe(modal);
      expect(input.value).toBe(repo);
      await press(button('取消', modal));
      await press(button('放弃更改'));
      expect(doc.querySelector('.plugin-add-dialog')).toBeNull();
      expect(doc.activeElement).toBe(button('添加插件'));
      expect(send.some((request) => request.method === 'settings.plugins.install')).toBe(false);
    }));

  test('GitHub installation shows only matching file progress inside the busy button', async () => {
    const delayed =
      Promise.withResolvers<Awaited<ReturnType<NativeSettingsRequestPort['request']>>>();
    await settingsFixture(
      async ({ render, send, button, type, doc, emit }) => {
        await render('workspace-a');
        await press(button('应用'));
        await press(button('添加插件'));
        await type(repo);
        await press(button('检查仓库'));
        const modal = doc.querySelector('.plugin-add-dialog')!;
        const install = button('添加插件', modal);
        await press(install);
        const request = send.at(-1);
        if (request?.method !== 'settings.plugins.install' || !request.progressId)
          throw Error('missing installation progress ID');
        const report = (completed: number, progressId = request.progressId!) =>
          emit({
            kind: 'settings.plugins.progress',
            generation: 1,
            expectedStoreId: 'store',
            workspaceId: 'workspace-a',
            progressId,
            progress: { phase: 'register', completed, total: 8 },
          });
        await report(2, 'other');
        expect(install.querySelector('[data-button-spinner][data-active]')).not.toBeNull();
        await report(2);
        expect(install.querySelector('[role="status"]')?.textContent).toBe('25%');
        expect(install.querySelector('[data-button-spinner][data-active]')).toBeNull();
        expect(modal.querySelector('.plugin-settings-operation-feedback')).toBeNull();
        await report(8);
        expect(install.querySelector('[role="status"]')?.textContent).toBe('100%');
        expect(install.getAttribute('aria-busy')).toBe('true');
        await press(install);
        expect(send.filter((r) => r.method === 'settings.plugins.install')).toHaveLength(1);
        await act(async () =>
          delayed.resolve({ kind: 'settings.plugins.list', plugins: [plugin] }),
        );
      },
      async (input) => (input.method === 'settings.plugins.install' ? delayed.promise : undefined),
      [],
      true,
      undefined,
      true,
    );
  });

  test('a retired workspace never presents or installs its delayed GitHub inspection', async () => {
    const delayed =
      Promise.withResolvers<Awaited<ReturnType<NativeSettingsRequestPort['request']>>>();
    await settingsFixture(
      async ({ render, send, button, type, doc }) => {
        await render('workspace-a');
        await press(button('应用'));
        await press(button('添加插件'));
        await type(repo);
        await press(button('检查仓库'));
        expect(button('检查仓库').getAttribute('aria-disabled')).toBe('true');
        expect(
          button('检查仓库').querySelector('[data-button-spinner][data-active]'),
        ).not.toBeNull();
        expect(doc.querySelector('.plugin-add-dialog progress')).toBeNull();
        expect(button('指定版本').disabled).toBe(true);
        expect(button('取消').disabled).toBe(false);
        await render('workspace-b');
        await act(async () => {
          delayed.resolve({ kind: 'settings.plugins.inspection', inspection });
        });
        expect(doc.querySelector('.plugin-page-editor')?.childElementCount).toBe(0);
        expect(doc.querySelector('.plugin-add-dialog')).toBeNull();
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
        expect(send.filter((r) => r.method === 'settings.plugins.list').at(-1)).toMatchObject({
          method: 'settings.plugins.list',
          workspaceId: 'workspace-b',
        });
        await render('workspace-a');
        expect(doc.querySelector('.plugin-page-editor')?.childElementCount).toBe(0);
        expect(send.filter(({ method }) => method === 'settings.plugins.inspect')).toHaveLength(1);
      },
      (input) =>
        input.method === 'settings.plugins.inspect' ? delayed.promise : Promise.resolve(undefined),
    );
  });

  test('closing the dialog aborts the pending GitHub preview, and an installation without a Workspace still applies globally', async () => {
    const delayed =
      Promise.withResolvers<Awaited<ReturnType<NativeSettingsRequestPort['request']>>>();
    let inspecting = 0;
    await settingsFixture(
      async ({ render, send, button, type, doc }) => {
        await render();
        await press(button('应用'));
        await press(button('添加插件'));
        await type(repo);
        await press(button('检查仓库'));
        await press(button('取消', doc.querySelector('.plugin-add-dialog')!));
        expect(send.at(-1)).toMatchObject({
          method: 'settings.plugins.close',
          generation: 1,
          expectedStoreId: 'store',
        });
        await act(async () => {
          delayed.resolve({ kind: 'settings.plugins.inspection', inspection });
        });
        expect(doc.querySelector('.plugin-add-dialog')).toBeNull();
        await press(button('添加插件'));
        await type(repo);
        await press(button('检查仓库'));
        expectInstallScope(
          button('添加插件', doc.querySelector('.plugin-add-dialog')!),
          '添加到所有工作区',
        );
        await press(button('添加插件', doc.querySelector('.plugin-add-dialog')!));
        expect(send.at(-1)).toMatchObject({
          method: 'settings.plugins.install',
          workspaceId: undefined,
        });
        await press(button('管理 modern-web-guidance'));
        expect(doc.querySelector('.plugin-page-editor [role="switch"]')).toBeNull();
        await render('workspace-b');
        expect(button('管理 modern-web-guidance')).toBeDefined();
      },
      (input) =>
        input.method === 'settings.plugins.inspect' && ++inspecting === 1
          ? delayed.promise
          : Promise.resolve(undefined),
    );
  });

  test('Add Skill offers a recommendation draft without importing a directory', async () => {
    const drafts: string[] = [];
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render('workspace-a');
        await press(settingsTab(doc, '技能'));
        expect(await selectAction(button('添加技能'), '按需求推荐技能')).toEqual([
          '从本地导入',
          '按需求推荐技能',
        ]);
        expect(drafts).toEqual(['请根据我的需求推荐几个技能，并说明用途和来源。我的需求是：']);
        const host = doc.defaultView!;
        await act(async () => {
          Object.defineProperty(host.navigator, 'language', { configurable: true, value: 'en-US' });
          host.dispatchEvent(new host.Event('languagechange'));
        });
        await selectAction(button('Add skill'), 'Recommend skills');
        expect(drafts[1]).toStartWith('Recommend a few skills');
        expect(send.some(({ method }) => method === 'settings.plugins.skill.register')).toBe(false);
      },
      undefined,
      [],
      true,
      (draft) => drafts.push(draft),
    );
  });

  test('the MCP tab owns creation and preserves its Profile-scoped draft', () =>
    settingsFixture(
      async ({ render, button, doc, send }) => {
        await render('workspace-a');
        await press(button('应用'));
        expect(button('添加插件')).toBeDefined();
        await press(settingsTab(doc, '技能'));
        expect(button('添加插件')).toBeUndefined();
        expect(button('添加技能').getAttribute('aria-haspopup')).toBe('menu');
        await press(settingsTab(doc, '应用'));
        const addButton = button('添加插件');
        expect(addButton.getAttribute('aria-haspopup')).toBeNull();
        await press(settingsTab(doc, 'MCP'));
        expect(button('添加 MCP')).toBe(addButton);
        await press(button('添加 MCP'));
        expect(send.filter(({ method }) => method === 'settings.plugins.skill.register')).toEqual(
          [],
        );
        const name = doc.querySelector<HTMLInputElement>('input[aria-label="名称"]')!;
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
        expect(doc.querySelector('input[aria-label="名称"]')).toBe(name);
        expect(name.value).toBe('test-mcp');
        expect(send.filter(({ method }) => method === 'settings.userMcp.read')).toHaveLength(reads);
        expect(settingsTab(doc, 'MCP').getAttribute('aria-selected')).toBe('true');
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

  test('a confirmed connection failure offers exact recovery without retrying the connection or changing data silently', async () => {
    const targetRevision = 'd'.repeat(40);
    const current = {
      ...remotePlugin,
      marketplaceEntryId: 'market-docs',
      rollbackAvailable: true,
      rollbackRevision: targetRevision,
    } as const;
    let registered: NativeInstalledPlugin = current;
    const historicalFailure = {
      commandId: 'previous-connection',
      phase: 'failed',
      operation: 'connect',
      error: 'mcp_connection_failed',
    } as const;
    await settingsFixture(
      async ({ render, send, button, doc }) => {
        await render('workspace-a', 'session-a');
        await press(button('应用'));
        await press(button('管理 modern-web-guidance'));
        expect(button('恢复上一版本')).toBeUndefined();
        expect(await pluginActions(doc)).toContain('回退版本');
        await press(button('连接 MCP'));
        expect(doc.body.textContent).toContain('该服务地址不符合网络访问要求');
        expect(send.filter(({ method }) => method === 'settings.plugins.rollback')).toHaveLength(0);
        await press(button('恢复上一版本'));
        expect(doc.activeElement).toBe(button('取消'));
        expect(doc.body.textContent).toContain('插件数据与凭据会保留');
        expect(send.filter(({ method }) => method === 'settings.plugins.rollback')).toHaveLength(0);
        await press(button('恢复上一版本'));
        expect(doc.body.textContent).toContain('已恢复上一版本。');
        expect(button('连接 MCP')).toBeDefined();
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(
          1,
        );
        expect(send.filter(({ method }) => method === 'settings.plugins.rollback')).toEqual([
          expect.objectContaining({
            pluginId: current.pluginId,
            revision: current.revision,
            targetRevision,
          }),
        ]);
      },
      async (request) => {
        if (request.method === 'settings.plugins.mcp.read')
          return registered.revision === targetRevision
            ? mcpFacts
            : {
                ...mcpFacts,
                admitted: true,
                canConnect: true,
                reason: undefined,
                submissions: [historicalFailure],
              };
        if (request.method === 'settings.plugins.mcp.submit')
          return {
            kind: 'settings.plugins.mcp.submission',
            submission: {
              ...historicalFailure,
              commandId: 'current-confirmed-connection',
              error: 'mcp_http_destination_denied',
            },
          };
        if (request.method === 'settings.plugins.rollback') {
          registered = {
            ...current,
            revision: targetRevision,
            rollbackAvailable: undefined,
            rollbackRevision: undefined,
          };
          return { kind: 'settings.plugins.list', plugins: [registered] };
        }
        if (request.method === 'settings.plugins.list')
          return { kind: 'settings.plugins.list', plugins: [registered] };
        return undefined;
      },
      [current],
    );
  });

  test('adding a remote marketplace stays in setup and never submits an implicit approval or connection', () =>
    settingsFixture(
      async ({ render, send, button, type, doc }) => {
        await render('workspace-a', 'session-a');
        await press(button('应用'));
        await press(button('添加插件'));
        const modal = doc.querySelector('.plugin-add-dialog')!;
        await type(repo);
        await press(button('检查仓库', modal));
        expect(modal.textContent).toContain('添加后可在插件详情连接 MCP');
        await press(button('添加插件', modal));
        expect(doc.querySelector('.plugin-add-dialog')).toBeNull();
        const editor = doc.querySelector('.plugin-page-editor')!;
        expect(editor.querySelector('h2')?.textContent).toBe('modern-web-guidance');
        expect(button('连接 MCP', editor)).toBeDefined();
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
      async ({ render, send, button, doc }) => {
        await render('workspace-a');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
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
        await press(settingsTab(doc, 'MCP'));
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
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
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
        expect(button('确认来源')).toBeUndefined();
        expect(doc.body.textContent).not.toContain('请在当前会话确认服务来源');
        await press(button('连接 MCP'));
        expect(send.at(-1)).toEqual({
          ...scope,
          method: 'settings.plugins.mcp.submit',
          observationId: 4,
          operation: 'approve',
        });
        expect(closes()).toBe(1);
        expect(button('连接 MCP')).toBeUndefined();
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

  test('managed Registry credential input is masked, requires an explicit save, and can be cleared', () => {
    const saved = Promise.withResolvers<NativeResult>();
    const protectedPlugin = {
      ...remotePlugin,
      mcp: [{ ...remotePlugin.mcp[0]!, registryCredential: 'authorization' as const }],
    };
    let present = false;
    return settingsFixture(
      async ({ render, send, button, doc }) => {
        await render('workspace-a', 'session-a');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
        await press(button('管理 Docs（来自 modern-web-guidance）'));
        const input = doc.querySelector<HTMLInputElement>(
          '.plugin-settings-mcp-controls input[type="password"]',
        )!;
        expect(input).toBeDefined();
        expect(input.value).toBe('');
        expect(button('连接 MCP')).toBeUndefined();
        expect(send.some(({ method }) => method === 'settings.plugins.mcp.credential')).toBe(false);
        const submit = async () =>
          act(() =>
            input.form!.dispatchEvent(
              new doc.defaultView!.Event('submit', { bubbles: true, cancelable: true }),
            ),
          );
        input.value = 'fixture-credential';
        await submit();
        expect(input.value).toBe('');
        expect(button('保存凭据').disabled).toBe(true);
        expect(doc.body.textContent).not.toContain('fixture-credential');
        const dispatched = send.filter(
          ({ method }) => method === 'settings.plugins.mcp.credential',
        );
        expect(dispatched).toEqual([
          expect.objectContaining({
            workspaceId: 'workspace-a',
            sessionId: 'session-a',
            pluginId: 'package',
            serverId: managedServer,
            operation: 'save',
            secret: 'fixture-credential',
          }),
        ]);
        await act(() => {
          present = true;
          saved.resolve({ kind: 'settings.plugins.mcp.credential', credentialPresent: true });
        });
        expect(doc.body.textContent).toContain('已保存凭据');
        expect(button('连接 MCP')).toBeDefined();
        await press(button('清除凭据'));
        expect(
          send.filter(({ method }) => method === 'settings.plugins.mcp.credential'),
        ).toHaveLength(1);
        await press(button('确认清除'));
        expect(doc.body.textContent).toContain('连接前需要保存凭据');
        expect(button('连接 MCP')).toBeUndefined();
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(
          0,
        );
      },
      async (request) => {
        if (request.method === 'settings.plugins.mcp.read')
          return {
            ...mcpFacts,
            admitted: true,
            canConnect: present,
            reason: undefined,
            credentialPresent: present,
            registryCredential: { header: 'authorization', canWrite: true },
          };
        if (request.method !== 'settings.plugins.mcp.credential') return;
        if (request.operation === 'save') return saved.promise;
        present = false;
        return { kind: 'settings.plugins.mcp.credential', credentialPresent: false };
      },
      [protectedPlugin],
    );
  });

  test('managed Registry credentials are saved and cleared as one exact group', async () => {
    const headers = ['authorization', 'x-api-key'] as const;
    const origin = 'https://groups.fixture.invalid';
    const protectedPlugin = {
      ...remotePlugin,
      mcp: [{ ...remotePlugin.mcp[0]!, endpoint: origin, registryCredential: headers }],
    };
    const readback = Promise.withResolvers<NativeResult>();
    let present = false;
    let awaitingReadback = false;
    const facts = () => ({
      ...mcpFacts,
      admitted: true,
      canConnect: present,
      reason: undefined,
      credentialPresent: present,
      registryCredential: { header: headers, canWrite: true },
    });
    await settingsFixture(
      async ({ render, send, button, doc }) => {
        await render('workspace-a', 'session-a');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
        await press(button('管理 Docs（来自 modern-web-guidance）'));
        const fields = () => [
          ...doc.querySelectorAll<HTMLInputElement>('fieldset input[type="password"]'),
        ];
        const [bearer, apiKey] = fields();
        expect(
          fields().map((input) => [input.name, input.labels?.[0]?.textContent, input.required]),
        ).toEqual([
          ['authorization', 'authorization', true],
          ['x-api-key', 'x-api-key', true],
        ]);
        expect(bearer?.form?.textContent).toContain(origin);
        expect(bearer?.form?.textContent).toContain('Kite 会添加 Bearer 前缀');
        const submit = () =>
          act(() => {
            bearer!.form!.dispatchEvent(
              new doc.defaultView!.Event('submit', { bubbles: true, cancelable: true }),
            );
          });
        const mutations = () =>
          send.filter(({ method }) => method === 'settings.plugins.mcp.credential');
        bearer!.value = 'fixture-bearer';
        await submit();
        expect(mutations()).toHaveLength(0);
        expect(apiKey?.getAttribute('aria-invalid')).toBe('true');
        expect(bearer?.getAttribute('aria-invalid')).toBeNull();
        apiKey!.value = 'fixture-api-key';
        await submit();
        expect(fields().map(({ value, disabled }) => [value, disabled])).toEqual([
          ['', true],
          ['', true],
        ]);
        expect(button('保存凭据').disabled).toBe(true);
        expect(button('连接 MCP')).toBeUndefined();
        expect(doc.body.textContent).not.toContain('fixture-bearer');
        expect(doc.body.textContent).not.toContain('fixture-api-key');
        expect(mutations()).toEqual([
          {
            method: 'settings.plugins.mcp.credential',
            operation: 'save',
            expectedStoreId: 'store',
            generation: 1,
            observationId: mcpFacts.observationId,
            workspaceId: 'workspace-a',
            sessionId: 'session-a',
            pluginId: 'package',
            serverId: managedServer,
            secrets: { authorization: 'fixture-bearer', 'x-api-key': 'fixture-api-key' },
          },
        ]);
        await submit();
        expect(mutations()).toHaveLength(1);
        await act(() => {
          awaitingReadback = false;
          readback.resolve(facts());
        });
        expect(doc.body.textContent).toContain('已保存凭据。');
        expect(fields().map(({ value }) => value)).toEqual(['', '']);
        expect(button('连接 MCP')).toBeDefined();
        await press(button('清除凭据'));
        expect(doc.body.textContent).toContain('清除全部凭据后');
        await press(button('取消', bearer!.form!));
        expect(mutations()).toHaveLength(1);
        await press(button('清除凭据'));
        await press(button('确认清除'));
        expect(mutations()).toHaveLength(2);
        expect(mutations().at(-1)).toEqual(expect.objectContaining({ operation: 'clear' }));
        expect(mutations().at(-1)).not.toHaveProperty('secrets');
        expect(button('连接 MCP')).toBeUndefined();
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(
          0,
        );
      },
      async (request) => {
        if (request.method === 'settings.plugins.mcp.read')
          return awaitingReadback ? readback.promise : facts();
        if (request.method !== 'settings.plugins.mcp.credential') return;
        if (request.operation === 'save') {
          present = true;
          awaitingReadback = true;
          throw Error('mcp_registry_credential_outcome_unknown');
        }
        present = false;
        return { kind: 'settings.plugins.mcp.credential', credentialPresent: false };
      },
      [protectedPlugin],
    );
  });

  test('Registry package arguments are verified before source approval and never submit on field changes', async () => {
    const local = {
      ...remotePlugin,
      mcp: [{ ...remotePlugin.mcp[0]!, transport: 'stdio' as const }],
    };
    const fields = [
      { id: 'argument-0', name: '--workspace', format: 'string' },
      { id: 'argument-1', name: '--limit', format: 'number' },
      { id: 'argument-2', name: '--enabled', format: 'boolean' },
      { id: 'argument-3', valueHint: '配置档', format: 'string', choices: ['quiet', 'standard'] },
    ] as const;
    const expected = {
      'argument-0': 'workspace-one',
      'argument-1': '2.5',
      'argument-2': 'false',
      'argument-3': 'quiet',
    };
    let values: Record<string, string> = {};
    let configured = false;
    const result = Promise.withResolvers<NativeResult>();
    await settingsFixture(
      async ({ render, send, button, doc }) => {
        await render('workspace-a', 'registry-session');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
        await press(button('管理 Docs（来自 modern-web-guidance）'));
        const fields = () =>
          doc.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name^="argument-"]');
        const form = () => fields()[0]!.form!;
        const setValue = (index: number, value: string) =>
          act(() => {
            const input = fields()[index]!;
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(
              input,
              value,
            );
            input.dispatchEvent(
              new doc.defaultView!.Event(input.tagName === 'SELECT' ? 'change' : 'input', {
                bubbles: true,
              }),
            );
          });
        const mutations = () =>
          send.filter(({ method }) => method === 'settings.plugins.mcp.packageConfiguration');
        expect([...fields()].map(({ value }) => value)).toEqual(['', '', '', '']);
        expect(fields()[0]?.labels?.[0]?.textContent).toBe('--workspace');
        expect(fields()[3]?.labels?.[0]?.textContent).toBe('配置档（位置参数）');
        expect(button('连接 MCP')).toBeUndefined();
        expect(form().textContent).toContain('连接前需要配置启动参数。');
        await press(button('保存启动参数', form()));
        expect(doc.activeElement).toBe(fields()[0] ?? null);
        expect(fields()[0]?.getAttribute('aria-invalid')).toBe('true');
        expect(mutations()).toHaveLength(0);
        await setValue(0, expected['argument-0']);
        await setValue(1, 'no-number');
        await setValue(2, 'false');
        await setValue(3, 'quiet');
        await press(button('保存启动参数', form()));
        expect(doc.activeElement).toBe(fields()[1] ?? null);
        expect(form().textContent).toContain('请输入整数或小数。');
        expect(mutations()).toHaveLength(0);
        await setValue(1, '2.5');
        expect(fields()[1]?.getAttribute('aria-invalid')).toBeNull();
        expect(mutations()).toHaveLength(0);
        await press(button('保存启动参数', form()));
        expect(form().querySelector('fieldset')?.disabled).toBe(true);
        expect(button('保存启动参数', form()).disabled).toBe(true);
        expect(mutations()).toEqual([
          expect.objectContaining({
            operation: 'save',
            values: expected,
            workspaceId: 'workspace-a',
            sessionId: 'registry-session',
            serverId: managedServer,
          }),
        ]);
        await act(() => result.reject(Error('mcp_registry_package_config_outcome_unknown')));
        expect(form().textContent).toContain('暂时无法确认启动参数操作');
        expect(form().textContent).toContain('已保存启动参数。');
        expect([...fields()].map(({ value }) => value)).toEqual(Object.values(expected));
        expect(button('连接 MCP')).toBeDefined();
        expect(mutations()).toHaveLength(1);
        await press(button('清除启动参数', form()));
        await press(button('取消', form()));
        expect([...fields()].map(({ value }) => value)).toEqual(Object.values(expected));
        expect(mutations()).toHaveLength(1);
        await press(button('清除启动参数', form()));
        await press(button('确认清除参数', form()));
        expect([...fields()].map(({ value }) => value)).toEqual(['', '', '', '']);
        expect(mutations()).toHaveLength(2);
        expect(mutations()[1]).toMatchObject({ operation: 'clear' });
        expect(mutations()[1]).not.toHaveProperty('values');
        expect(button('连接 MCP')).toBeUndefined();
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(
          0,
        );
      },
      async (request) => {
        if (request.method === 'settings.plugins.mcp.read')
          return {
            ...mcpFacts,
            canConnect: false,
            packageConfiguration: { fields, configured, values, canWrite: true },
            reason: configured
              ? 'mcp_project_approval_pending'
              : 'mcp_registry_package_config_required',
          };
        if (request.method !== 'settings.plugins.mcp.packageConfiguration') return;
        if (request.operation === 'save') {
          values = request.values;
          configured = true;
          return result.promise;
        }
        values = {};
        configured = false;
        return { kind: 'settings.plugins.mcp.packageConfiguration', configured };
      },
      [local],
    );
  });

  test('Registry package environment saves only an exact full group and never refills its field values', async () => {
    const plugin = {
      ...remotePlugin,
      mcp: [{ ...remotePlugin.mcp[0]!, transport: 'stdio' as const }],
    };
    const fields = [
      { name: 'FIXTURE_REGION', secret: false },
      { name: 'FIXTURE_API_KEY', secret: true },
    ];
    const firstValues = {
      FIXTURE_REGION: 'fixture-region',
      FIXTURE_API_KEY: 'fixture-environment-secret',
    };
    const first = Promise.withResolvers<NativeResult>();
    const second = Promise.withResolvers<NativeResult>();
    let configured = false;
    let statusUnavailable = false;
    let saves = 0;
    await settingsFixture(
      async ({ render, send, button, doc }) => {
        await render('workspace-a', 'session-a');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
        await press(button('管理 Docs（来自 modern-web-guidance）'));
        const field = (name: string) =>
          doc.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
        const form = () => field('FIXTURE_REGION').form!;
        const mutations = () =>
          send.filter(({ method }) => method === 'settings.plugins.mcp.packageConfiguration');
        expect(button('保存启动参数')).toBeUndefined();
        expect(field('FIXTURE_REGION').type).toBe('text');
        expect(field('FIXTURE_API_KEY').type).toBe('password');
        expect(field('FIXTURE_API_KEY').labels?.[0]?.textContent).toBe('FIXTURE_API_KEY');
        expect(form().textContent).toContain('连接前需要配置环境变量。');
        expect(button('连接 MCP')).toBeUndefined();
        field('FIXTURE_REGION').value = firstValues.FIXTURE_REGION;
        await press(button('保存环境变量', form()));
        expect(mutations()).toHaveLength(0);
        expect(doc.activeElement).toBe(field('FIXTURE_API_KEY'));
        expect(field('FIXTURE_API_KEY').getAttribute('aria-invalid')).toBe('true');
        field('FIXTURE_API_KEY').value = firstValues.FIXTURE_API_KEY;
        await press(button('保存环境变量', form()));
        expect(field('FIXTURE_REGION').value).toBe('');
        expect(field('FIXTURE_API_KEY').value).toBe('');
        expect(form().textContent).not.toContain(firstValues.FIXTURE_API_KEY);
        expect(button('保存环境变量', form()).disabled).toBe(true);
        expect(mutations()).toEqual([
          expect.objectContaining({
            operation: 'saveEnvironment',
            values: firstValues,
            sessionId: 'session-a',
            serverId: managedServer,
          }),
        ]);
        await act(() => {
          configured = true;
          first.resolve({ kind: 'settings.plugins.mcp.packageConfiguration', configured });
        });
        expect(form().textContent).toContain('已有环境变量配置。');
        expect(button('连接 MCP')).toBeDefined();
        field('FIXTURE_REGION').value = 'replacement-region';
        field('FIXTURE_API_KEY').value = 'replacement-environment-secret';
        await press(button('保存环境变量', form()));
        const beforeReadback = send.filter(
          ({ method }) => method === 'settings.plugins.mcp.read',
        ).length;
        await act(() => {
          statusUnavailable = true;
          second.reject(Error('mcp_registry_package_config_outcome_unknown'));
        });
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.read')).toHaveLength(
          beforeReadback + 1,
        );
        expect(doc.body.textContent).toContain('暂时无法确认环境变量操作');
        expect(button('保存环境变量')).toBeUndefined();
        expect(button('连接 MCP')).toBeUndefined();
        statusUnavailable = false;
        await press(button('刷新 MCP 状态'));
        expect(form().textContent).toContain('暂时无法确认环境变量操作');
        expect(form().textContent).toContain('已有环境变量配置。');
        expect(field('FIXTURE_REGION').value).toBe('');
        expect(field('FIXTURE_API_KEY').value).toBe('');
        expect(mutations()).toHaveLength(2);
        field('FIXTURE_API_KEY').value = 'retired-session-draft';
        await render('workspace-a', 'session-b');
        expect(field('FIXTURE_API_KEY').value).toBe('');
        expect(form().textContent).not.toContain('retired-session-draft');
        expect(form().textContent).not.toContain('暂时无法确认环境变量操作');
        await press(button('清除环境变量', form()));
        await press(button('取消', form()));
        expect(mutations()).toHaveLength(2);
        await press(button('清除环境变量', form()));
        await press(button('确认清除环境变量', form()));
        expect(mutations()).toHaveLength(3);
        expect(mutations()[2]).toMatchObject({
          operation: 'clearEnvironment',
          sessionId: 'session-b',
        });
        expect(mutations()[2]).not.toHaveProperty('values');
        expect(form().textContent).toContain('连接前需要配置环境变量。');
        expect(button('连接 MCP')).toBeUndefined();
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(
          0,
        );
      },
      async (request) => {
        if (request.method === 'settings.plugins.mcp.read') {
          if (statusUnavailable) throw Error('fixture_readback_unavailable');
          return {
            ...mcpFacts,
            canConnect: false,
            reason: configured
              ? 'mcp_project_approval_pending'
              : 'mcp_registry_package_config_required',
            packageConfiguration: {
              fields: [],
              configured: false,
              canWrite: false,
              values: {},
              environment: { fields, configured, canWrite: true },
            },
          };
        }
        if (request.method !== 'settings.plugins.mcp.packageConfiguration') return;
        if (request.operation === 'saveEnvironment')
          return ++saves === 1 ? first.promise : second.promise;
        configured = false;
        return { kind: 'settings.plugins.mcp.packageConfiguration', configured };
      },
      [plugin],
    );
  });

  test('Registry Python preparation needs explicit confirmation, can cancel, and leaves connection separate', async () => {
    const release = { version: '3.14.7', origin: 'https://www.python.org', sha256: 'a'.repeat(64) };
    const local = {
      ...remotePlugin,
      mcp: [{ ...remotePlugin.mcp[0]!, transport: 'stdio' as const }],
    };
    let python: NativePluginPythonPreparation = { status: 'missing', release };
    let next: 'preparing' | 'failed' | 'ready' = 'preparing';
    await settingsFixture(
      async ({ render, send, button, doc }) => {
        const operations = () =>
          send.filter(({ method }) => method === 'settings.plugins.mcp.python');
        const confirmations = () => doc.querySelector('form[aria-label="确认准备 Python"]')!;
        await render('workspace-a', 'registry-session');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
        await press(button('管理 Docs（来自 modern-web-guidance）'));
        expect(button('连接 MCP')).toBeUndefined();
        expect(operations()).toHaveLength(0);
        await press(button('准备 Python'));
        expect(confirmations().textContent).toContain(release.origin);
        expect(confirmations().textContent).toContain(release.version);
        expect(operations()).toHaveLength(0);
        await press(button('取消', confirmations()));
        expect(confirmations()).toBeNull();
        expect(operations()).toHaveLength(0);
        await press(button('准备 Python'));
        await press(button('确认并准备 Python', confirmations()));
        expect(operations()).toEqual([
          {
            generation: 1,
            expectedStoreId: 'store',
            workspaceId: 'workspace-a',
            pluginId: plugin.pluginId,
            serverId: managedServer,
            sessionId: 'registry-session',
            method: 'settings.plugins.mcp.python',
            observationId: 4,
            operation: 'prepare',
          },
        ]);
        expect(doc.body.textContent).toContain('正在准备 Python');
        expect(button('连接 MCP')).toBeUndefined();
        await press(button('取消准备 Python'));
        expect(operations().at(-1)).toEqual(
          expect.objectContaining({
            operation: 'cancel',
            attemptId: 'prep-1',
            sessionId: 'registry-session',
          }),
        );
        expect(doc.body.textContent).toContain('已取消 Python 准备。');
        next = 'failed';
        await press(button('准备 Python'));
        await press(button('确认并准备 Python', confirmations()));
        expect(doc.body.textContent).toContain('无法下载 Python，请检查网络后重试。');
        next = 'ready';
        await press(button('准备 Python'));
        await press(button('确认并准备 Python', confirmations()));
        expect(doc.body.textContent).toContain('已准备 Python 3.14.7。');
        expect(button('连接 MCP')).toBeDefined();
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(
          0,
        );
      },
      async (input) => {
        if (input.method === 'settings.plugins.mcp.read') return { ...mcpFacts, python };
        if (input.method !== 'settings.plugins.mcp.python') return undefined;
        python =
          input.operation === 'cancel'
            ? { status: 'cancelled', attemptId: input.attemptId, release }
            : next === 'preparing'
              ? { status: 'preparing', attemptId: 'prep-1', release }
              : next === 'failed'
                ? { status: 'failed', release, error: 'mcp_registry_python_download_failed' }
                : { status: 'ready', release };
        return { kind: 'settings.plugins.mcp.python', serverId: input.serverId, python };
      },
      [local],
    );
  });

  test('Python preparation retains an original attempt when the cancellation result and its readback are lost', async () => {
    const release = { version: '3.14.7', origin: 'https://www.python.org', sha256: 'b'.repeat(64) };
    const local = {
      ...remotePlugin,
      mcp: [{ ...remotePlugin.mcp[0]!, transport: 'stdio' as const }],
    };
    let readback: 'preparing' | 'offline' | 'cancelled' = 'preparing';
    await settingsFixture(
      async ({ render, send, button, doc }) => {
        await render('workspace-a', 'registry-session');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
        await press(button('管理 Docs（来自 modern-web-guidance）'));
        await press(button('取消准备 Python'));
        expect(doc.body.textContent).toContain('尚未确认 Python 准备结果');
        expect(button('取消准备 Python').disabled).toBe(true);
        expect(button('准备 Python')).toBeUndefined();
        readback = 'cancelled';
        await press(button('核对 Python 准备结果'));
        expect(doc.body.textContent).toContain('已取消 Python 准备。');
        expect(doc.body.textContent).not.toContain('尚未确认 Python 准备结果');
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.python')).toEqual([
          expect.objectContaining({ operation: 'cancel', attemptId: 'prep-original' }),
        ]);
      },
      async (input) => {
        if (input.method === 'settings.plugins.mcp.python') {
          readback = 'offline';
          throw new Error('connection_lost');
        }
        if (input.method !== 'settings.plugins.mcp.read') return undefined;
        if (readback === 'offline') throw new Error('connection_lost');
        return {
          ...mcpFacts,
          python: { status: readback, attemptId: 'prep-original', release },
        };
      },
      [local],
    );
  });

  test('managed STDIO presents its launcher and waits for an explicit connection after source approval', () => {
    const launch = `["npx","--prefix","\${PLUGIN_DATA}","fixture"]`;
    const connect = Promise.withResolvers<NativeResult>();
    const local = {
      ...remotePlugin,
      mcp: [{ ...remotePlugin.mcp[0]!, transport: 'stdio' as const }],
    };
    let approved = false;
    return settingsFixture(
      async ({ render, send, button, doc, closes }) => {
        await render('workspace-a');
        await press(button('应用'));
        await press(settingsTab(doc, 'MCP'));
        await press(button('管理 Docs（来自 modern-web-guidance）'));
        expect(doc.body.textContent).toContain('打开一条会话后，即可连接本地 STDIO 服务。');
        await render('workspace-a', 'pending-approval');
        expect(doc.querySelector('.plugin-settings-mcp-controls code')?.textContent).toBe(launch);
        expect(button('登录')).toBeUndefined();
        await press(button('连接 MCP'));
        expect(closes()).toBe(1);
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(
          1,
        );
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
            submission: { commandId: 'connect-command', phase: 'pending', operation: 'connect' },
          }),
        );
        expect(button('返回会话')).toBeDefined();
        expect(button('核对原操作').disabled).toBe(true);
        expect(doc.body.textContent).not.toContain('此会话的连接请求已完成。');
        await act(async () => new Promise((resolve) => setTimeout(resolve, 550)));
        expect(doc.querySelector('.plugin-settings-mcp-controls')?.getAttribute('aria-busy')).toBe(
          'false',
        );
        expect(doc.body.textContent).toContain('此会话的连接请求已完成。');
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.lookup')).toEqual([
          expect.objectContaining({ commandId: 'connect-command' }),
        ]);
        expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(
          2,
        );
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
                submission: {
                  commandId: 'approve-command',
                  phase: 'pending',
                  operation: 'approve',
                },
              };
        if (input.method === 'settings.plugins.mcp.lookup' && input.commandId === 'connect-command')
          return {
            kind: 'settings.plugins.mcp.submission',
            submission: { commandId: 'connect-command', phase: 'completed', operation: 'connect' },
          };
        return undefined;
      },
      [local],
    );
  });
}
