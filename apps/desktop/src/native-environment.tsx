import {
  type BackgroundExecutionItem,
  ClientError,
  type ModelOutputSnapshot,
} from '@kite-ai/client';
import {
  type BackgroundExecutionSummary,
  BackgroundExecutions,
  type PreparedDesktopMarkdown,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type ReactNode,
  startTransition,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { type NativeBackgroundChild, nativeChildSteeringSource } from './background-bridge';
import { type NativeAgentActivity, nativeAgentActivities } from './native-agent-activity';
import { readNativeBackground, readNativeBackgroundChild } from './native-background';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeHistoryChange,
  NativeSelection,
  NativeState,
} from './native-bridge';
import { useNativeDiagnostics } from './native-diagnostics';
import { NativeDisplayCache, sameNativeDisplayValue } from './native-display-cache';
import { estimateNativeSnapshotBytes } from './native-history-cache';
import {
  mergeNativeHistoryRows,
  mergeNativeHistoryWindow,
  nativeHistoryStart,
} from './native-history-pages';
import {
  prepareNativeHistoryOpening,
  prepareNativeHistoryPage,
  warmNativeHistoryWorker,
} from './native-history-preparation';
import { readNativeShellCommand } from './native-job-output';
import { afterNativePresentation } from './native-presentation-frame';
import { NativeSessionRecovery } from './native-session-recovery';
import { NativeShellDetail } from './native-shell-detail';
import { sameToolReceipt } from './native-tool-messages';

type Display = {
  rows: BackgroundExecutionSummary[];
  children: Map<string, string>;
  agents: NativeAgentActivity[];
  childAgentIconSlots: ReadonlyMap<string, number>;
};
const emptyChildAgentIconSlots: ReadonlyMap<string, number> = new Map();
type Facts = Awaited<ReturnType<typeof readNativeBackground>>;
/** Cancel only this child's wait; the shared directory remains owned by its environment. */
export function waitForNativeDirectory<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (cause) => {
        signal.removeEventListener('abort', abort);
        reject(cause);
      },
    );
    if (signal.aborted) abort();
  });
}

type Child = {
  scope: string;
  sessionId: string;
  executionId?: string;
  title?: string;
  loading: boolean;
  displayOnly?: true;
  facts?: NativeBackgroundChild;
  observedAt?: number;
  error?: string;
};

type ObservedChild = { scope: string; facts: NativeBackgroundChild; observedAt: number };

export function nativeChildReadingAvailable(child: Child | undefined) {
  const facts = child?.facts;
  return !!(
    facts &&
    !child?.displayOnly &&
    !child?.error &&
    (facts.historyCursor !== undefined ||
      facts.presentation?.window ||
      (!facts.preview && !child?.loading))
  );
}

/** Retain verified display identity across directory reads with the same content. */
function retainChildDisplay(next: NativeBackgroundChild, previous?: NativeBackgroundChild) {
  if (!previous || next.session.contextSelectionId !== previous.session.contextSelectionId)
    return next;
  const previousOutputs = new Map(previous.modelOutputs.map((entry) => [entry.messageId, entry]));
  const modelOutputs = next.modelOutputs.map((entry) => {
    const prior = previousOutputs.get(entry.messageId);
    if (!prior) return entry;
    if (prior === entry) return prior;
    // The verified body hash identifies content. The cursor is the store-wide
    // read watermark, which can advance without any change to this output.
    const { output: _body, snapshotCursor: _cursor, ...metadata } = entry.snapshot;
    const { output: _priorBody, snapshotCursor: _priorCursor, ...priorMetadata } = prior.snapshot;
    return sameNativeDisplayValue(metadata, priorMetadata) ? prior : entry;
  });
  const sameOutputs =
    modelOutputs.length === previous.modelOutputs.length &&
    modelOutputs.every((entry, index) => entry === previous.modelOutputs[index]);
  const previousMessages = new Map(previous.messages.map((message) => [message.id, message]));
  const messages = next.messages.map((message) => {
    const prior = previousMessages.get(message.id);
    return prior && sameNativeDisplayValue(message, prior) ? prior : message;
  });
  const sameMessages =
    messages.length === previous.messages.length &&
    messages.every((message, index) => message === previous.messages[index]);
  let presentation = next.presentation;
  if (presentation && previous.presentation) {
    const byId = new Map(messages.map((message) => [message.id, message]));
    const tools = new Map(presentation.tools.map((tool) => [tool.messageId, tool]));
    const unchanged = new Set<string>();
    for (const fact of previous.presentation.tools) {
      const message = byId.get(fact.messageId);
      const original = previousMessages.get(fact.messageId);
      if (!original || !message || !sameToolReceipt(original, message)) continue;
      unchanged.add(fact.executionId);
      if (!tools.has(fact.messageId)) tools.set(fact.messageId, fact);
    }
    const reviews =
      presentation.reviews ??
      previous.presentation.reviews?.filter((review) => unchanged.has(review.executionId));
    const openingOutputs = presentation.openingOutputs ?? previous.presentation.openingOutputs;
    const priorModel = previous.presentation.dispatchModel;
    const dispatchModel =
      presentation.dispatchModel ??
      (priorModel?.runId === next.item.childRun?.id ? priorModel : undefined);
    if (
      tools.size !== presentation.tools.length ||
      reviews !== presentation.reviews ||
      dispatchModel !== presentation.dispatchModel ||
      openingOutputs !== presentation.openingOutputs
    )
      presentation = {
        ...presentation,
        tools: [...tools.values()],
        reviews,
        openingOutputs,
        dispatchModel,
      };
  }
  if (sameOutputs && sameMessages) {
    const {
      modelOutputs: _outputs,
      messages: _messages,
      afterSeq: _afterSeq,
      ...display
    } = { ...next, presentation };
    const {
      modelOutputs: _priorOutputs,
      messages: _priorMessages,
      afterSeq: _priorAfterSeq,
      ...priorDisplay
    } = previous;
    if (sameNativeDisplayValue(display, priorDisplay)) return previous;
  }
  return {
    ...next,
    presentation,
    messages: sameMessages ? previous.messages : messages,
    modelOutputs: sameOutputs ? previous.modelOutputs : modelOutputs,
  };
}

function advanceChildPreview(next: NativeBackgroundChild, previous?: NativeBackgroundChild) {
  if (!previous || previous.session.contextSelectionId !== next.session.contextSelectionId)
    return next;
  if (BigInt(next.upperSeq) < BigInt(previous.upperSeq)) return previous;
  return retainChildDisplay(
    {
      ...next,
      historyStart: nativeHistoryStart(
        next.beforeSeq,
        previous.historyStart === 'included' ? previous.upperSeq : undefined,
      ),
      messages: mergeNativeHistoryWindow(previous.messages, next.messages).messages,
    },
    previous,
  );
}

function prependChildPages(
  current: NativeBackgroundChild,
  pages: readonly NativeBackgroundChild[],
  removed: ReadonlySet<string>,
) {
  const beforeSeq = pages.at(-1)!.beforeSeq;
  const ordered = [...pages].reverse();
  const earlier = ordered.map(({ presentation }) => presentation!);
  const existing = new Map(current.messages.map((message) => [message.seq, message]));
  const incoming: NativeBackgroundChild['messages'] = [];
  const verifiedIds = new Set<string>();
  for (const { messages } of ordered) {
    for (const message of messages) {
      if (removed.has(message.id)) continue;
      const displayed = existing.get(message.seq);
      if (!displayed) incoming.push(message);
      if (!displayed || sameNativeDisplayValue(displayed, message)) verifiedIds.add(message.id);
    }
  }
  const remaining = current.openingInputs?.filter(
    (message) => beforeSeq != null && BigInt(message.seq) < BigInt(beforeSeq),
  );
  const original = current.presentation!;
  const merge = <Row,>(older: Row[], latest: Row[], key: (row: Row) => string) => [
    ...new Map([...older, ...latest].map((row) => [key(row), row] as const)).values(),
  ];
  const belongs = ({ messageId }: { messageId: string }) => verifiedIds.has(messageId);
  return {
    ...current,
    beforeSeq,
    historyStart: nativeHistoryStart(beforeSeq),
    openingInputs: remaining?.length ? remaining : undefined,
    // The merge keeps the published rows. Later presentation facts win by identity below.
    messages: mergeNativeHistoryRows(current.messages, incoming, new Set()).messages,
    presentation: {
      ...original,
      runs: merge(
        earlier.flatMap(({ runs }) => runs),
        original.runs,
        ({ id }) => id,
      ),
      executions: merge(
        earlier.flatMap(({ executions }) => executions),
        original.executions,
        ({ id }) => id,
      ),
      tools: merge(
        earlier.flatMap(({ tools }) => tools.filter(belongs)),
        original.tools,
        ({ messageId }) => messageId,
      ),
      reviews: merge(
        earlier.flatMap(({ reviews }) => reviews ?? []),
        original.reviews ?? [],
        ({ id }) => id,
      ),
      textHandles: merge(
        earlier.flatMap(({ textHandles }) => textHandles?.filter(belongs) ?? []),
        original.textHandles ?? [],
        ({ messageId }) => messageId,
      ),
      imageHandles: merge(
        earlier.flatMap(({ imageHandles }) => imageHandles?.filter(belongs) ?? []),
        original.imageHandles ?? [],
        ({ messageId }) => messageId,
      ),
      steering: merge(
        earlier.flatMap(({ steering }) => steering?.filter(belongs) ?? []),
        original.steering ?? [],
        ({ messageId }) => messageId,
      ),
      modelHandles: merge(
        earlier.flatMap(({ modelHandles }) => modelHandles?.filter(belongs) ?? []),
        original.modelHandles ?? [],
        ({ messageId }) => messageId,
      ),
    },
  };
}

