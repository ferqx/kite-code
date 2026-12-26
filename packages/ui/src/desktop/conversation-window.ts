const ENTRY_SELECTOR = '[data-conversation-entry-key]';
const MESSAGE_SELECTOR = 'article.message[data-message-id]';
const readingEntries = new WeakMap<HTMLElement, WeakRef<HTMLElement>>();

export const STAGED_HISTORY_MIN_ROWS = 240;
const STAGED_HISTORY_MAX_ROWS = 4_096;

/** Whether the displayed range is confirmed back to the start of the transcript. */
export type ConversationHistoryStart = 'included' | 'unconfirmed';

/** Already displayed geometry is a presentation hint and carries no read authority. */
export type ConversationRowLayout = {
  width: number;
  viewportHeight: number;
  columnTop: number;
  pixelRatio: number;
  keys: readonly string[];
  offsets: readonly number[];
  heights: readonly number[];
  rowEnd: number;
};

export function measureConversationRowLayout(
  viewport: HTMLElement,
  column: HTMLElement,
): ConversationRowLayout | undefined {
  if (
    !column.isConnected ||
    column.childElementCount < STAGED_HISTORY_MIN_ROWS ||
    column.childElementCount > STAGED_HISTORY_MAX_ROWS ||
    !viewport.clientHeight ||
    !column.clientWidth
  )
    return;
  const view = column.ownerDocument.defaultView;
  if (!view) return;
  const keys: string[] = [];
  const offsets: number[] = [];
  const heights: number[] = [];
  let last: HTMLElement | undefined;
  for (const child of column.children) {
    if (!(child instanceof view.HTMLElement)) return;
    const key = child.dataset.conversationLayoutRow;
    if (key === undefined || !child.style.containIntrinsicBlockSize) return;
    const offset = child.offsetTop;
    if (offsets.length && offset <= offsets.at(-1)!) return;
    keys.push(key);
    offsets.push(offset);
    heights.push(child.offsetHeight);
    last = child;
  }
  return {
    width: column.clientWidth,
    viewportHeight: viewport.clientHeight,
    columnTop:
      column.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top +
      viewport.scrollTop,
    pixelRatio: view.devicePixelRatio,
    keys,
    offsets,
    heights,
    rowEnd: last!.offsetTop + last!.offsetHeight,
  };
}

export function conversationRowRange(
  layout: ConversationRowLayout,
  scrollTop: number,
  scrollAhead: -1 | 0 | 1 = 0,
) {
  const { offsets, viewportHeight, columnTop } = layout;
  const search = (position: number) => {
    let start = 0;
    let end = offsets.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (offsets[middle]! <= position) start = middle + 1;
      else end = middle;
    }
    return start;
  };
  const top = scrollTop - columnTop;
  return {
    from: Math.max(0, search(top - (scrollAhead === -1 ? 2 : 1) * viewportHeight) - 1),
    to: Math.min(offsets.length, search(top + (scrollAhead === 1 ? 3 : 2) * viewportHeight) + 1),
  };
}

export type ConversationScrollAnchor = {
  entryKey: string;
  offset: number;
  message?: { id: string; offset: number };
  keepTailSpace?: true;
};

/** Persist only a visible entry identity and its position relative to the viewport. */
export function captureConversationScrollAnchor(
  viewport: HTMLElement,
  preferProse = false,
): ConversationScrollAnchor | undefined {
  if (!viewport.isConnected) return undefined;
  const bounds = viewport.getBoundingClientRect();
  if (bounds.bottom <= bounds.top) return undefined;
  const entries = viewport.querySelectorAll<HTMLElement>(ENTRY_SELECTOR);
  // While reading a long review, the first visible row can still be a
  // changing process header. Anchor the review entry across receipt handoff.
  if (!preferProse) {
    const middle = (bounds.top + bounds.bottom) / 2;
    for (const focus of viewport.querySelectorAll<HTMLElement>('[data-conversation-focus]')) {
      const rect = focus.getBoundingClientRect();
      if (rect.height < bounds.height || rect.top > middle || rect.bottom <= middle) continue;
      const entry = focus.closest<HTMLElement>(ENTRY_SELECTOR);
      if (!entry || !viewport.contains(entry)) continue;
      readingEntries.set(viewport, new WeakRef(entry));
      return {
        entryKey: entry.dataset.conversationEntryKey!,
        offset: entry.getBoundingClientRect().top - bounds.top,
      };
    }
  }
  const selector = preferProse ? `${MESSAGE_SELECTOR}:is(.user,.assistant)` : MESSAGE_SELECTOR;
  let fallback: { entry: HTMLElement; anchor: ConversationScrollAnchor } | undefined;
  let start = 0;
  let end = entries.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (entries[middle]!.getBoundingClientRect().bottom <= bounds.top) start = middle + 1;
    else end = middle;
  }
  for (let index = start; index < entries.length; index++) {
    const entry = entries[index]!;
    const position = entry.getBoundingClientRect();
    if (position.top >= bounds.bottom) break;
    const entryKey = entry.dataset.conversationEntryKey;
    if (entryKey !== undefined && position.bottom > bounds.top) {
      const anchor: ConversationScrollAnchor = { entryKey, offset: position.top - bounds.top };
      for (const message of entry.querySelectorAll<HTMLElement>(selector)) {
        const body = message.getBoundingClientRect();
        if (body.height && body.top < bounds.bottom && body.bottom > bounds.top) {
          // The reader is in the process above this reply. A disclosure filling
          // in below the viewport's top must not move the process out of view.
          if (!preferProse && position.top < bounds.top && body.top > bounds.top) break;
          anchor.message = { id: message.dataset.messageId!, offset: body.top - bounds.top };
          readingEntries.set(viewport, new WeakRef(message));
          return anchor;
        }
      }
      if (preferProse) {
        fallback ??= { entry, anchor };
        continue;
      }
      readingEntries.set(viewport, new WeakRef(entry));
      return anchor;
    }
  }
  if (fallback) readingEntries.set(viewport, new WeakRef(fallback.entry));
  return fallback?.anchor;
}

