import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { Conversation } from '@kite-ai/ui/desktop';
import { act } from 'react';
import { desktopTranscript } from '../../../src/native-transcript';
import { NativeTranscriptDisplay } from '../../../src/native-transcript-display';
import type { NativeRunFact, NativeToolExecution } from '../../../src/tool-messages-bridge';
import { agentResultMessage, fixture, message, run } from './fixture';

const active: NativeRunFact = { ...run(), status: 'running', isActive: true, finishedAt: null };
const input = message('input', 'user', '1', '原任务');
const attempt = (
  number: number,
  status: 'failed' | 'running' | 'succeeded' = 'failed',
  runId = 'r',
): NativeToolExecution => ({
  id: `${runId}-${number}`,
  runId,
  sessionId: 's',
  originStoreId: 'store',
  rootWorkCommandId: 'work',
  rootWorkSeq: '1',
  kind: 'model',
  definitionId: 'model',
  definitionVersion: '1',
  resultRevision: '1',
  status,
  cancelRequestedAt: null,
  authorization: { dispatched: true },
  result:
    status === 'failed'
      ? {
          code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed',
          incomplete: true,
          modelFailure: { providerMessage: `failure-${runId}-${number}` },
        }
      : null,
  ...(number > 1 && {
    modelRetry: {
      attempt: number,
      previousExecutionId: `${runId}-${number - 1}`,
      maxAttempts: null,
      reason: 'connection_failed',
    },
  }),
});

function read(messages: Message[], executions: NativeToolExecution[], runs = [active]) {
  return desktopTranscript({
    storeId: 'store',
    sessionId: 's',
    traceTurns: true,
    tools: [],
    messages,
    executions,
    runs,
  });
}

function summaryReport(conversationTurnId?: string, seq = '3'): Message {
  const report = agentResultMessage('report', seq, '任务报告');
  return {
    ...report,
    runId: 'summary',
    sourceIds: [report.agentResult.sourceId],
    agentResult: { ...report.agentResult, parentRunId: 'r', conversationTurnId },
  };
}

function reader() {
  const f = fixture();
  const draw = (transcript: ReturnType<typeof read>, executionUnconfirmed = false) =>
    act(async () =>
      f.root.render(
        <Conversation
          {...transcript}
          turnActivity={
            transcript.turnActivity && { ...transcript.turnActivity, executionUnconfirmed }
          }
          selected
          connected
          traceTurns
          loading={false}
          historyEntryFacts={() => []}
          saveReading={() => {}}
          renderReasoning={(item, open) => open && <p>{item.reasoningSource}</p>}
        />,
      ),
    );
  const row = () => f.host.querySelector<HTMLElement>('.model-connection')!;
  return { ...f, draw, row };
}