/** Apply one durable child batch without retiring its earlier history or presentation. */
function mergeChildMessages(
  baseline: NativeBackgroundChild,
  latest: NativeBackgroundChild,
  updates: NativeBackgroundChild['messages'],
  removedIds: readonly string[],
) {
  const removed = new Set(removedIds);
  const { messages } = mergeNativeHistoryRows(baseline.messages, updates, removed);
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const outputs = new Map(baseline.modelOutputs.map((entry) => [entry.messageId, entry]));
  const affected = new Set(removed);
  for (const id of removedIds) {
    outputs.delete(id);
  }
  for (const message of updates) {
    affected.add(message.id);
    outputs.delete(message.id);
  }
  for (const entry of latest.modelOutputs)
    if (affected.has(entry.messageId) && messagesById.has(entry.messageId))
      outputs.set(entry.messageId, entry);
  const presentation = baseline.presentation;
  const previousMessages = new Map(baseline.messages.map((message) => [message.id, message]));
  const unchangedReceipt = (id: string) => {
    const before = previousMessages.get(id),
      after = messagesById.get(id);
    return !!before && !!after && sameToolReceipt(before, after);
  };
  const tools = presentation?.tools.filter(({ messageId }) => unchangedReceipt(messageId)) ?? [];
  return {
    ...baseline,
    upperSeq: latest.upperSeq,
    historyCursor: latest.historyCursor,
    session: latest.session,
    messages,
    openingInputs: baseline.openingInputs?.filter(({ id }) => !removed.has(id)),
    modelOutputs: [...outputs.values()],
    presentation: {
      ...presentation,
      tools,
      runs: [
        ...new Map(
          [...(presentation?.runs ?? []), ...(latest.presentation?.runs ?? [])].map(
            (run) => [run.id, run] as const,
          ),
        ).values(),
      ],
      executions: presentation?.executions ?? [],
      reviews: presentation?.reviews?.filter((review) =>
        tools.some((tool) => tool.executionId === review.executionId),
      ),
      textHandles: presentation?.textHandles?.filter(({ messageId }) =>
        unchangedReceipt(messageId),
      ),
      modelHandles: [
        ...new Map(
          [
            ...(presentation?.modelHandles?.filter(({ messageId }) => !affected.has(messageId)) ??
              []),
            ...(latest.presentation?.modelHandles ?? []),
          ].map((entry) => [entry.messageId, entry] as const),
        ).values(),
      ],
      imageHandles: presentation?.imageHandles?.filter(({ messageId }) => !affected.has(messageId)),
      fileTargets: presentation?.fileTargets?.filter(({ messageId }) =>
        unchangedReceipt(messageId),
      ),
      steering: presentation?.steering?.filter(({ messageId }) => unchangedReceipt(messageId)),
    },
  };
}

const safeError = (cause: unknown) => {
  const code = (cause as { code?: string; message?: string })?.code ?? (cause as Error)?.message;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(code)
    ? code
    : 'environment_unavailable';
};

type BackgroundChildRead = Parameters<typeof readNativeBackgroundChild>[0];

async function readEnvironmentChild(
  request: Omit<BackgroundChildRead, 'item' | 'observationId' | 'exact' | 'environment'> & {
    environment: NonNullable<BackgroundChildRead['environment']>;
  },
  exact: NonNullable<BackgroundChildRead['exact']>,
  observed?: { item: BackgroundExecutionItem; observationId: number },
) {
  if (observed) {
    try {
      return await readNativeBackgroundChild({ ...request, ...observed });
    } catch (cause) {
      // Main may have replaced the directory before this Renderer observed it.
      if (!request.isCurrent() || safeError(cause) !== 'background_observation_changed')
        throw cause;
    }
  }
  return readNativeBackgroundChild({ ...request, exact });
}

function childRunStopping(item: BackgroundExecutionItem) {
  return item.childRun?.status === 'cancelling' || item.childRun?.status === 'cancelled';
}

/** Saved human authorization wins over check progress only within this exact carrier Run. */
export function nativeChildActivity(facts: NativeBackgroundChild): string | undefined {
  const carrier = facts.item.execution;
  if (
    !['planned', 'dispatching', 'running'].includes(carrier.status) ||
    carrier.cancelRequested ||
    carrier.cancelRequestedAt !== null ||
    childRunStopping(facts.item)
  )
    return;
  const runs =
    facts.control?.runs.filter(
      (run) =>
        run.isActive &&
        run.carrierExecutionId === carrier.id &&
        run.sessionId === carrier.childSessionId &&
        run.originStoreId === carrier.originStoreId &&
        run.rootWorkCommandId === carrier.rootWorkCommandId &&
        run.rootWorkSeq === carrier.rootWorkSeq,
    ) ?? [];
  if (runs.length !== 1) return;
  const executions = facts.control!.executions.filter(
    (execution) =>
      execution.runId === runs[0]!.id &&
      execution.sessionId === carrier.childSessionId &&
      execution.originStoreId === carrier.originStoreId &&
      execution.rootWorkCommandId === carrier.rootWorkCommandId &&
      execution.rootWorkSeq === carrier.rootWorkSeq &&
      execution.cancelRequestedAt === null &&
      ['planned', 'dispatching', 'running'].includes(execution.status),
  );
  if (executions.some((execution) => execution.authorization?.human?.state === 'pending'))
    return displayText('activity', 'awaitingYourApproval');
  if (
    executions.some((execution) =>
      ['dispatching', 'running'].includes(execution.authorization?.check?.status ?? ''),
    )
  )
    return displayText('activity', 'environmentReviewingAutomatically');
  if (executions.some((execution) => execution.authorization?.check?.status === 'planned'))
    return displayText('activity', 'awaitingAutomaticReview');
  return undefined;
}

