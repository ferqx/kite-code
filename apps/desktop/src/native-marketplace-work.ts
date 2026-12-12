import {
  type MarketCatalogEntry,
  pluginWorkFromTag,
  pluginWorkGroups,
  pluginWorkGroupsWithOther,
} from './native-cline-catalog';
import { nativeMarketCatalog, nativeMarketCatalogEntry } from './native-market-catalog';
import { inferPluginWork } from './native-registered-plugin-work';
import type { NativeMarketplaceResult } from './plugin-bridge';

type Entry = NativeMarketplaceResult['entries'][number];
type Work = MarketCatalogEntry['work'];

const skillKeywords: Record<Work, string> = {
  development: 'frontend',
  design: 'design',
  content: 'documentation',
  collaboration: 'project management',
  education: 'education',
  research: 'research',
  data: 'data analysis',
  law: 'legal',
  games: 'game development',
};

export const marketplaceSkillTopics = pluginWorkGroups.map(
  ([work, label]) => [label, skillKeywords[work]] as const,
);

export function usesMarketplaceWorkGroups(sourceId: string | undefined) {
  return sourceId === 'mcp-registry' || sourceId === 'clawhub' || sourceId === 'skills-sh';
}

function recordedWork(entry: Entry): Work | undefined {
  const registry = /^mcp-registry:io\.github\.([\w-]+)\/([\w.-]+)$/iu.exec(entry.id);
  if (registry) {
    const [, organization, repository] = registry;
    const recommendation = nativeMarketCatalogEntry(`github:mcp:${repository!.toLowerCase()}`);
    const origin = `https://github.com/${organization}/${repository}`.toLowerCase();
    const url = recommendation?.source.url.toLowerCase();
    if (url === origin || url?.startsWith(`${origin}/`) || url?.startsWith(`${origin}#`))
      return recommendation?.work;
  }
  const skill = /^skills-sh:([^/]+\/[^/]+)\/([^/]+)$/u.exec(entry.id);
  if (skill) {
    const [, repository, skillId] = skill;
    return nativeMarketCatalog.find(
      ({ action }) =>
        action?.kind === 'skill' &&
        action.selection.source.toLowerCase() === repository!.toLowerCase() &&
        action.selection.skillId === skillId,
    )?.work;
  }
  return undefined;
}

function declaredWork(category: string | undefined): Work | undefined {
  const label = category?.trim().toLowerCase();
  return label
    ? (pluginWorkGroups.find(([work, title]) => work === label || title === label)?.[0] ??
        pluginWorkFromTag(label) ??
        inferPluginWork(label))
    : undefined;
}

export function marketplaceEntryWork(entry: Entry): Work | 'other' {
  return (
    recordedWork(entry) ??
    (entry.sourceId === 'clawhub' ? declaredWork(entry.category) : undefined) ??
    inferPluginWork(entry.displayName ?? entry.name, entry.description) ??
    (entry.displayName !== undefined ? inferPluginWork(entry.name) : undefined) ??
    'other'
  );
}

export function marketplaceWorkTitle(entry: Entry): string | undefined {
  const work = marketplaceEntryWork(entry);
  return pluginWorkGroupsWithOther.find(([group]) => group === work)?.[1];
}
