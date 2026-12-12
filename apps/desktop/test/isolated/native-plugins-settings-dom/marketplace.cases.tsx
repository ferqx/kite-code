import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeResult } from '../../../src/native-bridge';
import type {
  NativeInstalledPlugin,
  NativeMarketplaceResult,
  NativePluginInspection,
} from '../../../src/plugin-bridge';
import {
  inspection,
  marketplaceCard,
  plugin,
  press,
  repo,
  searchMarketplace,
  settingsFixture,
  settingsTab,
  shopEntry,
  shopFacts,
} from './fixture';

export function registerMarketplaceTests() {
  test('an installed marketplace card opens its own detail dialog before management', async () => {
    const registered = { ...plugin, marketplaceEntryId: shopEntry.id };
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'Weather');
        const list = doc.querySelector<HTMLElement>('.kite-storefront-scroll')!;
        const search = doc.querySelector<HTMLInputElement>('.kite-marketplace-search input')!;
        const trigger = button('查看 Weather 详情');
        list.scrollTop = 149;
        await press(trigger);
        const dialog = doc.querySelector('.kite-marketplace-detail[role="dialog"]')!;
        expect(dialog.querySelector('h2')?.textContent).toBe('Weather');
        expect(dialog.textContent).toContain('已安装版本1.0.2');
        expect(dialog.textContent).toContain('chrome-extensions');
        expect(button('安装插件', dialog)).toBeUndefined();
        expect(doc.querySelector('.native-settings-floating')).toBeNull();
        await press(button('关闭', dialog));
        await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
        expect(doc.querySelector('.kite-marketplace-detail')).toBeNull();
        expect(doc.activeElement).toBe(trigger);
        expect(search.value).toBe('Weather');
        expect(list.scrollTop).toBe(149);
        await press(trigger);
        await press(button('管理插件', doc.querySelector('.kite-marketplace-detail')!));
        expect(doc.querySelector('.kite-marketplace-detail')).toBeNull();
        expect(doc.querySelector('.native-settings-detail-dialog')).toBeNull();
        expect(
          doc.querySelector('.settings-editor-panel > .native-settings-detail h2')?.textContent,
        ).toBe('modern-web-guidance');
        expect(send.some(({ method }) => method === 'settings.plugins.marketplace.inspect')).toBe(
          false,
        );
      },
      async (request) => {
        if (request.method === 'settings.plugins.marketplace.list') return shopFacts;
        return undefined;
      },
      [registered],
      true,
    );
  });

  test('the installed card menu drafts a trial and removes the plugin with its data in place', async () => {
    const registered = { ...plugin, marketplaceEntryId: shopEntry.id };
    const trials: string[] = [];
    const removal = Promise.withResolvers<void>();
    let attempts = 0;
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        const { splitPromptReferences } = await import('@kite-ai/ui/desktop');
        await render('workspace-a');
        await searchMarketplace(doc, 'Weather');
        const useMenu = async (name: string) => {
          const trigger = button('Weather 更多操作');
          await act(async () => {
            trigger.focus();
            trigger.dispatchEvent(
              new doc.defaultView!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
            );
          });
          const item = [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (option) => option.textContent === name,
          );
          expect(item).toBeDefined();
          await act(async () => item!.click());
          await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
        };
        await useMenu('试用');
        expect(trials).toHaveLength(1);
        expect(splitPromptReferences(trials[0]!)).toEqual({
          text: '请使用 @modern-web-guidance 演示一个适合它的任务，按需调用该插件提供的 MCP 服务或技能。',
          references: [{ kind: 'plugin', id: registered.pluginId, name: registered.manifest.name }],
        });
        expect(send.filter(({ method }) => method === 'settings.plugins.remove')).toHaveLength(0);
        await useMenu('卸载');
        expect(doc.querySelector('[role="dialog"]')).toBeNull();
        expect(button('Weather 更多操作').getAttribute('aria-busy')).toBe('true');
        expect(button('Weather 更多操作').disabled).toBeTrue();
        expect(send.filter(({ method }) => method === 'settings.plugins.remove')).toEqual([
          expect.objectContaining({
            pluginId: registered.pluginId,
            keepData: false,
            expectedStoreId: 'store',
            workspaceId: 'workspace-a',
          }),
        ]);
        await act(async () => removal.resolve());
        expect(doc.querySelector('.native-toast')?.textContent).toContain('插件文件仍被占用');
        expect(button('Weather 更多操作').disabled).toBe(false);
        await useMenu('卸载');
        expect(doc.querySelector('.native-toast')).toBeNull();
        expect(send.filter(({ method }) => method === 'settings.plugins.remove')).toEqual(
          Array.from({ length: 2 }, () =>
            expect.objectContaining({ pluginId: registered.pluginId, keepData: false }),
          ),
        );
        expect(button('安装 Weather')).toBeDefined();
        expect(button('Weather 更多操作')).toBeUndefined();
        expect(doc.activeElement).toBe(button('查看 Weather 详情'));
      },
      async (request) => {
        if (request.method === 'settings.plugins.remove' && ++attempts === 1) {
          await removal.promise;
          throw Error('plugin_files_in_use');
        }
        if (request.method === 'settings.plugins.marketplace.list') return shopFacts;
        return undefined;
      },
      [registered],
      true,
      (text) => trials.push(text),
    );
  });

  test('MCP Registry opens by default with one preview page and no retired sources', async () => {
    const sources = [
      { id: 'mcp-registry', name: 'MCP Registry', builtin: true, enabled: true },
      { id: 'clawhub', name: 'ClawHub', builtin: true, enabled: true },
    ];
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render('workspace-a');
        expect(button('MCP Registry').getAttribute('aria-pressed')).toBe('true');
        expect(button('Codex')).toBeUndefined();
        expect(button('Claude Code')).toBeUndefined();
        expect(doc.querySelector('input[type=search]')?.getAttribute('placeholder')).toBe(
          '搜索 MCP Registry',
        );
        expect(button('查看 Weather 详情')).toBeDefined();
        expect(button('加载更多')).toBeUndefined();
        expect(
          send.filter(({ method }) => method.startsWith('settings.plugins.marketplace.')),
        ).toEqual([
          expect.objectContaining({
            method: 'settings.plugins.marketplace.list',
            sourceId: 'mcp-registry',
          }),
        ]);
      },
      async (request) => {
        if (request.method !== 'settings.plugins.marketplace.list') return;
        return {
          ...shopFacts,
          sources,
          entries: [
            { ...shopEntry, id: 'mcp-registry:io.example/weather', sourceId: 'mcp-registry' },
          ],
          total: 2,
          nextOffset: 1,
        };
      },
      [],
      true,
    );
  });

  test('switching markets discards late topic results and resets source-specific filters', async () => {
    const delayed = Promise.withResolvers<NativeMarketplaceResult>();
    const sources = [
      { id: 'clawhub', name: 'ClawHub', builtin: true, enabled: true },
      { id: 'skills-sh', name: 'skills.sh', builtin: true, enabled: true },
    ];
    const claw = {
      ...shopFacts,
      sources,
      categories: ['agents', 'knowledge'],
      entries: [{ ...shopEntry, id: 'clawhub:one/notes', sourceId: 'clawhub', name: 'Claw Notes' }],
    };
    const skills = { ...shopFacts, sources, total: 0, entries: [] };
    await settingsFixture(
      async ({ render, button, doc, send }) => {
        await render('workspace-a');
        expect(button('查看 Claw Notes 详情')).toBeDefined();
        await press(button('skills.sh'));
        expect(button('查看 Claw Notes 详情')).toBeUndefined();
        expect(button('开发').getAttribute('aria-pressed')).toBe('true');
        await press(button('数据'));
        expect(
          send.some(
            (r) =>
              r.method === 'settings.plugins.marketplace.list' &&
              r.sourceId === 'skills-sh' &&
              r.search === 'data analysis',
          ),
        ).toBe(true);
        await press(button('ClawHub'));
        expect(doc.querySelector<HTMLInputElement>('input[type=search]')?.value).toBe('');
        expect(button('查看 Claw Notes 详情')).toBeDefined();
        expect(doc.querySelector('.kite-marketplace-controls select')).toBeNull();
        expect(button('刷新目录')).toBeUndefined();
        expect(button('市场源')).toBeUndefined();
        expect(button('添加插件')).toBeDefined();
        await act(async () =>
          delayed.resolve({
            ...skills,
            total: 1,
            entries: [
              {
                ...shopEntry,
                id: 'skills-sh:a/b/late',
                sourceId: 'skills-sh',
                name: 'Late Result',
              },
            ],
          }),
        );
        expect(button('查看 Late Result 详情')).toBeUndefined();
        await searchMarketplace(doc, 'n');
        expect(button('查看 Claw Notes 详情')).toBeUndefined();
        expect(doc.body.textContent).toContain('输入至少两个字符搜索技能');
        expect(
          send.some(
            (r) =>
              r.method === 'settings.plugins.marketplace.list' &&
              r.sourceId === 'clawhub' &&
              !!r.search,
          ),
        ).toBe(false);
        await searchMarketplace(doc, 'notes');
        expect(button('查看 Claw Notes 详情')).toBeDefined();
        await searchMarketplace(doc, '');
        expect(button('查看 Claw Notes 详情')).toBeDefined();
        expect(doc.body.textContent).not.toContain('全部来源');
      },
      async (r) => {
        if (r.method === 'settings.plugins.marketplace.refresh') return claw;
        if (r.method === 'settings.plugins.marketplace.list')
          return r.sourceId === 'skills-sh'
            ? r.search === 'data analysis'
              ? delayed.promise
              : skills
            : claw;
        return undefined;
      },
      [],
      true,
    );
  });

  test('market source loading uses the shared spinner and retry keeps focus until results settle', async () => {
    const pending = Promise.withResolvers<NativeMarketplaceResult>();
    const retry = Promise.withResolvers<NativeMarketplaceResult>();
    const sources = [
      { id: 'mcp-registry', name: 'MCP Registry', builtin: true, enabled: true },
      { id: 'clawhub', name: 'ClawHub', builtin: true, enabled: true, lastSyncedAt: 1 },
    ];
    const registry = {
      ...shopFacts,
      sources,
      entries: [{ ...shopEntry, id: 'mcp-registry:docs', sourceId: 'mcp-registry', name: 'Docs' }],
    };
    const clawhub = {
      ...shopFacts,
      sources,
      entries: [{ ...shopEntry, id: 'clawhub:a/notes', sourceId: 'clawhub', name: 'Notes' }],
    };
    let reads = 0;
    await settingsFixture(
      async ({ render, doc, button }) => {
        await render('workspace-a');
        const search = doc.querySelector<HTMLInputElement>('.kite-marketplace-search input')!;
        const spinner = () =>
          doc.querySelector('.kite-marketplace-list [data-slot="spinner"][role="status"]');
        const market = button('ClawHub');
        market.focus();
        await press(market);
        expect(market.getAttribute('aria-pressed')).toBe('true');
        expect(doc.activeElement).toBe(market);
        expect(spinner()?.getAttribute('aria-label')).toBe('正在读取 ClawHub');
        expect(doc.querySelector('.kite-marketplace-list .kite-storefront-empty')).toBeNull();
        expect(button('查看 Docs 详情')).toBeUndefined();
        expect(search.disabled).toBe(false);
        await act(async () => pending.reject(Error('marketplace_source_unavailable')));
        expect(spinner()).toBeNull();
        expect(doc.querySelector('.kite-marketplace-list [role="alert"]')?.textContent).toContain(
          '暂时无法读取市场源',
        );
        const trigger = button('重试');
        trigger.focus();
        await press(trigger);
        expect(trigger.getAttribute('aria-busy')).toBe('true');
        expect(doc.activeElement).toBe(trigger);
        expect(spinner()).toBeNull();
        await press(trigger);
        expect(reads).toBe(2);
        await act(async () => retry.resolve(clawhub));
        expect(doc.activeElement).toBe(search);
        expect(button('查看 Notes 详情')).toBeDefined();
        expect(button('重试')).toBeUndefined();
        expect(spinner()).toBeNull();
      },
      async (request) => {
        if (request.method !== 'settings.plugins.marketplace.list') return;
        return request.sourceId === 'clawhub'
          ? (++reads === 1 ? pending : retry).promise
          : registry;
      },
      [],
      true,
    );
  });

  test('Registry and public skill sources share the recorded purpose groups on their preview pages', async () => {
    const sources = [
      { id: 'mcp-registry', name: 'MCP Registry', builtin: true, enabled: true, lastSyncedAt: 1 },
      { id: 'clawhub', name: 'ClawHub', builtin: true, enabled: true, lastSyncedAt: 1 },
      { id: 'skills-sh', name: 'skills.sh', builtin: true, enabled: true },
    ];
    const titles: Record<string, string> = {
      'mcp-registry': '远程 HTTP',
      clawhub: 'unknown',
      'skills-sh': 'fixture/tools',
    };
    await settingsFixture(
      async ({ render, doc, button, send }) => {
        await render('workspace-a');
        for (const source of sources) {
          await press(button(source.name));
          expect(doc.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('');
          expect(
            [...doc.querySelectorAll('.kite-marketplace-source-heading h4')].map(
              ({ textContent }) => textContent,
            ),
          ).toEqual(['开发', '数据', '其他']);
          expect(doc.querySelector('.kite-marketplace-result-heading h3')?.textContent).toBe(
            '目录预览',
          );
          expect(doc.querySelector('.kite-marketplace-result-heading span')?.textContent).toBe('3');
          expect(doc.querySelector('.kite-marketplace-search-end')).toBeNull();
        }
        expect(
          [...doc.querySelectorAll('.kite-marketplace-topics button')].map(
            ({ textContent }) => textContent,
          ),
        ).toEqual(['开发', '创意', '办公', '项目管理', '教育', '研究', '数据', '法律', '游戏']);
        expect(button('开发').getAttribute('aria-pressed')).toBe('true');
        expect(send).toContainEqual(
          expect.objectContaining({
            method: 'settings.plugins.marketplace.list',
            sourceId: 'skills-sh',
            search: 'frontend',
          }),
        );
        expect(send).not.toContainEqual(
          expect.objectContaining({
            method: 'settings.plugins.marketplace.refresh',
            sourceId: 'mcp-registry',
          }),
        );
        await press(button('MCP Registry'));
        await press(button('查看 Context7 详情'));
        expect(doc.querySelector('.kite-marketplace-title p')?.textContent).toContain('开发');
        await press(button('关闭'));
        await searchMarketplace(doc, 'preview');
        expect(doc.querySelector('.kite-marketplace-result-heading h3')?.textContent).toBe(
          '搜索结果',
        );
        expect(doc.querySelector('.kite-marketplace-search-end')).toBeDefined();
      },
      async (request) => {
        if (request.method !== 'settings.plugins.marketplace.list') return;
        const source = sources.find(({ id }) => id === request.sourceId);
        if (!source) return { ...shopFacts, sources, entries: [], total: 0 };
        const entry = (id: string, name: string, category = titles[source.id]) => ({
          ...shopEntry,
          id,
          sourceId: source.id,
          name,
          description: undefined,
          category,
        });
        return {
          ...shopFacts,
          sources,
          total: 6,
          nextOffset: 3,
          entries: [
            entry(
              source.id === 'mcp-registry'
                ? 'mcp-registry:io.github.another/context7'
                : `${source.id}:unknown`,
              'Unclassified Fixture',
            ),
            entry(`${source.id}:data`, 'SQL Analytics'),
            source.id === 'mcp-registry'
              ? entry('mcp-registry:io.github.upstash/context7', 'Context7')
              : source.id === 'clawhub'
                ? entry('clawhub:fixture/tool', 'Claw Tool', 'development')
                : entry('skills-sh:fixture/tools/coding', 'Coding Helper'),
          ],
        };
      },
      [],
      true,
    );
  });

  test('marketplace opens cached details immediately and ignores another entry’s late versions', async () => {
    const earlier = Promise.withResolvers<NativeResult>();
    const reopened = Promise.withResolvers<NativeResult>();
    let mapsReads = 0;
    const second = {
      ...shopEntry,
      id: 'registry:io.example/maps',
      name: 'Maps',
      description: 'Cached maps',
    };
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'io.example');
        await act(async () => button('查看 Weather 详情').click());
        const dialog = () => doc.querySelector('[role="dialog"]');
        expect(dialog()?.textContent).toContain('Weather forecasts');
        expect(dialog()?.textContent).toContain('正在读取组件清单');
        await act(async () => button('关闭').click());
        await act(async () => button('查看 Maps 详情').click());
        await act(async () =>
          earlier.resolve({
            kind: 'settings.plugins.marketplace.detail',
            detail: {
              entryId: shopEntry.id,
              name: 'Weather',
              description: 'Late unrelated description',
              components: { mcp: [], skills: ['weather-skill'] },
              registryVersions: ['9.8.7'],
            },
          }),
        );
        expect(dialog()?.textContent).toContain('Inspected maps');
        expect(dialog()?.querySelector('header')?.textContent).not.toContain('Maps Publisher');
        expect(dialog()?.querySelector('.kite-marketplace-info')?.textContent).toContain(
          '发布者Maps Publisher',
        );
        expect(dialog()?.textContent).toContain('3.0.0');
        expect(dialog()?.textContent).not.toContain('Late unrelated description');
        expect(dialog()?.textContent).not.toContain('9.8.7');
        expect(dialog()?.textContent).toContain('maps-mcp');
        expect(dialog()?.textContent).toContain('map-reader');
        const skillRow = [...(dialog()?.querySelectorAll('li') ?? [])].find(
          (row) => row.querySelector('strong')?.textContent === 'map-reader',
        );
        expect(skillRow?.textContent).toBe('map-readerRead maps');
        expect(dialog()?.textContent).not.toContain('运行要求');
        expect(
          dialog()?.querySelector('[data-status="unsupported"]')?.closest('li')?.textContent,
        ).toContain('Kite 暂不支持导入插件自带的 OAuth 配置');
        expect(dialog()?.textContent).not.toContain('weather-skill');
        const versions = dialog()?.querySelector<HTMLDetailsElement>('details.plugin-disclosure');
        expect(versions?.open).toBe(false);
        expect(versions?.querySelector('summary')?.textContent).toBe('已发布版本');
        expect(
          Array.from(versions?.querySelectorAll('li') ?? [], (item) => item.textContent),
        ).toEqual(['3.0.0', '2.2.0']);
        expect(
          send
            .filter(({ method }) => method === 'settings.plugins.marketplace.describe')
            .every((req) => !('workspaceId' in req)),
        ).toBe(true);
        expect(send.some(({ method }) => method === 'settings.plugins.marketplace.inspect')).toBe(
          false,
        );
        await act(async () => button('关闭').click());
        await act(async () => button('查看 Maps 详情').click());
        expect(mapsReads).toBe(2);
        expect(dialog()?.textContent).toContain('Inspected maps');
        expect(dialog()?.textContent).toContain('map-reader');
        expect(dialog()?.textContent).not.toContain('正在读取组件清单');
        await act(async () => reopened.reject(Error('offline')));
        expect(dialog()?.textContent).toContain('Inspected maps');
        expect(dialog()?.textContent).toContain('map-reader');
      },
      async (request) => {
        if (
          request.method === 'settings.plugins.marketplace.list' ||
          request.method === 'settings.plugins.marketplace.refresh'
        )
          return { ...shopFacts, total: 2, entries: [shopEntry, second] };
        if (request.method !== 'settings.plugins.marketplace.describe') return;
        if (request.entryId === shopEntry.id) return earlier.promise;
        if (++mapsReads > 1) return reopened.promise;
        return {
          kind: 'settings.plugins.marketplace.detail',
          detail: {
            entryId: second.id,
            name: 'Maps',
            author: 'Maps Publisher',
            version: '3.0.0',
            registryVersions: ['3.0.0', '2.2.0'],
            description: 'Inspected maps',
            components: {
              mcp: [
                { name: 'maps-mcp', status: 'unsupported', reason: 'plugin_mcp_oauth_unsupported' },
              ],
              skills: [{ name: 'map-reader', status: 'supported', description: 'Read maps' }],
            },
          },
        };
      },
      [],
      true,
    );
  });

  test('an offline Registry entry shows its cached service name even when installation is unavailable', async () => {
    const entry = {
      ...shopEntry,
      components: { mcp: ['io.example/weather'], skills: [] },
      compatibility: 'unsupported' as const,
    };
    await settingsFixture(
      async ({ render, doc, button }) => {
        await render('workspace-a');
        expect(button('查看 Weather 详情')).toBeUndefined();
        await searchMarketplace(doc, 'Weather');
        await press(button('查看 Weather 详情'));
        const dialog = doc.querySelector('[role="dialog"]')!;
        expect(dialog.textContent).toContain('io.example/weather');
        expect(dialog.textContent).not.toContain('正在读取组件清单');
        expect(button('安装插件', dialog)).toBeUndefined();
      },
      async (request) => {
        if (
          request.method === 'settings.plugins.marketplace.list' ||
          request.method === 'settings.plugins.marketplace.refresh'
        )
          return { ...shopFacts, entries: [entry] };
        if (request.method === 'settings.plugins.marketplace.describe') throw Error('offline');
        return;
      },
      [],
      true,
    );
  });

  test('marketplace compatibility reflects MCP and skills independently of host-only declarations', async () => {
    const ignored = [
      { code: 'plugin_component_unsupported', component: 'commands' },
      { code: 'plugin_manifest_field_ignored', component: 'apps' },
      { code: 'plugin_extensions_ignored' },
    ];
    let preview: NativePluginInspection = { ...inspection, mcp: [], diagnostics: ignored };
    const entry = { ...shopEntry, version: '1.0.1' };
    await settingsFixture(
      async ({ render, doc, button, send }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'Weather');
        const inspect = async () => {
          await press(button('查看 Weather 详情'));
          await press(button('安装插件'));
          expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
          const body = doc.querySelector('[role="dialog"]')!.textContent!;
          expect(body).not.toContain('commands');
          expect(body).not.toContain('apps');
          expect(body).not.toContain('宿主功能');
          return body;
        };
        expect(await inspect()).toContain('格式兼容');
        expect(doc.querySelector('footer [role="status"]')?.textContent).toBe(
          '安装版本有变化，请核对详情后继续。',
        );
        expect(button('安装插件')).toBeDefined();
        await press(button('关闭'));

        preview = {
          ...preview,
          mcp: [{ name: 'zoom', transport: 'streamable-http', available: false }],
          diagnostics: [...ignored, { code: 'plugin_mcp_oauth_unsupported', component: 'zoom' }],
        };
        const mixed = await inspect();
        expect(mixed).toContain('部分兼容');
        expect(mixed).toContain('Kite 暂不支持导入插件自带的 OAuth 配置');
        expect(button('安装插件')).toBeDefined();
        await press(button('关闭'));

        preview = {
          ...preview,
          skills: [],
          mcp: [],
          diagnostics: ignored,
          marketplaceInstallable: false,
        };
        expect(await inspect()).toContain('此插件没有 Kite 可用的 MCP 或技能');
        expect(button('安装插件')).toBeUndefined();
      },
      async (request) => {
        if (
          request.method === 'settings.plugins.marketplace.list' ||
          request.method === 'settings.plugins.marketplace.refresh'
        )
          return { ...shopFacts, entries: [entry] };
        if (request.method === 'settings.plugins.marketplace.inspect')
          return { kind: 'settings.plugins.inspection', inspection: preview };
        return;
      },
      [],
      true,
    );
  });

  test('marketplace cancels preparation, requires a distribution choice, and checks a lost result once', async () => {
    const firstInspection = Promise.withResolvers<NativeResult>();
    const readback = Promise.withResolvers<NativeResult>();
    const registered = { ...plugin, marketplaceEntryId: shopEntry.id };
    const preview: NativePluginInspection = {
      ...inspection,
      marketplaceOptions: [
        { id: 'remote-option', kind: 'streamable-http', status: 'ready' },
        { id: 'python-option', kind: 'pypi', status: 'ready' },
        { id: 'npm-option', kind: 'npm', status: 'needs-config' },
      ],
    };
    let checks = 0;
    let prepared = 0;
    await settingsFixture(
      async ({ render, send, doc, button, emit }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'Weather');
        await act(async () => button('查看 Weather 详情').click());
        expect(send.some(({ method }) => method === 'settings.plugins.marketplace.inspect')).toBe(
          false,
        );
        await press(button('安装插件'));
        expect(button('安装中').getAttribute('aria-busy')).toBe('true');
        const progress = () => doc.querySelector('footer progress');
        expect(progress()?.getAttribute('aria-label')).toBe('正在获取插件文件');
        expect(progress()?.hasAttribute('value')).toBe(false);
        const request = send.find(
          ({ method }) => method === 'settings.plugins.marketplace.inspect',
        );
        if (request?.method !== 'settings.plugins.marketplace.inspect')
          throw Error('missing_inspection');
        const verifying = {
          kind: 'settings.plugins.progress',
          progressId: request.progressId!,
          generation: 1,
          expectedStoreId: 'store',
          workspaceId: 'workspace-a',
          progress: { phase: 'verify' },
        } as const;
        await emit(verifying);
        expect(progress()?.getAttribute('aria-label')).toBe('正在核对插件清单');
        await act(async () => button('关闭').click());
        await act(async () =>
          firstInspection.resolve({ kind: 'settings.plugins.inspection', inspection }),
        );
        expect(!!doc.querySelector('[role="dialog"]')).toBe(false);
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
        await act(async () => button('查看 Weather 详情').click());
        await emit(verifying);
        expect(progress()).toBeNull();
        await press(button('安装插件'));
        expect(button('安装插件').disabled).toBe(true);
        expect(button('本地 npm · 需要配置').disabled).toBe(true);
        await act(async () => button('远程 HTTPS').click());
        expect(button('远程 HTTPS').getAttribute('aria-pressed')).toBe('true');
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
        expect(
          send.filter(({ method }) => method === 'settings.plugins.marketplace.inspect'),
        ).toHaveLength(2);
        expect(progress()).toBeNull();
        await act(async () => button('安装插件').click());
        expect(button('正在核对').getAttribute('aria-busy')).toBe('true');
        expect(progress()?.getAttribute('aria-label')).toBe('正在核对注册结果');
        await act(async () =>
          readback.resolve({ kind: 'settings.plugins.registration', state: 'pending' }),
        );
        expect(doc.querySelector('[role="dialog"]')?.textContent).toContain('暂时无法确认安装结果');
        expect(progress()).toBeNull();
        await act(async () => button('关闭').click());
        await act(async () => button('查看 Weather 详情').click());
        expect(button('安装插件')).toBeUndefined();
        await act(async () => button('核对安装结果').click());
        expect(doc.querySelector('[role="dialog"]')?.textContent).toContain('已安装。');
        expect(send.filter(({ method }) => method === 'settings.plugins.install')).toEqual([
          expect.objectContaining({
            inspectionId: 'chosen-inspection',
            workspaceId: 'workspace-a',
          }),
        ]);
        await act(async () => button('关闭').click());
        expect(button('查看 Weather 详情').getAttribute('aria-description')).toBe('已安装');
        await press(button('查看 Weather 详情'));
        await press(button('管理插件', doc.querySelector('.kite-marketplace-detail')!));
        expect(doc.querySelector('.settings-editor-panel h2')?.textContent).toBe(
          'modern-web-guidance',
        );
      },
      async (request) => {
        switch (request.method) {
          case 'settings.plugins.marketplace.list':
          case 'settings.plugins.marketplace.refresh':
            return shopFacts;
          case 'settings.plugins.marketplace.inspect':
            if (++prepared === 1) return firstInspection.promise;
            return {
              kind: 'settings.plugins.inspection',
              inspection: request.optionId
                ? {
                    ...preview,
                    marketplaceOptionId: request.optionId,
                    inspectionId: 'chosen-inspection',
                  }
                : preview,
            };
          case 'settings.plugins.install':
            throw Error('lost reply');
          case 'settings.plugins.list':
            return { kind: 'settings.plugins.list', plugins: checks > 1 ? [registered] : [] };
          case 'settings.plugins.marketplace.registration':
            return ++checks === 1
              ? readback.promise
              : { kind: 'settings.plugins.registration', state: 'installed', plugin: registered };
          default:
            return;
        }
      },
      [],
      true,
      undefined,
      true,
    );
  });

  test('one click installs the only supported Registry option and keeps the original write after closing', async () => {
    const installation = Promise.withResolvers<NativeResult>();
    const maps = { ...shopEntry, id: 'registry:io.example/maps', name: 'Maps' };
    const installed = { ...plugin, marketplaceEntryId: shopEntry.id };
    const marketplaceOptions = [
      { id: 'remote-option', kind: 'streamable-http', status: 'ready' },
      { id: 'npm-option', kind: 'npm', status: 'needs-config' },
    ] as const;
    await settingsFixture(
      async ({ render, send, doc, button, emit }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'io.example');
        await press(button('安装 Weather'));
        expect(button('安装中').getAttribute('aria-busy')).toBe('true');
        expect(
          send.flatMap((request) =>
            request.method === 'settings.plugins.marketplace.inspect' ? [request.optionId] : [],
          ),
        ).toEqual([undefined, 'remote-option']);
        const request = send.find(({ method }) => method === 'settings.plugins.install');
        if (request?.method !== 'settings.plugins.install') throw Error('missing_install');
        expect(request.inspectionId).toBe('remote-inspection');
        await emit({
          kind: 'settings.plugins.progress',
          progressId: request.progressId!,
          generation: 1,
          expectedStoreId: 'store',
          workspaceId: 'workspace-a',
          progress: { phase: 'register', completed: 1, total: 3 },
        });
        expect(doc.querySelector('footer progress')?.getAttribute('aria-valuetext')).toBe(
          '1 / 3 个文件',
        );
        expect(button('关闭').disabled).toBe(false);
        await act(async () => button('关闭').click());
        expect(doc.querySelector('[role="dialog"]')).toBeNull();
        expect(marketplaceCard(button('查看 Weather 详情')).textContent).toContain('正在安装');
        expect(button('Weather 更多操作')).toBeUndefined();
        await act(async () => button('查看 Weather 详情').click());
        expect(doc.querySelector('[role="dialog"]')?.textContent).not.toContain('暂时无法确认');
        expect(button('安装中').getAttribute('aria-disabled')).toBe('true');
        await act(async () => button('关闭').click());
        await act(async () => button('查看 Maps 详情').click());
        expect(doc.querySelector('footer progress')).toBeNull();
        await act(async () =>
          installation.resolve({ kind: 'settings.plugins.list', plugins: [installed] }),
        );
        expect(doc.querySelector('[role="dialog"] h2')?.textContent).toBe('Maps');
        expect(doc.querySelector('[role="dialog"]')?.textContent).not.toContain('已安装。');
        expect(send.filter(({ method }) => method === 'settings.plugins.install')).toHaveLength(1);
        expect(send.some(({ method }) => method === 'settings.plugins.close')).toBe(false);
        expect(
          send.some(({ method }) => method === 'settings.plugins.marketplace.registration'),
        ).toBe(false);
        await act(async () => button('关闭').click());
        expect(marketplaceCard(button('查看 Weather 详情')).textContent).not.toContain('已安装');
        expect(button('查看 Weather 详情').getAttribute('aria-description')).toBe('已安装');
        expect(button('Weather 更多操作')).toBeDefined();
        expect(button('安装 Weather')).toBeUndefined();
      },
      async (request) => {
        switch (request.method) {
          case 'settings.plugins.marketplace.list':
          case 'settings.plugins.marketplace.refresh':
            return { ...shopFacts, entries: [shopEntry, maps], total: 2 };
          case 'settings.plugins.marketplace.inspect':
            return {
              kind: 'settings.plugins.inspection',
              inspection: {
                ...inspection,
                inspectionId: request.optionId ? 'remote-inspection' : 'options-preview',
                marketplaceInstallable: !!request.optionId,
                marketplaceOptionId: request.optionId,
                marketplaceOptions: [...marketplaceOptions],
              },
            };
          case 'settings.plugins.install':
            return installation.promise;
          default:
            return;
        }
      },
      [],
      true,
      undefined,
      true,
    );
  });

  test('a Marketplace install failure stays on the original entry after its detail closes', async () => {
    const installation = Promise.withResolvers<NativeResult>();
    const maps = { ...shopEntry, id: 'registry:io.example/maps', name: 'Maps' };
    const message = '检查结果已失效，请重新检查。';
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'io.example');
        await act(async () => button('查看 Weather 详情').click());
        await act(async () => button('安装插件').click());
        await act(async () => button('关闭').click());
        await act(async () => button('查看 Maps 详情').click());

        await act(async () => installation.reject({ code: 'plugin_inspection_expired' }));
        expect(doc.querySelector('[role="dialog"]')?.textContent).not.toContain(message);
        await act(async () => button('关闭').click());
        await act(async () => button('查看 Weather 详情').click());
        expect(doc.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(message);
        expect(button('安装插件').getAttribute('aria-disabled')).toBeNull();
        expect(send.filter(({ method }) => method === 'settings.plugins.install')).toHaveLength(1);
        expect(
          send.filter(({ method }) => method === 'settings.plugins.marketplace.registration'),
        ).toEqual([expect.objectContaining({ entryId: shopEntry.id })]);
      },
      async (request) => {
        switch (request.method) {
          case 'settings.plugins.marketplace.list':
          case 'settings.plugins.marketplace.refresh':
            return { ...shopFacts, entries: [shopEntry, maps], total: 2 };
          case 'settings.plugins.marketplace.inspect':
            return { kind: 'settings.plugins.inspection', inspection };
          case 'settings.plugins.install':
            return installation.promise;
          case 'settings.plugins.marketplace.registration':
            return { kind: 'settings.plugins.registration', state: 'absent' };
          default:
            return;
        }
      },
      [],
      true,
    );
  });

  test('a changed version requires confirmation of the exact checked Marketplace candidate', async () => {
    const entry = { ...shopEntry, version: '1.0.1' };
    const installed = { ...plugin, marketplaceEntryId: entry.id };
    const candidate = {
      ...inspection,
      manifest: { ...inspection.manifest, version: undefined },
      marketplaceVersion: '1.0.2',
    };
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'Weather');
        await press(button('查看 Weather 详情'));
        expect(doc.querySelector('[role="dialog"]')?.textContent).toContain('1.0.1');
        await press(button('安装插件'));
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
        expect(doc.querySelector('[role="dialog"]')?.textContent).toContain('1.0.2');
        await press(button('安装插件'));
        expect(
          send.filter(({ method }) => method === 'settings.plugins.marketplace.inspect'),
        ).toHaveLength(1);
        expect(send.filter(({ method }) => method === 'settings.plugins.install')).toEqual([
          expect.objectContaining({ inspectionId: inspection.inspectionId }),
        ]);
        expect(doc.querySelector('footer [role="status"]')?.textContent).toBe('已安装。');
      },
      async (request) => {
        switch (request.method) {
          case 'settings.plugins.marketplace.list':
          case 'settings.plugins.marketplace.refresh':
            return { ...shopFacts, entries: [entry] };
          case 'settings.plugins.marketplace.inspect':
            return { kind: 'settings.plugins.inspection', inspection: candidate };
          case 'settings.plugins.install':
            return { kind: 'settings.plugins.list', plugins: [installed] };
          default:
            return;
        }
      },
      [],
      true,
    );
  });

  test('a different installed revision cannot replace the unknown original Marketplace registration', async () => {
    const other = { ...plugin, revision: 'b'.repeat(40), marketplaceEntryId: shopEntry.id };
    let discovered = false;
    await settingsFixture(
      async ({ render, hide, send, doc, button }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'Weather');
        await act(async () => button('查看 Weather 详情').click());
        await act(async () => button('安装插件').click());
        await act(async () => button('关闭').click());
        await hide();
        await render('workspace-a');
        expect(button('查看 Weather 详情').getAttribute('aria-description')).toBe('安装结果待核对');
        expect(button('Weather 更多操作')).toBeUndefined();
        await press(button('核对结果 Weather'));
        expect(doc.querySelector('[role="dialog"] h2')?.textContent).toBe('Weather');
        expect(doc.querySelector('[role="dialog"]')?.textContent).toContain('暂时无法确认安装结果');
        expect(doc.querySelector('[role="dialog"]')?.textContent).not.toContain('已安装。');
        expect(send.filter(({ method }) => method === 'settings.plugins.install')).toHaveLength(1);
        expect(
          send.filter(({ method }) => method === 'settings.plugins.marketplace.registration'),
        ).toEqual(
          Array.from({ length: 2 }, () => expect.objectContaining({ entryId: shopEntry.id })),
        );
      },
      async (request) => {
        switch (request.method) {
          case 'settings.plugins.list':
            return { kind: 'settings.plugins.list', plugins: discovered ? [other] : [] };
          case 'settings.plugins.marketplace.list':
          case 'settings.plugins.marketplace.refresh':
            return shopFacts;
          case 'settings.plugins.marketplace.inspect':
            return { kind: 'settings.plugins.inspection', inspection };
          case 'settings.plugins.install':
            discovered = true;
            throw Error('lost reply');
          case 'settings.plugins.marketplace.registration':
            return { kind: 'settings.plugins.registration', state: 'installed', plugin: other };
          default:
            return;
        }
      },
      [],
      true,
    );
  });

  test('unified shop retains cached entries and active search while a source refresh fails', async () => {
    const facts = {
      ...shopFacts,
      failures: [{ sourceId: 'registry', code: 'marketplace_source_unavailable' }],
    };
    const refresh = Promise.withResolvers<void>();
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        const search = doc.querySelector<HTMLInputElement>('input[type="search"]')!;
        expect(doc.querySelector('.kite-marketplace-controls select')).toBeNull();
        await searchMarketplace(doc, 'Weather');
        await press(button('重试'));
        expect(button('重试').getAttribute('aria-busy')).toBe('true');
        expect(!!button('查看 Weather 详情')).toBe(true);
        await act(async () => refresh.resolve());
        expect(search.value).toBe('Weather');
        expect(!!button('查看 Weather 详情')).toBe(true);
        expect(doc.body.textContent).toContain('MCP Registry：暂时无法读取市场源');
        const latestSearch = send
          .filter(({ method }) => method === 'settings.plugins.marketplace.list')
          .at(-1);
        expect(latestSearch).toMatchObject({ search: 'Weather', expectedStoreId: 'store' });
        expect(latestSearch).not.toHaveProperty('component');
        expect(send.some(({ method }) => method === 'settings.plugins.marketplace.inspect')).toBe(
          false,
        );
      },
      async (request) => {
        if (request.method === 'settings.plugins.marketplace.list') return facts;
        if (request.method !== 'settings.plugins.marketplace.refresh') return;
        if (!request.background) await refresh.promise;
        return facts;
      },
      [],
      true,
    );
  });

  test('marketplace refresh and reopening preserve the loaded window and reading position', async () => {
    const nextEntry = { ...shopEntry, id: 'registry:io.example/maps', name: 'Weather Maps' };
    const first = { ...shopFacts, total: 2, nextOffset: 1 };
    const second = { ...shopFacts, total: 2, entries: [nextEntry] };
    const failures = [{ sourceId: 'registry', code: 'marketplace_source_unavailable' }];
    const nextRevision = [{ ...shopFacts.sources[0]!, lastSyncedAt: 2 }];
    const refreshPage = Promise.withResolvers<void>();
    const reopenPage = Promise.withResolvers<void>();
    const preparing = Promise.withResolvers<NativeResult>();
    let refreshed = false;
    let reopening = false;
    await settingsFixture(
      async ({ render, hide, send, doc, button }) => {
        let reachSearchEnd: (() => void) | undefined;
        Object.defineProperty(doc.defaultView!, 'IntersectionObserver', {
          value: class {
            private readonly callback: (entries: { isIntersecting: boolean }[]) => void;
            constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
              this.callback = callback;
            }
            observe() {
              reachSearchEnd = () => this.callback([{ isIntersecting: true }]);
            }
            disconnect() {
              reachSearchEnd = undefined;
            }
          },
        });
        await render('workspace-a');
        const search = () => doc.querySelector<HTMLInputElement>('input[type="search"]')!;
        const screen = () => doc.querySelector<HTMLElement>('.kite-storefront-scroll')!;
        const detail = () => doc.querySelector('[role="dialog"]');
        await searchMarketplace(doc, 'Weather');
        expect(button('加载更多')).toBeUndefined();
        expect(button('查看 Weather Maps 详情')).toBeUndefined();
        await act(async () => reachSearchEnd!());
        expect(!!button('查看 Weather Maps 详情')).toBe(true);
        screen().scrollTop = 384;
        const controls = doc.querySelector<HTMLElement>('.kite-marketplace-controls')!;
        const resultRows = doc.querySelectorAll<HTMLElement>('[data-marketplace-entry]');
        const [coveredRow, visibleRow] = resultRows;
        const rect = (top: number, height: number) =>
          new doc.defaultView!.DOMRect(0, top, 600, height);
        screen().getBoundingClientRect = () => rect(10, 650);
        controls.getBoundingClientRect = () => rect(10, 210);
        coveredRow!.getBoundingClientRect = () => rect(150, 50);
        visibleRow!.getBoundingClientRect = () =>
          rect((button('查看 Weather Updated 详情') ? 634 : 594) - screen().scrollTop, 90);
        await press(button('重试'));
        // The first refreshed page must not replace the visible window while the next page waits.
        expect(!!button('查看 Weather Maps 详情')).toBe(true);
        expect(!!button('查看 Weather Updated 详情')).toBe(false);
        expect(doc.querySelector('.kite-marketplace-loading')).toBeNull();
        expect(screen().scrollTop).toBe(384);
        await act(async () => refreshPage.resolve());
        expect(button('重试')).toBeUndefined();
        expect(!!button('查看 Weather Updated 详情')).toBe(true);
        expect(!!button('查看 Weather Maps 详情')).toBe(true);
        expect(screen().scrollTop).toBe(424);
        const bounds = doc.defaultView!.HTMLElement.prototype.getBoundingClientRect;
        for (const element of [screen(), controls, ...resultRows])
          element.getBoundingClientRect = bounds;
        expect(button('插件商店')).toBeUndefined();
        expect(button('已安装')).toBeUndefined();
        await act(async () => button('查看 Weather Maps 详情').click());
        await press(button('安装插件'));
        expect(button('安装中').getAttribute('aria-busy')).toBe('true');
        await hide();
        expect(screen()).toBeNull();
        await act(async () =>
          preparing.resolve({ kind: 'settings.plugins.inspection', inspection }),
        );
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
        reopening = true;
        await render('workspace-a');
        expect(search().value).toBe('Weather');
        expect(button('MCP Registry').getAttribute('aria-pressed')).toBe('true');
        expect(screen().scrollTop).toBe(424);
        expect(detail()?.textContent).toContain('Weather Maps');
        expect(button('安装插件')).toBeDefined();
        expect(button('安装中')).toBeUndefined();
        expect(
          send.filter(({ method }) => method === 'settings.plugins.marketplace.inspect'),
        ).toHaveLength(1);
        await act(async () => reopenPage.resolve());
        await act(async () => button('关闭').click());
        expect(screen().scrollTop).toBe(424);
        await render('workspace-a', undefined, undefined, 'other-profile');
        expect(search()).toBeNull();
        expect(doc.body.textContent).toContain('暂无可用的市场来源');
        expect(screen().scrollTop).toBe(0);
        expect(!!button('查看 Weather Maps 详情')).toBe(false);
        expect(detail()).toBeNull();
      },
      async (request) => {
        if (request.method === 'settings.plugins.marketplace.refresh') {
          if (!request.background) refreshed = true;
          return refreshed ? { ...first, sources: nextRevision } : { ...first, failures };
        }
        if (request.method === 'settings.plugins.marketplace.list') {
          if (request.expectedStoreId === 'other-profile')
            return { ...shopFacts, sources: [], entries: [], total: 0 };
          if (reopening) await reopenPage.promise;
          if (!refreshed) return { ...(request.offset ? second : first), failures };
          if (request.offset) {
            await refreshPage.promise;
            return { ...second, sources: nextRevision };
          }
          return {
            ...first,
            entries: [{ ...shopEntry, name: 'Weather Updated' }],
            sources: nextRevision,
          };
        }
        if (request.method === 'settings.plugins.marketplace.inspect') return preparing.promise;
        return;
      },
      [],
      true,
    );
  });

  test('the marketplace opens directly and leaves standalone MCP and Skills reads to settings', async () => {
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        expect(button('MCP Registry')).toBeDefined();
        await searchMarketplace(doc, 'Weather');
        expect(button('查看 Weather 详情')).toBeDefined();
        await render('workspace-b');
        expect(button('查看 Weather 详情')).toBeDefined();
        expect(doc.querySelector('[aria-label="已安装插件"]')).toBeNull();
        expect(send.some(({ method }) => method === 'settings.userMcp.read')).toBe(false);
        expect(send.some(({ method }) => method === 'settings.skills.open')).toBe(false);
      },
      async (request) => {
        if (
          request.method === 'settings.plugins.marketplace.list' ||
          request.method === 'settings.plugins.marketplace.refresh'
        )
          return shopFacts;
        return undefined;
      },
      [],
      true,
    );
  });

  test('adding a repository validates the native package and installs one checked revision', async () => {
    const checking = Promise.withResolvers<void>();
    const installing = Promise.withResolvers<void>();
    const invalid = 'https://github.com/fixture/market-index';
    let lookups = 0;
    await settingsFixture(
      async ({ render, send, doc, button, input, type }) => {
        await render();
        const trigger = button('添加插件');
        await press(trigger);
        const dialog = doc.querySelector('[role="dialog"]')!;
        expect(dialog.querySelector('h2')?.textContent).toBe('添加插件');
        expect(dialog.textContent).toContain('Agent Plugins 1.0');
        expect(dialog.querySelector('select')?.value).toBe('plugin');
        expect(dialog.querySelectorAll('input')).toHaveLength(2);
        expect(doc.activeElement === input()).toBe(true);
        expect(button('取消', dialog).getAttribute('data-variant')).toBe('outline');

        await type(invalid);
        await render('workspace-a');
        expect(doc.querySelector('[role="dialog"]') === dialog).toBe(true);
        expect(input().value).toBe(invalid);
        await press(button('添加', dialog));
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('Agent Plugins 1.0');
        expect(input().value).toBe(invalid);
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
        await type(repo);
        expect(dialog.querySelector('[role="alert"]')).toBeNull();

        const add = button('添加', dialog);
        await press(add);
        expect(add.getAttribute('aria-busy')).toBe('true');
        expect(input().readOnly).toBe(true);
        await press(add);
        expect(send.filter(({ method }) => method === 'settings.plugins.inspect')).toHaveLength(2);
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
        await act(async () => checking.resolve());
        expect(button('添加', dialog) === add).toBe(true);
        expect(add.getAttribute('aria-busy')).toBe('true');
        expect(send.filter(({ method }) => method === 'settings.plugins.install')).toEqual([
          expect.objectContaining({
            inspectionId: inspection.inspectionId,
            expectedStoreId: 'store',
          }),
        ]);
        await act(async () => installing.resolve());
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('原注册仍在进行');
        await press(button('核对安装结果', dialog));
        expect(doc.querySelector('[role="dialog"]')).toBeNull();
        await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
        expect(doc.activeElement === trigger).toBe(true);
        expect(button('MCP Registry')).toBeDefined();
        expect(send.filter(({ method }) => method === 'settings.plugins.install')).toHaveLength(1);
        expect(send.some(({ method }) => method === 'settings.plugins.marketplace.add')).toBe(
          false,
        );
      },
      async (request) => {
        switch (request.method) {
          case 'settings.plugins.marketplace.list':
          case 'settings.plugins.marketplace.refresh':
            return shopFacts;
          case 'settings.plugins.inspect':
            if (request.repository === invalid) throw Error('plugin_manifest_missing');
            expect(request.repository).toBe(repo);
            expect(request.workspaceId).toBeUndefined();
            await checking.promise;
            return { kind: 'settings.plugins.inspection', inspection };
          case 'settings.plugins.install':
            expect(request.workspaceId).toBeUndefined();
            await installing.promise;
            throw Error('plugin_result_unavailable');
          case 'settings.plugins.registration':
            expect(request.repository).toBe(repo);
            return ++lookups === 1
              ? { kind: 'settings.plugins.registration', state: 'pending' }
              : { kind: 'settings.plugins.registration', state: 'installed', plugin };
          default:
            return;
        }
      },
      [],
      true,
    );
  });

  test('adding a Git market checks its index, keeps input on failure and opens its source after retry', async () => {
    const registry = { id: 'mcp-registry', name: 'MCP Registry', builtin: true, enabled: true };
    const market = {
      id: 'personal',
      name: 'Team Market',
      type: 'git' as const,
      builtin: false,
      enabled: true,
      lastSyncedAt: 1,
    };
    const repository = 'https://git.example.com/team/plugins';
    const address = 'https://git.example.com/team/invalid';
    let added = false;
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        const trigger = button('添加插件');
        await press(trigger);
        const dialog = doc.querySelector('[role="dialog"]')!;
        const kind = dialog.querySelector('select')!;
        await act(async () => {
          kind.value = 'market';
          kind.dispatchEvent(new doc.defaultView!.Event('change', { bubbles: true }));
        });
        const input = dialog.querySelector<HTMLInputElement>(
          'input[placeholder="https://git.example.com/team/plugins"]',
        )!;
        const edit = async (value: string) => {
          await act(async () => {
            Object.getOwnPropertyDescriptor(
              doc.defaultView!.HTMLInputElement.prototype,
              'value',
            )!.set!.call(input, value);
            input.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
          });
        };
        await edit(address);
        await press(button('添加', dialog));
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('索引');
        expect(input.value).toBe(address);
        await edit(repository);
        await press(button('添加', dialog));
        expect(doc.querySelector('[role="dialog"]')).toBeNull();
        expect(button('Team Market')).toBeDefined();
        await press(button('Team Market'));
        await searchMarketplace(doc, 'Weather');
        await press(button('查看 Weather 详情'));
        const detail = doc.querySelector('.kite-marketplace-detail')!;
        expect(detail.querySelector('[role="alert"]')?.textContent).toContain('Agent Plugins 1.0');
        expect(button('安装插件', detail)).toBeUndefined();
        expect(send.filter(({ method }) => method === 'settings.plugins.marketplace.add')).toEqual([
          expect.objectContaining({ repository: address }),
          expect.objectContaining({ repository }),
        ]);
        expect(send.some(({ method }) => method === 'settings.plugins.install')).toBe(false);
      },
      async (request) => {
        if (request.method === 'settings.plugins.marketplace.add') {
          if (request.repository === address) throw Error('marketplace_index_invalid');
          added = true;
        } else if (request.method === 'settings.plugins.marketplace.describe') {
          throw Error('plugin_manifest_missing');
        } else if (!request.method.startsWith('settings.plugins.marketplace.')) return;
        return {
          ...shopFacts,
          sources: added ? [registry, market] : [registry],
          entries:
            request.method === 'settings.plugins.marketplace.list' &&
            request.sourceId === 'personal'
              ? [{ ...shopEntry, id: 'personal:weather', sourceId: 'personal' }]
              : [],
        };
      },
      [],
      true,
    );
  });

  test('a previously configured market keeps installed plugin actions in settings', async () => {
    const disable = Promise.withResolvers<void>();
    let registered: NativeInstalledPlugin | undefined = {
      ...plugin,
      marketplaceEntryId: shopEntry.id,
    };
    const custom = { id: 'personal', name: 'Personal Market', builtin: false, enabled: true };
    const facts: NativeMarketplaceResult = {
      ...shopFacts,
      sources: [custom],
      entries: [{ ...shopEntry, sourceId: custom.id }],
    };
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        expect(button('Personal Market')).toBeDefined();
        await searchMarketplace(doc, 'Weather');
        await press(button('查看 Weather 详情'));
        await press(button('管理插件', doc.querySelector('.kite-marketplace-detail')!));
        const panel = () => doc.querySelector('.settings-editor-panel')!;
        expect(panel().textContent).toContain('modern-web-guidance');
        await act(async () => button('停用插件', panel()).click());
        expect(
          button('停用插件', panel()).querySelector('[data-button-spinner][data-active]'),
        ).not.toBeNull();
        await act(async () => disable.resolve());
        expect(!!button('启用插件', panel())).toBe(true);
        expect(
          button('启用插件', panel()).querySelector('[data-button-spinner][data-active]'),
        ).toBeNull();
        await act(async () => button('启用插件', panel()).click());
        expect(panel().querySelector('input[type="checkbox"]')).toBeNull();
        expect(send.some(({ method }) => method === 'settings.plugins.remove')).toBe(false);
        await press(button('移除插件', panel()));
        const mutations = send.filter(
          ({ method }) =>
            method === 'settings.plugins.setEnabled' || method === 'settings.plugins.remove',
        );
        expect(mutations).toEqual([
          expect.objectContaining({ pluginId: plugin.pluginId, enabled: false }),
          expect.objectContaining({ pluginId: plugin.pluginId, enabled: true }),
          expect.objectContaining({ pluginId: plugin.pluginId, keepData: false }),
        ]);
      },
      async (request) => {
        switch (request.method) {
          case 'settings.plugins.marketplace.list':
          case 'settings.plugins.marketplace.refresh':
            return facts;
          case 'settings.plugins.list':
            return { kind: 'settings.plugins.list', plugins: registered ? [registered] : [] };
          case 'settings.plugins.setEnabled':
            if (!request.enabled) await disable.promise;
            if (registered) registered = { ...registered, enabled: request.enabled };
            return { kind: 'settings.plugins.list', plugins: registered ? [registered] : [] };
          case 'settings.plugins.remove':
            registered = undefined;
            return { kind: 'settings.plugins.list', plugins: [] };
          default:
            return;
        }
      },
      [],
      true,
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
        expect(panel.textContent).toContain('原市场中的插件条目已不可用。');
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

  test('the plugin detail entry point is not replayed when returning from the MCP tab', async () => {
    await settingsFixture(
      async ({ render, doc, button }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'Weather');
        await press(button('查看 Weather 详情'));
        await press(button('管理插件', doc.querySelector('.kite-marketplace-detail')!));
        expect(doc.querySelector('.settings-editor-panel h2')?.textContent).toBe(
          'modern-web-guidance',
        );
        await press(
          doc.querySelector<HTMLButtonElement>('.native-settings-back[data-back-to="list"]')!,
        );
        await press(settingsTab(doc, 'MCP'));
        expect(settingsTab(doc, 'MCP').getAttribute('aria-selected')).toBe('true');
        await press(settingsTab(doc, '插件'));
        expect(settingsTab(doc, '插件').getAttribute('aria-selected')).toBe('true');
        expect(doc.querySelector('.settings-editor-panel h2')?.textContent).toBeUndefined();
        expect(button('管理插件 modern-web-guidance')).toBeDefined();
      },
      async (request) => {
        if (
          request.method === 'settings.plugins.marketplace.list' ||
          request.method === 'settings.plugins.marketplace.refresh'
        )
          return shopFacts;
        return undefined;
      },
      [{ ...plugin, marketplaceEntryId: shopEntry.id }],
      true,
    );
  });

  test('installed detail keeps the result of incomplete data cleanup after the plugin is gone', async () => {
    const registered = { ...plugin, marketplaceEntryId: shopEntry.id };
    const cleanup = Promise.withResolvers<never>();
    let installed = true;
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render();
        await searchMarketplace(doc, 'Weather');
        await press(button('查看 Weather 详情'));
        await press(button('管理插件', doc.querySelector('.kite-marketplace-detail')!));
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
        expect(button('安装 Weather')).toBeDefined();
      },
      async (request) => {
        if (
          request.method === 'settings.plugins.marketplace.list' ||
          request.method === 'settings.plugins.marketplace.refresh'
        )
          return shopFacts;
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
      marketplaceEntryId: shopEntry.id,
      rollbackAvailable: true,
      rollbackRevision: previousRevision,
    };
    let attempts = 0;
    await settingsFixture(
      async ({ render, send, doc, button }) => {
        await render('workspace-a');
        await searchMarketplace(doc, 'Weather');
        await press(button('查看 Weather 详情'));
        await press(button('管理插件', doc.querySelector('.kite-marketplace-detail')!));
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
          case 'settings.plugins.marketplace.list':
          case 'settings.plugins.marketplace.refresh':
            return shopFacts;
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
