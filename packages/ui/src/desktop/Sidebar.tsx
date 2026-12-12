import {
  Add01Icon,
  AlarmClockIcon,
  ArrowDown01Icon,
  Cancel01Icon,
  Clock01Icon,
  CommentAdd01Icon,
  ComputerIcon,
  Copy01Icon,
  Delete02Icon,
  Folder01Icon,
  Folder02Icon,
  FolderPlusIcon,
  GitBranchIcon,
  GitForkIcon,
  Home03Icon,
  LibraryIcon,
  ListViewIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PuzzleIcon,
  Search01Icon,
  Tick02Icon,
  ViewIcon,
  ViewOffIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { PushPinSimpleIcon } from '@phosphor-icons/react';
import {
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type ReactNode,
  type Ref,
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
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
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

function SessionTooltipTime({ updatedAt }: { updatedAt?: string }) {
  const time = sessionTime(updatedAt);
  return time ? <span>{time}</span> : null;
}

function synchronizeSessionSpinner(node: HTMLSpanElement | null) {
  for (const animation of node?.getAnimations?.() ?? []) {
    if (
      'animationName' in animation &&
      animation.animationName === 'loading-ring-rotate' &&
      animation.startTime !== 0
    )
      animation.startTime = 0;
  }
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

type SessionMenuActions = NonNullable<PageActions['sessionMenu']>;
type SessionSection = NonNullable<PageActions['sessionSections']>[number];
type SectionMenuAction = Parameters<NonNullable<PageActions['manageSessionSection']>>[1];
type TrackSessionMove = (sessionId: string, trigger: HTMLButtonElement) => void;

function sortSessions(sessions: readonly SessionSummary[]) {
  return sessions
    .map((session) => ({ session, time: updatedTime(session.updatedAt) }))
    .sort((a, b) => b.time - a.time)
    .map(({ session }) => session);
}

function navigateSessionRows(event: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('.session-row:not(:disabled)'),
  );
  if (!buttons.length) return;
  const active = event.currentTarget.ownerDocument.activeElement;
  const row = active?.closest('.session-heading');
  const index = buttons.findIndex((button) => button === active || row?.contains(button));
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
  event.preventDefault();
  buttons[next]?.focus();
}

function useSidebarMenu(busy?: boolean, onVisibilityChange?: () => void) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pointerAnchor, setPointerAnchor] = useState<{ alignOffset: number; sideOffset: number }>();

  function changeOpen(next: boolean, anchor?: typeof pointerAnchor) {
    if (next) setPointerAnchor(anchor);
    setOpen(next);
    onVisibilityChange?.();
  }

  function openAtPointer(event: MouseEvent<HTMLButtonElement>) {
    const button = trigger.current;
    if (!button) return;
    event.preventDefault();
    if (busy) return;
    const rect = button.getBoundingClientRect();
    changeOpen(true, {
      alignOffset: event.clientX - rect.left,
      sideOffset: event.clientY - rect.bottom,
    });
  }

  return { trigger, open, changeOpen, pointerAnchor, openAtPointer };
}

