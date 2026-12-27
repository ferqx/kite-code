import type { WorkbenchOptions, WorkspaceSummary } from '@kite-ai/ui/desktop';
import { useEffect, useMemo, useState } from 'react';
import type { NativeDirectory } from '../native-bridge';
import { desktopDirectory } from '../native-presentation';
import { SIDEBAR_BATCH_LIMIT, sessionSidebarTerminalTurn } from '../native-session-sidebar-bridge';
import { projectSidebarPreferences } from '../native-turn-notifications';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { useDesktopState } from './use-desktop-state';

function projectCompleteDirectory(full: NativeDirectory, current: NativeDirectory) {
  const layout = current.sessionSidebar;
  const sidebar = new Map(layout?.entries.map((entry) => [entry.sessionId, entry]));
  const turns = current.readTurns ?? full.readTurns;
  const read = new Map(turns);
  const unread = new Set<string>();
  for (const session of full.sessions) {
    const entry = sidebar.get(session.id);
    const turn = sessionSidebarTerminalTurn(session.activity?.run);
    if (
      entry?.unread ||
      (turns && turn && read.get(session.id) !== turn && entry?.readTurn !== turn)
    )
      unread.add(session.id);
  }
  return projectSidebarPreferences(desktopDirectory(full), sidebar, unread);
}

export function useNativeWorkbench(
  desktop: ReturnType<typeof useDesktopState>,
  sidebarWorkspaces: readonly WorkspaceSummary[],
  change: ReturnType<typeof useDesktopNavigation>['changeWorkbenchSessions'],
  refreshDirectory: () => Promise<unknown>,
): WorkbenchOptions | undefined {
  const { bridge, directory, directoryObservation, state, primaryUtility, searchAvailable } =
    desktop;
  const active = primaryUtility === 'workbench';
  const generation = directoryObservation?.generation;
  const storeId = directory?.storeId;
  const scope = JSON.stringify([generation, storeId]);
  const paged = !!directory?.paging;
  const revision = directory?.paging?.revision;
  const available =
    searchAvailable &&
    !!generation &&
    !!directory?.sessionSidebar &&
    !state?.backgroundUnavailable &&
    !state?.callerUnavailable;
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{
    scope: string;
    full?: NativeDirectory;
    failed?: boolean;
  }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: A newer directory revision or an explicit retry invalidates the complete read.
  useEffect(() => {
    if (!active || !available || !paged || !generation || !storeId) return;
    let cancelled = false;
    const read = async () => {
      try {
        const value = await bridge.request({ method: 'directory.search', generation });
        if (cancelled) return;
        if (
          !value ||
          !('workspaces' in value) ||
          value.storeId !== storeId ||
          value.unavailable ||
          value.paging
        )
          throw Error('directory_unavailable');
        setResult({ scope, full: value });
      } catch {
        if (!cancelled)
          setResult((previous) => ({
            scope,
            failed: true,
            full: previous?.scope === scope ? previous.full : undefined,
          }));
      }
    };
    const timer = setTimeout(() => void read(), 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, available, bridge, generation, paged, revision, retry, scope, storeId]);
  const complete = result?.scope === scope ? result.full : undefined;
  const workspaces = useMemo(
    () =>
      active && paged && complete && directory
        ? projectCompleteDirectory(complete, directory)
        : sidebarWorkspaces,
    [active, complete, directory, paged, sidebarWorkspaces],
  );
  if (!active) return;
  const failed = !available || (paged && result?.scope === scope && !!result.failed);
  const loading = paged && !complete && !failed;
  return {
    scope,
    workspaces,
    sections: directory?.sessionSidebar?.sections ?? [],
    limit: SIDEBAR_BATCH_LIMIT,
    loading,
    failed,
    retry: () => {
      if (!available) void refreshDirectory();
      setRetry((current) => current + 1);
    },
    change:
      !failed && !loading && directory?.sessionSidebar?.revision !== undefined ? change : undefined,
  };
}
