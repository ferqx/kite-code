import type { UserSkillCataloguePage } from '@kite-ai/client';
import { Button, MessageContent, Switch, useErrorFeedback } from '@kite-ai/ui/desktop';
import { ApplicationConfirmationDialog } from '@kite-ai/ui/desktop/confirmation';
import {
  Fragment,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  NativeSettingsEditorControl,
  NativeSettingsRequestPort,
  NativeSkillsScope,
} from './native-bridge';
import { nativeMarketSourceLabels } from './native-market-source-labels';
import { useRefreshAfterSettings } from './native-plugin-catalogue';
import { PluginSkillBody } from './native-plugin-reading';
import { CatalogueCard, CatalogueDetail, StoreIcon } from './native-plugin-storefront';
import { NativeSettingsListRow } from './native-settings-list-row';
import { SkillMenu, TrySkill } from './native-skill-actions';
import { notifyNativeSkillMutation, watchNativeSkillMutations } from './native-skill-mutations';
import { readNativeSkillCatalogue, readNativeSkillDocument } from './native-skills';
import type { NativeInstalledPlugin, NativePluginComponentToggle } from './plugin-bridge';
import {
  isSkillMarketplaceUninstallSelection,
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
export type NativeSkillsListSnapshot = {
  bridge: NativeSettingsRequestPort;
  identity: string;
  facts?: UserSkillCataloguePage;
  marketplaces?: readonly NativeInstalledPlugin[];
};

type SkillDetailPanel = { identity: string; kind: 'detail'; id: string };
type ProjectPanel = { identity: string; kind: 'project'; workspaceId: string; id: string };
type MarketSkillPanel = {
  identity: string;
  kind: 'market';
  workspaceId?: string;
  id: string;
};
export const marketSkillKey = (plugin: NativeInstalledPlugin, name: string) =>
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
      return '当前客户端尚未加载技能删除功能。请完全退出并重新启动客户端。';
    case 'skill_marketplace_version_changed':
      return '技能文件已变化，请刷新目录后重新确认删除。';
    case 'skill_marketplace_unsafe_directory':
      return '无法安全访问此 Skill 的目录，请检查用户 Skills 目录。';
    case 'skill_marketplace_install_busy':
    case 'skill_marketplace_mutation_busy':
      return '另一个 Skills 操作正在进行，请稍后重试。';
    default:
      return '暂时无法将此 Skill 移到系统废纸篓，请重试。';
  }
}

function skillStatusLabel(entry: SkillEntry) {
  if (entry.state === 'disabled') return '已禁用';
  if (entry.state === 'unavailable' && entry.reason !== 'skill_capability_missing') return '需处理';
  return undefined;
}

