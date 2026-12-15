import type { NetworkPolicy } from './network-policy';
import { createWordPressConnector, type WordPressConnectorOptions } from './wordpress-connector';
import { createWordPressPublicFetch } from './wordpress-public-network';

/** Paired Host must derive the IDs from its current authenticated profile and
 * provide a consumer backed by the existing approval owner. No default consent. */
export function createWordPressHostConnector(
  options: Omit<WordPressConnectorOptions, 'fetchPublic'> & {
    readonly networkPolicy?: () => Promise<NetworkPolicy>;
  },
) {
  const { networkPolicy, ...connector } = options;
  return createWordPressConnector({
    ...connector,
    fetchPublic: createWordPressPublicFetch({ networkPolicy }),
  });
}
