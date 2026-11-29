import {
  Badge,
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
  FileDiff,
  FileTree,
  FileTreeFile,
  FileTreeFileIcon,
  FileTreeFolder,
  Input,
  PillSelectTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  type ResizableGroupHandle,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollArea,
  Spinner,
} from '@kite-ai/ui/desktop';
import {
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { NativeBridge, NativeSelection } from './native-bridge';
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
  type NativeWorkspaceComparison,
  type NativeWorkspaceGitStatus,
  type NativeWorkspaceReview,
  type NativeWorkspaceReviewRequest,
  WORKSPACE_HISTORY_LIMIT,
  WORKSPACE_HISTORY_PAGE,
} from './workspace-changes-bridge';
import './native-workspace-changes.css';

const WORKSPACE_CHANGES_NARROW_WIDTH = 620;
const DEFAULT_NAVIGATION_SIZE = { horizontal: 29, vertical: 42 };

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
  return known[code ?? ''] ?? fallback;
}

function WorkspaceChangeDetail({
  bridge,
  generation,
  entry,
  layout,
  observationId,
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
  comparison?: NativeWorkspaceComparison;
  refreshing: boolean;
  listFailed: boolean;
  onClose: () => void;
}) {
  const [body, setBody] = useState<NativeWorkspaceChangeDetail>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    // A replaced list lease cancels an in-flight read, but the last verified body
    // remains readable until the successor is available. It is never another path.
    if (refreshing || listFailed) return;
    const readId = `${observationId}-${crypto.randomUUID()}`;
    let active = true;
    setLoading(true);
    setError('');
    void bridge
      .request({ method: 'workspaceChanges.detail', generation, changeId: entry.changeId, readId })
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
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      void bridge.request({ method: 'workspaceChanges.close', generation, readId }).catch(() => {});
    };
  }, [bridge, generation, entry.changeId, observationId, refreshing, listFailed]);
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
      <div
        className="workspace-change-live-body"
        aria-busy={(!listFailed && (refreshing || loading)) || undefined}
      >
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
  const countId = `${contentId}-count`;
  return (
    <section className={className} aria-label={label}>
      <h3 className="workspace-change-section-header">
        <Button
          className="workspace-change-section-toggle"
          variant="ghost"
          aria-label={title}
          aria-describedby={count ? countId : undefined}
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => onOpenChange(!open)}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m9 6 6 6-6 6" />
          </svg>
          {title}
          {count && (
            <span id={countId} className="workspace-change-section-count">
              {count}
            </span>
          )}
        </Button>
      </h3>
      <div id={contentId} className="workspace-change-section-content" hidden={!open} inert={!open}>
        {children}
      </div>
    </section>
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
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [filesOpen, setFilesOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [navigationMotion, setNavigationMotion] = useState(0);
  const navigationAnimating = navigationMotion !== 0;
  const [focusedId, setFocusedId] = useState<string>();
  const [stacked, setStacked] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const splitGroup = useRef<ResizableGroupHandle>(null);
  const savedSplitSizes = useRef({ ...DEFAULT_NAVIGATION_SIZE });
  const paneId = useId();
  const diffPaneId = `${paneId}-diff`;
  const navigationPaneId = `${paneId}-navigation`;
  const orientation = stacked ? 'vertical' : 'horizontal';
  const navigationClosed = !filesOpen && (!history || !historyOpen);
  const compactNavigation = stacked && navigationClosed;
  const constrainNavigation = !navigationClosed && !navigationAnimating;
  const treeRef = useRef<HTMLDivElement>(null);
  const { entries, truncated } = page;
  const tree = useMemo(() => workspaceChangeTree(entries), [entries]);
  const rows = useMemo(() => visibleWorkspaceTreeRows(tree.nodes, collapsed), [tree, collapsed]);
  const rowsByParent = useMemo(() => {
    const groups = new Map<string | undefined, WorkspaceChangeTreeRow[]>();
    for (const row of rows) {
      const parent = row.node.parentId;
      const group = groups.get(parent);
      if (group) group.push(row);
      else groups.set(parent, [row]);
    }
    return groups;
  }, [rows]);
  const activeFocus = rows.some(({ node }) => node.id === focusedId) ? focusedId : rows[0]?.node.id;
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
  useLayoutEffect(() => {
    treeRef.current
      ?.querySelector('[role="treeitem"][aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, []);
  useLayoutEffect(() => {
    if (!navigationMotion) return;
    let current = true;
    const frame = requestAnimationFrame(() => {
      const transitions = (bodyRef.current?.getAnimations?.({ subtree: true }) ?? []).filter(
        (animation) =>
          'transitionProperty' in animation &&
          (animation.transitionProperty === 'flex-grow' ||
            animation.transitionProperty === 'flex-basis'),
      );
      void Promise.allSettled(transitions.map((transition) => transition.finished)).then(() => {
        if (current) setNavigationMotion(0);
      });
    });
    return () => {
      current = false;
      cancelAnimationFrame(frame);
    };
  }, [navigationMotion]);

  function changeNavigationSection(section: 'files' | 'history', open: boolean) {
    setNavigationMotion((revision) => revision + 1);
    if (section === 'files') setFilesOpen(open);
    else setHistoryOpen(open);
  }
  function focusRow(index: number) {
    const row = rows[Math.max(0, Math.min(index, rows.length - 1))];
    if (!row) return;
    const target = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    ).find((item) => item.dataset.treeId === row.node.id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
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
    const index = rows.findIndex(({ node }) => node.id === activeFocus);
    const node = rows[index]?.node;
    if (!node) return;
    if (event.key === 'ArrowDown') focusRow(index + 1);
    else if (event.key === 'ArrowUp') focusRow(index - 1);
    else if (event.key === 'Home') focusRow(0);
    else if (event.key === 'End') focusRow(rows.length - 1);
    else if (event.key === 'ArrowRight') {
      if (node.kind !== 'directory') return;
      if (collapsed.has(node.id)) setDirectoryOpen(node.id, true);
      else focusRow(index + 1);
    } else if (event.key === 'ArrowLeft') {
      if (node.kind === 'directory' && !collapsed.has(node.id)) setDirectoryOpen(node.id, false);
      else if (node.parentId) focusRow(rows.findIndex((row) => row.node.id === node.parentId));
    } else return;
    event.preventDefault();
  }
  function renderTreeRows(parentId?: string): ReactNode {
    return rowsByParent.get(parentId)?.map(({ node, level, position, size }) => {
      const rowProps = {
        className: 'workspace-change-tree-row',
        label: node.label,
        'data-tree-id': node.id,
        style: { '--tree-level': Math.min(level - 1, 6) } as CSSProperties,
        'aria-level': level,
        'aria-posinset': position,
        'aria-setsize': size,
        tabIndex: node.id === activeFocus ? 0 : -1,
        title: node.title,
        onFocus: () => setFocusedId(node.id),
      };
      if (node.kind === 'directory')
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
      const { entry } = node;
      const status = workspaceChangeStatus(entry);
      return (
        <FileTreeFile
          key={node.id}
          {...rowProps}
          path={entry.path}
          data-change-id={workspacePathLabel(entry.changeId, 1_024)}
          aria-selected={selected?.changeId === entry.changeId}
          aria-label={`${node.title}，${status}`}
          onClick={() => onSelectPath(entry.path)}
        >
          <WorkspaceChangeStatusBadge entry={entry} />
        </FileTreeFile>
      );
    });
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
                    !waitingForComparison && !(listFailed && !entries.length)
                      ? `${entries.length}${truncated ? '+' : ''} 个文件`
                      : undefined
                  }
                  open={filesOpen}
                  onOpenChange={(open) => changeNavigationSection('files', open)}
                >
                  <FileTree
                    className="workspace-change-tree scroll-fade-y"
                    aria-label="变更文件"
                    ref={treeRef}
                    onKeyDown={handleKeyDown}
                  >
                    {renderTreeRows()}
                  </FileTree>
                  {tree.simplified && (
                    <p className="workspace-change-tree-notice" role="status">
                      部分目录已简化为相对路径，所有已加载文件仍可筛选和查看。
                    </p>
                  )}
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
  generation: number;
  selection: NativeSelection;
  refreshKey?: string;
  fileSelection?: { current: WorkspaceChangeSelection | undefined };
  observation?: WorkspaceChangeObservation;
};

export type WorkspaceChangeSelection = {
  scope: string;
  repositoryIdentity: string | undefined;
  path: string;
};

/** The visible Git tab owns a bounded read, independent of saved tool receipts. */
function workspaceChangesScope(generation: number, selection: NativeSelection) {
  return JSON.stringify([
    generation,
    selection.viewSelection ?? selection.viewGeneration,
    selection.storeId,
    selection.session.id,
    selection.session.workspaceId,
  ]);
}

export function NativeWorkspaceChanges(props: WorkspaceChangesProps) {
  const scope = workspaceChangesScope(props.generation, props.selection);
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

function ObservedWorkspaceChanges(props: WorkspaceChangesProps & { scope: string }) {
  const observation = useNativeWorkspaceChangeObservation(props);
  return <WorkspaceChangesView {...props} observation={observation} />;
}

type WorkspaceChangeObservation = {
  bridge: NativeBridge;
  scope?: string;
  page?: NativeWorkspaceChangePage;
  error?: string;
  errorComparison?: string;
  loading: boolean;
  resetId?: string;
  retained?: true;
  requestedComparison?: NativeWorkspaceComparison;
  chooseComparison?: (comparison: NativeWorkspaceComparison) => void;
  loadOlder?: () => void;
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
}: Pick<WorkspaceChangesProps, 'bridge' | 'generation' | 'refreshKey'> & {
  selection?: NativeSelection;
  enabled?: boolean;
  verifiedRoot?: Pick<NativeWorkspaceGitStatus, 'executionRootUri' | 'executionRootRevision'>;
}) {
  const viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  const storeId = selection?.storeId;
  const sessionId = selection?.session.id;
  const workspaceId = selection?.session.workspaceId;
  const scope = selection && workspaceChangesScope(generation, selection);
  const [reviewSelection, setReviewSelection] = useState<
    NativeWorkspaceReviewRequest & { scope?: string }
  >();
  const review =
    reviewSelection?.scope === scope && reviewSelection ? reviewSelection : defaultReview;
  const { comparison, historyLimit } = review;
  const reviewActions = {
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
  useEffect(() => {
    if (!scope || viewSelection === undefined) {
      setState({ bridge, loading: false });
      return;
    }
    if (!enabled) {
      setState((previous) =>
        previous.bridge === bridge && previous.scope === scope && previous.page
          ? { ...previous, retained: true, loading: true, error: undefined }
          : { bridge, scope, loading: true },
      );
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
    const close = () => {
      if (readId)
        void bridge
          .request({ method: 'workspaceChanges.close', generation, readId })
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
        error: undefined,
      }));
      try {
        const value = await bridge.request({
          method: 'workspaceChanges.list',
          generation,
          viewSelection,
          readId: ownReadId,
          review: { comparison, historyLimit },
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
          (value.repository &&
            comparisonKey(value.review?.comparison) !== comparisonKey(comparison))
        )
          throw Error('workspace_change_identity_mismatch');
        failures = 0;
        const bounded = boundedWorkspaceChanges(value.entries);
        setState((previous) => ({
          ...previous,
          bridge,
          scope,
          page: {
            ...value,
            entries: bounded.entries,
            truncated: value.truncated || bounded.truncated,
          },
          loading: false,
          retained: undefined,
        }));
      } catch (cause) {
        if (active && ownEpoch === epoch) {
          const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
          if (!/unsupported|protected|identity_mismatch/.test(code ?? '') && ++failures <= 3) {
            queued = true;
            nextDelay = failures * 3_000;
          }
          setState((previous) => ({
            ...previous,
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
    const focus = () => schedule(0);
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
    comparison,
    historyLimit,
  ]);
  const previousRefreshKey = useRef(refreshKey);
  useEffect(() => {
    if (previousRefreshKey.current === refreshKey) return;
    previousRefreshKey.current = refreshKey;
    refreshRequest.current?.();
  }, [refreshKey]);
  if (state.bridge !== bridge || state.scope !== scope)
    return { bridge, scope, loading: !!scope, ...reviewActions };
  if (
    state.retained &&
    (!verifiedRoot?.executionRootRevision ||
      state.page?.executionRootUri !== verifiedRoot.executionRootUri ||
      state.page?.executionRootRevision !== verifiedRoot.executionRootRevision)
  )
    return { ...state, page: undefined, ...reviewActions };
  return { ...state, ...reviewActions };
}

const reviewErrors: Record<NonNullable<NativeWorkspaceReview['error']>, string> = {
  branch_unavailable: '所选分支在当前仓库中不可用，请重新选择分支。',
  no_common_base: '当前 HEAD 与所选分支没有可读取的共同提交。',
  commit_unavailable: '当前历史中已找不到该提交，请重新选择。',
  comparison_unavailable: '无法读取这个比较范围的差异，请改选范围或重新打开「变更」。',
};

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
            <ScrollArea type="auto" viewportClassName="workspace-change-submenu-viewport">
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
            </ScrollArea>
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
  return (
    <WorkspaceNavigationSection
      className="workspace-change-history"
      title="提交历史"
      count={`${review.commits.length}${review.historyHasMore || review.historyTruncated ? '+' : ''}`}
      open={open}
      onOpenChange={onOpenChange}
    >
      <div className="workspace-change-history-scroll scroll-fade-y">
        {!review.commits.length && <p className="workspace-change-no-match">当前分支没有提交。</p>}
        <ul>
          {review.commits.map(({ id, subject, author, timestamp }) => {
            const shortId = id.slice(0, 8);
            return (
              <li key={id}>
                <button
                  type="button"
                  className="workspace-change-commit"
                  aria-pressed={comparison.kind === 'commit' && comparison.id === id}
                  aria-label={`${subject || '无提交说明'}，提交 ${shortId}`}
                  title={`${subject}\n${id}`}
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
                </button>
              </li>
            );
          })}
        </ul>
        {review.historyHasMore && (
          <Button
            variant="ghost"
            size="sm"
            className="workspace-change-history-more"
            disabled={pending}
            onClick={loadOlder}
          >
            显示更早提交
          </Button>
        )}
        {review.historyTruncated && (
          <p className="workspace-change-tree-notice">提交历史已达到读取上限。</p>
        )}
      </div>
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
        {results.map((entry) => {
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
}: WorkspaceChangesProps & { scope: string; observation: WorkspaceChangeObservation }) {
  const [selectedFile, setSelectedFile] = useState(() => {
    const remembered = fileSelection?.current;
    return remembered?.repositoryIdentity && remembered.scope === scope ? remembered : undefined;
  });
  const [layout, setLayout] = useState<'split' | 'unified'>('split');
  const [preferredBaseRef, setPreferredBaseRef] = useState<string>();
  const selectFirst = useRef(false);
  const previousReset = useRef(current.resetId);
  useLayoutEffect(() => {
    if (previousReset.current === current.resetId) return;
    previousReset.current = current.resetId;
    setSelectedFile(undefined);
    setPreferredBaseRef(undefined);
  }, [current.resetId]);
  const comparison = current.requestedComparison ?? defaultReview.comparison;
  const observedPage = current.page;
  const review = observedPage?.review;
  const comparisonCurrent = comparisonKey(review?.comparison) === comparisonKey(comparison);
  const page = comparisonCurrent ? observedPage : undefined;
  const displayPage = useMemo(() => {
    if (!observedPage) return undefined;
    const bounded = boundedWorkspaceChanges(page?.entries ?? []);
    return {
      ...observedPage,
      entries: bounded.entries,
      truncated: !!page?.truncated || bounded.truncated,
    };
  }, [observedPage, page]);
  const requestError =
    current.errorComparison === comparisonKey(comparison) ? current.error : undefined;
  const waitingForComparison = !comparisonCurrent && !requestError;
  const message = requestError ?? (page?.review?.error && reviewErrors[page.review.error]);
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
  function selectPath(path: string | undefined) {
    setSelectedFile(
      path && page ? { scope, repositoryIdentity: page.repositoryIdentity, path } : undefined,
    );
  }
  return (
    <div className="workspace-changes" aria-busy={current.loading || undefined}>
      <header className="workspace-changes-toolbar">
        <WorkspaceComparisonMenu
          comparison={comparison}
          review={review}
          preferredBaseRef={preferredBaseRef}
          choose={chooseComparison}
        />
        {displayPage?.repository && (
          <WorkspaceChangeTools
            layout={layout}
            setLayout={setLayout}
            entries={displayPage.entries}
            onSelectPath={selectPath}
            searchDisabled={!page}
          />
        )}
      </header>
      {current.loading && !observedPage && (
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
        <p className="workspace-change-notice" role="alert">
          {message}
          {requestError && page && ' 当前显示上次读取的结果，尚未确认最新内容。'}
        </p>
      )}
      {current.page && !current.page.repository && (
        <p className="workspace-change-notice">
          当前项目不在 Git 仓库中。每次文件工具的历史差异仍可在会话中展开。
        </p>
      )}
      {displayPage?.repository && (
        <WorkspaceChangeBrowser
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
          refreshing={current.loading || !comparisonCurrent}
          listFailed={!!message}
          waitingForComparison={waitingForComparison}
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
