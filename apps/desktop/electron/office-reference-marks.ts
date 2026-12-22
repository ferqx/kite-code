import {
  isOfficeEditContext,
  type OfficeReferenceControl,
  type OfficeSelection,
} from '../src/output-files-bridge';

/** Runs in the existing isolated preview world. Never receives a comment, file path or grant. */
function renderOfficeMarks(items: OfficeReferenceControl['items'], focus?: number) {
  const scope = globalThis as typeof globalThis & {
    kiteClearMarks?: () => void;
    kiteClickedMark?: {
      number: number;
      x: number;
      y: number;
      tracking?: boolean;
      hidden?: boolean;
    };
    kiteOfficeInteraction?: {
      control: (command: unknown) => void;
      isWordText?: (el: Element, node: Node) => boolean;
    };
  };
  scope.kiteClearMarks?.();
  if (!items.length) return;
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.dataset.kiteReferenceLayer = '';
  layer.style.cssText =
    'position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:2147483600';
  document.body.append(layer);
  const path = (value: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(`[data-path="${CSS.escape(value)}"]`)).filter(
      (el) => !el.closest('nav,.kite-thumbnail-rail,.kite-word-rail'),
    );
  function wordEnd(pos: { path: string; offset: number }, end: boolean) {
    const el = path(pos.path)
      .reverse()
      .find((el) => Number(el.dataset.kiteWordOffset ?? 0) <= pos.offset);
    if (!el) return;
    let offset = pos.offset - Number(el.dataset.kiteWordOffset ?? 0);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (scope.kiteOfficeInteraction?.isWordText?.(el, n) === false) continue;
      const len = n.textContent?.length ?? 0;
      if (offset < len || (end && offset === len)) return { n, offset };
      offset -= len;
    }
    return undefined;
  }
  function cell(address: string) {
    const match = /^([A-Z]+)(\d+)$/.exec(address)!;
    let col = 0;
    for (const c of match[1]!) col = col * 26 + c.charCodeAt(0) - 64;
    return { row: Number(match[2]) - 1, col: col - 1 };
  }
  function boxes(s: OfficeSelection): DOMRect[] {
    if (s.kind === 'pdf') {
      if (!document.querySelector(`nav [data-page="${s.page}"][aria-current="true"]`)) return [];
      const image = document.querySelector<HTMLElement>('main img');
      if (!image || image.style.visibility === 'hidden') return [];
      const b = image.getBoundingClientRect();
      return s.rects.length
        ? s.rects.map(
            (r) =>
              new DOMRect(
                b.left + r.x * b.width,
                b.top + r.y * b.height,
                r.width * b.width,
                r.height * b.height,
              ),
          )
        : [b];
    }
    if (s.kind === 'excel') {
      const tab = document.querySelector<HTMLElement>('.xlsx-tabs [aria-selected="true"]');
      if (tab?.textContent !== s.sheet) return [];
      if (!('range' in s)) return [tab.getBoundingClientRect()];
      const [from, to = from] = s.range.split(':').map(cell);
      const grid = document.querySelector('.xlsx-viewport')?.getBoundingClientRect();
      if (!from || !to || !grid) return [];
      const cells = Array.from(
        document.querySelectorAll<HTMLElement>('.xlsx-cell[data-row][data-col]'),
      ).filter((e) => {
        const row = Number(e.dataset.row),
          col = Number(e.dataset.col);
        return row >= from.row && row <= to.row && col >= from.col && col <= to.col;
      });
      return cells
        .map((e) => e.getBoundingClientRect())
        .filter(
          (b) =>
            b.top >= grid.top &&
            b.left >= grid.left &&
            b.bottom <= grid.bottom &&
            b.right <= grid.right,
        );
    }
    if (s.kind === 'powerpoint') {
      const target = s.objectPath
        ? path(s.objectPath)[0]
        : document
            .querySelectorAll('.main > .slide-container')
            [s.slide - 1]?.querySelector('.slide');
      return target ? [target.getBoundingClientRect()] : [];
    }
    if ('blocks' in s) {
      const page = document.querySelectorAll('.kite-docx-wrapper > section.kite-docx')[s.page - 1];
      return page ? [page.getBoundingClientRect()] : [];
    }
    const a = wordEnd(s.start, false),
      b = wordEnd(s.end, true);
    if (!a || !b) return [];
    const range = document.createRange();
    range.setStart(a.n, a.offset);
    range.setEnd(b.n, b.offset);
    if (range.toString() === s.text) return Array.from(range.getClientRects());
    // A single authored range may straddle a generated marker.
    if (s.start.path !== s.end.path) return [];
    const parent = a.n.parentElement?.closest('[data-path]');
    if (!parent?.contains(b.n)) return [];
    const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
    const rects: DOMRect[] = [];
    let text = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!range.intersectsNode(node) || !scope.kiteOfficeInteraction?.isWordText?.(parent, node))
        continue;
      const run = document.createRange();
      run.setStart(node, node === a.n ? a.offset : 0);
      run.setEnd(node, node === b.n ? b.offset : (node.textContent?.length ?? 0));
      text += run.toString();
      rects.push(...run.getClientRects());
    }
    return text === s.text ? rects : [];
  }
  const selected = items.find((r) => r.number === focus)?.selection;
  if (selected) {
    if (selected.kind === 'powerpoint')
      scope.kiteOfficeInteraction?.control({ kind: 'slide', value: selected.slide });
    if (selected.kind === 'pdf')
      scope.kiteOfficeInteraction?.control({ kind: 'reference-page', value: selected.page });
    if (selected.kind === 'excel')
      scope.kiteOfficeInteraction?.control({
        kind: 'reference-cell',
        sheet: selected.sheet,
        ...('range' in selected ? cell(selected.range.split(':')[0]!) : {}),
      });
  }
  let tracked: number | undefined;
  let frame = 0,
    locating = selected?.kind === 'word' || selected?.kind === 'pdf';
  function paint() {
    frame = 0;
    layer.replaceChildren();
    const bounds = layer.getBoundingClientRect();
    let trackedBadge: HTMLElement | undefined;
    const scale = bounds.width / layer.clientWidth || 1;
    const occupied: { x: number; y: number; right: number; bottom: number }[] = [];
    const trigger = document.querySelector('.kite-office-request-trigger')?.getBoundingClientRect();
    if (trigger?.width && trigger.height)
      occupied.push({
        x: trigger.left / scale,
        y: trigger.top / scale,
        right: trigger.right / scale,
        bottom: trigger.bottom / scale,
      });
    for (const { number, selection } of items) {
      const rects = boxes(selection);
      if (locating && focus === number && rects.length) {
        locating = false;
        const b = rects[0]!;
        const scroller =
          selection.kind === 'pdf' ? document.querySelector('main') : document.scrollingElement;
        scroller?.scrollBy({ top: (b.top - Math.max(8, (bounds.height - b.height) / 2)) / scale });
      }
      let last: DOMRect | undefined;
      for (const b of rects) {
        if (
          !b.width ||
          !b.height ||
          b.bottom <= 0 ||
          b.top >= bounds.height ||
          b.left >= bounds.width ||
          b.right <= 0
        )
          continue;
        const el = document.createElement('div');
        el.style.cssText =
          'position:absolute;background:rgba(23,120,245,.13);box-shadow:inset 0 0 0 1px rgba(23,120,245,.4)';
        Object.assign(el.style, {
          left: `${b.left / scale}px`,
          top: `${b.top / scale}px`,
          width: `${b.width / scale}px`,
          height: `${b.height / scale}px`,
        });
        layer.append(el);
        last = b;
      }
      if (last) {
        const badge = document.createElement('span');
        badge.textContent = String(number);
        badge.style.cssText =
          'position:absolute;font:600 12px/20px system-ui;text-align:center;border-radius:12px 12px 12px 3px;min-width:20px;background:#0977ec;color:white;border:1px solid white';
        badge.style.pointerEvents = 'auto';
        badge.style.cursor = 'pointer';
        badge.addEventListener('pointerdown', (e) => e.stopPropagation());
        badge.addEventListener('click', (e) => {
          if (e.isTrusted) {
            e.stopPropagation();
            const rect = badge.getBoundingClientRect();
            tracked = number;
            scope.kiteClickedMark = { number, x: rect.left, y: rect.top };
          }
        });
        const width = Math.max(22, String(number).length * 8 + 10);
        const beside = last.right / scale + 4;
        const maxX = Math.max(0, layer.clientWidth - width),
          maxY = Math.max(0, layer.clientHeight - 22);
        const originX = Math.min(
          maxX,
          beside <= maxX ? beside : Math.max(0, last.left / scale - width - 4),
        );
        const originY = Math.max(0, Math.min(maxY, last.top / scale));
        let x = originX,
          y = originY;
        // Shared endpoints are common in overlapping cell ranges and text selections.
        search: for (let dy = 0; dy <= maxY + 26; dy += 26) {
          for (const top of dy ? [originY + dy, originY - dy] : [originY]) {
            if (top < 0 || top > maxY) continue;
            for (let dx = 0; dx <= maxX + width; dx += width + 4) {
              for (const left of dx ? [originX + dx, originX - dx] : [originX]) {
                if (
                  left < 0 ||
                  left > maxX ||
                  occupied.some(
                    (p) =>
                      top < p.bottom + 2 &&
                      top + 24 > p.y &&
                      left < p.right + 2 &&
                      left + width + 2 > p.x,
                  )
                )
                  continue;
                x = left;
                y = top;
                break search;
              }
            }
          }
        }
        occupied.push({ x, y, right: x + width, bottom: y + 22 });
        badge.style.left = `${x}px`;
        badge.style.top = `${y}px`;
        layer.append(badge);
        if (tracked === number) trackedBadge = badge;
      }
    }
    // Preserve the unconsumed click. Later paints can move an open editor
    // but must never reopen a dismissed one.
    if (tracked !== undefined && (!scope.kiteClickedMark || scope.kiteClickedMark.tracking)) {
      const rect = trackedBadge?.getBoundingClientRect();
      scope.kiteClickedMark = {
        number: tracked,
        x: rect?.left ?? 0,
        y: rect?.top ?? 0,
        tracking: true,
        hidden: !rect,
      };
    }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  const observer = new MutationObserver((events) => {
    if (events.some((e) => !layer.contains(e.target))) schedule();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'style', 'aria-current', 'aria-selected', 'class'],
  });
  document.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  scope.kiteClearMarks = () => {
    observer.disconnect();
    window.removeEventListener('resize', schedule);
    document.removeEventListener('scroll', schedule, true);
    cancelAnimationFrame(frame);
    layer.remove();
    delete scope.kiteClickedMark;
    delete scope.kiteClearMarks;
  };
  schedule();
}
export function officeReferenceScript(command: OfficeReferenceControl) {
  if (
    Object.keys(command).some((k) => !['kind', 'sourceHash', 'items', 'focus'].includes(k)) ||
    !/^[a-f0-9]{64}$/.test(command.sourceHash) ||
    !Array.isArray(command.items) ||
    command.items.some(
      (item) =>
        !item ||
        Object.keys(item).sort().join(',') !== 'number,selection' ||
        !Number.isSafeInteger(item.number) ||
        item.number < 1 ||
        !item.selection ||
        !isOfficeEditContext({ sourceHash: command.sourceHash, selection: item.selection }),
    ) ||
    (command.focus !== undefined && !command.items.some((r) => r.number === command.focus))
  )
    throw Error('preview_control_invalid');
  return `(${renderOfficeMarks.toString()})(${JSON.stringify(command.items)},${JSON.stringify(command.focus)})`;
}