function SkillStatus({ entry }: { entry: SkillEntry }) {
  const label = skillStatusLabel(entry);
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

async function readProjects({
  bridge,
  generation,
  storeId,
}: NativeSkillsScope & { bridge: NativeSettingsRequestPort }) {
  const result = await bridge.request({
    method: 'settings.skills.projects',
    generation,
    expectedStoreId: storeId,
  });
  if (
    !result ||
    !('kind' in result) ||
    result.kind !== 'settings.skills.projects' ||
    !('projects' in result)
  )
    throw Error('skill_catalogue_changed');
  return result.projects;
}

export function NativeSkillsSettings({
  bridge,
  generation,
  storeId,
  canRead: available = true,
  panelHost,
  editorControl,
  onError: errorHandler,
  settingsOpen = false,
  addFrom,
  workspaceId,
  marketplaces,
  marketplaceUnavailable = false,
  rememberedList,
  onComponentChange,
  componentPending,
  query = '',
  listFocus,
  surface,
  onTry,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  canRead?: boolean;
  panelHost: HTMLElement | null;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  onError?: (message: string) => void;
  settingsOpen?: boolean;
  addFrom?: { readonly trigger: HTMLElement };
  workspaceId?: string;
  marketplaces?: readonly NativeInstalledPlugin[];
  marketplaceUnavailable?: boolean;
  rememberedList?: RefObject<NativeSkillsListSnapshot | undefined>;
  onComponentChange?(selection: NativePluginComponentToggle): void;
  componentPending?: boolean;
  query?: string;
  listFocus?: RefObject<HTMLElement | null>;
  onTry?(draft: string): void;
  surface: 'catalogue' | 'switches';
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
  const owner = useMemo(() => ({ bridge, identity }), [bridge, identity]);
  const canRead = !!scope && available;
  const priorList = rememberedList?.current;
  const retained =
    canRead && priorList?.bridge === bridge && priorList.identity === identity
      ? priorList
      : undefined;
  const [refresh, setRefresh] = useState(0),
    [view, setView] = useState<{
      owner: typeof owner;
      facts?: UserSkillCataloguePage;
      error?: string;
      busy: boolean;
      mutationRead?: true;
      quietRead?: true;
    }>(() => ({ owner, facts: retained?.facts, busy: canRead }));
  const [panel, setPanel] = useState<SkillDetailPanel | MarketSkillPanel | ProjectPanel>();
  const [uninstall, setUninstall] = useState<SkillUninstall>();
  const pendingUninstall = useRef(false);
  const enablementFlight = useRef(false);
  const [changingSkill, setChangingSkill] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const origin = useRef<HTMLElement | null>(null);
  const skillMark = (
    <span className="kite-skill-icon">
      <StoreIcon name="BookOpen" size={20} />
    </span>
  );
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const skillMenuButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const readIdentity = `${identity}/${refresh}`,
    current = useRef(readIdentity);
  current.current = readIdentity;
  const currentView = view.owner === owner ? view : undefined;
  const facts = canRead ? currentView?.facts : undefined;
  const error = currentView?.error;
  const busy = canRead && (currentView?.busy ?? true);
  const skillSwitchLocked =
    !canRead || !!error || !!currentView?.mutationRead || changingSkill || uninstall?.busy;
  const factsSnapshot = useRef(facts);
  factsSnapshot.current = facts;
  const knownMarketplaces = marketplaces ?? retained?.marketplaces;
  const waitingForMarketplaces =
    canRead && knownMarketplaces === undefined && !marketplaceUnavailable;
  const waitingForFirstList = canRead && !facts && !error;
  useLayoutEffect(() => {
    if (!rememberedList) return;
    rememberedList.current = canRead
      ? {
          bridge,
          identity,
          facts: facts?.availability === 'available' ? facts : undefined,
          marketplaces: knownMarketplaces,
        }
      : undefined;
  }, [bridge, canRead, facts, identity, knownMarketplaces, rememberedList]);
  const selectedPanel = canRead && panel?.identity === identity ? panel : undefined;
  const detail = selectedPanel?.kind === 'detail' ? selectedPanel : undefined;
  const detailId = detail?.id;
  const userEntries = available && facts?.availability === 'available' ? facts.entries : undefined;
  const marketSources = nativeMarketSourceLabels(knownMarketplaces);
  const marketEntries =
    knownMarketplaces?.flatMap((plugin) =>
      plugin.skills.map((item) => ({ id: marketSkillKey(plugin, item.name), item, plugin })),
    ) ?? [];
  const marketEntry =
    scope &&
    panel?.kind === 'market' &&
    panel.identity === identity &&
    panel.workspaceId === workspaceId
      ? marketEntries.find(({ id }) => id === panel.id)
      : undefined;
  const [marketDocument, setMarketDocument] = useState<{ key: string; body: string }>();
  const marketKey = JSON.stringify([identity, marketEntry?.id, marketEntry?.plugin.revision]);
  const receiveBody = useMemo(
    () => (body: string) => setMarketDocument({ key: marketKey, body }),
    [marketKey],
  );
  const marketEnabled =
    !!marketEntry?.plugin.enabled &&
    !marketEntry.plugin.disabledComponents?.skill?.includes(marketEntry.item.name);
  const marketDetailId = marketEntry?.id;
  const catalogue = surface === 'catalogue';
  const project = useMemo(
    () => (catalogue && canRead && storeId ? { bridge, storeId, generation } : undefined),
    [bridge, catalogue, canRead, storeId, generation],
  );
  const [projectList, setProjectList] = useState<{
    owner: typeof project;
    projects: import('./skills-bridge').ProjectSkills[];
  }>();
  useEffect(() => {
    if (!project) return;
    let live = true;
    void readProjects(project).then(
      (projects) => {
        if (live) setProjectList({ owner: project, projects });
      },
      () => {
        if (live) setProjectList({ owner: project, projects: [] });
      },
    );
    return () => {
      live = false;
    };
  }, [project]);
  const currentProject = projectList?.owner === project ? projectList : undefined;
  const projectPanel = selectedPanel?.kind === 'project' ? selectedPanel : undefined;
  const group = currentProject?.projects.find((item) => item.id === projectPanel?.workspaceId);
  const projectEntry = group?.entries.find((item) => item.id === projectPanel?.id);
  const projectId = projectEntry?.id;
  const [confirmProject, setConfirmProject] = useState<ProjectPanel>();
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectDocument, setProjectDocument] = useState<{
    panel: ProjectPanel;
    revision: string;
    error?: string;
    value?: { body: string; target: string; folderLabel: string };
  }>();
  const loadedProject =
    projectDocument &&
    projectDocument.panel === projectPanel &&
    projectDocument.revision === group?.revision
      ? projectDocument
      : undefined;
  const projectFile = loadedProject?.value;
  const displayedProjectFile =
    projectDocument?.panel === projectPanel ? projectDocument?.value : undefined;
  useEffect(() => {
    if (!projectPanel || !group || !project) return;
    let live = true;
    const { revision } = group;
    void bridge
      .request({
        method: 'settings.skills.project.document',
        generation,
        expectedStoreId: project.storeId,
        workspaceId: group.id,
        skillId: projectPanel.id,
        revision,
      })
      .then((result) => {
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'settings.skills.project.document' ||
          !('folderLabel' in result)
        )
          throw Error();
        if (live) setProjectDocument({ panel: projectPanel, revision, value: result });
      })
      .catch((cause) => {
        if (live) setProjectDocument({ panel: projectPanel, revision, error: safeError(cause) });
      });
    return () => {
      live = false;
    };
  }, [bridge, generation, project, group, projectPanel]);
  const projectFlight = useRef(false);
  async function changeProject(operation: 'enable' | 'disable' | 'remove') {
    if (!project || !group || !projectEntry || !projectPanel || projectFlight.current) return;
    projectFlight.current = true;
    setProjectBusy(true);
    try {
      const result = await bridge.request({
        method: 'settings.skills.project.change',
        generation,
        expectedStoreId: project.storeId,
        workspaceId: group.id,
        skillId: projectEntry.id,
        revision: group.revision,
        operation,
        ...(operation === 'remove' ? { target: projectFile?.target } : {}),
      });
      if (result && 'kind' in result && result.kind === 'settings.skills.project.retained')
        onError?.('已移除项目登记，但技能目录未能移到废纸篓。');
      else if (result !== null) throw Error('network_outcome_unknown');
      const projects = await readProjects(project);
      if (active.current.scope !== scope || active.current.bridge !== bridge) return;
      setProjectList({ owner: project, projects });
      const updated = projects
        .find((g) => g.id === group.id)
        ?.entries.find((i) => i.id === projectEntry.id);
      if (!updated && active.current.panel === projectPanel) close();
      if (operation === 'remove' ? !!updated : updated?.enabled !== (operation === 'enable'))
        throw Error('skill_catalogue_changed');
    } catch (error) {
      if (active.current.scope === scope)
        onError?.(
          safeError(error) === 'skill_marketplace_unsafe_directory'
            ? '无法安全删除共享或受保护的技能目录。'
            : '未能确认项目技能的更改，请重新打开技能页核对。',
        );
    } finally {
      if (operation === 'remove')
        setConfirmProject((current) => (current === projectPanel ? undefined : current));
      projectFlight.current = false;
      setProjectBusy(false);
    }
  }
  const projects = (currentProject?.projects ?? [])
    .map((group) => ({
      ...group,
      entries: group.entries.filter((item) =>
        [group.name, item.name, item.detail, item.id].some((value) =>
          value?.toLowerCase().includes(query),
        ),
      ),
    }))
    .filter((group) => group.entries.length);
  const entryCount = (userEntries?.length ?? 0) + marketEntries.length;
  const matchingSkills = userEntries?.filter((item) =>
    [item.name, item.id, descriptionLabel(item)].some((value) =>
      value?.toLowerCase().includes(query),
    ),
  );
  const matchingProvided = marketEntries.filter(({ item, plugin }) =>
    [item.name, item.description, plugin.manifest.name].some((value) =>
      value?.toLowerCase().includes(query),
    ),
  );
  const hasMatches = projects.length > 0 || !!matchingSkills?.length || matchingProvided.length > 0;
  const showEmpty =
    (!project || !!currentProject) &&
    !!userEntries &&
    !hasMatches &&
    knownMarketplaces !== undefined;
  const active = useRef({ bridge, scope: canRead ? scope : undefined, panel: selectedPanel });
  active.current = { bridge, scope: canRead ? scope : undefined, panel: selectedPanel };
  function openSkill(trigger: HTMLElement, id: string, provided = false) {
    setMarketDocument(undefined);
    origin.current = trigger;
    if (provided) setPanel({ identity, kind: 'market', workspaceId, id });
    else setPanel({ identity, kind: 'detail', id });
  }
  useRefreshAfterSettings(settingsOpen, () => setRefresh((value) => value + 1));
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
    return watchNativeSkillMutations(bridge, scope, (kind) => {
      if (active.current.scope !== scope) return;
      current.current = '';
      setView((old) =>
        old.owner === owner
          ? { ...old, mutationRead: true, quietRead: kind === 'enablement' ? true : undefined }
          : old,
      );
      setRefresh((value) => value + 1);
    });
  }, [bridge, scope, canRead, owner]);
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
  const confirmation = detailUninstall && !detailUninstall.error ? detailUninstall : undefined;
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
  const documentReporter = useRef(errorHandler);
  documentReporter.current = errorHandler;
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
    const report = documentReporter.current;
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
      setView({ owner, busy: false });
      return;
    }
    const abort = new AbortController();
    const report = reportError.current;
    const isCurrent = () =>
      !abort.signal.aborted &&
      current.current === readIdentity &&
      active.current.scope === scope &&
      active.current.bridge === bridge;
    setView((old) =>
      old.owner === owner ? { ...old, busy: !old.quietRead } : { owner, busy: true },
    );
    void readNativeSkillCatalogue({
      bridge,
      scope,
      signal: abort.signal,
      isCurrent,
    })
      .then((value) => {
        if (isCurrent()) {
          if (value.availability === 'unavailable')
            report?.('暂时无法读取 Skills 目录，请检查技能配置后刷新。');
          setView((old) =>
            value.availability === 'unavailable' &&
            old.owner === owner &&
            old.facts?.availability === 'available'
              ? {
                  owner,
                  facts: old.facts,
                  error: value.reason ?? 'skill_catalogue_unavailable',
                  busy: false,
                }
              : { owner, facts: value, busy: false },
          );
        }
      })
      .catch((cause) => {
        if (isCurrent()) {
          report?.(
            factsSnapshot.current
              ? 'Skills 目录读取失败。已保留上次完整目录，请刷新后重试。'
              : 'Skills 目录读取失败，尚未取得完整目录。请刷新后重试。',
          );
          setView((old) => ({
            owner,
            facts: old.owner === owner ? old.facts : undefined,
            busy: false,
            error: safeError(cause),
          }));
        }
      });
    return () => abort.abort();
  }, [bridge, owner, readIdentity, canRead, scope]);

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

  async function changeSkill(entry: SkillEntry, enabled: boolean) {
    if (
      !scope ||
      !revision ||
      skillSwitchLocked ||
      enablementFlight.current ||
      pendingUninstall.current
    )
      return;
    const report = reportError.current;
    enablementFlight.current = true;
    setChangingSkill(true);
    let confirmed = false;
    try {
      const reply = await bridge.request({
        method: 'settings.skills.setEnabled',
        generation: scope.generation,
        expectedStoreId: scope.storeId,
        skillId: entry.id,
        revision,
        enabled,
      });
      if (reply !== null) throw Error('skill_enablement_outcome_unknown');
      confirmed = true;
    } catch (cause) {
      if (mounted.current && active.current.scope === scope && active.current.bridge === bridge) {
        const code = safeError(cause);
        report?.(
          code === 'skill_enablement_overridden'
            ? '此技能的启用状态由配置锁定。'
            : code === 'skill_catalogue_changed' || code === 'configuration_conflict'
              ? '技能配置已变化，请重试。'
              : '暂时无法确认技能的启用状态。',
        );
      }
    } finally {
      notifyNativeSkillMutation(bridge, scope, confirmed ? 'enablement' : undefined);
      enablementFlight.current = false;
      if (mounted.current) setChangingSkill(false);
    }
  }

  async function uninstallSkill() {
    if (
      !scope ||
      !confirmation ||
      pendingUninstall.current ||
      busy ||
      error ||
      enablementFlight.current
    )
      return;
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
      if (active.current.panel === submitted.panel) {
        origin.current = null;
        close();
      } else if (!active.current.panel && opener?.ownerDocument.activeElement === opener) {
        listFocus?.current?.focus();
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
        (detailId || marketDetailId || projectId) && panelHost
          ? { close: () => closeCurrent.current() }
          : null;
    if ((detailId || marketDetailId || projectId) && panelHost)
      detailHeading.current?.focus({ preventScroll: true });
    if (!detailId && !marketDetailId && !projectId && restoreFocus.current) {
      restoreFocus.current = false;
      (origin.current?.isConnected ? origin.current : listFocus?.current)?.focus({
        preventScroll: true,
      });
    }
    return () => {
      if (editorControl) editorControl.current = null;
    };
  }, [detailId, marketDetailId, projectId, panelHost, editorControl, listFocus]);

  const builtins = catalogue ? (matchingSkills?.filter(isNativeBuiltinSkill) ?? []) : [];
  const personal =
    matchingSkills?.filter((item) => !catalogue || !isNativeBuiltinSkill(item)) ?? [];
  const heading = (name: string, note?: React.ReactNode) => (
    <li className="skill-section">
      <h3>{name}</h3>
      {note}
    </li>
  );
  const renderSkills = (items: SkillEntry[]) =>
    items.map((item) => {
      const name = item.name || item.id;
      const open = (element: HTMLElement) => openSkill(element, item.id);
      return surface === 'catalogue' ? (
        <CatalogueCard
          key={item.id}
          id={item.id}
          skill
          name={name}
          description={descriptionLabel(item)}
          meta={[isNativeBuiltinSkill(item) ? '内置技能' : '个人技能', skillStatusLabel(item)]
            .filter(Boolean)
            .join(' · ')}
          open={open}
          disabled={!panelHost}
        />
      ) : (
        <NativeSettingsListRow
          key={item.id}
          label={`查看 ${name} 详情`}
          title={name}
          description={descriptionLabel(item)}
          metadata={isNativeBuiltinSkill(item) ? '内置技能' : '个人技能'}
          mark={skillMark}
          selected={false}
          status={<SkillStatus entry={item} />}
          actions={
            <Switch
              aria-label={`启用 ${name}`}
              checked={item.enabled}
              disabled={skillSwitchLocked}
              onCheckedChange={(enabled) => void changeSkill(item, enabled)}
            />
          }
        />
      );
    });
  return (
    <section
      className="catalogue-settings skills-settings"
      aria-label="Skills 目录"
      aria-busy={busy || waitingForMarketplaces || undefined}
    >
      {(error || facts?.availability === 'unavailable') && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!canRead || busy}
          onClick={() => setRefresh((value) => value + 1)}
        >
          重试读取技能
        </Button>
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
      {!waitingForFirstList &&
        !waitingForMarketplaces &&
        (catalogue || entryCount > 0 || showEmpty) && (
          <div className="provider-workspace">
            <div className="provider-directory">
              <ul
                className={
                  surface === 'catalogue' ? 'kite-marketplace-grid' : 'provider-instance-list'
                }
                aria-label="Skills 条目"
              >
                {projects.map((group) => (
                  <Fragment key={group.id}>
                    {heading(`${group.name} 项目`)}
                    {group.entries.map((item) => (
                      <CatalogueCard
                        key={item.id}
                        id={JSON.stringify([group.id, item.id])}
                        name={item.name}
                        skill
                        label={`查看 ${item.name} 详情，来源：${group.name} 项目`}
                        description={item.detail || '无描述'}
                        meta={item.enabled ? '项目技能' : '项目技能 · 已禁用'}
                        disabled={!panelHost}
                        open={(trigger) => {
                          origin.current = trigger;
                          setPanel({
                            kind: 'project',
                            identity,
                            workspaceId: group.id,
                            id: item.id,
                          });
                        }}
                      />
                    ))}
                  </Fragment>
                ))}
                {catalogue &&
                  (!query || builtins.length > 0) &&
                  heading('内置', !builtins.length && userEntries ? '暂无内置技能' : null)}
                {renderSkills(builtins)}
                {catalogue &&
                  (!query || personal.length + matchingProvided.length > 0) &&
                  heading(
                    '个人',
                    !personal.length && !matchingProvided.length && userEntries
                      ? '暂无个人技能'
                      : null,
                  )}
                {renderSkills(personal)}
                {matchingProvided.map(({ id, item, plugin }) => {
                  const source = marketSources.label(plugin);
                  const enabled =
                    plugin.enabled && !plugin.disabledComponents?.skill?.includes(item.name);
                  const label = `查看 ${item.name} 详情，来源：${source}`;
                  const open = (element: HTMLElement) => openSkill(element, id, true);
                  return surface === 'catalogue' ? (
                    <CatalogueCard
                      key={id}
                      id={id}
                      name={item.name}
                      label={label}
                      skill
                      meta={enabled ? source : `${source} · 已禁用`}
                      description={item.description?.trim() || '无描述'}
                      disabled={!scope || !panelHost}
                      open={open}
                    />
                  ) : (
                    <NativeSettingsListRow
                      key={id}
                      label={label}
                      title={item.name}
                      mark={skillMark}
                      status={
                        !enabled && (
                          <span className="provider-badge">
                            {plugin.enabled ? '已停用' : '所属插件已停用'}
                          </span>
                        )
                      }
                      metadata={`来源：${source}`}
                      selected={false}
                      actions={
                        onComponentChange && (
                          <Switch
                            aria-label={`启用 ${item.name}（来自 ${source}）`}
                            checked={enabled}
                            disabled={componentPending || !plugin.enabled}
                            onCheckedChange={(enabled) =>
                              onComponentChange({
                                pluginId: plugin.pluginId,
                                revision: plugin.revision,
                                component: 'skill',
                                name: item.name,
                                enabled,
                              })
                            }
                          />
                        )
                      }
                    />
                  );
                })}
                {catalogue && !query && heading('推荐')}
                {catalogue && !query && (
                  <li className="skill-suggestions">
                    {onTry ? (
                      <Button
                        variant="outline"
                        onClick={() =>
                          onTry('请根据我的需求推荐几个技能，并说明用途和来源。我的需求是：')
                        }
                      >
                        按需求推荐技能
                      </Button>
                    ) : (
                      '在会话中描述需求，获取技能推荐。'
                    )}
                  </li>
                )}
              </ul>
              {(query || !catalogue) && showEmpty && (
                <div className="provider-empty">
                  <h3>{query && entryCount > 0 ? '没有匹配的技能。' : '暂无技能'}</h3>
                </div>
              )}
            </div>
          </div>
        )}
      {projectPanel &&
        group &&
        projectEntry &&
        panelHost &&
        createPortal(
          <CatalogueDetail
            id={panelId}
            label={`${projectEntry.name} 详情`}
            title={projectEntry.name}
            description={projectEntry.detail}
            cover="skill"
            detailFocus={detailHeading}
            source={<span className="skill-detail-source">来源：{group.name} 项目</span>}
            extra={
              <>
                <Switch
                  aria-label={`启用 ${projectEntry.name}`}
                  checked={projectEntry.enabled}
                  disabled={
                    projectBusy || settingsOpen || loadedProject?.error === 'invalid_native_request'
                  }
                  onCheckedChange={(value) => void changeProject(value ? 'enable' : 'disable')}
                />
                <SkillMenu
                  body={projectFile?.body}
                  triggerRef={skillMenuButton}
                  remove={
                    projectFile && projectFile.folderLabel !== '.'
                      ? {
                          busy: projectBusy,
                          disabled: settingsOpen,
                          confirm: () => setConfirmProject(projectPanel),
                        }
                      : undefined
                  }
                />
              </>
            }
          >
            <div className="skill-detail-content">
              <section className="skill-document" aria-label="技能正文" aria-busy={!loadedProject}>
                {displayedProjectFile ? (
                  <MessageContent text={markdownBody(displayedProjectFile.body)} />
                ) : loadedProject ? (
                  <p role="alert">
                    {loadedProject.error === 'invalid_native_request'
                      ? '当前桌面进程不支持项目技能详情，请完全退出并重新启动 Kite。'
                      : loadedProject.error === 'skill_catalogue_changed'
                        ? '项目技能已更改，请重新打开技能页。'
                        : '无法读取项目技能正文，请检查 SKILL.md 是否存在且可读。'}
                  </p>
                ) : null}
              </section>
            </div>
            <ApplicationConfirmationDialog
              kind="project-skill-removal"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                if (active.current.panel === projectPanel)
                  (skillMenuButton.current?.disabled
                    ? detailHeading.current
                    : skillMenuButton.current
                  )?.focus();
              }}
              label={projectEntry.name}
              folder={projectFile?.folderLabel ?? ''}
              open={!!projectFile && confirmProject === projectPanel}
              confirmPending={projectBusy}
              onConfirm={() => void changeProject('remove')}
              onOpenChange={(open) => {
                if (!open) setConfirmProject(undefined);
              }}
            />
          </CatalogueDetail>,
          panelHost,
        )}
      {marketEntry &&
        panelHost &&
        createPortal(
          <CatalogueDetail
            id={panelId}
            label={`${marketEntry.item.name} 详情${
              marketSources.repository(marketEntry.plugin)
                ? `，来源：${marketSources.label(marketEntry.plugin)}`
                : ''
            }`}
            title={marketEntry.item.name}
            description={marketEntry.item.description}
            cover="skill"
            source={
              <span className="skill-detail-source">
                来源：{marketSources.label(marketEntry.plugin)}
              </span>
            }
            detailFocus={detailHeading}
            extra={
              <>
                {onComponentChange && (
                  <Switch
                    aria-label={`启用 ${marketEntry.item.name}`}
                    checked={marketEnabled}
                    disabled={componentPending || !marketEntry.plugin.enabled}
                    onCheckedChange={(enabled) =>
                      onComponentChange({
                        pluginId: marketEntry.plugin.pluginId,
                        revision: marketEntry.plugin.revision,
                        component: 'skill',
                        name: marketEntry.item.name,
                        enabled,
                      })
                    }
                  />
                )}
                <SkillMenu
                  body={marketDocument?.key === marketKey ? marketDocument.body : undefined}
                />
              </>
            }
            footer={
              <footer className="skill-actions">
                <TrySkill
                  id={marketEntry.item.skillId}
                  name={marketEntry.item.name}
                  onTry={onTry}
                  disabled={!marketEnabled || !!componentPending}
                />
              </footer>
            }
          >
            <div className="skill-detail-content">
              {storeId && (
                <PluginSkillBody
                  key={marketKey}
                  onBody={receiveBody}
                  bridge={bridge}
                  request={{
                    method: 'settings.plugins.skill.document',
                    generation,
                    expectedStoreId: storeId,
                    workspaceId,
                    pluginId: marketEntry.plugin.pluginId,
                    revision: marketEntry.plugin.revision,
                    name: marketEntry.item.name,
                  }}
                />
              )}
            </div>
          </CatalogueDetail>,
          panelHost,
        )}
      {detailId &&
        panelHost &&
        createPortal(
          <CatalogueDetail
            id={panelId}
            label={`${entry?.name || entry?.id || 'Skill'} 详情`}
            title={entry?.name || entry?.id || '技能详情'}
            description={entry ? descriptionLabel(entry) : undefined}
            cover="skill"
            source={
              entry && <span className="skill-detail-source">来源：{sourceLabel(entry)}</span>
            }
            detailFocus={detailHeading}
            extra={
              entry && (
                <>
                  <Switch
                    aria-label={`启用 ${entry.name || entry.id}`}
                    checked={entry.enabled}
                    disabled={skillSwitchLocked}
                    onCheckedChange={(enabled) => void changeSkill(entry, enabled)}
                  />
                  <SkillMenu
                    body={currentDocument?.body}
                    triggerRef={skillMenuButton}
                    remove={
                      detail && uninstallSelection
                        ? {
                            busy: detailUninstall?.busy,
                            disabled:
                              busy ||
                              !!error ||
                              changingSkill ||
                              detailUninstall?.error === 'skill_marketplace_version_changed',
                            confirm: () =>
                              setUninstall({
                                panel: detail,
                                selection: uninstallSelection,
                                busy: false,
                              }),
                          }
                        : undefined
                    }
                    showFile={
                      uninstallSelection && scope
                        ? async (reveal) => {
                            try {
                              const result = await bridge.request({
                                method: reveal
                                  ? 'settings.skills.reveal'
                                  : 'settings.skills.openFile',
                                generation: scope.generation,
                                selection: uninstallSelection,
                              });
                              if (result !== null) throw Error('skill_open_failed');
                            } catch {
                              onError?.('无法打开技能文件，请检查文件是否已移动或更改。');
                            }
                          }
                        : undefined
                    }
                  />
                </>
              )
            }
            footer={
              entry && (
                <footer className="skill-actions">
                  {uninstallSelection && (
                    <>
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
                      ) : null}
                    </>
                  )}

                  <TrySkill
                    id={entry.id}
                    name={entry.name || entry.id}
                    onTry={onTry}
                    disabled={
                      !entry.enabled ||
                      (entry.state !== 'available' &&
                        entry.reason !== 'skill_capability_missing') ||
                      !!skillSwitchLocked
                    }
                  />
                </footer>
              )
            }
          >
            <div className="skill-detail-content" aria-busy={busy || undefined}>
              {error && !onError && (
                <p className="provider-notice provider-notice-error" role="alert">
                  暂时无法更新技能，保留上次读取的内容。
                </p>
              )}
              {entry ? (
                <>
                  <section
                    key={`${identity}/${entry.id}/${entry.version}`}
                    className="skill-document"
                    aria-label="技能正文"
                    aria-busy={currentDocument?.busy || undefined}
                  >
                    {currentDocument?.body !== undefined ? (
                      <MessageContent text={markdownBody(currentDocument.body)} />
                    ) : currentDocument?.error ? (
                      <div className="skill-read-failure">
                        {!errorHandler && <p role="alert">{currentDocument.error}</p>}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => setRefresh((value) => value + 1)}
                        >
                          重试读取正文
                        </Button>
                      </div>
                    ) : !currentDocument?.busy ? (
                      <p>此技能的正文当前不可读取。</p>
                    ) : null}
                  </section>
                  <SkillStatus entry={entry} />
                  {entry.reason && entry.reason !== 'skill_capability_missing' && (
                    <p className="skill-detail-notice">{reasonLabel[entry.reason]}</p>
                  )}
                </>
              ) : (
                <p className="provider-notice" role="status">
                  {facts?.availability === 'unavailable'
                    ? `Skills 目录当前不可用：${facts.reason}。`
                    : '该技能已移除，请返回列表重新选择。'}
                </p>
              )}
              <ApplicationConfirmationDialog
                kind="skill-uninstall"
                label={entry?.name || detailId}
                open={!!confirmation}
                confirmDisabled={busy || !!error}
                confirmPending={!!confirmation?.busy}
                onConfirm={() => void uninstallSkill()}
                onOpenChange={(open) => {
                  if (!open) setUninstall((old) => (old === confirmation ? undefined : old));
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  if (active.current.panel !== detail) return;
                  const trigger = skillMenuButton.current;
                  (trigger?.disabled ? detailHeading.current : trigger)?.focus();
                }}
              />
            </div>
          </CatalogueDetail>,
          panelHost,
        )}
    </section>
  );
}
