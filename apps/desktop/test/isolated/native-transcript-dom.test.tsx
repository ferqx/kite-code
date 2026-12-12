import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { Conversation, MessageContent, SessionPage, ToolActivity } from '@kite-ai/ui/desktop';
import { act } from 'react';
import type { NativeBridge, NativeRequest, NativeSelection } from '../../src/native-bridge';
import { desktopTranscript, useNativeRuns } from '../../src/native-transcript';
import type {
  NativeRunFact,
  NativeToolMessageFact,
  NativeToolRunPage,
} from '../../src/tool-messages-bridge';
import { fixture, message, run, tool } from './native-transcript-dom/fixture';
import { registerHistoryTests } from './native-transcript-dom/history.cases';
import { registerStreamingTests } from './native-transcript-dom/streaming.cases';
import { registerToolsTests } from './native-transcript-dom/tools.cases';

registerStreamingTests();
registerHistoryTests();
registerToolsTests();

test('original ask receipts show human answers and cancellation of information without changing a running Tool owner into a stopped Run', async () => {
  const f = fixture();
  const messages = [
    { ...message('answer', 'tool', '1', 'recorded answer'), sourceIds: ['e-answer'] },
    { ...message('cancel', 'tool', '2', '{"cancelled":true}'), sourceIds: ['e-cancel'] },
  ];
  const questions = [
    { id: 'q1', question: '主线' },
    { id: 'q2', question: '补充' },
  ];
  const facts: NativeToolMessageFact[] = [
    {
      messageId: 'answer',
      executionId: 'e-answer',
      definitionId: 'ask_user',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      ask: { questions, answers: { q1: '保留原代码', q2: '原文 雪🙂\r\n' } },
    },
    {
      messageId: 'cancel',
      executionId: 'e-cancel',
      definitionId: 'ask_user',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      ask: { questions, cancelled: true },
    },
  ];
  const transcript = desktopTranscript({
    messages,
    runs: [
      { ...run(), status: 'running', isActive: true, finishedAt: null, createdAt: Date.now() },
    ],
    tools: facts,
    storeId: 'store',
    sessionId: 's',
  });
  try {
    await act(async () =>
      f.root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="ask"
          readingKey="s"
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          renderToolActivity={(group, state) => (
            <ToolActivity {...state} messages={group} renderChildren={() => null} />
          )}
        />,
      ),
    );
    expect(f.host.querySelector('.agent-turn')!.getAttribute('data-turn-status')).toBe('running');
    const aggregate = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    expect(aggregate.textContent).toContain('询问用户');
    await act(async () => aggregate.click());
    expect(
      f.host.querySelector('article[aria-label="询问用户 · 2 项 · 已取消回答"]'),
    ).not.toBeNull();
    const receipts = [
      ...f.host.querySelectorAll<HTMLButtonElement>(
        '.tool-activity-steps button.tool-activity-summary',
      ),
    ];
    expect(receipts).toHaveLength(2);
    await act(async () => receipts[0]!.click());
    expect(f.host.querySelector('.tool-ask-answers')!.textContent).toContain('主线：保留原代码');
    expect(f.host.querySelector('.tool-ask-answers')!.textContent).toContain('原文 雪🙂\r\n');
    expect(f.host.querySelector('.tool-ask-answers')!.textContent).not.toContain('q1-o1');
    await act(async () => receipts[1]!.click());
    expect(f.host.querySelectorAll('.tool-ask-answers')[1]!.textContent).toBe('已取消回答');
    expect(f.host.querySelector('.agent-turn')!.getAttribute('data-turn-status')).toBe('running');
    expect(f.host.querySelector('[aria-label="复制本轮Agent回复"]')).toBeNull();
    expect(
      transcript.messages.filter((model) => model.role === 'tool').map((model) => model.status),
    ).toEqual(['completed', 'completed']);
  } finally {
    await f.close();
  }
});

