import {
  Badge,
  Button,
  DockSectionHeading,
  FileDiff,
  FileTree,
  FileTreeFile,
  FileTreeFileIcon,
  FileTreeFolder,
  NativeButton,
  type ResizableGroupHandle,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  Spinner,
  useDockSectionMotion,
} from '@kite-ai/ui/desktop';
import { currentLanguage, displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { NativeBridge } from './native-bridge';
import {
  visibleWorkspaceTreeRows,
  type WorkspaceChangeTreeRow,
  workspaceChangeStatus,
  workspaceChangeTree,
  workspacePathLabel,
} from './native-workspace-change-tree';
import type { WorkspaceChangePresentation } from './native-workspace-changes';
import type {
  NativeWorkspaceChange,
  NativeWorkspaceChangeDetail,
  NativeWorkspaceChangePage,
  NativeWorkspaceChangeRoot,
  NativeWorkspaceChangeTarget,
  NativeWorkspaceComparison,
  NativeWorkspaceLineCounts,
  NativeWorkspaceReview,
} from './workspace-changes-bridge';

const WORKSPACE_CHANGES_NARROW_WIDTH = 620;
const DEFAULT_NAVIGATION_SIZE = { horizontal: 29, vertical: 42 };
const FILE_TREE_ROW_HEIGHT = 32;
const FILE_TREE_PADDING_TOP = 3;
const FILE_TREE_VIRTUAL_THRESHOLD = 128;
export const FILE_SEARCH_RESULT_LIMIT = 200;
const HISTORY_ROW_HEIGHT = 48;
export const worktreeReadErrors: Record<
  Exclude<NativeWorkspaceChangeRoot['state'], 'ready'>,
  string
> = {
  get missing() {
    return displayText('activity', 'worktreeFolderMissing');
  },
  get changed() {
    return displayText('activity', 'worktreeFolderOrGitRegistrationReplaced');
  },
  get unavailable() {
    return displayText('activity', 'worktreeUnreadable');
  },
};
export function nativeWorktreeChangeError(root: NativeWorkspaceChangeRoot | undefined) {
  return root && root.state !== 'ready' ? worktreeReadErrors[root.state] : undefined;
}
export type WorkspaceDetailCache = RefObject<
  { observationId: string; body: NativeWorkspaceChangeDetail } | undefined
>;
const fileTrees = new WeakMap<
  readonly NativeWorkspaceChange[],
  ReturnType<typeof workspaceChangeTree>
>();

function cachedWorkspaceTree(entries: readonly NativeWorkspaceChange[]) {
  const cached = fileTrees.get(entries);
  if (cached) return cached;
  const tree = workspaceChangeTree(entries);
  fileTrees.set(entries, tree);
  return tree;
}

export function workspaceReadError(cause: unknown, fallback: string): string {
  const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
  const known: Record<string, string> = {
    workspace_changes_filters_unsupported: displayText('activity', 'gitFiltersSuchAsLfsMayRun'),
    workspace_changes_attributes_unsupported: displayText(
      'activity',
      'repositoryOrGlobalAttributesPreventSafePreview',
    ),
    workspace_changes_split_index_unsupported: displayText(
      'activity',
      'splitIndexUnsupportedUseLocalGit',
    ),
    workspace_changes_index_too_large: displayText('activity', 'gitIndexTooLargeToLoadUse'),
    workspace_changes_protected_root: displayText(
      'activity',
      'protectedFoldersPreventSafeRepositoryWideReading',
    ),
    workspace_changes_excludes_unsupported: displayText(
      'activity',
      'gitIgnoreFileTooLargeOrUnsafe',
    ),
    workspace_changes_config_unsupported: displayText(
      'activity',
      'gitSettingsPreventSafePreviewUseLocal',
    ),
  };
  if (code?.startsWith('workspace_changes_related_')) {
    const state = code.slice('workspace_changes_related_'.length);
    if (state === 'missing' || state === 'changed' || state === 'unavailable')
      return worktreeReadErrors[state];
  }
  return known[code ?? ''] ?? fallback;
}

function WorkspaceChangeDetail({
  bridge,
  generation,
  entry,
  layout,
  observationId,
  observationBinding,
  side,
  retainedReadId,
  detailCache,
  comparison,
  refreshing,
  listFailed,
  onClose,
}: {
  bridge: NativeBridge;
  generation: number;
  entry: NativeWorkspaceChange;
  layout: 'split' | 'unified';
  observationId: string;
  observationBinding?: true;
  side?: NativeWorkspaceChangeTarget;
  retainedReadId?: string;
  detailCache?: WorkspaceDetailCache;
  comparison?: NativeWorkspaceComparison;
  refreshing: boolean;
  listFailed: boolean;
  onClose: () => void;
}) {
  const uiText = useTranslation('activity');

  const [body, setBody] = useState<NativeWorkspaceChangeDetail | undefined>(() => {
    const known = detailCache?.current;
    return known?.body.changeId === entry.changeId && known.observationId === observationId
      ? known.body
      : undefined;
  });
  const [error, setError] = useState('');
  useEffect(() => {
    // A replaced list lease cancels an in-flight read, but the last verified body
    // remains readable until the successor is available. It is never another path.
    if (refreshing || listFailed) return;
    const known = detailCache?.current;
    if (
      detailCache &&
      known?.body.changeId === entry.changeId &&
      (known.observationId === observationId || known.observationId === retainedReadId)
    ) {
      detailCache.current = { observationId, body: known.body };
      setBody(known.body);
      setError('');
      return;
    }
    const readId = `${observationId}-${crypto.randomUUID()}`;
    let active = true;
    void bridge
      .request({
        method: 'workspaceChanges.detail',
        generation,
        changeId: entry.changeId,
        ...(side && { side }),
        readId,
        ...(observationBinding && { listReadId: observationId }),
      })
      .then((value) => {
        if (!active) return;
        if (
          !value ||
          !('readId' in value) ||
          !('kind' in value) ||
          value.kind !== 'workspaceChanges.detail' ||
          value.readId !== readId ||
          value.changeId !== entry.changeId
        )
          throw Error('workspace_change_identity_mismatch');
        if (detailCache) detailCache.current = { observationId, body: value };
        setError('');
        setBody((previous) =>
          previous?.text === value.text &&
          previous?.reason === value.reason &&
          previous?.truncated === value.truncated
            ? previous
            : value,
        );
      })
      .catch((cause) => {
        if (active)
          setError(
            workspaceReadError(cause, displayText('activity', 'couldNotReadDiffReopenChangesTo')),
          );
      });
    return () => {
      active = false;
      void bridge
        .request({ method: 'workspaceChanges.close', generation, readId, ...(side && { side }) })
        .catch(() => {});
    };
  }, [
    bridge,
    generation,
    entry.changeId,
    observationId,
    observationBinding,
    side,
    retainedReadId,
    detailCache,
    refreshing,
    listFailed,
  ]);
  const separator = entry.path.lastIndexOf('/');
  const pathHint = entry.oldPath ? uiText('originalPath', [entry.path, entry.oldPath]) : entry.path;
  const header = {
    title: (
      <div className="workspace-change-file-heading" title={pathHint}>
        <FileTreeFileIcon path={entry.path} />
        <strong>{workspacePathLabel(entry.path.slice(separator + 1))}</strong>
      </div>
    ),
    action: (
      <Button
        variant="ghost"
        size="icon-xs"
        className="workspace-change-clear"
        aria-label={uiText('closeCurrentDiff')}
        title={uiText('closeCurrentDiff')}
        onClick={onClose}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
        >
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      </Button>
    ),
  };
  const standaloneHeader = (
    <div className="workspace-change-file-bar">
      {header.title}
      {header.action}
    </div>
  );
  if (!body) {
    const unavailable = listFailed ? uiText('couldNotReadDiffReopenChangesTo') : error;
    return (
      <>
        {standaloneHeader}
        {unavailable ? (
          <p className="workspace-change-notice" role="alert">
            {unavailable}
          </p>
        ) : (
          <div
            className="workspace-change-empty"
            role="status"
            aria-label={uiText('loadingCurrentDiff')}
            aria-busy="true"
          >
            <Spinner aria-hidden="true" size={16} />
          </div>
        )}
      </>
    );
  }
  const reasons = {
    binary: uiText('noTextDiffForBinaryFiles'),
    too_large: uiText('fileTooLargeForFullDiffUse'),
    unsupported: uiText('textPreviewUnavailableForThisFileType'),
    unavailable: uiText('diffUnavailableReopenChanges'),
  };
  return (
    <>
      {!body.text && standaloneHeader}
      {error && (
        <p className="workspace-change-notice" role="alert">
          {error} {uiText('showingPreviousContent')}
        </p>
      )}
      <div className="workspace-change-live-body">
        {body.reason && (
          <p className="workspace-change-notice" role="status">
            {reasons[body.reason]}
          </p>
        )}
        {body.truncated && (
          <p className="workspace-change-notice" role="status">
            {uiText('truncatedPreviewSomeChangesHidden')}
          </p>
        )}
        {body.text ? (
          <FileDiff
            path={entry.path}
            scope="workspace"
            layout={layout}
            showLayoutControl={false}
            header={header}
            sides={
              comparison?.kind === 'branch'
                ? { before: uiText('mergeBase'), after: uiText('currentWorkspace') }
                : comparison?.kind === 'commit'
                  ? { before: uiText('beforeCommit'), after: uiText('selectedCommit') }
                  : undefined
            }
            message={{
              id: entry.path,
              role: 'tool',
              text: '',
              settled: true,
              toolResult: { ok: true, stdout: body.text },
            }}
          />
        ) : (
          !body.reason && (
            <p className="workspace-change-notice">
              {uiText('currentFileMatchesHeadStagedChangesMay')}
            </p>
          )
        )}
      </div>
    </>
  );
}

export function WorkspaceChangeStatusBadge({ entry }: { entry: NativeWorkspaceChange }) {
  const indexMarker =
    entry.comparisonStatus ??
    (entry.untracked && entry.indexStatus !== 'D' ? '' : entry.indexStatus.trim());
  const worktreeMarker = entry.comparisonStatus
    ? ''
    : entry.untracked
      ? 'U'
      : entry.worktreeStatus.trim();
  return (
    <Badge
      className="workspace-change-tree-status"
      aria-hidden="true"
      title={workspaceChangeStatus(entry)}
    >
      {indexMarker && <span data-git-status={indexMarker}>{indexMarker}</span>}
      {indexMarker && worktreeMarker && ', '}
      {worktreeMarker && (
        <span data-git-status={entry.untracked ? 'untracked' : worktreeMarker}>
          {worktreeMarker}
        </span>
      )}
    </Badge>
  );
}

function lineCountDescription({ added, removed }: NativeWorkspaceLineCounts) {
  return displayText('activity', 'linesAddedRemoved', [added, removed]);
}

function WorkspaceLineCounts({ counts }: { counts: NativeWorkspaceLineCounts }) {
  return (
    <span className="workspace-change-line-counts" aria-hidden="true">
      <span data-delta="added">+{counts.added}</span>
      <span data-delta="removed">−{counts.removed}</span>
    </span>
  );
}

function WorkspaceNavigationSection({
  className,
  title,
  label = title,
  count,
  open,
  onOpenChange,
  children,
}: {
  className: string;
  title: string;
  label?: string;
  count?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const contentId = useId();
  return (
    <section className={className} aria-label={label}>
      <DockSectionHeading
        title={title}
        open={open}
        onOpenChange={onOpenChange}
        contentId={contentId}
        count={count}
      />
      <div id={contentId} className="workspace-change-section-content" hidden={!open} inert={!open}>
        {children}
      </div>
    </section>
  );
}

function WorkspaceChangeFileTree({
  entries,
  selectedPath,
  onSelectPath,
  presentation,
  sharedPaths,
}: {
  entries: readonly NativeWorkspaceChange[];
  selectedPath?: string;
  onSelectPath: (path: string) => void;
  presentation?: WorkspaceChangePresentation;
  sharedPaths?: ReadonlySet<string>;
}) {
  const uiText = useTranslation('activity');

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => presentation?.collapsed ?? new Set(),
  );
  const [focusedId, setFocusedId] = useState<string>();
  const treeRef = useRef<HTMLDivElement>(null);
  const requestedFocus = useRef<string | undefined>(undefined);
  const tree = useMemo(() => cachedWorkspaceTree(entries), [entries]);
  const rows = useMemo(() => visibleWorkspaceTreeRows(tree.nodes, collapsed), [tree, collapsed]);
  const indexes = useMemo(() => new Map(rows.map(({ node }, index) => [node.id, index])), [rows]);
  const activeIndex =
    indexes.get(focusedId ?? '') ?? indexes.get(`file:${selectedPath ?? ''}`) ?? 0;
  const virtual = entries.length + tree.directoryCount >= FILE_TREE_VIRTUAL_THRESHOLD;
  const getItemKey = useCallback((index: number) => rows[index]?.node.id ?? index, [rows]);
  const virtualizer = useVirtualizer({
    enabled: virtual,
    count: rows.length,
    getScrollElement: () => treeRef.current,
    getItemKey,
    estimateSize: () => FILE_TREE_ROW_HEIGHT,
    initialOffset: presentation?.scrollTop,
    paddingStart: FILE_TREE_PADDING_TOP,
    paddingEnd: 9,
    overscan: 8,
    rangeExtractor(range) {
      const mounted = new Set(defaultRangeExtractor(range));
      mounted.add(activeIndex);
      // Keep the real parent groups of visible and focused rows in the accessibility tree.
      for (const index of mounted) {
        const parent = rows[index]?.node.parentId;
        const parentIndex = parent === undefined ? undefined : indexes.get(parent);
        if (parentIndex !== undefined) mounted.add(parentIndex);
      }
      return [...mounted].sort((left, right) => left - right);
    },
  });
  const virtualItems = virtualizer.getVirtualItems();
  const rowsByParent = new Map<
    string | undefined,
    (WorkspaceChangeTreeRow & { start?: number })[]
  >();
  const mounted = virtual
    ? virtualItems.map(({ index, start }) => ({ ...rows[index]!, start }))
    : rows;
  for (const row of mounted) {
    const parent = row.node.parentId;
    const siblings = rowsByParent.get(parent);
    if (siblings) siblings.push(row);
    else rowsByParent.set(parent, [row]);
  }

  const rowElement = useCallback((id: string) => {
    return Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    ).find((element) => element.dataset.treeId === id);
  }, []);

  const previousRows = useRef(rows);
  useLayoutEffect(() => {
    const previous = previousRows.current;
    previousRows.current = rows;
    if (!virtual || previous === rows || !treeRef.current) return;
    const offset = treeRef.current.scrollTop - FILE_TREE_PADDING_TOP;
    if (offset <= 0) return;
    const previousIndex = Math.floor(offset / FILE_TREE_ROW_HEIGHT);
    const id = previous[previousIndex]?.node.id;
    const currentIndex = id === undefined ? undefined : indexes.get(id);
    if (currentIndex !== undefined && currentIndex !== previousIndex) {
      virtualizer.scrollToOffset(
        offset + FILE_TREE_PADDING_TOP + (currentIndex - previousIndex) * FILE_TREE_ROW_HEIGHT,
      );
    }
  }, [indexes, rows, virtual, virtualizer]);

  const previousSelection = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (previousSelection.current === selectedPath) return;
    previousSelection.current = selectedPath;
    if (selectedPath === undefined) return;
    const id = `file:${selectedPath}`;
    const index = indexes.get(id);
    if (index === undefined) return;
    if (virtual) virtualizer.scrollToIndex(index, { align: 'auto' });
    else rowElement(id)?.scrollIntoView({ block: 'nearest' });
  }, [indexes, rowElement, selectedPath, virtual, virtualizer]);
  useLayoutEffect(() => {
    if (presentation?.scrollTop !== undefined && treeRef.current)
      treeRef.current.scrollTop = presentation.scrollTop;
  }, [presentation]);
  useLayoutEffect(() => {
    if (presentation) presentation.collapsed = collapsed;
  }, [collapsed, presentation]);

  useLayoutEffect(() => {
    const id = requestedFocus.current;
    if (id === undefined) return;
    const element = rowElement(id);
    if (!element) return;
    requestedFocus.current = undefined;
    element.focus({ preventScroll: true });
  });

  function focusRow(index: number) {
    const bounded = Math.max(0, Math.min(index, rows.length - 1));
    const id = rows[bounded]?.node.id;
    if (id === undefined) return;
    const element = rowElement(id);
    if (virtual) virtualizer.scrollToIndex(bounded, { align: 'auto' });
    if (element) {
      element.focus({ preventScroll: true });
      if (!virtual) element.scrollIntoView({ block: 'nearest' });
    } else {
      requestedFocus.current = id;
      setFocusedId(id);
    }
  }

  function setDirectoryOpen(id: string, open: boolean) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
    setFocusedId(id);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const node = rows[activeIndex]?.node;
    if (!node) return;
    if (event.key === 'ArrowDown') focusRow(activeIndex + 1);
    else if (event.key === 'ArrowUp') focusRow(activeIndex - 1);
    else if (event.key === 'Home') focusRow(0);
    else if (event.key === 'End') focusRow(rows.length - 1);
    else if (event.key === 'ArrowRight') {
      if (node.kind !== 'directory') return;
      if (collapsed.has(node.id)) setDirectoryOpen(node.id, true);
      else focusRow(activeIndex + 1);
    } else if (event.key === 'ArrowLeft') {
      const parent = node.parentId === undefined ? undefined : indexes.get(node.parentId);
      if (node.kind === 'directory' && !collapsed.has(node.id)) setDirectoryOpen(node.id, false);
      else if (parent !== undefined) focusRow(parent);
    } else return;
    event.preventDefault();
  }

  function renderTreeRows(parentId?: string): ReactNode {
    return rowsByParent.get(parentId)?.map(({ node, level, position, size, start }) => {
      const rowProps = {
        className: 'workspace-change-tree-row',
        label: node.label,
        'data-tree-id': node.id,
        'data-virtual-row': virtual || undefined,
        style: {
          '--tree-level': Math.min(level - 1, 6),
          ...(start !== undefined && { top: start, height: FILE_TREE_ROW_HEIGHT }),
        } as CSSProperties,
        'aria-level': level,
        'aria-posinset': position,
        'aria-setsize': size,
        tabIndex: node.id === rows[activeIndex]?.node.id ? 0 : -1,
        title: node.title,
        onFocus: () => setFocusedId(node.id),
      };
      if (node.kind === 'directory') {
        return (
          <FileTreeFolder
            key={node.id}
            {...rowProps}
            path={node.title}
            aria-label={node.title}
            open={!collapsed.has(node.id)}
            onOpenChange={(open) => setDirectoryOpen(node.id, open)}
          >
            {renderTreeRows(node.id)}
          </FileTreeFolder>
        );
      }
      const { entry } = node;
      const shared = sharedPaths?.has(entry.path);
      return (
        <FileTreeFile
          key={node.id}
          {...rowProps}
          path={entry.path}
          data-change-id={workspacePathLabel(entry.changeId, 1_024)}
          aria-selected={selectedPath === entry.path}
          aria-label={`${node.title}，${workspaceChangeStatus(entry)}`}
          aria-description={
            [
              shared && uiText('modifiedOnBothSides'),
              entry.lineCounts && lineCountDescription(entry.lineCounts),
            ]
              .filter(Boolean)
              .join('，') || undefined
          }
          onClick={() => onSelectPath(entry.path)}
        >
          <span className="workspace-change-tree-meta">
            {shared && (
              <span className="workspace-change-shared">{uiText('modifiedOnBothSides')}</span>
            )}
            {entry.lineCounts && <WorkspaceLineCounts counts={entry.lineCounts} />}
            <WorkspaceChangeStatusBadge entry={entry} />
          </span>
        </FileTreeFile>
      );
    });
  }

  return (
    <>
      <FileTree
        className="workspace-change-tree scroll-fade-y"
        aria-label={uiText('changedFiles')}
        data-virtual={virtual || undefined}
        ref={treeRef}
        onScroll={(event) => {
          if (presentation) presentation.scrollTop = event.currentTarget.scrollTop;
        }}
        onKeyDown={handleKeyDown}
      >
        {virtual ? (
          <div
            role="none"
            className="workspace-change-tree-virtual-rows"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {renderTreeRows()}
          </div>
        ) : (
          renderTreeRows()
        )}
      </FileTree>
      {tree.simplified && (
        <p className="workspace-change-tree-notice" role="status">
          {uiText('someDirectoriesShowRelativePathsAllLoaded')}
        </p>
      )}
    </>
  );
}

