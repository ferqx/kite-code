import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ConversationActivityContext,
  useConversationReadActive,
} from '../../src/conversation-activity';
import type { Conversation as ConversationType } from '../../src/desktop/Conversation';
import { ConversationCache } from '../../src/desktop/ConversationCache';
import type { Message } from '../../src/desktop/types';
import { controlCacheAccounting } from '../conversation-cache-accounting.fixture';
import { desktopStyles } from '../desktop-styles.fixture';

type Props = ComponentProps<typeof ConversationType>;
let Conversation: typeof ConversationType;
const smallHistory = (): Message[] =>
  Array.from({ length: 20 }, (_, index) => [
    { id: `user-${index}`, role: 'user' as const, text: `Question ${index}`, settled: true },
    {
      id: `reply-${index}`,
      role: 'assistant' as const,
      turnId: `run-${index}`,
      finalReply: true,
      text: `Reply ${index}`,
      settled: true,
    },
  ]).flat();

async function fixture(messages = smallHistory(), customBodies = true, cached = false) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const keys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'MutationObserver',
    'getComputedStyle',
    'ResizeObserver',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const original = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  const requestFrame = (callback: FrameRequestCallback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  };
  const cancelFrame = (id: number) => {
    frames.delete(id);
  };
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(dom.window, {
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    ResizeObserver: ResizeObserverStub,
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Conversation ??= (await import('../../src/desktop/Conversation')).Conversation;
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const accounting = cached ? controlCacheAccounting(dom.window) : undefined;
  const calls: string[] = [];
  const clicks: string[] = [];
  function Gate({ message, prefix = '' }: { message: Message; prefix?: string }) {
    const readActive = useConversationReadActive();
    return (
      <button
        type="button"
        data-host-message={message.id}
        disabled={!readActive}
        onClick={() => {
          if (readActive) clicks.push(message.id);
        }}
      >
        {prefix}
        {message.text}
      </button>
    );
  }
  const renderMessage = (message: Message) => {
    calls.push(message.id);
    return <Gate message={message} />;
  };
  const props: Props = {
    messages,
    loading: false,
    selected: true,
    connected: true,
    saveReading() {},
    ...(customBodies ? { renderMessage } : {}),
  };
  let resume = 0;
  let readActive = false;
  let cacheId = 'a';
  let cacheLoading = false;
  return {
    host,
    dom,
    calls,
    clicks,
    Gate,
    async render(
      update: Partial<Props> & {
        resume?: number;
        readActive?: boolean;
        cacheId?: string;
        cacheLoading?: boolean;
      } = {},
    ) {
      const {
        resume: nextResume,
        readActive: nextReadActive,
        cacheId: nextCacheId,
        cacheLoading: nextCacheLoading,
        ...updates
      } = update;
      if (nextResume !== undefined) resume = nextResume;
      if (nextReadActive !== undefined) readActive = nextReadActive;
      if (nextCacheId !== undefined) cacheId = nextCacheId;
      if (nextCacheLoading !== undefined) cacheLoading = nextCacheLoading;
      Object.assign(props, updates);
      await act(async () =>
        root.render(
          cached ? (
            <ConversationCache
              identity={cacheId}
              loading={cacheLoading}
              visible
              cache={{ scope: 'presentation-test', revision: '1', readActive }}
            >
              <Conversation key={cacheId} {...props} />
            </ConversationCache>
          ) : (
            <ConversationActivityContext value={{ resume, readActive }}>
              <Conversation {...props} />
            </ConversationActivityContext>
          ),
        ),
      );
      if (accounting) await act(async () => accounting.flush());
    },
    async close() {
      await act(async () => root.unmount());
      accounting?.restore();
      dom.window.close();
      for (const [key, descriptor] of original) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('closed history resumes and updates leaf read admission without reprojecting its host messages', async () => {
  const f = await fixture();
  try {
    await f.render();
    expect(f.calls).toHaveLength(40);
    const viewport = f.host.querySelector<HTMLElement>('.conversation-viewport')!;
    const message = f.host.querySelector<HTMLButtonElement>('[data-host-message="reply-0"]')!;
    Object.defineProperties(viewport, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 100 },
    });
    viewport.scrollTop = 210;
    await act(async () =>
      viewport.dispatchEvent(new f.dom.window.Event('scroll', { bubbles: true })),
    );
    expect(f.calls).toHaveLength(40);
    viewport.scrollTop = 0;
    await f.render({ resume: 1 });
    expect(f.calls).toHaveLength(40);
    expect(viewport.scrollTop).toBe(210);
    expect(f.host.querySelector('[data-host-message="reply-0"]')).toBe(message);
    expect(message.disabled).toBe(true);
    await act(async () => message.click());
    expect(f.clicks).toEqual([]);
    await f.render({ readActive: true });
    expect(f.calls).toHaveLength(40);
    expect(message.disabled).toBe(false);
    await act(async () => message.click());
    expect(f.clicks).toEqual(['reply-0']);
    await f.render({ readActive: false, resume: 2 });
    expect(f.calls).toHaveLength(40);
    expect(message.disabled).toBe(true);
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
  } finally {
    await f.close();
  }
});

for (const [initiallyOpen, preserveReadingAnchor] of [
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const) {
  test(`${initiallyOpen ? 'initial' : 'newly added'} default-open processes restore on the same cached DOM without reprojecting stable resumes (preserve anchor: ${preserveReadingAnchor})`, async () => {
    const initial: Message[] = [
      ...(preserveReadingAnchor
        ? Array.from(
            { length: 220 },
            (_, index): Message => ({
              id: `history-${index}`,
              role: 'user',
              text: `Earlier question ${index}`,
              settled: true,
            }),
          )
        : []),
      { id: 'user', role: 'user', text: 'Question', settled: true },
    ];
    const messages: Message[] = [
      ...initial,
      {
        id: 'tool:read',
        turnId: 'run',
        role: 'tool',
        toolName: 'files.read',
        text: 'Tool',
        settled: false,
      },
    ];
    const turnActivity: Props['turnActivity'] = { turnId: 'run', status: 'running' };
    let toolCalls = 0;
    const renderToolActivity: Props['renderToolActivity'] = () => {
      toolCalls++;
      return <div data-host-tools="">Live tool body</div>;
    };
    const f = await fixture(initiallyOpen ? messages : initial, false, true);
    const leave = () =>
      f.render({ cacheId: 'b', cacheLoading: false, messages: [], turnActivity: undefined });
    const resume = () => f.render({ cacheId: 'a', cacheLoading: true, readActive: false });
    const refresh = () =>
      f.render({ cacheLoading: false, readActive: true, messages, turnActivity });
    try {
      await f.render({
        preserveReadingAnchor,
        renderToolActivity,
        turnActivity: initiallyOpen ? turnActivity : undefined,
      });
      if (preserveReadingAnchor) {
        const viewport = f.host.querySelector('.conversation-viewport')!;
        await act(async () => {
          viewport.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }),
          );
        });
        expect(f.host.querySelectorAll('[data-conversation-entry-key]').length).toBeGreaterThan(
          220,
        );
        expect(f.host.textContent).toContain('Earlier question 0');
      }
      if (!initiallyOpen) await f.render({ messages, turnActivity });
      const process = f.host.querySelector('.agent-turn-process')!;
      const summary = process.querySelector<HTMLElement>('.agent-turn-summary')!;
      expect(process.getAttribute('data-state')).toBe('open');
      expect(summary.tagName).toBe('DIV');
      expect(summary.getAttribute('aria-expanded')).toBeNull();
      expect(process.hasAttribute('data-restored-expanded')).toBe(initiallyOpen);
      // The first render can add its own marker; settle that signature before
      // measuring whether an already-restored projection is reused.
      if (initiallyOpen) await f.render();
      await leave();
      expect(process.isConnected).toBe(false);
      const beforeResume = toolCalls;
      await resume();
      expect(f.host.querySelector('.agent-turn-process')).toBe(process);
      expect(process.getAttribute('data-restored-expanded')).toBe('true');
      expect(process.getAttribute('data-state')).toBe('open');
      expect(toolCalls).toBe(beforeResume + (initiallyOpen ? 0 : 1));
      const restoredCalls = toolCalls;
      for (let index = 0; index < 2; index++) {
        await leave();
        await resume();
        expect(f.host.querySelector('.agent-turn-process')).toBe(process);
        expect(process.getAttribute('data-restored-expanded')).toBe('true');
        expect(toolCalls).toBe(restoredCalls);
      }
      await refresh();
      await act(async () => summary.click());
      await f.render();
      expect(process.getAttribute('data-state')).toBe('open');
      expect(summary.getAttribute('aria-expanded')).toBeNull();
      expect(process.hasAttribute('data-restored-expanded')).toBe(true);
      const ongoingCalls = toolCalls;
      await leave();
      await resume();
      expect(process.getAttribute('data-state')).toBe('open');
      expect(process.hasAttribute('data-restored-expanded')).toBe(true);
      expect(toolCalls).toBe(ongoingCalls);
      await f.render({
        cacheLoading: false,
        readActive: true,
        messages: messages.map((message) => ({ ...message, settled: true })),
        turnActivity: { turnId: 'run', status: 'completed' },
      });
      const finished = f.host.querySelector('.agent-turn-process')!;
      const toggle = finished.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
      expect(finished).not.toBe(process);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      await act(async () => toggle.click());
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(finished.hasAttribute('data-restored-expanded')).toBe(false);
    } finally {
      await f.close();
    }
  });
}

