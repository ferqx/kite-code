import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
} from '@kite-ai/ui/desktop';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import rawMcpDescriptions from './marketplace/mcp-descriptions.json';
import rawSkillDescriptions from './marketplace/skill-descriptions.json';
import {
  type MarketCatalogEntry,
  type MarketCatalogLegal,
  pluginWorkGroups,
} from './native-cline-catalog';
import { nativeMarketRepositoryUrl } from './native-market-repository-url';
import type { NativeMcpMarketId } from './native-mcp-market-picks';
import type { RegistrationOutcome } from './native-plugin-catalogue';
import { NativePluginRegistrationProgress } from './native-plugin-registration-progress';
import { registeredPluginWork } from './native-registered-plugin-work';
import type { NativeInstalledPlugin, PluginProgress } from './plugin-bridge';
import './native-plugin-storefront.css';

const iconPaths = {
  ArrowLeft: 'M19 12H5m7-7-7 7 7 7',
  BookOpen: 'M12 6c-2-2-5-3-9-2v14c4-1 7 0 9 2 2-2 5-3 9-2V4c-4-1-7 0-9 2v14',
  ChevronRight: 'm9 18 6-6-6-6',
  Plus: 'M12 5v14M5 12h14',
  More: 'M5 12h.01M12 12h.01M19 12h.01',
  Search: 'm21 21-4.4-4.4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  X: 'm6 6 12 12M18 6 6 18',
} as const;

function StoreIcon({ name, size }: { name: keyof typeof iconPaths; size: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={iconPaths[name]} />
    </svg>
  );
}

type Work = MarketCatalogEntry['work'] | 'other';
type Kind = 'mcp' | 'skill' | 'plugin';
type Filter = 'all' | Kind;
type DetailSelection = { kind: 'catalog' | 'registered'; id: string };
const storefrontFilters: readonly [Filter, string][] = [
  ['all', '全部'],
  ['mcp', 'MCP'],
  ['skill', '技能'],
  ['plugin', '插件'],
];
const storefrontWorkGroups: readonly (readonly [Work, string])[] = [
  ...pluginWorkGroups,
  ['other', '其他'],
];
export type StorefrontEntry = {
  id: string;
  kind: Kind;
  work: Work;
  name: string;
  description: string;
  example?: string;
  source?: { name: string; url: string };
  sourceId?: string;
  agentPluginPreset?: string;
  setupNote?: string;
  install?: (origin: HTMLElement) => Promise<void>;
  installLabel?: string;
  remove?: () => Promise<void>;
  legal?: MarketCatalogLegal;
  builtin?: boolean;
  featured?: boolean;
};
type CatalogueEntry = StorefrontEntry & { registration?: NativeInstalledPlugin };
export type DescriptionLanguage = 'zh' | 'en';
type CatalogCopy = { source: string } & Record<
  DescriptionLanguage,
  { short: string; detail: string }
>;
const mcpDescriptions: Readonly<Record<string, CatalogCopy | undefined>> = rawMcpDescriptions;
const skillDescriptions: Readonly<Record<string, CatalogCopy | undefined>> = rawSkillDescriptions;
const legalFields = [
  ['topic', '案件或领域', '全部案件与领域'],
  ['jurisdiction', '适用法域', '全部法域'],
  ['use', '用途', '全部用途'],
] as const;
type LegalField = (typeof legalFields)[number][0];

function legalValues(legal: MarketCatalogLegal | undefined, field: LegalField): string[] {
  if (!legal) return [];
  switch (field) {
    case 'topic':
      return [legal.topic, ...legal.tags];
    case 'jurisdiction':
      return legal.jurisdictions;
    case 'use':
      return legal.uses;
  }
}

function getCatalogDescription(entry: StorefrontEntry): CatalogCopy | undefined {
  if (entry.kind === 'skill') return skillDescriptions[entry.id];
  if (entry.kind !== 'mcp') return;
  return mcpDescriptions[entry.id];
}

