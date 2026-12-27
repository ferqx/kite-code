import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { cloneElement, createContext, memo, useLayoutEffect, useMemo, useRef } from 'react';
import type { ComposerProps } from '../Composer';
import type { Conversation, ToolActivityState } from '../Conversation';
import type { ConversationCacheScope } from '../ConversationCache';
import { ResizablePanel } from '../components/ui/resizable';
import type { ConversationHistoryStart } from '../conversation-window';
import type { NewConversationProps } from '../NewConversation';
import { RIGHT_SIDEBAR_MIN_WIDTH } from '../RightSidebar';
import type { ScheduledTasksProps } from '../ScheduledTasks';
import type {
  SessionBrowserPageProps,
  SessionBrowserRestorePage,
  SessionChildPageProps,
  SessionChildTabRequest,
  SessionChildTarget,
  SessionFilePageProps,
  SessionFileTabRequest,
  SessionShellTabRequest,
  SessionTabsProps,
  SessionTrajectoryPageProps,
} from '../SessionTabs';
import { type PageActions, Sidebar } from '../Sidebar';
import type { Message, TurnActivity, WorkspaceSummary } from '../types';
import type { WorkbenchOptions } from '../Workbench';

const SESSION_HEADER_LABEL_LIMIT = 10;
export const NAVIGATION_MIN_WIDTH = 200;
export const NAVIGATION_MAX_WIDTH = 420;
export const SESSION_CONTENT_MIN_WIDTH = 360;
export const WIDE_DOCK_DEFAULT_FRACTION = 0.62;
export const CHANGES_DOCK_DEFAULT_MAX_WIDTH = 960;
// The content Group's right resize handle has zero layout width (its seam is painted).
export const SESSION_DOCK_MIN_WIDTH = SESSION_CONTENT_MIN_WIDTH + RIGHT_SIDEBAR_MIN_WIDTH;
export const NAVIGATION_WIDTH_STORAGE_KEY = 'kite.client.navigationWidth';
export const SESSION_SUMMARY_WIDTH = 320;
// Leave the conversation column's usual horizontal padding and scrollbar room.
export const CONVERSATION_INLINE_RESERVE = 80;
export const MemoizedSidebar = memo(Sidebar);

/** A mounted reader can join the first reveal without blocking the conversation tree from mounting. */
export const InitialConversationPresentationContext = createContext<
  (() => (() => void) | undefined) | undefined
>(undefined);

export function resumeConversation(
  content: ReactElement,
  resumeVersion: number,
  replaying: boolean,
) {
  const conversation = content as ReactElement<ComponentProps<typeof Conversation>>;
  const { messages } = conversation.props;
  return cloneElement(conversation, {
    resumeVersion,
    ...(replaying && messages.some((message) => message.failure?.readingOnly)
      ? { messages: messages.filter((message) => !message.failure?.readingOnly) }
      : {}),
  });
}

export function NavigationSidebarToggleIcon({
  expanded,
  side = 'left',
}: {
  expanded: boolean;
  side?: 'left' | 'right';
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    >
      <g transform={side === 'left' ? 'translate(24 0) scale(-1 1)' : undefined}>
        {expanded ? (
          <path d="M15 3h2a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4h-2Z" fill="currentColor" stroke="none" />
        ) : (
          <path d="M15 3v18" />
        )}
      </g>
      <rect x="3" y="3" width="18" height="18" rx="4" />
    </svg>
  );
}