test('changed message bytes, host renderers and current Turn facts replace the projected content', async () => {
  const messages = smallHistory();
  const f = await fixture(messages);
  try {
    await f.render();
    const original = f.host.querySelector('[data-host-message="reply-0"]');
    const changed = messages.map((message) =>
      message.id === 'reply-0' ? { ...message, text: 'Changed saved reply' } : message,
    );
    await f.render({ messages: changed });
    expect(f.calls).toHaveLength(80);
    expect(f.host.textContent).toContain('Changed saved reply');
    expect(f.host.querySelector('[data-host-message="reply-0"]')).toBe(original);
    const replacementCalls: string[] = [];
    const replacement: Props['renderMessage'] = (message) => {
      replacementCalls.push(message.id);
      return <f.Gate message={message} prefix="New renderer: " />;
    };
    await f.render({ renderMessage: replacement });
    expect(replacementCalls).toHaveLength(40);
    expect(f.host.textContent).toContain('New renderer: Changed saved reply');
    await f.render({ turnActivity: { turnId: 'run-0', status: 'failed' } });
    expect(replacementCalls).toHaveLength(80);
    expect(f.host.querySelector('.agent-turn-status-label')?.textContent).toBe('用时未知');
    expect(f.host.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe('failed');
  } finally {
    await f.close();
  }
});

test('a new trace step preserves the focused details of the open original tool', async () => {
  const first: Message = {
    id: 'first',
    turnId: 'r',
    role: 'tool',
    text: 'Original output',
    toolName: 'shell_execute',
    status: 'running',
    settled: false,
  };
  const f = await fixture([first], false);
  try {
    await f.render({
      traceTurns: true,
      turnActivity: { turnId: 'r', status: 'running' },
      renderToolActivity: ([item], controls) => (
        <button
          type="button"
          data-tool={item?.id}
          aria-expanded={controls.expanded === true}
          onClick={() => controls.onToggle(!controls.expanded)}
        >
          {item?.text}
        </button>
      ),
    });
    const original = f.host.querySelector<HTMLButtonElement>('[data-tool="first"]')!;
    await act(() => {
      original.focus();
      original.click();
    });
    await f.render({
      messages: [
        first,
        { ...first, id: 'later', text: 'Later output', toolName: 'read_file', settled: true },
      ],
    });
    expect(f.host.querySelector('[data-tool="first"]')).toBe(original);
    expect(f.dom.window.document.activeElement).toBe(original);
    expect(original.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('[data-tool="later"]')?.textContent).toBe('Later output');
    const disclosure = f.host.querySelector('.conversation-trace > .conversation-trace-trigger');
    expect(disclosure).not.toBeNull();
    await f.render({ messages: [first] });
    expect(f.host.querySelector('.conversation-trace > .conversation-trace-trigger')).toBe(
      disclosure,
    );
    expect(f.host.querySelector('[data-tool="first"]')).toBe(original);
    expect(f.dom.window.document.activeElement).toBe(original);
  } finally {
    await f.close();
  }
});

test('completed run timing waits for its own input or visible history', async () => {
  const oldRun = { turnId: 'older-run', settled: true };
  const input: Message = { ...oldRun, id: 'older-input', role: 'user', text: '原任务' };
  const reply: Message = {
    ...oldRun,
    id: 'older-reply',
    role: 'assistant',
    text: '原回复',
    finalReply: true,
  };
  const latest: Message = {
    id: 'latest-reply',
    turnId: 'latest-run',
    role: 'assistant',
    text: '最新回复',
    settled: true,
    finalReply: true,
  };
  const tail: Message[] = [
    latest,
    { ...oldRun, id: 'older-hidden', role: 'assistant', presentation: 'hidden', text: '' },
    {
      ...oldRun,
      id: 'older-timing',
      role: 'system',
      systemKind: 'turn_timing',
      text: '',
      turnStartedAtMs: 1000,
      turnFinishedAtMs: 12000,
    },
    {
      ...oldRun,
      id: 'older-terminal',
      role: 'system',
      systemKind: 'turn_terminal',
      turnTerminalStatus: 'completed',
      text: '',
    },
  ];
  const f = await fixture(tail, false);
  try {
    await f.render({
      traceTurns: true,
      windowHistory: true,
      preserveReadingAnchor: true,
      historyEntryFacts: () => [],
      renderTurnOutputs: ({ turnId }) =>
        turnId === oldRun.turnId ? <div data-saved-output>已保存文件</div> : null,
    });
    const latestReply = f.host.querySelector('[data-message-id="latest-reply"]');
    expect(latestReply).not.toBeNull();
    expect(f.host.textContent).not.toContain('用时 11 秒');
    expect(f.host.querySelectorAll('.conversation-trace-turn')).toHaveLength(1);
    expect(f.host.querySelectorAll('[data-saved-output]')).toHaveLength(1);

    await f.render({ messages: [input, ...tail] });
    expect(f.host.textContent).toMatch(/原任务.*用时 11 秒.*最新回复/s);

    await f.render({ messages: [input, reply, ...tail] });
    expect(f.host.textContent).toMatch(/原任务.*用时 11 秒.*原回复.*最新回复/s);
    expect(f.host.querySelector('[data-message-id="latest-reply"]') === latestReply).toBe(true);
  } finally {
    await f.close();
  }
});

test('an opened historical process publishes all tool shapes together after its structure is known', async () => {
  const turn = { turnId: 'copied-turn', sealedTurn: true as const, settled: true };
  const read: Message = { ...turn, id: 'read', role: 'tool', toolName: 'read_file', text: '' };
  const spawn: Message = {
    ...turn,
    id: 'spawn',
    role: 'tool',
    toolName: 'spawn_agent',
    presentation: 'standalone',
    text: '',
  };
  const reply: Message = {
    ...turn,
    id: 'reply',
    role: 'assistant',
    finalReply: true,
    text: '已读正文',
  };
  const user: Message = { ...turn, id: 'user', role: 'user', text: '原输入' };
  const timing: Message = {
    ...turn,
    id: 'timing',
    role: 'system',
    systemKind: 'turn_timing',
    turnStartedAtMs: 1000,
    turnFinishedAtMs: 3000,
    text: '',
  };
  const f = await fixture([read, reply, timing], false);
  try {
    await f.render({
      traceTurns: true,
      windowHistory: true,
      historyStart: 'unconfirmed',
      preserveReadingAnchor: true,
      renderToolActivity: ([tool]) => <span data-tool-shape={tool!.id} />,
    });
    const disclosure = f.host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
    await act(async () => disclosure.click());
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.textContent).toContain('已读正文');
    expect(f.host.querySelectorAll('[data-tool-shape]')).toHaveLength(0);

    await f.render({
      messages: [user, read, spawn, reply, timing],
      historyStart: 'included',
      pendingTraceToolTurns: new Set([turn.turnId]),
    });
    expect(f.host.querySelectorAll('[data-tool-shape]')).toHaveLength(0);
    await f.render({ pendingTraceToolTurns: undefined });
    const rows = [...f.host.querySelectorAll('[data-tool-shape]')];
    expect(rows.map((node) => node.getAttribute('data-tool-shape'))).toEqual(['read', 'spawn']);
    expect(f.host.querySelector('button.agent-turn-summary')).toBe(disclosure);

    await f.render({ pendingTraceToolTurns: new Set([turn.turnId]) });
    expect([...f.host.querySelectorAll('[data-tool-shape]')]).toEqual(rows);
  } finally {
    await f.close();
  }
});

