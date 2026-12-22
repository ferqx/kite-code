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
  useToastFeedback,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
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
import {
  AppTokenInstallation,
  installTokenApp,
  useTokenConnection,
} from './native-app-token-installation';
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
  mcpChangeLabel,
  type PluginMarketAction as Pending,
  pluginError,
  pluginSourceField,
  removePluginAndData,
  useMarketCatalogue,
  usePluginProgress,
} from './native-plugin-catalogue';
import { PluginContents, usePluginContentsState } from './native-plugin-contents';
import { PluginDescription } from './native-plugin-description';
import { catalogueText } from './native-plugin-display';
import { NativePluginMcpSettings, type PluginSession } from './native-plugin-mcp-settings';
import { PluginExamples } from './native-plugin-reading';
import { PluginRegistrationFeedback } from './native-plugin-registration-progress';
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
  PluginProgress,
} from './plugin-bridge';

import '../../../packages/plugins/assets/styles/native-plugin-connections.css';
import '../../../packages/plugins/assets/styles/native-plugins-settings.css';

const labels = {
  get marketplace() {
    return displayText('settings', 'apps');
  },
  get skills() {
    return displayText('settings', 'skills');
  },
  mcp: 'MCP',
} as const;
const searchLabels = {
  get marketplace() {
    return displayText('settings', 'searchApps');
  },
  get skills() {
    return displayText('settings', 'searchSkills');
  },
  get mcp() {
    return displayText('settings', 'searchMCP');
  },
};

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
  const settingsCopy = useTranslation('settings');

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
    tab === 'skills'
      ? 'pluginSkillsUnavailable'
      : tab === 'mcp'
        ? 'pluginMcpUnavailable'
        : 'cannotLoadPlugins',
  );
  const busy =
    !!page.selecting || catalogue.retrying || (!catalogue.plugins && !catalogue.error && !!storeId);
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
  const marketSession: PluginSession | undefined =
    storeId && workspaceId && pluginMcpSessionId
      ? { generation, expectedStoreId: storeId, workspaceId, sessionId: pluginMcpSessionId }
      : undefined;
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
      <TabsList className="utility-page-filters" aria-label={settingsCopy('pluginCategories')}>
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
            {settingsCopy('installed')}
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
      {tab === 'marketplace'
        ? settingsCopy('addPlugin')
        : tab === 'skills'
          ? settingsCopy('addSkill')
          : settingsCopy('addMCP')}
    </Button>
  );
  const controls = (
    <div ref={page.controls} className="kite-marketplace-controls utility-page-top">
      <header className="utility-page-heading">
        <h1>{settingsCopy('plugins')}</h1>
        <div className="kite-marketplace-toolbar-actions">
          {tab === 'skills' ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>{addAction}</DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => add('skills')}>
                  {settingsCopy('importLocalFiles')}
                </DropdownMenuItem>
                {page.onTryExample && (
                  <DropdownMenuItem
                    onSelect={() => page.onTryExample?.(settingsCopy('recommendSkillsDraft'))}
                  >
                    {settingsCopy('recommendSkills')}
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
      showWorkspaceReview={tab === 'mcp' && !page.settingsOpen}
      listFocus={searchField}
      marketplaces={customPlugins}
      marketSession={marketSession}
      onComponentChange={changeComponent}
      componentPending={componentPending}
      onReturnToSession={onReturnToSession}
    />
  );
  const catalogueIssue = storeId ? catalogue.error : settingsCopy('currentSettingsUnavailable');
  const catalogueNotice = catalogueIssue && (
    <div className="plugin-catalogue-notice">
      <span role="alert">{catalogueIssue}</span>
      {storeId && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy || page.paused}
          onClick={catalogue.refresh}
        >
          {settingsCopy('retry')}
        </Button>
      )}
    </div>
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
        aria-label={settingsCopy('plugins')}
      >
        {controls}
        <TabsContent value="skills" className="m-0">
          {catalogueNotice}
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
            <nav className="plugin-app-categories" aria-label={settingsCopy('appCategories')}>
              {(Object.keys(appCategoryLabels) as AppCategoryFilter[])
                .filter((category) => shownCategories.has(category))
                .map((category) => (
                  <Button
                    key={category}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={appCategory === category}
                    onFocus={(event) => {
                      const button = event.currentTarget;
                      if (button.matches(':focus-visible')) {
                        button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
                      }
                    }}
                    disabled={page.paused}
                    onClick={() => {
                      if (category === appCategory) return;
                      resetApplicationScroll();
                      setAppCategory(category);
                    }}
                  >
                    <AppCategoryIcon category={category} />
                    {catalogueText(appCategoryLabels[category])}
                  </Button>
                ))}
            </nav>
            <div className="plugin-app-results" data-unavailable={!catalogue.plugins || undefined}>
              {catalogueNotice}
              {busy && !catalogue.plugins && !catalogueNotice && (
                <div className="kite-marketplace-loading">
                  <Spinner aria-label={settingsCopy('loadPlugin')} />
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
          {tab === 'mcp' && catalogueNotice}
          {mcpDirectory}
          {tab === 'mcp' && connections?.empty && catalogue.plugins && !catalogue.error && (
            <p className="plugin-settings-empty" role="status">
              {query ? settingsCopy('noMatchingMCPServices') : settingsCopy('noMCPServicesYet')}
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
  const settingsCopy = useTranslation('settings');
  const previousConnectionPending = 'versionSwitchedCheckPreviousMCPDisconnection';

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
      catalogueText(bundled?.name),
      catalogueText(bundled?.description),
      plugin.manifest.author?.name,
      plugin.source,
      catalogueText(appCategoryLabels[bundled?.category ?? 'custom']),
      bundled && catalogueText(appEcosystemLabels[bundled.ecosystem]),
    ].some((value) => value?.toLowerCase().includes(query));
  });
  const reportRemoval = useToastFeedback();
  const [panel, setPanel] = useState<Panel>();
  const [failure, setError] = useState<'' | { readonly message: string; field?: 'repo' | 'ref' }>(
    '',
  );
  const field = failure ? failure.field : undefined;
  const error = failure ? failure.message : '';
  // Both translations size the same grid row, including when one wraps in a narrow dialog.
  function fieldHint(name: 'repo' | 'ref') {
    const invalid = field === name;
    const id = `${panelId}-${name}-hint`;
    return (
      <div className="grid text-xs">
        <p
          id={invalid ? undefined : id}
          className="col-start-1 row-start-1 text-muted-foreground"
          style={{ visibility: invalid ? 'hidden' : 'visible' }}
        >
          {name === 'repo' ? (
            <>
              {settingsCopy('publicRepositoryRootMustContain')} <code>plugin.json</code>
            </>
          ) : (
            settingsCopy('leaveBlankForTheDefaultBranch')
          )}
        </p>
        <p
          id={invalid ? id : undefined}
          role={invalid ? 'alert' : undefined}
          className="col-start-1 row-start-1 text-destructive"
          style={{ visibility: invalid ? 'visible' : 'hidden' }}
        >
          {settingsCopy(
            name === 'repo' ? 'enterAPublicGitHubRepositoryEg' : 'invalidVersionCheckBranchTagOr',
          )}
        </p>
      </div>
    );
  }
  const [noticeKey, setNotice] = useState<'' | Parameters<typeof settingsCopy>[0]>('');
  const notice = noticeKey && settingsCopy(noticeKey);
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
  useLayoutEffect(() => {
    if (!failure) return;
    if (failure.field === 'repo') sourceInput.current?.focus();
    if (failure.field === 'ref') versionInput.current?.focus();
  }, [failure]);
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
  const tokenConnection = useTokenConnection();
  const tokenBusy = tokenConnection.deadline !== undefined;
  const [validTokenPanel, setValidTokenPanel] = useState<Panel>();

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
    if (flight.current && pending !== 'inspect' && pending !== 'checkUpdate') return;
    tokenConnection.cancel();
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
  const panelToken = panel?.kind === 'preview' && panel.app.personalToken;
  const writing =
    (!!installation.busy && !panelToken) ||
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
      setNotice(stopUnconfirmed ? previousConnectionPending : 'pluginUpdated');
    } else if (workspaceId && plugin.enabled && plugin.mcp.some(({ available }) => available)) {
      setNotice('pluginRegistered');
      const next = { kind: 'detail', pluginId: plugin.pluginId } as const;
      currentPanel.current = next;
      setPanel(next);
    } else {
      flight.current = false;
      close();
      setNotice('pluginRegistered');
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
      setError(result);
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
      setError({
        get message() {
          return pluginError(Error('plugin_update_changed'), 'rollback');
        },
      });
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
              ? 'latestVersionBundledWithKite'
              : detail?.ref === undefined
                ? 'noUpdateSourcePinnedToInstalled'
                : detail.ref && /^[a-f0-9]{40}$/i.test(detail.ref)
                  ? 'pinnedCommitNoUpdatesAvailable'
                  : 'latestVersionFromThisSource',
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
          setNotice('previousVersionRestored');
        }
        catalogue.replace(result.plugins);
        if (action === 'remove') reportRemoval?.(displayText('activity', 'pluginRemoved'));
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
                  : 'previousVersionRestored',
              );
              return;
            }
          }
          setConfirmation(undefined);
        }
        if (request.method === 'settings.plugins.remove' && detail) {
          const failure = cause as { code?: string; message?: string } | undefined;
          const code = failure?.code ?? failure?.message;
          reportRemoval?.(pluginError(cause, action));
          if (code === 'plugin_removed_files_pending' || code === 'plugin_removed_data_pending') {
            setRemovedPlugin(detail);
            setConfirmation(undefined);
          } else if (reportRemoval) {
            catalogue.refresh();
            return;
          }
        }
        const field = action === 'inspect' ? pluginSourceField(cause) : undefined;
        if (field === 'ref') setVersionOpen(true);
        setError({
          field,
          get message() {
            return pluginError(cause, action);
          },
        });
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
    update: pending === 'update' ? settingsCopy('updating') : settingsCopy('confirmUpdate'),
    rollback: settingsCopy('restorePreviousVersion'),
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
    const before = currentPanel.current;
    const installed = await installation.install(target.entryId);
    if (!active.current || currentPanel.current !== before || !trigger.isConnected) return;
    if (!installed) {
      if (!before) openCard(trigger, target);
      return;
    }
    catalogue.include(installed.plugin);
    openCard(trigger, installed.plugin, !!installed.signIn);
  }
  async function submitTokenInstall(target: PluginApp, secret: string) {
    if (!storeId || tokenBusy || page.paused || !target.personalToken) return false;
    return tokenConnection.run(async (signal) => {
      const before = currentPanel.current;
      const scope = catalogue.identity;
      const current = () =>
        !signal.aborted &&
        active.current &&
        currentPanel.current === before &&
        currentCatalogue.current === scope;
      const registered =
        plugins?.find((item) => item.marketplaceEntryId === target.entryId) ??
        (await installation.install(target.entryId, signal))?.plugin;
      if (!registered || !current()) return false;
      // Keep the configuration in place. The registration alone is not an installation.
      catalogue.include(registered);
      const connected = await installTokenApp(
        bridge,
        { generation, expectedStoreId: storeId, workspaceId },
        registered,
        secret,
        current,
        signal,
      );
      if (!connected || !current()) return false;
      catalogue.include(connected);
      const next = { kind: 'detail', pluginId: connected.pluginId } as const;
      currentPanel.current = next;
      setPanel(next);
      return true;
    });
  }
  const files =
    pending === 'install' && registrationProgress?.phase === 'register'
      ? registrationProgress
      : undefined;
  const percent =
    files?.completed !== undefined && files.total && files.total > 0
      ? Math.floor((files.completed / files.total) * 100)
      : undefined;
  const addLabel = check
    ? settingsCopy('checkRegistration')
    : inspection
      ? settingsCopy('addPlugin')
      : settingsCopy('checkRepository');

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
            empty={!catalogue.error}
            onClearSearch={onClearSearch}
          />
        )
      ) : matching && matching.length > 0 ? (
        <ul
          className="provider-instance-list plugin-settings-installed"
          aria-label={settingsCopy('installedApps')}
        >
          {matching.map((plugin) => (
            <NativeSettingsListRow
              key={plugin.pluginId}
              mark={
                <PluginIdentity
                  id={plugin.marketplaceEntryId ?? plugin.pluginId}
                  name={plugin.manifest.name}
                />
              }
              title={
                catalogueText(pluginApp(plugin.marketplaceEntryId)?.name) ?? plugin.manifest.name
              }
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
              label={settingsCopy('manageApp0', {
                0: String(
                  catalogueText(pluginApp(plugin.marketplaceEntryId)?.name) ??
                    marketSources.label(plugin),
                ),
              })}
              description={
                catalogueText(pluginApp(plugin.marketplaceEntryId)?.description) ??
                plugin.manifest.description
              }
              metadata={marketSources.repository(plugin) ?? plugin.manifest.author?.name}
              selected={false}
              disabled={page.paused}
              onOpen={(event) => openCard(event.currentTarget, plugin)}
              actions={
                <Switch
                  aria-label={settingsCopy('enableApp0', {
                    0: String(
                      catalogueText(pluginApp(plugin.marketplaceEntryId)?.name) ??
                        marketSources.label(plugin),
                    ),
                  })}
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
        matching &&
        !catalogue.error && (
          <p className="plugin-settings-empty">
            {query ? (
              <>
                {settingsCopy('noMatchingApps')}
                <Button type="button" variant="ghost" onClick={onClearSearch}>
                  {settingsCopy('clearSearch')}
                </Button>
              </>
            ) : appCategory === 'all' ? (
              settingsCopy('noAppsInstalled')
            ) : (
              settingsCopy('noInstalledAppsInThisCategory')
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
            description={catalogueText(panel.guide.description)}
            detailFocus={heading}
            extra={
              <Button asChild variant="outline">
                <a href={panel.guide.url} target="_blank" rel="noopener noreferrer">
                  {settingsCopy('openOfficialGuide')}
                </a>
              </Button>
            }
          >
            <div className="plugin-detail-body">
              <NativeGoogleWorkspace
                key={panel.guide.id}
                bridge={bridge}
                generation={generation}
                capabilities={panel.guide.googleServices.map((service) => ({
                  ...service,
                  description: catalogueText(service.description),
                }))}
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
            label={catalogueText(panel.app.name)}
            title={catalogueText(panel.app.name)}
            mark={<PluginIdentity id={panel.app.entryId} name={catalogueText(panel.app.name)} />}
            description={catalogueText(panel.app.description)}
            detailFocus={heading}
            extra={
              panel.app.personalToken ? (
                <InstallButton
                  details
                  app={panel.app}
                  installation={installation}
                  form={tokenFormId}
                  deadline={tokenConnection.deadline}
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
              ) : panel.app.automatic ? null : (
                <p className="plugin-connection-hint">
                  <StoreIcon name="Lock" size={15} />
                  {settingsCopy('pluginsSettingsAuthorizeInYourDefaultBrowserAfter')}
                </p>
              )}
              <PluginExamples app={panel.app} />
              {installation.failure?.entryId === panel.app.entryId && (
                <p role="alert">{installation.failure.message}</p>
              )}
              {!panel.app.connectionForm && (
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
              )}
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
                <span>
                  {addPreview ? addPreview.manifest.name : settingsCopy('addPluginFromGitHub')}
                </span>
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
                  {addPreview ? addPreview.source : settingsCopy('checkTheRepositoryAndPreviewThe')}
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
                    {settingsCopy('changeSource')}
                  </Button>
                )}
              </div>
            </DialogHeader>
            <form
              className="dialog-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (!working && !inspection && !check) void submit('inspect');
              }}
            >
              <div className="dialog-body grid content-start gap-2 [&_p]:m-0">
                {addPreview ? (
                  <PluginDescription
                    facts={addPreview}
                    preview={{ bridge, generation, storeId, workspaceId }}
                  />
                ) : (
                  <>
                    <div className="dialog-field">
                      <label htmlFor={`${panelId}-repo`}>
                        {settingsCopy('repositoryURL')} <span aria-hidden="true">*</span>
                      </label>
                      <Input
                        ref={sourceInput}
                        required
                        id={`${panelId}-repo`}
                        placeholder={settingsCopy('repositoryURLOrOwnerrepo')}
                        aria-describedby={`${panelId}-repo-hint`}
                        aria-invalid={field === 'repo' || undefined}
                        value={repository}
                        disabled={!!pending || !!check || checking}
                        onChange={(event) => {
                          setRepository(event.currentTarget.value);
                          if (field !== 'ref') setError('');
                        }}
                      />
                      {fieldHint('repo')}
                    </div>
                    <div id={`${panelId}-version`} hidden={!versionOpen}>
                      <div className="dialog-field mt-1">
                        <label htmlFor={`${panelId}-ref`}>
                          {settingsCopy('branchTagOrFullCommitID')}
                        </label>
                        <Input
                          id={`${panelId}-ref`}
                          ref={versionInput}
                          aria-invalid={field === 'ref' || undefined}
                          value={ref}
                          aria-describedby={`${panelId}-ref-hint`}
                          placeholder={settingsCopy('branchTagOr40characterCommitID')}
                          disabled={!!pending || !!check || checking}
                          onChange={(event) => {
                            setRef(event.currentTarget.value);
                            if (field !== 'repo') setError('');
                          }}
                        />
                        {fieldHint('ref')}
                      </div>
                    </div>
                  </>
                )}
                <PluginRegistrationFeedback error={field ? '' : error} />
              </div>
              <div className="grid gap-2">
                {addPreview && !check && (
                  <p id={`${panelId}-install-scope`} className="m-0 text-sm text-muted-foreground">
                    {settingsCopy('addToAllWorkspaces')}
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
                        <span>
                          {ref.trim() && !versionOpen
                            ? settingsCopy('versionSpecified')
                            : settingsCopy('version')}
                        </span>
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
                    {settingsCopy('cancel')}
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
                    <ButtonSpinner active={working && percent === undefined} />
                    <span className="button-label" style={{ opacity: working ? 0 : undefined }}>
                      {addLabel}
                    </span>
                    {percent !== undefined && (
                      <span
                        className="absolute inset-0 grid place-items-center tabular-nums"
                        role="status"
                      >
                        {percent}%
                      </span>
                    )}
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
            label={catalogueText(app?.name) ?? marketSources.label(detail)}
            title={catalogueText(app?.name) ?? detail.manifest.name}
            description={catalogueText(app?.description) ?? detail.manifest.description}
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
                  aria-label={settingsCopy('open0InBrowser', { 0: String(repositoryUrl.slice(8)) })}
                >
                  {repositoryUrl.slice(8)} <span aria-hidden="true">↗</span>
                </a>
              ) : (
                <p className="plugin-settings-detail-note plugin-settings-description">
                  {settingsCopy('source')}
                  {detail.source}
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
                          ? settingsCopy('removing')
                          : pending === 'checkUpdate'
                            ? settingsCopy('checking')
                            : settingsCopy('moreActions')
                      }
                      title={settingsCopy('moreActions')}
                      disabled={working}
                      aria-busy={working || undefined}
                    >
                      {working ? <Spinner /> : <StoreIcon name="More" size={20} />}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => void submit('checkUpdate')}>
                      {settingsCopy('checkForUpdates')}
                    </DropdownMenuItem>
                    {detail.rollbackAvailable && (
                      <DropdownMenuItem onSelect={beginRollback}>
                        {settingsCopy('rollBack')}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => void submit('setEnabled')}>
                      {detail.enabled
                        ? settingsCopy('disablePlugin')
                        : settingsCopy('enablePlugin')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-destructive"
                      onSelect={() => void submit('remove')}
                    >
                      {settingsCopy('removePlugin')}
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
                <section
                  className="plugin-settings-app-update"
                  aria-label={settingsCopy('pluginUpdate')}
                >
                  <p>
                    <strong>{settingsCopy('updateFound')}</strong> {detail.manifest.version} →{' '}
                    {inspection.manifest.version}
                  </p>
                  <p>
                    {settingsCopy('updatesAllWorkspacesReconnectAfterUpdating')}
                    {detail.manifest.name}。
                  </p>
                  <dl>
                    <dt>{settingsCopy('pluginContentsSource')}</dt>
                    <dd>{settingsCopy('builtIntoKite')}</dd>
                    {inspection.mcp[0]?.endpoint && (
                      <>
                        <dt>{settingsCopy('serviceURL')}</dt>
                        <dd>{inspection.mcp[0].endpoint}</dd>
                      </>
                    )}
                    <dt>{settingsCopy('authorization')}</dt>
                    <dd>
                      {inspection.mcp[0]?.registryCredential
                        ? settingsCopy('personalAccessToken')
                        : settingsCopy('browserAuthorization')}
                    </dd>
                  </dl>
                </section>
              ) : inspection ? (
                <>
                  <p>
                    <strong>{settingsCopy('updateFound')}</strong>{' '}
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
                    <p>
                      {settingsCopy('newName')}
                      {inspection.manifest.name}。
                    </p>
                  )}
                  {inspection.source !== detail.source && (
                    <p>
                      {settingsCopy('sourceChangesFrom')}
                      {detail.source} {settingsCopy('to')}
                      {inspection.source}。
                    </p>
                  )}
                  <p>{settingsCopy('updatesAllWorkspaces')}</p>
                  {inspection.mcp.some(({ available }) => available) && (
                    <p>{settingsCopy('reconnectMCPAfterUpdating')}</p>
                  )}
                  {!!inspection.mcpChanges?.length && (
                    <ul aria-label={settingsCopy('mcpChanges')}>
                      {inspection.mcpChanges.map((change) => (
                        <li key={change.name}>
                          {change.name} · {mcpChangeLabel(change)}
                          {change.credentialRequirementChanged &&
                            settingsCopy('credentialRequirementsChanged')}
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
                    <p>{settingsCopy('noCompatibleMCPServicesOrSkills')}</p>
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
                  {settingsCopy('enable')}
                  {detail.manifest.name} {settingsCopy('service')}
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
                      ? settingsCopy('rollBackAllWorkspacesFrom0', {
                          0: String(detail.manifest.version),
                          1: String(detail.rollbackVersion),
                        })
                      : settingsCopy('allWorkspacesWillUseThePrevious')}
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
                    {settingsCopy('cancel')}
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
                    {check ? settingsCopy('checkRegistration') : detailActionLabel}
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
