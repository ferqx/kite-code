import {
  defaultRangeExtractor,
  observeElementRect,
  type Range,
  useVirtualizer,
  type Virtualizer,
} from '@tanstack/react-virtual';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { useConversationProjection } from './use-conversation-projection';
import type { useConversationState } from './use-conversation-state';
import { useVirtualDisclosures } from './use-virtual-disclosures';

type Entries = ReturnType<typeof useConversationProjection>['projection']['visibleEntries'];

function measureRow(
  node: HTMLDivElement,
  entry: ResizeObserverEntry | undefined,
  list: Virtualizer<HTMLDivElement, HTMLDivElement>,
) {
  // Reattaching an overscan row during scrolling need not force layout.
  // ResizeObserver delivers the current border box before paint. Cold rows,
  // initial restoration and environments without observers still measure now.
  if (
    !entry &&
    list.scrollRect?.height &&
    list.scrollElement?.isConnected &&
    node.ownerDocument.defaultView?.ResizeObserver
  ) {
    const key = list.options.getItemKey(Number(node.dataset.index));
    const saved = list.itemSizeCache.get(key);
    if (saved !== undefined) return saved;
  }
  const height = entry?.borderBoxSize?.[0]?.blockSize ?? node.getBoundingClientRect().height;
  if (!height && !list.scrollElement?.clientWidth) {
    const index = Number(node.dataset.index);
    return (
      list.itemSizeCache.get(list.options.getItemKey(index)) ?? list.options.estimateSize(index)
    );
  }
  const style = node.ownerDocument.defaultView!.getComputedStyle(node);
  return (
    height + (parseFloat(style.marginBlockStart) || 0) + (parseFloat(style.marginBlockEnd) || 0)
  );
}

