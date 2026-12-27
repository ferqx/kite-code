const topLayer =
  'm2.43 5.86 9.69-3.97a2.1 2.1 0 0 1 1.74.05l7.71 3.54q1.31.6-.02 1.16l-9.68 3.97q-.92.39-1.78 0L2.43 7.04q-1.32-.62 0-1.18Z';

const lowerLayers = [
  'M2 10.12q0-.78.71-.44l7.32 3.34q.91.43 1.84.01l9.4-3.9q.73-.31.73.49v2.02q0 .65-.59.9l-9.54 4.02q-.97.41-1.91-.02l-7.3-3.35Q2 12.9 2 12.17Z',
  'M2 16q0-.79.71-.45l7.32 3.35q.91.42 1.84.01l9.4-3.91q.73-.3.73.5v2.01q0 .66-.59.91l-9.54 4.01q-.97.41-1.91-.01l-7.3-3.36Q2 18.77 2 18.04Z',
].join('');

export const skillIcon = [
  ['path', { key: 'top', d: topLayer, fill: 'currentColor', stroke: 'none' }],
  ['path', { key: 'base', d: lowerLayers, fill: 'currentColor', stroke: 'none' }],
] as const;