/** Stable event delegates use only the latest committed host operations. */
export function useNavigationCallbacks(
  props: Pick<SessionPageProps, 'actions' | 'onOpen' | 'onExpand'>,
  focusComposer: () => void,
) {
  const committed = useRef({ props, focusComposer });
  useLayoutEffect(() => {
    committed.current = { props, focusComposer };
  });
  const callbacks = useMemo(
    () => ({
      open: (id: string) => committed.current.props.onOpen?.(id),
      expand: (id: string) => committed.current.props.onExpand?.(id),
      newSession: () => {
        const actions = committed.current.props.actions;
        (actions.resumeNewConversation ?? actions.newSession)?.();
        committed.current.focusComposer();
      },
      newWorkspaceSession: (id: string) => {
        committed.current.props.actions.newWorkspaceSession?.(id);
        committed.current.focusComposer();
      },
      addWorkspace: () => committed.current.props.actions.addWorkspace?.(),
      renameWorkspace: (...args: Parameters<NonNullable<PageActions['renameWorkspace']>>) =>
        committed.current.props.actions.renameWorkspace?.(...args),
      removeWorkspace: (id: string) => committed.current.props.actions.removeWorkspace?.(id),
      lookupWorkspaceRemoval: (id: string) =>
        committed.current.props.actions.lookupWorkspaceRemoval?.(id),
      manageSession: (...args: Parameters<NonNullable<PageActions['manageSession']>>) =>
        committed.current.props.actions.manageSession?.(...args),
      manageSessionSection: (
        ...args: Parameters<NonNullable<PageActions['manageSessionSection']>>
      ) => committed.current.props.actions.manageSessionSection?.(...args),
      setSessionPinned: (id: string, pinned: boolean) =>
        committed.current.props.actions.sessionMenu?.setPinned?.(id, pinned),
      setSessionArchived: (id: string, archived: boolean) =>
        committed.current.props.actions.sessionMenu?.setArchived?.(id, archived),
      setSessionUnread: (id: string, unread: boolean) =>
        committed.current.props.actions.sessionMenu?.setUnread?.(id, unread),
      moveSessionToSection: (id: string, sectionId: string | null) =>
        committed.current.props.actions.sessionMenu?.moveToSection?.(id, sectionId),
      createSessionSection: (id: string, trigger: HTMLButtonElement) =>
        committed.current.props.actions.sessionMenu?.createSection?.(id, trigger),
      forkSession: (id: string) => committed.current.props.actions.sessionMenu?.fork?.(id),
      copySessionMarkdown: (id: string) =>
        committed.current.props.actions.sessionMenu?.copyMarkdown?.(id),
      lookupSessionMutation: (id: string) =>
        committed.current.props.actions.lookupSessionMutation?.(id),
      workbench: () => committed.current.props.actions.workbench?.(),
      scheduledTasks: () => committed.current.props.actions.scheduledTasks?.(),
      plugins: () => committed.current.props.actions.plugins?.(),
      outputLibrary: () => committed.current.props.actions.outputLibrary?.(),
      settings: () => committed.current.props.actions.settings?.(),
      connection: () => committed.current.props.actions.connection?.run(),
      openProjectFolder: (id: string) => committed.current.props.actions.openProjectFolder?.(id),
      openProjectlessFolder: () => committed.current.props.actions.openProjectlessFolder?.(),
      openFile: (path: string) => committed.current.props.actions.openFile?.(path),
    }),
    [],
  );
  const newSession = !!props.actions.newSession;
  const resumeNewConversation = !!props.actions.resumeNewConversation;
  const newWorkspaceSession = !!props.actions.newWorkspaceSession;
  const addWorkspace = !!props.actions.addWorkspace;
  const renameWorkspace = !!props.actions.renameWorkspace;
  const removeWorkspace = !!props.actions.removeWorkspace;
  const workspaceRemovalResults = props.actions.workspaceRemovalResults;
  const lookupWorkspaceRemoval = !!props.actions.lookupWorkspaceRemoval;
  const manageSession = !!props.actions.manageSession;
  const manageSessionSection = !!props.actions.manageSessionSection;
  const lookupSessionMutation = !!props.actions.lookupSessionMutation;
  const {
    sessionSections,
    sessionSectionBusy,
    sessionMutationBusy,
    pendingSessionMutationIds,
    sessionLookupBusy,
    sessionMutationResults,
  } = props.actions;
  const supportsSessionMenu = !!props.actions.sessionMenu;
  const canPin = !!props.actions.sessionMenu?.setPinned;
  const canArchive = !!props.actions.sessionMenu?.setArchived;
  const canMarkUnread = !!props.actions.sessionMenu?.setUnread;
  const canMoveToSection = !!props.actions.sessionMenu?.moveToSection;
  const canCreateSection = !!props.actions.sessionMenu?.createSection;
  const canFork = !!props.actions.sessionMenu?.fork;
  const canCopyMarkdown = !!props.actions.sessionMenu?.copyMarkdown;
  const permanentDelete = props.actions.sessionMenu?.permanentDelete;
  const sessionMenu = useMemo<PageActions['sessionMenu']>(
    () =>
      supportsSessionMenu
        ? {
            setPinned: canPin ? callbacks.setSessionPinned : undefined,
            setArchived: canArchive ? callbacks.setSessionArchived : undefined,
            setUnread: canMarkUnread ? callbacks.setSessionUnread : undefined,
            moveToSection: canMoveToSection ? callbacks.moveSessionToSection : undefined,
            createSection: canCreateSection ? callbacks.createSessionSection : undefined,
            fork: canFork ? callbacks.forkSession : undefined,
            copyMarkdown: canCopyMarkdown ? callbacks.copySessionMarkdown : undefined,
            permanentDelete,
          }
        : undefined,
    [
      callbacks,
      supportsSessionMenu,
      canPin,
      canArchive,
      canMarkUnread,
      canMoveToSection,
      canCreateSection,
      canFork,
      canCopyMarkdown,
      permanentDelete,
    ],
  );
  const workbench = !!props.actions.workbench;
  const scheduledTasks = !!props.actions.scheduledTasks;
  const plugins = !!props.actions.plugins;
  const outputLibrary = !!props.actions.outputLibrary;
  const settings = !!props.actions.settings;
  const openFile = !!props.actions.openFile;
  const openProjectFolder = !!props.actions.openProjectFolder;
  const openProjectlessFolder = !!props.actions.openProjectlessFolder;
  const connection = props.actions.connection?.label;
  const actions = useMemo<PageActions>(
    () => ({
      newSession: newSession ? callbacks.newSession : undefined,
      resumeNewConversation: resumeNewConversation ? callbacks.newSession : undefined,
      newWorkspaceSession: newWorkspaceSession ? callbacks.newWorkspaceSession : undefined,
      addWorkspace: addWorkspace ? callbacks.addWorkspace : undefined,
      renameWorkspace: renameWorkspace ? callbacks.renameWorkspace : undefined,
      removeWorkspace: removeWorkspace ? callbacks.removeWorkspace : undefined,
      workspaceRemovalResults,
      lookupWorkspaceRemoval: lookupWorkspaceRemoval ? callbacks.lookupWorkspaceRemoval : undefined,
      manageSession: manageSession ? callbacks.manageSession : undefined,
      sessionMenu,
      sessionSections,
      manageSessionSection: manageSessionSection ? callbacks.manageSessionSection : undefined,
      sessionSectionBusy,
      lookupSessionMutation: lookupSessionMutation ? callbacks.lookupSessionMutation : undefined,
      sessionMutationBusy,
      pendingSessionMutationIds,
      sessionLookupBusy,
      sessionMutationResults,
      workbench: workbench ? callbacks.workbench : undefined,
      scheduledTasks: scheduledTasks ? callbacks.scheduledTasks : undefined,
      plugins: plugins ? callbacks.plugins : undefined,
      outputLibrary: outputLibrary ? callbacks.outputLibrary : undefined,
      settings: settings ? callbacks.settings : undefined,
      openFile: openFile ? callbacks.openFile : undefined,
      openProjectFolder: openProjectFolder ? callbacks.openProjectFolder : undefined,
      openProjectlessFolder: openProjectlessFolder ? callbacks.openProjectlessFolder : undefined,
      connection:
        connection === undefined ? undefined : { label: connection, run: callbacks.connection },
    }),
    [
      newSession,
      resumeNewConversation,
      newWorkspaceSession,
      addWorkspace,
      renameWorkspace,
      removeWorkspace,
      workspaceRemovalResults,
      lookupWorkspaceRemoval,
      manageSession,
      sessionMenu,
      sessionSections,
      manageSessionSection,
      sessionSectionBusy,
      lookupSessionMutation,
      sessionMutationBusy,
      pendingSessionMutationIds,
      sessionLookupBusy,
      sessionMutationResults,
      workbench,
      scheduledTasks,
      plugins,
      outputLibrary,
      settings,
      openFile,
      openProjectFolder,
      openProjectlessFolder,
      connection,
      callbacks,
    ],
  );
  return {
    actions,
    onOpen: props.onOpen ? callbacks.open : undefined,
    onExpand: props.onExpand ? callbacks.expand : undefined,
  };
}

