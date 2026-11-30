import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from '@kite-ai/ui/desktop';
import { useId, useRef, useState } from 'react';
import { type NativeMcpMarketId, nativeMcpMarketPicks } from './native-mcp-market-picks';
import rawMcpDescriptions from './marketplace/mcp-descriptions.json';
import rawSkillDescriptions from './marketplace/skill-descriptions.json';
import './native-plugin-storefront.css';

const iconPaths = {
  ArrowLeft: 'M19 12H5m7-7-7 7 7 7',
  BookOpen: 'M12 6c-2-2-5-3-9-2v14c4-1 7 0 9 2 2-2 5-3 9-2V4c-4-1-7 0-9 2v14',
  ChevronRight: 'm9 18 6-6-6-6',
  FileText: 'M13 2H5v20h14V8Zm0 0v6h6M8 13h8m-8 4h8',
  Plus: 'M12 5v14M5 12h14',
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

export const pluginWorkGroups = [
  ['research', '搜索与研究'],
  ['development', '开发与调试'],
  ['content', '文档与内容'],
  ['data', '数据与分析'],
  ['design', '设计与创作'],
  ['collaboration', '协作与自动化'],
] as const;
type Work = (typeof pluginWorkGroups)[number][0];
type Kind = 'mcp' | 'skill' | 'plugin';
type Filter = 'all' | Kind;
export type StorefrontEntry = {
  id: string;
  kind: Kind;
  work: Work;
  name: string;
  description: string;
  example?: string;
  source?: { name: string; url: string };
  preset?: NativeMcpMarketId;
  sourceId?: string;
  sourceAmbiguous?: boolean;
  catalogInstall?: 'http' | 'skill';
  setupNote?: string;
  builtin?: boolean;
  featured?: boolean;
};
export type DescriptionLanguage = 'zh' | 'en';
type CatalogCopy = { source: string } & Record<
  DescriptionLanguage,
  { short: string; detail: string }
>;
const mcpDescriptions: Readonly<Record<string, CatalogCopy | undefined>> = rawMcpDescriptions;
const skillDescriptions: Readonly<Record<string, CatalogCopy | undefined>> = rawSkillDescriptions;
const presetDescriptions: Record<NativeMcpMarketId, string> = {
  Context7: 'cline:mcp:context7',
  'Microsoft-Learn': 'cline:mcp:microsoft-learn',
};

function getCatalogDescription(entry: StorefrontEntry): CatalogCopy | undefined {
  if (entry.kind === 'skill') return skillDescriptions[entry.id];
  if (entry.kind !== 'mcp') return;
  return mcpDescriptions[entry.preset ? presetDescriptions[entry.preset] : entry.id];
}

export type PluginStoreDestination =
  | { kind: 'register' }
  | { kind: 'preset'; id: NativeMcpMarketId }
  | { kind: 'mcp'; id: string }
  | { kind: 'mcp-list' }
  | { kind: 'catalog'; id: string };

export const curatedPluginEntries: readonly StorefrontEntry[] = [
  ...nativeMcpMarketPicks.map(
    (pick): StorefrontEntry => ({
      id: 'featured:' + pick.id,
      kind: 'mcp',
      work: 'development',
      name: pick.name,
      description: pick.description,
      example: pick.example,
      source: { name: pick.publisher, url: pick.documentation },
      preset: pick.id,
      featured: true,
    }),
  ),
];

export function selectPluginEntries(
  entries: readonly StorefrontEntry[],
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
          pluginWorkGroups.find(([id]) => id === entry.work)?.[1],
        ].some((value) => value?.toLowerCase().includes(search))),
  );
}

