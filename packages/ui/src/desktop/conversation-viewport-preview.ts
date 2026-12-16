import { displayText } from './i18n';

const MAX_ROWS = 24;
const MAX_NODES = 768;
const MAX_BYTES = 128 * 1024;
const ELEMENTS = new Set(
  'div section article header footer p span a strong em b i s del mark small time h1 h2 h3 h4 h5 h6 ul ol li dl dt dd pre code table caption thead tbody tfoot tr td th blockquote hr br sub sup'.split(
    ' ',
  ),
);
const DRAWING = 'http://www.w3.org/2000/svg';
const ICON_ELEMENTS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'line',
  'ellipse',
  'rect',
  'polyline',
  'polygon',
]);
const ICON_ATTRIBUTES = [
  'viewBox',
  'width',
  'height',
  'd',
  'fill',
  'fill-rule',
  'clip-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'points',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'r',
  'rx',
  'ry',
  'cx',
  'cy',
  'transform',
];
const TOOL_PARTS =
  '.agent-turn-summary,.conversation-trace-trigger,.conversation-trace-summary,.tool-activity-summary,.tool-activity-content';
const VISIBLE_CHROME =
  '.agent-turn-status-label,.agent-turn-chevron,.conversation-trace-chevron,.trace-icon,.tool-activity-marker-icon,.shell-result';
const OMIT =
  '.message-status,.message-label,[role="status"],[role="alert"],[hidden],[aria-hidden="true"]';

export type ConversationViewportPreview = {
  container: HTMLDivElement;
  width: number;
  height: number;
  nodes: number;
  bytes: number;
};

export function conversationViewportSurface(element: HTMLElement) {
  return element.closest('.history-panel,.session-tab-child');
}

