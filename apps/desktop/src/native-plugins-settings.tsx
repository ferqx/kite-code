import {
  Button,
  ButtonSpinner,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  PluginIdentity,
  SettingsActionIcon,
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
import { appHasAccount, appStatus, appStatusLabels, appVersionLabel } from './native-app-catalogue';
import type { NativeSettingsEditorControl, NativeSettingsRequestPort } from './native-bridge';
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
import { PluginContents, usePluginContentsState } from './native-plugin-contents';
import { NativePluginMcpSettings, type PluginSession } from './native-plugin-mcp-settings';
import { PluginExamples } from './native-plugin-reading';
import { NativePluginRegistrationProgress } from './native-plugin-registration-progress';
import { StoreIcon } from './native-plugin-storefront';
import type { NativePluginSettingsRoute } from './native-settings-bridge';
import { NativeSettingsDetail, NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsListRow } from './native-settings-list-row';
import { type NativeSkillsListSnapshot, NativeSkillsSettings } from './native-skills-settings';
import { pluginApp } from './plugin-apps';
import type {
  NativeInstalledPlugin,
  NativePluginComponentToggle,
  NativePluginInspection,
  NativePluginMcpChange,
  PluginProgress,
} from './plugin-bridge';
import './native-plugins-settings.css';

const labels = { marketplace: '插件', skills: '技能' } as const;
const searchLabels = { marketplace: '搜索插件', skills: '搜索已添加技能' };
const previousConnectionPending = '版本已切换，上一版的 MCP 连接关闭结果待核对。';

function previousConnectionUnconfirmed(cause: unknown) {
  const error = cause as { code?: string; message?: string } | undefined;
  return (error?.code ?? error?.message) === 'plugin_update_previous_connection_unconfirmed';
}

type Category = keyof typeof labels;
type AddChoice = Category | 'mcp';
type AddRequest = {
  readonly choice: AddChoice;
  readonly trigger: HTMLElement;
  readonly workspaceId?: string;
};

export function NativePluginsSettings({
  bridge,
  generation,
  storeId,
  workspaceId,
  pluginMcpSessionId,
  submissions,
  panelHost,
  menuHost,
  editorControl,
  onRequestEditorClose,
  onReturnToSession,
  onBrowsePlugins,
  onNavigate,
  onWritingChange,
  initialRoute,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  workspaceId?: string;
  pluginMcpSessionId?: string;
  submissions: readonly NativeUserMcpSubmission[];
  panelHost: HTMLElement | null;
  menuHost: HTMLElement | null;
  editorControl: RefObject<NativeSettingsEditorControl | null>;
  onRequestEditorClose(): void;
  onReturnToSession(): void;
  onBrowsePlugins?(): void;
  onNavigate(proceed: () => void): void;
  onWritingChange(writing: boolean): void;
  initialRoute?: NativePluginSettingsRoute;
}) {
  const [tab, setTab] = useState<Category>(() => {
    const target = initialRoute?.target.kind;
    return target === 'skill' || target === 'skill-list' || target === 'add-skill'
      ? 'skills'
      : 'marketplace';
  });
  const [followInitialRoute, setFollowInitialRoute] = useState(true);
  const initialTarget = followInitialRoute ? initialRoute?.target : undefined;
  const [searches, setSearches] = useState<Partial<Record<AddChoice, string>>>({});
  const search = searches[tab] ?? '';
  const query = search.trim().toLowerCase();
  const searchField = useRef<HTMLInputElement>(null);
  function clearSearch() {
    setSearches((prior) => ({ ...prior, [tab]: '' }));
    searchField.current?.focus({ preventScroll: true });
  }
  const catalogue = useMarketCatalogue(bridge, {
    generation,
    storeId,
    workspaceId,
    pluginMcpSessionId,
  });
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
      catalogue.replace(reply.plugins);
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
  const [addOpen, setAddOpen] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const previousWorkspace = useRef(workspaceId);
  useLayoutEffect(() => {
    if (previousWorkspace.current === workspaceId) return;
    previousWorkspace.current = workspaceId;
    setAddFrom((value) => (value?.choice === 'mcp' ? value : undefined));
  }, [workspaceId]);

  const select = (choice: AddChoice, add = false) => {
    if ((!add && choice === tab) || (add && choice === addFrom?.choice && (addOpen || customOpen)))
      return;
    onNavigate(() => {
      const trigger = addButton.current;
      setFollowInitialRoute(false);
      setTab(choice === 'skills' ? 'skills' : 'marketplace');
      setAddFrom(add && trigger ? { choice, trigger, workspaceId } : undefined);
    });
  };
  const pluginAdd =
    addFrom?.choice === 'marketplace' && addFrom.workspaceId === workspaceId ? addFrom : undefined;
  const mcpAdd = addFrom?.choice === 'mcp' ? addFrom : undefined;
  const [customOpen, setCustomOpen] = useState(false);
  const [connections, setConnections] = useState<{ empty: boolean; writable: boolean }>();
  const customPlugins = catalogue.plugins?.filter(
    (plugin) => !pluginApp(plugin.marketplaceEntryId),
  );
  const initialHandled = useRef(false);
  useEffect(() => {
    if (!initialTarget || initialHandled.current || !addButton.current || !panelHost || !menuHost)
      return;
    initialHandled.current = true;
    const target = initialTarget;
    if (target.kind === 'register')
      setAddFrom({ choice: 'marketplace', trigger: addButton.current, workspaceId });
    if (target.kind === 'add-skill')
      setAddFrom({ choice: 'skills', trigger: addButton.current, workspaceId });
  }, [initialTarget, menuHost, panelHost, workspaceId]);
  const addMenu = (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={addButton}
          aria-label="添加"
          type="button"
          size="sm"
          className="provider-button provider-save"
          disabled={!storeId || !panelHost || !menuHost}
        >
          {'添加'}
          <SettingsActionIcon name="expand" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent container={menuHost ?? undefined} align="end">
        <DropdownMenuItem onSelect={() => select('marketplace', true)}>
          从 GitHub 添加插件
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={tab === 'marketplace' && !connections?.writable}
          onSelect={() => select('mcp', true)}
        >
          添加自定义 MCP
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => select('skills', true)}>添加自定义技能</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <Tabs
      value={tab}
      activationMode="manual"
      onValueChange={(value) => select(value as Category)}
      asChild
    >
      <section className="catalogue-settings plugin-settings" aria-label="插件设置">
        <NativeSettingsHeading
          title="插件"
          description="管理插件的连接、权限和已安装的技能。"
          actions={
            <div className="plugin-settings-actions">
              {onBrowsePlugins && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onNavigate(onBrowsePlugins)}
                >
                  浏览目录
                </Button>
              )}
              {addMenu}
            </div>
          }
        />
        <div className="plugin-settings-toolbar">
          <TabsList className="rounded-full" aria-label="插件分类">
            {(Object.entries(labels) as [Category, string][]).map(([choice, label]) => (
              <TabsTrigger key={choice} value={choice}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="plugin-settings-search">
            <StoreIcon name="Search" size={16} />
            <Input
              ref={searchField}
              type="search"
              aria-label={searchLabels[tab]}
              placeholder={searchLabels[tab]}
              value={search}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setSearches((prior) => ({ ...prior, [tab]: value }));
              }}
            />
          </div>
        </div>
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
            embedded
            initialSkillId={initialTarget?.kind === 'skill' ? initialTarget.id : undefined}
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
        <TabsContent value="marketplace" className="m-0">
          <Marketplaces
            connectionsEmpty={connections?.empty === true}
            onClearSearch={clearSearch}
            key={catalogue.identity}
            onComponentChange={changeComponent}
            componentPending={componentPending}
            initialPluginId={initialTarget?.kind === 'plugin' ? initialTarget.id : undefined}
            bridge={bridge}
            generation={generation}
            storeId={storeId}
            workspaceId={workspaceId}
            panelHost={panelHost}
            editorControl={editorControl}
            onRequestEditorClose={onRequestEditorClose}
            catalogue={catalogue}
            addFrom={pluginAdd}
            onAddOpenChange={setAddOpen}
            onWritingChange={onWritingChange}
            restoreTo={addButton}
            query={query}
            marketSession={marketSession}
            onReturnToSession={onReturnToSession}
          />
          <NativeMcpSettings
            bridge={bridge}
            generation={generation}
            storeId={storeId}
            panelHost={panelHost}
            editorControl={editorControl}
            onRequestEditorClose={onRequestEditorClose}
            submissions={submissions}
            addFrom={mcpAdd}
            onAddOpenChange={setCustomOpen}
            onDirectory={setConnections}
            query={query}
            listFocus={searchField}
            marketplaces={customPlugins}
            marketSession={marketSession}
            onComponentChange={changeComponent}
            componentPending={componentPending}
            onReturnToSession={onReturnToSession}
          />
        </TabsContent>
      </section>
    </Tabs>
  );
}