export function NativePluginStorefront({
  entries,
  onOpenSettings,
  onTryExample,
  available,
  onDetailChange,
  descriptionLanguage = 'zh',
}: {
  entries: readonly StorefrontEntry[];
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
  const [detailId, setDetailId] = useState<string>();
  const detail = entries.find((entry) => !entry.builtin && entry.id === detailId);
  const detailCopy = detail ? getCatalogDescription(detail) : undefined;
  const origin = useRef<HTMLElement>(null);
  const categoryOrigin = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const visible = selectPluginEntries(entries, type, work, work ? localQuery : query);
  const featured = visible.filter((entry) => entry.featured).slice(0, 6);
  const featuredIds = new Set(featured.map((entry) => entry.id));
  const label = pluginWorkGroups.find(([id]) => id === work)?.[1];
  function show(entry: StorefrontEntry, trigger: HTMLElement) {
    origin.current = trigger;
    setDetailId(entry.id);
    onDetailChange?.(true);
  }
  function close(restore: boolean) {
    setDetailId(undefined);
    onDetailChange?.(false);
    if (restore)
      requestAnimationFrame(() => {
        (origin.current?.isConnected ? origin.current : search.current)?.focus({
          preventScroll: true,
        });
      });
  }
  function handoff(destination: PluginStoreDestination) {
    const target = origin.current?.isConnected ? origin.current : search.current;
    if (!target) return;
    close(false);
    onOpenSettings(destination, target);
  }
  function rows(items: readonly StorefrontEntry[]) {
    return (
      <ul className="kite-storefront-rows">
        {items.map((item) => {
          const icon = item.kind === 'skill' ? 'FileText' : 'BookOpen';
          const copy = getCatalogDescription(item);
          const summary = copy?.[descriptionLanguage].short ?? item.description;
          return (
            <li key={item.id} className="kite-storefront-row">
              <button
                type="button"
                className="kite-storefront-entry"
                aria-label={`查看 ${item.name} 详情`}
                onClick={(event) => show(item, event.currentTarget)}
              >
                <span className="kite-storefront-icon" data-kind={item.kind}>
                  <StoreIcon name={icon} size={17} />
                </span>
                <span className="kite-storefront-entry-copy">
                  <strong>
                    {item.name} {item.sourceId && <small>已添加</small>}
                  </strong>
                  <span title={summary} lang={copy ? descriptionLanguage : undefined}>
                    {summary}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <section className="kite-plugin-storefront" aria-labelledby={headingId}>
      {work && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setWork(undefined);
            setLocalQuery('');
            requestAnimationFrame(() =>
              (categoryOrigin.current?.isConnected
                ? categoryOrigin.current
                : search.current
              )?.focus({ preventScroll: true }),
            );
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
              onClick={(event) => onOpenSettings({ kind: 'register' }, event.currentTarget)}
            >
              <StoreIcon name="Plus" size={15} />
              添加插件
            </Button>
          )}
        </div>
      </div>
      {!work && (
        <fieldset className="kite-storefront-filters" aria-label="插件类型">
          {(
            [
              ['all', '全部'],
              ['mcp', 'MCP'],
              ['skill', '技能'],
              ['plugin', '插件包'],
            ] as const
          ).map(([id, name]) => (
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
      {work ? (
        <div className="kite-storefront-category">
          <nav aria-label="用途分类">
            {pluginWorkGroups.map(([id, title]) => (
              <Button
                key={id}
                type="button"
                variant="ghost"
                aria-current={work === id ? 'page' : undefined}
                onClick={() => {
                  setWork(id);
                  setLocalQuery('');
                }}
              >
                {title}
              </Button>
            ))}
          </nav>
          <div>
            {visible.length ? (
              rows(visible)
            ) : (
              <p className="kite-storefront-empty">
                {localQuery.trim() ? '没有匹配的插件' : '此分类暂无插件'}
              </p>
            )}
          </div>
        </div>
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
          {pluginWorkGroups.map(([id, title]) => {
            const items = visible.filter((entry) => entry.work === id);
            if (items.length === 0) return null;
            return (
              <section className="kite-storefront-shelf" key={id} aria-label={title}>
                <header>
                  <h2>{title}</h2>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`${title}：更多`}
                    onClick={(event) => {
                      categoryOrigin.current = event.currentTarget;
                      setLocalQuery('');
                      setWork(id);
                      requestAnimationFrame(() => search.current?.focus({ preventScroll: true }));
                    }}
                  >
                    更多
                    <StoreIcon name="ChevronRight" size={14} />
                  </Button>
                </header>
                {rows(items.filter((entry) => !featuredIds.has(entry.id)).slice(0, 4))}
              </section>
            );
          })}
        </>
      )}
      <Dialog
        open={!!detail}
        onOpenChange={(value) => {
          if (!value) close(true);
        }}
      >
        {detail && (
          <DialogContent
            className="kite-client kite-storefront-dialog"
            showCloseButton={false}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <header>
              <DialogTitle>{detail.name}</DialogTitle>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭详情"
                onClick={() => close(true)}
              >
                <StoreIcon name="X" size={16} />
              </Button>
            </header>
            <DialogDescription lang={detailCopy ? descriptionLanguage : undefined}>
              {detailCopy?.[descriptionLanguage].detail ?? detail.description}
            </DialogDescription>
            {detail.source && (
              <a
                className="kite-storefront-source"
                href={detail.source.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {detail.source.name}
              </a>
            )}
            {detail.setupNote && <p className="kite-storefront-setup-note">{detail.setupNote}</p>}
            <footer>
              {detail.sourceAmbiguous ? (
                <Button
                  type="button"
                  disabled={!available}
                  onClick={() => handoff({ kind: 'mcp-list' })}
                >
                  管理
                </Button>
              ) : detail.sourceId ? (
                <Button
                  type="button"
                  disabled={!available}
                  onClick={() => handoff({ kind: 'mcp', id: detail.sourceId! })}
                >
                  管理
                </Button>
              ) : detail.preset ? (
                <Button
                  type="button"
                  disabled={!available}
                  onClick={() => handoff({ kind: 'preset', id: detail.preset! })}
                >
                  添加 MCP
                </Button>
              ) : detail.catalogInstall ? (
                <Button
                  type="button"
                  disabled={!available}
                  onClick={() => handoff({ kind: 'catalog', id: detail.id })}
                >
                  {detail.catalogInstall === 'http' ? '配置 MCP' : '添加技能'}
                </Button>
              ) : detail.example && onTryExample ? (
                <Button
                  type="button"
                  onClick={() => {
                    const example = detail.example;
                    if (example) {
                      close(false);
                      onTryExample(example);
                    }
                  }}
                >
                  在新会话试用
                </Button>
              ) : null}
            </footer>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