export function registerReconnectTests() {
  test('two owner interruptions preserve the attempt count for the first empty Provider reply', () => {
    const interruption = { code: 'model_attempt_interrupted', incomplete: true };
    const first = { ...attempt(1), result: interruption };
    const second = {
      ...attempt(2),
      modelRetry: { previousExecutionId: first.id, attempt: 2, maxAttempts: null },
      result: interruption,
    };
    const third = {
      ...attempt(3),
      modelRetry: { previousExecutionId: second.id, attempt: 3, maxAttempts: null },
      result: {
        code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:stream_incomplete',
        incomplete: true,
        modelFailure: { detail: 'empty_response' },
      },
    };
    const fourth: NativeToolExecution = {
      ...attempt(4, 'running'),
      modelRetry: {
        previousExecutionId: third.id,
        attempt: 4,
        maxAttempts: 6,
        reason: 'stream_incomplete',
      },
    };
    const connectionRows = (facts: NativeToolExecution[]) =>
      read([input], facts).messages.filter((row) => row.systemKind === 'model_connection');
    expect(connectionRows([first, second, third, fourth])).toMatchObject([
      { status: 'running', text: '第 3/5 次重试', settled: false },
    ]);
    expect(connectionRows([first, third, fourth])).toEqual([]);
  });

  test('a cold retry through a Tool moves the original into activity only with its receipt and final', () => {
    const prefix: Message = {
      ...message('partial_r-1', 'assistant', '2', 'before'),
      status: 'incomplete',
      sourceIds: ['r-1'],
    };
    const step = {
      ...message('step', 'assistant', '3', ''),
      sourceIds: ['r-2'],
      toolCalls: [{ id: 'original', name: 'files.write', arguments: '{}' }],
    };
    const receipt = {
      ...message('receipt', 'tool', '4', 'done'),
      toolCallId: 'original',
      sourceIds: ['tool'],
    };
    const final = { ...message('final', 'assistant', '5', 'confirmed'), sourceIds: ['r-3'] };
    const first = {
      ...attempt(1),
      result: { code: 'model_attempt_interrupted', incomplete: true },
    };
    const second = {
      ...attempt(2, 'succeeded'),
      modelRetry: { previousExecutionId: first.id, attempt: 2, maxAttempts: null },
    };
    const tool: NativeToolExecution = {
      ...attempt(1, 'succeeded'),
      id: 'tool',
      kind: 'tool',
      definitionId: 'files.write',
    };
    const last = { ...attempt(3, 'succeeded'), modelRetry: undefined };
    const project = (
      rows: Message[],
      facts: NativeToolExecution[] = [first, second, tool, last],
    ) => {
      const { messages } = read([input, prefix, ...rows], facts, [run()]);
      const fragments = messages.filter((entry) => entry.id === prefix.id);
      expect(fragments).toHaveLength(1);
      return fragments[0]!.interruptedReplyInActivity;
    };
    const rows = [step, receipt, final];
    expect(project(rows)).toBe(true);
    expect(project([step, final])).toBeUndefined();
    expect(project([step, receipt])).toBeUndefined();
    expect(project([step, { ...receipt, toolCallId: 'foreign' }, final])).toBeUndefined();
    expect(
      project(rows, [first, { ...second, modelRetry: undefined }, tool, last]),
    ).toBeUndefined();
    expect(project(rows, [first, second, tool, { ...last, rootWorkSeq: '2' }])).toBeUndefined();
    expect(
      project(rows, [first, second, { ...tool, status: 'outcome_unknown' }, last]),
    ).toBeUndefined();
  });

  test('an automatic summary updates the original user Turn reconnect in place', async () => {
    const f = reader();
    const parent = run();
    const summary = { ...active, id: 'summary', agentContinuationOf: 'r', conversationTurnId: 'r' };
    const report = summaryReport('r');
    const original = [
      input,
      { ...message('reply', 'assistant', '2', '原回复'), sourceIds: ['r-2'] },
    ];
    const attempts = [attempt(1), attempt(2, 'succeeded')];
    const all = [...attempts, attempt(1, 'failed', 'summary'), attempt(2, 'running', 'summary')];
    const runs = [parent, summary];
    try {
      await f.draw(read(original, attempts, [parent]));
      const first = f.row();
      const button = first.querySelector('button')!;
      await act(async () => button.click());
      expect(first.textContent).toContain('failure-r-1');
      // A Run can be observed before the saved report establishes its visible segment.
      await f.draw(read(original, all, runs));
      expect(f.row()).toBe(first);
      expect(first.textContent).toContain('failure-r-1');
      const current = read([...original, report], all, runs);
      await f.draw(current);
      expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(1);
      expect(f.host.querySelectorAll('.model-connection')).toHaveLength(1);
      expect(f.row()).toBe(first);
      expect(first.textContent).toContain('failure-summary-1');
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(first.querySelector('[data-moving]')).not.toBeNull();
      await f.draw(current, true);
      expect(first.querySelector('[data-moving]')).toBeNull();
      await f.draw(current);
      expect(first.querySelector('[data-moving]')).not.toBeNull();

      const completed = read(
        [
          ...original,
          report,
          {
            ...message('final', 'assistant', '4', '汇总回复'),
            runId: 'summary',
            sourceIds: ['summary-2'],
          },
        ],
        [...all.slice(0, -1), attempt(2, 'succeeded', 'summary')],
        [parent, { ...summary, isActive: false, status: 'completed', finishedAt: 5000 }],
      );
      await f.draw(completed);
      expect(f.row()).toBe(first);
      expect(first.querySelector('[data-moving]')).toBeNull();
      await act(async () => f.root.render(null));
      await f.draw(completed);
      expect(f.host.querySelectorAll('.model-connection')).toHaveLength(1);
      expect(f.host.textContent).toContain('汇总回复');
      await act(async () => f.row().querySelector('button')!.click());
      expect(f.row().textContent).toContain('failure-summary-1');

      // The recipient can differ from the Run that originally launched the child.
      const other = read(
        [
          ...original,
          { ...message('new', 'user', '3', '新任务'), runId: 'new' },
          summaryReport('new', '4'),
        ],
        all,
        [parent, run('new'), { ...summary, conversationTurnId: 'new' }],
      );
      expect(other.messages.filter((item) => item.modelReconnectTurnId)).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  test('another interruption keeps the opened reasoning, focus and original trace boundary', async () => {
    const f = reader();
    const messages: Message[] = [
      input,
      ...[1, 2].map((index) => ({
        ...message(`thought-${index}`, 'assistant', String(index + 1), ''),
        firstOutput: 'reasoning' as const,
        status: 'incomplete' as const,
        sourceIds: [`r-${index}`],
      })),
    ];
    try {
      await f.draw(read(messages, [attempt(1), attempt(2, 'running')]));
      const trigger = f.host.querySelectorAll<HTMLButtonElement>('.conversation-trace-trigger')[1]!;
      await act(async () => {
        trigger.focus();
        trigger.click();
      });
      const body = f.host.querySelector('.conversation-reasoning-body')!;
      expect(body.textContent).toContain('thought-2');
      const first = f.row();
      for (const executions of [
        [attempt(1), attempt(2)],
        [attempt(1), attempt(2), attempt(3, 'running')],
      ]) {
        await f.draw(read(messages, executions));
        expect(f.row()).toBe(first);
        expect(f.host.querySelectorAll('.conversation-trace-trigger')).toHaveLength(2);
        expect(f.host.querySelector('.conversation-reasoning-body')).toBe(body);
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(f.dom.window.document.activeElement).toBe(trigger);
      }
      expect(first.querySelector('[data-moving]')).not.toBeNull();
    } finally {
      await f.close();
    }
  });

  test('late summary ownership and earlier retries take over once during a held history read', () => {
    const summary = { ...run('summary'), agentContinuationOf: 'r' };
    const messages = [
      input,
      { ...message('reply', 'assistant', '2', '原回复'), sourceIds: ['r-2'] },
      summaryReport(),
      {
        ...message('final', 'assistant', '4', '汇总回复'),
        runId: summary.id,
        sourceIds: ['summary-2'],
      },
    ];
    const recent = [attempt(1, 'failed', summary.id), attempt(2, 'succeeded', summary.id)];
    const all = [attempt(1), attempt(2, 'succeeded'), ...recent];
    const runs = [run(), { ...summary, conversationTurnId: 'r' }];
    const current = read(messages, all, runs);
    const options = {
      bridge: {},
      boundary: 'store',
      key: 's',
      messages,
      replies: [],
      unavailable: false,
      complete: true,
      loading: false,
    };
    const order = (reading: ReturnType<typeof read>) =>
      reading.messages.map((item) => (item.modelReconnectTurnId ? 'reconnect' : item.id));
    for (const earlier of [read(messages, all, [run(), summary]), read(messages, recent, runs)]) {
      const display = new NativeTranscriptDisplay();
      display.project({ ...options, transcript: earlier });
      const held = display.project({ ...options, transcript: current, loading: true });
      expect(order(held).filter((id) => id === 'reconnect')).toHaveLength(1);
      expect(order(held)).toEqual(order(current));
    }
  });

  test('reconnect stays before the resumed partial answer throughout metadata refresh', async () => {
    const f = reader();
    const messages: Message[] = [
      input,
      {
        ...message('partial', 'assistant', '2', '部分正文'),
        status: 'incomplete',
        firstOutput: 'content',
        sourceIds: ['r-2'],
      },
    ];
    const display = new NativeTranscriptDisplay();
    const options = {
      bridge: {},
      boundary: 'store',
      key: 's',
      messages,
      replies: [],
      unavailable: false,
      complete: true,
      loading: false,
    };
    try {
      const before = read(messages, [attempt(1), attempt(2)]);
      await f.draw(display.project({ ...options, transcript: before }));
      const first = f.row();
      const partial = f.host.querySelector('[data-message-id="partial"]');
      expect(partial).not.toBeNull();
      const transcript = read(messages, [attempt(1), attempt(2), attempt(3, 'running')]);
      for (const loading of [true, false]) {
        await f.draw(display.project({ ...options, transcript, loading }));
        expect(f.host.querySelectorAll('.model-connection')).toHaveLength(1);
        expect(f.row()).toBe(first);
        expect(first.querySelector('[data-moving]')).not.toBeNull();
        expect(f.host.querySelector('[data-message-id="partial"]')).toBe(partial);
        expect(f.host.textContent).toMatch(/正在尝试重连.*部分正文/u);
      }
    } finally {
      await f.close();
    }
  });
}
