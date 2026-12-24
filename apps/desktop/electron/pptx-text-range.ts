import type { RichRun, Shape, TextStyle } from './pptx-edit';

type Slice = { field: HTMLElement; start: number; end: number };
function offset(field: HTMLElement, node: Node, at: number) {
  const prefix = document.createRange();
  prefix.selectNodeContents(field);
  prefix.setEnd(node, at);
  return prefix.toString().length;
}
function paint(field: HTMLElement, style: TextStyle) {
  const css = field.style;
  if (style.font) css.fontFamily = JSON.stringify(style.font);
  if (style.size) css.fontSize = style.size + 'pt';
  if (style.bold !== undefined) css.fontWeight = style.bold ? 'bold' : 'normal';
  if (style.italic !== undefined) css.fontStyle = style.italic ? 'italic' : 'normal';
  if (style.underline !== undefined || style.strike !== undefined) {
    const lines = new Set(getComputedStyle(field).textDecorationLine.split(' '));
    lines.delete('none');
    for (const [name, on] of [
      ['underline', style.underline],
      ['line-through', style.strike],
    ] as const) {
      if (on) lines.add(name);
      else if (on === false) lines.delete(name);
    }
    css.textDecorationLine = [...lines].join(' ') || 'none';
  }
  if (style.color) {
    css.backgroundImage = 'none';
    css.color =
      '#' +
      style.color +
      Math.round((style.opacity ?? 100) * 2.55)
        .toString(16)
        .padStart(2, '0');
  }
}

