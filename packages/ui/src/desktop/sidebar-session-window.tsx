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
import { flushSync } from 'react-dom';

const rowHeight = 32;
const rowGap = 2;
const step = rowHeight + rowGap;
const overscan = 5;
const initialRows = 24;
const viewportSelector = '[data-slot="scroll-area-viewport"]';
type RowWindow = { start: number; end: number };
type Measure = () => (() => void) | undefined;

function createDirectoryObserver(viewport: HTMLElement) {
  const subscribers = new Set<Measure>();
  const targets = new Map<Element, number>();
  const update = () => {
    const changes = [...subscribers].map((measure) => measure()).filter(Boolean);
    if (!changes.length) return;
    // Commit the new rows before the browser paints the changed fold height.
    flushSync(() => {
      for (const apply of changes) apply?.();
    });
  };
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
  viewport.addEventListener('scroll', update, { passive: true });
  return {
    subscribers,
    observe(element: Element) {
      const count = targets.get(element) ?? 0;
      if (!count) observer?.observe(element);
      targets.set(element, count + 1);
      return () => {
        const remaining = (targets.get(element) ?? 1) - 1;
        if (remaining) targets.set(element, remaining);
        else {
          targets.delete(element);
          observer?.unobserve(element);
        }
      };
    },
    disconnect() {
      observer?.disconnect();
      viewport.removeEventListener('scroll', update);
    },
  };
}

const directoryObservers = new WeakMap<HTMLElement, ReturnType<typeof createDirectoryObserver>>();

function observeDirectoryList(element: HTMLElement, measure: Measure) {
  const viewport = element.closest<HTMLElement>(viewportSelector);
  if (!viewport) return;
  let entry = directoryObservers.get(viewport);
  if (!entry) {
    entry = createDirectoryObserver(viewport);
    directoryObservers.set(viewport, entry);
  }
  const observer = entry;
  observer.subscribers.add(measure);
  const targets = [viewport, element];
  for (
    let ancestor = element.parentElement;
    ancestor && ancestor !== viewport;
    ancestor = ancestor.parentElement
  ) {
    if (ancestor.matches('.sidebar-fold, .workspace-directory-content')) targets.push(ancestor);
  }
  const cleanups = targets.map((target) => observer.observe(target));
  return () => {
    observer.subscribers.delete(measure);
    for (const cleanup of cleanups) cleanup();
    if (!observer.subscribers.size) {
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
  const [windowedRows, setWindowedRows] = useState<RowWindow>();
  const measured = useRef<RowWindow>(undefined);
  const [intent, setIntent] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [menu, setMenu] = useState<string>();
  const indexesById = useMemo(
    () => new Map(sessions.map((session, index) => [session.sessionId, index])),
    [sessions],
  );
  const windowed = enabled || deferDistantGroups;
  const count = sessions.length;
  useLayoutEffect(() => {
    const element = list.current;
    const viewport = element?.closest<HTMLElement>(viewportSelector);
    if (!windowed || !count || !element || !viewport) return;
    // Measure the full row track. A clipped list can become visible on the next
    // frame, so intersection with a moving fold is not a mounting condition.
    const measure = () => {
      if (!viewport.clientHeight) return;
      const top =
        viewport.getBoundingClientRect().top +
        viewport.clientTop -
        element.getBoundingClientRect().top;
      const first = Math.min(count, Math.max(0, Math.floor(top / step) - overscan));
      const last = Math.min(
        count,
        Math.max(0, Math.ceil((top + viewport.clientHeight) / step) + overscan),
      );
      const start = enabled ? first : 0;
      const end = enabled ? last : first < last ? count : 0;
      if (measured.current?.start === start && measured.current.end === end) return;
      const next = { start, end };
      return () => {
        measured.current = next;
        setWindowedRows(next);
      };
    };
    measure()?.();
    return observeDirectoryList(element, measure);
  }, [windowed, enabled, count]);
  useLayoutEffect(() => {
    if (!intent) return;
    const target = [...(list.current?.querySelectorAll<HTMLElement>('.session-heading') ?? [])]
      .find((row) => row.dataset.sessionId === intent)
      ?.querySelector<HTMLButtonElement>('.session-row:not(:disabled)');
    if (target) {
      target.scrollIntoView?.({ block: 'nearest' });
      target.focus({ preventScroll: true });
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
      if (button) {
        button.scrollIntoView?.({ block: 'nearest' });
        button.focus({ preventScroll: true });
      } else setIntent(id);
    }
    return true;
  }
  function renderRows(render: (index: number) => ReactNode) {
    if (!windowed || !sessions.length) return sessions.map((_, index) => render(index));
    const start = windowedRows?.start ?? 0;
    const end = Math.min(windowedRows?.end ?? initialRows, sessions.length);
    const indexes = new Set<number>();
    if (enabled) {
      for (let index = start; index < end; index++) indexes.add(index);
    } else if (
      start < end ||
      [selected, intent, focused, menu, moving].some((id) => id && indexesById.has(id))
    ) {
      return sessions.map((_, index) => render(index));
    } else {
      return <div aria-hidden="true" style={{ height: sessions.length * step - rowGap }} />;
    }
    for (const key of [selected, intent, focused, menu, moving]) {
      const index = key === undefined ? undefined : indexesById.get(key);
      if (index === undefined) continue;
      indexes.add(index);
      if (key === focused) {
        // Keep the next tab stops available when focus walks out of the visible window.
        if (index > 0) indexes.add(index - 1);
        if (index + 1 < sessions.length) indexes.add(index + 1);
      }
    }
    return positionedRows(
      [...indexes].sort((left, right) => left - right),
      render,
    );
  }
  function positionedRows(indexes: number[], render: (index: number) => ReactNode) {
    return (
      <div
        className="sidebar-virtual-session-list"
        style={{ height: sessions.length * step - rowGap }}
      >
        {indexes.map((index) => (
          <div
            key={sessions[index]!.sessionId}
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
