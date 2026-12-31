import {
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { useConversationActivity } from '../../conversation-activity';
import {
  conversationMessageNavigationTop,
  currentConversationMessage,
} from '../ConversationMessageNavigation';
import {
  type ConversationHistoryStart,
  type ConversationRowLayout,
  type ConversationScrollAnchor,
  captureConversationScrollAnchor,
  conversationRowRange,
  measureConversationRowLayout,
  restoreConversationScrollAnchor,
} from '../conversation-window';
import { useDesktopDiagnostics } from '../diagnostics';
import { pruneReadingState } from '../reading-state';
import type { Message, TurnActivity } from '../types';
import type {
  ReadingState,
  RetainedEntry,
  ToolActivityState,
  TraceProcessPresentation,
} from './messages';

// Button visibility is independent of the 1px tolerance for resuming follow.
const jumpVisibilityThreshold = 96;

export function useConversationState({
  messages: incomingMessages,
  loading: historyLoading,
  historyStart,
  openingInputIds,
  followInputId,
  earlierHistoryPending = false,
  onOpeningNeedsHistory,
  onEarlierHistory,
  initialPresentationPending = false,
  retainedPresentation = false,
  onPresentationReady,
  preserveReadingAnchor = false,
  windowHistory = false,
  restoreViewport = false,
  messageNavigation = false,
  turnActivity: incomingTurnActivity,

  selected,
  connected,
  initialReading,
  resumeVersion,
  saveReading,
  openFile,
  writeClipboardText,
  emptyState,
  childSessionIdsByTaskId,
  onOpenChildSession,
  onOpenAgentResultChild,
  renderMessage,
  renderMessageContent,
  renderMessageAttachments,
  renderMessageActions,
  renderTurnDiff,
  renderTurnOutputs,
  renderTurnDetails,
  focusMessage,
  renderToolActivity,
  traceTurns = false,
  deferredTools,
  pendingTraceToolTurns,
  renderReasoning,
  renderReasoningPreview,
  forkDivider,
  historyEntryFacts,
  plainHistoryFacts,
}: {
  messages: readonly Message[];
  loading: boolean;
  /** Coverage of the displayed history, independent of any in-flight read. */
  historyStart?: ConversationHistoryStart;
  /** Original inputs whose preceding history is still being filled. */
  openingInputIds?: ReadonlySet<string>;
  followInputId?: string;
  /** Earlier rows are still being read for the displayed window. */
  earlierHistoryPending?: boolean;
  onEarlierHistory?: () => void;
  onOpeningNeedsHistory?: (needed: boolean) => void;
  /** First mount waits for host-owned grouping; an already readable tree stays live. */
  initialPresentationPending?: boolean;
  /** Already presented history can resume before its background reader returns. */
  retainedPresentation?: boolean;
  /** The initial readable message tree has committed; this never grants read or write authority. */
  onPresentationReady?: () => void;
  /** Retain the visible message identity when the transcript changes size or resumes. */
  preserveReadingAnchor?: boolean;
  /** Keep older history out of the DOM until the reader approaches it. */
  windowHistory?: boolean;
  /** A saved viewport stays visible until its reading rows have been restored. */
  restoreViewport?: boolean;
  messageNavigation?: boolean;
  turnActivity?: TurnActivity;
  /** A branch boundary follows a complete history entry, or precedes the first entry. */
  forkDivider?: {
    afterMessageId: string | null;
    onOpenSource?: () => void;
    sourceUnavailable?: boolean;
  };

  selected: boolean;
  connected: boolean;
  initialReading?: ReadingState;
  resumeVersion?: number;
  saveReading: (state: ReadingState) => void;
  openFile?: (path: string) => void;
  writeClipboardText?: (text: string) => Promise<void>;
  emptyState?: { title: string; detail: string } | null;
  childSessionIdsByTaskId?: ReadonlyMap<string, string>;
  onOpenChildSession?: (childSessionId: string) => void;
  onOpenAgentResultChild?: (messageId: string, executionId: string) => void;
  /** Public-body hosts supply their verified content reader without fabricating legacy tool facts. */
  renderMessage?: (message: Message) => ReactNode;
  /** Verified body reader within the original message and copy controls. */
  renderMessageContent?: (message: Message, open?: boolean) => ReactNode;
  /** Attachment presentation outside the user text bubble, sharing the same message identity. */
  renderMessageAttachments?: (message: Message) => ReactNode;
  renderMessageActions?: (message: Message) => ReactNode;
  renderTurnDiff?: (
    turnId: string,
    conversationTurnId?: string,
    snapshotOnly?: boolean,
  ) => ReactNode;
  renderTurnOutputs?: (target: {
    turnId: string;
    finalMessageId?: string;
    finalReplyText?: string;
    terminalStatus?: Message['turnTerminalStatus'];
  }) => ReactNode;
  renderTurnDetails?: (target: {
    turnId: string;
    terminalStatus: NonNullable<Message['turnTerminalStatus']>;
  }) => ReactNode;
  focusMessage?: (
    | { presentationKey: string; messageId?: never }
    | {
        messageId: string;
        presentationKey?: never;
      }
  ) & {
    /** Return false while the host's original message body is still being read. */
    reveal: (element: HTMLElement) => boolean;
    /** A preview can anchor reading without taking focus from the selected tab. */
    moveFocus?: false;
    onFocused?: () => void;
  };
  /** Host-adapted tool facts within the original grouping and reading state. */
  renderToolActivity?: (messages: readonly Message[], state: ToolActivityState) => ReactNode;
  /** Native conversation: group consecutive reasoning and tools around public prose. */
  traceTurns?: boolean;
  /** Saved tool runs requiring presentation facts only after visibility or disclosure. */
  deferredTools?: {
    turns: ReadonlyMap<string, 'open' | 'visible'>;
    request: (ids: readonly string[]) => void;
  };
  /** Saved Turns with receipts whose first presentation is still being verified. */
  pendingTraceToolTurns?: ReadonlySet<string>;
  renderReasoningPreview?: (message: Message) => ReactNode;
  renderReasoning?: (message: Message, open: boolean) => ReactNode;
  /** Exact host facts read by a saved entry's renderers, including read authority and output revisions. */
  historyEntryFacts?: (messages: readonly Message[], turnId?: string) => readonly unknown[];
  /** Whole-history host facts for ordinary saved prose, including original rows and output readers. */
  plainHistoryFacts?: readonly unknown[];
}) {
  const traceContentId = useId();
  const presented = useRef(false);
  // Warm readers restore their saved anchor. Only a fresh native reader starts
  // at the end, and only once its first real rows have mounted.
  const [openAtEnd] = useState(
    () =>
      windowHistory &&
      !initialReading &&
      !restoreViewport &&
      !retainedPresentation &&
      !focusMessage,
  );
  const readyHistoryListener = useRef<typeof onOpeningNeedsHistory>(undefined);
  const [openingViewportReady, setOpeningViewportReady] = useState(false);
  const missingEarlierHistory = historyStart === 'unconfirmed';
  const [restoreRows, setRestoreRows] = useState(() => {
    const layout = !windowHistory && preserveReadingAnchor ? initialReading?.rowLayout : undefined;
    if (!layout) return;
    const top = initialReading!.follow ? layout.rowEnd : initialReading!.top;
    return { layout, ...conversationRowRange(layout, top) };
  });
  const restoringRows =
    !!restoreRows && (restoreRows.from > 0 || restoreRows.to < restoreRows.layout.keys.length);
  // With no measured layout, reveal the tail first and add preceding rows in
  // small commits. Existing reading anchors keep their original restoration path.
  const [firstRowKey, setFirstRowKey] = useState<string | null | undefined>(() =>
    preserveReadingAnchor &&
    !windowHistory &&
    !restoreViewport &&
    !initialReading?.rowLayout &&
    initialReading?.follow !== false
      ? undefined
      : null,
  );
  const savedRowLayout = useRef<ConversationRowLayout | undefined>(initialReading?.rowLayout);
  const measuringCompleteHistory = useRef(true);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const saveVirtualLayout = useRef<(() => ConversationRowLayout | undefined) | undefined>(
    undefined,
  );
  const restoreAllRows = useCallback(() => {
    flushSync(() => {
      setShowAllHistory(true);
      setFirstRowKey(null);
      setRestoreRows((current) =>
        current ? { ...current, from: 0, to: current.layout.keys.length } : undefined,
      );
    });
  }, []);
  // Keep the first large tree interruptible by a later navigation. Once shown,
  // history and streaming changes always reconcile against the current reading.
  const largeHistory = incomingMessages.length > 100;
  // Medium transcripts already have enough offscreen rows to make reattaching
  // the original DOM expensive. They can still present their first tree immediately.
  const measureOffscreenRows = incomingMessages.length >= 32;
  const largeTreeReady = useDeferredValue(
    largeHistory && !initialPresentationPending && !historyLoading,
    false,
  );
  const preparing =
    !presented.current &&
    !retainedPresentation &&
    (initialPresentationPending || (largeHistory && !largeTreeReady && !restoringRows));
  const openingLayoutPending =
    windowHistory &&
    !presented.current &&
    !openingViewportReady &&
    !initialReading &&
    !focusMessage &&
    !restoreViewport &&
    earlierHistoryPending &&
    missingEarlierHistory;
  const messages = preparing ? [] : incomingMessages;
  const loading = historyLoading || preparing;
  const turnActivity = preparing ? undefined : incomingTurnActivity;
  const activity = useConversationActivity();
  const readingResume = resumeVersion ?? activity.resume;
  // The retained DOM still carries the measured row heights. Reconnect the
  // per-row observers once its current reader is admitted to receive changes.
  const observeRowSizes =
    !windowHistory &&
    measureOffscreenRows &&
    !restoringRows &&
    (readingResume === 0 || activity.readActive);
  const diagnostics = useDesktopDiagnostics();
  const previousResume = useRef(readingResume);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const previewTail = useRef<HTMLDivElement>(null);
  const shortOpeningAnchor = useRef<ConversationScrollAnchor | undefined>(undefined);
  const measureOpening = useCallback(
    (element: HTMLElement) => {
      if (element.clientHeight <= 0) {
        onOpeningNeedsHistory?.(true);
        return;
      }
      const lowerEdge = element.scrollHeight - element.clientHeight;
      if (lowerEdge > 1) {
        const top = element.getBoundingClientRect().top + lowerEdge - element.scrollTop;
        const separatedInput =
          openingInputIds?.size &&
          [...element.querySelectorAll<HTMLElement>('[data-message-id]')].some((row) => {
            if (!openingInputIds.has(row.dataset.messageId!)) return false;
            const owner = row.closest('[data-conversation-entry-key]') ?? row;
            return owner.getBoundingClientRect().bottom > top;
          });
        if (!separatedInput) {
          setOpeningViewportReady(true);
          return;
        }
      }
      // An anchored input proves its ownership, not coverage of the rows
      // between it and the loaded tail. Keep an undersized opening hidden
      // while its first viewport is still being assembled.
      onOpeningNeedsHistory?.(true);
    },
    [onOpeningNeedsHistory, openingInputIds],
  );
  const openingActive = incomingTurnActivity !== undefined;
  useEffect(() => {
    if (!openingLayoutPending || loading || initialPresentationPending) return;
    const view = viewport.current?.ownerDocument.defaultView;
    if (!view) return;
    const frame = view.requestAnimationFrame(() => {
      const element = viewport.current;
      if (element && !openingActive)
        shortOpeningAnchor.current = captureConversationScrollAnchor(element) ?? undefined;
      setOpeningViewportReady(true);
    });
    return () => view.cancelAnimationFrame(frame);
  }, [openingLayoutPending, loading, initialPresentationPending, openingActive]);
  useLayoutEffect(() => {
    if (loading || initialPresentationPending) return;
    // Measure the natural document. A full viewport can show the latest messages
    // immediately; a shorter suffix needs earlier rows to establish its scroll range.
    if (openingLayoutPending) {
      if (viewport.current) measureOpening(viewport.current);
      return;
    }
    if (!presented.current && (incomingMessages.length || emptyState !== null))
      presented.current = true;
    // Cached conversation nodes can keep their viewport across a new host
    // reading scope. Tell the new reader once that it need not drip-feed it.
    if (presented.current && readyHistoryListener.current !== onOpeningNeedsHistory) {
      readyHistoryListener.current = onOpeningNeedsHistory;
      onOpeningNeedsHistory?.(false);
    }
    onPresentationReady?.();
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Loading can replace the column even when message count stays above the threshold.
  useLayoutEffect(() => {
    const column = content.current;
    const element = viewport.current;
    if (!observeRowSizes || !column || !element || typeof ResizeObserver === 'undefined') return;
    const view = column.ownerDocument.defaultView!;
    const RowElement = view.Element;
    let frame: number | undefined;
    const saveMeasuredRows = () => {
      if (!preserveReadingAnchor || !measuringCompleteHistory.current || frame !== undefined)
        return;
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        if (measuringCompleteHistory.current)
          savedRowLayout.current = measureConversationRowLayout(element, column);
      });
    };
    // A guessed height above a manual reader can move their scroll position by
    // several screens. Skip offscreen layout only after its actual height is known.
    const measure = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const row = entry.target as HTMLElement;
        const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        if (!height) continue;
        const value = `auto ${height}px`;
        if (row.style.containIntrinsicBlockSize !== value) {
          row.style.containIntrinsicBlockSize = value;
          changed = true;
        }
      }
      if (changed || !savedRowLayout.current) saveMeasuredRows();
    });
    const observe = (node: Node) => {
      if (node instanceof RowElement && node.classList.contains('conversation-entry'))
        measure.observe(node);
    };
    for (const node of column.children) observe(node);
    const changes = new view.MutationObserver((records) => {
      savedRowLayout.current = undefined;
      for (const record of records) {
        for (const node of record.removedNodes)
          if (node instanceof RowElement) measure.unobserve(node);
        for (const node of record.addedNodes) observe(node);
      }
      saveMeasuredRows();
    });
    changes.observe(column, { childList: true });
    return () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      changes.disconnect();
      measure.disconnect();
    };
  }, [observeRowSizes, loading, preserveReadingAnchor]);
  const reading = useRef<ReadingState>(
    initialReading ? { ...initialReading } : { top: 0, follow: true, expanded: {} },
  );
  // A manual disclosure may grow later when its body reader finishes.
  const traceDisclosure = useRef<ConversationScrollAnchor | boolean>(false);
  const writtenScrollTop = useRef<number | undefined>(undefined);
  const restore = useRef(true);
  const currentTurn = useRef(turnActivity?.turnId);
  currentTurn.current = turnActivity?.turnId;
  // Collapsing and replacing rows can clamp scrollTop before the next
  // ResizeObserver delivery. A reader gesture releases this write token
  // immediately, before the corresponding native scroll event.
  const followingLayout = useCallback(
    (element: HTMLElement) =>
      reading.current.follow &&
      writtenScrollTop.current !== undefined &&
      !!currentTurn.current &&
      element.scrollTop < writtenScrollTop.current &&
      !traceDisclosure.current &&
      !element.contains(element.ownerDocument.activeElement),
    [],
  );
  // A layout commit or ResizeObserver can run after a manual scroll but before
  // its scroll event. Let the event capture the new position and follow state.
  const manualScrollPending = useCallback(
    (element: HTMLElement) => {
      const { top, follow, anchor } = reading.current;
      if (restore.current || anchor?.keepTailSpace || followingLayout(element)) return false;
      const actual = element.scrollTop;
      if (Math.abs(actual - top) < 1) return false;
      // Focusing an older row can pin it before the browser delivers its upward
      // scroll event. Do not snap back to the tail between pointerdown and click.
      if (follow && actual > top) return false;
      // Shrinking content can clamp the viewport before an anchor is restored.
      return actual > top || actual < element.scrollHeight - element.clientHeight - 1;
    },
    [followingLayout],
  );
  const markerTargets = useRef<HTMLElement[]>([]);
  const jumpedMarker = useRef<string | undefined>(undefined);
  const [activeMarker, setActiveMarker] = useState<string>();
  const [navigationOverflow, setNavigationOverflow] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const syncMessageNavigation = useCallback((element: HTMLElement) => {
    if (reading.current.follow && !markerTargets.current.length) return;
    const height = element.clientHeight;
    const range = element.scrollHeight - height;
    const overflowing = height > 0 && range > 0;
    if (!reading.current.follow)
      setShowJump(overflowing && range - element.scrollTop > jumpVisibilityThreshold);
    if (!markerTargets.current.length) return;
    setNavigationOverflow(overflowing);
    if (!overflowing) return;
    setActiveMarker(
      jumpedMarker.current ??
        currentConversationMessage(markerTargets.current, element, reading.current.follow),
    );
  }, []);
  const writeScroll = useCallback(
    (element: HTMLElement, top: number) => {
      let settled = element.scrollTop;
      if (settled !== top) {
        element.scrollTop = top;
        settled = element.scrollTop;
      }
      // Use the browser's clamped value, not scrollHeight. The scroll event may
      // arrive after another chunk has changed that height.
      writtenScrollTop.current = settled;
      reading.current.top = settled;
      syncMessageNavigation(element);
    },
    [syncMessageNavigation],
  );
  const jumpToTurnEntry = useCallback(
    (key: string) => {
      const element = viewport.current;
      const findTarget = () =>
        element &&
        [...element.querySelectorAll<HTMLElement>('[data-conversation-turn-entry]')].find(
          (entry) => entry.dataset.conversationTurnEntry === key,
        );
      let target = findTarget();
      if (!target && (restoringRows || windowHistory)) {
        restoreAllRows();
        target = findTarget();
      }
      if (!element || !target) return;
      reading.current.follow = false;
      jumpedMarker.current = undefined;
      traceDisclosure.current = false;
      writeScroll(
        element,
        element.scrollTop +
          target.getBoundingClientRect().top -
          conversationMessageNavigationTop(element),
      );
      if (preserveReadingAnchor) reading.current.anchor = captureConversationScrollAnchor(element);
      setFollowing(false);
      target.focus({ preventScroll: true });
    },
    [preserveReadingAnchor, restoreAllRows, restoringRows, windowHistory, writeScroll],
  );
  const restoredExpanded = useRef(
    new Set(
      Object.entries(initialReading?.expanded ?? {})
        .filter(([, open]) => open)
        .map(([id]) => id),
    ),
  );
  const [following, setFollowing] = useState(reading.current.follow);
  const [expanded, setExpanded] = useState(reading.current.expanded);
  const committedOpenTurns = useRef<readonly string[]>([]);
  const committedTraceProcesses = useRef<ReadonlyMap<string, TraceProcessPresentation>>(new Map());
  const committedEntries = useRef<ReadonlyMap<string, RetainedEntry>>(new Map());
  const messageSignatures = useRef(new WeakMap<Message, string>());
  const committedPlainHistory = useRef<
    { facts: readonly unknown[]; messages: readonly Message[] } | undefined
  >(undefined);
  if (previousResume.current !== readingResume) {
    previousResume.current = readingResume;
    traceDisclosure.current = false;
    restore.current = true;
    for (const [id, open] of Object.entries(expanded)) if (open) restoredExpanded.current.add(id);
    // Default-open live processes have no explicit expanded entry. Restore their
    // markers too, invalidating the projection only when a marker was missing.
    for (const id of committedOpenTurns.current) restoredExpanded.current.add(id);
  }
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const document = element.ownerDocument;
    const selectMessages = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'a'
      )
        return;
      const target = event.target instanceof document.defaultView!.Element ? event.target : null;
      if (target?.closest('input, textarea, [contenteditable]:not([contenteditable="false"])'))
        return;
      const hidden = '[hidden], [inert], [aria-hidden="true"]';
      if (element.closest(hidden) || document.querySelector('dialog[open]')) return;
      // Parent history and a child tab can both be visible. Resolve one owner before
      // changing the selection, including when the key event originates on document.
      const visibleConversation = (node: Node | null | undefined) => {
        const parent = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
        const conversation = parent?.closest('.conversation-viewport');
        return conversation && !conversation.closest(hidden) ? conversation : undefined;
      };
      const selection = document.getSelection();
      const terminal = [target, document.activeElement, selection?.anchorNode]
        .map((node) => {
          const parent = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
          return parent?.closest('.shell-output, .native-shell-detail, .native-job-output-records');
        })
        .find((node) => node && !node.closest(hidden));
      if (terminal && selection) {
        event.preventDefault();
        selection.selectAllChildren(terminal);
        return;
      }
      const owner =
        visibleConversation(target) ??
        visibleConversation(document.activeElement) ??
        visibleConversation(selection?.anchorNode) ??
        [...document.querySelectorAll('.conversation-viewport')].find(
          (conversation) => !conversation.closest(hidden),
        );
      if (owner !== element) return;
      restoreAllRows();
      const column = element.querySelector('.reading-column');
      if (!column || !selection) return;
      event.preventDefault();
      const walker = document.createTreeWalker(column, 4 /* SHOW_TEXT */);
      let first: Text | undefined;
      let last: Text | undefined;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (
          !node.textContent?.trim() ||
          !parent?.closest('.message') ||
          parent.closest(
            'button, summary, .message-label, .message-status, .message-meta, .message-attachments-navigation, [hidden], details:not([open])',
          )
        )
          continue;
        first ??= node as Text;
        last = node as Text;
      }
      selection.removeAllRanges();
      if (!first || !last) return;
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(last, last.length);
      selection.addRange(range);
    };
    document.addEventListener('keydown', selectMessages);
    return () => document.removeEventListener('keydown', selectMessages);
  }, [restoreAllRows]);
  const save = useRef(saveReading);
  save.current = saveReading;
  reading.current.expanded = expanded;
  const currentMessages = useRef<readonly Message[] | undefined>(loading ? undefined : messages);
  if (!loading) currentMessages.current = messages;
  const settledTail = useRef<string | undefined>(undefined);
  settledTail.current = undefined;
  if (preserveReadingAnchor && !windowHistory && !turnActivity) {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!;
      if (message.role !== 'assistant' && message.role !== 'user') continue;
      if (message.settled) settledTail.current = message.id;
      break;
    }
  }
  const followingAnchor = useRef<
    { messageId: string; anchor: ConversationScrollAnchor } | undefined
  >(undefined);
  const writeFollowing = useCallback(
    (element: HTMLElement) => {
      const messageId = settledTail.current;
      const saved = followingAnchor.current;
      const tail = previewTail.current ?? undefined;
      const opening = shortOpeningAnchor.current;
      if (opening && restoreConversationScrollAnchor(element, opening, tail)) {
        if (element.scrollHeight - element.clientHeight - element.scrollTop > 1) {
          shortOpeningAnchor.current = undefined;
          reading.current.follow = false;
          reading.current.anchor = opening;
          setFollowing(false);
        }
        writeScroll(element, element.scrollTop);
        return;
      }
      shortOpeningAnchor.current = undefined;
      if (windowHistory && tail?.style.blockSize) tail.style.blockSize = '';
      if (windowHistory && element.scrollHeight <= element.clientHeight) {
        followingAnchor.current = undefined;
        writeScroll(element, 0);
        return;
      }
      if (
        saved &&
        saved.messageId === messageId &&
        restoreConversationScrollAnchor(element, saved.anchor, tail)
      ) {
        writeScroll(element, element.scrollTop);
        return;
      }
      if (saved && tail) tail.style.blockSize = '';
      followingAnchor.current = undefined;
      const height = element.scrollHeight;
      const top = element.scrollTop;
      writeScroll(element, top === height - element.clientHeight ? top : height);
      if (messageId) {
        // Calibrating saved tool cards and reply bodies must not move text that
        // has already painted. A newly published tail resumes normal following.
        const anchor = captureConversationScrollAnchor(element, true);
        if (anchor?.message)
          followingAnchor.current = { messageId, anchor: { ...anchor, keepTailSpace: true } };
      }
    },
    [windowHistory, writeScroll],
  );
  const preserveOpenDisclosure = useCallback(
    (element: HTMLElement) => {
      const disclosure = traceDisclosure.current;
      if (
        !disclosure ||
        !reading.current.follow ||
        element.scrollHeight - element.clientHeight - element.scrollTop <= 1
      )
        return;
      traceDisclosure.current = false;
      reading.current.follow = false;
      reading.current.top = element.scrollTop;
      if (preserveReadingAnchor)
        reading.current.anchor =
          disclosure === true ? captureConversationScrollAnchor(element) : disclosure;
      setFollowing(false);
    },
    [preserveReadingAnchor],
  );
  useLayoutEffect(
    () => () => {
      restore.current = true;
      // A loading or hidden opening may have attached and detached its DOM.
      // Only a presented transcript can grant a later warm reading position.
      if (!presented.current || !currentMessages.current?.length) return;
      save.current(
        pruneReadingState(
          {
            ...reading.current,
            rowLayout: saveVirtualLayout.current?.() ?? savedRowLayout.current,
          },
          currentMessages.current,
          currentTurn.current,
        ),
      );
    },
    [],
  );
  // Opening measurements close over the incoming messages. Once presented,
  // streaming updates must not invalidate every saved output list's context.
  const measurePendingOpening = openingLayoutPending ? measureOpening : undefined;
  const synchronizeScroll = useCallback(
    (source?: 'stream') => {
      if (source === 'stream' && (!currentTurn.current || !reading.current.follow)) return;
      const element = viewport.current;
      if (!element?.isConnected || loading) return;
      if (measurePendingOpening) {
        measurePendingOpening(element);
        return;
      }
      if (restore.current || manualScrollPending(element)) return;
      preserveOpenDisclosure(element);
      if (reading.current.follow) writeFollowing(element);
      else if (
        preserveReadingAnchor &&
        reading.current.anchor &&
        restoreConversationScrollAnchor(
          element,
          reading.current.anchor,
          previewTail.current ?? undefined,
        )
      )
        writeScroll(element, element.scrollTop);
      else syncMessageNavigation(element);
    },
    [
      loading,
      measurePendingOpening,
      manualScrollPending,
      preserveOpenDisclosure,
      writeFollowing,
      writeScroll,
      preserveReadingAnchor,
      syncMessageNavigation,
    ],
  );
  const scrollAfterResize = useRef(synchronizeScroll);
  useLayoutEffect(() => {
    scrollAfterResize.current = synchronizeScroll;
  }, [synchronizeScroll]);
  const activeTurnId = turnActivity?.turnId;
  const streamingTail = useMemo(() => {
    if (!activeTurnId) return undefined;
    for (let index = messages.length - 1; index >= 0; index--) {
      const row = messages[index]!;
      if (row.turnId === activeTurnId && row.role === 'assistant' && !row.settled && row.text)
        return row;
    }
    return undefined;
  }, [activeTurnId, messages]);
  const followedText = useRef<string | undefined>(undefined);
  const laidOutHistory = useRef<{ count: number; first?: string; last?: string } | undefined>(
    undefined,
  );
  const streamingText = streamingTail?.text;
  const lastFollowInput = useRef(followInputId);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !followInputId || lastFollowInput.current === followInputId) return;
    lastFollowInput.current = followInputId;
    // Only a fresh local dispatch releases a reading anchor. Receipts and
    // subsequent streaming updates must still respect the next manual scroll.
    reading.current.follow = true;
    reading.current.anchor = undefined;
    traceDisclosure.current = false;
    jumpedMarker.current = undefined;
    shortOpeningAnchor.current = undefined;
    followingAnchor.current = undefined;
    if (previewTail.current) previewTail.current.style.blockSize = '';
    if (windowHistory) setShowAllHistory(false);
    writeScroll(element, element.scrollHeight);
    setFollowing(true);
  }, [followInputId, windowHistory, writeScroll]);
  // The viewport observer handles size changes from child-local content and the panel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Visible content, disclosure and reopening can move an anchor before ResizeObserver runs.
  useLayoutEffect(() => {
    const element = viewport.current;
    const appendedText = streamingText !== undefined && streamingText !== followedText.current;
    followedText.current = streamingText;
    if (!element || loading || openingLayoutPending) {
      restore.current = true;
      return;
    }
    const previous = laidOutHistory.current;
    const first = messages[0]?.id;
    const last = messages.at(-1)?.id;
    if (appendedText || (previous && previous.last !== last) || !reading.current.follow)
      shortOpeningAnchor.current = undefined;
    const historyChanged =
      windowHistory &&
      (previous?.count !== messages.length || previous.first !== first || previous.last !== last);
    if (historyChanged) laidOutHistory.current = { count: messages.length, first, last };
    if (manualScrollPending(element)) return;
    const settle = () => {
      // The previous top puts the saved message near the active viewport before
      // reading its rect, even when the offscreen rows are still represented by space.
      if (
        restore.current &&
        restoreRows &&
        !reading.current.follow &&
        element.scrollTop !== reading.current.top
      )
        element.scrollTop = reading.current.top;
      let anchorVisible = false;
      preserveOpenDisclosure(element);
      if (reading.current.follow) {
        // A streamed paragraph can commit between the last observer delivery and paint.
        // Settle the new tail in this commit while a manual reader retains its own anchor.
        if (
          restore.current ||
          appendedText ||
          historyChanged ||
          followingAnchor.current ||
          typeof ResizeObserver === 'undefined'
        )
          writeFollowing(element);
      } else {
        const restored =
          preserveReadingAnchor &&
          reading.current.anchor &&
          restoreConversationScrollAnchor(
            element,
            reading.current.anchor,
            previewTail.current ?? undefined,
          );
        if (restored) {
          anchorVisible = restored === 'visible';
          writeScroll(element, element.scrollTop);
        } else if (restore.current) writeScroll(element, reading.current.top);
      }
      restore.current = false;
      if (
        preserveReadingAnchor &&
        !reading.current.follow &&
        !jumpedMarker.current &&
        !anchorVisible &&
        !reading.current.anchor?.keepTailSpace
      )
        reading.current.anchor = captureConversationScrollAnchor(element) ?? reading.current.anchor;
    };
    // A restored portal registers its target in this commit and fills it in
    // the nested layout commit. Measuring the empty slot would persist a
    // clamped scrollTop. Settle after both commits, still before paint.
    if (
      restore.current &&
      !reading.current.follow &&
      element.querySelector('[data-conversation-portal]:empty')
    ) {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled && element.isConnected && restore.current) settle();
      });
      return () => {
        cancelled = true;
      };
    }
    settle();
    return undefined;
  }, [
    expanded,
    loading,
    manualScrollPending,
    messages,
    openingLayoutPending,
    preserveOpenDisclosure,
    preserveReadingAnchor,
    readingResume,
    restoreRows,
    streamingText,
    windowHistory,
    writeFollowing,
    writeScroll,
  ]);
  const onToggle = useRef((id: string, open: boolean) => {
    restoredExpanded.current.delete(id);
    setExpanded((values) => (values[id] === open ? values : { ...values, [id]: open }));
  }).current;
  const onTraceToggle = useCallback(
    (id: string, open: boolean) => {
      const element = viewport.current;
      traceDisclosure.current =
        open &&
        reading.current.follow &&
        ((preserveReadingAnchor && element && captureConversationScrollAnchor(element)) || true);
      onToggle(id, open);
    },
    [onToggle, preserveReadingAnchor],
  );
  const restoredMarkerSignature = JSON.stringify([...restoredExpanded.current].sort());
  return {
    messages,
    childSessionIdsByTaskId,
    onOpenChildSession,
    traceTurns,
    renderMessage,
    turnActivity,
    openingInputIds,
    missingEarlierHistory,
    onEarlierHistory,
    renderToolActivity,
    expanded,
    restoredExpanded,
    onTraceToggle,
    onOpenAgentResultChild,
    openFile,
    renderMessageContent,
    onToggle,
    writeClipboardText,
    renderMessageAttachments,
    renderMessageActions,
    restore,
    renderTurnDiff,
    renderTurnOutputs,
    windowHistory,
    committedOpenTurns,
    deferredTools,
    toolReadActive: activity.readActive,
    pendingTraceToolTurns,
    committedTraceProcesses,
    renderReasoning,
    renderReasoningPreview,
    traceContentId,
    renderTurnDetails,
    preserveReadingAnchor,
    jumpToTurnEntry,
    diagnostics,
    historyEntryFacts,
    loading,
    messageSignatures,
    restoredMarkerSignature,
    forkDivider,
    initialReading,
    showAllHistory,
    focusMessage,
    openingLayoutPending,
    openAtEnd,
    restoringRows,
    reading,
    following,
    saveVirtualLayout,
    viewport,
    content,
    scrollAfterResize,
    savedRowLayout,
    writeFollowing,
    previewTail,
    writeScroll,
    firstRowKey,
    measuringCompleteHistory,
    setFirstRowKey,
    restoreRows,
    setRestoreRows,
    messageNavigation,
    plainHistoryFacts,
    activeTurnId,
    committedPlainHistory,
    committedEntries,
    jumpedMarker,
    markerTargets,
    syncMessageNavigation,
    restoreAllRows,
    traceDisclosure,
    setFollowing,
    setActiveMarker,
    selected,
    followingAnchor,
    synchronizeScroll,
    writtenScrollTop,
    followingLayout,
    manualScrollPending,
    setShowAllHistory,
    measureOffscreenRows,
    emptyState,
    connected,
    navigationOverflow,
    showJump,
    activeMarker,
  };
}