/** Only public metadata is adapted; lifecycle does not prove process cleanup. */
export function environmentDisplay(
  items: readonly BackgroundExecutionItem[],
  storeId: string,
): Display {
  const entries = new Map<
    string,
    { row: BackgroundExecutionSummary; childSessionId: string | null }
  >();
  const childAgentIconSlots = new Map<string, number>();
  const nextIconSlotByParent = new Map<string, number>();
  for (const item of items) {
    const e = item.execution;
    // Automatic title generation stays in execution history, outside this task list.
    if (
      e.definitionId === 'agent/session-title' ||
      (!e.childSessionId &&
        (e.definitionId !== 'shell.command' ||
          e.definitionVersion !== '1' ||
          item.sourceTool?.id !== e.parentExecutionId ||
          !(
            item.sourceTool?.definitionId === 'shell.launch' ||
            (item.sourceTool?.definitionId === 'shell.execute' &&
              item.sourceTool.background === true)
          ) ||
          item.sourceTool?.definitionVersion !== '1'))
    )
      continue;
    const restored = e.originStoreId !== storeId;
    const stopping =
      (e.status === 'running' && e.cancelRequested) ||
      ((e.status === 'running' || e.status === 'dispatching') && childRunStopping(item));
    const status: BackgroundExecutionSummary['status'] = restored
      ? 'restored'
      : stopping
        ? 'stopping'
        : e.status === 'succeeded'
          ? 'completed'
          : e.status === 'planned'
            ? 'queued'
            : e.status === 'dispatching'
              ? 'starting'
              : e.status === 'outcome_unknown'
                ? 'unknown'
                : e.status;
    const childAgentIdentity = e.childSessionId
      ? JSON.stringify([e.originStoreId, e.childSessionId])
      : undefined;
    // Directory sequence preserves each child's first dispatch, including retained deleted children.
    if (childAgentIdentity && !childAgentIconSlots.has(childAgentIdentity)) {
      const slot = nextIconSlotByParent.get(e.sessionId) ?? 0;
      childAgentIconSlots.set(childAgentIdentity, slot);
      nextIconSlotByParent.set(e.sessionId, slot + 1);
    }
    const displayName = item.childSession?.title;
    const row: BackgroundExecutionSummary = {
      executionId: e.id,
      ...(displayName ? { displayName } : {}),
      ...(childAgentIdentity ? { childAgentIdentity } : {}),
      kind: e.childSessionId ? 'subagent' : 'shell',
      status,
      cleanupConfirmed: false,
      canStop:
        !e.childSessionId &&
        !restored &&
        e.status === 'running' &&
        !e.cancelRequested &&
        e.cancelRequestedAt === null,
    };
    // The verified directory is in ascending sequence order. A follow-up replaces the row in place.
    entries.set(childAgentIdentity ?? `shell:${e.id}`, {
      row,
      childSessionId: item.childSession ? e.childSessionId : null,
    });
  }
  const rows: BackgroundExecutionSummary[] = [],
    children = new Map<string, string>();
  for (const { row, childSessionId } of entries.values()) {
    rows.push(row);
    if (childSessionId) children.set(row.executionId, childSessionId);
  }
  return {
    rows,
    children,
    agents: nativeAgentActivities(items, storeId, items[0]?.rootSession.id),
    childAgentIconSlots: childAgentIconSlots.size ? childAgentIconSlots : emptyChildAgentIconSlots,
  };
}

