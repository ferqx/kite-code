import {
  Button,
  ButtonSpinner,
  NativeButton,
  PluginIdentity,
  ScrollArea,
} from '@kite-ai/ui/desktop';
import type { ReactNode, Ref } from 'react';
import {
  appHasAccount,
  appStatus,
  appStatusLabels,
  trialDraft,
  type useAppInstall,
} from './native-app-catalogue';
import { nativeMarketSourceLabels } from './native-market-source-labels';
import './native-plugin-artwork.css';
import { apps, type PluginApp, pluginApp } from './plugin-apps';
import type { NativeInstalledPlugin } from './plugin-bridge';

const iconPaths = {
  Checklist: 'M9 6h12M9 12h12M9 18h12M3 6l1 1 2-2m-3 7 1 1 2-2m-3 7 1 1 2-2',
  FileText: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 12h8m-8 4h6',
  Comments: 'M6 17l-3 3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3ZM8 9h8m-8 4h5',
  Workflow: 'M3 4h6v6H3zm12 10h6v6h-6zm-9-4v5a2 2 0 0 0 2 2h7m0-10h6m-3-3v6',
  Chart: 'M4 4v15a1 1 0 0 0 1 1h16M9 15v-4m5 4V5m5 10V8',
  Calendar:
    'M7 3v4m10-4v4M3 10h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm2 9h2m3 0h2',
  PullRequest:
    'M5 9a3 3 0 1 0 0-6 3 3 0 1 0 0 6Zm0 0v6m0 6a3 3 0 1 0 0-6 3 3 0 1 0 0 6Zm14 0a3 3 0 1 0 0-6 3 3 0 1 0 0 6Zm0-6V9a3 3 0 0 0-3-3h-4m3-3-3 3 3 3',
  More: 'M5 12h.01M12 12h.01M19 12h.01',
  BookOpen: 'M12 6c-2-2-5-3-9-2v14c4-1 7 0 9 2 2-2 5-3 9-2V4c-4-1-7 0-9 2v14',
  ChevronRight: 'm9 18 6-6-6-6',
  Plus: 'M12 5v14M5 12h14',
  Search: 'm21 21-4.4-4.4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  Box: 'm12 3 9 5v9l-9 5-9-5V8l9-5Zm0 10L3 8m9 5 9-5m-9 5v9M7.5 5.5l9 5',
  Copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
  Check: 'm5 12 4 4L20 5',
  ChevronDown: 'm6 9 6 6 6-6',
  Lock: 'M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm1 0V7a5 5 0 0 1 10 0v3m-5 5v2',
  X: 'm6 6 12 12M18 6 6 18',
} as const;

export function StoreIcon({ name, size }: { name: keyof typeof iconPaths; size: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'More' ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={iconPaths[name]} />
    </svg>
  );
}

// Details share the catalogue column and one reading surface, including the introduction.
export function CatalogueDetail({
  id,
  title,
  label,
  mark,
  cover,
  source,
  detailFocus,
  description,
  extra,
  children,
  viewport,
  footer,
}: {
  id: string;
  title: string;
  label: string;
  mark?: ReactNode;
  cover?: 'skill' | 'package';
  source?: ReactNode;
  detailFocus: Ref<HTMLHeadingElement>;
  description?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  viewport?: Ref<HTMLElement>;
}) {
  // A full manifest paragraph belongs in the reading column, not on the illustration.
  const summary = description && (
    <p className="plugin-entry-summary" dir="auto">
      {description}
    </p>
  );
  const separate = cover && typeof description === 'string' && description.length > 120;
  return (
    <article ref={viewport} className="plugin-entry" id={id} aria-label={label}>
      <header className={cover ? 'plugin-entry-heading plugin-cover' : 'plugin-entry-heading'}>
        {mark}
        <div className="plugin-entry-identity">
          {source && (
            <div className="plugin-entry-source">
              <StoreIcon name={cover === 'skill' ? 'BookOpen' : 'Box'} size={16} />
              {source}
            </div>
          )}
          <h2 ref={detailFocus} tabIndex={-1} dir="auto">
            {title}
          </h2>
          {!separate && summary}
        </div>
        {extra && <div className="plugin-entry-actions">{extra}</div>}
      </header>
      {cover === 'skill' ? (
        <>
          <ScrollArea
            className="skill-reading"
            viewportProps={{ tabIndex: 0, 'aria-label': '技能内容' }}
            viewportClassName="skill-reading-viewport"
          >
            {separate && summary}
            {children}
          </ScrollArea>
          {footer}
        </>
      ) : (
        <>
          {separate && summary}
          {children}
        </>
      )}
    </article>
  );
}

type CardProps = {
  id: string;
  name: string;
  label?: string;
  description?: string;
  meta?: string;
  active?: boolean;
  skill?: boolean;
  disabled?: boolean;
  open(origin: HTMLElement): void;
  action?: ReactNode;
  error?: string;
};

