import { GitForkIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { MessageScroller } from '@shadcn/react/message-scroller';
import {
  createElement,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  type ConversationMessageMarker,
  ConversationMessageNavigation,
  conversationMessageNavigationTop,
} from '../ConversationMessageNavigation';
import { isPlanReviewDocument } from '../ConversationTrace';
import { ClipboardWriteContext } from '../clipboard';
import { Button as UiButton } from '../components/ui/button';
import { Spinner } from '../components/ui/spinner';
import {
  type ConversationRowLayout,
  captureConversationScrollAnchor,
  conversationRowRange,
  estimateConversationRowLayout,
  restoreConversationScrollAnchor,
} from '../conversation-window';
import { useTranslation } from '../i18n';
import { cn } from '../lib/utils';
import { ConversationOutputLayoutContext } from '../OutputFiles';
import {
  ConversationJump,
  ConversationTurnEntry,
  initialHistoryRows,
  isNavigationMessage,
  olderHistoryRowsPerCommit,
  type RetainedEntry,
  sameEntryFacts,
  savedMessageSignature,
} from './messages';
import type { useConversationProjection } from './use-conversation-projection';
import type { useConversationState } from './use-conversation-state';

export function useConversationViewport(
  conversationState: ReturnType<typeof useConversationState>,
  projectedConversation: ReturnType<typeof useConversationProjection>,
) {
  const uiText = useTranslation('activity');

  const {
    forkDivider,
    initialReading,
    windowHistory,
    loading,
    showAllHistory,
    focusMessage,
    preserveReadingAnchor,
    openingLayoutPending,
    restoringRows,
    reading,
    following,
    windowPosition,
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
    restore,
    setRestoreRows,
    setWindowPosition,
    messageNavigation,
    plainHistoryFacts,
    traceTurns,
    pendingTraceToolTurns,
    diagnostics,
    openFile,
    writeClipboardText,
    onOpenChildSession,
    expanded,
    restoredMarkerSignature,
    activeTurnId,
    missingEarlierHistory,
    onEarlierHistory,
    messages,
    committedPlainHistory,
    messageSignatures,
    committedEntries,
    committedOpenTurns,
    committedTraceProcesses,
    jumpedMarker,
    markerTargets,
    syncMessageNavigation,
    restoreAllRows,
    traceDisclosure,
    setFollowing,
    setActiveMarker,
    selected,
    onToggle,
    followingAnchor,
    synchronizeScroll,
    writtenScrollTop,
    manualScrollPending,
    setShowAllHistory,
    measureOffscreenRows,
    emptyState,
    connected,
    navigationOverflow,
    showJump,
    activeMarker,
  } = conversationState;
  const { projection } = projectedConversation;

  const { empty, busy } = projection;
  const visibleEntries = projection.visibleEntries;
  const forkAfter = forkDivider?.afterMessageId;
  const forkIndex = useMemo(() => {
    if (forkAfter === null) return 0;
    if (forkAfter === undefined) return -1;
    const index = visibleEntries.findIndex((segments) =>
      segments.some(({ groups }) =>
        groups.some((group) => group.some(({ id }) => id === forkAfter)),
      ),
    );
    return index < 0 ? -1 : index + 1;
  }, [forkAfter, visibleEntries]);
  const forkLayoutKey = forkIndex < 0 ? undefined : JSON.stringify(['fork-divider', forkAfter]);
  const [tallHistory, setTallHistory] = useState(() => {
    const layout = initialReading?.rowLayout;
    return !!layout && layout.viewportHeight > 0 && layout.rowEnd >= layout.viewportHeight * 6;
  });
  const canWindow = windowHistory && !loading && !showAllHistory && !focusMessage;
  const windowed = canWindow && (tallHistory || visibleEntries.length >= 96);
  const measureLongTurns =
    canWindow && preserveReadingAnchor && !openingLayoutPending && !restoringRows;
  const measuredWindow = useRef<{
    geometry: Pick<ConversationRowLayout, 'width' | 'viewportHeight' | 'columnTop' | 'pixelRatio'>;
    heights: Map<string, number>;
  }>({
    geometry: initialReading?.rowLayout ?? {
      width: 0,
      viewportHeight: 720,
      columnTop: 0,
      pixelRatio: 1,
    },
    heights: new Map(
      initialReading?.rowLayout?.keys.map(
        (key, index) => [key, initialReading.rowLayout!.heights[index]!] as const,
      ),
    ),
  });
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const [scrollAhead, setScrollAhead] = useState<-1 | 0 | 1>(0);
  const [pinnedHistoryRows, setPinnedHistoryRows] = useState<readonly string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The observer owns the mutable measurements.
  const virtualLayout = useMemo(() => {
    if (!windowed) return undefined;
    const keys = visibleEntries.map(([entry]) => entry!.key);
    if (forkLayoutKey !== undefined) keys.splice(forkIndex, 0, forkLayoutKey);
    return estimateConversationRowLayout(
      keys,
      measuredWindow.current.geometry,
      measuredWindow.current.heights,
    );
  }, [windowed, visibleEntries, forkIndex, forkLayoutKey, measurementRevision]);
  const virtualRows = useMemo(() => {
    if (!virtualLayout) return undefined;
    const anchor = reading.current.anchor;
    const anchorIndex = anchor ? virtualLayout.keys.indexOf(anchor.entryKey) : -1;
    const top = following
      ? virtualLayout.columnTop + Math.max(0, virtualLayout.rowEnd - virtualLayout.viewportHeight)
      : anchor && anchorIndex >= 0
        ? virtualLayout.columnTop + virtualLayout.offsets[anchorIndex]! - anchor.offset
        : windowPosition;
    const range = conversationRowRange(virtualLayout, top, scrollAhead);
    for (const key of pinnedHistoryRows) {
      const index = virtualLayout.keys.indexOf(key);
      if (index < 0) continue;
      range.from = Math.min(range.from, index);
      range.to = Math.max(range.to, index + 1);
    }
    return { layout: virtualLayout, ...range };
  }, [reading, virtualLayout, following, windowPosition, pinnedHistoryRows, scrollAhead]);
  useLayoutEffect(() => {
    const element = viewport.current;
    const column = content.current;
    if (!element || loading || typeof ResizeObserver === 'undefined') return;
    const view = element.ownerDocument.defaultView!;
    const measure = () => {
      if (!column || (!windowed && !measureLongTurns) || !element.isConnected) return;
      const width = column.clientWidth;
      const viewportHeight = element.clientHeight;
      if (!width || !viewportHeight) return;
      if (!windowed) {
        // Grouped transcripts can occupy many screens with only a few turns.
        if (column.childElementCount < 2 || column.clientHeight < viewportHeight * 6) return;
        const document = element.ownerDocument;
        const selection = document.getSelection();
        if (
          element.contains(document.activeElement) ||
          (selection && !selection.isCollapsed && selection.containsNode(column, true))
        )
          return;
      }
      const saved = measuredWindow.current;
      const pixelRatio = view.devicePixelRatio;
      const columnTop =
        column.getBoundingClientRect().top -
        element.getBoundingClientRect().top +
        element.scrollTop;
      const resized = saved.geometry.width !== width || saved.geometry.pixelRatio !== pixelRatio;
      let changed =
        resized ||
        saved.geometry.viewportHeight !== viewportHeight ||
        Math.abs(saved.geometry.columnTop - columnTop) > 1;
      // Until an offscreen row can be measured at the new width, its previous
      // footprint is a better placeholder than resetting the whole scroll range.
      saved.geometry = { width, pixelRatio, viewportHeight, columnTop };
      for (const child of column.children) {
        if (!(child instanceof view.HTMLElement)) continue;
        const key = child.dataset.conversationLayoutRow;
        if (!key) continue;
        const adjacent = child.nextElementSibling;
        const bounds = child.getBoundingClientRect();
        const height =
          adjacent instanceof view.HTMLElement && adjacent.dataset.conversationLayoutRow
            ? adjacent.getBoundingClientRect().top - bounds.top
            : bounds.height;
        const previous = saved.heights.get(key);
        if (height > 0 && (previous === undefined || Math.abs(previous - height) > 0.05)) {
          saved.heights.set(key, height);
          changed = true;
        }
      }
      if (!windowed) {
        // Seed the window with the natural row heights before replacing offscreen DOM.
        if (!reading.current.follow && !reading.current.anchor)
          reading.current.anchor = captureConversationScrollAnchor(element);
        setTallHistory(true);
        return;
      }
      if (!changed) return;
      // A late attachment can already have moved the DOM when ResizeObserver runs.
      // Keep the anchor recorded before the change while recalculating the spacers.
      if (!reading.current.follow && !reading.current.anchor)
        reading.current.anchor = captureConversationScrollAnchor(element);
      setMeasurementRevision((revision) => revision + 1);
    };
    const observer = new ResizeObserver(() => {
      // Read the viewport and row sizes before restoring the scroll position.
      measure();
      scrollAfterResize.current();
    });
    const observeViewport = () => {
      observer.observe(element);
      if (column) observer.observe(column);
    };
    if (!windowed || !column) {
      observeViewport();
      return () => observer.disconnect();
    }
    const sync = () => {
      observer.disconnect();
      observeViewport();
      for (const row of column.children)
        if (row.hasAttribute('data-conversation-layout-row')) observer.observe(row);
      measure();
    };
    const children = new view.MutationObserver(sync);
    children.observe(column, { childList: true });
    sync();
    return () => {
      children.disconnect();
      observer.disconnect();
    };
  }, [content, reading, viewport, scrollAfterResize, loading, measureLongTurns, windowed]);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!virtualRows || !element || openingLayoutPending) return;
    savedRowLayout.current = virtualRows.layout;
    if (manualScrollPending(element)) return;
    if (reading.current.follow) writeFollowing(element);
    else if (
      reading.current.anchor &&
      restoreConversationScrollAnchor(
        element,
        reading.current.anchor,
        previewTail.current ?? undefined,
      )
    )
      writeScroll(element, element.scrollTop);
  }, [
    reading,
    previewTail,
    viewport,
    savedRowLayout,
    manualScrollPending,
    openingLayoutPending,
    virtualRows,
    writeFollowing,
    writeScroll,
  ]);
  useEffect(() => {
    const element = viewport.current;
    if (!windowed || !element) return;
    const document = element.ownerDocument;
    const pin = () => {
      const selection = document.getSelection();
      const rowKeyFor = (node: Node | null | undefined) => {
        if (!node || !element.contains(node)) return undefined;
        const member = node.nodeType === 1 ? (node as Element) : node.parentElement;
        return member?.closest<HTMLElement>('[data-conversation-layout-row]')?.dataset
          .conversationLayoutRow;
      };
      const keys = [rowKeyFor(document.activeElement)];
      if (selection && !selection.isCollapsed)
        keys.push(rowKeyFor(selection.anchorNode), rowKeyFor(selection.focusNode));
      const visible = [...new Set(keys.filter((key) => key !== undefined))];
      setPinnedHistoryRows((current) =>
        current.length === visible.length && current.every((key, index) => key === visible[index])
          ? current
          : visible,
      );
    };
    document.addEventListener('focusin', pin);
    document.addEventListener('selectionchange', pin);
    pin();
    return () => {
      document.removeEventListener('focusin', pin);
      document.removeEventListener('selectionchange', pin);
    };
  }, [viewport, windowed]);
  // Desktop uses normal document flow below the windowing threshold. All
  // received rows contribute their height before the first wheel or thumb drag.
  const firstMountedRow =
    !windowHistory && !loading && !focusMessage && firstRowKey !== null
      ? firstRowKey === undefined
        ? visibleEntries.length > initialHistoryRows * 2
          ? visibleEntries.length - initialHistoryRows
          : 0
        : Math.max(
            0,
            visibleEntries.findIndex(([entry]) => entry?.key === firstRowKey),
          )
      : 0;
  measuringCompleteHistory.current = !windowed && firstMountedRow === 0;
  const mountedKey = visibleEntries[firstMountedRow]?.[0]?.key;
  const previousMountedKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const element = viewport.current;
    const previous = previousMountedKey.current;
    previousMountedKey.current = mountedKey;
    // Windowed rows already restore their position after a range or height change.
    if (
      windowed ||
      loading ||
      openingLayoutPending ||
      !previous ||
      previous === mountedKey ||
      !element
    )
      return;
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
  }, [
    previewTail,
    reading,
    viewport,
    windowed,
    loading,
    openingLayoutPending,
    mountedKey,
    preserveReadingAnchor,
    writeFollowing,
    writeScroll,
  ]);
  const nextMountedKey =
    visibleEntries[Math.max(0, firstMountedRow - olderHistoryRowsPerCommit)]?.[0]?.key;
  useLayoutEffect(() => {
    if (!loading && firstRowKey !== null && mountedKey && firstRowKey !== mountedKey)
      setFirstRowKey(mountedKey);
  }, [setFirstRowKey, firstRowKey, loading, mountedKey]);
  useEffect(() => {
    const view = viewport.current?.ownerDocument.defaultView;
    if (!firstMountedRow || !nextMountedKey || !view) return;
    let frame = view.requestAnimationFrame(() => {
      // Let the latest messages paint before giving React more history to build.
      frame = view.requestAnimationFrame(() => {
        startTransition(() => {
          setFirstRowKey((current) => (current === mountedKey ? nextMountedKey : current));
        });
      });
    });
    return () => view.cancelAnimationFrame(frame);
  }, [setFirstRowKey, viewport, firstMountedRow, mountedKey, nextMountedKey]);
  // Rows appended while away do not invalidate the measured prefix. Mount the
  // new tail at its actual height and use saved geometry only for the prefix.
  const stagedRows =
    virtualRows ??
    (restoreRows &&
    !loading &&
    !focusMessage &&
    !forkDivider &&
    restoreRows.layout.keys.every(
      (key, index) => projection.visibleEntries[index]?.[0]?.key === key,
    )
      ? restoreRows
      : undefined);
  useLayoutEffect(() => {
    if (!restoreRows || loading || windowed) return;
    const column = content.current;
    if (
      !stagedRows ||
      !column ||
      column.clientWidth !== stagedRows.layout.width ||
      column.ownerDocument.defaultView?.devicePixelRatio !== stagedRows.layout.pixelRatio
    ) {
      savedRowLayout.current = undefined;
      restore.current = true;
      setRestoreRows(undefined);
    }
  }, [
    content,
    savedRowLayout,
    restore,
    setRestoreRows,
    loading,
    restoreRows,
    stagedRows,
    windowed,
  ]);
  useEffect(() => {
    const view = viewport.current?.ownerDocument.defaultView;
    if (!stagedRows || !restoringRows || !view || windowHistory) return;
    let frame = view.requestAnimationFrame(() => {
      // Allow the restored viewport to paint before extending the ordinary DOM.
      frame = view.requestAnimationFrame(() => {
        startTransition(() => {
          setRestoreRows((current) => {
            if (current !== stagedRows) return current;
            const from = Math.max(0, current.from - 16);
            const to = Math.min(current.layout.keys.length, current.to + 16);
            return { ...current, from, to };
          });
        });
      });
    });
    return () => view.cancelAnimationFrame(frame);
  }, [setRestoreRows, viewport, restoringRows, stagedRows, windowHistory]);
  const showStagedPosition = useCallback(
    (top: number) => {
      if (windowed) {
        setWindowPosition(top);
        return;
      }
      setRestoreRows((current) => {
        if (!current) return current;
        const visible = conversationRowRange(current.layout, top);
        if (visible.from >= current.from && visible.to <= current.to) return current;
        return { layout: current.layout, ...visible };
      });
    },
    [setRestoreRows, setWindowPosition, windowed],
  );
  const markers = useMemo(() => {
    const values: ConversationMessageMarker[] = [];
    if (!messageNavigation || loading) return values;
    for (const [entry] of projection.visibleEntries) {
      const message = entry?.groups[0]?.[0];
      if (entry && message && isNavigationMessage(message))
        values.push({
          key: entry.key,
          preview:
            message.text.slice(0, 80).replace(/\s+/g, ' ').trim() ||
            (message.hasAttachments ? uiText('conversationViewportAttachments') : ''),
        });
    }
    return values;
  }, [uiText, loading, messageNavigation, projection.visibleEntries]);
  const { entryContent, openTurns, traceProcesses, retainedEntries, plainHistory } = useMemo(() => {
    const openTurns: string[] = [];
    const traceProcesses: RetainedEntry['traceProcesses'] = new Map();
    const retainedEntries = new Map<string, RetainedEntry>();
    const plainHistory =
      plainHistoryFacts && traceTurns && !loading && !pendingTraceToolTurns?.size
        ? {
            facts: [
              ...plainHistoryFacts,
              projection.browserTurnIds,
              diagnostics,
              openFile,
              writeClipboardText,
              onOpenChildSession,
              expanded,
              restoredMarkerSignature,
              activeTurnId,
              missingEarlierHistory,
            ],
            messages,
          }
        : undefined;
    const prior = committedPlainHistory.current;
    // An unchanged immutable prefix can reuse its committed elements and disclosure state
    // together. Check the cheap identities once, before deriving per-turn host facts.
    const reusePlain = !!(
      plainHistory &&
      prior &&
      sameEntryFacts(prior.facts, plainHistory.facts) &&
      prior.messages.length === messages.length &&
      messages.every((row, index) => {
        const old = prior.messages[index]!;
        if (row === old) return true;
        if (
          row.role === 'assistant' &&
          row.turnId === activeTurnId &&
          row.id === old.id &&
          old.role === row.role &&
          old.text &&
          row.text &&
          !old.settled &&
          !row.settled
        ) {
          const { text: _before, ...before } = old;
          const { text: _after, ...after } = row;
          return JSON.stringify(before) === JSON.stringify(after);
        }
        return (
          savedMessageSignature(messageSignatures.current, old) ===
          savedMessageSignature(messageSignatures.current, row)
        );
      })
    );
    const appendReading = (turns: string[], processes: RetainedEntry['traceProcesses']) => {
      openTurns.push(...turns);
      for (const [id, open] of processes) traceProcesses.set(id, open);
    };
    const renderSegment = (entry: (typeof projection.visibleEntries)[number][number]) => {
      const before = committedEntries.current.get(entry.key);
      const plain = reusePlain && before && (!activeTurnId || entry.turnId !== activeTurnId);
      const facts = plain ? before.facts : projection.entryFacts(entry);
      if (plain || (facts && before && sameEntryFacts(before.facts, facts))) {
        retainedEntries.set(entry.key, before);
        appendReading(before.openTurns, before.traceProcesses);
        return before;
      }
      if (facts) {
        const turns: string[] = [];
        const processes: RetainedEntry['traceProcesses'] = new Map();
        const rendered = projection.renderEntry(entry, turns, processes);
        retainedEntries.set(entry.key, {
          facts,
          ...rendered,
          openTurns: turns,
          traceProcesses: processes,
        });
        appendReading(turns, processes);
        return rendered;
      }
      return projection.renderEntry(entry, openTurns, traceProcesses);
    };
    const entryContent = projection.visibleEntries.map((visibleEntry, index) => {
      if (index < firstMountedRow) return null;
      const entry = visibleEntry[0]!;
      const message = entry.groups[0]?.[0];
      const isMarker = messageNavigation && !loading && message && isNavigationMessage(message);
      const layoutIndex = virtualRows && forkIndex >= 0 && index >= forkIndex ? index + 1 : index;
      const measuredRow = stagedRows && layoutIndex < stagedRows.layout.keys.length;
      if (measuredRow && (layoutIndex < stagedRows.from || layoutIndex >= stagedRows.to))
        return null;
      const segments = visibleEntry.map(renderSegment);
      const traceTurn =
        traceTurns &&
        ((!!entry.turnId && entry.continuation?.kind !== 'agent_summary') ||
          (visibleEntry.length > 1 && !!message && isNavigationMessage(message)));
      const nextMessage = projection.visibleEntries[index + 1]?.[0]?.groups[0]?.[0];
      const beforePlanReview =
        traceTurn &&
        !!nextMessage?.turnId &&
        nextMessage.turnId === visibleEntry.at(-1)?.turnId &&
        isPlanReviewDocument(nextMessage);
      if (!traceTurn && !preserveReadingAnchor && !isMarker && segments.length === 1)
        return segments[0]!.content;
      const Entry = entry.turnId && !traceTurn ? ConversationTurnEntry : 'div';
      return (
        <Entry
          key={entry.key}
          className={cn(
            (preserveReadingAnchor || isMarker) && 'conversation-entry',
            traceTurn && 'agent-turn',
          )}
          data-conversation-entry-key={
            preserveReadingAnchor && !entry.anchorWithinTurn ? entry.key : undefined
          }
          data-conversation-layout-row={preserveReadingAnchor ? entry.key : undefined}
          style={
            measuredRow
              ? { containIntrinsicBlockSize: `auto ${stagedRows.layout.heights[layoutIndex]!}px` }
              : undefined
          }
          data-entry-kind={
            traceTurn
              ? 'turn'
              : preserveReadingAnchor
                ? entry.turnId
                  ? 'turn'
                  : (message?.role ?? 'other')
                : undefined
          }
          data-conversation-turn-chain={traceTurn ? (entry.chainId ?? entry.turnId) : undefined}
          data-conversation-turn-id={entry.conversationTurnId}
          data-turn-status={traceTurn ? segments.at(-1)?.turnStatus : undefined}
          data-before-plan-review={beforePlanReview || undefined}
          data-conversation-message-marker={isMarker ? entry.key : undefined}
        >
          {segments.map(({ content }) => content)}
        </Entry>
      );
    });
    if (stagedRows && !virtualRows && stagedRows.to < stagedRows.layout.keys.length) {
      // New rows have real heights and follow the measured prefix.
      entryContent.splice(
        stagedRows.layout.keys.length,
        0,
        <div
          key="staged-history-after"
          aria-hidden="true"
          style={{ height: stagedRows.layout.rowEnd - stagedRows.layout.offsets[stagedRows.to]! }}
        />,
      );
    }
    return { entryContent, openTurns, traceProcesses, retainedEntries, plainHistory };
  }, [
    committedEntries,
    committedPlainHistory,
    messageSignatures,
    projection,
    preserveReadingAnchor,
    messageNavigation,
    loading,
    plainHistoryFacts,
    messages,
    traceTurns,
    pendingTraceToolTurns,
    diagnostics,
    openFile,
    writeClipboardText,
    onOpenChildSession,
    expanded,
    restoredMarkerSignature,
    activeTurnId,
    missingEarlierHistory,
    stagedRows,
    virtualRows,
    forkIndex,
    firstMountedRow,
  ]);
  const forkVisible =
    forkDivider &&
    forkIndex >= firstMountedRow &&
    (!virtualRows || (forkIndex >= virtualRows.from && forkIndex < virtualRows.to));
  useLayoutEffect(() => {
    committedOpenTurns.current = openTurns;
    committedTraceProcesses.current = traceProcesses;
    committedEntries.current = retainedEntries;
    committedPlainHistory.current = plainHistory;
  }, [
    committedEntries,
    committedPlainHistory,
    committedOpenTurns,
    committedTraceProcesses,
    openTurns,
    traceProcesses,
    retainedEntries,
    plainHistory,
  ]);
  const markerKeys = JSON.stringify(markers.map((marker) => marker.key));
  // Refresh the targets when the mounted input identities change or the cached DOM reconnects.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The staged range determines which of the same message markers are attached.
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || markerKeys === '[]') {
      jumpedMarker.current = undefined;
      return;
    }
    markerTargets.current = [
      ...element.querySelectorAll<HTMLElement>('[data-conversation-message-marker]'),
    ];
    if (
      jumpedMarker.current &&
      !markerTargets.current.some(
        (target) => target.dataset.conversationMessageMarker === jumpedMarker.current,
      )
    )
      jumpedMarker.current = undefined;
    syncMessageNavigation(element);
    return () => {
      markerTargets.current = [];
    };
  }, [markerKeys, stagedRows, firstMountedRow, syncMessageNavigation]);
  const jumpToMessage = useCallback(
    (key: string) => {
      const element = viewport.current;
      let target = markerTargets.current.find(
        (candidate) => candidate.dataset.conversationMessageMarker === key,
      );
      if (!element) return;
      if (!target && firstMountedRow) {
        restoreAllRows();
        target = markerTargets.current.find(
          (candidate) => candidate.dataset.conversationMessageMarker === key,
        );
      }
      if (!target && stagedRows) {
        const index = stagedRows.layout.keys.indexOf(key);
        if (index < 0) return;
        const top = stagedRows.layout.columnTop + stagedRows.layout.offsets[index]! - 12;
        reading.current.follow = false;
        jumpedMarker.current = key;
        traceDisclosure.current = false;
        reading.current.anchor = { entryKey: key, offset: 12 };
        writeScroll(element, top);
        showStagedPosition(top);
        setFollowing(false);
        return;
      }
      if (!target) return;
      const top =
        element.scrollTop +
        target.getBoundingClientRect().top -
        conversationMessageNavigationTop(element);
      if (
        reading.current.follow &&
        !firstMountedRow &&
        (top >= element.scrollTop - 1 || element.scrollTop <= 1)
      ) {
        setActiveMarker(key);
        return;
      }
      reading.current.follow = false;
      jumpedMarker.current = key;
      traceDisclosure.current = false;
      writeScroll(element, top);
      reading.current.anchor = preserveReadingAnchor
        ? {
            entryKey: key,
            offset: target.getBoundingClientRect().top - element.getBoundingClientRect().top,
          }
        : undefined;
      setFollowing(false);
    },
    [
      jumpedMarker,
      reading,
      traceDisclosure,
      setFollowing,
      viewport,
      setActiveMarker,
      markerTargets,
      firstMountedRow,
      preserveReadingAnchor,
      restoreAllRows,
      showStagedPosition,
      stagedRows,
      writeScroll,
    ],
  );
  const focusedMessage = useRef<typeof focusMessage>(undefined);
  const focusTurn =
    focusMessage &&
    (focusMessage.messageId === undefined
      ? messages.find((message) => message.presentationKey === focusMessage.presentationKey)
      : messages.find((message) => message.id === focusMessage.messageId)
    )?.turnId;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (
      !element ||
      loading ||
      !selected ||
      !focusMessage ||
      focusedMessage.current === focusMessage
    )
      return;
    const findTarget = () => {
      if (focusMessage.messageId !== undefined)
        return Array.from(
          element.querySelectorAll<HTMLElement>('article.message[data-message-id]'),
        ).find((candidate) => candidate.dataset.messageId === focusMessage.messageId);
      return Array.from(element.querySelectorAll<HTMLElement>('[data-conversation-focus]')).find(
        (candidate) => candidate.dataset.conversationFocus === focusMessage.presentationKey,
      );
    };
    const focus = (target: HTMLElement | undefined) => {
      if (!target || !focusMessage.reveal(target)) return false;
      focusedMessage.current = focusMessage;
      reading.current.follow = false;
      jumpedMarker.current = undefined;
      traceDisclosure.current = false;
      writeScroll(
        element,
        element.scrollTop +
          target.getBoundingClientRect().top -
          conversationMessageNavigationTop(element),
      );
      if (preserveReadingAnchor) {
        const anchor = captureConversationScrollAnchor(element, focusMessage.moveFocus === false);
        reading.current.anchor =
          anchor?.message && focusMessage.moveFocus === false
            ? { ...anchor, keepTailSpace: true }
            : anchor;
      }
      setFollowing(false);
      if (focusMessage.moveFocus !== false) target.focus({ preventScroll: true });
      focusMessage.onFocused?.();
      return true;
    };
    const target = findTarget();
    if (focus(target) || typeof MutationObserver === 'undefined') return;
    if (!target && focusTurn) onToggle(`turn:${focusTurn}:complete`, true);
    const observer = new MutationObserver(() => {
      if (focus(findTarget())) observer.disconnect();
    });
    observer.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-busy'],
    });
    return () => observer.disconnect();
  }, [
    traceDisclosure,
    jumpedMarker,
    setFollowing,
    viewport,
    reading,
    focusMessage,
    focusTurn,
    loading,
    selected,
    onToggle,
    writeScroll,
    preserveReadingAnchor,
  ]);
  const releasePreviewAnchor = () => {
    followingAnchor.current = undefined;
    if (reading.current.anchor?.keepTailSpace)
      reading.current.anchor = { ...reading.current.anchor, keepTailSpace: undefined };
  };
  // The windowed history already owns its row measurements and tail spacing.
  // Keep the scroller viewport while avoiding an extra spacer measurement on cache resume.
  const ScrollContent = windowHistory ? 'div' : MessageScroller.Content;
  return createElement(
    ConversationOutputLayoutContext.Provider,
    { value: synchronizeScroll },
    <ClipboardWriteContext.Provider value={writeClipboardText}>
      <MessageScroller.Provider defaultScrollPosition="start" scrollEdgeThreshold={1}>
        <div className="conversation-container">
          <MessageScroller.Root className="conversation">
            <MessageScroller.Viewport
              ref={viewport}
              className="conversation-viewport"
              role="region"
              preserveScrollOnPrepend={false}
              data-opening-layout-pending={openingLayoutPending || undefined}
              data-warm-preview={(preserveReadingAnchor && !loading) || undefined}
              aria-label={uiText('chatMessages')}
              aria-busy={loading || openingLayoutPending || busy}
              inert={openingLayoutPending || undefined}
              tabIndex={0}
              onWheelCapture={(event) => {
                releasePreviewAnchor();
                if (event.deltaY < 0 && event.currentTarget.scrollTop <= 1) onEarlierHistory?.();
              }}
              onTouchMoveCapture={releasePreviewAnchor}
              onPointerDownCapture={(event) => {
                if (event.target === viewport.current) releasePreviewAnchor();
              }}
              onKeyDownCapture={(event) => {
                if (
                  event.currentTarget.scrollTop <= 1 &&
                  ['Home', 'PageUp', 'ArrowUp'].includes(event.key)
                )
                  onEarlierHistory?.();
                if (restoringRows || firstMountedRow) {
                  if (
                    ['Home', 'Tab'].includes(event.key) ||
                    ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
                  )
                    restoreAllRows();
                }
                if (
                  ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(
                    event.key,
                  )
                )
                  releasePreviewAnchor();
              }}
              onScroll={() => {
                const element = viewport.current;
                if (!element || loading || restore.current) return;
                if (
                  writtenScrollTop.current !== undefined &&
                  Math.abs(element.scrollTop - writtenScrollTop.current) < 1
                )
                  return;
                if (
                  reading.current.anchor?.keepTailSpace &&
                  restoreConversationScrollAnchor(
                    element,
                    reading.current.anchor,
                    previewTail.current ?? undefined,
                  )
                ) {
                  writeScroll(element, element.scrollTop);
                  return;
                }
                writtenScrollTop.current = undefined;
                followingAnchor.current = undefined;
                jumpedMarker.current = undefined;
                traceDisclosure.current = false;
                // Resume only at the actual bottom. A wider near-bottom zone
                // makes the following-state commit snap a manual scroll to the tail.
                // scrollTop is fractional while the two heights are rounded.
                const remaining = element.scrollHeight - element.clientHeight - element.scrollTop;
                const follow = remaining <= 1;
                const top = element.scrollTop;
                const delta = top - reading.current.top;
                if (delta < 0 && top <= 96) onEarlierHistory?.();
                const scrollPastWindow =
                  virtualRows &&
                  ((virtualRows.from > 0 &&
                    top <
                      virtualRows.layout.columnTop +
                        virtualRows.layout.offsets[virtualRows.from]!) ||
                    (virtualRows.to < virtualRows.layout.keys.length &&
                      top + element.clientHeight >
                        virtualRows.layout.columnTop +
                          virtualRows.layout.offsets[virtualRows.to]!));
                const tail = previewTail.current;
                if (
                  tail?.style.blockSize &&
                  (follow ||
                    element.scrollTop <=
                      element.scrollHeight - tail.offsetHeight - element.clientHeight)
                )
                  tail.style.blockSize = '';
                reading.current = {
                  ...reading.current,
                  top,
                  follow,
                  expanded: reading.current.expanded,
                  anchor:
                    preserveReadingAnchor && !follow
                      ? captureConversationScrollAnchor(element)
                      : undefined,
                };
                const selection = element.ownerDocument.getSelection();
                if (windowHistory && showAllHistory && (!selection || selection.isCollapsed)) {
                  setWindowPosition(element.scrollTop);
                  const activeElement = element.ownerDocument.activeElement;
                  const row = activeElement?.closest<HTMLElement>('[data-conversation-layout-row]');
                  const key = row && element.contains(row) && row.dataset.conversationLayoutRow;
                  setPinnedHistoryRows(key ? [key] : []);
                  setShowAllHistory(false);
                }
                const moveWindow = () => {
                  if (virtualRows)
                    setScrollAhead(
                      Math.abs(delta) >= element.clientHeight / 2 ? (delta > 0 ? 1 : -1) : 0,
                    );
                  if (stagedRows) showStagedPosition(top);
                  setFollowing(follow);
                };
                // A native thumb can cross the overscan in one scroll event.
                // Fill its new viewport before the browser paints the exposed spacer.
                if (scrollPastWindow) flushSync(moveWindow);
                else moveWindow();
                syncMessageNavigation(element);
              }}
            >
              <ScrollContent role="presentation">
                <div
                  ref={content}
                  className="reading-column"
                  data-measure-rows={measureOffscreenRows || undefined}
                  data-windowed-history={windowHistory || undefined}
                >
                  {!loading &&
                    (empty && !entryContent.length && !forkDivider && emptyState !== null ? (
                      <div className="welcome">
                        <h1>
                          {emptyState?.title ??
                            (selected ? uiText('startWithAnIdea') : uiText('continueYourWork'))}
                        </h1>
                        <p>
                          {emptyState?.detail ??
                            (selected
                              ? uiText('describeYourGoalOrAProblemTo')
                              : connected
                                ? uiText('selectAChatOrCreateOneFor')
                                : uiText('chooseALocalProjectAndConnectModels'))}
                        </p>
                      </div>
                    ) : (
                      <>
                        {!!stagedRows?.from && (
                          <div
                            aria-hidden="true"
                            style={{ height: stagedRows.layout.offsets[stagedRows.from] }}
                          />
                        )}
                        {forkVisible
                          ? [
                              ...entryContent.slice(0, forkIndex),
                              <div
                                key="fork-divider"
                                className="conversation-fork-divider my-5 flex items-center gap-4"
                                data-fork-divider=""
                                data-conversation-layout-row={
                                  windowHistory ? forkLayoutKey : undefined
                                }
                              >
                                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                                <UiButton
                                  variant="link"
                                  size="sm"
                                  disabled={!forkDivider.onOpenSource}
                                  onClick={forkDivider.onOpenSource}
                                >
                                  <HugeiconsIcon icon={GitForkIcon} aria-hidden="true" />
                                  {forkDivider.sourceUnavailable
                                    ? uiText('sourceChatUnavailable')
                                    : uiText('continueInChat')}
                                </UiButton>
                                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                              </div>,
                              ...entryContent.slice(forkIndex),
                            ]
                          : entryContent}
                        {virtualRows && virtualRows.to < virtualRows.layout.keys.length && (
                          <div
                            aria-hidden="true"
                            style={{
                              height:
                                virtualRows.layout.rowEnd -
                                virtualRows.layout.offsets[virtualRows.to]!,
                            }}
                          />
                        )}
                      </>
                    ))}
                </div>
                <div ref={previewTail} aria-hidden="true" />
              </ScrollContent>
            </MessageScroller.Viewport>
            {navigationOverflow && markers.length > 0 && (
              <ConversationMessageNavigation
                markers={markers}
                activeKey={activeMarker}
                onJump={jumpToMessage}
              />
            )}
          </MessageScroller.Root>
          {(loading || openingLayoutPending) && (
            <div className="conversation-loading" role="status" aria-label={uiText('loadingChat')}>
              <Spinner aria-hidden="true" size={16} />
            </div>
          )}
          {!following && showJump && !loading && !openingLayoutPending && (
            <ConversationJump
              busy={busy}
              onJump={(scrollToEnd) => {
                const element = viewport.current;
                if (!element) return;
                reading.current.follow = true;
                followingAnchor.current = undefined;
                if (previewTail.current) previewTail.current.style.blockSize = '';
                traceDisclosure.current = false;
                reading.current.anchor = undefined;
                jumpedMarker.current = undefined;
                if (typeof element.scrollTo === 'function' && scrollToEnd({ behavior: 'instant' }))
                  writeScroll(element, element.scrollTop);
                else writeScroll(element, element.scrollHeight);
                if (stagedRows) showStagedPosition(element.scrollTop);
                reading.current = { ...reading.current, follow: true, top: element.scrollTop };
                setFollowing(true);
              }}
            />
          )}
        </div>
      </MessageScroller.Provider>
    </ClipboardWriteContext.Provider>,
  );
}