test('same reading identity retains terminal Conversation nodes and manual process expansion while fresh metadata is held; current facts and explicit missing win', async () => {
  const f = fixture(),
    requests: NativeRequest[] = [];
  const messages = Array.from({ length: 33 }, (_, i) => [
    { ...message(`u-${i}`, 'user', String(i * 3 + 1), `user ${i}`), runId: `r-${i}` },
    {
      ...message(`p-${i}`, 'assistant', String(i * 3 + 2), `process ${i}`),
      runId: `r-${i}`,
      toolCalls: [{ id: `call-${i}`, name: 'files.read', arguments: '{}' }],
    },
    { ...message(`f-${i}`, 'assistant', String(i * 3 + 3), `final ${i}`), runId: `r-${i}` },
  ]).flat();
  const held: {
    request: Extract<NativeRequest, { method: 'toolMessages.runs' }>;
    release: (page: NativeToolRunPage) => void;
  }[] = [];
  const page = (
    request: Extract<NativeRequest, { method: 'toolMessages.runs' }>,
    runs: NativeRunFact[],
  ): NativeToolRunPage => ({
    kind: 'toolMessages.runs',
    readId: request.readId,
    scope: {
      generation: request.generation,
      viewSelection: request.viewSelection,
      historyEpoch: request.historyEpoch,
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
    },
    runs,
  });
  const bridge: NativeBridge = {
    watch: () => () => {},
    request: async (request) => {
      requests.push(request);
      if (request.method !== 'toolMessages.runs') return null;
      if (request.historyEpoch === 0)
        return page(
          request,
          request.messageIds.map((id) => run(`r-${id.split('-').at(-1)}`)),
        );
      return new Promise<NativeToolRunPage>((release) => held.push({ request, release }));
    },
  };
  function Harness({
    epoch,
    current = [],
    session = 's',
    viewSelection = 2,
  }: {
    epoch: number;
    current?: NativeRunFact[];
    session?: string;
    viewSelection?: number;
  }) {
    const selection = {
      storeId: 'store',
      viewSelection,
      viewGeneration: 1,
      session: { id: session, workspaceId: 'w' },
      runs: current,
      executions: [],
    } as unknown as NativeSelection;
    const facts = useNativeRuns({
      bridge,
      generation: 1,
      selection,
      historyEpoch: epoch,
      messages: session === 's' ? messages : [],
      observationRevision: epoch + 1,
    });
    const transcript = desktopTranscript({
      messages: session === 's' ? messages : [],
      runs: facts.runs,
      tools: [],
      storeId: 'store',
      sessionId: session,
    });
    return (
      <SessionPage
        workspaces={[]}
        sessionLabel={session}
        readingKey={session}
        loading={false}
        connected
        connectionLabel="local"
        actions={{}}
        messages={transcript.messages}
        turnActivity={transcript.turnActivity}
        renderMessageContent={(model) => <MessageContent text={model.text} />}
      />
    );
  }
  try {
    await act(async () => f.root.render(<Harness epoch={0} />));
    const nodes = [...f.host.querySelectorAll<HTMLElement>('.agent-turn')];
    expect(nodes).toHaveLength(33);
    await act(async () =>
      f.root.render(<Harness epoch={0} current={[{ ...run('r-0'), status: 'cancelled' }]} />),
    );
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('cancelled');
    await act(async () => f.root.render(<Harness epoch={0} />));
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('cancelled');
    await act(async () =>
      f.root.render(
        <Harness
          epoch={0}
          current={[{ ...run('r-0'), status: 'running', isActive: true, finishedAt: null }]}
        />,
      ),
    );
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('running');
    await act(async () => f.root.render(<Harness epoch={0} />));
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('running');
    await act(async () =>
      f.root.render(<Harness epoch={0} current={[{ ...run('r-0'), status: 'interrupted' }]} />),
    );
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('aborted');
    await act(async () => f.root.render(<Harness epoch={0} />));
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('aborted');
    await act(async () => f.root.render(<Harness epoch={0} current={[run('r-0')]} />));
    await act(async () => f.root.render(<Harness epoch={0} />));
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('completed');
    const toggle = nodes[32]!.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await act(async () => f.root.render(<Harness epoch={1} />));
    expect(held[0]!.request.messageIds).toHaveLength(32);
    expect(
      [...f.host.querySelectorAll('.agent-turn')].every((node, index) => node === nodes[index]) &&
        f.host.querySelectorAll('.agent-turn').length === nodes.length,
    ).toBe(true);
    expect(nodes[32]!.isConnected).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const first = held[0]!;
    await act(async () =>
      first.release(
        page(
          first.request,
          first.request.messageIds.flatMap((id) => {
            const index = id.split('-').at(-1)!;
            return index === '1'
              ? []
              : [
                  {
                    ...run(`r-${index}`),
                    ...(index === '0' ? { status: 'failed' as const, reason: 'new fact' } : {}),
                  },
                ];
          }),
        ),
      ),
    );
    const second = held[1]!;
    expect(second.request.messageIds).toEqual(['f-32']);
    const whileHeld = [...f.host.querySelectorAll('.agent-turn')];
    expect(whileHeld).toHaveLength(33);
    expect(whileHeld.every((node, index) => node === nodes[index])).toBe(true);
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('completed');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // The historical refresh publishes only after all of its pages are admitted.
    await act(async () => second.release(page(second.request, [run('r-32')])));
    expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(32);
    expect(f.host.querySelectorAll('.agent-turn')[31]).toBe(nodes[32]);
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('failed');
    expect(nodes[1]!.isConnected).toBe(false);
    expect(nodes[32]!.isConnected).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await act(async () =>
      f.root.render(<Harness epoch={1} current={[{ ...run('r-32'), status: 'cancelled' }]} />),
    );
    expect(nodes[32]!.getAttribute('data-turn-status')).toBe('cancelled');
    expect(nodes[32]!.querySelectorAll('button.agent-turn-summary')).toHaveLength(0);
    expect(nodes[32]!.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
      'open',
    );
    await act(async () => f.root.render(<Harness epoch={2} />));
    expect(nodes[32]!.getAttribute('data-turn-status')).toBe('cancelled');
    expect(nodes[32]!.isConnected).toBe(true);
    await act(async () =>
      f.root.render(
        <Harness
          epoch={2}
          current={[
            { ...run('r-32'), status: 'running', isActive: true, finishedAt: null },
            { ...run('r-0'), status: 'interrupted' },
          ]}
        />,
      ),
    );
    expect(nodes[32]!.getAttribute('data-turn-status')).toBe('running');
    expect(nodes[0]!.getAttribute('data-turn-status')).toBe('aborted');
    await act(async () => f.root.render(<Harness epoch={3} />));
    expect(nodes[32]!.isConnected).toBe(false);
    expect(nodes[0]!.isConnected).toBe(false);
    expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(30);
    await act(async () => f.root.render(<Harness epoch={3} viewSelection={3} />));
    expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(0);
    await act(async () => f.root.render(<Harness epoch={2} session="foreign" />));
    expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(0);
    const late = held.at(-1)!;
    await act(async () => late.release(page(late.request, [run('r-0')])));
    expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(0);
    expect(
      requests
        .filter((request) => request.method === 'toolMessages.runs')
        .map((request) => request.historyEpoch),
    ).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(
      requests.every(
        (request) =>
          request.method === 'toolMessages.runs' || request.method === 'toolMessages.close',
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('automatic compression hides running status only for the matching active Run', async () => {
  const f = fixture();
  const input = {
    messages: [message('u-compress', 'user', '1', '了解项目')],
    runs: [{ ...run(), status: 'running' as const, isActive: true, finishedAt: null }],
    tools: [],
    storeId: 'store',
    sessionId: 's',
  };
  const progress = { runId: 'r', originStoreId: 'store', phase: 'summarizing' as const };
  const render = async (compressionProgress?: NativeSelection['compressionProgress']) => {
    const transcript = desktopTranscript({ ...input, compressionProgress });
    await act(async () =>
      f.root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="compression"
          readingKey="s"
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          traceTurns
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          renderMessageContent={(model) => <p>{model.text}</p>}
        />,
      ),
    );
    return transcript;
  };
  try {
    for (const phase of ['preparing', 'summarizing', 'validating'] as const) {
      const transcript = await render({ ...progress, phase });
      expect(f.host.querySelector('.context-compacted')).toBeNull();
      expect(transcript.turnActivity).toMatchObject({ hideRunningStatus: true });
      expect(f.host.textContent).not.toContain('进行中');
      expect(transcript.messages.some((model) => model.finalReply)).toBe(false);
    }
    expect(
      (await render({ ...progress, originStoreId: 'other-store' })).turnActivity?.hideRunningStatus,
    ).toBeFalsy();
    expect(f.host.querySelector('.context-compacted')).toBeNull();
    expect(
      (await render({ ...progress, runId: 'other-run' })).turnActivity?.hideRunningStatus,
    ).toBeFalsy();
    expect(f.host.querySelector('.context-compacted')).toBeNull();
    await render();
    expect(f.host.querySelector('.context-compacted')).toBeNull();
    expect(f.host.textContent).not.toContain('压缩完成');
    const cold = desktopTranscript({ ...input, runs: [run()], compressionProgress: progress });
    expect(cold.messages.some((model) => model.systemKind === 'compaction')).toBe(false);
  } finally {
    await f.close();
  }
});

test('compression keeps its DOM row and order when the hot View hands over before history catches up', async () => {
  const f = fixture();
  const initial = message('u-compress', 'user', '1', '了解项目');
  const before = message('before-compress', 'assistant', '2', '先检查项目');
  const summary: Message = {
    ...message('actual-summary-message', 'assistant', '3', 'PRIVATE SUMMARY'),
    sourceIds: ['summary-execution'],
    compression: {
      id: 'compression',
      trigger: 'automatic',
      status: 'completed',
      accounting: { basis: 'local-context-estimate-v1', beforeTokens: 102400, afterTokens: 20480 },
    },
  };
  const after = message('after-compress', 'assistant', '4', '压缩后继续处理');
  const progress = {
    runId: 'r',
    originStoreId: 'store',
    executionId: 'summary-execution',
    phase: 'preparing' as const,
  };
  const input = {
    messages: [initial, before],
    runs: [{ ...run(), status: 'running' as const, isActive: true, finishedAt: null }],
    tools: [],
    storeId: 'store',
    sessionId: 's',
  };
  const render = async (options: {
    messages?: Message[];
    compressionMessages?: Message[];
    compressionProgress?: NativeSelection['compressionProgress'];
  }) => {
    const transcript = desktopTranscript({ ...input, ...options });
    await act(async () =>
      f.root.render(
        <Conversation
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          loading={false}
          selected
          connected
          saveReading={() => {}}
        />,
      ),
    );
    return transcript;
  };
  try {
    for (const phase of ['preparing', 'summarizing', 'validating'] as const) {
      await render({ compressionProgress: { ...progress, phase } });
      expect(f.host.querySelector('.context-compacted')).toBeNull();
      expect(f.host.textContent).toContain('先检查项目');
    }
    // The same View confirms publication, but the independent history GET is held.
    await render({ compressionMessages: [{ ...summary, content: '' }] });
    const row = f.host.querySelector('.context-compacted')!;
    const line = row.querySelector('[data-slot="trace-line"]');
    const title = line?.querySelector('[data-slot="trace-title"]');
    const icon = row.querySelector('[data-slot="trace-icon"][aria-hidden="true"] > svg');
    expect(icon?.tagName).toBe('svg');
    const result = title?.querySelector('.context-compression-result');
    expect(result?.firstElementChild?.textContent).toBe('上下文已压缩至约 20K tokens');
    expect(result?.lastElementChild?.textContent).toBe('压缩前约 100K');
    expect(result?.querySelector('strong')?.textContent).toBe('20K');
    expect(title?.getAttribute('title')).toBe(
      '估算的上下文 token 数从 102400 变为 20480，减少约 80%',
    );
    expect(line?.hasAttribute('data-status')).toBe(false);
    // A newer streamed message can arrive before that history GET as well.
    const pending = await render({
      messages: [initial, before, after],
      compressionMessages: [{ ...summary, content: '' }],
    });
    expect(pending.messages.filter((entry) => entry.systemKind === 'compaction')).toHaveLength(1);
    expect(pending.messages.find((entry) => entry.systemKind === 'compaction')?.id).toBe(
      summary.id,
    );
    expect(f.host.querySelector('.context-compacted') === row).toBe(true);
    expect(
      row.compareDocumentPosition(
        f.host.querySelector('.agent-turn-process-messages')!.lastElementChild!,
      ) & 4,
    ).toBe(4);
    await render({ messages: [initial, before, summary, after] });
    expect(f.host.querySelector('.context-compacted') === row).toBe(true);
    expect(f.host.textContent).not.toContain('PRIVATE SUMMARY');
    const oldView: Message = {
      ...summary,
      compression: { ...summary.compression!, status: 'running' },
    };
    await render({ messages: [initial, before, summary, after], compressionMessages: [oldView] });
    const savedResult = row.querySelector('.context-compression-result');
    expect(savedResult?.firstElementChild?.textContent).toBe('上下文已压缩至约 20K tokens');
    expect(savedResult?.lastElementChild?.textContent).toBe('压缩前约 100K');
    expect(f.host.querySelector('.context-compacted') === row).toBe(true);
  } finally {
    await f.close();
  }
});

test('View-only compression facts insert without sorting already-projected original input history, and updates keep that position', () => {
  // The complete business Message occupies an earlier display position after
  // historical input de-duplication; its physical seq intentionally stays 3.
  const business = {
    ...message('business-original', 'user', '3', '真人原输入与附件'),
    sourceIds: ['original-input'],
    files: [{ name: 'original.txt', uri: 'file:///workspace/original.txt' }],
  };
  const interpretation = message('interpretation', 'assistant', '2', '原解释');
  const reply = message('reply', 'assistant', '4', '原回复');
  const compression = (
    id: string,
    seq: string,
    status: 'running' | 'completed' = 'completed',
  ): Message => ({
    ...message(id, 'assistant', seq, 'PRIVATE SUMMARY BYTES'),
    sourceIds: [`execution-${id}`],
    compression: { id: `compression-${id}`, trigger: 'automatic', status },
  });
  const input = {
    runs: [{ ...run(), status: 'running' as const, isActive: true, finishedAt: null }],
    tools: [],
    storeId: 'store',
    sessionId: 's',
  };
  const order = (messages: Message[], facts: Message[]) => {
    const output = desktopTranscript({ ...input, messages, compressionMessages: facts }).messages;
    expect(output.some((row) => row.text.includes('PRIVATE SUMMARY BYTES'))).toBe(false);
    return output
      .filter((row) => !['turn_timing', 'turn_terminal'].includes(row.systemKind ?? ''))
      .map((row) => row.id);
  };
  const after = compression('after', '5');
  expect(order([business, interpretation, reply], [after])).toEqual([
    'business-original',
    'interpretation',
    'reply',
    'after',
  ]);
  const laterReply = { ...reply, seq: '6' };
  const last = compression('last', '7');
  expect(order([business, interpretation, laterReply], [last, after])).toEqual([
    'business-original',
    'interpretation',
    'after',
    'reply',
    'last',
  ]);
  // Once history owns a compression row, a View refresh updates its status
  // in place even when that row's surrounding display order is not seq order.
  const historical = compression('historical', '5', 'running');
  const updated = {
    ...historical,
    compression: { ...historical.compression!, status: 'completed' as const },
  };
  const history = [business, historical, interpretation, laterReply];
  expect(order(history, [updated, updated])).toEqual([
    'business-original',
    'historical',
    'interpretation',
    'reply',
  ]);
  const output = desktopTranscript({
    ...input,
    messages: history,
    compressionMessages: [updated],
  }).messages;
  expect(output.find((row) => row.id === historical.id)?.status).toBe('completed');
  expect(history.map((row) => row.id)).toEqual([
    'business-original',
    'historical',
    'interpretation',
    'reply',
  ]);
  expect(business).toMatchObject({
    seq: '3',
    sourceIds: ['original-input'],
    files: [{ name: 'original.txt', uri: 'file:///workspace/original.txt' }],
  });
});

test('compression View facts are scope-bound, preserve history and distinguish attempts', () => {
  const original = message('u', 'user', '1', '原任务');
  const summary: Message = {
    ...message('summary', 'assistant', '2', ''),
    sourceIds: ['old-execution'],
    compression: { id: 'old-compression', trigger: 'automatic', status: 'completed' },
  };
  const input = {
    messages: [original, summary],
    runs: [{ ...run(), status: 'running' as const, isActive: true, finishedAt: null }],
    tools: [],
    storeId: 'store',
    sessionId: 's',
  };
  const transcript = desktopTranscript({
    ...input,
    compressionMessages: [
      { ...summary, id: 'foreign-session', sessionId: 'other' },
      { ...summary, id: 'foreign-run', runId: 'other' },
      { ...summary, id: 'ordinary-message', compression: undefined },
      {
        ...summary,
        id: 'fork',
        originMessage: { storeId: 'store', sessionId: 's', messageId: summary.id, runId: 'r' },
      },
    ],
    compressionProgress: {
      runId: 'r',
      originStoreId: 'store',
      executionId: 'new-execution',
      phase: 'preparing',
    },
  });
  const rows = transcript.messages.filter((entry) => entry.systemKind === 'compaction');
  expect(rows).toHaveLength(1);
  expect(rows[0]?.id).toBe(summary.id);
  expect(transcript.turnActivity?.hideRunningStatus).toBe(true);
  expect(transcript.messages.some((entry) => entry.id === 'foreign-session')).toBe(false);
  expect(transcript.messages.some((entry) => entry.id === 'foreign-run')).toBe(false);
  expect(transcript.messages.some((entry) => entry.id === 'ordinary-message')).toBe(false);
  expect(transcript.messages.some((entry) => entry.id === 'fork')).toBe(false);
});

test('real Core compression, later tool work and completion remain distinct through HTTP, generated Client and Native transcript', async () => {
  const { mkdtempSync, realpathSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { createRuntime } = await import('@kite-ai/agent');
  const { openSqliteStore } = await import('@kite-ai/agent/sqlite');
  const { createClient } = await import('@kite-ai/client');
  const { startService } = await import('@kite-ai/service');
  const { selectProfile } = await import('@kite-ai/agent/profile');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'native-compression-transcript-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const storeId = (await store.getMetadata()).storeId;
  const gate = () => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { release, promise };
  };
  const toolGate = gate(),
    finalGate = gate();
  let normalCalls = 0,
    toolCalls = 0,
    completionEntered = false;
  const finishRun = store.finishRun.bind(store);
  store.finishRun = async (input) => {
    if (input.status === 'completed') {
      completionEntered = true;
      await finalGate.promise;
    }
    return finishRun(input);
  };
  const runtime = createRuntime({
    store,
    modelId: 'local-fixed',
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'owned' };
      },
    },
    compressor: {
      id: 'fixture.compression',
      version: '1',
      async shouldCompress(input) {
        return (
          normalCalls > 0 &&
          !input.messages.some((entry) =>
            entry.sourceIds?.some((id) => id.startsWith('compression-')),
          )
        );
      },
      async prepare() {
        return { instructions: 'OWNED_SUMMARIZE', snapshot: {} };
      },
      async validateSummary() {
        return true;
      },
    },
    model: {
      async *stream(request) {
        if (request.messages.some((entry) => entry.content.includes('OWNED_SUMMARIZE'))) {
          yield {
            type: 'text_delta',
            text: 'This is an internal compression summary, not an answer.',
          };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
        } else if (++normalCalls <= 2) {
          yield {
            type: 'tool_call',
            id: `call-${normalCalls}`,
            name: 'local.check',
            arguments: '{}',
          };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 1, outputTokens: 1 },
          };
        } else {
          yield { type: 'text_delta', text: 'Actual final answer after both tools.' };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
        }
      },
    },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'local.check',
            version: '1',
            description: 'Local fixed check',
            inputSchema: { type: 'object' },
            async execute() {
              if (++toolCalls === 2) await toolGate.promise;
              return { outcome: 'succeeded', content: 'checked' };
            },
          },
        ],
      },
    ],
  });
  const target = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    profile: target,
    buildId: 'compression-native',
    subjectId: 'owner',
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: { profile: target, apiMajor: 1, requiredCapabilities: ['commands', 'sessions'] },
  });
  const until = async (read: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!read()) {
      if (Date.now() > deadline) throw Error('compression_native_timeout');
      await Bun.sleep(5);
    }
  };
  const read = async () => {
    const view = await client.getView('s');
    return {
      view,
      transcript: desktopTranscript({
        messages: view.messages,
        runs: view.runs,
        tools: [],
        storeId,
        sessionId: 's',
        compressionProgress: view.compressionProgress,
      }),
    };
  };
  try {
    await client.connect();
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await client.createSession({
      expectedStoreId: storeId,
      sessionId: 's',
      workspaceId: 'w',
      commandId: 'create',
      title: 'compression',
    });
    await client.startRun('s', {
      expectedStoreId: storeId,
      commandId: 'work',
      kind: 'run.start',
      content: 'Finish both local checks and report.',
    });
    await until(() => toolCalls === 2);
    const middle = await read();
    const summary = middle.view.messages.find((entry) => entry.compression)!;
    expect(summary.compression?.status).toBe('completed');
    expect(middle.view.runs[0]?.isActive).toBe(true);
    expect(middle.transcript.messages.find((entry) => entry.id === summary.id)).toMatchObject({
      role: 'system',
      systemKind: 'compaction',
      title: '已压缩上下文',
    });
    expect(middle.transcript.messages.some((entry) => entry.finalReply)).toBe(false);
    toolGate.release();
    await until(() => completionEntered);
    const candidate = await read();
    expect(
      candidate.view.messages.find((entry) => entry.content.includes('Actual final answer'))
        ?.status,
    ).toBe('complete');
    expect(candidate.transcript.messages.some((entry) => entry.finalReply)).toBe(false);
    finalGate.release();
    await runtime.waitForCommand('work');
    const completed = await read();
    expect(
      completed.transcript.messages.filter((entry) => entry.finalReply).map((entry) => entry.text),
    ).toEqual(['Actual final answer after both tools.']);
    expect(
      completed.transcript.messages.find((entry) => entry.id === summary.id)?.finalReply,
    ).toBeUndefined();
    const finalMessage = completed.view.messages.find(
      (entry) => !entry.compression && entry.content.includes('Actual final answer'),
    )!;
    const verified = await client.getModelOutput('s', finalMessage.sourceIds![0]!);
    const copyReady = desktopTranscript({
      messages: completed.view.messages,
      runs: completed.view.runs,
      tools: [],
      storeId,
      sessionId: 's',
      fullReply: (entry) => (entry.id === finalMessage.id ? verified.output.content : undefined),
    });
    expect(copyReady.messages.find((entry) => entry.id === finalMessage.id)?.copyText).toBe(
      'Actual final answer after both tools.',
    );
    expect(copyReady.messages.find((entry) => entry.id === summary.id)?.copyText).toBeUndefined();
    expect(normalCalls).toBe(3);
    expect(toolCalls).toBe(2);
  } finally {
    toolGate.release();
    finalGate.release();
    client.disposeNetwork();
    await service.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test('cold compression outcomes stay separators without summary prose or final-copy controls; validating deduplicates its in-flight Model', async () => {
  const f = fixture();
  const labels = {
    running: null,
    completed: '已压缩上下文',
    failed: '上下文压缩失败',
    cancelled: '上下文压缩已取消',
    unpublished: '上下文压缩未发布',
  };
  const project = (
    status: keyof typeof labels,
    progress?: NativeSelection['compressionProgress'],
    trigger: 'automatic' | 'manual' = 'automatic',
  ) =>
    desktopTranscript({
      storeId: 'store',
      sessionId: 's',
      tools: [],
      runs: [
        {
          ...run(),
          ...(progress ? { status: 'running' as const, isActive: true, finishedAt: null } : {}),
        },
      ],
      messages: [
        {
          ...message('summary-status', 'assistant', '1', 'Internal summary must stay hidden'),
          sourceIds: ['summary-execution'],
          compression: { id: 'c', trigger, status },
        },
      ],
      compressionProgress: progress,
    });
  try {
    for (const status of Object.keys(labels) as (keyof typeof labels)[]) {
      const transcript = project(status);
      await act(async () =>
        f.root.render(
          <SessionPage
            workspaces={[]}
            sessionLabel="compression"
            readingKey={status}
            loading={false}
            connected
            connectionLabel="local"
            actions={{}}
            messages={transcript.messages}
          />,
        ),
      );
      const summary = f.host.querySelector<HTMLButtonElement>('.agent-turn-summary');
      if (summary?.getAttribute('aria-expanded') === 'false')
        await act(async () => summary.click());
      expect(f.host.querySelectorAll('.context-compacted')).toHaveLength(
        status === 'running' ? 0 : 1,
      );
      expect(f.host.querySelector('.context-compacted')?.textContent ?? null).toBe(labels[status]);
      expect(f.host.textContent).not.toContain('Internal summary must stay hidden');
      expect(f.host.querySelector('[aria-label="复制本轮Agent回复"]')).toBeNull();
      expect(transcript.messages.some((entry) => entry.finalReply)).toBe(false);
      if (status !== 'running') {
        const [manual, ...extra] = project(status, undefined, 'manual').messages;
        expect(extra).toHaveLength(0);
        expect(manual).toMatchObject({ systemKind: 'compaction', title: labels[status] });
        expect(manual?.turnId).toBeUndefined();
      }
    }
    const live = project('running', {
      runId: 'r',
      originStoreId: 'store',
      phase: 'summarizing',
      executionId: 'summary-execution',
    });
    expect(live.messages.some((entry) => entry.systemKind === 'compaction')).toBe(false);
    const foreign = project('running', {
      runId: 'r',
      originStoreId: 'foreign-store',
      phase: 'summarizing',
      executionId: 'summary-execution',
    });
    expect(foreign.messages.some((entry) => entry.systemKind === 'compaction')).toBe(false);
    const validating = project('unpublished', {
      runId: 'r',
      originStoreId: 'store',
      phase: 'validating',
      executionId: 'summary-execution',
    });
    expect(validating.messages.some((entry) => entry.systemKind === 'compaction')).toBe(false);
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      const terminal = project(status, {
        runId: 'r',
        originStoreId: 'store',
        phase: 'validating',
        executionId: 'summary-execution',
      });
      expect(terminal.messages.filter((entry) => entry.systemKind === 'compaction')).toHaveLength(
        1,
      );
      expect(terminal.messages.find((entry) => entry.id === 'summary-status')).toMatchObject({
        status,
        settled: true,
        title: labels[status],
      });
    }
    const nextAttempt = project('unpublished', {
      runId: 'r',
      originStoreId: 'store',
      phase: 'preparing',
    });
    expect(nextAttempt.messages.filter((entry) => entry.systemKind === 'compaction')).toHaveLength(
      1,
    );
    expect(nextAttempt.messages.find((entry) => entry.id === 'summary-status')?.status).toBe(
      'unknown',
    );

    const refused = desktopTranscript({
      storeId: 'store',
      sessionId: 's',
      tools: [],
      runs: [
        {
          ...run(),
          originCommandId: 'manual',
          status: 'failed',
          reason: 'compression_content_unsupported',
        },
      ],
      messages: [],
      manualCompressionCommands: ['manual'],
    });
    expect(refused.messages).toMatchObject([
      {
        presentationKey: 'manual',
        systemKind: 'compaction',
        status: 'failed',
        title: '上下文压缩失败 · 当前上下文包含压缩功能无法处理的历史内容',
      },
    ]);
  } finally {
    await f.close();
  }
});

