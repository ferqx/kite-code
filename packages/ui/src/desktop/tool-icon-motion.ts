import {
  type IconPose,
  iconMotion,
  move,
  path,
  pose,
  pulse,
  radius,
  ramp,
  tau,
} from './icon-motion';
import type { ToolGlyph } from './tool-glyphs';

const line = (x: number, y: number, length: number) => path(`M${x} ${y}h${length}`);
const motion: Record<ToolGlyph, [number, IconPose]> = {
  read: [
    2650,
    (t) => {
      const turn = Math.PI * ramp(t, 0.015, 0.92);
      const rise = Math.sin(turn);
      const width = 9.5 * Math.cos(turn);
      const top = 4.8 - 2.94 * rise;
      const curl = 4.1 - 1.54 * rise;
      const mid = 12 + width * 0.38;
      return [
        {
          ...path(`M12 6.7Q${mid} ${curl} ${12 + width} ${top}v14.28Q${mid} ${curl + 14.3} 12 21Z`),
          opacity: ramp(t, 0.13, 0.29) - ramp(t, 0.645, 0.805),
        },
      ];
    },
  ],
  write: [
    2520,
    (t) => {
      const draw = ramp(t, 0.04, 0.59);
      const lift = pulse(t, 0.595, 0.77, 1);
      const tilt = 2.9 * Math.sin(2 * tau * draw) - 5.5 * lift;
      return [
        { ...line(7.3, 16.7, 4.9 * draw), opacity: ramp(t, 0.11, 0.235) - ramp(t, 0.78, 0.975) },
        pose(11.85, 16.76, tilt, 1, 4.9 * (draw * (1 - ramp(t, 0.715, 0.995)) - 1), -1.9 * lift),
      ];
    },
  ],
  edit: [
    2950,
    (t, s) => {
      const draw = ramp(t, 0.04, 0.65);
      const x = 5.25 * (draw - ramp(t, 0.67, 0.996)) - 0.74;
      const y = 2.05 - 2.58 * pulse(t, 0.62, 0.78, 1) - 0.19 * Math.sin(tau * draw * 2);
      return [
        {
          ...path(`M${2.2 + 7 * ramp(t, 0.66, 0.985)} 20.8H${3.65 + 5.45 * draw}`),
          opacity: ramp(t, 0, 0.08) * (1 - ramp(t, 0.69, 0.974)),
        },
        pose(4.5, 17.6, -1.6 * x - 1.15 * s, 0.9, x, y),
      ];
    },
  ],
  view: [
    3000,
    (_t, s) => {
      const sun = move(0, -0.95 * s);
      return [
        { ...sun, opacity: 0.09 * (1 + s) },
        { ...sun, ...radius(1.85 + 0.22 * s), opacity: 0.84 + 0.16 * s },
      ];
    },
  ],
  shell: [
    2420,
    (t) => {
      const type =
        ramp(t, 0.04, 0.28) * 0.32 + ramp(t, 0.25, 0.49) * 0.28 + ramp(t, 0.46, 0.67) * 0.4;
      return [line(11.7, 16.2, 2 + 3.8 * type * (1 - ramp(t, 0.81, 0.996)))];
    },
  ],
  branch: [
    2800,
    (t) => {
      const f = ramp(t, 0.03, 0.68),
        u = 1 - f;
      const x = 6 + 12 * f * f * (3 - 2 * f);
      const y = 16.55 * u * u * u + 27.45 * f * u * u + 45 * f * f * u + 7.3 * f * f * f;
      return [
        { opacity: 1 - 0.6 * (1 - f + ramp(t, 0.78, 1)) },
        {
          ...radius(2.5 + 0.54 * pulse(t, 0.53, 0.725, 0.9)),
          fillOpacity: 0.12 + 0.6 * pulse(t, 0.55, 0.73, 1),
        },
        { ...move(x - 6, y - 7.35), ...radius(1.65 * pulse(t, 0.015, 0.37, 0.69)) },
      ];
    },
  ],
  webSearch: [
    3350,
    (t, s, c) => [move(-2.25 + 3.05 * s, -2.35 - 2.25 * c + 0.7 * Math.sin(2 * tau * t))],
  ],
  fetch: [
    2950,
    (t) =>
      [10.1, 11.7, 6.65].map((length, i) => {
        const u = (t + (i + 0.5) / 3) % 1;
        return {
          ...line(6.1, 19.55 - 10 * u, length),
          opacity: ramp(u, 0, 0.105) * (1 - ramp(u, 0.87, 1)),
        };
      }),
  ],
  browser: [3350, (t, s) => [pose(12, 12, 58 * s + 14 * Math.sin(2 * tau * t))]],
  computer: [
    3000,
    (t, s) => {
      const over = ramp(t, 0.01, 0.43) - ramp(t, 0.63, 0.995);
      return [
        pose(
          12.55,
          11.95,
          3.6 * s,
          1 - 0.115 * pulse(t, 0.4, 0.52, 0.66),
          -2.35 * over,
          -1.95 * over + 0.65 * s,
        ),
      ];
    },
  ],
  generate: [
    3100,
    (t, s) => {
      const draw = ramp(t, 0.095, 0.76) * (1 - ramp(t, 0.81, 0.995));
      return [
        {
          strokeDasharray: `${0.055 + 0.945 * draw} 1.1`,
          opacity: Math.min(1, (0.055 + 0.945 * draw) * 9),
        },
        pose(
          17.4,
          5.9,
          90 * t + 11 * s,
          0.87 + 0.12 * s,
          -0.6 * pulse(t, 0.05, 0.48, 0.79),
          0.3 * s,
        ),
      ];
    },
  ],
  visual: [
    4250,
    (t) => {
      const left = ramp(t, 0.012, 0.195) - ramp(t, 0.38, 0.6);
      const right = ramp(t, 0.38, 0.6) - ramp(t, 0.79, 0.965);
      const circle = ramp(t, 0.08, 0.26) - ramp(t, 0.33, 0.488);
      const square = ramp(t, 0.526, 0.705) - ramp(t, 0.745, 0.91);
      return [
        move(5.35 * (right - left), 0),
        pose(6.15, 17.55, 0, 1 + 0.105 * square, 0, -5.55 * square),
        pose(17.75, 17.55, 0, 1 + 0.105 * circle, 0, -5.55 * circle),
      ];
    },
  ],
  agent: [
    3650,
    (t, s, c) => {
      const glance = 1.45 * pulse(t, 0.04, 0.3, 0.62) - 1.35 * pulse(t, 0.62, 0.82, 1);
      const length = 3.55 - 2.92 * pulse(t, 0.675, 0.718, 0.768);
      return [
        path(`M12 5.65L${12 + 0.86 * s} ${2.55 + 0.25 * c}`),
        { ...move(0.86 * s, 0.15 + 0.25 * c), ...radius(1.42 + 0.25 * c) },
        path(`M${9.1 + glance} ${13 - length / 2 - 0.36 * c}v${length}m5.8 ${-length}v${length}`),
      ];
    },
  ],
  resume: [1850, (t) => [0, 1, 2].map((i) => move(0, 1.13 * Math.sin(t * tau - 1.24 * i)))],
  send: [
    3100,
    (t, s) => {
      const up = pulse(t, 0.18, 0.6, 0.995);
      return [pose(12, 11, -5 * up, 1, 0.24 * s, 3.3 - 6.1 * up)];
    },
  ],
  members: [3100, (_t, s, c) => [move(0.94 * s, 0.85 + 1.27 * c), move(0.92 * s, -0.39 * c)]],
  interrupt: [
    2380,
    (t) => {
      const close = pulse(t, 0.31, 0.55, 0.9);
      const y = 9.7 + 1.03 * close;
      return [
        path(`M8.1 ${y}v${2.5 - 2.03 * close}M12.45 ${y}v${2.5 - 2.03 * close}`),
        pose(17.78, 17.33, 0, 0.8 + 0.28 * close),
      ];
    },
  ],
  ask: [
    2800,
    (t, s, c) => [
      pose(12, 13.5, 9 * s, 1, 0.3 * s, -0.58 * pulse(t, 0.04, 0.47, 0.86)),
      radius(1.21 + 0.25 * c),
    ],
  ],
  plan: [
    2800,
    (t) => {
      const erase = ramp(t, 0.79, 1);
      const one = 1 - 0.84 * (1 - ramp(t, 0, 0.38) + erase);
      const two = 1 - 0.84 * (1 - ramp(t, 0.35, 0.73) + erase);
      return [path(`M8.5 11h${7.25 * one}M8.5 16h${5.9 * two}`)];
    },
  ],
  review: [2650, (_t, s, c) => [move(-1.67 + 2 * s, -1.23 - 1.7 * c)]],
  find: [
    4850,
    (t) => {
      const x = ramp(t, 0.028, 0.189) - ramp(t, 0.257, 0.421);
      const y = ramp(t, 0.515, 0.678) - ramp(t, 0.748, 0.912);
      const tile = (cx: number, cy: number, amount: number) => {
        const size = ramp(amount, 0.615, 1);
        return { ...pose(cx, cy, 0, 0.22 + 0.78 * size), opacity: size };
      };
      return [
        tile(16.35, 5.65, 1 - y),
        tile(5.65, 16.35, 1 - x),
        tile(16.35, 16.35, x + y),
        move(-10.7 * x, -10.7 * y),
      ];
    },
  ],
  findSkill: [3200, (t, s) => [pose(10.4, 10.4, 90 * t + 6 * s, 1 + 0.16 * s)]],
  skill: [2700, (_t, _s, c) => [move(0, 0.65 * (c - 1))]],
  sources: [
    2240,
    (t) =>
      [0, 1].map((i) => {
        const wave = 0.5 + 0.5 * Math.sin(t * tau - i * 2.55);
        return { ...radius(1.16 + 0.55 * wave), opacity: 0.32 + 0.68 * wave };
      }),
  ],
  connect: [
    2400,
    (_t, s, c) => {
      const gap = 0.72 + 0.97 * s;
      return [move(-gap, 0.36 * c), move(gap, -0.36 * c), line(8 + gap, 12, 8 - 2 * gap)];
    },
  ],
  reconnect: [
    1350,
    (t) =>
      [0, 0.17, 0.34].map((delay) => ({
        opacity: 0.26 + 0.74 * (ramp(t, delay, delay + 0.24) - ramp(t, 0.7, 1)),
      })),
  ],
  mcp: [
    2150,
    (_t, s) => {
      const y = 4.74 + 1.94 * s;
      return [path(`M9.1 7.5V${y}M14.9 7.5V${y}`)];
    },
  ],
  result: [
    2420,
    (t) =>
      [8, 5.8, 7].map((length, i) => {
        const wave = (1 + Math.cos(t * tau - (i * tau) / 3)) * 0.5;
        return {
          ...line(8, 7.1 + 3.9 * i, length * (0.75 + 0.25 * wave)),
          opacity: 0.14 + 0.86 * wave * wave,
        };
      }),
  ],
  resources: [
    3100,
    (t) => {
      const top = 10.3 + 3 * pulse(t, 0, 0.46, 1);
      const pull = pulse(t, 0.075, 0.52, 0.985);
      return [
        pose(12, 14, -5 * pull, 1, -0.33 * pull, -4.7 * pull),
        path(
          `M2.3 16.8L3.7 ${top + 1.7}q.43-1.7 2.35-1.7h13.54q2.7 0 2.2 2.4L20.59 17.78q-.5 2.37-3 2.37H5.15q-3.65 0-2.85-3.35Z`,
        ),
      ];
    },
  ],
  resource: [2550, (_t, s, c) => [move(0, -1.22 * s + 0.35 * c), move(0, 1.22 * s + 0.35 * c)]],
  prompts: [
    2820,
    (t, s, c) => {
      const out = ramp(t, 0.79, 1);
      return [
        move(0.43 * s, 0.46 + 0.58 * c),
        line(6.1, 11, 7.7 - 5.8 * (1 - ramp(t, 0, 0.42) + out)),
        line(6.1, 14.4, 4.7 - 3.6 * (1 - ramp(t, 0.32, 0.75) + out)),
      ];
    },
  ],
  prompt: [
    2200,
    (t, s) => [move(0, -0.53 - 0.98 * s), move(0, -0.53 - 0.98 * Math.sin(t * tau - 1.25))],
  ],
};

export function toolIconMotion(kind: ToolGlyph) {
  return iconMotion(...motion[kind]);
}
