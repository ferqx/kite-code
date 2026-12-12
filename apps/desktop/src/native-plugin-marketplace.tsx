import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  PluginIdentity,
  SettingsNavigationIcon,
  Spinner,
} from '@kite-ai/ui/desktop';
import {
  Fragment,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { pluginWorkGroupsWithOther } from './native-cline-catalog';
import {
  marketplaceEntryWork,
  marketplaceSkillTopics,
  marketplaceWorkTitle,
  usesMarketplaceWorkGroups,
} from './native-marketplace-work';
import { pluginComponentIssues, pluginError, usePluginProgress } from './native-plugin-catalogue';
import { NativePluginRegistrationProgress } from './native-plugin-registration-progress';
import { type PluginStoreDestination, StoreIcon } from './native-plugin-storefront';
import type {
  NativeInstalledPlugin,
  NativeMarketplaceDetail,
  NativeMarketplaceResult,
  NativePluginInspection,
} from './plugin-bridge';
import './native-plugin-marketplace.css';
import { ComponentGroup, MarketplaceAddPlugin, MarketplaceCard } from './native-marketplace-cards';
import {
  appendPage,
  categoryTitles,
  checkedVersion,
  compatibilityLabels,
  type Detail,
  type Entry,
  entryAllowsInstall,
  entryName,
  type InstallOperation,
  isInstallable,
  isMarketplaceResult,
  isPublicSkillEntry,
  type MarketplaceBrowseQuery,
  marketplaceError,
  marketplaceErrorCode,
  marketplaceRow,
  type NativeMarketplaceBrowseState,
  optionLabels,
  optionReasons,
  type RegistrationFeedback,
  readingPosition,
  type Scope,
  type SourceRefresh,
  sameCatalogue,
  soleInstallOption,
  trialDraft,
  unknownRegistration,
  unsupportedMarketplaceSkill,
  visibleListTop,
} from './native-marketplace-catalogue';

export function NativePluginMarketplace({
  bridge,
  generation,
  storeId,
  workspaceId,
  scopeIdentity,
  paused,
  installed,
  installedError,
  onRetryInstalled,
  onInstalled,
  removingPluginId,
  onRemovePlugin,
  onOpenSettings,
  onTryExample,
  onUnavailable,
  browse,
  focusSearchOnBrowse,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId?: string;
  workspaceId?: string;
  scopeIdentity: string;
  paused: boolean;
  installed?: readonly NativeInstalledPlugin[];
  installedError?: string;
  onRetryInstalled(): void;
  onInstalled(plugin: NativeInstalledPlugin): void;
  removingPluginId?: string;
  onRemovePlugin(id: string): void;
  onOpenSettings(destination: PluginStoreDestination, origin: HTMLElement): void;
  onTryExample?(text: string): void;
  onUnavailable(): void;
  browse: RefObject<NativeMarketplaceBrowseState | undefined>;
  focusSearchOnBrowse?: RefObject<boolean>;
}) {
  const profileIdentity = JSON.stringify([generation, storeId]);
  const remembered = useRef(
    browse.current?.profileIdentity === profileIdentity ? browse.current : undefined,
  ).current;
  const [query, setQuery] = useState<MarketplaceBrowseQuery>(
    remembered?.query ?? { sourceId: 'mcp-registry' },
  );
  const [snapshot, setSnapshot] = useState<NativeMarketplaceResult | undefined>(
    remembered?.snapshot,
  );
  const snapshotRef = useRef(snapshot);
  const groups = useMemo(() => {
    const groupedByWork = usesMarketplaceWorkGroups(query.sourceId);
    const grouped = new Map<string, Entry[]>();
    for (const entry of snapshot?.entries ?? []) {
      if (entry.sourceId !== query.sourceId) continue;
      const key = groupedByWork
        ? marketplaceEntryWork(entry)
        : (entry.category?.trim() ?? '未分类');
      const group = grouped.get(key);
      if (group) group.push(entry);
      else grouped.set(key, [entry]);
    }
    if (groupedByWork)
      return pluginWorkGroupsWithOther.flatMap(([key, title]) => {
        const entries = grouped.get(key);
        return entries ? [{ key, title, entries }] : [];
      });
    return [...grouped].map(([key, entries]) => ({
      key,
      title: categoryTitles.get(key) ?? key,
      entries,
    }));
  }, [snapshot, query.sourceId]);
  snapshotRef.current = snapshot;
  const publishedQuery = useRef(remembered?.publishedQuery);
  const positionToRestore = useRef(remembered?.position);
  const viewport = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  const searchEnd = useRef<HTMLDivElement>(null);
  const [readFailure, setReadFailure] = useState<{
    query: MarketplaceBrowseQuery;
    message: string;
  }>();
  const [nextPageError, setNextPageError] = useState('');
  const [reading, setReading] = useState(false);
  const [readRevision, setReadRevision] = useState(0);
  const [addPluginOpen, setAddPluginOpen] = useState(false);
  const [sourceAction, setSourceAction] = useState<SourceRefresh>();
  const [sourceError, setSourceError] = useState<{ request: SourceRefresh; message: string }>();
  const [detail, setDetail] = useState<Detail | undefined>(() => {
    if (!remembered?.detail) return undefined;
    return {
      ...remembered.detail,
      ...remembered.registrationFeedback.get(remembered.detail.entry.id),
    };
  });
  const [working, setWorking] = useState(false);
  const pending = useRef<InstallOperation>(undefined);
  const registrationFeedback = useRef(
    remembered?.registrationFeedback ?? new Map<string, RegistrationFeedback>(),
  );
  const active = useRef(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const queryRef = useRef(query);
  queryRef.current = query;
  const checked = useRef(new Set<string>());
  const readEpoch = useRef(0);
  const detailEpoch = useRef(0);
  const detailCache = useRef(
    new WeakMap<Entry, { profileIdentity: string; metadata: NativeMarketplaceDetail }>(),
  );
  const searchId = useId();
  const search = useRef<HTMLInputElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const retryReadTrigger = useRef<HTMLButtonElement>(null);
  const restoreRetryFocus = useRef(false);
  const retrySourceTrigger = useRef<HTMLButtonElement>(null);
  const detailTrigger = useRef<HTMLButtonElement>(null);
  const sourceBusy = useRef(false);
  const progress = usePluginProgress(bridge, generation, storeId, workspaceId);
  const currentScope = useRef(scopeIdentity);
  currentScope.current = scopeIdentity;
  const displayedScope = useRef(scopeIdentity);
  const scope = storeId ? { generation, expectedStoreId: storeId, workspaceId } : undefined;
  const profileScope = storeId ? { generation, expectedStoreId: storeId } : undefined;
  const selectedProfile = useRef(profileIdentity);
  selectedProfile.current = profileIdentity;
  const profileCurrent = () =>
    active.current && !pausedRef.current && selectedProfile.current === profileIdentity;
  const current = () =>
    active.current && !pausedRef.current && currentScope.current === scopeIdentity;
  const reload = () => setReadRevision((value) => value + 1);
  const skillSearch = query.sourceId === 'clawhub' || query.sourceId === 'skills-sh';
  const searchLength = query.search?.trim().length ?? 0;
  const previewPage = !searchLength && usesMarketplaceWorkGroups(query.sourceId);
  const previewTopic =
    previewPage && query.sourceId === 'skills-sh' ? marketplaceSkillTopics[0] : undefined;
  const searchTerm = previewTopic?.[1] ?? query.search;
  const queryPublicSkills = skillSearch && (!previewPage || !!previewTopic);
  const refreshCatalogue =
    !queryPublicSkills && !(previewPage && query.sourceId === 'mcp-registry');
  const canReadQuery = previewPage || searchLength >= (skillSearch ? 2 : 1);
  const pageMatchesQuery = !!snapshot && canReadQuery && publishedQuery.current === query;
  const nextSearchOffset = !previewPage && pageMatchesQuery ? snapshot.nextOffset : undefined;
  const activeSources = snapshot?.sources.filter(({ enabled }) => enabled) ?? [];
  const selectedSource = activeSources.find(({ id }) => id === query.sourceId);
  const noSources = !!snapshot && !activeSources.length;
  const readError = readFailure?.query === query ? readFailure.message : undefined;
  const loadingList =
    !paused &&
    !readError &&
    !pageMatchesQuery &&
    (!snapshot || (activeSources.length > 0 && (!selectedSource || canReadQuery)));

  useLayoutEffect(() => {
    if (paused || !focusSearchOnBrowse?.current) return;
    const target = selectedSource ? search.current : noSources ? sourceTrigger.current : null;
    if (!target) return;
    focusSearchOnBrowse.current = false;
    target.focus({ preventScroll: true });
  }, [noSources, focusSearchOnBrowse, paused, selectedSource]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Restore after the replacement rows are committed.
  useLayoutEffect(() => {
    if (restoreRetryFocus.current) {
      restoreRetryFocus.current = false;
      (search.current ?? sourceTrigger.current)?.focus({ preventScroll: true });
    }
    const element = viewport.current;
    const position = positionToRestore.current;
    if (!element || !position) return;
    positionToRestore.current = undefined;
    const anchor = position.anchor;
    const row = anchor && marketplaceRow(rows.current, anchor.entryId);
    element.scrollTop =
      row && anchor
        ? element.scrollTop +
          row.getBoundingClientRect().top -
          visibleListTop(element, controls.current) -
          anchor.offset
        : position.top;
  }, [snapshot]);

  useLayoutEffect(() => {
    browse.current = {
      profileIdentity,
      query,
      publishedQuery: publishedQuery.current,
      snapshot,
      detail: detail && {
        entry: detail.entry,
        metadata: detail.metadata,
        manifestError: detail.manifestError,
      },
      registrationFeedback: registrationFeedback.current,
    };
  }, [browse, detail, profileIdentity, query, snapshot]);

  useLayoutEffect(() => {
    const element = viewport.current;
    const header = controls.current;
    const list = rows.current;
    if (!element || !header) return;
    const updateControlsHeight = () => {
      element.style.setProperty(
        '--marketplace-controls-height',
        `${Math.ceil(header.getBoundingClientRect().height)}px`,
      );
    };
    updateControlsHeight();
    const observer = new ResizeObserver(updateControlsHeight);
    observer.observe(header);
    return () => {
      observer.disconnect();
      if (browse.current?.profileIdentity === profileIdentity)
        browse.current.position = readingPosition(element, header, rows.current ?? list);
    };
  }, [browse, profileIdentity]);

  useLayoutEffect(() => {
    if (displayedScope.current === scopeIdentity) return;
    displayedScope.current = scopeIdentity;
    pending.current = undefined;
    setWorking(false);
    setDetail((prior) => {
      if (!prior) return undefined;
      return {
        entry: prior.entry,
        metadata: prior.metadata,
        manifestError: prior.manifestError,
        ...registrationFeedback.current.get(prior.entry.id),
      };
    });
  }, [scopeIdentity]);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Revision schedules an explicit cached read after writes or retry.
  useEffect(() => {
    if (!storeId || paused) return;
    let live = true;
    const read = ++readEpoch.current;
    setNextPageError('');
    if (
      !canReadQuery &&
      snapshotRef.current?.sources.some((s) => s.enabled && s.id === query.sourceId)
    ) {
      setReading(false);
      return;
    }
    const readingThisPage = () => live && readEpoch.current === read && queryRef.current === query;
    const scope = { generation, expectedStoreId: storeId };
    const sameQuery = publishedQuery.current === query;
    const previousCount = sameQuery ? (snapshotRef.current?.entries.length ?? 0) : 0;
    const refreshSource = async (sourceId: string) => {
      checked.current.add(sourceId);
      try {
        return await bridge.request({
          method: 'settings.plugins.marketplace.refresh',
          ...scope,
          sourceId,
          background: true,
        });
      } catch (error) {
        checked.current.delete(sourceId);
        throw error;
      }
    };
    setReading(true);
    void bridge
      .request({
        method: 'settings.plugins.marketplace.list',
        ...scope,
        ...query,
        search: searchTerm,
      })
      .then(async (result) => {
        if (!readingThisPage()) return;
        if (!isMarketplaceResult(result)) {
          if (result) throw Error('marketplace_result_unavailable');
          onUnavailable();
          return;
        }
        let loaded = result;
        const selected =
          result.sources.find((s) => s.enabled && s.id === query.sourceId) ??
          result.sources.find((s) => s.enabled);
        if (selected?.id !== query.sourceId) {
          restoreRetryFocus.current = !!retryReadTrigger.current?.matches(':focus');
          setSnapshot(result);
          setQuery({ sourceId: selected?.id });
          return;
        }
        const needsRefresh =
          selected && canReadQuery && refreshCatalogue && !checked.current.has(selected.id);
        if (needsRefresh && !selected.lastSyncedAt && !result.entries.length) {
          if (!sameQuery) setSnapshot(result);
          await refreshSource(selected.id);
          if (
            active.current &&
            !pausedRef.current &&
            queryRef.current.sourceId === selected.id &&
            (!previewPage || !queryRef.current.search?.trim())
          )
            setReadRevision((value) => value + 1);
          return;
        }
        while (
          loaded.nextOffset !== undefined &&
          !previewPage &&
          loaded.entries.length < previousCount
        ) {
          const offset = loaded.nextOffset;
          const page = await bridge.request({
            method: 'settings.plugins.marketplace.list',
            ...scope,
            ...query,
            offset,
          });
          if (!readingThisPage()) return;
          if (
            !isMarketplaceResult(page) ||
            !sameCatalogue(result, page, query.sourceId) ||
            (page.nextOffset !== undefined && page.nextOffset <= offset)
          )
            throw Error('marketplace_result_unavailable');
          loaded = appendPage(loaded, page);
        }
        positionToRestore.current =
          sameQuery && viewport.current
            ? readingPosition(viewport.current, controls.current, rows.current)
            : { top: 0 };
        publishedQuery.current = query;
        restoreRetryFocus.current = !!retryReadTrigger.current?.matches(':focus');
        setSnapshot(loaded);
        setDetail((prior) =>
          prior && loaded.sources.some(({ id, enabled }) => enabled && id === prior.entry.sourceId)
            ? prior
            : undefined,
        );
        setReadFailure(undefined);
        if (needsRefresh)
          void refreshSource(selected.id)
            .then((refreshed) => {
              if (
                active.current &&
                !pausedRef.current &&
                queryRef.current.sourceId === selected.id &&
                (!previewPage || !queryRef.current.search?.trim()) &&
                isMarketplaceResult(refreshed)
              )
                setReadRevision((value) => value + 1);
            })
            .catch(() => {});
      })
      .catch((cause) => {
        if (readingThisPage())
          setReadFailure({
            query,
            message: marketplaceError(cause, '暂时无法读取插件目录，请重试。'),
          });
      })
      .finally(() => {
        if (readingThisPage()) setReading(false);
      });
    return () => {
      live = false;
    };
  }, [
    bridge,
    canReadQuery,
    generation,
    onUnavailable,
    paused,
    previewPage,
    query,
    readRevision,
    refreshCatalogue,
    searchTerm,
    storeId,
  ]);

  const readNextSearchPage = useEffectEvent(async () => {
    const offset = nextSearchOffset;
    if (offset === undefined || !profileScope || !profileCurrent() || reading) return;
    const read = ++readEpoch.current;
    const readingThisPage = () =>
      profileCurrent() && readEpoch.current === read && queryRef.current === query;
    setReading(true);
    try {
      const result = await bridge.request({
        method: 'settings.plugins.marketplace.list',
        ...profileScope,
        ...query,
        offset,
      });
      if (!readingThisPage()) return;
      if (
        !isMarketplaceResult(result) ||
        (result.nextOffset !== undefined && result.nextOffset <= offset)
      )
        throw Error('marketplace_result_unavailable');
      if (
        !snapshot ||
        !sameCatalogue(snapshot, result, query.sourceId) ||
        publishedQuery.current !== query
      ) {
        reload();
        return;
      }
      if (viewport.current)
        positionToRestore.current = readingPosition(
          viewport.current,
          controls.current,
          rows.current,
        );
      setSnapshot((prior) => (prior === snapshot ? appendPage(prior, result) : prior));
    } catch (cause) {
      if (readingThisPage())
        setNextPageError(marketplaceError(cause, '暂时无法继续读取搜索结果，请重试。'));
    } finally {
      if (readingThisPage()) setReading(false);
    }
  });

  useEffect(() => {
    const end = searchEnd.current;
    const root = viewport.current;
    const Observer = end?.ownerDocument.defaultView?.IntersectionObserver;
    if (
      nextSearchOffset === undefined ||
      !end ||
      !root ||
      !Observer ||
      paused ||
      reading ||
      readError ||
      nextPageError
    )
      return;
    let observing = true;
    const observer = new Observer(
      ([entry]) => {
        if (!observing || !entry?.isIntersecting) return;
        observing = false;
        observer.disconnect();
        void readNextSearchPage();
      },
      { root },
    );
    observer.observe(end);
    return () => {
      observing = false;
      observer.disconnect();
    };
  }, [nextSearchOffset, paused, reading, readError, nextPageError]);

  async function refreshSource(request: SourceRefresh) {
    if (!profileCurrent() || sourceBusy.current) return;
    sourceBusy.current = true;
    setSourceAction(request);
    setSourceError(undefined);
    try {
      const result = await bridge.request(request);
      if (!profileCurrent()) return;
      if (!isMarketplaceResult(result)) throw Error('marketplace_result_unavailable');
      readEpoch.current++;
      if (viewport.current)
        positionToRestore.current = readingPosition(
          viewport.current,
          controls.current,
          rows.current,
        );
      setSnapshot((prior) =>
        prior ? { ...prior, sources: result.sources, failures: result.failures } : result,
      );
      if (
        !result.failures.some(({ sourceId }) => sourceId === request.sourceId) &&
        document.activeElement === retrySourceTrigger.current
      ) {
        search.current?.focus({ preventScroll: true });
      }
      reload();
    } catch (cause) {
      if (profileCurrent()) {
        setSourceError({
          request,
          message: marketplaceError(cause, '市场源操作未完成，请重试。'),
        });
      }
    } finally {
      sourceBusy.current = false;
      if (active.current) setSourceAction(undefined);
    }
  }

  function closeDetail() {
    const operation = pending.current?.entryId === detail?.entry.id ? pending.current : undefined;
    detailEpoch.current++;
    if (operation?.kind === 'registration') {
      setDetail(undefined);
      return;
    }
    if (scope && (operation || detail?.preview))
      void bridge.request({ method: 'settings.plugins.close', ...scope }).catch(() => {});
    if (operation) {
      pending.current = undefined;
      progress.finish(operation.progressId);
      setWorking(false);
    }
    setDetail(undefined);
  }

  async function prepareInstall(scope: Scope, operation: InstallOperation, optionId?: string) {
    const result = await bridge.request({
      method: 'settings.plugins.marketplace.inspect',
      ...scope,
      entryId: operation.entryId,
      ...(optionId ? { optionId } : {}),
      progressId: operation.progressId,
    });
    if (
      !result ||
      !('kind' in result) ||
      result.kind !== 'settings.plugins.inspection' ||
      !('inspection' in result) ||
      (optionId && result.inspection.marketplaceOptionId !== optionId)
    )
      throw Error('plugin_inspection_unavailable');
    return result.inspection;
  }

  function showRegistrationDetail(entryId: string, result: RegistrationFeedback) {
    setDetail((prior) =>
      prior?.entry.id === entryId
        ? {
            entry: prior.entry,
            metadata: prior.metadata,
            ...result,
          }
        : prior,
    );
  }

  function installedResult(entry: Entry, plugin: NativeInstalledPlugin) {
    const row = marketplaceRow(rows.current, entry.id);
    if (row?.contains(detailTrigger.current) && detailTrigger.current === document.activeElement)
      row
        .querySelector<HTMLButtonElement>('.kite-marketplace-card-entry')
        ?.focus({ preventScroll: true });
    registrationFeedback.current.delete(entry.id);
    onInstalled(plugin);
    showRegistrationDetail(entry.id, {});
    setSnapshot(
      (prior) =>
        prior && {
          ...prior,
          entries: prior.entries.map((item) =>
            item.id === entry.id ? { ...item, installedPluginId: plugin.pluginId } : item,
          ),
        },
    );
  }

  async function verifyInstall(entry: Entry, revision: string, cause?: unknown) {
    if (!scope) return;
    try {
      const result = await bridge.request({
        method: 'settings.plugins.marketplace.registration',
        ...scope,
        entryId: entry.id,
      });
      if (!current()) return;
      if (
        result &&
        'kind' in result &&
        result.kind === 'settings.plugins.registration' &&
        'state' in result
      ) {
        if (
          result.state === 'installed' &&
          result.plugin.marketplaceEntryId === entry.id &&
          result.plugin.revision === revision
        ) {
          installedResult(entry, result.plugin);
          return;
        }
        if (result.state === 'absent') {
          const feedback = {
            error: cause
              ? pluginError(cause, 'install')
              : '没有找到该版本的注册记录，可以重新安装。',
          };
          registrationFeedback.current.set(entry.id, feedback);
          showRegistrationDetail(entry.id, feedback);
          return;
        }
      }
    } catch {
      /* The original write remains unknown until its registration is observed. */
    }
    if (!current()) return;
    const feedback = { uncertainRevision: revision, error: unknownRegistration };
    registrationFeedback.current.set(entry.id, feedback);
    showRegistrationDetail(entry.id, feedback);
  }

  async function install(target: Detail) {
    if (!scope || pending.current || removingPluginId || !current()) return;
    const { entry, uncertainRevision } = target;
    const progressId = progress.start({ phase: uncertainRevision ? 'confirm' : 'fetch' });
    let operation: InstallOperation = uncertainRevision
      ? { kind: 'registration', entryId: entry.id, progressId, checking: true }
      : { kind: 'inspection', entryId: entry.id, progressId };
    const stillPending = () => current() && pending.current === operation;
    pending.current = operation;
    setWorking(true);
    setDetail((prior) => (prior?.entry.id === entry.id ? { ...prior, error: undefined } : prior));
    try {
      if (uncertainRevision) {
        await verifyInstall(entry, uncertainRevision);
        return;
      }
      registrationFeedback.current.delete(entry.id);
      const shownVersion =
        checkedVersion(target.preview) ?? target.metadata?.version ?? entry.version;
      const changedVersion = (candidate: NativePluginInspection) => {
        const nextVersion = checkedVersion(candidate);
        return !!shownVersion && !!nextVersion && nextVersion !== shownVersion;
      };
      let preview = target.preview;
      let optionId = target.optionId ?? preview?.marketplaceOptionId ?? soleInstallOption(preview);
      if (
        !preview ||
        !isInstallable(preview) ||
        (optionId && preview.marketplaceOptionId !== optionId)
      ) {
        preview = await prepareInstall(scope, operation, optionId);
        if (!stillPending()) return;
        if (!optionId && !isInstallable(preview) && !changedVersion(preview)) {
          optionId = soleInstallOption(preview);
          if (optionId) {
            preview = await prepareInstall(scope, operation, optionId);
            if (!stillPending()) return;
          }
        }
      }
      const versionChanged = changedVersion(preview);
      if (!isInstallable(preview) || versionChanged) {
        setDetail((prior) =>
          prior?.entry.id === entry.id ? { ...prior, preview, optionId, versionChanged } : prior,
        );
        return;
      }

      const registerProgressId = progress.start({ phase: 'register' });
      operation = {
        kind: 'registration',
        progressId: registerProgressId,
        entryId: entry.id,
        checking: false,
      };
      pending.current = operation;
      const { inspectionId, revision } = preview;
      const original = { uncertainRevision: revision, error: unknownRegistration };
      registrationFeedback.current.set(entry.id, original);
      try {
        const result = await bridge.request({
          method: 'settings.plugins.install',
          ...scope,
          inspectionId,
          progressId: registerProgressId,
        });
        const plugin =
          result &&
          'kind' in result &&
          result.kind === 'settings.plugins.list' &&
          'plugins' in result
            ? result.plugins.find(
                (plugin) => plugin.marketplaceEntryId === entry.id && plugin.revision === revision,
              )
            : undefined;
        if (!plugin) throw Error('plugin_install_result_unavailable');
        if (current()) installedResult(entry, plugin);
        else if (registrationFeedback.current.get(entry.id) === original)
          registrationFeedback.current.delete(entry.id);
      } catch (cause) {
        if (!current()) return;
        progress.checking(registerProgressId);
        await verifyInstall(entry, revision, cause);
      }
    } catch (cause) {
      if (stillPending())
        setDetail((prior) =>
          prior?.entry.id === entry.id
            ? { ...prior, error: marketplaceError(cause, pluginError(cause, 'inspect')) }
            : prior,
        );
    } finally {
      progress.finish(operation.progressId);
      if (pending.current === operation) {
        pending.current = undefined;
        if (active.current) setWorking(false);
      }
    }
  }

  function openEntry(entry: Entry, trigger: HTMLButtonElement, startInstall = false) {
    const feedback = registrationFeedback.current.get(entry.id);
    const registered = registeredId(entry);
    if (registered && registered === removingPluginId) return;
    detailTrigger.current = trigger;
    const operation = pending.current;
    const registering = operation?.kind === 'registration' && operation.entryId === entry.id;
    const cached = detailCache.current.get(entry);
    const metadata = cached?.profileIdentity === profileIdentity ? cached.metadata : undefined;
    const target: Detail = {
      entry,
      metadata,
      readingComponents: !!profileScope && !metadata && !entry.components,
      ...(registering
        ? { uncertainRevision: operation.checking ? feedback?.uncertainRevision : undefined }
        : feedback),
    };
    setDetail(target);
    if (!profileScope) return;
    const read = ++detailEpoch.current;
    function finish(loaded?: NativeMarketplaceDetail, manifestError?: string) {
      if (!profileCurrent() || detailEpoch.current !== read) return;
      if (loaded) detailCache.current.set(entry, { profileIdentity, metadata: loaded });
      setDetail((prior) =>
        prior?.entry.id === entry.id
          ? {
              ...prior,
              metadata: loaded ?? prior.metadata,
              readingComponents: false,
              manifestError,
            }
          : prior,
      );
    }
    void bridge
      .request({
        method: 'settings.plugins.marketplace.describe',
        ...profileScope,
        entryId: entry.id,
      })
      .then((result) => {
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'settings.plugins.marketplace.detail' ||
          !('detail' in result) ||
          result.detail.entryId !== entry.id
        )
          return finish();
        finish(result.detail);
      })
      .catch((cause: unknown) => {
        const code = marketplaceErrorCode(cause);
        const manifestError =
          code === 'plugin_manifest_missing' ||
          code === 'plugin_manifest_invalid' ||
          code === 'plugin_schema_unsupported';
        finish(undefined, manifestError ? pluginError(cause, 'inspect') : undefined);
      });
    if (startInstall && (target.uncertainRevision || (!registered && entryAllowsInstall(entry))))
      void install(target);
  }

  if (!scope || !profileScope) return null;
  const failure = snapshot?.failures.find(({ sourceId }) => sourceId === query.sourceId);
  const sourceFailure =
    sourceError && sourceError.request.sourceId === query.sourceId
      ? sourceError.message
      : failure && marketplaceError(failure, '暂时无法读取市场源，请重试。');
  const detailSource =
    detail && snapshot?.sources.find(({ id }) => id === detail.entry.sourceId)?.name;
  const detailCategory = detail?.entry.category;
  const detailCategoryTitle =
    detail && usesMarketplaceWorkGroups(detail.entry.sourceId)
      ? marketplaceWorkTitle(detail.entry)
      : detailCategory && detailCategory !== '未分类'
        ? (categoryTitles.get(detailCategory) ?? detailCategory)
        : undefined;
  const installedByEntry = new Map(
    installed?.flatMap((plugin) =>
      plugin.marketplaceEntryId ? [[plugin.marketplaceEntryId, plugin.pluginId]] : [],
    ) ?? [],
  );
  const installedById = new Map(installed?.map((plugin) => [plugin.pluginId, plugin]));
  function registeredId(entry: Entry) {
    return (
      installedByEntry.get(entry.id) ??
      (!installed || (entry.installedPluginId && installedById.has(entry.installedPluginId))
        ? entry.installedPluginId
        : undefined)
    );
  }
  const detailPluginId =
    detail && !detail.uncertainRevision ? registeredId(detail.entry) : undefined;
  const detailInstalled = detailPluginId ? installedById.get(detailPluginId) : undefined;
  const preview = detail?.preview;
  const inspectedPlugin = preview ?? detailInstalled;
  const listed = detail?.metadata?.components ?? detail?.entry.components;
  const hasListedComponents = listed && (listed.mcp.length > 0 || listed.skills.length > 0);
  const currentOperation = pending.current;
  const detailBusy = working && currentOperation?.entryId === detail?.entry.id;
  const detailProgress = detailBusy ? progress.progress : undefined;
  const detailPublisher = inspectedPlugin?.manifest.author?.name ?? detail?.metadata?.author;
  const description =
    inspectedPlugin?.manifest.description ??
    detail?.metadata?.description ??
    detail?.entry.description;
  const publicSkill = detail && isPublicSkillEntry(detail.entry);
  const selectedOption =
    detail?.optionId ?? preview?.marketplaceOptionId ?? soleInstallOption(preview);
  const installOptions = preview?.marketplaceOptions;
  const needsInstallOption = !!installOptions && !selectedOption;
  const unavailablePreview = preview?.marketplaceInstallable === false && !installOptions;
  const installUnavailable =
    unavailablePreview ||
    (installOptions && !installOptions.some(({ status }) => status === 'ready'));
  const unsupportedSkill = detail && unsupportedMarketplaceSkill(detail.entry, listed);
  const detailError = detail?.error ?? detail?.manifestError;
  const canInstall =
    !installUnavailable &&
    !detail?.manifestError &&
    detail?.entry.compatibility !== 'unsupported' &&
    !unsupportedSkill;
  const issues = pluginComponentIssues(inspectedPlugin?.diagnostics ?? []);
  const skippedMcp = issues.some(
    ({ kind, component }) =>
      kind === 'mcp' && !inspectedPlugin?.mcp.some(({ name }) => name === component),
  );
  const skippedSkills = issues.some(({ kind }) => kind === 'skill');
  const previewCompatibility = preview?.marketplaceOptions
    ? preview.marketplaceOptions.every(({ status }) => status !== 'ready')
      ? 'unsupported'
      : preview.marketplaceOptions.some(({ status }) => status !== 'ready')
        ? 'partial'
        : 'compatible'
    : unavailablePreview
      ? 'unsupported'
      : issues.length || preview?.mcp.some(({ available }) => !available)
        ? 'partial'
        : 'compatible';
  return (
    <div className="kite-storefront-scroll utility-page-scrollbar" ref={viewport}>
      <section
        className="kite-plugin-storefront kite-marketplace utility-page-content"
        aria-label="插件"
        data-list-loading={loadingList || undefined}
      >
        <div className="kite-marketplace-controls utility-page-top" ref={controls}>
          <header className="utility-page-heading">
            <h1>插件</h1>
            <Button
              ref={sourceTrigger}
              type="button"
              className="primary"
              size="default"
              disabled={working || !!removingPluginId}
              aria-haspopup="dialog"
              onClick={() => setAddPluginOpen(true)}
            >
              <StoreIcon name="Plus" size={16} />
              添加插件
            </Button>
          </header>
          <div className="utility-page-toolbar">
            <fieldset className="utility-page-filters">
              <legend className="sr-only">市场来源</legend>
              {activeSources.map(({ id, name }) => (
                <Button
                  key={id}
                  type="button"
                  variant="plain"
                  aria-pressed={query.sourceId === id}
                  onClick={() => {
                    if (id === query.sourceId) return;
                    setQuery({ sourceId: id });
                  }}
                >
                  {name}
                </Button>
              ))}
            </fieldset>
            {selectedSource && (
              <label className="kite-marketplace-search utility-page-search" htmlFor={searchId}>
                <span className="sr-only">搜索</span>
                <SettingsNavigationIcon name="webSearch" />
                <Input
                  id={searchId}
                  ref={search}
                  type="search"
                  placeholder={`搜索 ${selectedSource.name}`}
                  value={query.search ?? ''}
                  maxLength={250}
                  onChange={(event) => {
                    const search = event.currentTarget.value;
                    setQuery((prior) => ({ ...prior, search }));
                  }}
                />
              </label>
            )}
          </div>
          {selectedSource && query.sourceId === 'skills-sh' && (
            <fieldset className="kite-marketplace-topics utility-page-filters">
              <legend>按主题搜索</legend>
              {marketplaceSkillTopics.map(([label, term]) => (
                <Button
                  key={term}
                  type="button"
                  variant="plain"
                  aria-pressed={searchTerm === term}
                  onClick={() => setQuery({ sourceId: 'skills-sh', search: term })}
                >
                  {label}
                </Button>
              ))}
            </fieldset>
          )}
        </div>
        <div className="kite-marketplace-list">
          {installedError && (
            <p className="kite-marketplace-error" role="alert">
              暂时无法读取插件安装状态。{' '}
              <Button type="button" variant="ghost" size="sm" onClick={onRetryInstalled}>
                重试
              </Button>
            </p>
          )}
          {readError && (
            <p className="kite-marketplace-error" role="alert">
              {readError}{' '}
              <Button
                ref={retryReadTrigger}
                type="button"
                variant="ghost"
                size="sm"
                aria-busy={reading || undefined}
                aria-disabled={reading || undefined}
                onClick={() => {
                  if (!reading) reload();
                }}
              >
                重试
                {reading && <Spinner aria-hidden="true" />}
              </Button>
            </p>
          )}
          {selectedSource && pageMatchesQuery && sourceFailure && (
            <p className="kite-marketplace-error">
              <span role="status">{`${selectedSource.name}：${sourceFailure}`}</span>{' '}
              <Button
                ref={retrySourceTrigger}
                type="button"
                variant="ghost"
                size="sm"
                aria-disabled={!!sourceAction || (queryPublicSkills && reading) || undefined}
                aria-busy={
                  (queryPublicSkills && reading) ||
                  sourceAction?.sourceId === selectedSource.id ||
                  undefined
                }
                onClick={() => {
                  if (queryPublicSkills) {
                    if (!reading) reload();
                    return;
                  }
                  void refreshSource({
                    method: 'settings.plugins.marketplace.refresh',
                    ...profileScope,
                    sourceId: selectedSource.id,
                  });
                }}
              >
                重试
              </Button>
            </p>
          )}
          <div aria-busy={reading || loadingList || undefined}>
            {noSources && <p className="kite-storefront-empty">暂无可用的市场来源。</p>}
            {selectedSource && !canReadQuery && (
              <p className="kite-storefront-empty">
                {query.sourceId === 'skills-sh'
                  ? '选择一个主题，或输入至少两个字符搜索技能。'
                  : skillSearch
                    ? '输入至少两个字符搜索技能。'
                    : '输入关键词搜索插件。'}
              </p>
            )}
            {selectedSource && pageMatchesQuery && !snapshot.entries.length && !sourceFailure && (
              <p className="kite-storefront-empty">
                {previewPage ? '暂无可预览的插件，可输入关键词搜索。' : '没有匹配的插件。'}
              </p>
            )}
            {selectedSource && pageMatchesQuery && snapshot.entries.length > 0 && (
              <div className="kite-marketplace-result-heading">
                <h3>
                  {previewPage ? '目录预览' : searchLength ? '搜索结果' : selectedSource.name}
                </h3>
                <span>{previewPage ? snapshot.entries.length : snapshot.total}</span>
              </div>
            )}
            <ul className="kite-marketplace-grid" ref={rows}>
              {pageMatchesQuery &&
                groups.map(({ key, title, entries }) => (
                  <Fragment key={key}>
                    {(title !== '未分类' || groups.length > 1) && (
                      <li className="kite-marketplace-source-heading">
                        <h4>{title}</h4>
                      </li>
                    )}
                    {entries.map((entry) => {
                      const pluginId = registeredId(entry);
                      const removing = !!pluginId && pluginId === removingPluginId;
                      const busy = currentOperation?.entryId === entry.id;
                      const feedback = registrationFeedback.current.get(entry.id);
                      const needsCheck = !!feedback?.uncertainRevision;
                      const busyLabel =
                        progress.progress?.phase === 'confirm' ? '正在核对结果' : '正在安装';
                      const status = busy
                        ? busyLabel
                        : needsCheck
                          ? '安装结果待核对'
                          : feedback?.error
                            ? '安装未完成'
                            : undefined;
                      const registered = pluginId ? installedById.get(pluginId) : undefined;
                      const example =
                        registered?.enabled && onTryExample
                          ? trialDraft(registered.pluginId, registered.manifest.name)
                          : undefined;
                      const sourceName =
                        snapshot?.sources.find(({ id }) => id === entry.sourceId)?.name ??
                        entry.sourceId;
                      return (
                        <MarketplaceCard
                          key={entry.id}
                          entry={entry}
                          summary={entry.description || sourceName}
                          installed={!!pluginId}
                          removing={removing}
                          removeDisabled={!registered || working || !!removingPluginId}
                          status={status}
                          busy={busy}
                          installLabel={
                            busy
                              ? busyLabel
                              : needsCheck
                                ? '核对结果'
                                : feedback?.error
                                  ? '重试安装'
                                  : '安装'
                          }
                          installDisabled={
                            !busy &&
                            (working ||
                              !!removingPluginId ||
                              (!needsCheck && !entryAllowsInstall(entry)))
                          }
                          onOpen={(trigger) => openEntry(entry, trigger)}
                          onInstall={(trigger) => openEntry(entry, trigger, !busy)}
                          onRemove={
                            pluginId && !needsCheck && !busy
                              ? () => onRemovePlugin(pluginId)
                              : undefined
                          }
                          onTrial={
                            example && onTryExample ? () => onTryExample(example) : undefined
                          }
                        />
                      );
                    })}
                  </Fragment>
                ))}
            </ul>
            {nextSearchOffset !== undefined && (
              <div className="kite-marketplace-search-end" ref={searchEnd} aria-hidden="true" />
            )}
            {pageMatchesQuery && nextPageError && (
              <p className="kite-marketplace-error" role="alert">
                {nextPageError}{' '}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setNextPageError('')}
                >
                  重试
                </Button>
              </p>
            )}
          </div>
          {loadingList && (
            <div className="kite-marketplace-loading">
              <Spinner
                aria-label={selectedSource ? `正在读取 ${selectedSource.name}` : '正在读取插件目录'}
                size={20}
              />
            </div>
          )}
        </div>
      </section>
      {addPluginOpen && (
        <MarketplaceAddPlugin
          bridge={bridge}
          scope={profileScope}
          onClose={() => setAddPluginOpen(false)}
          onInstalled={(plugin) => {
            onInstalled(plugin);
            setAddPluginOpen(false);
          }}
          onSourceAdded={(result) => {
            setSnapshot((prior) => (prior ? { ...prior, sources: result.sources } : result));
            setAddPluginOpen(false);
            reload();
          }}
          restoreFocus={() => {
            if (!pausedRef.current) sourceTrigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
      <Dialog
        open={!!detail}
        onOpenChange={(open) => {
          if (!open) closeDetail();
        }}
      >
        {detail && (
          <DialogContent
            className="kite-client kite-storefront-dialog kite-storefront-detail kite-marketplace-detail"
            showCloseButton={false}
            {...(description ? {} : { 'aria-describedby': undefined })}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!pausedRef.current)
                (detailTrigger.current?.isConnected
                  ? detailTrigger.current
                  : (marketplaceRow(rows.current, detail.entry.id)?.querySelector('button') ??
                    search.current)
                )?.focus({ preventScroll: true });
            }}
          >
            <header className="kite-storefront-detail-header">
              <PluginIdentity id={detail.entry.id} name={entryName(detail.entry)} />
              <div className="kite-marketplace-title">
                <DialogTitle>{entryName(detail.entry)}</DialogTitle>
                <p>
                  {[...new Set([detailSource, detailCategoryTitle].filter(Boolean))].join(' · ')}
                </p>
              </div>
              <div className="kite-marketplace-primary-action">
                {detailPluginId ? (
                  <Button
                    type="button"
                    variant="default"
                    className="primary"
                    disabled={detailPluginId === removingPluginId}
                    onClick={(event) => {
                      detailEpoch.current++;
                      setDetail(undefined);
                      onOpenSettings(
                        { kind: 'plugin', id: detailPluginId },
                        detailTrigger.current ?? event.currentTarget,
                      );
                    }}
                  >
                    管理插件
                  </Button>
                ) : canInstall || detail.uncertainRevision || detailBusy ? (
                  <Button
                    type="button"
                    variant="default"
                    className="primary"
                    aria-busy={detailBusy || undefined}
                    aria-disabled={working || !!removingPluginId || undefined}
                    disabled={needsInstallOption && !detail.uncertainRevision}
                    onClick={() => {
                      if (!working && !removingPluginId) void install(detail);
                    }}
                  >
                    {detailProgress?.phase === 'confirm'
                      ? '正在核对'
                      : detailBusy
                        ? '安装中'
                        : detail.uncertainRevision
                          ? '核对安装结果'
                          : '安装插件'}
                  </Button>
                ) : null}
              </div>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="关闭"
                title="关闭"
                onClick={closeDetail}
              >
                ×
              </Button>
            </header>
            <div className="kite-storefront-detail-body" aria-busy={detailBusy || undefined}>
              {description && <DialogDescription>{description}</DialogDescription>}
              {!!detail.metadata?.examples?.length && !preview && !detailPluginId && (
                <section className="kite-marketplace-examples">
                  <h3>发布者示例</h3>
                  <ul>
                    {detail.metadata.examples.map((example, index) => (
                      <li key={index}>{example}</li>
                    ))}
                  </ul>
                </section>
              )}
              {!inspectedPlugin &&
                (hasListedComponents || detail.entry.compatibility !== 'unsupported') && (
                  <section
                    className="kite-marketplace-preview"
                    aria-busy={detail.readingComponents || undefined}
                  >
                    <h3>组件预览</h3>
                    {hasListedComponents ? (
                      <>
                        <ComponentGroup kind="mcp" components={listed.mcp} />
                        <ComponentGroup kind="skill" components={listed.skills} />
                      </>
                    ) : (
                      <p>
                        {detail.readingComponents ? '正在读取组件清单…' : '安装时会校验完整清单。'}
                      </p>
                    )}
                    {listed?.partial && hasListedComponents && (
                      <p>当前仅显示已读取的组件，安装时会校验完整清单。</p>
                    )}
                  </section>
                )}
              {inspectedPlugin && (
                <>
                  <ComponentGroup
                    kind="mcp"
                    components={inspectedPlugin.mcp.map((item) => ({
                      name: item.name,
                      status: item.available
                        ? item.registryCredential
                          ? 'configuration'
                          : 'supported'
                        : 'unsupported',
                      description:
                        (!item.available &&
                          issues.find(
                            ({ kind, component }) => kind === 'mcp' && component === item.name,
                          )?.label) ||
                        [
                          item.transport === 'stdio'
                            ? '本地进程'
                            : (item.endpoint ?? item.transport),
                          item.registryCredential && '安装后配置凭据',
                        ]
                          .filter(Boolean)
                          .join(' · '),
                    }))}
                  />
                  {skippedMcp && <p>部分 MCP 配置无法导入。</p>}
                  <ComponentGroup kind="skill" components={inspectedPlugin.skills} />
                  {skippedSkills && <p>部分技能无法导入。</p>}
                </>
              )}
              {unavailablePreview && <p>此插件没有 Kite 可用的 MCP 或技能。</p>}
              {inspectedPlugin?.mcp.some(
                ({ transport, available }) => transport === 'stdio' && available,
              ) && <p>连接后，本地 MCP 以当前系统账户运行，并使用该账户的文件和网络权限。</p>}
              {installOptions && (
                <fieldset className="kite-marketplace-options">
                  <legend>安装方式</legend>
                  {installOptions.map((option) => (
                    <div key={option.id}>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={option.status !== 'ready'}
                        aria-disabled={working || undefined}
                        aria-pressed={selectedOption === option.id}
                        onClick={() => {
                          if (!working) setDetail({ ...detail, optionId: option.id });
                        }}
                      >
                        {optionLabels[option.kind]}
                        {option.credentialRequired && ' · 需要凭据'}
                        {option.configurationRequired && ' · 安装后配置参数'}
                        {option.status === 'needs-config'
                          ? ' · 需要配置'
                          : option.status === 'unsupported'
                            ? ' · 暂不支持'
                            : ''}
                      </Button>
                      {option.reason && optionReasons[option.reason] && (
                        <small>{optionReasons[option.reason]}</small>
                      )}
                    </div>
                  ))}
                </fieldset>
              )}
              <section className="kite-marketplace-info">
                <h3>插件信息</h3>
                <dl className="kite-storefront-detail-metadata">
                  {detailPublisher && (
                    <>
                      <dt>发布者</dt>
                      <dd>{detailPublisher}</dd>
                    </>
                  )}
                  {detail.metadata?.listingUrl && (
                    <>
                      <dt>目录页面</dt>
                      <dd>
                        <a
                          href={detail.metadata.listingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          在 {detailSource} 查看
                        </a>
                      </dd>
                    </>
                  )}
                  {detailSource && (
                    <>
                      <dt>市场源</dt>
                      <dd>{detailSource}</dd>
                    </>
                  )}
                  {inspectedPlugin?.source && (
                    <>
                      <dt>插件来源</dt>
                      <dd>{inspectedPlugin.source}</dd>
                    </>
                  )}
                  <dt>{detailInstalled ? '已安装版本' : '版本'}</dt>
                  <dd>
                    {detailInstalled
                      ? (detailInstalled.manifest.version ?? detailInstalled.revision.slice(0, 12))
                      : (checkedVersion(preview) ??
                        detail.metadata?.version ??
                        detail.entry.version ??
                        preview?.revision.slice(0, 12) ??
                        '未提供')}
                  </dd>
                  {!detailPluginId && (!publicSkill || preview) && (
                    <>
                      <dt>{!preview && hasListedComponents ? '安装前检查' : '兼容性'}</dt>
                      <dd>
                        {preview
                          ? compatibilityLabels[previewCompatibility]
                          : compatibilityLabels[
                              detail.manifestError
                                ? 'unsupported'
                                : (detail.entry.compatibility ?? 'unknown')
                            ]}
                      </dd>
                    </>
                  )}
                </dl>
              </section>
              {!!detail.metadata?.registryVersions?.length && (
                <details className="plugin-disclosure kite-storefront-components">
                  <summary>已发布版本</summary>
                  <ul>
                    {detail.metadata.registryVersions.map((version) => (
                      <li key={version}>{version}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
            <footer className="kite-storefront-detail-footer">
              <div className="kite-storefront-detail-feedback">
                {detailError && <p role="alert">{detailError}</p>}
                {unsupportedSkill && !detailError && !inspectedPlugin && (
                  <p>
                    {unsupportedSkill.reason &&
                    Object.hasOwn(optionReasons, unsupportedSkill.reason)
                      ? optionReasons[unsupportedSkill.reason]
                      : '这个技能的声明暂不支持导入。'}
                  </p>
                )}
                {detailProgress && <NativePluginRegistrationProgress progress={detailProgress} />}
                {working && !detailBusy && !detailPluginId && (
                  <p role="status">另一个插件正在处理，完成后可继续。</p>
                )}
                {!working && canInstall && !detailError && detail.versionChanged && (
                  <p role="status">安装版本有变化，请核对详情后继续。</p>
                )}
                {detailPluginId && <p role="status">已安装。</p>}
              </div>
            </footer>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
export type { NativeMarketplaceBrowseState } from './native-marketplace-catalogue';
