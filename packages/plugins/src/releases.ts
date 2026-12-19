import { appConnectionConfig, standardMcpApps } from './catalogue/standard-mcp';
export type MarketplaceAppRelease = {
  version: string;
  // A candidate is addressable for exact tests, not eligible for marketplace install/update.
  deferred?: true;
} & (
  | {
      endpoint: string;
      npm?: never;
      bearer?: true;
      // A read-only receipt for this same declaration in the initial desktop preview.
      previewRevision?: string;
    }
  | {
      endpoint?: never;
      bearer?: never;
      previewRevision?: never;
      npm: { identifier: string; version: string; secretEnvironment: readonly string[] };
    }
);
type MarketplaceApp = {
  id: string;
  releases: readonly [MarketplaceAppRelease, ...MarketplaceAppRelease[]];
};

// Versions identify Kite's connection declarations. Keep earlier releases for installed records.
export const pluginApps: readonly MarketplaceApp[] = standardMcpApps.map((app): MarketplaceApp => {
  const release = (item: (typeof app.releases)[number]): MarketplaceAppRelease => {
    const { authentication: specified, authorizationRoute: _route, ...original } = item;
    const authentication = specified ?? app.authentication;
    return original.npm || authentication === 'auto' || authentication === 'oauth'
      ? original
      : { ...original, bearer: true };
  };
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

  return {
    ...(config && { connectionConfig: config }),
    ...(config?.authentication === 'auto' && { automatic: true as const }),
  };
}

// Only explicit local URLs from an installed application's address field may use HTTP.
export function localAppAddress(url: URL) {
  return (url.hostname === '127.0.0.1' || url.hostname === '[::1]') && Number(url.port) >= 1024;
}

// Joplin reads its token from a query on the wire, not from the saved URL.
export function joplinMcpEndpoint(url: URL) {
  return (
    url.protocol === 'http:' &&
    localAppAddress(url) &&
    url.pathname === '/mcp' &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password
  );
}

export function appMcpAddress(value: string) {
  if (!/^https?:\/\//i.test(value) || /[\s\\|?#]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hostname.endsWith('.kite.invalid')) return;
    if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
    if (
      localAppAddress(url) &&
      !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+(?:\/|$)/i.test(value)
    )
      return;
    if (url.protocol !== 'https:' && !localAppAddress(url)) return;
    return url.href.length <= 2048 ? url.href : undefined;
  } catch {
    return undefined;
  }
}

// The address and credential share a single revision. The mode comes from the
// installed declaration and cannot be chosen by the submitted material.
export function appMcpMaterial(
  value: string,
  mode: import('./catalogue/standard-mcp').McpAuthMode,
) {
  const split = value.indexOf('|');
  if (split < 0 || value.length > 4096) return;
  const endpoint = appMcpAddress(value.slice(0, split));
  const key = value.slice(split + 1);
  if (!endpoint || (mode === 'none' ? !!key : !/^[!-~]+$/u.test(key))) return;
  if (mode === 'joplinToken' && !joplinMcpEndpoint(new URL(endpoint))) return;
  return { endpoint, key };
}
