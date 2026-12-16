import {
  type AppCategoryFilter,
  appCategoryLabels,
  appEcosystemLabels,
  apps,
  matchesAppCategory,
  type PluginApp,
  pluginApp,
} from '@kite-ai/plugins';
import {
  Button,
  ButtonSpinner,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  NativeButton,
  PluginIdentity,
  Spinner,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useErrorFeedback,
} from '@kite-ai/ui/desktop';
import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NativeUserMcpSubmission } from './mcp-bridge';
import {
  appHasAccount,
  appSignIn,
  appStatus,
  appStatusLabels,
  appVersionLabel,
  useAppInstall,
} from './native-app-catalogue';
import { AppTokenInstallation, installTokenApp } from './native-app-token-installation';
import type { NativeSettingsEditorControl, NativeSettingsRequestPort } from './native-bridge';
import {
  type NativeCatalogueConnection,
  nativeCatalogueConnections,
} from './native-catalogue-connections';
import { NativeGoogleWorkspace } from './native-google-workspace';
import { nativeMarketRepositoryUrl } from './native-market-repository-url';
import { nativeMarketSourceLabels } from './native-market-source-labels';
import { NativeMcpSettings } from './native-mcp-settings';
import {
  checkPluginRegistration,
  type PluginMarketAction as Pending,
  pluginComponentIssues,
  pluginError,
  removePluginAndData,
  useMarketCatalogue,
  usePluginProgress,
} from './native-plugin-catalogue';
import { pluginSession } from './native-plugin-connections';
import { PluginContents, PluginSkillRow, usePluginContentsState } from './native-plugin-contents';
import { NativePluginMcpSettings, type PluginSession } from './native-plugin-mcp-settings';
import { PluginExamples } from './native-plugin-reading';
import { NativePluginRegistrationProgress } from './native-plugin-registration-progress';
import {
  AppCategoryIcon,
  CatalogueDetail,
  InstallButton,
  PluginCards,
  StoreIcon,
} from './native-plugin-storefront';
import type { PluginPageOptions } from './native-plugins-page';
import { NativeSettingsListRow } from './native-settings-list-row';
import { type NativeSkillsListSnapshot, NativeSkillsSettings } from './native-skills-settings';
import type {
  NativeInstalledPlugin,
  NativePluginComponentToggle,
  NativePluginInspection,
  NativePluginMcpChange,
  PluginProgress,
} from './plugin-bridge';
import '../../../packages/plugins/assets/styles/native-plugins-settings.css';

const labels = { marketplace: '应用', skills: '技能', mcp: 'MCP' } as const;
const searchLabels = { marketplace: '搜索应用', skills: '搜索技能', mcp: '搜索 MCP' };
const previousConnectionPending = '版本已切换，上一版的 MCP 连接关闭结果待核对。';

function previousConnectionUnconfirmed(cause: unknown) {
  const error = cause as { code?: string; message?: string } | undefined;
  return (error?.code ?? error?.message) === 'plugin_update_previous_connection_unconfirmed';
}

type Category = keyof typeof labels;
type AddChoice = Category;
type AddRequest = {
  readonly choice: AddChoice;
  readonly trigger: HTMLElement;
  readonly workspaceId?: string;
};

