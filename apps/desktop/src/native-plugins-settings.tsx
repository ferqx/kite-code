import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
} from '@kite-ai/ui/desktop';
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { NativeUserMcpFacts, NativeUserMcpSubmission } from './mcp-bridge';
import type { NativeSettingsEditorControl, NativeSettingsRequestPort } from './native-bridge';
import { nativeMarketRepositoryUrl } from './native-market-repository-url';
import { nativeMarketSourceLabels } from './native-market-source-labels';
import {
  type NativeMcpMarketId,
  type NativeMcpMarketPreset,
  nativeMcpMarketPicks,
  nativeMcpMarketPreset,
} from './native-mcp-market-picks';
import { NativeMcpSettings } from './native-mcp-settings';
import {
  checkPluginRegistration,
  type PluginMarketAction as Pending,
  pluginError,
  useMarketCatalogue,
  usePluginProgress,
} from './native-plugin-catalogue';
import { NativePluginMcpSettings, type PluginSession } from './native-plugin-mcp-settings';
import { NativePluginRegistrationProgress } from './native-plugin-registration-progress';
import { NativeFeaturedMcp, NativePluginCards } from './native-plugins-discovery';
import type { NativePluginSettingsRoute } from './native-settings-bridge';
import { NativeSettingsDetail, NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsListRow } from './native-settings-list-row';
import { NativeSkillsSettings } from './native-skills-settings';
import { NativeWorkspaceMcpDirectoryView } from './native-workspace-mcp-directory';
import type {
  NativeInstalledPlugin,
  NativePluginInspection,
  PluginProgress,
} from './plugin-bridge';
import './native-plugins-settings.css';

const labels = { mcp: 'MCP', skills: '技能', marketplace: '插件市场' } as const;
type AddChoice = keyof typeof labels;
type AddRequest = {
  readonly trigger: HTMLElement;
  readonly workspaceId?: string;
  readonly preset?: NativeMcpMarketPreset;
  readonly presetOwner?: string;
  readonly featureId?: NativeMcpMarketId;
};

