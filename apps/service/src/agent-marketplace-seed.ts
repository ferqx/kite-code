import type { MarketplaceSnapshot } from './agent-marketplace-types';

const registryUrl = 'https://registry.modelcontextprotocol.io';

// A first refresh replaces the bundled browse entry with the validated registry catalogue.
export const bundledMarketplaceSnapshots: readonly MarketplaceSnapshot[] = [
  {
    sourceId: 'mcp-registry',
    entries: [
      {
        id: 'mcp-registry:io.github.upstash/context7',
        sourceId: 'mcp-registry',
        upstreamId: 'io.github.upstash/context7',
        name: 'context7',
        displayName: 'Context7',
        version: '4.4.4',
        repository: 'https://github.com/upstash/context7',
        kind: 'virtual',
        componentTypes: ['mcp'],
        compatibility: 'unknown',
        distribution: {
          type: 'mcp-registry',
          registryUrl,
          serverName: 'io.github.upstash/context7',
          version: '4.4.4',
        },
      },
    ],
  },
];