test('explicit expansion and restoration markers invalidate projection while manual re-opening restores normal animation', async () => {
  const messages: Message[] = [
    { id: 'user', role: 'user', text: 'Question', settled: true },
    {
      id: 'tool:read',
      turnId: 'run',
      role: 'tool',
      toolName: 'files.read',
      text: 'Tool',
      settled: true,
    },
    {
      id: 'reply',
      turnId: 'run',
      role: 'assistant',
      text: 'Reply',
      settled: true,
      finalReply: true,
    },
  ];
  const f = await fixture(messages, false);
  let toolCalls = 0;
  const tools: Props['renderToolActivity'] = (_messages, state) => {
    toolCalls++;
    return (
      <div
        data-host-tools=""
        data-restored={state.restoredExpanded.has(state.activityId) || undefined}
      >
        Tool
      </div>
    );
  };
  try {
    await f.render({ renderToolActivity: tools });
    expect(toolCalls).toBe(0);
    expect(f.host.querySelector('[data-host-tools]')).toBeNull();
    const summary = () => f.host.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
    const process = () => f.host.querySelector('.agent-turn-process')!;
    await act(async () => summary().click());
    expect(toolCalls).toBe(1);
    expect(summary().getAttribute('aria-expanded')).toBe('true');
    expect(process().hasAttribute('data-restored-expanded')).toBe(false);
    await f.render({ resume: 1 });
    expect(toolCalls).toBe(2);
    expect(process().getAttribute('data-restored-expanded')).toBe('true');
    expect(summary().getAttribute('aria-expanded')).toBe('true');
    await act(async () => summary().click());
    const beforeReopen = toolCalls;
    await act(async () => summary().click());
    expect(toolCalls).toBe(beforeReopen + 1);
    expect(process().hasAttribute('data-restored-expanded')).toBe(false);
    const beforeResume = toolCalls;
    await f.render({ resume: 2 });
    expect(toolCalls).toBe(beforeResume + 1);
    expect(process().getAttribute('data-restored-expanded')).toBe('true');
    expect(f.host.querySelector('[data-host-tools]')?.textContent).toBe('Tool');
  } finally {
    await f.close();
  }
});