export function NativePluginsSettings({
  bridge,
  generation,
  storeId,
  workspaceId,
  pluginMcpSessionId,
  workspaceMcpScope,
  submissions,
  panelHost,
  menuHost,
  editorControl,
  onRequestEditorClose,
  onReturnToSession,
  onTryExample,
  onNavigate,
  grouped = false,
  initialRoute,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  workspaceId?: string;
  pluginMcpSessionId?: string;
  workspaceMcpScope?: { workspaceId: string; sessionId: string };
  submissions: readonly NativeUserMcpSubmission[];
  panelHost: HTMLElement | null;
  menuHost: HTMLElement | null;
  editorControl: RefObject<NativeSettingsEditorControl | null>;
  onRequestEditorClose(): void;
  onReturnToSession(): void;
  onTryExample?(text: string): void;
  onNavigate(proceed: () => void): void;
  grouped?: boolean;
  initialRoute?: NativePluginSettingsRoute;
}) {
  const presetOwner = JSON.stringify([generation, storeId]);
  const [tab, setTab] = useState<AddChoice>(() =>
    initialRoute?.target.kind === 'register' ? 'marketplace' : 'mcp',
  );
  const [managed, setManaged] = useState(false);
  const [group, setGroup] = useState<AddChoice>();
  const mcpControl = useRef<NativeSettingsEditorControl | null>(null);
  const skillsControl = useRef<NativeSettingsEditorControl | null>(null);
  const marketsControl = useRef<NativeSettingsEditorControl | null>(null);
  const owners = { mcp: mcpControl, skills: skillsControl, marketplace: marketsControl };
  const currentGroup = useRef<AddChoice | undefined>(undefined);
  currentGroup.current = group;
  const [sources, setSources] = useState<readonly NativeUserMcpFacts['sources'][number][]>([]);
  const [feature, setFeature] = useState<NativeMcpMarketId>();
  const clearFeature = useCallback(() => setFeature(undefined), []);
  const catalogue = useMarketCatalogue(
    bridge,
    generation,
    grouped && !managed ? undefined : storeId,
    workspaceId,
  );
  const installed = new Set(
    nativeMcpMarketPicks
      .filter((pick) =>
        sources.some(
          (row) => row.configured && row.address === pick.url && row.transport === 'http',
        ),
      )
      .map((pick) => pick.id),
  );
  const marketSession =
    storeId && workspaceId && pluginMcpSessionId
      ? { generation, expectedStoreId: storeId, workspaceId, sessionId: pluginMcpSessionId }
      : undefined;
  const directoryScope =
    storeId && workspaceMcpScope
      ? { generation, expectedStoreId: storeId, ...workspaceMcpScope }
      : undefined;
  const [addFrom, setAddFrom] = useState<AddRequest>();
  const [addOpen, setAddOpen] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const previousWorkspace = useRef(workspaceId);
  useLayoutEffect(() => {
    if (previousWorkspace.current === workspaceId) return;
    previousWorkspace.current = workspaceId;
    // Custom MCP is Profile-scoped; never sacrifice its draft on a Workspace switch.
    if (grouped ? currentGroup.current !== 'mcp' : tab !== 'mcp') setAddFrom(undefined);
  }, [grouped, tab, workspaceId]);

  function closeGroup() {
    const key = currentGroup.current;
    if (key) owners[key].current?.close();
    currentGroup.current = undefined;
    setGroup(undefined);
    setAddFrom(undefined);
    setFeature(undefined);
  }
  const closeGroupLatest = useRef(closeGroup);
  closeGroupLatest.current = closeGroup;
  useLayoutEffect(() => {
    if (!grouped) return;
    const control = {
      close: () => closeGroupLatest.current(),
      blocksNavigation: () => marketsControl.current?.blocksNavigation?.() ?? false,
      hasUnsavedChanges: () =>
        [mcpControl, skillsControl, marketsControl].some((ref) =>
          ref.current?.hasUnsavedChanges?.(),
        ),
    };
    editorControl.current = control;
    return () => {
      if (editorControl.current === control) editorControl.current = null;
    };
  }, [editorControl, grouped]);

  function chooseGroup(key: AddChoice, callback: () => void) {
    onNavigate(() => {
      if (currentGroup.current !== key) closeGroup();
      setGroup(key);
      currentGroup.current = key;
      callback();
    });
  }
  function pickFeature(id: NativeMcpMarketId, trigger: HTMLElement) {
    if (feature === id && mcpControl.current) return;
    const preset = nativeMcpMarketPreset(id);
    if (!preset) return;
    chooseGroup('mcp', () => {
      setFeature(id);
      setAddFrom({ trigger, workspaceId, preset, featureId: id, presetOwner });
    });
  }
  function showManaged(value: boolean) {
    if (managed === value) return;
    onNavigate(() => {
      closeGroup();
      setManaged(value);
    });
  }
  const select = (choice: AddChoice, add = false, preset?: NativeMcpMarketPreset) => {
    if (grouped) {
      if (!add) return;
      chooseGroup(choice, () => {
        setManaged(true);
        setFeature(undefined);
        if (addButton.current) setAddFrom({ trigger: addButton.current, workspaceId });
      });
      return;
    }
    if (choice === tab && (!add || addOpen)) return;
    onNavigate(() => {
      const trigger = addButton.current;
      setTab(choice);
      setAddFrom(
        add && trigger
          ? { trigger, workspaceId, preset, presetOwner: preset ? presetOwner : undefined }
          : undefined,
      );
    });
  };
  const scopedAdd = addFrom?.workspaceId === workspaceId ? addFrom : undefined;
  const initialHandled = useRef(false);
  useEffect(() => {
    if (!initialRoute || initialHandled.current || !addButton.current || !panelHost || !menuHost)
      return;
    initialHandled.current = true;
    const target = initialRoute.target;
    if (target.kind === 'register') setAddFrom({ trigger: addButton.current, workspaceId });
    if (target.kind === 'preset') {
      const preset = nativeMcpMarketPreset(target.id);
      if (preset)
        setAddFrom({
          trigger: addButton.current,
          workspaceId,
          preset,
          presetOwner,
          featureId: target.id,
        });
    }
  }, [initialRoute, menuHost, panelHost, presetOwner, workspaceId]);
  const addMenu = (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={addButton}
          aria-label={grouped ? '添加插件来源' : undefined}
          title={grouped ? '添加插件来源' : undefined}
          type="button"
          className="provider-button provider-save"
          disabled={!storeId || !panelHost || !menuHost}
        >
          {grouped ? '＋' : '添加'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent container={menuHost ?? undefined} align="end">
        <DropdownMenuItem onSelect={() => select('marketplace', true)}>
          从 GitHub 添加插件
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => select('mcp', true)}>添加自定义 MCP</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => select('skills', true)}>添加自定义技能</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <section className="catalogue-settings plugin-settings" aria-label="插件设置">
      {grouped ? (
        <>
          <header className="kite-plugin-page-heading">
            <div>
              <h2>插件</h2>
              <p>给 Kite 加上工作里真正用得上的能力。</p>
            </div>
            {addMenu}
          </header>
          <fieldset className="kite-plugin-view-tabs" aria-label="插件视图">
            <button type="button" aria-pressed={!managed} onClick={() => showManaged(false)}>
              发现
            </button>
            <button type="button" aria-pressed={managed} onClick={() => showManaged(true)}>
              已添加
            </button>
          </fieldset>
          {!managed && (
            <NativePluginCards onPick={pickFeature} selected={feature} installed={installed} />
          )}
        </>
      ) : (
        <>
          <NativeSettingsHeading title="插件" actions={addMenu} />
          <fieldset className="plugin-settings-filters" aria-label="插件分类">
            {(Object.keys(labels) as AddChoice[]).map((choice) => (
              <Button
                key={choice}
                type="button"
                size="sm"
                variant="ghost"
                aria-pressed={tab === choice}
                onClick={() => select(choice)}
              >
                {labels[choice]}
              </Button>
            ))}
          </fieldset>
        </>
      )}
      {catalogue.error && (
        <div className="provider-notice" role="alert">
          {catalogue.error}{' '}
          <Button type="button" variant="ghost" onClick={catalogue.refresh}>
            重试
          </Button>
        </div>
      )}
      {directoryScope && (grouped ? managed : tab === 'mcp') && (
        <NativeWorkspaceMcpDirectoryView
          key={JSON.stringify(directoryScope)}
          scope={directoryScope}
          bridge={bridge}
        />
      )}
      {(grouped || tab === 'mcp') && (
        <NativeMcpSettings
          embedded
          initialSourceId={initialRoute?.target.kind === 'mcp' ? initialRoute.target.id : undefined}
          bridge={bridge}
          generation={generation}
          storeId={storeId}
          panelHost={panelHost}
          editorControl={grouped ? mcpControl : editorControl}
          onRequestEditorClose={onRequestEditorClose}
          catalogueHidden={grouped && !managed}
          grouped={grouped}
          onSources={grouped ? setSources : undefined}
          onOpenEditor={grouped ? (open) => chooseGroup('mcp', open) : undefined}
          submissions={submissions}
          addFrom={
            (grouped && group !== 'mcp') || (addFrom?.preset && addFrom.presetOwner !== presetOwner)
              ? undefined
              : addFrom
          }
          onAddOpenChange={setAddOpen}
          onPanelClose={grouped ? clearFeature : undefined}
          marketplaces={catalogue.plugins}
          marketSession={marketSession}
          onReturnToSession={onReturnToSession}
          onTryExample={onTryExample}
        />
      )}
      {(grouped ? managed : tab === 'skills') && (
        <NativeSkillsSettings
          embedded
          bridge={bridge}
          generation={generation}
          storeId={storeId}
          panelHost={panelHost}
          editorControl={grouped ? skillsControl : editorControl}
          grouped={grouped}
          onOpenEditor={grouped ? (open) => chooseGroup('skills', open) : undefined}
          workspaceId={workspaceId}
          addFrom={!grouped || group === 'skills' ? scopedAdd : undefined}
          marketplaces={catalogue.plugins}
        />
      )}
      {(grouped ? managed : tab === 'marketplace') && (
        <Marketplaces
          key={catalogue.identity}
          bridge={bridge}
          generation={generation}
          storeId={storeId}
          workspaceId={workspaceId}
          panelHost={panelHost}
          editorControl={grouped ? marketsControl : editorControl}
          onRequestEditorClose={onRequestEditorClose}
          catalogue={catalogue}
          grouped={grouped}
          onOpenEditor={grouped ? (open) => chooseGroup('marketplace', open) : undefined}
          addFrom={!grouped || group === 'marketplace' ? scopedAdd : undefined}
          onAddOpenChange={setAddOpen}
          restoreTo={addButton}
          onPick={(preset) => select('mcp', true, preset)}
          marketSession={marketSession}
          onReturnToSession={onReturnToSession}
        />
      )}
    </section>
  );
}

