import { createContext, useCallback, useLayoutEffect, useRef } from 'react';
import { NativeScrollbars } from './components/ui/scroll-area';
import { useSessionTabs } from './SessionTabs';
import type { SessionPageProps } from './session-page/shared';
import { useDockEffects } from './session-page/use-dock-effects';
import { useSessionLayout } from './session-page/use-session-layout';
import { useSessionPage } from './session-page/use-session-page';

export const OpenWorkspaceChangeContext = createContext<((path: string) => void) | undefined>(
  undefined,
);

/** The single production conversation page for both hosts. No host/protocol imports. */
function SessionPageContent({
  recordPresentation,
  ...props
}: Parameters<typeof useSessionLayout>[0] & { recordPresentation: (visible: boolean) => void }) {
  const sessionLayout = useSessionLayout(props);
  useDockEffects(sessionLayout);
  const { openToolPanel } = sessionLayout;
  const open = useCallback((path: string) => openToolPanel('changes', path), [openToolPanel]);
  const page = useSessionPage(sessionLayout, recordPresentation);
  return (
    <OpenWorkspaceChangeContext value={sessionLayout.changesAvailable ? open : undefined}>
      {page}
    </OpenWorkspaceChangeContext>
  );
}

export {
  InitialConversationPresentationContext,
  NAVIGATION_MIN_WIDTH,
  type SessionPageProps,
} from './session-page/shared';

// Keep one committed page visible while the host verifies a changed target.
// Never carry it across a cache reset or let its controls act on the new selection.
function useSessionHandoff(incoming: SessionPageProps) {
  const previous = useRef<SessionPageProps | undefined>(undefined);
  const pending = useRef<string | undefined>(undefined);
  const source = previous.current;
  const cache = source?.conversationCache;
  const sameScope =
    !!cache &&
    cache.scope === incoming.conversationCache?.scope &&
    cache.revision === incoming.conversationCache.revision;
  const holding = !!(
    source &&
    sameScope &&
    incoming.waitForCachedHistory &&
    !incoming.retainedPresentation &&
    // A → B → A can reselect the displayed page before either request settles.
    (pending.current !== undefined || incoming.readingKey !== source.readingKey) &&
    incoming.selected &&
    !incoming.covered
  );
  const returning =
    !holding &&
    sameScope &&
    pending.current === incoming.readingKey &&
    !incoming.loading &&
    !incoming.initialPresentationPending;
  useLayoutEffect(() => {
    pending.current = holding ? incoming.readingKey : undefined;
  });
  // A verified cached tree can already be on screen while the host still has
  // zero new messages. Only retain it when the page actually admitted it.
  const recordPresentation = (visible: boolean) => {
    if (!holding)
      previous.current =
        visible &&
        incoming.selected &&
        incoming.conversationCache &&
        (incoming.messages.length || incoming.retainedPresentation) &&
        !incoming.covered
          ? incoming
          : undefined;
  };
  const props: SessionPageProps =
    holding && source && cache
      ? {
          ...source,
          workspaces: incoming.workspaces,
          sidebarSelected: incoming.selected,
          onOpen: incoming.onOpen,
          onExpand: incoming.onExpand,
          actions: incoming.actions,
          sidebarPaging: incoming.sidebarPaging,
          sessionSearch: incoming.sessionSearch,
          onConversationPresented: undefined,
          conversationCache: {
            ...cache,
            readActive: false,
            timerActive: false,
            interactive: false,
            restoreInteractive: false,
          },
          childConversationCache: source.childConversationCache && {
            ...source.childConversationCache,
            readActive: () => false,
            interactive: false,
            restoreInteractive: false,
          },
        }
      : returning
        ? { ...incoming, retainedPresentation: true }
        : incoming;

  return { props, holding, recordPresentation };
}

/** Keep tab-scope reconciliation outside the retained page's expensive render. */
export function SessionPage(incoming: SessionPageProps) {
  const { props, holding, recordPresentation } = useSessionHandoff(incoming);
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
    props.beforeFileLeave,
  );
  return (
    <NativeScrollbars enabled={!props.workbench && !props.scheduledTasks}>
      <SessionPageContent
        {...props}
        detailPanel={props.hideSessionPanels ? undefined : props.detailPanel}
        environmentInformation={props.hideSessionPanels ? undefined : props.environmentInformation}
        recordPresentation={recordPresentation}
        holdingPrevious={holding}
        hasTabs={hasTabs}
        tabModel={tabModel}
      />
    </NativeScrollbars>
  );
}