test('a loading round trip restores an explicitly open process marker and manual scroll with unchanged messages', async () => {
  const messages: Message[] = [
    { id: 'user', role: 'user', text: 'Question', settled: true },
    {
      id: 'tool:read',
      turnId: 'run',
      role: 'tool',
      toolName: 'files.read',
      text: 'Tool',
      settled: true,
    },
    {
      id: 'reply',
      turnId: 'run',
      role: 'assistant',
      text: 'Reply',
      settled: true,
      finalReply: true,
    },
  ];
  const f = await fixture(messages, false);
  const tools: Props['renderToolActivity'] = () => <div data-host-tools="">Tool</div>;
  try {
    await f.render({ renderToolActivity: tools });
    const summary = () => f.host.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
    await act(async () => summary().click());
    expect(summary().getAttribute('aria-expanded')).toBe('true');
    expect(
      f.host.querySelector('.agent-turn-process')?.hasAttribute('data-restored-expanded'),
    ).toBe(false);
    const viewport = f.host.querySelector<HTMLElement>('.conversation-viewport')!;
    Object.defineProperties(viewport, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 100 },
    });
    viewport.scrollTop = 210;
    await act(async () =>
      viewport.dispatchEvent(new f.dom.window.Event('scroll', { bubbles: true })),
    );
    await f.render({ loading: true });
    expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
    expect(f.host.querySelector('.agent-turn-process')).toBeNull();
    viewport.scrollTop = 0;
    await f.render({ loading: false });
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(viewport.scrollTop).toBe(210);
    expect(summary().getAttribute('aria-expanded')).toBe('true');
    expect(
      f.host.querySelector('.agent-turn-process')?.getAttribute('data-restored-expanded'),
    ).toBe('true');
    expect(f.host.querySelector('[data-host-tools]')?.textContent).toBe('Tool');
  } finally {
    await f.close();
  }
});

