import type { ReactElement } from 'react';
import { type IconPose, move, pose, pulse, tau } from './icon-motion';

// Slot order is shared by messages, approvals, the summary and detail tabs.
type AgentGlyph = {
  name: string;
  drawing: ReactElement;
  duration: number;
  frame: IconPose;
};

const ink = { fill: 'currentColor', stroke: 'none' };
const cut = 'var(--agent-feature, var(--background, Canvas))';
const light = { fill: 'var(--agent-light, #fffaf1)', stroke: 'none' };
const beak = { fill: 'var(--agent-beak, #f19b35)', stroke: 'none' };
const cream = { fill: 'var(--agent-cream, currentColor)', stroke: 'none' };
const mask = { fill: cut, stroke: 'none' };
const blinkPeak = 44 / 60;

// All faces fit the same 24-unit box. Pair the two eyes on one track so a blink
// never changes the height or alignment of the surrounding message.
function eyes(y: number, gap = 8, size = 1.55) {
  return (
    <g data-part="" {...mask}>
      <ellipse cx={12 - gap / 2} cy={y} rx={size} ry={size * 1.14} />
      <ellipse cx={12 + gap / 2} cy={y} rx={size} ry={size * 1.14} />
    </g>
  );
}
function blink(t: number, y: number, dx = 0, dy = 0) {
  const open = 1 - 0.74 * pulse(t, 0.704, blinkPeak, 0.772);
  return { transform: `translate(${dx}px,${y + dy}px) scaleY(${open}) translateY(${-y}px)` };
}
function nose(y: number) {
  return (
    <path
      {...mask}
      d={`M10.25 ${y}c0-1.25 3.5-1.25 3.5 0 0 .52-1.1 1.59-1.75 1.59s-1.75-1.07-1.75-1.59Z`}
    />
  );
}

