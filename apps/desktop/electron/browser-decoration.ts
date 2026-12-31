export interface BrowserDecoration {
  readonly agent: boolean;
  readonly visible: boolean;
  readonly navigation: number;
  readonly cursor: {
    readonly x: number;
    readonly y: number;
    readonly navigation: number;
    readonly phase: 'move' | 'press' | 'type';
  } | null;
}
/** Fixed trusted asset in a separate world of the actual page, never app CSS behind a native view. */
export function paintBrowserDecoration(id: string, value: BrowserDecoration) {
  const previous = document.getElementById(id);
  if (!value.agent || !value.visible) {
    previous?.remove();
    return;
  }
  const host = previous ?? document.createElement('div');
  if (!previous) {
    host.id = id;
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText =
      'all:initial!important;position:fixed!important;top:0!important;left:0!important;width:0!important;height:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;';
    host.attachShadow({ mode: 'open' });
    document.documentElement.append(host);
  }
  const shadow = host.shadowRoot;
  if (!shadow) return;
  const cursor = value.cursor;
  if (
    !cursor ||
    cursor.navigation !== value.navigation ||
    !Number.isFinite(cursor.x) ||
    !Number.isFinite(cursor.y) ||
    cursor.x < 0 ||
    cursor.y < 0 ||
    cursor.x > innerWidth ||
    cursor.y > innerHeight
  ) {
    shadow.replaceChildren();
    return;
  }

  // Keep the hot spot fixed while the tail swings. A release can arrive in
  // the same frame as a press, so it must not replace the animated node.
  const typing = cursor.phase === 'type';
  const motion = !document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const kind = typing ? 'text' : 'arrow';
  let pointer = shadow.querySelector('svg');
  if (!pointer || pointer.dataset.kind !== kind) {
    const svg = (name: string, attributes: Record<string, string>) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', name);
      for (const [key, attribute] of Object.entries(attributes)) node.setAttribute(key, attribute);
      return node;
    };
    pointer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    pointer.dataset.kind = kind;
    pointer.setAttribute('viewBox', typing ? '-12 -12 24 24' : '-2 -2 28 34');
    pointer.setAttribute('width', typing ? '24' : '28');
    pointer.setAttribute('height', typing ? '24' : '34');
    pointer.style.cssText = `position:fixed;pointer-events:none;overflow:visible;
      margin:${typing ? -12 : -2}px;transform-origin:${typing ? 12 : 2}px ${typing ? 12 : 2}px;
      filter:drop-shadow(0 1px 1px #063a8066) drop-shadow(0 3px 4px #126af044);`;
    const outline = {
      d: typing
        ? 'M-5 -10H5M0 -10V10M-5 10H5'
        : 'M0 0C2 -2 22 9 24 13C26 17 21 18 17 18Q15 18 16 20L18 24C20 29 13 32 11 27L9 23Q8 21 7 23C4 27 1 27 0 23C-1 19 -2 2 0 0Z',
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    };
    const glass = svg('linearGradient', { id: 'glass', x2: '80%', y2: '100%' });
    for (const [offset, color, opacity] of [
      ['0%', '#95efff', '0.95'],
      ['48%', '#39adff', '0.74'],
      ['100%', '#104af1', '0.94'],
    ] as const) {
      glass.append(svg('stop', { offset, 'stop-color': color, 'stop-opacity': opacity }));
    }
    pointer.append(
      glass,
      svg('path', {
        ...outline,
        stroke: 'white',
        'stroke-width': typing ? '4' : '3',
        fill: 'none',
      }),
      svg('path', {
        ...outline,
        stroke: '#1675ed',
        'stroke-width': typing ? '2' : '1',
        fill: typing ? 'none' : 'url(#glass)',
      }),
    );
    if (!typing) {
      pointer.append(
        svg('path', { d: 'M1 3C1 0 10 5 14 8Q2 5 2 15Q1 13 1 3Z', fill: '#fff', opacity: '0.68' }),
      );
      pointer.append(
        svg('path', {
          d: 'M12 26Q14 30 17 26',
          stroke: '#b2faff',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
          fill: 'none',
        }),
      );
      if (motion) {
        pointer.style.transition = 'left 110ms ease-out, top 110ms ease-out';
        pointer.animate?.([{ transform: 'rotate(-10deg)' }, { transform: 'rotate(9deg)' }], {
          duration: 380,
          direction: 'alternate',
          iterations: Infinity,
          easing: 'ease-in-out',
        });
      }
    }
    shadow.replaceChildren(pointer);
  }
  pointer.style.left = `${cursor.x}px`;
  pointer.style.top = `${cursor.y}px`;
  if (motion && cursor.phase === 'press' && pointer.dataset.phase !== 'press') {
    pointer.animate?.(
      [{ scale: '1' }, { scale: '0.83 0.72' }, { scale: '1.06 1.1' }, { scale: '1' }],
      {
        duration: 300,
        easing: 'ease-out',
      },
    );
  }
  pointer.dataset.phase = cursor.phase;
}

/** Only closed, finite display data is serialized; no page-provided code enters this expression. */
export function browserDecorationScript(id: string, value: BrowserDecoration) {
  if (!/^kite-control-[a-f0-9-]{36}$/.test(id)) throw Error('invalid_browser_decoration_id');
  return `(${paintBrowserDecoration.toString()})(${JSON.stringify(id)},${JSON.stringify(value)})`;
}
