import { control, element, updateSlideSaveButton, zh } from './pptx-controls';

export type SlideSaveMode = 'save' | 'save-as' | 'export';

export function slideSaveChannel() {
  let notify: ((data: string) => void) | undefined, finish: ((status: string) => void) | undefined;
  Object.assign(globalThis, {
    kiteWaitForSlideCopy: () =>
      new Promise<string>((resolve) => {
        notify = resolve;
      }),
    kiteSlideCopyResult: (status: string) => finish?.(status),
  });
  async function requestCopy(data: ArrayBuffer, mode: SlideSaveMode) {
    if (!notify || finish) throw Error('save_unavailable');
    const payload =
      mode + ':' + (new Uint8Array(data) as Uint8Array & { toBase64(): string }).toBase64();
    const send = notify;
    notify = undefined;
    try {
      return await new Promise<string>((resolve) => {
        finish = resolve;
        send(payload);
      });
    } finally {
      finish = undefined;
    }
  }
  return requestCopy;
}

export function slideSaveControl(
  tools: HTMLElement,
  button: (
    name: string,
    label: string,
    action: () => unknown,
    parent: HTMLElement,
  ) => HTMLButtonElement,
  persist: (mode: SlideSaveMode) => Promise<void>,
) {
  const cn = zh();
  const label = element(tools, 'div', 'deck-copy');
  const status = element(label, 'span');
  const group = control<HTMLDivElement>(label, 'group');
  group.classList.add('deck-save-group');
  group.setAttribute('aria-label', cn ? '保存选项' : 'Save options');
  const primary = button('save-copy', '', () => persist('save'), group);
  const caption = element(primary, 'span', 'deck-save-caption');
  const toggle = button(
    'save-options',
    cn ? '更多保存选项' : 'More save options',
    toggleMenu,
    group,
  );
  const menu = element(tools, 'div', 'deck-save-menu');
  menu.id = 'deck-save-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', cn ? '保存选项' : 'Save options');
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.setAttribute('aria-controls', menu.id);
  const item = button('save-as', cn ? '另存为…' : 'Save as…', () => persist('save-as'), menu);
  item.setAttribute('role', 'menuitem');
  function close() {
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
  }
  function toggleMenu() {
    if (!menu.hidden) return close();
    const rect = toggle.getBoundingClientRect();
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    menu.style.left =
      Math.max(4, Math.min(innerWidth - menu.offsetWidth - 4, rect.right - menu.offsetWidth)) +
      'px';
    menu.style.top = rect.bottom + 5 + 'px';
    item.focus({ preventScroll: true });
  }
  function dismiss(e: Event) {
    if (e.target instanceof Node && !menu.contains(e.target) && !toggle.contains(e.target)) close();
  }
  close();
  label.hidden = true;
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  window.addEventListener('pointerdown', dismiss, options);
  window.addEventListener('focusin', dismiss, options);
  window.addEventListener('blur', close, { signal: events.signal });
  window.addEventListener('resize', close, options);
  return {
    label,
    primary,
    group,
    close,
    dispose: () => events.abort(),
    key(e: KeyboardEvent) {
      if (e.key === 'Escape' && !menu.hidden) {
        e.preventDefault();
        close();
        toggle.focus({ preventScroll: true });
        return true;
      }
      if (e.target === toggle && e.key === 'ArrowDown') {
        e.preventDefault();
        if (menu.hidden) toggleMenu();
        return true;
      }
      return (
        (e.target === item || e.target === toggle || e.target === primary) &&
        ['Enter', ' ', 'Tab', 'ArrowUp', 'ArrowDown'].includes(e.key)
      );
    },
    update(dirty: boolean, original: boolean, name: string) {
      label.hidden = !name && !dirty;
      label.toggleAttribute('data-dirty', dirty);
      status.textContent = dirty ? (cn ? '已编辑' : 'Edited') : name;
      label.title = dirty ? [name, status.textContent].filter(Boolean).join(' · ') : name;
      group.hidden = !dirty;
      if (!dirty) close();
      updateSlideSaveButton(primary, caption, original, name);
    },
  };
}