test('paged file read versions retain known lightweight exploration presentation alongside historical versions', () => {
  for (const [definitionId, versions] of [['files.read', ['2', '3', '4']]] as const) {
    for (const definitionVersion of versions) {
      const receipt = {
        ...message('read-version', 'tool', '1', 'original paged result'),
        sourceIds: ['e-read-version'],
      };
      const projection = desktopTranscript({
        storeId: 'store',
        sessionId: 's',
        runs: [run()],
        messages: [receipt],
        tools: [{ ...tool('read-version'), definitionId, definitionVersion }],
      });
      expect(projection.messages[0]).toMatchObject({
        title: '读取文件',
        toolName: 'read_file',
        presentation: 'exploration',
      });
    }
  }
});

test('retired search receipts preserve raw results and identity using generic presentation', () => {
  for (const definitionVersion of ['2', '3', '99']) {
    const receipt = {
      ...message('search-version', 'tool', '1', 'original search result'),
      sourceIds: ['e-search-version'],
    };
    const projection = desktopTranscript({
      storeId: 'store',
      sessionId: 's',
      runs: [run()],
      messages: [receipt],
      tools: [{ ...tool('search-version'), definitionId: 'files.search', definitionVersion }],
    });
    expect(projection.messages[0]).toMatchObject({
      title: 'files.search',
      toolName: undefined,
      text: 'original search result',
    });
    expect(projection.messages[0]?.presentation).not.toBe('exploration');
  }
});