export type PluginStoreDestination =
  | { kind: 'register' }
  | { kind: 'preset'; id: NativeMcpMarketId }
  | { kind: 'mcp'; id: string }
  | { kind: 'mcp-list' };

export function selectPluginEntries(
  entries: readonly CatalogueEntry[],
  type: Filter,
  work: Work | undefined,
  query: string,
) {
  const search = query.trim().toLowerCase();
  return entries.filter(
    (entry) =>
      !entry.builtin &&
      (type === 'all' || entry.kind === type) &&
      (!work || entry.work === work) &&
      (!search ||
        [
          entry.name,
          entry.description,
          getCatalogDescription(entry)?.zh.short,
          getCatalogDescription(entry)?.en.short,
          entry.source?.name,
          entry.registration?.manifest.name,
          entry.registration?.manifest.description,
          entry.registration?.manifest.author?.name,
          entry.registration?.source,
          ...legalFields.flatMap(([field]) => legalValues(entry.legal, field)),
          storefrontWorkGroups.find(([id]) => id === entry.work)?.[1],
        ].some((value) => value?.toLowerCase().includes(search))),
  );
}

function pluginCatalogueEntries(
  entries: readonly StorefrontEntry[],
  installed: readonly NativeInstalledPlugin[] = [],
): CatalogueEntry[] {
  const presets = entries.filter((entry) => entry.agentPluginPreset);
  const byId = new Map<string, CatalogueEntry>(presets.map((entry) => [entry.id, entry]));
  for (const plugin of installed) {
    const repository = nativeMarketRepositoryUrl(plugin.source);
    const preset =
      repository &&
      presets.find((entry) => entry.source?.url.toLowerCase() === repository.toLowerCase());
    if (preset) {
      byId.set(preset.id, { ...preset, registration: plugin });
    } else {
      const id = `registered:${plugin.pluginId}`;
      byId.set(id, {
        id,
        kind: 'plugin',
        work: registeredPluginWork(plugin) ?? 'other',
        name: plugin.manifest.name,
        description:
          plugin.manifest.description ||
          (repository?.slice('https://github.com/'.length) ?? plugin.source),
        registration: plugin,
      });
    }
  }
  return [...byId.values()];
}

function StorefrontIcon({ kind }: { kind: Kind }) {
  return (
    <span className="kite-storefront-icon" data-kind={kind} aria-hidden="true">
      {kind === 'plugin' && <StoreIcon name="BookOpen" size={17} />}
    </span>
  );
}

function StorefrontRow({
  kind,
  name,
  summary,
  language,
  busy,
  error,
  locked,
  installLabel,
  onInstall,
  onTry,
  onRemove,
  onOpen,
}: {
  kind: Kind;
  name: string;
  summary: string;
  language?: DescriptionLanguage;
  busy?: boolean;
  error?: string;
  locked?: boolean;
  installLabel?: string;
  onInstall?(trigger: HTMLElement): void;
  onTry?(): void;
  onRemove?(trigger: HTMLElement | null): void;
  onOpen(trigger: HTMLElement): void;
}) {
  const menuTrigger = useRef<HTMLButtonElement>(null);
  return (
    <li className="kite-storefront-row">
      <button
        type="button"
        className="kite-storefront-entry"
        aria-label={`查看 ${name} 详情`}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <StorefrontIcon kind={kind} />
        <span className="kite-storefront-entry-copy">
          <strong>{name}</strong>
          <span title={summary} lang={language}>
            {summary}
          </span>
          {error && (
            <span className="kite-storefront-row-error" role="alert">
              {error}
            </span>
          )}
        </span>
      </button>
      {onRemove ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={menuTrigger}
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`${name} 更多操作`}
              aria-busy={busy || undefined}
              disabled={busy || locked}
            >
              {busy ? <Spinner size={14} /> : <StoreIcon name="More" size={17} />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!onTry} onSelect={onTry}>
              立即试用
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onRemove(menuTrigger.current)}>删除</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : onInstall ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`${installLabel ?? '安装'} ${name}`}
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          disabled={locked && !busy}
          onClick={(event) => {
            if (!busy && !locked) onInstall(event.currentTarget);
          }}
        >
          {busy ? <Spinner size={14} /> : <StoreIcon name="Plus" size={17} />}
        </Button>
      ) : null}
    </li>
  );
}

