import { expect } from 'bun:test';
import type { Message } from '@kite-ai/client';
import type { Message as DesktopMessage } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeRunFact, NativeToolMessageFact } from '../../../src/tool-messages-bridge';
import { prepareDesktopDom } from '../../native-page-dom.fixture';

export function fixture() {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const layout = prepareDesktopDom(dom),
    previous = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  return {
    dom,
    host,
    root,
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      layout();
      Object.assign(globalThis, previous);
    },
  };
}
/** Observe paint ranges while keeping each paragraph one continuous text node. */
export function streamingReveals(dom: JSDOM) {
  const reveals: string[] = [];
  const pending: { text: string; node: Text; offset: number }[] = [];
  let seen = new WeakMap<Text, Set<number>>();
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  class TextHighlight extends Set<AbstractRange> {
    override add(range: AbstractRange) {
      const node = range.startContainer as Text;
      expect(range.endContainer).toBe(node);
      let offsets = seen.get(node);
      if (!offsets) {
        offsets = new Set();
        seen.set(node, offsets);
      }
      if (!pending.length)
        queueMicrotask(() => {
          pending.sort((a, b) =>
            a.node === b.node
              ? a.offset - b.offset
              : a.node.compareDocumentPosition(b.node) & 4
                ? -1
                : 1,
          );
          reveals.push(...pending.splice(0).map(({ text }) => text));
        });
      for (const part of graphemes.segment(node.data.slice(range.startOffset, range.endOffset))) {
        const offset = range.startOffset + part.index;
        if (offsets.has(offset)) continue;
        offsets.add(offset);
        pending.push({ node, text: part.segment, offset });
      }
      return super.add(range);
    }
  }
  const highlights = new Map<string, TextHighlight>();
  const deleteHighlight = highlights.delete.bind(highlights);
  highlights.delete = (name) => {
    const result = deleteHighlight(name);
    if (!highlights.size) seen = new WeakMap();
    return result;
  };
  Object.defineProperty(dom.window, 'Highlight', { value: TextHighlight, configurable: true });
  Object.defineProperty(dom.window, 'CSS', {
    value: { highlights, registerProperty() {} },
    configurable: true,
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'animate', {
    configurable: true,
    value() {
      return { cancel() {}, onfinish: null, oncancel: null };
    },
  });
  return reveals;
}
export const run = (id = 'r', sessionId = 's'): NativeRunFact => ({
  id,
  sessionId,
  originStoreId: 'store',
  status: 'completed',
  isActive: false,
  createdAt: 1000,
  finishedAt: 3000,
  reason: null,
});
export const message = (
  id: string,
  role: Message['role'],
  seq: string,
  content: string,
): Message => ({
  id,
  role,
  seq,
  content,
  sessionId: 's',
  runId: 'r',
  status: 'complete',
});
export const tool = (id: string): NativeToolMessageFact => ({
  messageId: id,
  executionId: `e-${id}`,
  definitionId: 'files.read',
  definitionVersion: '3',
  status: 'succeeded',
  resultRevision: '1',
  target: `${id}.txt`,
});

export function messageBodyText(element: Element) {
  const body = element.cloneNode(true) as Element;
  for (const metadata of body.querySelectorAll('.message-meta')) metadata.remove();
  return body.textContent;
}

export const agentResultMessage = (
  id: string,
  seq: string,
  content: string,
  overrides: Partial<NonNullable<DesktopMessage['agentResult']>> = {},
): Message & { agentResult: NonNullable<DesktopMessage['agentResult']> } => ({
  ...message(id, 'system', seq, content),
  agentResult: {
    sourceId: id,
    executionId: `carrier-${id}`,
    resultRevision: '1',
    childSessionId: `child-${id}`,
    childRunId: `child-run-${id}`,
    name: `协作者 ${id}`,
    outcome: 'succeeded',
    contentComplete: true,
    ...overrides,
  },
});
