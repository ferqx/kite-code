import { expect, test } from 'bun:test';
import { appCategoryLabels, appConnectionGuides, apps, matchesAppCategory } from '@kite-ai/plugins';
import { pluginBrandIdentity } from '@kite-ai/plugins/brand';
import {
  bundledAppVersions,
  publicAppEndpoint,
  resolveMarketplaceApp,
} from '../../../service/src/agent-marketplace-apps';

test('the application directory covers both ecosystems without advertising guides as installs', () => {
  expect(apps.map((app) => app.entryId).sort()).toEqual(Object.keys(bundledAppVersions).sort());
  expect(new Set(apps.map((app) => app.ecosystem))).toEqual(new Set(['china', 'global']));
  expect(new Set(appConnectionGuides.map((guide) => guide.ecosystem))).toEqual(
    new Set(['china', 'global']),
  );
  expect(new Set(appConnectionGuides.map((guide) => guide.id)).size).toBe(
    appConnectionGuides.length,
  );
  for (const guide of appConnectionGuides) {
    expect(bundledAppVersions[`kite-apps:${guide.id}`]).toBeUndefined();
    const url = new URL(guide.url);
    expect(url.protocol).toBe('https:');
    expect(url.username || url.password).toBe('');
    expect(appCategoryLabels[guide.category]).toBeDefined();
  }
  expect(matchesAppCategory('development', 'kite-apps:yunxiao')).toBe(true);
  expect(matchesAppCategory('maps', 'kite-apps:yunxiao')).toBe(false);
  expect(matchesAppCategory('custom')).toBe(true);
  expect(matchesAppCategory('custom', 'kite-apps:yunxiao')).toBe(false);
});

test('shared plugin identities use known marks and never infer a brand from a custom ID', () => {
  expect(pluginBrandIdentity('kite-apps:yuque')).toBe('yuque');
  expect(publicAppEndpoint('kite-apps:obsidian')).toBeUndefined();
  expect(pluginBrandIdentity('kite-apps:gitlab')).toBe('gitlab');
  expect(pluginBrandIdentity('kite-apps:todoist')).toBe('todoist');
  expect(pluginBrandIdentity('kite-apps:render')).toBe('render');
  expect(pluginBrandIdentity('kite-apps:gitee')).toBe('gitee');
  expect(pluginBrandIdentity('kite-apps:perplexity')).toBe('perplexity');
  expect(pluginBrandIdentity('guide:figma')).toBe('figma');
  for (const id of ['google-drive', 'google-calendar', 'gmail']) {
    expect(pluginBrandIdentity(`guide:${id}`)).toBe(id === 'gmail' ? 'google-gmail' : id);
  }
  for (const [id, services] of [
    ['google-drive', ['drive', 'docs', 'sheets']],
    ['google-calendar', ['calendar']],
    ['gmail', ['gmail']],
  ] as const) {
    expect(
      appConnectionGuides
        .find((guide) => guide.id === id)
        ?.googleServices?.map(({ service }) => service),
    ).toEqual([...services]);
  }
  for (const id of ['google-workspace', 'google-docs', 'google-sheets'])
    expect(appConnectionGuides.some((guide) => guide.id === id)).toBe(false);
  expect(pluginBrandIdentity('custom-gitlab')).toBeUndefined();
  expect(pluginBrandIdentity('figma')).toBeUndefined();
  expect(pluginBrandIdentity('guide:dingtalk')).toBe('dingtalk');
  expect(pluginBrandIdentity('kite-apps:dingtalk')).toBeUndefined();
});

test('new app credentials remain bound to their own documented HTTPS MCP endpoints', () => {
  const expected = [
    ['hugging-face', 'https://huggingface.co/mcp', 'Hugging Face 细粒度只读令牌', 'development'],
    ['gitee', 'https://api.gitee.com/mcp', 'Gitee 私人令牌', 'development'],
    ['firecrawl', 'https://mcp.firecrawl.dev/v2/mcp', 'API Key', 'research'],
    [
      'zhipu-search',
      'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',
      'GLM Coding Plan API Key',
      'research',
    ],
    [
      'guance-hangzhou',
      'https://owl-mcp.guance.com/mcp',
      '观测云 API Key（杭州）',
      'infrastructure',
    ],
    ['render', 'https://mcp.render.com/mcp', 'Render 工作空间 API Key', 'infrastructure'],
    ['zhihu', 'https://developer.zhihu.com/api/mcp/v1', '知乎 Access Secret', 'research'],
    ['tavily', 'https://mcp.tavily.com/mcp/', 'Tavily API Key', 'research'],
    ['perplexity', 'https://api.perplexity.ai/mcp', 'API Key', 'research'],
    ['exa', 'https://mcp.exa.ai/mcp', 'Exa API Key', 'research'],
    [
      'zread',
      'https://open.bigmodel.cn/api/mcp/zread/mcp',
      'GLM Coding Plan API Key',
      'development',
    ],
    [
      'bailian-search',
      'https://dashscope.aliyuncs.com/api/v1/mcps/WebSearch/mcp',
      '阿里云百炼 API Key',
      'research',
    ],
  ] as const;
  for (const [id, endpoint, label, category] of expected) {
    const entryId = `kite-apps:${id}`;
    const app = apps.find((app) => app.entryId === entryId);
    expect(app?.personalToken).toBe(true);
    expect(app?.credentialGuide?.label).toBe(label);
    expect(app?.category).toBe(category);
    const inspection = resolveMarketplaceApp(entryId);
    expect(inspection.mcp[0]?.endpoint).toBe(endpoint);
    expect(inspection.mcp[0]?.registryCredential).toBe('authorization');
  }
});