export function savedNavigationWidth(): number {
  try {
    const width = Number(window.localStorage.getItem(NAVIGATION_WIDTH_STORAGE_KEY));
    if (Number.isFinite(width) && width >= NAVIGATION_MIN_WIDTH && width <= NAVIGATION_MAX_WIDTH)
      return width;
  } catch {
    // A storage failure must not prevent the page from opening.
  }
  return NAVIGATION_MIN_WIDTH;
}

export function sessionHeaderLabel(label: string): string {
  const characters = Array.from(label);
  if (characters.length <= SESSION_HEADER_LABEL_LIMIT) return label;
  return `${characters.slice(0, SESSION_HEADER_LABEL_LIMIT - 1).join('')}…`;
}

export function NavigationPanel({ defaultSize, ...props }: ComponentProps<typeof ResizablePanel>) {
  // Do not replace the initial default when a drag updates the saved width.
  const initialSize = useRef(defaultSize);
  return <ResizablePanel {...props} defaultSize={initialSize.current} />;
}

/** This sibling prepares footer geometry before cached message effects restore scrolling. */
export function PrepareConversationLayout({ prepare }: { prepare: () => void }) {
  useLayoutEffect(prepare, [prepare]);
  return null;
}

export function composerInFooter(footer: HTMLElement | null) {
  return footer?.querySelector(':scope > .bottom-controls > form.composer');
}

