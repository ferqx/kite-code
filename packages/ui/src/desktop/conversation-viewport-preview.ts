const MAX_ROWS = 24;
const MAX_NODES = 768;
const MAX_BYTES = 128 * 1024;
const ELEMENTS = new Set(
  'div section article header p span a strong em b i s del mark small time h1 h2 h3 h4 h5 h6 ul ol li dl dt dd pre code table caption thead tbody tfoot tr td th blockquote hr br sub sup'.split(
    ' ',
  ),
);
const OMIT =
  '.message-meta,.message-status,.message-label,.tool-activity,[role="status"],[role="alert"],[hidden],[aria-hidden="true"]';

export type ConversationViewportPreview = {
  container: HTMLDivElement;
  width: number;
  height: number;
  nodes: number;
  bytes: number;
};

/** Recreate the visible, already rendered text without copying handlers, URLs or controls. */
export function captureConversationViewportPreview(
  host: HTMLElement,
): ConversationViewportPreview | undefined {
  const viewport = host.querySelector<HTMLElement>('.conversation-viewport[data-warm-preview]');
  const column = viewport?.querySelector<HTMLElement>('.reading-column');
  if (!viewport || !column || !viewport.isConnected) return;
  const bounds = viewport.getBoundingClientRect();
  const columnBounds = column.getBoundingClientRect();
  const hostBounds = host.closest('.history-panel')?.getBoundingClientRect();
  if (!bounds.width || !bounds.height || !columnBounds.width || !hostBounds?.width) return;

  const { ownerDocument: document } = viewport;
  const container = document.createElement('div');
  container.className = 'conversation-viewport-preview';
  container.setAttribute('role', 'region');
  container.setAttribute('aria-label', '会话消息');
  const body = document.createElement('div');
  body.className = 'reading-column';
  body.style.left = `${columnBounds.left - hostBounds.left}px`;
  body.style.width = `${columnBounds.width}px`;
  container.append(body);
  let bytes = 256;
  let nodes = 2;
  let overflow = false;
  const copy = (source: Node, target: HTMLElement) => {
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
    if (!ELEMENTS.has(element.localName) || element.matches(OMIT)) return;
    const classes = element.getAttribute('class');
    bytes += (classes?.length ?? 0) * 2 + 96;
    if (++nodes > MAX_NODES || bytes > MAX_BYTES) {
      overflow = true;
      return;
    }
    const child = document.createElement(element.localName);
    if (classes) child.className = classes;
    for (const descendant of element.childNodes) copy(descendant, child);
    target.append(child);
  };

  const rows = column.children;
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (rows[middle]!.getBoundingClientRect().bottom <= bounds.top) start = middle + 1;
    else end = middle;
  }
  let count = 0;
  for (let index = start; index < rows.length; index++) {
    const source = rows[index]!;
    const rect = source.getBoundingClientRect();
    if (rect.top >= bounds.bottom) break;
    if (!source.matches('[data-conversation-layout-row]')) continue;
    for (const message of source.querySelectorAll('.message.user,.message.assistant')) {
      const position = message.getBoundingClientRect();
      if (!position.height || position.bottom <= bounds.top || position.top >= bounds.bottom)
        continue;
      if (++count > MAX_ROWS || overflow) return;
      const row = document.createElement('div');
      row.className = 'conversation-viewport-preview-row message-group';
      row.style.top = `${position.top - hostBounds.top}px`;
      row.style.left = `${position.left - columnBounds.left}px`;
      row.style.width = `${position.width}px`;
      bytes += 96;
      nodes++;
      copy(message, row);
      if (row.textContent?.trim()) body.append(row);
    }
  }
  if (overflow || !body.childElementCount) return;
  return { container, width: hostBounds.width, height: hostBounds.height, bytes, nodes };
}