test('archive space failure settles the original turn and keeps its saved reply in place', async () => {
  const f = fixture();
  const messages: Message[] = [
    {
      id: 'user',
      sessionId: 's',
      runId: 'r',
      seq: '1',
      role: 'user',
      status: 'complete',
      content: 'Continue',
    },
    {
      id: 'saved',
      sessionId: 's',
      runId: 'r',
      seq: '2',
      role: 'assistant',
      status: 'complete',
      content: 'Saved progress',
    },
  ];
  const render = (failed: boolean) => {
    const transcript = desktopTranscript({
      messages,
      runs: [
        {
          id: 'r',
          originStoreId: 'store',
          originCommandId: 'work',
          sessionId: 's',
          status: failed ? 'failed' : 'running',
          isActive: !failed,
          createdAt: 1,
          finishedAt: failed ? 2 : null,
          reason: failed ? 'model_body_storage_full' : null,
        },
      ],
      tools: [],
      storeId: 'store',
      sessionId: 's',
    });
    return act(async () =>
      f.root.render(
        <Conversation
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          loading={false}
          selected
          connected
          saveReading={() => {}}
          traceTurns
        />,
      ),
    );
  };
  try {
    await render(false);
    const user = f.host.querySelector('[data-message-id="user"]');
    expect(user).not.toBeNull();
    expect(f.host.textContent).toContain('Saved progress');
    expect(f.host.textContent).not.toContain('磁盘空间不足');
    await render(true);
    expect(f.host.querySelector('[data-message-id="user"]')).toBe(user);
    expect(f.host.textContent).toContain('Saved progress');
    expect(f.host.textContent).toContain('Kite 数据磁盘空间不足');
    expect(f.host.textContent).toContain('释放该磁盘的空间');
    expect(f.host.textContent?.match(/Kite 数据磁盘空间不足/g)).toHaveLength(1);
  } finally {
    await f.close();
  }
});