export function useConversationVirtualizer(
  state: ReturnType<typeof useConversationState>,
  enabled: boolean,
  entries: Entries,
  forkIndex: number,
  forkKey: string | undefined,
  pinned: readonly (string | null)[],
) {
  const { viewport, content, reading, activeTurnId, initialReading, saveVirtualLayout, following } =
    state;
  // A new text revision need not invalidate the entire measurement cache.
  const committed = useRef<{ keys: string[]; active: number[] } | undefined>(undefined);
  const rows = useMemo(() => {
    const keys: string[] = [];
    const active: number[] = [];
    if (enabled) {
      for (const row of entries) {
        if (forkKey && keys.length === forkIndex) keys.push(forkKey);
        if (
          row.some(
            (entry) =>
              (activeTurnId &&
                (entry.turnId === activeTurnId || entry.groups[0]?.[0]?.turnId === activeTurnId)) ||
              entry.groups[0]?.[0]?.pendingSave,
          )
        )
          active.push(keys.length);
        keys.push(row[0]!.key);
      }
      if (forkKey && keys.length === forkIndex) keys.push(forkKey);
    }
    const previous = committed.current;
    if (
      previous &&
      previous.keys.length === keys.length &&
      previous.active.length === active.length &&
      keys.every((key, i) => key === previous.keys[i]) &&
      active.every((index, i) => index === previous.active[i])
    )
      return previous;
    return { keys, active };
  }, [entries, enabled, activeTurnId, forkKey, forkIndex]);
  useLayoutEffect(() => {
    committed.current = rows;
  }, [rows]);
  const { keys, active } = rows;
  const saved = useMemo(() => {
    const layout = initialReading?.rowLayout;
    return new Map(layout?.keys.map((key, i) => [key, layout.heights[i]!]));
  }, [initialReading]);
  // Calibrate the cold estimate once from mounted rows. Rebuilding the key
  // accessor invalidates estimates, keeping TanStack's measured sizes by key.
  const [sample, setSample] = useState<number>();
  const estimate = sample ?? 144;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh unmeasured rows after the initial sample.
  const getItemKey = useCallback((index: number) => keys[index]!, [keys, estimate]);
  const { moving, restore } = useVirtualDisclosures(viewport, enabled, keys);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      for (const index of active) indexes.add(index);
      const [focus, ...selection] = pinned;
      for (const key of [focus, ...moving]) {
        const index = key ? keys.indexOf(key) : -1;
        if (index >= 0) indexes.add(index);
      }
      const pinnedIndexes = selection
        .map((key) => (key ? keys.indexOf(key) : -1))
        .filter((index) => index >= 0);
      // Keep the whole selected text, but never fill the gap to a distant focused row.
      if (pinnedIndexes.length) {
        for (let i = Math.min(...pinnedIndexes); i <= Math.max(...pinnedIndexes); i++)
          indexes.add(i);
      }
      return [...indexes].sort((a, b) => a - b);
    },
    [active, pinned, keys, moving],
  );
  // The conversation captures the reader before the virtual range changes.
  // All scroll writes (including following and restoring) stay with that owner.
  const offsetListener = useRef<((offset: number, scrolling: boolean) => void) | undefined>(
    undefined,
  );
  const viewportHeight = useRef(initialReading?.rowLayout?.viewportHeight);
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    enabled,
    count: keys.length,
    getScrollElement: () => viewport.current,
    getItemKey,
    estimateSize: (i) => saved.get(keys[i]!) ?? estimate,
    measureElement: measureRow,
    rangeExtractor,
    anchorTo: 'end',
    overscan: sample && sample >= (viewportHeight.current || 720) ? 2 : 8,
    initialRect: {
      width: initialReading?.rowLayout?.width ?? 0,
      height: initialReading?.rowLayout?.viewportHeight || 720,
    },
    initialOffset: () => (reading.current.follow ? Number.MAX_SAFE_INTEGER : reading.current.top),
    // Hidden retained conversations report a zero rect. Keep the last readable
    // range until their viewport has real dimensions again.
    observeElementRect: (instance, notify) =>
      observeElementRect(instance, (rect) => {
        if (rect.height > 0) {
          viewportHeight.current = rect.height;
          notify(rect);
        }
      }),
    observeElementOffset: (_, notify) => {
      offsetListener.current = notify;
      return () => {
        offsetListener.current = undefined;
      };
    },
    scrollToFn: () => {},
    useFlushSync: false,
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  const items = enabled ? virtualizer.getVirtualItems() : undefined;
  useLayoutEffect(() => {
    if (sample !== undefined || !items?.length) return;
    const heights = items
      .map((item) => virtualizer.itemSizeCache.get(item.key))
      .filter((size): size is number => !!size);
    if (heights.length >= 3)
      setSample(heights.sort((a, b) => a - b)[Math.floor(heights.length / 2)]);
  }, [items, sample, virtualizer]);
  const total = enabled ? virtualizer.getTotalSize() : 0;
  const syncOffset = useCallback(
    (top: number) => {
      if (top !== virtualizer.scrollOffset) offsetListener.current?.(top, false);
    },
    [virtualizer],
  );
  useLayoutEffect(() => {
    if (!enabled || !keys.length) return;
    const element = viewport.current;
    const column = content.current;
    if (!element || !column) return;
    saveVirtualLayout.current = () => {
      const rows = virtualizer.measurementsCache;
      if (!rows.length || rows.length !== keys.length) return;
      return {
        width: column.clientWidth,
        viewportHeight: element.clientHeight,
        columnTop:
          column.getBoundingClientRect().top -
          element.getBoundingClientRect().top +
          element.scrollTop,
        pixelRatio: element.ownerDocument.defaultView!.devicePixelRatio,
        keys,
        offsets: rows.map((row) => row.start),
        heights: rows.map((row) => row.size),
        rowEnd: virtualizer.getTotalSize(),
      };
    };
    return () => {
      saveVirtualLayout.current = undefined;
    };
  }, [enabled, content, keys, viewport, virtualizer, saveVirtualLayout]);
  // Manual scroll already calls syncOffset. Reconcile layout changes without
  // forcing a viewport measurement on unrelated composer updates.
  const observedHeight = virtualizer.scrollRect?.height;
  // biome-ignore lint/correctness/useExhaustiveDependencies: The virtualizer mutates in place. New rows or viewport dimensions can move the anchor without changing total height.
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!enabled || state.showAllHistory || !element) return;
    const height = element.clientHeight;
    if (!height) return;
    const anchor = reading.current.anchor;
    const index = anchor ? keys.indexOf(anchor.entryKey) : -1;
    const row = virtualizer.measurementsCache[index];
    syncOffset(
      following
        ? Math.max(0, total - height)
        : row && anchor
          ? Math.max(0, row.start - anchor.offset)
          : element.scrollTop,
    );
  }, [
    enabled,
    state.showAllHistory,
    viewport,
    reading,
    keys,
    virtualizer,
    following,
    total,
    syncOffset,
    items,
    observedHeight,
  ]);
  const measureEntry = useCallback(
    (node: HTMLDivElement | null) => {
      const cleanup = node && restore(node);
      virtualizer.measureElement(node);
      if (cleanup)
        return () => {
          cleanup();
          virtualizer.measureElement(null);
        };
      return undefined;
    },
    [restore, virtualizer],
  );
  return { items, total, keys, virtualizer, syncOffset, measureEntry };
}
