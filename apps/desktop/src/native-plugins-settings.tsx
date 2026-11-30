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
import { nativeMarketCatalogEntry } from './native-market-catalog';
import { nativeMarketRepositoryUrl } from './native-market-repository-url';
import { nativeMarketSourceLabels } from './native-market-source-labels';
import {
  type NativeMcpMarketId,
  type NativeMcpMarketPreset,
  nativeMcpMarketPicks,
  nativeMcpMarketPreset,
} from './native-mcp-market-picks';
import { NativeMcpSettings } from './native-mcp-settings';
import { NativePluginMcpSettings, type PluginSession } from './native-plugin-mcp-settings';
import { NativeFeaturedMcp, NativePluginCards } from './native-plugins-discovery';
import type { NativePluginSettingsRoute } from './native-settings-bridge';
import { NativeSettingsDetail, NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsListRow } from './native-settings-list-row';
import { NativeSkillsSettings } from './native-skills-settings';
import { NativeWorkspaceMcpDirectoryView } from './native-workspace-mcp-directory';
import type { NativeInstalledPlugin, NativePluginInspection } from './plugin-bridge';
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
  const catalogEntry =
    initialRoute?.target.kind === 'catalog'
      ? nativeMarketCatalogEntry(initialRoute.target.id)
      : undefined;
  const action = catalogEntry?.action;
  const [tab, setTab] = useState<AddChoice>(() =>
    initialRoute?.target.kind === 'register'
      ? 'marketplace'
      : action?.kind === 'skill'
        ? 'skills'
        : 'mcp',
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
    if (target.kind === 'catalog' && action?.kind === 'http')
      setAddFrom({
        trigger: addButton.current,
        workspaceId,
        preset: { name: action.name, url: action.url },
        presetOwner,
      });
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
  }, [action, initialRoute, menuHost, panelHost, presetOwner, workspaceId]);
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
          marketplaceSelection={
            action?.kind === 'skill' && catalogEntry
              ? { ...action.selection, name: catalogEntry.name }
              : undefined
          }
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
type Pending = 'inspect' | 'install' | 'remove' | 'checkUpdate' | 'update';

function pluginError(cause: unknown, action: Pending | 'list') {
  const code =
    (cause as { code?: string; message?: string })?.code ??
    (cause as { message?: string })?.message;
  switch (code) {
    case 'plugin_github_source_invalid':
    case 'plugin_repository_invalid':
    case 'invalid_plugin_repository':
      return '请输入公开 GitHub 仓库地址，例如 GoogleChrome/modern-web-guidance。';
    case 'plugin_github_ref_invalid':
      return '版本无效，请检查分支、标签或提交编号。';
    case 'plugin_github_not_found':
      return '没有找到公开仓库或指定版本，请检查地址和版本。';
    case 'plugin_github_download_limit':
    case 'plugin_store_limit':
      return '此插件超过大小或数量限制。';
    case 'plugin_github_unavailable':
      return '暂时无法读取这个 GitHub 版本，请稍后重试。也可以在「指定版本」填写完整提交编号。';
    case 'plugin_manifest_missing':
      return '这个仓库没有可安装的 Agent Plugins 1.0 插件。';
    case 'plugin_manifest_invalid':
      return '插件清单不符合 Agent Plugins 1.0。';
    case 'plugin_schema_unsupported':
    case 'unsupported_plugin_schema':
      return '此插件使用的标准版本暂不支持。';
    case 'plugin_inspection_changed':
    case 'plugin_inspection_expired':
    case 'plugin_inspection_unavailable':
      return '检查结果已失效，请重新检查。';
    case 'plugin_update_requires_confirmation':
      return '此市场已添加，请在市场详情中检查更新。';
    case 'plugin_store_current_damaged':
      return '此市场的本地记录无法读取。原数据已保留，请从备份恢复后重试。';
    case 'plugin_store_current_unsupported':
      return '此市场的本地记录需要更新版本的 Kite，原数据未改动。';
    case 'plugin_update_changed':
      return '此市场的版本已变化，请重新检查更新。';
    default:
      return {
        list: '暂时无法读取插件市场，请重试。',
        inspect: '无法检查此插件。请确认仓库为公开仓库，且地址和版本正确。',
        install: '未能确认注册结果，请先查看插件市场。',
        remove: '未能确认插件是否已移除，请查看刷新后的列表。',
        checkUpdate: '暂时无法检查更新，当前版本未变。',
        update: '未能确认更新结果，请查看刷新后的版本。',
      }[action];
  }
}

