import {
  Button,
  ButtonGroup,
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  FileTreeFileIcon,
  Input,
  PillSelectTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SessionDockTitle,
  Spinner,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { NativeBridge, NativeSelection } from './native-bridge';
import { NativeDisplayCache } from './native-display-cache';
import {
  boundedWorkspaceChanges,
  filterWorkspaceChanges,
  WORKSPACE_FILTER_LIMIT,
  workspaceChangeStatus,
  workspacePathLabel,
} from './native-workspace-change-tree';
import {
  type NativeWorkspaceChange,
  type NativeWorkspaceChangePage,
  type NativeWorkspaceChangePair,
  type NativeWorkspaceChangeRoot,
  type NativeWorkspaceChangeSide,
  type NativeWorkspaceChangeTarget,
  type NativeWorkspaceComparison,
  type NativeWorkspaceGitStatus,
  type NativeWorkspaceReview,
  type NativeWorkspaceReviewRequest,
  WORKSPACE_HISTORY_LIMIT,
  WORKSPACE_HISTORY_PAGE,
} from './workspace-changes-bridge';
import './native-workspace-changes.css';
import {
  type WorkspaceDetailCache,
  workspaceReadError,
  worktreeReadErrors,
} from './native-workspace-change-detail';
import {
  FILE_SEARCH_RESULT_LIMIT,
  WorkspaceChangeBrowser,
  WorkspaceChangeStatusBadge,
} from './native-workspace-change-panels';

type WorkspaceChangesProps = {
  bridge: NativeBridge;
  closeButton?: ReactNode;
  generation: number;
  selection: NativeSelection;
  refreshKey?: string;
  requestedFile?: { path: string };
  fileSelection?: { current: WorkspaceChangeSelection | undefined };
  observation?: WorkspaceChangeObservation;
  related?: {
    pair: NativeWorkspaceChangePair;
    side: NativeWorkspaceChangeSide;
    views: Record<NativeWorkspaceChangeSide, WorkspaceChangeObservation>;
    refresh: () => void;
  };
};

export type WorkspaceChangeSelection = {
  scope: string;
  repositoryIdentity: string | undefined;
  rootRevision?: string;
  comparison: string;
  path?: string;
  expanded: ReadonlySet<string>;
};

/** The visible Git tab owns a bounded read, independent of saved tool receipts. */
function workspaceChangesScope(
  generation: number,
  selection: NativeSelection,
  side?: NativeWorkspaceChangeTarget,
) {
  return JSON.stringify([
    generation,
    selection.viewSelection ?? selection.viewGeneration,
    selection.storeId,
    selection.session.id,
    selection.session.workspaceId,
    ...(side ? [side] : []),
  ]);
}

export function useNativeWorkspaceChangePair({
  bridge,
  generation,
  selection,
  watching,
  refreshKey,
}: {
  bridge: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  watching: boolean;
  refreshKey: string;
}) {
  const scope =
    selection?.workspaceChangePairSupported && workspaceChangesScope(generation, selection);
  const viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  const [state, setState] = useState<{
    bridge: NativeBridge;
    scope: string;
    refreshKey: string;
    pair?: NativeWorkspaceChangePair;
  }>();
  const request = useRef<() => void>(undefined);
  const current =
    !!scope && state?.scope === scope && state.bridge === bridge && state.refreshKey === refreshKey;
  const pair = current ? state.pair : undefined;
  const refresh = useCallback(() => request.current?.(), []);
  useEffect(() => {
    if (!scope || viewSelection === undefined) return;
    let active = true;
    let pending = false;
    let queued = false;
    const update = async () => {
      if (!active || document.visibilityState === 'hidden') return;
      if (pending) {
        queued = true;
        return;
      }
      pending = true;
      try {
        const value = await bridge.request({
          method: 'workspaceChanges.worktrees',
          generation,
          viewSelection,
        });
        if (!active || !value || !('kind' in value) || value.kind !== 'workspaceChanges.worktrees')
          return;
        const responsePair = 'pair' in value ? value.pair : undefined;
        setState((previous) =>
          previous?.bridge === bridge &&
          previous.scope === scope &&
          previous.refreshKey === refreshKey &&
          JSON.stringify(previous.pair) === JSON.stringify(responsePair)
            ? previous
            : { bridge, scope, refreshKey, pair: responsePair },
        );
      } catch {
        if (active)
          setState((previous) => {
            if (
              previous?.bridge !== bridge ||
              previous.scope !== scope ||
              previous.refreshKey !== refreshKey ||
              !previous.pair
            )
              return { bridge, scope, refreshKey };
            const { pair } = previous;
            if (pair.source.state !== 'ready' && pair.worktree.state !== 'ready') return previous;
            const unavailable = (root: NativeWorkspaceChangeRoot): NativeWorkspaceChangeRoot =>
              root.state === 'ready'
                ? { executionRootUri: root.executionRootUri, state: 'unavailable' }
                : root;
            return {
              bridge,
              scope,
              refreshKey,
              pair: {
                ...pair,
                source: unavailable(pair.source),
                worktree: unavailable(pair.worktree),
              },
            };
          });
      } finally {
        pending = false;
        if (queued) {
          queued = false;
          void update();
        }
      }
    };
    request.current = () => void update();
    const focus = request.current;
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    focus();
    return () => {
      active = false;
      request.current = undefined;
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', focus);
    };
  }, [bridge, generation, scope, viewSelection, refreshKey]);
  const previousWatching = useRef(watching);
  useEffect(() => {
    if (!previousWatching.current && watching) refresh();
    previousWatching.current = watching;
  }, [refresh, watching]);
  const observing = !!pair && watching;
  useEffect(() => {
    if (!observing) return;
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [observing, refresh]);
  return { pair, pending: !!scope && !current, refresh };
}

export function NativeWorkspaceChanges(props: WorkspaceChangesProps) {
  const scope = workspaceChangesScope(props.generation, props.selection, props.observation?.target);
  if (props.related)
    return <PairedWorkspaceChanges key={scope} {...props} related={props.related} />;
  return props.observation ? (
    <WorkspaceChangesView
      key={scope}
      {...props}
      scope={scope}
      observation={
        props.observation.scope === scope
          ? props.observation
          : { bridge: props.bridge, loading: true }
      }
    />
  ) : (
    <ObservedWorkspaceChanges key={scope} {...props} scope={scope} />
  );
}

export function NativeWorkspaceChangesPreview({
  bridge,
  generation,
  observation,
  closeButton,
}: {
  bridge: NativeBridge;
  generation: number;
  observation: WorkspaceChangeObservation;
  closeButton?: ReactNode;
}) {
  return (
    <WorkspaceChangesView
      bridge={bridge}
      generation={generation}
      scope={observation.scope ?? ''}
      observation={observation}
      preview
      closeButton={closeButton}
    />
  );
}

function ObservedWorkspaceChanges(props: WorkspaceChangesProps & { scope: string }) {
  const observation = useNativeWorkspaceChangeObservation(props);
  return <WorkspaceChangesView {...props} observation={observation} />;
}

function PairedWorkspaceChanges({
  related,
  ...props
}: WorkspaceChangesProps & {
  related: NonNullable<WorkspaceChangesProps['related']>;
}) {
  const { pair, side, views, refresh } = related;
  const observation = views[side];
  const other = views[side === 'source' ? 'worktree' : 'source'];
  const scope = workspaceChangesScope(props.generation, props.selection, side);
  const status = pair[side].state;
  const sharedPaths = useMemo(() => {
    if (
      observation.requestedComparison?.kind !== 'worktree' ||
      other.requestedComparison?.kind !== 'worktree' ||
      !other.page ||
      comparisonKey(other.page.review?.comparison) !== 'worktree' ||
      other.page.headUnavailable ||
      other.error
    )
      return;
    return new Set(other.page.entries.map(({ path }) => path));
  }, [
    observation.requestedComparison?.kind,
    other.requestedComparison?.kind,
    other.page,
    other.error,
  ]);
  return (
    <WorkspaceChangesView
      key={scope}
      {...props}
      scope={scope}
      observation={status === 'ready' ? observation : { bridge: props.bridge, loading: false }}
      relatedError={status === 'ready' ? undefined : worktreeReadErrors[status]}
      onRetry={() => {
        refresh();
        observation.reload?.();
      }}
      sharedPaths={sharedPaths}
    />
  );
}

type WorkspaceChangeObservation = {
  target?: NativeWorkspaceChangeTarget;
  bridge: NativeBridge;
  scope?: string;
  page?: NativeWorkspaceChangePage;
  error?: string;
  errorComparison?: string;
  reload?: () => void;
  loading: boolean;
  resetId?: string;
  retained?: true;
  requestedComparison?: NativeWorkspaceComparison;
  chooseComparison?: (comparison: NativeWorkspaceComparison) => void;
  loadOlder?: () => void;
  presentation?: WorkspaceChangePresentation;
  detailCache?: WorkspaceDetailCache;
};

export type WorkspaceChangePresentation = {
  selectedPath?: string;
  expanded?: ReadonlySet<string>;
  listAnchor?: { path: string; offset: number };
  layout?: 'split' | 'unified';
  collapsed?: ReadonlySet<string>;
  scrollTop?: number;
};

type CachedWorkspaceChange = {
  page: NativeWorkspaceChangePage;
  review: NativeWorkspaceReviewRequest;
  presentation: WorkspaceChangePresentation;
};

const defaultReview: NativeWorkspaceReviewRequest = {
  comparison: { kind: 'worktree' },
  historyLimit: WORKSPACE_HISTORY_PAGE,
};

function comparisonKey(comparison: NativeWorkspaceComparison = defaultReview.comparison): string {
  if (comparison.kind === 'branch') return `branch:${comparison.ref}`;
  if (comparison.kind === 'commit') return `commit:${comparison.id}`;
  return 'worktree';
}

/** Observe the detailed Git view while its tab is visible. */
export function useNativeWorkspaceChangeObservation({
  bridge,
  generation,
  selection,
  refreshKey = '',
  enabled = true,
  verifiedRoot,
  preview,
  side,
  summaryOnly = false,
}: Pick<WorkspaceChangesProps, 'bridge' | 'generation' | 'refreshKey'> & {
  selection?: NativeSelection;
  enabled?: boolean;
  verifiedRoot?: Pick<NativeWorkspaceGitStatus, 'executionRootUri' | 'executionRootRevision'>;
  preview?: { storeId: string; workspaceId: string; sessionId: string };
  side?: NativeWorkspaceChangeTarget;
  summaryOnly?: boolean;
}): WorkspaceChangeObservation {
  const viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  const storeId = selection?.storeId;
  const sessionId = selection?.session.id;
  const workspaceId = selection?.session.workspaceId;
  const scope = selection && workspaceChangesScope(generation, selection, side);
  const sideRootUri = side ? verifiedRoot?.executionRootUri : undefined;
  const sideRootRevision = side ? verifiedRoot?.executionRootRevision : undefined;
  const cacheKey = selection
    ? JSON.stringify([generation, storeId, workspaceId, sessionId, ...(side ? [side] : [])])
    : preview &&
      JSON.stringify([generation, preview.storeId, preview.workspaceId, preview.sessionId]);
  const cacheOwner = useRef<{
    bridge: NativeBridge;
    cache: NativeDisplayCache<CachedWorkspaceChange>;
  }>(undefined);
  if (cacheOwner.current?.bridge !== bridge)
    cacheOwner.current = { bridge, cache: new NativeDisplayCache() };
  const { cache } = cacheOwner.current;
  const detailCache = useRef<WorkspaceDetailCache['current']>(undefined);
  const cached = cacheKey === undefined ? undefined : cache.get(cacheKey);
  const verifiedCache =
    cached &&
    verifiedRoot?.executionRootRevision !== undefined &&
    cached.page.executionRootUri === verifiedRoot.executionRootUri &&
    cached.page.executionRootRevision === verifiedRoot.executionRootRevision
      ? cached
      : undefined;
  const displayScope =
    scope ??
    (verifiedCache &&
      JSON.stringify([
        generation,
        verifiedCache.page.scope.viewSelection,
        preview?.storeId,
        preview?.sessionId,
        preview?.workspaceId,
      ]));
  const [reviewSelection, setReviewSelection] = useState<
    NativeWorkspaceReviewRequest & { scope?: string }
  >();
  const review =
    reviewSelection?.scope === scope && reviewSelection
      ? reviewSelection
      : (verifiedCache?.review ?? defaultReview);
  const { comparison, historyLimit } = review;
  const readReview = !summaryOnly || comparison.kind !== 'worktree';
  const reviewActions = {
    reload: () => refreshRequest.current?.(),
    requestedComparison: comparison,
    chooseComparison: (target: NativeWorkspaceComparison) =>
      setReviewSelection({ scope, comparison: target, historyLimit }),
    loadOlder: () =>
      setReviewSelection({
        scope,
        comparison,
        historyLimit: Math.min(WORKSPACE_HISTORY_LIMIT, historyLimit + WORKSPACE_HISTORY_PAGE),
      }),
  };
  const [state, setState] = useState<WorkspaceChangeObservation>({
    bridge,
    scope,
    loading: !!scope,
  });
  const refreshRequest = useRef<(() => void) | undefined>(undefined);
  const pauseObservation = useEffectEvent((nextScope?: string) => {
    if (!state.page && !state.error && !state.resetId) return;
    if (nextScope && state.bridge === bridge && state.scope === nextScope && state.page)
      setState({ ...state, retained: true, loading: true, error: undefined });
    else setState({ bridge, scope: nextScope, loading: !!nextScope });
  });
  useEffect(() => {
    if (!scope || cacheKey === undefined || viewSelection === undefined) {
      pauseObservation();
      return;
    }
    if (side && !sideRootRevision) {
      cache.delete(cacheKey);
      detailCache.current = undefined;
      pauseObservation();
      return;
    }
    if (!enabled) {
      pauseObservation(scope);
      return;
    }
    let active = true;
    let pending = false;
    let queued = false;
    let readId: string | undefined;
    let epoch = 0;
    let lastReadStarted = 0;
    let lastReadDuration = 0;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = (page: NativeWorkspaceChangePage) => {
      if (
        !page.repository ||
        page.headUnavailable ||
        page.review?.error ||
        !page.executionRootRevision
      ) {
        cache.delete(cacheKey);
        return;
      }
      const previous = cache.get(cacheKey);
      cache.set(cacheKey, {
        page,
        review: { comparison, historyLimit },
        presentation:
          previous &&
          previous.page.repositoryIdentity === page.repositoryIdentity &&
          previous.page.executionRootUri === page.executionRootUri &&
          previous.page.executionRootRevision === page.executionRootRevision
            ? comparisonKey(previous.review.comparison) === comparisonKey(comparison)
              ? previous.presentation
              : { layout: previous.presentation.layout, collapsed: previous.presentation.collapsed }
            : {},
      });
    };
    const close = () => {
      if (readId)
        void bridge
          .request({ method: 'workspaceChanges.close', generation, readId, ...(side && { side }) })
          .catch(() => {});
      readId = undefined;
    };
    const schedule = (delay = 150) => {
      queued = true;
      if (delay === 0) {
        failures = 0;
        clearTimeout(timer);
        timer = undefined;
      }
      // One in-flight observation and at most one successor: write bursts cannot
      // repeatedly cancel Git work or starve the panel. Hidden windows do no I/O.
      if (!active || pending || timer || document.visibilityState === 'hidden') return;
      // Native Git observations are not cheap: cap automatic reads to 1 Hz,
      // with a larger cool-down when the previous repository read was slow.
      const wait =
        delay === 0
          ? 0
          : Math.max(
              delay,
              lastReadStarted +
                Math.min(10_000, Math.max(1_000, lastReadDuration * 4)) -
                Date.now(),
            );
      timer = setTimeout(() => {
        timer = undefined;
        void read();
      }, wait);
    };
    const read = async () => {
      if (!active || document.visibilityState === 'hidden') return;
      queued = false;
      pending = true;
      const ownEpoch = ++epoch;
      lastReadStarted = Date.now();
      let nextDelay = 500;
      const ownReadId = crypto.randomUUID();
      readId = ownReadId;
      setState((previous) => ({
        ...(previous.bridge === bridge && previous.scope === scope ? previous : {}),
        bridge,
        scope,
        loading: true,
      }));
      try {
        const knownPage = cache.get(cacheKey)?.page;
        const value = await bridge.request({
          method: 'workspaceChanges.list',
          generation,
          viewSelection,
          readId: ownReadId,
          ...(side && { side }),
          ...(knownPage?.observationBinding && { knownReadId: knownPage.readId }),
          ...(readReview && { review: { comparison, historyLimit } }),
        });
        if (!active || ownEpoch !== epoch) return;
        if (
          !value ||
          !('readId' in value) ||
          !('kind' in value) ||
          value.kind !== 'workspaceChanges.page' ||
          value.readId !== ownReadId ||
          value.scope.generation !== generation ||
          value.scope.viewSelection !== viewSelection ||
          value.scope.storeId !== storeId ||
          value.scope.sessionId !== sessionId ||
          value.scope.workspaceId !== workspaceId ||
          value.side !== side ||
          (side &&
            (value.executionRootUri !== sideRootUri ||
              value.executionRootRevision !== sideRootRevision)) ||
          (value.repository &&
            comparisonKey(value.review?.comparison) !== comparisonKey(comparison))
        )
          throw Error('workspace_change_identity_mismatch');
        failures = 0;
        // Deferred numbers must fit without reducing the file count already on screen.
        if (value.reusedReadId && knownPage?.readId !== value.reusedReadId)
          throw Error('workspace_change_identity_mismatch');
        const bounded =
          value.reusedReadId && knownPage
            ? { entries: knownPage.entries, truncated: false }
            : boundedWorkspaceChanges(value.entries, value.lineStatsPending);
        const page = {
          ...value,
          totalCount: value.totalCount ?? (value.truncated ? undefined : bounded.entries.length),
          entries: bounded.entries,
          truncated: value.truncated || bounded.truncated,
        };
        const cachedPage = cache.get(cacheKey)?.page;
        if (!page.lineStatsPending) save(page);
        const publish = (
          previous: WorkspaceChangeObservation,
          next: NativeWorkspaceChangePage,
        ) => ({
          ...previous,
          bridge,
          scope,
          page: next,
          loading: false,
          retained: undefined,
          error: undefined,
          errorComparison: undefined,
        });
        setState((previous) => {
          const current = previous.bridge === bridge && previous.scope === scope;
          const last = (current ? previous.page : undefined) ?? cachedPage;
          if (
            page.lineStatsPending &&
            last?.repository &&
            !last.lineStatsPending &&
            (last.lineTotals || last.entries.some((entry) => entry.lineCounts)) &&
            !last.review?.error &&
            last.repositoryIdentity === page.repositoryIdentity &&
            last.executionRootUri === page.executionRootUri &&
            last.executionRootRevision === page.executionRootRevision &&
            comparisonKey(last.review?.comparison) === comparisonKey(page.review?.comparison)
          ) {
            // Keep the previous counts and list together until their replacements are ready.
            return current && previous.page === last
              ? previous
              : { ...previous, bridge, scope, page: last, loading: true, retained: true };
          }
          return publish(previous, page);
        });
        if (value.lineStatsPending) {
          const stats = await bridge
            .request({
              method: 'workspaceChanges.lineStats',
              generation,
              readId: ownReadId,
              ...(side && { side }),
            })
            .catch((error) => {
              if (side) throw error;
              return undefined;
            });
          if (!active || ownEpoch !== epoch) return;
          const verified =
            stats &&
            'kind' in stats &&
            stats.kind === 'workspaceChanges.lineStats' &&
            'readId' in stats &&
            stats.readId === ownReadId
              ? stats
              : undefined;
          const complete = {
            ...page,
            lineStatsPending: undefined,
            lineTotals: verified?.lineTotals,
            entries: verified
              ? page.entries.map((entry) => {
                  const counts = verified.lineCounts[entry.changeId];
                  return counts ? { ...entry, lineCounts: counts } : entry;
                })
              : page.entries,
          };
          if (verified && (verified.lineTotals || !cache.get(cacheKey)?.page.lineTotals))
            save(complete);
          setState((previous) => publish(previous, complete));
        }
      } catch (cause) {
        if (active && ownEpoch === epoch) {
          const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
          if (
            code !== 'invalid_native_request' &&
            !/unsupported|protected|identity_mismatch/.test(code ?? '') &&
            ++failures <= 3
          ) {
            queued = true;
            nextDelay = failures * 3_000;
          }
          if (side) {
            cache.delete(cacheKey);
            detailCache.current = undefined;
          }
          setState((previous) => ({
            ...(side ? { scope, resetId: ownReadId } : previous),
            bridge,
            loading: false,
            error: workspaceReadError(
              cause,
              displayText('activity', 'cannotVerifyWorkspaceChangesReopenChanges'),
            ),
            errorComparison: comparisonKey(comparison),
          }));
        }
      } finally {
        if (active && ownEpoch === epoch) {
          pending = false;
          lastReadDuration = Date.now() - lastReadStarted;
          if (queued) schedule(nextDelay);
        }
      }
    };
    const focus = () => {
      if (!pending) schedule(0);
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') {
        clearTimeout(timer);
        timer = undefined;
        ++epoch;
        pending = false;
        queued = true;
        close();
        setState((previous) => ({ ...previous, loading: true }));
      } else schedule(0);
    };
    const unwatch = bridge.watch((event) => {
      if (
        event.kind !== 'workspaceChanges.changed' ||
        event.readId !== readId ||
        event.generation !== generation ||
        event.scope.generation !== generation ||
        event.scope.viewSelection !== viewSelection ||
        event.scope.storeId !== storeId ||
        event.scope.sessionId !== sessionId ||
        event.scope.workspaceId !== workspaceId
      )
        return;
      if (event.reset) {
        ++epoch;
        pending = false;
        close();
        cache.delete(cacheKey);
        detailCache.current = undefined;
        setState({ bridge, scope, loading: true, resetId: event.readId });
        schedule(0);
        return;
      }
      schedule();
    });
    refreshRequest.current = schedule;
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visibility);
    schedule(0);
    return () => {
      active = false;
      ++epoch;
      clearTimeout(timer);
      refreshRequest.current = undefined;
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', visibility);
      unwatch();
      close();
    };
  }, [
    bridge,
    enabled,
    generation,
    viewSelection,
    storeId,
    sessionId,
    workspaceId,
    scope,
    side,
    sideRootUri,
    sideRootRevision,
    comparison,
    historyLimit,
    readReview,
    cache,
    cacheKey,
  ]);
  const previousRefreshKey = useRef(refreshKey);
  useEffect(() => {
    if (previousRefreshKey.current === refreshKey) return;
    previousRefreshKey.current = refreshKey;
    refreshRequest.current?.();
  }, [refreshKey]);
  if (side && !sideRootRevision)
    return { bridge, scope: displayScope, loading: false, ...reviewActions };
  if (state.bridge !== bridge || state.scope !== scope || (!state.page && !state.resetId))
    return {
      ...(state.bridge === bridge && state.scope === scope
        ? state
        : { bridge, scope, loading: !!scope }),
      scope: displayScope,
      loading: preview && !selection ? true : state.scope === scope ? state.loading : !!scope,
      page: verifiedCache?.page,
      retained: verifiedCache ? (true as const) : undefined,
      presentation: verifiedCache?.presentation,
      detailCache,
      ...reviewActions,
    };
  if (
    (state.retained && verifiedRoot?.executionRootRevision === undefined) ||
    (verifiedRoot?.executionRootRevision !== undefined &&
      state.page?.executionRootRevision !== undefined &&
      (state.page.executionRootUri !== verifiedRoot.executionRootUri ||
        state.page.executionRootRevision !== verifiedRoot.executionRootRevision))
  )
    return { ...state, page: undefined, ...reviewActions };
  return { ...state, presentation: verifiedCache?.presentation, detailCache, ...reviewActions };
}