/** Recreate the visible, already rendered rows as text and passive decorations. */
export function captureConversationViewportPreview(
  host: HTMLElement,
): ConversationViewportPreview | undefined {
  const viewport = host.querySelector<HTMLElement>('.conversation-viewport[data-warm-preview]');
  const column = viewport?.querySelector<HTMLElement>('.reading-column');
  if (!viewport || !column || !viewport.isConnected) return;
  const bounds = viewport.getBoundingClientRect();
  const columnBounds = column.getBoundingClientRect();
  const hostBounds = conversationViewportSurface(host)?.getBoundingClientRect();
  if (!bounds.width || !bounds.height || !columnBounds.width || !hostBounds?.width) return;

  const { ownerDocument: document } = viewport;
  const view = document.defaultView!;
  const container = document.createElement('div');
  container.className = 'conversation-viewport-preview';
  container.setAttribute('role', 'region');
  container.setAttribute('aria-label', displayText('content', 'chatMessages'));
  const body = document.createElement('div');
  body.className = 'reading-column';
  body.style.left = `${columnBounds.left - hostBounds.left}px`;
  body.style.width = `${columnBounds.width}px`;
  container.append(body);
  let bytes = 256;
  let nodes = 2;
  let overflow = false;
  const copy = (
    source: Node,
    target: Element,
    chrome = false,
  ): HTMLElement | SVGElement | undefined => {
    if (overflow) return;
    if (source.nodeType === 3) {
      const value = source.nodeValue ?? '';
      bytes += value.length * 2 + 96;
      if (++nodes > MAX_NODES || bytes > MAX_BYTES) {
        overflow = true;
        return;
      }
      target.append(document.createTextNode(value));
      return;
    }
    if (source.nodeType !== 1) return;
    const element = source as Element;
    const footer = element.classList.contains('message-meta');
    if (footer && Number.parseFloat(view.getComputedStyle(element).opacity) === 0) return;
    const decoration = chrome || footer;
    const icon =
      decoration && element.namespaceURI === DRAWING && ICON_ELEMENTS.has(element.localName);
    const promptToggle = element.matches('button.prompt-markdown-toggle');
    const control = element.localName === 'button' && (promptToggle || decoration);
    if (
      (!icon && !control && !ELEMENTS.has(element.localName)) ||
      (!icon && element.matches(OMIT) && !(decoration && element.matches(VISIBLE_CHROME)))
    )
      return;
    const classes = element.getAttribute('class');
    bytes += (classes?.length ?? 0) * 2 + 96;
    if (++nodes > MAX_NODES || bytes > MAX_BYTES) {
      overflow = true;
      return;
    }
    const child = icon
      ? document.createElementNS(DRAWING, element.localName)
      : document.createElement(control ? 'span' : element.localName);
    if (classes) child.setAttribute('class', classes);
    if (icon) {
      for (const name of ICON_ATTRIBUTES) {
        const value = element.getAttribute(name);
        if (value === null || value.toLowerCase().includes('url(')) continue;
        bytes += (name.length + value.length) * 2;
        if (bytes > MAX_BYTES) {
          overflow = true;
          return;
        }
        child.setAttribute(name, value);
      }
      if (element.localName === 'svg') child.setAttribute('aria-hidden', 'true');
    }
    if (control) {
      child.setAttribute('data-preview-control', '');
      if (element.getAttribute('aria-expanded') === 'true')
        child.setAttribute('aria-expanded', 'true');
      if (element.hasAttribute('data-message-fork')) child.setAttribute('data-message-fork', '');
    }
    if (promptToggle) child.setAttribute('aria-hidden', 'true');
    if (footer) {
      child.setAttribute('data-default-visible', '');
      const rect = element.getBoundingClientRect();
      const message = element.parentElement?.getBoundingClientRect();
      child.style.width = `${rect.width}px`;
      if (message) {
        child.style.top = `${rect.top - message.top}px`;
        child.style.left = `${rect.left - message.left}px`;
        child.style.right = 'auto';
        child.style.margin = '0';
      }
    }
    if (element.matches('.message.assistant[data-final-reply]'))
      child.setAttribute('data-final-reply', element.getAttribute('data-final-reply')!);
    if (element.classList.contains('user-message-body')) {
      child.style.width = `${element.getBoundingClientRect().width}px`;
      child.style.maxWidth = 'none';
      child.style.boxSizing = 'border-box';
    }
    if (element.matches('.prompt-markdown[data-expanded]')) child.setAttribute('data-expanded', '');
    if (element instanceof view.HTMLElement) {
      const lineTrim = element.style.getPropertyValue('--prompt-line-trim');
      if (lineTrim && element.classList.contains('prompt-markdown-viewport'))
        child.style.setProperty('--prompt-line-trim', lineTrim);
    }
    if (element.classList.contains('typeset-chat') && element.childElementCount > MAX_ROWS) {
      // A growing reply can span many screens. Keep its visible blocks at their
      // measured offsets so the passive viewport does not need the entire reply.
      const geometry = element.getBoundingClientRect();
      child.style.position = 'relative';
      child.style.height = `${geometry.height}px`;
      const blocks = element.children;
      let index = firstVisible(blocks, bounds.top);
      for (; index < blocks.length && !overflow; index++) {
        const block = blocks[index]!;
        const position = block.getBoundingClientRect();
        if (position.top >= bounds.bottom) break;
        const cloned = copy(block, child, decoration);
        if (!cloned) continue;
        cloned.style.position = 'absolute';
        cloned.style.margin = '0';
        cloned.style.top = `${position.top - geometry.top}px`;
        cloned.style.left = `${position.left - geometry.left}px`;
        cloned.style.width = `${position.width}px`;
      }
    } else {
      for (const descendant of element.childNodes) copy(descendant, child, decoration);
    }
    target.append(child);
    return child;
  };

  const rows = column.children;
  let count = 0;
  for (let index = firstVisible(rows, bounds.top); index < rows.length; index++) {
    const source = rows[index]!;
    const rect = source.getBoundingClientRect();
    if (rect.top >= bounds.bottom) break;
    if (!source.matches('[data-conversation-layout-row]')) continue;
    for (const part of source.querySelectorAll(`.message.user,.message.assistant,${TOOL_PARTS}`)) {
      const tool = part.matches(TOOL_PARTS);
      const details = part.closest('.tool-activity-content');
      if (details && details !== part) continue;
      const position = part.getBoundingClientRect();
      if (!position.height || position.bottom <= bounds.top || position.top >= bounds.bottom)
        continue;
      if (++count > MAX_ROWS || overflow) return;
      const row = document.createElement('div');
      row.className = tool
        ? 'conversation-viewport-preview-row conversation-viewport-preview-tool'
        : 'conversation-viewport-preview-row message-group';
      row.style.top = `${position.top - hostBounds.top}px`;
      row.style.left = `${position.left - columnBounds.left}px`;
      row.style.width = `${position.width}px`;
      bytes += 96;
      nodes++;
      const cloned = copy(part, row, tool);
      if (tool && cloned instanceof view.HTMLElement) {
        const style = view.getComputedStyle(part);
        cloned.style.width = `${position.width}px`;
        cloned.style.height = `${position.height}px`;
        cloned.style.minWidth = '0';
        cloned.style.minHeight = '0';
        cloned.style.boxSizing = 'border-box';
        cloned.style.padding = style.padding;
        cloned.style.gap = style.gap;
      }
      if (row.textContent?.trim()) body.append(row);
    }
  }
  if (overflow || !body.childElementCount) return;
  return { container, width: hostBounds.width, height: hostBounds.height, bytes, nodes };
}

function firstVisible(rows: HTMLCollection, top: number) {
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (rows[middle]!.getBoundingClientRect().bottom <= top) start = middle + 1;
    else end = middle;
  }
  return start;
}