export function textRange(
  body: HTMLElement,
  fields: HTMLElement[],
  item: Shape,
  changed: () => void,
  limit: () => void,
) {
  const records = new Map<HTMLElement, RichRun>();
  fields.forEach((field, i) => {
    records.set(field, item.rich?.[i] ?? { source: i, style: {} });
  });
  let slices: Slice[] = [];
  let saved: Range | undefined;
  function remember() {
    const sel = document.getSelection();
    if (!sel?.rangeCount || !body.contains(document.activeElement)) return;
    const range = sel.getRangeAt(0);
    if (!body.contains(range.commonAncestorContainer)) return;
    const next: Slice[] = [];
    if (!range.collapsed)
      for (const field of fields) {
        if (!range.intersectsNode(field)) continue;
        const start = field.contains(range.startContainer)
          ? offset(field, range.startContainer, range.startOffset)
          : 0;
        const end = field.contains(range.endContainer)
          ? offset(field, range.endContainer, range.endOffset)
          : field.textContent.length;
        if (end > start) next.push({ field, start, end });
      }
    const active = slices.length > 0;
    slices = next;
    saved = slices.length ? range.cloneRange() : undefined;
    if (active || saved) changed();
  }
  function highlight() {
    if (saved && !body.contains(document.activeElement))
      CSS.highlights.set('deck-selection', new Highlight(saved));
    else CSS.highlights.delete('deck-selection');
  }
  function onSelection() {
    remember();
    highlight();
  }
  function replaceSelection(e: InputEvent) {
    if (e.isComposing) return;
    const deleting = e.inputType.startsWith('delete');
    if (
      !deleting &&
      !['insertText', 'insertFromPaste', 'insertReplacementText'].includes(e.inputType)
    )
      return;
    const sel = document.getSelection();
    if (!sel?.rangeCount || !body.contains(sel.anchorNode)) return;
    if (sel.isCollapsed && deleting) {
      const backward = e.inputType.endsWith('Backward');
      sel.modify(
        'extend',
        backward ? 'backward' : 'forward',
        e.inputType.includes('Word') ? 'word' : 'character',
      );
      if (sel.isCollapsed || !body.contains(sel.focusNode)) {
        e.preventDefault();
        return;
      }
    }
    remember();
    if (sel.isCollapsed) {
      const field = fields.find((el) => el.contains(sel.anchorNode));
      if (!field) return;
      const pos = offset(field, sel.anchorNode!, sel.anchorOffset);
      if (pos > 0 && pos < field.textContent.length && e.inputType === 'insertText') return;
      slices = [{ field, start: pos, end: pos }];
    }
    const first = slices[0];
    if (!first) {
      if (deleting) e.preventDefault();
      return;
    }
    // Chromium otherwise removes a styled span when all its text is replaced.
    const value = deleting
      ? ''
      : (e.dataTransfer?.getData('text/plain') ?? e.data ?? '').replace(/[\r\n\t]/g, ' ');
    e.preventDefault();
    if (first.field.textContent.length - first.end + first.start + value.length > 32767) {
      onSelection();
      return;
    }
    for (const slice of slices) {
      const { field, start, end } = slice,
        text = field.textContent;
      field.textContent = text.slice(0, start) + (first === slice ? value : '') + text.slice(end);
    }
    sel.collapse(first.field.firstChild ?? first.field, first.start + value.length);
    onSelection();
  }
  document.addEventListener('selectionchange', onSelection);
  document.addEventListener('focusin', highlight);
  function style(): TextStyle | undefined {
    const first = slices[0]?.field;
    if (!first) return;
    const css = getComputedStyle(first);
    const channels = css.color.match(/[\d.]+/g);
    return {
      font: css.fontFamily.split(',')[0]?.replace(/^["']|["']$/g, ''),
      size: Math.round(parseFloat(css.fontSize) * 75) / 100,
      bold: Number(css.fontWeight) >= 600,
      italic: css.fontStyle === 'italic',
      underline: css.textDecorationLine.includes('underline'),
      strike: css.textDecorationLine.includes('line-through'),
      color: channels
        ?.slice(0, 3)
        .map((v) => Number(v).toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase(),
      opacity: Math.round(Number(channels?.[3] ?? 1) * 100),
      ...records.get(first)?.style,
    };
  }
  function format(patch: TextStyle) {
    if (!slices.length) return false;
    const extra = slices.reduce(
      (n, s) => n + Number(s.start > 0) + Number(s.end < s.field.textContent.length),
      0,
    );
    if (fields.length + extra > 100) {
      limit();
      return true;
    }
    const selected: Slice[] = [];
    for (const { field, start, end } of slices) {
      const text = field.textContent;
      const original = records.get(field)!;
      const parts: HTMLElement[] = [];
      for (const [value, active] of [
        [text.slice(0, start), false],
        [text.slice(start, end), true],
        [text.slice(end), false],
      ] as const) {
        if (!value) continue;
        const node = field.cloneNode(false) as HTMLElement;
        node.textContent = value;
        records.set(
          node,
          active ? { source: original.source, style: { ...original.style, ...patch } } : original,
        );
        if (active) selected.push({ field: node, start: 0, end: value.length });
        parts.push(node);
      }
      fields.splice(fields.indexOf(field), 1, ...parts);
      field.replaceWith(...parts);
      records.delete(field);
    }
    slices = selected;
    for (const { field } of slices) paint(field, patch);
    saved = document.createRange();
    saved.setStart(slices[0]!.field.firstChild!, 0);
    const last = slices.at(-1)!;
    saved.setEnd(last.field.firstChild!, last.end);
    if (!(document.activeElement instanceof HTMLInputElement)) {
      body.focus({ preventScroll: true });
      const sel = document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(saved.cloneRange());
    }
    highlight();
    changed();
    return true;
  }
  function finish() {
    document.removeEventListener('selectionchange', onSelection);
    document.removeEventListener('focusin', highlight);
    CSS.highlights.delete('deck-selection');
    let paragraph = -1;
    const runs = fields.map((field, i) => {
      const record = records.get(field)!;
      if (!item.insert) return record;
      if (!i || fields[i - 1]!.parentElement !== field.parentElement) paragraph++;
      return { ...record, source: paragraph };
    });
    return runs.some((r, i) => r.source !== i || Object.keys(r.style).length) ? runs : undefined;
  }
  return {
    format,
    style,
    remember,
    finish,
    replaceSelection,
    copy: (from: HTMLElement, to: HTMLElement) => {
      records.set(to, records.get(from)!);
    },
  };
}
