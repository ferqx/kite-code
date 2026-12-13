import { createContext, useCallback } from 'react';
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
function SessionPageContent(...args: Parameters<typeof useSessionLayout>) {
  const sessionLayout = useSessionLayout(...args);
  useDockEffects(sessionLayout);
  const { openToolPanel } = sessionLayout;
  const open = useCallback((path: string) => openToolPanel('changes', path), [openToolPanel]);
  const page = useSessionPage(sessionLayout);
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
