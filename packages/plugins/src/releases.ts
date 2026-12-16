export type MarketplaceAppRelease = {
  version: string;
  endpoint: string;
  bearer?: true;
  // A read-only receipt for this same declaration in the initial desktop preview.
  previewRevision?: string;
};
export const tencentDocsMcpEndpoint = 'https://docs.qq.com/openapi/mcp';

// Stable installation identities only. The host resolves the wire destination
// after checking the installation and pinning its credential revision.
export const knowledgeEndpoints = {
  memos: 'https://memos.kite.invalid/mcp',
  joplin: 'https://joplin.kite.invalid/mcp',
  siyuan: 'https://siyuan.kite.invalid/mcp',
  zotero: 'https://zotero.kite.invalid/mcp',
} as const;
export type KnowledgeApp = keyof typeof knowledgeEndpoints;
export function knowledgeBinding(entryId: string | undefined, endpoint: string) {
  const app = (Object.keys(knowledgeEndpoints) as KnowledgeApp[]).find(
    (key) => entryId === 'kite-apps:' + key && endpoint === knowledgeEndpoints[key],
  );
  return app ? { knowledgeApp: app } : {};
}

export const obsidianMcpEndpoint = 'https://127.0.0.1:27124/mcp/';
export const yuqueApiEndpoint = 'https://www.yuque.com/api/v2';

type MarketplaceApp = {
  id: string;
  releases: readonly [MarketplaceAppRelease, ...MarketplaceAppRelease[]];
};