type Panel = { kind: 'add' } | { kind: 'detail'; pluginId: string };

function Marketplaces({
  onClearSearch,
  connectionsEmpty,
  bridge,
  generation,
  storeId,
  workspaceId,
  catalogue,
  panelHost,
  editorControl,
  onRequestEditorClose,
  addFrom,
  onAddOpenChange,
  onWritingChange,
  restoreTo,
  query,
  marketSession,
  onReturnToSession,
  initialPluginId,
  onComponentChange,
  componentPending,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  workspaceId?: string;
  catalogue: ReturnType<typeof useMarketCatalogue>;
  panelHost: HTMLElement | null;
  editorControl: RefObject<NativeSettingsEditorControl | null>;
  onRequestEditorClose(): void;
  addFrom?: AddRequest;
  onAddOpenChange?(open: boolean): void;
  onWritingChange(writing: boolean): void;
  restoreTo: RefObject<HTMLButtonElement | null>;
  query: string;
  marketSession?: PluginSession;
  onReturnToSession(): void;
  connectionsEmpty: boolean;
  onClearSearch(): void;
  initialPluginId?: string;
  onComponentChange(selection: NativePluginComponentToggle): void;
  componentPending: boolean;
}) {
  const panelId = useId();
  const { plugins } = catalogue;
  const marketSources = nativeMarketSourceLabels(plugins);
  const matching = plugins?.filter((plugin) =>
    [
      plugin.manifest.name,
      plugin.manifest.description,
      plugin.manifest.author?.name,
      plugin.source,
    ].some((value) => value?.toLowerCase().includes(query)),
  );
  const [panel, setPanel] = useState<Panel>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [repository, setRepository] = useState('');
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
  const heading = useRef<HTMLHeadingElement>(null);
  const detailBody = useRef<HTMLDivElement>(null);
  const cancelConfirmation = useRef<HTMLButtonElement>(null);
  const detailOperation = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const detailScrollTop = useRef(0);
  const origin = useRef<HTMLElement>(null);
  const observedAdd = useRef<AddRequest>(undefined);
  const openedPlugin = useRef<string>(undefined);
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
    app && appVersionLabel(detail?.manifest.version, catalogue.bundledVersions?.[app.entryId]);
  const previewingUpdate = !!detail && !!inspection;
  const confirmingVersion = (!!app && previewingUpdate) || confirmRollback;
  const working = checking || !!pending;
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
    if (dismiss) {
      retirePreview();
      // A browser login may still be running when the user returns to the
      // installed list without dismissing the settings window.
      if (app && !removalResult) catalogue.refresh();
    }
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
  const writing = !!pending && pending !== 'inspect' && pending !== 'checkUpdate';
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
    if (!panelHost || !initialPluginId || openedPlugin.current === initialPluginId || !plugins)
      return;
    openedPlugin.current = initialPluginId;
    if (plugins.some(({ pluginId }) => pluginId === initialPluginId))
      setPanel({ kind: 'detail', pluginId: initialPluginId });
  }, [initialPluginId, panelHost, plugins]);
  useEffect(() => {
    if (!addFrom || observedAdd.current === addFrom || !panelHost) return;
    observedAdd.current = addFrom;
    origin.current = addFrom.trigger;
    setRepository('');
    setRef('');
    setError('');
    setNotice('');
    setCheck(undefined);
    setInspection(undefined);
    setConfirmation(undefined);
    setRemovedPlugin(undefined);
    setPanel({ kind: 'add' });
  }, [addFrom, panelHost]);
  const addOpen = panel?.kind === 'add';
  useEffect(() => {
    onAddOpenChange?.(addOpen);
    return () => onAddOpenChange?.(false);
  }, [addOpen, onAddOpenChange]);
  useEffect(() => {
    if (!panel && restoreFocus.current) {
      restoreFocus.current = false;
      const trigger = origin.current?.isConnected ? origin.current : restoreTo.current;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    }
    if (!panel || !panelHost) return;
    const control = {
      close: () => closeCurrent.current(true),
      hasUnsavedChanges: () => dirty.current && !flight.current,
      blocksNavigation: () => protectedWrite.current,
    };
    editorControl.current = control;
    if (panel.kind === 'add') sourceInput.current?.focus();
    else heading.current?.focus({ preventScroll: true });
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
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'settings.plugins.list' ||
          !('plugins' in result) ||
          !result.plugins.some(
            ({ pluginId, enabled }) => pluginId === request.pluginId && enabled === request.enabled,
          )
        )
          throw Error('plugin_result_unavailable');
        catalogue.replace(result.plugins);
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

  const detailAction = inspection ? 'update' : confirmRollback ? 'rollback' : 'checkUpdate';
  const detailActionLabel = {
    update: pending === 'update' ? '更新中…' : '确认更新',
    rollback: '恢复上一版本',
    checkUpdate: pending === 'checkUpdate' ? '检查中…' : '检查更新',
  }[detailAction];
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
      {matching && matching.length > 0 ? (
        <ul className="provider-instance-list plugin-settings-installed" aria-label="已安装插件">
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
                <>
                  {pluginApp(plugin.marketplaceEntryId) && (
                    <span
                      className="kite-app-status"
                      data-connected={appHasAccount(appStatus(plugin)) || undefined}
                    >
                      {appStatusLabels[appStatus(plugin)]}
                    </span>
                  )}
                  <StoreIcon name="ChevronRight" size={14} />
                </>
              }
              label={`管理插件 ${marketSources.label(plugin)}`}
              description={plugin.manifest.description}
              metadata={marketSources.repository(plugin) ?? plugin.manifest.author?.name}
              selected={detail?.pluginId === plugin.pluginId}
              controls={detail?.pluginId === plugin.pluginId ? panelId : undefined}
              disabled={!panelHost || !!pending}
              actions={
                <Switch
                  aria-label={`启用插件 ${marketSources.label(plugin)}`}
                  checked={plugin.enabled}
                  disabled={working || !!panel}
                  onCheckedChange={(enabled) => {
                    if (enabled !== plugin.enabled) void submit('setEnabled', plugin);
                  }}
                />
              }
              onOpen={(event) => {
                origin.current = event.currentTarget;
                setError('');
                setConfirmation(undefined);
                setRemovedPlugin(undefined);
                setPanel({ kind: 'detail', pluginId: plugin.pluginId });
              }}
            />
          ))}
        </ul>
      ) : (
        matching &&
        connectionsEmpty && (
          <p className="plugin-settings-empty">
            {query ? (
              <>
                没有匹配的插件。
                <Button type="button" variant="ghost" onClick={onClearSearch}>
                  清除搜索
                </Button>
              </>
            ) : (
              '还没有安装插件。'
            )}
          </p>
        )
      )}
      {panelHost &&
        panel?.kind === 'add' &&
        createPortal(
          <NativeSettingsDetail
            id={panelId}
            label="从 GitHub 添加插件"
            onClose={onRequestEditorClose}
          >
            <form
              className="catalogue-settings right-sidebar-editor"
              onSubmit={(event) => {
                event.preventDefault();
                if (!working && !inspection) void submit('inspect');
              }}
            >
              <div className="right-sidebar-editor-body plugin-settings-form">
                <label htmlFor={`${panelId}-repo`}>
                  <strong>GitHub 仓库</strong>
                  <Input
                    ref={sourceInput}
                    id={`${panelId}-repo`}
                    placeholder="组织/仓库"
                    aria-describedby={`${panelId}-repo-hint`}
                    value={repository}
                    disabled={!!pending || !!check || checking}
                    onChange={(event) => {
                      setRepository(event.currentTarget.value);
                      setInspection(undefined);
                      setError('');
                    }}
                  />
                </label>
                <p id={`${panelId}-repo-hint`} className="plugin-settings-field-hint">
                  填写公开 GitHub 仓库的链接，或输入「组织/仓库」。
                </p>
                <details className="plugin-disclosure">
                  <summary>指定版本（可选）</summary>
                  <label htmlFor={`${panelId}-ref`}>
                    <strong>分支、标签或完整提交编号</strong>
                    <Input
                      id={`${panelId}-ref`}
                      value={ref}
                      placeholder="留空使用默认分支"
                      disabled={!!pending || !!check || checking}
                      onChange={(event) => {
                        setRef(event.currentTarget.value);
                        setInspection(undefined);
                        setError('');
                      }}
                    />
                  </label>
                </details>
                {inspection && <PluginDescription facts={inspection} preview />}
              </div>
              <footer className="right-sidebar-editor-footer">
                <PluginRegistrationFeedback error={error} progress={registrationProgress} />
                {inspection && (
                  <p
                    id={`${panelId}-install-scope`}
                    className="plugin-settings-detail-note plugin-settings-operation-scope"
                  >
                    添加到所有工作区
                  </p>
                )}
                <Button
                  type={check || inspection ? 'button' : 'submit'}
                  className="plugin-settings-operation"
                  disabled={!check && !inspection && !repository.trim()}
                  aria-disabled={working || undefined}
                  aria-busy={working || undefined}
                  aria-describedby={inspection && !check ? `${panelId}-install-scope` : undefined}
                  onClick={() => {
                    if (working) return;
                    if (check) void lookupRegistration();
                    else if (inspection) void submit('install');
                  }}
                >
                  {addLabel}
                </Button>
              </footer>
            </form>
          </NativeSettingsDetail>,
          panelHost,
        )}
      {panelHost &&
        detail &&
        createPortal(
          <NativeSettingsDetail
            id={panelId}
            label={marketSources.label(detail)}
            title={detail.manifest.name}
            mark={
              app && <PluginIdentity id={detail.marketplaceEntryId!} name={detail.manifest.name} />
            }
            detailFocus={heading}
            onClose={onRequestEditorClose}
          >
            <div className="catalogue-settings right-sidebar-editor">
              <div ref={detailBody} className="right-sidebar-editor-body plugin-settings-form">
                {app ? (
                  !previewingUpdate && (
                    <div className="plugin-settings-app-intro">
                      {appVersion && <p className="plugin-settings-detail-note">{appVersion}</p>}
                      <p className="plugin-settings-detail-note">{detail.manifest.description}</p>
                    </div>
                  )
                ) : repositoryUrl ? (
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
                )}
                {!app && (
                  <div hidden={previewingUpdate}>
                    <PluginDescription key={detail.revision} facts={detail} />
                  </div>
                )}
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
                    <PluginDescription facts={inspection} preview updatePreview />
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
                    needsSessionConnection={contents.needsSessionConnection}
                    accountCheck={contents.accountCheck}
                    onReturnToSession={onReturnToSession}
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
                  <>
                    {app && <PluginExamples app={app} />}
                    <PluginContents
                      key={contents.key}
                      onLiveChange={contents.onLiveChange}
                      onAccountChange={contents.onAccountChange}
                      plugin={detail}
                      app={app}
                      bridge={bridge}
                      session={marketSession}
                      scope={{ generation, storeId, workspaceId }}
                    />
                  </>
                )}
                {appService && !previewingUpdate && !removalResult && (
                  <details className="plugin-disclosure">
                    <summary>插件信息</summary>
                    <dl>
                      <dt>来源</dt>
                      <dd>Kite 内置</dd>
                      <dt>服务</dt>
                      <dd>{appService.endpoint}</dd>
                    </dl>
                  </details>
                )}
              </div>
              <footer className="right-sidebar-editor-footer">
                <PluginRegistrationFeedback
                  error={error}
                  notice={notice}
                  progress={registrationProgress}
                />
                {!removalResult && (
                  <>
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
                    {!check && !inspection && !confirmation && (
                      <Button
                        type="button"
                        variant="outline"
                        aria-busy={pending === 'setEnabled' || undefined}
                        disabled={working}
                        onClick={() => void submit('setEnabled')}
                      >
                        <ButtonSpinner active={pending === 'setEnabled'} />
                        {detail.enabled ? '停用插件' : '启用插件'}
                      </Button>
                    )}
                    {detail.rollbackAvailable && !check && !inspection && !confirmation && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={working}
                        onClick={beginRollback}
                      >
                        回退版本
                      </Button>
                    )}
                    {!check && (
                      <Button
                        key={inspection || confirmation ? 'cancel' : 'remove'}
                        ref={confirmingVersion ? cancelConfirmation : undefined}
                        type="button"
                        variant={inspection || confirmation ? 'outline' : 'destructive'}
                        aria-busy={pending === 'remove' || undefined}
                        disabled={working}
                        onClick={
                          inspection
                            ? retirePreview
                            : confirmation
                              ? () => setConfirmation(undefined)
                              : () => void submit('remove')
                        }
                      >
                        {inspection || confirmation
                          ? '取消'
                          : pending === 'remove'
                            ? '移除中…'
                            : '移除插件'}
                      </Button>
                    )}
                    {inspection?.marketplaceInstallable !== false && (
                      <Button
                        type="button"
                        key={confirmingVersion ? 'confirm' : 'check'}
                        ref={detailOperation}
                        className={
                          confirmingVersion
                            ? 'plugin-settings-operation primary'
                            : 'plugin-settings-operation'
                        }
                        variant={check || inspection || confirmRollback ? 'default' : 'outline'}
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
                  </>
                )}
              </footer>
            </div>
          </NativeSettingsDetail>,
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
  preview = false,
  updatePreview = false,
}: {
  facts: NativePluginInspection | NativeInstalledPlugin;
  preview?: boolean;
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
      {preview && !updatePreview && (
        <div className="plugin-preview-summary">
          <strong>{facts.manifest.name}</strong>
          <p>{facts.source}</p>
        </div>
      )}
      {facts.manifest.description && (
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
          <summary>包含的内容</summary>
          {facts.skills.length > 0 && (
            <div>
              <h3>技能</h3>
              <ul>
                {facts.skills.map((skill) => (
                  <li key={skill.name}>
                    <strong>{skill.name}</strong>
                    {skill.description && (
                      <p className="plugin-settings-detail-note">{skill.description}</p>
                    )}
                  </li>
                ))}
              </ul>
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
        <summary>技术详情</summary>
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
