import {
  Badge,
  Button,
  ButtonGroup,
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  DockSectionHeading,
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
  FileDiff,
  FileTree,
  FileTreeFile,
  FileTreeFileIcon,
  FileTreeFolder,
  Input,
  NativeButton,
  PillSelectTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  type ResizableGroupHandle,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  SessionDockTitle,
  Spinner,
  useDockSectionMotion,
} from '@kite-ai/ui/desktop';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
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
  visibleWorkspaceTreeRows,
  WORKSPACE_FILTER_LIMIT,
  type WorkspaceChangeTreeRow,
  workspaceChangeStatus,
  workspaceChangeTree,
  workspacePathLabel,
} from './native-workspace-change-tree';
import {
  type NativeWorkspaceChange,
  type NativeWorkspaceChangeDetail,
  type NativeWorkspaceChangePage,
  type NativeWorkspaceChangePair,
  type NativeWorkspaceChangeRoot,
  type NativeWorkspaceChangeSide,
  type NativeWorkspaceComparison,
  type NativeWorkspaceGitStatus,
  type NativeWorkspaceLineCounts,
  type NativeWorkspaceReview,
  type NativeWorkspaceReviewRequest,
  WORKSPACE_HISTORY_LIMIT,
  WORKSPACE_HISTORY_PAGE,
} from './workspace-changes-bridge';
import './native-workspace-changes.css';

const WORKSPACE_CHANGES_NARROW_WIDTH = 620;
const DEFAULT_NAVIGATION_SIZE = { horizontal: 29, vertical: 42 };
const FILE_TREE_ROW_HEIGHT = 32;
const FILE_TREE_PADDING_TOP = 3;
const FILE_TREE_VIRTUAL_THRESHOLD = 128;
const FILE_SEARCH_RESULT_LIMIT = 200;
const HISTORY_ROW_HEIGHT = 48;
const worktreeReadErrors: Record<Exclude<NativeWorkspaceChangeRoot['state'], 'ready'>, string> = {
  missing: '工作树目录不存在',
  changed: '工作树目录或 Git 登记已更换',
  unavailable: '暂时无法读取工作树',
};
export function nativeWorktreeChangeError(root: NativeWorkspaceChangeRoot | undefined) {
  return root && root.state !== 'ready' ? worktreeReadErrors[root.state] : undefined;
}
type WorkspaceDetailCache = RefObject<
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

function workspaceReadError(cause: unknown, fallback: string): string {
  const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
  const known: Record<string, string> = {
    workspace_changes_filters_unsupported:
      '仓库配置了 Git 内容过滤器（例如 LFS），为避免执行外部程序，此处不读取。请使用本地 Git 工具查看。',
    workspace_changes_attributes_unsupported:
      '仓库或全局属性设置暂不支持安全预览，请使用本地 Git 工具查看。',
    workspace_changes_split_index_unsupported:
      '此仓库使用分离索引，暂不支持预览。请使用本地 Git 工具查看。',
    workspace_changes_index_too_large: 'Git 索引超过读取上限，未加载。请使用本地 Git 工具查看。',
    workspace_changes_protected_root: '仓库范围包含受保护目录，无法安全读取整个仓库。',
    workspace_changes_excludes_unsupported:
      'Git 忽略文件过大或无法安全读取，请使用本地 Git 工具查看。',
    workspace_changes_config_unsupported:
      '当前 Git 配置暂不支持安全预览，请使用本地 Git 工具查看。',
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
  side?: NativeWorkspaceChangeSide;
  retainedReadId?: string;
  detailCache?: WorkspaceDetailCache;
  comparison?: NativeWorkspaceComparison;
  refreshing: boolean;
  listFailed: boolean;
  onClose: () => void;
}) {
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
          setError(workspaceReadError(cause, '无法读取当前差异，请重新打开「变更」重试。'));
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
  const pathHint = entry.oldPath ? `${entry.path}\n原路径 ${entry.oldPath}` : entry.path;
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
        aria-label="关闭当前文件差异"
        title="关闭当前文件差异"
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
    const unavailable = listFailed ? '无法读取当前差异，请重新打开「变更」重试。' : error;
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
            aria-label="正在读取当前差异"
            aria-busy="true"
          >
            <Spinner aria-hidden="true" size={16} />
          </div>
        )}
      </>
    );
  }
  const reasons = {
    binary: '二进制文件不显示文本差异。',
    too_large: '文件过大，未加载完整差异。请在本地 Git 工具中查看。',
    unsupported: '此文件类型或仓库状态不支持文本预览。',
    unavailable: '差异目前不可读，请重新打开「变更」重试。',
  };
  return (
    <>
      {!body.text && standaloneHeader}
      {error && (
        <p className="workspace-change-notice" role="alert">
          {error} 当前显示上次读取的内容。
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
            差异预览已截断，未显示全部改动。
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
                ? { before: '共同基点', after: '当前工作区' }
                : comparison?.kind === 'commit'
                  ? { before: '提交前', after: '所选提交' }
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
              当前文件内容与 HEAD 相同；暂存区仍可能有独立改动。
            </p>
          )
        )}
      </div>
    </>
  );
}

