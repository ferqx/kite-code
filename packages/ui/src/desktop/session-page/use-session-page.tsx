import { AiNetworkIcon, FileDiffIcon, ListIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ComponentProps, CSSProperties } from 'react';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { BrowserTasksContext, useBrowserTasks } from '../BrowserTaskCard';
import { Composer } from '../Composer';
import { Conversation } from '../Conversation';
import { ConversationCache, type ConversationCacheAdmission } from '../ConversationCache';
import { ClipboardWriteContext } from '../clipboard';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../components/ui/resizable';
import { NativeScrollbars } from '../components/ui/scroll-area';
import { Spinner } from '../components/ui/spinner';
import { FileChanges } from '../FileChanges';
import { useTranslation } from '../i18n';
import { WebLinkContext } from '../MessageContent';
import { NewConversationContext, NewConversationWelcome } from '../NewConversation';
import {
  RIGHT_SIDEBAR_FORM_DEFAULT_WIDTH,
  RIGHT_SIDEBAR_MIN_WIDTH,
  RightSidebar,
  RightSidebarCloseButton,
  SessionDockTitle,
} from '../RightSidebar';
import { ReadingStateCache } from '../reading-state';
import { ScheduledTasks } from '../ScheduledTasks';
import { SessionTabs } from '../SessionTabs';
import { SessionTitleMenu } from '../Sidebar';
import { UtilityBackLink } from '../UtilityBackLink';
import { Button } from '../ui';
import { Workbench } from '../Workbench';
import {
  composerInFooter,
  InitialConversationPresentationContext,
  MemoizedSidebar,
  NAVIGATION_MAX_WIDTH,
  NAVIGATION_MIN_WIDTH,
  NAVIGATION_WIDTH_STORAGE_KEY,
  NavigationPanel,
  NavigationSidebarToggleIcon,
  PrepareConversationLayout,
  resumeConversation,
  SESSION_DOCK_MIN_WIDTH,
  SESSION_SUMMARY_WIDTH,
  sessionHeaderLabel,
  setLayoutSize,
  useNavigationCallbacks,
} from './shared';
import type { useSessionLayout } from './use-session-layout';

// Keep each retained conversation under its own tab inventory. A switch to
// another session must not remove the first session's card from its paused tree.
function SessionConversation({
  browserTasks,
  ...props
}: ComponentProps<typeof Conversation> & { browserTasks: ReturnType<typeof useBrowserTasks> }) {
  return (
    <BrowserTasksContext value={browserTasks}>
      <Conversation {...props} />
    </BrowserTasksContext>
  );
}

