import type { Message } from '@kite-ai/client';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  NativeBridge,
  NativeEvent,
  NativeExecutionObservation,
  NativeSelection,
} from './native-bridge';
import { NativeDisplayCache } from './native-display-cache';
import { nativeReadDeadline } from './native-read-deadline';
import {
  activeContextModel,
  contextUsageCandidate,
  modelUsageMessageKey,
  type NativeContextUsage,
  type NativeContextUsagePage,
} from './tool-messages-bridge';

type MessageTarget = {
  kind: 'message';
  messageId: string;
  executionId?: string;
  messageKey: string;
  content: string;
  highWaterSeq: string;
};
type LatestTarget = { kind: 'latest'; upperSeq: string; snapshotCursor: string };
type ActiveTarget = { kind: 'active'; executionId: string; resultRevision?: string };
type RequestTarget = MessageTarget | LatestTarget | ActiveTarget;
type EstimateReady = Extract<NativeEvent, { kind: 'context.estimateReady' }>;

type Snapshot = {
  resetId?: string;
  context: NativeContextUsage;
  /** Display only: the last numeric projection before this capacity-only observation. */
  previousContext?: NativeContextUsage;
  settledSummary?: NativeContextUsage;
  summaryExecution?: string;
  summaryRunId?: string;
  target: RequestTarget;
  basis: string;
  revision?: LatestTarget;
  latest?: NativeContextUsagePage['latest'];
};

function sameMessage(left?: RequestTarget, right?: RequestTarget) {
  return (
    left?.kind === 'message' &&
    right?.kind === 'message' &&
    left.messageKey === right.messageKey &&
    left.content === right.content
  );
}

function sameTarget(left?: RequestTarget, right?: RequestTarget) {
  if (left?.kind === 'latest' && right?.kind === 'latest') return sameRevision(left, right);
  if (left?.kind === 'active' && right?.kind === 'active')
    return left.executionId === right.executionId && left.resultRevision === right.resultRevision;
  return (
    left?.kind === 'message' &&
    right?.kind === 'message' &&
    sameMessage(left, right) &&
    left.highWaterSeq === right.highWaterSeq
  );
}

function sameRevision(left?: LatestTarget, right?: LatestTarget) {
  return (
    !!left &&
    !!right &&
    left.upperSeq === right.upperSeq &&
    left.snapshotCursor === right.snapshotCursor
  );
}

function latestCovers(
  latest: NativeContextUsagePage['latest'],
  target?: RequestTarget,
  revision?: LatestTarget,
) {
  return (
    !!latest &&
    !!target &&
    target.kind !== 'active' &&
    !!revision &&
    latest.upperSeq === revision.upperSeq &&
    latest.snapshotCursor === revision.snapshotCursor &&
    (target?.kind !== 'message' || latest.messageKey === target.messageKey)
  );
}

const contextRetryDelays = [500, 1000, 2000, 4000, 8000, 16000, 30000] as const;

function previousForObservation(
  previous: NativeContextUsage | undefined,
  current: NativeContextUsage,
): NativeContextUsage | undefined {
  if (
    !previous ||
    previous.totalInputTokens === undefined ||
    previous.forecastUnavailable ||
    previous.contextSelectionId !== current.contextSelectionId ||
    previous.modelId !== current.modelId ||
    (previous.modelBindingDigest &&
      current.modelBindingDigest &&
      previous.modelBindingDigest !== current.modelBindingDigest) ||
    (previous.contextWindowTokens !== undefined &&
      current.contextWindowTokens !== undefined &&
      previous.contextWindowTokens !== current.contextWindowTokens)
  )
    return;
  // Keep the original number and its original denominator; the new page is
  // still authoritative about the unavailable current estimate.
  return previous;
}

