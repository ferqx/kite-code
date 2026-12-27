import { skillIcon } from './skill-icon';

// Optical-size artwork on a 24-unit grid. Only the marked parts move.
export const toolGlyphs = {
  agent: (
    <>
      <rect className="glyph-face" x="2.25" y="5.7" width="19.5" height="14.65" rx="6.6" />
      <path data-part="" d="M12 5.65V2.4" />
      <circle data-part="" cx="12" cy="2.4" r="1.45" className="glyph-dot" />
      <path data-part="" d="M9.1 11.25v3.55m5.8-3.55v3.55" strokeWidth="2.15" />
    </>
  ),
  resume: (
    <>
      <path
        className="glyph-face"
        d="M10.1 19.2l-5.7 2.1.85-4.3a8 8 0 0 1-2.9-5.9 8.35 8.35 0 0 1 8.4-8.1h2.5a8.35 8.35 0 0 1 8.4 8.1 8.37 8.37 0 0 1-8.4 8.1Z"
      />
      <g className="glyph-dot">
        <circle data-part="" cx="7.65" cy="11.15" r="1.12" />
        <circle data-part="" cx="12" cy="11.15" r="1.12" />
        <circle data-part="" cx="16.35" cy="11.15" r="1.12" />
      </g>
    </>
  ),
  review: (
    <>
      <path d="M10.3 21H6.5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h9.2a3 3 0 0 1 3 3v2.8" />
      <path d="M8 8h5.7" />
      <g data-part="">
        <circle className="glyph-glass" cx="15.25" cy="15.25" r="4.1" />
        <path d="m18.2 18.2 3.35 3.35" />
      </g>
    </>
  ),
  findSkill: (
    <>
      <circle className="glyph-face" cx="10.4" cy="10.4" r="7.95" />
      <path d="m15.8 15.8 5.45 5.45" />
      <path
        data-part=""
        className="glyph-dot"
        d="M10.4 5.65q.6 4.15 4.75 4.75-4.15.6-4.75 4.75-.6-4.15-4.75-4.75 4.15-.6 4.75-4.75Z"
      />
    </>
  ),
  mcp: (
    <>
      <g transform="rotate(40 12 12)">
        <path className="glyph-face" d="M6.45 7.7h11.1v3.6a5.55 5.55 0 0 1-11.1 0ZM12 16.9v4.85" />
        <path data-part="" d="M9.1 7.5V2.8m5.8 4.7V2.8" />
      </g>
    </>
  ),
  connect: (
    <>
      <g transform="rotate(-45 12 12)">
        <path data-part="" d="M10 16.3H6.7a4.3 4.3 0 1 1 0-8.6H10q2.3 0 3.5 1.8" />
        <path data-part="" d="M14 7.7h3.3a4.3 4.3 0 1 1 0 8.6H14q-2.3 0-3.5-1.8" />
        <path data-part="" d="M8 12h8" />
      </g>
    </>
  ),
  reconnect: (
    <>
      <circle className="glyph-dot" cx="12" cy="18.6" r="1.65" />
      <path data-part="" d="M8.6 15.1a4.9 4.9 0 0 1 6.8 0" />
      <path data-part="" d="M5.35 11.85a9.5 9.5 0 0 1 13.3 0" />
      <path data-part="" d="M2.1 8.6a14.1 14.1 0 0 1 19.8 0" />
    </>
  ),
  resource: (
    <>
      <path data-part="" className="glyph-face" d="m2.5 9 9.5-5 9.5 5-9.5 5Z" />
      <path data-part="" d="m2.5 15 9.5 5 9.5-5" />
    </>
  ),
  read: (
    <>
      <path
        className="glyph-face"
        d="M12 6.7Q8.12 4.18 3.35 4.76Q2 4.92 2 6.26v12q0 1.25 1.25 1.06Q8 18.65 12 21q4-2.35 8.75-1.68Q22 19.51 22 18.26v-12q0-1.34-1.35-1.5Q15.88 4.18 12 6.7Z"
      />
      <path d="M12 6.7V21" />
      <path
        className="glyph-tint"
        data-part=""
        d="M12 6.7Q14.1 3.06 17.8 2.4v14.28Q14.1 17.36 12 21Z"
      />
    </>
  ),
  edit: (
    <>
      <path data-part="" d="M2.2 20.8h15" />
      <g data-part="">
        <path
          className="glyph-face"
          d="M4.2 16.85 5 13.3l9.9-9.9a2.4 2.4 0 0 1 3.4 0l.62.62a2.42 2.42 0 0 1 .01 3.43L9.1 17.31l-3.85.78q-1.38.26-1.05-1.24Z"
        />
        <path d="m13.2 5.1 4.05 4.06" />
        <path className="glyph-dot" d="m4.62 17.7.88-3.9 3.35 3.38Z" />
      </g>
    </>
  ),
  shell: (
    <>
      <rect className="glyph-face" x="1.75" y="3.5" width="20.5" height="17" rx="3.5" />
      <path d="m5.8 11.2 3.15 2.7-3.15 2.7" />
      <g>
        <path data-part="" d="M12 16.3h5.1" />
      </g>
    </>
  ),
  find: (
    <>
      <g className="glyph-face">
        <rect x="2.35" y="2.35" width="6.6" height="6.6" rx="1.92" />
        <rect data-part="" x="13.05" y="2.35" width="6.6" height="6.6" rx="1.92" />
        <rect data-part="" x="2.35" y="13.05" width="6.6" height="6.6" rx="1.92" />
        <rect data-part="" x="13.05" y="13.05" width="6.6" height="6.6" rx="1.92" opacity="0" />
      </g>
      <g data-part="">
        <circle className="glyph-glass" cx="16.35" cy="16.35" r="3.94" />
        <path d="m19.18 19.18 3.04 3.04" strokeWidth="2.35" />
      </g>
    </>
  ),
  write: (
    <>
      <rect className="glyph-face" x="3" y="2.35" width="15.5" height="19.3" rx="3.35" />
      <path d="M7.3 7.35h5.45" />
      <path data-part="" d="M7.3 16.7H12.2" />
      <g data-part="">
        <path
          d="M12.15 16.5l.82-3.55 6.13-6.18a1.96 1.96 0 0 1 2.78 2.77l-6.16 6.13Z"
          fill="var(--glyph-ground)"
          stroke="var(--glyph-ground)"
          strokeWidth="4.2"
        />
        <path
          className="glyph-dot"
          d="M11.82 16.5l.71-3.2a1.8 1.8 0 0 1 .52-.89l5.13-5.14 3.2 3.2-5.14 5.13a1.83 1.83 0 0 1-.89.52l-3.18.75q-.47.1-.35-.37Zm7.15-10.03.31-.31a2.26 2.26 0 0 1 3.2 3.2l-.31.31Z"
        />
      </g>
    </>
  ),
  branch: (
    <>
      <path d="M6 7.35v9.3" />
      <path data-part="" pathLength="1" d="M6 16.55C6 9.15 18 15 18 7.3" />
      <circle className="glyph-face" cx="6" cy="4.9" r="2.5" />
      <circle className="glyph-face" cx="6" cy="19.1" r="2.5" />
      <circle className="glyph-tint" data-part="" cx="18" cy="4.9" r="2.5" />
      <circle data-part="" className="glyph-dot" cx="18" cy="7.35" r="0" />
    </>
  ),
  plan: (
    <>
      <path
        className="glyph-face"
        d="M8.4 4.4H6.9A2.85 2.85 0 0 0 4.05 7.25v11.1a2.85 2.85 0 0 0 2.85 2.85h10.2a2.85 2.85 0 0 0 2.85-2.85V7.25A2.85 2.85 0 0 0 17.1 4.4h-1.5"
      />
      <rect className="glyph-paper" x="8.3" y="2.25" width="7.4" height="4.3" rx="1.75" />

      <g>
        <path data-part="" d="M8.5 11h7.25M8.5 16h5.9" />
      </g>
    </>
  ),
  webSearch: (
    <>
      <circle className="glyph-face" cx="10.3" cy="10.3" r="8.1" />
      <ellipse cx="10.3" cy="10.3" rx="3.6" ry="8.1" />
      <path d="M2.45 10.3h15.7" />
      <g data-part="">
        <circle cx="15.05" cy="15.05" r="4.42" className="glyph-glass" />
        <path d="m18.35 18.35 3.1 3.1" strokeWidth="2.35" />
      </g>
    </>
  ),
  fetch: (
    <>
      <rect x="2.35" y="3" width="19.3" height="18" rx="3.5" className="glyph-face" />
      <path d="M2.5 8h19" />
      <path data-part="" d="M6.1 11.5h10.3" />
      <path data-part="" d="M6.1 15.1h11.7" />
      <path data-part="" d="M6.1 18.7h6.9" />
    </>
  ),
  browser: (
    <>
      <circle className="glyph-face" cx="12" cy="12" r="9.65" />
      <g data-part="">
        <path d="m7.55 16.45 2.25-6.65 4.4 4.4Z" className="glyph-paper" />
        <path className="glyph-solid" d="m9.8 9.8 6.65-2.25-2.25 6.65Z" />
      </g>
    </>
  ),
  computer: (
    <>
      <path d="M11.6 16.7H5.05a2.8 2.8 0 0 1-2.8-2.8V6.15a2.8 2.8 0 0 1 2.8-2.8h13.9a2.8 2.8 0 0 1 2.8 2.8v4.5M10.2 16.9v3.7M6.95 20.65H13" />
      <g data-part="">
        <path className="glyph-glass" d="M12.55 11.95 21.9 15.45 17.4 17l-1.5 4.45Z" />
        <path d="m17.4 17 3.8 3.8" strokeWidth="2.1" />
      </g>
    </>
  ),
  view: (
    <>
      <rect className="glyph-face" x="2.25" y="3.35" width="19.5" height="17.3" rx="4.15" />
      <path d="M2.4 16.75C5.8 13.1 7.5 13.15 11.1 15.2L15.15 17.55M11.1 15.2l3.15-3.7c2.25-2.6 4.4-2.35 7.35.55" />
      <circle className="glyph-dot" data-part="" cx="7.6" cy="9" r="3.25" opacity="0" />
      <circle className="glyph-dot" data-part="" cx="7.6" cy="9" r="1.85" />
    </>
  ),
  generate: (
    <>
      <path d="M11.4 3.5H5.75a3.5 3.5 0 0 0-3.5 3.5v10.7a3.5 3.5 0 0 0 3.5 3.5h11.9a3.5 3.5 0 0 0 3.5-3.5v-5" />
      <path
        data-part=""
        pathLength="1"
        d="m3.15 19.35 4.45-4.5q1.1-1.1 2.25 0l1.6 1.65 3.55-3.55q1.3-1.3 2.6 0l3.4 3.45"
      />
      <path
        className="glyph-solid"
        data-part=""
        d="M17.4 1.45q.75 3.8 4.45 4.45-3.7.65-4.45 4.45-.75-3.8-4.45-4.45 3.7-.65 4.45-4.45Z"
        strokeWidth="1.25"
      />
    </>
  ),
  visual: (
    <>
      <path
        data-part=""
        className="glyph-tint"
        d="M11.02 2.97q.98-1.67 1.96 0l3.55 6q.76 1.34-.8 1.34H8.27q-1.56 0-.8-1.34Z"
      />
      <rect
        data-part=""
        className="glyph-face"
        x="2.25"
        y="13.65"
        width="7.8"
        height="7.8"
        rx="1.95"
      />
      <circle data-part="" className="glyph-face" cx="17.75" cy="17.55" r="4.08" />
    </>
  ),
  send: (
    <>
      <path
        className="glyph-face"
        d="M2.3 9.5 12 3l9.7 6.5v8.4a2.95 2.95 0 0 1-2.95 2.95H5.25A2.95 2.95 0 0 1 2.3 17.9Z"
      />
      <g data-part="">
        <rect className="glyph-paper" x="5.7" y="5.1" width="12.6" height="12" rx="1.45" />
        <path d="M9 8.5h6M9 11.65h3.45" strokeWidth="1.5" />
      </g>
      <path
        className="glyph-paper"
        d="M2.3 9.5 12 15.65l9.7-6.15v8.4a2.95 2.95 0 0 1-2.95 2.95H5.25A2.95 2.95 0 0 1 2.3 17.9Z"
      />
    </>
  ),
  members: (
    <>
      <g data-part="">
        <rect className="glyph-tint" x="8.5" y="3.1" width="13" height="10.6" rx="4.65" />
        <path d="M13.1 7.1v1.85m3.8-1.85v1.85" />
      </g>
      <rect className="glyph-paper" x="2.25" y="9.55" width="14.4" height="11.4" rx="4.8" />
      <path data-part="" d="M7.25 14v2.5M11.65 14v2.5" strokeWidth="1.85" />
    </>
  ),
  interrupt: (
    <>
      <path d="M10.35 18.75H8a5.75 5.75 0 0 1-5.75-5.7V9.3a5.7 5.7 0 0 1 5.7-5.7h7.9a5.7 5.7 0 0 1 5.7 5.7v1.15" />
      <path data-part="" d="M8.1 9.7v2.5m4.35-2.5v2.5" strokeWidth="1.95" />
      <rect
        className="glyph-solid"
        data-part=""
        x="14"
        y="13.55"
        width="7.55"
        height="7.55"
        rx="1.7"
        strokeWidth="1"
      />
    </>
  ),
  ask: (
    <>
      <path
        className="glyph-face"
        d="M3.55 15.1a9.45 9.45 0 1 1 5.2 5.02l-5.6 1.2a.65.65 0 0 1-.75-.8Z"
      />
      <path
        data-part=""
        d="M9.55 9.2a2.6 2.6 0 0 1 2.76-2.4c2.8 0 3.7 3.12 1.35 4.8-1.1.75-1.52 1.2-1.52 2.14"
        strokeWidth="1.95"
      />
      <circle data-part="" className="glyph-dot" cx="12.14" cy="16.85" r="1.21" />
    </>
  ),
  skill: skillIcon.map(([Shape, { key, ...props }]) => (
    <Shape key={key} {...props} data-part={key === 'top' ? '' : undefined} />
  )),
  prompt: (
    <>
      <path
        className="glyph-face"
        d="M2.2 6.6A3.1 3.1 0 0 1 5.3 3.5h13.4a3.1 3.1 0 0 1 3.1 3.1v8.1a3.1 3.1 0 0 1-3.1 3.1h-7.3l-5.65 3.45V17.8h-.5a3.1 3.1 0 0 1-3.05-3.1Z"
      />
      <g className="glyph-dot">
        <path
          data-part=""
          d="M6.7 10.2q0-2 2-2h.75q1.75 0 1.75 1.9v.65c0 2.2-1.45 3.7-3.2 4.02-.65.1-.95-.6-.5-1.05q1.13-.91 1.22-1.6-2.02 0-2.02-1.92Z"
        />
        <path
          data-part=""
          d="M12.9 10.2q0-2 2-2h.75q1.75 0 1.75 1.9v.65c0 2.2-1.45 3.7-3.2 4.02-.65.1-.95-.6-.5-1.05q1.13-.91 1.22-1.6-2.02 0-2.02-1.92Z"
        />
      </g>
    </>
  ),
  sources: (
    <>
      <rect className="glyph-face" x="2.35" y="3.3" width="19.3" height="7.25" rx="2.6" />
      <rect className="glyph-face" x="2.35" y="13.45" width="19.3" height="7.25" rx="2.6" />
      <path d="M6.25 6.92h4.9m-4.9 10.16h4.9" />
      <circle className="glyph-dot" data-part="" cx="17.4" cy="6.92" r="1.32" />
      <circle className="glyph-dot" data-part="" cx="17.4" cy="17.08" r="1.32" />
    </>
  ),
  resources: (
    <>
      <path
        className="glyph-face"
        d="M2.2 17.4V6.6q0-2.4 2.45-2.4h3.1q1.1 0 1.75.8l1.05 1.25q.75.85 1.75.85H18a2.6 2.6 0 0 1 2.6 2.6v6.6"
      />
      <g data-part="">
        <rect className="glyph-paper" x="6.5" y="8" width="10.9" height="9" rx="1.45" />
      </g>
      <path
        className="glyph-front"
        data-part=""
        d="M2.3 16.8 3.7 12q.43-1.7 2.35-1.7h13.54q2.7 0 2.2 2.4l-1.2 5.08q-.5 2.37-3 2.37H5.15q-3.65 0-2.85-3.35Z"
      />
    </>
  ),
  prompts: (
    <>
      <path
        data-part=""
        d="M7 4.8v-.15A2.55 2.55 0 0 1 9.55 2.1h9.55a2.55 2.55 0 0 1 2.55 2.55v7.2a2.6 2.6 0 0 1-2.6 2.6h-.4"
      />
      <path
        className="glyph-face"
        d="M2.25 9.5q0-2.9 2.9-2.9H15q2.9 0 2.9 2.9v6.05q0 2.9-2.9 2.9h-4.3l-5.3 3.3v-3.3h-.25q-2.9 0-2.9-2.9Z"
      />
      <g>
        <path data-part="" d="M6.1 11h7.7" />
        <path data-part="" d="M6.1 14.4h4.7" />
      </g>
    </>
  ),
  result: (
    <>
      <path
        className="glyph-face"
        d="M4 20.95V5.2a2.7 2.7 0 0 1 2.7-2.7h10.6A2.7 2.7 0 0 1 20 5.2v15.75l-4-2.3-4 2.3-4-2.3Z"
      />
      <path d="M8 7.1h8M8 11h5.8M8 14.9h7" opacity=".35" />
      <g>
        <path d="M8 7.1h8" data-part="" />
        <path d="M8 11h5.8" data-part="" />
        <path d="M8 14.9h7" data-part="" />
      </g>
    </>
  ),
} as const;
export type ToolGlyph = keyof typeof toolGlyphs;
