import type { MarketplaceEntry, MarketplaceSnapshot } from './agent-marketplace-types';

const registryUrl = 'https://registry.modelcontextprotocol.io';

function gitEntry(
  sourceId: string,
  name: string,
  displayName: string,
  repository: string,
  path: string,
  commit: string,
  ref: string,
  category: string,
): MarketplaceEntry {
  return {
    id: `${sourceId}:${name}`,
    sourceId,
    upstreamId: name,
    name,
    displayName,
    repository,
    category,
    kind: 'package',
    compatibility: 'unknown',
    distribution: { type: 'git', repository, path, commit, ref },
  };
}

// Selected browse metadata. A first refresh replaces the bundled entries with
// the complete, validated upstream catalog.
export const bundledMarketplaceSnapshots: readonly MarketplaceSnapshot[] = [
  {
    sourceId: 'claude',
    indexPath: '.claude-plugin/marketplace.json',
    entries: [
      gitEntry(
        'claude',
        'adobe-for-creativity',
        'Adobe for Creativity',
        'https://github.com/adobe/skills',
        'plugins/creative-cloud/adobe-for-creativity',
        '0f487c9b1b98d8e62dfc80ee4d28b29f5471261f',
        'main',
        'design',
      ),
    ],
  },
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