/** Current-context forecast only; cache-hit and cumulative token counts never enter this ratio. */
export function useNativeContextUsage({
  bridge,
  generation,
  selection,
  executionObservation,
  historyEpoch,
  messages,
  historyComplete,
  suspended = false,
  pauseReads = false,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  executionObservation?: NativeExecutionObservation;
  historyEpoch: number;
  messages: readonly Message[];
  historyComplete: boolean;
  suspended?: boolean;
  pauseReads?: boolean;
}) {
  const storeId = selection?.storeId,
    sessionId = selection?.session.id,
    workspaceId = selection?.session.workspaceId,
    contextSelectionId = selection?.session.contextSelectionId,
    viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  const boundary = JSON.stringify([generation, historyEpoch]);
  const snapshots = useRef({
    bridge,
    boundary,
    storeId,
    cache: new NativeDisplayCache<Snapshot>(),
  });
  if (
    snapshots.current.bridge !== bridge ||
    snapshots.current.boundary !== boundary ||
    (storeId && snapshots.current.storeId !== storeId)
  ) {
    snapshots.current = { bridge, boundary, storeId, cache: new NativeDisplayCache<Snapshot>() };
  }
  if (storeId) snapshots.current.storeId = storeId;
  const cache = snapshots.current.cache;
  const displayKey = JSON.stringify([sessionId, workspaceId, contextSelectionId]);
  const { candidate, highWaterSeq } = useMemo(() => {
    let latest: Message | undefined;
    let latestSeq = -1n;
    let upper = 0n;
    for (const message of messages) {
      if (message.sessionId !== sessionId || message.status !== 'complete') continue;
      const seq = BigInt(message.seq);
      if (seq > upper) upper = seq;
      if (seq > latestSeq && contextUsageCandidate(message, !!selection?.forkOrigin)) {
        latest = message;
        latestSeq = seq;
      }
    }
    return { candidate: latest, highWaterSeq: String(upper) };
  }, [messages, sessionId, selection?.forkOrigin]);
  const messageTarget = useMemo(
    () =>
      candidate && {
        kind: 'message' as const,
        messageId: candidate.id,
        executionId: candidate.sourceIds?.[0],
        messageKey: modelUsageMessageKey(candidate),
        content: candidate.content,
        highWaterSeq,
      },
    [candidate, highWaterSeq],
  );
  const upperSeq = selection?.session.nextSeq;
  const snapshotCursor = selection?.historyCursor;
  const targetCursor = selection?.historyTargetCursor ?? snapshotCursor;
  const revision = useMemo<LatestTarget | undefined>(
    () =>
      upperSeq && snapshotCursor && targetCursor === snapshotCursor
        ? { kind: 'latest', upperSeq, snapshotCursor }
        : undefined,
    [upperSeq, snapshotCursor, targetCursor],
  );
  const readable =
    !suspended &&
    !!selection &&
    // Main marks actions unavailable during same-selection View refresh, too.
    !(selection.permissionUnavailable && !selection.viewLoading) &&
    selection.canReadContext !== false &&
    selection.canReadModelInput !== false;
  const latestObservation =
    executionObservation &&
    (!snapshotCursor || BigInt(executionObservation.observedCursor) >= BigInt(snapshotCursor))
      ? executionObservation
      : undefined;
  const live =
    latestObservation &&
    latestObservation.phase !== 'unavailable' &&
    latestObservation.generation === generation &&
    latestObservation.storeId === storeId &&
    latestObservation.sessionId === sessionId &&
    latestObservation.viewSelection === viewSelection &&
    latestObservation.historyEpoch === historyEpoch
      ? activeContextModel(latestObservation)
      : undefined;
  const liveId = live?.id;
  const resultRevision = live?.resultRevision;
  // The request's identity is stable while physical execution advances. Its
  // own result receipt revision, not a global change cursor, wakes a fresh
  // context read when measured evidence becomes available.
  const activeTarget = useMemo<ActiveTarget | undefined>(
    () => (liveId ? { kind: 'active', executionId: liveId, resultRevision } : undefined),
    [liveId, resultRevision],
  );
  // A running request owns its estimate before it publishes a reply. Cold history
  // can otherwise use a recent page while the full transcript loads independently.
  const target =
    activeTarget ??
    (!historyComplete &&
    selection?.canReadHistoryPreviews &&
    revision &&
    BigInt(revision.upperSeq) > 200n
      ? revision
      : messageTarget);
  let latestReset: NativeSelection['runs'][number] | undefined;
  for (const runs of [selection?.runs, latestObservation?.runs]) {
    for (const run of runs ?? []) {
      if (
        run.status === 'completed' &&
        run.compressionReset &&
        run.sessionId === sessionId &&
        run.originStoreId === storeId &&
        run.finishedAt !== null &&
        (!latestReset ||
          run.finishedAt > latestReset.finishedAt! ||
          (run.finishedAt === latestReset.finishedAt && run.id > latestReset.id))
      )
        latestReset = run;
    }
  }
  const resetId = latestReset?.id;
  const scope = JSON.stringify([boundary, storeId, displayKey, viewSelection]);
  const basis = JSON.stringify([scope, resetId]);
  const published = latestObservation
    ? latestObservation.phase === 'unavailable'
      ? undefined
      : latestObservation.compressionContextUsage
    : selection?.compressionContextUsage;
  const checkpoint =
    readable && published?.contextSelectionId === contextSelectionId ? published : undefined;
  const canStart =
    readable &&
    !pauseReads &&
    !checkpoint &&
    (historyComplete || target?.kind === 'latest' || target?.kind === 'active') &&
    !selection?.viewLoading;

  const [observation, setObservation] = useState<{
    basis: string;
    cache: NativeDisplayCache<Snapshot>;
    target: RequestTarget;
    waitingForEvidence: boolean;
    readPhase?: 'reading' | 'failed';
  }>();
  const latestVerified = useRef<{ cache: NativeDisplayCache<Snapshot>; value: Snapshot }>(
    undefined,
  );
  const retainedCheckpoint = useRef<{
    basis: string;
    scope: string;
    value: NativeContextUsage;
    observation: typeof observation;
  }>(undefined);
  const activeRunId = (latestObservation?.runs ?? selection?.runs)?.find(
    (run) => run.isActive && run.sessionId === sessionId && run.originStoreId === storeId,
  )?.id;
  const current = useRef({ basis, target, cache, canStart, revision, checkpoint, activeRunId });
  const reader = useRef<{
    basis: string;
    cache: NativeDisplayCache<Snapshot>;
    advance: () => void;
    estimateReady: (event: EstimateReady) => void;
  }>(undefined);
  // The current read survives soft refreshes, which pause new reads until the View catches up.
  useLayoutEffect(() => {
    current.current = { basis, target, cache, canStart, revision, checkpoint, activeRunId };
    if (suspended) {
      cache.clear();
      latestVerified.current = undefined;
    } else if (!readable && sessionId) {
      cache.delete(displayKey);
      latestVerified.current = undefined;
    }
    const owner = reader.current;
    if (owner?.basis === basis && owner.cache === cache) owner.advance();
  }, [
    basis,
    cache,
    canStart,
    checkpoint,
    displayKey,
    readable,
    activeRunId,
    revision,
    sessionId,
    suspended,
    target,
  ]);

  useLayoutEffect(() => {
    if (
      !bridge ||
      !readable ||
      pauseReads ||
      !storeId ||
      !sessionId ||
      !workspaceId ||
      !contextSelectionId ||
      viewSelection === undefined
    )
      return;
    let active = true;
    let pendingReadId: string | undefined;
    let attempted: RequestTarget | undefined;
    let awaitingEvidence: RequestTarget | undefined;
    let readyEstimate = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = (readId: string) =>
      bridge.request({ method: 'toolMessages.close', generation, readId }).catch(() => {});

    const isCurrent = () =>
      active && current.current.basis === basis && current.current.cache === cache;
    const advance = () => {
      if (current.current.checkpoint) {
        attempted = undefined;
        awaitingEvidence = undefined;
        readyEstimate = false;
        return;
      }
      const next = current.current.target;
      if (
        !isCurrent() ||
        !current.current.canStart ||
        pendingReadId ||
        !next ||
        (!readyEstimate && sameTarget(next, attempted))
      )
        return;
      const local = latestVerified.current;
      const snapshot =
        local?.cache === cache && local.value.basis === basis ? local.value : cache.get(displayKey);
      const previous = snapshot?.resetId === resetId ? snapshot : undefined;
      if (
        !readyEstimate &&
        previous &&
        (latestCovers(previous.latest, next, current.current.revision) ||
          (next.kind === 'latest' && sameRevision(previous.revision, next)))
      )
        return;
      // An already sealed original cannot acquire newly recorded tool-image evidence.
      if (
        !readyEstimate &&
        (sameMessage(awaitingEvidence, next) ||
          (previous?.basis === basis &&
            previous.context.totalInputTokens === undefined &&
            sameMessage(previous.target, next)))
      )
        return;
      clearTimeout(timer);
      attempted = next;
      readyEstimate = false;
      void read(next, 0);
    };
    const retry = (requested: RequestTarget, attempt: number) => {
      const delay = requested.kind !== 'latest' ? contextRetryDelays[attempt] : undefined;
      if (delay === undefined) return;
      timer = setTimeout(() => {
        if (!isCurrent() || !sameTarget(requested, current.current.target)) return;
        if (current.current.canStart) void read(requested, attempt + 1);
        else attempted = undefined;
      }, delay);
    };
    const read = async (requested: RequestTarget, attempt: number) => {
      const requestRevision = current.current.revision;
      const readId = crypto.randomUUID();
      pendingReadId = readId;
      setObservation({
        basis,
        cache,
        target: requested,
        waitingForEvidence: false,
        readPhase: 'reading',
      });
      try {
        const page = await nativeReadDeadline(
          bridge.request({
            method: 'toolMessages.contextUsage',
            generation,
            viewSelection,
            historyEpoch,
            readId,
            messageIds: requested.kind === 'message' ? [requested.messageId] : [],
            ...(requested.kind === 'active' ? { activeExecutionId: requested.executionId } : {}),
          }),
        );
        if (!isCurrent()) return;
        if (
          !page ||
          !('kind' in page) ||
          page.kind !== 'toolMessages.contextUsage' ||
          !('readId' in page) ||
          !('scope' in page) ||
          page.readId !== readId ||
          page.scope.generation !== generation ||
          page.scope.storeId !== storeId ||
          page.scope.sessionId !== sessionId ||
          page.scope.workspaceId !== workspaceId ||
          page.scope.viewSelection !== viewSelection ||
          page.scope.historyEpoch !== historyEpoch
        )
          throw Error('context_usage_identity_mismatch');
        const context = page.context;
        if (!context && page.historicalEstimateUnavailable) {
          if (!sameTarget(requested, current.current.target)) return;
          cache.delete(displayKey);
          const local = latestVerified.current;
          if (local?.cache === cache && local.value.basis === basis)
            latestVerified.current = undefined;
          setObservation({ basis, cache, target: requested, waitingForEvidence: false });
          return;
        }
        if (!context) throw Error('context_usage_missing');
        if (
          context.contextSelectionId !== contextSelectionId ||
          (context.totalInputTokens !== undefined &&
            (!Number.isSafeInteger(context.totalInputTokens) || context.totalInputTokens < 0)) ||
          !context.modelId ||
          (context.contextWindowTokens !== undefined &&
            (!Number.isSafeInteger(context.contextWindowTokens) ||
              context.contextWindowTokens <= 0))
        )
          throw Error('context_usage_identity_mismatch');
        const newest = current.current.target;
        const waitingForEvidence = context.totalInputTokens === undefined;
        const latest = requested.kind === 'latest' ? page.latest : undefined;
        if (
          requested.kind === 'latest' &&
          (!latestCovers(latest, requested, requested) ||
            !latestCovers(latest, newest, current.current.revision))
        )
          return;
        if (
          !latest &&
          !sameTarget(requested, newest) &&
          !(waitingForEvidence && sameMessage(requested, newest))
        )
          return;
        const previous = cache.get(displayKey);
        if (waitingForEvidence && requested.kind === 'active') {
          retry(requested, attempt);
        } else if (waitingForEvidence) awaitingEvidence = requested;
        const previousContext =
          waitingForEvidence && previous && previous.resetId === resetId
            ? previousForObservation(
                previous.context.totalInputTokens === undefined
                  ? previous.previousContext
                  : previous.context,
                context,
              )
            : undefined;
        const previousWindow =
          waitingForEvidence &&
          context.contextWindowTokens === undefined &&
          previous?.context.modelId === context.modelId
            ? previous.context.contextWindowTokens
            : undefined;
        // A running request can still project the previous receipt plus the new input.
        // Keep the sidebar on that receipt until the model reports its own usage.
        const summaryRunId = current.current.activeRunId;
        const held = summaryRunId && previous?.summaryRunId === summaryRunId ? previous : undefined;
        const prior = held?.settledSummary ?? previous?.context;
        // Sealed estimates omit lastActualInput. The saved reply still identifies
        // its execution when a new input advances history before dispatch.
        const priorExecution =
          held?.summaryExecution ??
          prior?.lastActualInput?.executionId ??
          (previous?.target.kind === 'message' ? previous.target.executionId : undefined);
        const pendingReceipt =
          requested.kind === 'active'
            ? context.lastActualInput?.executionId === priorExecution &&
              requested.executionId !== priorExecution
            : requested.kind === 'message' && requested.executionId === priorExecution;
        const settledSummary =
          summaryRunId &&
          priorExecution &&
          previous?.resetId === resetId &&
          pendingReceipt &&
          !context.forecastUnavailable
            ? previousForObservation(prior, context)
            : undefined;
        const value = {
          settledSummary,
          summaryRunId: settledSummary ? summaryRunId : undefined,
          summaryExecution: settledSummary ? priorExecution : undefined,
          basis,
          target: requested,
          resetId,
          revision:
            page.revision?.upperSeq === requestRevision?.upperSeq &&
            page.revision?.snapshotCursor === requestRevision?.snapshotCursor
              ? requestRevision
              : undefined,
          latest,
          previousContext,
          context:
            previousWindow === undefined
              ? context
              : { ...context, contextWindowTokens: previousWindow },
        };
        latestVerified.current = { cache, value };
        cache.set(displayKey, value);
        setObservation({ basis, cache, target: requested, waitingForEvidence });
      } catch (error) {
        if (isCurrent() && error instanceof Error && error.message === 'native_read_timeout')
          await nativeReadDeadline(close(readId)).catch(() => {});
        if (!isCurrent() || !sameTarget(requested, current.current.target)) return;
        setObservation({
          basis,
          cache,
          target: requested,
          waitingForEvidence: false,
          readPhase: 'failed',
        });
        retry(requested, attempt);
      } finally {
        pendingReadId = undefined;
        advance();
      }
    };
    const owner = {
      basis,
      cache,
      advance,
      estimateReady(event: EstimateReady) {
        if (
          event.generation !== generation ||
          event.storeId !== storeId ||
          event.sessionId !== sessionId ||
          !isCurrent()
        )
          return;
        readyEstimate = true;
        advance();
      },
    };
    reader.current = owner;
    advance();
    return () => {
      active = false;
      if (reader.current === owner) reader.current = undefined;
      clearTimeout(timer);
      if (pendingReadId) void close(pendingReadId);
    };
  }, [
    bridge,
    readable,
    pauseReads,
    basis,
    cache,
    displayKey,
    generation,
    storeId,
    sessionId,
    workspaceId,
    contextSelectionId,
    viewSelection,
    historyEpoch,
    resetId,
  ]);

  const local = latestVerified.current;
  const snapshot = readable
    ? local?.cache === cache && local.value.basis === basis
      ? local.value
      : cache.get(displayKey)
    : undefined;
  // Usage belongs to the observed request, independent of the next model picker choice.
  const compatible = snapshot?.resetId === resetId ? snapshot : undefined;
  const context =
    live && compatible?.context.modelId !== live.definitionId ? undefined : compatible?.context;
  const previousNumeric =
    compatible && context && context.totalInputTokens === undefined
      ? previousForObservation(compatible.previousContext, context)
      : undefined;
  const hasExactEstimate =
    sameTarget(compatible?.target, target) ||
    latestCovers(compatible?.latest, target, revision) ||
    (!historyComplete && sameRevision(compatible?.revision, revision));
  // A new activation owns the next read, but an estimate retained for this
  // exact Store, Session, context and reset remains readable.
  const showEstimate = hasExactEstimate || (!!compatible && (!!target || !historyComplete));
  const waitingForEvidence =
    observation?.cache === cache &&
    observation.basis === basis &&
    observation.waitingForEvidence &&
    (sameMessage(observation.target, target) || sameTarget(observation.target, target));
  const observationMatches =
    observation?.cache === cache &&
    observation.basis === basis &&
    sameTarget(observation.target, target);
  const refreshing = observationMatches && observation.readPhase === 'reading';
  const unverifiedRefresh = observationMatches && observation.readPhase !== undefined;
  const checked = observationMatches && !refreshing;
  const previousCheckpoint = retainedCheckpoint.current;
  const retained =
    readable &&
    target &&
    previousCheckpoint?.basis === basis &&
    !(checked && observation !== previousCheckpoint.observation)
      ? previousCheckpoint.value
      : undefined;
  const previousContext =
    previousCheckpoint?.scope === scope ? previousCheckpoint.value : snapshot?.context;
  const resetModelId = previousContext?.modelId;
  const fallbackWindow =
    readable && !context && resetId ? previousContext?.contextWindowTokens : undefined;
  useLayoutEffect(() => {
    if (checkpoint && published)
      retainedCheckpoint.current = { basis, scope, value: published, observation };
    else if (!retained && (fallbackWindow === undefined || previousCheckpoint?.scope !== scope))
      retainedCheckpoint.current = undefined;
  }, [
    basis,
    scope,
    checkpoint,
    observation,
    previousCheckpoint,
    published,
    fallbackWindow,
    retained,
  ]);
  const metrics = useMemo(() => {
    if (checkpoint) {
      if (checkpoint.totalInputTokens !== undefined) return checkpoint;
      const old =
        compatible &&
        previousForObservation(
          compatible.context.totalInputTokens !== undefined
            ? compatible.context
            : compatible.previousContext,
          checkpoint,
        );
      return old ? { ...old, previousEstimate: true as const } : checkpoint;
    }
    if (previousNumeric) return { ...previousNumeric, previousEstimate: true as const };
    if (retained)
      return retained.totalInputTokens === undefined
        ? retained
        : { ...retained, previousEstimate: true as const };
    if (showEstimate || !context) {
      if (context)
        return (!hasExactEstimate || unverifiedRefresh) && context.totalInputTokens !== undefined
          ? { ...context, previousEstimate: true as const }
          : context;
      return fallbackWindow === undefined || !contextSelectionId || !resetModelId
        ? undefined
        : { modelId: resetModelId, contextSelectionId, contextWindowTokens: fallbackWindow };
    }
    return context.contextWindowTokens === undefined
      ? undefined
      : {
          modelId: context.modelId,
          contextSelectionId: context.contextSelectionId,
          contextWindowTokens: context.contextWindowTokens,
        };
  }, [
    checkpoint,
    compatible,
    previousNumeric,
    context,
    contextSelectionId,
    resetModelId,
    fallbackWindow,
    retained,
    showEstimate,
    hasExactEstimate,
    unverifiedRefresh,
  ]);
  return {
    metrics,
    summaryMetrics:
      !checkpoint &&
      !retained &&
      context &&
      showEstimate &&
      compatible?.settledSummary &&
      (!hasExactEstimate || compatible.summaryRunId === activeRunId)
        ? compatible.settledSummary
        : metrics,
    estimateReady: (event: EstimateReady) => reader.current?.estimateReady(event),
    pending:
      !!bridge &&
      readable &&
      !checkpoint &&
      (refreshing ||
        (!hasExactEstimate && !waitingForEvidence && (!historyComplete || (!!target && !checked)))),
  };
}