const reviewErrors: Record<NonNullable<NativeWorkspaceReview['error']>, string> = {
  get branch_unavailable() {
    return displayText('activity', 'branchUnavailableSelectAnother');
  },
  get no_common_base() {
    return displayText('activity', 'noReadableCommonCommitWithHead');
  },
  get commit_unavailable() {
    return displayText('activity', 'commitNoLongerInHistorySelectAgain');
  },
  get comparison_unavailable() {
    return displayText('activity', 'cannotLoadDiffChangeRangeOrReopen');
  },
};

function workspaceComparisonResult(current: WorkspaceChangeObservation) {
  const comparison = current.requestedComparison ?? defaultReview.comparison;
  const review = current.page?.review;
  const comparisonCurrent = comparisonKey(review?.comparison) === comparisonKey(comparison);
  const page = comparisonCurrent ? current.page : undefined;
  const requestError =
    current.errorComparison === comparisonKey(comparison) ? current.error : undefined;
  const message =
    requestError ??
    (page?.headUnavailable
      ? displayText('activity', 'noCommitsOnThisBranch')
      : page?.review?.error && reviewErrors[page.review.error]);
  return { comparison, review, comparisonCurrent, page, requestError, message };
}

/** Present the checkout and the totals for the same accepted comparison as the file list. */
export function workspaceChangeSummary(
  current: WorkspaceChangeObservation,
  workspaceGit: NativeWorkspaceGitStatus | undefined,
  visible: boolean,
) {
  const { comparison, page, message } = workspaceComparisonResult(current);
  const checkout = workspaceGit?.branch || workspaceGit?.detached ? workspaceGit : current.page;
  const branch =
    checkout?.branch ?? (checkout?.detached ? displayText('activity', 'detachedHead') : undefined);
  if (comparison.kind === 'worktree' && (!visible || (!current.page && !message))) {
    const changes = workspaceGit && {
      ...workspaceGit,
      branch,
      count: workspaceGit.totalCount ?? (workspaceGit.truncated ? undefined : workspaceGit.count),
    };
    return {
      changes,
      changesError: workspaceGit?.stale,
      changesPending:
        changes?.repository && changes.count === undefined && !changes.truncated && !changes.stale,
    };
  }
  if (page?.repository === false) return {};
  if (page?.repository && (!message || page.entries.length > 0)) {
    return {
      changes: {
        repository: true,
        branch,
        count: page.totalCount,
        truncated: page.truncated,
        lineTotals: page.lineTotals,
      },
    };
  }
  if (current.page?.repository || workspaceGit?.repository) {
    return {
      changes: { repository: true, branch, truncated: false },
      changesPending: visible && !message,
      changesError: !visible || !!message,
    };
  }
  return {};
}

