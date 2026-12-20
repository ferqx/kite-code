import { useEffect, useLayoutEffect, useRef } from 'react';
import { setLayoutSize } from './shared';
import type { useSessionLayout } from './use-session-layout';

export function useDockEffects(sessionLayout: ReturnType<typeof useSessionLayout>) {
  const {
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
  } = sessionLayout;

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
  }, [initialWideDockSized, dockWidth, wideTool, activeChanges, prepareWideDock, expandDetails]);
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
    detailClose,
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
    childTabOpener,
    detailClose,
    props.childTabRequest,
    hasTabs,
    tabsScopeKey,
    props.loading,
    childReadingReady,
    changeTabsOpen,
    tabModel.restoring,
    tabModel.restoreIssue,
  ]);
  const handledComputer = useRef<string | undefined>(undefined);
  const preview = props.computerPreview;
  useLayoutEffect(() => {
    if (!preview || !tabsScopeKey || !hasTabs || tabModel.restoring || tabModel.restoreIssue)
      return;
    const key = JSON.stringify([tabsScopeKey, preview.id, preview.title]);
    if (handledComputer.current === key || !tabModel.openComputer(preview.title)) return;
    handledComputer.current = key;
    detailClose.current?.();
    changeTabsOpen(true);
  }, [tabsScopeKey, hasTabs, preview, tabModel, detailClose, changeTabsOpen]);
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
    detailClose,
    shellTabOpener,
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
    [detailsPanelFrame, navigationPanelFrame],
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
  }, [
    detailsPanel,
    detailsScope,
    tabsScopeKey,
    detailsPending,
    rightSidebarOpen,
    closingTabsVisible,
    settleDetails,
  ]);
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
    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.width;
      if (next === undefined || next === width) return;
      width = next;
      if (currentTabsScope.current !== tabsScopeKey) return;
      // The splitter already resizes an open, unmodified tab dock. Only
      // reconcile an explicit saved width, a tool allocation or a collapse.
      if (
        dockWidth.current !== undefined ||
        wideTool ||
        activeChanges ||
        detailsPanel.current?.isCollapsed()
      )
        expandDetails();
    });
    observer.observe(group);
    return () => observer.disconnect();
  }, [
    contentGroupElement,
    directDetails,
    currentTabsScope,
    tabsScopeKey,
    rightSidebarOpen,
    expandDetails,
    collapseDetails,
    dockWidth,
    wideTool,
    activeChanges,
    detailsPanel,
  ]);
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
  }, [navigationPanel, navigationWidth, panelGroupElement, sidebarOpen]);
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
  }, [scrollbarProbe, sessionViewElement]);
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
  }, [mainPanelElement, sessionViewElement, hasSummary, environmentMode, updateEnvironmentFit]);
  useLayoutEffect(() => {
    const previouslyFit = previousEnvironmentFits.current;
    const previousMode = previousEnvironmentMode.current;
    previousEnvironmentFits.current = environmentFits;
    previousEnvironmentMode.current = environmentMode;
    if (!previouslyFit || environmentFits || previousMode !== 'docked') return;
    // Restore automatic docking when enough space becomes available again.
    setEnvironmentPreference('default');
  }, [
    previousEnvironmentFits,
    previousEnvironmentMode,
    environmentFits,
    environmentMode,
    setEnvironmentPreference,
  ]);
}
