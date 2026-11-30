import raw from './marketplace/cline-catalog.json';
import {
  isSkillMarketplaceSelection,
  type SkillMarketplaceSelection,
} from './skill-marketplace-contract';

type Work = 'research' | 'development' | 'content' | 'data' | 'design' | 'collaboration';
export type ClineCatalogAction =
  | { kind: 'http'; name: string; url: string }
  | { kind: 'skill'; selection: SkillMarketplaceSelection };
export type ClineCatalogEntry = {
  id: string;
  kind: 'mcp' | 'skill' | 'plugin';
  work: Work;
  name: string;
  description: string;
  source: { name: string; url: string };
  featured: boolean;
  action?: ClineCatalogAction;
  setupNote?: string;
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
function classify(tags: unknown): Work {
  if (!Array.isArray(tags)) return 'development';
  for (const tag of tags) {
    if (typeof tag === 'string' && Object.hasOwn(workByTag, tag)) {
      return workByTag[tag]!;
    }
  }
  return 'development';
}

export function readClineCatalog(input: unknown): ClineCatalogEntry[] {
  if (
    !record(input) ||
    input.version !== 1 ||
    !Array.isArray(input.entries) ||
    input.entries.length > 5000
  )
    return [];
  const result: ClineCatalogEntry[] = [];
  const ids = new Set<string>();
  for (const raw of input.entries) {
    if (!record(raw)) continue;
    const kind = raw.type;
    const slug = boundedText(raw.id, 128);
    const name = boundedText(raw.name, 160);
    const summary = boundedText(raw.tagline, 500) ?? boundedText(raw.description, 1500);
    // Keep upstream data intact and only remove catalog-specific onboarding copy for MCPs.
    const description =
      kind === 'mcp' ? summary?.replace(/^Connect Cline to /i, 'Connect to ') : summary;
    if (
      (kind !== 'mcp' && kind !== 'skill' && kind !== 'plugin') ||
      !slug ||
      !/^[a-z0-9][a-z0-9-]*$/.test(slug) ||
      !name ||
      !description
    )
      continue;
    const id = `cline:${kind}:${slug}`;
    if (ids.has(id)) continue;
    ids.add(id);
    const author = record(raw.author) ? boundedText(raw.author.name, 160) : undefined;
    const sourceUrl =
      httpsUrl(raw.repo) ?? httpsUrl(raw.homepage) ?? 'https://github.com/cline/marketplace';
    const source = { name: author ?? '查看来源', url: sourceUrl };
    let action: ClineCatalogAction | undefined;
    let setupNote: string | undefined;
    const install = record(raw.install) ? raw.install : undefined;
    const argv = install && Array.isArray(install.args) ? install.args : [];
    // Never interpret install.command, local argv, environment values, or embedded scripts.
    if (kind === 'mcp') {
      const positional = argv.slice(1);
      const url =
        positional.length === 3 && positional[0] === '--transport' && positional[1] === 'http'
          ? httpsUrl(positional[2])
          : undefined;
      if (url) {
        action = { kind: 'http', name: slug, url };
        if (
          Array.isArray(install?.env) &&
          install.env.some((item) => record(item) && item.required === true)
        )
          setupNote = '需配置服务凭据。';
      } else {
        setupNote = argv.includes('--header')
          ? '需配置额外请求头。'
          : argv.includes('sse')
            ? '使用 SSE，请按来源说明配置。'
            : '需按来源说明在本机配置。';
      }
    } else if (kind === 'skill') {
      const selection = { source: argv[0], skillId: argv[2] };
      if (argv.length === 3 && argv[1] === '--skill' && isSkillMarketplaceSelection(selection))
        action = { kind: 'skill', selection };
      else setupNote = '请在源仓库选择要导入的技能。';
    } else {
      setupNote = '此插件包暂不支持在 Kite 内直接添加。';
    }
    result.push({
      id,
      kind,
      work: classify(raw.tags),
      name,
      description,
      source,
      featured: raw.featured === true,
      action,
      setupNote,
    });
  }
  return result;
}

export const clineCatalogEntries = readClineCatalog(raw);
const byId = new Map(clineCatalogEntries.map((entry) => [entry.id, entry]));
export const clineCatalogEntry = (id: string) => byId.get(id);
