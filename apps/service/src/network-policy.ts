import { readConfigurationFile } from '@kite-ai/agent/config';
import { type NetworkPolicy, resolveNetworkPolicy } from './network-routing';
import { systemWebProxy } from './web-fetch-proxy';

export * from './network-routing';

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
    Object.keys(network).some((key) => key !== 'proxy' && key !== 'webFetch') ||
    (network.proxy !== undefined && network.proxy !== 'system' && network.proxy !== 'direct')
  )
    throw new Error('network_proxy_mode_invalid');
  return resolveNetworkPolicy(network.proxy ?? 'system', systemProxy);
}
