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
  captureConversationScrollAnchor,
  conversationRowRange,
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
import { useConversationVirtualizer } from './use-conversation-virtualizer';

export function useConversationViewport(
  conversationState: ReturnType<typeof useConversationState>,
  projectedConversation: ReturnType<typeof useConversationProjection>,
) {
  const uiText = useTranslation('activity');

  const {
    forkDivider,
    windowHistory,
    loading,
    showAllHistory,
    focusMessage,
    preserveReadingAnchor,
    openingLayoutPending,
    openAtEnd,
    restoringRows,
    reading,
    following,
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
    messageNavigation,
    plainHistoryFacts,
    traceTurns,
    deferredTools,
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
    followingLayout,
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
  const canWindow = windowHistory && !loading && !focusMessage;
  const windowed = canWindow && !showAllHistory;
  const [pinnedHistoryRows, setPinnedHistoryRows] = useState<readonly (string | null)[]>([]);
  const { items, total, keys, virtualizer, syncOffset, measureEntry } = useConversationVirtualizer(
    conversationState,
    canWindow,
    visibleEntries,
    forkIndex,
    forkLayoutKey,
    pinnedHistoryRows,
  );
  const virtualRows = windowed ? items : undefined;
  // Select-all temporarily mounts the entire loaded history. A programmatic
  // jump back to the tail may never emit a manual scroll after deselection.
  useEffect(() => {
    const element = viewport.current;
    if (!canWindow || !showAllHistory || !element) return;
    const document = element.ownerDocument;
    const release = () => {
      const selection = document.getSelection();
      // Both endpoints can be inside the viewport without selecting the viewport itself.
      if (selection && !selection.isCollapsed) {
        for (let index = 0; index < selection.rangeCount; index++) {
          const range = selection.getRangeAt(index);
          if (!range.collapsed && range.intersectsNode(element)) return;
        }
      }
      setShowAllHistory(false);
    };
    document.addEventListener('selectionchange', release);
    return () => document.removeEventListener('selectionchange', release);
  }, [canWindow, showAllHistory, setShowAllHistory, viewport]);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || loading || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => scrollAfterResize.current());
    observer.observe(element);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [content, viewport, scrollAfterResize, loading]);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!virtualRows || !element || openingLayoutPending) return;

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
      const visible = keys.map((key) => key ?? null);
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
  // Non-windowed readers progressively mount the full transcript.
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
    restoreRows &&
    !loading &&
    !focusMessage &&
    !forkDivider &&
    restoreRows.layout.keys.every(
      (key, index) => projection.visibleEntries[index]?.[0]?.key === key,
    )
      ? restoreRows
      : undefined;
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
        syncOffset(top);
        return;
      }
      setRestoreRows((current) => {
        if (!current) return current;
        const visible = conversationRowRange(current.layout, top);
        if (visible.from >= current.from && visible.to <= current.to) return current;
        return { layout: current.layout, ...visible };
      });
    },
    [setRestoreRows, syncOffset, windowed],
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
              showAllHistory,
              !!focusMessage,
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
    const renderRow = (index: number, virtualIndex?: number) => {
      const visibleEntry = projection.visibleEntries[index]!;
      if (index < firstMountedRow) return null;
      const entry = visibleEntry[0]!;
      const message = entry.groups[0]?.[0];
      const isMarker = messageNavigation && !loading && message && isNavigationMessage(message);
      const layoutIndex = index;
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
      if (
        !virtualRows &&
        !traceTurn &&
        !preserveReadingAnchor &&
        !isMarker &&
        segments.length === 1
      )
        return segments[0]!.content;
      const Entry = entry.turnId && !traceTurn ? ConversationTurnEntry : 'div';
      return (
        <Entry
          key={entry.key}
          data-index={virtualIndex}
          ref={virtualRows ? measureEntry : undefined}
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
    };
    const entryContent = virtualRows
      ? virtualRows.map(({ index }) =>
          index === forkIndex
            ? null
            : renderRow(forkIndex >= 0 && index > forkIndex ? index - 1 : index, index),
        )
      : projection.visibleEntries.map((_, index) => renderRow(index));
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
    showAllHistory,
    focusMessage,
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
    measureEntry,
    forkIndex,
    firstMountedRow,
  ]);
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
  useEffect(() => {
    const root = viewport.current;
    const column = content.current;
    if (
      !conversationState.toolReadActive ||
      !deferredTools?.turns.size ||
      !root ||
      !column ||
      loading ||
      showAllHistory ||
      openingLayoutPending
    )
      return;
    const requested = new Set<string>();
    const targets = new Map<Element, string[]>();
    const Observer = root.ownerDocument.defaultView?.IntersectionObserver;
    // Overscan and transient measurement rows are not evidence of visibility.
    // Explicit expansion and restored open processes take priority over observation.
    for (const node of column.children) {
      const index = Number(node.getAttribute('data-index'));
      if (!node.hasAttribute('data-index') || index === forkIndex) continue;
      for (const { turnId } of visibleEntries[
        forkIndex >= 0 && index > forkIndex ? index - 1 : index
      ] ?? []) {
        if (!turnId) continue;
        const mode = deferredTools.turns.get(turnId);
        if (!mode) continue;
        if (traceProcesses.get(`turn:${turnId}:complete`)?.open) requested.add(turnId);
        else if (mode === 'visible') {
          if (!Observer) requested.add(turnId);
          else targets.set(node, [...(targets.get(node) ?? []), turnId]);
        }
      }
    }
    if (requested.size) deferredTools.request([...requested]);
    if (!Observer || !targets.size) return;
    let active = true;
    const observer = new Observer(
      (changes) => {
        if (!active || !root.isConnected || root.closest('[hidden], [inert]')) return;
        const ids = new Set(
          changes.flatMap((change) =>
            change.isIntersecting && change.intersectionRatio > 0
              ? (targets.get(change.target) ?? [])
              : [],
          ),
        );
        if (ids.size) deferredTools.request([...ids]);
      },
      { root },
    );
    for (const node of targets.keys()) observer.observe(node);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [
    conversationState.toolReadActive,
    deferredTools,
    viewport,
    content,
    loading,
    showAllHistory,
    openingLayoutPending,
    visibleEntries,
    forkIndex,
    traceProcesses,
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
  }, [markerKeys, virtualRows, stagedRows, firstMountedRow, syncMessageNavigation]);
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
      if (!target && (stagedRows || virtualRows)) {
        const index = (stagedRows?.layout.keys ?? keys).indexOf(key);
        if (index < 0) return;
        const top =
          (stagedRows
            ? stagedRows.layout.columnTop + stagedRows.layout.offsets[index]!
            : virtualizer.measurementsCache[index]!.start) - 12;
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
      keys,
      virtualRows,
      virtualizer,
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
    writtenScrollTop.current = undefined;
    followingAnchor.current = undefined;
    if (reading.current.anchor?.keepTailSpace)
      reading.current.anchor = { ...reading.current.anchor, keepTailSpace: undefined };
  };
  const divider =
    forkDivider && forkIndex >= firstMountedRow ? (
      <div
        key="fork-divider"
        data-index={windowed ? forkIndex : undefined}
        ref={windowed ? virtualizer.measureElement : undefined}
        className="conversation-fork-divider my-5 flex items-center gap-4"
        data-fork-divider=""
        data-conversation-layout-row={windowHistory ? forkLayoutKey : undefined}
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
      </div>
    ) : null;
  // Keep consecutive rows in natural flow. A pinned active row can be separated
  // from the viewport by a second gap without mounting the intervening history.
  const renderedRows = [];
  if (virtualRows) {
    let end = 0;
    for (const [position, item] of virtualRows.entries()) {
      if (item.start > end)
        renderedRows.push(
          <div
            key={position === 0 ? 'gap:head' : `gap:${item.index}`}
            aria-hidden="true"
            style={{ height: item.start - end }}
          />,
        );
      renderedRows.push(item.index === forkIndex ? divider : entryContent[position]);
      end = item.end;
    }
    if (total > end)
      renderedRows.push(<div key="gap:tail" aria-hidden="true" style={{ height: total - end }} />);
  } else {
    renderedRows.push(...entryContent);
    if (divider) renderedRows.splice(forkIndex, 0, divider);
  }

  return createElement(
    ConversationOutputLayoutContext.Provider,
    { value: synchronizeScroll },
    <ClipboardWriteContext.Provider value={writeClipboardText}>
      <MessageScroller.Provider
        defaultScrollPosition={openAtEnd ? 'end' : 'start'}
        scrollEdgeThreshold={1}
      >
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
              onPointerDownCapture={releasePreviewAnchor}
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
                if (followingLayout(element)) {
                  writeFollowing(element);
                  return;
                }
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
                  syncOffset(element.scrollTop);
                  const activeElement = element.ownerDocument.activeElement;
                  const row = activeElement?.closest<HTMLElement>('[data-conversation-layout-row]');
                  const key = row && element.contains(row) && row.dataset.conversationLayoutRow;
                  setPinnedHistoryRows(key ? [key] : []);
                  setShowAllHistory(false);
                }
                const moveWindow = () => {
                  if (virtualRows || stagedRows) showStagedPosition(top);
                  setFollowing(follow);
                };
                // A native thumb can cross the overscan in one scroll event.
                // Fill its new viewport before the browser paints the exposed spacer.
                if (virtualRows) flushSync(moveWindow);
                else moveWindow();
                syncMessageNavigation(element);
              }}
            >
              <MessageScroller.Content role="presentation">
                {(!openAtEnd || !loading) && (
                  <>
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
                            {renderedRows}
                          </>
                        ))}
                    </div>
                    <div ref={previewTail} aria-hidden="true" />
                  </>
                )}
              </MessageScroller.Content>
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
                if (windowHistory && showAllHistory) setShowAllHistory(false);
                reading.current.follow = true;
                followingAnchor.current = undefined;
                if (previewTail.current) previewTail.current.style.blockSize = '';
                traceDisclosure.current = false;
                reading.current.anchor = undefined;
                jumpedMarker.current = undefined;
                if (typeof element.scrollTo === 'function' && scrollToEnd({ behavior: 'instant' }))
                  writeScroll(element, element.scrollTop);
                else writeScroll(element, element.scrollHeight);
                if (virtualRows || stagedRows) showStagedPosition(element.scrollTop);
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
