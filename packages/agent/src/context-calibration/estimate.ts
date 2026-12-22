import type { Measurement } from './measure';
import { cold, dot, initialPrior, scales } from './prior';

export type CalibrationState = { usageMissing?: true; count: number; w: number[]; P: number[][] };
export type Calibration = { key?: string; state?: CalibrationState };
export type CalibrationSample = { key: string; measurement: Measurement };
const vector = (a: unknown) =>
  Array.isArray(a) && a.length === 27 && a.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7);
export function validState(s: CalibrationState) {
  return (
    !!s &&
    (s.usageMissing === undefined || s.usageMissing === true) &&
    Number.isSafeInteger(s.count) &&
    s.count >= 0 &&
    vector(s.w) &&
    Array.isArray(s.P) &&
    s.P.length === 27 &&
    s.P.every((r, i) => vector(r) && r[i]! > 0)
  );
}
export const emptyState = (): CalibrationState => ({
  count: 0,
  w: Array<number>(27).fill(0),
  P: Array.from({ length: 27 }, (_, i) =>
    Array.from({ length: 27 }, (_, j) => (i === j ? 5000 : 0)),
  ),
});
const clip = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
function design(r: Measurement) {
  const span = r.raw - r.measured;
  const scale = 3500 * Math.max(1, span / 3500) ** 0.75;
  const x = r.f.map((n, i) => (n * scales[i]!) / scale);
  x.push(
    r.base ? 0 : (0.15 * span) / scale,
    (0.15 * span) / scale,
    r.base ? 0 : (0.35 * Math.min(span, 15000)) / scale,
  );
  return { x, scale, span };
}
export function forecast(
  r: Measurement,
  state?: CalibrationState,
  prior: readonly number[] = initialPrior,
) {
  if (!r.base && (!state?.count || state.usageMissing || r.unreliable)) {
    const value = cold(r, prior);
    // For uncalibrated routes, compare with an independent character estimate.
    // Opaque continuations carry an allowance already. Never inflate their transport bytes.
    const reference = (r.raw - r.cipher / 4) * (r.cipher ? 1 : 1.08);
    const buffer = Math.ceil(
      Math.max(Math.min(value * 0.02, 5000), Math.min(value * 0.12, reference - value)),
    );
    return { value, buffer };
  }
  const { x, scale, span } = design(r);
  const v = state
    ? Math.max(
        0,
        dot(
          x,
          state.P.map((t) => dot(t, x)),
        ),
      )
    : 0;
  const risk = Math.sqrt(v / (1 + v));
  const correction = state
    ? clip(dot(state.w, x) * scale, -span * 0.23, span * 0.38) * (1 - 0.25 * risk ** 4)
    : 0;
  return {
    value: r.raw + Math.round(correction),
    buffer: Math.ceil(
      span * Math.max(0.04 * risk, 0.08 * Math.max(0, 1 - (state?.count ?? 0) / 4)),
    ),
  };
}
// A gap changes which estimate is safe, not the parameters learned before the gap.
// The first reliable receipt reenables the state without training on a blind estimate.
export function recordReceipt(state: CalibrationState, r: Measurement, actual: unknown) {
  if (typeof actual !== 'number' || !Number.isSafeInteger(actual) || actual < 0) {
    if (state.usageMissing) return false;
    state.usageMissing = true;
    return true;
  }
  const resume = state.usageMissing === true;
  delete state.usageMissing;
  return learn(state, r, actual) || resume;
}
// Call only at the original successful Model settlement. Never learn from an estimate.
export function learn(state: CalibrationState, r: Measurement, actual: number) {
  if (
    r.unreliable ||
    r.newImage ||
    !Number.isSafeInteger(actual) ||
    actual < 0 ||
    r.f.length !== 24 ||
    !r.f.every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    return false;
  const { span, x, scale } = design(r);
  if (span < 512 || actual - r.measured < span * 0.45 || actual - r.measured > span * 1.9)
    return false;
  const { w, P } = state,
    h = P.map((t) => dot(t, x)),
    den = 1 + dot(x, h);
  const bound = (0.24 * span) / scale;
  const residual = clip((actual - r.raw) / scale - dot(w, x), -bound, bound);
  for (let i = 0; i < x.length; i++) {
    w[i]! += (h[i]! * residual) / den;
    for (let j = 0; j < x.length; j++) P[i]![j]! -= (h[i]! * h[j]!) / den;
  }
  state.count++;
  return validState(state);
}
