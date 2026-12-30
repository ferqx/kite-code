import type { Interaction, Message } from '@kite-ai/client';
import {
  type NativeBridge,
  type NativeHistoryChange,
  type NativeSelection,
  recentConversationWindowRows,
  recentHistoryAfterSeq,
} from './native-bridge';
import { sameNativeDisplayValue } from './native-display-cache';
import { historyBudget } from './native-history-budget';
import { NativeHistoryCache, type NativeHistoryReading } from './native-history-cache';
import {
  mergeNativeHistoryRows,
  mergeNativeHistoryWindow,
  nativeHistoryPositions,
  nativeHistoryStart,
  nativeHistoryUserInput,
  readNativeHistoryChangeBatch,
  shouldPresentEarlierHistory,
} from './native-history-pages';
import {
  prepareNativeHistoryOpening,
  prepareNativeHistoryPage,
  warmNativeHistoryWorker,
} from './native-history-preparation';
import { NativeHistoryTail } from './native-history-tail';
import { afterNativePresentation } from './native-presentation-frame';
import { nativeReadDeadline } from './native-read-deadline';
import type {
  NativeRunFact,
  NativeToolExecution,
  NativeToolMessageFact,
} from './tool-messages-bridge';

export type NativeHistoryWindow = {
  messages: readonly Message[];
  openingInputIds?: ReadonlySet<string>;
  runs: NativeRunFact[];
  tools: NativeToolMessageFact[];
  executions: NativeToolExecution[];
  reviews: Interaction[];
  openingOutputs?: import('./output-files-bridge').NativeOpeningOutputs;
};

export type HistoryState = NativeHistoryReading & {
  phase: 'loading' | 'complete' | 'unavailable';
  /** What the current selection has verified, independent of displayed history. */
  cacheValidation?: 'pending' | 'matched';
  observation: 'pending' | 'recent' | 'baseline';
  window?: NativeHistoryWindow;
  highWaterSeq?: string;
  cursor?: string;
  error?: string;
};
type HistoryTarget = { upperSeq: string; cursor?: string; baselineCursor?: string; live?: boolean };
type HistoryScope = {
  generation: number;
  storeId: string;
  sessionId: string;
  selection: number;
  epoch: number;
  contextSelectionId?: string;
  previews?: boolean;
  window?: boolean;
};

