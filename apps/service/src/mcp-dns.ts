import { defaultWebDns, isFakeIpAnswer, resolveDefaultWebDns } from '@kite-ai/agent/web-fetch';
import { type NetworkPolicy, proxyForNetworkPolicy } from './network-routing';

// Callers still validate the whole answer against their destination policy before pinning.
export async function recoverMcpDns<T extends { address: string; family: number }>(
  hostname: string,
  addresses: readonly T[],
  signal: AbortSignal,
  loadPolicy: () => Promise<NetworkPolicy | undefined>,
  query = resolveDefaultWebDns,
) {
  if (!isFakeIpAnswer(hostname, addresses)) return addresses;
  signal.throwIfAborted();
  const gateway = proxyForNetworkPolicy(await loadPolicy(), new URL(defaultWebDns.url));
  signal.throwIfAborted();
  return query(hostname, signal, gateway ? { https: gateway } : undefined);
}
