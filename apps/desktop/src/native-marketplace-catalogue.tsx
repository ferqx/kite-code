import {
  addPromptReference,
  inlineCapabilityText,
  joinPromptReferences,
} from '@kite-ai/ui/desktop';
import type { NativeResult } from './native-bridge';
import { pluginError } from './native-plugin-catalogue';
import type {
  NativeMarketplaceDetail,
  NativeMarketplaceQuery,
  NativeMarketplaceResult,
  NativePluginInspection,
  NativePluginRequest,
} from './plugin-bridge';

export type Entry = NativeMarketplaceResult['entries'][number];
export type Scope = { generation: number; expectedStoreId: string; workspaceId?: string };
export type SourceRefresh = Extract<
  NativePluginRequest,
  { method: 'settings.plugins.marketplace.refresh' }
>;
export type Detail = {
  entry: Entry;
  metadata?: NativeMarketplaceDetail;
  readingComponents?: boolean;
  manifestError?: string;
  preview?: NativePluginInspection;
  optionId?: string;
  versionChanged?: boolean;
  error?: string;
  uncertainRevision?: string;
};
export type RegistrationFeedback = Pick<Detail, 'error' | 'uncertainRevision'>;
export type InstallOperation = { progressId: string; entryId: string } & (
  | { kind: 'inspection' }
  | { kind: 'registration'; checking: boolean }
);
type ReadingPosition = { top: number; anchor?: { entryId: string; offset: number } };
export type MarketplaceBrowseQuery = Pick<NativeMarketplaceQuery, 'sourceId' | 'search'>;
export const unknownRegistration = '暂时无法确认安装结果，请核对原操作。';

export function isInstallable(preview: NativePluginInspection) {
  return (
    preview.marketplaceInstallable !== false &&
    (!preview.marketplaceOptions || !!preview.marketplaceOptionId)
  );
}

export function isPublicSkillEntry(entry: Entry) {
  return entry.sourceId === 'clawhub' || entry.sourceId === 'skills-sh';
}

export function unsupportedMarketplaceSkill(entry: Entry, components = entry.components) {
  const firstSkill = components?.skills[0];
  if (
    isPublicSkillEntry(entry) &&
    typeof firstSkill === 'object' &&
    firstSkill.status === 'unsupported'
  )
    return firstSkill;
  return undefined;
}

export function entryAllowsInstall(entry: Entry) {
  return entry.compatibility !== 'unsupported' && !unsupportedMarketplaceSkill(entry);
}

export function trialDraft(id: string, name: string) {
  const reference = { kind: 'plugin', id, name } as const;
  const references = addPromptReference([], reference);
  if (!references) return undefined;
  return joinPromptReferences(
    `请使用 ${inlineCapabilityText(reference)} 演示一个适合它的任务，按需调用该插件提供的 MCP 服务或技能。`,
    references,
  );
}

export function soleInstallOption(preview?: NativePluginInspection) {
  const ready = preview?.marketplaceOptions?.filter(({ status }) => status === 'ready');
  return ready?.length === 1 ? ready[0]?.id : undefined;
}

export function checkedVersion(preview?: NativePluginInspection) {
  return preview?.marketplaceVersion ?? preview?.manifest.version;
}

export type NativeMarketplaceBrowseState = {
  profileIdentity: string;
  query: MarketplaceBrowseQuery;
  publishedQuery?: MarketplaceBrowseQuery;
  snapshot?: NativeMarketplaceResult;
  detail?: Pick<Detail, 'entry' | 'metadata' | 'manifestError'>;
  registrationFeedback: Map<string, RegistrationFeedback>;
  position?: ReadingPosition;
};

export function visibleListTop(viewport: HTMLElement, controls: HTMLElement | null) {
  const { top } = viewport.getBoundingClientRect();
  return Math.max(top, controls?.getBoundingClientRect().bottom ?? top);
}

export function readingPosition(
  viewport: HTMLElement,
  controls: HTMLElement | null,
  list: HTMLUListElement | null,
): ReadingPosition {
  const top = visibleListTop(viewport, controls);
  const { bottom } = viewport.getBoundingClientRect();
  for (const row of list?.querySelectorAll<HTMLElement>('[data-marketplace-entry]') ?? []) {
    const bounds = row.getBoundingClientRect();
    if (
      bounds.height &&
      bounds.bottom > top &&
      bounds.top < bottom &&
      row.dataset.marketplaceEntry
    ) {
      return {
        top: viewport.scrollTop,
        anchor: { entryId: row.dataset.marketplaceEntry, offset: bounds.top - top },
      };
    }
  }
  return { top: viewport.scrollTop };
}

export function marketplaceRow(list: HTMLUListElement | null, entryId: string) {
  return [...(list?.querySelectorAll<HTMLElement>('[data-marketplace-entry]') ?? [])].find(
    (row) => row.dataset.marketplaceEntry === entryId,
  );
}

export function sameCatalogue(
  left: NativeMarketplaceResult,
  right: NativeMarketplaceResult,
  sourceId: MarketplaceBrowseQuery['sourceId'],
) {
  return (
    left.total === right.total &&
    JSON.stringify(left.sources.find(({ id }) => id === sourceId)) ===
      JSON.stringify(right.sources.find(({ id }) => id === sourceId))
  );
}