test.each([
  false,
  true,
])('output footer uses the canonical final once and the failed terminal when no final exists (trace=%s)', async (traceTurns) => {
  const view = await fixture(
    [
      { id: 'user', role: 'user', text: 'create', settled: true },
      {
        id: 'earlier',
        role: 'assistant',
        turnId: 'run',
        text: 'earlier',
        settled: true,
        finalReply: true,
      },
      {
        id: 'last',
        role: 'assistant',
        turnId: 'run',
        text: 'saved',
        settled: true,
        finalReply: true,
      },
    ],
    false,
  );
  try {
    await view.render({
      traceTurns,
      renderTurnOutputs: ({ turnId, finalMessageId }) => (
        <aside className="turn-output-files" data-output-turn={turnId} data-final={finalMessageId}>
          Saved attachment
        </aside>
      ),
    });
    expect(document.querySelectorAll('[data-output-turn="run"]')).toHaveLength(1);
    expect(document.querySelector('[data-output-turn="run"]')?.getAttribute('data-final')).toBe(
      'last',
    );
    const outputs = document.querySelector('[data-output-turn="run"]')!;
    expect(outputs.closest('.agent-turn-final')).not.toBeNull();
    expect(outputs.parentElement?.getAttribute('data-message-id')).toBe('last');
    expect(outputs.previousElementSibling?.textContent).toContain('saved');
    expect(outputs.nextElementSibling?.className).toContain('message-meta');
    expect(outputs.nextElementSibling?.querySelector('.message-copy')).not.toBeNull();
    await view.render({
      messages: [
        { id: 'failed-user', role: 'user', text: 'create', settled: true },
        {
          id: 'failure:failed',
          role: 'system',
          turnId: 'failed',
          text: 'failed',
          status: 'failed',
          systemKind: 'turn_failure',
          settled: true,
        },
        {
          id: 'terminal:failed',
          role: 'system',
          turnId: 'failed',
          text: '',
          systemKind: 'turn_terminal',
          turnTerminalStatus: 'failed',
          settled: true,
        },
      ],
    });
    expect(document.querySelectorAll('[data-output-turn="failed"]')).toHaveLength(1);
    expect(
      document.querySelector('[data-output-turn="failed"]')?.getAttribute('data-final'),
    ).toBeNull();
    for (const status of ['completed', 'cancelled', 'aborted', 'failed'] as const) {
      await view.render({
        messages: [
          { id: 'user', role: 'user', text: 'create', settled: true },
          {
            id: `terminal:${status}`,
            role: 'system',
            turnId: status,
            text: '',
            systemKind: 'turn_terminal',
            turnTerminalStatus: status,
            settled: true,
          },
        ],
      });
      expect(document.querySelectorAll('[data-output-turn]')).toHaveLength(1);
      expect(document.querySelector('[data-output-turn]')?.getAttribute('data-output-turn')).toBe(
        status,
      );
      expect(document.querySelector('[data-output-turn]')?.getAttribute('data-final')).toBeNull();
    }
    await view.render({
      turnActivity: { turnId: 'active', status: 'running' },
      messages: [
        { id: 'user', role: 'user', text: 'create', settled: true },
        { id: 'working', role: 'assistant', turnId: 'active', text: 'working', settled: false },
      ],
    });
    expect(document.querySelectorAll('[data-output-turn]')).toHaveLength(0);
  } finally {
    await view.close();
  }
});

