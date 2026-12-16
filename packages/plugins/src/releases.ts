import { appConnectionConfig, hasAppCredential, standardMcpApps } from './catalogue/standard-mcp';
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
export const pluginApps: readonly MarketplaceApp[] = standardMcpApps.map((app): MarketplaceApp => {
  const release = (item: MarketplaceAppRelease): MarketplaceAppRelease => ({
    ...item,
    ...(hasAppCredential(app) && app.adapter !== 'tencentDocs' && { bearer: true as const }),
  });
  return {
    id: app.id,
    releases: [release(app.releases[0]), ...app.releases.slice(1).map(release)],
  };
});
export {
  appConnectionConfig,
  type McpAuthMode,
  type McpConnectionConfig,
} from './catalogue/standard-mcp';
export function appBinding(entryId: string | undefined, endpoint: string) {
  const config = appConnectionConfig(entryId, endpoint);
  const adapter = config?.adapter;
  return {
    ...(config && { connectionConfig: config }),
    ...(config?.authentication === 'auto' && { automatic: true as const }),
    ...(adapter === 'tencentDocs' && { tencentDocsAuthorization: true as const }),
    ...(adapter === 'obsidian' && { obsidianLocal: true as const }),
    ...(adapter === 'yuque' && { yuqueReadOnlyAdapter: true as const }),
    ...knowledgeBinding(entryId, endpoint),
  };
}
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
export function memosCredential(
  secret: string,
): { endpoint: string; token: string; certificate?: string } | undefined {
  if (secret.startsWith('tls:')) {
    const split = secret.indexOf('|');
    const certificate = secret.slice(4, split);
    const inner = secret.slice(split + 1);
    if (
      secret.length > 4096 ||
      split < 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(certificate) ||
      !inner.startsWith('https://')
    )
      return;
    const parsed = memosCredential(inner);
    return parsed ? { ...parsed, certificate } : undefined;
  }

  const i = secret.indexOf('|');
  if (i < 1 || secret.length > 4096 || !/^[!-~]+$/.test(secret)) return;
  const endpoint = memosEndpoint(secret.slice(0, i));
  const token = secret.slice(i + 1);
  return endpoint && token ? { endpoint, token } : undefined;
}
export const zoteroLocalGrant = 'zotero-local-access';

// Only the user-entered local port may vary. Never pass a user-supplied host
// through DNS under the built-in app's loopback permission.
export function obsidianEndpoint(value: string) {
  const match =
    /^(https?):\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([0-9]{1,5})(?:\/|\/mcp\/?)?$/i.exec(
      value.trim(),
    );
  if (!match || Number(match[2]) < 1024 || Number(match[2]) > 65535) return;
  const url = new URL(value.trim());
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url.origin + '/mcp/';
}

export function obsidianCredential(
  secret: string,
): { endpoint: string; token: string; certificate?: string } | undefined {
  if (secret.startsWith('obsidian:tls:')) {
    const split = secret.indexOf('|');
    const certificate = secret.slice(13, split);
    const inner = secret.slice(split + 1);
    if (
      secret.length > 4096 ||
      split < 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(certificate) ||
      !inner.startsWith('obsidian:https://')
    )
      return;
    const parsed = obsidianCredential(inner);
    return parsed ? { ...parsed, certificate } : undefined;
  }

  if (!/^[!-~]{1,4096}$/.test(secret)) return;
  // Existing keys were granted for HTTPS only. Automatic discovery requires
  // an explicit submission from the new form.
  if (!secret.startsWith('obsidian:')) return { endpoint: obsidianMcpEndpoint, token: secret };
  const split = secret.indexOf('|');
  if (split < 0 || split === secret.length - 1) return;
  const address = secret.slice('obsidian:'.length, split);
  const endpoint = address === 'auto' ? address : obsidianEndpoint(address);
  return endpoint ? { endpoint, token: secret.slice(split + 1) } : undefined;
}
