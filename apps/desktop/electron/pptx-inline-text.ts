import { element, zh } from './pptx-controls';
import type { Shape } from './pptx-edit';
import { textRange } from './pptx-text-range';

// A run is a single a:r/a:t in the original document. Keep its native text
// styles and its index so an edit never flattens the other runs in the shape.
function emptyBody(obj: HTMLElement, item: Shape) {
  const body = element(obj, 'div');
  const style = { ...item.sourceFormat, ...item.format };
  Object.assign(body.style, {
    position: 'absolute',
    inset: '0',
    display: 'flex',
    flexDirection: 'column',
    padding: '4.8px 9.6px',
    justifyContent:
      style.anchor === 't' ? 'flex-start' : style.anchor === 'b' ? 'flex-end' : 'center',
    textAlign: style.align === 'ctr' ? 'center' : style.align === 'r' ? 'right' : 'left',
    fontFamily: style.font ?? 'Arial',
    fontSize: (style.size ?? 18) + 'pt',
    fontWeight: style.bold ? 'bold' : 'normal',
    fontStyle: style.italic ? 'italic' : 'normal',
    color: '#' + (style.color ?? '243746'),
    overflowWrap: 'anywhere',
  });
  return body;
}

function focusAt(field: HTMLElement, offset: number) {
  field.closest<HTMLElement>('[contenteditable]')?.focus({ preventScroll: true });
  const node = field.firstChild;
  if (node?.nodeType === Node.TEXT_NODE)
    document.getSelection()?.collapse(node, Math.min(offset, node.textContent?.length ?? 0));
  else document.getSelection()?.collapse(field, 0);
}

