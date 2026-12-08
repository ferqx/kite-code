import {
  AlarmClockIcon,
  Clock01Icon,
  CommentAdd01Icon,
  Delete02Icon,
  Folder01Icon,
  Folder02Icon,
  FolderPlusIcon,
  GitBranchIcon,
  Home03Icon,
  LibraryIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PuzzleIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Badge } from './components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { ScrollArea } from './components/ui/scroll-area';
import { Spinner } from './components/ui/spinner';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { SessionSearch, type SessionSearchProps } from './SessionSearch';
import { SettingsNavigationIcon } from './SettingsNavigationIcon';
import {
  SidebarNavigationAction,
  SidebarNavigationButton,
  SidebarNavigationHeading,
  SidebarNavigationList,
} from './SidebarNavigationAction';
import { sessionStatusLabel } from './status';
import type { WorkspaceSummary } from './types';
import { Button } from './ui';

function updatedTime(value?: string) {
  const time = Date.parse(value ?? '');
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

export function sessionTime(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
}

export interface DirectoryProps {
  searchTriggerHost?: HTMLElement | null;
  sessionSearch?: {
    scope: string;
    available: boolean;
    render?: (props: SessionSearchProps) => ReactNode;
  };
  workspaces: readonly WorkspaceSummary[];
  selected?: string;
  selectedWorkspace?: string;
  busy?: boolean;
  mutationBusy?: boolean;
  defaultExpanded?: boolean;
  onOpen?: (id: string) => void;
  onExpand?: (id: string) => void;
}

type SessionSummary = WorkspaceSummary['sessions'][number];

const WorkspaceHeader = memo(function WorkspaceHeader(props: {
  id: string;
  label: string;
  muted?: boolean;
  state: WorkspaceSummary['state'];
  sessionCount: number;
  hasSessions: boolean;
  selected: boolean;
  expanded: boolean;
  listId: string;
  busy?: boolean;
  mutationBusy?: boolean;
  onToggle: () => void;
  onNewSession?: (workspaceId: string) => void;
  onRename?: PageActions['renameWorkspace'];
  onRemove?: (workspaceId: string) => void;
}) {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [tooltipNeedsHover, setTooltipNeedsHover] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const openingRename = useRef(false);
  const canStartConversation = props.onNewSession && props.state !== 'unavailable' && !props.muted;
  const canRename = props.onRename && props.state !== 'unavailable';
  return (
    <Tooltip
      open={tooltipOpen && !moreOpen && !tooltipNeedsHover}
      onOpenChange={(open) => setTooltipOpen(open && !moreOpen && !tooltipNeedsHover)}
    >
      <TooltipTrigger asChild>
        <div
          ref={heading}
          className={`space-heading${props.selected ? ' selected' : ''}`}
          data-menu-active={moreOpen || undefined}
          onPointerEnter={() => {
            if (!moreOpen) setTooltipNeedsHover(false);
          }}
        >
          <SidebarNavigationButton
            className={props.muted ? 'space-row space-row-muted' : 'space-row'}
            aria-description={props.muted ? '工作目录不可用' : undefined}
            aria-current={props.selected ? 'page' : undefined}
            aria-expanded={props.expanded}
            aria-controls={props.listId}
            onClick={props.onToggle}
          >
            <HugeiconsIcon
              data-icon={props.expanded ? 'folder-open' : 'folder-closed'}
              icon={props.expanded ? Folder02Icon : Folder01Icon}
            />
            <span className="nav-copy">
              <strong>{props.label}</strong>
            </span>
          </SidebarNavigationButton>
          <span className="sidebar-actions">
            {(props.onRemove || canRename) && (
              <DropdownMenu
                open={moreOpen}
                onOpenChange={(open) => {
                  setMoreOpen(open);
                  setTooltipOpen(false);
                  setTooltipNeedsHover(true);
                }}
              >
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={moreTrigger}
                    className="ghost space-more"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`${props.label} 更多操作`}
                    title="更多操作"
                    disabled={props.busy || props.mutationBusy}
                  >
                    <HugeiconsIcon icon={MoreHorizontalIcon} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="sidebar-menu"
                  aria-label={`${props.label} 更多操作`}
                  onCloseAutoFocus={(event) => {
                    if (openingRename.current || !heading.current?.matches(':hover'))
                      event.preventDefault();
                    openingRename.current = false;
                  }}
                >
                  {canRename && (
                    <DropdownMenuItem
                      disabled={props.mutationBusy}
                      onSelect={() => {
                        const trigger = moreTrigger.current;
                        if (!trigger) return;
                        openingRename.current = true;
                        props.onRename?.(props.id, trigger);
                      }}
                    >
                      <HugeiconsIcon icon={PencilEdit02Icon} />
                      编辑名称
                    </DropdownMenuItem>
                  )}
                  {props.onRemove && (
                    <DropdownMenuItem
                      className="space-remove"
                      aria-label={`移除 ${props.label}`}
                      disabled={props.busy || props.mutationBusy}
                      onSelect={() => props.onRemove?.(props.id)}
                    >
                      <HugeiconsIcon icon={Delete02Icon} />
                      移除项目
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {canStartConversation && (
              <Button
                className="ghost space-new-session"
                variant="ghost"
                size="icon-xs"
                aria-label={`在 ${props.label} 中新建对话`}
                title="新对话"
                disabled={props.mutationBusy}
                onClick={() => props.onNewSession?.(props.id)}
              >
                <HugeiconsIcon icon={CommentAdd01Icon} aria-hidden="true" />
              </Button>
            )}
          </span>
        </div>
      </TooltipTrigger>
      {!moreOpen && !tooltipNeedsHover && (
        <TooltipContent className="kite-client directory-tooltip" side="right" sideOffset={8}>
          <strong>{props.label}</strong>
          {(props.state === 'loaded' || props.hasSessions) && (
            <span>{props.sessionCount} 个会话</span>
          )}
        </TooltipContent>
      )}
    </Tooltip>
  );
});

const SessionRow = memo(function SessionRow({
  session,
  selected,
  onOpen,
  onManage,
  mutationBusy,
}: {
  session: SessionSummary;
  selected: boolean;
  onOpen?: (id: string) => void;
  onManage?: PageActions['manageSession'];
  mutationBusy?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const openingDialog = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const awaitingInteraction = Boolean(session.pendingInteractions);
  const runBusy = session.status === 'running' || session.status === 'waiting_execution';
  const worktreeLabel =
    session.worktreePreparation === 'creating'
      ? '正在创建工作树'
      : session.worktreePreparation === 'cancelling'
        ? '正在取消创建工作树'
        : undefined;
  const statusLabel = (!runBusy && worktreeLabel) || sessionStatusLabel(session.status);
  const menuLabel = `${session.displayName} 更多操作`;
  return (
    <Tooltip open={tooltipOpen && !menuOpen} onOpenChange={setTooltipOpen}>
      <TooltipTrigger asChild>
        <div
          className={`session-heading${selected ? ' selected' : ''}`}
          data-menu-active={menuOpen || undefined}
        >
          <SidebarNavigationButton
            className={`session-row ${selected ? 'selected' : ''}`}
            aria-label={session.displayName}
            aria-description={
              [
                awaitingInteraction ? '待用户输入' : statusLabel,
                session.hasUnreadTurn && '有新结束的回复',
                session.hasCreatedWorktree && '已创建 Git 工作树',
              ]
                .filter(Boolean)
                .join('，') || undefined
            }
            aria-current={selected ? 'page' : undefined}
            disabled={!onOpen}
            onClick={() => onOpen?.(session.sessionId)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                onOpen?.(session.sessionId);
              }
            }}
          >
            <span className="nav-copy">
              <strong>{session.displayName}</strong>
            </span>
            {session.hasCreatedWorktree && (
              <HugeiconsIcon
                className="session-worktree-icon"
                icon={GitBranchIcon}
                role="img"
                aria-label="已创建 Git 工作树"
              />
            )}
            {awaitingInteraction ? (
              <Badge>待用户输入</Badge>
            ) : runBusy || worktreeLabel || session.pendingFirstSend ? (
              <Spinner
                aria-label={
                  session.pendingFirstSend
                    ? '正在准备首条消息'
                    : runBusy
                      ? '会话运行中'
                      : worktreeLabel
                }
              />
            ) : null}
            {session.hasUnreadTurn && (
              <span className="session-unread-dot" role="img" aria-label="有新结束的回复" />
            )}
          </SidebarNavigationButton>
          {onManage && (
            <span className="sidebar-actions">
              <DropdownMenu
                open={menuOpen}
                onOpenChange={(open) => {
                  setMenuOpen(open);
                  setTooltipOpen(false);
                }}
              >
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={trigger}
                    className="ghost session-more"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={menuLabel}
                    disabled={mutationBusy}
                    onPointerEnter={() => setTooltipOpen(false)}
                  >
                    <HugeiconsIcon icon={MoreHorizontalIcon} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  alignOffset={-4}
                  className="sidebar-menu session-menu"
                  aria-label={menuLabel}
                  onKeyDown={(event) => event.stopPropagation()}
                  onCloseAutoFocus={(event) => {
                    if (openingDialog.current) event.preventDefault();
                    openingDialog.current = false;
                  }}
                >
                  <DropdownMenuItem
                    onSelect={() => {
                      openingDialog.current = true;
                      if (trigger.current) onManage(session.sessionId, 'rename', trigger.current);
                    }}
                  >
                    <HugeiconsIcon icon={PencilEdit02Icon} />
                    重命名
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="session-menu-delete"
                    onSelect={() => {
                      openingDialog.current = true;
                      if (trigger.current) onManage(session.sessionId, 'delete', trigger.current);
                    }}
                  >
                    <HugeiconsIcon icon={Delete02Icon} />
                    删除
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent className="kite-client directory-tooltip" side="right" sideOffset={8}>
        <strong>{session.displayName}</strong>
        {session.hasCreatedWorktree && <span>已创建 Git 工作树</span>}
        {sessionTime(session.updatedAt) && <span>{sessionTime(session.updatedAt)}</span>}
      </TooltipContent>
    </Tooltip>
  );
});

const Workspace = memo(function Workspace({
  workspace,
  ...props
}: Omit<DirectoryProps, 'workspaces'> & {
  workspace: WorkspaceSummary;
  onNewSession?: (workspaceId: string) => void;
  onRename?: PageActions['renameWorkspace'];
  onRemove?: (workspaceId: string) => void;
  onManage?: PageActions['manageSession'];
  sessionMutationBusy?: boolean;
  pendingSessionMutationIds?: PageActions['pendingSessionMutationIds'];
}) {
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? workspace.state === 'loaded');
  const [visibleCount, setVisibleCount] = useState(5);
  const list = useRef<HTMLElement>(null);
  const id = useId();
  const pendingFirstSession = workspace.sessions.find(
    (session) => session.pendingFirstSend,
  )?.sessionId;
  useLayoutEffect(() => {
    if (pendingFirstSession) setExpanded(true);
  }, [pendingFirstSession]);
  const sortedSessions = useMemo(
    () =>
      [...workspace.sessions].sort(
        (a, b) =>
          Number(!!b.pendingFirstSend) - Number(!!a.pendingFirstSend) ||
          Number(!!b.awaitingFirstMessage) - Number(!!a.awaitingFirstMessage) ||
          (a.awaitingFirstMessage && b.awaitingFirstMessage
            ? (b.awaitingFirstMessageOrder ?? 0) - (a.awaitingFirstMessageOrder ?? 0)
            : 0) ||
          updatedTime(b.updatedAt) - updatedTime(a.updatedAt),
      ),
    [workspace.sessions],
  );
  const sessions = useMemo(
    () => sortedSessions.slice(0, visibleCount),
    [sortedSessions, visibleCount],
  );
  const toggleExpanded = useCallback(() => {
    setExpanded(!expanded);
    if (expanded) setVisibleCount(5);
    if (!expanded && workspace.state === 'idle') props.onExpand?.(workspace.id);
  }, [expanded, workspace.state, workspace.id, props.onExpand]);
  return (
    <section className="workspace-group">
      <WorkspaceHeader
        id={workspace.id}
        label={workspace.label}
        muted={workspace.muted}
        state={workspace.state}
        sessionCount={workspace.sessionCount}
        hasSessions={workspace.sessions.length > 0}
        selected={props.selectedWorkspace === workspace.id}
        expanded={expanded}
        listId={id}
        busy={props.busy}
        mutationBusy={props.mutationBusy}
        onToggle={toggleExpanded}
        onNewSession={props.onNewSession}
        onRename={props.onRename}
        onRemove={props.onRemove}
      />
      <div className="sidebar-sessions" hidden={!expanded}>
        {workspace.state === 'unavailable' && (
          <SidebarNavigationButton onClick={() => props.onExpand?.(workspace.id)}>
            会话暂不可用 · 重试
          </SidebarNavigationButton>
        )}
        <SidebarNavigationList
          id={id}
          ref={list}
          aria-label="当前项目会话"
          aria-busy={workspace.state === 'loading' || undefined}
          onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            const buttons = Array.from(
              list.current?.querySelectorAll<HTMLButtonElement>('.session-row:not(:disabled)') ??
                [],
            );
            if (!buttons.length) return;
            const row = (document.activeElement as HTMLElement | null)?.closest('.session-heading');
            const index = buttons.findIndex(
              (button) => button === document.activeElement || row?.contains(button),
            );
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? buttons.length - 1
                  : Math.max(
                      0,
                      Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)),
                    );
            event.preventDefault();
            buttons[next]?.focus();
          }}
        >
          {sessions.map((session) => (
            <SessionRow
              key={session.sessionId}
              session={session}
              selected={props.selected === session.sessionId}
              onOpen={session.pendingFirstSend ? undefined : props.onOpen}
              onManage={session.pendingFirstSend ? undefined : props.onManage}
              mutationBusy={
                props.sessionMutationBusy || props.pendingSessionMutationIds?.has(session.sessionId)
              }
            />
          ))}
          {workspace.sessions.length > visibleCount && (
            <SidebarNavigationButton
              variant="ghost"
              className="session-row session-load-more"
              onClick={() => setVisibleCount((count) => count + 10)}
            >
              展开更多
            </SidebarNavigationButton>
          )}
          {!sessions.length && workspace.state === 'loaded' && (
            <p className="empty-list">暂无聊天</p>
          )}
        </SidebarNavigationList>
      </div>
    </section>
  );
});