export function WorkspaceChangeBrowser({
  bridge,
  generation,
  page,
  selectedPath,
  onSelectPath,
  layout,
  refreshing,
  listFailed,
  waitingForComparison,
  history,
  presentation,
  detailCache,
  sharedPaths,
}: {
  bridge: NativeBridge;
  generation: number;
  page: NativeWorkspaceChangePage;
  selectedPath?: string;
  onSelectPath: (path: string | undefined) => void;
  layout: 'split' | 'unified';
  refreshing: boolean;
  listFailed: boolean;
  waitingForComparison: boolean;
  history?: Omit<ComponentProps<typeof WorkspaceCommitHistory>, 'open' | 'onOpenChange'>;
  presentation?: WorkspaceChangePresentation;
  detailCache?: WorkspaceDetailCache;
  sharedPaths?: ReadonlySet<string>;
}) {
  const uiText = useTranslation('activity');

  const [filesOpen, setFilesOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [stacked, setStacked] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { animating: navigationAnimating, start: startNavigationMotion } =
    useDockSectionMotion(bodyRef);
  const splitGroup = useRef<ResizableGroupHandle>(null);
  const savedSplitSizes = useRef({ ...DEFAULT_NAVIGATION_SIZE });
  const paneId = useId();
  const diffPaneId = `${paneId}-diff`;
  const navigationPaneId = `${paneId}-navigation`;
  const orientation = stacked ? 'vertical' : 'horizontal';
  const navigationClosed = !filesOpen && (!history || !historyOpen);
  const compactNavigation = stacked && navigationClosed;
  const constrainNavigation = !navigationClosed && !navigationAnimating;
  const { entries, totalCount, truncated } = page;
  const selected = entries.find((entry) => entry.path === selectedPath);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const updateLayout = () => {
      const { width } = body.getBoundingClientRect();
      if (width > 0) setStacked(width <= WORKSPACE_CHANGES_NARROW_WIDTH);
    };
    updateLayout();
    const observer = new ResizeObserver(updateLayout);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!bodyRef.current?.clientWidth) return;
    // A resize through the breakpoint can temporarily clamp the other orientation's size.
    const navigationSize = savedSplitSizes.current[orientation];
    splitGroup.current?.setLayout({
      [diffPaneId]: 100 - navigationSize,
      [navigationPaneId]: navigationSize,
    });
  }, [diffPaneId, navigationPaneId, orientation]);
  function changeNavigationSection(section: 'files' | 'history', open: boolean) {
    startNavigationMotion();
    if (section === 'files') setFilesOpen(open);
    else setHistoryOpen(open);
  }
  return (
    <div
      className="workspace-changes-body"
      ref={bodyRef}
      data-stacked={stacked || undefined}
      data-navigation-animating={navigationAnimating || undefined}
    >
      <ResizablePanelGroup
        className="workspace-changes-layout"
        groupRef={splitGroup}
        orientation={orientation}
        onLayoutChanged={(sizes, { isUserInteraction }) => {
          const navigationSize = sizes[navigationPaneId];
          if (isUserInteraction && navigationSize !== undefined) {
            savedSplitSizes.current[orientation] = navigationSize;
          }
        }}
      >
        <ResizablePanel id={diffPaneId} minSize={stacked ? 160 : 240}>
          <section className="workspace-change-editor" aria-label={uiText('selectedFileDiff')}>
            {selected ? (
              <div className="workspace-change-preview">
                <WorkspaceChangeDetail
                  key={selected.path}
                  bridge={bridge}
                  generation={generation}
                  entry={selected}
                  layout={layout}
                  observationId={page.readId}
                  observationBinding={page.observationBinding}
                  side={page.side}
                  retainedReadId={page.reusedReadId ?? page.retainedReadId}
                  detailCache={detailCache}
                  comparison={page.review?.comparison}
                  refreshing={refreshing}
                  listFailed={listFailed}
                  onClose={() => onSelectPath(undefined)}
                />
              </div>
            ) : waitingForComparison ? (
              <div
                className="workspace-change-empty"
                role="status"
                aria-label={uiText('loadingComparison')}
              >
                <Spinner aria-hidden="true" size={16} />
              </div>
            ) : (
              <div className="workspace-change-empty">
                {!listFailed && (
                  <p>
                    {entries.length
                      ? uiText('selectAFileToViewChanges')
                      : truncated
                        ? uiText('noDisplayableFilesUseLocalGit')
                        : !page.review || page.review.comparison.kind === 'worktree'
                          ? uiText('noStagedUnstagedOrUntrackedFilesFound')
                          : uiText('noChangesInThisRange')}
                  </p>
                )}
              </div>
            )}
          </section>
        </ResizablePanel>
        <ResizableHandle
          aria-label={
            stacked
              ? uiText('resizeDiffAndNavigationHeight')
              : uiText('resizeDiffAndNavigationWidth')
          }
          disabled={compactNavigation || navigationAnimating}
          disableDoubleClick
        />
        <ResizablePanel
          id={navigationPaneId}
          defaultSize={`${DEFAULT_NAVIGATION_SIZE[orientation]}%`}
          minSize={stacked ? 190 : 208}
          data-navigation-collapsed={compactNavigation ? (history ? 'both' : 'files') : undefined}
        >
          <aside className="workspace-change-navigation" aria-label={uiText('changeNavigation')}>
            <ResizablePanelGroup orientation="vertical">
              <ResizablePanel
                defaultSize={history ? '60%' : '100%'}
                minSize={constrainNavigation ? 96 : 0}
                data-section-collapsed={!filesOpen || undefined}
              >
                <WorkspaceNavigationSection
                  className="workspace-change-files"
                  title={uiText('changedFiles')}
                  label={uiText('changedFilesNavigation')}
                  count={
                    totalCount !== undefined &&
                    !waitingForComparison &&
                    !(listFailed && !entries.length)
                      ? uiText('workspaceChangePanelsFiles', [totalCount])
                      : undefined
                  }
                  open={filesOpen}
                  onOpenChange={(open) => changeNavigationSection('files', open)}
                >
                  <WorkspaceChangeFileTree
                    entries={entries}
                    selectedPath={selectedPath}
                    onSelectPath={onSelectPath}
                    presentation={presentation}
                    sharedPaths={sharedPaths}
                  />
                  {truncated && (
                    <p className="workspace-change-tree-notice" role="status">
                      {uiText('listTruncatedUseLocalGitForAll')}
                    </p>
                  )}
                </WorkspaceNavigationSection>
              </ResizablePanel>
              {history && (
                <>
                  <ResizableHandle
                    aria-label={uiText('resizeFileListAndHistoryHeight')}
                    disabled={!filesOpen || !historyOpen || navigationAnimating}
                    disableDoubleClick
                  />
                  <ResizablePanel
                    defaultSize="40%"
                    minSize={constrainNavigation ? 80 : 0}
                    data-section-collapsed={!historyOpen || undefined}
                  >
                    <WorkspaceCommitHistory
                      {...history}
                      open={historyOpen}
                      onOpenChange={(open) => changeNavigationSection('history', open)}
                    />
                  </ResizablePanel>
                </>
              )}
              <div
                className="workspace-change-navigation-spacer"
                data-fill={navigationClosed || undefined}
                aria-hidden="true"
              />
            </ResizablePanelGroup>
          </aside>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

const shortCommitDate = () =>
  new Intl.DateTimeFormat(currentLanguage(), { month: 'short', day: 'numeric' });

function WorkspaceCommitHistory({
  review,
  comparison,
  choose,
  pending,
  loadOlder,
  open,
  onOpenChange,
}: {
  review: NativeWorkspaceReview;
  comparison: NativeWorkspaceComparison;
  choose: (comparison: NativeWorkspaceComparison) => void;
  pending: boolean;
  loadOlder?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const uiText = useTranslation('activity');

  const scroll = useRef<HTMLElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const requested = useRef<number | undefined>(undefined);
  const [focused, setFocused] = useState<number>();
  const virtual = review.commits.length > 16;
  const getItemKey = useCallback((index: number) => review.commits[index]!.id, [review.commits]);
  const list = useVirtualizer({
    enabled: virtual && open,
    count: review.commits.length,
    getScrollElement: () => scroll.current,
    getItemKey,
    estimateSize: () => HISTORY_ROW_HEIGHT,
    overscan: 4,
    rangeExtractor(range) {
      const indexes = defaultRangeExtractor(range);
      if (focused !== undefined && focused < review.commits.length && !indexes.includes(focused))
        indexes.push(focused);
      return indexes.sort((a, b) => a - b);
    },
  });
  const loadNearEnd = useCallback(() => {
    const element = scroll.current;
    const count = review.commits.length;
    if (
      !open ||
      pending ||
      !review.historyHasMore ||
      !loadOlder ||
      requested.current === count ||
      !element ||
      element.scrollTop <= 0 ||
      element.scrollHeight - element.clientHeight - element.scrollTop > HISTORY_ROW_HEIGHT * 2
    )
      return;
    requested.current = count;
    loadOlder();
  }, [loadOlder, open, pending, review.commits.length, review.historyHasMore]);
  useEffect(() => {
    if (
      !open ||
      pending ||
      !review.historyHasMore ||
      !tail.current ||
      typeof IntersectionObserver === 'undefined'
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) loadNearEnd();
      },
      { root: scroll.current, rootMargin: `0px 0px ${HISTORY_ROW_HEIGHT * 2}px 0px` },
    );
    observer.observe(tail.current);
    return () => observer.disconnect();
  }, [loadNearEnd, open, pending, review.historyHasMore]);
  const rows = virtual
    ? list.getVirtualItems().map(({ index, start }) => ({ index, start }))
    : review.commits.map((_, index) => ({ index, start: undefined }));
  return (
    <WorkspaceNavigationSection
      className="workspace-change-history"
      title={uiText('commitHistory')}
      count={`${review.commits.length}${review.historyHasMore || review.historyTruncated ? '+' : ''}`}
      open={open}
      onOpenChange={onOpenChange}
    >
      <section
        className="workspace-change-history-scroll scroll-fade-y"
        ref={scroll}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (
            !pending &&
            element.scrollHeight - element.clientHeight - element.scrollTop > HISTORY_ROW_HEIGHT * 2
          )
            requested.current = undefined;
          loadNearEnd();
        }}
        aria-label={uiText('scrollCommitHistory')}
        aria-busy={(pending && requested.current === review.commits.length) || undefined}
      >
        {!review.commits.length && (
          <p className="workspace-change-no-match">
            {uiText('workspaceChangePanelsNoCommitsOnThisBranch')}
          </p>
        )}
        <ul style={virtual ? { height: list.getTotalSize(), position: 'relative' } : undefined}>
          {rows.map(({ index, start }) => {
            const { id, subject, author, timestamp } = review.commits[index]!;
            const shortId = id.slice(0, 8);
            return (
              <li
                key={id}
                aria-posinset={index + 1}
                aria-setsize={review.commits.length}
                style={
                  start === undefined
                    ? undefined
                    : {
                        position: 'absolute',
                        insetInline: 0,
                        top: start,
                        height: HISTORY_ROW_HEIGHT,
                      }
                }
              >
                <NativeButton
                  type="button"
                  className="workspace-change-commit"
                  aria-pressed={comparison.kind === 'commit' && comparison.id === id}
                  aria-label={uiText('commit', [subject || uiText('noCommitMessage'), shortId])}
                  title={`${subject}\n${id}`}
                  onFocus={() => setFocused(index)}
                  onBlur={() => setFocused(undefined)}
                  onClick={() => choose({ kind: 'commit', id })}
                >
                  <span className="workspace-change-commit-subject">
                    {subject || uiText('noCommitMessage')}
                  </span>
                  <span className="workspace-change-commit-meta">
                    <code>{shortId}</code>
                    <span>{author}</span>
                    <time dateTime={new Date(timestamp).toISOString()}>
                      {shortCommitDate().format(timestamp)}
                    </time>
                  </span>
                </NativeButton>
              </li>
            );
          })}
        </ul>
        {review.historyHasMore && <div ref={tail} aria-hidden="true" />}
        {review.historyTruncated && (
          <p className="workspace-change-tree-notice">{uiText('historyLimitReached')}</p>
        )}
      </section>
    </WorkspaceNavigationSection>
  );
}
