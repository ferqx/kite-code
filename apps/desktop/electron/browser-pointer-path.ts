import { setTimeout as delay } from 'node:timers/promises';

type Point = { x: number; y: number };
export function parsePointerPath(input: Record<string, unknown>, invalid: () => never) {
  const point = (value: unknown): Point => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
    const record = value as Record<string, unknown>;
    if (
      Object.keys(record).length !== 2 ||
      !['x', 'y'].every(
        (key) =>
          typeof record[key] === 'number' &&
          Number.isFinite(record[key]) &&
          Number(record[key]) >= 0,
      )
    )
      return invalid();
    return { x: Number(record.x), y: Number(record.y) };
  };
  const scheduled = input.steps !== undefined || input.durationMs !== undefined;
  const path =
    input.kind === 'drag' || input.kind === 'swipe' || (input.kind === 'move' && scheduled);
  if (
    typeof input.kind !== 'string' ||
    !['move', 'tap', 'drag', 'swipe', 'click'].includes(input.kind) ||
    path !== Object.hasOwn(input, 'to') ||
    (scheduled && !path)
  )
    return invalid();
  const from = point(input.from),
    to = path ? point(input.to) : from;
  const steps = input.steps === undefined ? 8 : input.steps;
  const durationMs = input.durationMs === undefined ? 0 : input.durationMs;
  if (
    typeof steps !== 'number' ||
    !Number.isInteger(steps) ||
    steps < 1 ||
    steps > 24 ||
    typeof durationMs !== 'number' ||
    !Number.isInteger(durationMs) ||
    durationMs < 0 ||
    durationMs > 2000 ||
    ((input.kind === 'swipe' || scheduled) && from.x === to.x && from.y === to.y)
  )
    return invalid();
  return { from, to, path, steps, durationMs };
}

// Do not interpolate raw input pixels across documents. Both CSS points
// belong to one verified viewport. send revalidates it after every delay.
export async function movePointerPath(
  start: Point,
  end: Point,
  steps: number,
  durationMs: number,
  signal: AbortSignal | undefined,
  send: (point: Point) => Promise<void>,
) {
  const started = performance.now();
  for (let i = 1; i <= steps; i++) {
    const wait = started + (durationMs * i) / steps - performance.now();
    if (wait > 0) await delay(Math.ceil(wait), undefined, { signal });
    signal?.throwIfAborted();
    await send({
      x: start.x + ((end.x - start.x) * i) / steps,
      y: start.y + ((end.y - start.y) * i) / steps,
    });
  }
}