/** Only granted operations are supplied by the entry point. Absence means unavailable. */
export interface PageActions {
  newSession?: () => void;
  resumeNewConversation?: () => void;
  newWorkspaceSession?: (workspaceId: string) => void;
  addWorkspace?: () => void;
  renameWorkspace?: (workspaceId: string, trigger: HTMLButtonElement) => void;
  removeWorkspace?: (workspaceId: string) => void;
  workspaceRemovalResults?: readonly { id: string; label: string }[];
  lookupWorkspaceRemoval?: (id: string) => void;
  manageSession?: (id: string, kind: 'rename' | 'delete', trigger: HTMLButtonElement) => void;
  sessionMutationBusy?: boolean;
  pendingSessionMutationIds?: ReadonlySet<string>;
  sessionMutationResults?: readonly { id: string; label: string }[];
  sessionLookupBusy?: boolean;
  lookupSessionMutation?: (id: string) => void;
  workbench?: () => void;
  scheduledTasks?: () => void;
  plugins?: () => void;
  outputLibrary?: () => void;
  settings?: () => void;
  connection?: { label: string; run: () => void };
  openFile?: (path: string) => void;
}
export function Sidebar({
  actions,
  connectionLabel,
  activePage = 'conversation',
  ...props
}: DirectoryProps & {
  actions: PageActions;
  connectionLabel: string;
  activePage?:
    | 'conversation'
    | 'newConversation'
    | 'workbench'
    | 'scheduledTasks'
    | 'plugins'
    | 'outputLibrary';
}) {
  const [searchScope, setSearchScope] = useState<string>();
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const searchId = useId();
  const searchOpen = !!props.sessionSearch && searchScope === props.sessionSearch.scope;
  useEffect(() => {
    if (searchScope !== props.sessionSearch?.scope) setSearchScope(undefined);
  }, [searchScope, props.sessionSearch?.scope]);
  const closeSearch = () => setSearchScope(undefined);
  const restoreSearchFocus = () => {
    const trigger = searchTrigger.current;
    if (trigger?.isConnected && !trigger.closest('[hidden], [inert]'))
      trigger.focus({ preventScroll: true });
  };
  const searchProps = {
    id: searchId,
    workspaces: props.workspaces,
    available: !!props.sessionSearch?.available,
    onOpen: props.onOpen,
    onClose: closeSearch,
    restoreFocus: restoreSearchFocus,
  };
  const searchButton = props.sessionSearch && (
    <Button
      ref={searchTrigger}
      className="session-search-trigger"
      variant="ghost"
      size="icon-sm"
      aria-label="搜索会话"
      title="搜索会话"
      aria-expanded={searchOpen}
      aria-haspopup="dialog"
      aria-controls={searchOpen && !props.sessionSearch.render ? searchId : undefined}
      onClick={() => (searchOpen ? closeSearch() : setSearchScope(props.sessionSearch?.scope))}
    >
      <HugeiconsIcon icon={Search01Icon} aria-hidden="true" />
    </Button>
  );
  const newConversationSelected = activePage === 'newConversation' && !props.selectedWorkspace;
  const selectedSessionWorkspace = useMemo(
    () =>
      props.selected
        ? props.workspaces.find((workspace) =>
            workspace.sessions.some((session) => session.sessionId === props.selected),
          )?.id
        : undefined,
    [props.selected, props.workspaces],
  );
  return (
    <>
      {searchButton &&
        props.searchTriggerHost &&
        createPortal(searchButton, props.searchTriggerHost)}
      {(actions.newSession ||
        actions.workbench ||
        actions.scheduledTasks ||
        actions.plugins ||
        actions.outputLibrary) && (
        <SidebarNavigationList className="primary-navigation" aria-label="主要导航">
          {actions.newSession && (
            <SidebarNavigationAction
              className="new-session"
              aria-current={newConversationSelected ? 'page' : undefined}
              disabled={!actions.resumeNewConversation && (props.busy || props.mutationBusy)}
              onClick={actions.resumeNewConversation ?? actions.newSession}
              icon={<HugeiconsIcon data-icon="inline-start" icon={PencilEdit02Icon} />}
            >
              新对话
            </SidebarNavigationAction>
          )}
          {actions.workbench && (
            <SidebarNavigationButton
              variant="ghost"
              className={activePage === 'workbench' ? 'selected' : undefined}
              aria-current={activePage === 'workbench' ? 'page' : undefined}
              onClick={actions.workbench}
            >
              <HugeiconsIcon data-icon="inline-start" icon={Home03Icon} />
              工作台
            </SidebarNavigationButton>
          )}
          {actions.outputLibrary && (
            <SidebarNavigationAction
              className={activePage === 'outputLibrary' ? 'selected' : undefined}
              aria-current={activePage === 'outputLibrary' ? 'page' : undefined}
              onClick={actions.outputLibrary}
              icon={<HugeiconsIcon data-icon="inline-start" icon={LibraryIcon} />}
            >
              资料空间
            </SidebarNavigationAction>
          )}
          {actions.scheduledTasks && (
            <SidebarNavigationAction
              className="scheduled-tasks-navigation"
              aria-current={activePage === 'scheduledTasks' ? 'page' : undefined}
              onClick={actions.scheduledTasks}
              icon={<HugeiconsIcon data-icon="inline-start" icon={AlarmClockIcon} />}
            >
              定时任务
            </SidebarNavigationAction>
          )}
          {actions.plugins && (
            <SidebarNavigationAction
              aria-current={activePage === 'plugins' ? 'page' : undefined}
              onClick={actions.plugins}
              icon={<HugeiconsIcon data-icon="inline-start" icon={PuzzleIcon} />}
            >
              插件
            </SidebarNavigationAction>
          )}
        </SidebarNavigationList>
      )}
      <SidebarNavigationHeading className="nav-label" label="项目">
        {props.searchTriggerHost === undefined && searchButton}
        {actions.lookupSessionMutation && !!actions.sessionMutationResults?.length && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                className="session-mutation-results"
                variant="ghost"
                size="icon-sm"
                aria-label="查询会话操作结果"
                title="查询会话操作结果"
                disabled={props.mutationBusy || actions.sessionLookupBusy}
              >
                <HugeiconsIcon icon={Clock01Icon} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="sidebar-menu" aria-label="查询会话操作结果">
              {actions.sessionMutationResults.map((result) => (
                <DropdownMenuItem
                  key={result.id}
                  onSelect={() => actions.lookupSessionMutation?.(result.id)}
                >
                  <span className="space-removal-result-label" title={result.label}>
                    {result.label}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {actions.lookupWorkspaceRemoval && !!actions.workspaceRemovalResults?.length && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                className="space-removal-results"
                variant="ghost"
                size="icon-sm"
                aria-label="查询项目移除结果"
                title="查询项目移除结果"
                disabled={props.mutationBusy}
              >
                <HugeiconsIcon icon={Clock01Icon} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="sidebar-menu" aria-label="查询项目移除结果">
              <DropdownMenuLabel className="sidebar-menu-label">查看移除结果</DropdownMenuLabel>
              {actions.workspaceRemovalResults.map((result) => (
                <DropdownMenuItem
                  key={result.id}
                  aria-label={`查看 ${result.label} 的移除结果`}
                  onSelect={() => actions.lookupWorkspaceRemoval?.(result.id)}
                >
                  <span className="space-removal-result-label" title={result.label}>
                    {result.label}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {actions.addWorkspace && (
          <Button
            className="space-add"
            variant="ghost"
            size="icon-sm"
            aria-label="添加项目"
            title="添加项目"
            disabled={props.mutationBusy}
            onClick={actions.addWorkspace}
          >
            <HugeiconsIcon icon={FolderPlusIcon} aria-hidden="true" />
          </Button>
        )}
      </SidebarNavigationHeading>
      {searchOpen &&
        props.sessionSearch &&
        (props.sessionSearch.render ? (
          props.sessionSearch.render(searchProps)
        ) : (
          <SessionSearch key={props.sessionSearch.scope} {...searchProps} />
        ))}
      <TooltipProvider delayDuration={500} skipDelayDuration={300}>
        <ScrollArea className="workspace-directory">
          <div className="workspace-directory-content">
            {props.workspaces.map((workspace) => (
              <Workspace
                key={workspace.id}
                workspace={workspace}
                selected={selectedSessionWorkspace === workspace.id ? props.selected : undefined}
                selectedWorkspace={
                  props.selectedWorkspace === workspace.id ? workspace.id : undefined
                }
                busy={props.busy}
                mutationBusy={props.mutationBusy}
                defaultExpanded={props.defaultExpanded}
                onOpen={props.onOpen}
                onManage={workspace.state === 'loaded' ? actions.manageSession : undefined}
                sessionMutationBusy={props.mutationBusy || actions.sessionMutationBusy}
                pendingSessionMutationIds={actions.pendingSessionMutationIds}
                onExpand={props.onExpand}
                onNewSession={actions.newWorkspaceSession}
                onRename={actions.renameWorkspace}
                onRemove={actions.removeWorkspace}
              />
            ))}
          </div>
        </ScrollArea>
      </TooltipProvider>
      {(connectionLabel || actions.connection) && (
        <div className="sidebar-utilities">
          <div className="connection">
            {connectionLabel && <span>{connectionLabel}</span>}
            {actions.connection && (
              <Button className="ghost" disabled={props.busy} onClick={actions.connection.run}>
                {actions.connection.label}
              </Button>
            )}
          </div>
        </div>
      )}
      {actions.settings && (
        <div className="sidebar-settings-footer">
          <SidebarNavigationAction
            className="settings-navigation"
            aria-label="打开设置"
            onClick={actions.settings}
            icon={<SettingsNavigationIcon name="general" />}
          >
            设置
          </SidebarNavigationAction>
        </div>
      )}
    </>
  );
}
