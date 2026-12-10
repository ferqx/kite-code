import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useRef, useState } from 'react';
import type { NativeUserMcpFacts, NativeUserMcpOperation } from '../../src/mcp-bridge';
import type {
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeSettingsRequestPort,
} from '../../src/native-bridge';
import type { NativeMarketplaceBrowseState } from '../../src/native-plugin-marketplace';
import {
  isNativeSettingsRequest,
  type NativePluginSettingsRoute,
  type NativeSettingsState,
} from '../../src/native-settings-bridge';
import type {
  NativeInstalledPlugin,
  NativeMarketplaceResult,
  NativePluginInspection,
  NativePluginPythonPreparation,
} from '../../src/plugin-bridge';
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

const shopEntry = {
  id: 'registry:io.example/weather',
  sourceId: 'registry',
  name: 'Weather',
  description: 'Weather forecasts',
  componentTypes: ['mcp'],
} as const;
const shopFacts: NativeMarketplaceResult = {
  kind: 'settings.plugins.marketplace',
  sources: [{ id: 'registry', name: 'MCP Registry', builtin: true, enabled: true }],
  entries: [shopEntry],
  failures: [],
  total: 1,
};

const marketplaceCard = (button: HTMLButtonElement) => button.closest('li')!;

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
            { ...shopEntry, id: 'skills-sh:a/b/late', sourceId: 'skills-sh', name: 'Late Result' },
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
      return request.sourceId === 'clawhub' ? (++reads === 1 ? pending : retry).promise : registry;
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
      const request = send.find(({ method }) => method === 'settings.plugins.marketplace.inspect');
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
        expect.objectContaining({ inspectionId: 'chosen-inspection', workspaceId: 'workspace-a' }),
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
      await act(async () => preparing.resolve({ kind: 'settings.plugins.inspection', inspection }));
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
      expect(send.some(({ method }) => method === 'settings.plugins.marketplace.add')).toBe(false);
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
          request.method === 'settings.plugins.marketplace.list' && request.sourceId === 'personal'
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
          return { kind: 'settings.plugins.registration', state: 'installed', plugin: registered };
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

