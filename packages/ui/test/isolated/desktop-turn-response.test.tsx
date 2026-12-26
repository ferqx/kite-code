import { expect, spyOn, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Conversation } from '../../src/desktop/Conversation';
import { RunningTurnStatus, TurnElapsed } from '../../src/desktop/conversation/messages';
import { DesktopDiagnosticsProvider } from '../../src/desktop/diagnostics';
import type { Message, TurnActivity } from '../../src/desktop/types';
import { withConversationRoot } from '../desktop-reasoning-turns/fixture';

const activeStatuses = ['queued', 'running', 'waiting', 'cancelling', 'recovery_required'] as const;
const assistant = (id: string, settled = false): Message => ({
  id,
  turnId: 'run',
  role: 'assistant',
  text: `${id} content`,
  settled,
});
const tool: Message = {
  id: 'tool',
  turnId: 'run',
  role: 'tool',
  text: 'read complete',
  settled: true,
  toolName: 'read_file',
  status: 'completed',
};
const terminal = (status: NonNullable<Message['turnTerminalStatus']>): Message => ({
  id: 'terminal',
  turnId: 'run',
  role: 'system',
  text: '',
  settled: true,
  systemKind: 'turn_terminal',
  turnTerminalStatus: status,
});
const user: Message = { id: 'user', role: 'user', text: 'original input', settled: true };
const props = { loading: false, selected: true, connected: true, saveReading: () => {} };

test('live and settled turns use the same second at subsecond, exact and minute boundaries', () => {
  const start = 10_000;
  const clock = spyOn(Date, 'now');
  try {
    for (const [ms, label] of [
      [0, '1 秒'],
      [155, '1 秒'],
      [1000, '1 秒'],
      [1001, '2 秒'],
      [3407, '4 秒'],
      [60_000, '1 分 0 秒'],
      [60_001, '1 分 1 秒'],
    ] as const) {
      clock.mockReturnValue(start + ms);
      for (const settled of [false, true]) {
        const timing: Message = {
          id: 'timing',
          turnId: 'run',
          role: 'system',
          systemKind: 'turn_timing',
          text: '',
          turnStartedAtMs: start,
          turnFinishedAtMs: settled ? start + ms : undefined,
          settled,
        };
        const dom = new JSDOM(
          renderToStaticMarkup(
            <Conversation
              {...props}
              traceTurns
              messages={[
                { ...user, turnId: 'run' },
                timing,
                ...(settled ? [terminal('completed')] : []),
              ]}
              turnActivity={settled ? undefined : { turnId: 'run', status: 'running' }}
            />,
          ),
        );
        try {
          expectActivitySummary(dom.window.document, `${settled ? '用时' : '进行中'} ${label}`);
        } finally {
          dom.window.close();
        }
      }
    }
  } finally {
    clock.mockRestore();
  }
});

test('a late finish near a second boundary settles before the live clock advances', async () => {
  await withConversationRoot(async (host, root) => {
    const start = 10_000;
    const clock = spyOn(Date, 'now').mockReturnValue(start + 1950);
    try {
      await act(async () => root.render(<RunningTurnStatus startedAtMs={start} />));
      expect(host.textContent).toBe('进行中 2 秒');
      clock.mockReturnValue(start + 2310);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 360));
      });
      expect(host.textContent).toBe('进行中 2 秒');
      await act(async () =>
        root.render(<TurnElapsed prefix="用时 " startedAtMs={start} finishedAtMs={start + 1970} />),
      );
      expect(host.textContent).toBe('用时 2 秒');
    } finally {
      clock.mockRestore();
    }
  });
});

function inspect(
  messages: Message[],
  turnActivity: TurnActivity | undefined,
  run: (document: Document) => void,
  diagnostics = false,
) {
  const dom = new JSDOM(
    renderToStaticMarkup(
      <DesktopDiagnosticsProvider value={diagnostics}>
        <Conversation {...props} messages={messages} turnActivity={turnActivity} />
      </DesktopDiagnosticsProvider>,
    ),
  );
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  try {
    run(dom.window.document);
  } finally {
    dom.window.close();
  }
}

const activityLabels = {
  queued: '等待处理',
  running: '进行中',
  waiting: '正在等待',
  cancelling: '正在停止',
  recovery_required: '需要恢复',
};

function expectActivitySummary(document: Document, label: string) {
  const summaries = document.querySelectorAll('.agent-turn-status-label');
  expect(summaries).toHaveLength(1);
  expect(summaries[0]?.textContent).toBe(label);
  expect(document.querySelector('.response-status')).toBeNull();
}

