/** Keep the editor inside its owning pane, even near the sidebar or composer. */
export function placeReferencePanel(
  panel: HTMLElement,
  anchor: DOMRect,
  bounds: DOMRect,
  alignEnd: boolean,
) {
  const gap = 8;
  panel.style.maxWidth = `${Math.max(0, bounds.width - gap * 2)}px`;
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const left = alignEnd ? anchor.right - width : anchor.left;
  const above = anchor.top - gap - height;
  const top = above >= bounds.top + gap ? above : anchor.bottom + gap;
  panel.style.left = `${Math.max(bounds.left + gap, Math.min(left, bounds.right - width - gap))}px`;
  panel.style.top = `${Math.max(bounds.top + gap, Math.min(top, bounds.bottom - height - gap))}px`;
}

export type ReferenceMark = { x: number; y: number; i: number; width: number };

/** Place a badge beside the last selected glyph when the rest of the line is clear. */
export function placeReferenceMark(
  range: Range,
  viewport: DOMRect,
  placed: ReferenceMark[],
  i: number,
) {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  const line = rects.find((r) => r.bottom > viewport.top && r.top < viewport.bottom);
  if (!line) return;
  const width = Math.max(22, 10 + String(i + 1).length * 8);
  const overlaps = (x: number, y: number) =>
    placed.some((p) => p.x < x + width && x < p.x + p.width && Math.abs(p.y - y) < 23);
  const end = rects[rects.length - 1]!;
  const paragraph = range.endContainer.parentElement?.closest('p,li,h1,h2,h3,h4,h5,h6');
  const endX = end.right + 5;
  const endY = end.top + end.height / 2 - 11;
  if (
    paragraph &&
    !paragraph.closest('table,pre') &&
    endY >= viewport.top &&
    endY + 22 <= viewport.bottom &&
    endX + width <= viewport.right - 6 &&
    !overlaps(endX, endY)
  ) {
    const tail = range.cloneRange();
    tail.collapse(false);
    tail.setEnd(paragraph, paragraph.childNodes.length);
    if (
      !Array.from(tail.getClientRects()).some(
        (r) => r.width > 0 && r.top < endY + 22 && r.bottom > endY,
      )
    ) {
      placed.push({ x: endX, y: endY, i, width });
      return;
    }
  }
  // Inline selections with following text and clipped paragraphs use the clear gutter.
  const column = range.startContainer.parentElement
    ?.closest('.typeset-chat,.prompt-markdown-viewport')
    ?.getBoundingClientRect();
  const right = Math.max(line.right, column?.right ?? line.right) + 5;
  const left = Math.min(line.left, column?.left ?? line.left) - width - 5;
  const x = right + width <= viewport.right - 6 ? right : left;
  if (x < viewport.left) return;
  const center = Math.max(
    viewport.top,
    Math.min(line.top + line.height / 2 - 11, viewport.bottom - 22),
  );
  // Multiple excerpts on a single line share the gutter vertically.
  for (let step = 0; step <= placed.length; step++) {
    for (const y of [center + step * 24, center - step * 24]) {
      if (y < viewport.top || y + 22 > viewport.bottom) continue;
      if (overlaps(x, y)) continue;
      placed.push({ x, y, i, width });
      return;
    }
  }
}