async function settingsFixture(
  run: (fixture: {
    render(
      workspaceId?: string,
      pluginMcpSessionId?: string,
      language?: 'zh' | 'en',
      storeId?: string,
    ): Promise<void>;
    hide(): Promise<void>;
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
    showPlugins = true,
  }: {
    snapshot: NativeSettingsState;
    language?: 'zh' | 'en';
    showPlugins?: boolean;
  }) {
    const [route, setRoute] = useState<NativePluginSettingsRoute>();
    const marketplaceBrowse = useRef<NativeMarketplaceBrowseState>(undefined);
    const close = () => {
      closes++;
      setRoute(undefined);
    };
    const settings = (
      <NativeSettingsWorkspace
        bridge={bridge}
        state={{ ...snapshot, pluginRoute: route }}
        onClose={close}
        onReturnToSession={(scope) => {
          expect(scope).toEqual({
            generation: snapshot.generation,
            expectedStoreId: snapshot.storeId!,
            workspaceId: snapshot.workspaceId!,
            sessionId: snapshot.pluginMcpSessionId!,
          });
          close();
        }}
        onThemeChange={() => {}}
        onEditorChange={() => {}}
        onSaved={() => {}}
      />
    );
    return inline ? (
      <>
        {showPlugins && (
          <NativePluginsPage
            key={JSON.stringify([snapshot.generation, snapshot.storeId])}
            bridge={bridge}
            state={snapshot}
            marketplaceBrowse={marketplaceBrowse}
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
        )}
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
      hide: () => act(async () => root.render(<Harness snapshot={state} showPlugins={false} />)),
      render: (workspaceId, pluginMcpSessionId, language, storeId = state.storeId) =>
        act(async () => {
          root.render(
            <Harness
              snapshot={{
                ...state,
                storeId,
                workspaceId,
                pluginMcpSessionId,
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

const activateTab = (tab: HTMLButtonElement) =>
  act(async () => {
    const { MouseEvent } = tab.ownerDocument.defaultView!;
    tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
const press = (button: HTMLButtonElement) =>
  button.getAttribute('role') === 'tab' ? activateTab(button) : act(async () => button.click());

function settingsTab(doc: Document, name: string) {
  return [...doc.querySelectorAll<HTMLButtonElement>('[aria-label="插件分类"] [role="tab"]')].find(
    (tab) => tab.textContent === name,
  )!;
}

function searchMarketplace(doc: Document, value: string) {
  return act(async () => {
    const input = doc.querySelector<HTMLInputElement>('.kite-marketplace-search input')!;
    const window = doc.defaultView!;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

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

test('Plugins settings confirms a GitHub install and presents its Profile-wide components', () =>
  settingsFixture(async ({ render, send, button, menu, type, doc }) => {
    await render('workspace-a');
    expect(button('MCP')).toBeUndefined();
    expect(button('技能')).toBeUndefined();
    await press(button('插件'));
    expect(settingsTab(doc, '插件').getAttribute('aria-selected')).toBe('true');
    expect(
      [...doc.querySelectorAll('[aria-label="插件分类"] button')].map((entry) => entry.textContent),
    ).toEqual(['插件', 'MCP', '技能']);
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
    await press(settingsTab(doc, '插件'));
    const row = button('管理插件 modern-web-guidance');
    expect(row.querySelector('strong')?.textContent).toBe('modern-web-guidance');
    await press(row);
    expect(editor.querySelector('h2')?.textContent).toBe('modern-web-guidance');
    expect(doc.activeElement).toBe(editor.querySelector('h2'));
    expect(editor.querySelector('[role="switch"]')).toBeNull();
    await press(button('移除插件', editor));
    expect(send.at(-1)).toMatchObject({
      method: 'settings.plugins.remove',
      pluginId: 'package',
      keepData: false,
    });
    expect(editor.childElementCount).toBe(0);
    expect(doc.querySelector('[aria-label="已安装插件"]')).toBeNull();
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
    expect(button('技能').getAttribute('aria-selected')).toBe('true');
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
      await press(button('管理插件 modern-web-guidance'));
      expect(doc.querySelector('.settings-editor-panel [role="switch"]')).toBeNull();
      await render('workspace-b');
      expect(button('管理插件 modern-web-guidance')).toBeDefined();
    },
    (input) =>
      input.method === 'settings.plugins.inspect' && ++inspecting === 1
        ? delayed.promise
        : Promise.resolve(undefined),
  );
});

test('adding MCP from skills opens only the MCP form and preserves its Profile-scoped draft', () =>
  settingsFixture(
    async ({ render, button, menu, doc, send }) => {
      await render('workspace-a');
      await press(button('插件'));
      await press(settingsTab(doc, '技能'));
      await menu('添加自定义 MCP');
      expect(send.filter(({ method }) => method === 'settings.plugins.skill.register')).toEqual([]);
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
      expect(button('MCP').getAttribute('aria-selected')).toBe('true');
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
      await press(button('插件'));
      await press(button('管理插件 modern-web-guidance'));
      expect(button('恢复上一版本')).toBeUndefined();
      expect(button('回退版本')).toBeDefined();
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
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(1);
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
    async ({ render, send, button, menu, type, doc }) => {
      await render('workspace-a', 'session-a');
      await press(button('插件'));
      await menu('从 GitHub 添加插件');
      const editor = doc.querySelector('.settings-editor-panel')!;
      await type(repo);
      await press(button('检查仓库', editor));
      expect(editor.textContent).toContain('添加后可在插件详情连接 MCP');
      await press(button('添加插件', editor));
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
    async ({ render, send, button }) => {
      await render('workspace-a');
      await press(button('插件'));
      await press(button('MCP'));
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
      await press(button('MCP'));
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
      await press(button('插件'));
      await press(button('MCP'));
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
      const dispatched = send.filter(({ method }) => method === 'settings.plugins.mcp.credential');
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
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(0);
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
      await press(button('插件'));
      await press(button('MCP'));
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
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(0);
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
      await press(button('插件'));
      await press(button('MCP'));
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
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(0);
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
      await press(button('插件'));
      await press(button('MCP'));
      await press(button('管理 Docs（来自 modern-web-guidance）'));
      const field = (name: string) => doc.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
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
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(0);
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
      await press(button('插件'));
      await press(button('MCP'));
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
      expect(send.filter(({ method }) => method === 'settings.plugins.mcp.submit')).toHaveLength(0);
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
      await press(button('插件'));
      await press(button('MCP'));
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
      await press(button('插件'));
      await press(button('MCP'));
      await press(button('管理 Docs（来自 modern-web-guidance）'));
      expect(doc.body.textContent).toContain('打开一条会话后，即可连接本地 STDIO 服务。');
      await render('workspace-a', 'pending-approval');
      expect(doc.querySelector('.plugin-settings-mcp-controls code')?.textContent).toBe(launch);
      expect(button('登录')).toBeUndefined();
      await press(button('连接 MCP'));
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