for (const status of activeStatuses)
  for (const unavailable of [false, true])
    test(`exact ${status} activity has one summary without a reply footer, unavailable=${unavailable}`, () => {
      for (const messages of [[], [user], [user, tool], [assistant('model', true), tool]])
        inspect(messages, { turnId: 'run', status, unavailable }, (document) => {
          expectActivitySummary(document, activityLabels[status]);
          expect(document.body.textContent).not.toContain('上次确认状态');
        });
    });

test('confirmed thinking can appear before content and the running summary owns later fragments', () => {
  const thinking: Message = {
    id: 'thinking',
    turnId: 'run',
    role: 'thinking',
    text: 'PRIVATE_REASONING',
    settled: false,
  };
  inspect([user, thinking], { turnId: 'run', status: 'running' }, (document) => {
    const responses = document.querySelectorAll('.response-status');
    expect(responses).toHaveLength(1);
    expect(responses[0]?.textContent).toBe('正在思考…');
    expect(responses[0]?.closest('.agent-turn')?.lastElementChild).toBe(responses[0]);
    expect(document.querySelector('.agent-turn-summary')).toBeNull();
    expect(document.body.textContent).not.toContain('PRIVATE_REASONING');
  });
  inspect(
    [user, thinking, assistant('first', true), assistant('second'), tool],
    { turnId: 'run', status: 'running' },
    (document) => {
      expectActivitySummary(document, '进行中');
      expect(document.body.textContent).not.toContain('PRIVATE_REASONING');
    },
  );
});

test('the same Turn split across entries shows its running summary only in the last entry', () => {
  inspect(
    [assistant('first'), { ...user, id: 'interleaved' }, assistant('second')],
    { turnId: 'run', status: 'running' },
    (document) => {
      const turns = [...document.querySelectorAll('.agent-turn')];
      expect(turns).toHaveLength(2);
      expect(turns[0]!.querySelector('.agent-turn-status-label')?.textContent).toBe('处理过程');
      expect(turns[1]!.querySelector('.agent-turn-status-label')?.textContent).toBe('进行中');
      expect(document.querySelector('.response-status')).toBeNull();
    },
  );
});

for (const status of ['completed', 'failed', 'cancelled', 'aborted'] as const)
  test(`exact terminal ${status} clears live response even with a stale active activity`, () => {
    for (const activity of [
      undefined,
      { turnId: 'run', status: 'running' as const },
      { turnId: 'run', status: 'waiting' as const, unavailable: true },
    ])
      inspect([assistant('unfinished'), terminal(status)], activity, (document) => {
        expect(document.querySelector('.response-status')).toBeNull();
        expect(document.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
          'open',
        );
        expect(document.querySelectorAll('button.agent-turn-summary')).toHaveLength(
          status === 'completed' ? 1 : 0,
        );
      });
  });

for (const status of ['completed', 'failed', 'cancelled'] as const)
  test(`terminal activity ${status} suppresses unfinished model fallback`, () => {
    inspect([assistant('unfinished')], { turnId: 'run', status }, (document) => {
      expect(document.querySelector('.response-status')).toBeNull();
      expect(document.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
        'open',
      );
      expect(document.querySelectorAll('button.agent-turn-summary')).toHaveLength(
        status === 'completed' ? 1 : 0,
      );
    });
  });

test('a completed Turn collapses an unfinished assistant prefix followed by tool work', () => {
  inspect([assistant('unfinished'), tool, terminal('completed')], undefined, (document) => {
    expect(document.querySelector('.response-status')).toBeNull();
    expect(document.querySelector('button.agent-turn-summary')?.getAttribute('aria-expanded')).toBe(
      'false',
    );
  });
});

test('unscoped legacy streaming keeps its body and reserves metadata for the settled message', () => {
  inspect([{ ...assistant('legacy'), turnId: undefined }], undefined, (document) => {
    expect(document.querySelector('.message.assistant')?.textContent).toBe('legacy content');
    expect(document.querySelector('.response-status')).toBeNull();
    expect(document.querySelector('.message.assistant .message-meta')).toBeNull();
  });
  inspect(
    [{ ...assistant('legacy', true), turnId: undefined, finalReply: true }],
    undefined,
    (document) => {
      expect(document.querySelectorAll('.message.assistant .message-meta')).toHaveLength(1);
      expect(document.querySelector('.message.assistant .message-time')).not.toBeNull();
      expect(document.querySelector('.response-status')).toBeNull();
    },
  );
});

