import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Conversation } from '../../src/desktop/Conversation';
import type { Message } from '../../src/desktop/types';

export function traceHeadings(root: ParentNode) {
  return [...root.querySelectorAll('.conversation-trace')].map(
    (trace) => trace.querySelector<HTMLElement>('[data-trace-line]')!,
  );
}

export async function withConversationRoot(
  check: (host: HTMLElement, root: ReturnType<typeof createRoot>) => Promise<void>,
) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  };
  const originals = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, globals);
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  try {
    await check(host, root);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

export const user = (id: string): Message => ({ id, role: 'user', text: id, settled: true });
export const thinking = (turnId: string): Message => ({
  id: `thinking:${turnId}`,
  turnId,
  role: 'thinking',
  text: 'PRIVATE REASONING',
  settled: false,
});
export const terminal = (
  turnId: string,
  status: NonNullable<Message['turnTerminalStatus']>,
): Message => ({
  id: `terminal:${turnId}`,
  turnId,
  role: 'system',
  systemKind: 'turn_terminal',
  text: '',
  settled: true,
  turnTerminalStatus: status,
});
export const agentOpening: Message = {
  id: 'accepted-result',
  turnId: 'summary',
  turnContinuationOf: 'run',
  agentReportContinuation: true,
  agentResultOpening: true,
  systemKind: 'agent_result',
  role: 'system',
  text: '',
  settled: true,
  agentResult: {
    sourceId: 'accepted-result',
    executionId: 'amount-dispatch',
    childSessionId: 'amount-session',
    childRunId: 'amount-run',
    resultRevision: '1',
    name: '退款金额核对',
    outcome: 'succeeded',
    contentComplete: true,
  },
};
export function render(messages: Message[], host = false, running = false) {
  const calls: string[] = [];
  const html = renderToStaticMarkup(
    <Conversation
      messages={messages}
      loading={false}
      selected
      connected
      saveReading={() => {}}
      turnActivity={running ? { turnId: 'run', status: 'running' } : undefined}
      renderMessage={
        host
          ? (message) => {
              calls.push(message.id);
              return message.text;
            }
          : undefined
      }
    />,
  );
  return { calls, html, document: new JSDOM(html).window.document };
}
