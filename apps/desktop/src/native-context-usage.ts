import type { Message } from '@kite-ai/client';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeBridge, NativeExecutionObservation, NativeSelection } from './native-bridge';
import { NativeDisplayCache } from './native-display-cache';
import { nativeReadDeadline } from './native-read-deadline';
import {
  contextUsageCandidate,
  modelUsageMessageKey,
  type NativeContextUsage,
  type NativeContextUsagePage,
} from './tool-messages-bridge';

type MessageTarget = {
  kind: 'message';
  messageId: string;
  messageKey: string;
  content: string;
  highWaterSeq: string;
};
type LatestTarget = { kind: 'latest'; upperSeq: string; snapshotCursor: string };
type RequestTarget = MessageTarget | LatestTarget;

type Snapshot = {
  modelRevision?: number;
  resetId?: string;
  context: NativeContextUsage;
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
    !!revision &&
    latest.upperSeq === revision.upperSeq &&
    latest.snapshotCursor === revision.snapshotCursor &&
    (target?.kind !== 'message' || latest.messageKey === target.messageKey)
  );
}

const contextRetryDelays = [500, 1000, 2000, 4000, 8000, 16000, 30000] as const;

function forSelectedModel(
  context: NativeContextUsage | undefined,
  modelId: string | undefined,
  contextWindowTokens: number | undefined,
  modelBindingDigest: string | undefined,
): NativeContextUsage | undefined {
  if (!context) return;
  const id = modelId ?? context.modelId;
  const sameModel = context.modelId === id;
  const window = contextWindowTokens ?? (sameModel ? context.contextWindowTokens : undefined);
  if (!sameModel && window === undefined) return;
  if (
    context.reportedBaseline &&
    (!sameModel || !modelBindingDigest || context.modelBindingDigest !== modelBindingDigest)
  ) {
    const { breakdown } = context;
    const totalInputTokens = breakdown
      ? breakdown.mcpTools +
        breakdown.systemTools +
        breakdown.systemPrompt +
        breakdown.skills +
        breakdown.messages +
        breakdown.projectFiles +
        breakdown.other
      : undefined;
    return {
      ...context,
      modelId: id,
      contextWindowTokens: window,
      totalInputTokens,
      reportedBaseline: undefined,
      modelBindingDigest: undefined,
    };
  }
  return sameModel && context.contextWindowTokens === window
    ? context
    : { ...context, modelId: id, contextWindowTokens: window };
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
  modelId,
  modelContextWindow,
  modelBindingDigest,
  modelRevision,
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
  modelId?: string;
  modelContextWindow?: number;
  modelBindingDigest?: string;
  modelRevision?: number;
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
  const stopped =
    latestObservation?.phase === 'fresh'
      ? latestObservation.stoppedContext
      : selection?.stoppedContext;
  // A cancelled Model may have no complete assistant message. Read the settled
  // Run at this revision before considering message-based forecasts for other Runs.
  const useLatest =
    stopped ||
    (!historyComplete &&
      selection?.canReadHistoryPreviews &&
      revision &&
      BigInt(revision.upperSeq) > 200n);
  const target = useLatest ? revision : messageTarget;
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
  const scope = JSON.stringify([boundary, storeId, displayKey, viewSelection, modelRevision]);
  const basis = JSON.stringify([scope, resetId]);
  const published = latestObservation
    ? latestObservation.phase === 'unavailable'
      ? undefined
      : latestObservation.compressionContextUsage
    : selection?.compressionContextUsage;
  const checkpoint = useMemo(
    () =>
      readable && published?.contextSelectionId === contextSelectionId
        ? forSelectedModel(published, modelId, modelContextWindow, modelBindingDigest)
        : undefined,
    [readable, published, contextSelectionId, modelId, modelContextWindow, modelBindingDigest],
  );
  const canStart =
    readable &&
    !pauseReads &&
    !checkpoint &&
    (historyComplete || target?.kind === 'latest') &&
    !selection?.viewLoading;

  const [observation, setObservation] = useState<{
    basis: string;
    cache: NativeDisplayCache<Snapshot>;
    target: RequestTarget;
    waitingForEvidence: boolean;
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
  const current = useRef({ basis, target, cache, canStart, revision, checkpoint });
  const reader = useRef<{
    basis: string;
    cache: NativeDisplayCache<Snapshot>;
    advance: () => void;
  }>(undefined);
  // The current read survives soft refreshes, which pause new reads until the View catches up.
  useLayoutEffect(() => {
    current.current = { basis, target, cache, canStart, revision, checkpoint };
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = (readId: string) =>
      bridge.request({ method: 'toolMessages.close', generation, readId }).catch(() => {});

    const isCurrent = () =>
      active && current.current.basis === basis && current.current.cache === cache;
    const advance = () => {
      if (current.current.checkpoint) {
        attempted = undefined;
        awaitingEvidence = undefined;
        return;
      }
      const next = current.current.target;
      if (
        !isCurrent() ||
        !current.current.canStart ||
        pendingReadId ||
        !next ||
        sameTarget(next, attempted)
      )
        return;
      const local = latestVerified.current;
      const snapshot =
        local?.cache === cache && local.value.basis === basis ? local.value : cache.get(displayKey);
      const previous = snapshot?.resetId === resetId ? snapshot : undefined;
      if (
        previous &&
        previous.modelRevision === modelRevision &&
        (latestCovers(previous.latest, next, current.current.revision) ||
          (next.kind === 'latest' && sameRevision(previous.revision, next)))
      )
        return;
      // An already sealed original cannot acquire newly recorded tool-image evidence.
      if (
        sameMessage(awaitingEvidence, next) ||
        (previous?.basis === basis &&
          previous.context.totalInputTokens === undefined &&
          sameMessage(previous.target, next))
      )
        return;
      clearTimeout(timer);
      attempted = next;
      void read(next, 0);
    };
    const read = async (requested: RequestTarget, attempt: number) => {
      const requestRevision = current.current.revision;
      const readId = crypto.randomUUID();
      pendingReadId = readId;
      try {
        const page = await nativeReadDeadline(
          bridge.request({
            method: 'toolMessages.contextUsage',
            generation,
            viewSelection,
            historyEpoch,
            readId,
            messageIds: requested.kind === 'latest' ? [] : [requested.messageId],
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
        if (waitingForEvidence) awaitingEvidence = requested;
        const previous = cache.get(displayKey);
        const previousWindow =
          waitingForEvidence &&
          context.contextWindowTokens === undefined &&
          previous?.modelRevision === modelRevision &&
          previous?.context.modelId === context.modelId
            ? previous.context.contextWindowTokens
            : undefined;
        const value = {
          basis,
          target: requested,
          modelRevision,
          resetId,
          revision:
            page.revision?.upperSeq === requestRevision?.upperSeq &&
            page.revision?.snapshotCursor === requestRevision?.snapshotCursor
              ? requestRevision
              : undefined,
          latest,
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
        setObservation({ basis, cache, target: requested, waitingForEvidence: false });
        const delay = requested.kind === 'message' ? contextRetryDelays[attempt] : undefined;
        if (delay !== undefined)
          timer = setTimeout(() => {
            if (!isCurrent() || !sameTarget(requested, current.current.target)) return;
            if (current.current.canStart) void read(requested, attempt + 1);
            else attempted = undefined;
          }, delay);
      } finally {
        pendingReadId = undefined;
        advance();
      }
    };
    const owner = { basis, cache, advance };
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
    modelRevision,
    resetId,
  ]);

  const local = latestVerified.current;
  const snapshot = readable
    ? local?.cache === cache && local.value.basis === basis
      ? local.value
      : cache.get(displayKey)
    : undefined;
  const compatible =
    snapshot?.modelRevision === modelRevision && snapshot?.resetId === resetId
      ? snapshot
      : undefined;
  const context = useMemo(
    () => forSelectedModel(compatible?.context, modelId, modelContextWindow, modelBindingDigest),
    [compatible, modelId, modelContextWindow, modelBindingDigest],
  );
  const hasExactEstimate =
    sameTarget(compatible?.target, target) ||
    latestCovers(compatible?.latest, target, revision) ||
    (!historyComplete && sameRevision(compatible?.revision, revision));
  // A new activation owns the next read, but an estimate retained for this
  // exact Store, Session, context, model revision and reset remains readable.
  const showEstimate =
    hasExactEstimate || (!!compatible && (!!target || !!stopped || !historyComplete));
  const waitingForEvidence =
    observation?.cache === cache &&
    observation.basis === basis &&
    observation.waitingForEvidence &&
    (sameMessage(observation.target, target) || sameTarget(observation.target, target));
  const checked =
    observation?.cache === cache &&
    observation.basis === basis &&
    sameTarget(observation.target, target);
  const previousCheckpoint = retainedCheckpoint.current;
  const retained =
    readable &&
    target &&
    previousCheckpoint?.basis === basis &&
    !(checked && observation !== previousCheckpoint.observation)
      ? forSelectedModel(previousCheckpoint.value, modelId, modelContextWindow, modelBindingDigest)
      : undefined;
  const previousContext =
    previousCheckpoint?.scope === scope ? previousCheckpoint.value : snapshot?.context;
  const resetModelId = modelId ?? previousContext?.modelId;
  const resetWindow =
    resetId && readable && !context
      ? (modelContextWindow ??
        (resetModelId === previousContext?.modelId
          ? previousContext?.contextWindowTokens
          : undefined))
      : undefined;
  useLayoutEffect(() => {
    if (checkpoint && published)
      retainedCheckpoint.current = { basis, scope, value: published, observation };
    else if (!retained && (resetWindow === undefined || previousCheckpoint?.scope !== scope))
      retainedCheckpoint.current = undefined;
  }, [basis, scope, checkpoint, observation, previousCheckpoint, published, resetWindow, retained]);
  const metrics = useMemo(
    () =>
      checkpoint ??
      retained ??
      (showEstimate || !context
        ? (context ??
          (resetWindow === undefined || !contextSelectionId || !resetModelId
            ? undefined
            : { modelId: resetModelId, contextSelectionId, contextWindowTokens: resetWindow }))
        : context.contextWindowTokens === undefined
          ? undefined
          : {
              modelId: context.modelId,
              contextSelectionId: context.contextSelectionId,
              contextWindowTokens: context.contextWindowTokens,
            }),
    [checkpoint, context, contextSelectionId, resetModelId, resetWindow, retained, showEstimate],
  );
  return {
    metrics,
    pending:
      !!bridge &&
      readable &&
      !checkpoint &&
      !hasExactEstimate &&
      !waitingForEvidence &&
      (!historyComplete || (!!target && !checked)),
  };
}
