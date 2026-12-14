import type { IconSvgElement } from '@hugeicons/react';

/** One window-and-pointer glyph for the task row and its live tab. */
export const browserControlIcon: IconSvgElement = [
  [
    'path',
    {
      key: 'window',
      d: 'M9 19H7a4.5 4.5 0 0 1-4.5-4.5v-7A4.5 4.5 0 0 1 7 3h10a4.5 4.5 0 0 1 4.5 4.5V10M11.5 7.4h5',
      stroke: 'currentColor',
      strokeWidth: 1.65,
      strokeLinecap: 'round',
    },
  ],
  ['circle', { key: 'dot', cx: 7, cy: 7.4, r: 1, fill: 'currentColor' }],
  [
    'path',
    {
      key: 'pointer',
      d: 'M11.8 12.5a1 1 0 0 1 1.3-1.3l8.3 3.1a1 1 0 0 1 0 1.88l-3.4 1.27a1 1 0 0 0-.59.59l-1.27 3.4a1 1 0 0 1-1.88 0Z',
      stroke: 'currentColor',
      strokeWidth: 1.65,
      strokeLinejoin: 'round',
    },
  ],
];
