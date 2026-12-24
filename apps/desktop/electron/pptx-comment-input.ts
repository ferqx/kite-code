import { actionControl, control, element, zh } from './pptx-controls';
import type { SlidePin } from './pptx-pins';

export function slideComments(
  dialog: HTMLDialogElement,
  page: HTMLElement,
  apply: (pins: SlidePin[]) => Promise<boolean>,
) {
  const cn = zh();
  const layer = element(page, 'div', 'deck-pins');
  let pins: readonly SlidePin[] = [];
  function open(pin: SlidePin, index: number) {
    const popup = control<HTMLDialogElement>(dialog, 'dialog');
    popup.className = 'deck-comment';
    const label = (cn ? '评论 ' : 'Comment ') + (index + 1);
    popup.setAttribute('aria-label', label);
    if (pin.author) element(popup, 'div', 'deck-comment-author').textContent = pin.author;
    const field = control<HTMLTextAreaElement>(popup, 'dataField');
    field.setAttribute('aria-label', label);
    field.placeholder = cn ? '添加评论…' : 'Add a comment…';
    field.rows = 1;
    field.maxLength = 4000;
    field.value = pin.text;
    for (const reply of pin.replies ?? []) {
      const row = element(popup, 'div', 'deck-reply');
      row.textContent = [reply.author, reply.text].filter(Boolean).join(' · ');
    }
    const message = element(popup, 'div');
    message.setAttribute('role', 'alert');
    const actions = control<HTMLDivElement>(popup, 'group');
    if (index >= 0 && pins.length > 1) {
      const next = actionControl(actions, 'pin-next', cn ? '下一条' : 'Next');
      next.onclick = (e) => {
        if (!e.isTrusted || field.value !== pin.text) return;
        const at = (index + 1) % pins.length;
        popup.close();
        open(pins[at]!, at);
      };
      field.addEventListener('input', () => {
        next.disabled = field.value !== pin.text;
      });
    }
    const remove =
      index >= 0 ? actionControl(actions, 'pin-delete', cn ? '删除' : 'Delete') : undefined;
    const cancel = actionControl(actions, 'pin-cancel', cn ? '取消' : 'Cancel');
    const save = actionControl(actions, 'pin-save', cn ? '保存' : 'Save');
    field.oninput = () => {
      save.disabled = !field.value.trim();
    };
    save.disabled = !pin.text;
    async function submit(deleting: boolean) {
      if (popup.inert || (!deleting && save.disabled)) return;
      const next = pins.slice();
      if (deleting) next.splice(index, 1);
      else next[index] = { ...pin, text: field.value };
      popup.inert = true;
      if ((!deleting && field.value === pin.text) || (await apply(next))) popup.close();
      else {
        popup.inert = false;
        message.textContent = dialog.querySelector(':scope > [role=alert]')?.textContent ?? '';
        field.focus();
      }
    }
    if (remove)
      remove.onclick = (e) => {
        if (e.isTrusted) void submit(true);
      };
    cancel.onclick = (e) => {
      if (e.isTrusted) popup.close();
    };
    save.onclick = (e) => {
      if (e.isTrusted) void submit(false);
    };
    popup.oncancel = (e) => {
      if (popup.inert) e.preventDefault();
    };
    function position() {
      const box = page.getBoundingClientRect();
      const x = box.x + pin.x * box.width,
        y = box.y + pin.y * box.height;
      const w = popup.offsetWidth,
        h = popup.offsetHeight;
      popup.style.left =
        Math.max(8, Math.min(innerWidth - w - 8, x + w + 24 <= innerWidth ? x + 16 : x - w - 16)) +
        'px';
      popup.style.top = Math.max(8, Math.min(innerHeight - h - 8, y - 16)) + 'px';
    }
    const observer = new ResizeObserver(position);
    popup.onclose = () => {
      observer.disconnect();
      popup.remove();
    };
    popup.showModal();
    position();
    observer.observe(popup);
    field.focus();
  }
  return {
    update(next: readonly SlidePin[]) {
      if (pins === next) return;
      pins = next;
      layer.replaceChildren();
      pins.forEach((pin, i) => {
        const name = (cn ? '评论 ' : 'Comment ') + (i + 1);
        const marker = actionControl(layer, 'pin', name);
        marker.textContent = String(i + 1);
        marker.setAttribute('aria-label', name);
        marker.title = [pin.author, pin.text].filter(Boolean).join(' · ');
        marker.style.left = pin.x * 100 + '%';
        marker.style.top = pin.y * 100 + '%';
        marker.onclick = (e) => {
          if (e.isTrusted) open(pin, i);
        };
      });
    },
  };
}
