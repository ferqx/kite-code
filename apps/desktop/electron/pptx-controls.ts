export const element = <T extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: T,
  cls = '',
) => {
  const node = document.createElement(tag);
  node.className = cls;
  parent.append(node);
  return node;
};
export const zh = () => document.documentElement.lang.startsWith('zh');

export function updateSlideSaveButton(
  button: HTMLButtonElement,
  caption: HTMLElement,
  original: boolean,
  name: string,
) {
  const cn = zh();
  caption.textContent = cn ? '保存' : 'Save';
  button.disabled = !original && !name;
  button.title = original
    ? cn
      ? '保存到原文件'
      : 'Save to original'
    : name
      ? (cn ? '保存到副本 ' : 'Save to copy ') + name
      : cn
        ? '未关联可写原件，请从保存菜单选择「另存为」。'
        : 'No writable original is linked. Choose Save as from the save menu.';
  button.setAttribute('aria-label', caption.textContent);
  button.setAttribute('aria-description', button.title);
}

declare const KITE_PPTX_CONTROLS: Record<string, string>;
const templates = new Map<string, HTMLElement>();
export function control<T extends HTMLElement>(parent: HTMLElement, key: string) {
  let node = templates.get(key);
  if (!node) {
    // Only build-time output of the shared UI components is parsed here.
    const source = new DOMParser().parseFromString(KITE_PPTX_CONTROLS[key]!, 'text/html');
    node = source.body.firstElementChild as HTMLElement;
    templates.set(key, node);
  }
  const copy = document.importNode(node, true) as T;
  parent.append(copy);
  return copy;
}
export function actionControl(parent: HTMLElement, name: string, label: string) {
  const b = control<HTMLButtonElement>(
    parent,
    Object.hasOwn(KITE_PPTX_CONTROLS, name) ? name : 'action',
  );
  const caption = b.querySelector('.button-label');
  if (caption) caption.textContent = label;
  else {
    b.title = label;
    b.setAttribute('aria-label', label);
  }
  b.dataset.action = name;
  return b;
}
