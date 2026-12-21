import {
  AlarmClockIcon,
  ArrowDown01Icon,
  Clock01Icon,
  CommentAdd01Icon,
  Folder01Icon,
  Folder02Icon,
  FolderPlusIcon,
  Home03Icon,
  LibraryIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PuzzleIcon,
  Search01Icon,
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
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { ScrollArea } from './components/ui/scroll-area';
import { Spinner } from './components/ui/spinner';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { currentLanguage, useTranslation } from './i18n';
import { SessionSearch, type SessionSearchProps } from './SessionSearch';
import { SettingsNavigationIcon } from './SettingsNavigationIcon';
import {
  SidebarNavigationAction,
  SidebarNavigationButton,
  SidebarNavigationHeading,
  SidebarNavigationList,
} from './SidebarNavigationAction';
import {
  type SidebarMenuEntries,
  type SidebarMenuIcon,
  SidebarMenuItems,
  type SidebarSectionEntries,
  useSidebarMenu,
} from './sidebar-menu';
import { useSidebarSessionWindow } from './sidebar-session-window';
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
    : date.toLocaleString(currentLanguage(), {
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

function synchronizeSessionSpinners(node: HTMLElement | null) {
  for (const animation of node?.getAnimations?.({ subtree: true }) ?? []) {
    if (
      'animationName' in animation &&
      animation.animationName === 'loading-ring-rotate' &&
      animation.startTime !== 0
    )
      animation.startTime = 0;
  }
}

export interface SidebarPagingActions {
  readonly moreWorkspaces: boolean;
  readonly page: (
    action:
      | { kind: 'workspaces.more' }
      | { kind: 'workspace.open' | 'workspace.close' | 'sessions.more'; workspaceId: string },
  ) => void;
}
export interface DirectoryProps {
  paging?: SidebarPagingActions;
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
  let sorted = sessions
    .map((session) => ({
      session,
      time: session.updatedAt
        ? updatedTime(session.updatedAt)
        : (session.localFirstSort?.sentAt ?? Number.NEGATIVE_INFINITY),
    }))
    .sort((a, b) => b.time - a.time)
    .map(({ session }) => session);
  // Keep newer sends ahead, moving only earlier turns that crossed the first reply.
  const protectedRows = sorted.filter((row) => row.localFirstSort);
  for (const row of protectedRows.reverse()) {
    const index = sorted.indexOf(row);
    if (index <= 0) continue;
    const earlier = row.localFirstSort!.earlierSessions;
    const ahead = sorted.slice(0, index);
    sorted = [
      ...ahead.filter((other) => !earlier.has(other.sessionId)),
      row,
      ...ahead.filter((other) => earlier.has(other.sessionId)),
      ...sorted.slice(index + 1),
    ];
  }
  return sorted;
}

// Retain only the ordering inputs and permutation. Status and title updates
// still render the newest rows without running the comparator again.
function sameFirstSort(a: SessionSummary['localFirstSort'], b: SessionSummary['localFirstSort']) {
  if (a === b) return true;
  if (!a || !b || a.sentAt !== b.sentAt || a.earlierSessions.size !== b.earlierSessions.size)
    return false;
  for (const id of a.earlierSessions) if (!b.earlierSessions.has(id)) return false;
  return true;
}

function createSessionOrder() {
  let keys: Pick<SessionSummary, 'sessionId' | 'updatedAt' | 'localFirstSort'>[] = [];
  let order: number[] = [];
  return (rows: readonly SessionSummary[]) => {
    if (
      rows.length !== keys.length ||
      rows.some(
        (row, i) =>
          row.sessionId !== keys[i]!.sessionId ||
          row.updatedAt !== keys[i]!.updatedAt ||
          !sameFirstSort(row.localFirstSort, keys[i]!.localFirstSort),
      )
    ) {
      keys = rows.map(({ sessionId, updatedAt, localFirstSort }) => ({
        sessionId,
        updatedAt,
        localFirstSort,
      }));
      const indexes = new Map(rows.map((row, index) => [row, index]));
      order = sortSessions(rows).map((row) => indexes.get(row)!);
    }
    return order.map((index) => rows[index]!);
  };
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
  onProjectFolder?: PageActions['openProjectFolder'];
  onRename?: PageActions['renameWorkspace'];
  onRemove?: (workspaceId: string) => void;
}) {
  const copy = useTranslation('common');

  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [tooltipNeedsHover, setTooltipNeedsHover] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const {
    trigger: moreTrigger,
    open,
    active: moreOpen,
    openingDialog: openingRename,
    changeOpen,
    pointerAnchor,
    openAtPointer,
  } = useSidebarMenu(props.busy || props.mutationBusy, entries, () => {
    setTooltipOpen(false);
    setTooltipNeedsHover(true);
  });
  const canStartConversation = props.onNewSession && props.state !== 'unavailable' && !props.muted;
  const newSession = canStartConversation && (
    <Button
      className="ghost space-new-session"
      variant="ghost"
      size={props.projectless ? 'icon-sm' : 'icon-xs'}
      aria-label={copy('newIn', { name: props.label })}
      title={copy('newChat')}
      disabled={props.mutationBusy}
      onClick={() => props.onNewSession?.(props.id)}
    >
      <HugeiconsIcon icon={CommentAdd01Icon} aria-hidden="true" />
    </Button>
  );
  if (props.projectless)
    return (
      <SidebarSectionHeading
        label={props.label}
        contentId={props.listId}
        expanded={props.expanded}
        onToggle={props.onToggle}
        selected={props.selected}
      >
        {newSession}
      </SidebarSectionHeading>
    );
  const canRename = props.onRename && props.state !== 'unavailable';
  function entries(): SidebarMenuEntries {
    const items: SidebarMenuEntries = [];
    if (canRename)
      items.push({
        id: 'rename',
        label: copy('editName'),
        icon: 'edit',
        disabled: props.mutationBusy,
        select: () => {
          const trigger = moreTrigger.current;
          if (!trigger) return;
          openingRename.current = true;
          props.onRename?.(props.id, trigger);
        },
      });
    if (props.onProjectFolder) {
      const platform = globalThis.document?.documentElement.dataset.platform;
      items.push({
        id: 'folder',
        label: copy(
          platform === 'macos'
            ? 'projectFinder'
            : platform === 'windows'
              ? 'projectExplorer'
              : 'folder',
        ),
        icon: 'folder',
        disabled: props.state === 'unavailable' || props.muted,
        select: () => props.onProjectFolder?.(props.id),
      });
    }
    if (props.onRemove)
      items.push({
        id: 'remove',
        label: copy('removeProject'),
        icon: 'trash',
        className: 'space-remove',
        ariaLabel: copy('removeNamed', { name: props.label }),
        disabled: props.busy || props.mutationBusy,
        select: () => props.onRemove?.(props.id),
      });
    return items;
  }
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
            aria-description={props.muted ? copy('unavailable') : undefined}
            aria-current={props.selected ? 'page' : undefined}
            aria-expanded={props.expanded}
            aria-controls={props.listId}
            onClick={props.onToggle}
            onContextMenu={openAtPointer}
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
            {(props.onRemove || canRename || props.onProjectFolder) && (
              <DropdownMenu open={open} onOpenChange={changeOpen}>
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={moreTrigger}
                    className="ghost space-more"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={copy('actions', { name: props.label })}
                    title={copy('more')}
                    disabled={props.busy || props.mutationBusy}
                  >
                    <HugeiconsIcon icon={MoreHorizontalIcon} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  {...pointerAnchor}
                  className="sidebar-menu"
                  aria-label={copy('actions', { name: props.label })}
                  onCloseAutoFocus={(event) => {
                    if (openingRename.current || !heading.current?.matches(':hover'))
                      event.preventDefault();
                    openingRename.current = false;
                  }}
                >
                  <SidebarMenuItems entries={entries} />
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {newSession}
          </span>
        </div>
      </TooltipTrigger>
      {!moreOpen && !tooltipNeedsHover && (
        <TooltipContent className="kite-client directory-tooltip" side="right" sideOffset={8}>
          <strong>{props.label}</strong>
          {(props.state === 'loaded' || props.hasSessions) && (
            <span>{copy('count', { count: props.sessionCount })}</span>
          )}
        </TooltipContent>
      )}
    </Tooltip>
  );
});

type SessionRowProps = {
  session: SessionSummary;
  selected: boolean;
  onOpen?: (id: string) => void;
  onManage?: PageActions['manageSession'];
  sessionMenu?: SessionMenuActions;
  sessionSections?: readonly SessionSection[];
  trackSessionMove?: TrackSessionMove;
  onOpenFolder?: () => void;
  mutationBusy?: boolean;
  onMenuState?: (id: string, open: boolean) => void;
};

function useSessionActions(
  {
    session,
    onManage,
    sessionMenu,
    sessionSections,
    trackSessionMove,
    onOpenFolder,
    mutationBusy,
  }: SessionRowProps,
  onVisibilityChange?: () => void,
) {
  const copy = useTranslation('common');
  const menuLabel = copy('actions', { name: session.displayName });
  const showPinned = !!sessionSections && !!session.pinned;
  const canPin = !!sessionMenu?.setPinned;
  const pinLabel = session.pinned ? copy('unpin') : copy('pin');
  const pinWeight: 'fill' | 'regular' = session.pinned ? 'fill' : 'regular';
  const unreadLabel = sessionMenu ? copy('unread') : copy('recent');
  const canOrganize =
    !!sessionSections &&
    !!(
      sessionMenu?.createSection ||
      (sessionMenu?.moveToSection && (sessionSections.length > 0 || session.sectionId))
    );
  const hasBasicActions = !!(onManage || canPin || sessionMenu?.setUnread);
  const hasAdditionalActions = !!(canOrganize || sessionMenu?.fork || sessionMenu?.copyMarkdown);
  const hasMenu = hasBasicActions || hasAdditionalActions;
  const {
    trigger: row,
    openingDialog,
    open,
    active,
    changeOpen,
    pointerAnchor,
    openAtPointer,
    openContextMenu,
  } = useSidebarMenu(!hasMenu || mutationBusy, entries, onVisibilityChange);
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

  function entries(): SidebarMenuEntries {
    const items: SidebarMenuEntries = [];
    if (onOpenFolder)
      items.push({ id: 'folder', label: copy('folder'), icon: 'folder', select: onOpenFolder });
    if (onManage)
      items.push({
        id: 'rename',
        label: copy('rename'),
        icon: 'edit',
        select: () => openDialog('rename'),
      });
    if (canPin)
      items.push({
        id: 'pin',
        label: pinLabel,
        icon: session.pinned ? 'unpin' : 'pin',
        select: togglePinned,
      });
    if (sessionMenu?.setUnread)
      items.push({
        id: 'unread',
        label: session.hasUnreadTurn ? copy('read') : copy('markUnread'),
        icon: session.hasUnreadTurn ? 'read' : 'unread',
        select: () => sessionMenu.setUnread?.(session.sessionId, !session.hasUnreadTurn),
      });
    if (hasBasicActions && hasAdditionalActions) items.push(null);
    if (canOrganize && sessionSections) {
      const sections: SidebarSectionEntries = [];
      if (sessionMenu?.createSection)
        sections.push({
          id: 'new-section',
          label: copy('newSection'),
          icon: 'add',
          select: () => openDialog('new-section'),
        });
      if (sessionMenu?.moveToSection) {
        const move = (id: string | null) =>
          applyLayoutAction(() => sessionMenu.moveToSection?.(session.sessionId, id));
        if (sections.length && (sessionSections.length || session.sectionId)) sections.push(null);
        for (const section of sessionSections) {
          const current = section.id === session.sectionId;
          sections.push({
            id: `section-${section.id}`,
            label: current ? section.name : copy('moveToSection', { name: section.name }),
            checked: current,
            disabled: current,
            icon: 'section',
            select: () => move(section.id),
          });
        }
        if (session.sectionId)
          sections.push({
            id: 'leave-section',
            label: copy('moveOut'),
            icon: 'section',
            select: () => move(null),
          });
      }
      items.push({ sections });
    }
    if (sessionMenu?.fork)
      items.push({
        id: 'fork',
        label: copy('fork'),
        icon: 'fork',
        select: () => sessionMenu.fork?.(session.sessionId),
      });
    if (sessionMenu?.copyMarkdown)
      items.push({
        id: 'copy',
        label: copy('copyMd'),
        icon: 'copy',
        select: () => sessionMenu.copyMarkdown?.(session.sessionId),
      });
    if (onManage) {
      if (sessionMenu) items.push(null);
      items.push({
        id: 'delete',
        label: sessionMenu?.permanentDelete ? copy('deleteForever') : copy('delete'),
        icon: 'trash',
        className: 'session-menu-delete',
        select: () => openDialog('delete'),
      });
    }
    return items;
  }

  return {
    menuLabel,
    showPinned,
    canPin,
    pinLabel,
    pinWeight,
    unreadLabel,
    hasMenu,
    row,
    openingDialog,
    open,
    active,
    changeOpen,
    pointerAnchor,
    openAtPointer,
    openContextMenu,
    togglePinned,
    openDialog,
    entries,
  };
}

export function SessionTitleMenu({
  session,
  actions,
  children,
  projectless,
}: {
  session: SessionSummary;
  actions: PageActions;
  children: ReactNode;
  projectless?: boolean;
}) {
  const busy =
    actions.sessionMutationBusy || actions.pendingSessionMutationIds?.has(session.sessionId);
  const editorHost = useRef<HTMLSpanElement>(null);
  const closingClick = useRef(false);
  const { row, hasMenu, open, changeOpen, entries, menuLabel, openingDialog } = useSessionActions({
    session,
    selected: true,
    onManage: actions.manageSession,
    sessionMenu: actions.sessionMenu,
    sessionSections: actions.sessionSections,
    mutationBusy: busy,
    onOpenFolder: projectless ? actions.openProjectlessFolder : undefined,
  });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelClick = useCallback(() => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (busy || !hasMenu) {
      cancelClick();
      if (open) changeOpen(false);
    }
  }, [busy, hasMenu, open, changeOpen, cancelClick]);
  useLayoutEffect(() => cancelClick, [cancelClick]);
  if (!hasMenu) return children;
  return (
    <DropdownMenu modal={false} open={open && !busy} onOpenChange={changeOpen}>
      <span ref={editorHost} className="session-title-editor" />
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="session-title-menu"
          aria-label={menuLabel}
          disabled={busy}
          ref={row}
          onPointerDown={(event) => {
            // Radix dismisses on pointer down, before the trigger receives its click.
            closingClick.current = open;
            if (event.button === 0 && !open) {
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
            }
          }}
          onClick={(event) => {
            cancelClick();
            if (closingClick.current && event.detail) {
              closingClick.current = false;
              changeOpen(false);
              return;
            }
            if (
              open ||
              !actions.manageSession ||
              !event.detail ||
              !(event.target as Element).closest('strong')
            )
              changeOpen(!open);
            else if (event.detail === 1) timer.current = setTimeout(() => changeOpen(true), 260);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') cancelClick();
          }}
          onBlur={cancelClick}
          onDoubleClick={(event) => {
            if (!actions.manageSession || !(event.target as Element).closest('strong')) return;
            event.stopPropagation();
            cancelClick();
            changeOpen(false);
            if (row.current && editorHost.current) {
              openingDialog.current = true;
              actions.manageSession(session.sessionId, 'rename', row.current, editorHost.current);
            }
          }}
        >
          {children}
          <HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="sidebar-menu session-menu"
        aria-label={menuLabel}
        onCloseAutoFocus={(event) => {
          if (openingDialog.current) event.preventDefault();
        }}
      >
        <SidebarMenuItems entries={entries} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const SessionRow = memo(function SessionRow(props: SessionRowProps) {
  const { session, selected, onOpen, sessionMenu, mutationBusy, onMenuState } = props;
  const copy = useTranslation('common');

  const [tooltipOpen, setTooltipOpen] = useState(false);
  const awaitingInteraction = Boolean(session.pendingInteractions);
  const runBusy = session.status === 'running' || session.status === 'waiting_execution';
  const worktreeLabel =
    session.worktreePreparation === 'creating'
      ? copy('creating')
      : session.worktreePreparation === 'cancelling'
        ? copy('cancelTree')
        : session.worktreePreparation === 'continuing'
          ? copy('switchProject')
          : undefined;
  const statusLabel = (!runBusy && worktreeLabel) || sessionStatusLabel(session.status);
  const {
    menuLabel,
    showPinned,
    canPin,
    pinLabel,
    pinWeight,
    unreadLabel,
    hasMenu,
    row,
    openingDialog,
    open,
    active,
    changeOpen,
    pointerAnchor,
    openAtPointer,
    openContextMenu,
    togglePinned,
    entries,
  } = useSessionActions(props, () => setTooltipOpen(false));
  const menuVisible = active && hasMenu && !mutationBusy;
  const onContextMenu = hasMenu ? openAtPointer : undefined;
  useLayoutEffect(() => {
    if (!menuVisible) return;
    onMenuState?.(session.sessionId, true);
    return () => onMenuState?.(session.sessionId, false);
  }, [menuVisible, onMenuState, session.sessionId]);

  useEffect(() => {
    if (open && (!hasMenu || mutationBusy)) changeOpen(false);
  }, [open, hasMenu, mutationBusy, changeOpen]);

  return (
    <Tooltip open={tooltipOpen && !menuVisible} onOpenChange={setTooltipOpen}>
      <TooltipTrigger asChild>
        <div
          className={`session-heading${selected ? ' selected' : ''}`}
          data-menu-active={menuVisible || undefined}
          data-session-id={session.sessionId}
          onPointerLeave={(event) => synchronizeSessionSpinners(event.currentTarget)}
        >
          <SidebarNavigationButton
            ref={row}
            className={`session-row ${selected ? 'selected' : ''}`}
            aria-label={session.displayName}
            aria-keyshortcuts={hasMenu && !mutationBusy ? 'Shift+F10' : undefined}
            aria-description={
              [
                awaitingInteraction ? copy('awaiting') : statusLabel,
                session.hasUnreadTurn && unreadLabel,
                showPinned && copy('pinned'),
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
                void openContextMenu();
              }
            }}
          >
            <span className="nav-copy">
              <strong>{session.displayName}</strong>
            </span>
            {awaitingInteraction ? (
              <Badge>{copy('awaiting')}</Badge>
            ) : runBusy || worktreeLabel || session.pendingFirstSend ? (
              <Spinner
                ref={synchronizeSessionSpinners}
                onAnimationStart={(event) => {
                  if (event.animationName === 'loading-ring-rotate')
                    synchronizeSessionSpinners(event.currentTarget);
                }}
                aria-label={
                  session.pendingFirstSend
                    ? copy('preparing')
                    : runBusy
                      ? copy('running')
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
            <DropdownMenu
              modal={!sessionMenu}
              open={open && !mutationBusy}
              onOpenChange={changeOpen}
            >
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
                <SidebarMenuItems entries={entries} />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent className="kite-client directory-tooltip" side="right" sideOffset={8}>
        <strong>{session.displayName}</strong>
        <SessionTooltipTime updatedAt={session.updatedAt} />
      </TooltipContent>
    </Tooltip>
  );
});

type SessionListProps = {
  selected?: string;
  movedSessionId?: string;
  deferDistantGroups?: boolean;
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
  const virtual = sessions.length > 24;
  const sessionWindow = useSidebarSessionWindow(
    sessions,
    virtual,
    props.selected,
    !!props.onOpen,
    props.movedSessionId,
    !!props.deferDistantGroups,
  );
  const retainInteractions = virtual || props.deferDistantGroups;
  const lastOrder = useRef(sessions);
  useLayoutEffect(() => {
    const previous = lastOrder.current;
    lastOrder.current = sessions;
    // Moving a keyed row can restart its animation before animationstart fires.
    // Rejoin the document timeline before paint without remounting the spinner.
    if (!sessions.some((item, index) => item.sessionId !== previous[index]?.sessionId)) return;
    synchronizeSessionSpinners(sessionWindow.list.current);
  }, [sessions, sessionWindow.list]);
  return (
    <SidebarNavigationList
      ref={sessionWindow.list}
      aria-label={label}
      aria-busy={busy || undefined}
      onFocusCapture={retainInteractions ? sessionWindow.onFocusCapture : undefined}
      onBlurCapture={retainInteractions ? sessionWindow.onBlurCapture : undefined}
      onKeyDown={(event) => {
        if (!sessionWindow.onKeyDown(event)) navigateSessionRows(event);
      }}
    >
      {sessionWindow.renderRows((index) => {
        const session = sessions[index]!;
        return (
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
            onMenuState={retainInteractions ? sessionWindow.setMenuOpen : undefined}
            mutationBusy={
              props.sessionMutationBusy || props.pendingSessionMutationIds?.has(session.sessionId)
            }
          />
        );
      })}
      {children}
    </SidebarNavigationList>
  );
}

function SidebarFold({
  id,
  expanded,
  className,
  clipBelowHeading,
  children,
  ref,
}: {
  id: string;
  expanded: boolean;
  className: string;
  clipBelowHeading?: boolean;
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
      <div className={`collapsible-motion-reveal-inner ${className}`}>
        {clipBelowHeading ? (
          <div className="sidebar-scroll-frame">
            <div className="sidebar-scroll-clip">
              <div className="sidebar-scroll-rows">{children}</div>
            </div>
          </div>
        ) : (
          children
        )}
      </div>
    </div>
  );
}

type SidebarSectionHeadingProps = {
  label: string;
  accessibleLabel?: string;
  selected?: boolean;
  contentId: string;
  expanded: boolean;
  onToggle: () => void;
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
  children?: ReactNode;
};

function SidebarSectionHeading({
  label,
  accessibleLabel,
  selected,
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
        aria-current={selected ? 'page' : undefined}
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
  const copy = useTranslation('common');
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
      <SidebarFold id={id} className="sidebar-sessions" expanded={expanded} clipBelowHeading>
        <SessionList label={copy('sectionChats', { name: label })} sessions={sessions} {...props} />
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
  const copy = useTranslation('common');

  const { trigger, openingDialog, open, changeOpen, pointerAnchor, openAtPointer } = useSidebarMenu(
    busy,
    entries,
  );
  function entries(): SidebarMenuEntries {
    function item(
      action: SectionMenuAction,
      label: string,
      icon: SidebarMenuIcon,
      disabled = false,
    ) {
      return {
        id: action,
        label,
        icon,
        disabled,
        select: () => {
          if (!trigger.current) return;
          openingDialog.current = action === 'rename' || action === 'create';
          onAction(action, trigger.current);
        },
      };
    }
    return [
      item('rename', copy('rename'), 'edit'),
      null,
      item('read', copy('allRead'), 'check', !hasUnread),
      null,
      item('create', copy('section'), 'add'),
      item('remove', copy('removeSection'), 'remove'),
    ];
  }
  return (
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <SidebarSectionHeading {...heading} onContextMenu={openAtPointer}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            className="session-section-menu-trigger"
            variant="plain"
            size="icon-xs"
            aria-label={copy('actions', { name: heading.label })}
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
        <SidebarMenuItems entries={entries} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function organizeSessionDirectory(
  workspaces: readonly WorkspaceSummary[],
  sections: readonly SessionSection[],
  ordered: ReturnType<typeof createSessionOrder>,
) {
  const grouped: SessionSummary[] = [];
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
      grouped.push(session);
      return false;
    });
    if (ungrouped.length !== workspace.sessions.length)
      projectSessions.set(workspace.id, ungrouped);
  }
  for (const session of ordered(grouped))
    (session.pinned ? pinned : groups.get(session.sectionId!)!).push(session);
  return {
    pinned,
    sections: sections.map((section) => ({
      ...section,
      sessions: groups.get(section.id) ?? [],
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
    onProjectFolder?: PageActions['openProjectFolder'];
    onRename?: PageActions['renameWorkspace'];
    onRemove?: (workspaceId: string) => void;
  }) {
  const copy = useTranslation('common');

  const [expanded, setExpanded] = useState(props.defaultExpanded ?? workspace.state === 'loaded');
  const [visibleCount, setVisibleCount] = useState(5);
  const id = useId();
  const fold = useRef<HTMLDivElement>(null);
  const pendingPageClose = useRef(false);
  const projectSessions = visibleSessions ?? workspace.sessions;
  const pendingFirstSession = projectSessions.find(
    (session) => session.pendingFirstSend,
  )?.sessionId;
  const openWorkspace = useCallback(() => {
    pendingPageClose.current = false;
    // Keep the full list during a closing animation so reversing it does not jump.
    if (fold.current?.offsetHeight === 0) setVisibleCount(5);
    setExpanded(true);
  }, []);
  useLayoutEffect(() => {
    if (pendingFirstSession) openWorkspace();
  }, [openWorkspace, pendingFirstSession]);
  const focusedSession = props.paging ? props.selected : undefined;
  useLayoutEffect(() => {
    if (focusedSession) openWorkspace();
  }, [focusedSession, openWorkspace]);
  const ordered = useMemo(createSessionOrder, []);
  const sortedSessions = useMemo(() => ordered(projectSessions), [ordered, projectSessions]);
  const sessions = useMemo(
    () => sortedSessions.slice(0, visibleCount),
    [sortedSessions, visibleCount],
  );
  const hasMore = projectSessions.length > visibleCount || workspace.hasMoreSessions;
  const showEmpty = workspace.state === 'loaded' && !workspace.sessions.length && !hasMore;
  const hasFoldContent =
    sessions.length > 0 || hasMore || showEmpty || workspace.state === 'unavailable';
  const pageWorkspace = useCallback(
    (kind: 'workspace.open' | 'workspace.close' | 'sessions.more') => {
      for (const workspaceId of workspace.pagingWorkspaceIds ?? [workspace.id])
        props.paging?.page({ kind, workspaceId });
    },
    [props.paging, workspace.id, workspace.pagingWorkspaceIds],
  );
  useLayoutEffect(() => {
    if (expanded || !pendingPageClose.current) return;
    let active = true;
    const close = () => {
      if (!active || !pendingPageClose.current) return;
      pendingPageClose.current = false;
      pageWorkspace('workspace.close');
    };
    // The paged directory drops the sessions on close. Keep their height until
    // the fold finishes, including when a large group uses virtual rows.
    const motion = fold.current
      ?.getAnimations?.()
      .find(
        (animation) =>
          'transitionProperty' in animation &&
          (animation.transitionProperty === 'height' ||
            animation.transitionProperty === 'grid-template-rows'),
      );
    if (motion) void motion.finished.then(close, close);
    else close();
    return () => {
      active = false;
    };
  }, [expanded, pageWorkspace]);
  const toggleExpanded = useCallback(() => {
    if (expanded) {
      pendingPageClose.current = !!props.paging;
      setExpanded(false);
    } else {
      openWorkspace();
      if (props.paging) pageWorkspace('workspace.open');
      else if (workspace.state === 'idle') props.onExpand?.(workspace.id);
    }
  }, [
    expanded,
    openWorkspace,
    workspace.state,
    workspace.id,
    props.onExpand,
    props.paging,
    pageWorkspace,
  ]);
  return (
    <section
      className={
        workspace.projectless ? 'workspace-group sidebar-organization-group' : 'workspace-group'
      }
      data-workspace-id={workspace.id}
      aria-label={workspace.projectless ? workspace.label : undefined}
    >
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
        onProjectFolder={props.onProjectFolder}
        onRename={props.onRename}
        onRemove={props.onRemove}
      />
      <SidebarFold
        id={id}
        className="sidebar-sessions"
        expanded={expanded && hasFoldContent}
        clipBelowHeading={workspace.projectless}
        ref={fold}
      >
        {workspace.state === 'unavailable' && (
          <SidebarNavigationButton onClick={() => props.onExpand?.(workspace.id)}>
            {copy('chatRetry')}
          </SidebarNavigationButton>
        )}
        <SessionList
          label={
            workspace.projectless
              ? copy('workspaceChats', { name: workspace.label })
              : copy('projectChats')
          }
          onOpenFolder={props.onOpenFolder}
          busy={workspace.state === 'loading'}
          sessions={sessions}
          selected={props.selected}
          movedSessionId={props.movedSessionId}
          deferDistantGroups={props.deferDistantGroups}
          onOpen={props.onOpen}
          onManage={props.onManage}
          sessionMenu={props.sessionMenu}
          sessionSections={props.sessionSections}
          trackSessionMove={props.trackSessionMove}
          sessionMutationBusy={props.sessionMutationBusy}
          pendingSessionMutationIds={props.pendingSessionMutationIds}
        >
          {hasMore && (
            <SidebarNavigationButton
              variant="ghost"
              className="session-row session-load-more"
              onClick={() => {
                if (workspace.hasMoreSessions && projectSessions.length <= visibleCount)
                  pageWorkspace('sessions.more');
                setVisibleCount((count) => count + 10);
              }}
            >
              {copy('showMore')}
            </SidebarNavigationButton>
          )}
          {showEmpty && <p className="empty-list">{copy('empty')}</p>}
        </SessionList>
      </SidebarFold>
    </section>
  );
});

/** Only granted operations are supplied by the entry point. Absence means unavailable. */
export interface PageActions {
  openProjectFolder?: (id: string) => void;
  openProjectlessFolder?: () => void;
  newSession?: () => void;
  resumeNewConversation?: () => void;
  newWorkspaceSession?: (workspaceId: string) => void;
  addWorkspace?: () => void;
  renameWorkspace?: (workspaceId: string, trigger: HTMLButtonElement) => void;
  removeWorkspace?: (workspaceId: string) => void;
  workspaceRemovalResults?: readonly { id: string; label: string }[];
  lookupWorkspaceRemoval?: (id: string) => void;
  manageSession?: (
    id: string,
    kind: 'rename' | 'delete',
    trigger: HTMLButtonElement,
    inlineHost?: HTMLElement,
  ) => void;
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
  const copy = useTranslation('common');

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
  const ordered = useMemo(createSessionOrder, []);
  const organization = useMemo(
    () =>
      actions.sessionSections
        ? organizeSessionDirectory(props.workspaces, actions.sessionSections, ordered)
        : undefined,
    [actions.sessionSections, props.workspaces, ordered],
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
    movedSessionId: movedSession.current?.id,
    deferDistantGroups: props.workspaces.length > 24,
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
      aria-label={copy('findChat')}
      title={copy('findChat')}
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
  const projects: ReactNode[] = [];
  const projectless: ReactNode[] = [];
  for (const workspace of props.workspaces) {
    const group = workspace.projectless ? projectless : projects;
    group.push(
      <Workspace
        key={workspace.id}
        {...sessionListProps}
        workspace={workspace}
        visibleSessions={organization?.projectSessions.get(workspace.id)}
        selected={selectedSessionWorkspace === workspace.id ? props.selected : undefined}
        selectedWorkspace={props.selectedWorkspace === workspace.id ? workspace.id : undefined}
        busy={props.busy}
        mutationBusy={props.mutationBusy}
        defaultExpanded={props.defaultExpanded}
        paging={workspace.projectless && !workspace.pagingWorkspaceIds ? undefined : props.paging}
        onManage={workspace.state === 'loaded' ? actions.manageSession : undefined}
        sessionMenu={workspace.state === 'loaded' ? actions.sessionMenu : undefined}
        onExpand={props.onExpand}
        onNewSession={actions.newWorkspaceSession}
        onProjectFolder={workspace.projectless ? undefined : actions.openProjectFolder}
        onRename={workspace.projectless ? undefined : actions.renameWorkspace}
        onRemove={workspace.projectless ? undefined : actions.removeWorkspace}
        onOpenFolder={workspace.projectless ? actions.openProjectlessFolder : undefined}
      />,
    );
  }
  const grouped = !!organization || projectless.length > 0;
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
              aria-label={copy('chatResults')}
              title={copy('chatResults')}
              disabled={props.mutationBusy || actions.sessionLookupBusy}
            >
              <HugeiconsIcon icon={Clock01Icon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="sidebar-menu"
            aria-label={copy('chatResults')}
          >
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
              aria-label={copy('removalResults')}
              title={copy('removalResults')}
              disabled={props.mutationBusy}
            >
              <HugeiconsIcon icon={Clock01Icon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="sidebar-menu"
            aria-label={copy('removalResults')}
          >
            <DropdownMenuLabel className="sidebar-menu-label">{copy('removal')}</DropdownMenuLabel>
            {actions.workspaceRemovalResults.map((result) => (
              <DropdownMenuItem
                key={result.id}
                aria-label={copy('removedNamed', { name: result.label })}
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
          aria-label={copy('addProject')}
          title={copy('addProject')}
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
        <SidebarNavigationList className="primary-navigation" aria-label={copy('nav')}>
          {actions.newSession && (
            <SidebarNavigationAction
              className="new-session"
              aria-current={newConversationSelected ? 'page' : undefined}
              disabled={!actions.resumeNewConversation && (props.busy || props.mutationBusy)}
              onClick={actions.resumeNewConversation ?? actions.newSession}
              icon={<HugeiconsIcon data-icon="inline-start" icon={PencilEdit02Icon} />}
            >
              {copy('newChat')}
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
              {copy('workbench')}
            </SidebarNavigationButton>
          )}
          {actions.outputLibrary && (
            <SidebarNavigationAction
              className={activePage === 'outputLibrary' ? 'selected' : undefined}
              aria-current={activePage === 'outputLibrary' ? 'page' : undefined}
              onClick={actions.outputLibrary}
              icon={<HugeiconsIcon data-icon="inline-start" icon={LibraryIcon} />}
            >
              {copy('library')}
            </SidebarNavigationAction>
          )}
          {actions.scheduledTasks && (
            <SidebarNavigationAction
              className="scheduled-tasks-navigation"
              aria-current={activePage === 'scheduledTasks' ? 'page' : undefined}
              onClick={actions.scheduledTasks}
              icon={<HugeiconsIcon data-icon="inline-start" icon={AlarmClockIcon} />}
            >
              {copy('schedule')}
            </SidebarNavigationAction>
          )}
          {actions.plugins && (
            <SidebarNavigationAction
              aria-current={activePage === 'plugins' ? 'page' : undefined}
              onClick={actions.plugins}
              icon={<HugeiconsIcon data-icon="inline-start" icon={PuzzleIcon} />}
            >
              {copy('plugins')}
            </SidebarNavigationAction>
          )}
        </SidebarNavigationList>
      )}
      {!grouped && (
        <SidebarNavigationHeading className="nav-label" label={copy('projects')}>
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
                label={copy('pin')}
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
              className={grouped ? 'sidebar-organization-group' : undefined}
              aria-label={grouped ? copy('projects') : undefined}
            >
              {grouped && (
                <SidebarSectionHeading
                  label={copy('projects')}
                  accessibleLabel={copy('projectList')}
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
                expanded={!grouped || projectsExpanded}
                clipBelowHeading
              >
                {projects}
                {props.paging?.moreWorkspaces && (
                  <SidebarNavigationButton
                    variant="ghost"
                    className="session-row session-load-more"
                    onClick={() => props.paging?.page({ kind: 'workspaces.more' })}
                  >
                    {copy('showMore')}
                  </SidebarNavigationButton>
                )}
              </SidebarFold>
            </section>
            {projectless}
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
            aria-label={copy('openSettings')}
            onClick={actions.settings}
            icon={<SettingsNavigationIcon name="general" />}
          >
            {copy('settings')}
          </SidebarNavigationAction>
        </div>
      )}
    </>
  );
}