test('late outputs keep the historical reply and the settling live reply mounted', async () => {
  const reply: Message = {
    id: 'live',
    presentationKey: 'reply',
    role: 'assistant',
    turnId: 'run',
    text: 'Live reply',
    settled: false,
  };
  const history: Message = {
    id: 'history',
    role: 'assistant',
    turnId: 'history',
    text: 'Historical reply',
    settled: true,
    finalReply: true,
  };
  const historicalTurn: Message[] = [
    {
      ...history,
      id: 'history-tool',
      role: 'tool',
      toolName: 'read_file',
      finalReply: undefined,
      text: 'A file was read.',
    },
    {
      ...history,
      id: 'history-timing',
      role: 'system',
      systemKind: 'turn_timing',
      finalReply: undefined,
      turnStartedAtMs: 1000,
      turnFinishedAtMs: 3000,
      text: '',
    },
    history,
  ];
  const view = await fixture([...historicalTurn, reply], false);
  try {
    await view.render({
      traceTurns: true,
      turnActivity: { turnId: 'run', status: 'running' },
      renderTurnOutputs: () => null,
    });
    const live = view.host.querySelector('[data-message-id="live"]');
    expect(live?.textContent).toContain('Live reply');
    const historicalReply = view.host.querySelector('[data-message-id="history"]');
    expect(historicalReply?.textContent).toContain('Historical reply');
    expect(
      historicalReply
        ?.closest('.conversation-trace-turn')
        ?.querySelector(':scope > .agent-turn-summary-row > button[aria-expanded="false"]'),
    ).not.toBeNull();
    const saved = { ...reply, id: 'saved', settled: true, finalReply: true };
    await view.render({
      messages: [
        ...historicalTurn,
        saved,
        { ...saved, id: 'new', presentationKey: 'new', turnId: 'new' },
      ],
      turnActivity: { turnId: 'run', status: 'completed' },
      renderTurnOutputs: ({ turnId }) => <span data-output={turnId}>Saved output</span>,
    });
    expect(view.host.querySelector('[data-message-id="saved"]')).toBe(live);
    expect(view.host.querySelector('[data-message-id="history"]')).toBe(historicalReply);
    expect(live?.querySelector('[data-output="run"]')).not.toBeNull();
    expect(historicalReply?.querySelector('[data-output="history"]')).not.toBeNull();
    expect(view.host.querySelector('[data-message-id="new"] [data-output="new"]')).not.toBeNull();
  } finally {
    await view.close();
  }
});

test('a one-chunk answer after guidance reserves actions before the terminal read', async () => {
  const inputs: Message[] = [
    { id: 'question', role: 'user', turnId: 'r', text: 'Start', settled: true },
    {
      id: 'guide',
      role: 'user',
      turnId: 'r',
      inputKind: 'input.steer',
      text: 'Update',
      settled: true,
    },
  ];
  const answer: Message = {
    id: 'answer',
    turnId: 'r',
    role: 'assistant',
    text: 'Done',
    settled: true,
  };
  const f = await fixture(inputs, false);
  try {
    await f.render({ traceTurns: true, turnActivity: { turnId: 'r', status: 'running' } });
    const guide = f.host.querySelector('[data-message-id="guide"]');
    expect(guide).not.toBeNull();
    await f.render({ messages: [...inputs, answer], turnActivity: undefined });
    const body = f.host.querySelector('[data-message-id="answer"]')!.closest('.agent-turn-body')!;
    expect(body.hasAttribute('data-reply-actions-pending')).toBe(true);
    expect(body.querySelector('.message-meta')).toBeNull();
    await f.render({
      messages: [...inputs, { ...answer, finalReply: true }],
      turnActivity: { turnId: 'r', status: 'completed' },
    });
    expect(f.host.querySelector('[data-message-id="guide"]')).toBe(guide);
    expect(f.host.querySelector('.agent-turn-final')).toBe(body);
    expect(body.hasAttribute('data-reply-actions-pending')).toBe(false);
  } finally {
    await f.close();
  }
});

