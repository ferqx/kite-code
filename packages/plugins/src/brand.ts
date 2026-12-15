/** Only declared app and guide namespaces may resolve a brand mark. */
const bundled = new Set([
  'yuque',
  'zhihu',
  'gaoding',
  'pixso',
  'modao',
  'yunxiao',
  'maxcompute-cn',
  'guance-hangzhou',
  'cloudbase-cn',
  'zread',
  'zhipu-search',
  'feishu',
  'buffer',
  'tencent-docs',
  'firecrawl',
  'tavily',
  'context7',
  'exa',
  'github',
  'gitbook',
  'pandadoc',
  'gitee',
  'perplexity',
  'notion',
  'todoist',
  'linear',
  'atlassian',
  'clickup',
  'monday',
  'gitlab',
  'render',
  'sentry',
  'cloudflare',
  'posthog',
  'airtable',
  'miro',
  'intercom',
  'hugging-face',
]);
const guide = new Map([
  ['gamma', 'gamma'],
  ['datadog', 'datadog'],
  ['canva', 'canva'],
  ['baidu-maps', 'baidu-maps'],
  ['amap', 'amap'],
  ['yuque', 'yuque'],
  ['dingtalk', 'dingtalk'],
  ['wecom', 'wecom'],
  ['stripe', 'stripe'],
  ['aliyun-openapi', 'alibabacloud'],
  ['volcengine', 'volcengine'],
  ['slack', 'slack'],
  ['google-drive', 'google-drive'],
  ['google-calendar', 'google-calendar'],
  ['gmail', 'google-gmail'],
  ['google-docs', 'google-docs'],
  ['google-sheets', 'google-sheets'],
  ['asana', 'asana'],
  ['figma', 'figma'],
  ['vercel', 'vercel'],
  ['supabase', 'supabase'],
  ['wps-365', 'wps-office'],
]);

export function pluginBrandIdentity(id: string) {
  if (id.startsWith('guide:')) return guide.get(id.slice('guide:'.length));
  if (!id.startsWith('kite-apps:')) return undefined;
  const app = id.slice('kite-apps:'.length);
  if (app === 'bailian-search') return 'alibabacloud';
  if (app === 'intercom-eu') return 'intercom';
  return bundled.has(app) ? app : undefined;
}