export const childAgentGlyphs: readonly AgentGlyph[] = [
  {
    name: 'cat',
    drawing: (
      <>
        <path data-part="" {...ink} d="M3.34 12.23 3.18 4.4Q3.2 1.16 5.84 3.06L11.7 7.5Z" />
        <path data-part="" {...ink} d="M20.66 12.23 20.82 4.4Q20.8 1.16 18.16 3.06L12.3 7.5Z" />
        <path
          {...ink}
          d="M12 6.16C5.76 6.16 2.77 8.65 2.77 14.06S7.74 21 12 21s9.23-1.53 9.23-6.94S18.24 6.16 12 6.16Z"
        />
        <path
          d="M1.15 13.5 4 14.1M1.8 17.68l2.63-.98M22.85 13.5l-2.85.6m2.2 3.58-2.63-.98"
          strokeWidth="1.63"
        />
        {eyes(13.15, 8.55)}
        <path d="M10.15 16.13q.92 1.08 1.85-.15.93 1.23 1.85.15" strokeWidth="1.45" stroke={cut} />
      </>
    ),
    duration: 3220,
    frame: (t, s) => [
      pose(6, 9.6, -17 * pulse(t, 0.05, 0.18, 0.36)),
      pose(18, 9.6, 13 * pulse(t, 0.2, 0.34, 0.48)),
      blink(t, 13.15, 0.68 * s, -0.38 * pulse(t, 0.06, 0.26, 0.53)),
    ],
  },
  {
    name: 'puppy',
    drawing: (
      <>
        <g {...ink}>
          <path
            data-part=""
            opacity=".76"
            d="M9.9 5.15C6.78 2.4 3.14 4.31 1.26 9.5-.85 15.15 2.88 17 5.85 14.93Z"
          />
          <path
            data-part=""
            opacity=".76"
            d="M14.1 5.15C17.22 2.4 20.86 4.31 22.74 9.5 24.85 15.15 21.12 17 18.15 14.93Z"
          />
          <path d="M12 3.86c5.44 0 7.25 3.07 7.68 8.11.38 4.47-.79 8.78-7.68 8.78s-8.06-4.31-7.68-8.78C4.75 6.93 6.56 3.86 12 3.86Z" />
        </g>
        {eyes(11.8, 8.46, 1.42)}
        <ellipse {...light} opacity=".78" cx="12" cy="16.73" rx="4.64" ry="3.83" />
        <path
          data-part=""
          stroke="none"
          fill="var(--agent-tongue, #f47f9b)"
          d="M10.29 17.65h3.42v2.55a1.71 1.71 0 0 1-3.42 0Z"
        />
        <path
          {...mask}
          d="M9.96 14.97c0-1.17 4.08-1.17 4.08 0 0 .91-1.27 1.97-2.04 1.97s-2.04-1.06-2.04-1.97Z"
        />
        <path stroke={cut} strokeWidth="1.08" d="M9.52 17.44q1.3 1.35 2.48-.9 1.18 2.25 2.48.9" />
      </>
    ),
    duration: 3100,
    frame: (t, s, c) => [
      pose(7, 6, 4 + 6 * s, 0.98),
      pose(17, 6, -4 - 6 * s, 0.98),
      blink(t, 11.8, 0.54 * c, -0.21 * s),
      {
        transform: `translateY(17.65px) scaleY(${0.87 + 0.21 * Math.sin(2 * tau * t)}) translateY(-17.65px)`,
      },
    ],
  },
  {
    name: 'frog',
    drawing: (
      <>
        <path {...ink} d="M1.23 14.54Q1.23 8.23 12 8.23t10.77 6.31Q22.77 21 12 21T1.23 14.54" />
        <g data-part="">
          <circle cx="6.6" cy="8.45" r="4.62" {...ink} />
          <circle cx="17.4" cy="8.45" r="4.62" {...ink} />
          {eyes(8.27, 10.8, 1.84)}
        </g>
        <path data-part="" d="M7.8 14.5Q12 18.34 16.2 14.5" stroke={cut} strokeWidth="1.92" />
      </>
    ),
    duration: 3070,
    frame: (t, s, c) => [
      move(0, 0.69 * s),
      blink(t, 8.27, 0.74 * c),
      pose(12, 14.5, 0, 0.95 + 0.14 * s),
    ],
  },
  {
    name: 'chick',
    drawing: (
      <>
        <path
          data-part=""
          {...ink}
          d="M11.94 7.76Q4.78 3.03 8.9 1.89q2.6-.56 3.73 3.65 1.41-4.43 3.79-3.17 2.76 1.73-4.48 5.39Z"
        />
        <path
          {...ink}
          d="M2.05 14.51C2.05 8.53 6.15 5.22 12 5.22s9.95 3.31 9.95 9.29c0 5.17-4.16 7.09-9.95 7.09s-9.95-1.92-9.95-7.09Z"
        />
        {eyes(12.65, 10.28, 1.48)}
        <path
          data-part=""
          fill="var(--agent-bill, var(--agent-feature, Canvas))"
          stroke="none"
          d="M8.60 15.04Q12 11.1 15.4 15.04 12 20.34 8.6 15.04Z"
        />
      </>
    ),
    duration: 2790,
    frame: (t, s) => [
      pose(12, 6.1, 18 * s),
      blink(t, 12.65, 0.58 * s),
      pose(12, 15, 0, 1 + 0.12 * Math.cos(tau * t * 3), 0.41 * s, 0.6 * pulse(t, 0.14, 0.25, 0.44)),
    ],
  },
  {
    name: 'piglet',
    drawing: (
      <>
        <path data-part="" {...ink} d="M2.88 11.03Q-1.1 3.62 2.53 3.63L8.11 4.74Z" />
        <path data-part="" {...ink} d="M21.12 11.03Q25.1 3.62 21.47 3.63L15.89 4.74Z" />
        <path
          {...ink}
          d="M12 4.58c-6.43 0-9.68 5.02-9.68 10.29S7.68 21.7 12 21.7s9.68-1.56 9.68-6.83S18.43 4.58 12 4.58Z"
        />
        {eyes(11.42, 9.87, 1.32)}
        <g data-part="">
          <rect {...mask} x="7.25" y="13.32" width="9.5" height="5.81" rx="2.9" />
          <path d="M10.11 15.73v1m3.78-1v1" strokeWidth="1.84" />
        </g>
      </>
    ),
    duration: 2810,
    frame: (t, s, c) => [
      pose(4, 7, -9 * s),
      pose(20, 7, 9 * s),
      blink(t, 11.42, 0.38 * s),
      pose(12, 16.2, 5 * s, 0.93 + 0.07 * c, 0.63 * s, 0.45 * Math.sin(2 * tau * t)),
    ],
  },
  {
    name: 'rabbit',
    drawing: (
      <>
        <g data-part="">
          <ellipse
            cx="8.28"
            cy="7.04"
            rx="2.6"
            ry="6.47"
            transform="rotate(-9 8.28 7.04)"
            {...ink}
          />
          <ellipse
            {...cream}
            opacity=".65"
            cx="8.28"
            cy="5.91"
            rx="1.07"
            ry="3.16"
            transform="rotate(-9 8.28 7.04)"
          />
        </g>
        <g data-part="">
          <ellipse
            cx="15.72"
            cy="7.04"
            rx="2.6"
            ry="6.47"
            transform="rotate(9 15.72 7.04)"
            {...ink}
          />
          <ellipse
            {...cream}
            opacity=".65"
            cx="15.72"
            cy="5.91"
            rx="1.07"
            ry="3.16"
            transform="rotate(9 15.72 7.04)"
          />
        </g>
        <rect {...ink} x="2.12" y="8.2" width="19.76" height="14.3" rx="7.15" />
        {eyes(14.91, 8.82, 1.51)}
        {nose(16.86)}
      </>
    ),
    duration: 3440,
    frame: (t, s) => [
      pose(9, 10.5, -8 + 11 * s),
      pose(15, 10.5, 9 + 11 * Math.sin(tau * t - 1.06)),
      blink(t, 14.91, 0.44 * s, -0.3 * s),
    ],
  },
  {
    name: 'fox',
    drawing: (
      <g data-part="">
        <path
          {...ink}
          d="M3.05 10.54 2.37 4.16Q2.03 1.02 4.68 2.66L9.15 5.54Q12 4.81 14.85 5.54L19.32 2.66Q21.97 1.02 21.63 4.16L20.95 10.54Q22.61 12.43 22.85 14.9 19.75 15.65 17.46 18.57Q12 24.3 6.54 18.57 4.25 15.65 1.15 14.9Z"
        />
        <path
          {...cream}
          d="M4.24 14.98Q8.07 14.12 12 16.39 15.93 14.12 19.76 14.98 17.97 15.92 16.39 17.97Q12 22.45 7.61 17.97 6.03 15.92 4.24 14.98Z"
        />
        <path
          data-part=""
          d="M6.29 12.68q1.32-2.46 2.64 0m6.14 0q1.32-2.46 2.64 0"
          stroke={cut}
          strokeWidth="1.86"
        />
        {nose(17.18)}
      </g>
    ),
    duration: 3570,
    frame: (t, s) => [
      pose(12, 12, 5.7 * s, 0.99),
      pose(12, 12.3, 0, 1 - 0.09 * pulse(t, 0.7, blinkPeak, 0.78), 0.28 * s),
    ],
  },
  {
    name: 'elephant',
    drawing: (
      <>
        <g data-part="">
          <path
            {...ink}
            d="M8.77 6.34C3.02.84-.56 5.81.64 11.54 1.92 16.72 5.55 17.32 8.92 13.94Z"
          />
          <ellipse {...mask} opacity=".24" cx="5.52" cy="10.01" rx="2.94" ry="3.86" />
        </g>
        <g data-part="">
          <path
            {...ink}
            d="M15.23 6.34C20.98.84 24.56 5.81 23.36 11.54 22.08 16.72 18.45 17.32 15.08 13.94Z"
          />
          <ellipse {...mask} opacity=".24" cx="18.48" cy="10.01" rx="2.94" ry="3.86" />
        </g>
        <path
          {...ink}
          d="M12 2.5C6.91 2.5 5.79 7.64 5.79 11.02c0 3.79 2.91 6.2 6.21 6.2s6.21-2.41 6.21-6.2C18.21 7.64 17.09 2.5 12 2.5Z"
        />
        {eyes(10.52, 6.97, 1.34)}
        <g data-part="">
          <path d="M12 14.04v3.12c0 4.91 4.08 5.14 6.03 2.19" strokeWidth="3.47" />
          <path
            d="M11.06 13.63h1.88m-1.78 2.58h1.76"
            stroke={cut}
            strokeWidth="1.17"
            opacity=".42"
          />
        </g>
      </>
    ),
    duration: 3420,
    frame: (t, s, c) => [
      pose(7, 9, 7 * s, 0.949 + 0.05 * c),
      pose(17, 9, -7 * s, 0.949 + 0.05 * c),
      blink(t, 10.52, 0.44 * c),
      pose(12, 14, 8 * s + 2, 0.963 + 0.035 * c),
    ],
  },
  {
    name: 'owl',
    drawing: (
      <g data-part="">
        <path
          {...ink}
          d="M1.76 4.01q-.4-1.75 1.25-1l4.43 1.94q4.56-1.53 9.12 0l4.43-1.94q1.65-.75 1.25 1L21 8.74c3.71 6.19-.35 12.74-9 12.74S-.71 14.93 3 8.74Z"
        />
        <path
          {...light}
          opacity=".88"
          d="M12 10C8.21 4.86 2.24 8.85 4.16 14.11 5.8 18.49 10.16 17.23 12 18.97c1.84-1.74 6.2-.48 7.84-4.86C21.76 8.85 15.79 4.86 12 10Z"
        />
        <g data-part="">
          <ellipse {...mask} cx="7.64" cy="12.04" rx="1.93" ry="2.22" />
          <ellipse {...mask} cx="16.36" cy="12.04" rx="1.93" ry="2.22" />
          <path
            {...light}
            d="M7.65 11.25a.61.61 0 1 1-1.22 0 .61.61 0 1 1 1.22 0m8.72 0a.61.61 0 1 1-1.22 0 .61.61 0 1 1 1.22 0"
          />
        </g>
        <path {...beak} d="M10.18 14.65Q12 13.22 13.82 14.65L12 17.15Z" />
      </g>
    ),
    duration: 3780,
    frame: (t, s) => [
      pose(12, 12, 10.6 * s, 0.97),
      blink(t, 12.04, 0.64 * (pulse(t, 0.04, 0.19, 0.43) - pulse(t, 0.45, 0.57, 0.83))),
    ],
  },
  {
    name: 'mouse',
    drawing: (
      <>
        <g data-part="">
          <circle {...ink} cx="5.62" cy="7.72" r="5.36" />
          <circle {...cream} opacity=".65" cx="5.62" cy="7.72" r="2.89" />
        </g>
        <g data-part="">
          <circle {...ink} cx="18.38" cy="7.72" r="5.36" />
          <circle {...cream} opacity=".65" cx="18.38" cy="7.72" r="2.89" />
        </g>
        <path
          {...ink}
          d="M12 7.6c4.98 0 7.24 4.41 7.24 8.04C19.24 19.54 14.42 22 12 22s-7.24-2.46-7.24-6.36C4.76 12.01 7.02 7.6 12 7.6Z"
        />
        {eyes(14.18, 7.18, 1.31)}
        <circle data-part="" {...mask} cx="12" cy="18.02" r="1.47" />
      </>
    ),
    duration: 2690,
    frame: (t, s, c) => [
      pose(8, 11, 0, 0.93 + 0.084 * s),
      pose(16, 11, 0, 0.93 - 0.084 * s),
      blink(t, 14.18, 0.41 * s),
      move(0.48 * s, 0.51 * Math.sin(3 * tau * t) + 0.06 * c),
    ],
  },
  {
    name: 'penguin',
    drawing: (
      <g data-part="">
        <path
          {...ink}
          d="M12 2.76C5.84 2.76 2.21 8.6 2.21 14.26c0 5 3.74 7.48 9.79 7.48s9.79-2.48 9.79-7.48C21.79 8.6 18.16 2.76 12 2.76Z"
        />
        <path
          data-part=""
          {...ink}
          d="M11.29 5.58Q7.19.14 11.09 1.4l2.04 2.51Q12.87.81 16.2 1.48L15.03 5Z"
        />
        <path
          {...light}
          d="M12 11.42C8.64 4.59 3.94 10.52 4.11 15.48 4.28 21.74 19.72 21.74 19.89 15.48 20.06 10.52 15.36 4.59 12 11.42Z"
        />
        {eyes(13.86, 8.11, 1.31)}
        <path data-part="" {...beak} d="M9.49 16.23Q12 14.44 14.51 16.23 12 19.54 9.49 16.23Z" />
      </g>
    ),
    duration: 3050,
    frame: (t, s, c) => [
      pose(12, 13, 4 * s, 0.97, 0, 0.28 + 0.63 * c),
      pose(12, 4, 13 * s),
      blink(t, 13.86, -0.48 * s),
      pose(12, 16, 0, 0.96 + 0.17 * pulse(t, 0.23, 0.39, 0.57), -0.36 * s, 0.35 * s),
    ],
  },
  {
    name: 'koala',
    drawing: (
      <>
        <circle {...ink} opacity=".76" data-part="" cx="5.02" cy="9.05" r="4.95" />
        <circle {...ink} opacity=".76" data-part="" cx="18.98" cy="9.05" r="4.95" />
        <path
          {...ink}
          d="M12 4.86Q4.29 4.86 3.58 15.35Q3.28 21.76 12 21.76T20.42 15.35Q19.71 4.86 12 4.86Z"
        />
        {eyes(12.8, 10.17, 1.32)}
        <path
          data-part=""
          {...mask}
          d="M12 11.57C9.5 11.57 7.48 18.36 12 18.36S14.5 11.57 12 11.57Z"
        />
      </>
    ),
    duration: 3540,
    frame: (t, s, c) => [
      pose(7, 10, 4 * s, 0.93 + 0.07 * s),
      pose(17, 10, -4 * s, 0.93 - 0.07 * s),
      blink(t, 12.8, 0.38 * c, 0.35 * s),
      pose(12, 15, 0, 0.94 + 0.09 * c, 0.45 * c, 0.46 * s),
    ],
  },
  {
    name: 'panda',
    drawing: (
      <g data-part="">
        <circle {...ink} cx="5.24" cy="6.26" r="4.22" />
        <circle {...ink} cx="18.76" cy="6.26" r="4.22" />
        <ellipse {...ink} cx="12" cy="13.62" rx="10.14" ry="8.46" />
        <ellipse {...cream} cx="12" cy="13.82" rx="9.26" ry="7.74" />
        <g>
          <ellipse
            {...mask}
            cx="7.32"
            cy="13.27"
            rx="2.61"
            ry="3.17"
            transform="rotate(33 7.32 13.27)"
          />
          <ellipse
            {...mask}
            cx="16.68"
            cy="13.27"
            rx="2.61"
            ry="3.17"
            transform="rotate(-33 16.68 13.27)"
          />
          <g data-part="" {...light}>
            <ellipse cx="7.7" cy="13.05" rx="1.01" ry="1.15" />
            <ellipse cx="16.3" cy="13.05" rx="1.01" ry="1.15" />
          </g>
        </g>
        {nose(16.63)}
      </g>
    ),
    duration: 3790,
    frame: (t, s, c) => [
      pose(12, 14, 5.65 * s, 0.985, 0, 0.34 * c),
      blink(t, 13.05, -0.44 * s, 0.1 * c),
    ],
  },
  {
    name: 'lion',
    drawing: (
      <>
        <path
          data-part=""
          fill="var(--agent-mane, #d78943)"
          stroke="none"
          d="M12 .8Q15.51 1.2 16.9 3.17C21 2.18 22.14 6.4 21.64 8.23Q23.78 11 23.05 14.35L21.6 13.82Q21.69 18.79 17.27 20.34L17.53 18.86Q15.83 21.88 12 23.32 8.17 21.88 6.47 18.86L6.73 20.34Q2.31 18.79 2.4 13.82L.95 14.35Q.22 11 2.36 8.23C1.86 6.4 3 2.18 7.1 3.17Q8.49 1.2 12 .8Z"
        />
        <g fill="var(--agent-cub, #ffcf76)" stroke="none">
          <circle cx="6.44" cy="7.25" r="2.59" />
          <circle cx="17.56" cy="7.25" r="2.59" />
          <path d="M12 5.34C3.53 5.34.27 19.86 12 19.86S20.47 5.34 12 5.34Z" />
        </g>
        {eyes(11.81, 7.55, 1.28)}
        <g data-part="">
          <path
            {...light}
            opacity=".81"
            d="M12 13.74c-4.41-2.6-6.32 5.68 0 4.36 6.32 1.32 4.41-6.96 0-4.36Z"
          />
          {nose(14.05)}
          <path
            stroke={cut}
            strokeWidth="0.88"
            d="M10.76 16.71Q11.56 17.42 12 15.42q.44 2 1.24 1.29"
          />
        </g>
      </>
    ),
    duration: 3470,
    frame: (t, s, c) => [
      pose(12, 12, 5.3 * s, 0.969 + 0.032 * c),
      blink(t, 11.81, 0.4 * s),
      move(0.34 * s, 0.39 * pulse(t, 0.16, 0.3, 0.52)),
    ],
  },
  {
    name: 'lamb',
    drawing: (
      <>
        <path data-part="" {...ink} d="M7.33 10.71Q3.68 17.65.5 10.61Q3.1 8.09 7.33 10.71Z" />
        <path
          data-part=""
          {...ink}
          d="M16.67 10.71Q20.32 17.65 23.5 10.61Q20.9 8.09 16.67 10.71Z"
        />
        <path
          {...ink}
          d="M4.32 9.96Q12 6.76 19.68 9.96 19.63 22.01 12 22.01 4.37 22.01 4.32 9.96Z"
        />
        <path
          stroke="none"
          fill="var(--agent-wool, currentColor)"
          d="M12 9.68Q8.98 11.17 7.1 9.86C2.24 10.17 2.1 3.59 6.98 3.96 8.38.1 15.62.1 17.02 3.96 21.9 3.59 21.76 10.17 16.9 9.86Q15.02 11.17 12 9.68Z"
        />
        {eyes(13.99, 7.34, 1.41)}
        {nose(17.2)}
      </>
    ),
    duration: 3060,
    frame: (t, s) => [pose(6, 11, 20 * s), pose(18, 11, -20 * s), blink(t, 13.99, 0, -0.47 * s)],
  },
  {
    name: 'deer',
    drawing: (
      <>
        <path data-part="" d="M10.16 11.06 6.43 6.73V2.05M6.43 6.73 2.76 4.54" />
        <path data-part="" d="M13.84 11.06 17.57 6.73V2.05M17.57 6.73l3.67-2.19" />
        <path
          {...ink}
          d="M1.02 9.17Q3.94 8.55 6.94 10.73 12 7.21 17.06 10.73 20.06 8.55 22.98 9.17 22.39 13.15 19.47 13.3 19.15 21.96 12 21.96 4.85 21.96 4.53 13.3 1.61 13.15 1.02 9.17Z"
        />
        {eyes(14.08, 7.57, 1.38)}
        <ellipse {...cream} cx="12" cy="18.52" rx="3.52" ry="2.87" />
        {nose(17.68)}
      </>
    ),
    duration: 3470,
    frame: (t, s, c) => [
      pose(9, 11, 8 * s, 0.96 + 0.04 * c),
      pose(15, 11, 8 * s, 0.96 + 0.04 * c),
      blink(t, 14.08, 0.55 * s),
    ],
  },
];