test('Todoist is a fixed browser OAuth preset, not a personal-token setup', () => {
  const app = apps.find(({ entryId }) => entryId === 'kite-apps:todoist');
  expect(app?.category).toBe('projects');
  expect(app?.description).toContain('读写权限');
  expect(app?.credentialGuide).toBeUndefined();
  const inspection = resolveMarketplaceApp('kite-apps:todoist');
  expect(inspection.mcp[0]?.endpoint).toBe('https://ai.todoist.net/mcp');
  expect(inspection.mcp[0]?.registryCredential).toBeUndefined();
});

test('office presets use declared OAuth endpoints without requesting personal tokens', () => {
  for (const [id, category, endpoint] of [
    ['context7', 'development', 'https://mcp.context7.com/mcp/oauth'],
    ['gitbook', 'knowledge', 'https://mcp.gitbook.com/mcp'],
    ['pandadoc', 'knowledge', 'https://mcp.pandadoc.com/v1/mcp'],
    ['buffer', 'design', 'https://mcp.buffer.com/mcp'],
    ['pixso', 'design', 'https://pixso.cn/mcp'],
    ['modao', 'design', 'https://modao.cc/a2-mcp/api'],
  ] as const) {
    const entryId = `kite-apps:${id}`;
    const app = apps.find((entry) => entry.entryId === entryId);
    expect(app?.category).toBe(category);
    expect(app?.credentialGuide).toBeUndefined();
    expect(resolveMarketplaceApp(entryId).mcp[0]).toMatchObject({ endpoint });
    expect(resolveMarketplaceApp(entryId).mcp[0]?.registryCredential).toBeUndefined();
  }
});

test('Context7 keeps its historical token release separate from browser OAuth', () => {
  const entryId = 'kite-apps:context7';
  expect(bundledAppVersions[entryId]).toBe('0.2.0');
  expect(resolveMarketplaceApp(entryId, '0.1.0').mcp[0]).toMatchObject({
    endpoint: 'https://mcp.context7.com/mcp',
    registryCredential: 'authorization',
  });
  expect(apps.find((item) => item.entryId === entryId)?.personalToken).toBeUndefined();
});

test('retired Yunxiao preserves exactly the former installation declaration', () => {
  const app = apps.find(({ entryId }) => entryId === 'kite-apps:yunxiao');
  expect(app?.description).toContain('云效账号的现有权限，不限于只读');
  expect(app?.retired).toBe(true);
  expect(publicAppEndpoint('kite-apps:yunxiao')).toBeUndefined();
  expect(app?.credentialGuide).toBeUndefined();
  const inspection = resolveMarketplaceApp('kite-apps:yunxiao');
  expect(inspection.mcp[0]?.endpoint).toBe('https://openapi-rdc.aliyuncs.com/ai/mcp');
  expect(inspection.mcp[0]?.registryCredential).toBeUndefined();
});

test('Intercom browser authorization stays pinned to the selected region', () => {
  for (const [id, endpoint] of [
    ['intercom', 'https://mcp.intercom.com/mcp'],
    ['intercom-eu', 'https://mcp.eu.intercom.com/mcp'],
  ] as const) {
    const entryId = `kite-apps:${id}`;
    expect(pluginBrandIdentity(entryId)).toBe('intercom');
    expect(apps.find((app) => app.entryId === entryId)?.retired).toBe(true);
    expect(publicAppEndpoint(entryId)).toBeUndefined();
    expect(resolveMarketplaceApp(entryId).mcp[0]).toMatchObject({ endpoint });
    expect(resolveMarketplaceApp(entryId).mcp[0]?.registryCredential).toBeUndefined();
  }
});

test('retired CloudBase retains its existing installed identity and stops public discovery', () => {
  const entryId = 'kite-apps:cloudbase-cn';
  expect(apps.find((entry) => entry.entryId === entryId)?.retired).toBe(true);
  expect(publicAppEndpoint(entryId)).toBeUndefined();
  expect(resolveMarketplaceApp(entryId).mcp[0]?.endpoint).toBe(
    'https://tcb-api.cloud.tencent.com/mcp/v1',
  );
});

test('retired apps are not discoverable but keep installed release identities', () => {
  for (const [id, endpoint] of [
    ['bailian-search', 'https://dashscope.aliyuncs.com/api/v1/mcps/WebSearch/mcp'],
    ['gaoding', 'https://www.gaoding.com/mcp'],
    ['zread', 'https://open.bigmodel.cn/api/mcp/zread/mcp'],
    ['guance-hangzhou', 'https://owl-mcp.guance.com/mcp'],
  ] as const) {
    const entryId = `kite-apps:${id}`;
    expect(apps.find((entry) => entry.entryId === entryId)?.retired).toBe(true);
    expect(publicAppEndpoint(entryId)).toBeUndefined();
    expect(resolveMarketplaceApp(entryId).mcp[0]?.endpoint).toBe(endpoint);
  }
});

test('app forms expose no public tools before the user supplies the endpoint', () => {
  const presets = apps.filter((app) => app.connectionForm);
  expect(presets).toHaveLength(7);
  for (const app of presets) {
    expect(publicAppEndpoint(app.entryId)).toBeUndefined();
    expect(resolveMarketplaceApp(app.entryId).mcp[0]?.registryCredential).toBe('authorization');
    expect(app.personalToken).toBeTrue();
  }
});