export function appendPage(
  first: NativeMarketplaceResult,
  page: NativeMarketplaceResult,
): NativeMarketplaceResult {
  const ids = new Set(first.entries.map(({ id }) => id));
  return { ...page, entries: [...first.entries, ...page.entries.filter(({ id }) => !ids.has(id))] };
}

export const entryName = (entry: Entry) => entry.displayName ?? entry.name;
export const categoryTitles = new Map([
  ['Productivity', '效率与协作'],
  ['Communication', '沟通'],
  ['Creativity', '创意设计'],
  ['Developer Tools', '开发工具'],
  ['Finance', '财务'],
  ['Sales', '销售'],
  ['agents', '智能体'],
  ['knowledge', '知识管理'],
  ['security', '安全'],
  ['integrations', '工具集成'],
  ['communication', '沟通'],
  ['productivity', '效率'],
  ['development', '开发'],
  ['design', '设计'],
]);
export const compatibilityLabels = {
  compatible: '格式兼容',
  partial: '部分兼容',
  unsupported: '暂不支持',
  unknown: '尚未检查',
};
export const optionLabels = {
  'streamable-http': '远程 HTTPS',
  npm: '本地 npm',
  pypi: '本地 PyPI',
  other: '其他方式',
};
export const optionReasons: Readonly<Record<string, string>> = {
  marketplace_skill_format_unsupported: '技能声明与 Kite 支持的 Agent Skills 格式不兼容。',
  marketplace_skill_ambiguous: '仓库中有多个同名技能，无法确定安装目录。',
  marketplace_skill_missing: '仓库中没有与该条目匹配的标准技能声明。',
  registry_distribution_unavailable: '来源未提供 Kite 可用的分发方式。',
  registry_transport_unsupported: '此服务声明的传输方式暂不支持。',
  registry_remote_url_invalid: '服务地址需要使用无需嵌入凭据的 HTTPS URL。',
  registry_remote_config_required: '服务需要配置请求头或实例地址。',
  registry_package_version_invalid: '来源未提供有效的固定包版本。',
  registry_package_index_unsupported: '来源要求使用暂不支持的软件包仓库。',
  registry_package_integrity_unsupported: '暂时无法核对来源要求的软件包校验值。',
  registry_runtime_arguments_unsupported: '来源要求使用暂不支持的启动器或运行参数。',
  registry_package_config_required: '需要额外的参数或环境配置。',
  registry_package_arguments_invalid: '来源提供的参数格式暂不支持。',
};

export function isMarketplaceResult(value: NativeResult | null): value is NativeMarketplaceResult {
  return (
    !!value &&
    'kind' in value &&
    value.kind === 'settings.plugins.marketplace' &&
    'entries' in value
  );
}

export function marketplaceErrorCode(cause: unknown) {
  return (
    (cause as { code?: string; message?: string } | undefined)?.code ??
    (cause as Error | undefined)?.message
  );
}

export function marketplaceError(cause: unknown, fallback: string) {
  switch (marketplaceErrorCode(cause)) {
    case 'marketplace_repository_invalid':
      return '请输入公开 Git 仓库的 HTTPS 地址。';
    case 'marketplace_registry_invalid':
      return '请输入可公开读取的 MCP Registry HTTPS 地址。';
    case 'marketplace_source_exists':
      return '此市场源已添加。';
    case 'marketplace_git_ref_invalid':
      return '请检查分支、标签或提交编号。';
    case 'marketplace_index_path_invalid':
      return '索引路径应为仓库内的相对路径。';
    case 'marketplace_index_missing':
      return '仓库没有可识别的市场索引，请检查版本与索引路径。';
    case 'plugin_manifest_missing':
    case 'plugin_manifest_invalid':
    case 'plugin_schema_unsupported':
      return pluginError(cause, 'inspect');
    case 'marketplace_index_invalid':
      return '市场索引格式无效。';
    case 'marketplace_skill_archive_invalid':
      return '下载文件与该发布版本的清单不一致，请稍后重新检查插件。';
    case 'marketplace_skill_missing':
      return '仓库中没有找到与目录标识一致的有效技能。';
    case 'marketplace_skill_ambiguous':
      return '仓库中有多个同名技能，无法确定安装目录。';
    case 'plugin_skill_invalid':
      return '该技能的 SKILL.md 不符合 Kite 支持的技能格式。';
    case 'marketplace_git_unavailable':
      return '暂时无法执行 Git，请检查本机 Git 后重试。';
    case 'marketplace_source_rate_limited':
      return '市场源限制了本次读取，请稍后重试。';
    case 'marketplace_source_unavailable':
    case 'marketplace_upstream_unavailable':
      return '暂时无法读取市场源，请检查网络后重试。';
    case 'marketplace_entry_changed':
      return '市场条目已经变化，请返回商店重新打开该条目。';
    case 'marketplace_distribution_unsupported':
    case 'marketplace_distribution_invalid':
      return '这个插件的分发方式暂不支持。';
    case 'marketplace_option_unavailable':
      return '所选安装方式已不可用，请关闭详情后重新打开。';
    default:
      return fallback;
  }
}