export function NativePluginDirectory({
  bridge,
  generation,
  storeId,
  workspaceId,
  pluginMcpSessionId,
  submissions,
  page,
  panelHost = null,
  editorControl,
  onRequestEditorClose,
  onReturnToSession,
  onNavigate,
  onWritingChange,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  workspaceId?: string;
  pluginMcpSessionId?: string;
  submissions: readonly NativeUserMcpSubmission[];
  page: PluginPageOptions;
  panelHost?: HTMLElement | null;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  onRequestEditorClose?(): void;
  onReturnToSession?(): void;
  onNavigate?(proceed: () => void): void;
  onWritingChange(writing: boolean): void;
}) {
  const identity = JSON.stringify([generation, storeId]);
  const saved = page.browse?.current?.identity === identity ? page.browse.current : undefined;
  const [tab, setTab] = useState<Category>(saved?.tab ?? 'marketplace');
  const [installedOnly, setInstalledOnly] = useState(saved?.installedOnly ?? false);
  const [appCategory, setAppCategory] = useState<AppCategoryFilter>(saved?.appCategory ?? 'all');
  const [searches, setSearches] = useState<Partial<Record<Category, string>>>(
    saved?.searches ?? {},
  );
  const scroll = useRef({ marketplace: 0, skills: 0, mcp: 0, ...saved?.scroll });
  const search = searches[tab] ?? '';
  const query = search.trim().toLowerCase();
  const searchField = useRef<HTMLInputElement>(null);
  const catalogue = useMarketCatalogue(
    bridge,
    { generation, storeId, workspaceId },
    page.paused,
    page.registrationRevision,
  );
  const busy = !!page.selecting || (!catalogue.plugins && !catalogue.error && !!storeId);
  const browse = page.browse;
  const viewport = page.viewport;
  useLayoutEffect(() => {
    if (browse)
      browse.current = {
        identity,
        tab,
        searches,
        scroll: scroll.current,
        installedOnly,
        appCategory,
      };
  }, [browse, identity, tab, searches, installedOnly, appCategory]);
  useLayoutEffect(() => {
    if (viewport?.current && !busy) viewport.current.scrollTop = scroll.current[tab];
  }, [viewport, busy, tab]);
  function changeSearch(value: string) {
    scroll.current[tab] = 0;
    if (viewport?.current) viewport.current.scrollTop = 0;
    setSearches((prior) => ({ ...prior, [tab]: value }));
  }
  function clearSearch() {
    changeSearch('');
    searchField.current?.focus({ preventScroll: true });
  }
  const reportError = useErrorFeedback();
  const componentFlight = useRef(false);
  const [componentPending, setComponentPending] = useState(false);
  async function changeComponent(selection: NativePluginComponentToggle) {
    if (!storeId || componentFlight.current) return;
    componentFlight.current = true;
    setComponentPending(true);
    try {
      const reply = await bridge.request({
        method: 'settings.plugins.setComponentEnabled',
        generation,
        expectedStoreId: storeId,
        workspaceId,
        ...selection,
      });
      if (
        !reply ||
        !('kind' in reply) ||
        reply.kind !== 'settings.plugins.list' ||
        !('plugins' in reply)
      )
        throw Error('plugin_update_outcome_unknown');
      const changed = reply.plugins.find(
        (plugin) =>
          plugin.pluginId === selection.pluginId && plugin.revision === selection.revision,
      );
      if (
        !changed ||
        !changed.disabledComponents?.[selection.component]?.includes(selection.name) !==
          selection.enabled
      )
        throw Error('plugin_update_outcome_unknown');
      catalogue.applyToggle(changed);
    } catch (cause) {
      reportError?.(pluginError(cause, 'setEnabled'));
      catalogue.refresh();
    } finally {
      componentFlight.current = false;
      setComponentPending(false);
    }
  }
  const skillsList = useRef<NativeSkillsListSnapshot>(undefined);
  const marketSession = pluginSession({ generation, storeId, workspaceId, pluginMcpSessionId });
  const [addFrom, setAddFrom] = useState<AddRequest>();
  // A one-shot add intent must not reopen a form after its owner remounts.
  useEffect(() => {
    if (addFrom) setAddFrom(undefined);
  }, [addFrom]);
  const addButton = useRef<HTMLButtonElement>(null);
  const [connections, setConnections] = useState<{ empty: boolean; writable: boolean }>();
  const customPlugins = catalogue.plugins?.filter(
    (plugin) => !pluginApp(plugin.marketplaceEntryId),
  );
  const inactive = !!page.paused || !storeId || !panelHost;
  const select = (next: Category) => {
    const change = () => {
      setAddFrom(undefined);
      setTab(next);
    };
    if (onNavigate) onNavigate(change);
    else change();
  };
  const add = (choice: AddChoice) => {
    const trigger = addButton.current;
    if (!trigger || inactive) return;
    setAddFrom({ choice, trigger, workspaceId });
  };
  const placeholder = searchLabels[tab];
  const shownCategories = new Set<AppCategoryFilter>([
    'all',
    ...apps
      .filter(
        (app) =>
          !app.retired ||
          catalogue.plugins?.some(
            (item) => item.marketplaceEntryId === app.entryId && item.installationComplete,
          ),
      )
      .map((app) => app.category),
    ...nativeCatalogueConnections.map((guide) => guide.category),
  ]);
  if (customPlugins?.length || appCategory === 'custom') shownCategories.add('custom');
  function resetApplicationScroll() {
    scroll.current.marketplace = 0;
    if (viewport?.current) viewport.current.scrollTop = 0;
  }
  const toolbar = (
    <div className="utility-page-toolbar">
      <TabsList className="utility-page-filters" aria-label="插件分类">
        {(Object.entries(labels) as [Category, string][]).map(([choice, label]) => (
          <TabsTrigger key={choice} value={choice}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <div className="plugin-settings-search-actions">
        {tab === 'marketplace' && (
          <Button
            type="button"
            variant={installedOnly ? 'secondary' : 'outline'}
            size="sm"
            aria-pressed={installedOnly}
            disabled={page.paused}
            onClick={() => {
              resetApplicationScroll();
              setInstalledOnly((value) => !value);
            }}
          >
            已安装
          </Button>
        )}
        <div className="kite-marketplace-search utility-page-search">
          <StoreIcon name="Search" size={16} />
          <Input
            ref={searchField}
            type="search"
            aria-label={placeholder}
            placeholder={placeholder}
            maxLength={250}
            value={search}
            onChange={(event) => changeSearch(event.currentTarget.value)}
          />
        </div>
      </div>
    </div>
  );
  const addAction = (
    <Button
      ref={addButton}
      type="button"
      className="primary"
      disabled={inactive || (tab === 'mcp' && !connections?.writable)}
      onClick={tab === 'skills' ? undefined : () => add(tab)}
    >
      <StoreIcon name="Plus" size={15} />
      {tab === 'marketplace' ? '添加插件' : tab === 'skills' ? '添加技能' : '添加 MCP'}
    </Button>
  );
  const controls = (
    <div ref={page.controls} className="kite-marketplace-controls utility-page-top">
      <header className="utility-page-heading">
        <h1>插件</h1>
        <div className="kite-marketplace-toolbar-actions">
          {tab === 'skills' ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>{addAction}</DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => add('skills')}>从本地导入</DropdownMenuItem>
                {page.onTryExample && (
                  <DropdownMenuItem
                    onSelect={() =>
                      page.onTryExample?.(
                        '请根据我的需求推荐几个技能，并说明用途和来源。我的需求是：',
                      )
                    }
                  >
                    按需求推荐技能
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            addAction
          )}
        </div>
      </header>
      {toolbar}
    </div>
  );
  const mcpDirectory = (
    <NativeMcpSettings
      bridge={bridge}
      generation={generation}
      storeId={storeId}
      panelHost={panelHost}
      editorControl={editorControl}
      onRequestEditorClose={onRequestEditorClose}
      submissions={submissions}
      settingsOpen={page.settingsOpen}
      addFrom={addFrom?.choice === 'mcp' ? addFrom : undefined}
      onDirectory={setConnections}
      query={tab === 'mcp' ? query : ''}
      listFocus={searchField}
      marketplaces={customPlugins}
      marketSession={marketSession}
      onComponentChange={changeComponent}
      componentPending={componentPending}
      onReturnToSession={onReturnToSession}
    />
  );
  const directory = (
    <Tabs
      value={tab}
      activationMode="automatic"
      onValueChange={(value) => select(value as Category)}
      asChild
    >
      <section
        className="kite-plugin-storefront kite-marketplace plugin-settings utility-page-content"
        aria-label="插件"
      >
        {controls}
        {!storeId && <p role="alert">暂时无法读取当前配置。</p>}
        {catalogue.error && (
          <div className="provider-notice" role="alert">
            {catalogue.error}{' '}
            <Button type="button" variant="ghost" onClick={catalogue.refresh}>
              重试
            </Button>
          </div>
        )}
        <TabsContent value="skills" className="m-0">
          <NativeSkillsSettings
            onTry={page.onTryExample}
            settingsOpen={page.settingsOpen}
            surface="catalogue"
            bridge={bridge}
            generation={generation}
            storeId={storeId}
            panelHost={panelHost}
            editorControl={editorControl}
            workspaceId={workspaceId}
            addFrom={addFrom?.choice === 'skills' ? addFrom : undefined}
            query={query}
            listFocus={searchField}
            marketplaces={catalogue.plugins}
            marketplaceUnavailable={!!catalogue.error}
            rememberedList={skillsList}
            onComponentChange={changeComponent}
            componentPending={componentPending}
          />
        </TabsContent>
        <TabsContent
          value="marketplace"
          className="m-0 kite-marketplace-list desktop-settings"
          aria-busy={busy}
        >
          <div className="plugin-app-directory">
            <nav className="plugin-app-categories" aria-label="应用分类">
              {(Object.keys(appCategoryLabels) as AppCategoryFilter[])
                .filter((category) => shownCategories.has(category))
                .map((category) => (
                  <Button
                    key={category}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={appCategory === category}
                    disabled={page.paused}
                    onClick={() => {
                      if (category === appCategory) return;
                      resetApplicationScroll();
                      setAppCategory(category);
                    }}
                  >
                    <AppCategoryIcon category={category} />
                    {appCategoryLabels[category]}
                  </Button>
                ))}
            </nav>
            <div className="plugin-app-results">
              {busy && !catalogue.plugins && (
                <div className="kite-marketplace-loading">
                  <Spinner aria-label="读取插件" />
                </div>
              )}
              <Marketplaces
                installedOnly={installedOnly}
                appCategory={appCategory}
                onClearSearch={clearSearch}
                key={catalogue.identity}
                onComponentChange={changeComponent}
                componentPending={componentPending}
                page={page}
                bridge={bridge}
                generation={generation}
                storeId={storeId}
                workspaceId={workspaceId}
                panelHost={panelHost}
                editorControl={editorControl}
                onRequestEditorClose={onRequestEditorClose}
                catalogue={catalogue}
                addFrom={
                  addFrom?.choice === 'marketplace' && workspaceId === addFrom.workspaceId
                    ? addFrom
                    : undefined
                }
                onWritingChange={onWritingChange}
                restoreTo={addButton}
                query={query}
                marketSession={marketSession}
                onReturnToSession={onReturnToSession}
              />
            </div>
          </div>
        </TabsContent>
        <TabsContent value="mcp" forceMount hidden={tab !== 'mcp'} className="m-0 desktop-settings">
          {mcpDirectory}
          {tab === 'mcp' && connections?.empty && (
            <p className="plugin-settings-empty" role="status">
              {query ? '未找到匹配的 MCP 服务。' : '暂无 MCP 服务。'}
            </p>
          )}
        </TabsContent>
      </section>
    </Tabs>
  );
  return (
    <div
      id="plugin-directory"
      ref={viewport}
      className="kite-storefront-scroll utility-page-scrollbar"
      onScroll={(e) => {
        if (!busy && e.currentTarget.clientHeight) scroll.current[tab] = e.currentTarget.scrollTop;
      }}
    >
      {directory}
    </div>
  );
}

type Panel =
  | { kind: 'preview'; app: PluginApp }
  | { kind: 'guide'; guide: NativeCatalogueConnection }
  | { kind: 'add' }
  | { kind: 'detail'; pluginId: string };

function Marketplaces({
  onClearSearch,
  installedOnly,
  appCategory,
  bridge,
  generation,
  storeId,
  workspaceId,
  catalogue,
  panelHost,
  editorControl,
  onRequestEditorClose,
  addFrom,
  onWritingChange,
  restoreTo,
  query,
  marketSession,
  onReturnToSession,
  page,
  onComponentChange,
  componentPending,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  workspaceId?: string;
  catalogue: ReturnType<typeof useMarketCatalogue>;
  panelHost: HTMLElement | null;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  onRequestEditorClose?(): void;
  addFrom?: AddRequest;
  onWritingChange(writing: boolean): void;
  restoreTo: RefObject<HTMLButtonElement | null>;
  query: string;
  marketSession?: PluginSession;
  onReturnToSession?(): void;
  installedOnly: boolean;
  appCategory: AppCategoryFilter;
  onClearSearch(): void;
  page: PluginPageOptions;
  onComponentChange(selection: NativePluginComponentToggle): void;
  componentPending: boolean;
}) {
  const panelId = useId();
  const tokenFormId = `${panelId}-token-install`;
  const { plugins } = catalogue;
  const marketSources = nativeMarketSourceLabels(plugins);
  const matching = plugins?.filter((plugin) => {
    if (!matchesAppCategory(appCategory, plugin.marketplaceEntryId)) return false;
    // A bundled package is staged before its authenticated MCP handshake.
    const bundled = pluginApp(plugin.marketplaceEntryId);
    if (bundled && !plugin.installationComplete) return false;
    return [
      plugin.manifest.name,
      plugin.manifest.description,
      plugin.manifest.author?.name,
      plugin.source,
      appCategoryLabels[bundled?.category ?? 'custom'],
      bundled && appEcosystemLabels[bundled.ecosystem],
    ].some((value) => value?.toLowerCase().includes(query));
  });
  const [panel, setPanel] = useState<Panel>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [repository, setRepository] = useState('');
  const [versionOpen, setVersionOpen] = useState(false);
  const versionInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (versionOpen) versionInput.current?.focus();
  }, [versionOpen]);
  const [ref, setRef] = useState('');
  const [inspection, setInspection] = useState<NativePluginInspection>();
  const [pending, setPending] = useState<Pending>();
  const progress = usePluginProgress(bridge, generation, storeId, workspaceId);
  const [check, setCheck] = useState<{
    source: string;
    revision: string;
    update: boolean;
    marketplaceEntryId?: string;
    previousConnectionUnconfirmed?: boolean;
  }>();
  const [checking, setChecking] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    pluginId: string;
    revision: string;
    targetRevision?: string;
  }>();
  const rollback = confirmation;
  const confirmRollback = !!rollback;
  const [removedPlugin, setRemovedPlugin] = useState<NativeInstalledPlugin>();
  const sourceInput = useRef<HTMLInputElement>(null);
  const addPreviewTitle = useRef<HTMLHeadingElement>(null);
  const wasPreviewingAdd = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const detailBody = useRef<HTMLElement>(null);
  const cancelConfirmation = useRef<HTMLButtonElement>(null);
  const detailOperation = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const detailScrollTop = useRef(0);
  const origin = useRef<HTMLElement>(null);
  const observedAdd = useRef<AddRequest>(undefined);
  const installation = useAppInstall(bridge, { generation, storeId });
  const [tokenBusy, setTokenBusy] = useState(false);
  const [validTokenPanel, setValidTokenPanel] = useState<Panel>();
  const tokenFlight = useRef(false);
  const signIn = useRef<string>(undefined);
  const restoreFocus = useRef(false);
  const flight = useRef(false);
  const active = useRef(false);
  const currentPanel = useRef(panel);
  currentPanel.current = panel;
  const currentCatalogue = useRef(catalogue.identity);
  currentCatalogue.current = catalogue.identity;
  const dirty = useRef(false);
  dirty.current = panel?.kind === 'add' && !!(repository.trim() || ref.trim());
  const removalResult =
    panel?.kind === 'detail' && removedPlugin?.pluginId === panel.pluginId
      ? removedPlugin
      : undefined;
  const detail =
    removalResult ??
    (panel?.kind === 'detail'
      ? plugins?.find(({ pluginId }) => pluginId === panel.pluginId)
      : undefined);

  const contents = usePluginContentsState(detail, marketSession, catalogue);
  const repositoryUrl = detail && nativeMarketRepositoryUrl(detail.source);
  const app = detail && pluginApp(detail.marketplaceEntryId);
  const appService = app && detail?.mcp[0];
  const appVersion =
    app &&
    appVersionLabel(
      detail?.installationComplete ? detail.manifest.version : undefined,
      catalogue.bundledVersions?.[app.entryId] ?? detail?.manifest.version,
    );
  const addPreview = panel?.kind === 'add' ? inspection : undefined;
  const previewingAdd = !!addPreview;
  useLayoutEffect(() => {
    if (previewingAdd) addPreviewTitle.current?.focus({ preventScroll: true });
    else if (wasPreviewingAdd.current) sourceInput.current?.focus({ preventScroll: true });
    wasPreviewingAdd.current = previewingAdd;
  }, [previewingAdd]);

  const previewingUpdate = !!detail && !!inspection;
  const confirmingVersion = previewingUpdate || confirmRollback;
  const working = checking || !!pending || !!installation.busy || tokenBusy;
  const registrationProgress: PluginProgress | undefined = checking
    ? { phase: 'confirm' }
    : progress.progress;

  useLayoutEffect(() => {
    if (removalResult) heading.current?.focus({ preventScroll: true });
  }, [removalResult]);

  function beginRollback() {
    if (!detail?.rollbackAvailable || working || flight.current || confirmation) return;
    setNotice((current) => (current === previousConnectionPending ? current : ''));
    setConfirmation({
      pluginId: detail.pluginId,
      revision: detail.revision,
      targetRevision: detail.rollbackRevision,
    });
  }

  const retirePreview = () => {
    if (storeId && (inspection || pending === 'inspect' || pending === 'checkUpdate')) {
      void bridge
        .request({
          method: 'settings.plugins.close',
          generation,
          expectedStoreId: storeId,
          workspaceId,
        })
        .catch(() => {});
    }
    setInspection(undefined);
  };
  const close = (dismiss = false) => {
    // Closing a preview cannot initiate a second installation or retire a write's result.
    if (
      tokenFlight.current ||
      (flight.current && pending !== 'inspect' && pending !== 'checkUpdate')
    )
      return;
    if (dismiss) {
      retirePreview();
      // A browser login may still be running after leaving the detail page.
      if (app && !removalResult) catalogue.refresh();
    }
    signIn.current = undefined;
    currentPanel.current = undefined;
    setPanel(undefined);
    setConfirmation(undefined);
    setRemovedPlugin(undefined);
    setError('');
    setNotice('');
    setCheck(undefined);
    setInspection(undefined);
    restoreFocus.current = true;
  };
  const protectedWrite = useRef(false);
  const writing =
    tokenBusy ||
    !!installation.busy ||
    (!!pending && pending !== 'inspect' && pending !== 'checkUpdate');
  protectedWrite.current = writing;
  useLayoutEffect(() => {
    if (!writing) return;
    onWritingChange(true);
    return () => onWritingChange(false);
  }, [onWritingChange, writing]);
  const closeCurrent = useRef(close);
  closeCurrent.current = close;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!addFrom || observedAdd.current === addFrom || !panelHost) return;
    observedAdd.current = addFrom;
    origin.current = addFrom.trigger;
    setRepository('');
    setRef('');
    setVersionOpen(false);
    setError('');
    setNotice('');
    setCheck(undefined);
    setInspection(undefined);
    setConfirmation(undefined);
    setRemovedPlugin(undefined);
    setPanel({ kind: 'add' });
  }, [addFrom, panelHost]);
  useEffect(() => {
    if (!panel && restoreFocus.current) {
      restoreFocus.current = false;
      const trigger = origin.current?.isConnected ? origin.current : restoreTo.current;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    }
    if (!panel || !panelHost || !editorControl) return;
    const control = {
      close: () => closeCurrent.current(true),
      hasUnsavedChanges: () => dirty.current && !flight.current,
      blocksNavigation: () => protectedWrite.current,
    };
    editorControl.current = control;
    if (panel.kind !== 'add') heading.current?.focus({ preventScroll: true });
    return () => {
      if (editorControl.current === control) editorControl.current = null;
    };
  }, [editorControl, panel, panelHost, restoreTo]);

  useLayoutEffect(() => {
    if (confirmingVersion) cancelConfirmation.current?.focus({ preventScroll: true });
    else if (wasConfirming.current) detailOperation.current?.focus({ preventScroll: true });
    wasConfirming.current = confirmingVersion;
  }, [confirmingVersion]);

  useLayoutEffect(() => {
    if (detailBody.current)
      detailBody.current.scrollTop = previewingUpdate ? 0 : detailScrollTop.current;
  }, [previewingUpdate]);

  function registered(plugin: NativeInstalledPlugin, updating: boolean, stopUnconfirmed = false) {
    setCheck(undefined);
    setError('');
    setInspection(undefined);
    if (updating) {
      detailScrollTop.current = 0;
      setNotice(stopUnconfirmed ? previousConnectionPending : '插件已更新。');
    } else if (workspaceId && plugin.enabled && plugin.mcp.some(({ available }) => available)) {
      setNotice('插件已注册。');
      const next = { kind: 'detail', pluginId: plugin.pluginId } as const;
      currentPanel.current = next;
      setPanel(next);
    } else {
      flight.current = false;
      close();
      setNotice('插件已注册。');
    }
  }

  async function verifyRegistration(target: NonNullable<typeof check>, cause?: unknown) {
    if (!storeId) return;
    const requestedPanel = currentPanel.current;
    const result = await checkPluginRegistration(
      bridge,
      { generation, expectedStoreId: storeId, workspaceId },
      target.source,
      {
        revision: target.revision,
        update: target.update,
        error: cause,
        marketplaceEntryId: target.marketplaceEntryId,
      },
    );
    if (
      !active.current ||
      currentPanel.current !== requestedPanel ||
      currentCatalogue.current !== catalogue.identity
    )
      return;
    if (result.state === 'installed') {
      catalogue.include(result.plugin);
      registered(result.plugin, target.update, target.previousConnectionUnconfirmed);
    } else {
      setCheck(result.state === 'unknown' ? target : undefined);
      if (result.state === 'failed') {
        setInspection(undefined);
        catalogue.refresh();
      }
      setError(result.message);
    }
  }

  async function lookupRegistration() {
    if (!check || flight.current) return;
    flight.current = true;
    setError('');
    setChecking(true);
    try {
      await verifyRegistration(check);
    } finally {
      flight.current = false;
      if (active.current) setChecking(false);
    }
  }

  const submit = async (action: Pending, row?: NativeInstalledPlugin) => {
    if (!storeId || (!panel && !row) || flight.current || check || removalResult) return;
    const toggleTarget = row ?? detail;
    const scope = { generation, expectedStoreId: storeId, workspaceId };
    const request =
      action === 'inspect' && panel?.kind === 'add' && repository.trim()
        ? {
            method: 'settings.plugins.inspect' as const,
            ...scope,
            repository: repository.trim(),
            ...(ref.trim() ? { ref: ref.trim() } : {}),
          }
        : action === 'install' && panel?.kind === 'add' && inspection
          ? {
              method: 'settings.plugins.install' as const,
              ...scope,
              inspectionId: inspection.inspectionId,
            }
          : action === 'checkUpdate' && detail
            ? {
                method: 'settings.plugins.checkUpdate' as const,
                ...scope,
                pluginId: detail.pluginId,
              }
            : action === 'update' &&
                detail &&
                inspection &&
                inspection.marketplaceInstallable !== false &&
                inspection.revision !== detail.revision
              ? {
                  method: 'settings.plugins.update' as const,
                  ...scope,
                  inspectionId: inspection.inspectionId,
                }
              : action === 'remove' && detail
                ? {
                    method: 'settings.plugins.remove' as const,
                    ...scope,
                    pluginId: detail.pluginId,
                  }
                : action === 'setEnabled' && toggleTarget
                  ? {
                      method: 'settings.plugins.setEnabled' as const,
                      ...scope,
                      pluginId: toggleTarget.pluginId,
                      enabled: !toggleTarget.enabled,
                    }
                  : action === 'rollback' &&
                      rollback &&
                      detail?.rollbackAvailable &&
                      rollback.pluginId === detail.pluginId &&
                      rollback.revision === detail.revision &&
                      rollback.targetRevision === detail.rollbackRevision
                    ? {
                        method: 'settings.plugins.rollback' as const,
                        ...scope,
                        pluginId: rollback.pluginId,
                        revision: rollback.revision,
                        targetRevision: rollback.targetRevision,
                      }
                    : undefined;
    if (!request && action === 'rollback') {
      setConfirmation(undefined);
      setError(pluginError(Error('plugin_update_changed'), 'rollback'));
      catalogue.refresh();
    }
    if (!request) return;
    flight.current = true;
    setError('');
    setNotice('');
    setPending(action);
    const progressId =
      action === 'remove' || action === 'setEnabled' || action === 'rollback'
        ? undefined
        : progress.start({
            phase: action === 'inspect' || action === 'checkUpdate' ? 'fetch' : 'register',
          });
    const requestedPanel = panel;
    try {
      const result =
        request.method === 'settings.plugins.remove'
          ? await removePluginAndData(bridge, scope, request.pluginId)
          : await bridge.request(
              progressId &&
                bridge.watch &&
                request.method !== 'settings.plugins.setEnabled' &&
                request.method !== 'settings.plugins.rollback'
                ? { ...request, progressId }
                : request,
            );
      if (request.method === 'settings.plugins.setEnabled') {
        const changed =
          result &&
          'kind' in result &&
          result.kind === 'settings.plugins.list' &&
          'plugins' in result
            ? result.plugins.find(
                ({ pluginId, enabled }) =>
                  pluginId === request.pluginId && enabled === request.enabled,
              )
            : undefined;
        if (!changed) throw Error('plugin_result_unavailable');
        catalogue.applyToggle(changed);
        return;
      }
      if (
        !active.current ||
        currentPanel.current !== requestedPanel ||
        currentCatalogue.current !== catalogue.identity
      )
        return;
      if (!result || !('kind' in result)) throw Error('plugin_result_unavailable');
      if (
        (action === 'inspect' || action === 'checkUpdate') &&
        result.kind === 'settings.plugins.inspection' &&
        'inspection' in result
      ) {
        if (action === 'checkUpdate' && result.inspection.revision === detail?.revision)
          setNotice(
            app
              ? '已是当前 Kite 内置的最新插件版本。'
              : detail?.ref === undefined
                ? '此插件未记录更新来源，仍固定在已安装的提交。'
                : detail.ref && /^[a-f0-9]{40}$/i.test(detail.ref)
                  ? '此插件固定在指定提交，没有可用更新。'
                  : '已是当前来源的最新版本。',
          );
        else {
          if (action === 'checkUpdate')
            detailScrollTop.current = detailBody.current?.scrollTop ?? 0;
          setInspection(result.inspection);
        }
      } else if (
        action !== 'inspect' &&
        action !== 'checkUpdate' &&
        result.kind === 'settings.plugins.list' &&
        'plugins' in result
      ) {
        if ((action === 'install' || action === 'update') && inspection) {
          const added = result.plugins.find(
            ({ source, revision, pluginId }) =>
              source.toLowerCase() === inspection.source.toLowerCase() &&
              revision === inspection.revision &&
              (action !== 'update' || pluginId === detail?.pluginId),
          );
          if (!added) throw Error('plugin_result_unavailable');
          catalogue.replace(result.plugins);
          registered(added, action === 'update');
          return;
        }
        if (request.method === 'settings.plugins.rollback') {
          const observed = result.plugins.find(({ pluginId }) => pluginId === request.pluginId);
          if (
            !observed ||
            observed.revision === request.revision ||
            (request.targetRevision && observed.revision !== request.targetRevision)
          )
            throw Error('plugin_result_unavailable');
          setConfirmation(undefined);
          setNotice('已恢复上一版本。');
        }
        catalogue.replace(result.plugins);
        if (action === 'install' || action === 'remove') {
          flight.current = false;
          close();
        }
      } else throw Error('plugin_result_unavailable');
    } catch (cause) {
      if (row && !active.current) catalogue.refresh();
      if (
        active.current &&
        currentPanel.current === requestedPanel &&
        currentCatalogue.current === catalogue.identity
      ) {
        if ((action === 'install' || action === 'update') && inspection) {
          if (progressId) progress.finish(progressId);
          setChecking(true);
          try {
            await verifyRegistration(
              {
                source: inspection.source,
                revision: inspection.revision,
                update: action === 'update',
                marketplaceEntryId: action === 'update' ? detail?.marketplaceEntryId : undefined,
                previousConnectionUnconfirmed:
                  action === 'update' && previousConnectionUnconfirmed(cause),
              },
              cause,
            );
          } finally {
            if (active.current) setChecking(false);
          }
          return;
        }
        if (action === 'install' || action === 'update') setInspection(undefined);
        if (request.method === 'settings.plugins.rollback') {
          if (request.targetRevision && detail?.marketplaceEntryId) {
            const receipt = await bridge
              .request({
                method: 'settings.plugins.marketplace.registration',
                ...scope,
                entryId: detail.marketplaceEntryId,
              })
              .catch(() => undefined);
            if (
              !active.current ||
              currentPanel.current !== requestedPanel ||
              currentCatalogue.current !== catalogue.identity
            )
              return;
            if (
              receipt &&
              'kind' in receipt &&
              receipt.kind === 'settings.plugins.registration' &&
              'state' in receipt &&
              receipt.state === 'installed' &&
              receipt.plugin.pluginId === request.pluginId &&
              receipt.plugin.marketplaceEntryId === detail.marketplaceEntryId &&
              receipt.plugin.revision === request.targetRevision
            ) {
              catalogue.include(receipt.plugin);
              setConfirmation(undefined);
              setNotice(
                previousConnectionUnconfirmed(cause)
                  ? previousConnectionPending
                  : '已恢复上一版本。',
              );
              return;
            }
          }
          setConfirmation(undefined);
        }
        if (request.method === 'settings.plugins.remove' && detail) {
          const failure = cause as { code?: string; message?: string } | undefined;
          const code = failure?.code ?? failure?.message;
          if (code === 'plugin_removed_files_pending' || code === 'plugin_removed_data_pending') {
            setRemovedPlugin(detail);
            setConfirmation(undefined);
          }
        }
        setError(pluginError(cause, action));
        if (action !== 'inspect') catalogue.refresh();
      }
    } finally {
      if (progressId) progress.finish(progressId);
      flight.current = false;
      if (active.current) setPending(undefined);
    }
  };

  const detailAction = inspection ? 'update' : 'rollback';
  const detailActionLabel = {
    update: pending === 'update' ? '更新中…' : '确认更新',
    rollback: '恢复上一版本',
  }[detailAction];
  function openCard(
    trigger: HTMLElement,
    target: NativeInstalledPlugin | PluginApp,
    login = false,
  ) {
    if (!panelHost || page.paused) return;
    if (!panel) origin.current = trigger;
    setError('');
    setNotice('');
    setRemovedPlugin(undefined);
    setConfirmation(undefined);
    if ('pluginId' in target) {
      const selectedApp = pluginApp(target.marketplaceEntryId);
      if (selectedApp?.personalToken && !selectedApp.retired && !target.installationComplete) {
        setPanel({ kind: 'preview', app: selectedApp });
        return;
      }
      signIn.current = login ? appSignIn(target)?.revision : undefined;
      setPanel({ kind: 'detail', pluginId: target.pluginId });
    } else setPanel({ kind: 'preview', app: target });
  }
  async function installCard(trigger: HTMLElement, target: PluginApp) {
    if (target.personalToken) {
      openCard(trigger, target);
      return;
    }
    const registered = plugins?.find((item) => item.marketplaceEntryId === target.entryId);
    if (registered && !installation.needsCheck(target.entryId)) {
      const status = appStatus(registered);
      openCard(trigger, registered, status === 'disconnected' || status === 'reauth');
      return;
    }
    const installed = await installation.install(target.entryId);
    if (!installed || !active.current || !trigger.isConnected) return;
    catalogue.include(installed.plugin);
    openCard(trigger, installed.plugin, !!installed.signIn);
  }
  async function submitTokenInstall(target: PluginApp, secret: string) {
    if (!storeId || tokenFlight.current || page.paused || !target.personalToken) return false;
    const before = currentPanel.current;
    const scope = catalogue.identity;
    const current = () =>
      active.current && currentPanel.current === before && currentCatalogue.current === scope;
    tokenFlight.current = true;
    setTokenBusy(true);
    try {
      const registered =
        plugins?.find((item) => item.marketplaceEntryId === target.entryId) ??
        (await installation.install(target.entryId))?.plugin;
      if (!registered || !current()) return false;
      // Keep the configuration in place. The registration alone is not an installation.
      catalogue.include(registered);
      const connected = await installTokenApp(
        bridge,
        { generation, expectedStoreId: storeId, workspaceId },
        registered,
        secret,
        current,
      );
      if (!connected || !current()) return false;
      catalogue.include(connected);
      const next = { kind: 'detail', pluginId: connected.pluginId } as const;
      currentPanel.current = next;
      setPanel(next);
      return true;
    } finally {
      tokenFlight.current = false;
      if (active.current) setTokenBusy(false);
    }
  }
  const addLabel = check ? '核对注册结果' : inspection ? '添加插件' : '检查仓库';

  return (
    <>
      {!panel && notice && (
        <p className="plugin-settings-detail-note" role="status">
          {notice}
        </p>
      )}
      {!panel && error && (
        <p className="provider-notice provider-notice-error" role="alert">
          {error}
        </p>
      )}
      {!installedOnly ? (
        plugins && (
          <PluginCards
            plugins={plugins}
            category={appCategory}
            versions={catalogue.bundledVersions}
            installation={installation}
            query={query}
            disabled={!!catalogue.error || page.paused || !panelHost}
            onOpen={openCard}
            onOpenGuide={(trigger, guide) => {
              if (!panelHost || page.paused) return;
              origin.current = trigger;
              setError('');
              setNotice('');
              setPanel({ kind: 'guide', guide });
            }}
            onInstall={installCard}
            onTryExample={page.onTryExample}
            empty
            onClearSearch={onClearSearch}
          />
        )
      ) : matching && matching.length > 0 ? (
        <ul className="provider-instance-list plugin-settings-installed" aria-label="已安装应用">
          {matching.map((plugin) => (
            <NativeSettingsListRow
              key={plugin.pluginId}
              mark={
                <PluginIdentity
                  id={plugin.marketplaceEntryId ?? plugin.pluginId}
                  name={plugin.manifest.name}
                />
              }
              title={plugin.manifest.name}
              status={
                pluginApp(plugin.marketplaceEntryId) && (
                  <span
                    className="kite-app-status"
                    data-connected={appHasAccount(appStatus(plugin)) || undefined}
                  >
                    {appStatusLabels[appStatus(plugin)]}
                  </span>
                )
              }
              label={`管理应用 ${marketSources.label(plugin)}`}
              description={plugin.manifest.description}
              metadata={marketSources.repository(plugin) ?? plugin.manifest.author?.name}
              selected={false}
              disabled={page.paused}
              onOpen={(event) => openCard(event.currentTarget, plugin)}
              actions={
                <Switch
                  aria-label={`启用应用 ${marketSources.label(plugin)}`}
                  checked={plugin.enabled}
                  disabled={working || !!panel || page.paused}
                  onCheckedChange={(enabled) => {
                    if (enabled !== plugin.enabled) void submit('setEnabled', plugin);
                  }}
                />
              }
            />
          ))}
        </ul>
      ) : (
        matching && (
          <p className="plugin-settings-empty">
            {query ? (
              <>
                没有匹配的应用。
                <Button type="button" variant="ghost" onClick={onClearSearch}>
                  清除搜索
                </Button>
              </>
            ) : appCategory === 'all' ? (
              '还没有安装应用。'
            ) : (
              '这个分类还没有安装应用。'
            )}
          </p>
        )
      )}
      {panelHost &&
        panel?.kind === 'guide' &&
        createPortal(
          <CatalogueDetail
            id={panelId}
            title={panel.guide.name}
            label={panel.guide.name}
            mark={<PluginIdentity id={`guide:${panel.guide.id}`} name={panel.guide.name} />}
            description={panel.guide.description}
            detailFocus={heading}
            extra={
              <Button asChild variant="outline">
                <a href={panel.guide.url} target="_blank" rel="noopener noreferrer">
                  打开官方指南
                </a>
              </Button>
            }
          >
            <div className="plugin-detail-body">
              <NativeGoogleWorkspace
                key={panel.guide.id}
                bridge={bridge}
                generation={generation}
                capabilities={panel.guide.googleServices}
                name={panel.guide.name}
              />
            </div>
          </CatalogueDetail>,
          panelHost,
        )}
      {panelHost &&
        panel?.kind === 'preview' &&
        createPortal(
          <CatalogueDetail
            id={panelId}
            label={panel.app.name}
            title={panel.app.name}
            mark={<PluginIdentity id={panel.app.entryId} name={panel.app.name} />}
            description={panel.app.description}
            detailFocus={heading}
            extra={
              panel.app.personalToken ? (
                <InstallButton
                  details
                  app={panel.app}
                  installation={installation}
                  form={tokenFormId}
                  pending={tokenBusy}
                  disabled={validTokenPanel !== panel || working || page.paused}
                />
              ) : (
                <InstallButton
                  details
                  app={panel.app}
                  installation={installation}
                  onInstall={(trigger) => installCard(trigger, panel.app)}
                />
              )
            }
          >
            <div className="plugin-detail-body">
              {panel.app.personalToken ? (
                <AppTokenInstallation
                  key={panel.app.entryId}
                  formId={tokenFormId}
                  app={panel.app}
                  busy={working}
                  disabled={page.paused}
                  onSubmit={(secret) => submitTokenInstall(panel.app, secret)}
                  onValidityChange={(valid) => setValidTokenPanel(valid ? panel : undefined)}
                />
              ) : (
                <p className="plugin-connection-hint">
                  <StoreIcon name="Lock" size={15} />
                  安装后在系统默认浏览器授权，授权适用于所有工作区。
                </p>
              )}
              <PluginExamples app={panel.app} />
              {installation.failure?.entryId === panel.app.entryId && (
                <p role="alert">{installation.failure.message}</p>
              )}
              <PluginContents
                app={panel.app}
                bundledVersion={catalogue.bundledVersions?.[panel.app.entryId]}
                bridge={bridge}
                scope={{ generation, storeId, workspaceId }}
                information={{
                  version: appVersionLabel(
                    undefined,
                    catalogue.bundledVersions?.[panel.app.entryId],
                  ),
                }}
              />
            </div>
          </CatalogueDetail>,
          panelHost,
        )}
      {panel?.kind === 'add' && (
        <Dialog open>
          <DialogContent
            layout="prompt"
            className="native-management-dialog plugin-add-dialog"
            aria-describedby={`${panelId}-add-description`}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              sourceInput.current?.focus();
            }}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              if (!writing) onRequestEditorClose?.();
            }}
            onInteractOutside={(event) => event.preventDefault()}
          >
            <DialogHeader>
              <DialogTitle
                ref={addPreviewTitle}
                tabIndex={addPreview ? -1 : undefined}
                className="focus:outline-none"
              >
                {addPreview ? (
                  <StoreIcon name="Plus" size={15} />
                ) : (
                  <PluginIdentity id="kite-apps:github" name="GitHub" />
                )}
                <span>{addPreview ? addPreview.manifest.name : '从 GitHub 添加插件'}</span>
              </DialogTitle>
              <div
                className={
                  addPreview ? 'flex min-w-0 items-center justify-between gap-2' : 'contents'
                }
              >
                <DialogDescription
                  id={`${panelId}-add-description`}
                  className={addPreview ? 'min-w-0' : 'sr-only'}
                >
                  {addPreview ? addPreview.source : '检查仓库并预览插件，再确认添加。'}
                </DialogDescription>
                {addPreview && !check && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    disabled={working}
                    onClick={() => {
                      setInspection(undefined);
                      setError('');
                    }}
                  >
                    修改来源
                  </Button>
                )}
              </div>
            </DialogHeader>
            <form
              className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto] gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (!working && !inspection && !check) void submit('inspect');
              }}
            >
              <div className="grid min-h-0 content-start gap-2 overflow-y-auto overscroll-contain [&_p]:m-0">
                {addPreview ? (
                  <PluginDescription
                    facts={addPreview}
                    preview={{ bridge, generation, storeId, workspaceId }}
                  />
                ) : (
                  <>
                    <div className="grid gap-1.5">
                      <label className="sr-only" htmlFor={`${panelId}-repo`}>
                        仓库地址
                      </label>
                      <Input
                        ref={sourceInput}
                        id={`${panelId}-repo`}
                        placeholder="仓库链接或 owner/repo"
                        aria-describedby={`${panelId}-repo-hint`}
                        value={repository}
                        disabled={!!pending || !!check || checking}
                        onChange={(event) => {
                          setRepository(event.currentTarget.value);
                          setError('');
                        }}
                      />
                      <p id={`${panelId}-repo-hint`} className="text-xs text-muted-foreground">
                        公开仓库根目录需包含 <code>plugin.json</code>
                      </p>
                    </div>
                    <div id={`${panelId}-version`} hidden={!versionOpen}>
                      <div className="mt-1 grid gap-1.5">
                        <label className="sr-only" htmlFor={`${panelId}-ref`}>
                          分支、标签或完整提交编号
                        </label>
                        <Input
                          id={`${panelId}-ref`}
                          ref={versionInput}
                          value={ref}
                          aria-describedby={`${panelId}-ref-hint`}
                          placeholder="分支、标签或 40 位提交编号"
                          disabled={!!pending || !!check || checking}
                          onChange={(event) => {
                            setRef(event.currentTarget.value);
                            setError('');
                          }}
                        />
                        <p id={`${panelId}-ref-hint`} className="text-xs text-muted-foreground">
                          留空使用默认分支。
                        </p>
                      </div>
                    </div>
                  </>
                )}
                <PluginRegistrationFeedback error={error} progress={registrationProgress} />
              </div>
              <div className="grid gap-2">
                {addPreview && !check && (
                  <p id={`${panelId}-install-scope`} className="m-0 text-sm text-muted-foreground">
                    添加到所有工作区
                  </p>
                )}
                <DialogFooter>
                  {!addPreview && (
                    <div className="mr-auto">
                      <NativeButton
                        type="button"
                        className="plugin-version-toggle"
                        disabled={working}
                        aria-controls={`${panelId}-version`}
                        aria-expanded={versionOpen}
                        onClick={() => setVersionOpen(!versionOpen)}
                      >
                        <span>{ref.trim() && !versionOpen ? '已指定版本' : '指定版本'}</span>
                        <StoreIcon name="ChevronDown" size={14} />
                      </NativeButton>
                    </div>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={writing}
                    onClick={onRequestEditorClose}
                  >
                    取消
                  </Button>
                  <Button
                    type={check || inspection ? 'button' : 'submit'}
                    variant="default"
                    className="primary"
                    disabled={!check && !inspection && !repository.trim()}
                    aria-disabled={working || undefined}
                    aria-busy={working || undefined}
                    aria-describedby={addPreview && !check ? `${panelId}-install-scope` : undefined}
                    onClick={() => {
                      if (working) return;
                      if (check) void lookupRegistration();
                      else if (inspection) void submit('install');
                    }}
                  >
                    <ButtonSpinner active={working} />
                    {addLabel}
                  </Button>
                </DialogFooter>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {panelHost &&
        detail &&
        createPortal(
          <CatalogueDetail
            id={panelId}
            label={marketSources.label(detail)}
            title={detail.manifest.name}
            description={app?.description ?? detail.manifest.description}
            cover={!app ? 'package' : undefined}
            mark={app && <PluginIdentity id={app.entryId} name={detail.manifest.name} />}
            source={
              !app &&
              (repositoryUrl ? (
                <a
                  className="plugin-settings-repository"
                  href={repositoryUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`在浏览器打开 ${repositoryUrl.slice(8)}`}
                >
                  {repositoryUrl.slice(8)} <span aria-hidden="true">↗</span>
                </a>
              ) : (
                <p className="plugin-settings-detail-note plugin-settings-description">
                  来源：{detail.source}
                </p>
              ))
            }
            detailFocus={heading}
            viewport={detailBody}
            extra={
              (!app || detail.installationComplete) &&
              !removalResult &&
              !inspection &&
              !confirmation &&
              !check && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      ref={detailOperation}
                      aria-label={
                        pending === 'remove'
                          ? '移除中…'
                          : pending === 'checkUpdate'
                            ? '检查中…'
                            : '更多操作'
                      }
                      title="更多操作"
                      disabled={working}
                      aria-busy={working || undefined}
                    >
                      {working ? <Spinner /> : <StoreIcon name="More" size={20} />}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => void submit('checkUpdate')}>
                      检查更新
                    </DropdownMenuItem>
                    {detail.rollbackAvailable && (
                      <DropdownMenuItem onSelect={beginRollback}>回退版本</DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => void submit('setEnabled')}>
                      {detail.enabled ? '停用插件' : '启用插件'}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-destructive"
                      onSelect={() => void submit('remove')}
                    >
                      移除插件
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )
            }
          >
            <div className="plugin-settings-form plugin-detail-body">
              {app && !previewingUpdate && !removalResult && !confirmRollback && (
                <PluginExamples app={app} />
              )}
              <PluginRegistrationFeedback
                error={error}
                notice={notice}
                progress={registrationProgress}
              />
              {inspection && app && inspection.marketplaceInstallable !== false ? (
                <section className="plugin-settings-app-update" aria-label="插件更新">
                  <p>
                    <strong>发现更新</strong> {detail.manifest.version} →{' '}
                    {inspection.manifest.version}
                  </p>
                  <p>新版将应用到所有工作区。更新后请重新连接 {detail.manifest.name}。</p>
                  <dl>
                    <dt>来源</dt>
                    <dd>Kite 内置</dd>
                    <dt>服务地址</dt>
                    <dd>{inspection.mcp[0]?.endpoint}</dd>
                    <dt>授权方式</dt>
                    <dd>
                      {inspection.mcp[0]?.registryCredential ? '个人访问令牌' : '外部浏览器授权'}
                    </dd>
                  </dl>
                </section>
              ) : inspection ? (
                <>
                  <p>
                    <strong>发现更新</strong>{' '}
                    {detail.manifest.version ?? detail.revision.slice(0, 8)} →{' '}
                    {inspection.manifest.version ?? inspection.revision.slice(0, 8)}
                  </p>
                  {detail.manifest.version &&
                    detail.manifest.version === inspection.manifest.version && (
                      <p className="plugin-settings-detail-note">
                        {detail.revision.slice(0, 8)} → {inspection.revision.slice(0, 8)}
                      </p>
                    )}
                  {inspection.manifest.name !== detail.manifest.name && (
                    <p>新版名称为 {inspection.manifest.name}。</p>
                  )}
                  {inspection.source !== detail.source && (
                    <p>
                      来源由 {detail.source} 变更为 {inspection.source}。
                    </p>
                  )}
                  <p>新版会应用到所有工作区。</p>
                  {inspection.mcp.some(({ available }) => available) && (
                    <p>更新后需要重新连接 MCP。</p>
                  )}
                  {!!inspection.mcpChanges?.length && (
                    <ul aria-label="MCP 变更">
                      {inspection.mcpChanges.map((change) => (
                        <li key={change.name}>
                          {change.name} · {mcpChangeLabel(change)}
                          {change.credentialRequirementChanged && ' · 凭据要求有变化'}
                        </li>
                      ))}
                    </ul>
                  )}
                  <PluginDescription
                    facts={inspection}
                    preview={{ bridge, generation, storeId, workspaceId }}
                    updatePreview
                  />
                  {inspection.marketplaceInstallable === false && (
                    <p>此版本没有 Kite 可用的 MCP 或技能。</p>
                  )}
                </>
              ) : removalResult ? null : appService &&
                detail.enabled &&
                detail.disabledComponents?.mcp?.includes(appService.name) ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={working || !!confirmation || componentPending}
                  onClick={() =>
                    onComponentChange({
                      pluginId: detail.pluginId,
                      revision: detail.revision,
                      component: 'mcp',
                      name: appService.name,
                      enabled: true,
                    })
                  }
                >
                  启用 {detail.manifest.name} 服务
                </Button>
              ) : (
                <NativePluginMcpSettings
                  key={`${detail.pluginId}:${detail.revision}`}
                  bridge={bridge}
                  session={marketSession}
                  profile={storeId ? { generation, expectedStoreId: storeId } : undefined}
                  plugin={detail}
                  appName={app ? detail.manifest.name : undefined}
                  onConnectionChange={contents.onConnectionChange}
                  accountCheck={contents.accountCheck}
                  onReturnToSession={onReturnToSession!}
                  takeSignIn={
                    signIn.current
                      ? () => {
                          const revision = signIn.current;
                          signIn.current = undefined;
                          return revision === detail.revision
                            ? (heading.current ?? undefined)
                            : undefined;
                        }
                      : undefined
                  }
                  onRecoverPrevious={
                    detail.marketplaceEntryId &&
                    detail.rollbackRevision &&
                    !working &&
                    !confirmation
                      ? beginRollback
                      : undefined
                  }
                />
              )}
              {!previewingUpdate && !removalResult && (
                <PluginContents
                  key={contents.key}
                  onAccountChange={contents.onAccountChange}
                  onComponentChange={onComponentChange}
                  componentPending={componentPending}
                  onTry={page.onTryExample}
                  plugin={detail}
                  app={app}
                  bridge={bridge}
                  session={marketSession}
                  scope={{ generation, storeId, workspaceId }}
                  information={app ? { version: appVersion } : undefined}
                />
              )}
              {!app && (
                <div hidden={previewingUpdate}>
                  <PluginDescription key={detail.revision} facts={detail} />
                </div>
              )}
            </div>
            {!removalResult && (inspection || confirmation || check) && (
              <footer className="plugin-entry-confirm">
                {confirmRollback && (
                  <p
                    id={`${panelId}-rollback-scope`}
                    className="plugin-settings-detail-note plugin-settings-operation-scope"
                  >
                    {detail.rollbackVersion && detail.manifest.version
                      ? `所有工作区将从 ${detail.manifest.version} 回退到 ${detail.rollbackVersion}。插件数据与凭据会保留。`
                      : '恢复后，所有工作区使用上一版本。插件数据与凭据会保留。'}
                  </p>
                )}
                {!check && (
                  <Button
                    ref={cancelConfirmation}
                    type="button"
                    variant="outline"
                    disabled={working}
                    onClick={inspection ? retirePreview : () => setConfirmation(undefined)}
                  >
                    取消
                  </Button>
                )}
                {inspection?.marketplaceInstallable !== false && (
                  <Button
                    type="button"
                    className="plugin-settings-operation primary"
                    aria-disabled={working || undefined}
                    aria-busy={working || undefined}
                    aria-describedby={confirmRollback ? `${panelId}-rollback-scope` : undefined}
                    onClick={() => {
                      if (!working) void (check ? lookupRegistration() : submit(detailAction));
                    }}
                  >
                    {check ? '核对注册结果' : detailActionLabel}
                  </Button>
                )}
              </footer>
            )}
          </CatalogueDetail>,
          panelHost,
        )}
    </>
  );
}

