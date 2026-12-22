// Calibration prior fitted on disjoint historical roots. No model-name branches.
import type { Measurement } from './measure';

type Sample = Pick<Measurement, 'raw' | 'f' | 'cipher'>;
export const dot = (a: number[], b: readonly number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
export const scales = [
  0.045, 0.3, 0.35, 0.16, 0.24, 0.12, 0.4, 0.25, 0.35, 0.35, 0.4, 0.6, 0.2, 0.12, 0.45, 0.6, 0.3,
  0.4, 0.35, 0.35, 0.25, 0.15, 0.4, 0.5,
];
export function features({ raw, f, cipher }: Sample) {
  const plain = Math.max(1, raw - cipher / 4);
  const x = f.map((n, i) => n * scales[i]!);
  return {
    plain,
    x: [
      ...x,
      Math.min(plain, 10000) * 0.3,
      cipher * 0.05,
      cipher ? Math.min(plain, 10000) * 0.2 : 0,
      plain * 0.15,
    ],
  };
}
export function cold(r: Sample, w: readonly number[]) {
  if (r.raw === 0) return 0;
  const { plain, x } = features(r);
  const delta = dot(x, w);
  return Math.round(plain + Math.max(-plain * 0.25, Math.min(plain * 0.4 + r.cipher * 0.2, delta)));
}

// Frozen aggregate coefficients fitted offline on 37 roots, no route names or request text.
export const initialPrior = [
  -3.4336772927848713, 4.1650863870637975, 4.441927020160745, -1.35339927148188, 1.7230250824532738,
  2.8409337788292643, -3.169832803721924, -1.1462665112607706, 3.344904798992854,
  -2.0712336387726085, 2.362486683947175, 0.3649056628154234, 2.383536083525617,
  -1.5168599443908528, 0.11022651090874228, 3.8644261921185548, -3.181576080243504,
  0.5177864812756552, 0.13372671879032416, 2.996226588887027, -0.021278339074727842,
  -0.14832303525922882, 7.616213014915725, 0.15916431361006914, 0.3518614987656424,
  -0.07519022632669402, -0.4844172027444923, -2.545167066039597,
] as const;
