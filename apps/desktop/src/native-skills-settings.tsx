import type { UserSkillCataloguePage } from '@kite-ai/client';
import {
  Button,
  MessageContent,
  Switch,
  useErrorFeedback,
  useToastFeedback,
} from '@kite-ai/ui/desktop';
import { ApplicationConfirmationDialog } from '@kite-ai/ui/desktop/confirmation';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  Fragment,
  type RefObject,
  useContext,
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
import { ProjectSkillsContext } from './project-skills-provider';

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
      return displayText('settings', 'skillRemovalNotLoadedFullyQuit');
    case 'skill_marketplace_version_changed':
      return displayText('settings', 'skillFilesChangedRefreshAndConfirm');
    case 'skill_marketplace_unsafe_directory':
      return displayText('settings', 'cannotSafelyAccessThisSkillCheck');
    case 'skill_marketplace_install_busy':
    case 'skill_marketplace_mutation_busy':
      return displayText('settings', 'anotherSkillOperationInProgressRetry');
    default:
      return displayText('settings', 'cannotMoveSkillToTrashRetry');
  }
}

function requiresMacAccessibility(entry: SkillEntry) {
  return (
    entry.id === 'computer-use' &&
    isNativeBuiltinSkill(entry) &&
    entry.requiredCapabilities.includes('macos.accessibility')
  );
}

function missingMacAccessibility(entry: SkillEntry) {
  return (
    entry.state === 'disabled' &&
    requiresMacAccessibility(entry) &&
    entry.missingCapabilities.includes('macos.accessibility')
  );
}

