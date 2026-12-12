import { BrowserIcon, FileDiffIcon, Flowchart01Icon, ListIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ComponentProps, CSSProperties, ReactElement, ReactNode, SyntheticEvent } from 'react';
import {
  cloneElement,
  createContext,
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import { Composer, type ComposerProps } from './Composer';
import type { ToolActivityState } from './Conversation';
import { Conversation } from './Conversation';
import {
  ConversationCache,
  type ConversationCacheAdmission,
  type ConversationCacheScope,
} from './ConversationCache';
import {
  type ResizableGroupHandle,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from './components/ui/resizable';
import { NativeScrollbars } from './components/ui/scroll-area';
import { Spinner } from './components/ui/spinner';
import type { ConversationHistoryStart } from './conversation-window';
import { FileChanges } from './FileChanges';
import { WebLinkContext } from './MessageContent';
import {
  NewConversationContext,
  type NewConversationProps,
  NewConversationWelcome,
} from './NewConversation';
import type { PromptEditorHandle } from './PromptEditor';
import {
  RIGHT_SIDEBAR_FORM_DEFAULT_WIDTH,
  RIGHT_SIDEBAR_MIN_WIDTH,
  RightSidebar,
  RightSidebarCloseButton,
  SessionDockTitle,
} from './RightSidebar';
import { ReadingStateCache } from './reading-state';
import { ScheduledTasks, type ScheduledTasksProps } from './ScheduledTasks';
import {
  type SessionBrowserPageProps,
  type SessionBrowserRestorePage,
  type SessionChildPageProps,
  type SessionChildTabRequest,
  type SessionChildTarget,
  type SessionFilePageProps,
  type SessionFileTabRequest,
  type SessionShellTabRequest,
  SessionTabs,
  type SessionTabsModel,
  type SessionTabsProps,
  type SessionTrajectoryPageProps,
  useSessionTabs,
} from './SessionTabs';
import { type PageActions, Sidebar } from './Sidebar';
import type { Message, TurnActivity, WorkspaceSummary } from './types';
import { Button } from './ui';
import { Workbench } from './Workbench';

const SESSION_HEADER_LABEL_LIMIT = 10;
export const NAVIGATION_MIN_WIDTH = 200;
const NAVIGATION_MAX_WIDTH = 420;
const SESSION_CONTENT_MIN_WIDTH = 360;
const WIDE_DOCK_DEFAULT_FRACTION = 0.62;
const CHANGES_DOCK_DEFAULT_MAX_WIDTH = 960;
// The content Group's right resize handle has zero layout width (its seam is painted).
const SESSION_DOCK_MIN_WIDTH = SESSION_CONTENT_MIN_WIDTH + RIGHT_SIDEBAR_MIN_WIDTH;
const NAVIGATION_WIDTH_STORAGE_KEY = 'kite.client.navigationWidth';
const SESSION_SUMMARY_WIDTH = 320;
// Leave the conversation column's usual horizontal padding and scrollbar room.
const CONVERSATION_INLINE_RESERVE = 80;
const MemoizedSidebar = memo(Sidebar);

/** A mounted reader can join the first reveal without blocking the conversation tree from mounting. */
export const InitialConversationPresentationContext = createContext<
  (() => (() => void) | undefined) | undefined
>(undefined);

function resumeConversation(content: ReactElement, resumeVersion: number) {
  return cloneElement(content as ReactElement<ComponentProps<typeof Conversation>>, {
    resumeVersion,
  });
}

function NavigationSidebarToggleIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    >
      <g transform="translate(24 0) scale(-1 1)">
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
function useNavigationCallbacks(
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

function savedNavigationWidth(): number {
  try {
    const width = Number(window.localStorage.getItem(NAVIGATION_WIDTH_STORAGE_KEY));
    if (Number.isFinite(width) && width >= NAVIGATION_MIN_WIDTH && width <= NAVIGATION_MAX_WIDTH)
      return width;
  } catch {
    // A storage failure must not prevent the page from opening.
  }
  return NAVIGATION_MIN_WIDTH;
}

function sessionHeaderLabel(label: string): string {
  const characters = Array.from(label);
  if (characters.length <= SESSION_HEADER_LABEL_LIMIT) return label;
  return `${characters.slice(0, SESSION_HEADER_LABEL_LIMIT - 1).join('')}…`;
}

function NavigationPanel({ defaultSize, ...props }: ComponentProps<typeof ResizablePanel>) {
  // Do not replace the initial default when a drag updates the saved width.
  const initialSize = useRef(defaultSize);
  return <ResizablePanel {...props} defaultSize={initialSize.current} />;
}

/** This sibling prepares footer geometry before cached message effects restore scrolling. */
function PrepareConversationLayout({ prepare }: { prepare: () => void }) {
  useLayoutEffect(prepare, [prepare]);
  return null;
}

function composerInFooter(footer: HTMLElement | null) {
  return footer?.querySelector(':scope > .bottom-controls > form.composer');
}

function setLayoutSize(style: CSSStyleDeclaration, property: string, pixels?: number) {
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
  /** A newly created session starts with its own collapsed summary preference. */
  initiallyClosedSummaryScope?: string;
  fileChangesPreview?: boolean;
  trajectoryPreview?: boolean;
  /** Optional bounded retention; hosts still own fresh read and operation admission. */
  conversationCache?: ConversationCacheScope;
  messages: readonly Message[];
  hideEmptyWelcome?: boolean;
  renderMessage?: (message: Message) => ReactNode;
  renderMessageContent?: (message: Message, open?: boolean) => ReactNode;
  onOpenMessageLink?: (url: string) => void;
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
  pendingTraceToolTurns?: React.ComponentProps<typeof Conversation>['pendingTraceToolTurns'];
  openingInputIds?: ReadonlySet<string>;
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
  initialPresentationHoldMs?: number;
  /** Reveal the first message tree and footer together after host data and layout preparation. */
  synchronizePresentation?: boolean;
  /** Let the host schedule supplementary reads after the current transcript is visible. */
  onConversationPresented?: () => (() => void) | undefined;
  /** A same-scope readonly footer can accompany an existing retained message tree immediately. */
  retainedPresentation?: boolean;
  connected: boolean;
  connectionLabel: string;
  busy?: boolean;
  mutationBusy?: boolean;
  actions: PageActions;
  onOpen?: (id: string) => void;
  onExpand?: (id: string) => void;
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
  fileChangesContent?: ReactNode | ((closeButton: ReactNode) => ReactNode);
  renderBrowser?: (props: SessionBrowserPageProps) => ReactNode;
  closeBrowser?: ((id: string) => void) | ((id: string) => Promise<void>);
  restoreBrowser?: () => Promise<SessionBrowserRestorePage | null>;
  browserRestoreKey?: string;
  browserPending?: boolean;
  childTabRequest?: SessionChildTabRequest;
  shellTabRequest?: SessionShellTabRequest;
  renderShell?: SessionTabsProps['renderShell'];
  fileTabRequest?: SessionFileTabRequest;
  renderFile?: (props: SessionFilePageProps) => ReactNode;
  closeFile?: (target: SessionFilePageProps['target']) => void;
  trajectoryTabRequest?: { requestId: number };
  renderTrajectory?: (props: SessionTrajectoryPageProps) => ReactNode;
  renderChildSession?: (props: SessionChildPageProps) => ReactNode;
  childConversationCache?: SessionTabsProps['childConversationCache'];
  onChildSessionChange?: (target: SessionChildTarget | undefined) => void;
  newConversation?: NewConversationProps;
  workbench?: boolean;
  scheduledTasks?: ScheduledTasksProps;
  pluginsPage?: ReactNode;
  outputLibraryPage?: ReactNode;
  writeClipboardText?: (text: string) => Promise<void>;
  childSessionIdsByTaskId?: ReadonlyMap<string, string>;
  onOpenChildSession?: (childSessionId: string) => void;
  onOpenAgentResultChild?: (messageId: string, executionId: string) => void;
}

/** Keep tab-scope reconciliation outside the retained page's expensive render. */
export function SessionPage(props: SessionPageProps) {
  const hasTabs =
    !props.hideSessionPanels &&
    !props.workbench &&
    !props.scheduledTasks &&
    !props.pluginsPage &&
    !props.outputLibraryPage &&
    (props.workspaceTab !== undefined ||
      props.renderBrowser !== undefined ||
      props.fileChanges !== undefined ||
      props.fileChangesContent !== undefined ||
      props.renderChildSession !== undefined ||
      props.renderShell !== undefined ||
      props.renderTrajectory !== undefined ||
      props.renderFile !== undefined);
  const tabModel = useSessionTabs(
    hasTabs ? (props.tabsScopeKey ?? props.readingKey) : undefined,
    props.closeBrowser,
    hasTabs ? props.restoreBrowser : undefined,
    props.browserRestoreKey,
    props.browserPending,
    props.closeFile,
  );
  return (
    <NativeScrollbars enabled={!props.workbench && !props.scheduledTasks}>
      <SessionPageContent
        {...props}
        detailPanel={props.hideSessionPanels ? undefined : props.detailPanel}
        environmentInformation={props.hideSessionPanels ? undefined : props.environmentInformation}
        hasTabs={hasTabs}
        tabModel={tabModel}
      />
    </NativeScrollbars>
  );
}

/** The single production conversation page for both hosts. No host/protocol imports. */
function SessionPageContent({
  messages,
  fileChanges,
  hasTabs,
  tabModel,
  ...props
}: SessionPageProps & { hasTabs: boolean; tabModel: SessionTabsModel }) {
  const standalonePage = props.outputLibraryPage ?? props.pluginsPage;
  const conversationPage = !props.workbench && !props.scheduledTasks && !standalonePage;
  // Keep evictable history outside props captured by persistent window listeners.
  const composerInput = useRef<PromptEditorHandle>(null);
  const headerElement = useRef<HTMLElement>(null);
  const mainPanelElement = useRef<HTMLDivElement>(null);
  const footerElement = useRef<HTMLElement>(null);
  const focusComposerAfterCommit = useCallback(() => {
    const focus = () => {
      composerInput.current?.focus();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus);
    else queueMicrotask(focus);
  }, []);
  const [sidebarOpen, setSidebarOpenIntent] = useState(true);
  const [navigationAnimationTarget, setNavigationAnimationTarget] = useState<boolean>();
  const navigationAnimating = navigationAnimationTarget !== undefined;
  const navigationWidth = useRef(savedNavigationWidth());
  const navigationPanel = useRef<PanelImperativeHandle>(null);
  const detailsPanel = useRef<PanelImperativeHandle>(null);
  const dockGroup = useRef<ResizableGroupHandle>(null);
  const balancedDock = useRef<string | undefined>(undefined);
  const panelGroupElement = useRef<HTMLDivElement>(null);
  const contentGroupElement = useRef<HTMLDivElement>(null);
  const navigationPanelFrame = useRef<number | undefined>(undefined);
  const detailsPanelFrame = useRef<number | undefined>(undefined);
  const [pendingTabsClose, setPendingTabsClose] = useState<{ scope?: string; id: string }>();
  const pendingEmptyBrowser = useRef<{ scope?: string }>(undefined);
  const directDetails = useRef(false);
  const tabsScopeKey = hasTabs ? (props.tabsScopeKey ?? props.readingKey) : undefined;
  const currentTabsScope = useRef(tabsScopeKey);
  currentTabsScope.current = tabsScopeKey;
  const detailsScope = useRef({ scope: tabsScopeKey, pending: false });
  const { setDockLayer } = tabModel;
  const [detailsCollapsed, setDetailsCollapsed] = useState<boolean>();
  const presentedTabsKey = useRef<string | undefined>(undefined);
  const childTabOpener = useRef(tabModel.openChild);
  childTabOpener.current = tabModel.openChild;
  const shellTabOpener = useRef(tabModel.openShell);
  shellTabOpener.current = tabModel.openShell;
  const tabsOpen = tabModel.open === true && hasTabs;
  const changesAvailable = hasTabs && (fileChanges !== undefined || !!props.fileChangesContent);
  const trajectoryAvailable = hasTabs && !!props.renderTrajectory;
  const dockLayers = tabModel.dockLayers.filter((layer) =>
    layer === 'tabs' ? tabsOpen : layer === 'changes' ? changesAvailable : trajectoryAvailable,
  );
  const activeDock = dockLayers.at(-1);
  const tabsDocked = dockLayers.includes('tabs');
  const changesDocked = dockLayers.includes('changes');
  const trajectoryDocked = dockLayers.includes('trajectory');
  const retainedTrajectoryScope = useRef<string | undefined>(undefined);
  const retainTrajectory =
    trajectoryAvailable && (trajectoryDocked || retainedTrajectoryScope.current === tabsScopeKey);
  useLayoutEffect(() => {
    if (trajectoryDocked) retainedTrajectoryScope.current = tabsScopeKey;
    else if (!trajectoryAvailable || retainedTrajectoryScope.current !== tabsScopeKey)
      retainedTrajectoryScope.current = undefined;
  }, [tabsScopeKey, trajectoryAvailable, trajectoryDocked]);
  const hasOpenTool = changesDocked || trajectoryDocked;
  // Keep existing tab readers mounted while hidden. An empty browser beside an
  // open tool joins the group on first open with its visible size constraints.
  const retainTabsPane = !hasOpenTool || tabModel.tabs.length > 0;
  const dockOrder = [...dockLayers];
  if (!tabsDocked && retainTabsPane) dockOrder.push('tabs');
  if (retainTrajectory && !trajectoryDocked) dockOrder.push('trajectory');
  const dockArrangement = dockLayers.join(' ');
  const defaultDockLayout = useMemo(() => {
    const layers = dockArrangement ? dockArrangement.split(' ') : [];
    const size = 100 / Math.max(1, layers.length);
    const layout = Object.fromEntries(layers.map((layer) => [`session-dock-${layer}`, size]));
    if (!layers.includes('tabs') && retainTabsPane)
      layout['session-dock-tabs'] = layers.length ? 0 : 100;
    if (retainTrajectory && !layers.includes('trajectory')) layout['session-dock-trajectory'] = 0;
    return layout;
  }, [dockArrangement, retainTabsPane, retainTrajectory]);
  const [sessionViewElement, setSessionViewElement] = useState<HTMLDivElement | null>(null);
  const scrollbarProbe = useRef<HTMLDivElement>(null);
  const environmentInformation = props.outputLibraryPage ? undefined : props.environmentInformation;
  const hasSummary = !!environmentInformation;
  const newConversationContext = props.newConversation?.sessionBound
    ? undefined
    : props.newConversation;
  const preparingConversation = !!newConversationContext;
  const welcoming = !!(
    preparingConversation &&
    props.composer &&
    !messages.length &&
    !props.hideEmptyWelcome
  );
  const summaryDockMinWidth =
    SESSION_SUMMARY_WIDTH + (welcoming ? 836 : 740) + CONVERSATION_INLINE_RESERVE;
  type SummaryPreference = 'default' | 'open' | 'closed';
  const [defaultEnvironmentPreference, setDefaultEnvironmentPreference] =
    useState<SummaryPreference>('default');
  const [sessionEnvironmentPreference, setSessionEnvironmentPreference] = useState<{
    scope: string;
    value: SummaryPreference;
  }>();
  const summaryScope = props.initiallyClosedSummaryScope;
  const environmentPreference = summaryScope
    ? sessionEnvironmentPreference?.scope === summaryScope
      ? sessionEnvironmentPreference.value
      : 'closed'
    : defaultEnvironmentPreference;
  const setEnvironmentPreference = useCallback(
    (value: SummaryPreference) => {
      if (summaryScope) setSessionEnvironmentPreference({ scope: summaryScope, value });
      else setDefaultEnvironmentPreference(value);
    },
    [summaryScope],
  );
  const [environmentFits, setEnvironmentFits] = useState(false);
  const latestEnvironmentFit = useRef(false);
  const updateEnvironmentFit = useCallback(
    (width: number) => {
      if (width <= 0) return;
      const fits = Math.round(width) >= summaryDockMinWidth;
      if (latestEnvironmentFit.current === fits) return;
      latestEnvironmentFit.current = fits;
      setEnvironmentFits(fits);
    },
    [summaryDockMinWidth],
  );
  const environmentToggle = useRef<HTMLButtonElement>(null);
  const environmentMode = !hasSummary
    ? 'closed'
    : environmentFits
      ? environmentPreference === 'closed'
        ? 'closed'
        : 'docked'
      : environmentPreference === 'open'
        ? 'overlay'
        : 'closed';
  const environmentVisible = environmentMode !== 'closed';
  useEffect(() => {
    const panel = mainPanelElement.current;
    if (environmentMode !== 'overlay' || !panel) return;
    const dismissOnOutsideClick = (event: MouseEvent) => {
      const path = event.composedPath();
      const summary = panel.querySelector(':scope > .environment-information');
      const toggle = environmentToggle.current;
      if (
        (summary && path.includes(summary)) ||
        (toggle && path.includes(toggle)) ||
        path.some((node) => node instanceof HTMLElement && node.hasAttribute('data-message-fork'))
      )
        return;
      setEnvironmentPreference('default');
    };
    const document = panel.ownerDocument;
    document.addEventListener('click', dismissOnOutsideClick, true);
    return () => document.removeEventListener('click', dismissOnOutsideClick, true);
  }, [environmentMode, setEnvironmentPreference]);
  const lastMessageFocus = useRef(props.focusMessage);
  useLayoutEffect(() => {
    if (
      props.focusMessage &&
      props.focusMessage !== lastMessageFocus.current &&
      environmentMode === 'overlay'
    )
      setEnvironmentPreference('closed');
    lastMessageFocus.current = props.focusMessage;
  }, [props.focusMessage, environmentMode, setEnvironmentPreference]);
  const onEnvironmentVisibilityChange = props.onEnvironmentVisibilityChange;
  useLayoutEffect(() => {
    onEnvironmentVisibilityChange?.(environmentVisible);
  }, [environmentVisible, onEnvironmentVisibilityChange]);
  const previousEnvironmentFits = useRef(environmentFits);
  const previousEnvironmentMode = useRef(environmentMode);
  const hostDetailsOpen = !!props.detailPanel;
  useLayoutEffect(() => {
    if (hostDetailsOpen) setDockLayer('tabs', undefined);
  }, [hostDetailsOpen, setDockLayer]);
  const detailClose = useRef(props.detailPanel?.onClose);
  detailClose.current = props.detailPanel?.onClose;
  const workspaceDetails = !!props.workspaceTab || !!props.fileChangesContent;
  const canOverlayDetails = !!props.outputLibraryPage && hostDetailsOpen;
  const [detailsOverlay, setDetailsOverlay] = useState(false);
  const tabsToggle = useRef<HTMLButtonElement>(null);
  const changesToggle = useRef<HTMLButtonElement>(null);
  const trajectoryToggle = useRef<HTMLButtonElement>(null);
  const [dockFits, setDockFits] = useState(true);
  const dockWidth = useRef<number | undefined>(undefined);
  const initialWideDockSized = useRef(false);
  useLayoutEffect(() => {
    const group = contentGroupElement.current;
    if (!group) return;
    const measure = () => {
      const width = group.getBoundingClientRect().width;
      if (width <= 0) return; // A hidden window cannot establish its available space.
      const editor = canOverlayDetails && group.querySelector<HTMLElement>('#details');
      const overlay =
        !!editor &&
        group.ownerDocument.defaultView?.getComputedStyle(editor).position === 'absolute';
      if (overlay && group.querySelector('#content')?.contains(group.ownerDocument.activeElement)) {
        editor.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
      }
      setDetailsOverlay(overlay);
      const fits = width >= SESSION_DOCK_MIN_WIDTH;
      if (!fits && !canOverlayDetails) {
        const focused = group.ownerDocument.activeElement;
        if (focused?.closest('#details, #details-resize')) {
          const toggle =
            activeDock === 'changes'
              ? changesToggle
              : activeDock === 'trajectory'
                ? trajectoryToggle
                : tabsToggle;
          toggle.current?.focus();
        }
      }
      setDockFits(fits);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    return () => observer.disconnect();
  }, [canOverlayDetails, activeDock]);
  // Standalone pages can use their detail rail as an overlay on narrow windows.
  const canShowDetails = canOverlayDetails || dockFits;
  // Native child views use the same actual Panel constraints during window resize.
  const navigationSizing = {
    minSize: sidebarOpen ? `${NAVIGATION_MIN_WIDTH}px` : '0px',
    maxSize: sidebarOpen ? `${NAVIGATION_MAX_WIDTH}px` : '0px',
    groupResizeBehavior: 'preserve-pixel-size' as const,
    collapsible: false,
  };
  const workspaceSizing = {
    minSize: '200px',
    maxSize: '100%',
    groupResizeBehavior: 'preserve-relative-size' as const,
    collapsible: false,
  };
  const contentSizing = {
    minSize: `${SESSION_CONTENT_MIN_WIDTH}px`,
    maxSize: '100%',
    groupResizeBehavior: 'preserve-relative-size' as const,
    collapsible: false,
  };
  const detailsSizing = {
    minSize: !canShowDetails ? '0px' : `${RIGHT_SIDEBAR_MIN_WIDTH}px`,
    maxSize: !canShowDetails ? '0px' : workspaceDetails || hasOpenTool ? '85%' : '640px',
    groupResizeBehavior: hasTabs
      ? ('preserve-pixel-size' as const)
      : ('preserve-relative-size' as const),
    collapsible: true,
  };
  const rightSidebarOpen = canShowDetails && (hostDetailsOpen || !!activeDock);
  const dockOpen = rightSidebarOpen && !!activeDock && !hostDetailsOpen;
  const toolDockVisible =
    dockOpen && hasOpenTool && !props.covered && (!props.loading || props.fileChangesPreview);
  const wideTool = toolDockVisible && !tabsDocked;
  const activeChanges = toolDockVisible && activeDock === 'changes';
  const selectedExactChild = tabModel.tabs.some(
    (tab) => tab.id === tabModel.active && tab.kind === 'child' && !!tab.executionId,
  );
  const dockLayout = useRef({
    open: dockOpen,
    maxSize: detailsSizing.maxSize,
    wideTool,
    activeChanges,
  });
  dockLayout.current = { open: dockOpen, maxSize: detailsSizing.maxSize, wideTool, activeChanges };
  const restoreDockWidth = useCallback(() => {
    const preferred = dockWidth.current;
    const { open, maxSize } = dockLayout.current;
    const panel = detailsPanel.current;
    const available = contentGroupElement.current?.getBoundingClientRect().width ?? 0;
    if (preferred === undefined || !open || !panel || available < SESSION_DOCK_MIN_WIDTH)
      return false;
    const maxWidth = maxSize === '85%' ? available * 0.85 : Number.parseFloat(maxSize);
    const width = Math.max(
      RIGHT_SIDEBAR_MIN_WIDTH,
      Math.min(preferred, available - SESSION_CONTENT_MIN_WIDTH, maxWidth),
    );
    if (Math.abs((panel.getSize().asPercentage * available) / 100 - width) > 0.5)
      panel.resize(`${width}px`);
    return true;
  }, []);
  useLayoutEffect(() => {
    if (dockOpen && detailsSizing.maxSize !== '0px') restoreDockWidth();
  }, [dockOpen, detailsSizing.maxSize, restoreDockWidth]);
  const prepareWideDock = useCallback((allowCollapsed = false) => {
    const panel = detailsPanel.current;
    if (dockWidth.current !== undefined || !panel || (!allowCollapsed && panel.isCollapsed()))
      return false;
    const { activeChanges, wideTool } = dockLayout.current;
    if (activeChanges) {
      const available = contentGroupElement.current?.getBoundingClientRect().width ?? 0;
      if (available < SESSION_DOCK_MIN_WIDTH) return false;
      const current = (panel.getSize().asPercentage * available) / 100;
      // When the browser is already open, keep its allocation if it fits.
      const preferred =
        wideTool || current === 0 ? available * WIDE_DOCK_DEFAULT_FRACTION : current;
      const width = Math.min(
        preferred,
        CHANGES_DOCK_DEFAULT_MAX_WIDTH,
        available - SESSION_CONTENT_MIN_WIDTH,
      );
      if (Math.abs(current - width) > 0.5) panel.resize(`${width}px`);
      if (wideTool) initialWideDockSized.current = true;
      return true;
    }
    if (initialWideDockSized.current) return false;
    panel.resize(`${WIDE_DOCK_DEFAULT_FRACTION * 100}%`);
    initialWideDockSized.current = true;
    return true;
  }, []);
  const detailsPending = !!(props.loading || props.browserPending || tabModel.restoring);
  const childReadingReady = props.childConversationCache?.interactive === true;
  const exactChildActive = (!props.loading || childReadingReady) && selectedExactChild;
  const tabReaders = useRef({ scope: tabsScopeKey, ready: !detailsPending });
  if (tabReaders.current.scope !== tabsScopeKey || (!tabReaders.current.ready && !detailsPending))
    tabReaders.current = { scope: tabsScopeKey, ready: !detailsPending };
  const closingTabsVisible =
    !!pendingTabsClose &&
    pendingTabsClose.scope === tabsScopeKey &&
    pendingTabsClose.id === tabModel.active &&
    presentedTabsKey.current === tabsScopeKey &&
    hasTabs &&
    !rightSidebarOpen &&
    !props.covered;
  const tabsVisible =
    canShowDetails &&
    (tabsDocked || closingTabsVisible) &&
    // An exact child slot reports its measured bounds. A delayed split-state
    // callback must not keep it unmounted when the dock already has space.
    (exactChildActive || detailsCollapsed !== true);
  const tabsPresented = tabsVisible && !props.covered && !hostDetailsOpen;
  const exactChildDockOpen = dockOpen && tabsDocked && exactChildActive;
  useLayoutEffect(() => {
    const group = contentGroupElement.current;
    if (!exactChildDockOpen || !group) return;
    const allocate = () => {
      const panel = detailsPanel.current;
      if (
        group.clientWidth >= SESSION_DOCK_MIN_WIDTH &&
        panel?.getSize().inPixels === 0 &&
        !restoreDockWidth()
      )
        panel.resize(`${RIGHT_SIDEBAR_MIN_WIDTH}px`);
    };
    // Size the split during the commit. Its first registration may still
    // describe the closed dock, so also respond to its measured size.
    allocate();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(allocate);
    observer?.observe(group);
    const panel = group.querySelector(':scope > #details');
    if (panel) observer?.observe(panel);
    return () => observer?.disconnect();
  }, [exactChildDockOpen, restoreDockWidth]);
  useLayoutEffect(() => {
    presentedTabsKey.current = tabsVisible ? tabsScopeKey : undefined;
  }, [tabsVisible, tabsScopeKey]);
  const focusControlAfterCommit = useCallback((control: { current: HTMLButtonElement | null }) => {
    queueMicrotask(() => control.current?.focus());
  }, []);
  const finishTabsClose = useCallback(() => setPendingTabsClose(undefined), []);
  const schedulePanelChange = useCallback(
    (
      frame: { current: number | undefined },
      panel: { current: PanelImperativeHandle | null },
      open: boolean,
      commit?: () => void,
    ) => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      const groupElement = panel === detailsPanel ? contentGroupElement : panelGroupElement;
      const currentGroup = groupElement.current;
      if (
        commit &&
        (!currentGroup ||
          currentGroup.offsetWidth <= 0 ||
          currentGroup.getBoundingClientRect().width <= 0)
      ) {
        commit();
        return;
      }
      const scope = currentTabsScope.current;
      const scheduled = requestAnimationFrame(() => {
        if (frame.current !== scheduled) return;
        frame.current = undefined;
        if (panel === detailsPanel && currentTabsScope.current !== scope) return;
        // The header affordance and the panel layout must start in one commit.
        commit?.();
        const group = groupElement.current;
        if (!group || group.offsetWidth <= 0 || group.getBoundingClientRect().width <= 0) return;
        const target = panel.current;
        if (!target) return;
        if (open && panel === detailsPanel) {
          const { wideTool, activeChanges } = dockLayout.current;
          if (restoreDockWidth() || ((wideTool || activeChanges) && prepareWideDock(true))) return;
        }
        if (panel !== navigationPanel && target.isCollapsed() !== open) return;
        // Navigation uses explicit size constraints; only its button changes them.
        if (panel === navigationPanel) {
          setNavigationAnimationTarget(open);
          return;
        }
        if (open) target.expand();
        else target.collapse();
      });
      frame.current = scheduled;
    },
    [restoreDockWidth, prepareWideDock],
  );
  const setSidebarOpen = useCallback(
    (open: boolean) => {
      schedulePanelChange(navigationPanelFrame, navigationPanel, open, () => {
        setSidebarOpenIntent(open);
      });
    },
    [schedulePanelChange],
  );
  useLayoutEffect(() => {
    const group = panelGroupElement.current;
    if (sidebarOpen && group && group.getBoundingClientRect().width > 0)
      navigationPanel.current?.resize(`${navigationWidth.current}px`);
  }, [sidebarOpen]);
  useLayoutEffect(() => {
    if (navigationAnimationTarget === undefined) return;
    let current = true;
    // The panel library applies the new size before the next frame.
    const frame = requestAnimationFrame(() => {
      const panels = panelGroupElement.current?.querySelectorAll(':scope > [data-panel]') ?? [];
      const transitions = Array.from(panels).flatMap((panel) =>
        (panel.getAnimations?.() ?? []).filter(
          (animation) =>
            'transitionProperty' in animation && animation.transitionProperty === 'flex-grow',
        ),
      );
      if (!transitions.length) {
        setNavigationAnimationTarget(undefined);
        return;
      }
      void Promise.allSettled(transitions.map((transition) => transition.finished)).then(() => {
        if (current) {
          setNavigationAnimationTarget((target) =>
            target === navigationAnimationTarget ? undefined : target,
          );
        }
      });
    });
    return () => {
      current = false;
      cancelAnimationFrame(frame);
    };
  }, [navigationAnimationTarget]);
  const stopNavigationAnimationOnResize = useCallback((event: SyntheticEvent) => {
    if (
      !(event.target instanceof Element) ||
      !event.target.closest('[data-slot="resizable-handle"]')
    )
      return;
    setNavigationAnimationTarget(undefined);
  }, []);
  const expandDetails = useCallback(
    () => schedulePanelChange(detailsPanelFrame, detailsPanel, true),
    [schedulePanelChange],
  );
  const collapseDetails = useCallback(() => {
    schedulePanelChange(detailsPanelFrame, detailsPanel, false, finishTabsClose);
  }, [schedulePanelChange, finishTabsClose]);
  const settleDetails = useCallback(
    (open: boolean) => {
      if (detailsPanelFrame.current !== undefined) cancelAnimationFrame(detailsPanelFrame.current);
      detailsPanelFrame.current = undefined;
      directDetails.current = true;
      if (open) {
        if (!restoreDockWidth() && !(dockLayout.current.activeChanges && prepareWideDock(true)))
          detailsPanel.current?.expand();
      } else detailsPanel.current?.collapse();
    },
    [restoreDockWidth, prepareWideDock],
  );
  const changeTabsOpen = useCallback(
    (open: boolean, deferLayout = true) => {
      if (currentTabsScope.current !== tabsScopeKey) return;
      if (!open) pendingEmptyBrowser.current = undefined;
      const group = contentGroupElement.current;
      const keepPage =
        !open &&
        deferLayout &&
        tabsDocked &&
        !hasOpenTool &&
        presentedTabsKey.current === tabsScopeKey &&
        !props.covered &&
        !hostDetailsOpen &&
        tabModel.tabs.some((tab) => tab.kind === 'browser' && tab.id === tabModel.active) &&
        detailsPanel.current &&
        !detailsPanel.current.isCollapsed() &&
        group &&
        group.offsetWidth > 0 &&
        group.getBoundingClientRect().width > 0;
      // The library re-registers panels when this intent changes. Keep the
      // original page until the queued layout can commit the closed width.
      setPendingTabsClose(keepPage ? { scope: tabsScopeKey, id: tabModel.active } : undefined);
      setDockLayer('tabs', open);
      if (hasOpenTool && !hostDetailsOpen) {
        if (canShowDetails && detailsPanel.current?.isCollapsed()) expandDetails();
        return;
      }
      if (deferLayout) {
        // Ordinary tabs retire with the intent, so reclaim their width in the same update.
        if (!open && !keepPage) detailsPanel.current?.collapse();
        schedulePanelChange(
          detailsPanelFrame,
          detailsPanel,
          open,
          open ? undefined : finishTabsClose,
        );
      } else settleDetails(open);
    },
    [
      schedulePanelChange,
      tabsScopeKey,
      setDockLayer,
      tabsDocked,
      hasOpenTool,
      canShowDetails,
      expandDetails,
      settleDetails,
      finishTabsClose,
      props.covered,
      hostDetailsOpen,
      tabModel.tabs,
      tabModel.active,
    ],
  );
  useLayoutEffect(() => {
    const pending = pendingEmptyBrowser.current;
    if (!pending) return;
    if (pending.scope !== tabsScopeKey || !tabsOpen || tabModel.tabs.length) {
      pendingEmptyBrowser.current = undefined;
      return;
    }
    if (detailsPending || props.covered || tabModel.restoreIssue) return;
    if (tabModel.openMessageBrowser()) pendingEmptyBrowser.current = undefined;
  }, [
    tabsScopeKey,
    tabsOpen,
    tabModel.tabs.length,
    tabModel.openMessageBrowser,
    detailsPending,
    props.covered,
    tabModel.restoreIssue,
  ]);
  const openToolPanel = useCallback(
    (tool: 'changes' | 'trajectory') => {
      setDockLayer(tool, true);
      detailClose.current?.();
    },
    [setDockLayer],
  );
  const closeToolPanel = useCallback(
    (tool: 'changes' | 'trajectory') => {
      if (dockLayers.length === 1) detailsPanel.current?.collapse();
      setDockLayer(tool, false);
      if (dockLayers.length > 1 && canShowDetails && detailsPanel.current?.isCollapsed())
        expandDetails();
      focusControlAfterCommit(tool === 'changes' ? changesToggle : trajectoryToggle);
    },
    [focusControlAfterCommit, dockLayers.length, setDockLayer, canShowDetails, expandDetails],
  );
  useLayoutEffect(() => {
    if (!pendingTabsClose || (closingTabsVisible && detailsCollapsed !== true)) return;
    // Coverage withdraws the page immediately but still lets its current close
    // finish. A replacement must also retire the old panel action.
    if (
      pendingTabsClose.scope !== tabsScopeKey ||
      pendingTabsClose.id !== tabModel.active ||
      !hasTabs ||
      rightSidebarOpen
    ) {
      if (detailsPanelFrame.current !== undefined) cancelAnimationFrame(detailsPanelFrame.current);
      detailsPanelFrame.current = undefined;
    }
    finishTabsClose();
  }, [
    pendingTabsClose,
    closingTabsVisible,
    detailsCollapsed,
    finishTabsClose,
    tabsScopeKey,
    tabModel.active,
    hasTabs,
    rightSidebarOpen,
  ]);
  const handledBrowserReveals = useRef({ scope: tabsScopeKey, ids: new Set<string>() });
  if (handledBrowserReveals.current.scope !== tabsScopeKey)
    handledBrowserReveals.current = { scope: tabsScopeKey, ids: new Set<string>() };
  useLayoutEffect(() => {
    const id = tabModel.revealBrowserId;
    if (
      !id ||
      !hasTabs ||
      props.loading ||
      props.covered ||
      hostDetailsOpen ||
      tabModel.open === false ||
      tabModel.restoring ||
      tabModel.restoreIssue ||
      !tabModel.tabs.some((tab) => tab.kind === 'browser' && tab.id === id)
    )
      return;
    if (handledBrowserReveals.current.ids.has(id)) return;
    handledBrowserReveals.current.ids.add(id);
    tabModel.select(id);
    changeTabsOpen(true, false);
  }, [
    tabModel.revealBrowserId,
    tabModel.open,
    tabModel.restoring,
    tabModel.restoreIssue,
    tabModel.select,
    tabModel.tabs,
    hasTabs,
    props.loading,
    props.covered,
    hostDetailsOpen,
    changeTabsOpen,
  ]);
  const closeReveal = tabModel.closeReveal ?? 0;
  const handledCloseReveal = useRef(0);
  useEffect(() => {
    if (handledCloseReveal.current === closeReveal) return;
    handledCloseReveal.current = closeReveal;
    if (closeReveal) changeTabsOpen(true, false);
  }, [closeReveal, changeTabsOpen]);
  const workspaceOperations = useRef(tabModel);
  workspaceOperations.current = tabModel;
  const workspaceRequest = useRef<string | undefined>(undefined);
  const workspaceContent = useRef(props.workspaceTab);
  workspaceContent.current = props.workspaceTab;
  const workspaceRequestId = props.workspaceTab?.requestId;
  const browserRequest = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const request = props.browserTabRequest;
    if (
      !request ||
      !hasTabs ||
      !tabsScopeKey ||
      props.loading ||
      tabModel.restoring ||
      tabModel.restoreIssue
    )
      return;
    const key = JSON.stringify([
      tabsScopeKey,
      request.onOpen ? 'link' : 'reveal',
      request.requestId,
    ]);
    if (browserRequest.current === key) return;
    const page =
      tabModel.tabs.find(
        (tab) => tab.kind === 'browser' && tab.id === tabModel.restoredBrowserId,
      ) ?? tabModel.tabs.find((tab) => tab.kind === 'browser');
    const id = request.onOpen
      ? tabModel.openMessageBrowser()
      : (page?.id ?? (request.createIfMissing ? tabModel.addBrowser() : undefined));
    if (!id) return;
    browserRequest.current = key;
    if (!request.onOpen && page) tabModel.select(page.id);
    request.onOpen?.(id);
    detailClose.current?.();
    changeTabsOpen(true);
  }, [
    props.browserTabRequest,
    hasTabs,
    tabsScopeKey,
    props.loading,
    tabModel.restoring,
    tabModel.restoreIssue,
    tabModel.tabs,
    tabModel.restoredBrowserId,
    changeTabsOpen,
    tabModel.select,
    tabModel.addBrowser,
    tabModel.openMessageBrowser,
  ]);
  useEffect(() => {
    const request = workspaceContent.current;
    if (!request) {
      workspaceRequest.current = undefined;
      if (workspaceOperations.current.tabs.some((tab) => tab.kind === 'workspace'))
        workspaceOperations.current.closeTab('workspace');
      return;
    }
    if (!hasTabs || !tabsScopeKey || props.loading || tabModel.restoring || tabModel.restoreIssue)
      return;
    const key = JSON.stringify([tabsScopeKey, workspaceRequestId]);
    if (workspaceRequest.current === key) return;
    workspaceRequest.current = key;
    const opened = workspaceOperations.current.openWorkspace(request.label);
    if (!opened) {
      request.onClose();
      return;
    }
    detailClose.current?.();
    changeTabsOpen(true);
    const frame = requestAnimationFrame(() => prepareWideDock());
    return () => cancelAnimationFrame(frame);
  }, [
    workspaceRequestId,
    hasTabs,
    tabsScopeKey,
    props.loading,
    changeTabsOpen,
    tabModel.restoring,
    tabModel.restoreIssue,
    prepareWideDock,
  ]);
  const toolPanelVisible =
    hasOpenTool &&
    canShowDetails &&
    detailsCollapsed !== true &&
    !props.covered &&
    !props.loading &&
    !hostDetailsOpen;
  const onWorkspaceChangesVisibilityChange = props.onWorkspaceChangesVisibilityChange;
  const workspaceChangesVisible = changesDocked && toolPanelVisible;
  const showChangesPreview =
    props.fileChangesPreview &&
    changesDocked &&
    canShowDetails &&
    detailsCollapsed !== true &&
    !props.covered &&
    !hostDetailsOpen;
  const trajectoryVisible = trajectoryDocked && toolPanelVisible;
  const showTrajectoryPreview =
    props.trajectoryPreview &&
    trajectoryDocked &&
    canShowDetails &&
    detailsCollapsed !== true &&
    !props.covered &&
    !hostDetailsOpen;
  // Keep the lone browser slot sized through close and width-based hiding.
  const dockPaneCount = Math.max(1, dockLayers.length);
  useLayoutEffect(() => {
    if (!dockArrangement) {
      balancedDock.current = undefined;
      return;
    }
    if (!dockOpen || balancedDock.current === dockArrangement) return;
    const balance = () => {
      const group = dockGroup.current;
      if (!group) return false;
      const current = group.getLayout();
      const defaults = Object.entries(defaultDockLayout);
      if (
        Object.keys(current).length !== defaults.length ||
        defaults.some(([id]) => current[id] === undefined)
      )
        return false;
      const applied = group.setLayout(defaultDockLayout);
      if (defaults.some(([id, size]) => Math.abs((applied[id] ?? Infinity) - size) > 0.01))
        return false;
      balancedDock.current = dockArrangement;
      return true;
    };
    // Registration can still reflect the previous pane constraints during this commit.
    if (balance()) return;
    const frame = requestAnimationFrame(balance);
    return () => cancelAnimationFrame(frame);
  }, [defaultDockLayout, dockArrangement, dockOpen]);
  useLayoutEffect(() => {
    onWorkspaceChangesVisibilityChange?.(workspaceChangesVisible);
    return () => onWorkspaceChangesVisibilityChange?.(false);
  }, [onWorkspaceChangesVisibilityChange, workspaceChangesVisible]);
  useLayoutEffect(() => {
    if (
      dockWidth.current !== undefined ||
      (!activeChanges && (!wideTool || initialWideDockSized.current))
    )
      return;
    if (!prepareWideDock()) expandDetails();
  }, [wideTool, activeChanges, prepareWideDock, expandDetails]);
  const handledTrajectoryRequest = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const request = props.trajectoryTabRequest;
    if (!request || !trajectoryAvailable || props.loading || props.covered) return;
    const key = JSON.stringify([tabsScopeKey, request.requestId]);
    if (handledTrajectoryRequest.current === key) return;
    handledTrajectoryRequest.current = key;
    openToolPanel('trajectory');
  }, [
    props.trajectoryTabRequest,
    trajectoryAvailable,
    props.loading,
    props.covered,
    tabsScopeKey,
    openToolPanel,
  ]);
  const fileOpener = useRef(tabModel.openFile);
  fileOpener.current = tabModel.openFile;
  const fileCloser = useRef(props.closeFile);
  fileCloser.current = props.closeFile;
  const handledFileRequest = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const request = props.fileTabRequest;
    if (!hasTabs || !request || props.loading || tabModel.restoring || tabModel.restoreIssue)
      return;
    if (handledFileRequest.current !== undefined && request.requestId <= handledFileRequest.current)
      return;
    handledFileRequest.current = request.requestId;
    if (!fileOpener.current(request.target, request.title)) {
      fileCloser.current?.(request.target);
      return;
    }
    detailClose.current?.();
    changeTabsOpen(true);
  }, [
    props.fileTabRequest,
    props.loading,
    hasTabs,
    tabModel.restoring,
    tabModel.restoreIssue,
    changeTabsOpen,
  ]);
  const handledChildRequest = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const request = props.childTabRequest;
    if (
      !hasTabs ||
      !request ||
      !tabsScopeKey ||
      (props.loading && (!request.executionId || !childReadingReady)) ||
      (!request.executionId && (tabModel.restoring || tabModel.restoreIssue))
    )
      return;
    // A retained request is one navigation intent. Temporary selection scopes
    // and returning to its parent must not reopen it or close the current panel.
    const key = request.requestId;
    if (handledChildRequest.current !== undefined && key <= handledChildRequest.current) return;
    const opened = childTabOpener.current(
      { sessionId: request.sessionId, executionId: request.executionId },
      request.title,
      request.childAgentIdentity,
    );
    handledChildRequest.current = key;
    if (!opened) return;
    detailClose.current?.();
    changeTabsOpen(true);
  }, [
    props.childTabRequest,
    hasTabs,
    tabsScopeKey,
    props.loading,
    childReadingReady,
    changeTabsOpen,
    tabModel.restoring,
    tabModel.restoreIssue,
  ]);
  const handledShellRequest = useRef(0);
  useLayoutEffect(() => {
    const request = props.shellTabRequest;
    if (
      !hasTabs ||
      !tabsScopeKey ||
      !request ||
      request.requestId <= handledShellRequest.current ||
      props.loading ||
      tabModel.restoring ||
      tabModel.restoreIssue
    )
      return;
    handledShellRequest.current = request.requestId;
    if (!shellTabOpener.current(request.executionId, request.title)) return;
    detailClose.current?.();
    changeTabsOpen(true);
  }, [
    props.shellTabRequest,
    hasTabs,
    tabsScopeKey,
    props.loading,
    changeTabsOpen,
    tabModel.restoring,
    tabModel.restoreIssue,
  ]);
  useEffect(
    () => () => {
      if (navigationPanelFrame.current !== undefined)
        cancelAnimationFrame(navigationPanelFrame.current);
      if (detailsPanelFrame.current !== undefined) cancelAnimationFrame(detailsPanelFrame.current);
    },
    [],
  );
  useLayoutEffect(() => {
    const changedScope = detailsScope.current.scope !== tabsScopeKey;
    const settled = !detailsPending && detailsScope.current.pending;
    if (!changedScope && !settled) return;
    detailsScope.current = { scope: tabsScopeKey, pending: detailsPending };
    // Apply the new owner's layout before paint, even while its readers are pending.
    if (changedScope) {
      settleDetails(rightSidebarOpen);
    } else if (!rightSidebarOpen && !closingTabsVisible && !detailsPanel.current?.isCollapsed()) {
      // The panel can re-register its constraints as the target's content arrives.
      detailsPanel.current?.collapse();
    }
  }, [tabsScopeKey, detailsPending, rightSidebarOpen, closingTabsVisible, settleDetails]);
  useEffect(() => {
    const direct = directDetails.current;
    directDetails.current = false;
    if (!rightSidebarOpen) {
      if (!direct) collapseDetails();
      return;
    }
    if (!direct) expandDetails();
    const group = contentGroupElement.current;
    if (!group || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (currentTabsScope.current === tabsScopeKey) expandDetails();
    });
    observer.observe(group);
    return () => observer.disconnect();
  }, [tabsScopeKey, rightSidebarOpen, expandDetails, collapseDetails]);
  useEffect(() => {
    const group = panelGroupElement.current;
    if (!sidebarOpen || !group || typeof ResizeObserver === 'undefined') return;
    let previousWidth = group.getBoundingClientRect().width;
    let frame: number | undefined;
    const observer = new ResizeObserver(() => {
      const width = group.getBoundingClientRect().width;
      if (width > previousWidth) {
        if (frame !== undefined) cancelAnimationFrame(frame);
        // Restore the saved width after the library has applied the new constraints.
        frame = requestAnimationFrame(() => {
          frame = undefined;
          const panel = navigationPanel.current;
          if (panel && panel.getSize().inPixels < navigationWidth.current - 1)
            panel.resize(`${navigationWidth.current}px`);
        });
      }
      previousWidth = width;
    });
    observer.observe(group);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [sidebarOpen]);
  useLayoutEffect(() => {
    const probe = scrollbarProbe.current;
    const element = sessionViewElement;
    if (!element || !probe) return;
    // The fixed probe's client box changes when the track changes, independently of the panel.
    const syncGutter = () => {
      const width = probe.offsetWidth;
      // A hidden tree has no layout and cannot tell us the native gutter.
      if (!width) return;
      const gutter = `${Math.max(0, width - probe.clientWidth)}px`;
      if (element.style.getPropertyValue('--conversation-scrollbar-width') !== gutter)
        element.style.setProperty('--conversation-scrollbar-width', gutter);
    };
    syncGutter();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncGutter);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [sessionViewElement]);
  useLayoutEffect(() => {
    const element = sessionViewElement;
    const panel = mainPanelElement.current;
    if (!hasSummary || !element || !panel) return;
    const update = (width?: number) => {
      if (environmentMode === 'overlay') {
        const bounds = panel.getBoundingClientRect();
        if (bounds.width > 0)
          setLayoutSize(
            panel.style,
            '--environment-overlay-block-start',
            element.getBoundingClientRect().top - bounds.top,
          );
      }
      // The panel is the undivided area. Width notifications already carry its border box.
      if (width !== undefined) updateEnvironmentFit(width);
    };
    update(panel.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const panelBox = entries.find(({ target }) => target === panel);
      update(
        panelBox &&
          (panelBox.borderBoxSize?.[0]?.inlineSize ?? panel.getBoundingClientRect().width),
      );
    });
    observer.observe(panel, { box: 'border-box' });
    if (environmentMode === 'overlay') observer.observe(element, { box: 'border-box' });
    return () => observer.disconnect();
  }, [sessionViewElement, hasSummary, environmentMode, updateEnvironmentFit]);
  useLayoutEffect(() => {
    const previouslyFit = previousEnvironmentFits.current;
    const previousMode = previousEnvironmentMode.current;
    previousEnvironmentFits.current = environmentFits;
    previousEnvironmentMode.current = environmentMode;
    if (!previouslyFit || environmentFits || previousMode !== 'docked') return;
    // Restore automatic docking when enough space becomes available again.
    setEnvironmentPreference('default');
  }, [environmentFits, environmentMode, setEnvironmentPreference]);
  const readings = useRef(new ReadingStateCache());
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        props.covered ||
        document.querySelector('dialog[open]') ||
        document.querySelector('[role="dialog"]')
      )
        return;
      if (!hostDetailsOpen && (activeDock === 'changes' || activeDock === 'trajectory')) {
        closeToolPanel(activeDock);
        return;
      }
      if (rightSidebarOpen || tabsOpen) {
        detailClose.current?.();
        if (tabsOpen) {
          changeTabsOpen(false);
          focusControlAfterCommit(tabsToggle);
        } else collapseDetails();
        return;
      }
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [
    activeDock,
    props.covered,
    hostDetailsOpen,
    closeToolPanel,
    tabsOpen,
    rightSidebarOpen,
    focusControlAfterCommit,
    collapseDetails,
    changeTabsOpen,
  ]);
  const handleHeaderMouseDown = (event: React.MouseEvent<HTMLElement>) => {
    if (
      event.button !== 0 ||
      (event.detail !== 1 && event.detail !== 2) ||
      (event.target as HTMLElement).closest(
        'button, a, input, select, textarea, label, summary, [role="button"], [role="link"]',
      )
    )
      return;
    event.preventDefault();
    props.onHeaderMouseDown?.(event.detail);
  };
  const navigation = useNavigationCallbacks(props, focusComposerAfterCommit);
  const sidebarToggle = (
    <Button
      className="ghost sidebar-toggle"
      size="icon"
      aria-controls="navigation"
      aria-expanded={sidebarOpen}
      aria-label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
      title={sidebarOpen ? '收起侧栏' : '展开侧栏'}
      disabled={props.covered}
      onClick={() => setSidebarOpen(!sidebarOpen)}
    >
      <NavigationSidebarToggleIcon expanded={sidebarOpen} />
    </Button>
  );
  const sidebarPanel = (
    <div className="client-sidebar-panel">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Desktop uses the header surface for native window dragging. */}
      <header className="sidebar-header" onMouseDown={handleHeaderMouseDown}>
        <strong className="brand">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="var(--primary)">
            <path fill="var(--kite-wing)" d="M0 0h10L0 14Z" />
            <path d="M17 0h7L14 14H7ZM0 14h7L0 24Z" />
            <path fill="var(--kite-fold)" d="M10 14h8l6 9h-8Z" />
          </svg>
          Kite
        </strong>
      </header>
      <aside className="sidebar" aria-label="项目与会话">
        <MemoizedSidebar
          workspaces={props.workspaces}
          sessionSearch={props.covered ? undefined : props.sessionSearch}
          searchTriggerHost={props.windowNavigationHosts?.search}
          selectedWorkspace={
            conversationPage && !props.newConversation?.sessionBound && !props.sidebarSelected
              ? props.workspaces.find(
                  (workspace) => workspace.id === props.newConversation?.workspace,
                )?.id
              : undefined
          }
          selected={
            conversationPage
              ? (props.sidebarSelected ?? (preparingConversation ? undefined : props.selected))
              : undefined
          }
          busy={props.busy}
          mutationBusy={props.mutationBusy}
          actions={navigation.actions}
          connectionLabel={props.connectionLabel}
          activePage={
            props.outputLibraryPage
              ? 'outputLibrary'
              : props.pluginsPage
                ? 'plugins'
                : props.scheduledTasks
                  ? 'scheduledTasks'
                  : props.workbench
                    ? 'workbench'
                    : preparingConversation && !props.sidebarSelected
                      ? 'newConversation'
                      : 'conversation'
          }
          onExpand={navigation.onExpand}
          defaultExpanded={props.defaultExpanded}
          onOpen={navigation.onOpen}
        />
      </aside>
    </div>
  );
  const closeBrowserPanel = (reason?: 'last-tab') => {
    if (!tabsOpen) return;
    changeTabsOpen(false, reason !== 'last-tab');
    focusControlAfterCommit(tabsToggle);
  };
  const closeRightSidebar = () => {
    if (props.detailPanel) {
      collapseDetails();
      props.detailPanel.onClose();
    } else if (activeDock === 'changes' || activeDock === 'trajectory') {
      closeToolPanel(activeDock);
    } else if (tabsOpen) {
      closeBrowserPanel();
    }
  };
  const rightSidebarPanel = props.detailPanel ? (
    <RightSidebar
      key="host-details"
      label={props.detailPanel.label}
      title={props.detailPanel.title}
      tabs={
        props.detailPanel.title
          ? undefined
          : [
              {
                value: 'details',
                label: props.detailPanel.label,
                content: props.detailPanel.content,
              },
            ]
      }
      onClose={closeRightSidebar}
    >
      {props.detailPanel.title ? props.detailPanel.content : undefined}
    </RightSidebar>
  ) : null;
  const historyVisible = conversationPage && !props.diagnosticView;
  const visiblePresentationIdentity = historyVisible
    ? JSON.stringify([props.conversationCache?.scope, props.readingKey])
    : undefined;
  const bypassedPresentation = useRef<string | undefined>(undefined);
  if (!props.synchronizePresentation && !props.loading)
    bypassedPresentation.current = visiblePresentationIdentity;
  else if (bypassedPresentation.current !== visiblePresentationIdentity)
    bypassedPresentation.current = undefined;
  const presentationIdentity = props.synchronizePresentation
    ? visiblePresentationIdentity
    : undefined;
  const cacheAdmission = useRef<ConversationCacheAdmission | undefined>(undefined);
  // Bind the first-frame decision to this activation, including an A -> B -> A
  // round trip. Starting a new activation does not need a second page render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Admission and bypass are sampled only when the visible presentation changes.
  const activation = useMemo(() => {
    const cached =
      props.retainedPresentation && props.conversationCache
        ? cacheAdmission.current?.(props.readingKey, props.conversationCache)
        : false;
    return {
      identity: presentationIdentity,
      cached,
      previewRevision: cached === 'viewport' ? props.conversationCache?.revision : undefined,
      // The first input was already visible before saved history enabled the gate.
      ready:
        !props.synchronizePresentation ||
        welcoming ||
        cached === true ||
        (presentationIdentity !== undefined &&
          bypassedPresentation.current === presentationIdentity),
      holdExpired: false,
      layoutPrepared: false,
      readers: new Set<symbol>(),
    };
  }, [presentationIdentity]);
  const [recorded, setPresentation] = useState<{
    activation: typeof activation;
    ready: boolean;
    holdExpired: boolean;
  }>();
  const presentation = recorded?.activation === activation ? recorded : activation;
  const [invalidViewportPreview, setInvalidViewportPreview] = useState<typeof activation>();
  const presentationGuard = useRef({ activation, admitted: false, ready: false });
  const canPresent = !props.loading && !props.initialPresentationPending;
  const presentationHold =
    presentationIdentity &&
    canPresent &&
    !props.retainedPresentation &&
    !presentation.ready &&
    !presentation.holdExpired
      ? props.initialPresentationHoldMs
      : undefined;
  useEffect(() => {
    if (!presentationHold) return;
    const timer = setTimeout(() => {
      if (presentationGuard.current.activation !== activation || presentationGuard.current.ready)
        return;
      setPresentation((previous) =>
        previous?.activation === activation && previous.ready
          ? previous
          : { activation, ready: false, holdExpired: true },
      );
    }, presentationHold);
    return () => clearTimeout(timer);
  }, [presentationHold, activation]);
  presentationGuard.current = {
    activation,
    ready: presentation.ready,
    admitted: activation.cached === true || (canPresent && !presentationHold),
  };
  const finishPresentation = useCallback((identity: string | undefined) => {
    const guard = presentationGuard.current;
    if (guard.activation.identity !== identity) return;
    guard.activation.layoutPrepared = true;
    if (!guard.admitted || guard.ready || guard.activation.readers.size) return;
    setPresentation((previous) =>
      previous?.activation === guard.activation && previous.ready
        ? previous
        : { activation: guard.activation, ready: true, holdExpired: false },
    );
  }, []);
  const holdInitialPresentation = useCallback(() => {
    const guard = presentationGuard.current;
    if (!activation.identity || guard.activation !== activation || guard.ready) return;
    const reader = Symbol();
    activation.readers.add(reader);
    return () => {
      if (!activation.readers.delete(reader) || activation.readers.size) return;
      // A replacement reader may register during the same layout commit.
      queueMicrotask(() => {
        if (presentationGuard.current.activation === activation && activation.layoutPrepared)
          finishPresentation(activation.identity);
      });
    };
  }, [activation, finishPresentation]);
  const awaitingPresentation = !!(
    props.synchronizePresentation &&
    historyVisible &&
    !welcoming &&
    !presentation.ready
  );
  const showViewportPreview = !!(
    awaitingPresentation &&
    props.conversationCache?.warmViewport &&
    activation.previewRevision === props.conversationCache.revision &&
    invalidViewportPreview !== activation
  );
  const presentationPending = awaitingPresentation && !showViewportPreview;
  const onConversationPresented = props.onConversationPresented;
  const conversationPresented =
    historyVisible && !welcoming && presentation.ready && !props.loading;
  useEffect(
    () => (conversationPresented ? onConversationPresented?.() : undefined),
    [conversationPresented, onConversationPresented],
  );
  // Descendant transitions can keep inherited visibility painted after hiding.
  // Composite the whole prepared subtree away without changing its measured layout.
  const presentationStyle: CSSProperties | undefined = presentationPending
    ? { visibility: 'hidden', opacity: 0 }
    : undefined;
  const hasComposer = !!props.composer;
  const promptHidden = !!(
    props.composer?.promptHidden ||
    (props.interaction && props.interactionHidesPrompt !== false)
  );
  const alignSummaryToComposer = environmentMode === 'overlay' && hasComposer && !promptHidden;
  const headerSessionLabel = sessionHeaderLabel(props.sessionLabel);
  const sessionHeaderHost = props.windowNavigationHosts?.sessionHeader;
  const [scheduledBackLinkHost, setScheduledBackLinkHost] = useState<HTMLDivElement | null>(null);
  const headerInWindow = sessionHeaderHost !== undefined;
  const showSessionHeader = !standalonePage && (!preparingConversation || !!props.sidebarSelected);
  const headerOverlay = showSessionHeader && historyVisible && !props.beforeConversation;
  // Update the measurements when the preparation page switches to a session.
  // ResizeObserver also covers a new title wrapping or a changed composer height before paint.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Composer mounting changes geometry before message layout effects resume.
  const prepareConversationLayout = useCallback(() => {
    const panel = mainPanelElement.current;
    if (!panel) return;
    const height = headerElement.current?.getBoundingClientRect().height ?? 0;
    const footer = historyVisible ? footerElement.current : null;
    const footerBounds = footer?.getBoundingClientRect();
    const composer = alignSummaryToComposer ? composerInFooter(footer) : undefined;
    // Capture all geometry before writing the styles consumed by the message viewport.
    const composerTop = composer?.getBoundingClientRect().top;
    setLayoutSize(
      panel.style,
      '--session-header-height',
      !showSessionHeader || headerInWindow || height > 0 ? height : undefined,
    );
    setLayoutSize(panel.style, '--conversation-footer-height', footerBounds?.height ?? 0);
    // The footer ends at the bottom of the session view in both layouts.
    setLayoutSize(
      panel.style,
      '--conversation-composer-top-inset',
      composerTop !== undefined && footerBounds ? footerBounds.bottom - composerTop : undefined,
    );
  }, [historyVisible, hasComposer, headerInWindow, showSessionHeader, alignSummaryToComposer]);
  useLayoutEffect(() => {
    const header = headerElement.current;
    const footer = historyVisible ? footerElement.current : null;
    prepareConversationLayout();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(prepareConversationLayout);
    if (header) observer.observe(header, { box: 'border-box' });
    if (footer) observer.observe(footer, { box: 'border-box' });
    const composer = alignSummaryToComposer ? composerInFooter(footer) : undefined;
    if (composer) observer.observe(composer, { box: 'border-box' });
    return () => observer.disconnect();
  }, [historyVisible, prepareConversationLayout, alignSummaryToComposer]);
  const keepAlive = !!props.conversationCache && typeof document !== 'undefined';
  const conversation = (
    <Conversation
      key={props.readingKey}
      messages={messages}
      renderMessage={props.renderMessage}
      renderMessageContent={props.renderMessageContent}
      renderTurnOutputs={props.renderTurnOutputs}
      renderTurnDetails={props.renderTurnDetails}
      historyEntryFacts={props.historyEntryFacts}
      forkDivider={props.forkDivider}
      plainHistoryFacts={props.plainHistoryFacts}
      focusMessage={props.focusMessage}
      renderMessageAttachments={props.renderMessageAttachments}
      renderMessageActions={props.renderMessageActions}
      renderToolActivity={props.renderToolActivity}
      traceTurns={props.traceTurns}
      pendingTraceToolTurns={props.pendingTraceToolTurns}
      openingInputIds={props.openingInputIds}
      renderReasoning={props.renderReasoning}
      turnActivity={props.turnActivity}
      preserveReadingAnchor={keepAlive}
      windowHistory={props.conversationCache?.restoreInteractive !== undefined}
      restoreViewport={showViewportPreview}
      messageNavigation
      loading={props.loading}
      historyStart={props.historyStart}
      earlierHistoryPending={props.earlierHistoryPending}
      onOpeningNeedsHistory={props.onOpeningNeedsHistory}
      initialPresentationPending={props.initialPresentationPending}
      onPresentationReady={
        props.synchronizePresentation ? () => finishPresentation(presentationIdentity) : undefined
      }
      selected={!!props.selected}
      emptyState={
        props.hideEmptyWelcome
          ? null
          : !props.composer
            ? {
                title: props.selected
                  ? '暂无消息'
                  : props.workspaces.length
                    ? '选择会话'
                    : '暂无可查看的会话',
                detail: props.selected
                  ? '当前会话没有可展示的历史消息。'
                  : '从左侧项目列表中选择会话即可加载消息。',
              }
            : undefined
      }
      connected={props.connected}
      initialReading={readings.current.get(props.readingKey)}
      saveReading={(state) => {
        readings.current.save(props.readingKey, state);
      }}
      openFile={props.actions.openFile}
      writeClipboardText={props.writeClipboardText}
      childSessionIdsByTaskId={props.childSessionIdsByTaskId}
      onOpenChildSession={props.onOpenChildSession}
      onOpenAgentResultChild={props.onOpenAgentResultChild}
    />
  );
  const tabsExpanded = tabsDocked && canShowDetails && !hostDetailsOpen && !props.covered;
  const tabToolsWidthHint = dockFits ? undefined : '拉宽窗口或收起左栏以显示右侧面板';
  const changesCloseButton = (
    <RightSidebarCloseButton label="关闭变更" onClose={() => closeToolPanel('changes')} />
  );
  const sessionHeader = (
    // biome-ignore lint/a11y/noStaticElementInteractions: Desktop uses the header surface for native window dragging.
    <header
      ref={headerInWindow ? undefined : headerElement}
      className="session-header"
      onMouseDown={handleHeaderMouseDown}
    >
      <div className="session-header-heading">
        {!props.windowNavigationHosts && (
          <div className="session-sidebar-toggle" data-open={!sidebarOpen ? 'true' : undefined} />
        )}
        <div
          className="breadcrumb"
          ref={props.scheduledTasks ? setScheduledBackLinkHost : undefined}
        >
          {props.scheduledTasks ? null : props.workbench ? (
            <strong>工作台</strong>
          ) : headerSessionLabel === props.sessionLabel ? (
            <strong>{props.sessionLabel}</strong>
          ) : (
            <strong>
              <span aria-hidden="true">{headerSessionLabel}</span>
              <span className="sr-only">{props.sessionLabel}</span>
            </strong>
          )}
        </div>
      </div>
      {props.headerActions}
      {hasSummary && (
        <Button
          ref={environmentToggle}
          className="ghost environment-information-toggle"
          size="icon-sm"
          aria-expanded={environmentVisible}
          aria-controls="session-environment-information"
          aria-label={environmentVisible ? '隐藏会话摘要' : '显示会话摘要'}
          title={environmentVisible ? '隐藏会话摘要' : '显示会话摘要'}
          onClick={() => setEnvironmentPreference(environmentVisible ? 'closed' : 'open')}
        >
          <HugeiconsIcon icon={ListIcon} />
        </Button>
      )}
      {changesAvailable && (
        <Button
          ref={changesToggle}
          type="button"
          className="ghost session-tool-toggle"
          size="icon-sm"
          aria-label="变更"
          title={tabToolsWidthHint ?? '变更'}
          aria-expanded={workspaceChangesVisible}
          aria-controls="session-changes-panel"
          disabled={props.loading}
          onClick={() => {
            if (changesDocked && !hostDetailsOpen) closeToolPanel('changes');
            else openToolPanel('changes');
          }}
        >
          <HugeiconsIcon icon={FileDiffIcon} aria-hidden="true" />
        </Button>
      )}
      {trajectoryAvailable && (
        <Button
          ref={trajectoryToggle}
          type="button"
          className="ghost session-tool-toggle"
          size="icon-sm"
          aria-label="执行轨迹"
          title={tabToolsWidthHint ?? '执行轨迹'}
          aria-expanded={trajectoryDocked && toolPanelVisible}
          aria-controls="session-trajectory-panel"
          disabled={props.loading}
          onClick={() => {
            if (trajectoryDocked && !hostDetailsOpen) closeToolPanel('trajectory');
            else openToolPanel('trajectory');
          }}
        >
          <HugeiconsIcon icon={Flowchart01Icon} aria-hidden="true" />
        </Button>
      )}
      {hasTabs && (
        <Button
          ref={tabsToggle}
          className="ghost session-tool-toggle session-tabs-toggle"
          aria-expanded={tabsExpanded}
          size="icon-sm"
          aria-label="浏览面板"
          title={
            dockFits
              ? tabsExpanded
                ? '收起浏览面板'
                : '展开浏览面板'
              : '拉宽窗口或收起左栏以显示浏览面板'
          }
          aria-controls="session-tabs"
          onClick={() => {
            if (tabsExpanded) {
              closeBrowserPanel();
              return;
            }
            if (tabModel.tabs.length === 0 && !tabModel.openMessageBrowser())
              pendingEmptyBrowser.current = { scope: tabsScopeKey };
            props.detailPanel?.onClose();
            changeTabsOpen(true);
          }}
        >
          <HugeiconsIcon icon={BrowserIcon} aria-hidden="true" />
        </Button>
      )}
    </header>
  );
  return (
    <div
      className={`kite-client shell ${sidebarOpen ? 'sidebar-visible' : ''}`}
      data-native-scrollbars={conversationPage ? 'true' : undefined}
      style={
        { '--right-sidebar-form-width': `${RIGHT_SIDEBAR_FORM_DEFAULT_WIDTH}px` } as CSSProperties
      }
    >
      <ResizablePanelGroup
        id="client-layout"
        orientation="horizontal"
        elementRef={panelGroupElement}
        className="client-panels"
        data-animate-width={navigationAnimating ? 'true' : undefined}
        onPointerDownCapture={stopNavigationAnimationOnResize}
        onKeyDownCapture={stopNavigationAnimationOnResize}
        aria-hidden={props.covered || undefined}
        inert={props.covered}
        style={props.covered ? { opacity: 0, pointerEvents: 'none' } : undefined}
        onLayoutChanged={(layout, meta) => {
          if (!meta.isUserInteraction || !sidebarOpen) return;
          const groupWidth = Array.from(
            panelGroupElement.current?.querySelectorAll<HTMLElement>(':scope > [data-panel]') ?? [],
          ).reduce((width, panel) => width + panel.offsetWidth, 0);
          const width = Math.round(((layout.navigation ?? 0) / 100) * groupWidth);
          if (width < NAVIGATION_MIN_WIDTH || width > NAVIGATION_MAX_WIDTH) return;
          navigationWidth.current = width;
          try {
            window.localStorage.setItem(NAVIGATION_WIDTH_STORAGE_KEY, String(width));
          } catch {
            // Resizing remains available when preference storage is unavailable.
          }
        }}
      >
        <NavigationPanel
          id="navigation"
          className="collapsible-sidebar-viewport"
          style={{ overflow: 'hidden' }}
          panelRef={navigationPanel}
          defaultSize={`${navigationWidth.current}px`}
          {...navigationSizing}
          data-native-browser-layout={JSON.stringify(navigationSizing)}
        >
          <div
            className="collapsible-sidebar-content"
            style={{ minWidth: '200px' }}
            aria-hidden={!sidebarOpen}
            inert={!sidebarOpen}
          >
            <NativeScrollbars enabled={!props.workbench}>{sidebarPanel}</NativeScrollbars>
          </div>
        </NavigationPanel>
        <ResizableHandle
          key={sidebarOpen ? 'navigation-open' : 'navigation-closed'}
          id="navigation-resize"
          aria-label="项目侧栏宽度"
          disabled={!sidebarOpen}
          disableDoubleClick
          className="collapsible-sidebar-handle"
          data-open={sidebarOpen ? 'true' : 'false'}
        />
        {props.windowNavigationHosts ? (
          props.windowNavigationHosts.sidebar &&
          createPortal(sidebarToggle, props.windowNavigationHosts.sidebar)
        ) : (
          <div className="desktop-sidebar-toggle" data-open={sidebarOpen ? 'true' : undefined}>
            {sidebarToggle}
          </div>
        )}
        <ResizablePanel
          id="workspace"
          {...workspaceSizing}
          data-native-browser-layout={JSON.stringify(workspaceSizing)}
          style={{ overflow: 'visible' }}
        >
          <div
            className="client-content-frame"
            data-library-preview={canOverlayDetails ? 'true' : undefined}
          >
            <ResizablePanelGroup
              id="content-layout"
              orientation="horizontal"
              elementRef={contentGroupElement}
              className="client-content-panels"
              onLayoutChange={(layout) => {
                const collapsed = (layout.details ?? 0) === 0;
                if (!hasSummary && collapsed === detailsCollapsed) return;
                const width = contentGroupElement.current?.getBoundingClientRect().width ?? 0;
                if (width <= 0) return;
                // Match the measured fit at whole-pixel precision; split percentages are rounded.
                // Apply it with the split so the next observer notification cannot shift the column again.
                if (hasSummary && layout.content !== undefined)
                  updateEnvironmentFit((width * layout.content) / 100);
                if (collapsed !== detailsCollapsed) setDetailsCollapsed(collapsed);
              }}
              onLayoutChanged={(layout, meta) => {
                const groupWidth = contentGroupElement.current?.getBoundingClientRect().width ?? 0;
                if (
                  meta.isUserInteraction &&
                  dockOpen &&
                  groupWidth >= SESSION_DOCK_MIN_WIDTH &&
                  (layout.details ?? 0) > 0
                )
                  dockWidth.current = (groupWidth * layout.details!) / 100;
                if (
                  meta.isUserInteraction &&
                  rightSidebarOpen &&
                  (layout.details ?? 0) === 0 &&
                  groupWidth >= SESSION_DOCK_MIN_WIDTH
                )
                  closeRightSidebar();
              }}
            >
              <ResizablePanel
                id="content"
                inert={canOverlayDetails && detailsOverlay}
                {...contentSizing}
                data-native-browser-layout={JSON.stringify(contentSizing)}
                style={{ overflow: 'hidden' }}
              >
                <div
                  ref={mainPanelElement}
                  className="client-main-panel"
                  style={
                    hasSummary
                      ? ({ '--environment-width': `${SESSION_SUMMARY_WIDTH}px` } as CSSProperties)
                      : undefined
                  }
                  data-header-overlay={headerOverlay || undefined}
                  data-environment-mode={hasSummary ? environmentMode : undefined}
                >
                  {showSessionHeader &&
                    (headerInWindow
                      ? sessionHeaderHost &&
                        !props.covered &&
                        createPortal(sessionHeader, sessionHeaderHost)
                      : sessionHeader)}
                  <main
                    className={
                      preparingConversation
                        ? 'new-conversation-page'
                        : props.scheduledTasks
                          ? 'scheduled-tasks-page'
                          : props.outputLibraryPage
                            ? 'output-library-page'
                            : props.pluginsPage
                              ? 'plugins-page'
                              : props.workbench
                                ? 'workbench-page'
                                : undefined
                    }
                  >
                    {props.notices}
                    <div className="session-body">
                      <div
                        className="session-view"
                        ref={setSessionViewElement}
                        data-presentation-pending={presentationPending || undefined}
                        aria-busy={awaitingPresentation || undefined}
                      >
                        {props.beforeConversation}
                        {standalonePage ??
                          (props.scheduledTasks ? (
                            <ScheduledTasks
                              {...props.scheduledTasks}
                              backLinkHost={scheduledBackLinkHost}
                            />
                          ) : props.workbench ? (
                            <Workbench workspaces={props.workspaces} onOpen={props.onOpen} />
                          ) : (
                            props.diagnosticView
                          ))}
                        <PrepareConversationLayout prepare={prepareConversationLayout} />
                        <section
                          className="history-panel"
                          style={{
                            display: historyVisible ? undefined : 'none',
                            ...presentationStyle,
                          }}
                          inert={presentationPending || undefined}
                          role={props.historyPanel ? 'tabpanel' : undefined}
                          id={props.historyPanel?.id}
                          aria-labelledby={props.historyPanel?.labelledBy}
                        >
                          <InitialConversationPresentationContext value={holdInitialPresentation}>
                            {historyVisible &&
                              (welcoming ? (
                                <NewConversationWelcome
                                  projectless={newConversationContext?.projectless?.selected}
                                />
                              ) : keepAlive ? null : (
                                <WebLinkContext.Provider value={props.onOpenMessageLink}>
                                  {conversation}
                                </WebLinkContext.Provider>
                              ))}
                            {keepAlive && (
                              <WebLinkContext.Provider value={props.onOpenMessageLink}>
                                <ConversationCache
                                  resumeContent={resumeConversation}
                                  admission={cacheAdmission}
                                  identity={props.readingKey}
                                  loading={props.loading}
                                  visible={historyVisible && !welcoming}
                                  cache={props.conversationCache!}
                                  presented={!awaitingPresentation}
                                  showViewportPreview={showViewportPreview}
                                  onViewportPreviewInvalid={() =>
                                    setInvalidViewportPreview(activation)
                                  }
                                >
                                  {conversation}
                                </ConversationCache>
                              </WebLinkContext.Provider>
                            )}
                          </InitialConversationPresentationContext>
                        </section>
                        {conversationPage && (
                          <footer
                            ref={footerElement}
                            className="conversation-footer"
                            style={presentationStyle}
                            inert={presentationPending || undefined}
                          >
                            <div className="bottom-controls">
                              {props.statusNotice}
                              {props.interaction && (
                                <div className="interaction-area">{props.interaction}</div>
                              )}
                              {props.composer ? (
                                <Composer
                                  {...props.composer}
                                  onNewConversation={
                                    props.covered || props.busy || props.mutationBusy
                                      ? undefined
                                      : navigation.actions.newSession
                                  }
                                  hideContextWhenUnavailable={!!props.newConversation}
                                  scopeKey={props.composer.scopeKey ?? props.readingKey}
                                  promptHidden={promptHidden}
                                  inputRef={composerInput}
                                  context={
                                    <>
                                      {props.composer.context}
                                      {newConversationContext && (
                                        <NewConversationContext {...newConversationContext} />
                                      )}
                                    </>
                                  }
                                />
                              ) : (
                                props.readOnlyReason && (
                                  <p className="hint" role="status">
                                    {props.readOnlyReason}
                                  </p>
                                )
                              )}
                            </div>
                          </footer>
                        )}
                        {presentationPending && (
                          <div
                            className="conversation-loading"
                            role="status"
                            aria-label="正在加载聊天"
                          >
                            <Spinner aria-hidden="true" size={16} />
                          </div>
                        )}
                        <div
                          ref={scrollbarProbe}
                          className="conversation-scrollbar-probe"
                          aria-hidden="true"
                        />
                      </div>
                    </div>
                  </main>
                  {typeof environmentInformation === 'function'
                    ? environmentInformation(
                        changesAvailable &&
                          !props.covered &&
                          !props.loading &&
                          props.fileChangesContent
                          ? () => openToolPanel('changes')
                          : undefined,
                        environmentMode === 'docked' ? (
                          <RightSidebarCloseButton
                            label="关闭会话摘要"
                            onClose={() => {
                              setEnvironmentPreference('closed');
                              focusControlAfterCommit(environmentToggle);
                            }}
                          />
                        ) : undefined,
                      )
                    : environmentInformation}
                </div>
              </ResizablePanel>
              <ResizableHandle
                key={rightSidebarOpen ? 'details-open' : 'details-closed'}
                id="details-resize"
                aria-label="会话详情栏宽度"
                className="collapsible-sidebar-handle"
                data-open={rightSidebarOpen ? 'true' : 'false'}
                disabled={!rightSidebarOpen}
                disableDoubleClick
              />
              <ResizablePanel
                id="details"
                className="collapsible-sidebar-viewport"
                style={{ overflow: 'hidden' }}
                panelRef={detailsPanel}
                disabled={!rightSidebarOpen}
                {...detailsSizing}
                data-native-browser-layout={JSON.stringify(detailsSizing)}
                collapsedSize="0px"
                defaultSize="0px"
              >
                <div
                  className="collapsible-sidebar-content"
                  style={{
                    minWidth: canOverlayDetails
                      ? 'min(300px, 100cqi)'
                      : `${RIGHT_SIDEBAR_MIN_WIDTH}px`,
                  }}
                  aria-hidden={!rightSidebarOpen && !closingTabsVisible}
                  inert={!rightSidebarOpen && !closingTabsVisible}
                >
                  {hasTabs && (
                    <ResizablePanelGroup
                      orientation="vertical"
                      className="session-dock-panels"
                      data-session-dock={dockArrangement}
                      defaultLayout={defaultDockLayout}
                      groupRef={dockGroup}
                      hidden={hostDetailsOpen || (!dockLayers.length && !closingTabsVisible)}
                      disabled={!dockOpen || !!props.covered || !!props.loading}
                    >
                      {dockOrder.map((layer, index) => {
                        const allocated =
                          layer === 'trajectory'
                            ? trajectoryDocked
                            : layer !== 'tabs' || tabsDocked || !hasOpenTool;
                        const content =
                          layer === 'tabs' ? (
                            <SessionTabs
                              key={tabsScopeKey}
                              model={tabModel}
                              workspace={
                                props.workspaceTab
                                  ? {
                                      render: props.workspaceTab.render,
                                      onClose: props.workspaceTab.onClose,
                                    }
                                  : undefined
                              }
                              visible={
                                tabsVisible &&
                                (tabReaders.current.ready || exactChildActive) &&
                                !props.covered &&
                                !hostDetailsOpen
                              }
                              retainSelectedFile={
                                tabsDocked &&
                                tabReaders.current.ready &&
                                !props.covered &&
                                !hostDetailsOpen
                              }
                              present={tabsPresented}
                              renderBrowser={props.renderBrowser}
                              renderChildSession={props.renderChildSession}
                              childConversationCache={props.childConversationCache}
                              renderShell={props.renderShell}
                              renderFile={props.renderFile}
                              onChildSessionChange={props.onChildSessionChange}
                              onClose={closeBrowserPanel}
                            />
                          ) : layer === 'trajectory' ? (
                            <aside
                              id="session-trajectory-panel"
                              className="right-sidebar"
                              aria-label="执行轨迹面板"
                              hidden={!trajectoryVisible && !showTrajectoryPreview}
                              inert={props.trajectoryPreview || undefined}
                            >
                              {props.renderTrajectory?.({
                                visible: trajectoryVisible,
                                closeButton: (
                                  <RightSidebarCloseButton
                                    label="关闭执行轨迹"
                                    onClose={() => closeToolPanel('trajectory')}
                                  />
                                ),
                              })}
                            </aside>
                          ) : toolPanelVisible || showChangesPreview ? (
                            <aside
                              id="session-changes-panel"
                              className="right-sidebar"
                              aria-label="变更"
                            >
                              {typeof props.fileChangesContent !== 'function' && (
                                <header className="right-sidebar-heading session-dock-heading">
                                  <SessionDockTitle kind="changes" />
                                  {changesCloseButton}
                                </header>
                              )}
                              <div className="session-changes-content">
                                {typeof props.fileChangesContent === 'function'
                                  ? props.fileChangesContent(changesCloseButton)
                                  : (props.fileChangesContent ?? (
                                      <FileChanges
                                        messages={fileChanges ?? []}
                                        openFile={props.actions.openFile}
                                      />
                                    ))}
                              </div>
                            </aside>
                          ) : null;
                        return (
                          <Fragment key={layer}>
                            {index > 0 && allocated && dockPaneCount > 1 && (
                              <ResizableHandle
                                className="session-dock-separator"
                                aria-label={
                                  layer === 'tabs'
                                    ? '调整浏览面板高度'
                                    : layer === 'changes'
                                      ? '调整变更面板高度'
                                      : '调整执行轨迹面板高度'
                                }
                                disableDoubleClick
                              />
                            )}
                            <ResizablePanel
                              id={`session-dock-${layer}`}
                              defaultSize={`${defaultDockLayout[`session-dock-${layer}`]}%`}
                              minSize={allocated ? '18%' : '0%'}
                              maxSize={allocated ? '100%' : '0%'}
                              disabled={!allocated}
                              style={{ overflow: 'hidden' }}
                            >
                              {content}
                            </ResizablePanel>
                          </Fragment>
                        );
                      })}
                    </ResizablePanelGroup>
                  )}
                  {rightSidebarPanel}
                </div>
              </ResizablePanel>
            </ResizablePanelGroup>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
      {props.overlays}
    </div>
  );
}