type MarketSnapshot = {
  identity: string;
  plugins?: readonly NativeInstalledPlugin[];
  error?: string;
};

function useMarketCatalogue(
  bridge: NativeSettingsRequestPort,
  generation: number,
  storeId?: string,
  workspaceId?: string,
) {
  const scope = JSON.stringify([generation, storeId, workspaceId]);
  const selection = useRef({ scope, revision: 0 });
  if (selection.current.scope !== scope)
    selection.current = { scope, revision: selection.current.revision + 1 };
  const identity = `${selection.current.revision}/${scope}`;
  const current = useRef(identity);
  current.current = identity;
  const epoch = useRef(0);
  const [snapshot, setSnapshot] = useState<MarketSnapshot>();
  const [revision, setRevision] = useState(0);
  const active = snapshot?.identity === identity ? snapshot : undefined;
  const replace = (plugins: readonly NativeInstalledPlugin[]) => {
    if (current.current !== identity) return;
    epoch.current++;
    setSnapshot({ identity, plugins });
  };
  const refresh = () => {
    if (current.current !== identity) return;
    epoch.current++;
    setRevision((value) => value + 1);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: Revision explicitly triggers a new read.
  useEffect(() => {
    if (!storeId) return;
    const read = ++epoch.current;
    const live = () => epoch.current === read && current.current === identity;
    const fail = (cause: unknown) => {
      if (live())
        setSnapshot((value) => ({
          identity,
          plugins: value?.identity === identity ? value.plugins : undefined,
          error: pluginError(cause, 'list'),
        }));
    };
    void bridge
      .request({
        method: 'settings.plugins.list',
        generation,
        expectedStoreId: storeId,
        workspaceId,
      })
      .then((result) => {
        if (!live()) return;
        if (
          result &&
          'kind' in result &&
          result.kind === 'settings.plugins.list' &&
          'plugins' in result
        )
          setSnapshot({ identity, plugins: result.plugins });
        else fail(undefined);
      })
      .catch(fail);
    return () => {
      // Cleanup may run after an explicit mutation has already retired this read.
      if (epoch.current === read) epoch.current++;
    };
  }, [bridge, generation, identity, revision, storeId, workspaceId]);
  return { identity, error: active?.error, plugins: active?.plugins, replace, refresh };
}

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
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const sourceInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLElement>(null);
  const observedAdd = useRef<AddRequest>(undefined);
  const restoreFocus = useRef(false);
  const flight = useRef(false);
  const active = useRef(false);
  const currentPanel = useRef(panel);
  currentPanel.current = panel;
  const dirty = useRef(false);
  dirty.current = panel?.kind === 'add' && !!(repository.trim() || ref.trim());
  const detail =
    panel?.kind === 'detail'
      ? plugins?.find(({ pluginId }) => pluginId === panel.pluginId)
      : undefined;

  const repositoryUrl = detail && nativeMarketRepositoryUrl(detail.source);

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

  const submit = async (action: Pending) => {
    if (!storeId || !panel || flight.current) return;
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
    const requestedPanel = panel;
    try {
      const result = await bridge.request(request);
      if (!active.current || currentPanel.current !== requestedPanel) return;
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
        else setInspection(result.inspection);
      } else if (
        action !== 'inspect' &&
        action !== 'checkUpdate' &&
        result.kind === 'settings.plugins.list' &&
        'plugins' in result
      ) {
        catalogue.replace(result.plugins);
        if (action === 'update') {
          setInspection(undefined);
          setNotice('市场已更新。');
        }
        if (action === 'install' && inspection && workspaceId) {
          const added = result.plugins.find(
            ({ source, revision }) =>
              source.toLowerCase() === inspection.source.toLowerCase() &&
              revision === inspection.revision,
          );
          if (added?.enabled && added.mcp.some(({ available }) => available)) {
            const next = { kind: 'detail', pluginId: added.pluginId } as const;
            currentPanel.current = next;
            setInspection(undefined);
            setPanel(next);
            return;
          }
        }
        if (action === 'install' || action === 'remove') {
          flight.current = false;
          close();
        }
      } else throw Error('plugin_result_unavailable');
    } catch (cause) {
      if (active.current && currentPanel.current === requestedPanel) {
        if (action === 'install' || action === 'update') setInspection(undefined);
        setError(pluginError(cause, action));
        if (action !== 'inspect') catalogue.refresh();
      }
    } finally {
      flight.current = false;
      if (active.current) setPending(undefined);
    }
  };

  return (
    <>
      {grouped && plugins && plugins.length > 0 && (
        <h3 className="kite-plugin-managed-label">插件市场</h3>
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
              className="right-sidebar-editor"
              onSubmit={(event) => {
                event.preventDefault();
                if (!inspection) void submit('inspect');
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
                    disabled={!!pending}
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
                      disabled={!!pending}
                      onChange={(event) => {
                        setRef(event.currentTarget.value);
                        setInspection(undefined);
                        setError('');
                      }}
                    />
                  </label>
                </details>
                {error && (
                  <p className="provider-notice" role="alert">
                    {error}
                  </p>
                )}
                {inspection && <PluginDescription facts={inspection} preview />}
              </div>
              <footer className="right-sidebar-editor-footer plugin-settings-import-footer">
                {inspection && (
                  <p
                    id={`${panelId}-install-scope`}
                    className="plugin-settings-detail-note plugin-settings-install-scope"
                  >
                    添加到所有工作区
                  </p>
                )}
                {inspection ? (
                  <Button
                    type="button"
                    disabled={!!pending}
                    aria-describedby={`${panelId}-install-scope`}
                    onClick={() => void submit('install')}
                  >
                    添加插件
                  </Button>
                ) : (
                  <Button type="submit" disabled={!repository.trim() || !!pending}>
                    {pending === 'inspect' ? '检查中…' : '检查仓库'}
                  </Button>
                )}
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
            <div className="plugin-settings-form">
              {repositoryUrl && (
                <a
                  className="plugin-settings-repository"
                  href={repositoryUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`在浏览器打开 ${repositoryUrl.slice(8)}`}
                >
                  {repositoryUrl.slice(8)} <span aria-hidden="true">↗</span>
                </a>
              )}
              {error && (
                <p className="provider-notice" role="alert">
                  {error}
                </p>
              )}
              {notice && (
                <p className="plugin-settings-detail-note" role="status">
                  {notice}
                </p>
              )}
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
                  <p>新版会应用到所有工作区。</p>
                  {inspection.mcp.some(({ available }) => available) && (
                    <p>新版 MCP 需要重新确认来源。</p>
                  )}
                  <PluginDescription facts={inspection} preview updatePreview />
                  <div className="plugin-settings-actions">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!!pending}
                      onClick={retirePreview}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      disabled={!!pending}
                      onClick={() => void submit('update')}
                    >
                      {pending === 'update' ? '更新中…' : '确认更新'}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <PluginDescription facts={detail} />
                  <NativePluginMcpSettings
                    key={`${detail.pluginId}:${detail.revision}`}
                    bridge={bridge}
                    session={marketSession}
                    plugin={detail}
                    onReturnToSession={onReturnToSession}
                  />
                  {confirmRemoval ? (
                    <>
                      <p>移除后，所有工作区都不再使用这个插件的 MCP 和技能。</p>
                      <div className="plugin-settings-actions">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={!!pending}
                          onClick={() => setConfirmRemoval(false)}
                        >
                          取消
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          disabled={!!pending}
                          onClick={() => void submit('remove')}
                        >
                          {pending === 'remove' ? '移除中…' : '确认移除'}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <div className="plugin-settings-actions">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!!pending}
                        onClick={() => void submit('checkUpdate')}
                      >
                        {pending === 'checkUpdate' ? '检查中…' : '检查更新'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!!pending}
                        onClick={() => setConfirmRemoval(true)}
                      >
                        移除插件
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </NativeSettingsDetail>,
          panelHost,
        )}
    </>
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
  const hasContents = facts.skills.length > 0 || services.length > 0;
  const skippedContents = facts.diagnostics.some(({ code }) => {
    return code.startsWith('plugin_skill') || code.startsWith('plugin_mcp_configuration');
  });
  return (
    <div className="plugin-settings-facts">
      {preview && (
        <div className="plugin-preview-summary">
          <strong>{facts.manifest.name}</strong>
          <p>{facts.source}</p>
        </div>
      )}
      {preview && !updatePreview && facts.mcp.some(({ available }) => available) && (
        <p>添加后可确认外部服务来源并连接。</p>
      )}
      {unavailable.length > 0 && (
        <p className="plugin-settings-detail-note">{unavailable.length} 个外部服务暂不可用。</p>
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
              <h3>外部服务</h3>
              <ul>
                {services.map((entry) => (
                  <li key={entry.name}>
                    {entry.name}
                    {entry.available ? '' : ' · 暂不支持'}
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
        {facts.manifest.description && <p>{facts.manifest.description}</p>}
        <dl>
          {!preview && !nativeMarketRepositoryUrl(facts.source) && (
            <>
              <dt>来源</dt>
              <dd>{facts.source}</dd>
            </>
          )}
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
