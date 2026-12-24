import { type Box, emu, type Shape, validBox } from './pptx-edit';

// Prefer the centre when free. A bounded grid keeps placement predictable on dense slides.
export function insertionBox(page: Box, w: number, h: number, items: Shape[]): Box {
  const boxes = items.filter((s) => s.box).map(rotatedBounds);
  let best = Infinity;
  let result = { x: 0, y: 0, w, h };
  const gap = Math.min(page.w, page.h) * 0.025;
  for (let row = 0; row <= 10; row++)
    for (let col = 0; col <= 10; col++) {
      const x = Math.round(gap + ((page.w - w - 2 * gap) * col) / 10);
      const y = Math.round(gap + ((page.h - h - 2 * gap) * row) / 10);
      let score = ((col - 5) ** 2 + (row - 5) ** 2) * w * h * 0.0001;
      for (const b of boxes) {
        const dx = Math.max(0, Math.min(b.x + b.w + gap, x + w) - Math.max(b.x - gap, x));
        const dy = Math.max(0, Math.min(b.y + b.h + gap, y + h) - Math.max(b.y - gap, y));
        score += dx * dy;
        if (score >= best) break;
      }
      if (score < best) {
        result = { x, y, w, h };
        best = score;
      }
    }
  return result;
}

export function bounds(items: Shape[]): Box {
  const boxes = items.map((s) => s.box!);
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

// Deltas are measured from the pointer-down snapshot, never the previous frame.
export function transform(items: Shape[], handle: string, dx: number, dy: number, lock = false) {
  const from = bounds(items);
  if (!handle) {
    const moved = items.map((s) => ({
      ...s,
      box: { ...s.box!, x: s.box!.x + Math.round(dx), y: s.box!.y + Math.round(dy) },
    }));
    return moved.every((s) => validBox(s.box)) ? moved : items;
  }
  const west = handle.includes('w'),
    north = handle.includes('n');
  let w = from.w + (west ? -dx : handle.includes('e') ? dx : 0);
  let h = from.h + (north ? -dy : handle.includes('s') ? dy : 0);
  if (lock && handle.length === 2) {
    const ratio = Math.abs(w / from.w - 1) > Math.abs(h / from.h - 1) ? w / from.w : h / from.h;
    w = ratio * from.w;
    h = ratio * from.h;
  }
  const minScale = Math.max(...items.map((s) => emu / Math.min(s.box!.w, s.box!.h)));
  w = Math.max(from.w * minScale, w);
  h = Math.max(from.h * minScale, h);
  const x = from.x + (west ? from.w - w : 0),
    y = from.y + (north ? from.h - h : 0);
  const resized = items.map((s) => {
    const b = s.box!;
    return {
      ...s,
      box: {
        x: Math.round(x + ((b.x - from.x) * w) / from.w),
        y: Math.round(y + ((b.y - from.y) * h) / from.h),
        w: Math.round((b.w * w) / from.w),
        h: Math.round((b.h * h) / from.h),
      },
    };
  });
  return resized.every((s) => validBox(s.box)) ? resized : items;
}

export function rotatedBounds(s: Shape) {
  const b = s.box!;
  const angle = ((s.angle ?? 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle)),
    sin = Math.abs(Math.sin(angle));
  const w = b.w * cos + b.h * sin,
    h = b.h * cos + b.w * sin;
  return { x: b.x + (b.w - w) / 2, y: b.y + (b.h - h) / 2, w, h };
}
export function intersectingShapes(items: Shape[], rect: Box, tolerance = 0) {
  // Test the two axes of each rectangle. A rotated box's outer corners are empty.
  const w = rect.w / 2 + tolerance,
    h = rect.h / 2 + tolerance;
  return items.filter((item) => {
    const b = item.box;
    if (!b) return false;
    const dx = rect.x + rect.w / 2 - b.x - b.w / 2,
      dy = rect.y + rect.h / 2 - b.y - b.h / 2;
    const angle = ((item.angle ?? 0) * Math.PI) / 180;
    const x = Math.cos(angle),
      y = Math.sin(angle),
      c = Math.abs(x),
      s = Math.abs(y);
    return (
      Math.abs(dx) <= w + (b.w * c + b.h * s) / 2 &&
      Math.abs(dy) <= h + (b.w * s + b.h * c) / 2 &&
      Math.abs(dx * x + dy * y) <= b.w / 2 + w * c + h * s &&
      Math.abs(dy * x - dx * y) <= b.h / 2 + w * s + h * c
    );
  });
}
export function pasteShapes(
  source: readonly Shape[],
  page: Box,
  ids: string[],
  layer: number,
  offset: number,
) {
  const rects = source.filter((s) => s.box).map(rotatedBounds);
  const delta = (min: number, max: number, limit: number) => {
    if (!offset) return 0;
    if (max + offset <= limit) return offset;
    return min >= offset ? -offset : Math.max(0, Math.round(limit - max));
  };
  const dx = delta(
    Math.min(...rects.map((b) => b.x)),
    Math.max(...rects.map((b) => b.x + b.w)),
    page.w,
  );
  const dy = delta(
    Math.min(...rects.map((b) => b.y)),
    Math.max(...rects.map((b) => b.y + b.h)),
    page.h,
  );
  return source.map((item, i) => {
    const b = item.box;
    return {
      ...item,
      id: ids[i]!,
      layer: layer + i,
      box: b ? { ...b, x: b.x + dx, y: b.y + dy } : undefined,
    };
  });
}
export function snap(items: Shape[], others: Box[], threshold: number) {
  const group = bounds(items.map((s) => ({ ...s, box: rotatedBounds(s) })));
  const guides: { x?: number; y?: number } = {};
  function nearest(axis: 'x' | 'y', size: 'w' | 'h') {
    let delta = threshold;
    for (const target of others)
      for (const a of [0, 0.5, 1])
        for (const b of [0, 0.5, 1]) {
          const value = target[axis] + a * target[size];
          const diff = value - (group[axis] + b * group[size]);
          if (Math.abs(diff) < Math.abs(delta)) {
            delta = diff;
            guides[axis] = value;
          }
        }
    return guides[axis] === undefined ? 0 : delta;
  }
  const result = transform(items, '', nearest('x', 'w'), nearest('y', 'h'));
  return { items: result, guides };
}
export function rotateAt(
  item: Shape,
  start: { x: number; y: number },
  point: { x: number; y: number },
  lock: boolean,
  previous?: number,
  free = false,
) {
  const b = item.box!,
    arg = (pos: typeof point) => Math.atan2(pos.y - b.y - b.h / 2, pos.x - b.x - b.w / 2);
  const degrees = (item.angle ?? 0) + ((arg(point) - arg(start)) * 180) / Math.PI;
  const step = Math.round(degrees / 15) * 15;
  // A wider release zone keeps the handle steady at a detent, including 0/360.
  const held = previous !== undefined && (previous - step) % 360 === 0;
  const snap = lock || (!free && Math.abs(degrees - step) <= (held ? 5 : 2.5));
  const tenths = Math.round((snap ? step : degrees) * 10);
  return { ...item, angle: (((tenths % 3600) + 3600) % 3600) / 10 };
}
export function resizeRotated(item: Shape, side: string, dx: number, dy: number, lock: boolean) {
  const radians = ((item.angle ?? 0) * Math.PI) / 180,
    c = Math.cos(radians),
    s = Math.sin(radians);
  const next = transform([item], side, c * dx + s * dy, -s * dx + c * dy, lock)[0]!;
  const a = item.box!,
    b = next.box!;
  const x = b.x - a.x + (b.w - a.w) / 2,
    y = b.y - a.y + (b.h - a.h) / 2;
  return {
    ...next,
    box: { ...b, x: Math.round(b.x + c * x - s * y - x), y: Math.round(b.y + s * x + c * y - y) },
  };
}
