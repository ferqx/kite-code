import type { UserSkillCataloguePage } from '@kite-ai/client';
import {
  Button,
  Input,
  NativeButton,
  PluginIdentity,
  SettingsNavigationIcon,
  Spinner,
} from '@kite-ai/ui/desktop';
import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  appSignIn,
  appStatus,
  appStatusLabels,
  trialDraft,
  useAppInstall,
} from './native-app-catalogue';
import type { NativeSettingsRequestPort } from './native-bridge';
import { useMarketCatalogue } from './native-plugin-catalogue';
import { type PluginStoreDestination, StoreIcon } from './native-plugin-storefront';
import type { NativeSettingsState } from './native-settings-bridge';
import { watchNativeSkillMutations } from './native-skill-mutations';
import { readNativeSkillCatalogue } from './native-skills';
import { marketSkillKey } from './native-skills-settings';
import { apps } from './plugin-apps';
import './native-plugin-marketplace.css';

type Category = 'plugins' | 'skills';
const labels = { plugins: '插件', skills: '技能' };
type PluginPageState = Pick<
  NativeSettingsState,
  'generation' | 'storeId' | 'workspaceId' | 'pluginMcpSessionId'
>;
export type NativeMarketplaceBrowseState = {
  identity: string;
  tab: Category;
  searches: Record<Category, string>;
  scroll: Record<Category, number>;
};
type Card = {
  id: string;
  name: string;
  description: string;
  meta: string;
  connected?: boolean;
  target: PluginStoreDestination;
  action?: { label: string; run(origin: HTMLButtonElement): void; busy?: boolean };
};