export function setLayoutSize(style: CSSStyleDeclaration, property: string, pixels?: number) {
  const value = pixels === undefined ? '' : `${pixels}px`;
  if (style.getPropertyValue(property) !== value) style.setProperty(property, value);
}

export interface SessionPageProps {
  /** Opt in only when the host reads the full directory, never a loaded prefix. */
  sessionSearch?: Parameters<typeof Sidebar>[0]['sessionSearch'];
  windowNavigationHosts?: {
    sidebar: HTMLElement | null;
    search: HTMLElement | null;
    /** Null requests a window header that is still mounting. */
    sessionHeader?: HTMLElement | null;
  };
  workspaces: readonly WorkspaceSummary[];
  selected?: string;
  /** Show the title and navigation highlight while the first-send conversation frame prepares. */
  sidebarSelected?: string;
  sessionLabel: string;
  readingKey: string;
  /** Stable conversation identity for tab display; fresh reads keep their own readingKey. */
  tabsScopeKey?: string;
  /** Hide the summary and details until the host has an active conversation. */
  hideSessionPanels?: boolean;
  reserveSummaryDock?: boolean;
  fileChangesPreview?: boolean;
  trajectoryPreview?: boolean;
  /** Optional bounded retention; hosts still own fresh read and operation admission. */
  conversationCache?: ConversationCacheScope;
  messages: readonly Message[];
  hideEmptyWelcome?: boolean;
  renderMessage?: (message: Message) => ReactNode;
  renderMessageContent?: (message: Message, open?: boolean) => ReactNode;
  onOpenMessageLink?: (url: string) => void;
  renderTurnDiff?: React.ComponentProps<typeof Conversation>['renderTurnDiff'];
  renderTurnOutputs?: React.ComponentProps<typeof Conversation>['renderTurnOutputs'];
  renderTurnDetails?: React.ComponentProps<typeof Conversation>['renderTurnDetails'];
  historyEntryFacts?: React.ComponentProps<typeof Conversation>['historyEntryFacts'];
  forkDivider?: React.ComponentProps<typeof Conversation>['forkDivider'];
  plainHistoryFacts?: React.ComponentProps<typeof Conversation>['plainHistoryFacts'];
  focusMessage?: React.ComponentProps<typeof Conversation>['focusMessage'];
  renderMessageAttachments?: (message: Message) => ReactNode;
  renderMessageActions?: (message: Message) => ReactNode;
  renderToolActivity?: (messages: readonly Message[], state: ToolActivityState) => ReactNode;
  traceTurns?: boolean;
  deferredTools?: React.ComponentProps<typeof Conversation>['deferredTools'];
  pendingTraceToolTurns?: React.ComponentProps<typeof Conversation>['pendingTraceToolTurns'];
  openingInputIds?: ReadonlySet<string>;
  /** A newly dispatched local input explicitly resumes following the tail. */
  followInputId?: string;
  renderReasoning?: (message: Message, open: boolean) => ReactNode;
  /** Host-confirmed current Turn; omitted when the message source has no Turn identity. */
  turnActivity?: TurnActivity;
  loading: boolean;
  historyStart?: ConversationHistoryStart;
  earlierHistoryPending?: boolean;
  onOpeningNeedsHistory?: (needed: boolean) => void;
  /** Cold history waits for its initial grouping without pausing an existing reading. */
  initialPresentationPending?: boolean;
  /** Briefly hold the first reveal while mounted readers finish, without interrupting their work. */
  initialPresentationHold?: 'frame';
  /** Reveal the first message tree and footer together after host data and layout preparation. */
  synchronizePresentation?: boolean;
  /** Let the host schedule supplementary reads after the current transcript is visible. */
  onConversationPresented?: () => (() => void) | undefined;
  /** A same-scope readonly footer can accompany an existing retained message tree immediately. */
  retainedPresentation?: boolean;
  /** Keep the previous reading intact while a cached target checks its latest window. */
  waitForCachedHistory?: boolean;
  connected: boolean;
  connectionLabel: string;
  busy?: boolean;
  mutationBusy?: boolean;
  actions: PageActions;
  onOpen?: (id: string) => void;
  onExpand?: (id: string) => void;
  sidebarPaging?: import('../Sidebar').SidebarPagingActions;
  defaultExpanded?: boolean;
  composer?: ComposerProps;
  readOnlyReason?: string;
  notices?: ReactNode;
  headerActions?: ReactNode;
  onHeaderMouseDown?: (clickCount: 1 | 2) => void;
  interaction?: ReactNode;
  /** Child interactions may remain actionable beside the parent input. Defaults to true. */
  interactionHidesPrompt?: boolean;
  statusNotice?: ReactNode;
  /** Ephemeral parent-run wait indicator supplied by a host; never a transcript message. */

