import {
  Button,
  ButtonSpinner,
  NativeButton,
  PluginIdentity,
  ScrollArea,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import type { ReactNode, Ref } from 'react';
import { appStatus, trialDraft, type useAppInstall } from './native-app-catalogue';
import { ConnectionCountdown } from './native-app-token-installation';
import {
  type NativeCatalogueConnection,
  nativeCatalogueConnections,
} from './native-catalogue-connections';
import { nativeMarketSourceLabels } from './native-market-source-labels';
import { catalogueText } from './native-plugin-display';

import '../../../packages/plugins/assets/cover/artwork.css';
import {
  type AppCategoryFilter,
  appCategoryLabels,
  appEcosystemLabels,
  apps,
  matchesAppCategory,
  type PluginApp,
  pluginApp,
} from '@kite-ai/plugins';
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
  Grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  Code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18',
  Cloud: 'M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19 11a3.5 3.5 0 0 1-.5 7Z',
  Palette:
    'M12 3a9 9 0 1 0 0 18h1.5a1.5 1.5 0 0 0 1-2.6 1.5 1.5 0 0 1 1-2.6H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3ZM7 10h.01M10 7h.01M14 7h.01M17 10h.01',
  Headset:
    'M3 13v-1a9 9 0 0 1 18 0v1m-18 0h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H3zm18 0h-2a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2zm0 5a3 3 0 0 1-3 3h-4',
  MapPin: 'M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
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

const appCategoryIcons = {
  all: 'Grid',
  collaboration: 'Comments',
  projects: 'Checklist',
  knowledge: 'BookOpen',
  development: 'Code',
  research: 'Search',
  infrastructure: 'Cloud',
  data: 'Chart',
  design: 'Palette',
  support: 'Headset',
  maps: 'MapPin',
  custom: 'Box',
} satisfies Record<AppCategoryFilter, keyof typeof iconPaths>;

export function AppCategoryIcon({ category }: { category: AppCategoryFilter }) {
  return <StoreIcon name={appCategoryIcons[category]} size={15} />;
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
  const settingsCopy = useTranslation('settings');

  const summary = description && (
    <p
      className="plugin-entry-summary"
      dir="auto"
      title={cover === 'skill' && typeof description === 'string' ? description : undefined}
    >
      {description}
    </p>
  );
  const separate =
    cover === 'package' && typeof description === 'string' && description.length > 120;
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
            viewportProps={{
              tabIndex: 0,
              'aria-label': settingsCopy('pluginStorefrontSkillContent'),
            }}
            viewportClassName="skill-reading-viewport"
          >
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
}: CardProps) {
  const settingsCopy = useTranslation('settings');

  return (
    <li className="kite-marketplace-card" data-marketplace-entry={id}>
      <NativeButton
        className="kite-marketplace-card-entry"
        type="button"
        disabled={disabled}
        aria-label={label ?? settingsCopy('view0Details', { 0: String(name) })}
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
            <strong dir="auto">{name}</strong>
            {meta && (
              <span className="kite-marketplace-card-meta" data-connected={active || undefined}>
                {meta}
              </span>
            )}
          </span>
          {description && (
            <span className="kite-marketplace-description" dir="auto">
              {description}
            </span>
          )}
        </span>
        {skill && <StoreIcon name="ChevronRight" size={15} />}
      </NativeButton>
      {action}
    </li>
  );
}

export function InstallButton({
  app,
  installation,
  disabled,
  details,
  setupHint,
  form,
  deadline,
  onInstall,
}: {
  app: Pick<PluginApp, 'entryId' | 'name' | 'automatic' | 'personalToken' | 'credentialGuide'>;
  installation: ReturnType<typeof useAppInstall>;
  disabled?: boolean;
  details?: boolean;
  setupHint?: string;
  form?: string;
  deadline?: number;
  onInstall?(trigger: HTMLElement): void;
}) {
  const settingsCopy = useTranslation('settings');

  const busy = deadline !== undefined || installation.busy === app.entryId;
  const check = !form && details && installation.needsCheck(app.entryId);
  const label = check ? settingsCopy('checkConnectionResult') : settingsCopy('connect');
  const hint =
    setupHint ??
    (app.automatic
      ? undefined
      : app.personalToken
        ? settingsCopy('connectUsing0', {
            0: String(
              catalogueText(app.credentialGuide?.label) ?? settingsCopy('personalAccessToken'),
            ),
          })
        : settingsCopy('authorizeInYourDefaultBrowserAfter'));
  return (
    <Button
      type={form ? 'submit' : 'button'}
      form={form}
      size="sm"
      variant={details ? 'default' : 'secondary'}
      className={details ? 'primary disabled:opacity-50' : undefined}
      title={details ? hint : undefined}
      aria-description={hint}
      aria-label={details ? label : `${label} ${catalogueText(app.name)}`}
      aria-busy={busy || undefined}
      disabled={!!installation.busy || busy || disabled}
      onClick={onInstall ? (event) => onInstall(event.currentTarget) : undefined}
    >
      {deadline !== undefined ? (
        <ConnectionCountdown deadline={deadline} />
      ) : busy ? (
        <ButtonSpinner active />
      ) : (
        !check && <StoreIcon name="Plus" size={15} />
      )}
      {deadline === undefined &&
        (busy && details ? settingsCopy('pluginStorefrontConnecting') : label)}
    </Button>
  );
}

