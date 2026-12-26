import type { SessionDirectoryActivity } from '@kite-ai/client';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { desktopTranscript } from '../native-transcript';
import type { NativeRunFact } from '../tool-messages-bridge';
import type { useDesktopState } from './use-desktop-state';

/** Read-only progress on the original first input until the selected transcript takes over. */
export function useFirstReply({
  submission,
  generation,
  earlyRun,
  activity,
  unavailable,
}: {
  submission: ReturnType<typeof useDesktopState>['firstSubmission'];
  generation?: number;
  earlyRun?: NativeRunFact;
  activity?: SessionDirectoryActivity;
  unavailable: boolean;
}) {
  const settled = useRef<{ generation: number; run: NativeRunFact } | undefined>(undefined);
  const replyRun = useMemo<NativeRunFact | undefined>(() => {
    if (!submission || generation === undefined) return;
    const { expectedStoreId: storeId, sessionId } = submission.creation;
    const matches = (run: NativeRunFact) =>
      run.originStoreId === storeId &&
      run.sessionId === sessionId &&
      run.originCommandId === submission.commandId &&
      !run.transcriptExcluded &&
      !run.compressionReset;
    const previous = settled.current;
    const finished =
      previous?.generation === generation && matches(previous.run) ? previous.run : undefined;
    // Disconnect withdraws activity. Keep a verified result on its original
    // message while the new observation and its timestamps are catching up.
    if (unavailable) return finished;
    const observed = activity?.run;
    if (!observed) return;
    const run = earlyRun ?? submission.result?.input?.run;
    if (run && (!matches(run) || observed.id !== run.id)) return;
    if (run && !run.isActive) return run;
    if (finished && finished.id === observed.id && finished.status === observed.status)
      return finished;
    if (!run) return;
    if (observed.isActive)
      return activity.executionOwner === 'held' ? { ...run, status: observed.status } : undefined;
    if (!['completed', 'failed', 'cancelled', 'interrupted'].includes(observed.status)) return;
    // A directory status can stop the clock, but it carries no finish timestamp or reason.
    return { ...run, status: observed.status, isActive: false, finishedAt: null, reason: null };
  }, [submission, generation, earlyRun, activity, unavailable]);
  useLayoutEffect(() => {
    settled.current =
      generation !== undefined && replyRun && !replyRun.isActive && replyRun.finishedAt !== null
        ? { generation, run: replyRun }
        : undefined;
  }, [generation, replyRun]);
  return useMemo(() => {
    if (!replyRun || !submission) return;
    return desktopTranscript({
      storeId: submission.creation.expectedStoreId,
      sessionId: submission.creation.sessionId,
      openingCommandId: submission.commandId,
      runs: [replyRun],
      messages: [],
      tools: [],
      historyLoading: true,
      traceTurns: true,
    });
  }, [replyRun, submission]);
}
