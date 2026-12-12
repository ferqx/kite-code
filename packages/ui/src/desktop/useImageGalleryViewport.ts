import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';

type Size = { width: number; height: number };
type ZoomFrame = { scale: number; left: number; top: number };
type Zoom = 'in' | 'out' | 'fit' | 'original' | number;
const maximum = 8;

// The stage uses auto margins until it fills each axis, then scrolls natively.
// Include that margin in both coordinate systems when crossing the fit point.
function anchoredScroll(
  view: number,
  source: number,
  from: number,
  to: number,
  scroll: number,
  point: number,
) {
  const offset = Math.max(0, (view - source * from) / 2);
  const pixel = (scroll + point - offset) / from;
  return Math.max(0, Math.min(source * to - view, pixel * to - point));
}

export function useImageGalleryViewport(width: number, height: number, enabled: boolean) {
  const [viewport, attach] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [frame, setFrame] = useState<ZoomFrame>();
  const pending = useRef<ZoomFrame | undefined>(undefined);
  const fit =
    width && height && size.width && size.height
      ? Math.min(size.width / width, size.height / height, 1)
      : 1;
  const minimum = fit / 4;
  const scale = frame ? Math.max(minimum, frame.scale) : fit;
  const pannable =
    enabled && (Math.round(width * scale) > size.width || Math.round(height * scale) > size.height);
  useLayoutEffect(() => {
    const element = viewport;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth,
        height = element.clientHeight;
      setSize((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    const owner = element.ownerDocument.defaultView;
    owner?.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      owner?.removeEventListener('resize', measure);
    };
  }, [viewport]);

  const update = (next?: ZoomFrame) => {
    pending.current = next;
    setFrame(next);
  };
  const reset = () => update();
  const zoomTo = (action: Zoom, point?: { x: number; y: number }) => {
    const node = viewport;
    if (!enabled || !node) return;
    if (action === 'fit') return reset();
    // Opening a long original starts at its first line. Wheel and step zoom
    // instead preserve the pixel under the pointer or the viewport center.
    if (action === 'original') {
      update({ scale: 1, left: 0, top: 0 });
      return;
    }
    const previous = pending.current;
    const from = previous?.scale ?? scale;
    const value = action === 'in' ? from * 1.25 : action === 'out' ? from / 1.25 : action;
    const to = Math.max(minimum, Math.min(maximum, value));
    if (from === to || !Number.isFinite(to)) return;
    update({
      scale: to,
      left: anchoredScroll(
        size.width,
        width,
        from,
        to,
        previous?.left ?? node.scrollLeft,
        point?.x ?? size.width / 2,
      ),
      top: anchoredScroll(
        size.height,
        height,
        from,
        to,
        previous?.top ?? node.scrollTop,
        point?.y ?? size.height / 2,
      ),
    });
  };
  // Never reset a retained image's scroll position during a pending decode.
  // Apply the new geometry and its offset together, before paint.
  useLayoutEffect(() => {
    if (!viewport) return;
    pending.current = undefined;
    viewport.scrollLeft = frame?.left ?? 0;
    viewport.scrollTop = frame?.top ?? 0;
  }, [frame, viewport]);

  const onWheel = useEffectEvent((event: WheelEvent) => {
    const node = viewport;
    if (!node) return;
    const zoom = event.ctrlKey || event.metaKey;
    const across =
      !event.deltaX &&
      !event.shiftKey &&
      node.scrollWidth > node.clientWidth &&
      node.scrollHeight <= node.clientHeight;
    if (enabled && !zoom && !across) return;
    event.preventDefault();
    event.stopPropagation();
    if (!enabled) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1;
    const delta = event.deltaY * unit;
    if (!zoom) {
      node.scrollLeft += delta;
      return;
    }
    const rect = node.getBoundingClientRect();
    zoomTo(
      (pending.current?.scale ?? scale) * 1.25 ** (-Math.max(-300, Math.min(300, delta)) / 100),
      {
        x: event.clientX - rect.left - node.clientLeft,
        y: event.clientY - rect.top - node.clientTop,
      },
    );
  });
  useLayoutEffect(() => {
    const node = viewport;
    if (!node) return;
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [viewport]);
  useLayoutEffect(() => {
    const node = viewport;
    if (!pannable || !node) return;
    let start: { id: number; x: number; y: number } | undefined;
    const end = (event?: PointerEvent) => {
      if (!start || (event && event.pointerId !== start.id)) return;
      const { id } = start;
      start = undefined;
      delete node.dataset.dragging;
      if (node.hasPointerCapture(id)) node.releasePointerCapture(id);
    };
    const begin = (event: PointerEvent) => {
      if (start || !event.isPrimary || event.pointerType === 'touch' || event.button !== 0) return;
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
      start = { id: event.pointerId, x: event.clientX, y: event.clientY };
      node.dataset.dragging = 'true';
    };
    const move = (event: PointerEvent) => {
      if (!start || start.id !== event.pointerId) return;
      if (!(event.buttons & 1)) return end(event);
      // Use the live offsets so zooming or scrolling mid-drag doesn't jump back.
      // Carry only the rounding remainder across pointer events, never overscroll.
      const left = Math.max(
        0,
        Math.min(node.scrollWidth - node.clientWidth, node.scrollLeft + start.x - event.clientX),
      );
      const top = Math.max(
        0,
        Math.min(node.scrollHeight - node.clientHeight, node.scrollTop + start.y - event.clientY),
      );
      node.scrollLeft = left;
      node.scrollTop = top;
      start.x = event.clientX + (left - node.scrollLeft);
      start.y = event.clientY + (top - node.scrollTop);
    };
    const owner = node.ownerDocument.defaultView;
    const cancel = () => end();
    node.addEventListener('pointerdown', begin);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
    node.addEventListener('lostpointercapture', end);
    owner?.addEventListener('blur', cancel);
    return () => {
      end();
      node.removeEventListener('pointerdown', begin);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', end);
      node.removeEventListener('pointercancel', end);
      node.removeEventListener('lostpointercapture', end);
      owner?.removeEventListener('blur', cancel);
    };
  }, [pannable, viewport]);

  return {
    viewport,
    attach,
    size,
    fit,
    scale,
    fitting: !frame,
    pannable,
    zoomTo,
    reset,
    canZoomIn: enabled && scale < maximum,
    canZoomOut: enabled && scale > minimum,
  };
}