function skillStatusLabel(entry: SkillEntry) {
  if (missingMacAccessibility(entry)) return displayText('settings', 'accessibilityRequired');
  if (entry.state === 'disabled') return displayText('settings', 'skillsSettingsDisabled');
  if (entry.state === 'unavailable' && entry.reason !== 'skill_capability_missing')
    return displayText('settings', 'needsAttention');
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
    ? displayText('settings', 'builtinSkills')
    : entry.source === undefined
      ? displayText('settings', 'notRecorded')
      : entry.source === null
        ? displayText('settings', 'noSourceInformation')
        : displayText('settings', 'personal0', {
            0: String(
              entry.source.origin === 'profile'
                ? 'Profile Skills'
                : entry.source.origin === 'configured'
                  ? displayText('settings', 'customLocation')
                  : entry.source.origin,
            ),
          });
const descriptionLabel = (entry: SkillEntry) =>
  entry.description?.trim() || displayText('settings', 'noDescription');
const reasonLabel: Record<
  Exclude<NonNullable<SkillEntry['reason']>, 'skill_capability_missing'>,
  string
> = {
  get invalid_skill_configuration() {
    return displayText('settings', 'invalidSkillSettings');
  },
  get skill_path_denied() {
    return displayText('settings', 'skillLocationInaccessible');
  },
  get unsupported_skill_options() {
    return displayText('settings', 'unsupportedSkillOption');
  },
  get skill_unavailable() {
    return displayText('settings', 'cannotReadSkill');
  },
  get skill_version_changed() {
    return displayText('settings', 'skillUpdatedRefreshList');
  },
  get duplicate_skill_location() {
    return displayText('settings', 'multipleSettingsPointToTheSame');
  },
  get skill_metadata_limit() {
    return displayText('settings', 'skillSummaryExceedsSizeLimit');
  },
  get skill_text_limit() {
    return displayText('settings', 'skillContentExceedsSizeLimit');
  },
  get skill_text_invalid() {
    return displayText('settings', 'invalidSkillContentFormat');
  },
  get skill_path_changed() {
    return displayText('settings', 'skillMovedRefreshList');
  },
};
const documentError = (code?: string) =>
  code === 'capability_unavailable'
    ? displayText('settings', 'serviceCannotDisplaySkillContent')
    : code === 'skill_text_limit'
      ? displayText('settings', 'skillContentTooLargeToPreview')
      : code === 'skill_unavailable'
        ? displayText('settings', 'skillContentUnreadable')
        : code === 'skill_catalogue_changed' || code === 'skill_version_changed'
          ? displayText('settings', 'skillUpdatedRefreshListAndReopen')
          : displayText('settings', 'cannotLoadContentRefreshListAnd');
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
  surface: 'catalogue' | 'switches' | 'controls';
}) {
  const settingsCopy = useTranslation('settings');

  const reportRemoval = useToastFeedback();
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
      <StoreIcon name="Skill" size={24} />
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
  const catalogueState = useContext(ProjectSkillsContext);
  const currentProject = project ? catalogueState : undefined;
  const projectPanel = selectedPanel?.kind === 'project' ? selectedPanel : undefined;
  const group = currentProject?.projects?.find((item) => item.id === projectPanel?.workspaceId);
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
    if (
      !currentProject ||
      !project ||
      !group ||
      !projectEntry ||
      !projectPanel ||
      projectFlight.current
    )
      return;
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
        onError?.(settingsCopy('projectEntryRemovedButSkillFolder'));
      else if (result !== null) throw Error('network_outcome_unknown');
      const projects = await currentProject.refresh(group.id);
      if (active.current.scope !== scope || active.current.bridge !== bridge) return;

      const updated = projects
        .find((g) => g.id === group.id)
        ?.entries.find((i) => i.id === projectEntry.id);
      if (!updated && active.current.panel === projectPanel) {
        if (operation === 'remove' && result === null)
          reportRemoval?.(displayText('activity', 'projectSkillRemoved'));
        close();
      }
      if (operation === 'remove' ? !!updated : updated?.enabled !== (operation === 'enable'))
        throw Error('skill_catalogue_changed');
    } catch (error) {
      if (active.current.scope === scope)
        onError?.(
          safeError(error) === 'skill_marketplace_unsafe_directory'
            ? settingsCopy('cannotSafelyDeleteSharedOrProtected')
            : settingsCopy('projectSkillChangeUnconfirmedReopenSkills'),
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
  const readFailure = error
    ? facts?.availability === 'available'
      ? settingsCopy('loadFailedLastCompleteListRetained')
      : settingsCopy('loadFailedNoCompleteListYet')
    : facts?.availability === 'unavailable'
      ? settingsCopy('cannotReadSkillsCheckSettingsAnd')
      : undefined;
  const showEmpty =
    !!userEntries &&
    !hasMatches &&
    knownMarketplaces !== undefined &&
    !marketplaceUnavailable &&
    !readFailure;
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
          reportError.current?.(displayText('settings', 'chooseASkillFolderContainingSKILLmd'));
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
  const refreshAccessOnFocus =
    surface === 'controls' ||
    skillId === 'computer-use' ||
    (!selectedPanel && userEntries?.some(requiresMacAccessibility));
  useEffect(() => {
    if (!refreshAccessOnFocus) return;
    const refreshAccess = () => {
      if (!enablementFlight.current) setRefresh((value) => value + 1);
    };
    window.addEventListener('focus', refreshAccess);
    return () => window.removeEventListener('focus', refreshAccess);
  }, [refreshAccessOnFocus]);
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
          code === 'computer_access_required'
            ? settingsCopy('controlAccessRequired')
            : code === 'skill_enablement_overridden'
              ? settingsCopy('enabledStateLockedByConfiguration')
              : code === 'skill_catalogue_changed' || code === 'configuration_conflict'
                ? settingsCopy('skillSettingsChangedRetry')
                : settingsCopy('cannotVerifyEnabledState'),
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
        reportRemoval?.(displayText('activity', 'skillUninstalled'));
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

  const control = (id: 'computer-use' | 'browser-use') => {
    const skill = userEntries?.find((item) => item.id === id && isNativeBuiltinSkill(item));
    const title =
      id === 'computer-use'
        ? settingsCopy('allowComputerControl')
        : settingsCopy('allowBrowserControl');
    const failed = !canRead || !!error || (!busy && !skill);
    return (
      <div key={id} className="settings-row" aria-busy={busy || changingSkill}>
        <span>
          <strong>{title}</strong>
          <small>
            {id === 'computer-use'
              ? settingsCopy('computerControlHint')
              : settingsCopy('browserControlHint')}
          </small>
          {failed && (
            <small role="alert">{settingsCopy('controlStatusUnavailable', { 0: id })}</small>
          )}
        </span>
        {failed ? (
          <Button
            type="button"
            variant="outline"
            disabled={!canRead || busy}
            onClick={() => setRefresh((value) => value + 1)}
          >
            {settingsCopy('retryControl')}
          </Button>
        ) : skill ? (
          <Switch
            aria-label={title}
            checked={skill.enabled}
            disabled={skillSwitchLocked || busy}
            onCheckedChange={(enabled) => void changeSkill(skill, enabled)}
          />
        ) : null}
      </div>
    );
  };

  if (surface === 'controls')
    return (
      <>
        {control('browser-use')}
        {control('computer-use')}
      </>
    );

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
          meta={[
            isNativeBuiltinSkill(item)
              ? settingsCopy('builtinSkills')
              : settingsCopy('personalSkills'),
            skillStatusLabel(item),
          ]
            .filter(Boolean)
            .join(' · ')}
          open={open}
          disabled={!panelHost}
        />
      ) : (
        <NativeSettingsListRow
          key={item.id}
          label={settingsCopy('view0Details', { 0: String(name) })}
          title={name}
          description={descriptionLabel(item)}
          metadata={
            isNativeBuiltinSkill(item)
              ? settingsCopy('builtinSkills')
              : settingsCopy('personalSkills')
          }
          mark={skillMark}
          selected={false}
          status={<SkillStatus entry={item} />}
          actions={
            <Switch
              aria-label={settingsCopy('enable0', { 0: String(name) })}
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
      aria-label={settingsCopy('skillsDirectory')}
      aria-busy={busy || waitingForMarketplaces || undefined}
    >
      {!available ? (
        <p className="provider-notice" role="status">
          {settingsCopy('serviceDoesNotProvideASkills')}
        </p>
      ) : (
        readFailure && (
          <div className="provider-notice provider-notice-error" role="alert">
            {readFailure}{' '}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!canRead || busy}
              onClick={() => setRefresh((value) => value + 1)}
            >
              {settingsCopy('retryLoadingSkills')}
            </Button>
          </div>
        )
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
                aria-label={settingsCopy('skillEntries')}
              >
                {projects.map((group) => (
                  <Fragment key={group.id}>
                    {heading(settingsCopy('item0Project', { 0: String(group.name) }))}
                    {group.entries.map((item) => (
                      <CatalogueCard
                        key={item.id}
                        id={JSON.stringify([group.id, item.id])}
                        name={item.name}
                        skill
                        label={settingsCopy('view0DetailsFromProject1', {
                          0: String(item.name),
                          1: String(group.name),
                        })}
                        description={item.detail || settingsCopy('noDescription')}
                        meta={
                          item.enabled
                            ? settingsCopy('projectSkills')
                            : settingsCopy('projectSkillsDisabled')
                        }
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
                  heading(
                    settingsCopy('builtin'),
                    !builtins.length && userEntries ? settingsCopy('noBuiltinSkills') : null,
                  )}
                {renderSkills(builtins)}
                {catalogue &&
                  (!query || personal.length + matchingProvided.length > 0) &&
                  heading(
                    settingsCopy('personal'),
                    !personal.length && !matchingProvided.length && userEntries
                      ? settingsCopy('noPersonalSkills')
                      : null,
                  )}
                {renderSkills(personal)}
                {matchingProvided.map(({ id, item, plugin }) => {
                  const source = marketSources.label(plugin);
                  const enabled =
                    plugin.enabled && !plugin.disabledComponents?.skill?.includes(item.name);
                  const label = settingsCopy('view0DetailsFrom1', {
                    0: String(item.name),
                    1: String(source),
                  });
                  const open = (element: HTMLElement) => openSkill(element, id, true);
                  return surface === 'catalogue' ? (
                    <CatalogueCard
                      key={id}
                      id={id}
                      name={item.name}
                      label={label}
                      skill
                      meta={enabled ? source : settingsCopy('item0Disabled', { 0: String(source) })}
                      description={item.description?.trim() || settingsCopy('noDescription')}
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
                            {plugin.enabled
                              ? settingsCopy('disabled')
                              : settingsCopy('pluginDisabled')}
                          </span>
                        )
                      }
                      metadata={settingsCopy('source0', { 0: String(source) })}
                      selected={false}
                      actions={
                        onComponentChange && (
                          <Switch
                            aria-label={settingsCopy('enable0From1', {
                              0: String(item.name),
                              1: String(source),
                            })}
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
              </ul>
              {showEmpty && (
                <div className="provider-empty">
                  <h3>
                    {query && entryCount > 0
                      ? settingsCopy('noMatchingSkills')
                      : settingsCopy('noSkills')}
                  </h3>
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
            label={settingsCopy('item0Details', { 0: String(projectEntry.name) })}
            title={projectEntry.name}
            description={projectEntry.detail}
            cover="skill"
            detailFocus={detailHeading}
            source={
              <span className="skill-detail-source">
                {settingsCopy('source')}
                {group.name} {settingsCopy('projects')}
              </span>
            }
            extra={
              <>
                <Switch
                  aria-label={settingsCopy('enable0', { 0: String(projectEntry.name) })}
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
              <section
                className="skill-document"
                aria-label={settingsCopy('skillContent')}
                aria-busy={!loadedProject}
              >
                {displayedProjectFile ? (
                  <MessageContent text={markdownBody(displayedProjectFile.body)} />
                ) : loadedProject ? (
                  <p role="alert">
                    {loadedProject.error === 'invalid_native_request'
                      ? settingsCopy('projectSkillDetailsUnavailableFullyQuit')
                      : loadedProject.error === 'skill_catalogue_changed'
                        ? settingsCopy('projectSkillsChangedReopenSkills')
                        : settingsCopy('cannotLoadProjectSkillCheckSKILLmd')}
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
            label={settingsCopy('item0Details1', {
              0: String(marketEntry.item.name),
              1: String(
                marketSources.repository(marketEntry.plugin)
                  ? settingsCopy('skillsSettingsSource0', {
                      0: marketSources.label(marketEntry.plugin),
                    })
                  : '',
              ),
            })}
            title={marketEntry.item.name}
            description={marketEntry.item.description}
            cover="skill"
            source={
              <span className="skill-detail-source">
                {settingsCopy('source')}
                {marketSources.label(marketEntry.plugin)}
              </span>
            }
            detailFocus={detailHeading}
            extra={
              <>
                {onComponentChange && (
                  <Switch
                    aria-label={settingsCopy('enable0', { 0: String(marketEntry.item.name) })}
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
            label={settingsCopy('item0Details', { 0: String(entry?.name || entry?.id || 'Skill') })}
            title={entry?.name || entry?.id || settingsCopy('skillDetails')}
            description={entry ? descriptionLabel(entry) : undefined}
            cover="skill"
            source={
              entry && (
                <span className="skill-detail-source">
                  {settingsCopy('source')}
                  {sourceLabel(entry)}
                </span>
              )
            }
            detailFocus={detailHeading}
            extra={
              entry && (
                <>
                  <Switch
                    aria-label={settingsCopy('enable0', { 0: String(entry.name || entry.id) })}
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
                              onError?.(settingsCopy('cannotOpenSkillFileCheckIf'));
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
                          {settingsCopy('refreshDirectory')}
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
                  {settingsCopy('cannotUpdateSkillKeepingPreviousContent')}
                </p>
              )}
              {entry ? (
                <>
                  <section
                    key={`${identity}/${entry.id}/${entry.version}`}
                    className="skill-document"
                    aria-label={settingsCopy('skillContent')}
                    aria-busy={currentDocument?.busy || undefined}
                  >
                    {missingMacAccessibility(entry) ? (
                      <p>{settingsCopy('controlAccessRequired')}</p>
                    ) : currentDocument?.body !== undefined ? (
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
                          {settingsCopy('reloadContent')}
                        </Button>
                      </div>
                    ) : !currentDocument?.busy ? (
                      <p>{settingsCopy('skillContentUnreadable')}</p>
                    ) : null}
                  </section>
                  {!missingMacAccessibility(entry) && <SkillStatus entry={entry} />}
                  {entry.reason && entry.reason !== 'skill_capability_missing' && (
                    <p className="skill-detail-notice">{reasonLabel[entry.reason]}</p>
                  )}
                </>
              ) : (
                <p className="provider-notice" role="status">
                  {facts?.availability === 'unavailable'
                    ? settingsCopy('skillsDirectoryUnavailable0', { 0: String(facts.reason) })
                    : settingsCopy('skillRemovedChooseAnotherFromThe')}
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