test('the process stays expanded through model, tool and wait phases and remains locked after interruption', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    MutationObserver: dom.window.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  };
  const previous = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const render = (messages: Message[], status: TurnActivity['status'] = 'running') =>
    act(async () =>
      root.render(
        <Conversation {...props} messages={messages} turnActivity={{ turnId: 'run', status }} />,
      ),
    );
  try {
    const thinking: Message = {
      id: 'thinking',
      turnId: 'run',
      role: 'thinking',
      text: 'PRIVATE_REASONING',
      settled: false,
    };
    await render([user, thinking]);
    const response = host.querySelector('.response-status')!;
    expect(response).not.toBeNull();
    expect(response.textContent).toBe('正在思考…');
    expect(response.closest('.agent-turn')?.firstElementChild).toBe(response);
    expect(host.querySelector('.agent-turn-summary')).toBeNull();
    await render([user, assistant('first')]);
    expectActivitySummary(dom.window.document, '进行中');
    const process = host.querySelector('.agent-turn-process')!;
    const locked = () => {
      expect(host.querySelector('.agent-turn-process')).toBe(process);
      expect(process.getAttribute('data-state')).toBe('open');
      expect(host.querySelector('button.agent-turn-summary')).toBeNull();
      expect(host.querySelector('.agent-turn-summary')?.getAttribute('aria-expanded')).toBeNull();
      expect(host.querySelector('.agent-turn-chevron')).toBeNull();
    };
    locked();
    await act(async () => (host.querySelector('.agent-turn-summary') as HTMLElement).click());
    locked();
    await render([user, assistant('first', true), thinking]);
    expect(host.querySelector('.response-status')?.textContent).toBe('正在思考…');
    locked();
    expect(host.textContent).not.toContain('PRIVATE_REASONING');
    await render([
      user,
      assistant('first', true),
      thinking,
      { ...tool, settled: false, status: 'running' },
    ]);
    expectActivitySummary(dom.window.document, '进行中');
    for (const [messages, status] of [
      [[user, { ...assistant('first'), text: 'more streaming text' }], 'running'],
      [[user, assistant('first', true)], 'running'],
      [[user, assistant('first', true), tool], 'waiting'],
      [
        [
          user,
          assistant('first', true),
          { ...tool, approval: { source: 'user', state: 'awaiting_user' } },
        ],
        'waiting',
      ],
      [[user, assistant('first', true), tool, assistant('later')], 'running'],
    ] as [Message[], 'running' | 'waiting'][]) {
      await render(messages, status);
      expectActivitySummary(dom.window.document, activityLabels[status]);
      locked();
    }
    await render(
      [
        user,
        assistant('first', true),
        { ...tool, toolName: 'fixture.lookup', title: '查询工具', text: 'INDEPENDENT_TOOL_RESULT' },
      ],
      'waiting',
    );
    const toolToggle = host.querySelector<HTMLButtonElement>(
      '.tool-activity-summary[aria-expanded]',
    )!;
    expect(toolToggle.disabled).toBe(false);
    await act(async () => toolToggle.click());
    expect(toolToggle.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.tool-activity-content')?.textContent).toContain(
      'INDEPENDENT_TOOL_RESULT',
    );
    await act(async () => toolToggle.click());
    expect(toolToggle.getAttribute('aria-expanded')).toBe('false');
    locked();
    await render([user, assistant('first', true), tool, assistant('later'), terminal('aborted')]);
    expect(host.querySelector('.response-status')).toBeNull();
    const finished = host.querySelector<HTMLElement>('.agent-turn-summary-static')!;
    expect(host.querySelectorAll('button.agent-turn-summary')).toHaveLength(0);
    expect(finished.getAttribute('aria-expanded')).toBeNull();
    expect(host.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe('open');
    await act(async () => finished.click());
    expect(host.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe('open');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('unfinished host Turn phases remain non-collapsible despite settled replies and unavailable observations', () => {
  for (const status of activeStatuses)
    for (const observation of [{}, { unavailable: true }, { executionUnconfirmed: true }])
      inspect(
        [assistant('process', true), tool, { ...assistant('model-final', true), finalReply: true }],
        { turnId: 'run', status, ...observation },
        (document) => {
          expect(document.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
            'open',
          );
          expect(document.querySelector('button.agent-turn-summary')).toBeNull();
          expect(document.querySelector('.agent-turn-chevron')).toBeNull();
          expect(document.querySelector('.agent-turn-process-messages')?.textContent).toContain(
            'process content',
          );
          expect(document.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
            '已完成',
          );
        },
      );
});

test('a different completed Turn retains its own collapsed reading while the current Turn is locked open', () => {
  inspect(
    [
      { ...assistant('old-process', true), turnId: 'old' },
      { ...assistant('old-final', true), turnId: 'old', finalReply: true },
      assistant('current'),
    ],
    { turnId: 'run', status: 'running' },
    (document) => {
      const turns = document.querySelectorAll('.agent-turn');
      expect(turns).toHaveLength(2);
      expect(
        turns[0]!.querySelector('button.agent-turn-summary')?.getAttribute('aria-expanded'),
      ).toBe('false');
      expect(turns[1]!.querySelector('button.agent-turn-summary')).toBeNull();
      expect(turns[1]!.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
        'open',
      );
    },
  );
});

test('unconfirmed execution suppresses live announcements and busy state until observation resumes', () => {
  const messages = [user, assistant('unfinished')];
  for (const status of activeStatuses) {
    inspect(messages, { turnId: 'run', status, executionUnconfirmed: true }, (document) => {
      expect(document.querySelectorAll('.response-status')).toHaveLength(0);
      expect(document.body.textContent).not.toContain('执行状态待核实');
      expect(document.querySelector('[aria-label="会话消息"]')?.getAttribute('aria-busy')).toBe(
        'false',
      );
      expect(document.body.textContent).toContain('unfinished content');
    });
    inspect(messages, { turnId: 'run', status }, (document) => {
      expectActivitySummary(document, activityLabels[status]);
      expect(document.querySelector('[aria-label="会话消息"]')?.getAttribute('aria-busy')).toBe(
        'true',
      );
    });
  }
  for (const status of ['completed', 'failed', 'cancelled'] as const)
    inspect(
      [assistant('finished', true), terminal(status)],
      {
        turnId: 'run',
        status,
        executionUnconfirmed: true,
      },
      (document) => {
        expect(document.querySelectorAll('.response-status')).toHaveLength(0);
        expect(document.body.textContent).not.toContain('执行状态待核实');
      },
    );
  expect(messages[1]?.settled).toBe(false);
});

test('observation warnings require diagnostics while terminal summaries show only elapsed time', () => {
  const messages = [user, assistant('unfinished')];
  for (const [activity, label] of [
    [{ turnId: 'run', status: 'running', unavailable: true }, '上次确认状态'],
    [{ turnId: 'run', status: 'running', executionUnconfirmed: true }, '执行状态待核实'],
  ] as [TurnActivity, string][]) {
    inspect(messages, activity, (document) =>
      expect(document.body.textContent).not.toContain(label),
    );
    inspect(
      messages,
      activity,
      (document) => expect(document.body.textContent).toContain(label),
      true,
    );
  }
  for (const status of ['completed', 'failed', 'cancelled', 'aborted'] as const)
    for (const diagnostics of [false, true])
      inspect(
        [assistant('original', true), terminal(status)],
        { turnId: 'run', status: 'running', unavailable: true, executionUnconfirmed: true },
        (document) => {
          expect(document.querySelector('.agent-turn-status-label')?.textContent).toBe('用时未知');
          expect(document.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe(
            status,
          );
          expect(document.body.textContent).not.toContain('上次确认状态');
          expect(document.body.textContent).not.toContain('执行状态待核实');
          expect(document.querySelector('.response-status')).toBeNull();
        },
        diagnostics,
      );
});

test('all settled outcomes share the same known elapsed summary and keep their actual terminal facts', () => {
  for (const status of ['completed', 'failed', 'cancelled', 'aborted'] as const)
    inspect(
      [
        assistant('original', true),
        terminal(status),
        {
          id: 'timing',
          turnId: 'run',
          role: 'system',
          systemKind: 'turn_timing',
          text: '',
          turnStartedAtMs: 1_000,
          turnFinishedAtMs: 39_000,
          settled: true,
        },
      ],
      undefined,
      (document) => {
        const summary = document.querySelector('.agent-turn-summary')!;
        expect(summary.textContent).toBe('用时 38 秒');
        if (status === 'completed') {
          expect(summary.getAttribute('aria-label')).toBe('用时 38 秒，展开本轮处理过程');
        } else {
          expect(summary.matches('.agent-turn-summary-static')).toBe(true);
          expect(summary.getAttribute('aria-label')).toBeNull();
          expect(document.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
            'open',
          );
        }
        expect(document.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe(
          status,
        );
      },
    );
});

test('a committed terminal wins over a stale active unconfirmed Turn observation', () => {
  for (const status of ['completed', 'failed', 'cancelled', 'aborted'] as const)
    inspect(
      [assistant('finished', true), terminal(status)],
      {
        turnId: 'run',
        status: 'running',
        executionUnconfirmed: true,
      },
      (document) => {
        expect(document.body.textContent).not.toContain('执行状态待核实');
        expect(document.querySelectorAll('.response-status')).toHaveLength(0);
      },
    );
});

test('a saved final reply does not hide the process of an unsuccessful Turn', () => {
  for (const status of ['failed', 'aborted', 'cancelled'] as const)
    inspect(
      [tool, { ...assistant('final', true), finalReply: true }, terminal(status)],
      undefined,
      (document) => {
        expect(document.querySelectorAll('button.agent-turn-summary')).toHaveLength(0);
        expect(document.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
          'open',
        );
        expect(document.querySelector('.agent-turn-process-messages')).not.toBeNull();
        expect(document.querySelector('.agent-turn-final')?.textContent).toContain('final content');
      },
    );
});