  beforeConversation?: ReactNode;
  environmentInformation?:
    | ReactNode
    | ((openChanges: (() => void) | undefined, closeButton: ReactNode) => ReactNode);
  onEnvironmentVisibilityChange?: (visible: boolean) => void;
  onWorkspaceChangesVisibilityChange?: (visible: boolean) => void;
  detailPanel?: { label: string; title?: string; content: ReactNode; onClose: () => void };
  /** A host-owned workspace tab uses the existing tab strip and bounded tab model. */
  workspaceTab?: {
    label: string;
    requestId: number;
    render: (visible: boolean) => ReactNode;
    onClose: () => void;
  };
  browserResult?: (
    key: string,
    source?: { pageToken: string; sequence: number },
  ) => Promise<{ title: string; jpeg: string } | null>;
  /** Reveal a retained browser page, or open the conversation's message tab for navigation. */
  browserTabRequest?: {
    requestId: number;
    createIfMissing: boolean;
    onOpen?: (id: string) => void;
  };
  diagnosticView?: ReactNode;
  historyPanel?: { id: string; labelledBy: string };
  /** Retain the page's layout and readers while a host view replaces its painted surface. */
  covered?: boolean;
  overlays?: ReactNode;
  fileChanges?: readonly Message[];
  /** Host changes reader, optionally placing the close button in its own header. */
  fileChangesContent?:
    | ReactNode
    | ((closeButton: ReactNode, request?: { path: string }) => ReactNode);
  browserStartTools?: boolean;
  renderBrowser?: (props: SessionBrowserPageProps) => ReactNode;
  closeBrowser?: ((id: string) => void) | ((id: string) => Promise<void>);
  restoreBrowser?: () => Promise<SessionBrowserRestorePage | null>;
  browserRestoreKey?: string;
  browserPending?: boolean;
  childTabRequest?: SessionChildTabRequest;
  computerPreview?: { id: string; title: string; content: ReactNode };
  shellTabRequest?: SessionShellTabRequest;
  renderShell?: SessionTabsProps['renderShell'];
  fileTabRequest?: SessionFileTabRequest;
  renderFile?: (props: SessionFilePageProps) => ReactNode;
  beforeFileLeave?: () => boolean;
  closeFile?: (target: SessionFilePageProps['target']) => void;
  trajectoryTabRequest?: { requestId: number };
  renderTrajectory?: (props: SessionTrajectoryPageProps) => ReactNode;
  renderChildSession?: (props: SessionChildPageProps) => ReactNode;
  childConversationCache?: SessionTabsProps['childConversationCache'];
  onChildSessionChange?: (target: SessionChildTarget | undefined) => void;
  newConversation?: NewConversationProps;
  workbench?: boolean | WorkbenchOptions;
  scheduledTasks?: ScheduledTasksProps;
  pluginsPage?: ReactNode;
  pluginBackLink?: { label: string; disabled: boolean; onBack(): void };
  outputLibraryPage?: ReactNode;
  writeClipboardText?: (text: string) => Promise<void>;
  childSessionIdsByTaskId?: ReadonlyMap<string, string>;
  onOpenChildSession?: (childSessionId: string) => void;
  onOpenAgentResultChild?: (messageId: string, executionId: string) => void;
}