export function NativePluginsPage({
  bridge,
  state,
  settingsOpen,
  selectingSession = false,
  registrationRevision,
  onOpenSettings,
  onTryExample,
  marketplaceBrowse,
  focusSearchOnBrowse,
}: {
  bridge: NativeSettingsRequestPort;
  state: PluginPageState;
  settingsOpen: boolean;
  selectingSession?: boolean;
  registrationRevision?: number;
  onOpenSettings(destination: PluginStoreDestination, origin: HTMLElement): void;
  onTryExample?(draft: string): void;
  marketplaceBrowse?: RefObject<NativeMarketplaceBrowseState | undefined>;
  focusSearchOnBrowse?: RefObject<boolean>;
}) {
  const { generation, storeId, workspaceId } = state;
  const catalogue = useMarketCatalogue(
    bridge,
    generation,
    storeId,
    workspaceId,
    settingsOpen || selectingSession,
    registrationRevision,
  );
  const installation = useAppInstall(bridge, state);
  const identity = JSON.stringify([generation, storeId]);
  const last = marketplaceBrowse?.current;
  const saved = last?.identity === identity ? last : undefined;
  const [tab, setTab] = useState<Category>(saved?.tab ?? 'plugins');
  const [searches, setSearches] = useState(saved?.searches ?? { plugins: '', skills: '' });
  const viewport = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  // Keep keyboard focus below the sticky filters when search wraps onto its own line.
  useLayoutEffect(() => {
    const list = viewport.current,
      header = controls.current;
    if (!list || !header) return;
    const update = () => {
      list.style.scrollPaddingBlockStart = `${header.offsetHeight}px`;
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef(saved?.scroll ?? { plugins: 0, skills: 0 });
  const [skills, setSkills] = useState<UserSkillCataloguePage>();
  const [skillFailed, setSkillFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const id = useId();
  const term = searches[tab].trim().toLowerCase();
  const isPlugins = tab === 'plugins';
  const plugins = catalogue.plugins;
  // During selection handoff a store-wide read could open the dialog without its intended session.
  const waiting =
    !!storeId &&
    (selectingSession || (!plugins && !catalogue.error) || (!isPlugins && !skills && !skillFailed));
  useLayoutEffect(() => {
    if (marketplaceBrowse)
      marketplaceBrowse.current = { identity, tab, searches, scroll: scroll.current };
  }, [identity, marketplaceBrowse, tab, searches]);
  useLayoutEffect(() => {
    if (!settingsOpen && focusSearchOnBrowse?.current) {
      focusSearchOnBrowse.current = false;
      search.current?.focus({ preventScroll: true });
    }
  }, [settingsOpen, focusSearchOnBrowse]);
  useLayoutEffect(() => {
    if (waiting || !viewport.current) return;
    viewport.current.scrollTop = scroll.current[tab];
  }, [waiting, tab]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit retries and the registered catalogue revision trigger a local read.
  useEffect(() => {
    if (isPlugins || settingsOpen || !storeId) return;
    const scope = { generation, storeId };
    const controller = new AbortController();
    const { signal } = controller;
    void readNativeSkillCatalogue({ bridge, scope, signal, isCurrent: () => !signal.aborted })
      .then((page) => {
        if (signal.aborted) return;
        if (page.availability === 'available') {
          setSkills(page);
          setSkillFailed(false);
        } else setSkillFailed(true);
      })
      .catch(() => {
        if (!signal.aborted) setSkillFailed(true);
      });
    const unwatch = watchNativeSkillMutations(bridge, scope, () => setReload((v) => v + 1));
    return () => {
      controller.abort();
      unwatch();
    };
  }, [bridge, generation, storeId, isPlugins, settingsOpen, reload, registrationRevision]);

  const cards: Card[] = [];
  if (isPlugins) {
    for (const app of apps) {
      const { entryId, name, description } = app;
      const installed = plugins?.find((plugin) => plugin.marketplaceEntryId === entryId);
      const status = installed && appStatus(installed);
      const bundled = catalogue.bundledVersions?.[entryId];
      const hasUpdate =
        installed?.manifest.version && bundled && installed.manifest.version !== bundled;
      const failed = installation.failure?.entryId === entryId ? installation.failure : undefined;
      const busy = installation.busy === entryId;
      const trial = installed && onTryExample ? trialDraft(installed) : undefined;
      const target = { kind: 'app', id: entryId } as const;
      const manage =
        installed && (status === 'disabled' || status === 'unavailable' || status === 'connected');
      const label = installed
        ? trial
          ? '试用'
          : manage
            ? '管理'
            : '连接'
        : busy
          ? '安装中'
          : installation.needsCheck(entryId)
            ? '核对安装结果'
            : failed
              ? '重试安装'
              : '安装';
      cards.push({
        id: entryId,
        name,
        description,
        meta: status
          ? hasUpdate
            ? `${appStatusLabels[status]} · 有新版本`
            : appStatusLabels[status]
          : app.bearer
            ? '个人访问令牌'
            : state.pluginMcpSessionId
              ? '安装后在浏览器授权'
              : '需打开会话后授权',
        connected: status === 'connected',
        target,
        action: {
          label,
          busy,
          async run(origin) {
            if (trial && onTryExample) {
              onTryExample(trial);
              return;
            }
            if (installed) {
              onOpenSettings(
                manage
                  ? { kind: 'plugin', id: installed.pluginId }
                  : { ...target, signIn: appSignIn(installed, state) },
                origin,
              );
              return;
            }
            const result = await installation.install(entryId);
            if (!result) return;
            catalogue.include(result.plugin);
            if (origin.isConnected) onOpenSettings({ ...target, signIn: result.signIn }, origin);
          },
        },
      });
    }
    for (const plugin of plugins ?? []) {
      if (apps.some((app) => app.entryId === plugin.marketplaceEntryId)) continue;
      const target = { kind: 'plugin', id: plugin.pluginId } as const;
      cards.push({
        id: plugin.pluginId,
        name: plugin.manifest.name,
        description: plugin.manifest.description ?? '',
        meta: plugin.enabled ? '已安装' : '已停用',
        target: { kind: 'plugin-detail', id: plugin.pluginId },
        action: { label: '管理', run: (origin) => onOpenSettings(target, origin) },
      });
    }
  } else {
    for (const skill of skills?.entries ?? []) {
      const origin = skill.source?.scope === 'user' ? '个人技能' : '内置技能';
      cards.push({
        id: skill.id,
        name: skill.name || skill.id,
        description: skill.description?.trim() || '无描述',
        meta: skill.state === 'unavailable' ? '暂不可用' : skill.enabled ? origin : '已停用',
        target: { kind: 'skill', id: skill.id },
      });
    }
    for (const plugin of plugins ?? []) {
      for (const skill of plugin.skills) {
        const id = marketSkillKey(plugin, skill.name);
        const enabled = plugin.enabled && !plugin.disabledComponents?.skill?.includes(skill.name);
        cards.push({
          id,
          name: skill.name,
          description: skill.description,
          meta: enabled ? plugin.manifest.name : `${plugin.manifest.name} · 已停用`,
          target: { kind: 'skill', id },
        });
      }
    }
  }
  const visible = cards.filter(
    (card) =>
      !term ||
      [card.name, card.description, card.meta].some((text) => text.toLowerCase().includes(term)),
  );
  const error = !storeId
    ? '暂时无法读取当前配置。'
    : catalogue.error || (!isPlugins && skillFailed ? '暂时无法读取技能。' : undefined);
  const locked = !!installation.busy || settingsOpen || selectingSession || !storeId;
  function changeTab(next: Category) {
    if (next === tab) return;
    setTab(next);
  }
  return (
    <div
      className="kite-storefront-scroll utility-page-scrollbar"
      ref={viewport}
      onScroll={(event) => {
        if (!waiting) scroll.current[tab] = event.currentTarget.scrollTop;
      }}
    >
      <section
        className="kite-plugin-storefront kite-marketplace utility-page-content"
        aria-label="插件"
      >
        <div ref={controls} className="kite-marketplace-controls utility-page-top">
          <header className="utility-page-heading">
            <h1>插件</h1>
            <div className="kite-marketplace-toolbar-actions">
              <Button
                type="button"
                size="default"
                variant="ghost"
                disabled={locked}
                onClick={(event) =>
                  onOpenSettings(
                    { kind: isPlugins ? 'plugin-list' : 'skill-list' },
                    event.currentTarget,
                  )
                }
              >
                <StoreIcon name="Box" size={16} />
                {isPlugins ? '已安装' : '管理技能'}
              </Button>
              <Button
                type="button"
                size="default"
                className="primary"
                disabled={locked}
                aria-haspopup="dialog"
                onClick={(event) =>
                  onOpenSettings(
                    { kind: isPlugins ? 'register' : 'add-skill' },
                    event.currentTarget,
                  )
                }
              >
                <StoreIcon name="Plus" size={16} />
                添加{labels[tab]}
              </Button>
            </div>
          </header>
          <div className="utility-page-toolbar">
            <div role="tablist" className="utility-page-filters" aria-label="插件分类">
              {(['plugins', 'skills'] as const).map((key) => (
                <Button
                  key={key}
                  type="button"
                  role="tab"
                  id={`${id}-${key}`}
                  aria-selected={tab === key}
                  aria-controls={`${id}-content`}
                  tabIndex={tab === key ? 0 : -1}
                  variant="plain"
                  onClick={() => changeTab(key)}
                  onKeyDown={(event) => {
                    if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                    event.preventDefault();
                    const next =
                      event.key === 'Home'
                        ? 'plugins'
                        : event.key === 'End'
                          ? 'skills'
                          : isPlugins
                            ? 'skills'
                            : 'plugins';
                    changeTab(next);
                    document.getElementById(`${id}-${next}`)?.focus({ preventScroll: true });
                  }}
                >
                  {labels[key]}
                </Button>
              ))}
            </div>
            <label htmlFor={`${id}-search`} className="kite-marketplace-search utility-page-search">
              <span className="sr-only">搜索{labels[tab]}</span>
              <SettingsNavigationIcon name="webSearch" />
              <Input
                ref={search}
                id={`${id}-search`}
                type="search"
                placeholder={`搜索${labels[tab]}`}
                maxLength={250}
                value={searches[tab]}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  scroll.current[tab] = 0;
                  if (viewport.current) viewport.current.scrollTop = 0;
                  setSearches((prior) => ({ ...prior, [tab]: value }));
                }}
              />
            </label>
          </div>
        </div>
        <div
          role="tabpanel"
          id={`${id}-content`}
          aria-labelledby={`${id}-${tab}`}
          aria-busy={waiting}
          className="kite-marketplace-list"
        >
          {error && (
            <p role="alert">
              {error}{' '}
              {storeId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    catalogue.refresh();
                    setReload((v) => v + 1);
                  }}
                >
                  重试
                </Button>
              )}
            </p>
          )}
          {waiting ? (
            <div className="kite-marketplace-loading">
              <Spinner aria-label={`读取${labels[tab]}`} />
            </div>
          ) : !visible.length && !error ? (
            <p className="kite-plugin-empty">
              {term ? `没有匹配的${labels[tab]}` : '还没有技能。可添加包含 SKILL.md 的本地目录。'}
            </p>
          ) : (
            <ul className="kite-marketplace-grid" data-apps={isPlugins || undefined}>
              {visible.map((card) => (
                <li
                  className="kite-marketplace-card"
                  key={card.id}
                  data-app={isPlugins || undefined}
                  data-marketplace-entry={card.id}
                >
                  <NativeButton
                    className="kite-marketplace-card-entry"
                    type="button"
                    aria-label={`查看 ${card.name} 详情`}
                    disabled={locked}
                    aria-haspopup="dialog"
                    onClick={(event) => onOpenSettings(card.target, event.currentTarget)}
                  >
                    {isPlugins ? (
                      <PluginIdentity id={card.id} name={card.name} />
                    ) : (
                      <span className="kite-skill-icon">
                        <StoreIcon name="BookOpen" size={19} />
                      </span>
                    )}
                    <span className="kite-marketplace-card-copy">
                      <strong title={card.name}>{card.name}</strong>
                      {!isPlugins && (
                        <span className="kite-marketplace-description" title={card.description}>
                          {card.description}
                        </span>
                      )}
                      <span
                        className="kite-marketplace-card-meta"
                        data-connected={card.connected || undefined}
                      >
                        {card.meta}
                      </span>
                    </span>
                  </NativeButton>
                  {card.action && (
                    <div className="kite-marketplace-card-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`${card.action.label} ${card.name}`}
                        aria-busy={card.action.busy || undefined}
                        disabled={locked || !!catalogue.error}
                        onClick={(event) => card.action?.run(event.currentTarget)}
                      >
                        {card.action.label}
                      </Button>
                    </div>
                  )}
                  {isPlugins && <p className="kite-app-card-summary">{card.description}</p>}
                  {installation.failure?.entryId === card.id && (
                    <p role="alert">{installation.failure.message}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
