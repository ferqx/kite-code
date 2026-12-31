import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { Conversation } from '@kite-ai/ui/desktop';
import { act } from 'react';
import { Composer } from '../../../../packages/ui/src/desktop/Composer';
import { desktopTranscript } from '../../src/native-transcript';
import { fixture, message, run, tool } from './native-transcript-dom/fixture';

test('empty stopped-task Send is available only from the explicit button, without an empty input row', async () => {
  const f = fixture();
  let submissions = 0;
  const render = (canContinue: boolean, draft = '') =>
    act(async () =>
      f.root.render(
        <Composer
          draft={draft}
          onChange={() => {}}
          onSend={() => {
            submissions++;
          }}
          active={false}
          stopping={false}
          disabled={false}
          canContinue={canContinue}
          sendLabel="Send"
        />,
      ),
    );
  try {
    await render(false);
    expect(f.host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(
      true,
    );
    await render(true);
    const send = f.host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    expect(submissions).toBe(1);
    await render(false, 'ordinary');
    expect(f.host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(
      false,
    );
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(),
    );
    expect(submissions).toBe(2);
  } finally {
    await f.close();
  }
});

test('continued task appears as linked original turn, retaining exactly one user message and current timing', async () => {
  const f = fixture();
  const old = { ...run(), status: 'cancelled' as const, reason: 'cancel_requested' };
  const next = {
    ...run('next'),
    continuedFromRunId: 'r',
    conversationTurnId: 'r',
    status: 'running' as const,
    isActive: true,
    createdAt: 4000,
    finishedAt: null,
  };
  const render = async (finished: boolean) => {
    const current = finished
      ? { ...next, isActive: false, status: 'completed' as const, finishedAt: 6000 }
      : next;
    const result = desktopTranscript({
      messages: [
        message('original-input', 'user', '1', 'Original task'),
        {
          ...message('earlier-progress', 'tool', '2', 'Earlier work'),
          sourceIds: ['e-earlier-progress'],
        },
        {
          ...message('continued-progress', 'tool', '3', 'Continued read'),
          sourceIds: ['e-continued-progress'],
          runId: 'next',
        },
        { ...message('continuation-output', 'assistant', '4', 'Continued work'), runId: 'next' },
      ],
      runs: [old, current],
      tools: [tool('earlier-progress'), tool('continued-progress')],
      storeId: 'store',
      sessionId: 's',
      traceTurns: true,
    });
    const rows = result.messages;
    expect(rows.filter((item) => item.role === 'user').map((item) => item.id)).toEqual([
      'original-input',
    ]);
    expect(
      rows.find((item) => item.systemKind === 'turn_timing' && item.turnStartedAtMs === 4000),
    ).toMatchObject({
      turnContinuationOf: JSON.stringify(['native-run', 'store', 's', 'r']),
      settled: finished,
      userRunContinuation: true,
    });
    expect(
      rows.find((item) => item.systemKind === 'turn_timing' && item.turnStartedAtMs === 4000),
    ).not.toHaveProperty('agentReportContinuation');
    await act(async () =>
      f.root.render(
        <Conversation
          messages={rows}
          traceTurns
          loading={false}
          selected
          connected
          saveReading={() => {}}
          turnActivity={result.turnActivity}
        />,
      ),
    );
    expect(f.host.textContent).toContain('Original task');
    expect(f.host.textContent).toContain('Continued work');
    expect(f.host.querySelectorAll('[data-message-id="original-input"]').length).toBe(1);
    expect(f.host.querySelectorAll('.agent-turn-summary')).toHaveLength(1);
    expect(f.host.querySelectorAll('.agent-turn-status-label')).toHaveLength(1);
  };
  try {
    await render(false);
    await render(true);
    const header = f.host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
    expect(header).not.toBeNull();
    expect(header.textContent).toContain('4');
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelectorAll('.agent-turn-content[data-state="open"]')).toHaveLength(2);
    expect(f.host.querySelector('.agent-turn-content .conversation-turn-notice')?.textContent).toBe(
      '你已停止',
    );
    await act(async () => header.click());
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelectorAll('.agent-turn-content[data-state="open"]')).toHaveLength(0);
    expect(f.host.textContent).not.toContain('你已停止');
    expect(f.host.textContent).toContain('Continued work');
    await act(async () => header.click());
    expect(f.host.querySelectorAll('.agent-turn-content[data-state="open"]')).toHaveLength(2);
    expect(f.host.textContent).toContain('你已停止');
    expect(
      f.host.querySelectorAll('.conversation-trace-turn[data-instant-open="true"]'),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('cold history groups repeated explicit continuations but leaves ordinary later inputs separate', async () => {
  const f = fixture();
  const first = { ...run(), status: 'cancelled' as const, reason: 'service_shutdown' };
  const second = {
    ...run('second'),
    continuedFromRunId: 'r',
    conversationTurnId: 'r',
    status: 'cancelled' as const,
    reason: 'cancel_requested',
    createdAt: 8000,
    finishedAt: 10000,
  };
  const third = {
    ...run('third'),
    continuedFromRunId: 'second',
    conversationTurnId: 'r',
    createdAt: 20000,
    finishedAt: 22000,
  };
  const ordinary = { ...run('ordinary'), createdAt: 23000, finishedAt: 25000 };
  const read = (id: string, runId: string, seq: string) => ({
    ...message(id, 'tool', seq, id),
    runId,
    sourceIds: [`e-${id}`],
  });
  const model = desktopTranscript({
    storeId: 'store',
    sessionId: 's',
    traceTurns: true,
    messages: [
      message('root-input', 'user', '1', 'Root request'),
      read('first-read', 'r', '2'),
      read('second-read', 'second', '3'),
      read('third-read', 'third', '4'),
      { ...message('third-final', 'assistant', '5', 'Resumed final'), runId: 'third' },
      { ...message('fresh-input', 'user', '6', 'New request'), runId: 'ordinary' },
      read('ordinary-read', 'ordinary', '7'),
      { ...message('ordinary-final', 'assistant', '8', 'New final'), runId: 'ordinary' },
    ],
    runs: [first, second, third, ordinary],
    tools: ['first-read', 'second-read', 'third-read', 'ordinary-read'].map(tool),
  });
  try {
    await act(async () =>
      f.root.render(
        <Conversation
          {...model}
          traceTurns
          selected
          connected
          loading={false}
          saveReading={() => {}}
        />,
      ),
    );
    const headers = f.host.querySelectorAll<HTMLButtonElement>('button.agent-turn-summary');
    expect(headers).toHaveLength(2);
    expect(headers[0]!.textContent).toContain('6');
    expect(headers[1]!.textContent).toContain('2');
    expect(f.host.querySelectorAll('.agent-turn-status-label')).toHaveLength(2);
    expect(headers[0]!.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.textContent).not.toContain('你已停止');
    await act(async () => headers[0]!.click());
    expect(f.host.querySelectorAll('.agent-turn-content[data-state="open"]')).toHaveLength(3);
    expect(headers[1]!.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.textContent).toContain('Resumed final');
    expect(f.host.textContent).toContain('New final');
    expect(f.host.textContent?.match(/你已停止/g)).toHaveLength(1);
    await act(async () => headers[0]!.click());
    expect(f.host.querySelectorAll('.agent-turn-content[data-state="open"]')).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('empty continuation immediately shows one transient shimmering resuming status until new content', async () => {
  const f = fixture();
  const old = { ...run(), status: 'cancelled' as const, reason: 'cancel_requested' };
  const next = {
    ...run('next'),
    continuedFromRunId: 'r',
    conversationTurnId: 'r',
    status: 'running' as const,
    isActive: true,
    createdAt: 4000,
    finishedAt: null,
  };
  const input = message('root-input', 'user', '1', 'Original task');
  const oldTool = { ...message('old-read', 'tool', '2', 'Old read'), sourceIds: ['e-old-read'] };
  const model = (current: typeof next | typeof old, additions: ReturnType<typeof message>[] = []) =>
    desktopTranscript({
      messages: [input, oldTool, ...additions],
      runs: current === old ? [old] : [old, current],
      tools: [tool('old-read'), tool('new-read')],
      storeId: 'store',
      sessionId: 's',
      traceTurns: true,
    });
  const oldModel = model(old);
  const render = async (snapshot: ReturnType<typeof desktopTranscript>, pending = false) =>
    act(async () =>
      f.root.render(
        <Conversation
          {...snapshot}
          traceTurns
          selected
          connected
          loading={false}
          saveReading={() => {}}
          turnActivity={
            pending
              ? {
                  turnId: JSON.stringify(['native-run', 'store', 's', 'r']),
                  status: 'preparing',
                  responsePhase: 'resuming',
                }
              : snapshot.turnActivity
          }
        />,
      ),
    );
  const expectResuming = (shown: boolean) => {
    const status = f.host.querySelectorAll('.response-status');
    expect(status).toHaveLength(shown ? 1 : 0);
    if (shown) {
      expect(status[0]!.textContent).toBe('正在思考');
      expect(status[0]!.querySelector('span')?.className).toContain('motion-safe:shimmer');
    }
    expect(f.host.querySelectorAll('.agent-turn-summary')).toHaveLength(1);
    expect(f.host.querySelectorAll('[data-message-id="root-input"]')).toHaveLength(1);
  };
  try {
    await render(oldModel);
    expectResuming(false);
    await render(oldModel, true);
    expectResuming(true);
    await render(oldModel);
    expectResuming(false); // rejected or cancelled local submission
    const active = model(next);
    expect(active.turnActivity?.responsePhase).toBe('resuming');
    await render(active);
    expectResuming(true);
    const thought = {
      ...message('new-thought', 'assistant', '3', ''),
      runId: 'next',
      status: 'incomplete' as const,
      sourceIds: ['e-new-thought'],
      firstOutput: 'reasoning' as const,
    };
    const read = {
      ...message('new-read', 'tool', '3', 'New read'),
      runId: 'next',
      sourceIds: ['e-new-read'],
    };
    const prose = { ...message('new-text', 'assistant', '3', 'Continuing'), runId: 'next' };
    for (const first of [thought, read, prose]) {
      const now = model(next, [first]);
      expect(now.turnActivity?.responsePhase).not.toBe('resuming');
      await render(now);
      expectResuming(false);
    }
  } finally {
    await f.close();
  }
});

test('host shutdown during update never renders user stop, including cold history', async () => {
  const f = fixture();
  const messages: Message[] = [
    message('update-input', 'user', '1', '继续任务'),
    { ...message('update-partial', 'assistant', '2', '已经生成的内容'), status: 'incomplete' },
  ];
  const project = (reason: string, since: number) =>
    desktopTranscript({
      messages,
      runs: [{ ...run(), status: 'cancelled', reason }],
      tools: [],
      storeId: 'store',
      sessionId: 's',
      failureNoticesSince: since,
      traceTurns: true,
    });
  const draw = (reason: string, since: number) =>
    act(async () =>
      f.root.render(
        <Conversation
          {...project(reason, since)}
          traceTurns
          selected
          connected
          loading={false}
          saveReading={() => {}}
        />,
      ),
    );
  try {
    for (const since of [1000, 3001]) {
      await draw('service_shutdown', since);
      expect(f.host.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe('aborted');
      expect(f.host.textContent).toContain('已经生成的内容');
      expect(f.host.textContent).not.toMatch(/你已停止|你已中断|进行中/);
      await act(async () => f.root.render(null));
    }
    await draw('cancel_requested', 3001);
    expect(f.host.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe('cancelled');
    expect(f.host.textContent).toContain('你已停止');
  } finally {
    await f.close();
  }
});
