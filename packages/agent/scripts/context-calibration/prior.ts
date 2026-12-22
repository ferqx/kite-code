// Calibration prior fitted on disjoint historical roots. No model-name branches.

import { features, scales } from '../../src/context-calibration/prior';
import type { Measurement } from './measure';

type Sample = Pick<Measurement, 'raw' | 'f' | 'cipher'>;
export function fit(data: readonly (Sample & { root: number; actual: number })[], reg = 0.001) {
  if (!data.length || !(reg > 0)) throw Error('empty or invalid prior');
  const n = scales.length + 4;
  const matrix = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === j ? reg : 0)),
  );
  const freq = new Map<number, number>();
  for (const r of data) freq.set(r.root, (freq.get(r.root) ?? 0) + 1);
  for (const r of data) {
    const { plain, x } = features(r);
    const scale = Math.max(plain, 8000) * Math.sqrt(freq.get(r.root)! / 30);
    const y = r.actual - plain;
    for (let i = 0; i < n; i++)
      for (let j = 0; j <= n; j++)
        matrix[i]![j]! += (x[i]! * (j === n ? y : x[j]!)) / (scale * scale);
  }
  for (let i = 0; i < n; i++) {
    const d = matrix[i]![i]!;
    for (let j = i; j <= n; j++) matrix[i]![j]! /= d;
    for (let k = 0; k < n; k++)
      if (k !== i) {
        const factor = matrix[k]![i]!;
        for (let j = i; j <= n; j++) matrix[k]![j]! -= matrix[i]![j]! * factor;
      }
  }
  return matrix.map((row) => row[n]!);
}
