import { type BackgroundExecutionItem, ClientError } from '@kite-ai/client';
import { type BackgroundExecutionSummary, BackgroundExecutions } from '@kite-ai/ui/desktop';
import {
  type ReactNode,
  startTransition,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { NativeBackgroundChild } from './background-bridge';
import { type NativeAgentActivity, nativeAgentActivities } from './native-agent-activity';
import { readNativeBackground, readNativeBackgroundChild } from './native-background';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeHistoryChange,
  NativeSelection,
} from './native-bridge';
import { useNativeDiagnostics } from './native-diagnostics';
import { sameNativeDisplayValue } from './native-display-cache';
import { estimateNativeSnapshotBytes } from './native-history-cache';
import { readNativeShellCommand } from './native-job-output';
import { NativeMarkdownOwner } from './native-markdown';
import { afterNativePresentation } from './native-presentation-frame';
import { NativeSessionRecovery } from './native-session-recovery';
import { NativeShellDetail } from './native-shell-detail';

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
  facts?: NativeBackgroundChild;
  observedAt?: number;
  error?: string;
};

type ObservedChild = { scope: string; facts: NativeBackgroundChild; observedAt: number };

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
  if (sameOutputs && sameMessages) {
    const { modelOutputs: _outputs, messages: _messages, afterSeq: _afterSeq, ...display } = next;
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
    messages: sameMessages ? previous.messages : messages,
    modelOutputs: sameOutputs ? previous.modelOutputs : modelOutputs,
  };
}

