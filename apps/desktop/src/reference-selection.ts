import type { ReferenceSource } from './content-references';

export type QuoteSource = Extract<ReferenceSource, { kind: 'message' }>;
const articleSelector =
  'article.message:is(.user,.assistant):not(.responding,.sending,.failed,.unknown)[data-message-id]';
const excluded =
  'button:not(.file-link),footer,.message-meta,.delivery-status,.prompt-markdown-controls,[hidden],[aria-hidden="true"],.reference-history,textarea,input,[contenteditable=true]';
function textRuns(article: Element) {
  const walker = document.createTreeWalker(article, document.defaultView!.NodeFilter.SHOW_TEXT);
  const runs: { node: Text; at: number }[] = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent?.closest('.typeset-chat,.prompt-markdown-viewport') || parent.closest(excluded))
      continue;
    runs.push({ node: node as Text, at: text.length });
    text += node.textContent ?? '';
  }
  return { runs, text };
}
export function captureQuote(
  viewport: Element,
  selection: Selection | null,
): { source: QuoteSource; range: Range } | undefined {
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0).cloneRange();
  const first = range.startContainer;
  const article = (
    first.nodeType === 1 ? (first as Element) : first.parentElement
  )?.closest<HTMLElement>(articleSelector);
  if (!article?.dataset.messageId || !viewport.contains(article)) return;
  // Chromium can end a triple-click at offset zero of the following paragraph,
  // including the first paragraph in the next message. Never extend into its text.
  if (!article.contains(range.endContainer) && range.endOffset !== 0) return;
  const { runs, text } = textRuns(article);
  if (first.nodeType === 1) {
    const run = runs.find(({ node }) => range.intersectsNode(node) && node.data.trim());
    if (!run) return;
    range.setStart(run.node, 0);
  }
  if (range.endContainer.nodeType === 1 || range.endOffset === 0) {
    let index = runs.length - 1;
    while (index >= 0) {
      const { node } = runs[index]!;
      if (node !== range.endContainer && range.intersectsNode(node) && node.data.trim()) break;
      index--;
    }
    const run = runs[index];
    if (!run) return;
    range.setEnd(run.node, run.node.length);
  }
  const a = runs.find((r) => r.node === range.startContainer),
    b = runs.find((r) => r.node === range.endContainer);
  if (!a || !b) return;
  const start = a.at + range.startOffset,
    end = b.at + range.endOffset;
  const quote = selection.toString().replace(/[\r\n]+$/u, '');
  if (
    end <= start ||
    !quote.trim() ||
    quote.replace(/\s/g, '') !== text.slice(start, end).replace(/\s/g, '')
  )
    return;
  return {
    range,
    source: {
      kind: 'message',
      messageId: article.dataset.messageId,
      start,
      end,
      quote,
      before: text.slice(Math.max(0, start - 32), start),
      after: text.slice(end, end + 32),
    },
  };
}
export function resolveQuote(viewport: Element, source: QuoteSource) {
  const article = Array.from(viewport.querySelectorAll<HTMLElement>(articleSelector)).find(
    (row) => row.dataset.messageId === source.messageId,
  );
  if (!article) return;
  const { runs, text } = textRuns(article);
  const { start, end, before, after } = source;
  if (text.slice(Math.max(0, start - 32), start) !== before || text.slice(end, end + 32) !== after)
    return;
  const a = runs.find((r) => r.at + r.node.length > start),
    b = runs.find((r) => r.at + r.node.length >= end);
  if (!a || !b) return;
  const range = document.createRange();
  range.setStart(a.node, start - a.at);
  range.setEnd(b.node, end - b.at);
  return range.toString().replace(/\s/g, '') === source.quote.replace(/\s/g, '')
    ? range
    : undefined;
}

// Leave the native selection intact for copying. Clip only the painted ranges,
// so a partial selection doesn't move the badge or hide the rest of a quote.
export function quoteHighlightRanges(ranges: Range[], selection: Selection | null) {
  if (!selection?.rangeCount || selection.isCollapsed) return ranges;
  const selected = selection.getRangeAt(0);
  return ranges.flatMap((range) => {
    const start = selected.comparePoint(range.startContainer, range.startOffset);
    const end = selected.comparePoint(range.endContainer, range.endOffset);
    if (start > 0 || end < 0) return [range];

    const parts: Range[] = [];
    if (start < 0) {
      const before = range.cloneRange();
      before.setEnd(selected.startContainer, selected.startOffset);
      parts.push(before);
    }
    if (end > 0) {
      const after = range.cloneRange();
      after.setStart(selected.endContainer, selected.endOffset);
      parts.push(after);
    }
    return parts;
  });
}