const transportLabel = {
  'streamable-http': 'Streamable HTTP',
  stdio: 'STDIO',
  sse: 'SSE',
} as const;

function RegisteredPluginContents({ plugin }: { plugin: NativeInstalledPlugin }) {
  return (
    <>
      {plugin.mcp.length > 0 && (
        <section className="kite-storefront-components" aria-label="MCP">
          <h3>MCP</h3>
          <ul>
            {plugin.mcp.map(({ name, transport, endpoint, available }) => (
              <li key={name}>
                <StorefrontIcon kind="mcp" />
                <div>
                  <strong>{name}</strong>
                  <p className="kite-storefront-metadata">
                    {transportLabel[transport]}
                    {endpoint && ` · ${endpoint}`}
                    {!available && ' · 此连接方式暂不支持'}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plugin.skills.length > 0 && (
        <section className="kite-storefront-components" aria-label="技能">
          <h3>技能</h3>
          <ul>
            {plugin.skills.map(({ name, path, description }) => (
              <li key={path}>
                <StorefrontIcon kind="skill" />
                <div>
                  <strong>{name}</strong>
                  {description && <p className="kite-storefront-metadata">{description}</p>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plugin.mcp.length === 0 && plugin.skills.length === 0 && (
        <p className="kite-storefront-metadata">此插件没有可查看的 MCP 或技能。</p>
      )}
    </>
  );
}

export function NativePluginStorefront({
  entries,
  registeredPlugins,
  registeredError,
  onRetryRegistered,
  onInstallPreset,
  onCheckPluginLogin,
  onRemoveRegistered,
  installationProgress,
  catalogueScope,
  onOpenSettings,
  onTryExample,
  available,
  onDetailChange,
  descriptionLanguage = 'zh',
}: {
  entries: readonly StorefrontEntry[];
  registeredPlugins?: readonly NativeInstalledPlugin[];
  registeredError?: string;
  onRetryRegistered?(): void;
  onInstallPreset?(presetId: string, checkOnly: boolean): Promise<RegistrationOutcome>;
  onCheckPluginLogin?(
    plugin: NativeInstalledPlugin,
    origin: HTMLElement,
    onConnectionFailure: (message: string) => void,
  ): Promise<void>;
  onRemoveRegistered?(plugin: NativeInstalledPlugin): Promise<void>;
  installationProgress?: PluginProgress;
  catalogueScope?: string;
  onOpenSettings(destination: PluginStoreDestination, origin: HTMLElement): void;
  onTryExample?(text: string): void;
  available: boolean;
  onDetailChange?(open: boolean): void;
  descriptionLanguage?: DescriptionLanguage;
}) {
  const [type, setType] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [work, setWork] = useState<Work>();
  const [localQuery, setLocalQuery] = useState('');
  const [rowAction, setRowAction] = useState<string>();
  const rowPending = useRef(false);
  const [rowError, setRowError] = useState<{ id: string; message: string }>();
  const [removal, setRemoval] = useState<{
    id: string;
    name: string;
    kind: Kind;
    remove: () => Promise<void>;
    trigger: HTMLElement | null;
  }>();
  const [selection, setSelection] = useState<DetailSelection>();
  const [installation, setInstallation] = useState<{
    id: string;
    scope?: string;
    checkOnly: boolean;
  }>();
  const pendingInstall = useRef<typeof installation>(undefined);
  const [installOutcomes, setInstallOutcomes] = useState<{
    scope?: string;
    results: Record<string, RegistrationOutcome>;
  }>();
  const detail =
    selection?.kind === 'catalog'
      ? entries.find((entry) => !entry.builtin && entry.id === selection.id)
      : undefined;
  const registeredDetail =
    selection?.kind === 'registered'
      ? registeredPlugins?.find((entry) => entry.pluginId === selection.id)
      : undefined;
  const detailCopy = detail ? getCatalogDescription(detail) : undefined;
  const detailDescription =
    registeredDetail?.manifest.description ||
    detailCopy?.[descriptionLanguage].detail ||
    detail?.description;
  const repository = registeredDetail && nativeMarketRepositoryUrl(registeredDetail.source);
  const detailSource = registeredDetail
    ? {
        name: repository?.slice('https://github.com/'.length) ?? registeredDetail.source,
        url: repository,
      }
    : detail?.source;
  const origin = useRef<HTMLElement>(null);
  const originRow = useRef<HTMLElement>(null);
  const closeDetail = useRef<HTMLButtonElement>(null);
  const categoryOrigin = useRef<{ work: Work; scrollTop: number }>(undefined);
  const categoryButtons = useRef<Partial<Record<Work, HTMLButtonElement | null>>>({});
  const scrollViewport = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const packages = pluginCatalogueEntries(entries, registeredPlugins);
  const catalogEntries =
    type === 'plugin' ? packages : entries.filter((entry) => !entry.agentPluginPreset);
  const visible = selectPluginEntries(catalogEntries, type, work, work ? localQuery : query);
  const installedDetail = detail?.agentPluginPreset
    ? packages.find((entry) => entry.id === detail.id)?.registration
    : undefined;
  const currentInstall = installation?.scope === catalogueScope ? installation : undefined;
  const outcomes = installOutcomes?.scope === catalogueScope ? installOutcomes?.results : undefined;
  const detailPreset = detail?.agentPluginPreset;
  const detailInstall = detailPreset === currentInstall?.id ? currentInstall : undefined;
  const detailOutcome = detailPreset ? outcomes?.[detailPreset] : undefined;
  const featured = visible.filter((entry) => entry.featured).slice(0, 6);
  const featuredIds = new Set(featured.map((entry) => entry.id));
  const label = storefrontWorkGroups.find(([id]) => id === work)?.[1];
  useLayoutEffect(() => {
    if (scrollViewport.current) {
      scrollViewport.current.scrollTop = work ? 0 : (categoryOrigin.current?.scrollTop ?? 0);
    }
  }, [work]);
  const restoreDetailFocus = useCallback(() => {
    requestAnimationFrame(() => {
      const trigger = origin.current;
      const entry = originRow.current?.isConnected
        ? originRow.current.querySelector<HTMLButtonElement>('.kite-storefront-entry')
        : undefined;
      const target =
        trigger?.isConnected && !trigger.matches(':disabled') ? trigger : (entry ?? search.current);
      target?.focus({ preventScroll: true });
    });
  }, []);
  useLayoutEffect(() => {
    if (selection?.kind === 'registered' && !registeredDetail) {
      setSelection(undefined);
      onDetailChange?.(false);
      restoreDetailFocus();
    }
  }, [onDetailChange, registeredDetail, restoreDetailFocus, selection]);
  function show(selected: DetailSelection, trigger: HTMLElement) {
    origin.current = trigger;
    originRow.current = trigger.closest('.kite-storefront-row');
    setSelection(selected);
    onDetailChange?.(true);
  }
  function close(restore: boolean) {
    setSelection(undefined);
    onDetailChange?.(false);
    if (restore) restoreDetailFocus();
  }
  async function runRowAction(id: string, action: () => Promise<void>) {
    if (rowPending.current) return false;
    rowPending.current = true;
    setRowAction(id);
    setRowError(undefined);
    try {
      await action();
      return true;
    } catch (error) {
      setRowError({
        id,
        message: error instanceof Error ? error.message : '暂时无法完成操作，请重试。',
      });
      return false;
    } finally {
      rowPending.current = false;
      setRowAction(undefined);
    }
  }
  function trial(name: string, example?: string) {
    onTryExample?.(example ?? `请用 ${name} 给我演示一个适合它的任务。`);
  }
  async function installPreset(id: string, checkOnly: boolean, trigger: HTMLElement) {
    if (
      !onInstallPreset ||
      (pendingInstall.current && pendingInstall.current.scope === catalogueScope)
    )
      return;
    const row = trigger.closest('.kite-storefront-row');
    const returnTarget = row?.querySelector<HTMLElement>('.kite-storefront-entry') ?? trigger;
    const operation = { id, scope: catalogueScope, checkOnly };
    pendingInstall.current = operation;
    setInstallation(operation);
    let result: RegistrationOutcome;
    try {
      result = await onInstallPreset(id, checkOnly);
    } catch {
      result = { state: 'unknown', message: '暂时无法确认注册结果，请核对原操作。' };
    }
    if (pendingInstall.current !== operation) return;
    pendingInstall.current = undefined;
    setInstallOutcomes((prior) => ({
      scope: catalogueScope,
      results: { ...(prior?.scope === catalogueScope ? prior?.results : undefined), [id]: result },
    }));
    setInstallation(undefined);
    if (result.state === 'installed') {
      requestAnimationFrame(() => {
        if (!trigger.isConnected && document.activeElement === document.body)
          row?.querySelector<HTMLElement>('.kite-storefront-entry')?.focus({ preventScroll: true });
      });
      if (!checkOnly)
        void onCheckPluginLogin?.(result.plugin, returnTarget, (message) =>
          setRowError({ id: `agent-plugin:${id}`, message }),
        );
    }
  }
  function rows(items: readonly CatalogueEntry[]) {
    return (
      <ul className="kite-storefront-rows">
        {items.map((item) => {
          const copy = getCatalogDescription(item);
          const installed = item.registration;
          const name = installed?.manifest.name ?? item.name;
          const summary =
            installed?.manifest.description ||
            (copy?.[descriptionLanguage].short ?? item.description);
          const remove =
            installed && onRemoveRegistered ? () => onRemoveRegistered(installed) : item.remove;
          const presetId = installed ? undefined : item.agentPluginPreset;
          const outcome = presetId ? outcomes?.[presetId] : undefined;
          const install =
            item.install && !remove
              ? async (trigger: HTMLElement) => {
                  const row = trigger.closest('.kite-storefront-row');
                  const hadFocus = document.activeElement === trigger;
                  if (!(await runRowAction(item.id, () => item.install!(trigger))) || !hadFocus)
                    return;
                  requestAnimationFrame(() => {
                    if (
                      !trigger.isConnected &&
                      row?.isConnected &&
                      document.activeElement === document.body
                    )
                      row
                        .querySelector<HTMLButtonElement>('.kite-storefront-entry')
                        ?.focus({ preventScroll: true });
                  });
                }
              : presetId && available && registeredPlugins && onInstallPreset
                ? (trigger: HTMLElement) => {
                    void installPreset(presetId, outcome?.state === 'unknown', trigger);
                  }
                : undefined;
          return (
            <StorefrontRow
              key={item.id}
              kind={item.kind}
              name={name}
              summary={summary}
              language={copy ? descriptionLanguage : undefined}
              busy={
                detail?.id !== item.id &&
                (rowAction === item.id || (!!currentInstall && currentInstall.id === presetId))
              }
              locked={!!rowAction || (!!presetId && !!currentInstall)}
              installLabel={
                outcome?.state === 'unknown'
                  ? '核对注册结果'
                  : outcome?.state === 'failed'
                    ? '重试安装'
                    : item.installLabel
              }
              error={
                rowError?.id === item.id && !removal && detail?.id !== item.id
                  ? rowError.message
                  : outcome &&
                      outcome.state !== 'installed' &&
                      currentInstall?.id !== presetId &&
                      detail?.id !== item.id
                    ? outcome.message
                    : undefined
              }
              onInstall={installed || remove ? undefined : install}
              onRemove={
                remove
                  ? (trigger) => {
                      setRowError(undefined);
                      setRemoval({ id: item.id, name, kind: item.kind, remove, trigger });
                    }
                  : undefined
              }
              onTry={onTryExample ? () => trial(name, item.example) : undefined}
              onOpen={(trigger) =>
                show(
                  installed
                    ? { kind: 'registered', id: installed.pluginId }
                    : { kind: 'catalog', id: item.id },
                  trigger,
                )
              }
            />
          );
        })}
      </ul>
    );
  }
  const storefront = (
    <section className="kite-plugin-storefront" aria-labelledby={headingId}>
      {work && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setWork(undefined);
            setLocalQuery('');
            requestAnimationFrame(() => {
              const originalWork = categoryOrigin.current?.work;
              const trigger = originalWork ? categoryButtons.current[originalWork] : undefined;
              (trigger ?? search.current)?.focus({ preventScroll: true });
            });
          }}
        >
          <StoreIcon name="ArrowLeft" size={14} />
          发现插件
        </Button>
      )}
      <div className="kite-storefront-heading">
        <h1 id={headingId}>{label ?? '发现插件'}</h1>
        <div className="kite-storefront-tools">
          <label>
            <StoreIcon name="Search" size={15} />
            <input
              ref={search}
              type="search"
              aria-label={work ? '搜索当前分类' : '搜索插件'}
              placeholder={work ? '搜索当前分类' : '搜索插件'}
              value={work ? localQuery : query}
              onChange={(event) =>
                work ? setLocalQuery(event.target.value) : setQuery(event.target.value)
              }
            />
          </label>
          {!work && (
            <Button
              type="button"
              disabled={!available}
              onClick={(event) => onOpenSettings({ kind: 'mcp-list' }, event.currentTarget)}
            >
              管理插件
            </Button>
          )}
        </div>
      </div>
      {!work && (
        <fieldset className="kite-storefront-filters" aria-label="插件类型">
          {storefrontFilters.map(([id, name]) => (
            <Button
              key={id}
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={type === id}
              onClick={() => setType(id)}
            >
              {name}
            </Button>
          ))}
        </fieldset>
      )}
      {(!work || type === 'plugin') && registeredError && (
        <div className="kite-storefront-read-error">
          <span role="status">暂时无法读取已注册的插件。</span>
          <Button type="button" variant="ghost" size="sm" onClick={onRetryRegistered}>
            重试
          </Button>
        </div>
      )}
      {work ? (
        visible.length ? (
          rows(visible)
        ) : (
          <p className="kite-storefront-empty">
            {localQuery.trim() ? '没有匹配的插件' : '此分类暂无插件'}
          </p>
        )
      ) : !query.trim() && visible.length === 0 ? (
        <p className="kite-storefront-empty">
          {type === 'skill' ? '暂无可添加的技能' : '暂无可添加的插件'}
        </p>
      ) : query.trim() ? (
        visible.length ? (
          rows(visible)
        ) : (
          <p className="kite-storefront-empty">没有匹配的插件</p>
        )
      ) : (
        <>
          {featured.length > 0 && (
            <section className="kite-storefront-shelf" aria-label="精选">
              <h2>精选</h2>
              {rows(featured)}
            </section>
          )}
          {storefrontWorkGroups.map(([id, title]) => {
            const items = visible.filter(
              (entry) => entry.work === id && !featuredIds.has(entry.id),
            );
            if (items.length === 0) return null;
            const preview = items.slice(0, 4);
            return (
              <section className="kite-storefront-shelf" key={id} aria-label={title}>
                <header>
                  <h2>{title}</h2>
                  {items.length > preview.length && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`${title}：更多`}
                      ref={(button) => {
                        categoryButtons.current[id] = button;
                      }}
                      onClick={() => {
                        categoryOrigin.current = {
                          work: id,
                          scrollTop: scrollViewport.current?.scrollTop ?? 0,
                        };
                        setLocalQuery('');
                        setWork(id);
                        requestAnimationFrame(() => search.current?.focus({ preventScroll: true }));
                      }}
                    >
                      更多
                      <StoreIcon name="ChevronRight" size={14} />
                    </Button>
                  )}
                </header>
                {rows(preview)}
              </section>
            );
          })}
        </>
      )}
      <Dialog
        open={!!(detail || registeredDetail)}
        onOpenChange={(value) => {
          if (!value) close(true);
        }}
      >
        {(detail || registeredDetail) && (
          <DialogContent
            className="kite-client kite-storefront-dialog kite-storefront-detail"
            data-installable={detailPreset ? '' : undefined}
            showCloseButton={false}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <header className="kite-storefront-detail-header">
              <StorefrontIcon kind={detail?.kind ?? 'plugin'} />
              <DialogTitle>{registeredDetail?.manifest.name ?? detail?.name}</DialogTitle>
              <Button
                ref={closeDetail}
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭详情"
                onClick={() => close(true)}
              >
                <StoreIcon name="X" size={16} />
              </Button>
            </header>
            <div className="kite-storefront-detail-body">
              <DialogDescription
                lang={detailCopy ? descriptionLanguage : undefined}
                className={detailDescription ? undefined : 'sr-only'}
              >
                {detailDescription || '查看插件包含的 MCP 和技能。'}
              </DialogDescription>
              {detail?.setupNote && <p>{detail.setupNote}</p>}
              <dl className="kite-storefront-detail-metadata">
                {detailSource && (
                  <>
                    <dt>来源</dt>
                    <dd>
                      {detailSource.url ? (
                        <a
                          className="kite-storefront-source"
                          href={detailSource.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {detailSource.name}
                        </a>
                      ) : (
                        detailSource.name
                      )}
                    </dd>
                  </>
                )}
                {registeredDetail?.manifest.author?.name && (
                  <>
                    <dt>作者</dt>
                    <dd>{registeredDetail.manifest.author.name}</dd>
                  </>
                )}
                {registeredDetail?.manifest.version && (
                  <>
                    <dt>版本</dt>
                    <dd>{registeredDetail.manifest.version}</dd>
                  </>
                )}
                {detail?.legal && (
                  <>
                    <dt>案件或领域</dt>
                    <dd>{detail.legal.topic}</dd>
                    {detail.legal.jurisdictions.length > 0 && (
                      <>
                        <dt>适用法域</dt>
                        <dd>{detail.legal.jurisdictions.join('、')}</dd>
                      </>
                    )}
                    {detail.legal.uses.length > 0 && (
                      <>
                        <dt>用途</dt>
                        <dd>{detail.legal.uses.join('、')}</dd>
                      </>
                    )}
                  </>
                )}
              </dl>
              {registeredDetail && <RegisteredPluginContents plugin={registeredDetail} />}
            </div>
            {detailPreset ? (
              <footer className="kite-storefront-detail-footer">
                <div className="kite-storefront-detail-feedback">
                  {detailInstall && !detailInstall.checkOnly && installationProgress && (
                    <NativePluginRegistrationProgress progress={installationProgress} />
                  )}
                  {rowError && rowError.id === detail?.id && <p role="alert">{rowError.message}</p>}
                  {!detailInstall && installedDetail && detailOutcome?.state === 'installed' && (
                    <p role="status">插件已注册。</p>
                  )}
                  {!detailInstall &&
                    !installedDetail &&
                    detailOutcome &&
                    detailOutcome.state !== 'installed' && (
                      <p role="alert">{detailOutcome.message}</p>
                    )}
                </div>
                <Button
                  type="button"
                  aria-busy={!!detailInstall || undefined}
                  aria-disabled={!!detailInstall || undefined}
                  disabled={
                    !available || (!!currentInstall && !detailInstall) || !registeredPlugins
                  }
                  onClick={(event) => {
                    if (detailInstall) return;
                    if (installedDetail) {
                      setSelection({ kind: 'registered', id: installedDetail.pluginId });
                      closeDetail.current?.focus({ preventScroll: true });
                    } else
                      void installPreset(
                        detailPreset,
                        detailOutcome?.state === 'unknown',
                        event.currentTarget,
                      );
                  }}
                >
                  {installedDetail
                    ? '查看插件'
                    : detailOutcome?.state === 'unknown'
                      ? '核对注册结果'
                      : detailOutcome?.state === 'failed'
                        ? '重试安装'
                        : '安装插件'}
                </Button>
              </footer>
            ) : detail &&
              (detail.install ||
                detail.sourceId ||
                (detail.example && onTryExample) ||
                rowError?.id === detail.id) ? (
              <footer className="kite-storefront-detail-footer">
                <div className="kite-storefront-detail-feedback">
                  {rowError?.id === detail.id && <p role="alert">{rowError.message}</p>}
                </div>
                <div className="kite-storefront-detail-actions">
                  {detail.example && onTryExample && (
                    <Button
                      type="button"
                      variant={detail.install ? 'outline' : 'default'}
                      onClick={() => {
                        close(false);
                        onTryExample(detail.example!);
                      }}
                    >
                      在新会话试用
                    </Button>
                  )}
                  {detail.install && (
                    <Button
                      type="button"
                      aria-busy={rowAction === detail.id || undefined}
                      aria-disabled={rowAction === detail.id || undefined}
                      disabled={!!rowAction && rowAction !== detail.id}
                      onClick={async (event) => {
                        const trigger = event.currentTarget;
                        const dialog = trigger.closest('[role="dialog"]');
                        if (
                          (await runRowAction(detail.id, () => detail.install!(trigger))) &&
                          dialog?.isConnected &&
                          (document.activeElement === trigger ||
                            document.activeElement === document.body)
                        )
                          closeDetail.current?.focus({ preventScroll: true });
                      }}
                    >
                      {detail.installLabel ?? (detail.kind === 'mcp' ? '添加 MCP' : '安装技能')}
                    </Button>
                  )}
                  {detail.sourceId && !detail.install && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={(event) => {
                        const trigger = origin.current ?? event.currentTarget;
                        close(false);
                        onOpenSettings({ kind: 'mcp', id: detail.sourceId! }, trigger);
                      }}
                    >
                      管理 MCP
                    </Button>
                  )}
                </div>
              </footer>
            ) : null}
          </DialogContent>
        )}
      </Dialog>
      <Dialog
        open={!!removal}
        onOpenChange={(open) => {
          if (!open && !rowPending.current) {
            setRowError(undefined);
            setRemoval(undefined);
          }
        }}
      >
        {removal && (
          <DialogContent
            className="kite-client kite-storefront-dialog"
            showCloseButton={false}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const trigger = removal.trigger;
              (trigger?.isConnected ? trigger : search.current)?.focus({ preventScroll: true });
            }}
          >
            <DialogTitle>删除 {removal.name}？</DialogTitle>
            <DialogDescription>
              {removal.kind === 'plugin'
                ? '删除插件会移除仓库文件，正在使用它的任务可能受影响。'
                : '此操作会从当前 Kite 配置中移除该条目。'}
            </DialogDescription>
            {rowError?.id === removal.id && <p role="alert">{rowError.message}</p>}
            <footer>
              <Button
                type="button"
                variant="ghost"
                disabled={!!rowAction}
                onClick={() => {
                  setRowError(undefined);
                  setRemoval(undefined);
                }}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={!!rowAction}
                aria-busy={rowAction === removal.id || undefined}
                onClick={async () => {
                  if (await runRowAction(removal.id, removal.remove)) setRemoval(undefined);
                }}
              >
                删除
              </Button>
            </footer>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
  return (
    <div className="kite-storefront-scroll" ref={scrollViewport}>
      {storefront}
    </div>
  );
}