const safeError = (cause: unknown) => {
  const code = (cause as { code?: string; message?: string })?.code ?? (cause as Error)?.message;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(code)
    ? code
    : 'environment_unavailable';
};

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
    return '等待你的批准';
  if (
    executions.some((execution) =>
      ['dispatching', 'running'].includes(execution.authorization?.check?.status ?? ''),
    )
  )
    return '正在自动审核';
  if (executions.some((execution) => execution.authorization?.check?.status === 'planned'))
    return '等待自动审核';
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
  preview,
  revision,
  historyEpoch = 0,
  unavailable,
  controlUnavailable = false,
  executionUnconfirmed = false,
  paused = false,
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
  /** Display identity only; it never supplies an observation, read scope or control permission. */
  preview?: { storeId: string; sessionId: string };
  revision: number;
  historyEpoch?: number;
  unavailable: boolean;
  controlUnavailable?: boolean;
  /** The root execution lock was observed released or could not be verified. Reads stay available. */
  executionUnconfirmed?: boolean;
  /** A known selection handoff pauses IO while retaining the displayed card. */
  paused?: boolean;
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
  const diagnostics = useNativeDiagnostics();
  const recovery = useRef(new NativeSessionRecovery());
  const [, recoveryVisibilityChanged] = useState(0);
  const root = selection?.session.parentSessionId === null ? selection : undefined,
    storeId = root?.storeId,
    rootSessionId = root?.session.id,
    viewSelection = root?.viewSelection;
  const scope =
    rootSessionId && viewSelection
      ? JSON.stringify([generation, historyEpoch, storeId, rootSessionId, viewSelection])
      : undefined;
  const cacheKey = rootSessionId
    ? JSON.stringify([generation, historyEpoch, storeId, rootSessionId])
    : undefined;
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
    [stopNotice, setStopNotice] = useState('');
  const pausedObservation = useRef<
    { view: typeof rawView; read: typeof pendingRead.current } | undefined
  >(undefined);
  const awaitingFreshRead = !!rawView && pausedObservation.current?.view === rawView;
  const view = rawView && (paused || awaitingFreshRead) ? { ...rawView, busy: true } : rawView;
  const deferDirectory = holdDirectory && !awaitingFreshRead;
  useLayoutEffect(() => {
    if (paused) pausedObservation.current = { view: rawView, read: pendingRead.current };
    // A replacement read/error owns the new raw object. Its preceding effect
    // cleanup has already aborted the retired read, so release the old Facts.
    else if (rawView !== pausedObservation.current?.view) pausedObservation.current = undefined;
  }, [paused, rawView]);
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
    directoryFacts?: Facts;
    queuedDirectoryFacts?: Facts;
    facts?: NativeBackgroundChild;
    observedAt?: number;
    cached?: ObservedChild;
    markdown?: NativeMarkdownOwner;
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
    if (stopNotice) setStopNotice('');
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
        readable.current &&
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
          if (live.current !== job.scope || !readable.current || childJob.current !== job) return;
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
            ...(item && facts
              ? { observationId: facts.observationId, item }
              : { exact: { executionId: job.executionId, childSessionId: job.sessionId } }),
            signal: job.abort.signal,
            isCurrent: () =>
              readable.current && live.current === job.scope && childJob.current === job,
            environment: { rootSessionId, viewSelection },
          };
          if (!job.facts && root?.canReadHistoryPreviews) {
            const recent = await readNativeBackgroundChild({
              ...childRequest,
              preview: true,
            }).catch(() => undefined);
            job.abort.signal.throwIfAborted();
            if (!childRequest.isCurrent()) return;
            if (
              recent?.messages.some(
                (message) =>
                  (message.role === 'assistant' || message.role === 'user') &&
                  message.content.trim(),
              )
            ) {
              job.facts = recent;
              job.observedAt = Date.now();
              rememberChild(job, recent, job.observedAt);
              setChild({
                scope: job.scope,
                sessionId: job.sessionId,
                executionId: job.executionId,
                title: recent.session.title,
                loading: true,
                facts: recent,
                observedAt: job.observedAt,
              });
              await afterNativePresentation(window);
              if (!childRequest.isCurrent()) return;
            }
          }
          const previousDisplay = job.facts;
          const verified = await readNativeBackgroundChild({
            ...childRequest,
            incremental: !full,
            previous: !full ? previousDisplay : undefined,
          });
          const observedAt = Date.now();
          job.title = verified.session.title;
          const result = retainChildDisplay(verified, previousDisplay);
          const owner =
            result.modelOutputs !== previousDisplay?.modelOutputs
              ? new NativeMarkdownOwner(job.abort.signal)
              : undefined;
          try {
            if (owner) for (const entry of result.modelOutputs) await owner.prepare(entry.snapshot);
            job.abort.signal.throwIfAborted();
          } catch (cause) {
            owner?.dispose();
            throw cause;
          }
          if (
            !readable.current ||
            job.abort.signal.aborted ||
            live.current !== job.scope ||
            childJob.current !== job
          ) {
            owner?.dispose();
            return;
          }
          if (owner) {
            job.markdown?.dispose();
            job.markdown = owner;
          }
          job.facts = result;
          job.observedAt = observedAt;
          job.cached = undefined;
          if (full || result !== previousDisplay) rememberChild(job, result, observedAt);
          startTransition(() =>
            setChild((current) => {
              if (
                live.current !== job.scope ||
                childJob.current !== job ||
                job.facts !== result ||
                (current?.facts === result &&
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
                facts: result,
                observedAt,
              };
            }),
          );
        } catch (cause) {
          // The next revision revalidates the whole history after a failed read.
          job.full = true;
          if (
            readable.current &&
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
  function openChild(sessionId: string, executionId?: string) {
    if (
      !bridge ||
      !scope ||
      !storeId ||
      !rootSessionId ||
      !viewSelection ||
      unavailable ||
      paused ||
      awaitingFreshRead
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
    childNavigation.current = { scope, sessionId, executionId };
    childRead.current?.abort();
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
      full: !root?.canReadHistoryPreviews || retained?.scope !== scope,
      cached: retained,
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
  function retryChild(target: Child, refreshDirectory = false) {
    const navigation = childNavigation.current;
    if (
      target.loading ||
      !readable.current ||
      live.current !== target.scope ||
      navigation?.scope !== target.scope ||
      navigation.sessionId !== target.sessionId ||
      navigation.executionId !== target.executionId
    )
      return;
    const job = childJob.current;
    if (job?.running) return;
    if (
      refreshDirectory &&
      latest.current?.scope === target.scope &&
      latest.current.error &&
      !pendingRead.current
    )
      setRefresh((value) => value + 1);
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
    if (unavailable || paused) {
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
    if (!view?.facts || view.busy) return;
    const job = childJob.current;
    const navigation = childNavigation.current;
    if (!job && navigation && navigation.scope === scope) {
      openChild(navigation.sessionId, navigation.executionId);
      return;
    }
    if (!job || job.scope !== scope || job.directoryFacts === view.facts) return;
    job.queuedDirectoryFacts = view.facts;
    job.queued = true;
    void runChild(job);
  }, [view?.facts, scope, unavailable, paused]);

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
    setStopNotice('');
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
        setStopNotice('停止尚未提交：执行状态或权限已变化，请刷新后核实。');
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
        setStopNotice('停止请求已受理，仍须等待实际执行状态。');
      else setStopNotice(`停止结果待核实：${commandId}。请查询原申请，不重复停止。`);
    } catch (cause) {
      if (live.current === scope && !stoppingJob.wait.signal.aborted)
        setStopNotice(
          submitted
            ? `原停止申请 ${commandId}：${safeError(cause)}。请在原申请面板核实。`
            : `停止尚未提交：${safeError(cause)}。`,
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

  const visibleChild = child?.scope === scope ? child : undefined;
  useEffect(() => {
    const work = new Map<string, () => unknown | Promise<unknown>>();
    if (scope && !paused && !unavailable && document.visibilityState !== 'hidden') {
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
      job.queued = true;
      void runChild(job);
    },
    childForTab: (sessionId: string, executionId?: string): Child | undefined => {
      if (
        visibleChild?.sessionId === sessionId &&
        (executionId === undefined || visibleChild.executionId === executionId)
      )
        return visibleChild;
      if (!scope || !executionId || unavailable) return;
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
    agentActivities: display?.agents ?? [],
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
    childDisplayAvailable: !!scope && !unavailable && !paused,
    childReadAvailable: !!bridge && !!scope && !unavailable && !paused && !awaitingFreshRead,
    childNavigationAvailable: !!bridge && !!scope && !paused,
    childObservationUnavailable: unavailable,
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
    refreshChild: () => {
      if (visibleChild) retryChild(visibleChild, true);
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
                    ? { activity: '执行状态待核实' }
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
                if (!bridge || !scope || paused || !executionId) return;
                const row = display?.rows.find((row) => row.executionId === executionId);
                onOpenChild(
                  sessionId,
                  executionId,
                  row?.displayName ?? '子 Agent',
                  row?.childAgentIdentity,
                );
              },
              onRefresh: () => setRefresh((value) => value + 1),
            }}
          />
          {diagnostics && stopNotice && <p role="status">{stopNotice}</p>}
        </>
      ) : undefined,
  };
}
