const stroke = { stroke: 'currentColor', strokeWidth: 1.75 };

export const trajectoryIcon = [
  ['circle', { key: 'start', cx: 5, cy: 5, r: 3, ...stroke }],
  ['path', { key: 'trace', d: 'M8 5H17.5a3.5 3.5 0 0 1 0 7H6.5a3.5 3.5 0 0 0 0 7H16', ...stroke }],
  [
    'path',
    {
      key: 'arrow',
      d: 'M16 16L21.5 19L16 22Z',
      fill: 'currentColor',
      strokeLinejoin: 'round',
      ...stroke,
    },
  ],
] as const;