function isHistoryChange(scope: HistoryScope | undefined, notice: NativeHistoryChange) {
  return (
    scope?.generation === notice.generation &&
    scope.storeId === notice.storeId &&
    scope.sessionId === notice.sessionId &&
    scope.selection === notice.viewSelection &&
    scope.epoch === notice.historyEpoch
  );
}
/** Full baselines seal placement; subsequent reads cover durable changes, including same-seq edits. */
export class NativeHistory {
  private scope?: HistoryScope;
  private run?: {
    readId: string;
    canceled: boolean;
    target: HistoryTarget;
    prepare: AbortController;
  };
  private tail?: NativeHistoryTail;
  private wanted?: HistoryTarget;
  private baseline?: HistoryTarget;
  private notice?: NativeHistoryChange;
  private pendingNotice?: NativeHistoryChange;
  private cursor?: string;
  private revision?: number;
  private observation: HistoryState['observation'] = 'pending';
  private openingNeedsHistory?: boolean;
  private window?: NativeHistoryWindow;
  private reading: NativeHistoryReading = { messages: [] };
  private positions = new Map<string, number>();
  private readonly inlineReasoningVersions = new WeakMap<Message, string>();
  private readonly checkpoints = new WeakMap<
    Message[],
    { scope: HistoryScope; cursor?: string; upperSeq: string }
  >();
  private cached = new NativeHistoryCache();
  private disposed = false;
  state: HistoryState = { ...this.reading, phase: 'loading', observation: 'pending' };
  private bridge: NativeBridge;
  private changed: (value: HistoryState, incremental?: boolean) => void;
  private readonly presentRecent: boolean;
  constructor(
    bridge: NativeBridge,
    changed: (value: HistoryState, incremental?: boolean) => void,
    presentRecent = false,
  ) {
    this.bridge = bridge;
    this.changed = changed;
    this.presentRecent = presentRecent;
  }
  private publish(
    phase: HistoryState['phase'],
    highWaterSeq?: string,
    error?: string,
    incremental = false,
  ) {
    // A whole applied cursor is reusable even while newer batches keep the page loading.
    const checkpointReady =
      phase === 'complete' || (phase === 'loading' && this.cursor !== undefined && !error);
    if (
      this.scope &&
      highWaterSeq &&
      ((checkpointReady && this.observation === 'baseline') ||
        (phase === 'loading' && this.observation === 'recent' && !error))
    )
      this.checkpoints.set(this.reading.messages, {
        scope: this.scope,
        cursor: this.cursor,
        upperSeq: highWaterSeq,
      });
    else if (phase === 'unavailable') this.checkpoints.delete(this.reading.messages);
    const saved = this.checkpoints.get(this.reading.messages);
    const scope = this.scope;
    const target = this.baseline;
    const versioned = saved?.scope.window || saved?.cursor !== undefined || scope?.window;
    const matched =
      scope &&
      scope.selection !== -1 &&
      saved?.cursor !== undefined &&
      saved.scope.generation === scope.generation &&
      saved.scope.epoch === scope.epoch &&
      saved.scope.storeId === scope.storeId &&
      saved.scope.sessionId === scope.sessionId &&
      saved.scope.contextSelectionId === scope.contextSelectionId &&
      saved.scope.previews === scope.previews &&
      saved.scope.window === scope.window &&
      saved.upperSeq === target?.upperSeq &&
      saved.cursor === target?.baselineCursor &&
      saved.cursor === target.cursor &&
      (!this.notice || BigInt(this.notice.cursor) <= BigInt(saved.cursor));
    if (phase === 'complete') {
      this.tail?.close();
      this.tail = undefined;
    }
    const project = this.observation !== 'pending' ? this.tail : undefined;
    const messages = project?.project(this.reading.messages, this.cursor) ?? this.reading.messages;
    this.state = {
      ...this.reading,
      messages,
      ...(phase === 'loading' && this.observation === 'pending' && versioned
        ? { cacheValidation: matched ? ('matched' as const) : ('pending' as const) }
        : {}),
      phase,
      observation: this.observation,
      ...(this.window
        ? {
            window:
              project && messages !== this.reading.messages
                ? {
                    ...this.window,
                    messages: project.project(this.window.messages.slice(), this.cursor),
                  }
                : this.window,
          }
        : {}),
      highWaterSeq,
      cursor: this.cursor,
      error,
    };
    this.changed(this.state, incremental);
  }
  setOpeningNeedsHistory(identity: string, needed: boolean) {
    const scope = this.scope;
    if (
      scope &&
      identity ===
        JSON.stringify([
          scope.generation,
          scope.storeId,
          scope.sessionId,
          scope.selection,
          scope.epoch,
        ])
    )
      this.openingNeedsHistory = needed;
  }
  close() {
    // Returning to an unchanged selection still requires a fresh reading after a pause.
    this.revision = undefined;
    this.cursor = undefined;
    this.observation = 'pending';
    this.tail?.close();
    this.tail = undefined;
    this.openingNeedsHistory = undefined;
    this.window = undefined;
    if (this.run && this.scope) {
      this.run.canceled = true;
      this.run.prepare.abort();
      void this.bridge
        .request({
          method: 'messages.close',
          generation: this.scope.generation,
          readId: this.run.readId,
        })
        .catch(() => {});
    }
    this.run = undefined;
    this.wanted = undefined;
    this.baseline = undefined;
    this.notice = undefined;
    this.pendingNotice = undefined;
  }
  /** Confirmed scope removal: release its cached data as well as its current read. */
  evictStore(storeId: string) {
    this.cached.evictStore(storeId);
    if (this.scope?.storeId === storeId) this.clearReading();
  }
  pause() {
    this.close();
    this.publish('loading', this.state.highWaterSeq);
  }
  clearReading() {
    this.close();
    this.scope = undefined;
    this.revision = undefined;
    this.install({ messages: [] });
    this.publish('loading');
  }
  clear() {
    this.cached.clear();
    this.clearReading();
  }
  /** Permanent owner teardown must not publish into an unmounted renderer. */
  dispose() {
    this.disposed = true;
    this.changed = () => {};
    this.clear();
  }
  preview(sessionId: string) {
    if (this.disposed) return;
    this.revision = undefined;
    const previous = this.scope;
    const pending = this.pendingNotice?.sessionId === sessionId ? this.pendingNotice : undefined;
    this.close();
    this.pendingNotice = pending;
    if (previous) {
      this.cached.save(previous.storeId, previous.sessionId, this.reading);
      const preview = this.cached.take(previous.storeId, sessionId) ?? { messages: [] };
      this.install(preview);
      this.scope = {
        ...previous,
        sessionId,
        selection: -1,
        contextSelectionId: this.checkpoints.get(preview.messages)?.scope.contextSelectionId,
      };
    } else this.install({ messages: [] });
    this.publish('loading');
  }
  select(generation: number, selection: NativeSelection, epoch = 0) {
    if (this.disposed) return;
    const scope = {
      generation,
      storeId: selection.storeId,
      sessionId: selection.session.id,
      selection: selection.viewSelection ?? selection.viewGeneration,
      epoch,
      contextSelectionId: selection.session.contextSelectionId,
      ...(selection.canReadHistoryPreviews === true ? { previews: true } : {}),
      ...(selection.canReadConversationWindow === true ? { window: true } : {}),
    };
    const sameScope = JSON.stringify(scope) === JSON.stringify(this.scope);
    const notice =
      this.pendingNotice && isHistoryChange(scope, this.pendingNotice)
        ? this.pendingNotice
        : this.notice && isHistoryChange(scope, this.notice)
          ? this.notice
          : undefined;
    const baseline = {
      upperSeq: selection.session.nextSeq,
      cursor: selection.historyTargetCursor ?? selection.historyCursor,
      baselineCursor: selection.historyCursor,
      live: selection.runs?.some(
        (run) =>
          run.isActive && run.sessionId === scope.sessionId && run.originStoreId === scope.storeId,
      ),
    };
    const target =
      notice && baseline.cursor !== undefined && BigInt(notice.cursor) > BigInt(baseline.cursor)
        ? { ...baseline, cursor: notice.cursor }
        : baseline;
    // A View read started before the last notification can carry an older cursor.
    if (sameScope) this.baseline = baseline;
    if (
      sameScope &&
      this.revision === selection.viewGeneration &&
      (target.cursor === undefined ||
        target.cursor === this.cursor ||
        target.cursor === this.wanted?.cursor ||
        target.cursor === this.run?.target.cursor) &&
      this.state.phase !== 'unavailable'
    )
      return;
    if (!sameScope) {
      if (this.presentRecent) warmNativeHistoryWorker(scope);
      const previous = this.scope;
      this.close();
      const sameObservation = previous?.generation === generation && previous.epoch === epoch;
      const sameReading =
        previous?.generation === generation &&
        previous.storeId === scope.storeId &&
        previous.sessionId === scope.sessionId &&
        (previous.contextSelectionId === scope.contextSelectionId || previous.selection !== -1) &&
        // A preview may have just taken an inactive snapshot from the old epoch.
        (sameObservation || previous.selection !== -1);
      // Reset invalidates cached observations, while the active reading remains read-only.
      // The new loading state still requires a full scan before actions resume.
      if (!sameObservation) this.cached.clear();
      else if (!sameReading && previous.sessionId !== scope.sessionId)
        this.cached.save(previous.storeId, previous.sessionId, this.reading);
      if (!sameReading) {
        const stored = this.cached.take(scope.storeId, scope.sessionId);
        this.install(
          stored &&
            this.checkpoints.get(stored.messages)?.scope.contextSelectionId ===
              scope.contextSelectionId
            ? stored
            : { messages: [] },
        );
      }
      this.scope = scope;
      this.publish('loading');
    }
    this.notice = notice;
    this.revision = selection.viewGeneration;
    this.baseline = baseline;
    this.wanted = target;
    this.tail?.advance(target.cursor);
    void this.drain();
  }
  advance(notice: NativeHistoryChange) {
    if (this.disposed) return;
    const baseline = this.baseline;
    if (
      baseline &&
      this.scope &&
      (this.scope.generation !== notice.generation ||
        this.scope.storeId !== notice.storeId ||
        this.scope.sessionId !== notice.sessionId ||
        this.scope.selection > notice.viewSelection ||
        (this.scope.selection === notice.viewSelection && this.scope.epoch > notice.historyEpoch))
    )
      return;
    // A notice may arrive while the selecting IPC is still resolving. That read
    // establishes the original Store, selection and baseline before we advance it.
    if (!isHistoryChange(this.scope, notice) || !baseline) {
      this.pendingNotice = notice;
      return;
    }
    if (
      !baseline.cursor ||
      BigInt(notice.cursor) <= BigInt(this.notice?.cursor ?? baseline.cursor) ||
      BigInt(notice.cursor) <= BigInt(baseline.cursor)
    )
      return;
    this.notice = notice;
    this.tail?.advance(notice.cursor);
    this.wanted = { ...baseline, cursor: notice.cursor };
    void this.drain();
  }
  private closeRead(generation: number, readId: string) {
    void this.bridge.request({ method: 'messages.close', generation, readId }).catch(() => {});
  }
  private async drain() {
    if (this.run || !this.scope || !this.wanted) return;
    const scope = this.scope,
      target = this.wanted,
      upperSeq = target.upperSeq,
      run = {
        readId: crypto.randomUUID(),
        canceled: false,
        target,
        prepare: new AbortController(),
      };
    this.wanted = undefined;
    const incremental =
      this.cursor !== undefined &&
      target.cursor !== undefined &&
      BigInt(this.cursor) <= BigInt(target.cursor);
    const lastReadMessage = this.state.messages.at(-1);
    if (!incremental && lastReadMessage && BigInt(upperSeq) < BigInt(lastReadMessage.seq)) {
      // A retained View can lag the message stream after reconnect. Its earlier
      // boundary cannot replace messages already read from the same session.
      this.revision = undefined;
      this.publish('loading', this.state.highWaterSeq, 'history_high_water_unavailable');
      return;
    }
    this.run = run;
    if (!incremental) this.publish('loading', this.state.highWaterSeq);
    const checkpointTask = historyBudget(run.prepare.signal);
    const scanned = new Map<string, number>();
    const baselineRows: Message[] = [];
    let afterSeq = '0';
    try {
      if (incremental) {
        await this.readChanges(scope, run, target as { upperSeq: string; cursor: string });
        return;
      }
      const checkpoint = this.checkpoints.get(this.reading.messages);
      const saved =
        checkpoint &&
        checkpoint.scope.generation === scope.generation &&
        checkpoint.scope.storeId === scope.storeId &&
        checkpoint.scope.sessionId === scope.sessionId &&
        checkpoint.scope.contextSelectionId === scope.contextSelectionId &&
        checkpoint.scope.epoch === scope.epoch &&
        checkpoint.scope.previews === scope.previews &&
        BigInt(checkpoint.upperSeq) <= BigInt(upperSeq)
          ? checkpoint
          : undefined;
      const resume =
        saved?.cursor &&
        target.baselineCursor &&
        BigInt(saved.cursor) <= BigInt(target.baselineCursor)
          ? { afterCursor: saved.cursor, upperCursor: target.baselineCursor }
          : undefined;
      const cold = !this.reading.messages.length;
      // A saved cursor may no longer be eligible in Main after the selection
      // changes. Restore the current live tail before any full scan fallback.
      const behindWindow =
        !!saved &&
        (BigInt(saved.upperSeq) < BigInt(upperSeq) ||
          (saved.cursor !== undefined &&
            target.baselineCursor !== undefined &&
            BigInt(saved.cursor) < BigInt(target.baselineCursor)));
      const readWindow =
        this.presentRecent && scope.window && (cold || target.live || behindWindow);
      const recentAfterSeq =
        this.presentRecent && cold ? recentHistoryAfterSeq(upperSeq) : undefined;
      if (readWindow && target.baselineCursor) {
        this.tail?.close();
        this.tail = new NativeHistoryTail(this.bridge, scope, target.baselineCursor, () => {
          if (
            this.scope === scope &&
            this.observation === 'recent' &&
            this.state.phase === 'loading'
          )
            this.publish('loading', this.state.highWaterSeq);
        });
        this.tail.advance(target.cursor);
      }
      if (readWindow || recentAfterSeq) {
        // Sequence slots are shared with commands. This bounded suffix may be
        // sparse, so the same fixed high-water baseline still follows it.
        const lower = BigInt(readWindow ? '0' : recentAfterSeq!);
        const recent = await nativeReadDeadline(
          this.bridge.request({
            method: 'messages',
            generation: scope.generation,
            sessionId: scope.sessionId,
            expectedStoreId: scope.storeId,
            readId: run.readId,
            upperSeq,
            ...(scope.previews || readWindow ? { previews: true } : {}),
            ...(readWindow
              ? { window: true, limit: recentConversationWindowRows }
              : { afterSeq: String(lower), limit: 200 }),
          }),
        ).catch(() => undefined);
        if (run.canceled || this.scope !== scope) return;
        if (
          recent &&
          'messages' in recent &&
          recent.highWaterSeq === upperSeq &&
          recent.nextAfterSeq === null &&
          !recent.changes &&
          (!readWindow || recent.window) &&
          // Older readers support sequence ranges but not previews. Admit only
          // a self-contained plain suffix, otherwise wait for the complete scan.
          (scope.previews ||
            readWindow ||
            (recent.messages.slice(-8).some((row) => row.role === 'user') &&
              recent.messages.every(
                (row) =>
                  (row.role === 'user' || row.role === 'assistant') &&
                  !row.originMessage &&
                  !row.agentMessage &&
                  !row.agentResult &&
                  !row.compression &&
                  !row.toolCalls?.length &&
                  !row.outputBody &&
                  !row.deferredText &&
                  !row.inputKind,
              ))) &&
          recent.messages.some((message) => message.role === 'assistant' || message.role === 'user')
        ) {
          const ids = new Set<string>();
          let last = lower;
          for (const message of recent.messages) {
            const seq = BigInt(message.seq);
            if (
              message.sessionId !== scope.sessionId ||
              ids.has(message.id) ||
              seq <= last ||
              seq > BigInt(upperSeq)
            )
              throw Error('history_page_sequence_mismatch');
            last = seq;
            ids.add(message.id);
          }
          if (recent.window) this.tail?.confirmOpening(recent.window.snapshotCursor);
          const suffix =
            scope.previews || readWindow
              ? recent.messages
              : recent.messages.slice(
                  recent.messages.findIndex(
                    (row, index) => index >= recent.messages.length - 8 && row.role === 'user',
                  ),
                );
          const latestPage = suffix.map((message) => this.retain(message, run.readId));
          const openingInputs =
            recent.window?.openingInputs?.map((message) => this.retain(message, run.readId)) ?? [];
          const latest = openingInputs.length ? [...openingInputs, ...latestPage] : latestPage;
          const before = recent.window?.nextBeforeSeq;
          const { messages, positions } = mergeNativeHistoryWindow(
            this.reading.messages,
            latest,
            this.positions,
          );
          this.install(
            {
              messages,
              historyStart: nativeHistoryStart(
                before,
                this.reading.historyStart === 'included' ? saved?.upperSeq : undefined,
              ),
            },
            positions,
          );
          if (recent.window) {
            const prepared = prepareNativeHistoryOpening(scope, latest, run.prepare.signal, cold);
            if (prepared) await prepared;
            if (run.canceled || this.scope !== scope) return;
          }
          if (recent.window)
            this.window = {
              messages: latest,
              openingInputIds: openingInputs.length
                ? new Set(openingInputs.map(({ id }) => id))
                : undefined,
              runs: recent.window.runs,
              tools: recent.window.tools,
              executions: recent.window.executions,
              reviews: recent.window.reviews,
              openingOutputs: recent.window.openingOutputs,
            };
          // A complete first window can seal its baseline without displaying a provisional tail.
          if (before !== null || resume) {
            this.observation = 'recent';
            this.publish('loading', upperSeq);
            // Measure the new viewport before serialized history pages compete with the opening.
            if (typeof window !== 'undefined') await afterNativePresentation(window);
            if (run.canceled || this.scope !== scope) return;
          }
          if (recent.window && this.window && !resume) {
            let beforeSeq = recent.window.nextBeforeSeq;
            const pages = [latestPage];
            const runs = new Map(this.window.runs.map((fact) => [fact.id, fact]));
            const tools = new Map(this.window.tools.map((fact) => [fact.messageId, fact]));
            const executions = new Map(this.window.executions.map((fact) => [fact.id, fact]));
            const reviews = new Map(this.window.reviews.map((fact) => [fact.id, fact]));
            const openingOutputs = this.window.openingOutputs;
            const windowFacts = (
              messages: Message[],
              supplemental: Message[] = [],
            ): NativeHistoryWindow => ({
              messages,
              openingInputIds: supplemental.length
                ? new Set(supplemental.map(({ id }) => id))
                : undefined,
              runs: [...runs.values()].sort((left, right) => left.createdAt - right.createdAt),
              tools: [...tools.values()],
              executions: [...executions.values()],
              reviews: [...reviews.values()],
              openingOutputs,
            });
            let hasOpeningInput = this.reading.messages.some(nativeHistoryUserInput);
            let snapshot = BigInt(recent.window.snapshotCursor);
            while (beforeSeq !== null) {
              await checkpointTask();
              const older = await nativeReadDeadline(
                this.bridge.request({
                  method: 'messages',
                  generation: scope.generation,
                  sessionId: scope.sessionId,
                  expectedStoreId: scope.storeId,
                  readId: run.readId,
                  upperSeq,
                  beforeSeq,
                  previews: true,
                  window: true,
                }),
              ).catch(() => undefined);
              if (run.canceled || this.scope !== scope) return;
              if (
                !older ||
                !('messages' in older) ||
                !older.window ||
                older.highWaterSeq !== upperSeq ||
                BigInt(older.window.snapshotCursor) < snapshot
              )
                break;
              let last = 0n;
              for (const message of older.messages) {
                const seq = BigInt(message.seq);
                if (
                  message.sessionId !== scope.sessionId ||
                  ids.has(message.id) ||
                  seq <= last ||
                  seq >= BigInt(beforeSeq)
                )
                  throw Error('history_page_sequence_mismatch');
                last = seq;
                ids.add(message.id);
              }
              const next = older.window.nextBeforeSeq;
              if (
                next !== null &&
                (next !== older.messages[0]?.seq || BigInt(next) >= BigInt(beforeSeq))
              )
                throw Error('history_page_cursor_mismatch');
              for (const fact of older.window.runs) runs.set(fact.id, fact);
              for (const fact of older.window.tools) tools.set(fact.messageId, fact);
              for (const fact of older.window.executions) executions.set(fact.id, fact);
              for (const fact of older.window.reviews) reviews.set(fact.id, fact);
              const retained: Message[] = [];
              for (const message of older.messages) {
                retained.push(this.retain(message, run.readId));
                if (retained.length % 128 === 0) await checkpointTask();
              }
              await prepareNativeHistoryPage(scope, retained, run.prepare.signal);
              if (run.canceled || this.scope !== scope) return;
              pages.push(retained);
              snapshot = BigInt(older.window.snapshotCursor);
              beforeSeq = next;
              if (
                beforeSeq !== null &&
                this.openingNeedsHistory !== false &&
                shouldPresentEarlierHistory(
                  retained,
                  beforeSeq,
                  this.openingNeedsHistory === true,
                  hasOpeningInput,
                )
              ) {
                // Only a not-yet-revealed viewport needs intermediate rows. Once
                // presented, accumulate older history for one baseline update.
                hasOpeningInput ||= retained.some(nativeHistoryUserInput);
                const supplemental = openingInputs.filter(({ id }) => !ids.has(id));
                const reading = [...supplemental, ...pages.slice().reverse().flat()];
                const { messages, positions } = mergeNativeHistoryWindow(
                  this.reading.messages,
                  reading,
                  this.positions,
                );
                this.install({ ...this.reading, messages }, positions);
                this.window = windowFacts(reading, supplemental);
                this.publish('loading', upperSeq);
              }
            }
            if (beforeSeq === null) {
              const messages: Message[] = [];
              const positions = new Map<string, number>();
              for (const page of pages.reverse())
                for (const row of page) {
                  positions.set(row.id, messages.length);
                  messages.push(row);
                  if (messages.length % 256 === 0) await checkpointTask();
                }
              if (messages.length > 512) await checkpointTask();
              if (run.canceled || this.scope !== scope) return;
              this.install({ messages, historyStart: 'included' }, positions);
              this.window = windowFacts(this.reading.messages);
              this.observation = 'baseline';
              this.cursor = target.baselineCursor;
              if (target.cursor !== this.cursor) this.wanted ??= target;
              this.publish(this.wanted ? 'loading' : 'complete', upperSeq);
              return;
            }
          }
        }
      }
      const largeBaseline = this.presentRecent && !scope.window && BigInt(upperSeq) > 512n;
      let canPreparePage = largeBaseline;
      let batchStart = 0;
      for (;;) {
        const page = await nativeReadDeadline(
          this.bridge.request({
            method: 'messages',
            generation: scope.generation,
            sessionId: scope.sessionId,
            expectedStoreId: scope.storeId,
            readId: run.readId,
            afterSeq,
            upperSeq,
            limit: 200,
            ...(afterSeq === '0' && resume ? { resume } : {}),
            ...(scope.previews ? { previews: true } : {}),
          }),
        );
        if (run.canceled || this.scope !== scope) return;
        if (!page || !('messages' in page) || page.highWaterSeq !== upperSeq)
          throw Error('history_page_identity_mismatch');
        let last = BigInt(afterSeq);
        const upper = BigInt(upperSeq);
        const pageIds = new Set<string>();
        for (const message of page.messages) {
          const sequence = BigInt(message.seq);
          if (
            message.sessionId !== scope.sessionId ||
            scanned.has(message.id) ||
            pageIds.has(message.id) ||
            sequence <= last ||
            sequence > upper
          )
            throw Error('history_page_sequence_mismatch');
          pageIds.add(message.id);
          last = sequence;
        }
        if (page.changes) {
          const delta = page.changes;
          const removed = new Set(delta.removedIds);
          if (
            !resume ||
            afterSeq !== '0' ||
            page.nextAfterSeq !== null ||
            delta.afterCursor !== resume.afterCursor ||
            delta.upperCursor !== resume.upperCursor ||
            delta.nextCursor !== resume.upperCursor ||
            removed.size !== delta.removedIds.length ||
            delta.removedIds.some((id) => pageIds.has(id))
          )
            throw Error('history_page_identity_mismatch');
          this.applyChanges(page.messages, removed, delta.nextCursor);
          if (this.reading.historyStart !== 'included')
            this.reading = { ...this.reading, historyStart: 'included' };
          this.observation = 'baseline';
          this.cursor = delta.nextCursor;
          if (target.cursor !== this.cursor) this.wanted ??= target;
          this.publish(this.wanted ? 'loading' : 'complete', upperSeq);
          return;
        }
        if (
          page.nextAfterSeq !== null &&
          (!page.messages.length || page.nextAfterSeq !== page.messages.at(-1)!.seq)
        )
          throw Error('history_page_cursor_mismatch');
        // Build the ordered index one verified page at a time, retaining
        // existing immutable rows. No second full traversal at EOF.
        for (const message of page.messages) {
          scanned.set(message.id, baselineRows.length);
          baselineRows.push(this.retain(message, run.readId));
          if (baselineRows.length % 128 === 0) await checkpointTask();
        }
        // One optional warm-up at a time. Skip pages while busy and stop
        // warming this scan on failure. Only verified reads gate EOF.
        if (canPreparePage && page.messages.length) {
          canPreparePage = false;
          void prepareNativeHistoryPage(
            scope,
            baselineRows.slice(-page.messages.length),
            run.prepare.signal,
          ).then((prepared) => {
            canPreparePage = prepared;
          });
        }
        if (page.nextAfterSeq === null) break;
        afterSeq = page.nextAfterSeq;
        // Fast local reads can finish before the next paint. Give navigation
        // and the visible suffix a frame between large batches of input.
        if (
          largeBaseline &&
          this.observation === 'recent' &&
          baselineRows.length - batchStart >= 800 &&
          typeof window !== 'undefined'
        ) {
          batchStart = baselineRows.length;
          await afterNativePresentation(window);
          if (run.canceled || this.scope !== scope) return;
        }
        await checkpointTask();
      }
      // EOF proves the complete reading, including removal or replacement of older records.
      if (baselineRows.length > 512) await checkpointTask();
      if (run.canceled || this.scope !== scope) return;
      this.install({ messages: baselineRows, historyStart: 'included' }, scanned);
      this.observation = 'baseline';
      this.cursor = target.baselineCursor;
      if (target.cursor !== target.baselineCursor) this.wanted ??= target;
      this.publish(this.wanted ? 'loading' : 'complete', upperSeq);
    } catch (error) {
      if (!run.canceled && this.scope === scope) {
        this.cursor = undefined;
        if (
          incremental &&
          ((error as { code?: string }).code === 'cursor_expired' ||
            (error as Error).message === 'cursor_expired')
        ) {
          // The retained reading stays visible; only a full baseline may resume coverage.
          this.observation = 'pending';
          this.wanted ??= target;
          this.publish('loading', this.state.highWaterSeq);
          return;
        }
        // A failed scan proves only its legal prefix; retain the last reading beyond it.
        // Failed recalibration must not replace a newer, already visible version.
        const retainedSequences = new Set(this.reading.messages.map((message) => message.seq));
        this.applyChanges(
          baselineRows.filter(
            (message) => !this.positions.has(message.id) && !retainedSequences.has(message.seq),
          ),
          new Set(),
        );
        const code = (error as { code?: string })?.code ?? (error as Error)?.message;
        this.publish('unavailable', this.state.highWaterSeq, code);
      }
    } finally {
      if (!scope.window) run.prepare.abort();
      if (this.run === run) this.run = undefined;
      this.closeRead(scope.generation, run.readId);
      if (!run.canceled && this.scope === scope && this.wanted) void this.drain();
    }
  }
  inlineReasoningRevision(message: Message) {
    return message.inlineReasoningBytes === undefined
      ? this.inlineReasoningVersions.get(message)
      : `bytes:${message.inlineReasoningBytes}`;
  }
  private install(
    reading: NativeHistoryReading,
    positions = nativeHistoryPositions(reading.messages),
  ) {
    this.reading = reading;
    this.positions = positions;
  }
  private retain(message: Message, revision: string, previous?: Message): Message {
    previous ??= this.reading.messages[this.positions.get(message.id) ?? -1];
    if (previous === message) return message;
    const retained = previous && sameNativeDisplayValue(previous, message) ? previous : message;
    // Older Services omit the byte count. A returned row may then have new reasoning
    // even when all its public fields stayed the same.
    if (
      retained.status === 'incomplete' &&
      retained.firstOutput === 'reasoning' &&
      !retained.outputBody &&
      retained.inlineReasoningBytes === undefined
    )
      this.inlineReasoningVersions.set(retained, revision);
    return retained;
  }
  private applyChanges(updates: Iterable<Message>, removed: Set<string>, revision?: string) {
    const next = mergeNativeHistoryRows(
      this.reading.messages,
      updates,
      removed,
      this.positions,
      revision ? (update, previous) => this.retain(update, revision, previous) : undefined,
    );
    if (next.messages !== this.reading.messages)
      this.reading = { ...this.reading, messages: next.messages };
    this.positions = next.positions;
  }
  private async readChanges(
    scope: NonNullable<NativeHistory['scope']>,
    run: NonNullable<NativeHistory['run']>,
    target: { upperSeq: string; cursor: string },
  ) {
    if (this.cursor === target.cursor) {
      if (this.state.phase !== 'complete') this.publish('complete', this.state.highWaterSeq);
      return;
    }
    while (this.cursor !== target.cursor) {
      const afterCursor = this.cursor!;
      const batch = await readNativeHistoryChangeBatch({
        sessionId: scope.sessionId,
        afterCursor,
        upperCursor: target.cursor,
        readPage: async (afterSeq, upperSeq) => {
          const page = await nativeReadDeadline(
            this.bridge.request({
              method: 'messages',
              generation: scope.generation,
              sessionId: scope.sessionId,
              expectedStoreId: scope.storeId,
              readId: run.readId,
              upperSeq,
              afterSeq,
              limit: 200,
              changes: { afterCursor, upperCursor: target.cursor },
            }),
          );
          if (run.canceled || this.scope !== scope) return;
          if (!page || !('messages' in page)) throw Error('history_page_identity_mismatch');
          return page;
        },
      });
      if (!batch || run.canceled || this.scope !== scope) return;
      // Commit one covered cursor batch atomically. Failed/late pages never delete old rows.
      this.applyChanges(batch.updates.values(), batch.removed, batch.nextCursor);
      this.cursor = batch.nextCursor;
      this.publish(
        this.state.phase !== 'complete' && (this.cursor !== target.cursor || this.wanted)
          ? 'loading'
          : 'complete',
        batch.upperSeq,
        undefined,
        true,
      );
    }
  }
}