export function CatalogueCard({
  id,
  name,
  label,
  description,
  meta,
  active,
  skill,
  disabled,
  open,
  action,
  error,
}: CardProps) {
  return (
    <li className="kite-marketplace-card" data-marketplace-entry={id}>
      <NativeButton
        className="kite-marketplace-card-entry"
        type="button"
        disabled={disabled}
        aria-label={label ?? `查看 ${name} 详情`}
        onClick={(event) => open(event.currentTarget)}
      >
        {skill ? (
          <span className="kite-skill-icon">
            <StoreIcon name="BookOpen" size={19} />
          </span>
        ) : (
          <PluginIdentity id={id} name={name} />
        )}
        <span className="kite-marketplace-card-copy">
          <span className="kite-marketplace-card-title">
            <strong title={name} dir="auto">
              {name}
            </strong>
            {meta && (
              <span className="kite-marketplace-card-meta" data-connected={active || undefined}>
                {meta}
              </span>
            )}
          </span>
          {description && (
            <span className="kite-marketplace-description" title={description} dir="auto">
              {description}
            </span>
          )}
        </span>
        {skill && <StoreIcon name="ChevronRight" size={15} />}
      </NativeButton>
      {action}
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

export function InstallButton({
  app,
  installation,
  disabled,
  details,
  onInstall,
}: {
  app: PluginApp;
  installation: ReturnType<typeof useAppInstall>;
  disabled?: boolean;
  details?: boolean;
  onInstall(trigger: HTMLElement): void;
}) {
  const busy = installation.busy === app.entryId;
  const failure = installation.failure?.entryId === app.entryId ? installation.failure : undefined;
  const label = installation.needsCheck(app.entryId)
    ? '核对安装结果'
    : failure
      ? '重试安装'
      : details
        ? '安装插件'
        : '安装';
  const hint = app.bearer ? '安装后使用个人访问令牌' : '安装后在系统默认浏览器中授权';
  return (
    <Button
      type="button"
      size="sm"
      variant={details ? 'default' : 'secondary'}
      className={details ? 'primary' : undefined}
      title={hint}
      aria-description={hint}
      aria-label={details ? label : `${label} ${app.name}`}
      aria-busy={busy || undefined}
      disabled={!!installation.busy || disabled}
      onClick={(event) => onInstall(event.currentTarget)}
    >
      {busy ? <ButtonSpinner active /> : !failure && <StoreIcon name="Plus" size={15} />}
      {label}
    </Button>
  );
}

export function PluginCards({
  plugins,
  versions,
  installation,
  query,
  installedOnly,
  disabled,
  onOpen,
  onInstall,
  onTryExample,
  empty,
  onClearSearch,
}: {
  plugins: readonly NativeInstalledPlugin[];
  versions?: Readonly<Record<string, string>>;
  installation: ReturnType<typeof useAppInstall>;
  query: string;
  installedOnly: boolean;
  disabled: boolean;
  onOpen(trigger: HTMLElement, plugin: NativeInstalledPlugin | PluginApp, login?: boolean): void;
  onInstall(trigger: HTMLElement, app: PluginApp): void;
  onTryExample?(draft: string): void;
  empty: boolean;
  onClearSearch(): void;
}) {
  const sources = nativeMarketSourceLabels(plugins);
  const entries: (NativeInstalledPlugin | PluginApp)[] = [
    ...apps.map(
      (app) => plugins.find((plugin) => plugin.marketplaceEntryId === app.entryId) ?? app,
    ),
    ...plugins.filter((plugin) => !pluginApp(plugin.marketplaceEntryId)),
  ];
  const cards = entries.flatMap((entry) => {
    const plugin = 'pluginId' in entry ? entry : undefined;
    if (!plugin && installedOnly) return [];
    const app = 'entryId' in entry ? entry : pluginApp(entry.marketplaceEntryId);
    const name = app?.name ?? plugin!.manifest.name;
    const description = app?.description ?? plugin?.manifest.description;
    const status = plugin && app ? appStatus(plugin) : undefined;
    const hasUpdate =
      app &&
      plugin?.manifest.version &&
      versions?.[app.entryId] &&
      plugin.manifest.version !== versions[app.entryId];
    const state = status
      ? appStatusLabels[status]
      : plugin
        ? plugin.enabled
          ? '已安装'
          : '已停用'
        : undefined;
    const repository = plugin && !app ? sources.repository(plugin) : undefined;
    const meta = [state, hasUpdate && '有新版本', repository].filter(Boolean).join(' · ');
    if (
      query &&
      ![name, description, meta, app?.category, plugin?.manifest.author?.name, plugin?.source].some(
        (value) => value?.toLowerCase().includes(query),
      )
    )
      return [];
    const id = app?.entryId ?? plugin!.pluginId;
    const trial = plugin && onTryExample ? trialDraft(plugin) : undefined;
    const connect = status === 'disconnected' || status === 'reauth' || status === 'installed';
    const action = trial ? '试用' : connect ? '连接' : '管理';
    const label = plugin && !app ? sources.label(plugin) : name;
    const locked = disabled || !!installation.busy;
    return [
      <CatalogueCard
        key={id}
        id={id}
        name={name}
        label={`查看 ${label} 详情`}
        description={description}
        meta={meta}
        active={appHasAccount(status)}
        disabled={locked}
        open={(trigger) => onOpen(trigger, entry)}
        action={
          plugin ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={locked}
              aria-label={`${action} ${label}`}
              onClick={(event) =>
                trial && onTryExample
                  ? onTryExample(trial)
                  : onOpen(event.currentTarget, plugin, connect)
              }
            >
              {action}
            </Button>
          ) : (
            <InstallButton
              app={app!}
              installation={installation}
              disabled={disabled}
              onInstall={(trigger) => onInstall(trigger, app!)}
            />
          )
        }
        error={installation.failure?.entryId === id ? installation.failure.message : undefined}
      />,
    ];
  });
  if (cards.length)
    return (
      <ul className="kite-marketplace-grid" aria-label={installedOnly ? '已安装插件' : '插件目录'}>
        {cards}
      </ul>
    );
  if (!empty) return null;
  return (
    <div className="kite-plugin-empty">
      <p role="status">{query ? '没有匹配的插件。' : '还没有安装插件。'}</p>
      {query && (
        <Button type="button" size="sm" variant="ghost" onClick={onClearSearch}>
          清除搜索
        </Button>
      )}
    </div>
  );
}
