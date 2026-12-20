import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual';
import {
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

const rowHeight = 32;
const rowGap = 2;
const step = rowHeight + rowGap;
const overscan = 5;
const initialRows = 24;
const viewportSelector = '[data-slot="scroll-area-viewport"]';
const directoryObservers = new WeakMap<
  HTMLElement,
  {
    observer: IntersectionObserver;
    subscribers: Map<Element, (visible: boolean) => void>;
  }
>();

function observeDirectoryList(element: HTMLElement, setVisible: (visible: boolean) => void) {
  const viewport = element.closest<HTMLElement>(viewportSelector);
  const Observer = viewport?.ownerDocument.defaultView?.IntersectionObserver;
  if (!viewport || !Observer) return;
  let entry = directoryObservers.get(viewport);
  if (!entry) {
    const subscribers = new Map<Element, (visible: boolean) => void>();
    const observer = new Observer(
      (entries) => {
        for (const item of entries) subscribers.get(item.target)?.(item.isIntersecting);
      },
      { root: viewport, rootMargin: `${overscan * step}px 0px` },
    );
    entry = { observer, subscribers };
    directoryObservers.set(viewport, entry);
  }
  const { observer, subscribers } = entry;
  subscribers.set(element, setVisible);
  observer.observe(element);
  return () => {
    subscribers.delete(element);
    observer.unobserve(element);
    if (!subscribers.size) {
      observer.disconnect();
      directoryObservers.delete(viewport);
    }
  };
}

type Session = { sessionId: string; pendingFirstSend?: boolean };

export function useSidebarSessionWindow(
  sessions: readonly Session[],
  enabled: boolean,
  selected: string | undefined,
  canOpen: boolean,
  moving: string | undefined,
  deferDistantGroups: boolean,
) {
  const list = useRef<HTMLElement>(null);
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const [offset, setOffset] = useState(0);
  const [intent, setIntent] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [menu, setMenu] = useState<string>();
  const [nearViewport, setNearViewport] = useState(
    () => !deferDistantGroups || typeof window === 'undefined' || !window.IntersectionObserver,
  );
  const indexesById = useMemo(
    () => new Map(sessions.map((session, index) => [session.sessionId, index])),
    [sessions],
  );
  const getItemKey = useCallback((index: number) => sessions[index]!.sessionId, [sessions]);
  const getScrollElement = useCallback(() => viewport, [viewport]);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      for (const key of [selected, intent, focused, menu, moving]) {
        if (!key) continue;
        const index = indexesById.get(key) ?? -1;
        if (index < 0) continue;
        indexes.add(index);
        // Keep the next tab stops available when focus walks out of the visible window.
        if (key === focused) {
          if (index > 0) indexes.add(index - 1);
          if (index < range.count - 1) indexes.add(index + 1);
        }
      }
      return [...indexes].sort((left, right) => left - right);
    },
    [selected, intent, focused, menu, moving, indexesById],
  );
  const virtualizer = useVirtualizer({
    enabled,
    useFlushSync: false,
    useAnimationFrameWithResizeObserver: true,
    count: sessions.length,
    getScrollElement,
    getItemKey,
    estimateSize: () => rowHeight,
    gap: rowGap,
    scrollMargin: offset,
    overscan,
    rangeExtractor,
  });
  useLayoutEffect(() => {
    const element = list.current;
    if (!enabled || !element) return;
    const viewport = element.closest<HTMLElement>(viewportSelector);
    if (!viewport) return;
    const directory = element.closest<HTMLElement>('.workspace-directory-content');
    setViewport(viewport);
    const measure = () => {
      const next = Math.max(
        0,
        element.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top -
          viewport.clientTop +
          viewport.scrollTop,
      );
      setOffset((prior) => (Math.abs(prior - next) < 0.5 ? prior : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(element);
    if (directory) observer.observe(directory);
    return () => observer.disconnect();
  }, [enabled]);
  useLayoutEffect(() => {
    const element = list.current;
    if (!deferDistantGroups || enabled || !element) return;
    return observeDirectoryList(element, setNearViewport);
  }, [deferDistantGroups, enabled]);
  useLayoutEffect(() => {
    if (!intent) return;
    const target = [...(list.current?.querySelectorAll<HTMLElement>('.session-heading') ?? [])]
      .find((row) => row.dataset.sessionId === intent)
      ?.querySelector<HTMLButtonElement>('.session-row:not(:disabled)');
    if (target) {
      target.focus();
      setIntent(undefined);
    }
  }, [intent]);
  const setMenuOpen = useCallback((id: string, open: boolean) => {
    setMenu((previous) => (open ? id : previous === id ? undefined : previous));
  }, []);
  const onFocusCapture = useCallback((event: FocusEvent<HTMLElement>) => {
    if (event.target instanceof HTMLElement)
      setFocused(event.target.closest<HTMLElement>('.session-heading')?.dataset.sessionId);
  }, []);
  const onBlurCapture = useCallback((event: FocusEvent<HTMLElement>) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !event.currentTarget.contains(event.relatedTarget)
    )
      setFocused(undefined);
  }, []);
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (
      !enabled ||
      !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
      !(event.target instanceof HTMLElement) ||
      !event.currentTarget.contains(event.target)
    )
      return false;
    const active = event.target.closest<HTMLElement>('.session-heading')?.dataset.sessionId;
    const more = event.currentTarget.querySelector<HTMLButtonElement>('.session-load-more');
    const all = canOpen
      ? sessions.flatMap(({ sessionId, pendingFirstSend }) => (pendingFirstSend ? [] : [sessionId]))
      : [];
    if (more) all.push('');
    if (!all.length) return true;
    const index = more && event.target === more ? all.length - 1 : all.indexOf(active ?? '');
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? all.length - 1
          : Math.max(0, Math.min(all.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
    event.preventDefault();
    const id = all[next]!;
    if (!id) more?.focus();
    else if (id !== active) {
      const row = [...event.currentTarget.querySelectorAll<HTMLElement>('.session-heading')].find(
        (element) => element.dataset.sessionId === id,
      );
      const button = row?.querySelector<HTMLButtonElement>('.session-row');
      if (button) button.focus();
      else {
        virtualizer.scrollToIndex(
          sessions.findIndex((session) => session.sessionId === id),
          {
            align: 'auto',
          },
        );
        setIntent(id);
      }
    }
    return true;
  }
  function renderRows(render: (index: number) => ReactNode) {
    if (!enabled) {
      const retained = [selected, intent, focused, menu, moving].some(
        (id) => id && indexesById.has(id),
      );
      if (!deferDistantGroups || nearViewport || retained || !sessions.length)
        return sessions.map((_, index) => render(index));
      return <div aria-hidden="true" style={{ height: sessions.length * step - rowGap }} />;
    }
    const rows = virtualizer.getVirtualItems();
    const scroll = virtualizer.scrollOffset;
    const height = viewport?.clientHeight;
    if (
      scroll !== null &&
      height &&
      (offset > scroll + height + overscan * step ||
        offset + sessions.length * step < scroll - overscan * step)
    ) {
      const retained = [selected, intent, focused, menu, moving].flatMap((id) => {
        const index = id === undefined ? undefined : indexesById.get(id);
        return index === undefined ? [] : [index];
      });
      return positionedRows(
        [...new Set(retained)].sort((left, right) => left - right),
        render,
      );
    }
    let indexes = rows.map(({ index }) => index);
    if (!indexes.length) {
      indexes = rangeExtractor({
        startIndex: 0,
        endIndex: Math.min(initialRows - 1, sessions.length - 1),
        overscan: 0,
        count: sessions.length,
      });
    }
    return positionedRows(indexes, render);
  }
  function positionedRows(indexes: number[], render: (index: number) => ReactNode) {
    return (
      <div
        className="sidebar-virtual-session-list"
        style={{ height: sessions.length * step - rowGap }}
      >
        {indexes.map((index) => (
          <div
            key={getItemKey(index)}
            style={{ top: index * step }}
            className="sidebar-virtual-row"
          >
            {render(index)}
          </div>
        ))}
      </div>
    );
  }
  return { list, renderRows, onFocusCapture, onBlurCapture, onKeyDown, setMenuOpen };
}