function WorkspaceChangeStatusBadge({ entry }: { entry: NativeWorkspaceChange }) {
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
  return `新增 ${added} 行，删除 ${removed} 行`;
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
            [shared && '两边均有修改', entry.lineCounts && lineCountDescription(entry.lineCounts)]
              .filter(Boolean)
              .join('，') || undefined
          }
          onClick={() => onSelectPath(entry.path)}
        >
          <span className="workspace-change-tree-meta">
            {shared && <span className="workspace-change-shared">两边均有修改</span>}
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
        aria-label="变更文件"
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
          部分目录已简化为相对路径，所有已加载文件仍可筛选和查看。
        </p>
      )}
    </>
  );
}

function WorkspaceChangeBrowser({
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
          <section className="workspace-change-editor" aria-label="选中文件差异">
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
              <div className="workspace-change-empty" role="status" aria-label="正在读取比较结果">
                <Spinner aria-hidden="true" size={16} />
              </div>
            ) : (
              <div className="workspace-change-empty">
                {!listFailed && (
                  <p>
                    {entries.length
                      ? '选择文件查看差异'
                      : truncated
                        ? '未取得可展示文件，请在本地 Git 工具中查看。'
                        : !page.review || page.review.comparison.kind === 'worktree'
                          ? '本次读取未发现已暂存、未暂存或未跟踪文件。'
                          : '当前比较范围没有文件变更。'}
                  </p>
                )}
              </div>
            )}
          </section>
        </ResizablePanel>
        <ResizableHandle
          aria-label={stacked ? '调整差异区和导航区的高度' : '调整差异区和导航区的宽度'}
          disabled={compactNavigation || navigationAnimating}
          disableDoubleClick
        />
        <ResizablePanel
          id={navigationPaneId}
          defaultSize={`${DEFAULT_NAVIGATION_SIZE[orientation]}%`}
          minSize={stacked ? 190 : 208}
          data-navigation-collapsed={compactNavigation ? (history ? 'both' : 'files') : undefined}
        >
          <aside className="workspace-change-navigation" aria-label="变更导航">
            <ResizablePanelGroup orientation="vertical">
              <ResizablePanel
                defaultSize={history ? '60%' : '100%'}
                minSize={constrainNavigation ? 96 : 0}
                data-section-collapsed={!filesOpen || undefined}
              >
                <WorkspaceNavigationSection
                  className="workspace-change-files"
                  title="变更文件"
                  label="变更文件导航"
                  count={
                    totalCount !== undefined &&
                    !waitingForComparison &&
                    !(listFailed && !entries.length)
                      ? `${totalCount} 个文件`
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
                      仓库变更列表已截断；请在本地 Git 工具中查看全部文件。
                    </p>
                  )}
                </WorkspaceNavigationSection>
              </ResizablePanel>
              {history && (
                <>
                  <ResizableHandle
                    aria-label="调整文件列表和提交历史的高度"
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

type WorkspaceChangesProps = {
  bridge: NativeBridge;
  closeButton?: ReactNode;
  generation: number;
  selection: NativeSelection;
  refreshKey?: string;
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
  path: string;
};

/** The visible Git tab owns a bounded read, independent of saved tool receipts. */
function workspaceChangesScope(
  generation: number,
  selection: NativeSelection,
  side?: NativeWorkspaceChangeSide,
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
    pair?: NativeWorkspaceChangePair;
  }>();
  const request = useRef<() => void>(undefined);
  const current = !!scope && state?.scope === scope && state.bridge === bridge;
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
          JSON.stringify(previous.pair) === JSON.stringify(responsePair)
            ? previous
            : { bridge, scope, pair: responsePair },
        );
      } catch {
        if (active)
          setState((previous) => {
            if (previous?.bridge !== bridge || previous.scope !== scope || !previous.pair)
              return { bridge, scope };
            const { pair } = previous;
            if (pair.source.state !== 'ready' && pair.worktree.state !== 'ready') return previous;
            const unavailable = (root: NativeWorkspaceChangeRoot): NativeWorkspaceChangeRoot =>
              root.state === 'ready'
                ? { executionRootUri: root.executionRootUri, state: 'unavailable' }
                : root;
            return {
              bridge,
              scope,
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
  }, [bridge, generation, scope, viewSelection]);
  const previousRefresh = useRef({ refreshKey, watching });
  useEffect(() => {
    const previous = previousRefresh.current;
    previousRefresh.current = { refreshKey, watching };
    if (previous.refreshKey !== refreshKey || (!previous.watching && watching)) refresh();
  }, [refresh, refreshKey, watching]);
  const observing = !!pair && watching;
  useEffect(() => {
    if (!observing) return;
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [observing, refresh]);
  return { pair, pending: !!scope && !current, refresh };
}

export function NativeWorkspaceChanges(props: WorkspaceChangesProps) {
  const scope = workspaceChangesScope(props.generation, props.selection);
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

type WorkspaceChangePresentation = {
  selectedPath?: string;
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
  side?: NativeWorkspaceChangeSide;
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
            ? previous.presentation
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
            error: workspaceReadError(cause, '无法确认工作区变更，请重新打开「变更」重试。'),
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
  branch_unavailable: '所选分支在当前仓库中不可用，请重新选择分支。',
  no_common_base: '当前 HEAD 与所选分支没有可读取的共同提交。',
  commit_unavailable: '当前历史中已找不到该提交，请重新选择。',
  comparison_unavailable: '无法读取这个比较范围的差异，请改选范围或重新打开「变更」。',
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
      ? '当前分支无可用提交'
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
  const branch = checkout?.branch ?? (checkout?.detached ? '分离 HEAD' : undefined);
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
  if (comparison.kind === 'branch') return `全部变更 · ${baseName}`;
  if (comparison.kind === 'commit') return `提交 ${comparison.id.slice(0, 8)}`;
  return '未提交变更';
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
          aria-label={`变更范围：${label}`}
        >
          {label}
        </PillSelectTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="workspace-change-comparison-menu">
        <DropdownMenuRadioGroup
          aria-label="工作区范围"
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
            <span className="shrink-0">全部变更</span>
            {base && (
              <span className="workspace-change-comparison-value" title={base.name}>
                相对 {base.name}
              </span>
            )}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="worktree" indicatorPosition="end">
            未提交变更
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            className="workspace-change-compare-trigger"
            disabled={!branches.length}
          >
            <span className="shrink-0">比较基准</span>
            {base && (
              <span className="workspace-change-comparison-value" title={base.name}>
                {base.name}
              </span>
            )}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="workspace-change-submenu">
            <div data-slot="selection-menu-viewport">
              <DropdownMenuLabel>选择比较分支</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                aria-label="比较分支"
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
                <DropdownMenuLabel>仅显示已加载的分支</DropdownMenuLabel>
              )}
            </div>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const shortCommitDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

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
      title="提交历史"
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
        aria-label="滚动提交历史"
        aria-busy={(pending && requested.current === review.commits.length) || undefined}
      >
        {!review.commits.length && <p className="workspace-change-no-match">当前分支没有提交。</p>}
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
                  aria-label={`${subject || '无提交说明'}，提交 ${shortId}`}
                  title={`${subject}\n${id}`}
                  onFocus={() => setFocused(index)}
                  onBlur={() => setFocused(undefined)}
                  onClick={() => choose({ kind: 'commit', id })}
                >
                  <span className="workspace-change-commit-subject">{subject || '无提交说明'}</span>
                  <span className="workspace-change-commit-meta">
                    <code>{shortId}</code>
                    <span>{author}</span>
                    <time dateTime={new Date(timestamp).toISOString()}>
                      {shortCommitDate.format(timestamp)}
                    </time>
                  </span>
                </NativeButton>
              </li>
            );
          })}
        </ul>
        {review.historyHasMore && <div ref={tail} aria-hidden="true" />}
        {review.historyTruncated && (
          <p className="workspace-change-tree-notice">提交历史已达到读取上限。</p>
        )}
      </section>
    </WorkspaceNavigationSection>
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
  const [query, setQuery] = useState('');
  const results = useMemo(() => filterWorkspaceChanges(entries, query), [entries, query]);
  return (
    <Command label="搜索文件名或路径" shouldFilter={false} vimBindings={false}>
      <div className="workspace-change-search-field">
        <CommandInput
          asChild
          ref={inputRef}
          value={query}
          maxLength={WORKSPACE_FILTER_LIMIT}
          placeholder="搜索文件名或路径"
          onInput={(event) => setQuery(event.currentTarget.value.slice(0, WORKSPACE_FILTER_LIMIT))}
        >
          <Input />
        </CommandInput>
      </div>
      <CommandList className="workspace-change-search-results" label="变更文件搜索结果">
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
          显示前 {FILE_SEARCH_RESULT_LIMIT} 项。继续输入以缩小范围。
        </p>
      )}
      {!results.length && (
        <p className="workspace-change-no-match" role="status">
          {query.trim() ? '没有匹配的变更文件' : '当前范围没有变更文件'}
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
  const [searchOpen, setSearchOpen] = useState(false);
  const tools = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const portal =
    tools.current?.closest<HTMLElement>('.kite-client') ??
    tools.current?.closest<HTMLElement>('.workspace-changes');
  return (
    <div className="workspace-change-tools" ref={tools}>
      <ButtonGroup className="workspace-change-layout-options" aria-label="差异布局">
        {(['split', 'unified'] as const).map((option) => {
          const label = option === 'split' ? '双栏' : '单栏';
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
            aria-label="搜索变更文件"
            title="搜索变更文件"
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
            aria-label="搜索变更文件"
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
  const [selectedFile, setSelectedFile] = useState(() => {
    if (presentation?.selectedPath && page?.repositoryIdentity)
      return {
        scope,
        repositoryIdentity: page.repositoryIdentity,
        path: presentation.selectedPath,
      };
    const remembered = fileSelection?.current;
    return remembered?.repositoryIdentity && remembered.scope === scope ? remembered : undefined;
  });
  const [layout, setLayout] = useState<'split' | 'unified'>(() => presentation?.layout ?? 'split');
  const [preferredBaseRef, setPreferredBaseRef] = useState<string>();
  const selectFirst = useRef(false);
  const previousReset = useRef(current.resetId);
  useLayoutEffect(() => {
    if (previousReset.current === current.resetId) return;
    previousReset.current = current.resetId;
    setSelectedFile(undefined);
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
    selectFirst.current = target.kind !== 'worktree';
    setSelectedFile(undefined);
    current.chooseComparison?.(target);
  }
  useLayoutEffect(() => {
    if (!page || !displayPage) return;
    const { entries } = displayPage;
    if (selectFirst.current) {
      selectFirst.current = false;
      const first = entries[0];
      if (first) {
        setSelectedFile({ scope, repositoryIdentity: page.repositoryIdentity, path: first.path });
        return;
      }
    }
    setSelectedFile((previous) =>
      previous?.repositoryIdentity === page.repositoryIdentity &&
      entries.some((entry) => entry.path === previous?.path)
        ? previous
        : undefined,
    );
  }, [displayPage, page, scope]);
  useLayoutEffect(() => {
    if (fileSelection) fileSelection.current = selectedFile;
  }, [fileSelection, selectedFile]);
  useLayoutEffect(() => {
    if (!presentation) return;
    presentation.selectedPath = selectedFile?.path;
    presentation.layout = layout;
  }, [layout, presentation, selectedFile]);
  function selectPath(path: string | undefined) {
    setSelectedFile(
      path && page ? { scope, repositoryIdentity: page.repositoryIdentity, path } : undefined,
    );
  }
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
          aria-label="正在读取工作区"
          aria-busy="true"
        >
          <Spinner aria-hidden="true" size={16} />
        </div>
      )}
      {message && (
        <div className="workspace-change-notice" role="alert">
          {message}
          {requestError && page && ' 当前显示上次读取的结果，尚未确认最新内容。'}
          {page?.review?.error === 'branch_unavailable' ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => chooseComparison({ kind: 'worktree' })}
            >
              查看未提交变更
            </Button>
          ) : (
            onRetry &&
            (relatedError || requestError) && (
              <Button variant="ghost" size="sm" onClick={onRetry}>
                重试
              </Button>
            )
          )}
        </div>
      )}
      {current.page && !current.page.repository && (
        <p className="workspace-change-notice">
          当前项目不在 Git 仓库中。每次文件工具的历史差异仍可在会话中展开。
        </p>
      )}
      {displayPage?.repository && !displayPage.headUnavailable && (
        <WorkspaceChangeBrowser
          key={displayPage.repositoryIdentity ?? scope}
          bridge={bridge}
          generation={generation}
          page={displayPage}
          selectedPath={
            page && selectedFile?.repositoryIdentity === page.repositoryIdentity
              ? selectedFile?.path
              : undefined
          }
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
