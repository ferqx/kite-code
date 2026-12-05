import { z } from 'zod';

const identifier = z.string().min(1).max(300);
const brief = z.string().min(1).max(300);
const link = z.string().min(1).max(2048);
const commit = z.string().regex(/^[a-f0-9]{40}$/u);
const sourceId = z.string().regex(/^[a-z0-9-]{1,80}$/u);

export const marketplaceSourceSchema = z.object({
  id: sourceId,
  name: brief,
  type: z.enum(['codex', 'claude', 'mcp-registry', 'clawhub', 'skills-sh']),
  location: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('git'),
      uri: link,
      ref: identifier.optional(),
      indexPath: z.string().min(1).max(1024).optional(),
    }),
    z.object({ kind: z.literal('http'), uri: link }),
  ]),
  enabled: z.boolean(),
  builtin: z.boolean(),
  lastSyncedAt: z.number().int().nonnegative().optional(),
  revision: commit.optional(),
});

const distro = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('clawhub'),
    owner: identifier,
    slug: identifier,
    version: identifier.optional(),
  }),
  z.object({
    type: z.literal('skills-sh'),
    repository: identifier,
    skillName: identifier,
    commit: commit.optional(),
  }),
  z.object({
    type: z.literal('git'),
    repository: link,
    ref: identifier.optional(),
    commit: commit.optional(),
    path: z.string().min(1).max(1024).optional(),
  }),
  z.object({
    type: z.literal('mcp-registry'),
    registryUrl: link,
    serverName: identifier,
    version: identifier,
  }),
  z.object({ type: z.literal('unsupported'), reason: brief }),
]);

export const marketplaceEntrySchema = z.object({
  id: z.string().min(1).max(381),
  sourceId,
  upstreamId: identifier,
  name: brief,
  displayName: brief.optional(),
  description: z.string().min(1).max(1000).optional(),
  version: identifier.optional(),
  author: brief.optional(),
  homepage: link.optional(),
  repository: link.optional(),
  category: brief.optional(),
  categories: z.array(brief).max(32).optional(),
  tags: z.array(brief).max(16).optional(),
  previousUpstreamIds: z.array(identifier).max(32).optional(),
  kind: z.enum(['package', 'virtual']),
  distribution: distro,
  componentTypes: z
    .array(z.enum(['skill', 'mcp', 'extension']))
    .max(3)
    .optional(),
  compatibility: z.enum(['compatible', 'partial', 'unsupported', 'unknown']),
});

export type MarketplaceSource = z.infer<typeof marketplaceSourceSchema>;
export type MarketplaceEntry = z.infer<typeof marketplaceEntrySchema>;
export type PluginDistribution = MarketplaceEntry['distribution'];
export type MarketplaceSnapshot = {
  nextCursor?: string;
  sourceId: string;
  entries: MarketplaceEntry[];
  syncedAt?: number;
  revision?: string;
  indexPath?: string;
};
export type MarketplaceCatalogue = {
  sources: MarketplaceSource[];
  entries: MarketplaceEntry[];
  failures: Array<{ sourceId: string; code: string }>;
};
export type MarketplaceComponent = {
  name: string;
  status: 'supported' | 'unsupported' | 'configuration' | 'unknown';
  description?: string;
  reason?: string;
};
export type MarketplaceEntryDetail = {
  listingUrl?: string;
  entryId: string;
  author?: string;
  components?: { mcp: MarketplaceComponent[]; skills: MarketplaceComponent[]; partial?: boolean };
  examples?: string[];
  name: string;
  version?: string;
  registryVersions?: string[];
  description?: string;
  componentTypes?: MarketplaceEntry['componentTypes'];
};
export type MarketplaceResolvedEntry = {
  entry: MarketplaceEntry;
  claudeEntry?: Record<string, unknown>;
  registryServer?: Record<string, unknown>;
};