/** Retained environment card and child navigation share the existing bounded background readers. */
export function useNativeEnvironment({
  bridge,
  generation,
  selection,
  childReading,
  childDisplay,
  preview,
  revision,
  historyEpoch = 0,
  unavailable,
  connectionInterrupted = false,
  controlUnavailable = false,
  executionUnconfirmed = false,
  paused = false,
  childPaused = paused,
  holdDirectory = false,
  summaryVisible = true,
  submissions,
  onChanged,
  plan,
  references,
  shellCommands,
  onOpenChild,
  onOpenShell,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  childReading?: NativeState['environmentChildReading'];
  /** Identifies the displayed child tree during transport recovery. */
  childDisplay?: { storeId: string; rootSessionId: string };
  /** Display identity only; it never supplies an observation, read scope or control permission. */
  preview?: { storeId: string; sessionId: string };
  revision: number;
  historyEpoch?: number;
  unavailable: boolean;
  connectionInterrupted?: boolean;
  controlUnavailable?: boolean;
  /** The root execution lock was observed released or could not be verified. Reads stay available. */
  executionUnconfirmed?: boolean;
  /** A known selection handoff pauses IO while retaining the displayed card. */
  paused?: boolean;
  childPaused?: boolean;
  /** A first screen is being rendered. Exact child readers keep their own scope. */
  holdDirectory?: boolean;
  summaryVisible?: boolean;
  submissions?: readonly NativeCallerMetadata[];
  plan?: ReactNode;
  references?: ReactNode;
  shellCommands?: ReadonlyMap<string, string>;
  onOpenShell?: (executionId: string, title: string) => void;
  onChanged: () => Promise<void>;
  /** A tab host may route navigation before activating this hook's one visible child reader. */
  onOpenChild?: (
    sessionId: string,
    executionId: string,
    title: string,
    childAgentIdentity?: string,
  ) => void;
}) {
  const uiText = useTranslation('activity');

  const diagnostics = useNativeDiagnostics();
  const recovery = useRef(new NativeSessionRecovery());
  const [, recoveryVisibilityChanged] = useState(0);
  const root = selection?.session.parentSessionId === null ? selection : undefined,
    storeId = childReading?.storeId ?? root?.storeId,
    rootSessionId = childReading?.rootSessionId ?? root?.session.id,
    viewSelection = childReading?.viewSelection ?? root?.viewSelection;
  const directoryOwner = [generation, historyEpoch, storeId, rootSessionId];
  const scope =
    rootSessionId && viewSelection ? JSON.stringify([...directoryOwner, viewSelection]) : undefined;
  const childDisplayOwner = childDisplay
    ? JSON.stringify([generation, childDisplay.storeId, childDisplay.rootSessionId])
    : scope
      ? JSON.stringify([generation, storeId, rootSessionId])
      : undefined;
  const cacheKey = rootSessionId ? JSON.stringify(directoryOwner) : undefined;
  const previewKey = preview
    ? JSON.stringify([generation, historyEpoch, preview.storeId, preview.sessionId])
    : undefined;
  const live = useRef(scope);
  live.current = scope;
  const cache = useRef(new Map<string, Display>()),
    pendingRead = useRef<{ scope: string; promise: Promise<Facts> } | undefined>(undefined),
    childRead = useRef<AbortController | undefined>(undefined),
    stopBusy = useRef<{ scope: string; wait: AbortController } | undefined>(undefined),
    directoryQueued = useRef(false);
  const [directoryTick, setDirectoryTick] = useState(0);
  const lastDirectoryRevision = useRef({ scope, revision, refresh: 0 });
  const [refresh, setRefresh] = useState(0),
    [rawView, setView] = useState<{
      scope: string;
      display?: Display;
      facts?: Facts;
      busy: boolean;
      error?: string;
    }>(),
    [child, setChild] = useState<Child>(),
    [stopping, setStopping] = useState<string>(),
    [stopNotice, setStopNotice] = useState<{
      key: Parameters<typeof uiText>[0];
      args?: string[];
    }>();
  const lastDisplayedChild = useRef<
    { owner: string; child: Child; interrupted: boolean } | undefined
  >(undefined);
  const lastDisplayedAgents = useRef<{ owner: string; agents: NativeAgentActivity[] } | undefined>(
    undefined,
  );
  const pausedObservation = useRef<
    { view: typeof rawView; read: typeof pendingRead.current } | undefined
  >(undefined);
  const awaitingFreshRead = !!rawView && pausedObservation.current?.view === rawView;
  const view = rawView && (paused || awaitingFreshRead) ? { ...rawView, busy: true } : rawView;
  // A failed exact opening needs the directory to revalidate the target, even
  // before the detail has appeared and can schedule visible retries.
  const childOpeningFailed = child?.scope === scope && !!child?.error;
  const deferDirectory = holdDirectory && !awaitingFreshRead && !childOpeningFailed;
  useLayoutEffect(() => {
    if (paused) pausedObservation.current = { view: rawView, read: pendingRead.current };
    // A replacement read/error owns the new raw object. Its preceding effect
    // cleanup has already aborted the retired read, so release the old Facts.
    else if (rawView !== pausedObservation.current?.view) pausedObservation.current = undefined;
  }, [paused, rawView]);
  // Verified bodies may outlive a tab tree, never its read authority.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset on connection or history changes.
  const childOutputs = useMemo(
    () =>
      new NativeDisplayCache<
        | { identity: string; snapshot: ModelOutputSnapshot }
        | { text: string; markdown?: PreparedDesktopMarkdown }
      >(),
    [bridge, generation, historyEpoch],
  );
  const childCache = useRef(new Map<string, ObservedChild & { bytes: number }>());
  type ChildJob = {
    scope: string;
    sessionId: string;
    executionId?: string;
    title?: string;
    targetResolved: boolean;
    abort: AbortController;
    running: boolean;
    queued: boolean;
    full: boolean;
    awaitingParent?: true;
    earlierRequested?: string;
    directoryFacts?: Facts;
    queuedDirectoryFacts?: Facts;
    facts?: NativeBackgroundChild;
    observedAt?: number;
    cached?: ObservedChild;
    changesRunning?: boolean;
    changesStarted?: boolean;
    changesQueued?: boolean;
    changesBlocked?: string;
    removedDuringRead?: Set<string>;
  };
  const childJob = useRef<ChildJob | undefined>(undefined);
  // Explicit navigation is synchronous; stale passive effects cannot reopen a departed child.
  const childNavigation = useRef<
    { scope: string; sessionId: string; executionId?: string } | undefined
  >(undefined);
  const latest = useRef(view);
  latest.current = view;
  const readable = useRef(!unavailable && !paused && !awaitingFreshRead);
  readable.current = !unavailable && !paused && !awaitingFreshRead;
  const independentChildReading = !!childReading && !childPaused;
  const childNavigationAvailable = !!bridge && !!scope && (!paused || independentChildReading);
  const independent = useRef(independentChildReading);
  independent.current = independentChildReading;
  const canReadChild = (executionId?: string) =>
    readable.current || (!!executionId && independent.current);
  const canPreviewChild = independentChildReading || root?.canReadHistoryPreviews === true;
  const canReadChildWindow = independentChildReading || root?.canReadConversationWindow === true;
  const deferredChildBodies: true | undefined =
    independentChildReading ||
    (root?.canReadConversationWindow === true && root.canReadModelOutput === true)
      ? true
      : undefined;
  const childCacheKey = (sessionId: string, executionId: string | undefined) =>
    JSON.stringify([generation, historyEpoch, storeId, rootSessionId, sessionId, executionId]);
  function cachedChild(
    sessionId: string,
    executionId: string,
    facts: Facts | undefined,
  ): ObservedChild | undefined {
    const cached = childCache.current.get(childCacheKey(sessionId, executionId));
    if (!cached) return;
    // A new selection of the same root can still present this exact cached child.
    // Main independently verifies the current selection and carrier before any fresh read.
    if (!facts) return cached;
    const item = facts?.items.find(
      (entry) => entry.execution.id === executionId && entry.execution.childSessionId === sessionId,
    );
    if (
      item?.childSession?.contextSelectionId === cached.facts.session.contextSelectionId &&
      item?.childRun?.id === cached.facts.item.childRun?.id &&
      item?.execution.originStoreId === cached.facts.item.execution.originStoreId &&
      item?.session.id === cached.facts.item.session.id
    )
      return cached;
    return undefined;
  }
  function rememberChild(job: ChildJob, facts: NativeBackgroundChild, observedAt: number) {
    const key = childCacheKey(job.sessionId, job.executionId);
    const entries = childCache.current;
    const bytes = estimateNativeSnapshotBytes(facts, 16 * 1024 * 1024);
    // Keep a small admitted first screen if a full transcript exceeds the budget.
    if (bytes > 16 * 1024 * 1024) {
      if (entries.get(key)?.facts.session.contextSelectionId !== facts.session.contextSelectionId)
        entries.delete(key);
      return;
    }
    entries.delete(key);
    entries.set(key, { scope: job.scope, facts, bytes, observedAt });
    let total = [...entries.values()].reduce((sum, entry) => sum + entry.bytes, 0);
    while (entries.size > 12 || total > 64 * 1024 * 1024) {
      const oldest = entries.keys().next().value!;
      total -= entries.get(oldest)!.bytes;
      entries.delete(oldest);
    }
  }
  const controlBlocked = controlUnavailable || executionUnconfirmed;
  const control = useRef({
    unavailable: unavailable || paused,
    controlUnavailable: controlBlocked,
  });
  control.current = {
    unavailable: unavailable || paused || awaitingFreshRead,
    controlUnavailable: controlBlocked,
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new authority epoch releases retained old data.
  useEffect(() => {
    childCache.current.clear();
  }, [generation, historyEpoch, bridge]);

  // A navigation scope change releases only its view readers and local notices.
  const clearDepartedState = useEffectEvent(() => {
    if (child) setChild(undefined);
    if (stopNotice) setStopNotice(undefined);
    if (stopping) setStopping(undefined);
  });
  useEffect(() => {
    childNavigation.current = undefined;
    childRead.current?.abort();
    childJob.current = undefined;
    clearDepartedState();
    return () => {
      childRead.current?.abort();
      const stopping = stopBusy.current;
      if (stopping && stopping.scope === scope) stopping.wait.abort();
    };
  }, [scope]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Revisions queue behind the owned read rather than aborting it.
  useEffect(() => {
    if (!bridge || !scope || !storeId || !rootSessionId || !viewSelection || !cacheKey) return;
    const display =
      latest.current?.scope === scope ? latest.current.display : cache.current.get(cacheKey);
    // A resumed directory must become readable before it can release child reads.
    if (paused || deferDirectory) return;
    if (unavailable) {
      setView({ scope, display, busy: false, error: 'environment_unavailable' });
      return;
    }
    if (stopBusy.current?.scope === scope) {
      directoryQueued.current = true;
      return;
    }
    const abort = new AbortController();
    directoryQueued.current = false;
    if (!awaitingFreshRead)
      setView({
        scope,
        display,
        facts: latest.current?.scope === scope ? latest.current.facts : undefined,
        busy: true,
      });
    const promise = readNativeBackground({
      bridge,
      generation,
      storeId,
      signal: abort.signal,
      isCurrent: () => live.current === scope,
      environment: { rootSessionId, viewSelection },
    });
    const reading = { scope, promise };
    pendingRead.current = reading;
    void promise
      .then(
        (facts) => {
          if (
            abort.signal.aborted ||
            live.current !== scope ||
            pausedObservation.current?.read === reading
          )
            return;
          const display = environmentDisplay(facts.items, storeId);
          // Presentation-only cache: no observation IDs, output, stop permission or submitted intent.
          cache.current.delete(cacheKey);
          if (
            new TextEncoder().encode(
              JSON.stringify([
                display.rows,
                [...display.children],
                display.agents,
                [...display.childAgentIconSlots],
              ]),
            ).byteLength <= 524288
          ) {
            cache.current.set(cacheKey, display);
            while (cache.current.size > 8) cache.current.delete(cache.current.keys().next().value!);
          }
          latest.current = { scope, display, facts, busy: false };
          setView(latest.current);
        },
        (cause) => {
          if (
            !abort.signal.aborted &&
            live.current === scope &&
            pausedObservation.current?.read !== reading
          )
            setView({ scope, display, busy: false, error: safeError(cause) });
        },
      )
      .finally(() => {
        if (pendingRead.current === reading) {
          pendingRead.current = undefined;
          if (
            !abort.signal.aborted &&
            pausedObservation.current?.read !== reading &&
            live.current === scope &&
            directoryQueued.current &&
            stopBusy.current?.scope !== scope
          )
            setDirectoryTick((value) => value + 1);
        }
      });
    return () => abort.abort();
  }, [
    bridge,
    generation,
    storeId,
    rootSessionId,
    viewSelection,
    scope,
    cacheKey,
    directoryTick,
    unavailable,
    paused,
    deferDirectory,
  ]);
  useEffect(() => {
    const before = lastDirectoryRevision.current;
    lastDirectoryRevision.current = { scope, revision, refresh };
    if (
      before.scope !== scope ||
      (before.revision === revision && before.refresh === refresh) ||
      unavailable ||
      paused ||
      deferDirectory
    )
      return;
    if (pendingRead.current?.scope === scope || stopBusy.current?.scope === scope)
      directoryQueued.current = true;
    else setDirectoryTick((value) => value + 1);
  }, [scope, revision, refresh, unavailable, paused, deferDirectory]);

  async function runChild(job: ChildJob) {
    if (job.running) return;
    job.running = true;
    try {
      while (
        job.queued &&
        canReadChild(job.executionId) &&
        !job.abort.signal.aborted &&
        live.current === job.scope
      ) {
        job.queued = false;
        const full = job.full;
        job.full = false;
        try {
          const previous = latest.current?.scope === job.scope ? latest.current.facts : undefined;
          // A known exact carrier can be freshly checked by Main without waiting
          // for an unrelated full directory. Session-only discovery still waits.
          const facts = job.targetResolved
            ? previous
            : pendingRead.current?.scope === job.scope
              ? await waitForNativeDirectory(pendingRead.current.promise, job.abort.signal)
              : previous;
          job.abort.signal.throwIfAborted();
          if (
            live.current !== job.scope ||
            !canReadChild(job.executionId) ||
            childJob.current !== job
          )
            return;
          if (!job.targetResolved) {
            if (!facts) throw new Error('background_child_unavailable');
            job.targetResolved = true;
            const candidates = facts?.items.filter(
              (entry) => entry.execution.childSessionId === job.sessionId,
            );
            if (candidates?.length !== 1) {
              childNavigation.current = undefined;
              throw new Error('background_child_target_unavailable');
            }
            job.executionId = candidates[0]!.execution.id;
            childNavigation.current = {
              scope: job.scope,
              sessionId: job.sessionId,
              executionId: job.executionId,
            };
          }
          if (!job.executionId) throw new Error('background_child_target_unavailable');
          const item = facts?.items.find(
            (entry) =>
              entry.execution.id === job.executionId &&
              entry.execution.childSessionId === job.sessionId,
          );
          if (!bridge || !storeId || !rootSessionId || !viewSelection)
            throw new Error('background_child_unavailable');
          job.title = item?.childSession?.title ?? job.title;
          job.directoryFacts = facts;
          if (job.queuedDirectoryFacts === facts) job.queued = false;
          if (!job.facts && !job.cached)
            job.cached = cachedChild(job.sessionId, job.executionId, facts);
          if (!job.facts && job.cached) {
            job.facts = job.cached.facts;
            job.observedAt = job.cached.observedAt;
            setChild({
              scope: job.scope,
              sessionId: job.sessionId,
              executionId: job.executionId,
              title: job.title,
              loading: true,
              facts: job.facts,
              observedAt: job.observedAt,
            });
          }
          const childRequest = {
            bridge,
            generation,
            storeId,
            signal: job.abort.signal,
            isCurrent: () =>
              canReadChild(job.executionId) &&
              live.current === job.scope &&
              childJob.current === job,
            environment: { rootSessionId, viewSelection },
          };
          const target = { executionId: job.executionId, childSessionId: job.sessionId };
          const observed =
            readable.current && item && facts
              ? { observationId: facts.observationId, item }
              : undefined;
          const deferredBodies = deferredChildBodies;
          const removedDuringRead = new Set<string>();
          job.removedDuringRead = removedDuringRead;
          const refreshPreview =
            (job.changesBlocked !== undefined && !readable.current) ||
            (canReadChildWindow &&
              job.facts?.preview &&
              job.facts.historyCursor === undefined &&
              job.facts.presentation?.runs.some((run) => run.isActive));
          if ((!job.facts || refreshPreview) && canPreviewChild) {
            const recent = await readEnvironmentChild(
              { ...childRequest, preview: true, deferredBodies },
              target,
              observed,
            ).catch(() => undefined);
            job.abort.signal.throwIfAborted();
            if (!childRequest.isCurrent()) return;
            if (
              recent &&
              ((deferredBodies && recent.beforeSeq && recent.historyCursor !== undefined) ||
                recent.openingInputs?.length ||
                recent.messages.some(
                  (message) =>
                    (message.role === 'assistant' || message.role === 'user') &&
                    message.content.trim(),
                ))
            ) {
              const preview = recent.openingInputs?.length
                ? { ...recent, messages: [...recent.openingInputs, ...recent.messages] }
                : recent;
              const reading = advanceChildPreview(preview, job.facts);
              if (reading !== job.facts) {
                const prepared = prepareNativeHistoryOpening(
                  { storeId, sessionId: job.sessionId },
                  preview.messages,
                  job.abort.signal,
                );
                if (prepared) await prepared;
                if (!childRequest.isCurrent()) return;
                job.facts = reading;
                if (reading.historyCursor !== job.changesBlocked) job.changesBlocked = undefined;
                job.observedAt = Date.now();
                rememberChild(job, reading, job.observedAt);
                setChild({
                  scope: job.scope,
                  sessionId: job.sessionId,
                  executionId: job.executionId,
                  title: reading.session.title,
                  loading: true,
                  facts: reading,
                  observedAt: job.observedAt,
                });
                if (!recent.presentation?.window || !full) await afterNativePresentation(window);
                if (!childRequest.isCurrent()) return;
              }
              if (
                deferredBodies &&
                recent.presentation?.window &&
                (!job.changesStarted || refreshPreview) &&
                job.facts?.historyCursor !== undefined
              )
                void runChildChanges(job);
            }
          }
          const prior = job.facts;
          const beforeSeq = prior?.beforeSeq;
          const earlier = beforeSeq && job.earlierRequested === beforeSeq;
          if (!earlier) job.earlierRequested = undefined;
          if (earlier && deferredBodies && prior.historyCursor !== undefined) {
            const page = await readEnvironmentChild(
              {
                ...childRequest,
                preview: true,
                deferredBodies,
                earlier: {
                  beforeSeq,
                  upperSeq: prior.upperSeq,
                  contextSelectionId: prior.session.contextSelectionId,
                },
              },
              target,
              observed,
            );
            if (!childRequest.isCurrent()) return;
            if (
              page.beforeSeq === undefined ||
              page.historyCursor === undefined ||
              BigInt(page.historyCursor) < BigInt(prior.historyCursor)
            )
              throw new ClientError('background_child_history_mismatch');
            await prepareNativeHistoryOpening(
              { storeId, sessionId: job.sessionId },
              page.messages,
              job.abort.signal,
              true,
            );
            if (!childRequest.isCurrent() || !job.facts) return;
            const reading = prependChildPages(job.facts, [page], removedDuringRead);
            job.earlierRequested = undefined;
            job.facts = reading;
            rememberChild(job, reading, job.observedAt ?? Date.now());
            setChild((current) =>
              current?.scope === job.scope && job.facts === reading
                ? { ...current, facts: reading }
                : current,
            );
          }
          const previousDisplay = job.facts;
          if (!job.changesStarted && previousDisplay?.historyCursor !== undefined)
            void runChildChanges(job);
          if (!readable.current) {
            // The exact preview and its cursor already own the visible transcript.
            // Full detail and controls wait for ordinary parent admission.
            job.awaitingParent = true;
            job.full ||= full;
            job.removedDuringRead = undefined;
            if (!previousDisplay) throw new ClientError('background_child_unavailable');
            return;
          }
          const bounded =
            deferredBodies &&
            previousDisplay?.beforeSeq &&
            previousDisplay.historyStart === 'unconfirmed' &&
            previousDisplay.historyCursor !== undefined;
          const verified = await readEnvironmentChild(
            {
              ...childRequest,
              incremental: !full && !earlier,
              previous: bounded || (!full && !earlier) ? previousDisplay : undefined,
              deferredBodies,
            },
            target,
            observed,
          );
          const observedAt = Date.now();
          job.title = verified.session.title;
          if (
            !readable.current ||
            job.abort.signal.aborted ||
            live.current !== job.scope ||
            childJob.current !== job
          )
            return;
          job.removedDuringRead = undefined;
          const currentDisplay = job.facts;
          let reading = verified;
          if (
            currentDisplay?.historyCursor !== undefined &&
            verified.historyCursor !== undefined &&
            BigInt(currentDisplay.historyCursor) > BigInt(verified.historyCursor) &&
            currentDisplay.session.contextSelectionId === verified.session.contextSelectionId
          ) {
            const previousById = new Map(previousDisplay?.messages.map((row) => [row.id, row]));
            const updated = currentDisplay.messages.filter(
              (message) => previousById.get(message.id) !== message,
            );
            reading = mergeChildMessages(verified, currentDisplay, updated, [...removedDuringRead]);
          }
          const result = retainChildDisplay(reading, currentDisplay);
          // Catch up from a recalibrated cursor or a new notice. Replaying
          // the same failed cursor without either would loop indefinitely.
          const unblocked =
            job.changesBlocked !== undefined &&
            (job.changesQueued ||
              (result.historyCursor !== undefined &&
                BigInt(result.historyCursor) > BigInt(job.changesBlocked)));
          job.changesBlocked = undefined;
          job.facts = result;
          job.observedAt = observedAt;
          job.cached = undefined;
          if (full || result !== previousDisplay) rememberChild(job, result, observedAt);
          startTransition(() =>
            setChild((current) => {
              const facts = job.facts;
              if (
                live.current !== job.scope ||
                childJob.current !== job ||
                (current &&
                  current.facts === facts &&
                  current.title === job.title &&
                  !current.loading &&
                  !current.error)
              )
                return current;
              return {
                scope: job.scope,
                sessionId: job.sessionId,
                executionId: job.executionId,
                title: job.title,
                loading: false,
                facts,
                observedAt: job.observedAt,
              };
            }),
          );
          if (unblocked) void runChildChanges(job);
        } catch (cause) {
          job.removedDuringRead = undefined;
          // The next revision revalidates the whole history after a failed read.
          job.full = true;
          if (
            canReadChild(job.executionId) &&
            !job.abort.signal.aborted &&
            live.current === job.scope &&
            childJob.current === job
          )
            setChild({
              scope: job.scope,
              sessionId: job.sessionId,
              executionId: job.executionId,
              title: job.title,
              loading: false,
              facts: job.facts,
              observedAt: job.observedAt,
              error: safeError(cause),
            });
        }
      }
    } finally {
      job.running = false;
    }
  }
  async function runChildChanges(job: ChildJob) {
    job.changesQueued = true;
    const isCurrent = () =>
      canReadChild(job.executionId) &&
      !job.abort.signal.aborted &&
      live.current === job.scope &&
      childJob.current === job;
    if (
      job.changesRunning ||
      !canPreviewChild ||
      !bridge ||
      !storeId ||
      !rootSessionId ||
      !viewSelection ||
      !job.executionId ||
      !isCurrent()
    )
      return;
    const { executionId, sessionId } = job;
    job.changesRunning = true;
    try {
      while (job.changesQueued && isCurrent()) {
        const previous = job.facts;
        if (previous?.historyCursor === undefined || previous.historyCursor === job.changesBlocked)
          return;
        job.changesStarted = true;
        job.changesQueued = false;
        const context = {
          bridge,
          generation,
          storeId,
          previous,
          changes: true as const,
          deferredBodies: deferredChildBodies,
          signal: job.abort.signal,
          isCurrent,
          environment: { rootSessionId, viewSelection },
        };
        const observed =
          !independent.current && readable.current && latest.current?.scope === job.scope
            ? latest.current.facts
            : undefined;
        const item = observed?.items.find(
          (entry) =>
            entry.execution.id === executionId && entry.execution.childSessionId === sessionId,
        );
        try {
          const delta = await readEnvironmentChild(
            context,
            { executionId, childSessionId: sessionId },
            item && observed ? { item, observationId: observed.observationId } : undefined,
          );
          if (!isCurrent()) return;
          void prepareNativeHistoryPage({ storeId, sessionId }, delta.messages, job.abort.signal);
          const nextCursor = delta.historyCursor!;
          if (delta.changes!.upperCursor !== nextCursor) job.changesQueued = true;
          const current = job.facts;
          if (
            current?.historyCursor === undefined ||
            current.session.contextSelectionId !== delta.session.contextSelectionId ||
            BigInt(nextCursor) <= BigInt(current.historyCursor)
          )
            continue;
          const removedIds = delta.changes!.removedIds;
          const reading = retainChildDisplay(
            mergeChildMessages(current, delta, delta.messages, removedIds),
            current,
          );
          for (const id of removedIds) job.removedDuringRead?.add(id);
          for (const message of delta.messages) job.removedDuringRead?.delete(message.id);
          const observedAt = Date.now();
          job.facts = reading;
          job.observedAt = observedAt;
          rememberChild(job, reading, observedAt);
          setChild((displayed) =>
            isCurrent() && job.facts === reading && displayed?.scope === job.scope
              ? { ...displayed, facts: reading, observedAt }
              : displayed,
          );
          if (
            delta.messages.some(
              (row) =>
                row.role === 'tool' ||
                row.deferredText ||
                row.images?.length ||
                row.files?.length ||
                nativeChildSteeringSource(row),
            )
          ) {
            job.queued = true;
            void runChild(job);
          }
        } catch {
          if (!isCurrent() || job.facts?.historyCursor !== previous.historyCursor) continue;
          job.changesBlocked = previous.historyCursor;
          job.full = true;
          job.queued = true;
          void runChild(job);
          return;
        }
      }
    } finally {
      job.changesRunning = false;
    }
  }
  function openChild(sessionId: string, executionId?: string) {
    if (
      !bridge ||
      !scope ||
      !storeId ||
      !rootSessionId ||
      !viewSelection ||
      !canReadChild(executionId)
    )
      return;
    const active = childJob.current;
    if (
      active?.scope === scope &&
      active.sessionId === sessionId &&
      (executionId === undefined || active.executionId === executionId) &&
      !active.abort.signal.aborted
    )
      return;
    const previous =
      executionId !== undefined &&
      child?.scope === scope &&
      child.sessionId === sessionId &&
      child.executionId === executionId &&
      child.facts &&
      child.observedAt !== undefined
        ? { scope, facts: child.facts, observedAt: child.observedAt }
        : undefined;
    const retained =
      previous ??
      (executionId
        ? cachedChild(
            sessionId,
            executionId,
            latest.current?.scope === scope ? latest.current.facts : undefined,
          )
        : undefined);
    const displayed = lastDisplayedChild.current;
    const verified = displayed?.child.facts;
    const resumed =
      !retained &&
      independent.current &&
      displayed?.owner === childDisplayOwner &&
      displayed?.child.scope !== scope &&
      displayed?.child.sessionId === sessionId &&
      displayed.child.executionId === executionId &&
      verified?.historyCursor !== undefined
        ? { ...verified, control: undefined }
        : undefined;
    childNavigation.current = { scope, sessionId, executionId };
    childRead.current?.abort();
    warmNativeHistoryWorker({ storeId, sessionId });
    const abort = new AbortController();
    childRead.current = abort;
    const job: ChildJob = {
      scope,
      sessionId,
      executionId,
      title:
        latest.current?.scope === scope && executionId
          ? latest.current.facts?.items.find(
              (item) =>
                item.execution.id === executionId && item.execution.childSessionId === sessionId,
            )?.childSession?.title
          : undefined,
      targetResolved: executionId !== undefined,
      abort,
      running: false,
      queued: true,
      // The same live selection can continue its previously verified stable prefix.
      full: !canPreviewChild || retained?.scope !== scope,
      cached: retained,
      facts: retained?.facts ?? resumed,
      observedAt: retained?.observedAt ?? (resumed ? displayed?.child.observedAt : undefined),
    };
    childJob.current = job;
    setChild({
      scope,
      sessionId,
      executionId,
      title: job.title,
      loading: true,
      facts: retained?.facts,
      observedAt: retained?.observedAt,
    });
    void runChild(job);
  }
  function closeChild() {
    childNavigation.current = undefined;
    childRead.current?.abort();
    childJob.current = undefined;
    setChild(undefined);
  }
  function retryChild(target: Child) {
    const navigation = childNavigation.current;
    if (
      target.loading ||
      !canReadChild(target.executionId) ||
      live.current !== target.scope ||
      navigation?.scope !== target.scope ||
      navigation.sessionId !== target.sessionId ||
      navigation.executionId !== target.executionId
    )
      return;
    const job = childJob.current;
    if (job?.running) return;
    if (
      job &&
      job.scope === navigation.scope &&
      job.sessionId === navigation.sessionId &&
      job.executionId === navigation.executionId &&
      !job.abort.signal.aborted
    ) {
      // Reuse the current reader and its verified transcript. Fresh reads still
      // check the original directory and dispatch identity before publication.
      job.full = true;
      job.queued = true;
      setChild((previous) => (previous === target ? { ...previous, loading: true } : previous));
      void runChild(job);
    } else openChild(target.sessionId, target.executionId);
  }
  // A completed directory revision queues one tail read; changes during a read coalesce.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The owned job captures its exact navigation scope.
  useEffect(() => {
    if ((unavailable || paused) && !independentChildReading) {
      childRead.current?.abort();
      childJob.current = undefined;
      if (child && child.scope === scope)
        setChild((previous) =>
          previous && previous.scope === scope
            ? {
                ...previous,
                loading: paused && !previous.error,
                error: paused ? previous.error : 'environment_unavailable',
              }
            : previous,
        );
      return;
    }
    if (!readable.current || deferDirectory || view?.scope !== scope || view?.busy) return;
    const job = childJob.current;
    if (
      job &&
      job.scope === scope &&
      job.awaitingParent &&
      pendingRead.current?.scope !== scope &&
      (view?.facts || view?.error)
    ) {
      job.awaitingParent = undefined;
      job.queued = true;
      void runChild(job);
      return;
    }
    if (!view?.facts) return;
    const navigation = childNavigation.current;
    if (!job && navigation && navigation.scope === scope) {
      openChild(navigation.sessionId, navigation.executionId);
      return;
    }
    if (!job || job.scope !== scope || job.directoryFacts === view.facts) return;
    job.queuedDirectoryFacts = view.facts;
    job.queued = true;
    void runChild(job);
  }, [
    view?.facts,
    view?.busy,
    view?.error,
    scope,
    unavailable,
    paused,
    awaitingFreshRead,
    independentChildReading,
    deferDirectory,
  ]);

  const current = view?.scope === scope ? view : undefined,
    display =
      current?.display ??
      (cacheKey || previewKey ? cache.current.get(cacheKey ?? previewKey!) : undefined),
    stale = !!current?.error || (!paused && unavailable),
    busy = !stale && (paused || holdDirectory || !current?.facts || current.busy || controlBlocked);
  const shellReadAvailable =
    !!bridge && !!scope && readable.current && !stale && !!(current?.facts || current?.busy);
  const labels = useRef<{ scope: string; names: Map<string, string> } | undefined>(undefined);
  const [, updateLabels] = useState(0);
  const observedFacts = current?.facts;
  const observedRows = current?.display?.rows;
  const hasShellReceipt = useEffectEvent((executionId: string) => shellCommands?.has(executionId));
  useEffect(() => {
    if (
      !summaryVisible ||
      !bridge ||
      !scope ||
      !shellReadAvailable ||
      !observedFacts ||
      !observedRows
    )
      return;
    if (labels.current?.scope !== scope) labels.current = { scope, names: new Map() };
    const { names } = labels.current;
    const controller = new AbortController();
    const visibleShells = observedRows
      .filter(
        (row) => row.kind === 'shell' && (row.status === 'running' || row.status === 'stopping'),
      )
      .map((row) => row.executionId);
    const retained = new Set(visibleShells);
    for (const executionId of names.keys())
      if (!retained.has(executionId)) names.delete(executionId);
    const ids = visibleShells.filter(
      (executionId) => !names.has(executionId) && !hasShellReceipt(executionId),
    );
    const load = async () => {
      for (let index = 0; index < ids.length && !controller.signal.aborted; index += 8) {
        await Promise.all(
          ids.slice(index, index + 8).map(async (executionId) => {
            const command = await readNativeShellCommand(
              bridge,
              {
                generation,
                viewSelection: observedFacts.observationId,
                executionId,
              },
              true,
              controller.signal,
            ).catch(() => undefined);
            if (!command || controller.signal.aborted || live.current !== scope) return;
            names.set(executionId, command);
            updateLabels((value) => value + 1);
          }),
        );
      }
    };
    void load();
    return () => controller.abort();
  }, [bridge, scope, generation, shellReadAvailable, observedFacts, observedRows, summaryVisible]);
  const shellLabels = labels.current?.scope === scope ? labels.current?.names : undefined;
  async function resolveShellOutput(executionId: string, signal: AbortSignal) {
    const reading = pendingRead.current;
    const facts =
      reading && reading.scope === scope
        ? await waitForNativeDirectory(reading.promise, signal)
        : latest.current?.scope === scope
          ? latest.current?.facts
          : undefined;
    signal.throwIfAborted();
    const item = facts?.items.find((entry) => entry.execution.id === executionId);
    if (
      !scope ||
      !storeId ||
      live.current !== scope ||
      !readable.current ||
      !facts ||
      !item ||
      item.execution.childSessionId ||
      item.execution.definitionId !== 'shell.command'
    )
      throw new ClientError('background_output_unavailable');
    return {
      generation,
      viewSelection: facts.observationId,
      historyEpoch,
      storeId,
      originStoreId: item.execution.originStoreId,
      sessionId: item.session.id,
      workspaceId: item.session.workspaceId,
      executionId,
    };
  }
  const blocked = new Set(
    submissions
      ?.filter(
        (row) =>
          row.scope.storeId === storeId &&
          row.target.kind === 'execution' &&
          row.request.kind === 'execution.cancel' &&
          row.phase !== 'rejected',
      )
      .map((row) => row.target.id),
  );
  async function stop(execution: BackgroundExecutionSummary) {
    const facts = current?.facts,
      item = facts?.items.find((entry) => entry.execution.id === execution.executionId);
    if (
      !bridge ||
      !scope ||
      stale ||
      busy ||
      !facts ||
      !item ||
      item.execution.childSessionId ||
      !execution.canStop ||
      blocked.has(execution.executionId) ||
      stopBusy.current?.scope === scope
    )
      return;
    const stoppingJob = { scope, wait: new AbortController() };
    stopBusy.current = stoppingJob;
    const commandId = crypto.randomUUID();
    setStopping(execution.executionId);
    setStopNotice(undefined);
    let submitted = false;
    try {
      // Freeze only this scope's directory observation until Main has completed
      // its fresh prepare/submit checks. Existing reads retain their own owner.
      const reading = pendingRead.current;
      const fresh =
        reading?.scope === scope
          ? await waitForNativeDirectory(reading.promise, stoppingJob.wait.signal)
          : latest.current?.scope === scope
            ? latest.current.facts
            : undefined;
      if (live.current !== scope || stoppingJob.wait.signal.aborted) return;
      if (
        control.current.unavailable ||
        control.current.controlUnavailable ||
        !fresh ||
        !environmentDisplay(fresh.items, storeId!).rows.some(
          (row) => row.executionId === execution.executionId && row.canStop,
        )
      ) {
        setStopNotice({ key: 'stopNotSubmittedStateOrPermissionsChanged' });
        return;
      }
      submitted = true;
      const result = await bridge.request({
        method: 'background.stop',
        surface: 'environment',
        generation,
        observationId: fresh.observationId,
        executionId: execution.executionId,
        commandId,
      });
      if (live.current !== scope || stoppingJob.wait.signal.aborted) return;
      if (
        result &&
        'status' in result &&
        'id' in result &&
        result.id === commandId &&
        (result.status === 'accepted' || result.status === 'applied')
      )
        setStopNotice({ key: 'stopAcceptedWaitingForExecutionStatus' });
      else
        setStopNotice({
          key: 'stopUnconfirmedCheckOriginalRequestWithoutResubmitting',
          args: [commandId],
        });
    } catch (cause) {
      if (live.current === scope && !stoppingJob.wait.signal.aborted)
        setStopNotice(
          submitted
            ? {
                key: 'originalStopRequestVerifyInOriginalPanel',
                args: [commandId, safeError(cause)],
              }
            : { key: 'stopNotSubmitted', args: [safeError(cause)] },
        );
    } finally {
      if (stopBusy.current === stoppingJob) stopBusy.current = undefined;
      if (live.current === scope && !stoppingJob.wait.signal.aborted) {
        setStopping(undefined);
        setRefresh((value) => value + 1);
        void onChanged();
      }
    }
  }

  const scopedChild = child?.scope === scope ? child : undefined;
  useLayoutEffect(() => {
    if (childDisplayOwner && (!unavailable || independentChildReading) && scopedChild?.facts)
      lastDisplayedChild.current = {
        owner: childDisplayOwner,
        child: scopedChild,
        interrupted: false,
      };
    else if (lastDisplayedChild.current?.owner !== childDisplayOwner)
      lastDisplayedChild.current = undefined;
    else if (connectionInterrupted && lastDisplayedChild.current)
      lastDisplayedChild.current.interrupted = true;
    if (childDisplayOwner && !unavailable && current?.display)
      lastDisplayedAgents.current = { owner: childDisplayOwner, agents: current.display.agents };
    else if (lastDisplayedAgents.current?.owner !== childDisplayOwner)
      lastDisplayedAgents.current = undefined;
  }, [
    childDisplayOwner,
    connectionInterrupted,
    current?.display,
    unavailable,
    independentChildReading,
    scopedChild,
  ]);
  // A transport interruption retires the read epoch. Its already displayed
  // child may stay readable under the same root selection while IO is paused.
  const interruptedChild =
    lastDisplayedChild.current &&
    lastDisplayedChild.current.owner === childDisplayOwner &&
    (connectionInterrupted ||
      lastDisplayedChild.current.interrupted ||
      lastDisplayedChild.current.child.scope !== scope) &&
    (!scopedChild ||
      (scopedChild.sessionId === lastDisplayedChild.current.child.sessionId &&
        scopedChild.executionId === lastDisplayedChild.current.child.executionId))
      ? {
          ...lastDisplayedChild.current.child,
          scope: scope ?? lastDisplayedChild.current.child.scope,
          displayOnly: true as const,
          loading: !connectionInterrupted && !scopedChild?.error,
          error: connectionInterrupted ? 'environment_unavailable' : scopedChild?.error,
        }
      : undefined;
  const visibleChild = scopedChild?.facts ? scopedChild : (interruptedChild ?? scopedChild);
  useEffect(() => {
    const work = new Map<string, () => unknown | Promise<unknown>>();
    if (
      scope &&
      (readable.current || independentChildReading) &&
      document.visibilityState !== 'hidden'
    ) {
      const directoryKey = `${scope}:directory`;
      if (current?.error || (recovery.current.has(directoryKey) && busy))
        work.set(directoryKey, () => {
          if (live.current === scope && readable.current && !busy) setRefresh((value) => value + 1);
        });
      const childKey = `${scope}:child:${visibleChild?.sessionId}:${visibleChild?.executionId}`;
      if (
        visibleChild &&
        (visibleChild.error ||
          visibleChild.facts?.presentation?.unavailable ||
          (recovery.current.has(childKey) && visibleChild.loading))
      )
        work.set(childKey, () => retryChild(visibleChild));
    }
    recovery.current.reconcile(work);
  });
  useEffect(() => {
    const changed = () => recoveryVisibilityChanged((value) => value + 1);
    document.addEventListener('visibilitychange', changed);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      recovery.current.close();
    };
  }, []);

  return {
    child: visibleChild,
    advanceChild: (notice: NativeHistoryChange) => {
      const job = childJob.current;
      if (
        !job ||
        job.scope !== scope ||
        job.sessionId !== notice.sessionId ||
        notice.generation !== generation ||
        notice.storeId !== storeId ||
        notice.viewSelection !== viewSelection ||
        notice.historyEpoch !== historyEpoch
      )
        return;
      if (canPreviewChild && job.facts?.historyCursor !== undefined) void runChildChanges(job);
      else {
        job.queued = true;
        void runChild(job);
      }
    },
    childForTab: (sessionId: string, executionId?: string): Child | undefined => {
      if (
        visibleChild?.sessionId === sessionId &&
        (executionId === undefined || visibleChild.executionId === executionId)
      )
        return visibleChild;
      if (!scope || !executionId || !canReadChild(executionId)) return;
      const cached = cachedChild(sessionId, executionId, current?.facts);
      return cached
        ? {
            scope,
            sessionId,
            executionId,
            title: cached.facts.session.title,
            loading: true,
            facts: cached.facts,
            observedAt: cached.observedAt,
          }
        : undefined;
    },
    setChildOpeningNeedsHistory: (sessionId: string, executionId: string, needed: boolean) => {
      const job = childJob.current;
      if (
        job &&
        job.scope === scope &&
        job.sessionId === sessionId &&
        job.executionId === executionId &&
        needed &&
        job.facts?.beforeSeq &&
        job.facts.historyCursor !== undefined &&
        job.facts.historyStart === 'unconfirmed' &&
        !job.earlierRequested &&
        !child?.error
      ) {
        job.earlierRequested = job.facts.beforeSeq;
        job.queued = true;
        void runChild(job);
      }
    },
    agentActivities:
      display?.agents ??
      ((connectionInterrupted || interruptedChild) &&
      lastDisplayedAgents.current?.owner === childDisplayOwner
        ? lastDisplayedAgents.current?.agents
        : undefined) ??
      [],
    childAgentIconSlots: display?.childAgentIconSlots ?? emptyChildAgentIconSlots,
    approvalOwners:
      !busy && !stale
        ? (current?.facts?.items.flatMap((item) => {
            const child = item.childSession,
              run = item.childRun;
            if (
              !child ||
              !run ||
              item.rootSession.id !== rootSessionId ||
              item.execution.originStoreId !== storeId ||
              child.rootSessionId !== rootSessionId ||
              item.execution.childSessionId !== child.id ||
              run.sessionId !== child.id ||
              run.originStoreId !== storeId ||
              run.rootWorkCommandId !== item.execution.rootWorkCommandId ||
              run.rootWorkSeq !== item.execution.rootWorkSeq
            )
              return [];
            return [{ storeId, sessionId: child.id, runId: run.id, title: child.title }];
          }) ?? [])
        : [],
    childScope: scope,
    childOutputs,
    childDisplayAvailable: !!scope && (readable.current || independentChildReading),
    childReadAvailable: !!bridge && !!scope && (readable.current || independentChildReading),
    childNavigationAvailable,
    childObservationUnavailable: unavailable && !independentChildReading,
    openChild,
    closeChild,
    closeChildIfOwned: (owner: { scope?: string; sessionId: string; executionId?: string }) => {
      const target = childNavigation.current;
      if (
        !target ||
        target.scope !== owner.scope ||
        target.sessionId !== owner.sessionId ||
        (owner.executionId !== undefined && target.executionId !== owner.executionId)
      )
        return;
      closeChild();
    },
    hasCard: !!(scope || previewKey),
    renderShell: (executionId: string, onTitleChange: (title: string) => void) => {
      if (!bridge || !scope) return null;
      const row = display?.rows.find((entry) => entry.executionId === executionId);
      return (
        <NativeShellDetail
          key={JSON.stringify([scope, executionId])}
          bridge={bridge}
          available={shellReadAvailable}
          command={shellCommands?.get(executionId)}
          onTitleChange={onTitleChange}
          status={!stale ? row?.status : undefined}
          resolveScope={(signal) => resolveShellOutput(executionId, signal)}
        />
      );
    },
    card: (overview?: ReactNode, closeButton?: ReactNode) =>
      scope || previewKey ? (
        <>
          <BackgroundExecutions
            id="session-environment-information"
            executions={
              display?.rows.map((row) => ({
                ...row,
                ...(row.kind === 'shell'
                  ? {
                      displayName:
                        shellCommands?.get(row.executionId) ?? shellLabels?.get(row.executionId),
                    }
                  : {}),
                ...(executionUnconfirmed &&
                ['queued', 'starting', 'running', 'stopping'].includes(row.status)
                  ? diagnostics
                    ? { activity: uiText('executionStatusUnverified') }
                    : {}
                  : visibleChild?.facts?.item.execution.id === row.executionId &&
                      !visibleChild.loading &&
                      !visibleChild.error
                    ? { activity: nativeChildActivity(visibleChild.facts) }
                    : {}),
                canStop: row.canStop && !blocked.has(row.executionId),
              })) ?? []
            }
            references={references}
            overview={overview}
            closeButton={closeButton}
            plan={plan}
            currentOnly
            stale={stale}
            busy={busy}
            stoppingExecutionId={stopping}
            onStop={(execution) => void stop(execution)}
            shellDetails={
              onOpenShell && {
                available: shellReadAvailable && !!current?.facts,
                onOpen: (execution) =>
                  onOpenShell(
                    execution.executionId,
                    execution.displayName?.split(/\r?\n/, 1)[0] || 'Shell',
                  ),
              }
            }
            subagentDetails={{
              sessionIdsByExecutionId: display?.children ?? new Map(),
              loading: !display && (current?.busy ?? true),
              error: diagnostics ? current?.error : undefined,
              onOpen: (sessionId, executionId) => {
                if (!onOpenChild) return void openChild(sessionId, executionId);
                if (
                  !childNavigationAvailable ||
                  !executionId ||
                  display?.children.get(executionId) !== sessionId
                )
                  return;
                const row = display?.rows.find((row) => row.executionId === executionId);
                onOpenChild(
                  sessionId,
                  executionId,
                  row?.displayName ?? uiText('subagent'),
                  row?.childAgentIdentity,
                );
              },
              onRefresh: () => setRefresh((value) => value + 1),
            }}
          />
          {diagnostics && stopNotice && (
            <p role="status">{uiText(stopNotice.key, stopNotice.args)}</p>
          )}
        </>
      ) : undefined,
  };
}
