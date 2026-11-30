import type { UserSkillCataloguePage } from '@kite-ai/client';
import { Button, MessageContent, useErrorFeedback } from '@kite-ai/ui/desktop';
import { ApplicationConfirmationDialog } from '@kite-ai/ui/desktop/confirmation';
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  NativeSettingsEditorControl,
  NativeSettingsRequestPort,
  NativeSkillsScope,
} from './native-bridge';
import { nativeMarketSourceLabels } from './native-market-source-labels';
import { NativeSettingsDetail, NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsListRow } from './native-settings-list-row';
import { NativeSkillMarketplace } from './native-skill-marketplace';
import { notifyNativeSkillMutation, watchNativeSkillMutations } from './native-skill-mutations';
import { readNativeSkillCatalogue, readNativeSkillDocument } from './native-skills';
import type { NativeInstalledPlugin } from './plugin-bridge';
import {
  installedSkillIdPrefix,
  isSkillMarketplaceSelection,
  isSkillMarketplaceUninstallSelection,
  type SkillMarketplaceResult,
  type SkillMarketplaceUninstallSelection,
} from './skill-marketplace-contract';
import { isNativeBuiltinSkill } from './skills-bridge';
import './native-skills-settings.css';

const safeError = (cause: unknown) => {
  const code = (cause as { code?: string; message?: string })?.code ?? (cause as Error)?.message;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(code)
    ? code
    : 'skill_catalogue_unavailable';
};
type SkillEntry = UserSkillCataloguePage['entries'][number];
type SkillDetailPanel = { identity: string; kind: 'detail'; id: string };
type MarketSkillPanel = {
  identity: string;
  kind: 'market';
  workspaceId?: string;
  id: string;
};
const marketSkillKey = (plugin: NativeInstalledPlugin, name: string) =>
  JSON.stringify([plugin.pluginId, plugin.revision, name]);
type SkillUninstall = {
  panel: SkillDetailPanel;
  selection: SkillMarketplaceUninstallSelection;
  busy: boolean;
  error?: string;
};

function uninstallError(code: string) {
  switch (code) {
    case 'invalid_native_request':
      return '当前客户端尚未加载 Skills 卸载。请完全退出并重新启动客户端。';
    case 'skill_marketplace_version_changed':
      return '此 Skill 的文件已变化，请刷新目录后重新确认卸载。';
    case 'skill_marketplace_unsafe_directory':
      return '无法安全访问此 Skill 的目录，请检查用户 Skills 目录。';
    case 'skill_marketplace_install_busy':
    case 'skill_marketplace_mutation_busy':
      return '另一个 Skills 操作正在进行，请稍后重试。';
    default:
      return '暂时无法将此 Skill 移到系统废纸篓，请重试。';
  }
}

function SkillStatus({ entry }: { entry: SkillEntry }) {
  const label =
    entry.state === 'disabled'
      ? '已禁用'
      : entry.state === 'unavailable' && entry.reason !== 'skill_capability_missing'
        ? '需处理'
        : undefined;
  return label ? (
    <span className="provider-badge">
      <span className="provider-status-dot" />
      {label}
    </span>
  ) : null;
}
const sourceLabel = (entry: SkillEntry) =>
  isNativeBuiltinSkill(entry)
    ? '内置技能'
    : entry.source === undefined
      ? '未记录'
      : entry.source === null
        ? '未提供来源信息'
        : `个人 · ${entry.source.origin === 'profile' ? 'Profile Skills' : entry.source.origin === 'configured' ? '自定义位置' : entry.source.origin}`;
const descriptionLabel = (entry: SkillEntry) => entry.description?.trim() || '无描述';
const reasonLabel: Record<
  Exclude<NonNullable<SkillEntry['reason']>, 'skill_capability_missing'>,
  string