function PluginRegistrationFeedback({
  error,
  notice,
  progress,
}: {
  error: string;
  notice?: string;
  progress?: PluginProgress;
}) {
  if (!error && !notice && !progress) return null;
  return (
    <div className="plugin-settings-operation-feedback">
      {error && (
        <p className="provider-notice provider-notice-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="plugin-settings-detail-note" role="status">
          {notice}
        </p>
      )}
      {progress && <NativePluginRegistrationProgress progress={progress} />}
    </div>
  );
}

function mcpChangeLabel({ before, after }: NativePluginMcpChange) {
  const mode = { stdio: '本地进程', 'streamable-http': '远程连接', sse: '远程连接' };
  if (!after) return before ? `移除${mode[before]}` : '运行配置有变化';
  if (before === after) return `${mode[after]}配置有变化`;
  const transition = before ? `${mode[before]}改为${mode[after]}` : `新增${mode[after]}`;
  return after === 'stdio' ? `${transition}，连接后以本机账户运行` : transition;
}

function PluginDescription({
  facts,
  preview,
  updatePreview = false,
}: {
  facts: NativePluginInspection | NativeInstalledPlugin;
  preview?: {
    bridge: NativeSettingsRequestPort;
    generation: number;
    storeId?: string;
    workspaceId?: string;
  };
  updatePreview?: boolean;
}) {
  const unavailable = facts.mcp.filter(({ available }) => !available);
  const services = facts.mcp;
  const hasStdio = services.some(({ transport, available }) => transport === 'stdio' && available);
  const hasContents = facts.skills.length > 0 || services.length > 0;
  const issues = pluginComponentIssues(facts.diagnostics);
  const skippedContents = issues.some(
    ({ kind, component }) =>
      kind === 'skill' || !services.some((service) => service.name === component),
  );
  return (
    <div className="plugin-settings-facts">
      {preview && facts.manifest.description && (
        <p className="plugin-settings-description">{facts.manifest.description}</p>
      )}
      {preview && !updatePreview && facts.mcp.some(({ available }) => available) && (
        <p>添加后可在插件详情连接 MCP。</p>
      )}
      {unavailable.length > 0 && (
        <p className="plugin-settings-detail-note">
          {unavailable.length} 个{hasStdio ? ' MCP' : '外部'}服务暂不可用。
        </p>
      )}
      {skippedContents && (
        <p className="plugin-settings-detail-note">部分内容未导入，可查看技术详情。</p>
      )}
      {hasContents && preview && (
        <details className="plugin-disclosure" open={updatePreview || undefined}>
          <summary className="plugin-disclosure-row">
            <span>包含的内容</span>
            <StoreIcon name="ChevronDown" size={14} />
          </summary>
          {facts.skills.length > 0 && (
            <div>
              <h3>技能</h3>
              {'inspectionId' in facts &&
                facts.skills.map((skill) => (
                  <PluginSkillRow
                    key={`${facts.inspectionId}/${skill.name}`}
                    name={skill.name}
                    description={skill.description}
                    source={facts.manifest.name}
                    bridge={preview.bridge}
                    request={
                      preview.storeId
                        ? {
                            method: 'settings.plugins.skill.preview',
                            generation: preview.generation,
                            expectedStoreId: preview.storeId,
                            workspaceId: preview.workspaceId,
                            inspectionId: facts.inspectionId,
                            revision: facts.revision,
                            name: skill.name,
                          }
                        : undefined
                    }
                  />
                ))}
            </div>
          )}
          {services.length > 0 && (
            <div>
              <h3>{hasStdio ? 'MCP 服务' : '外部服务'}</h3>
              <ul>
                {services.map((entry) => (
                  <li key={entry.name}>
                    {entry.name}
                    {entry.available ? '' : ' · 暂不支持'}
                    {entry.available && entry.transport === 'stdio' && ' · 本地 STDIO'}
                    {entry.endpoint && (
                      <span className="plugin-settings-endpoint">{entry.endpoint}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </details>
      )}
      <details className="plugin-disclosure">
        <summary className="plugin-disclosure-row">
          技术详情
          <StoreIcon name="ChevronDown" size={14} />
        </summary>
        <dl>
          {facts.manifest.author?.name && (
            <>
              <dt>声明发布者</dt>
              <dd>{facts.manifest.author.name}</dd>
            </>
          )}
          {facts.manifest.version && (
            <>
              <dt>版本</dt>
              <dd>{facts.manifest.version}</dd>
            </>
          )}
          <dt>提交编号</dt>
          <dd>
            <code>{facts.revision}</code>
          </dd>
        </dl>
        {issues.length > 0 && (
          <ul aria-label="兼容性提示">
            {issues.map(({ label, component }, index) => (
              <li key={`${label}/${component ?? ''}/${index}`}>
                {component ? `${component}：` : ''}
                {label}
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}
