import type { PlanExecutionOutcome as Outcome } from '@kite-ai/ui/desktop';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { NativeBridge, NativeSelection } from './native-bridge';
import type { NativePlanProgress, NativePlanProgressResult } from './native-plan-progress-bridge';
import type { NativeRunFact } from './tool-messages-bridge';

type ReadProgress = (runId: string, history: boolean) => Promise<NativePlanProgressResult['plans']>;
type ActiveRun = { id: string; revision?: string };

export function useNativePlanProgress({
  bridge,
  generation,
  selection,
  historyEpoch,
  available,
  unconfirmed,
  activeRun,
  runs,
  finishedRunIds,
  waitingForReview,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  historyEpoch: number;
  available: boolean;
  unconfirmed: boolean;
  activeRun?: ActiveRun;
  runs?: readonly NativeRunFact[];
  finishedRunIds: readonly string[];
  waitingForReview: boolean;
}) {
  const storeId = selection?.storeId;
  const sessionId = selection?.session.id;
  const viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  const scope = sessionId && JSON.stringify([generation, storeId, sessionId]);
  const read = useMemo<ReadProgress | undefined>(() => {
    if (!bridge || !available || !storeId || !sessionId || viewSelection === undefined)
      return undefined;
    return async (runId, history) => {
      const result = await bridge.request({
        method: 'planning.progress',
        generation,
        viewSelection,
        historyEpoch,
        runId,
        history,
      });
      if (
        !result ||
        !('plans' in result) ||
        result.kind !== 'planning.progress' ||
        result.storeId !== storeId ||
        result.sessionId !== sessionId ||
        result.runId !== runId
      )
        throw Error('planning_progress_unavailable');
      return result.plans;
    };
  }, [bridge, available, storeId, sessionId, generation, viewSelection, historyEpoch]);
  const [live, setLive] = useState<{
    scope: string;
    runId: string;
    plan: NativePlanProgress;
    historyEpoch: number;
    stale: boolean;
    historical?: boolean;
  }>();
  const [openId, setOpenId] = useState<string>();
  const [summaryVisible, setSummaryVisible] = useState(false);
  const revision = activeRun?.revision;
  const runId = revision === undefined ? undefined : activeRun?.id;
  const historyKey = JSON.stringify(finishedRunIds);
  useEffect(() => {
    if (!scope || !read || waitingForReview || (!runId && !summaryVisible)) return;
    const historyIds: string[] = JSON.parse(historyKey);
    if (!runId && !historyIds.length) return;
    let disposed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    const load = () => {
      const loadLatest = async () => {
        if (runId && revision !== undefined) {
          const [plan] = await read(runId, false);
          if (plan) return { scope, runId, plan, historyEpoch, stale: false };
        }
        if (!summaryVisible) return undefined;
        for (const owner of historyIds) {
          if (disposed) return undefined;
          const plans = await read(owner, true);
          const plan = plans.reduce<NativePlanProgress | undefined>(
            (latest, value) => (!latest || value.version > latest.version ? value : latest),
            undefined,
          );
          if (plan)
            return { scope, runId: owner, plan, historyEpoch, stale: false, historical: true };
        }
        return undefined;
      };
      void loadLatest().then(
        (value) => {
          if (!disposed) setLive(value);
        },
        () => {
          if (disposed) return;
          setLive((previous) =>
            previous?.scope === scope && !previous.stale ? { ...previous, stale: true } : previous,
          );
          retry = setTimeout(load, delay);
          delay = Math.min(delay * 2, 4000);
        },
      );
    };
    // A new plan/update result invalidates the earlier read, including approval handoff.
    load();
    return () => {
      disposed = true;
      clearTimeout(retry);
    };
  }, [scope, read, runId, revision, waitingForReview, historyEpoch, historyKey, summaryVisible]);
  useEffect(() => {
    if (live && (live.scope !== scope || waitingForReview))
      setLive((previous) =>
        previous && (previous.scope !== scope || waitingForReview) ? undefined : previous,
      );
  }, [scope, waitingForReview, live]);
  const shown =
    live &&
    live.scope === scope &&
    !waitingForReview &&
    (runId === live.runId || finishedRunIds.includes(live.runId) || !runId)
      ? live
      : undefined;
  const observedRun =
    shown &&
    runs?.find(
      (run) =>
        run.id === shown.runId &&
        run.sessionId === sessionId &&
        run.originStoreId === storeId &&
        !run.isActive,
    );
  const status = observedRun?.status;
  const terminalOutcome: Outcome | undefined =
    status === 'interrupted'
      ? 'aborted'
      : status === 'completed' || status === 'failed' || status === 'cancelled'
        ? status
        : undefined;
  const open = !!shown && shown.plan.reviewExecutionId === openId;
  const active = shown && {
    ...shown,
    outcome: terminalOutcome,
    stale:
      (!!terminalOutcome && !shown.historical) ||
      shown.stale ||
      unconfirmed ||
      shown.historyEpoch !== historyEpoch,
  };
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenId(next ? active?.plan.reviewExecutionId : undefined);
    },
    [active?.plan.reviewExecutionId],
  );
  const onEnvironmentVisibilityChange = useCallback((visible: boolean) => {
    setSummaryVisible(visible);
    if (!visible) setOpenId(undefined);
  }, []);
  return { active, open, setOpen, onEnvironmentVisibilityChange };
}