for (const withTrace of [false, true]) {
  test(`a late turn status does not unmount the reply or its layout (trace=${withTrace})`, async () => {
    const question: Message = { id: 'ask', role: 'user', text: 'Question', settled: true };
    const live: Message = {
      id: 'live',
      presentationKey: 'live-answer',
      turnId: 'run',
      role: 'assistant',
      text: 'Stable answer',
      settled: false,
    };
    const history: Message[] = withTrace
      ? [
          question,
          {
            id: 'thought',
            turnId: 'run',
            role: 'thinking',
            text: '',
            reasoningSource: 'original',
            settled: true,
          },
          {
            id: 'tool',
            turnId: 'run',
            role: 'tool',
            toolName: 'read_file',
            text: 'Read file',
            status: 'completed',
            settled: true,
          },
        ]
      : [question];
    const f = await fixture([...history, live], false);
    try {
      await f.render({ traceTurns: true, turnActivity: { turnId: 'run', status: 'running' } });
      const reply = f.host.querySelector('[data-message-id="live"]')!;
      const body = reply.closest('.agent-turn-body')!;
      const process = f.host.querySelector('.conversation-trace-process');
      expect(!!process).toBe(withTrace);
      expect(body.hasAttribute('data-reply-actions-pending')).toBe(true);
      expect(reply.querySelector('.message-meta')).toBeNull();
      const settled = { ...live, settled: true };
      await f.render({
        messages: [...history, settled],
        turnActivity: { turnId: 'run', status: 'running', executionUnconfirmed: true },
      });
      const header = f.host.querySelector('.agent-turn-summary')!;
      expect(header).not.toBeNull();
      expect(header.textContent).toContain('处理过程');
      expect(header.querySelector('[role="status"], .agent-turn-running')).toBeNull();
      expect(f.host.textContent).not.toContain('进行中');
      expect(body.hasAttribute('data-reply-actions-pending')).toBe(true);
      await f.render({ messages: [...history, settled], turnActivity: undefined });
      expect(f.host.querySelector('[data-message-id="live"]')).toBe(reply);
      expect(reply.closest('.agent-turn-body')).toBe(body);
      expect(f.host.querySelector('.conversation-trace-process')).toBe(process);
      expect(body.hasAttribute('data-reply-actions-pending')).toBe(true);
      expect(reply.querySelector('.message-meta')).toBeNull();
      const final = { ...settled, id: 'final', finalReply: true };
      await f.render({
        messages: [...history, final],
        turnActivity: { turnId: 'run', status: 'completed' },
      });
      expect(f.host.querySelector('[data-message-id="final"]')).toBe(reply);
      expect(f.host.querySelector('.conversation-trace-process')).toBe(process);
      expect(body.hasAttribute('data-reply-actions-pending')).toBe(false);
      expect(reply.querySelectorAll('.message-meta')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });
}

test.each([
  'completed',
  'failed',
] as const)('%s tool views ignore unrelated streaming updates but honor own disclosure and evidence', async (status) => {
  const question: Message = { id: 'ask', role: 'user', text: 'Question', settled: true };
  const tool: Message = {
    id: 'search',
    role: 'tool',
    turnId: 'run',
    toolName: status === 'failed' ? 'shell_execute' : 'web_search',
    text: status === 'failed' ? 'exit 1' : 'Search',
    status,
    settled: true,
  };
  const live: Message = {
    id: 'live',
    role: 'assistant',
    turnId: 'run',
    text: 'First',
    settled: false,
  };
  const f = await fixture([question, tool, live], false);
  let calls = 0;
  let receipt = 'waiting';
  const historyEntryFacts = () => [receipt];
  const renderToolActivity: Props['renderToolActivity'] = (_rows, state) => {
    calls++;
    return (
      <button type="button" data-settled-test="" onClick={() => state.onToggle(!state.expanded)}>
        {state.expanded ? receipt : 'closed'}
      </button>
    );
  };
  try {
    await f.render({
      traceTurns: true,
      turnActivity: { turnId: 'run', status: 'running' },
      historyEntryFacts,
      renderToolActivity,
    });
    const button = () => f.host.querySelector<HTMLButtonElement>('[data-settled-test]')!;
    if (!button()) {
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('.agent-turn-summary')!.click(),
      );
    }
    const original = button();
    expect(original.textContent).toBe('closed');
    const before = calls;
    await f.render({ messages: [question, { ...tool }, { ...live, text: 'More streaming text' }] });
    expect(calls).toBe(before);
    expect(button()).toBe(original);

    await act(async () => original.click());
    expect(button().textContent).toBe('waiting');
    expect(calls).toBe(before + 1);
    receipt = 'available';
    await f.render({ messages: [question, { ...tool }, { ...live, text: 'Still streaming' }] });
    expect(button().textContent).toBe('available');
    expect(calls).toBe(before + 2);
    expect(button()).toBe(original);

    await f.render({ messages: [question, { ...tool, settled: false, status: 'running' }, live] });
    const runningCalls = calls;
    await f.render({
      messages: [question, { ...tool, settled: false, status: 'running', text: 'Updated' }, live],
    });
    expect(calls).toBeGreaterThan(runningCalls);
  } finally {
    await f.close();
  }
});

test('final reply metadata uses reserved turn padding with or without output files', () => {
  const css = desktopStyles();
  expect(css).toMatch(
    /\.agent-turn-final:has\([^{}]+,\s*\.kite-client \[data-reply-actions-pending\] \{\s*padding-block-end: calc\(\s*var\(--conversation-block-gap\) \+\s+var\(--icon-button-size-sm\)/,
  );
  const rule = css.match(
    /\.kite-client \.agent-turn-final \.message\.assistant > \.message-meta \{[^}]*\}/,
  )?.[0];
  expect(rule).toBeDefined();
  const dom = new JSDOM(
    `<!doctype html><style>.message-meta {position:relative;top:auto} ${rule}</style><div class="kite-client"><div class="agent-turn-final"><article class="message assistant"><p>Done</p><section class="turn-output-files">Files</section><footer class="message-meta"><button>Copy</button></footer></article></div><article class="message user"><footer class="message-meta">User metadata</footer></article></div>`,
  );
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  try {
    const footer = dom.window.document.querySelector('.assistant > .message-meta')!;
    expect(dom.window.getComputedStyle(footer).position).toBe('absolute');
    expect(dom.window.getComputedStyle(footer).top).toBe('100%');
    expect(
      dom.window.getComputedStyle(dom.window.document.querySelector('.user > .message-meta')!)
        .position,
    ).toBe('relative');
    dom.window.document.querySelector('.turn-output-files')!.remove();
    expect(dom.window.getComputedStyle(footer).position).toBe('absolute');
  } finally {
    dom.window.close();
  }
});

test('a receipt gap between trace steps and prose keeps the open failed shell and reasoning mounted', async () => {
  const messages: Message[] = [
    { id: 'ask', role: 'user', text: 'Question', settled: true },
    {
      id: 'thought',
      role: 'thinking',
      turnId: 'run',
      reasoningSource: 'model',
      text: '',
      settled: true,
    },
    {
      id: 'shell',
      role: 'tool',
      turnId: 'run',
      toolName: 'shell_execute',
      text: 'failed',
      status: 'failed',
      settled: true,
      shell: {
        operation: 'execute',
        command: 'exit 1',
        output: 'saved output',
        exitCode: 1,
        jobStatus: 'failed',
      },
    },
  ];
  const f = await fixture(messages, false);
  const turnActivity = { turnId: 'run', status: 'running' } as const;
  try {
    await f.render({ traceTurns: true, turnActivity, renderReasoning: () => <p>thought text</p> });
    for (const selector of [
      '.conversation-trace > button',
      '.conversation-reasoning > button',
      '.shell-activity button[aria-expanded]',
    ]) {
      await act(async () => f.host.querySelector<HTMLButtonElement>(selector)!.click());
    }
    const output = f.host.querySelector('.shell-output-viewport')!;
    const thought = f.host.querySelector('.conversation-reasoning-body')!;
    expect(output.textContent).toContain('saved output');
    expect(thought.textContent).toContain('thought text');
    output.scrollTop = 42;
    const prose: Message = {
      id: 'reply',
      role: 'assistant',
      turnId: 'run',
      text: 'Phase',
      settled: false,
    };
    const nextShell: Message = {
      id: 'next',
      role: 'tool',
      turnId: 'run',
      toolName: 'shell_execute',
      text: 'running',
      shell: { operation: 'execute', command: 'git status', jobStatus: 'running' },
      status: 'running',
      settled: false,
    };
    const steps = [...messages, nextShell];
    for (const update of [
      { turnActivity: undefined },
      { turnActivity, messages: steps },
      { messages: [...steps, prose] },
      { messages: [...steps, { ...prose, text: 'Phase two' }] },
    ]) {
      await f.render(update);
      expect(f.host.querySelector('.shell-output-viewport') === output).toBe(true);
      expect(output.scrollTop).toBe(42);
      expect(f.host.querySelector('.conversation-reasoning-body') === thought).toBe(true);
      expect(thought.getAttribute('data-state')).toBe('open');
    }
  } finally {
    await f.close();
  }
});
