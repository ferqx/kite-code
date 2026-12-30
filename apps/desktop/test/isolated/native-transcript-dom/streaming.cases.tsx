import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { Conversation, type Message as DesktopMessage } from '@kite-ai/ui/desktop';
import { act, useState } from 'react';
import { markdownMarkup } from '../../../../../packages/ui/test/markdown-dom.fixture';
import type { NativeBridge, NativeSelection } from '../../../src/native-bridge';
import { groupNativeToolMessages, liveToolMessages } from '../../../src/native-tool-messages';
import { renderNativeToolGroup } from '../../../src/native-tool-renderer';
import {
  desktopTranscript,
  insertNativePlanReviewHistory,
  nativePendingInputMessage,
  useNativeRuns,
} from '../../../src/native-transcript';
import { NativeTranscriptDisplay, visibleEditPrefix } from '../../../src/native-transcript-display';
import type {
  NativeRunFact,
  NativeToolExecution,
  NativeToolMessageFact,
} from '../../../src/tool-messages-bridge';
import { fixture, message, run, tool } from './fixture';

export function registerStreamingTests() {
  test('a guided turn reuses only proven grouping while its own Run read is pending', () => {
    const display = new NativeTranscriptDisplay();
    const prefix = [
      message('opening', 'user', '1', '开始'),
      { ...message('guide', 'user', '2', '继续'), inputKind: 'input.steer' as const },
    ];
    const reply = { ...message('final', 'assistant', '3', '已完成'), sourceIds: ['exec'] };
    const read = (messages: Message[], runs: NativeRunFact[] = []) => ({
      messages,
      transcript: desktopTranscript({
        messages,
        runs,
        tools: [],
        storeId: 'store',
        sessionId: 's',
        traceTurns: true,
      }),
    });
    const owner = { ...run(), isActive: true, status: 'running' as const, finishedAt: null };
    const input = {
      bridge: {},
      boundary: 'store',
      key: 's',
      replies: [],
      complete: true,
      unavailable: false,
      loading: false,
    };
    display.project({ ...input, ...read(prefix, [owner]) });
    const pending = { ...input, ...read([...prefix, reply]), complete: false, loading: true };
    const grouped = display.project(pending);
    expect(grouped.messages.find((r) => r.id === 'guide')?.inputKind).toBe('input.steer');
    expect(grouped.turnActivity).toBeUndefined();
    expect(grouped.messages.some((r) => r.finalReply || r.systemKind === 'turn_terminal')).toBe(
      false,
    );
    display.project({
      ...input,
      ...read([...prefix, { ...reply, status: 'incomplete', content: '已' }], [owner]),
    });
    const outputBody = {
      kind: 'model_output' as const,
      executionId: 'exec',
      complete: true,
      contentBytes: '9',
      reasoningBytes: '0',
      toolCallCount: 0,
    };
    const saved = display.project({
      ...pending,
      ...read([...prefix, { ...reply, outputBody }]),
    });
    expect(saved.messages.find((row) => row.id === 'guide')?.inputKind).toBe('input.steer');
    for (const different of [
      { ...pending, key: 'different-session' },
      { ...pending, loading: false },
      { ...pending, ...read([...prefix, { ...reply, runId: 'other' }]) },
      { ...pending, ...read([...prefix, { ...reply, sourceIds: ['replaced'] }]) },
      {
        ...pending,
        ...read([...prefix, { ...reply, outputBody: { ...outputBody, executionId: 'other' } }]),
      },
      { ...pending, ...read([prefix[0]!, { ...prefix[1]!, id: 'another-guide' }, reply]) },
      { ...pending, ...read([...prefix, reply], [run()]) },
      { ...pending, unavailable: true },
      pending,
    ])
      expect(display.project(different)).toBe(different.transcript);
  });

  for (const collapsed of [false, true])
    test(`a guided turn keeps its disclosure across a saved reply before Run metadata (collapsed=${collapsed})`, async () => {
      const f = fixture();
      const display = new NativeTranscriptDisplay();
      const bridge = {};
      const owner = { ...run(), originCommandId: 'start' };
      const active = { ...owner, status: 'running' as const, isActive: true, finishedAt: null };
      const prefix: Message[] = [
        { ...message('first', 'user', '1', '开始'), originCommandId: 'start' },
        ...['甲', '乙', '丙'].map((text, index) => ({
          ...message(`guide-${index}`, 'user', String(index + 2), text),
          inputKind: 'input.steer' as const,
          originCommandId: `command-${index}`,
        })),
      ];
      const tail = { ...message('reply', 'assistant', '5', '最新完整回答'), sourceIds: ['exec'] };
      const draw = async (phase: 'live' | 'pending' | 'done' | 'cold') => {
        const messages: Message[] = [
          ...prefix,
          phase === 'live'
            ? { ...tail, status: 'incomplete', content: '最新' }
            : {
                ...tail,
                outputBody: {
                  kind: 'model_output',
                  executionId: 'exec',
                  complete: true,
                  contentBytes: '18',
                  reasoningBytes: '0',
                  toolCallCount: 0,
                },
              },
        ];
        const runs = phase === 'pending' ? [] : [phase === 'live' ? active : owner];
        const value = display.project({
          bridge,
          boundary: 'store',
          key: 's',
          messages,
          replies: [],
          loading: phase === 'pending',
          unavailable: false,
          complete: phase !== 'pending',
          transcript: desktopTranscript({
            messages,
            runs,
            tools: [],
            storeId: 'store',
            sessionId: 's',
            traceTurns: true,
          }),
        });
        await act(async () =>
          f.root.render(
            <Conversation
              key={phase === 'cold' ? 'cold' : 'hot'}
              traceTurns
              selected
              connected
              loading={false}
              saveReading={() => {}}
              messages={value.messages}
              turnActivity={value.turnActivity}
              renderMessageContent={(row) => <p>{row.text}</p>}
            />,
          ),
        );
      };
      const toggle = () => f.host.querySelector<HTMLButtonElement>('button.agent-turn-summary');
      const guides = () => [
        ...f.host.querySelectorAll('.message.user[data-input-kind="input.steer"]'),
      ];
      try {
        await draw('live');
        expect(guides()).toHaveLength(3);
        if (collapsed) await act(async () => toggle()!.click());
        const prior = guides();
        const reply = f.host.querySelector('[data-message-id="reply"]');
        for (const phase of ['pending', 'done'] as const) {
          await draw(phase);
          expect(toggle()?.getAttribute('aria-expanded')).toBe(String(!collapsed));
          expect(f.host.querySelectorAll('.message.user')).toHaveLength(collapsed ? 1 : 4);
          expect(guides()).toHaveLength(prior.length);
          for (const [i, node] of guides().entries()) expect(node === prior[i]).toBe(true);
          expect(f.host.querySelector('[data-message-id="reply"]') === reply).toBe(true);
          expect(f.host.textContent).toContain('最新完整回答');
          expect(f.host.textContent).not.toContain('进行中');
          expect(!!f.host.querySelector('.agent-turn-final')).toBe(phase === 'done');
        }
        await draw('cold');
        expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
        await act(async () => toggle()!.click());
        expect(guides()).toHaveLength(3);
      } finally {
        await f.close();
      }
    });

  test('readonly execution ends the turn during held admission and newer same-Run recovery remains visible', async () => {
    const f = fixture();
    let reads = 0;
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async () => {
        reads++;
        return null;
      },
    };
    const messages: Message[] = [
      {
        id: 'final',
        sessionId: 's',
        runId: 'r',
        seq: '2',
        role: 'assistant',
        status: 'complete',
        content: 'Saved final answer',
      },
    ];
    const run = (status: 'running' | 'completed') => ({
      id: 'r',
      originStoreId: 'store',
      originCommandId: 'work',
      sessionId: 's',
      status,
      isActive: status === 'running',
      createdAt: 1,
      finishedAt: status === 'completed' ? 2 : null,
      reason: null,
    });
    const selection = {
      storeId: 'store',
      session: { id: 's', workspaceId: 'w' },
      viewSelection: 1,
      viewGeneration: 1,
      viewLoading: true,
      permissionUnavailable: true,
      runs: [run('running')],
      executions: [],
    } as unknown as NativeSelection;
    function Harness({ status, held = true }: { status: 'running' | 'completed'; held?: boolean }) {
      const [display] = useState(() => new NativeTranscriptDisplay());
      const facts = useNativeRuns({
        bridge,
        generation: 1,
        selection,
        historyEpoch: 0,
        messages,
        observationRevision: 1,
        executionRuns: [run(status)] as NativeSelection['runs'],
      });
      const fresh = desktopTranscript({
        messages,
        runs: facts.runs,
        tools: [],
        storeId: 'store',
        sessionId: 's',
      });
      const transcript = display.project({
        bridge,
        boundary: 'store',
        key: 'reading',
        messages,
        replies: [],
        transcript: fresh,
        loading: held,
        unavailable: false,
        complete: !held,
      });
      return (
        <div>
          <p>{transcript.messages.map((message) => message.text).join('')}</p>
          <output>{facts.runs[0]?.status}</output>
          <output>{transcript.turnActivity ? 'active' : 'idle'}</output>
          <output>
            {transcript.messages.find((message) => message.systemKind === 'turn_terminal')
              ?.turnTerminalStatus ?? 'no-terminal'}
          </output>
        </div>
      );
    }
    try {
      await act(async () => f.root.render(<Harness status="running" held={false} />));
      expect(f.host.textContent).toContain('active');
      const body = f.host.querySelector('p');
      await act(async () => f.root.render(<Harness status="completed" />));
      expect(f.host.textContent).toContain('completedidle');
      expect(f.host.textContent).not.toContain('no-terminal');
      expect(f.host.querySelector('p')).toBe(body);
      expect(f.host.textContent).toContain('Saved final answer');
      await act(async () => f.root.render(<Harness status="running" />));
      expect(f.host.textContent).toContain('runningactive');
      expect(f.host.textContent).toContain('no-terminal');
      expect(reads).toBe(0);
    } finally {
      await f.close();
    }
  });

  test.each([
    'read',
    'write',
  ] as const)('an expanded plan-%s receipt only shows the filename and previews the exact receipt', async (operation) => {
    const f = fixture();
    const definitionId = `planning.${operation}`;
    const body = '原计划不在读取工具中展开';
    const request = {
      ...message('call', 'assistant', '1', ''),
      toolCalls: [{ id: 'plan-call', name: definitionId, arguments: '{}' }],
    };
    const receipt = {
      ...message('plan-file', 'tool', '2', body),
      toolCallId: 'plan-call',
      sourceIds: ['e-plan-file'],
    };
    const fact: NativeToolMessageFact = {
      ...tool('plan-file'),
      definitionId,
      definitionVersion: '1',
      target: 'plan.md',
      ...(operation === 'read' ? { planReadFile: true } : { planWriteFile: true }),
    };
    let bodyReads = 0;
    const opened: NativeToolMessageFact[] = [];
    const render = async (tools: NativeToolMessageFact[]) => {
      const model = desktopTranscript({
        messages: [request, receipt],
        runs: [run()],
        tools,
        storeId: 'store',
        sessionId: 's',
      }).messages.find(({ id }) => id === receipt.id)!;
      await act(async () =>
        f.root.render(
          renderNativeToolGroup(
            [model],
            {
              activityId: 'plan-read',
              expanded: true,
              inTrace: true,
              restoredExpanded: new Set(),
              expandedItems: {},
              onToggle: () => {},
              onToggleItem: () => {},
            },
            {
              tools,
              retainedFact: () => undefined,
              liveTools: [],
              executionUnconfirmed: false,
              observationUnavailable: false,
              diagnostics: false,
              hasDeferredText: () => true,
              openPlanFile: (entry) => opened.push(entry),
              renderOriginal: () => {
                bodyReads++;
                return body;
              },
            },
          ),
        ),
      );
    };
    try {
      await render([]);
      expect(f.host.textContent).toContain(operation === 'read' ? '读取计划' : '写入方案');
      expect(f.host.textContent).not.toContain(body);
      await render([fact]);
      expect(f.host.querySelector('.tool-step-title')?.textContent).toBe(
        operation === 'read' ? '已读取计划' : '已写入方案',
      );
      expect(f.host.querySelector('.tool-edit-heading')).toBeNull();
      const file = f.host.querySelector<HTMLButtonElement>(
        '.tool-step-target button, button.file-link',
      )!;
      expect(file.textContent).toBe('plan.md');
      await act(async () => file.click());
      expect(opened).toEqual([fact]);
      expect(f.host.textContent).not.toContain(body);
      expect(bodyReads).toBe(0);
      expect(f.host.querySelector('button.tool-activity-summary')).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('plan progress updates stay out of live and reopened Native transcripts', async () => {
    const f = fixture();
    const active: NativeRunFact = { ...run(), status: 'running', isActive: true, finishedAt: null };
    const progress: NativeToolExecution = {
      id: 'e-progress',
      sessionId: 's',
      runId: 'r',
      originStoreId: 'store',
      kind: 'tool',
      definitionId: 'planning.update',
      definitionVersion: '1',
      status: 'running',
      resultRevision: '0',
      cancelRequestedAt: null,
      parentExecutionId: null,
      inputReady: true,
    };
    const read: NativeToolExecution = {
      ...progress,
      id: 'e-read',
      definitionId: 'files.read',
      definitionVersion: '3',
      target: 'acceptance.txt',
    };
    const request = {
      ...message('call', 'assistant', '2', ''),
      firstOutput: 'tool_calls' as const,
      toolCalls: [{ id: 'step-update', name: 'planning.update', arguments: '{}' }],
    };
    const input = message('input', 'user', '1', '实施此计划');
    const receipt = {
      ...message('progress', 'tool', '3', '原始进度回执'),
      sourceIds: [progress.id],
    };
    const file = {
      ...message('read', 'tool', '4', '实际文件结果'),
      sourceIds: [read.id],
    };
    const selection = { storeId: 'store', session: { id: 's' }, runs: [active] };
    const project = (
      messages: Message[],
      options: Partial<Parameters<typeof desktopTranscript>[0]> = {},
    ) =>
      desktopTranscript({
        messages,
        runs: [active],
        tools: [],
        storeId: 'store',
        sessionId: 's',
        traceTurns: true,
        ...options,
      });
    try {
      expect(liveToolMessages({ ...selection, executions: [progress] }, [])).toEqual([]);
      expect(project([input, request]).messages.some((entry) => entry.tracePending)).toBe(false);
      const mixed = {
        ...request,
        toolCalls: [
          ...request.toolCalls,
          { id: 'file-read', name: read.definitionId, arguments: '{}' },
        ],
      };
      expect(project([input, mixed]).messages.some((entry) => entry.tracePending === 'tool')).toBe(
        true,
      );
      const live = liveToolMessages({ ...selection, executions: [progress, read] }, [receipt]);
      expect(live.map((entry) => entry.execution.id)).toEqual([read.id]);
      const hot = project([input, request, receipt], { executions: [progress, read] });
      expect(hot.messages.map((entry) => entry.id)).not.toContain(receipt.id);
      const cold = project(
        [input, request, receipt, file, message('final', 'assistant', '5', '验收完成')],
        {
          runs: [run()],
          tools: [
            {
              ...tool(receipt.id),
              definitionId: progress.definitionId,
              definitionVersion: '1',
              status: 'failed',
            },
            tool(file.id),
          ],
        },
      );
      for (const messages of [
        groupNativeToolMessages([...hot.messages, ...live.map((entry) => entry.message)]),
        cold.messages,
      ]) {
        await act(async () =>
          f.root.render(
            <Conversation
              traceTurns
              selected
              connected
              loading={false}
              messages={messages}
              saveReading={() => {}}
            />,
          ),
        );
        expect(f.host.textContent).not.toContain('更新计划');
        expect(f.host.textContent).not.toContain(receipt.content);
      }
      expect(
        cold.messages.filter((entry) => entry.role === 'tool').map((entry) => entry.id),
      ).toEqual([file.id]);
      expect(f.host.textContent).toContain('验收完成');
    } finally {
      await f.close();
    }
  });

  test('Native model segments retain exact reasoning identity through prose, observation loss and cold terminal history', async () => {
    const f = fixture();
    const first: Message = {
      ...message('first-model-message', 'assistant', '2', 'Original stage prose'),
      sourceIds: ['first-model'],
      firstOutput: 'reasoning',
      toolCalls: [{ id: 'read-call', name: 'read_file', arguments: '{}' }],
    };
    const next: Message = {
      ...message('second-model-message', 'assistant', '3', ''),
      status: 'incomplete',
      sourceIds: ['second-model'],
      firstOutput: 'reasoning',
    };
    const execution = (id: string, status: NativeToolExecution['status']): NativeToolExecution => ({
      id,
      originStoreId: 'store',
      sessionId: 's',
      runId: 'r',
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status,
      resultRevision: '1',
      cancelRequestedAt: null,
    });
    const turnId = JSON.stringify(['native-run', 'store', 's', 'r']);
    let reading:
      | import('../../../../../packages/ui/src/desktop/Conversation').ReadingState
      | undefined;
    const draw = async (
      status: NativeRunFact['status'] = 'running',
      unconfirmed = false,
      cold = false,
    ) => {
      const active = status === 'running';
      const transcript = desktopTranscript({
        storeId: 'store',
        sessionId: 's',
        tools: [],
        traceTurns: true,
        messages: [first, { ...next, status: active ? 'incomplete' : 'complete' }],
        runs: [{ ...run(), status, isActive: active, finishedAt: active ? null : 3000 }],
        executions: cold
          ? []
          : [
              execution('first-model', 'succeeded'),
              execution('second-model', active ? 'running' : 'succeeded'),
            ],
      });
      const thoughts = transcript.messages.filter((entry) => entry.role === 'thinking');
      expect(thoughts.map((entry) => entry.reasoningSource)).toEqual([first.id, next.id]);
      expect(thoughts.map((entry) => entry.settled)).toEqual([true, !active]);
      expect(thoughts.map((entry) => entry.presentationKey)).toEqual([
        JSON.stringify(['native-reasoning', turnId, 'first-model']),
        JSON.stringify(['native-reasoning', turnId, 'second-model']),
      ]);
      if (cold) await act(async () => f.root.render(null));
      await act(async () =>
        f.root.render(
          <Conversation
            {...transcript}
            traceTurns
            selected
            connected
            loading={false}
            saveReading={(value) => {
              reading = value;
            }}
            initialReading={reading}
            turnActivity={
              transcript.turnActivity && {
                ...transcript.turnActivity,
                executionUnconfirmed: unconfirmed,
              }
            }
            renderReasoning={(model, open) =>
              open ? (
                <p data-source={model.reasoningSource}>
                  Public reasoning from {model.reasoningSource}
                </p>
              ) : null
            }
          />,
        ),
      );
    };
    try {
      await draw();
      const headings = () => [
        ...f.host.querySelectorAll<HTMLButtonElement>('.conversation-reasoning > button'),
      ];
      expect(headings().map((entry) => entry.textContent)).toEqual(['已思考', '思考中']);
      expect(f.host.querySelector('.conversation-trace > button')).toBeNull();
      expect(f.host.querySelector('[data-source]')).toBeNull();
      const firstHeading = headings()[0]!;
      await act(async () => firstHeading.click());
      const body = f.host.querySelector('[data-source="first-model-message"]')!;
      expect(firstHeading.getAttribute('aria-controls')).toBe(
        body.closest('.conversation-reasoning-body')!.id,
      );
      expect(firstHeading.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.querySelector('[data-source="second-model-message"]')).toBeNull();
      for (const unconfirmed of [true, false, true, false]) {
        await draw('running', unconfirmed);
        expect(headings()[0]).toBe(firstHeading);
        expect(f.host.querySelector('[data-source="first-model-message"]')).toBe(body);
        expect(headings().map((entry) => entry.textContent)).toEqual([
          '已思考',
          unconfirmed ? '已思考' : '思考中',
        ]);
        expect(headings()[0]!.querySelector('[data-status="running"]')).toBeNull();
        if (unconfirmed) expect(headings()[1]!.querySelector('[data-status="running"]')).toBeNull();
      }
      for (const status of ['completed', 'cancelled', 'failed', 'interrupted'] as const) {
        for (const cold of [false, true]) {
          await draw(status, false, cold);
          const summary = f.host.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
          if (summary.getAttribute('aria-expanded') === 'false')
            await act(async () => summary.click());
          expect(headings().map((entry) => entry.textContent)).toEqual(['已思考', '已思考']);
          expect(
            f.host.querySelector('.conversation-reasoning > button [data-status="running"]'),
          ).toBeNull();
          expect(f.host.querySelectorAll('.message.assistant')).toHaveLength(1);
          expect(f.host.querySelector('.message.assistant')!.textContent).toContain(
            'Original stage prose',
          );
          expect(f.host.querySelector('.message.assistant')!.textContent).not.toContain(
            'Public reasoning',
          );
        }
      }
    } finally {
      await f.close();
    }
  });

  test('a saved prompt takes over its submission DOM without changing Markdown, selection or independent identical inputs', async () => {
    const f = fixture();
    const text = '# 提示词\n\n**说明：**后文\n\n- 列表\n\n```ts\nconst x = 1;\n```';
    const saved: Message = {
      ...message('saved-message', 'user', '1', text),
      createdAt: 1_790_000_000_000,
      originCommandId: 'public-command',
    };
    const project = (messages: Message[]) =>
      desktopTranscript({ messages, runs: [run()], tools: [], storeId: 'store', sessionId: 's' })
        .messages;
    const render = async (messages: DesktopMessage[], key = 'hot') =>
      act(async () =>
        f.root.render(
          <Conversation
            key={key}
            loading={false}
            selected
            connected
            saveReading={() => {}}
            messages={messages}
            preserveReadingAnchor
          />,
        ),
      );
    try {
      const pending = nativePendingInputMessage(
        'public-command',
        { storeId: 'store', sessionId: 's', kind: 'run.start', text },
        'sending',
        undefined,
      );
      await render([pending]);
      const article = f.host.querySelector('.message.user')!;
      const footer = article.querySelector('.message-meta')!;
      expect(footer.hasAttribute('data-default-visible')).toBe(false);
      expect(footer.textContent).toBe('');
      const body = article.querySelector('.prompt-markdown')!;
      const original = markdownMarkup(body);
      const copy = body.querySelector('[data-slot="code-block-copy-button"]');
      const range = f.dom.window.document.createRange();
      range.selectNodeContents(body.querySelector('h1')!);
      f.dom.window.getSelection()!.removeAllRanges();
      f.dom.window.getSelection()!.addRange(range);
      for (const messages of [
        [{ ...pending, settled: true, delivery: undefined }],
        project([saved]),
      ]) {
        await render(messages);
        expect(f.host.querySelector('.message.user')).toBe(article);
        expect(article.querySelector('.message-meta')).toBe(footer);
        expect(footer.querySelector('time')?.dateTime).toBe(
          messages[0]?.pendingSave ? undefined : new Date(saved.createdAt!).toISOString(),
        );
        expect(footer.hasAttribute('data-default-visible')).toBe(false);
        expect(footer.textContent).not.toContain('时间未知');
        expect(article.querySelector('.prompt-markdown')).toBe(body);
        expect(markdownMarkup(body)).toBe(original);
        expect(body.querySelector('[data-slot="code-block-copy-button"]')).toBe(copy);
        expect(f.dom.window.getSelection()!.toString()).toBe('提示词');
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      }
      const second = {
        ...saved,
        id: 'saved-second',
        seq: '2',
        originCommandId: 'second-command',
      };
      await render(project([saved, second]));
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      expect(f.host.querySelector('.prompt-markdown')).toBe(body);
      await render(project([saved, second]), 'cold');
      expect(f.host.querySelectorAll('.prompt-markdown')).toHaveLength(2);
      expect(f.host.querySelector('.message.user time')?.getAttribute('datetime')).toBe(
        new Date(saved.createdAt!).toISOString(),
      );
      expect(markdownMarkup(f.host.querySelector('.prompt-markdown')!)).toBe(original);
      expect(
        project([
          {
            ...saved,
            originMessage: {
              storeId: 'old',
              sessionId: 'ancestor',
              messageId: saved.id,
              runId: saved.runId,
            },
          },
        ])[0]!.presentationKey,
      ).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  test('transport retries share one row and an actual failure keeps its notice', async () => {
    const f = fixture();
    const failed = (
      id: string,
      attempt = 1,
      previousExecutionId = 'initial',
    ): NativeToolExecution => ({
      id,
      originStoreId: 'store',
      rootWorkCommandId: 'work',
      rootWorkSeq: '1',
      sessionId: 's',
      runId: 'r',
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
      cancelRequestedAt: null,
      result: { code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed', incomplete: true },
      ...(attempt > 1
        ? {
            modelRetry: {
              previousExecutionId,
              attempt,
              maxAttempts: null,
              reason: 'connection_failed',
            },
          }
        : {}),
    });
    const input = message('input', 'user', '1', '原任务');
    const first = failed('initial');
    const second = { ...failed('second', 2), status: 'running' as const, result: null };
    const draw = async (
      executions: NativeToolExecution[],
      extra: Message[] = [],
      fact: NativeRunFact = { ...run(), status: 'running', isActive: true, finishedAt: null },
      failureNoticesSince = 1000,
    ) => {
      const transcript = desktopTranscript({
        messages: [input, ...extra],
        runs: [fact],
        executions,
        tools: [],
        storeId: 'store',
        sessionId: 's',
        failureNoticesSince,
      });
      await act(async () =>
        f.root.render(
          <Conversation
            {...transcript}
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
      const expectRetries = ({ messages }: Awaited<ReturnType<typeof draw>>, count = 0) => {
        expect(messages.filter((model) => model.systemKind === 'model_connection')).toHaveLength(
          count,
        );
        expect(f.host.querySelector('.turn-failure')).toBeNull();
      };
      expectRetries(await draw([{ ...first, status: 'running', result: null }]));
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).toContain('进行中');
      expectRetries(await draw([first]));
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).toBe('进行中');
      const planned = { ...second, status: 'planned' as const };
      expectRetries(await draw([first, planned]));
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).toBe('进行中');
      const partial = {
        ...message('original-partial', 'assistant', '2', '原尝试的部分正文'),
        sourceIds: ['initial'],
        status: 'incomplete' as const,
      };
      expectRetries(await draw([first, planned], [partial]));
      expectRetries(
        await draw([first, planned], [partial], {
          ...run(),
          status: 'cancelling',
          isActive: true,
        }),
      );
      expect(f.host.textContent).not.toContain('正在尝试重连');
      const stoppedRun = { ...run(), status: 'cancelled' as const, isActive: false };
      const stoppedBeforeDispatch = [first, { ...planned, status: 'cancelled' as const }];
      expectRetries(await draw(stoppedBeforeDispatch, [partial], stoppedRun));
      expect(f.host.querySelector('[data-turn-status="cancelled"]')).not.toBeNull();
      await act(async () => f.root.render(null));
      expectRetries(await draw(stoppedBeforeDispatch, [partial], stoppedRun));
      expectRetries(await draw([first, failed('second', 2)]), 1);
      expectRetries(await draw([first, second]), 1);
      const reconnect = f.host.querySelector('.model-connection');
      expect(reconnect).not.toBeNull();
      const third = { ...failed('third', 3, 'second'), status: 'running' as const, result: null };
      expectRetries(await draw([first, failed('second', 2), third]), 1);
      expect(f.host.querySelector('.model-connection')).toBe(reconnect);
      const recovered = {
        ...message('reply', 'assistant', '2', '恢复后的回复'),
        sourceIds: ['third'],
        status: 'incomplete' as const,
      };
      expectRetries(await draw([first, failed('second', 2), third], [recovered]), 1);
      expect(f.host.textContent).toContain('恢复后的回复');
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).toContain('进行中');
      expect(f.host.querySelector('.response-status')).toBeNull();
      const completed: NativeRunFact = { ...run(), status: 'completed', isActive: false };
      const finished = await draw(
        [first, failed('second', 2), { ...third, status: 'succeeded' }],
        [{ ...recovered, status: 'complete' }],
        completed,
      );
      expectRetries(finished, 1);
      expect(finished.messages.filter((model) => model.role === 'user')).toHaveLength(1);
      expect(f.host.querySelector('.agent-turn-final')?.textContent).toContain('恢复后的回复');
      expectRetries(
        await draw(
          [first, { ...second, status: 'cancelled' }],
          [{ ...recovered, sourceIds: ['second'] }],
          stoppedRun,
        ),
      );
      const terminal = await draw([first, failed('second', 2)], [], {
        ...run(),
        status: 'failed',
        isActive: false,
      });
      expect(terminal.messages.filter((model) => model.systemKind === 'turn_failure')).toHaveLength(
        1,
      );
      expect(f.host.querySelector('.agent-turn-failure') === null).toBe(true);
      expect(f.host.querySelectorAll('button.agent-turn-summary')).toHaveLength(0);
      expect(f.host.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe('open');
      const notice = f.host.querySelector('.turn-failure')!;
      expect(notice.closest('.agent-turn-process-messages') !== null).toBe(true);
      expect(notice.getAttribute('role')).toBe('alert');
      expect(notice.textContent).toContain('当前记录未提供可核实的错误原因');
      expect(notice.textContent).toContain('先核对本轮工具执行结果');
      expect(notice.classList.contains('message')).toBe(false);
      expect(notice.querySelector('button')).toBeNull();
      expect(notice.querySelector('p')).toBeNull();
      // Remounting a conversation in the same client retains its notice.
      await act(async () => f.root.render(null));
      await act(async () =>
        f.root.render(
          <Conversation {...terminal} loading={false} selected connected saveReading={() => {}} />,
        ),
      );
      expect(f.host.querySelectorAll('button.agent-turn-summary')).toHaveLength(0);
      expect(f.host.querySelectorAll('.agent-turn-process-messages .turn-failure')).toHaveLength(1);
      expect(f.host.querySelector('[data-status="running"]')).toBeNull();
      await act(async () => f.root.render(null));
      const cold = await draw(
        [first, failed('second', 2)],
        [],
        { ...run(), status: 'failed' },
        3001,
      );
      expect(cold.messages).toEqual(
        terminal.messages.filter((row) => row.systemKind !== 'turn_failure'),
      );
      expect(f.host.querySelectorAll('.turn-failure')).toHaveLength(0);
      expect(f.host.querySelector('[data-turn-status="failed"]')).not.toBeNull();
      for (const execution of [
        { ...first, originStoreId: 'foreign' },
        { ...first, sessionId: 'foreign' },
        { ...first, runId: 'foreign' },
        { ...first, result: { code: 'model_failed', incomplete: true } },
      ]) {
        const foreign = await draw([execution]);
        expect(foreign.messages.some((model) => model.systemKind === 'model_connection')).toBe(
          false,
        );
      }
    } finally {
      await f.close();
    }
  });

  test('saved output survives reloading a session with an unmet completion notice', async () => {
    const f = fixture();
    const saved = [
      message('input', 'user', '1', '按批准计划写入并读回文件'),
      message('saved-result', 'tool', '2', '已写入并读回确认 approved-full'),
      message('reply', 'assistant', '3', '文件已经写入并读回确认。'),
    ];
    const project = (failureNoticesSince: number) =>
      desktopTranscript({
        messages: saved,
        runs: [{ ...run(), status: 'failed', reason: 'necessary_condition_unsatisfied' }],
        failureNoticesSince,
        executions: [],
        tools: [tool('saved-result')],
        storeId: 'store',
        sessionId: 's',
      });
    try {
      for (const cold of [false, true]) {
        if (cold) await act(async () => f.root.render(null));
        const transcript = project(cold ? 3001 : 1000);
        expect(transcript.messages.filter((entry) => entry.id === 'saved-result')).toHaveLength(1);
        expect(transcript.messages.filter((entry) => entry.id === 'reply')).toHaveLength(1);
        expect(transcript.messages.find((entry) => entry.id === 'reply')?.text).toBe(
          '文件已经写入并读回确认。',
        );
        const failure = transcript.messages.filter((entry) => entry.systemKind === 'turn_failure');
        expect(failure).toHaveLength(cold ? 0 : 1);
        await act(async () =>
          f.root.render(
            <Conversation
              {...transcript}
              loading={false}
              selected
              connected
              saveReading={() => {}}
            />,
          ),
        );
        const notice = f.host.querySelector('.turn-failure');
        expect(f.host.querySelector('[data-turn-status="failed"]')).not.toBeNull();
        if (cold) {
          expect(notice).toBeNull();
          expect(f.host.textContent).not.toContain('本轮异常结束');
        } else {
          expect(failure[0]?.failure?.reasonCode).toBe('necessary_condition_unsatisfied');
          expect(notice?.getAttribute('role')).toBe('alert');
          expect(notice?.getAttribute('aria-label')).toBe('本轮完成条件未满足');
          expect(notice?.textContent).toContain('尚未满足必要完成条件');
          expect(notice?.textContent).toContain('已保存的回复和工具执行结果保留');
          expect(notice?.textContent).not.toContain('模型连接');
          expect(notice?.textContent).not.toContain('未能生成最终回复');
        }
        expect(f.host.querySelector('[data-status="running"]')).toBeNull();
      }
    } finally {
      await f.close();
    }
  });

  test('plan completion failure distinguishes unsaved progress from already saved tool results', () => {
    const transcript = desktopTranscript({
      messages: [message('result', 'tool', '1', '已写入文件')],
      runs: [{ ...run(), status: 'failed', reason: 'plan_progress_unconfirmed' }],
      executions: [],
      tools: [tool('result')],
      storeId: 'store',
      sessionId: 's',
    });
    expect(transcript.messages.some((entry) => entry.id === 'result')).toBe(true);
    const notice = transcript.messages.find((entry) => entry.systemKind === 'turn_failure');
    expect(notice?.failure?.reasonCode).toBe('plan_progress_unconfirmed');
    expect(notice?.text).toContain('已有工具结果已保留');
  });

  test('settled runtime review keeps its original position without duplicating model review receipts', () => {
    const saved = [
      { ...message('revise', 'assistant', '1', '已保存新版'), sourceIds: ['model-revise'] },
      { ...message('reply', 'assistant', '3', '已执行'), sourceIds: ['model-reply'] },
      { ...message('regular-review', 'tool', '4', ''), sourceIds: ['regular'] },
    ];
    const first: DesktopMessage = {
      id: 'revise',
      role: 'assistant',
      text: '已保存新版',
      turnId: 'turn',
      settled: true,
    };
    const reply: DesktopMessage = {
      id: 'reply',
      role: 'assistant',
      text: '已执行',
      turnId: 'turn',
      settled: true,
    };
    const models: DesktopMessage[] = [first, reply];
    const review = (id: string): NativeToolExecution => ({
      id,
      kind: 'tool',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'r',
      definitionId: 'planning.review',
      definitionVersion: '1',
      status: 'succeeded',
      authorization: { dispatched: true },
      cancelRequestedAt: null,
      resultRevision: '1',
    });
    const model = (id: string): NativeToolExecution => ({
      ...review(id),
      kind: 'model',
      definitionId: 'model',
    });
    const executions = [
      model('model-revise'),
      review('automatic'),
      { ...review('other-store'), originStoreId: 'elsewhere' },
      model('model-reply'),
      review('regular'),
    ];
    insertNativePlanReviewHistory(models, saved, executions, 'store', 's');
    insertNativePlanReviewHistory(models, saved, executions, 'store', 's');
    expect(models.map(({ id }) => id)).toEqual(['revise', 'native-execution:automatic', 'reply']);
    expect(models[1]).toMatchObject({
      role: 'tool',
      toolName: 'planning.review',
      turnId: 'turn',
      settled: true,
    });
    const cancelled = desktopTranscript({
      messages: saved.slice(0, 1),
      runs: [{ ...run(), status: 'cancelled' }],
      tools: [],
      executions: [{ ...review('automatic'), planReviewSkipped: true }],
      storeId: 'store',
      sessionId: 's',
    });
    expect(cancelled.messages.find((entry) => entry.systemKind === 'turn_terminal')).toMatchObject({
      suppressStopNotice: true,
    });
  });

  for (const [reason, detail] of [
    ['model_request_construction_failed', '构建'],
    ['model_request_serialization_failed', '编码'],
    ['model_request_decode_failed', '解析'],
  ] as const)
    test('local request preparation reports one unsent failure for ' + reason, () => {
      const transcript = desktopTranscript({
        messages: [message('u', 'user', '1', '工作')],
        runs: [{ ...run(), status: 'failed', reason }],
        tools: [],
        storeId: 'store',
        sessionId: 's',
      });
      const failed = transcript.messages.filter((m) => m.systemKind === 'turn_failure');
      expect(failed).toHaveLength(1);
      expect(failed[0]!.failure?.summary).toBe('模型请求准备失败');
      expect(failed[0]!.text).toContain(detail);
      expect(failed[0]!.text).toContain('请求未发送');
    });

  test('format rejection after identity retry is not presented as an unsent request', () => {
    const view = desktopTranscript({
      messages: [message('u', 'user', '1', 'hello')],
      runs: [{ ...run(), status: 'failed', reason: 'model_request_format_rejected' }],
      tools: [],
      storeId: 'store',
      sessionId: 's',
    });
    const rows = view.messages.filter((m) => m.systemKind === 'turn_failure');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toContain('HTTP 415');
    expect(rows[0]!.text).not.toContain('未发送');
  });
  test('ordinary model request limits explain the rejection without claiming an image failed', () => {
    const transcript = desktopTranscript({
      messages: [message('u', 'user', '1', '纯文字长任务')],
      runs: [{ ...run(), status: 'failed', reason: 'model_request_body_too_large' }],
      tools: [],
      storeId: 'store',
      sessionId: 's',
    });
    const failed = transcript.messages.filter((m) => m.systemKind === 'turn_failure');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.failure?.summary).toBe('请求超出模型服务限制');
    expect(failed[0]!.text).toContain('未自动重发');
    expect(failed[0]!.text).not.toContain('图片');
    expect(failed[0]!.text).not.toContain('model_request_body_too_large');
  });

  test('failed and successful compression resets never create chat timers on cold read or during a new reply', () => {
    const resets: NativeRunFact[] = [
      {
        ...run('failed-reset'),
        compressionReset: true,
        status: 'failed',
        reason: 'compression_reset_unsafe',
        finishedAt: 1300,
      },
      { ...run('successful-reset'), compressionReset: true, finishedAt: 1300 },
    ];
    const models = [message('input', 'user', '1', '用户问题')];
    for (const active of [false, true]) {
      const realRun = {
        ...run(),
        isActive: active,
        status: active ? 'running' : 'completed',
      } as const;
      const transcript = desktopTranscript({
        messages: models,
        runs: [realRun, ...resets],
        tools: [],
        storeId: 'store',
        sessionId: 's',
        traceTurns: true,
      });
      expect(transcript.messages.filter((row) => row.systemKind === 'turn_timing')).toHaveLength(1);
      expect(transcript.messages.filter((row) => row.systemKind === 'turn_failure')).toHaveLength(
        0,
      );
      expect(transcript.turnActivity?.status).toBe(active ? 'running' : undefined);
    }
  });

  test('a submitted message edit removes later transcript rows and keeps earlier turn timing', () => {
    const rows = (
      [
        { id: 'old-user', role: 'user', text: '更早的问题', turnId: 'earlier' },
        { id: 'old-reply', role: 'assistant', text: '更早的回复', turnId: 'earlier' },
        { id: 'edit', role: 'user', text: '正在重发', turnId: 'edited', hasAttachments: true },
        { id: 'reply', role: 'assistant', text: '旧回复', turnId: 'edited' },
        { id: 'tool', role: 'tool', text: '旧工具', turnId: 'edited' },
        { id: 'summary', role: 'system', text: '', systemKind: 'compaction' },
        { id: 'next', role: 'user', text: '后续问题', turnId: 'later' },
        { id: 'next-timer', role: 'system', text: '', turnId: 'later', systemKind: 'turn_timing' },
        { id: 'own-timer', role: 'system', text: '', turnId: 'edited', systemKind: 'turn_timing' },
        {
          id: 'earlier-timer',
          role: 'system',
          text: '',
          turnId: 'earlier',
          systemKind: 'turn_timing',
        },
      ] satisfies Omit<DesktopMessage, 'settled'>[]
    ).map((row) => ({ ...row, settled: true }));
    expect(visibleEditPrefix(rows, 'edit').map((row) => row.id)).toEqual([
      'old-user',
      'old-reply',
      'edit',
      'earlier-timer',
    ]);
    expect(visibleEditPrefix(rows, 'edit').find((row) => row.id === 'edit')?.hasAttachments).toBe(
      true,
    );
    expect(visibleEditPrefix(rows, 'foreign')).toBe(rows);
  });

  test('image delivery advisories disappear on reload without a generic failure row', async () => {
    const f = fixture();
    const cases = [
      ['image_delivery_outcome_unknown', '图片处理结果未确认', '已停止自动重发'],
      ['image_observation_outcome_unknown', '图片处理结果未确认', '是否完整完成'],
      ['image_window_outcome_unknown', '图片处理结果未确认', '核对本轮'],
      ['image_member_provider_limit', '单张图片仍超出模型服务限制', '包含单张图片的请求'],
      ['image_delivery_limit', '图片请求仍被模型服务拒绝', '不表示图片已成功交付'],
      ['image_source_missing', '历史图片副本不可用', '受管图片副本缺失'],
      ['image_source_unverified', '图片来源无法核验', '当前访问资格'],
      ['image_window_not_dispatched', '图片请求未发送', '本次图片请求未发送'],
      ['image_delivery_pending', '图片尚未处理完成', '暂不能压缩'],
    ];
    try {
      for (const [reason, summary, detail] of cases) {
        for (const cold of [false, true]) {
          if (cold) await act(async () => f.root.render(null));
          const transcript = desktopTranscript({
            messages: [
              message('u', 'user', '1', '检查图片'),
              message('saved', 'assistant', '2', '已保存的阶段回复'),
              { ...message('next', 'user', '3', '下一轮'), runId: 'r2' },
            ],
            runs: [{ ...run(), status: 'failed', reason: reason! }, run('r2')],
            tools: [],
            storeId: 'store',
            sessionId: 's',
            failureNoticesSince: cold ? 3001 : 1000,
            traceTurns: true,
          });
          const failures = transcript.messages.filter((m) => m.systemKind === 'turn_failure');
          expect(failures).toHaveLength(cold ? 0 : 1);
          if (!cold) {
            expect(failures[0]!.failure?.reasonCode).toBe(reason);
            expect(failures[0]!.text).not.toContain(reason!);
            expect(
              transcript.messages.findIndex((m) => m.systemKind === 'turn_failure'),
            ).toBeLessThan(transcript.messages.findIndex((m) => m.id === 'next'));
          }
          await act(async () =>
            f.root.render(
              <Conversation
                {...transcript}
                loading={false}
                selected
                connected
                traceTurns
                saveReading={() => {}}
              />,
            ),
          );
          const notice = f.host.querySelector('.turn-failure');
          if (cold) {
            expect(notice).toBeNull();
            expect(f.host.textContent).not.toContain('本轮异常结束');
            expect(f.host.textContent).toContain('已保存的阶段回复');
            expect(f.host.textContent).toContain('用时');
            expect(transcript.messages.some((row) => row.turnTerminalStatus === 'failed')).toBe(
              true,
            );
          } else {
            expect(notice?.getAttribute('role')).toBe('alert');
            expect(notice?.getAttribute('aria-label')).toBe(summary!);
            expect(notice?.textContent).toContain(detail!);
            expect(notice?.textContent).not.toContain('原文件已丢失');
            expect(notice?.textContent).not.toContain('32 MiB');
            expect(f.host.querySelectorAll('.turn-failure')).toHaveLength(1);
          }
        }
      }
      const unknown = desktopTranscript({
        messages: [message('u', 'user', '1', 'test')],
        runs: [{ ...run(), status: 'failed', reason: 'unrecognized_reason' }],
        tools: [],
        storeId: 'store',
        sessionId: 's',
      });
      expect(unknown.messages.find((m) => m.systemKind === 'turn_failure')!.text).toContain(
        '未提供可核实的错误原因',
      );
      const running = desktopTranscript({
        messages: [message('u', 'user', '1', 'test')],
        runs: [
          { ...run(), status: 'running', isActive: true, reason: 'image_delivery_outcome_unknown' },
        ],
        tools: [],
        storeId: 'store',
        sessionId: 's',
      });
      expect(running.messages.some((m) => m.systemKind === 'turn_failure')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('image outcome feedback remains visible without network retry rows', () => {
    const initial: NativeToolExecution = {
      id: 'model-first',
      originStoreId: 'store',
      rootWorkCommandId: 'work',
      rootWorkSeq: '1',
      sessionId: 's',
      runId: 'r',
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
      cancelRequestedAt: null,
      result: {
        code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:provider_unavailable',
        incomplete: true,
        modelFailure: { detail: 'rate_limited' },
      },
    };
    const blocked: NativeToolExecution = {
      ...initial,
      id: 'model-retry',
      modelRetry: {
        previousExecutionId: initial.id,
        attempt: 2,
        maxAttempts: 6,
        reason: 'provider_unavailable',
      },
      result: { code: 'image_delivery_outcome_unknown', incomplete: true },
    };
    const project = (runState: NativeRunFact, executions: NativeToolExecution[]) =>
      desktopTranscript({
        messages: [message('input', 'user', '1', '你好')],
        runs: [runState],
        executions,
        tools: [],
        storeId: 'store',
        sessionId: 's',
      }).messages;
    const failed = {
      ...run(),
      status: 'failed' as const,
      reason: 'image_delivery_outcome_unknown',
    };
    const legacy = project(failed, [initial]);
    for (const status of ['failed', 'cancelled', 'interrupted'] as const) {
      const stoppedBeforeRetry = project({ ...run(), status, reason: null }, [initial]);
      expect(stoppedBeforeRetry.some((row) => row.systemKind === 'model_connection')).toBe(false);
    }
    expect(legacy.filter((row) => row.systemKind === 'model_connection')).toHaveLength(0);
    expect(legacy.find((row) => row.systemKind === 'turn_failure')?.text).toContain(
      '已停止自动重发',
    );

    const running = { ...run(), status: 'running' as const, isActive: true, reason: null };
    expect(project(running, [initial]).some((row) => row.systemKind === 'model_connection')).toBe(
      false,
    );
    const waiting = project(running, [initial, { ...blocked, status: 'planned', result: null }]);
    expect(waiting.some((row) => row.systemKind === 'model_connection')).toBe(false);
    const resultUnknown = project(failed, [initial, blocked]);
    expect(resultUnknown.some((row) => row.systemKind === 'model_connection')).toBe(false);
    expect(resultUnknown.find((row) => row.systemKind === 'turn_failure')?.text).toContain(
      '已停止自动重发',
    );
    const recovered = project(run(), [
      initial,
      { ...blocked, status: 'succeeded', result: { content: '你好！' } },
    ]);
    expect(recovered.some((row) => row.systemKind === 'model_connection')).toBe(false);
    expect(recovered.some((row) => row.systemKind === 'turn_failure')).toBe(false);
  });

  test('legacy cumulative image failure stays failed while a new successful continuation survives cold projection', async () => {
    const f = fixture();
    const records: NativeRunFact[] = [
      { ...run(), status: 'failed', reason: 'image_context_too_large' },
      run('r2'),
    ];
    const saved = [
      message('old-input', 'user', '1', '查看这些图片'),
      message('old-progress', 'assistant', '2', '已读取图片'),
      { ...message('continue-input', 'user', '3', '请继续查看归档图片'), runId: 'r2' },
      { ...message('continue-final', 'assistant', '4', '已完成本次图片任务'), runId: 'r2' },
    ];
    const frozenRecords = JSON.stringify(records);
    try {
      for (const cold of [false, true]) {
        if (cold) await act(async () => f.root.render(null));
        const transcript = desktopTranscript({
          messages: saved,
          runs: records,
          tools: [],
          storeId: 'store',
          sessionId: 's',
        });
        const failure = transcript.messages.filter((m) => m.systemKind === 'turn_failure');
        expect(failure).toHaveLength(1);
        expect(failure[0]!.failure?.reasonCode).toBe('image_context_too_large');
        expect(failure[0]!.turnId).toBe(
          transcript.messages.find((m) => m.id === 'old-input')!.turnId,
        );
        expect(failure[0]!.turnId).not.toBe(
          transcript.messages.find((m) => m.id === 'continue-final')!.turnId,
        );
        expect(transcript.messages.indexOf(failure[0]!)).toBeLessThan(
          transcript.messages.findIndex((m) => m.id === 'continue-input'),
        );
        expect(transcript.messages.find((m) => m.id === 'continue-final')!.finalReply).toBe(true);
        expect(
          transcript.messages.find((m) => m.id === 'old-progress')!.finalReply,
        ).toBeUndefined();
        expect(
          transcript.messages
            .filter((m) => m.systemKind === 'turn_terminal')
            .map((m) => m.turnTerminalStatus),
        ).toEqual(['failed', 'completed']);
        await act(async () =>
          f.root.render(
            <Conversation
              {...transcript}
              loading={false}
              selected
              connected
              saveReading={() => {}}
            />,
          ),
        );
        const notice = f.host.querySelector('.turn-failure')!;
        expect(f.host.querySelectorAll('.turn-failure')).toHaveLength(1);
        expect(notice.getAttribute('aria-label')).toBe('此前图片累计超限');
        expect(notice.textContent).toContain('先发送文字继续请求');
        expect(notice.textContent).toContain('无需先缩图或重跑原工具');
        expect(notice.textContent).toContain('若归档副本不可用');
        expect(notice.textContent).toContain('当前访问权限和模型服务限制');
        expect(notice.textContent).not.toContain('请指定较小的图片副本');
        expect(JSON.stringify(records)).toBe(frozenRecords);
      }
    } finally {
      await f.close();
    }
  });

  test('empty Model replies show a stable retry result and the saved blank turn has a readable explanation', async () => {
    const f = fixture();
    const input = message('input', 'user', '1', '继续原会话');
    const blank: Message = {
      ...message('blank-reply', 'assistant', '2', ''),
      sourceIds: ['model-0'],
      outputBody: {
        kind: 'model_output',
        executionId: 'model-0',
        complete: true,
        contentBytes: '0',
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
    const completed = { ...run(), status: 'completed' as const, isActive: false };
    const attempts: NativeToolExecution[] = Array.from({ length: 6 }, (_, index) => ({
      id: `model-${index}`,
      originStoreId: 'store',
      rootWorkCommandId: 'work',
      rootWorkSeq: '1',
      sessionId: 's',
      runId: 'r',
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
      cancelRequestedAt: null,
      result: {
        code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:stream_incomplete',
        incomplete: true,
        modelFailure: { detail: 'empty_response' },
      },
      ...(index && {
        modelRetry: {
          previousExecutionId: `model-${index - 1}`,
          attempt: index + 1,
          maxAttempts: 6,
          reason: 'stream_incomplete',
        },
      }),
    }));
    const draw = (
      messages: Message[],
      fact: NativeRunFact,
      executions: NativeToolExecution[] = [],
    ) => {
      const transcript = desktopTranscript({
        messages,
        runs: [fact],
        executions,
        tools: [],
        storeId: 'store',
        sessionId: 's',
        failureNoticesSince: 1000,
        traceTurns: true,
      });
      return act(async () =>
        f.root.render(
          <Conversation
            {...transcript}
            traceTurns
            selected
            connected
            loading={false}
            saveReading={() => {}}
          />,
        ),
      );
    };
    try {
      await draw([input, blank], completed);
      expect(f.host.querySelector('.model-connection')?.textContent).toContain('模型未返回回复');
      expect(completed.status).toBe('completed');
      await draw([input, blank, message('reply', 'assistant', '3', '已保存的正文')], completed);
      expect(f.host.querySelector('.model-connection')).toBeNull();
      expect(f.host.textContent).toContain('已保存的正文');

      const running = { ...run(), status: 'running' as const, isActive: true };
      const retrying = [
        attempts[0]!,
        { ...attempts[1]!, status: 'running' as const, result: null },
      ];
      await draw([input], running, retrying);
      const row = f.host.querySelector('.model-connection');
      expect(row?.textContent).toContain('模型未返回回复，正在重试');
      expect(row?.textContent).toContain('第 1/5 次重试');
      expect(row?.querySelector('[data-tool-glyph="reconnect"]')).toBeNull();
      await draw(
        [
          input,
          {
            ...message('reasoning-only', 'assistant', '2', ''),
            status: 'incomplete',
            firstOutput: 'reasoning',
            sourceIds: ['model-1'],
          },
        ],
        running,
        retrying,
      );
      expect(f.host.querySelector('.model-connection')).toBe(row);
      expect(row?.textContent).toContain('模型未返回回复，正在重试');
      expect(f.host.textContent).not.toContain('正在尝试重连');
      const disconnected: NativeToolExecution = {
        ...attempts[1]!,
        result: {
          code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed',
          incomplete: true,
        },
      };
      await draw([input], running, [
        attempts[0]!,
        disconnected,
        {
          ...attempts[2]!,
          status: 'running',
          result: null,
          modelRetry: {
            ...attempts[2]!.modelRetry!,
            maxAttempts: null,
            reason: 'connection_failed',
          },
        },
      ]);
      expect(f.host.querySelector('.model-connection')?.textContent).toBe('正在尝试重连');
      await draw([input], running, [
        {
          ...attempts[0]!,
          result: {
            code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed',
            incomplete: true,
            modelFailure: { detail: 'connection_interrupted' },
          },
        },
        {
          ...attempts[1]!,
          status: 'running',
          result: null,
          modelRetry: {
            ...attempts[1]!.modelRetry!,
            reason: 'connection_failed',
            maxAttempts: 2,
          },
        },
      ]);
      expect(f.host.querySelector('.model-connection')?.textContent).toBe('正在尝试重连');
      await draw(
        [input],
        { ...completed, status: 'failed', reason: 'model_reconnect_exhausted' },
        attempts,
      );
      expect(f.host.querySelectorAll('.model-connection')).toHaveLength(1);
      expect(f.host.querySelector('.turn-failure')).toBeNull();
      await act(async () => {
        f.host.querySelector<HTMLButtonElement>('[aria-label="展开回复重试失败详情"]')!.click();
      });
      expect(f.host.querySelector('[aria-label="回复重试失败详情"]')?.textContent).toContain(
        '模型结束了请求，但没有返回可显示的回复。',
      );
    } finally {
      await f.close();
    }
  });

  test('network retries update one row in the original Turn through recovery, stop and reopen', async () => {
    const f = fixture();
    const attempts: NativeToolExecution[] = Array.from({ length: 8 }, (_, index) => ({
      id: `attempt-${index + 1}`,
      originStoreId: 'store',
      rootWorkCommandId: 'work',
      rootWorkSeq: '1',
      sessionId: 's',
      runId: 'r',
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
      cancelRequestedAt: null,
      authorization: { dispatched: true },
      result: { code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed', incomplete: true },
      ...(index
        ? {
            modelRetry: {
              previousExecutionId: `attempt-${index}`,
              attempt: index + 1,
              maxAttempts: null,
              reason: 'connection_failed',
            },
          }
        : {}),
    }));
    const fact = { ...run(), status: 'running' as const, isActive: true, finishedAt: null };
    const input = message('input', 'user', '1', '原任务');
    const reply = {
      ...message('reply', 'assistant', '2', '恢复后的原轮回复'),
      sourceIds: ['attempt-8'],
    };
    const draw = async (
      executions: NativeToolExecution[],
      current: NativeRunFact = fact,
      messages = [input],
      observation: { executionUnconfirmed?: boolean; unavailable?: boolean } = {},
    ) => {
      const transcript = desktopTranscript({
        messages,
        runs: [current],
        executions,
        tools: [],
        storeId: 'store',
        sessionId: 's',
        traceTurns: true,
      });
      await act(async () =>
        f.root.render(
          <Conversation
            {...transcript}
            turnActivity={transcript.turnActivity && { ...transcript.turnActivity, ...observation }}
            traceTurns
            loading={false}
            selected
            connected
            saveReading={() => {}}
          />,
        ),
      );
      return transcript.messages;
    };
    const row = () => f.host.querySelector('.model-connection');
    const expectReconnect = (
      messages: ReturnType<typeof desktopTranscript>['messages'],
      state: 'absent' | 'running' | 'static',
    ) => {
      const count = state === 'absent' ? 0 : 1;
      expect(messages.filter((row) => row.systemKind === 'model_connection')).toHaveLength(count);
      expect(f.host.querySelectorAll('.model-connection')).toHaveLength(count);
      if (count) {
        const active = state === 'running';
        const line = row()!.querySelector('[data-trace-line]')!;
        expect(line.textContent).toBe('正在尝试重连');
        const icon = line.querySelector('[data-tool-glyph="reconnect"]')!;
        expect(line.getAttribute('data-status')).toBe(active ? 'running' : null);
        expect(icon.hasAttribute('data-moving')).toBe(active);
      }
      expect(f.host.querySelector('.turn-failure')).toBeNull();
    };
    const expectActive = () => {
      expect(f.host.querySelectorAll('[data-turn-status="running"]')).toHaveLength(1);
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).toBe('进行中');
    };
    try {
      expectReconnect(await draw(attempts.slice(0, 1)), 'absent');
      expectActive();
      expectReconnect(await draw(attempts.slice(0, 2)), 'running');
      expectActive();
      const first = row();
      for (let end = 3; end <= 6; end++) {
        expectReconnect(await draw(attempts.slice(0, end)), 'running');
        expectActive();
        expect(row()).toBe(first);
      }
      const planned: NativeToolExecution = {
        ...attempts[6]!,
        status: 'planned',
        authorization: { dispatched: false },
        result: null,
      };
      expectReconnect(await draw([...attempts.slice(0, 6), planned]), 'running');
      expectReconnect(
        await draw([
          ...attempts.slice(0, 6),
          { ...planned, status: 'dispatching', authorization: { dispatched: true } },
        ]),
        'running',
      );
      expect(row()).toBe(first);
      expectReconnect(await draw(attempts.slice(0, 7)), 'running');
      expect(row()).toBe(first);
      const retry: NativeToolExecution = { ...attempts[7]!, status: 'running', result: null };
      const dispatched = [...attempts.slice(0, 7), retry];
      expectReconnect(await draw(dispatched), 'running');
      expectActive();
      expect(row()).toBe(first);
      for (const pause of [{ executionUnconfirmed: true }, { unavailable: true }]) {
        expectReconnect(await draw(dispatched, fact, [input], pause), 'static');
        expectReconnect(await draw(dispatched), 'running');
        expect(row()).toBe(first);
      }
      const reasoning: Message = {
        ...reply,
        content: '',
        firstOutput: 'reasoning',
        status: 'incomplete',
      };
      const receiving = await draw(dispatched, fact, [input, reasoning]);
      expectReconnect(receiving, 'static');
      expect(row()).toBe(first);
      const reasoningIndex = receiving.findIndex((row) => row.reasoningSource === reasoning.id);
      expect(
        receiving.slice(0, reasoningIndex).filter((row) => row.systemKind === 'model_connection'),
      ).toHaveLength(1);
      expect(receiving[reasoningIndex]?.role).toBe('thinking');
      expectReconnect(await draw(attempts, fact, [input, reasoning]), 'static');
      const final: NativeToolExecution = { ...attempts[7]!, status: 'succeeded', result: null };
      const completed = { ...fact, status: 'completed' as const, isActive: false };
      const saved = await draw([...attempts.slice(0, 7), final], completed, [input, reply]);
      expectReconnect(saved, 'static');
      expect(saved.filter(({ role }) => role !== 'system').map(({ id }) => id)).toEqual([
        input.id,
        reply.id,
      ]);
      const replyIndex = saved.findIndex((row) => row.id === reply.id);
      expect(
        saved.slice(0, replyIndex).filter((row) => row.systemKind === 'model_connection'),
      ).toHaveLength(1);
      expect(f.host.querySelector('.agent-turn-final')?.textContent).toContain(reply.content);
      await act(async () => f.root.render(null));
      expectReconnect(
        await draw([...attempts.slice(0, 7), final], completed, [input, reply]),
        'static',
      );
      const stopped = { ...fact, status: 'cancelled' as const, isActive: false };
      expectReconnect(
        await draw([...attempts.slice(0, 7), { ...planned, status: 'cancelled' }], stopped),
        'static',
      );
      expect(f.host.textContent).toContain('你已停止');
      await act(async () => f.root.render(null));
      expectReconnect(await draw(attempts.slice(0, 7), stopped), 'static');
      expect(f.host.textContent).toContain('你已停止');
      await act(async () => f.root.render(null));
      // A clipped history may have the dispatched retry without its preceding failure.
      expectReconnect(await draw([retry]), 'running');
      const clipped = row();
      expect(clipped?.querySelector('button')).toBeNull();
      expectReconnect(await draw(dispatched), 'running');
      expect(row()).toBe(clipped);
      expect(row()?.querySelector('button')).not.toBeNull();
      expectReconnect(await draw([{ ...retry, cancelRequestedAt: 2500 }]), 'static');
      expectReconnect(await draw([retry], { ...fact, status: 'cancelling' }), 'static');
      expectReconnect(await draw([retry], stopped), 'static');
    } finally {
      await f.close();
    }
  });

  test('interleaved Turns keep separate reconnect rows and output order with a clipped prefix', () => {
    const attempt = (
      runId: string,
      id: string,
      previousExecutionId?: string,
    ): NativeToolExecution => ({
      id,
      originStoreId: 'store',
      rootWorkCommandId: 'work',
      rootWorkSeq: '1',
      sessionId: 's',
      runId,
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status: previousExecutionId ? 'succeeded' : 'failed',
      resultRevision: '1',
      cancelRequestedAt: null,
      result: previousExecutionId
        ? null
        : { code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed', incomplete: true },
      ...(previousExecutionId
        ? {
            modelRetry: {
              previousExecutionId,
              attempt: 2,
              maxAttempts: 6,
              reason: 'connection_failed',
            },
          }
        : {}),
    });
    const saved = (runId: string, id: string, seq: string, sourceId: string) => ({
      ...message(id, 'assistant', seq, id),
      runId,
      sourceIds: [sourceId],
    });
    const history = {
      storeId: 'store',
      sessionId: 's',
      tools: [],
      runs: [run('a'), run('b'), run('c')],
      executions: [
        attempt('a', 'a-first'),
        attempt('b', 'b-retry', 'b-clipped'),
        attempt('a', 'a-retry', 'a-first'),
        attempt('c', 'c-first'),
        attempt('c', 'c-retry', 'c-first'),
      ],
      messages: [
        saved('a', 'a-partial', '1', 'a-first'),
        saved('c', 'c-partial', '2', 'c-first'),
        saved('b', 'b-result', '3', 'b-retry'),
        saved('a', 'a-result', '4', 'a-retry'),
      ],
    };
    const transcript = desktopTranscript(history);
    expect(
      transcript.messages
        .filter((row) => row.role === 'assistant' || row.systemKind === 'model_connection')
        .map((row) => row.id),
    ).toEqual(['a-partial', 'c-partial', 'b-result', 'a-result']);
    const visible = desktopTranscript({
      ...history,
      executions: history.executions.map((entry) =>
        entry.modelRetry
          ? { ...entry, modelRetry: { ...entry.modelRetry, maxAttempts: null } }
          : entry,
      ),
    }).messages;
    const reconnects = visible.filter((row) => row.modelReconnectTurnId);
    expect(reconnects).toHaveLength(3);
    expect(new Set(reconnects.map((row) => row.id)).size).toBe(3);
    for (const id of ['a', 'b', 'c']) {
      const turnId = visible.find(
        (row) => row.id === `${id}-result` || row.id === `${id}-partial`,
      )!.turnId;
      const order = visible
        .filter(
          (row) => row.turnId === turnId && (row.role === 'assistant' || row.modelReconnectTurnId),
        )
        .map((row) => (row.modelReconnectTurnId ? 'reconnect' : row.id));
      expect(order).toEqual([
        ...(id === 'b' ? [] : [`${id}-partial`]),
        'reconnect',
        ...(id === 'c' ? [] : [`${id}-result`]),
      ]);
    }
  });

  test('legacy exhausted connections keep one final failure in their original Turn on reopen', async () => {
    const f = fixture();
    const attempts: NativeToolExecution[] = Array.from({ length: 6 }, (_, index) => ({
      id: `model-${index}`,
      originStoreId: 'store',
      rootWorkCommandId: 'work',
      rootWorkSeq: '1',
      sessionId: 's',
      runId: 'r',
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
      cancelRequestedAt: null,
      result: {
        code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:connection_failed',
        incomplete: true,
        modelFailure: {
          detail: 'connection_timeout',
          message: 'private-token raw stack ECONNREFUSED http://private',
        },
      },
      ...(index
        ? {
            modelRetry: {
              previousExecutionId: `model-${index - 1}`,
              attempt: index + 1,
              maxAttempts: 6,
              reason: 'connection_failed',
            },
          }
        : {}),
    }));
    const project = (fact: NativeRunFact, executions = attempts) =>
      desktopTranscript({
        messages: [message('input', 'user', '1', '原任务')],
        runs: [fact],
        executions,
        tools: [],
        storeId: 'store',
        sessionId: 's',
      });
    const failed: NativeRunFact = {
      ...run(),
      status: 'failed',
      reason: 'model_reconnect_exhausted',
      isActive: false,
    };
    const terminal = project(failed);
    const draw = (transcript = terminal) =>
      f.root.render(
        <Conversation {...transcript} selected connected loading={false} saveReading={() => {}} />,
      );
    try {
      const finishing = project({ ...run(), status: 'running', isActive: true });
      expect(finishing.messages.some((row) => row.systemKind === 'model_connection')).toBe(false);
      expect(finishing.messages.some((row) => row.systemKind === 'turn_failure')).toBe(false);
      expect(terminal.messages.some((row) => row.systemKind === 'model_connection')).toBe(false);
      const later = desktopTranscript({
        messages: [
          message('input', 'user', '1', '原任务'),
          { ...message('next-input', 'user', '2', '明确新任务'), runId: 'next-run' },
          { ...message('next-reply', 'assistant', '3', '新任务回复'), runId: 'next-run' },
        ],
        runs: [
          run('next-run'),
          { ...run(), status: 'failed', reason: 'model_reconnect_exhausted', isActive: false },
        ],
        executions: attempts,
        tools: [],
        storeId: 'store',
        sessionId: 's',
      });
      expect(later.messages.findIndex((model) => model.systemKind === 'turn_failure')).toBeLessThan(
        later.messages.findIndex((model) => model.id === 'next-input'),
      );
      const assertFailure = () => {
        expect(f.host.querySelectorAll('button.agent-turn-summary')).toHaveLength(0);
        expect(f.host.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
          'open',
        );
        expect(f.host.querySelector('.model-connection')).toBeNull();
        expect(f.host.querySelectorAll('.turn-failure')).toHaveLength(1);
        const alert = f.host.querySelector('.turn-failure')!;
        expect(alert.closest('.agent-turn-process')).not.toBeNull();
        expect(alert.textContent).toContain('连接模型服务超时');
        expect(alert.textContent).toContain('网络和代理');
        expect(f.host.textContent).not.toMatch(
          /private-token|raw stack|ECONNREFUSED|http:\/\/private|MODEL_ATTEMPT|次重连/,
        );
        expect(f.host.querySelector('.is-running')).toBeNull();
      };
      await act(async () => draw());
      assertFailure();
      await act(async () => f.root.render(null));
      await act(async () => draw(project(failed, attempts.slice(-2))));
      assertFailure();
      await act(async () => f.root.render(null));
      const reopened = project(failed);
      expect(reopened.messages).toEqual(terminal.messages);
      await act(async () => draw(reopened));
      assertFailure();
      for (const [code, detail, expected] of [
        ['provider_unavailable', 'rate_limited', '限制了请求频率'],
        ['provider_unavailable', 'service_unavailable', '暂时不可用'],
        ['connection_failed', 'connection_refused', '拒绝了连接'],
        ['connection_failed', 'name_resolution_failed', '无法解析'],
        ['connection_failed', 'connection_interrupted', '传输过程中中断'],
        ['provider_unavailable', 'request_timeout', '回复超时'],
        ['stream_incomplete', 'unrecognized private error', '回复提前结束'],
      ] as const) {
        const last = {
          ...attempts[5]!,
          result: {
            incomplete: true,
            code: `MODEL_ATTEMPT_RETRYABLE_FAILURE:${code}`,
            modelFailure: { detail },
          },
        };
        const mapped = project(
          { ...run(), status: 'failed', reason: 'model_reconnect_exhausted', isActive: false },
          [...attempts.slice(0, 5), last],
        );
        expect(
          mapped.messages.find((model) => model.systemKind === 'turn_failure')?.text,
        ).toContain(expected!);
      }
    } finally {
      await f.close();
    }
  });
}