const WorkspaceHeader = memo(function WorkspaceHeader(props: {
  id: string;
  label: string;
  projectless?: boolean;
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
  const [tooltipNeedsHover, setTooltipNeedsHover] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const {
    trigger: moreTrigger,
    open: moreOpen,
    changeOpen,
    pointerAnchor,
    openAtPointer,
  } = useSidebarMenu(props.busy || props.mutationBusy, () => {
    setTooltipOpen(false);
    setTooltipNeedsHover(true);
  });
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
            onContextMenu={openAtPointer}
          >
            {props.projectless ? (
              <HugeiconsIcon icon={ComputerIcon} aria-hidden="true" />
            ) : (
              <HugeiconsIcon
                data-icon={props.expanded ? 'folder-open' : 'folder-closed'}
                icon={props.expanded ? Folder02Icon : Folder01Icon}
              />
            )}
            <span className="nav-copy">
              <strong>{props.label}</strong>
            </span>
          </SidebarNavigationButton>
          <span className="sidebar-actions">
            {(props.onRemove || canRename) && (
              <DropdownMenu open={moreOpen} onOpenChange={changeOpen}>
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
                  {...pointerAnchor}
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
  sessionMenu,
  sessionSections,
  trackSessionMove,
  onOpenFolder,
  mutationBusy,
}: {
  session: SessionSummary;
  selected: boolean;
  onOpen?: (id: string) => void;
  onManage?: PageActions['manageSession'];
  sessionMenu?: SessionMenuActions;
  sessionSections?: readonly SessionSection[];
  trackSessionMove?: TrackSessionMove;
  onOpenFolder?: () => void;
  mutationBusy?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [pointerAnchor, setPointerAnchor] = useState<{ alignOffset: number; sideOffset: number }>();
  const openingDialog = useRef(false);
  const row = useRef<HTMLButtonElement>(null);
  const awaitingInteraction = Boolean(session.pendingInteractions);
  const runBusy = session.status === 'running' || session.status === 'waiting_execution';
  const worktreeLabel =
    session.worktreePreparation === 'creating'
      ? '正在创建工作树'
      : session.worktreePreparation === 'cancelling'
        ? '正在取消创建工作树'
        : session.worktreePreparation === 'continuing'
          ? '正在切换到当前项目'
          : undefined;
  const statusLabel = (!runBusy && worktreeLabel) || sessionStatusLabel(session.status);
  const menuLabel = `${session.displayName} 更多操作`;
  const showPinned = !!sessionSections && !!session.pinned;
  const canPin = !!sessionMenu?.setPinned;
  const pinLabel = session.pinned ? '取消置顶' : '置顶';
  const pinWeight = session.pinned ? 'fill' : 'regular';
  const unreadLabel = sessionMenu ? '未读' : '有新结束的回复';
  const canOrganize =
    !!sessionSections &&
    !!(
      sessionMenu?.createSection ||
      (sessionMenu?.moveToSection && (sessionSections.length > 0 || session.sectionId))
    );
  const hasBasicActions = !!(onManage || canPin || sessionMenu?.setUnread);
  const hasAdditionalActions = !!(canOrganize || sessionMenu?.fork || sessionMenu?.copyMarkdown);
  const hasMenu = hasBasicActions || hasAdditionalActions;
  const menuVisible = menuOpen && hasMenu && !mutationBusy;

  function changeMenu(open: boolean) {
    setMenuOpen(open);
    setTooltipOpen(false);
  }

  function openContextMenu(clientPoint?: { x: number; y: number }) {
    const rect = row.current?.getBoundingClientRect();
    if (mutationBusy || !rect) return;
    setPointerAnchor(
      clientPoint
        ? { alignOffset: clientPoint.x - rect.left, sideOffset: clientPoint.y - rect.bottom }
        : undefined,
    );
    changeMenu(true);
  }

  const onContextMenu = hasMenu
    ? (event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        openContextMenu({ x: event.clientX, y: event.clientY });
      }
    : undefined;

  function applyLayoutAction(action: () => void) {
    if (row.current) trackSessionMove?.(session.sessionId, row.current);
    action();
  }

  function togglePinned() {
    applyLayoutAction(() => sessionMenu?.setPinned?.(session.sessionId, !session.pinned));
  }

  function openDialog(kind: 'rename' | 'delete' | 'new-section') {
    const button = row.current;
    if (!button) return;
    openingDialog.current = true;
    if (kind === 'new-section') {
      trackSessionMove?.(session.sessionId, button);
      sessionMenu?.createSection?.(session.sessionId, button);
    } else {
      onManage?.(session.sessionId, kind, button);
    }
  }

  useEffect(() => {
    if (!hasMenu || mutationBusy) {
      setMenuOpen(false);
      setTooltipOpen(false);
    }
  }, [hasMenu, mutationBusy]);

  return (
    <Tooltip open={tooltipOpen && !menuVisible} onOpenChange={setTooltipOpen}>
      <TooltipTrigger asChild>
        <div
          className={`session-heading${selected ? ' selected' : ''}`}
          data-menu-active={menuVisible || undefined}
          data-session-id={session.sessionId}
        >
          <SidebarNavigationButton
            ref={row}
            className={`session-row ${selected ? 'selected' : ''}`}
            aria-label={session.displayName}
            aria-keyshortcuts={hasMenu && !mutationBusy ? 'Shift+F10' : undefined}
            aria-description={
              [
                awaitingInteraction ? '待用户输入' : statusLabel,
                session.hasUnreadTurn && unreadLabel,
                session.hasCreatedWorktree && '已创建 Git 工作树',
                showPinned && '已置顶',
              ]
                .filter(Boolean)
                .join('，') || undefined
            }
            aria-current={selected ? 'page' : undefined}
            disabled={!onOpen}
            onClick={() => onOpen?.(session.sessionId)}
            onContextMenu={onContextMenu}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                onOpen?.(session.sessionId);
              }
              if (
                hasMenu &&
                (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
              ) {
                event.preventDefault();
                event.stopPropagation();
                openContextMenu();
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
                ref={synchronizeSessionSpinner}
                onAnimationStart={(event) => {
                  // Moving a retained row can restart its CSS animation without remounting it.
                  if (event.animationName === 'loading-ring-rotate')
                    synchronizeSessionSpinner(event.currentTarget);
                }}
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
              <span className="session-unread-dot" role="img" aria-label={unreadLabel} />
            )}
          </SidebarNavigationButton>
          {(canPin || showPinned) && (
            <Button
              className="session-pin-action"
              variant="ghost"
              size="icon-xs"
              aria-label={`${pinLabel} ${session.displayName}`}
              title={pinLabel}
              disabled={mutationBusy || !canPin}
              onClick={togglePinned}
              onContextMenu={onContextMenu}
            >
              <PushPinSimpleIcon weight={pinWeight} aria-hidden="true" />
            </Button>
          )}
          {hasMenu && (
            <DropdownMenu modal={!sessionMenu} open={menuVisible} onOpenChange={changeMenu}>
              <DropdownMenuTrigger asChild>
                <span aria-hidden="true" className="pointer-events-none absolute inset-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                alignOffset={pointerAnchor?.alignOffset ?? -4}
                sideOffset={pointerAnchor?.sideOffset}
                className="sidebar-menu session-menu"
                aria-label={menuLabel}
                onKeyDown={(event) => event.stopPropagation()}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  const button = row.current;
                  const document = button?.ownerDocument;
                  // An earlier menu may finish closing after a new one has taken focus.
                  if (!openingDialog.current && document?.activeElement === document?.body)
                    button?.focus({ preventScroll: true });
                  openingDialog.current = false;
                }}
              >
                <DropdownMenuGroup>
                  {onOpenFolder && (
                    <DropdownMenuItem onSelect={onOpenFolder}>打开工作目录</DropdownMenuItem>
                  )}
                  {onManage && (
                    <DropdownMenuItem onSelect={() => openDialog('rename')}>
                      <HugeiconsIcon icon={PencilEdit02Icon} aria-hidden="true" />
                      重命名
                    </DropdownMenuItem>
                  )}
                  {canPin && (
                    <DropdownMenuItem onSelect={togglePinned}>
                      <PushPinSimpleIcon weight={pinWeight} aria-hidden="true" />
                      {pinLabel}
                    </DropdownMenuItem>
                  )}
                  {sessionMenu?.setUnread && (
                    <DropdownMenuItem
                      onSelect={() =>
                        sessionMenu.setUnread?.(session.sessionId, !session.hasUnreadTurn)
                      }
                    >
                      <HugeiconsIcon
                        icon={session.hasUnreadTurn ? ViewIcon : ViewOffIcon}
                        aria-hidden="true"
                      />
                      {session.hasUnreadTurn ? '标记为已读' : '标记为未读'}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuGroup>
                {hasBasicActions && hasAdditionalActions && <DropdownMenuSeparator />}
                {canOrganize && sessionSections && (
                  <SessionSectionItems
                    sections={sessionSections}
                    selected={session.sectionId}
                    moveSelection={
                      sessionMenu?.moveToSection
                        ? (sectionId) =>
                            applyLayoutAction(() =>
                              sessionMenu.moveToSection?.(session.sessionId, sectionId),
                            )
                        : undefined
                    }
                    createSection={
                      sessionMenu?.createSection ? () => openDialog('new-section') : undefined
                    }
                  />
                )}
                {sessionMenu?.fork && (
                  <DropdownMenuItem onSelect={() => sessionMenu.fork?.(session.sessionId)}>
                    <HugeiconsIcon icon={GitForkIcon} aria-hidden="true" />
                    从当前会话创建分支
                  </DropdownMenuItem>
                )}
                {sessionMenu?.copyMarkdown && (
                  <DropdownMenuItem onSelect={() => sessionMenu.copyMarkdown?.(session.sessionId)}>
                    <HugeiconsIcon icon={Copy01Icon} aria-hidden="true" />
                    复制为 Markdown
                  </DropdownMenuItem>
                )}
                {onManage && (
                  <>
                    {sessionMenu && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      className="session-menu-delete"
                      onSelect={() => openDialog('delete')}
                    >
                      <HugeiconsIcon icon={Delete02Icon} aria-hidden="true" />
                      {sessionMenu?.permanentDelete ? '永久删除' : '删除'}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent className="kite-client directory-tooltip" side="right" sideOffset={8}>
        <strong>{session.displayName}</strong>
        {session.hasCreatedWorktree && <span>已创建 Git 工作树</span>}
        <SessionTooltipTime updatedAt={session.updatedAt} />
      </TooltipContent>
    </Tooltip>
  );
});

function SessionSectionItems({
  sections,
  selected,
  moveSelection,
  createSection,
}: {
  sections: readonly SessionSection[];
  selected?: string;
  moveSelection?: (sectionId: string | null) => void;
  createSection?: () => void;
}) {
  return (
    <>
      {moveSelection && (
        <>
          <DropdownMenuRadioGroup
            aria-label="分区"
            value={selected ?? ''}
            onValueChange={moveSelection}
          >
            {sections.map((section) => (
              <DropdownMenuRadioItem key={section.id} value={section.id} indicatorPosition="end">
                <HugeiconsIcon icon={ListViewIcon} aria-hidden="true" />
                <span className="session-section-name">{section.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {selected && (
            <DropdownMenuItem onSelect={() => moveSelection(null)}>
              <HugeiconsIcon icon={ListViewIcon} aria-hidden="true" />
              移出分区
            </DropdownMenuItem>
          )}
        </>
      )}
      {createSection && (
        <>
          {moveSelection && sections.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={createSection}>
            <HugeiconsIcon icon={Add01Icon} aria-hidden="true" />
            新建分区…
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

type SessionListProps = {
  selected?: string;
  onOpen?: DirectoryProps['onOpen'];
  onManage?: PageActions['manageSession'];
  sessionMenu?: SessionMenuActions;
  sessionSections?: readonly SessionSection[];
  trackSessionMove?: TrackSessionMove;
  onOpenFolder?: () => void;
  sessionMutationBusy?: boolean;
  pendingSessionMutationIds?: PageActions['pendingSessionMutationIds'];
};

function SessionList({
  label,
  busy,
  sessions,
  children,
  ...props
}: SessionListProps & {
  label: string;
  busy?: boolean;
  sessions: readonly SessionSummary[];
  children?: ReactNode;
}) {
  const list = useRef<HTMLElement>(null);
  const lastOrder = useRef(sessions);
  useLayoutEffect(() => {
    const previous = lastOrder.current;
    lastOrder.current = sessions;
    // Moving a keyed row can restart its animation before animationstart fires.
    // Rejoin the document timeline before paint without remounting the spinner.
    if (!sessions.some((item, index) => item.sessionId !== previous[index]?.sessionId)) return;
    list.current
      ?.querySelectorAll<HTMLSpanElement>('.session-row [data-slot="spinner"]')
      .forEach(synchronizeSessionSpinner);
  }, [sessions]);
  return (
    <SidebarNavigationList
      ref={list}
      aria-label={label}
      aria-busy={busy || undefined}
      onKeyDown={navigateSessionRows}
    >
      {sessions.map((session) => (
        <SessionRow
          key={session.sessionId}
          session={session}
          selected={props.selected === session.sessionId}
          onOpen={session.pendingFirstSend ? undefined : props.onOpen}
          onManage={session.pendingFirstSend ? undefined : props.onManage}
          onOpenFolder={
            !session.pendingFirstSend && props.selected === session.sessionId
              ? props.onOpenFolder
              : undefined
          }
          sessionMenu={session.pendingFirstSend ? undefined : props.sessionMenu}
          sessionSections={props.sessionSections}
          trackSessionMove={props.trackSessionMove}
          mutationBusy={
            props.sessionMutationBusy || props.pendingSessionMutationIds?.has(session.sessionId)
          }
        />
      ))}
      {children}
    </SidebarNavigationList>
  );
}

function SidebarFold({
  id,
  expanded,
  className,
  children,
  ref,
}: {
  id: string;
  expanded: boolean;
  className: string;
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      id={id}
      ref={ref}
      className="sidebar-fold collapsible-motion-reveal"
      data-state={expanded ? 'open' : 'closed'}
      inert={!expanded}
    >
      <div className={`collapsible-motion-reveal-inner ${className}`}>{children}</div>
    </div>
  );
}

type SidebarSectionHeadingProps = {
  label: string;
  accessibleLabel?: string;
  contentId: string;
  expanded: boolean;
  onToggle: () => void;
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
  children?: ReactNode;
};

function SidebarSectionHeading({
  label,
  accessibleLabel,
  contentId,
  expanded,
  onToggle,
  onContextMenu,
  children,
}: SidebarSectionHeadingProps) {
  return (
    <div className="sidebar-navigation-heading nav-label">
      <Button
        className="session-section-toggle"
        variant="plain"
        aria-label={accessibleLabel}
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={onToggle}
        onContextMenu={onContextMenu}
      >
        <span>{label}</span>
        <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden="true" />
      </Button>
      {children}
    </div>
  );
}

type SectionMenuActions = {
  hasUnread: boolean;
  busy?: boolean;
  onAction: (action: SectionMenuAction, trigger: HTMLButtonElement) => void;
};

function SessionOrganizationGroup({
  label,
  sessions,
  sectionMenu,
  ...props
}: SessionListProps & {
  label: string;
  sessions: readonly SessionSummary[];
  sectionMenu?: SectionMenuActions;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(true);
  const heading = { label, contentId: id, expanded, onToggle: () => setExpanded(!expanded) };
  return (
    <section className="sidebar-organization-group" aria-label={label}>
      {sectionMenu ? (
        <ManagedSectionHeading {...heading} {...sectionMenu} />
      ) : (
        <SidebarSectionHeading {...heading} />
      )}
      <SidebarFold id={id} className="sidebar-sessions" expanded={expanded}>
        <SessionList label={`${label}会话`} sessions={sessions} {...props} />
      </SidebarFold>
    </section>
  );
}

function ManagedSectionHeading({
  hasUnread,
  busy,
  onAction,
  ...heading
}: SectionMenuActions & SidebarSectionHeadingProps) {
  const { trigger, open, changeOpen, pointerAnchor, openAtPointer } = useSidebarMenu(busy);
  const openingDialog = useRef(false);
  const select = (action: SectionMenuAction) => {
    if (!trigger.current) return;
    openingDialog.current = action === 'rename' || action === 'create';
    onAction(action, trigger.current);
  };
  return (
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <SidebarSectionHeading {...heading} onContextMenu={openAtPointer}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            className="session-section-menu-trigger"
            variant="plain"
            size="icon-xs"
            aria-label={`${heading.label} 更多操作`}
            disabled={busy}
          >
            <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
      </SidebarSectionHeading>
      <DropdownMenuContent
        align={pointerAnchor ? 'start' : 'end'}
        {...pointerAnchor}
        className="sidebar-menu session-menu"
        onCloseAutoFocus={(event) => {
          if (openingDialog.current) event.preventDefault();
          openingDialog.current = false;
        }}
      >
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => select('rename')}>
            <HugeiconsIcon icon={PencilEdit02Icon} aria-hidden="true" />
            重命名
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem disabled={!hasUnread} onSelect={() => select('read')}>
            <HugeiconsIcon icon={Tick02Icon} aria-hidden="true" />
            全部标为已读
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => select('create')}>
            <HugeiconsIcon icon={Add01Icon} aria-hidden="true" />
            新建分区
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => select('remove')}>
            <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
            移除分区
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function organizeSessionDirectory(
  workspaces: readonly WorkspaceSummary[],
  sections: readonly SessionSection[],
) {
  const pinned: SessionSummary[] = [];
  const groups = new Map(sections.map((section) => [section.id, [] as SessionSummary[]]));
  const unreadSections = new Set<string>();
  const projectSessions = new Map<string, readonly SessionSummary[]>();
  for (const workspace of workspaces) {
    if (workspace.state !== 'loaded') continue;
    const ungrouped = workspace.sessions.filter((session) => {
      if (session.pendingFirstSend) return true;
      if (session.sectionId && session.hasUnreadTurn) unreadSections.add(session.sectionId);
      const destination = session.pinned ? pinned : groups.get(session.sectionId ?? '');
      if (!destination) return true;
      destination.push(session);
      return false;
    });
    if (ungrouped.length !== workspace.sessions.length)
      projectSessions.set(workspace.id, ungrouped);
  }
  return {
    pinned: sortSessions(pinned),
    sections: sections.map((section) => ({
      ...section,
      sessions: sortSessions(groups.get(section.id) ?? []),
      hasUnread: unreadSections.has(section.id),
    })),
    projectSessions,
  };
}

const Workspace = memo(function Workspace({
  workspace,
  visibleSessions,
  ...props
}: Omit<DirectoryProps, 'workspaces'> &
  SessionListProps & {
    workspace: WorkspaceSummary;
    visibleSessions?: readonly SessionSummary[];
    onNewSession?: (workspaceId: string) => void;
    onRename?: PageActions['renameWorkspace'];
    onRemove?: (workspaceId: string) => void;
  }) {
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? workspace.state === 'loaded');
  const [visibleCount, setVisibleCount] = useState(5);
  const id = useId();
  const fold = useRef<HTMLDivElement>(null);
  const projectSessions = visibleSessions ?? workspace.sessions;
  const pendingFirstSession = projectSessions.find(
    (session) => session.pendingFirstSend,
  )?.sessionId;
  const openWorkspace = useCallback(() => {
    // Keep the full list during a closing animation so reversing it does not jump.
    if (fold.current?.offsetHeight === 0) setVisibleCount(5);
    setExpanded(true);
  }, []);
  useLayoutEffect(() => {
    if (pendingFirstSession) openWorkspace();
  }, [openWorkspace, pendingFirstSession]);
  const sortedSessions = useMemo(() => sortSessions(projectSessions), [projectSessions]);
  const sessions = useMemo(
    () => sortedSessions.slice(0, visibleCount),
    [sortedSessions, visibleCount],
  );
  const toggleExpanded = useCallback(() => {
    if (expanded) {
      setExpanded(false);
    } else {
      openWorkspace();
      if (workspace.state === 'idle') props.onExpand?.(workspace.id);
    }
  }, [expanded, openWorkspace, workspace.state, workspace.id, props.onExpand]);
  return (
    <section className="workspace-group" data-workspace-id={workspace.id}>
      <WorkspaceHeader
        id={workspace.id}
        label={workspace.label}
        projectless={workspace.projectless}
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
      <SidebarFold id={id} className="sidebar-sessions" expanded={expanded} ref={fold}>
        {workspace.state === 'unavailable' && (
          <SidebarNavigationButton onClick={() => props.onExpand?.(workspace.id)}>
            会话暂不可用 · 重试
          </SidebarNavigationButton>
        )}
        <SessionList
          label={workspace.projectless ? `${workspace.label}的会话` : '当前项目会话'}
          onOpenFolder={props.onOpenFolder}
          busy={workspace.state === 'loading'}
          sessions={sessions}
          selected={props.selected}
          onOpen={props.onOpen}
          onManage={props.onManage}
          sessionMenu={props.sessionMenu}
          sessionSections={props.sessionSections}
          trackSessionMove={props.trackSessionMove}
          sessionMutationBusy={props.sessionMutationBusy}
          pendingSessionMutationIds={props.pendingSessionMutationIds}
        >
          {projectSessions.length > visibleCount && (
            <SidebarNavigationButton
              variant="ghost"
              className="session-row session-load-more"
              onClick={() => setVisibleCount((count) => count + 10)}
            >
              展开更多
            </SidebarNavigationButton>
          )}
          {!workspace.sessions.length && workspace.state === 'loaded' && (
            <p className="empty-list">暂无聊天</p>
          )}
        </SessionList>
      </SidebarFold>
    </section>
  );
});

/** Only granted operations are supplied by the entry point. Absence means unavailable. */
export interface PageActions {
  openProjectlessFolder?: () => void;
  newSession?: () => void;
  resumeNewConversation?: () => void;
  newWorkspaceSession?: (workspaceId: string) => void;
  addWorkspace?: () => void;
  renameWorkspace?: (workspaceId: string, trigger: HTMLButtonElement) => void;
  removeWorkspace?: (workspaceId: string) => void;
  workspaceRemovalResults?: readonly { id: string; label: string }[];
  lookupWorkspaceRemoval?: (id: string) => void;
  manageSession?: (id: string, kind: 'rename' | 'delete', trigger: HTMLButtonElement) => void;
  sessionMenu?: {
    setPinned?(id: string, pinned: boolean): void;
    setUnread?(id: string, unread: boolean): void;
    moveToSection?(id: string, sectionId: string | null): void;
    createSection?(id: string, trigger: HTMLButtonElement): void;
    fork?(id: string): void;
    copyMarkdown?(id: string): void;
    permanentDelete?: boolean;
  };
  sessionSections?: readonly { id: string; name: string }[];
  manageSessionSection?: (
    sectionId: string,
    action: 'rename' | 'read' | 'create' | 'remove',
    trigger: HTMLButtonElement,
  ) => void;
  sessionSectionBusy?: boolean;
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
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const directoryContent = useRef<HTMLDivElement>(null);
  const movedSession = useRef<{ id: string; trigger: HTMLButtonElement } | undefined>(undefined);
  const removedSectionTrigger = useRef<HTMLButtonElement>(null);
  const searchId = useId();
  const projectsId = useId();
  const trackSessionMove = useCallback<TrackSessionMove>((id, trigger) => {
    movedSession.current = { id, trigger };
  }, []);
  const organization = useMemo(
    () =>
      actions.sessionSections
        ? organizeSessionDirectory(props.workspaces, actions.sessionSections)
        : undefined,
    [actions.sessionSections, props.workspaces],
  );
  useLayoutEffect(() => {
    const trigger = removedSectionTrigger.current;
    const content = directoryContent.current;
    if (!organization || !trigger || trigger.isConnected || !content) return;
    removedSectionTrigger.current = null;
    if (content.ownerDocument.activeElement === content.ownerDocument.body)
      content
        .querySelector<HTMLButtonElement>(`[aria-controls="${projectsId}"]`)
        ?.focus({ preventScroll: true });
  }, [organization, projectsId]);
  useLayoutEffect(() => {
    const move = movedSession.current;
    const content = directoryContent.current;
    if (!organization || !move || move.trigger.isConnected || !content) return;
    movedSession.current = undefined;
    const document = content.ownerDocument;
    // Let the newly focused editor or an active dialog retain focus.
    if (document.activeElement !== document.body || content.closest('[hidden], [inert]')) return;
    const row = Array.from(content.querySelectorAll<HTMLElement>('.session-heading')).find(
      (candidate) => candidate.dataset.sessionId === move.id,
    );
    const closedFold = row?.closest('.sidebar-fold[inert]');
    if (row && !closedFold) {
      row.querySelector<HTMLButtonElement>('.session-row:not(:disabled)')?.focus();
    } else {
      const workspace = props.workspaces.find((item) =>
        item.sessions.some((session) => session.sessionId === move.id),
      );
      const project = Array.from(content.querySelectorAll<HTMLElement>('.workspace-group')).find(
        (candidate) => candidate.dataset.workspaceId === workspace?.id,
      );
      const closedProjects = (row ?? project)
        ?.closest('.sidebar-project-list')
        ?.closest('.sidebar-fold[inert]');
      (closedProjects?.parentElement ?? closedFold?.parentElement ?? project)
        ?.querySelector<HTMLButtonElement>('button[aria-expanded]')
        ?.focus();
    }
  }, [organization, props.workspaces]);
  const sessionListProps: SessionListProps = {
    selected: props.selected,
    onOpen: props.onOpen,
    onManage: actions.manageSession,
    sessionMenu: actions.sessionMenu,
    sessionSections: actions.sessionSections,
    trackSessionMove,
    sessionMutationBusy: props.mutationBusy || actions.sessionMutationBusy,
    pendingSessionMutationIds: actions.pendingSessionMutationIds,
  };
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
  const projectActions = (
    <>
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
    </>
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
      {!organization && (
        <SidebarNavigationHeading className="nav-label" label="项目">
          {projectActions}
        </SidebarNavigationHeading>
      )}
      {searchOpen &&
        props.sessionSearch &&
        (props.sessionSearch.render ? (
          props.sessionSearch.render(searchProps)
        ) : (
          <SessionSearch key={props.sessionSearch.scope} {...searchProps} />
        ))}
      <TooltipProvider delayDuration={500} skipDelayDuration={300}>
        <ScrollArea className="workspace-directory">
          <div className="workspace-directory-content" ref={directoryContent}>
            {!!organization?.pinned.length && (
              <SessionOrganizationGroup
                label="置顶"
                sessions={organization.pinned}
                {...sessionListProps}
              />
            )}
            {organization?.sections.map((section) => (
              <SessionOrganizationGroup
                key={section.id}
                label={section.name}
                sessions={section.sessions}
                sectionMenu={
                  actions.manageSessionSection && {
                    hasUnread: section.hasUnread,
                    busy: props.mutationBusy || actions.sessionSectionBusy,
                    onAction: (action, trigger) => {
                      if (action === 'remove') removedSectionTrigger.current = trigger;
                      actions.manageSessionSection?.(section.id, action, trigger);
                    },
                  }
                }
                {...sessionListProps}
              />
            ))}
            <section
              className={organization ? 'sidebar-organization-group' : undefined}
              aria-label={organization ? '项目' : undefined}
            >
              {organization && (
                <SidebarSectionHeading
                  label="项目"
                  accessibleLabel="项目列表"
                  contentId={projectsId}
                  expanded={projectsExpanded}
                  onToggle={() => setProjectsExpanded(!projectsExpanded)}
                >
                  {projectActions}
                </SidebarSectionHeading>
              )}
              <SidebarFold
                id={projectsId}
                className="sidebar-project-list"
                expanded={!organization || projectsExpanded}
              >
                {props.workspaces.map((workspace) => (
                  <Workspace
                    key={workspace.id}
                    {...sessionListProps}
                    workspace={workspace}
                    visibleSessions={organization?.projectSessions.get(workspace.id)}
                    selected={
                      selectedSessionWorkspace === workspace.id ? props.selected : undefined
                    }
                    selectedWorkspace={
                      props.selectedWorkspace === workspace.id ? workspace.id : undefined
                    }
                    busy={props.busy}
                    mutationBusy={props.mutationBusy}
                    defaultExpanded={props.defaultExpanded}
                    onManage={workspace.state === 'loaded' ? actions.manageSession : undefined}
                    sessionMenu={workspace.state === 'loaded' ? actions.sessionMenu : undefined}
                    onExpand={props.onExpand}
                    onNewSession={actions.newWorkspaceSession}
                    onRename={workspace.projectless ? undefined : actions.renameWorkspace}
                    onRemove={workspace.projectless ? undefined : actions.removeWorkspace}
                    onOpenFolder={workspace.projectless ? actions.openProjectlessFolder : undefined}
                  />
                ))}
              </SidebarFold>
            </section>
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
