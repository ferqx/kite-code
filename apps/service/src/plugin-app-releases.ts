export type MarketplaceAppRelease = {
  version: string;
  endpoint: string;
  bearer?: true;
  // A read-only receipt for this same declaration in the initial desktop preview.
  previewRevision?: string;
};
type MarketplaceApp = {
  id: string;
  releases: readonly [MarketplaceAppRelease, ...MarketplaceAppRelease[]];
};

// Versions identify Kite's connection declarations. Keep earlier releases for installed records.
export const pluginApps: readonly MarketplaceApp[] = [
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
];
