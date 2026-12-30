import { expect, test } from 'bun:test';
import type { AgentClient, Execution, Message } from '@kite-ai/client';
import { act } from 'react';
import { nativeConversationWindow } from '../../../electron/conversation-window';
import { NativeToolMessages } from '../../../electron/tool-messages';
import type { NativeBridge, NativeRequest, NativeSelection } from '../../../src/native-bridge';
import type {
  NativeToolMessageFact,
  NativeToolMessagePage,
} from '../../../src/tool-messages-bridge';
import { nextDesktopPresentation } from '../../native-page-dom.fixture';
import {
  ChildAgentIconSlotsContext,
  Conversation,
  DesktopDiagnosticsProvider,
  desktopToolMessage,
  desktopTranscript,
  fixture,
  Harness,
  liveToolMessages,
  message,
  NativeLiveToolMessage,
  NativeToolMessage,
  NativeToolPresentation,
  pageFor,
  projectNativeAgentGroups,
  renderNativeToolGroup,
  SessionPage,
  selection,
  statusExecution,
  statusSelection,
  ToolActivity,
  useNativeToolMessages,
} from './fixture';

export function registerStatusTests() {
  test('a scheduled Shell Tool waits for its own manual Job approval before showing execution', () => {
    const tool = {
      ...statusExecution('shell.execute', 'dispatching'),
      authorization: { dispatched: true },
    };
    const job: Execution = {
      ...statusExecution('shell.command', 'planned'),
      kind: 'job',
      runId: null,
      parentExecutionId: tool.id,
      authorization: {
        dispatched: false,
        human: {
          interactionId: 'allow-checkout',
          state: 'pending',
          revision: '1',
          acceptedDecisionRevision: null,
          accepted: false,
          decision: null,
        },
      },
    };
    const row = (observed: Execution[]) =>
      liveToolMessages(statusSelection([tool, ...observed]), [])[0]!.message;
    expect(row([job])).toMatchObject({
      approval: { state: 'awaiting_user', interactionId: 'allow-checkout' },
      dispatchCommitted: false,
    });
    for (const other of [
      { ...job, sessionId: 'other' },
      { ...job, parentExecutionId: 'wrong' },
      { ...job, runId: 'other' },
      { ...job, status: 'running' as const, authorization: { dispatched: true } },
    ]) {
      expect(row([other]).approval).toBeUndefined();
      expect(row([other]).dispatchCommitted).toBe(true);
    }
    expect(row([job, { ...job, id: 'other' }]).approval).toBeUndefined();
  });

  test('automatic Shell check stays visible across the initial receipt and clears on dispatch', async () => {
    const f = fixture();
    const tool = statusExecution('shell.execute', 'succeeded');
    const job: Execution = {
      ...statusExecution('shell.command', 'planned'),
      kind: 'job',
      runId: null,
      parentExecutionId: tool.id,
      authorization: {
        dispatched: false,
        check: {
          executionId: 'review',
          status: 'running',
          decision: 'unavailable',
          reason: 'check',
          requireApproval: false,
        },
      },
    };
    const receipt: Message = {
      id: 'receipt',
      role: 'tool',
      sessionId: 's',
      runId: 'run',
      seq: '1',
      status: 'complete',
      sourceIds: [tool.id],
      content: JSON.stringify({ output: '' }),
    };
    const fact: NativeToolMessageFact = {
      messageId: 'receipt',
      executionId: tool.id,
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      shellResultVerified: true,
      shellInput: {
        operation: 'execute',
        command: 'example',
        commandOffset: 0,
        commandNextOffset: null,
      },
      shellJobExecutionId: job.id,
      shellOutputReceipt: { jobStatus: 'planned' },
      shellSession: {
        jobExecutionId: job.id,
        starterExecutionId: tool.id,
        sessionId: 1,
        terminal: false,
        end: { afterSeq: '0', offset: 0 },
      },
    };
    const render = async (current: Execution) => {
      const projected = desktopTranscript({
        messages: [receipt],
        runs: statusSelection([tool]).runs,
        tools: [fact],
        executions: [tool, current],
        storeId: 'store',
        sessionId: 's',
      }).messages.find((m) => m.id === receipt.id)!;
      await act(async () => f.root.render(<NativeToolMessage message={projected} />));
      return projected;
    };
    try {
      expect((await render(job)).approval?.state).toBe('checking');
      const manual = await render({
        ...job,
        authorization: {
          dispatched: false,
          human: {
            interactionId: 'allow',
            state: 'pending',
            revision: '1',
            acceptedDecisionRevision: null,
            accepted: false,
            decision: null,
          },
        },
      });
      expect(manual).toMatchObject({
        approval: { state: 'awaiting_user' },
        dispatchCommitted: false,
        settled: false,
      });
      await render(job);
      expect(f.host.querySelector('.tool-approval-icon[aria-label="正在自动审批"]')).not.toBeNull();
      expect(f.host.textContent).not.toContain('等待执行');
      expect((await render({ ...job, parentExecutionId: 'other' })).approval).toBeUndefined();
      expect(
        (await render({ ...job, status: 'dispatching', authorization: { dispatched: true } })).shell
          ?.jobStatus,
      ).toBe('dispatching');
      expect(f.host.querySelector('.tool-approval-icon')).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('a verified MCP name replaces its generic title in place without closing the original result', async () => {
    const f = fixture();
    const fact = {
      definitionId: `mcp.docs.${'a'.repeat(32)}`,
      definitionVersion: 'b'.repeat(64),
      status: 'failed' as const,
    };
    const render = (label?: string) =>
      act(async () =>
        f.root.render(
          <NativeToolMessage
            message={desktopToolMessage(
              { ...fact, ...(label ? { label } : {}) },
              'original-mcp',
              'ORIGINAL_MCP_ERROR 雪🙂',
            )}
          />,
        ),
      );
    try {
      await render();
      expect(f.host.textContent).toContain('MCP 工具');
      const summary = f.host.querySelector<HTMLButtonElement>('.tool-activity-summary')!;
      await act(async () => summary.click());
      const viewport = f.host.querySelector('.tool-detail-viewport');
      expect(f.host.textContent).toContain('ORIGINAL_MCP_ERROR 雪🙂');
      await render('MCP · Docs-Service · search_docs');
      expect(f.host.textContent).toContain('MCP 工具调用失败');
      expect(f.host.textContent).toContain('MCP · Docs-Service · search_docs');

      expect(f.host.textContent).not.toContain(fact.definitionId);
      expect(f.host.querySelector('.tool-activity-summary')).toBe(summary);
      expect(summary.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.querySelector('.tool-detail-viewport')).toBe(viewport);
      expect(f.host.textContent).toContain('ORIGINAL_MCP_ERROR 雪🙂');
    } finally {
      await f.close();
    }
  });

  test('the retained tool UI shows exact failures without exposing unverified Shell JSON; unknown versions remain literal and escaped', async () => {
    const f = fixture(),
      requests: NativeRequest[] = [];
    const values = [
      message('shell', '{"accepted":true,"shellId":"job 雪🙂"}'),
      message('failed', 'file_not_found'),
      message('future', '<img src="https://invalid.example/leak"> original unknown result'),
    ];
    const bridge = {
      request: async (request: NativeRequest) => {
        requests.push(request);
        return request.method === 'toolMessages.list' ? pageFor(request, 's') : null;
      },
    } as NativeBridge;
    const render = (messages = values) =>
      act(async () =>
        f.root.render(<Harness bridge={bridge} selected={selection()} messages={messages} />),
      );
    try {
      await render();
      const failed = [...f.host.querySelectorAll('.tool-activity')].find((node) =>
        node.textContent?.includes('missing.txt'),
      )!;
      expect(failed.querySelector('.tool-activity-summary')?.textContent).toContain(
        '文件读取失败missing.txt',
      );
      expect(failed.querySelector('button.file-link')).toBeNull();
      expect(failed.querySelector('.tool-step-preview')).toBeNull();
      expect(f.host.textContent).not.toContain('file_not_found');
      const failedToggle = failed.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      expect(failedToggle.getAttribute('aria-expanded')).toBe('false');
      await act(async () => failedToggle.click());
      expect(failed.textContent).toContain('file_not_found');
      await act(async () => nextDesktopPresentation(f.dom));
      await act(async () => failedToggle.click());
      await act(async () => nextDesktopPresentation(f.dom));
      expect(failedToggle.getAttribute('aria-expanded')).toBe('false');
      expect(failedToggle.textContent).not.toContain('file_not_found');
      const shell = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
        button.textContent?.includes('启动命令'),
      )!;
      expect(shell).toBeDefined();
      expect(f.host.textContent).not.toContain('已退出');
      await act(async () => shell.click());
      expect(f.host.querySelector('.shell-output')?.textContent).not.toContain(values[0]!.content);
      expect(f.host.querySelector('.shell-result')?.textContent).toBe('启动结果未提供');
      expect(f.host.querySelector('.shell-result-icon')).toBeNull();
      expect(f.host.textContent).not.toContain('已受理');
      const future = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.querySelector('.tool-label')?.textContent === 'task',
      )!;
      await act(async () => future.click());
      expect(f.host.textContent).toContain('结果未知');
      expect(
        [...f.host.querySelectorAll('.tool-detail')].some(
          (entry) => entry.textContent === values[2]!.content,
        ),
      ).toBe(true);
      expect(f.host.querySelector('img')).toBeNull();
      await act(async () => shell.click());
      expect(
        [...f.host.querySelectorAll('.shell-output pre')].some((entry) =>
          entry.textContent?.includes(values[0]!.content),
        ),
      ).toBe(false);
      expect(requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(1);
      expect(
        requests.every((request) =>
          ['toolMessages.list', 'toolMessages.close'].includes(request.method),
        ),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('retired directory receipts remain expandable with original results and no inferred root', async () => {
    const f = fixture();
    try {
      await act(async () =>
        f.root.render(
          <NativeToolMessage
            message={desktopToolMessage(
              {
                definitionId: 'files.list',
                definitionVersion: '1',
                status: 'succeeded',
              },
              'root-directory',
              '{"entries":[],"next":null}',
            )}
          />,
        ),
      );
      expect(f.host.textContent).toContain('files.list');
      expect(f.host.textContent).not.toContain('列出目录');
      expect(f.host.querySelector('.tool-step-target')).toBeNull();
      const toggle = f.host.querySelector<HTMLButtonElement>('button')!;
      await act(async () => toggle.click());
      expect(f.host.textContent).toContain('{"entries":[],"next":null}');
      expect(f.host.querySelector('.tool-activity-step.failed')).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('all metadata batches are scope-bound, a late old-Session read cannot replace the later page, and changed original content is never shown with a stale status', async () => {
    const f = fixture(),
      requests: NativeRequest[] = [];
    let release!: (page: NativeToolMessagePage) => void,
      heldRequest: Extract<NativeRequest, { method: 'toolMessages.list' }> | undefined;
    const held = new Promise<NativeToolMessagePage>((resolve) => {
      release = resolve;
    });
    let hold = true;
    const bridge = {
      request: async (request: NativeRequest) => {
        requests.push(request);
        if (request.method !== 'toolMessages.list') return null;
        if (hold) {
          heldRequest = request;
          return held;
        }
        return pageFor(request, 'later');
      },
    } as NativeBridge;
    try {
      await act(async () =>
        f.root.render(
          <Harness
            bridge={bridge}
            selected={selection()}
            messages={[message('original', 'held old result')]}
          />,
        ),
      );
      expect(heldRequest).toBeDefined();
      hold = false;
      const values = Array.from({ length: 40 }, (_, index) =>
        message(`m${index}`, `later original ${index}`, 'later'),
      );
      await act(async () =>
        f.root.render(
          <Harness bridge={bridge} selected={selection('later', 3)} messages={values} />,
        ),
      );
      expect(
        requests
          .filter((request) => request.method === 'toolMessages.list')
          .map((request) => request.messageIds.length),
      ).toEqual([1, 32, 8]);
      expect(f.host.querySelectorAll('.tool-activity')).toHaveLength(40);
      expect(
        requests.some(
          (request) =>
            request.method === 'toolMessages.close' && request.readId === heldRequest!.readId,
        ),
      ).toBe(true);
      await act(async () => release(pageFor(heldRequest!, 's')));
      expect(f.host.textContent).not.toContain('held old result');
      expect(f.host.querySelectorAll('.tool-activity')).toHaveLength(40);
      hold = true;
      const changed = values.map((value, index) =>
        index === 0 ? { ...value, content: 'new unverified result' } : value,
      );
      await act(async () =>
        f.root.render(
          <Harness bridge={bridge} selected={selection('later', 3)} messages={changed} />,
        ),
      );
      expect(f.host.textContent).toContain('new unverified result');
      expect(f.host.querySelectorAll('.tool-activity')).toHaveLength(39);
    } finally {
      await f.close();
    }
  });

  test('live tool rows come only from current-Store active Run executions and remain distinct from Job completion or a stop request', async () => {
    const f = fixture();
    const execution: Execution = {
      id: 'live',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'tool',
      definitionId: 'shell.launch',
      definitionVersion: '1',
      status: 'running',
      result: null,
      resultRevision: '0',
      cancelRequestedAt: 1,
    };
    const selected: NativeSelection = {
      ...selection(),
      runs: [
        { id: 'run', isActive: true, originStoreId: 'store', sessionId: 's' },
      ] as unknown as NativeSelection['runs'],
      executions: [
        execution,
        { ...execution, id: 'job', kind: 'job' },
        { ...execution, id: 'foreign', originStoreId: 'old' },
        { ...execution, id: 'other', sessionId: 'other' },
        { ...execution, id: 'old-run', runId: 'old' },
      ],
    };
    try {
      const live = liveToolMessages(selected, []);
      expect(live.map((entry) => entry.execution.id)).toEqual(['live']);
      await act(async () =>
        f.root.render(<NativeLiveToolMessage {...live[0]!} unavailable={false} />),
      );
      expect(f.host.textContent).toContain('已请求停止，等待执行结果。');
      expect(f.host.textContent).not.toContain('已停止');
      expect(f.host.querySelector('button')).toBeNull();
      await act(async () => f.root.render(<NativeLiveToolMessage {...live[0]!} unavailable />));
      expect(f.host.textContent).not.toContain('上次确认状态');
      expect(f.host.textContent).toContain('已请求停止，等待执行结果。');
      await act(async () =>
        f.root.render(
          <DesktopDiagnosticsProvider value>
            <NativeLiveToolMessage {...live[0]!} unavailable />
          </DesktopDiagnosticsProvider>,
        ),
      );
      expect(f.host.textContent).not.toContain('上次确认状态');
      expect(f.host.textContent).toContain('已请求停止，等待执行结果。');
      await act(async () =>
        f.root.render(
          <DesktopDiagnosticsProvider value>
            <NativeLiveToolMessage
              {...live[0]!}
              execution={{ ...live[0]!.execution, cancelRequestedAt: null }}
              unavailable
            />
          </DesktopDiagnosticsProvider>,
        ),
      );
      expect(f.host.textContent).toContain('上次确认状态');
      await act(async () =>
        f.root.render(
          <NativeLiveToolMessage
            {...live[0]!}
            message={{ ...live[0]!.message, executionUnconfirmed: true }}
            unavailable
          />,
        ),
      );
      expect(f.host.textContent).not.toContain('已请求停止，等待执行结果。');
      expect(
        liveToolMessages(selected, [{ ...message('result', 'recorded'), sourceIds: ['live'] }]),
      ).toEqual([]);
      expect(
        liveToolMessages(selected, [
          {
            ...message('foreign-result', 'old'),
            sourceIds: ['live'],
            originMessage: { storeId: 'old', sessionId: 's', runId: 'run', messageId: 'old' },
          },
        ]),
      ).toHaveLength(1);
      expect(
        liveToolMessages(
          {
            ...selected,
            runs: [{ id: 'run', isActive: false }] as unknown as NativeSelection['runs'],
          },
          [],
        ),
      ).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('the default wait has no visible Tool row before Store scope and keeps the mounted row at settlement', async () => {
    const f = fixture();
    const presentation = new NativeToolPresentation();
    const execution: Execution = {
      ...statusExecution('task.events', 'planned'),
      toolInput: {},
      authorization: { dispatched: false },
    };
    async function show(observed: Execution) {
      const live = liveToolMessages(statusSelection([observed]), []);
      const rows = presentation.project('s', [], [], live);
      await act(async () =>
        f.root.render(
          rows.map((row) => (
            <NativeToolMessage key={row.presentationKey ?? row.id} message={row} />
          )),
        ),
      );
    }
    try {
      await show(execution);
      expect(f.host.querySelector('.tool-activity')).toBeNull();
      const dispatched: Execution = {
        ...execution,
        status: 'dispatching',
        authorization: { dispatched: true },
      };
      await show(dispatched);
      expect(f.host.textContent).not.toContain('等待 Agent 事件');
      await show({ ...dispatched, result: { agentWaitDispatchIds: ['child-a', 'child-b'] } });
      const row = f.host.querySelector('.tool-activity');
      expect(row?.textContent).toContain('等待 Agent 事件');
      await show({ ...dispatched, status: 'succeeded', toolInput: undefined, result: null });
      expect(f.host.querySelector('.tool-activity')).toBe(row);
    } finally {
      await f.close();
    }
  });

  test('retired discovery IDs use generic live and saved rows without hiding original results', async () => {
    const f = fixture();
    try {
      for (const [definitionId, definitionVersion, title] of [
        ['files.glob', '3', 'files.glob'],
        ['files.search', '5', 'files.search'],
        ['files.glob', '999', 'files.glob'],
        ['files.search', '999', 'files.search'],
      ] as const) {
        const execution = { ...statusExecution(definitionId, 'dispatching'), definitionVersion };
        const [live] = liveToolMessages(statusSelection([execution]), []);
        await act(async () =>
          f.root.render(<NativeLiveToolMessage {...live!} unavailable={false} />),
        );
        expect(f.host.textContent).toContain(title);
        expect(f.host.querySelector('.tool-step-target')).toBeNull();
        await act(async () =>
          f.root.render(
            <NativeToolMessage
              message={desktopToolMessage(
                { ...execution, status: 'succeeded' },
                execution.id,
                '原始工具结果',
              )}
            />,
          ),
        );
        expect(f.host.textContent).toContain(title);
        expect(f.host.querySelector('.tool-step-target')).toBeNull();
      }
    } finally {
      await f.close();
    }
  });

  for (const definitionId of ['files.read', 'files.edit', 'files.write', 'task.list']) {
    test(`actual Native ${definitionId} rows distinguish queued, executing and settled results`, async () => {
      const f = fixture();
      try {
        for (const status of ['planned', 'dispatching', 'succeeded'] as const) {
          const execution = statusExecution(definitionId, status);
          const [live] = liveToolMessages(statusSelection([execution]), []);
          expect(live).toBeDefined();
          // Exercise the live transcript row and the retained ToolActivity branches.
          await act(async () =>
            f.root.render(
              <>
                <section data-case="live">
                  <NativeLiveToolMessage {...live!} unavailable={false} />
                </section>
                <section data-case="retained">
                  <NativeToolMessage
                    message={desktopToolMessage(
                      execution,
                      execution.id,
                      status === 'succeeded' ? 'done' : '',
                    )}
                  />
                </section>
              </>,
            ),
          );
          for (const section of f.host.querySelectorAll('[data-case]')) {
            const active = section.querySelector('[data-slot="trace-line"][data-status="running"]');
            expect(section.textContent).not.toMatch(/等待执行|执行中/);
            if (status === 'planned') {
              expect(active).toBeNull();
              expect(
                section.querySelector('[data-slot="trace-line"][data-status="pending"]'),
              ).not.toBeNull();
            } else if (status === 'dispatching') {
              expect(active).not.toBeNull();
            } else {
              expect(active).toBeNull();
              expect(
                section.querySelector('[data-slot="trace-line"][data-status="pending"]'),
              ).toBeNull();
            }
          }
          expect(f.host.querySelector('.tool-activity')?.classList.contains('is-running')).toBe(
            status === 'dispatching',
          );
        }
      } finally {
        await f.close();
      }
    });
  }

  test('a mixed Native exploration batch shows the dispatched read as active while its sibling remains queued', async () => {
    const f = fixture();
    try {
      const live = liveToolMessages(
        statusSelection([
          statusExecution('files.read', 'dispatching'),
          { ...statusExecution('files.read', 'planned'), id: 'queued-read' },
        ]),
        [],
      );
      await act(async () =>
        f.root.render(
          <ToolActivity
            messages={live.map((entry) => entry.message)}
            expanded
            onToggle={() => {}}
            renderChildren={() => null}
          />,
        ),
      );
      expect(f.host.querySelector('.tool-activity-summary')?.textContent).toContain('读取文件');
      expect(f.host.querySelector('.tool-activity-summary')?.textContent).toBe('读取文件');
      expect(f.host.querySelector('.tool-activity.is-running')).not.toBeNull();
      expect(f.host.querySelector('.tool-activity-step.running')?.getAttribute('aria-label')).toBe(
        '执行中',
      );
      expect(f.host.querySelector('.tool-activity-step.queued')?.getAttribute('aria-label')).toBe(
        '等待执行',
      );
      expect(f.host.textContent).not.toMatch(/等待执行|执行中/);
    } finally {
      await f.close();
    }
  });

  test('Native execution labels preserve automatic check, human approval and refusal precedence', async () => {
    const f = fixture();
    const check: NonNullable<Execution['authorization']>['check'] = {
      executionId: 'check',
      status: 'running',
      decision: 'unavailable',
      reason: 'check',
      requireApproval: false,
    };
    const human: NonNullable<Execution['authorization']>['human'] = {
      interactionId: 'approval',
      state: 'pending',
      revision: '1',
      acceptedDecisionRevision: null,
      accepted: false,
      decision: null,
    };
    try {
      const cases = [
        {
          status: 'planned' as const,
          authorization: { dispatched: false, check },
          label: '正在自动审批',
        },
        {
          status: 'planned' as const,
          authorization: { dispatched: false, human },
          label: '等待人工审批',
        },
        {
          status: 'failed' as const,
          authorization: {
            dispatched: false,
            human: { ...human, state: 'answered' as const, decision: 'deny' as const },
          },
          label: '人工审批已拒绝',
        },
      ];
      for (const item of cases) {
        const execution = {
          ...statusExecution('files.edit', item.status),
          authorization: item.authorization,
        };
        const [live] = liveToolMessages(statusSelection([execution]), []);
        await act(async () =>
          f.root.render(
            <>
              <NativeLiveToolMessage {...live!} unavailable={false} />
              <NativeToolMessage message={desktopToolMessage(execution, execution.id, '')} />
            </>,
          ),
        );
        if (item.status === 'failed') {
          const notices = [...f.host.querySelectorAll('.tool-approval')];
          expect(notices.map((notice) => notice.textContent)).toEqual([item.label, item.label]);
          expect(f.host.querySelector('[data-status="error"]')).toBeNull();
        } else {
          expect(
            f.host.querySelectorAll(`.tool-approval[aria-label="${item.label}"]`),
          ).toHaveLength(2);
          expect(f.host.textContent).not.toContain(item.label);
        }
        expect(f.host.textContent).not.toContain('等待执行');
        expect(f.host.textContent).not.toContain('执行中');
        if (item.status === 'failed') expect(f.host.textContent).not.toContain('未执行');
      }
    } finally {
      await f.close();
    }
  });

  test('verified freshness rejections stay neutral in the real Native grouped transcript while one dispatched failure remains visible', async () => {
    const f = fixture();
    const messages = new Map<string, Message>(),
      executions = new Map<string, Execution>();
    for (let index = 0; index < 5; index++) {
      const id = `read-${index}`,
        code =
          index < 2
            ? 'context_refresh_required'
            : index < 4
              ? 'capability_refresh_required'
              : 'file_not_found';
      messages.set(id, { ...message(id, code), runId: 'r', seq: String(index + 1) });
      executions.set(`e-${id}`, {
        id: `e-${id}`,
        originStoreId: 'store',
        sessionId: 's',
        runId: 'r',
        kind: 'tool',
        definitionId: 'files.read',
        definitionVersion: '4',
        status: 'failed',
        resultRevision: '1',
        cancelRequestedAt: null,
        authorization: { dispatched: index === 4 },
        result: {
          outcome: 'failed',
          content: code,
          details: { code, adapterAttempted: index === 4, dispatchCommitted: index === 4 },
        },
      });
    }
    const manager = new NativeToolMessages(
      {
        verifyConnection: async () => {},
        getExecution: async (id: string) => executions.get(id)!,
      } as unknown as AgentClient,
      () => ({
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        storeId: 'store',
        sessionId: 's',
        workspaceId: 'w',
      }),
      () => messages,
    );
    try {
      const facts = await manager.list({
        method: 'toolMessages.list',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'confirmed',
        messageIds: [...messages.keys()],
      });
      const transcript = desktopTranscript({
        messages: [...messages.values()],
        tools: facts.entries,
        storeId: 'store',
        sessionId: 's',
        runs: [
          {
            id: 'r',
            originStoreId: 'store',
            sessionId: 's',
            status: 'completed',
            isActive: false,
            createdAt: 1,
            finishedAt: 2,
            reason: null,
          },
        ],
      });
      expect(facts.entries.every((entry) => entry.status === 'failed')).toBe(true);
      expect(transcript.messages.filter((entry) => entry.status === 'not_executed')).toHaveLength(
        4,
      );
      await act(async () =>
        f.root.render(
          <SessionPage
            workspaces={[]}
            sessionLabel="refresh"
            readingKey="s"
            loading={false}
            connected
            connectionLabel="local"
            actions={{}}
            messages={transcript.messages}
            renderToolActivity={(group, state) => (
              <ToolActivity {...state} messages={group} renderChildren={() => null} />
            )}
          />,
        ),
      );
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('.agent-turn-summary')!.click(),
      );
      const group = f.host.querySelector<HTMLButtonElement>('.tool-activity-summary')!;
      expect(group.textContent).toContain('读取文件');
      expect(group.textContent).toBe('读取文件');
      await act(async () => group.click());
      const neutral = f.host.querySelectorAll<HTMLButtonElement>(
        '.tool-activity-steps > .tool-activity[aria-label*="此次未执行"] > button',
      );
      expect(neutral).toHaveLength(4);
      for (const row of neutral) {
        expect(row.textContent).not.toContain('此次未执行');
        expect(row.getAttribute('data-status')).toBeNull();
        await act(async () => row.click());
      }
      expect(
        f.host.querySelectorAll(
          '.tool-activity-steps > .tool-activity > button[data-status="error"]',
        ),
      ).toHaveLength(1);
      expect(f.host.textContent?.match(/上下文已更新，此次未执行/g)).toHaveLength(2);
      expect(f.host.textContent?.match(/工具信息已更新，此次未执行/g)).toHaveLength(2);
      expect(f.host.textContent).not.toContain('context_refresh_required');
      expect([...executions.values()].every((entry) => entry.status === 'failed')).toBe(true);
    } finally {
      manager.release();
      await f.close();
    }
  });

  test('MCP live metadata, original receipt and cold history keep one named row without leaking request input', () =>
    verifyMcpRow(false));
  test('profile app icon and tool name survive the transition to saved and cold history', () =>
    verifyMcpRow(true));
  test('snapshot identity renders before any tool metadata read, including cold history', () =>
    verifyMcpRow(true, true));
  async function verifyMcpRow(app: boolean, snapshot = false) {
    const f = fixture(),
      requests: NativeRequest[] = [],
      retained = new NativeToolPresentation();
    const run = {
      id: 'run',
      originCommandId: 'start',
      originStoreId: 'store',
      sessionId: 's',
      isActive: true,
      status: 'running' as const,
      createdAt: 0,
      finishedAt: null,
      reason: null,
    };
    const execution: Execution = {
      ...(snapshot
        ? { mcpDisplay: { server: 'notion', tool: 'Search Notion', appId: 'kite-apps:notion' } }
        : {}),
      id: 'e-mcp',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'tool',
      definitionId: `mcp.docs.${'a'.repeat(32)}`,
      definitionVersion: 'b'.repeat(64),
      status: 'running',
      toolCallId: 'call',
      toolInput: { token: 'DO_NOT_RENDER_ARGUMENT' },
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    };
    let selected = { ...selection(), runs: [run], executions: [execution] };
    let messages: Message[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const label = app
      ? 'MCP · notion · Search Notion'
      : 'MCP · Docs-Service · <img src=x onerror=alert(1)>';
    const bridge = {
      request: async (request: NativeRequest) => {
        requests.push(request);
        if (request.method !== 'toolMessages.list') return null;
        if (first) {
          first = false;
          await gate;
        }
        return {
          ...pageFor(request, 's'),
          entries: [
            {
              messageId: request.executionIds ? 'native-execution:e-mcp' : 'mcp',
              executionId: 'e-mcp',
              definitionId: execution.definitionId,
              definitionVersion: execution.definitionVersion,
              status: request.executionIds ? 'running' : 'succeeded',
              resultRevision: '1',
              label,
              ...(app && { mcpAppId: 'kite-apps:notion' }),
              ...(request.executionIds
                ? {
                    inputSource: {
                      storeId: 'store',
                      sessionId: 's',
                      runId: 'run',
                      toolCallId: 'call',
                    },
                  }
                : {}),
            },
          ],
        } as NativeToolMessagePage;
      },
    } as NativeBridge;
    const saved = [{ ...message('mcp', 'ORIGINAL_MCP_RESULT'), toolCallId: 'call' }];
    const historyWindow = snapshot
      ? {
          messages: saved,
          ...nativeConversationWindow({
            storeId: 'store',
            session: selected.session,
            messages: saved,
            runs: [],
            models: [],
            reviews: [],
            tools: [
              {
                messageId: 'mcp',
                execution: {
                  ...execution,
                  status: 'succeeded',
                  resultRevision: '1',
                  result: { outcome: 'succeeded', content: 'ORIGINAL_MCP_RESULT' },
                },
              },
            ],
            snapshotCursor: '1',
            highWaterSeq: '1',
            nextBeforeSeq: null,
          }),
        }
      : undefined;
    function LiveHarness() {
      const facts = useNativeToolMessages({
        bridge,
        generation: 1,
        selection: selected,
        historyEpoch: 0,
        messages,
        window: historyWindow,
        observationRevision: selected.viewGeneration,
      });
      const transcript = desktopTranscript({
        messages,
        runs: selected.runs,
        tools: facts.entries,
        executions: selected.executions,
        storeId: 'store',
        sessionId: 's',
      });
      const rows = retained.project(
        'mcp-scope',
        transcript.messages,
        facts.entries,
        liveToolMessages(selected, messages, false, facts.entries),
      );
      return (
        <>
          {rows
            .filter((row) => row.role === 'tool')
            .map((row) => (
              <NativeToolMessage key={row.presentationKey ?? row.id} message={row} />
            ))}
        </>
      );
    }
    const render = () => act(async () => f.root.render(<LiveHarness />));
    try {
      await render();
      expect(
        requests.some(
          (request) =>
            request.method === 'toolMessages.list' && request.executionIds?.[0] === 'e-mcp',
        ),
      ).toBe(!snapshot);
      expect(f.host.textContent).toContain(snapshot ? 'Notion · Search Notion' : 'MCP 工具');
      if (snapshot) expect(f.host.querySelector('[data-app="notion"]')).not.toBeNull();
      expect(f.host.textContent).not.toContain('DO_NOT_RENDER_ARGUMENT');
      const summary = f.host.querySelector('.tool-activity-summary');
      const row = f.host.querySelector('.tool-activity');
      await act(async () => release());
      await render();
      expect(f.host.textContent).toContain(
        app ? 'Notion · Search Notion' : '调用 MCP 工具 · Docs-Service',
      );
      expect(
        f.host.querySelectorAll(
          '[data-slot="trace-icon"] > .kite-plugin-identity[data-app="notion"]',
        ).length,
      ).toBe(app ? 1 : 0);
      expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
      expect(f.host.querySelector('img')).toBeNull();
      expect(f.host.querySelector('.tool-activity-summary') === summary).toBe(true);
      messages = [{ ...message('mcp', 'ORIGINAL_MCP_RESULT'), toolCallId: 'call' }];
      selected = {
        ...selected,
        viewGeneration: 2,
        executions: [{ ...execution, status: 'succeeded' }],
      };
      await render();
      expect(f.host.textContent).toContain(
        app ? 'Notion · Search Notion' : '调用 MCP 工具 · Docs-Service',
      );
      expect(
        f.host.querySelectorAll(
          '[data-slot="trace-icon"] > .kite-plugin-identity[data-app="notion"]',
        ).length,
      ).toBe(app ? 1 : 0);
      expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
      expect(f.host.querySelector('.tool-activity') === row).toBe(true);
      expect(f.host.querySelectorAll('.tool-activity-summary').length).toBe(1);
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('.tool-activity-summary')!.click(),
      );
      expect(f.host.textContent).toContain('ORIGINAL_MCP_RESULT');
      const viewport = f.host.querySelector('.tool-detail-viewport');
      selected = {
        ...selected,
        viewGeneration: 3,
        executions: [],
        runs: [{ ...run, isActive: false }],
      };
      await render();
      expect(f.host.textContent).toContain(
        app ? 'Notion · Search Notion' : '调用 MCP 工具 · Docs-Service',
      );
      expect(
        f.host.querySelectorAll(
          '[data-slot="trace-icon"] > .kite-plugin-identity[data-app="notion"]',
        ).length,
      ).toBe(app ? 1 : 0);
      expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
      expect(f.host.querySelector('.tool-detail-viewport')).toBe(viewport);
      expect(f.host.textContent).not.toContain('DO_NOT_RENDER_ARGUMENT');
      // Fresh hook/cache, with only a saved receipt and no current live catalogue.
      await act(async () => f.root.render(<div />));
      await render();
      expect(f.host.textContent).toContain(
        app ? 'Notion · Search Notion' : '调用 MCP 工具 · Docs-Service',
      );
      expect(
        f.host.querySelectorAll(
          '[data-slot="trace-icon"] > .kite-plugin-identity[data-app="notion"]',
        ).length,
      ).toBe(app ? 1 : 0);
      expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
      expect(f.host.querySelectorAll('.tool-activity-summary').length).toBe(1);
      if (snapshot)
        expect(requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(
          0,
        );
    } finally {
      release();
      await f.close();
    }
  }

  test('agent recipient labels follow the window language and never imply a confirmed delivery for an unknown result', async () => {
    const f = fixture();
    try {
      const host = f.dom.window;
      const fact = {
        messageId: 'outgoing',
        executionId: 'send',
        definitionId: 'task.message',
        definitionVersion: '1',
        status: 'succeeded',
        resultRevision: '1',
        target: 'a94',
        agentMessageAccepted: true,
        agentMessageRecipient: 'Billing #94',
      } as const;
      for (const [language, title] of [
        ['en-US', 'Message to Billing #94 · Sent'],
        ['ja-JP', '「Billing #94」へのメッセージ · 送信済み'],
        ['ko-KR', '메시지 수신자: Billing #94 · 전송됨'],
        ['zh-TW', '傳送給「Billing #94」Agent · 已傳送'],
        ['zh-CN', '发给「Billing #94」Agent · 已发送'],
      ] as const) {
        Object.defineProperty(host.navigator, 'language', { configurable: true, value: language });
        host.dispatchEvent(new host.Event('languagechange'));
        expect(desktopToolMessage(fact, fact.messageId, '').title).toBe(title);
        expect(
          desktopToolMessage({ ...fact, status: 'outcome_unknown' }, fact.messageId, '').title,
        ).not.toBe(title);
      }
    } finally {
      await f.close();
    }
  });

  test('a single Agent send in a completed turn has its own disclosure for the original body', async () => {
    const f = fixture();
    const preview = '请核对重开后的阅读位置。';
    const full = `${preview}\n这是正文余下未展开的部分。`;
    const fact: NativeToolMessageFact = {
      messageId: 'send-message',
      executionId: 'send-execution',
      definitionId: 'task.message',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      target: 'a94',
      agentMessageAccepted: true,
      agentMessageRecipient: '会话界面 #94',
      agentMessageBody: { text: preview, truncated: true },
    };
    const model = {
      ...desktopToolMessage(fact, fact.messageId, '{"accepted":true,"delivery":"queued"}'),
      turnId: 'send-turn',
    };
    let reads = 0;
    try {
      await act(async () =>
        f.root.render(
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={[model]}
            saveReading={() => {}}
            turnActivity={{ turnId: model.turnId, status: 'completed' }}
            initialReading={{
              top: 0,
              follow: false,
              expanded: { 'turn:send-turn:complete': true },
            }}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: [fact],
                retainedFact: () => undefined,
                liveTools: [],
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                renderOriginal: () => null,
                readAgentMessageBody: async (selected) => {
                  expect(selected.executionId).toBe(fact.executionId);
                  reads++;
                  return full;
                },
              })
            }
          />,
        ),
      );
      const row = f.host.querySelector<HTMLButtonElement>(
        '[data-agent-message-send] button.tool-activity-summary',
      );
      if (!row) throw Error('The send row needs its own disclosure in the completed turn.');
      expect(row.textContent).toBe('发给「会话界面 #94」Agent · 已发送');
      expect(row.closest('article')?.getAttribute('aria-label')).toBe(row.textContent);
      expect(row.querySelector('[title]')?.getAttribute('title')).toBe(row.textContent);
      expect(row.getAttribute('aria-expanded')).toBe('false');
      expect(f.host.textContent).not.toContain(preview);
      await act(async () => row.click());
      expect(row.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.textContent).toContain(preview);
      expect(f.host.textContent?.match(/会话界面 #94/g)).toHaveLength(1);
      expect(f.host.textContent?.match(/已发送/g)).toHaveLength(1);
      expect(f.host.querySelector('[aria-label="原消息"]')?.textContent).toBe(preview);
      expect(f.host.textContent).not.toContain('accepted');
      expect(reads).toBe(0);
      const readFull = [...f.host.querySelectorAll('button')].find(
        (button) => button.textContent === '查看完整消息',
      )!;
      await act(async () => readFull.click());
      expect(reads).toBe(1);
      expect(f.host.textContent).toContain(full);
      await act(async () => row.click());
      expect(row.getAttribute('aria-expanded')).toBe('false');
      expect(f.host.textContent).not.toContain(preview);
      expect(f.host.textContent).not.toContain(full);
    } finally {
      await f.close();
    }
  });

  test('adjacent Agent controls and a new child share the creation disclosure in original order', async () => {
    const f = fixture();
    const turnId = 'adjustment';
    const mk = (messageId: string, definitionId: string): NativeToolMessageFact => ({
      messageId,
      executionId: `exec-${messageId}`,
      definitionId,
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
    });
    const stop = {
      ...mk('stop', 'task.interrupt'),
      agentControl: {
        kind: 'interrupt',
        name: '旧平板状态',
        state: 'running',
        outcome: 'cancel_requested',
        childSessionId: 'tablet',
        dispatchId: 'tablet-work',
      },
    } satisfies NativeToolMessageFact;
    const guide = {
      ...mk('guide', 'task.follow_up'),
      agentControl: {
        kind: 'follow_up',
        name: '部分退款',
        mode: 'steer',
        state: 'running',
        childSessionId: 'refunds',
        dispatchId: 'refund-work',
      },
      agentAssignment: '查一下深圳新增的流水。',
    } satisfies NativeToolMessageFact;
    const create = { ...mk('create', 'task.spawn'), agentSpawnState: 'running' } as const;
    const stopAgain = { ...stop, ...mk('stop-again', 'task.interrupt') };
    const read = mk('read', 'files.read');
    const display = (fact: NativeToolMessageFact, run = turnId) => ({
      ...desktopToolMessage(fact, fact.messageId, ''),
      turnId: run,
      presentationKey: fact.executionId,
    });
    const facts = [stop, guide, create, stopAgain, read];
    const slots = new Map([
      ['refunds', 0],
      ['tablet', 1],
      ['rollback', 2],
    ]);
    let childOpens = 0;
    const stopLabel = '停止『旧平板状态』 · 已停止';
    const guideLabel = '向【部分退款】发送消息';
    const render = (rows: ReturnType<typeof display>[], key = 'warm') => {
      const groups = projectNativeAgentGroups(rows, {
        activityFor: () => undefined,
        factFor: (row) => facts.find(({ messageId }) => messageId === row.id),
        messageFor: () => undefined,
        liveWaitTargets: new Map(),
      });
      return act(async () =>
        f.root.render(
          <ChildAgentIconSlotsContext.Provider value={slots}>
            <Conversation
              key={key}
              traceTurns
              selected
              connected
              loading={false}
              messages={groups.messages}
              saveReading={() => {}}
              turnActivity={{ turnId, status: 'completed' }}
              initialReading={{
                top: 0,
                follow: false,
                expanded: { 'turn:adjustment:complete': true },
              }}
              renderToolActivity={(group, controls) =>
                renderNativeToolGroup(group, controls, {
                  tools: facts,
                  retainedFact: () => undefined,
                  liveTools: [],
                  agentGroups: groups.creationGroups,
                  agentOperations: groups.operationGroups,
                  executionUnconfirmed: false,
                  observationUnavailable: false,
                  diagnostics: false,
                  renderOriginal: () => null,
                  agentProps: (model) => {
                    if (model.id === stop.messageId || model.id === stopAgain.messageId)
                      return {
                        childDispatchId: 'tablet-work',
                        childAgent: {
                          identity: 'tablet',
                          name: '旧平板状态',
                          workStatus: 'cancelled',
                        },
                      };
                    if (model.id === guide.messageId)
                      return {
                        childDispatchId: 'refund-work',
                        childAgent: {
                          identity: 'refunds',
                          name: '部分退款',
                          workStatus: 'running',
                        },
                      };
                    if (model.id === create.messageId)
                      return {
                        childDispatchId: 'rollback-work',
                        childAgent: {
                          identity: 'rollback',
                          name: '回滚账务',
                          workStatus: 'running',
                        },
                        childDetail: {
                          label: '回滚账务',
                          onOpen: () => {
                            childOpens++;
                          },
                        },
                      };
                    return {};
                  },
                })
              }
            />
          </ChildAgentIconSlotsContext.Provider>,
        ),
      );
    };
    const group = () => f.host.querySelector('.child-agent-creation-group');
    const trigger = () => group()?.querySelector<HTMLButtonElement>(':scope > button');
    const icons = (element: Element) =>
      [...element.querySelectorAll<HTMLElement>('[data-child-icon]')].map(({ dataset }) => [
        dataset.childIcon,
        dataset.childColor,
      ]);
    const guideButton = () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button.tool-activity-summary')].find(
        (row) => row.textContent === guideLabel,
      );
    try {
      await render([display(stop)]);
      expect(group()).toBeNull();
      expect(f.host.textContent).toContain(stopLabel);
      await render([display(stop), display(guide)]);
      const header = trigger()!;
      expect(header.textContent).toBe('子 Agent 操作 · 2 项');
      expect(icons(header)).toEqual([
        ['1', '1'],
        ['0', '0'],
      ]);
      expect(header.getAttribute('aria-expanded')).toBe('false');
      expect(f.host.textContent).not.toContain(stopLabel);
      await act(async () => header.click());
      const guidance = guideButton()!;
      await act(async () => guidance.click());
      guidance.focus();
      expect(f.host.textContent).toContain(guide.agentAssignment);

      await render([display(stop), display(guide), display(create)]);
      expect(trigger()).toBe(header);
      expect(header.textContent).toBe('子 Agent 操作 · 3 项');
      expect(icons(header)).toEqual([
        ['1', '1'],
        ['0', '0'],
        ['2', '2'],
      ]);
      expect(guideButton()).toBe(guidance);
      expect(f.host.ownerDocument.activeElement).toBe(guidance);
      const actions = [...group()!.querySelectorAll('.tool-activity-summary')];
      expect(actions.map((row) => row.textContent)).toEqual([
        stopLabel,
        guideLabel,
        '回滚账务·工作中',
      ]);
      expect(actions.flatMap(icons)).toEqual([
        ['1', '1'],
        ['2', '2'],
      ]);
      const child = group()!.querySelector<HTMLButtonElement>(
        '[aria-label="查看子 Agent 详情：回滚账务"]',
      )!;
      await act(async () => child.click());
      expect(childOpens).toBe(1);
      await act(async () => header.click());
      expect(header.getAttribute('aria-expanded')).toBe('false');
      await act(async () => header.click());
      expect(guideButton()?.getAttribute('aria-expanded')).toBe('true');

      await render([display(stop), display(guide), display(create), display(stopAgain)]);
      expect(header.textContent).toBe('子 Agent 操作 · 4 项');
      expect(icons(header)).toEqual([
        ['1', '1'],
        ['0', '0'],
        ['2', '2'],
      ]);
      expect([...group()!.querySelectorAll('.tool-activity-summary')].flatMap(icons)).toEqual([
        ['1', '1'],
        ['2', '2'],
        ['1', '1'],
      ]);

      await render(
        [display(stop), display(read), display(guide), display(create, 'later')],
        'cold',
      );
      expect(group()).toBeNull();
    } finally {
      await f.close();
    }
  });
}