export function PluginCards({
  plugins,
  category = 'all',
  versions,
  installation,
  query,
  disabled,
  onOpen,
  onOpenGuide,
  onInstall,
  onTryExample,
  empty,
  onClearSearch,
}: {
  plugins: readonly NativeInstalledPlugin[];
  category?: AppCategoryFilter;
  versions?: Readonly<Record<string, string>>;
  installation: ReturnType<typeof useAppInstall>;
  query: string;
  disabled: boolean;
  onOpen(trigger: HTMLElement, plugin: NativeInstalledPlugin | PluginApp, login?: boolean): void;
  onOpenGuide(trigger: HTMLElement, guide: NativeCatalogueConnection): void;
  onInstall(trigger: HTMLElement, app: PluginApp): void;
  onTryExample?(draft: string): void;
  empty: boolean;
  onClearSearch(): void;
}) {
  const settingsCopy = useTranslation('settings');

  const sources = nativeMarketSourceLabels(plugins);
  const entries: (NativeInstalledPlugin | PluginApp)[] = [
    ...apps.map(
      (app) =>
        plugins.find(
          (plugin) =>
            plugin.marketplaceEntryId === app.entryId &&
            (!app.retired || plugin.installationComplete),
        ) ?? app,
    ),
    ...plugins.filter((plugin) => !pluginApp(plugin.marketplaceEntryId)),
  ];
  const cards = entries.flatMap((entry) => {
    const plugin = 'pluginId' in entry ? entry : undefined;
    const app = 'entryId' in entry ? entry : pluginApp(entry.marketplaceEntryId);
    if (app?.retired && !plugin) return [];
    if (!matchesAppCategory(category, plugin?.marketplaceEntryId ?? app?.entryId)) return [];
    const name = catalogueText(app?.name) ?? plugin!.manifest.name;
    const description = catalogueText(app?.description) ?? plugin?.manifest.description;
    const needsInstall = !!app && !plugin?.installationComplete;
    const status = plugin && app && !needsInstall ? appStatus(plugin) : undefined;
    const hasUpdate =
      !needsInstall &&
      app &&
      plugin?.manifest.version &&
      versions?.[app.entryId] &&
      plugin.manifest.version !== versions[app.entryId];
    const connected = status === 'connected';
    const state =
      plugin && !needsInstall ? settingsCopy(connected ? 'connected' : 'installed') : undefined;
    const repository = plugin && !app ? sources.repository(plugin) : undefined;
    const meta = [state, hasUpdate && settingsCopy('updateAvailable'), repository]
      .filter(Boolean)
      .join(' · ');
    if (
      query &&
      ![
        name,
        description,
        meta,
        catalogueText(appCategoryLabels[app?.category ?? 'custom']),
        app && catalogueText(appEcosystemLabels[app.ecosystem]),
        app?.name,
        app?.description,
        catalogueText(app?.credentialGuide?.label),
        plugin?.manifest.author?.name,
        plugin?.source,
      ].some((value) => value?.toLowerCase().includes(query))
    )
      return [];
    const id = app?.entryId ?? plugin!.pluginId;
    const trial = plugin && onTryExample ? trialDraft(plugin) : undefined;
    const action = trial ? settingsCopy('try') : settingsCopy('manage');
    const label = plugin && !app ? sources.label(plugin) : name;
    const locked = disabled || !!installation.busy;
    return [
      <CatalogueCard
        key={id}
        id={id}
        name={name}
        label={settingsCopy('view0Details', { 0: String(label) })}
        description={description}
        meta={meta}
        active={connected}
        disabled={locked}
        open={(trigger) => onOpen(trigger, entry)}
        action={
          plugin && !needsInstall ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={locked}
              aria-label={`${action} ${label}`}
              onClick={(event) =>
                trial && onTryExample ? onTryExample(trial) : onOpen(event.currentTarget, plugin)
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
      />,
    ];
  });
  for (const guide of nativeCatalogueConnections) {
    if (
      (category !== 'all' && category !== guide.category) ||
      (query &&
        ![
          guide.name,
          catalogueText(guide.description),
          catalogueText(appCategoryLabels[guide.category]),
          catalogueText(appEcosystemLabels[guide.ecosystem]),
        ].some((value) => value.toLowerCase().includes(query)))
    )
      continue;
    cards.push(
      <CatalogueCard
        key={guide.id}
        id={`guide:${guide.id}`}
        name={guide.name}
        description={catalogueText(guide.description)}
        disabled={disabled}
        open={(trigger) => onOpenGuide(trigger, guide)}
        action={
          <InstallButton
            app={{ entryId: `guide:${guide.id}`, name: guide.name }}
            installation={installation}
            disabled={disabled}
            setupHint={settingsCopy('openAppDetailsAndChooseA')}
            onInstall={(trigger) => onOpenGuide(trigger, guide)}
          />
        }
      />,
    );
  }
  if (cards.length)
    return (
      <ul className="kite-marketplace-grid" aria-label={settingsCopy('pluginDirectory')}>
        {cards}
      </ul>
    );
  if (!empty) return null;
  return (
    <div className="kite-plugin-empty">
      <p role="status">
        {query
          ? settingsCopy('noMatchingApps')
          : category === 'all'
            ? settingsCopy('noAppsYet')
            : settingsCopy('noAppsInThisCategory')}
      </p>
      {query && (
        <Button type="button" size="sm" variant="ghost" onClick={onClearSearch}>
          {settingsCopy('clearSearch')}
        </Button>
      )}
    </div>
  );
}