function comparisonLabel(comparison: NativeWorkspaceComparison, baseName?: string) {
  if (comparison.kind === 'branch') return displayText('activity', 'allChanges', [baseName]);
  if (comparison.kind === 'commit')
    return displayText('activity', 'workspaceChangesCommit', [comparison.id.slice(0, 8)]);
  return displayText('activity', 'uncommittedChanges');
}

function WorkspaceComparisonMenu({
  comparison,
  review,
  preferredBaseRef,
  choose,
}: {
  comparison: NativeWorkspaceComparison;
  review?: NativeWorkspaceReview;
  preferredBaseRef?: string;
  choose: (comparison: NativeWorkspaceComparison) => void;
}) {
  const uiText = useTranslation('activity');

  const branches = review?.branches ?? [];
  const requestedRef = comparison.kind === 'branch' ? comparison.ref : preferredBaseRef;
  const base =
    branches.find(({ ref }) => ref === requestedRef) ??
    (comparison.kind === 'branch'
      ? { ref: comparison.ref, name: comparison.ref.replace(/^refs\/(heads|remotes)\//, '') }
      : (branches.find(({ ref }) => ref === 'refs/heads/main') ??
        branches.find(({ ref }) => ref === 'refs/remotes/origin/main') ??
        branches.find(({ ref }) => ref === 'refs/heads/master') ??
        branches[0]));
  const label = comparisonLabel(comparison, base?.name);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <PillSelectTrigger
          className="workspace-change-range"
          title={label}
          aria-label={uiText('changeRange', [label])}
        >
          {label}
        </PillSelectTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="workspace-change-comparison-menu">
        <DropdownMenuRadioGroup
          aria-label={uiText('workspaceScope')}
          value={comparison.kind}
          onValueChange={(kind) => {
            if (kind === 'worktree') choose({ kind: 'worktree' });
            else if (base) choose({ kind: 'branch', ref: base.ref });
          }}
        >
          <DropdownMenuRadioItem
            value="branch"
            indicatorPosition="end"
            showIndicator={comparison.kind === 'branch'}
            disabled={!base}
          >
            <span className="shrink-0">{uiText('workspaceChangesAllChanges')}</span>
            {base && (
              <span className="workspace-change-comparison-value" title={base.name}>
                {uiText('relativeTo')} {base.name}
              </span>
            )}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="worktree" indicatorPosition="end">
            {uiText('uncommittedChanges')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            className="workspace-change-compare-trigger"
            disabled={!branches.length}
          >
            <span className="shrink-0">{uiText('comparisonBase')}</span>
            {base && (
              <span className="workspace-change-comparison-value" title={base.name}>
                {base.name}
              </span>
            )}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="workspace-change-submenu">
            <div data-slot="selection-menu-viewport">
              <DropdownMenuLabel>{uiText('chooseComparisonBranch')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                aria-label={uiText('compareBranch')}
                value={base?.ref ?? ''}
                onValueChange={(ref) => choose({ kind: 'branch', ref })}
              >
                {branches.map(({ ref, name }) => (
                  <DropdownMenuRadioItem key={ref} value={ref} title={ref} indicatorPosition="end">
                    <span className="min-w-0 truncate">{name}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {review?.branchesTruncated && (
                <DropdownMenuLabel>{uiText('loadedBranchesOnly')}</DropdownMenuLabel>
              )}
            </div>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkspaceChangePicker({
  entries,
  inputRef,
  onSelect,
}: {
  entries: readonly NativeWorkspaceChange[];
  inputRef: RefObject<HTMLInputElement | null>;
  onSelect: (path: string) => void;
}) {
  const uiText = useTranslation('activity');

  const [query, setQuery] = useState('');
  const results = useMemo(() => filterWorkspaceChanges(entries, query), [entries, query]);
  return (
    <Command label={uiText('searchFileNamesOrPaths')} shouldFilter={false} vimBindings={false}>
      <div className="workspace-change-search-field">
        <CommandInput
          asChild
          ref={inputRef}
          value={query}
          maxLength={WORKSPACE_FILTER_LIMIT}
          placeholder={uiText('searchFileNamesOrPaths')}
          onInput={(event) => setQuery(event.currentTarget.value.slice(0, WORKSPACE_FILTER_LIMIT))}
        >
          <Input />
        </CommandInput>
      </div>
      <CommandList className="workspace-change-search-results" label={uiText('changedFileResults')}>
        {results.slice(0, FILE_SEARCH_RESULT_LIMIT).map((entry) => {
          const slash = entry.path.lastIndexOf('/');
          const name = workspacePathLabel(entry.path.slice(slash + 1));
          const directory = slash < 0 ? '' : workspacePathLabel(entry.path.slice(0, slash));
          const path = workspacePathLabel(entry.path);
          return (
            <CommandItem
              key={entry.changeId}
              value={entry.changeId}
              title={path}
              aria-label={`${path}，${workspaceChangeStatus(entry)}`}
              onSelect={() => onSelect(entry.path)}
            >
              <FileTreeFileIcon path={entry.path} />
              <span className="workspace-change-result-label">
                <span>{name}</span>
                {directory && (
                  <span className="workspace-change-result-directory">{directory}</span>
                )}
              </span>
              <WorkspaceChangeStatusBadge entry={entry} />
            </CommandItem>
          );
        })}
      </CommandList>
      {results.length > FILE_SEARCH_RESULT_LIMIT && (
        <p className="workspace-change-no-match">
          {uiText('showingFirst')}
          {FILE_SEARCH_RESULT_LIMIT} {uiText('itemsTypeMoreToNarrowResults')}
        </p>
      )}
      {!results.length && (
        <p className="workspace-change-no-match" role="status">
          {query.trim() ? uiText('noMatchingChangedFiles') : uiText('noChangedFilesInScope')}
        </p>
      )}
    </Command>
  );
}

function WorkspaceChangeTools({
  layout,
  setLayout,
  entries,
  onSelectPath,
  searchDisabled,
}: {
  layout: 'split' | 'unified';
  setLayout: (layout: 'split' | 'unified') => void;
  entries: readonly NativeWorkspaceChange[];
  onSelectPath: (path: string) => void;
  searchDisabled: boolean;
}) {
  const uiText = useTranslation('activity');

  const [searchOpen, setSearchOpen] = useState(false);
  const tools = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const portal =
    tools.current?.closest<HTMLElement>('.kite-client') ??
    tools.current?.closest<HTMLElement>('.workspace-changes');
  return (
    <div className="workspace-change-tools" ref={tools}>
      <ButtonGroup className="workspace-change-layout-options" aria-label={uiText('diffLayout')}>
        {(['split', 'unified'] as const).map((option) => {
          const label = option === 'split' ? uiText('split') : uiText('unified');
          return (
            <Button
              key={option}
              size="icon-sm"
              variant={layout === option ? 'secondary' : 'ghost'}
              title={label}
              aria-label={label}
              aria-pressed={layout === option}
              onClick={() => setLayout(option)}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              >
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path
                  d={option === 'split' ? 'M12 4v16M6 9h3m6 0h3M6 13h3m6 0h3' : 'M6 9h12M6 13h12'}
                />
              </svg>
            </Button>
          );
        })}
      </ButtonGroup>
      <Popover open={searchOpen && !searchDisabled} onOpenChange={setSearchOpen}>
        <PopoverTrigger asChild>
          <Button
            size="icon-sm"
            variant={searchOpen ? 'secondary' : 'ghost'}
            aria-label={uiText('searchChangedFiles')}
            title={uiText('searchChangedFiles')}
            disabled={searchDisabled}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m15.5 15.5 4.5 4.5" />
            </svg>
          </Button>
        </PopoverTrigger>
        {searchOpen && !searchDisabled && (
          <PopoverContent
            aria-label={uiText('searchChangedFiles')}
            align="end"
            className="workspace-change-search"
            container={portal}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              searchInput.current?.focus({ preventScroll: true });
            }}
            onEscapeKeyDown={(event) => {
              if (event.isComposing || event.keyCode === 229) event.preventDefault();
            }}
          >
            <WorkspaceChangePicker
              entries={entries}
              inputRef={searchInput}
              onSelect={(path) => {
                onSelectPath(path);
                setSearchOpen(false);
              }}
            />
          </PopoverContent>
        )}
      </Popover>
    </div>
  );
}

function WorkspaceChangesView({
  bridge,
  generation,
  scope,
  fileSelection,
  requestedFile,
  observation: current,
  closeButton,
  preview,
  relatedError,
  onRetry,
  sharedPaths,
}: Omit<WorkspaceChangesProps, 'selection'> & {
  scope: string;
  observation: WorkspaceChangeObservation;
  preview?: boolean;
  relatedError?: string;
  onRetry?: () => void;
  sharedPaths?: ReadonlySet<string>;
}) {
  const uiText = useTranslation('activity');

  const {
    comparison,
    review,
    comparisonCurrent,
    page,
    requestError,
    message: readMessage,
  } = workspaceComparisonResult(current);
  const message = relatedError ?? readMessage;
  const presentation = page ? current.presentation : undefined;
  const comparisonId = comparisonKey(comparison);
  const [selection, setSelection] = useState<WorkspaceChangeSelection | undefined>(() => {
    if (presentation && page?.repositoryIdentity)
      return {
        scope,
        repositoryIdentity: page.repositoryIdentity,
        rootRevision: page.executionRootRevision,
        comparison: comparisonId,
        path: presentation.selectedPath,
        expanded: presentation.expanded ?? new Set(),
      };
    const remembered = fileSelection?.current;
    return remembered?.repositoryIdentity && remembered.scope === scope ? remembered : undefined;
  });
  const selectedFile =
    page &&
    selection?.repositoryIdentity === page.repositoryIdentity &&
    selection?.rootRevision === page.executionRootRevision &&
    selection?.comparison === comparisonId
      ? selection
      : undefined;
  const [reveal, setReveal] = useState<{ path: string }>();
  const [layout, setLayout] = useState<'split' | 'unified'>(() => presentation?.layout ?? 'split');
  const [preferredBaseRef, setPreferredBaseRef] = useState<string>();
  const handledFile = useRef<typeof requestedFile>(undefined);
  const previousReset = useRef(current.resetId);
  useLayoutEffect(() => {
    if (previousReset.current === current.resetId) return;
    previousReset.current = current.resetId;
    setSelection(undefined);
    setReveal(undefined);
    setPreferredBaseRef(undefined);
  }, [current.resetId]);
  const observedPage = current.page;
  const displayPage = useMemo(() => {
    if (!observedPage) return undefined;
    return page ?? { ...observedPage, entries: [], totalCount: undefined, truncated: false };
  }, [observedPage, page]);
  const waitingForComparison = !comparisonCurrent && !requestError;
  function chooseComparison(target: NativeWorkspaceComparison) {
    if (comparisonKey(target) === comparisonKey(comparison)) return;
    if (target.kind === 'branch') setPreferredBaseRef(target.ref);
    else if (comparison.kind === 'branch') setPreferredBaseRef(comparison.ref);
    setSelection(undefined);
    setReveal(undefined);
    current.chooseComparison?.(target);
  }
  function selectPath(path: string, action: 'toggle' | 'locate' | 'open' = 'open') {
    if (!page) return;
    const expanded = new Set(selectedFile?.expanded);
    if (action === 'toggle' && expanded.has(path)) expanded.delete(path);
    else if (action !== 'locate') expanded.add(path);
    setSelection({
      scope,
      repositoryIdentity: page.repositoryIdentity,
      rootRevision: page.executionRootRevision,
      comparison: comparisonId,
      path,
      expanded,
    });
    setReveal(action === 'open' ? { path } : undefined);
  }
  const openRequested = useEffectEvent((path: string) => selectPath(path));
  useLayoutEffect(() => {
    if (!page) return;
    const paths = new Set(page.entries.map((entry) => entry.path));
    if (
      requestedFile &&
      requestedFile !== handledFile.current &&
      !current.retained &&
      !current.loading
    ) {
      handledFile.current = requestedFile;
      if (paths.has(requestedFile.path)) {
        openRequested(requestedFile.path);
        return;
      }
    }
    setSelection((previous) => {
      if (
        !previous ||
        previous.repositoryIdentity !== page.repositoryIdentity ||
        previous.rootRevision !== page.executionRootRevision ||
        previous.comparison !== comparisonId
      )
        return undefined;
      const path = previous.path && paths.has(previous.path) ? previous.path : undefined;
      const expanded = new Set([...previous.expanded].filter((item) => paths.has(item)));
      return previous.path === path && expanded.size === previous.expanded.size
        ? previous
        : { ...previous, path, expanded };
    });
  }, [page, comparisonId, requestedFile, current.retained, current.loading]);
  useLayoutEffect(() => {
    if (fileSelection) fileSelection.current = selection;
  }, [fileSelection, selection]);
  useLayoutEffect(() => {
    if (!presentation) return;
    presentation.selectedPath = selectedFile?.path;
    presentation.expanded = selectedFile?.expanded;
    presentation.layout = layout;
  }, [layout, presentation, selectedFile]);
  return (
    <div
      className="workspace-changes"
      aria-busy={(current.loading && !page && !message) || undefined}
      inert={preview || undefined}
    >
      <header className={`workspace-changes-toolbar${closeButton ? ' session-dock-heading' : ''}`}>
        {closeButton && <SessionDockTitle kind="changes" />}
        {!relatedError && (
          <WorkspaceComparisonMenu
            comparison={comparison}
            review={review}
            preferredBaseRef={preferredBaseRef}
            choose={chooseComparison}
          />
        )}
        <div className="workspace-changes-toolbar-actions">
          {displayPage?.repository && (
            <WorkspaceChangeTools
              layout={layout}
              setLayout={setLayout}
              entries={displayPage.entries}
              onSelectPath={selectPath}
              searchDisabled={!page}
            />
          )}
          {displayPage?.repository && closeButton && (
            <span className="session-dock-action-divider" aria-hidden="true" />
          )}
          {closeButton}
        </div>
      </header>
      {current.loading && !observedPage && !message && (
        <div
          className="workspace-change-empty"
          role="status"
          aria-label={uiText('loadingWorkspace')}
          aria-busy="true"
        >
          <Spinner aria-hidden="true" size={16} />
        </div>
      )}
      {message && (
        <div className="workspace-change-notice" role="alert">
          {message}
          {requestError && page && uiText('showingPreviousResultsLatestUnconfirmed')}
          {page?.review?.error === 'branch_unavailable' ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => chooseComparison({ kind: 'worktree' })}
            >
              {uiText('viewUncommittedChanges')}
            </Button>
          ) : (
            onRetry &&
            (relatedError || requestError) && (
              <Button variant="ghost" size="sm" onClick={onRetry}>
                {uiText('retry')}
              </Button>
            )
          )}
        </div>
      )}
      {current.page && !current.page.repository && (
        <p className="workspace-change-notice">{uiText('notAGitRepositoryFileToolHistory')}</p>
      )}
      {displayPage?.repository && !displayPage.headUnavailable && (
        <WorkspaceChangeBrowser
          key={displayPage.repositoryIdentity ?? scope}
          bridge={bridge}
          generation={generation}
          page={displayPage}
          selectedPath={selectedFile?.path}
          expanded={selectedFile?.expanded}
          reveal={selectedFile?.path === reveal?.path ? reveal : undefined}
          onSelectPath={selectPath}
          layout={layout}
          refreshing={current.loading || !!current.retained || !comparisonCurrent}
          listFailed={!!message}
          waitingForComparison={waitingForComparison}
          presentation={presentation}
          detailCache={current.detailCache}
          sharedPaths={sharedPaths}
          history={
            review && {
              review,
              comparison,
              choose: chooseComparison,
              pending: current.loading || waitingForComparison,
              loadOlder: current.loadOlder,
            }
          }
        />
      )}
    </div>
  );
}

export { nativeWorktreeChangeError } from './native-workspace-change-detail';