export function inlineText(
  obj: HTMLElement,
  item: Shape,
  changed: () => void,
  limit: () => void,
  onEdit: () => void,
  point?: MouseEvent,
  selectPlaceholder = false,
) {
  const original = Array.from(obj.children).find(
    (node): node is HTMLDivElement =>
      node instanceof HTMLDivElement && !!node.querySelector('span,a'),
  );
  const body = original ?? emptyBody(obj, item);
  const snapshot = original?.cloneNode(true);
  const fields: HTMLElement[] = [];
  // Use the styled outer run, not the nested spans used for CJK punctuation.
  const spans = Array.from(body.querySelectorAll<HTMLElement>('span,a')).filter(
    (el) => el.style.fontSize && !el.closest('.pptx-math') && !el.querySelector('br'),
  );
  const plain = (value: string) => value.replaceAll('\u00a0', ' ');
  const initial = new Map<HTMLElement, { display: string; value: string }>();
  let cursor = 0;
  for (const [i, value] of item.text.entries()) {
    const match = spans.findIndex(
      (span, at) => at >= cursor && plain(span.textContent) === plain(value),
    );
    let field = spans[match];
    if (field) cursor = match + 1;
    else {
      // The renderer omits empty paragraphs and can split a run by script.
      const paragraph = body.children[i];
      if (!value) {
        const row = element(body, 'div');
        if (paragraph) body.insertBefore(row, paragraph);
        field = element(row, 'span');
      } else {
        const start = cursor;
        let combined = '';
        while (cursor < spans.length && combined.length < value.length)
          combined += spans[cursor++]!.textContent;
        if (plain(combined) !== plain(value)) {
          if (snapshot) body.replaceWith(snapshot);
          else body.remove();
          return;
        }
        field = spans[start]!;
        field.textContent = value;
        for (const extra of spans.slice(start + 1, cursor)) extra.remove();
      }
    }

    field.spellcheck = false;
    field.dataset.deckRun = '';
    initial.set(field, { display: field.textContent, value });
    fields.push(field);
  }
  obj.classList.add('deck-text');
  body.contentEditable = 'plaintext-only';
  body.spellcheck = false;
  const rangeTools = textRange(body, fields, item, changed, limit);
  function labelFields() {
    for (const [i, field] of fields.entries())
      field.setAttribute('aria-label', (zh() ? '文字 ' : 'Text ') + (i + 1));
  }
  labelFields();
  const blockDrop = (e: Event) => e.preventDefault();
  const guard = (e: InputEvent) => {
    rangeTools.replaceSelection(e);
    if (e.defaultPrevented) return;
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') e.preventDefault();
    if (
      e.data &&
      e.target instanceof HTMLElement &&
      (e.target.textContent?.length ?? 0) +
        e.data.length -
        (document.getSelection()?.toString().length ?? 0) >
        32767
    )
      e.preventDefault();
  };
  body.addEventListener('beforeinput', guard);
  body.addEventListener('drop', blockDrop);
  function locate(x: number, y: number) {
    const hit = document.caretPositionFromPoint(x, y);
    const field = hit && fields.find((el) => el.contains(hit.offsetNode));
    if (field && hit) {
      body.focus({ preventScroll: true });
      document.getSelection()?.collapse(hit.offsetNode, hit.offset);
      return;
    }
    let best = fields[0]!,
      distance = Infinity;
    for (const el of fields) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(
        Math.max(r.left - x, 0, x - r.right),
        Math.max(r.top - y, 0, y - r.bottom),
      );
      if (d < distance) {
        best = el;
        distance = d;
      }
    }
    focusAt(best, x < best.getBoundingClientRect().left ? 0 : best.textContent.length);
  }
  if (point) locate(point.clientX, point.clientY);
  else {
    const first = fields[0]!;
    focusAt(first, first.textContent.length);
    if (selectPlaceholder) document.getSelection()?.selectAllChildren(first);
  }
  function key(e: KeyboardEvent) {
    if (
      !item.insert ||
      !(e.target instanceof HTMLElement) ||
      !(e.key === 'Backspace' || (e.key === 'Enter' && e.shiftKey))
    )
      return false;
    const sel = document.getSelection();
    const field = fields.find((el) => el.contains(sel?.anchorNode ?? null));
    if (!field) return false;
    const at = fields.indexOf(field);
    if (at < 0 || !sel?.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!field.contains(range.commonAncestorContainer)) return false;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(field);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length;
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      if (fields.length >= 100) return true;
      const row = field.parentElement!;
      const extraRow = row.cloneNode(false) as HTMLElement;
      const extra = field.cloneNode(false) as HTMLElement;
      extra.textContent = field.textContent.slice(start + range.toString().length);
      field.textContent = field.textContent.slice(0, start);
      rangeTools.copy(field, extra);
      extraRow.append(extra);
      while (field.nextSibling) extraRow.append(field.nextSibling);
      row.after(extraRow);
      fields.splice(at + 1, 0, extra);
      labelFields();
      focusAt(extra, 0);
      return true;
    }
    if (e.key === 'Backspace' && at > 0 && range.collapsed && !start) {
      e.preventDefault();
      const previous = fields[at - 1]!,
        offset = previous.textContent.length;
      if (offset + field.textContent.length > 32767) return true;
      if (field.parentElement === previous.parentElement) return false;
      const row = field.parentElement!;
      if (previous.style.cssText === field.style.cssText) {
        previous.textContent += field.textContent;
        field.remove();
        fields.splice(at, 1);
      }
      previous.parentElement!.append(...row.childNodes);
      row.remove();
      labelFields();
      focusAt(previous, offset);
      return true;
    }
    return false;
  }
  let dirty = false;
  const mutations = new MutationObserver(() => {
    dirty = true;
    mutations.disconnect();
    onEdit();
  });
  mutations.observe(body, { childList: true, characterData: true, subtree: true });
  return {
    get dirty() {
      return dirty;
    },
    obj,
    key,
    locate,
    style: rangeTools.style,
    format: rangeTools.format,
    remember: rangeTools.remember,
    finish(cancel: boolean) {
      mutations.disconnect();
      const rich = rangeTools.finish();
      body.removeAttribute('contenteditable');
      const values = fields.map((el) => {
        const prior = initial.get(el);
        if (prior?.display === el.textContent) return prior.value;
        return plain(el.textContent).replace(/[\r\n]/g, ' ');
      });
      obj.classList.remove('deck-text');
      body.removeEventListener('beforeinput', guard);
      body.removeEventListener('drop', blockDrop);
      if (
        cancel ||
        (JSON.stringify(rich) === JSON.stringify(item.rich) &&
          values.length === item.text.length &&
          values.every((value, i) => value === item.text[i]))
      ) {
        if (snapshot) body.replaceWith(snapshot);
        else body.remove();
      } else {
        // Keep the new text visible while the slide renderer prepares the replacement.
        for (const field of fields) {
          field.removeAttribute('contenteditable');
          delete field.dataset.deckRun;
        }
      }
      return { text: values, rich };
    },
  };
}
