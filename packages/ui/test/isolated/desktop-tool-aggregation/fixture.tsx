import { expect } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import type { Message } from '../../../src/desktop/types';

// Radix chooses its layout-effect implementation at module initialization.
// Importing it as SSR would leave that hook permanently disabled after JSDOM
// is installed, hiding real disclosure lifecycle behavior from these DOM tests.
const bootstrap = new JSDOM('<!doctype html>');
export const bootstrapGlobals = (['window', 'document'] as const).map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);
Object.defineProperty(globalThis, 'window', {
  value: bootstrap.window,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'document', {
  value: bootstrap.window.document,
  configurable: true,
  writable: true,
});
const { Conversation } = await import('../../../src/desktop/Conversation');
export const { DesktopDiagnosticsProvider } = await import('../../../src/desktop/diagnostics');
export const {
  completedToolActions,
  completedToolSummary,
  toolIcon,
  toolTraceTitle,
  ToolActivity,
  ToolRow,
} = await import('../../../src/desktop/ToolActivity');
bootstrap.window.close();

export const tool = (id: string, status: NonNullable<Message['status']> = 'queued'): Message => ({
  id: `tool:${id}`,
  turnId: 'run',
  role: 'tool',
  toolName: 'read_file',
  target: `${id}.ts`,
  presentation: 'exploration',
  presentationGroupId: `batch:${id}`,
  text: '',
  status,
  settled: ['completed', 'failed'].includes(status),
});

export async function withConversation(
  inspect: (fixture: {
    host: HTMLElement;
    render: (messages: Message[]) => Promise<void>;
    click: (element: Element) => Promise<void>;
  }) => Promise<void>,
  extra: Partial<ComponentProps<typeof Conversation>> = {},
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const keys = [
    'window',
    'document',
    'navigator',
    'IS_REACT_ACT_ENVIRONMENT',
    'getComputedStyle',
    'HTMLElement',
    'ResizeObserver',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ] as const;
  const previous = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    HTMLElement: dom.window.HTMLElement,
    ResizeObserver: ResizeObserverStub,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  }))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  try {
    await inspect({
      host,
      render: (messages) =>
        act(async () => {
          root.render(
            <Conversation
              messages={messages}
              loading={false}
              selected
              connected
              turnActivity={{ turnId: 'run', status: 'running' }}
              saveReading={() => {}}
              renderToolActivity={(group, state) => (
                <ToolActivity
                  messages={group}
                  {...state}
                  renderChildren={(_, open) =>
                    group.length === 1 && !group[0]!.toolName && open ? (
                      <pre key={group[0]!.id}>ORIGINAL_TOOL_RECORD</pre>
                    ) : null
                  }
                />
              )}
              {...extra}
            />,
          );
        }),
      click: (element) =>
        act(async () => {
          element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
        }),
    });
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

export function summary(host: HTMLElement) {
  const button = host.querySelector<HTMLButtonElement>('.tool-activity-summary[aria-expanded]');
  expect(button).not.toBeNull();
  return button!;
}
