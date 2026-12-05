import raw from './marketplace/cline-catalog.json';
import type { SkillMarketplaceSelection } from './skill-marketplace-contract';

export const pluginWorkGroups = [
  ['development', '开发'],
  ['design', '创意'],
  ['content', '办公'],
  ['collaboration', '项目管理'],
  ['education', '教育'],
  ['research', '研究'],
  ['data', '数据'],
  ['law', '法律'],
  ['games', '游戏'],
] as const;
export const pluginWorkGroupsWithOther = [...pluginWorkGroups, ['other', '其他']] as const;
type Work = (typeof pluginWorkGroups)[number][0];

export type MarketCatalogLegal = {
  section: '案件' | '领域' | '通用';
  topic: string;
  tags: string[];
  jurisdictions: string[];
  uses: string[];
};

export type MarketCatalogStars = {
  count: number;
  scope: '来源仓库' | '项目仓库' | '技能发布仓库' | '技能合集仓库';
};
type MarketCatalogAction =
  | { kind: 'http'; name: string; url: string }
  | { kind: 'skill'; selection: SkillMarketplaceSelection };
export type MarketCatalogEntry = {
  id: string;
  kind: 'mcp' | 'skill' | 'plugin';
  work: Work;
  name: string;
  description: string;
  source: { name: string; url: string };
  action?: MarketCatalogAction;
  setupNote?: string;
  stars?: MarketCatalogStars;
  legal?: MarketCatalogLegal;
};

type RecordValue = Record<string, unknown>;
const record = (v: unknown): v is RecordValue =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
function boundedText(v: unknown, max: number) {
  return typeof v === 'string' && v.trim() && v.length <= max && !v.includes('\0')
    ? v.trim()
    : undefined;
}
function httpsUrl(input: unknown): string | undefined {
  const s = boundedText(input, 2048);
  if (!s) return;
  try {
    const u = new URL(s);
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      !u.hostname ||
      u.hostname === 'localhost' ||
      u.hostname.endsWith('.localhost') ||
      !u.hostname.includes('.') ||
      u.hostname.includes(':') ||
      /^[0-9.]+$/.test(u.hostname)
    )
      return;
    return u.href;
  } catch {
    return undefined;
  }
}

const workByTag: Record<string, Work> = {
  software: 'development',
  development: 'development',
  devtools: 'development',
  data: 'data',
  analytics: 'data',
  database: 'data',
  databases: 'data',
  finance: 'data',
  research: 'research',
  search: 'research',
  science: 'research',
  content: 'content',
  writing: 'content',
  docs: 'content',
  documents: 'content',
  design: 'design',
  media: 'design',
  creative: 'design',
  marketing: 'content',
  sales: 'collaboration',
  memory: 'development',
  security: 'development',
  collaboration: 'collaboration',
  productivity: 'collaboration',
  automation: 'collaboration',
  communication: 'collaboration',
  business: 'collaboration',
};

export function pluginWorkFromTag(tag: string): Work | undefined {
  return Object.hasOwn(workByTag, tag) ? workByTag[tag] : undefined;
}

function classify(tags: unknown): Work {
  if (!Array.isArray(tags)) return 'development';
  for (const tag of tags) {
    const work = typeof tag === 'string' ? pluginWorkFromTag(tag) : undefined;
    if (work) return work;
  }
  return 'development';
}

export function readClineCatalog(input: unknown): MarketCatalogEntry[] {
  if (
    !record(input) ||
    input.version !== 1 ||
    !Array.isArray(input.entries) ||
    input.entries.length > 5000
  )
    return [];
  const result: MarketCatalogEntry[] = [];
  const ids = new Set<string>();
  for (const raw of input.entries) {
    if (!record(raw)) continue;
    if (raw.type !== 'plugin') continue;
    const slug = boundedText(raw.id, 128);
    const name = boundedText(raw.name, 160);
    const description = boundedText(raw.tagline, 500) ?? boundedText(raw.description, 1500);
    if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug) || !name || !description) continue;
    const id = `cline:plugin:${slug}`;
    if (ids.has(id)) continue;
    ids.add(id);
    const author = record(raw.author) ? boundedText(raw.author.name, 160) : undefined;
    const sourceUrl =
      httpsUrl(raw.repo) ?? httpsUrl(raw.homepage) ?? 'https://github.com/cline/marketplace';
    result.push({
      id,
      kind: 'plugin',
      work: classify(raw.tags),
      name,
      description,
      source: { name: author ?? '查看来源', url: sourceUrl },
      setupNote: '此插件包暂不支持在 Kite 内直接添加。',
    });
  }
  return result;
}

export const clineCatalogEntries = readClineCatalog(raw);
