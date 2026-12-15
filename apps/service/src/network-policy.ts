import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { readConfigurationFile } from '@kite-ai/agent/config';
import { systemWebProxy } from './web-fetch-proxy';

export type NetworkProxyMode = 'direct' | 'system';
export interface NetworkPolicy {
  readonly mode: NetworkProxyMode;
  readonly proxy: Awaited<ReturnType<typeof systemWebProxy>>;
  readonly digest: string;
}

/**
 * Resolve only an explicit user-owned policy. No environment inheritance or
 * direct fallback on failed system discovery; snapshots belong to one operation.
 */
export async function resolveNetworkPolicy(
  raw: unknown,
  systemProxy: typeof systemWebProxy = systemWebProxy,
): Promise<NetworkPolicy> {
  const mode = raw ?? 'direct';
  if (mode !== 'direct' && mode !== 'system') throw new Error('network_proxy_mode_invalid');
  const proxy = mode === 'system' ? { ...(await systemProxy()) } : {};
  return Object.freeze({
    mode,
    proxy: Object.freeze(proxy),
    digest: createHash('sha256').update(JSON.stringify({ mode, proxy })).digest('hex'),
  });
}

/** Called by the paired Desktop host with its user config path, never a project path. */
export async function readDesktopNetworkPolicy(
  userConfigPath: string,
  systemProxy: typeof systemWebProxy = systemWebProxy,
): Promise<NetworkPolicy> {
  const { network } = readConfigurationFile({
    path: userConfigPath,
    windowsPathPolicy: 'private',
  }).value;
  if (network === undefined) return resolveNetworkPolicy('system', systemProxy);
  if (
    !network ||
    typeof network !== 'object' ||
    Array.isArray(network) ||
    Object.keys(network).some((key) => key !== 'proxy') ||
    (network.proxy !== undefined && network.proxy !== 'system' && network.proxy !== 'direct')
  )
    throw new Error('network_proxy_mode_invalid');
  return resolveNetworkPolicy(network.proxy ?? 'system', systemProxy);
}
/** Windows/macOS bypass entries also permit host wildcards and <local>. */
export function bypassed(target: URL, entries: string | undefined): boolean {
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  return (entries ?? '').split(/[;,\s]+/).some((raw) => {
    const entry = raw.toLowerCase();
    if (!entry) return false;
    if (entry === '*' || (entry === '<local>' && !/[.:]/.test(host))) return true;
    if (entry.includes('/')) {
      const [network, bits, rest] = entry.split('/');
      const family = isIP(host);
      if (!network || !bits || rest || (family !== 4 && family !== 6) || isIP(network) !== family)
        return false;
      const addressType = family === 4 ? 'ipv4' : 'ipv6';
      const block = new BlockList();
      try {
        block.addSubnet(network, Number(bits), addressType);
        return block.check(host, addressType);
      } catch {
        return false;
      }
    }
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry);
    if (!match || (match[2] && match[2] !== port)) return false;
    const name = match[1]!.replace(/^\[|\]$/g, '');
    if (name.startsWith('.')) return host === name.slice(1) || host.endsWith(name);
    const pattern = name
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp(`^${pattern}$`).test(host);
  });
}

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8);
loopback.addAddress('::1', 'ipv6');

/** One bypass interpretation for every Desktop caller. Local providers never leave the host. */
export function proxyForNetworkPolicy(policy: NetworkPolicy | undefined, target: URL) {
  if (!policy || policy.mode === 'direct') return;
  const host = target.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
  const family = isIP(host);
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    (family !== 0 && loopback.check(host, family === 4 ? 'ipv4' : 'ipv6')) ||
    bypassed(target, policy.proxy.noProxy)
  )
    return;
  return target.protocol === 'https:' ? policy.proxy.https : policy.proxy.http;
}
