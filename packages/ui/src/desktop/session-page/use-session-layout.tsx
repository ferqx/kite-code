import type { SyntheticEvent } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import type { ResizableGroupHandle } from '../components/ui/resizable';
import type { PromptEditorHandle } from '../PromptEditor';
import { RIGHT_SIDEBAR_MIN_WIDTH } from '../RightSidebar';
import type { SessionTabsModel } from '../SessionTabs';
import {
  CHANGES_DOCK_DEFAULT_MAX_WIDTH,
  CONVERSATION_INLINE_RESERVE,
  NAVIGATION_MAX_WIDTH,
  NAVIGATION_MIN_WIDTH,
  SESSION_CONTENT_MIN_WIDTH,
  SESSION_DOCK_MIN_WIDTH,
  SESSION_SUMMARY_WIDTH,
  type SessionPageProps,
  savedNavigationWidth,
  WIDE_DOCK_DEFAULT_FRACTION,
} from './shared';

export function useSessionLayout({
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
  const toolOpener = useRef(tabModel.openTool);
  toolOpener.current = tabModel.openTool;
  const toolsInTabs = !!props.browserStartTools && !!props.renderBrowser;
  const tabsOpen = tabModel.open === true && hasTabs;
  const changesAvailable = hasTabs && (fileChanges !== undefined || !!props.fileChangesContent);
  const changesTab = toolsInTabs && tabModel.active === 'changes' && changesAvailable;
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
  const retainTabsPane = !hasOpenTool || (tabModel.mountedTabs ?? tabModel.tabs).length > 0;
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
    const measure = (width = group.getBoundingClientRect().width) => {
      if (width <= 0) return; // A hidden window cannot establish its available space.
      const editor = canOverlayDetails && group.querySelector<HTMLElement>('#details');
      const overlay =
        !!editor &&
        group.ownerDocument.defaultView?.getComputedStyle(editor).position === 'absolute';
      if (overlay && group.querySelector('#content')?.contains(group.ownerDocument.activeElement)) {
        editor.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
      }
      setDetailsOverlay(overlay);
      // Outer window resizes may temporarily hide a manually sized rail,
      // but they never choose a replacement width for it.
      const requested = dockWidth.current;
      const required =
        requested === undefined
          ? SESSION_DOCK_MIN_WIDTH
          : Math.max(SESSION_DOCK_MIN_WIDTH, Math.round(requested) + SESSION_CONTENT_MIN_WIDTH);
      const fits = width >= required;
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
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      // The observer has already measured the group, so don't synchronously
      // force another layout just to compare its inline size to the fit limit.
      measure(entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width);
    });
    observer.observe(group, { box: 'border-box' });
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
    const width = Math.max(RIGHT_SIDEBAR_MIN_WIDTH, Math.min(Math.round(preferred), maxWidth));
    // The fit observer hides the rail rather than assigning it an interim width.
    if (available < width + SESSION_CONTENT_MIN_WIDTH) return true;
    // The committed split already presents the saved pixel width while the
    // library's percentages are catching up with the current group size.
    if (Math.abs(panel.getSize().inPixels - width) > 0.5) panel.resize(`${width}px`);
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
  const [requestedChange, setRequestedChange] = useState<{ scope?: string; path: string }>();
  const changeRequest =
    (changesDocked || changesTab) && requestedChange?.scope === tabsScopeKey
      ? requestedChange
      : undefined;
  useLayoutEffect(() => {
    if (requestedChange && !changeRequest) setRequestedChange(undefined);
  }, [requestedChange, changeRequest]);
  const openToolPanel = useCallback(
    (tool: 'changes' | 'trajectory', path?: string) => {
      if (toolsInTabs && !toolOpener.current(tool)) return;
      if (tool === 'changes') setRequestedChange(path ? { scope: tabsScopeKey, path } : undefined);
      if (toolsInTabs) changeTabsOpen(true);
      else setDockLayer(tool, true);
      detailClose.current?.();
    },
    [setDockLayer, tabsScopeKey, toolsInTabs, changeTabsOpen],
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
  const workspaceChangesVisible = changesTab
    ? tabsPresented && !props.loading
    : changesDocked && toolPanelVisible;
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
  return {
    onWorkspaceChangesVisibilityChange,
    workspaceChangesVisible,
    dockWidth,
    activeChanges,
    wideTool,
    initialWideDockSized,
    prepareWideDock,
    expandDetails,
    props,
    trajectoryAvailable,
    tabsScopeKey,
    openToolPanel,
    changeRequest,
    tabModel,
    hasTabs,
    detailClose,
    changeTabsOpen,
    childReadingReady,
    childTabOpener,
    shellTabOpener,
    navigationPanelFrame,
    detailsPanelFrame,
    detailsScope,
    detailsPending,
    settleDetails,
    rightSidebarOpen,
    closingTabsVisible,
    detailsPanel,
    directDetails,
    collapseDetails,
    contentGroupElement,
    currentTabsScope,
    panelGroupElement,
    sidebarOpen,
    navigationPanel,
    navigationWidth,
    scrollbarProbe,
    sessionViewElement,
    mainPanelElement,
    hasSummary,
    environmentMode,
    updateEnvironmentFit,
    previousEnvironmentFits,
    previousEnvironmentMode,
    environmentFits,
    setEnvironmentPreference,
    hostDetailsOpen,
    activeDock,
    closeToolPanel,
    tabsOpen,
    focusControlAfterCommit,
    tabsToggle,
    focusComposerAfterCommit,
    setSidebarOpen,
    conversationPage,
    preparingConversation,
    welcoming,
    standalonePage,
    headerElement,
    footerElement,
    messages,
    tabsDocked,
    canShowDetails,
    dockFits,
    environmentToggle,
    environmentVisible,
    changesAvailable,
    changesToggle,
    changesDocked,
    trajectoryToggle,
    trajectoryDocked,
    toolPanelVisible,
    pendingEmptyBrowser,
    navigationAnimating,
    stopNavigationAnimationOnResize,
    navigationSizing,
    workspaceSizing,
    canOverlayDetails,
    detailsCollapsed,
    setDetailsCollapsed,
    dockOpen,
    detailsOverlay,
    contentSizing,
    setSessionViewElement,
    newConversationContext,
    composerInput,
    environmentInformation,
    detailsSizing,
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
  };
}
