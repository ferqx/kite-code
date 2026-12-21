import { type PointerEvent, type ReactNode, useCallback, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

type Axis = number | 'start' | 'end';
type Position = { x: Axis; y: Axis };
type Point = { x: number; y: number };

// Gradually reduce travel near an edge. At the outer limit of the magnetic
// zone the panel follows the pointer one-to-one, with no catch or release jump.
function follow(value: number, limit: number) {
  const distance = Math.max(0, Math.min(value, limit - value));
  const range = Math.min(36, limit / 2);
  if (range <= 0) return 0;
  const t = Math.min(1, distance / range);
  const eased = distance * t * (2 - t);
  return value < limit / 2 ? eased : limit - eased;
}

function settle(value: number, limit: number): Axis {
  if (Math.min(value, limit - value) > 14) return value;
  return value <= limit / 2 ? 'start' : 'end';
}

function offset(value: Axis, limit: number) {
  if (value === 'start') return 0;
  if (value === 'end') return limit;
  return Math.max(0, Math.min(value, limit));
}

// Each conversation owns at most one inspector, even with several design turns.
const activeInspectors = new WeakMap<HTMLElement, () => void>();

export function InspectorPopup({
  title,
  anchor,
  expanded,
  children,
  close,
}: {
  title: string;
  anchor: HTMLButtonElement;
  expanded: boolean;
  children: ReactNode;
  close: () => void;
}) {
  const conversation = anchor.closest<HTMLElement>('.conversation-container');
  const host = expanded ? anchor.closest<HTMLElement>('.kv-canvas') : conversation;
  const ref = useRef<HTMLDivElement>(null);
  const position = useRef<Position | undefined>(undefined);
  const drag = useRef<(Point & { id: number; moved: boolean }) | undefined>(undefined);
  const motion = useRef<Animation | undefined>(undefined);
  const dismiss = useRef(close);
  dismiss.current = close;

  const place = useCallback(
    (point?: Point, release = false) => {
      const panel = ref.current;
      const area = panel?.parentElement;
      if (!panel || !area) return;
      const bounds = area.getBoundingClientRect();
      const rect = panel.getBoundingClientRect();
      const maxX = Math.max(0, bounds.width - rect.width);
      const maxY = Math.max(0, bounds.height - rect.height);
      if (point) {
        const x = follow(point.x - bounds.left, maxX);
        const y = follow(point.y - bounds.top, maxY);
        position.current = release ? { x: settle(x, maxX), y: settle(y, maxY) } : { x, y };
      }
      const button = anchor.getBoundingClientRect();
      const above =
        bounds.bottom - button.bottom < rect.height + 6 &&
        button.top - bounds.top > bounds.bottom - button.bottom;
      const x = offset(position.current?.x ?? button.right - bounds.left - rect.width, maxX);
      const y = offset(
        position.current?.y ??
          (above ? button.top - rect.height - 6 : button.bottom + 6) - bounds.top,
        maxY,
      );
      // The dialog can enter the top layer after this layout effect. Keep snapped
      // edges relative to the host even before ResizeObserver sees its new size.
      const right = position.current?.x === 'end';
      const bottom = position.current?.y === 'end';
      panel.style.left = right ? 'auto' : `${x}px`;
      panel.style.right = right ? '0' : 'auto';
      panel.style.top = bottom ? 'auto' : `${y}px`;
      panel.style.bottom = bottom ? '0' : 'auto';
      if (!release || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const dx = rect.left - bounds.left - x;
      const dy = rect.top - bounds.top - y;
      if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
      motion.current = panel.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: 160, easing: 'cubic-bezier(.22, 1, .36, 1)' },
      );
    },
    [anchor],
  );

  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel || !host || !conversation) return;
    activeInspectors.get(conversation)?.();
    const hide = () => dismiss.current();
    activeInspectors.set(conversation, hide);
    const resize = () => {
      motion.current?.cancel();
      place();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(panel);
    observer.observe(panel.parentElement!);
    observer.observe(anchor);
    place();
    const onScroll = () => {
      if (!position.current && !drag.current) place();
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (event.target !== document.body && !host.contains(event.target as Node)) return;
      event.preventDefault();
      dismiss.current();
      anchor.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', onEscape);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('keydown', onEscape);
      if (activeInspectors.get(conversation) === hide) activeInspectors.delete(conversation);
      motion.current?.cancel();
      drag.current = undefined;
    };
  }, [anchor, conversation, host, place]);

  function start(e: PointerEvent<HTMLDivElement>) {
    const target = e.target as Element;
    if (
      e.button !== 0 ||
      !e.isPrimary ||
      !target.closest('.kv-handle') ||
      target.closest('button,input')
    )
      return;
    const rect = e.currentTarget.getBoundingClientRect();
    drag.current = {
      id: e.pointerId,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function move(e: PointerEvent<HTMLDivElement>, release: boolean) {
    const held = drag.current;
    if (!held || held.id !== e.pointerId) return;
    if (release && !held.moved) return;
    if (!held.moved) motion.current?.cancel();
    held.moved = true;
    place({ x: e.clientX - held.x, y: e.clientY - held.y }, release);
  }

  if (!host) return null;
  return createPortal(
    <div className="kv-inspector-area">
      <div
        ref={ref}
        role="dialog"
        aria-label={title}
        className="kv-pop kv-adjust"
        onPointerDown={start}
        onPointerMove={(event) => move(event, false)}
        onPointerUp={(event) => move(event, true)}
        onLostPointerCapture={() => {
          drag.current = undefined;
        }}
      >
        {children}
      </div>
    </div>,
    host,
  );
}