/** Compensate the anchor's own movement, never unrelated tail height changes. */
export function restoreConversationScrollAnchor(
  viewport: HTMLElement,
  anchor: ConversationScrollAnchor,
  tail?: HTMLElement,
) {
  if (!viewport.isConnected || !Number.isFinite(anchor.offset)) return false;
  const bounds = viewport.getBoundingClientRect();
  if (bounds.bottom <= bounds.top) return false;
  const cached = readingEntries.get(viewport)?.deref();
  const savedMessage = anchor.message;
  let entry: HTMLElement | undefined;
  let offset = anchor.offset;
  if (savedMessage) {
    if (
      cached?.dataset.messageId === savedMessage.id &&
      viewport.contains(cached) &&
      cached.getBoundingClientRect().height
    ) {
      entry = cached;
    } else {
      // Run and trace facts can move the same message into a different wrapper.
      for (const message of viewport.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR)) {
        if (
          message.dataset.messageId !== savedMessage.id ||
          !message.getBoundingClientRect().height
        )
          continue;
        if (entry) {
          entry = undefined;
          break;
        }
        entry = message;
      }
    }
    if (entry) offset = savedMessage.offset;
  }
  const foundMessage = !!entry;
  if (
    !entry &&
    cached?.dataset.conversationEntryKey === anchor.entryKey &&
    viewport.contains(cached)
  )
    entry = cached;
  if (!entry) {
    // A saved anchor may outlive a viewport or a replaced history entry. Look
    // it up once in the current tree, then reuse that attached element.
    for (const candidate of viewport.querySelectorAll<HTMLElement>(ENTRY_SELECTOR)) {
      if (candidate.dataset.conversationEntryKey !== anchor.entryKey) continue;
      entry = candidate;
      break;
    }
  }
  if (!entry) return false;
  readingEntries.set(viewport, new WeakRef(entry));
  const entryBounds = entry.getBoundingClientRect();
  const delta = entryBounds.top - bounds.top - offset;
  if (!Number.isFinite(delta)) return false;
  const before = viewport.scrollTop;
  if (tail && anchor.keepTailSpace && foundMessage) {
    const desired = before + delta;
    const height = viewport.clientHeight;
    const padding = viewport.ownerDocument.defaultView?.getComputedStyle(viewport).paddingBottom;
    const naturalHeight =
      tail.getBoundingClientRect().top -
      bounds.top +
      before -
      viewport.clientTop +
      (Number.parseFloat(padding ?? '') || 0);
    const reserve = Math.min(height, Math.max(0, Math.ceil(desired + height - naturalHeight)));
    const size = reserve ? `${reserve}px` : '';
    if (tail.style.blockSize !== size) tail.style.blockSize = size;
    const shortfall = Math.ceil(desired + height - viewport.scrollHeight);
    if (shortfall > 0 && reserve < height)
      tail.style.blockSize = `${Math.min(height, reserve + shortfall)}px`;
  }
  let moved = 0;
  if (delta || viewport.scrollTop !== before) {
    viewport.scrollTop = before + delta;
    moved = viewport.scrollTop - before;
  }
  return Math.abs(delta - moved) < 1 &&
    entryBounds.bottom - moved > bounds.top &&
    entryBounds.top - moved < bounds.bottom
    ? 'visible'
    : 'clamped';
}