// Versions identify Kite's connection declarations. Keep earlier releases for installed records.
export const pluginApps: readonly MarketplaceApp[] = [
  ...Object.entries(knowledgeEndpoints).map(
    ([id, endpoint]): MarketplaceApp => ({
      id,
      releases: [{ version: '0.1.0', endpoint, bearer: true }],
    }),
  ),
  {
    id: 'obsidian',
    releases: [{ version: '0.1.0', endpoint: obsidianMcpEndpoint, bearer: true }],
  },
  { id: 'yuque', releases: [{ version: '0.1.0', endpoint: yuqueApiEndpoint, bearer: true }] },
  { id: 'gaoding', releases: [{ version: '0.1.0', endpoint: 'https://www.gaoding.com/mcp' }] },
  { id: 'pixso', releases: [{ version: '0.1.0', endpoint: 'https://pixso.cn/mcp' }] },
  { id: 'modao', releases: [{ version: '0.1.0', endpoint: 'https://modao.cc/a2-mcp/api' }] },
  {
    id: 'hugging-face',
    releases: [{ version: '0.1.0', endpoint: 'https://huggingface.co/mcp', bearer: true }],
  },
  {
    id: 'intercom',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.intercom.com/mcp' }],
  },
  {
    id: 'intercom-eu',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.eu.intercom.com/mcp' }],
  },
  {
    id: 'tencent-docs',
    releases: [{ version: '0.1.0', endpoint: tencentDocsMcpEndpoint }],
  },
  {
    id: 'gitbook',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.gitbook.com/mcp' }],
  },
  {
    id: 'pandadoc',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.pandadoc.com/v1/mcp' }],
  },
  {
    id: 'buffer',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.buffer.com/mcp' }],
  },
  {
    id: 'context7',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.context7.com/mcp', bearer: true }],
  },
  {
    id: 'zread',
    releases: [
      { version: '0.1.0', endpoint: 'https://open.bigmodel.cn/api/mcp/zread/mcp', bearer: true },
    ],
  },
  {
    id: 'exa',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.exa.ai/mcp', bearer: true }],
  },
  {
    id: 'bailian-search',
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://dashscope.aliyuncs.com/api/v1/mcps/WebSearch/mcp',
        bearer: true,
      },
    ],
  },
  {
    id: 'feishu',
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://mcp.feishu.cn/mcp',
        previewRevision: 'b43453c84dbdfbfcb495803b12e9dcb201947e56',
      },
    ],
  },
  {
    id: 'linear',
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://mcp.linear.app/mcp',
        previewRevision: '084d9882388d3afc1282a07488c02cd7e6028c30',
      },
    ],
  },
  {
    id: 'todoist',
    releases: [{ version: '0.1.0', endpoint: 'https://ai.todoist.net/mcp' }],
  },
  {
    id: 'notion',
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://mcp.notion.com/mcp',
        previewRevision: 'a6004a514b641dc517c2e88aaff0e95b8758c7de',
      },
    ],
  },
  {
    id: 'github',
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://api.githubcopilot.com/mcp/',
        bearer: true,
        previewRevision: '7985d7e7a0358c6383587d288dca157cf6c71734',
      },
    ],
  },
  {
    id: 'firecrawl',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.firecrawl.dev/v2/mcp', bearer: true }],
  },
  {
    id: 'gitee',
    releases: [{ version: '0.1.0', endpoint: 'https://api.gitee.com/mcp', bearer: true }],
  },
  {
    id: 'zhipu-search',
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',
        bearer: true,
      },
    ],
  },
  {
    id: 'zhihu',
    releases: [
      { version: '0.1.0', endpoint: 'https://developer.zhihu.com/api/mcp/v1', bearer: true },
    ],
  },
  {
    id: 'tavily',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.tavily.com/mcp/', bearer: true }],
  },
  {
    id: 'perplexity',
    releases: [{ version: '0.1.0', endpoint: 'https://api.perplexity.ai/mcp', bearer: true }],
  },
  {
    id: 'guance-hangzhou',
    releases: [{ version: '0.1.0', endpoint: 'https://owl-mcp.guance.com/mcp', bearer: true }],
  },
  {
    id: 'cloudbase-cn',
    releases: [{ version: '0.1.0', endpoint: 'https://tcb-api.cloud.tencent.com/mcp/v1' }],
  },
  {
    id: 'yunxiao',
    releases: [{ version: '0.1.0', endpoint: 'https://openapi-rdc.aliyuncs.com/ai/mcp' }],
  },
  {
    id: 'maxcompute-cn',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.maxcompute.aliyun.com/mcp' }],
  },
  {
    id: 'atlassian',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.atlassian.com/v2/mcp' }],
  },
  {
    id: 'clickup',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.clickup.com/mcp' }],
  },
  {
    id: 'monday',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.monday.com/mcp' }],
  },
  {
    id: 'gitlab',
    releases: [{ version: '0.1.0', endpoint: 'https://gitlab.com/api/v4/mcp' }],
  },
  {
    id: 'render',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.render.com/mcp', bearer: true }],
  },
  {
    id: 'sentry',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.sentry.dev/mcp' }],
  },
  {
    id: 'cloudflare',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.cloudflare.com/mcp' }],
  },
  {
    id: 'posthog',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.posthog.com/mcp' }],
  },
  {
    id: 'airtable',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.airtable.com/mcp' }],
  },
  {
    id: 'miro',
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.miro.com/' }],
  },
];

// Keep the instance and its token in one atomic vault revision. The URL cannot
// contain a separator, credentials, a query, or a fragment.
export function memosEndpoint(value: string) {
  if (!/^https:\/\/[^/?#@|\\\s]+(?:\/[^?#|\\\s]*)?$/iu.test(value)) return;
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      ['metadata.google.internal', 'instance-data.ec2.internal', 'localhost'].includes(
        url.hostname.replace(/\.$/, ''),
      )
    )
      return;
    if (url.pathname === '/') url.pathname = '/mcp';
    if (!url.pathname.endsWith('/mcp')) return;
    return url.href;
  } catch {
    return;
  }
}
export function memosCredential(secret: string) {
  const i = secret.indexOf('|');
  if (i < 1 || secret.length > 4096 || !/^[!-~]+$/.test(secret)) return;
  const endpoint = memosEndpoint(secret.slice(0, i));
  const token = secret.slice(i + 1);
  return endpoint && token ? { endpoint, token } : undefined;
}
export const zoteroLocalGrant = 'zotero-local-access';