> = {
  invalid_skill_configuration: '技能配置无效。',
  skill_path_denied: '无法访问技能所在位置。',
  unsupported_skill_options: '不支持此技能的配置项。',
  skill_unavailable: '暂时无法读取此技能。',
  skill_version_changed: '技能内容已更新，请刷新目录。',
  duplicate_skill_location: '多个配置指向同一技能。',
  skill_metadata_limit: '技能摘要超出大小限制。',
  skill_text_limit: '技能正文超出大小限制。',
  skill_text_invalid: '技能正文格式无效。',
  skill_path_changed: '技能所在位置已变化，请刷新目录。',
};
const documentError = (code?: string) =>
  code === 'capability_unavailable'
    ? '当前服务暂不支持查看技能正文。'
    : code === 'skill_text_limit'
      ? '技能正文较大，暂时无法在此预览。'
      : code === 'skill_unavailable'
        ? '此技能的正文当前不可读取。'
        : code === 'skill_catalogue_changed' || code === 'skill_version_changed'
          ? '技能内容已更新，请刷新目录后重新查看。'
          : '暂时无法读取技能正文，请刷新目录后重试。';
const markdownBody = (body: string) =>
  body.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');

export function NativeSkillsSettings({
  bridge,
  generation,
  storeId,
  canRead: available = true,
  panelHost,
  editorControl,
  onError: errorHandler,
  embedded,
  grouped,
  onOpenEditor,
  addFrom,
  workspaceId,
  marketplaces,
  marketplaceSelection,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  canRead?: boolean;
  panelHost: HTMLElement | null;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  onError?: (message: string) => void;
  embedded?: boolean;
  grouped?: boolean;
  onOpenEditor?: (open: () => void) => void;
  addFrom?: { readonly trigger: HTMLElement };
  workspaceId?: string;
  marketplaces?: readonly NativeInstalledPlugin[];
  marketplaceSelection?: Pick<SkillMarketplaceResult, 'source' | 'skillId' | 'name'>;
}) {
  const onError = useErrorFeedback(errorHandler);
  const panelId = useId();
  const reportError = useRef(onError);
  reportError.current = onError;
  const scope: NativeSkillsScope | undefined = useMemo(
    () => (storeId ? { generation, storeId } : undefined),
    [generation, storeId],
  );
  const identity = scope ? `${scope.generation}/${scope.storeId}` : '';
  const [refresh, setRefresh] = useState(0),
    [view, setView] = useState<{
      identity: string;
      facts?: UserSkillCataloguePage;
      error?: string;
      busy: boolean;
    }>({ identity, busy: false });
  const [panel, setPanel] = useState<
    | SkillDetailPanel
    | MarketSkillPanel
    | {
        identity: string;
        kind: 'search';
        selection?: Pick<SkillMarketplaceResult, 'source' | 'skillId' | 'name'>;
      }
  >();
  const [uninstall, setUninstall] = useState<SkillUninstall>();
  const [uninstalled, setUninstalled] = useState<{ identity: string; slug: string }>();
  const pendingUninstall = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const origin = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const uninstallButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const readIdentity = `${identity}/${refresh}`,
    current = useRef(readIdentity);
  current.current = readIdentity;
  const facts = view.identity === identity ? view.facts : undefined;
  const error = view.identity === identity ? view.error : undefined;
  const busy = view.identity === identity && view.busy;
  const factsSnapshot = useRef(facts);
  factsSnapshot.current = facts;
  const canRead = !!scope && available;
  const retiredMarketplaceSelection =
    panel?.kind === 'search' &&
    !!panel.selection &&
    (!marketplaceSelection ||
      panel.selection.source !== marketplaceSelection.source ||
      panel.selection.skillId !== marketplaceSelection.skillId);
  const selectedPanel =
    canRead && panel?.identity === identity && !retiredMarketplaceSelection ? panel : undefined;
  const detail = selectedPanel?.kind === 'detail' ? selectedPanel : undefined;
  const detailId = detail?.id;
  const searchOpen = selectedPanel?.kind === 'search';
  const userEntries = available && facts?.availability === 'available' ? facts.entries : undefined;
  const marketSources = nativeMarketSourceLabels(marketplaces);
  const marketEntries =
    marketplaces?.flatMap((plugin) =>
      plugin.skills.map((item) => ({ id: marketSkillKey(plugin, item.name), item, plugin })),
    ) ?? [];
  const marketEntry =
    scope &&
    panel?.kind === 'market' &&
    panel.identity === identity &&
    panel.workspaceId === workspaceId
      ? marketEntries.find(({ id }) => id === panel.id)
      : undefined;
  const marketDetailId = marketEntry?.id;
  const entryCount = (userEntries?.length ?? 0) + marketEntries.length;
  const showEmpty = !!userEntries && entryCount === 0 && (!embedded || marketplaces !== undefined);
  const active = useRef({ bridge, scope: canRead ? scope : undefined, panel: selectedPanel });
  active.current = { bridge, scope: canRead ? scope : undefined, panel: selectedPanel };
  const registration = useRef<typeof addFrom>(undefined);
  const registering = useRef(false);
  const currentWorkspace = useRef(workspaceId);
  currentWorkspace.current = workspaceId;
  useEffect(() => {
    if (!scope || !canRead || !addFrom?.trigger.isConnected || registration.current === addFrom)
      return;
    registration.current = addFrom;
    if (registering.current) return;
    registering.current = true;
    void bridge
      .request({
        method: 'settings.plugins.skill.register',
        generation,
        expectedStoreId: scope.storeId,
        ...(workspaceId ? { workspaceId } : {}),
      })
      .then((result) => {
        if (
          !mounted.current ||
          active.current.scope !== scope ||
          active.current.bridge !== bridge ||
          currentWorkspace.current !== workspaceId
        )
          return;
        if (!result || !('kind' in result) || result.kind !== 'settings.plugins.skill.registered')
          throw Error('skill_registration_unavailable');
        if ('name' in result && result.name) notifyNativeSkillMutation(bridge, scope);
      })
      .catch(() => {
        if (
          mounted.current &&
          active.current.scope === scope &&
          active.current.bridge === bridge &&
          currentWorkspace.current === workspaceId
        )
          reportError.current?.('无法添加此技能。请选择包含 SKILL.md 的技能目录。');
      })
      .finally(() => {
        registering.current = false;
        if (
          mounted.current &&
          currentWorkspace.current === workspaceId &&
          addFrom.trigger.isConnected
        )
          addFrom.trigger.focus();
      });
  }, [addFrom, bridge, canRead, generation, scope, workspaceId]);
  useEffect(() => {
    if (!canRead || !scope) return;
    return watchNativeSkillMutations(bridge, scope, () => {
      if (active.current.scope === scope) setRefresh((value) => value + 1);
    });
  }, [bridge, scope, canRead]);
  const entry =
    facts?.availability === 'available'
      ? facts.entries.find((value) => value.id === detailId)
      : undefined;
  const candidate = { skillId: entry?.id, skillVersion: entry?.version };
  const uninstallSelection =
    entry?.source?.scope === 'user' &&
    entry.source.origin === '.kite-code' &&
    isSkillMarketplaceUninstallSelection(candidate)
      ? candidate
      : undefined;
  const detailUninstall =
    uninstall &&
    uninstall.panel === detail &&
    uninstall.selection.skillVersion === uninstallSelection?.skillVersion
      ? uninstall
      : undefined;
  const confirmation =
    detailUninstall && !detailUninstall.busy && !detailUninstall.error
      ? detailUninstall
      : undefined;
  const skillId = entry?.id,
    skillVersion = entry?.enabled ? entry.version : undefined,
    revision = facts?.revision;
  const documentIdentity = useMemo(
    () =>
      scope && skillId && skillVersion && revision
        ? {
            ...scope,
            skillId,
            skillVersion,
            revision,
          }
        : undefined,
    [scope, skillId, skillVersion, revision],
  );
  const documentKey = documentIdentity ? JSON.stringify(documentIdentity) : '';
  const [document, setDocument] = useState<{
    key: string;
    body?: string;
    error?: string;
    busy: boolean;
  }>();
  const currentDocument = document?.key === documentKey ? document : undefined;
  const documentSnapshot = useRef(document);
  documentSnapshot.current = document;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit refresh retries a failed read even when its versioned identity has not changed.
  useEffect(() => {
    if (!documentIdentity || !scope) {
      setDocument(undefined);
      return;
    }
    if (
      documentSnapshot.current?.key === documentKey &&
      documentSnapshot.current.body !== undefined
    )
      return;
    const abort = new AbortController();
    const report = reportError.current;
    setDocument({ key: documentKey, busy: true });
    void readNativeSkillDocument({
      bridge,
      scope,
      identity: {
        storeId: documentIdentity.storeId,
        skillId: documentIdentity.skillId,
        skillVersion: documentIdentity.skillVersion,
        revision: documentIdentity.revision,
      },
      signal: abort.signal,
    })
      .then((value) => {
        if (!abort.signal.aborted) setDocument({ key: documentKey, body: value.body, busy: false });
      })
      .catch((cause) => {
        if (!abort.signal.aborted && active.current.scope === scope) {
          const message = documentError(safeError(cause));
          setDocument({ key: documentKey, error: message, busy: false });
          report?.(message);
        }
      });
    return () => abort.abort();
  }, [bridge, documentIdentity, documentKey, scope, refresh]);

  useEffect(() => {
    if (!canRead || !scope) {
      setView({ identity, busy: false });
      return;
    }
    const abort = new AbortController();
    const report = reportError.current;
    setView((old) => ({
      identity,
      facts: old.identity === identity ? old.facts : undefined,
      busy: true,
    }));
    void readNativeSkillCatalogue({
      bridge,
      scope,
      signal: abort.signal,
      isCurrent: () => current.current === readIdentity,
    })
      .then((value) => {
        if (!abort.signal.aborted && current.current === readIdentity) {
          if (value.availability === 'unavailable')
            report?.('暂时无法读取 Skills 目录，请检查技能配置后刷新。');
          setView((old) =>
            value.availability === 'unavailable' &&
            old.identity === identity &&
            old.facts?.availability === 'available'
              ? {
                  identity,
                  facts: old.facts,
                  error: value.reason ?? 'skill_catalogue_unavailable',
                  busy: false,
                }
              : { identity, facts: value, busy: false },
          );
        }
      })
      .catch((cause) => {
        if (!abort.signal.aborted && current.current === readIdentity) {
          report?.(
            factsSnapshot.current
              ? 'Skills 目录读取失败。已保留上次完整目录，请刷新后重试。'
              : 'Skills 目录读取失败，尚未取得完整目录。请刷新后重试。',
          );
          setView((old) => ({
            identity,
            facts: old.identity === identity ? old.facts : undefined,
            busy: false,
            error: safeError(cause),
          }));
        }
      });
    return () => abort.abort();
  }, [bridge, identity, readIdentity, canRead, scope]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: A new read scope discards the old panel even when skill IDs match.
  useEffect(() => {
    setPanel(undefined);
    setUninstall(undefined);
    origin.current = null;
    restoreFocus.current = false;
  }, [identity, canRead]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Market details belong to the previous Workspace, but personal details do not.
  useEffect(() => {
    setPanel((old) => (old?.kind === 'market' ? undefined : old));
  }, [workspaceId]);

  function close() {
    restoreFocus.current = true;
    setPanel(undefined);
  }

  async function uninstallSkill() {
    if (!scope || !confirmation || pendingUninstall.current || busy || error) return;
    const report = reportError.current;
    const submitted: SkillUninstall = { ...confirmation, busy: true, error: undefined };
    const opener = origin.current;
    pendingUninstall.current = true;
    setUninstall(submitted);
    try {
      const reply = await bridge.request({
        method: 'settings.skills.uninstall',
        generation: scope.generation,
        selection: submitted.selection,
      });
      if (
        !reply ||
        !('kind' in reply) ||
        reply.kind !== 'settings.skills.uninstall' ||
        !('result' in reply) ||
        reply.result?.skillId !== submitted.selection.skillId ||
        (reply.result.status !== 'uninstalled' && reply.result.status !== 'already-uninstalled')
      )
        throw Error('skill_marketplace_uninstall_failed');
      notifyNativeSkillMutation(bridge, scope);
      if (!mounted.current || active.current.scope !== scope || active.current.bridge !== bridge)
        return;
      setUninstall((old) => (old === submitted ? undefined : old));
      setUninstalled({
        identity,
        slug: submitted.selection.skillId.slice(installedSkillIdPrefix.length),
      });
      if (active.current.panel === submitted.panel) {
        origin.current = searchButton.current;
        close();
      } else if (!active.current.panel && opener?.ownerDocument.activeElement === opener) {
        searchButton.current?.focus();
      }
    } catch (cause) {
      if (!mounted.current || active.current.scope !== scope || active.current.bridge !== bridge)
        return;
      // Closing or replacing the detail retires its feedback, not the Main mutation.
      if (active.current.panel === submitted.panel) report?.(uninstallError(safeError(cause)));
      setUninstall((old) =>
        old === submitted ? { ...submitted, busy: false, error: safeError(cause) } : old,
      );
    } finally {
      pendingUninstall.current = false;
    }
  }
  const closeCurrent = useRef(close);
  closeCurrent.current = close;
  useEffect(() => {
    if (editorControl)
      editorControl.current =
        (detailId || marketDetailId || searchOpen) && panelHost
          ? { close: () => closeCurrent.current() }
          : null;
    if ((detailId || marketDetailId) && panelHost) detailHeading.current?.focus();
    if (!detailId && !marketDetailId && !searchOpen && restoreFocus.current) {
      restoreFocus.current = false;
      (origin.current?.isConnected ? origin.current : refreshButton.current)?.focus();
    }
    return () => {
      if (editorControl) editorControl.current = null;
    };
  }, [detailId, marketDetailId, searchOpen, panelHost, editorControl]);

  const marketplaceRequest = useRef<{ key: string; identity: string; opened: boolean }>(undefined);
  useEffect(() => {
    if (!marketplaceSelection) {
      marketplaceRequest.current = undefined;
      if (retiredMarketplaceSelection) setPanel(undefined);
      return;
    }
    const { source, skillId, name } = marketplaceSelection;
    if (!isSkillMarketplaceSelection({ source, skillId }) || !name.trim()) return;
    const key = JSON.stringify([source, skillId]);
    if (marketplaceRequest.current?.key !== key)
      marketplaceRequest.current = { key, identity, opened: false };
    const request = marketplaceRequest.current;
    if (
      request.opened ||
      request.identity !== identity ||
      !canRead ||
      busy ||
      !panelHost ||
      facts?.availability !== 'available' ||
      selectedPanel
    )
      return;
    request.opened = true;
    origin.current = searchButton.current;
    setPanel({ identity, kind: 'search', selection: { source, skillId, name } });
  }, [
    marketplaceSelection,
    identity,
    canRead,
    busy,
    panelHost,
    facts,
    selectedPanel,
    retiredMarketplaceSelection,
  ]);

  function openSearch(trigger: HTMLButtonElement) {
    const open = () => {
      origin.current = trigger;
      setPanel({ identity, kind: 'search' });
    };
    if (onOpenEditor) onOpenEditor(open);
    else open();
  }

  return (
    <section
      className="catalogue-settings skills-settings"
      aria-label="Skills 目录"
      aria-busy={busy || undefined}
    >
      {grouped && (
        <div className="kite-plugin-managed-heading">
          <h3 className="kite-plugin-managed-label">技能</h3>
          <Button
            ref={searchButton}
            variant="ghost"
            type="button"
            disabled={!canRead || !panelHost}
            aria-expanded={searchOpen}
            aria-controls={searchOpen ? panelId : undefined}
            onClick={(event) => openSearch(event.currentTarget)}
          >
            搜索技能
          </Button>
        </div>
      )}
      {!grouped && (
        <NativeSettingsHeading
          title={embedded ? '技能' : 'Skills'}
          description={embedded ? undefined : '查看内置和个人 Skills，或搜索并安装更多 Skills。'}
          actions={
            <div className="provider-page-actions">
              <Button
                ref={refreshButton}
                className="provider-button provider-refresh"
                type="button"
                disabled={!canRead || busy}
                onClick={() => setRefresh((value) => value + 1)}
              >
                刷新 Skills 目录
              </Button>
              <Button
                ref={searchButton}
                className="provider-button provider-save"
                type="button"
                disabled={!canRead || !panelHost}
                aria-expanded={searchOpen}
                aria-controls={searchOpen ? panelId : undefined}
                onClick={(event) => openSearch(event.currentTarget)}
              >
                搜索 Skills
              </Button>
            </div>
          }
        />
      )}
      {!available ? (
        <p className="provider-notice" role="status">
          当前服务未提供 Skills 目录。
        </p>
      ) : (
        <>
          {error && !onError && (
            <p className="provider-notice provider-notice-error" role="alert">
              Skills 目录读取失败：{error}。
              {facts ? '保留上次完整目录，尚未确认最新状态。' : '尚未取得完整目录。'}
            </p>
          )}
          {facts?.availability === 'unavailable' && !onError && (
            <p className="provider-notice" role="status">
              Skills 目录当前不可用：{facts.reason}。
            </p>
          )}
        </>
      )}
      {(entryCount > 0 || showEmpty) && (
        <div className="provider-workspace">
          <div className="provider-directory">
            {!grouped && embedded && (
              <div className="provider-directory-heading">
                <span>技能列表</span>
                <span>{entryCount}</span>
              </div>
            )}
            <ul className="provider-instance-list" aria-label="Skills 条目">
              {userEntries?.map((item) => (
                <NativeSettingsListRow
                  key={item.id}
                  label={`查看 ${item.name || item.id} 详情`}
                  title={item.name || item.id}
                  description={descriptionLabel(item)}
                  metadata={`来源：${sourceLabel(item)}`}
                  selected={detailId === item.id}
                  controls={detailId === item.id ? panelId : undefined}
                  disabled={!panelHost}
                  onOpen={(event) => {
                    const trigger = event.currentTarget;
                    const open = () => {
                      origin.current = trigger;
                      setPanel({ identity, kind: 'detail', id: item.id });
                    };
                    if (onOpenEditor) onOpenEditor(open);
                    else open();
                  }}
                  status={<SkillStatus entry={item} />}
                />
              ))}
              {marketEntries.map(({ id, item, plugin }) => (
                <NativeSettingsListRow
                  key={id}
                  label={`查看 ${item.name} 详情，来源：${marketSources.label(plugin)}`}
                  title={item.name}
                  status={undefined}
                  metadata={`来源：${marketSources.label(plugin)}`}
                  selected={marketDetailId === id}
                  controls={marketDetailId === id ? panelId : undefined}
                  disabled={!scope || !panelHost}
                  onOpen={(event) => {
                    const trigger = event.currentTarget;
                    const open = () => {
                      origin.current = trigger;
                      setPanel({ identity, kind: 'market', workspaceId, id });
                    };
                    if (onOpenEditor) onOpenEditor(open);
                    else open();
                  }}
                />
              ))}
            </ul>
            {showEmpty && (
              <div className="provider-empty">
                <h3>{embedded ? '暂无技能' : '暂无 Skills'}</h3>
                <p>{embedded ? '添加技能或注册插件市场。' : '尚未配置用户 Skill。'}</p>
              </div>
            )}
          </div>
        </div>
      )}
      {marketEntry &&
        panelHost &&
        createPortal(
          <NativeSettingsDetail
            id={panelId}
            label={`${marketEntry.item.name} 详情${
              marketSources.repository(marketEntry.plugin)
                ? `，来源：${marketSources.label(marketEntry.plugin)}`
                : ''
            }`}
            title={marketEntry.item.name}
            detailFocus={detailHeading}
            onClose={close}
          >
            <div className="catalogue-settings skills-settings provider-panel-content">
              <div className="provider-editor right-sidebar-editor">
                <div className="provider-editor-body right-sidebar-editor-body skill-detail-content">
                  {marketEntry.item.description.trim() && (
                    <p className="skill-detail-description">{marketEntry.item.description}</p>
                  )}
                  <p className="skill-detail-source">
                    来源：{marketSources.label(marketEntry.plugin)}
                  </p>
                </div>
              </div>
            </div>
          </NativeSettingsDetail>,
          panelHost,
        )}
      {canRead && (
        <NativeSkillMarketplace
          key={identity}
          bridge={bridge}
          generation={generation}
          panelId={panelId}
          panelHost={searchOpen ? panelHost : null}
          marketplaceSelection={searchOpen ? selectedPanel.selection : undefined}
          uninstalled={uninstalled?.identity === identity ? uninstalled : undefined}
          uninstalling={uninstall?.busy}
          onClose={close}
          onError={onError}
          onInstalled={() => notifyNativeSkillMutation(bridge, scope)}
        />
      )}
      {detailId &&
        panelHost &&
        createPortal(
          <NativeSettingsDetail
            id={panelId}
            label={`${entry?.name || entry?.id || 'Skill'} 详情`}
            title="Skill 详情"
            description={entry?.name || entry?.id || 'Skill 详情'}
            detailFocus={detailHeading}
            extra={entry && <SkillStatus entry={entry} />}
            onClose={close}
          >
            <div
              className="catalogue-settings skills-settings provider-panel-content"
              aria-busy={busy || undefined}
            >
              <div className="provider-editor right-sidebar-editor">
                <div className="provider-editor-body right-sidebar-editor-body">
                  {error && !onError && (
                    <p className="provider-notice provider-notice-error" role="alert">
                      详情尚未确认最新状态：{error}。保留上次完整目录。
                    </p>
                  )}
                  {entry ? (
                    <div className="skill-detail-content">
                      <section>
                        <p className="skill-detail-description">{descriptionLabel(entry)}</p>
                      </section>
                      <section
                        key={`${identity}/${entry.id}/${entry.version}`}
                        className="skill-document"
                        aria-label="技能正文"
                        aria-busy={currentDocument?.busy || undefined}
                        // biome-ignore lint/a11y/noNoninteractiveTabindex: The bounded document viewport needs keyboard scrolling without invoking any action.
                        tabIndex={0}
                      >
                        {currentDocument?.body !== undefined ? (
                          <MessageContent text={markdownBody(currentDocument.body)} />
                        ) : currentDocument?.error ? (
                          onError ? null : (
                            <p role="status">{currentDocument.error}</p>
                          )
                        ) : !currentDocument?.busy ? (
                          <p>此技能的正文当前不可读取。</p>
                        ) : null}
                      </section>
                      <section className="skill-detail-metadata">
                        <p className="skill-detail-source">来源：{sourceLabel(entry)}</p>
                        {entry.reason && entry.reason !== 'skill_capability_missing' && (
                          <p className="skill-detail-notice">{reasonLabel[entry.reason]}</p>
                        )}
                      </section>
                    </div>
                  ) : (
                    <p className="provider-notice" role="status">
                      {facts?.availability === 'unavailable'
                        ? `Skills 目录当前不可用：${facts.reason}。`
                        : '此 Skill 已不在最新目录中，请关闭详情后重新选择。'}
                    </p>
                  )}
                </div>
                <footer className="provider-editor-footer right-sidebar-editor-footer">
                  {detailUninstall?.error && !onError && (
                    <p
                      className="provider-notice provider-notice-error skill-uninstall-error"
                      role="alert"
                    >
                      {uninstallError(detailUninstall.error)}
                    </p>
                  )}
                  {detailUninstall?.error === 'skill_marketplace_version_changed' ? (
                    <Button
                      className="provider-button"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setUninstall(undefined);
                        setRefresh((value) => value + 1);
                        detailHeading.current?.focus();
                      }}
                    >
                      刷新目录
                    </Button>
                  ) : (
                    detail &&
                    uninstallSelection && (
                      <Button
                        ref={uninstallButton}
                        className="provider-button provider-delete-link"
                        type="button"
                        disabled={busy || !!error || uninstall?.busy}
                        aria-busy={detailUninstall?.busy || undefined}
                        onClick={() =>
                          setUninstall({
                            panel: detail,
                            selection: uninstallSelection,
                            busy: false,
                          })
                        }
                      >
                        卸载
                      </Button>
                    )
                  )}
                  <Button className="provider-button" type="button" onClick={close}>
                    关闭
                  </Button>
                </footer>
                <ApplicationConfirmationDialog
                  kind="skill-uninstall"
                  label={entry?.name || detailId}
                  open={!!confirmation}
                  confirmDisabled={busy || !!error || uninstall?.busy}
                  onConfirm={() => void uninstallSkill()}
                  onOpenChange={(open) => {
                    if (!open) setUninstall((old) => (old === confirmation ? undefined : old));
                  }}
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    if (active.current.panel !== detail) return;
                    const trigger = uninstallButton.current;
                    (trigger?.disabled ? detailHeading.current : trigger)?.focus();
                  }}
                />
              </div>
            </div>
          </NativeSettingsDetail>,
          panelHost,
        )}
    </section>
  );
}