type Panel = { kind: 'add' } | { kind: 'detail'; pluginId: string };

function Marketplaces({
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
  restoreTo,
  grouped,
  onOpenEditor,
  onPick,
  marketSession,
  onReturnToSession,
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
  restoreTo: RefObject<HTMLButtonElement | null>;
  grouped?: boolean;
  onOpenEditor?: (open: () => void) => void;
  onPick(preset: NativeMcpMarketPreset): void;
  marketSession?: PluginSession;
  onReturnToSession(): void;
}) {
  const panelId = useId();
  const { plugins } = catalogue;
  const marketSources = nativeMarketSourceLabels(plugins);
  const [panel, setPanel] = useState<Panel>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [repository, setRepository] = useState('');
  const [ref, setRef] = useState('');
  const [inspection, setInspection] = useState<NativePluginInspection>();
  const [pending, setPending] = useState<Pending>();
  const progress = usePluginProgress(bridge, generation, storeId, workspaceId);
  const [check, setCheck] = useState<{ source: string; revision: string; update: boolean }>();
  const [checking, setChecking] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const sourceInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const detailBody = useRef<HTMLDivElement>(null);
  const detailScrollTop = useRef(0);
  const origin = useRef<HTMLElement>(null);
  const observedAdd = useRef<AddRequest>(undefined);
  const restoreFocus = useRef(false);
  const flight = useRef(false);
  const active = useRef(false);
  const currentPanel = useRef(panel);
  currentPanel.current = panel;
  const currentCatalogue = useRef(catalogue.identity);
  currentCatalogue.current = catalogue.identity;
  const dirty = useRef(false);
  dirty.current = panel?.kind === 'add' && !!(repository.trim() || ref.trim());
  const detail =
    panel?.kind === 'detail'
      ? plugins?.find(({ pluginId }) => pluginId === panel.pluginId)
      : undefined;

  const repositoryUrl = detail && nativeMarketRepositoryUrl(detail.source);
  const previewingUpdate = !!detail && !!inspection;
  const working = checking || !!pending;
  const registrationProgress: PluginProgress | undefined = checking
    ? { phase: 'confirm' }
    : progress.progress;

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
    if (dismiss) retirePreview();
    currentPanel.current = undefined;
    setPanel(undefined);
    setConfirmRemoval(false);
    setError('');
    setNotice('');
    setCheck(undefined);
    setInspection(undefined);
    restoreFocus.current = true;
  };
  const protectedWrite = useRef(false);
  protectedWrite.current = !!pending && pending !== 'inspect' && pending !== 'checkUpdate';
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
    setError('');
    setNotice('');
    setCheck(undefined);
    setInspection(undefined);
    setConfirmRemoval(false);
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
      if (trigger?.isConnected) trigger.focus();
    }
    if (!panel || !panelHost) return;
    const control = {
      close: () => closeCurrent.current(true),
      hasUnsavedChanges: () => dirty.current && !flight.current,
      blocksNavigation: () => protectedWrite.current,
    };
    editorControl.current = control;
    if (panel.kind === 'add') sourceInput.current?.focus();
    else heading.current?.focus();
    return () => {
      if (editorControl.current === control) editorControl.current = null;
    };
  }, [editorControl, panel, panelHost, restoreTo]);

  useLayoutEffect(() => {
    if (detailBody.current)
      detailBody.current.scrollTop = previewingUpdate ? 0 : detailScrollTop.current;
  }, [previewingUpdate]);

  function registered(plugin: NativeInstalledPlugin, updating: boolean) {
    setCheck(undefined);
    setError('');
    setInspection(undefined);
    if (updating) {
      detailScrollTop.current = 0;
      setNotice('市场已更新。');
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
      { revision: target.revision, update: target.update, error: cause },
    );
    if (
      !active.current ||
      currentPanel.current !== requestedPanel ||
      currentCatalogue.current !== catalogue.identity
    )
      return;
    if (result.state === 'installed') {
      catalogue.include(result.plugin);
      registered(result.plugin, target.update);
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

  const submit = async (action: Pending) => {
    if (!storeId || !panel || flight.current || check) return;
    const scope = { generation, expectedStoreId: storeId, workspaceId };
    const request =
      action === 'inspect' && panel.kind === 'add' && repository.trim()
        ? {
            method: 'settings.plugins.inspect' as const,
            ...scope,
            repository: repository.trim(),
            ...(ref.trim() ? { ref: ref.trim() } : {}),
          }
        : action === 'install' && panel.kind === 'add' && inspection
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
            : action === 'update' && detail && inspection && inspection.revision !== detail.revision
              ? {
                  method: 'settings.plugins.update' as const,
                  ...scope,
                  inspectionId: inspection.inspectionId,
                }
              : action === 'remove' && detail && confirmRemoval
                ? {
                    method: 'settings.plugins.remove' as const,
                    ...scope,
                    pluginId: detail.pluginId,
                  }
                : undefined;
    if (!request) return;
    flight.current = true;
    setError('');
    setNotice('');
    setPending(action);
    const progressId =
      action === 'remove'
        ? undefined
        : progress.start({
            phase: action === 'inspect' || action === 'checkUpdate' ? 'fetch' : 'register',
          });
    const requestedPanel = panel;
    try {
      const result = await bridge.request(
        progressId && bridge.watch ? { ...request, progressId } : request,
      );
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
            detail?.ref === undefined
              ? '此市场未记录更新来源，仍固定在已安装的提交。'
              : detail.ref && /^[a-f0-9]{40}$/i.test(detail.ref)
                ? '此市场固定在指定提交，没有可用更新。'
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
            ({ source, revision }) =>
              source.toLowerCase() === inspection.source.toLowerCase() &&
              revision === inspection.revision,
          );
          if (!added) throw Error('plugin_result_unavailable');
          catalogue.replace(result.plugins);
          registered(added, action === 'update');
          return;
        }
        catalogue.replace(result.plugins);
        if (action === 'install' || action === 'remove') {
          flight.current = false;
          close();
        }
      } else throw Error('plugin_result_unavailable');
    } catch (cause) {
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
              },
              cause,
            );
          } finally {
            if (active.current) setChecking(false);
          }
          return;
        }
        if (action === 'install' || action === 'update') setInspection(undefined);
        setError(pluginError(cause, action));
        if (action !== 'inspect') catalogue.refresh();
      }
    } finally {
      if (progressId) progress.finish(progressId);
      flight.current = false;
      if (active.current) setPending(undefined);
    }
  };

  const detailAction = inspection ? 'update' : confirmRemoval ? 'remove' : 'checkUpdate';
  const detailActionLabel = {
    update: pending === 'update' ? '更新中…' : '确认更新',
    remove: pending === 'remove' ? '移除中…' : '确认移除',
    checkUpdate: pending === 'checkUpdate' ? '检查中…' : '检查更新',
  }[detailAction];
  const addLabel = check ? '核对注册结果' : inspection ? '添加插件' : '检查仓库';

  return (
    <>
      {grouped && plugins && plugins.length > 0 && (
        <h3 className="kite-plugin-managed-label">插件市场</h3>
      )}
      {!panel && notice && (
        <p className="plugin-settings-detail-note" role="status">
          {notice}
        </p>
      )}
      {!grouped && (
        <NativeFeaturedMcp
          disabled={!storeId || !panelHost || !!pending}
          onPick={(id) => {
            const preset = nativeMcpMarketPreset(id);
            if (preset) onPick(preset);
          }}
        />
      )}
      {plugins && plugins.length > 0 && (
        <ul className="provider-instance-list" aria-label="插件市场列表">
          {plugins.map((plugin) => (
            <NativeSettingsListRow
              key={plugin.pluginId}
              title={plugin.manifest.name}
              status={undefined}
              label={`查看插件市场 ${marketSources.label(plugin)}`}
              metadata={marketSources.repository(plugin)}
              selected={detail?.pluginId === plugin.pluginId}
              controls={detail?.pluginId === plugin.pluginId ? panelId : undefined}
              disabled={!panelHost || !!pending}
              onOpen={(event) => {
                const trigger = event.currentTarget;
                const open = () => {
                  origin.current = trigger;
                  setError('');
                  setConfirmRemoval(false);
                  setPanel({ kind: 'detail', pluginId: plugin.pluginId });
                };
                if (onOpenEditor) onOpenEditor(open);
                else open();
              }}
            />
          ))}
        </ul>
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
            detailFocus={heading}
            onClose={onRequestEditorClose}
          >
            <div className="catalogue-settings right-sidebar-editor">
              <div ref={detailBody} className="right-sidebar-editor-body plugin-settings-form">
                {repositoryUrl ? (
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
                <div hidden={previewingUpdate}>
                  <PluginDescription key={detail.revision} facts={detail} />
                </div>
                {inspection ? (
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
                    <p>新版会应用到所有工作区。</p>
                    {inspection.mcp.some(({ available }) => available) && (
                      <p>新版 MCP 需要重新确认来源。</p>
                    )}
                    <PluginDescription facts={inspection} preview updatePreview />
                  </>
                ) : (
                  <NativePluginMcpSettings
                    key={`${detail.pluginId}:${detail.revision}`}
                    bridge={bridge}
                    session={marketSession}
                    plugin={detail}
                    onReturnToSession={onReturnToSession}
                  />
                )}
              </div>
              <footer className="right-sidebar-editor-footer">
                <PluginRegistrationFeedback
                  error={error}
                  notice={notice}
                  progress={registrationProgress}
                />
                {confirmRemoval && (
                  <p
                    id={`${panelId}-remove-scope`}
                    className="plugin-settings-detail-note plugin-settings-operation-scope"
                  >
                    移除后，所有工作区都不再使用这个插件的 MCP
                    和技能。仓库文件将被删除，正在使用它的任务可能受影响。
                  </p>
                )}
                {!check && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!!pending}
                    onClick={inspection ? retirePreview : () => setConfirmRemoval(!confirmRemoval)}
                  >
                    {inspection || confirmRemoval ? '取消' : '移除插件'}
                  </Button>
                )}
                <Button
                  type="button"
                  className="plugin-settings-operation"
                  variant={
                    check || inspection ? 'default' : confirmRemoval ? 'destructive' : 'outline'
                  }
                  aria-disabled={working || undefined}
                  aria-busy={working || undefined}
                  aria-describedby={confirmRemoval ? `${panelId}-remove-scope` : undefined}
                  onClick={() => {
                    if (!working) void (check ? lookupRegistration() : submit(detailAction));
                  }}
                >
                  {check ? '核对注册结果' : detailActionLabel}
                </Button>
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

const diagnosticLabel = (code: string) => {
  switch (code) {
    case 'plugin_manifest_field_ignored':
    case 'plugin_extensions_ignored':
      return '未识别的配置项已忽略';
    case 'plugin_mcp_headers_unsupported':
      return '暂不支持插件自带的请求标头';
    case 'plugin_mcp_transport_unsupported':
      return '此 MCP 连接方式暂不支持';
    default:
      return '配置不符合规范，未导入此内容';
  }
};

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
  const skippedContents = facts.diagnostics.some(({ code }) => {
    return code.startsWith('plugin_skill') || code.startsWith('plugin_mcp_configuration');
  });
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
        <p>{hasStdio ? '添加后可确认 MCP 来源并选择连接。' : '添加后可确认外部服务来源并连接。'}</p>
      )}
      {unavailable.length > 0 && (
        <p className="plugin-settings-detail-note">
          {unavailable.length} 个{hasStdio ? ' MCP' : '外部'}服务暂不可用。
        </p>
      )}
      {skippedContents && (
        <p className="plugin-settings-detail-note">部分内容未导入，可查看技术详情。</p>
      )}
      {hasContents && (
        <details className="plugin-disclosure" open={updatePreview || undefined}>
          <summary>包含的内容</summary>
          {facts.skills.length > 0 && (
            <div>
              <h3>技能</h3>
              <ul>
                {facts.skills.map((skill) => (
                  <li key={skill.name}>{skill.name}</li>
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
        {facts.diagnostics.length > 0 && (
          <ul aria-label="兼容性提示">
            {facts.diagnostics.map(({ code, component }, index) => (
              <li key={`${code}/${component ?? ''}/${index}`}>
                {component ? `${component}：` : ''}
                {diagnosticLabel(code)}
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}