export function useSessionPage(
  sessionLayout: ReturnType<typeof useSessionLayout>,
  recordPresentation: (visible: boolean) => void,
) {
  const uiText = useTranslation('activity');

  const copy = useTranslation('common');

  const {
    props,
    hostDetailsOpen,
    activeDock,
    closeToolPanel,
    rightSidebarOpen,
    tabsOpen,
    detailClose,
    changeTabsOpen,
    focusControlAfterCommit,
    tabsToggle,
    collapseDetails,
    focusComposerAfterCommit,
    sidebarOpen,
    setSidebarOpen,
    conversationPage,
    preparingConversation,
    welcoming,
    environmentMode,
    standalonePage,
    mainPanelElement,
    headerElement,
    footerElement,
    messages,
    tabsDocked,
    canShowDetails,
    dockFits,
    hasSummary,
    measureSummaryDock,
    summaryDockReserved,
    environmentToggle,
    environmentVisible,
    setEnvironmentPreference,
    changesAvailable,
    changesToggle,
    workspaceChangesVisible,
    changesDocked,
    openToolPanel,
    trajectoryAvailable,
    trajectoryToggle,
    trajectoryDocked,
    toolPanelVisible,
    hasTabs,
    tabModel,
    pendingEmptyBrowser,
    tabsScopeKey,
    panelGroupElement,
    navigationAnimating,
    stopNavigationAnimationOnResize,
    navigationWidth,
    navigationPanel,
    navigationSizing,
    workspaceSizing,
    canOverlayDetails,
    contentGroupElement,
    detailsCollapsed,
    updateEnvironmentFit,
    setDetailsCollapsed,
    dockOpen,
    dockWidth,
    detailsOverlay,
    contentSizing,
    setSessionViewElement,
    newConversationContext,
    composerInput,
    scrollbarProbe,
    environmentInformation,
    detailsPanel,
    detailsSizing,
    closingTabsVisible,
    dockArrangement,
    defaultDockLayout,
    dockGroup,
    dockLayers,
    dockOrder,
    hasOpenTool,
    tabsVisible,
    tabReaders,
    exactChildActive,
    tabsPresented,
    trajectoryVisible,
    showTrajectoryPreview,
    showChangesPreview,
    fileChanges,
    dockPaneCount,
  } = sessionLayout;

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
        if (tabsOpen && props.beforeFileLeave?.() === false) return;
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
    props.beforeFileLeave,
    detailClose,
    tabsToggle,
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
      aria-label={sidebarOpen ? copy('collapse') : copy('expand')}
      title={sidebarOpen ? copy('collapse') : copy('expand')}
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
            <path
              fill="var(--kite-wing)"
              d="M0 0.68Q0 0 0.68 0L9.32 0Q10 0 9.605 0.553L0.395 13.447Q0 14 0 13.32Z"
            />
            <path d="M16.605 0.553Q17 0 17.68 0L23.32 0Q24 0 23.605 0.553L14.395 13.447Q14 14 13.32 14L7.68 14Q7 14 7.395 13.447ZM0 14.68Q0 14 0.68 14L6.32 14Q7 14 6.61 14.557L0.39 23.443Q0 24 0 23.32Z" />
            <path
              fill="var(--kite-fold)"
              d="M10.377 14.566Q10 14 10.68 14L17.32 14Q18 14 18.377 14.566L23.623 22.434Q24 23 23.32 23L16.68 23Q16 23 15.623 22.434Z"
            />
          </svg>
          Kite
        </strong>
      </header>
      <aside className="sidebar" aria-label={uiText('projectsAndChats')}>
        <MemoizedSidebar
          workspaces={props.workspaces}
          paging={props.sidebarPaging}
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
    if (!tabsOpen || (reason !== 'last-tab' && props.beforeFileLeave?.() === false)) return;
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
    const candidate =
      (props.loading || props.retainedPresentation) && props.conversationCache
        ? cacheAdmission.current?.(props.readingKey, props.conversationCache)
        : false;
    const cached = props.retainedPresentation && candidate;
    return {
      candidateRevision: candidate === true ? props.conversationCache?.revision : undefined,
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
  // A version check may arrive after the cache host has already reattached
  // the target. Admission must come from before attachment, never the active tree.
  const verifiedReturn =
    activation.candidateRevision !== undefined &&
    activation.candidateRevision === props.conversationCache?.revision &&
    props.retainedPresentation === true;
  if (verifiedReturn && !presentation.ready)
    setPresentation({ activation, ready: true, holdExpired: false });
  const [invalidViewportPreview, setInvalidViewportPreview] = useState<typeof activation>();
  const presentationGuard = useRef({ activation, admitted: false, ready: false });
  const canPresent = !props.loading && !props.initialPresentationPending;
  const presentationHold =
    presentationIdentity &&
    canPresent &&
    !props.retainedPresentation &&
    !presentation.ready &&
    !presentation.holdExpired
      ? props.initialPresentationHold
      : undefined;
  useEffect(() => {
    if (!presentationHold) return;
    const frame = requestAnimationFrame(() => {
      if (presentationGuard.current.activation !== activation || presentationGuard.current.ready)
        return;
      setPresentation((previous) =>
        previous?.activation === activation && previous.ready
          ? previous
          : { activation, ready: false, holdExpired: true },
      );
    });
    return () => cancelAnimationFrame(frame);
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
  useLayoutEffect(() => {
    recordPresentation(historyVisible && !welcoming && !presentationPending);
  });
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
  const pluginBackLink = props.pluginsPage ? props.pluginBackLink : undefined;
  const showSessionHeader =
    !!pluginBackLink || (!standalonePage && (!preparingConversation || !!props.sidebarSelected));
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
  }, [
    footerElement,
    headerElement,
    historyVisible,
    prepareConversationLayout,
    alignSummaryToComposer,
  ]);
  const keepAlive = !!props.conversationCache && typeof document !== 'undefined';
  const browserTasks = useBrowserTasks(
    tabModel,
    hasTabs && !props.covered && !props.loading && !tabModel.restoring && !tabModel.restoreIssue,
    () => {
      detailClose.current?.();
      changeTabsOpen(true);
    },
    props.tabsScopeKey ?? props.readingKey,
    messages,
    tabsPresented,
    props.browserResult,
  );
  const conversation = (
    <SessionConversation
      key={props.readingKey}
      browserTasks={browserTasks}
      messages={messages}
      renderMessage={props.renderMessage}
      renderMessageContent={props.renderMessageContent}
      renderTurnDiff={props.renderTurnDiff}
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
      deferredTools={props.deferredTools}
      pendingTraceToolTurns={props.pendingTraceToolTurns}
      openingInputIds={props.openingInputIds}
      followInputId={props.followInputId}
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
                  ? uiText('noMessages')
                  : props.workspaces.length
                    ? uiText('selectAChat')
                    : uiText('noChatsAvailable'),
                detail: props.selected
                  ? uiText('noHistoryToDisplayInThisChat')
                  : uiText('selectAChatFromTheProjectList'),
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
  const tabToolsWidthHint = dockFits ? undefined : uiText('widenTheWindowOrCollapseTheSidebar');
  const changesCloseButton = (
    <RightSidebarCloseButton
      label={uiText('closeChanges')}
      onClose={() => closeToolPanel('changes')}
    />
  );
  const toolsInBrowser = props.browserStartTools && props.renderBrowser;
  const toolButtons = (
    <>
      {changesAvailable && (
        <Button
          ref={changesToggle}
          type="button"
          className="ghost session-tool-toggle"
          size={toolsInBrowser ? 'sm' : 'icon-sm'}
          aria-label={uiText('changes')}
          title={tabToolsWidthHint ?? uiText('changes')}
          aria-expanded={toolsInBrowser ? undefined : workspaceChangesVisible}
          aria-controls={toolsInBrowser ? undefined : 'session-changes-panel'}
          disabled={props.loading}
          onClick={() => {
            if (changesDocked && !hostDetailsOpen) closeToolPanel('changes');
            else openToolPanel('changes');
          }}
        >
          <HugeiconsIcon icon={FileDiffIcon} aria-hidden="true" />
          {toolsInBrowser && <span>{uiText('changes')}</span>}
        </Button>
      )}
      {trajectoryAvailable && (
        <Button
          ref={trajectoryToggle}
          type="button"
          className="ghost session-tool-toggle"
          size={toolsInBrowser ? 'sm' : 'icon-sm'}
          aria-label={uiText('executionTrace')}
          title={tabToolsWidthHint ?? uiText('executionTrace')}
          aria-expanded={toolsInBrowser ? undefined : trajectoryDocked && toolPanelVisible}
          aria-controls={toolsInBrowser ? undefined : 'session-trajectory-panel'}
          disabled={props.loading}
          onClick={() => {
            if (trajectoryDocked && !hostDetailsOpen) closeToolPanel('trajectory');
            else openToolPanel('trajectory');
          }}
        >
          <HugeiconsIcon icon={AiNetworkIcon} aria-hidden="true" />
          {toolsInBrowser && <span>{uiText('executionTrace')}</span>}
        </Button>
      )}
    </>
  );
  // The directory may publish the first turn before its selection finishes.
  const titleSessionId =
    props.sidebarSelected ?? (preparingConversation ? undefined : props.selected);
  const titleWorkspace = useMemo(
    () =>
      conversationPage && titleSessionId
        ? props.workspaces.find(
            (workspace) =>
              workspace.state === 'loaded' &&
              workspace.sessions.some((session) => session.sessionId === titleSessionId),
          )
        : undefined,
    [conversationPage, titleSessionId, props.workspaces],
  );
  const titleSession = titleWorkspace?.sessions.find(
    (session) => session.sessionId === titleSessionId,
  );
  const titleLabel =
    headerSessionLabel === props.sessionLabel ? (
      <strong>{props.sessionLabel}</strong>
    ) : (
      <strong>
        <span aria-hidden="true">{headerSessionLabel}</span>
        <span className="sr-only">{props.sessionLabel}</span>
      </strong>
    );
  const sessionHeader = (
    // biome-ignore lint/a11y/noStaticElementInteractions: Desktop uses the header surface for native window dragging.
    <header
      ref={headerInWindow ? undefined : headerElement}
      className="session-header"
      inert={props.holdingPrevious || undefined}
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
          {pluginBackLink ? (
            <UtilityBackLink {...pluginBackLink} href="#plugin-directory" />
          ) : props.scheduledTasks ? null : props.workbench ? (
            <strong>{copy('workbench')}</strong>
          ) : titleSession && !titleSession.pendingFirstSend ? (
            <SessionTitleMenu
              key={titleSession.sessionId}
              session={titleSession}
              projectless={titleWorkspace?.projectless}
              actions={navigation.actions}
            >
              {titleLabel}
            </SessionTitleMenu>
          ) : (
            titleLabel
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
          aria-label={environmentVisible ? uiText('hideChatSummary') : uiText('showChatSummary')}
          title={environmentVisible ? uiText('hideChatSummary') : uiText('showChatSummary')}
          onClick={() => setEnvironmentPreference(environmentVisible ? 'closed' : 'open')}
        >
          <HugeiconsIcon icon={ListIcon} />
        </Button>
      )}
      {!toolsInBrowser && toolButtons}
      {hasTabs && (
        <Button
          ref={tabsToggle}
          className="ghost session-tool-toggle session-tabs-toggle"
          aria-expanded={tabsExpanded}
          size="icon-sm"
          aria-label={uiText('browser')}
          title={
            dockFits
              ? tabsExpanded
                ? uiText('collapseBrowserPanel')
                : uiText('expandBrowserPanel')
              : uiText('sessionPageWidenTheWindowOrCollapseTheSidebar')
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
          <NavigationSidebarToggleIcon side="right" expanded={tabsExpanded} />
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
        style={
          {
            '--navigation-width': `${navigationWidth.current}px`,
            ...(props.covered ? { opacity: 0, pointerEvents: 'none' } : {}),
          } as CSSProperties
        }
        onLayoutChanged={(layout, meta) => {
          if (!meta.isUserInteraction || !sidebarOpen) return;
          const groupWidth = Array.from(
            panelGroupElement.current?.querySelectorAll<HTMLElement>(':scope > [data-panel]') ?? [],
          ).reduce((width, panel) => width + panel.offsetWidth, 0);
          const width = Math.round(((layout.navigation ?? 0) / 100) * groupWidth);
          if (width < NAVIGATION_MIN_WIDTH || width > NAVIGATION_MAX_WIDTH) return;
          navigationWidth.current = width;
          panelGroupElement.current?.style.setProperty('--navigation-width', `${width}px`);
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
          aria-label={uiText('projectSidebarWidth')}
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
            inert={props.holdingPrevious || undefined}
            data-library-preview={canOverlayDetails ? 'true' : undefined}
          >
            <ResizablePanelGroup
              id="content-layout"
              orientation="horizontal"
              elementRef={contentGroupElement}
              className="client-content-panels"
              data-stable-pixel-split={hasTabs ? '' : undefined}
              onLayoutChange={(layout) => {
                const collapsed = (layout.details ?? 0) === 0;
                if (!measureSummaryDock && collapsed === detailsCollapsed) return;
                const width = contentGroupElement.current?.getBoundingClientRect().width ?? 0;
                if (width <= 0) return;
                // Match the measured fit at whole-pixel precision; split percentages are rounded.
                // Apply it with the split so the next observer notification cannot shift the column again.
                if (measureSummaryDock && layout.content !== undefined)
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
                    measureSummaryDock
                      ? ({ '--environment-width': `${SESSION_SUMMARY_WIDTH}px` } as CSSProperties)
                      : undefined
                  }
                  data-header-overlay={headerOverlay || undefined}
                  data-summary-dock-reserved={summaryDockReserved || undefined}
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
                        {standalonePage != null ? (
                          <ClipboardWriteContext.Provider value={props.writeClipboardText}>
                            {standalonePage}
                          </ClipboardWriteContext.Provider>
                        ) : props.scheduledTasks ? (
                          <ScheduledTasks
                            {...props.scheduledTasks}
                            backLinkHost={scheduledBackLinkHost}
                          />
                        ) : props.workbench ? (
                          <Workbench workspaces={props.workspaces} onOpen={props.onOpen} />
                        ) : (
                          props.diagnosticView
                        )}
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
                            aria-label={uiText('loadingChat')}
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
                            label={uiText('closeChatSummary')}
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
                aria-label={uiText('chatDetailsPanelWidth')}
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
                              renderBrowser={
                                !toolsInBrowser
                                  ? props.renderBrowser
                                  : (page) =>
                                      toolsInBrowser({
                                        ...page,
                                        newTabTools:
                                          page.visible && (changesAvailable || trajectoryAvailable)
                                            ? toolButtons
                                            : undefined,
                                      })
                              }
                              renderTool={(kind, visible) => {
                                if (kind === 'computer')
                                  return visible ? props.computerPreview?.content : null;
                                if (kind === 'trajectory')
                                  return props.renderTrajectory?.({ visible, closeButton: null });
                                if (!visible && !props.fileChangesPreview) return null;
                                return (
                                  <div className="session-changes-content">
                                    {typeof props.fileChangesContent === 'function'
                                      ? props.fileChangesContent(null, sessionLayout.changeRequest)
                                      : props.fileChangesContent}
                                  </div>
                                );
                              }}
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
                              aria-label={uiText('executionTracePanel')}
                              hidden={!trajectoryVisible && !showTrajectoryPreview}
                              inert={props.trajectoryPreview || undefined}
                            >
                              {props.renderTrajectory?.({
                                visible: trajectoryVisible,
                                closeButton: (
                                  <RightSidebarCloseButton
                                    label={uiText('closeExecutionTrace')}
                                    onClose={() => closeToolPanel('trajectory')}
                                  />
                                ),
                              })}
                            </aside>
                          ) : toolPanelVisible || showChangesPreview ? (
                            <aside
                              id="session-changes-panel"
                              className="right-sidebar"
                              aria-label={uiText('changes')}
                            >
                              {typeof props.fileChangesContent !== 'function' && (
                                <header className="right-sidebar-heading session-dock-heading">
                                  <SessionDockTitle kind="changes" />
                                  {changesCloseButton}
                                </header>
                              )}
                              <div className="session-changes-content">
                                {typeof props.fileChangesContent === 'function'
                                  ? props.fileChangesContent(
                                      changesCloseButton,
                                      sessionLayout.changeRequest,
                                    )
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
                                    ? uiText('resizeBrowserPanelHeight')
                                    : layer === 'changes'
                                      ? uiText('resizeChangesPanelHeight')
                                      : uiText('resizeTracePanelHeight')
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
