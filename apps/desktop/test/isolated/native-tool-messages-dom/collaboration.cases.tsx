import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { AgentClient, Execution, Message } from '@kite-ai/client';
import { act } from 'react';
import { nativeToolMessageFact } from '../../../electron/tool-message-fact';
import { NativeToolMessages } from '../../../electron/tool-messages';
import type { NativeBridge, NativeRequest, NativeSelection } from '../../../src/native-bridge';
import type { NativeToolExecution, NativeToolMessageFact } from '../../../src/tool-messages-bridge';
import {
  Conversation,
  desktopToolMessage,
  desktopToolPresentation,
  desktopTranscript,
  fixture,
  groupNativeToolMessages,
  liveToolMessages,
  NativeToolMessage,
  NativeToolPresentation,
  projectNativeAgentGroups,
  renderNativeToolGroup,
  SessionPage,
  selection,
  ToolActivity,
  useNativeToolMessages,
} from './fixture';

export function registerCollaborationTests() {
  test('numeric Shell receipts keep one command and expanded output through polling, failure and re-open', async () => {
    const f = fixture();
    const command = 'printf one && printf two';
    function receipt(
      seq: number,
      status: 'planned' | 'dispatching' | 'running' | 'failed',
      output: string,
      start: number | undefined,
      end: number,
      deferred = false,
    ) {
      const starter = seq === 1;
      const terminal = status === 'failed';
      const executionId = starter ? 'starter' : `poll-${seq}`;
      const toolCallId = `call-${seq}`;
      const definitionId = starter ? 'shell.execute' : 'shell.read';
      const input: Execution['toolInput'] = starter
        ? { command, yield_time_ms: 0 }
        : { shellId: 7 };
      const visible = {
        session_id: 7,
        status,
        terminal,
        has_more: false,
        output,
        ...(terminal ? { exit_code: 1 } : {}),
        ...(starter ? { execution_id: executionId } : {}),
      };
      const content = JSON.stringify(visible);
      const message: Message = {
        id: executionId,
        seq: String(seq),
        sessionId: 's',
        runId: 'run',
        role: 'tool',
        status: 'complete',
        toolCallId,
        sourceIds: [executionId],
        content: deferred ? '' : content,
        ...(deferred
          ? {
              deferredText: {
                bytes: String(Buffer.byteLength(content)),
                sha256: createHash('sha256').update(content).digest('hex'),
              },
            }
          : {}),
      };
      const execution: Execution = {
        id: executionId,
        originStoreId: 'store',
        sessionId: 's',
        runId: 'run',
        kind: 'tool',
        definitionId,
        definitionVersion: '1',
        status: 'succeeded',
        toolCallId,
        toolInput: input,
        resultRevision: '1',
        cancelRequestedAt: null,
        rootWorkCommandId: 'work',
        rootWorkSeq: '2',
        result: {
          outcome: 'succeeded',
          content,
          details: {
            ...visible,
            ...(start === undefined ? {} : { outputStart: { afterSeq: String(start), offset: 0 } }),
            outputPosition: { afterSeq: String(end), offset: 0 },
            ref: {
              key: 'shell-key',
              commandId: 'job-command',
              executionId: 'job',
              extensionId: 'builtin.shell',
              originStoreId: 'store',
              sessionId: 's',
            },
            execution: {
              id: 'job',
              parentExecutionId: 'starter',
              originCommandId: 'job-command',
              originStoreId: 'store',
              sessionId: 's',
              rootWorkCommandId: 'work',
              rootWorkSeq: '2',
              kind: 'job',
              definitionId: 'shell.command',
              definitionVersion: '1',
              status,
              result: terminal
                ? { outcome: 'failed', content: 'Shell failed', details: { exitCode: 1 } }
                : null,
            },
          },
        },
      };
      return { message, execution };
    }

    const starter = receipt(1, 'dispatching', '', undefined, 0);
    const running = receipt(2, 'running', 'one\n', 0, 1);
    const failed = receipt(3, 'failed', 'two\n', 1, 2, true);
    const project = (receipts: ReturnType<typeof receipt>[], job?: NativeToolExecution) => {
      const messages = receipts.map(({ message }) => message);
      return desktopTranscript({
        storeId: 'store',
        sessionId: 's',
        runs: job
          ? [
              {
                id: 'run',
                originStoreId: 'store',
                sessionId: 's',
                status: 'running',
                isActive: true,
                createdAt: 1,
                finishedAt: null,
                reason: null,
              },
            ]
          : [],
        executions: job ? [job] : [],
        messages,
        tools: receipts.map(({ execution, message }) => {
          const fact = nativeToolMessageFact({ execution, message, messages, sessionId: 's' })!;
          expect(fact.shellResultVerified).toBe(true);
          return fact;
        }),
        traceTurns: true,
      }).messages;
    };
    const render = async (receipts: ReturnType<typeof receipt>[]) => {
      const messages = project(receipts);
      await act(async () =>
        f.root.render(
          <SessionPage
            workspaces={[]}
            sessionLabel="Shell"
            readingKey="shell-continuation"
            loading={false}
            connected
            connectionLabel="local"
            actions={{}}
            messages={messages}
          />,
        ),
      );
      return messages;
    };
    function stop(
      seq: number,
      status: 'running' | 'cancelled' | 'succeeded',
      overrides: { job?: string; starter?: string; receiptId?: string } = {},
    ): ReturnType<typeof receipt> {
      const tool = receipt(seq, 'running', '', undefined, 0);
      const id = tool.execution.id;
      const original = tool.execution.result as {
        details: { ref: Record<string, string>; execution: Record<string, unknown> };
      };
      const visible = {
        session_id: 7,
        status,
        terminal: status !== 'running',
        cancel_requested: true,
      };
      const content = JSON.stringify(visible);
      return {
        message: { ...tool.message, content },
        execution: {
          ...tool.execution,
          definitionId: 'shell.stop',
          result: {
            outcome: 'succeeded',
            content,
            details: {
              ...visible,
              cancelRequested: true,
              command_id: `shell-stop-${overrides.receiptId ?? id}`,
              cancellation_execution_id: id,
              ref: { ...original.details.ref, executionId: overrides.job ?? 'job' },
              execution: {
                ...original.details.execution,
                id: overrides.job ?? 'job',
                parentExecutionId: overrides.starter ?? 'starter',
                status,
                result: visible.terminal ? { outcome: status, content: 'original' } : null,
              },
            },
          },
        },
      };
    }

    try {
      const planned = receipt(1, 'planned', '', undefined, 0);
      const job: NativeToolExecution = {
        id: 'job',
        sessionId: 's',
        originStoreId: 'store',
        runId: null,
        parentExecutionId: 'starter',
        kind: 'job',
        definitionId: 'shell.command',
        definitionVersion: '1',
        status: 'running',
        authorization: { dispatched: true },
        resultRevision: '0',
        cancelRequestedAt: null,
      };
      const state = (observed?: NativeToolExecution) =>
        project([planned], observed).find((row) => row.id === 'starter')?.shell?.jobStatus;
      expect(state()).toBe('planned');
      expect(state({ ...job, sessionId: 'other' })).toBe('planned');
      expect(state({ ...job, parentExecutionId: 'other' })).toBe('planned');
      expect(state({ ...job, originStoreId: 'foreign' })).toBe('planned');
      expect(state({ ...job, status: 'planned' })).toBe('planned');
      expect(state({ ...job, authorization: { dispatched: false } })).toBe('planned');
      expect(state({ ...job, authorization: undefined })).toBe('running');
      expect(state(job)).toBe('running');
      expect((await render([starter]))[0]?.shell?.jobStatus).toBe('dispatching');
      const row = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      await act(async () => row.click());
      const output = f.host.querySelector('.shell-output')!;
      expect(output.textContent).toContain('执行中');
      expect(
        (await render([starter, running])).filter((entry) => entry.role === 'tool'),
      ).toHaveLength(1);
      expect(f.host.querySelector('.shell-output')).toBe(output);
      expect(output.textContent).toContain('one');
      expect(output.textContent).not.toContain('等待输出');
      const stoppingJob = {
        ...job,
        cancelRequestedAt: 23,
      };
      expect(project([planned], stoppingJob)[0]?.shell).toMatchObject({
        jobStatus: 'running',
        cancelRequested: true,
      });
      expect(
        project([planned], { ...stoppingJob, originStoreId: 'other' })[0]?.shell,
      ).not.toHaveProperty('cancelRequested');
      const requested = stop(4, 'running');
      const stopped = stop(5, 'cancelled');
      const pending = await render([starter, running, requested]);
      expect(pending.filter((entry) => entry.role === 'tool')).toHaveLength(1);
      expect(pending[0]?.shell).toMatchObject({
        command,
        jobStatus: 'running',
        cancelRequested: true,
        output: 'one\n',
      });
      expect(f.host.querySelector('.shell-output')).toBe(output);
      expect(row.textContent).toContain('已请求停止，等待结束');
      expect(output.textContent).not.toContain('已停止');
      const cancelled = await render([starter, running, requested, stopped]);
      expect(cancelled.filter((entry) => entry.role === 'tool')).toHaveLength(1);
      expect(cancelled[0]).toMatchObject({
        id: starter.message.id,
        status: 'cancelled',
        shell: { command, jobStatus: 'cancelled', output: 'one\n' },
      });
      expect(f.host.querySelector('.shell-output')).toBe(output);
      expect(row.textContent).toContain('已停止');
      expect(output.textContent).toContain('已停止');
      const unknown = project([planned], { ...stoppingJob, status: 'outcome_unknown' });
      expect(unknown[0]).toMatchObject({
        status: 'unknown',
        shell: { jobStatus: 'outcome_unknown', cancelRequested: true },
      });
      const naturallyExited = project([starter, running, stop(4, 'succeeded')]);
      expect(naturallyExited[0]?.shell?.jobStatus).toBe('succeeded');
      expect(project([starter, running, stop(4, 'running', { job: 'foreign' })])).toHaveLength(2);
      expect(project([starter, running, stop(4, 'running', { starter: 'foreign' })])).toHaveLength(
        2,
      );
      expect(project([requested])).toHaveLength(1);
      const malformed = stop(4, 'running', { receiptId: 'foreign' });
      const badFact = nativeToolMessageFact({
        ...malformed,
        messages: [malformed.message],
        sessionId: 's',
      });
      expect(badFact?.shellStop).toBeUndefined();
      expect(badFact?.shellResultVerified).toBeUndefined();
      const completed = await render([starter, running, failed]);
      expect(completed[0]).toMatchObject({
        id: starter.message.id,
        status: 'failed',
        shell: { command, jobStatus: 'failed', output: 'one\ntwo\n', exitCode: 1 },
      });
      expect(f.host.querySelector('.shell-output')).toBe(output);
      expect(f.host.querySelector('button.tool-activity-summary')).toBe(row);
      expect(row.querySelector('.tool-activity-title')?.textContent).toBe('命令执行失败');
      expect(row.getAttribute('data-status')).toBeNull();
      expect(output.textContent).toContain('退出码 1');
      expect(output.textContent).not.toContain('读取结果未提供');
      expect(project([failed])[0]).toMatchObject({ shell: { operation: 'read', output: 'two\n' } });
      const legacy = receipt(2, 'failed', 'legacy\n', undefined, 1);
      expect(project([starter, legacy])[0]?.shell?.output).toBe('legacy\n');
      await act(async () => f.root.render(null));
      expect((await render([starter, running, failed]))[0]?.shell?.output).toBe('one\ntwo\n');
      expect(f.host.querySelectorAll('.shell-activity')).toHaveLength(1);
      const reopened = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      expect(reopened.querySelector('.tool-activity-title')?.textContent).toBe('命令执行失败');
      expect(reopened.getAttribute('data-status')).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('tool failures replace the action in place and preserve the target and original detail', async () => {
    const f = fixture();
    const fact = {
      definitionId: 'skills.resource',
      definitionVersion: '1',
      target: 'example · references/guide.md',
    };
    const render = async (message: ReturnType<typeof desktopToolMessage>) => {
      await act(async () => f.root.render(<NativeToolMessage message={message} />));
      return f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    };
    const failed = desktopToolMessage({ ...fact, status: 'failed' }, 'read', '原始读取错误');
    try {
      const row = await render({ ...failed, status: 'running', settled: false, text: '读取中' });
      expect(row.textContent).not.toContain('技能资料读取失败');
      await act(async () => row.click());
      row.focus();
      expect(await render(failed)).toBe(row);
      expect(row.textContent).toContain('技能资料读取失败');
      expect(row.textContent).toContain('example · references/guide.md');
      expect(row.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.ownerDocument.activeElement).toBe(row);
      expect(f.host.textContent).toContain('原始读取错误');
      for (const state of [
        { status: 'cancelled' as const },
        { status: 'unknown' as const },
        { status: 'not_executed' as const },
        { status: 'running' as const, settled: false, executionUnconfirmed: true },
        {
          dispatchCommitted: false,
          approval: { state: 'rejected' as const, source: 'auto' as const },
        },
      ]) {
        await render({ ...failed, ...state });
        expect(f.host.textContent).not.toContain('技能资料读取失败');
      }
      await act(async () => f.root.render(null));
      const reopened = await render(failed);
      expect(reopened.textContent).toContain('技能资料读取失败');
      await act(async () => reopened.click());
      expect(f.host.textContent).toContain('原始读取错误');
    } finally {
      await f.close();
    }
  });

  test.each([
    ['files.edit', '2', undefined, '编辑失败'],
    ['files.reinspect_images', '1', 'list', '图片来源获取失败'],
    ['git.worktree', '1', 'remove', '工作树移除失败'],
    ['browser.structured.tabs', '1', 'close', '标签页关闭失败'],
    ['browser.structured.wait', '1', 'timeout', '等待网页状态超时'],
    ['mcp.demo.0123456789abcdef0123456789abcdef', '1', undefined, 'MCP 工具调用失败'],
    ['browser.structured.tabs', '999', 'close', '工具执行失败'],
  ])('uses the saved tool identity and operation for %s', (id, version, operation, title) => {
    const message = desktopToolMessage(
      {
        definitionId: id,
        definitionVersion: version,
        status: 'failed',
        failureOperation: operation,
      },
      'tool',
      '原始错误',
    );
    expect(message.failureTitle).toBe(title);
  });

  test('collaboration tool labels use exact new definitions and versions without inferring an Agent outcome', () => {
    expect(
      desktopToolPresentation({ definitionId: 'task.spawn', definitionVersion: '1' }),
    ).toMatchObject({ toolName: 'spawn_agent', title: '创建子 Agent' });
    expect(
      desktopToolPresentation({ definitionId: 'task.follow_up', definitionVersion: '1' }),
    ).toMatchObject({ toolName: 'follow_up_agent', title: '向子 Agent 发送消息' });
    expect(
      desktopToolPresentation({ definitionId: 'task.spawn', definitionVersion: '9' }).toolName,
    ).toBeUndefined();
    expect(
      desktopToolMessage(
        { definitionId: 'task.spawn', definitionVersion: '1', status: 'succeeded' },
        'spawn',
        'accepted',
      ),
    ).toMatchObject({ status: 'completed', title: '创建子 Agent' });
  });

  test('the original Agent dispatch row explicitly displays unknown acceptance', async () => {
    const f = fixture();
    const fact: NativeToolMessageFact = {
      messageId: 'spawn-message',
      executionId: 'spawn-execution',
      definitionId: 'task.spawn',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
      agentDispatchAcceptanceUnknown: true,
    };
    const model = desktopToolMessage(fact, fact.messageId, '{"accepted":null}');
    try {
      await act(async () =>
        f.root.render(
          <Conversation
            selected
            connected
            loading={false}
            messages={[model]}
            saveReading={() => {}}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: [fact],
                retainedFact: () => undefined,
                liveTools: [],
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                renderOriginal: () => null,
              })
            }
          />,
        ),
      );
      const row = f.host.querySelector('article.tool-activity');
      expect(row?.querySelector('.tool-activity-title')?.textContent).toBe(
        '创建子 Agent · 受理结果未知',
      );
      expect(row?.getAttribute('aria-label')).toBe('创建子 Agent · 受理结果未知');
      expect(Boolean(row?.querySelector('[aria-label^="查看子 Agent 详情"]'))).toBe(false);
      expect(f.host.textContent).not.toContain('系统暂时无法确认这次请求是否已受理。');
      await act(async () =>
        row?.querySelector<HTMLButtonElement>('button.tool-activity-summary')?.click(),
      );
      expect(f.host.textContent).toContain('系统暂时无法确认这次请求是否已受理。');
      expect(f.host.textContent?.match(/结果未知/g)).toHaveLength(1);
      expect(f.host.textContent).not.toContain('"accepted"');

      await act(async () =>
        f.root.render(
          <ToolActivity
            messages={[
              {
                id: 'ordinary-tool',
                role: 'tool',
                title: '本机核验',
                text: '原执行结果',
                status: 'unknown',
                settled: true,
              },
            ]}
            expanded
            onToggle={() => {}}
            renderChildren={() => null}
          />,
        ),
      );
      const ordinary = f.host.querySelector('article.tool-activity');
      expect(ordinary?.getAttribute('aria-label')).toBe('本机核验 · 结果未知');
      expect(ordinary?.querySelector('[role="status"]')?.textContent).toBe('结果未知');
      expect(ordinary?.textContent).toContain('原执行结果');
    } finally {
      await f.close();
    }
  });

  test('an unknown creation receipt keeps its group open and focused through settlement', async () => {
    const f = fixture();
    const unknown: NativeToolMessageFact = {
      messageId: 'tablet-creation',
      executionId: 'tablet-tool',
      definitionId: 'task.spawn',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
      agentDispatchAcceptanceUnknown: true,
    };
    const accepted: NativeToolMessageFact = {
      ...unknown,
      messageId: 'refund-creation',
      executionId: 'refund-tool',
      status: 'succeeded',
      agentDispatchAcceptanceUnknown: undefined,
      agentSpawnDispatchId: 'refund-dispatch',
      agentSpawnName: '退款金额核对',
    };
    const stopped: NativeToolMessageFact = {
      ...unknown,
      messageId: 'new-store-creation',
      executionId: 'new-store-tool',
      status: 'cancelled',
      agentDispatchAcceptanceUnknown: undefined,
      agentSpawnCancelledBeforeStart: { name: '新门店兼容' },
    };
    const opened: string[] = [];
    const openChild = () => {
      opened.push(accepted.agentSpawnDispatchId!);
    };
    const draw = (settled: boolean, key = 'warm') => {
      const facts = settled ? [unknown, stopped, accepted] : [stopped, accepted];
      const rows = [unknown, stopped, accepted].map((fact) => {
        const row = desktopToolMessage(fact, fact.messageId, '');
        return {
          ...(fact === unknown && !settled
            ? { ...row, title: '创建子 Agent', status: 'running' as const, settled: false }
            : row),
          turnId: 'run',
          presentationKey: fact.executionId,
        };
      });
      const groups = projectNativeAgentGroups(rows, {
        activityFor: () => undefined,
        factFor: ({ id }) => facts.find(({ messageId }) => messageId === id),
        messageFor: () => undefined,
        liveWaitTargets: new Map(),
        activeTurn: settled ? undefined : 'run',
      });
      return act(async () =>
        f.root.render(
          <Conversation
            key={key}
            traceTurns
            selected
            connected
            loading={false}
            messages={groups.messages}
            turnActivity={{ turnId: 'run', status: key === 'cold' ? 'completed' : 'running' }}
            saveReading={() => {}}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: facts,
                retainedFact: () => undefined,
                liveTools: [],
                agentGroups: groups.creationGroups,
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                renderOriginal: () => null,
                agentProps: (model) =>
                  model.id === accepted.messageId
                    ? { childDetail: { label: '退款金额核对', onOpen: openChild } }
                    : {},
              })
            }
          />,
        ),
      );
    };
    const header = () =>
      f.host.querySelector<HTMLButtonElement>('.child-agent-creation-group > button')!;
    const unknownRow = () =>
      f.host.querySelector('article[aria-label="创建子 Agent · 受理结果未知"]');
    const stoppedRow = () =>
      f.host.querySelector('article[aria-label="创建「新门店兼容」· 启动前已停止"]');
    try {
      await draw(false);
      const trigger = header();
      trigger.focus();
      await act(async () => trigger.click());
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      await draw(true);
      expect(header() === trigger).toBe(true);
      expect(f.host.ownerDocument.activeElement === trigger).toBe(true);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(unknownRow()?.closest('.child-agent-creation-group') === trigger.parentElement).toBe(
        true,
      );
      expect(stoppedRow()?.closest('.child-agent-creation-group') === trigger.parentElement).toBe(
        true,
      );
      expect(stoppedRow()?.querySelector('button') === null).toBe(true);
      expect(unknownRow()?.querySelector('.child-agent-creation-link') === null).toBe(true);
      const receipt = unknownRow()!.querySelector<HTMLButtonElement>('button')!;
      await act(async () => receipt.click());
      expect(unknownRow()?.textContent).toContain('系统暂时无法确认这次请求是否已受理。');
      const child = trigger.parentElement!.querySelector<HTMLButtonElement>(
        '.child-agent-creation-link',
      )!;
      await act(async () => child.click());
      expect(opened).toEqual(['refund-dispatch']);

      await draw(true, 'cold');
      const process = f.host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
      await act(async () => process.click());
      expect(header().getAttribute('aria-expanded')).toBe('false');
      await act(async () => header().click());
      expect(unknownRow()?.closest('.child-agent-creation-group') === header().parentElement).toBe(
        true,
      );
      expect(stoppedRow()?.closest('.child-agent-creation-group') === header().parentElement).toBe(
        true,
      );
      expect(f.host.querySelectorAll('.child-agent-creation-link')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a new child first shows its observed name and work status and keeps the row on receipt', async () => {
    const f = fixture();
    const savedFact: NativeToolMessageFact = {
      messageId: 'saved-spawn',
      executionId: 'spawn-execution',
      definitionId: 'task.spawn',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      agentSpawnDispatchId: 'spawn-carrier',
      agentSpawnState: 'running',
    };
    const saved = {
      ...desktopToolMessage(savedFact, savedFact.messageId, ''),
      presentationKey: 'spawn-execution',
      turnId: 'active-spawn',
    };
    const live = {
      ...saved,
      id: 'native-execution:spawn-execution',
      settled: false,
      status: 'running' as const,
    };
    let opens = 0;
    const render = (
      started: boolean,
      completed: boolean,
      workStatus: 'planned' | 'running' | 'succeeded' = 'running',
      observationUnavailable = false,
    ) =>
      act(async () =>
        f.root.render(
          <Conversation
            selected
            connected
            loading={false}
            messages={[completed ? saved : live]}
            saveReading={() => {}}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: completed ? [savedFact] : [],
                retainedFact: () => undefined,
                liveTools: [],
                activeTurn: 'active-spawn',
                executionUnconfirmed: false,
                observationUnavailable,
                diagnostics: false,
                renderOriginal: () => null,
                agentProps: () =>
                  started
                    ? {
                        childDispatchId: 'spawn-carrier',
                        childAgent: { identity: 'accounting', name: '对账检查', workStatus },
                        childDetail: { label: '对账检查', onOpen: () => opens++ },
                      }
                    : {},
              })
            }
          />,
        ),
      );
    try {
      await render(false, false);
      expect(f.host.textContent).not.toContain('创建子 Agent');
      expect(f.host.querySelector('.child-agent-creation-link')).toBeNull();
      await render(true, false);
      const row = f.host.querySelector<HTMLButtonElement>('.child-agent-creation-link')!;
      expect(row.textContent).toBe('对账检查·工作中');
      const icon = row.querySelector(
        '.child-agent-creation-line > :first-child > [data-child-icon]',
      )!;
      const drawing = icon.querySelector('svg[data-agent-glyph]')!;
      expect(drawing).not.toBeNull();
      expect(row.querySelector('[data-tool-glyph="agent"]')).toBeNull();
      expect(icon.hasAttribute('data-moving')).toBe(true);
      expect(icon.parentElement!.nextElementSibling?.textContent).toBe('对账检查');
      row.focus();
      await render(true, true, 'planned');
      expect(f.host.querySelector('.child-agent-creation-link')).toBe(row);
      expect(row.textContent).toBe('对账检查·工作中');
      expect(icon.hasAttribute('data-moving')).toBe(true);
      await render(true, true, 'running', true);
      expect(icon.hasAttribute('data-moving')).toBe(false);
      await render(true, true, 'running');
      expect(icon.hasAttribute('data-moving')).toBe(true);
      await render(true, true, 'succeeded');
      expect(row.textContent).toBe('对账检查·已完成');
      expect(row.querySelector('[data-child-icon]')).toBe(icon);
      expect(row.querySelector('svg[data-agent-glyph]')).toBe(drawing);
      expect(icon.hasAttribute('data-moving')).toBe(false);
      expect(row.ownerDocument.activeElement).toBe(row);
      await act(async () => row.click());
      expect(opens).toBe(1);
    } finally {
      await f.close();
    }
  });

  test('a saved child receipt keeps its original row when tool facts are read again', async () => {
    const f = fixture();
    const presentation = new NativeToolPresentation();
    const fact: NativeToolMessageFact = {
      messageId: 'fork-receipt',
      executionId: 'original-spawn',
      definitionId: 'task.spawn',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
    };
    const row = {
      ...desktopToolMessage(fact, fact.messageId, ''),
      turnId: 'archived-turn',
      sealedTurn: true as const,
    };
    const draw = (
      tools: readonly NativeToolMessageFact[],
      directory: 'pending' | 'ready' | 'missing' = 'missing',
    ) =>
      act(async () =>
        f.root.render(
          <Conversation
            selected
            connected
            loading={false}
            messages={presentation.project('fork', [row], tools, [], undefined, new Set([row.id]))}
            saveReading={() => {}}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools,
                childDirectoryPending: directory === 'pending',
                agentProps: () =>
                  directory === 'ready'
                    ? {
                        childAgent: {
                          identity: 'build',
                          name: '排查构建',
                          workStatus: 'succeeded',
                        },
                      }
                    : {},
                retainedFact: (model) => presentation.retainedFact(model),
                liveTools: [],
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                renderOriginal: () => null,
              })
            }
          />,
        ),
      );
    try {
      const saved = {
        ...fact,
        agentSpawnName: '排查构建',
        agentSpawnIcon: { identity: 'build', slot: 0 },
      };
      await draw([saved], 'pending');
      const first = f.host.querySelector<HTMLElement>('.child-agent-creation-line')!;
      const slot = first.querySelector('[data-slot="trace-icon"]')!;
      const cat = slot.querySelector<SVGSVGElement>(
        '[data-child-icon="0"] [data-agent-glyph="cat"]',
      );
      expect(cat).not.toBeNull();
      expect(first.closest('button')?.disabled).toBe(true);
      await draw([saved], 'missing');
      expect(slot.querySelector('svg')).toBe(cat);
      await draw([saved], 'ready');
      expect(f.host.querySelector('.child-agent-creation-line')).toBe(first);
      expect(slot.querySelector('svg')).toBe(cat);
      expect(first.textContent).toBe('排查构建·已完成');
      await draw([fact], 'pending');
      expect(slot.querySelector('svg')).toBeNull();
      await draw([fact]);
      const original = f.host.querySelector<HTMLElement>('.child-agent-creation-line')!;
      expect(original.textContent).toBe('子 Agent·已创建');
      expect(original.querySelector('[data-tool-glyph="agent"]')).not.toBeNull();
      expect(original.querySelector('.approval-child-icon, [data-moving]')).toBeNull();
      await draw([]);
      expect(f.host.querySelector('.child-agent-creation-line')).toBe(original);
      expect(f.host.textContent).not.toContain('创建子 Agent');
      await draw([{ ...fact }]);
      expect(f.host.querySelector('.child-agent-creation-line')).toBe(original);
    } finally {
      await f.close();
    }
  });

  test('an unstarted creation expands in its original row and keeps its successful sibling openable', async () => {
    const f = fixture();
    const rejected: NativeToolMessageFact = {
      messageId: 'rollback',
      executionId: 'rollback-tool',
      definitionId: 'task.spawn',
      definitionVersion: '1',
      status: 'failed',
      resultRevision: '1',
      agentSpawnInputRejected: { reason: 'nested_message', name: '回滚方案' },
    };
    const started: NativeToolMessageFact = {
      ...rejected,
      messageId: 'accounting',
      executionId: 'accounting-tool',
      status: 'succeeded',
      agentSpawnInputRejected: undefined,
      agentSpawnDispatchId: 'accounting-dispatch',
    };
    const facts = [rejected, started];
    const reason = '任务指令放在了额外的参数层里。创建请求需要在顶层提供任务指令。';
    const opened: string[] = [];
    try {
      await act(async () =>
        f.root.render(
          <Conversation
            selected
            connected
            loading={false}
            messages={[
              desktopToolMessage(rejected, rejected.messageId, 'invalid_tool_arguments'),
              desktopToolMessage(started, started.messageId, '{"accepted":true}'),
            ]}
            saveReading={() => {}}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: facts,
                retainedFact: () => undefined,
                liveTools: [],
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                renderOriginal: () => null,
                agentProps: ({ id }) => ({
                  childAgent: { name: '金额对账', workStatus: 'running' },
                  childDetail: { label: '金额对账', onOpen: () => opened.push(id) },
                }),
              })
            }
          />,
        ),
      );
      const label = '创建「回滚方案」· 未启动';
      const failed = f.host.querySelector<HTMLElement>(`article[aria-label="${label}"]`)!;
      const disclosure = failed.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      const sibling = f.host.querySelector<HTMLButtonElement>(
        '[data-dispatch-id="accounting-dispatch"] .child-agent-creation-link',
      )!;
      expect(disclosure.textContent).toBe(label);
      expect(disclosure.getAttribute('aria-expanded')).toBe('false');
      expect(failed.textContent).not.toContain(reason);
      expect(failed.querySelectorAll('button')).toHaveLength(1);
      expect(failed.querySelector('.tool-child-detail, .tool-agent-name')).toBeNull();
      expect(sibling.getAttribute('aria-description')).toBe('工作中');
      await act(async () => disclosure.click());
      expect(disclosure.getAttribute('aria-expanded')).toBe('true');
      expect(failed.textContent).toContain(reason);
      expect(failed.textContent).not.toContain('invalid_tool_arguments');
      expect(failed.textContent).not.toContain('受理结果未知');
      expect(opened).toEqual([]);
      expect(f.host.querySelector('.child-agent-creation-link')).toBe(sibling);
      await act(async () => sibling.click());
      expect(opened).toEqual(['accounting']);
      await act(async () => disclosure.click());
      expect(disclosure.getAttribute('aria-expanded')).toBe('false');
      expect(failed.textContent).not.toContain(reason);
    } finally {
      await f.close();
    }
  });

  test('creation and continuation open exact work, while steering discloses the original instruction', async () => {
    const f = fixture();
    const opened: string[] = [];
    const name = '退款链路';
    const facts: NativeToolMessageFact[] = [
      {
        messageId: 'spawn',
        executionId: 'spawn-tool',
        definitionId: 'task.spawn',
        definitionVersion: '1',
        status: 'succeeded',
        resultRevision: '1',
        agentSpawnDispatchId: 'original-carrier',
      },
      ...(['new_turn', 'steer'] as const).map((mode) => ({
        messageId: mode,
        executionId: `${mode}-tool`,
        definitionId: 'task.follow_up',
        definitionVersion: '1',
        status: 'succeeded' as const,
        resultRevision: '1',
        agentMessageBody: { text: '复核门店记录。', truncated: false },
        agentControl: {
          kind: 'follow_up' as const,
          name,
          mode,
          state: mode === 'steer' ? ('waiting' as const) : ('running' as const),
          childSessionId: 'same-child',
          dispatchId: mode === 'steer' ? 'original-carrier' : 'continued-carrier',
        },
      })),
    ];
    const models = facts.map((fact) =>
      desktopToolMessage(fact, fact.messageId, '{"accepted":true}'),
    );
    const render = (messages: typeof models, running = true) =>
      act(async () =>
        f.root.render(
          <Conversation
            selected
            connected
            loading={false}
            messages={messages}
            saveReading={() => {}}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: facts,
                retainedFact: () => undefined,
                liveTools: [],
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                renderOriginal: () => null,
                agentProps: (_model, fact) => {
                  const dispatchId =
                    fact?.agentSpawnDispatchId ??
                    (fact?.agentControl?.kind === 'follow_up' ? fact.agentControl.dispatchId : '');
                  return {
                    childAgent: { name, workStatus: running ? 'running' : 'succeeded' },
                    childDetail: { label: name, onOpen: () => opened.push(dispatchId) },
                  };
                },
              })
            }
          />,
        ),
      );
    try {
      await render(models.slice(0, 2));
      const creation = f.host.querySelector<HTMLButtonElement>('button.child-agent-creation-link')!;
      expect(creation.closest('article')?.getAttribute('data-dispatch-id')).toBe(
        'original-carrier',
      );
      expect(creation.getAttribute('aria-description')).toBe('工作中');
      expect(creation.hasAttribute('aria-expanded')).toBe(false);
      await act(async () => creation.click());
      const continuation = f.host.querySelector<HTMLButtonElement>(
        'button.tool-activity-summary[aria-expanded]',
      )!;
      expect(continuation.textContent).toBe('向【退款链路】发送消息');
      expect(continuation.querySelector('[data-child-icon]')).toBeNull();
      expect(f.host.querySelector('.tool-child-detail')).toBeNull();
      await act(async () => continuation.click());
      expect(f.host.textContent).toContain('复核门店记录。');
      const detail = f.host.querySelector<HTMLButtonElement>('.tool-child-detail')!;
      expect(detail.getAttribute('aria-label')).toBe('查看子 Agent 详情：退款链路');
      await act(async () => detail.click());
      expect(opened).toEqual(['original-carrier', 'continued-carrier']);
      expect(f.host.textContent).not.toContain('已排队');
      await render(models.slice(0, 2), false);
      expect(continuation.isConnected).toBe(true);
      expect(continuation.getAttribute('aria-expanded')).toBe('true');
      expect(creation.getAttribute('aria-description')).toBe('已完成');

      await render([models[2]!]);
      const standalone = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      expect(standalone?.textContent).toBe('向【退款链路】发送消息');
      expect(standalone.getAttribute('aria-expanded')).toBe('false');
      expect(f.host.textContent).not.toContain('复核门店记录');
      await act(async () => standalone.click());
      expect(standalone.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.querySelector('[aria-label="原引导指令"]')?.textContent).toBe('复核门店记录。');
      expect(f.host.textContent).not.toContain('accepted');
      expect(f.host.querySelector('.tool-child-detail')).toBeNull();
      expect(opened).toEqual(['original-carrier', 'continued-carrier']);
    } finally {
      await f.close();
    }
  });

  test('Agent directory and actionable stop details remain readable, while verified stop outcomes are static', async () => {
    const f = fixture();
    const list: NativeToolMessageFact = {
      messageId: 'agent-directory',
      executionId: 'directory-execution',
      definitionId: 'task.list',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
    };
    const interrupt: NativeToolMessageFact = {
      messageId: 'stop-agent',
      executionId: 'stop-execution',
      definitionId: 'task.interrupt',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      agentControl: {
        kind: 'interrupt',
        name: '兼容性',
        target: 'a3',
        state: 'running',
        outcome: 'cancel_requested',
        childSessionId: 'compatibility',
        dispatchId: 'compatibility-work',
      },
    };
    const idle: NativeToolMessageFact = {
      ...interrupt,
      messageId: 'stop-idle',
      executionId: 'stop-idle-execution',
      agentControl: {
        kind: 'interrupt',
        name: '金额对账',
        state: 'idle',
        outcome: 'idle',
        childSessionId: 'finance',
        dispatchId: 'finance-work',
      },
    };
    const empty: NativeToolMessageFact = {
      ...list,
      messageId: 'list-empty',
      executionId: 'list-empty-execution',
    };
    const rejectedStop: NativeToolMessageFact = {
      ...interrupt,
      messageId: 'stop-rejected',
      executionId: 'stop-rejected-execution',
      status: 'failed',
      agentControl: undefined,
    };
    const directoryText = '金额对账 [a2] — idle · failed\n兼容性 [a3] — running';
    const errorText = '无法停止指定的子 Agent。';
    const facts = [list, interrupt, idle, rejectedStop, empty];
    const models = [
      directoryText,
      '{"agent_id":"private-id"}',
      '{"idle":true}',
      errorText,
      'No child Agents.',
    ].map((content, index) => desktopToolMessage(facts[index]!, facts[index]!.messageId, content));
    let stopObservation:
      | { dispatchId: string; status: 'cancelled' | 'succeeded' | 'failed' | 'outcome_unknown' }
      | undefined;
    const render = (messages: typeof models) =>
      act(async () =>
        f.root.render(
          <Conversation
            selected
            connected
            loading={false}
            messages={messages}
            saveReading={() => {}}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: facts,
                retainedFact: () => undefined,
                liveTools: [],
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                hasDeferredText: (model) =>
                  [interrupt.messageId, idle.messageId].includes(model.id),
                renderOriginal: () => <span>DEFERRED_CONTROL_RECEIPT</span>,
                agentProps: (model) =>
                  model.id === interrupt.messageId && stopObservation
                    ? {
                        childDispatchId: stopObservation.dispatchId,
                        childAgent: { name: '兼容性', workStatus: stopObservation.status },
                      }
                    : {},
              })
            }
          />,
        ),
      );
    const summary = (title: string) =>
      [...f.host.querySelectorAll<HTMLElement>('.tool-activity-summary')].find(
        (element) => element.textContent === title,
      )!;
    try {
      const batch = models.slice(0, 4);
      await render(batch);
      const group = f.host.querySelector<HTMLButtonElement>(
        'article.tool-activity-aggregate > button.tool-activity-summary',
      )!;
      expect(group.getAttribute('aria-expanded')).toBe('false');
      await act(async () => group.click());
      for (const [title, detail] of [
        ['列出子 Agent', directoryText],
        ['停止『兼容性』 · 已请求', '尚未确认原任务是否停止。'],
        ['子 Agent 停止请求失败', errorText],
      ] as const) {
        const control = summary(title);
        expect(control?.tagName).toBe('BUTTON');
        expect(control.closest('article')?.textContent).not.toContain(detail);
        await act(async () => control.click());
        expect(control.closest('article')?.textContent).toContain(detail);
      }
      const idleSummary = summary('『金额对账』当前空闲');
      expect(idleSummary?.tagName).toBe('DIV');
      expect(idleSummary.closest('article')?.textContent).toBe('『金额对账』当前空闲');
      const stopRow = summary('停止『兼容性』 · 已请求').closest('article');
      stopObservation = { dispatchId: 'later-work-on-same-agent', status: 'cancelled' };
      await render(batch);
      expect(summary('停止『兼容性』 · 已请求').closest('article')).toBe(stopRow);
      for (const [status, title, detail] of [
        ['cancelled', '已停止', undefined],
        ['succeeded', '原任务已完成', undefined],
        ['failed', '原任务失败', '原任务结束前未确认停止。'],
        ['outcome_unknown', '结果未知', '目前无法确认该子任务是否停止。'],
      ] as const) {
        stopObservation = { dispatchId: 'compatibility-work', status };
        await render(batch);
        const label = `停止『兼容性』 · ${title}`;
        const current = summary(label);
        expect(current?.closest('article')).toBe(stopRow);
        if (detail) {
          expect(current.getAttribute('aria-expanded')).toBe('true');
          expect(stopRow?.textContent).toContain(detail);
        } else {
          expect(current.tagName).toBe('DIV');
          expect(current.hasAttribute('aria-expanded')).toBe(false);
          expect(stopRow?.textContent).toBe(label);
        }
      }
      expect(f.host.textContent).not.toContain('private-id');
      expect(f.host.textContent).not.toContain('DEFERRED_CONTROL_RECEIPT');
      expect(f.host.querySelector('.tool-child-detail')).toBeNull();
      stopObservation = { dispatchId: 'compatibility-work', status: 'cancelled' };
      await render([models[1]!]);
      expect(summary('停止『兼容性』 · 已停止')?.tagName).toBe('DIV');
      expect(f.host.textContent).toBe('停止『兼容性』 · 已停止');
      await render([models[4]!]);
      const emptyDirectory = f.host.querySelector<HTMLButtonElement>(
        'button.tool-activity-summary',
      )!;
      expect(emptyDirectory.textContent).toBe('列出子 Agent');
      expect(f.host.textContent).not.toContain('No child Agents.');
      await act(async () => emptyDirectory.click());
      expect(f.host.textContent).toContain('No child Agents.');
    } finally {
      await f.close();
    }
  });

  test('a live long command survives queued approvals, View refresh and receipt-first takeover without borrowing execution state', async () => {
    const f = fixture(),
      command = `printf start\n${'雪🙂'.repeat(3000)}\nprintf end`;
    const run = {
      id: 'live-run',
      originCommandId: 'start-live',
      originStoreId: 'store',
      sessionId: 's',
      isActive: true,
      status: 'running' as const,
      createdAt: 0,
      finishedAt: null,
      reason: null,
    };
    let execution: Execution = {
      id: 'live-command',
      originStoreId: 'store',
      sessionId: 's',
      runId: run.id,
      kind: 'tool',
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'planned',
      toolCallId: 'live-call',
      toolInput: { key: 'original', command },
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    };
    let selected = { ...selection(), runs: [run], executions: [execution] };
    const history = new Map<string, Message>([
      [
        'model',
        {
          id: 'model',
          seq: '1',
          role: 'assistant',
          status: 'incomplete',
          firstOutput: 'tool_calls',
          sessionId: 's',
          runId: run.id,
          content: '',
          toolCalls: [],
        },
      ],
    ]);
    let gets = 0,
      releaseCommand!: () => void,
      releaseReceipt!: () => void;
    let commandSignal: AbortSignal | undefined;
    const commandGate = new Promise<void>((resolve) => {
      releaseCommand = resolve;
    });
    const receiptGate = new Promise<void>((resolve) => {
      releaseReceipt = resolve;
    });
    const client = {
      verifyConnection: async () => {},
      getExecution: async (_id: string, options?: { signal?: AbortSignal }) => {
        gets++;
        if (gets === 2) {
          commandSignal = options?.signal;
          await commandGate;
        }
        if (history.has('receipt')) await receiptGate;
        return execution;
      },
    } as unknown as AgentClient;
    const scope = {
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
    };
    const manager = new NativeToolMessages(
      client,
      () => scope,
      () => history,
      () => selected.executions,
    );
    const requests: NativeRequest[] = [];
    const bridge = {
      request: async (request: NativeRequest) => {
        requests.push(request);
        if (request.method === 'toolMessages.list') return manager.list(request);
        if (request.method === 'toolMessages.close') manager.close(request.readId);
        return null;
      },
    } as NativeBridge;
    let projected: ReturnType<typeof groupNativeToolMessages> = [];
    function Harness({ selected, messages }: { selected: NativeSelection; messages: Message[] }) {
      const facts = useNativeToolMessages({
        bridge,
        generation: 1,
        selection: selected,
        historyEpoch: 0,
        messages,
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
      projected = groupNativeToolMessages([
        ...transcript.messages,
        ...liveToolMessages(selected, messages, false, facts.entries).map((item) => item.message),
      ]);
      return (
        <SessionPage
          workspaces={[]}
          sessionLabel="live Shell"
          readingKey="live-command"
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          messages={projected}
        />
      );
    }
    const render = () =>
      act(async () =>
        f.root.render(<Harness selected={selected} messages={[...history.values()]} />),
      );
    try {
      await render();
      expect(gets).toBe(2);
      expect(projected.find((model) => model.role === 'tool')?.shell?.commandPreview).toContain(
        'printf start',
      );
      const aggregate = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      await act(async () => aggregate.click());
      const row = f.host.querySelector<HTMLButtonElement>(
        '.tool-activity-steps button.tool-activity-summary',
      )!;
      await act(async () => row.click());
      const card = f.host.querySelector('.shell-output'),
        viewport = f.host.querySelector('.shell-output-viewport');
      const phases: Execution['authorization'][] = [
        {
          dispatched: false,
          check: {
            executionId: 'check',
            status: 'running',
            decision: 'unavailable',
            reason: 'checking',
            requireApproval: true,
          },
        },
        {
          dispatched: false,
          human: {
            interactionId: 'approval',
            state: 'pending',
            revision: '1',
            acceptedDecisionRevision: null,
            accepted: false,
            decision: null,
          },
        },
        { dispatched: true },
      ];
      for (const [index, authorization] of phases.entries()) {
        execution = { ...execution, status: index === 2 ? 'running' : 'planned', authorization };
        selected = {
          ...selected,
          viewGeneration: index + 2,
          viewLoading: index === 1,
          executions: [execution],
        };
        await render();
        expect(gets).toBe(2);
        expect(commandSignal?.aborted).toBe(false);
        expect(f.host.querySelector('.shell-output') === card).toBe(true);
      }
      selected = { ...selected, viewLoading: false };
      await act(async () => releaseCommand());
      await render();
      expect(gets).toBe(3);
      expect(projected.find((model) => model.role === 'tool')?.shell?.command).toBe(command);
      expect(projected.find((model) => model.role === 'tool')?.status).toBe('running');
      expect(projected.find((model) => model.role === 'tool')?.approval).toBeUndefined();
      expect(f.host.querySelector('.shell-output-viewport') === viewport).toBe(true);
      const raw = JSON.stringify({
        ref: {
          key: 'original',
          extensionId: 'builtin.shell',
          originStoreId: 'store',
          sessionId: 's',
          commandId: 'start',
          executionId: 'job',
        },
        execution: {
          id: 'job',
          sessionId: 's',
          originStoreId: 'store',
          kind: 'job',
          definitionId: 'shell.command',
          definitionVersion: '1',
          status: 'succeeded',
          result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
        },
        stdout: 'done\n',
        stderr: '',
        stdoutBytes: '5',
        stderrBytes: '0',
        droppedBytes: '0',
        truncated: false,
        timedOut: false,
      });
      execution = {
        ...execution,
        status: 'succeeded',
        resultRevision: '1',
        result: { outcome: 'succeeded', content: raw, details: JSON.parse(raw) },
      };
      selected = { ...selected, executions: [execution] };
      history.set('receipt', {
        id: 'receipt',
        seq: '2',
        role: 'tool',
        status: 'complete',
        sessionId: 's',
        runId: run.id,
        toolCallId: 'live-call',
        sourceIds: [execution.id],
        content: raw,
      });
      await render();
      const pending = projected.find((model) => model.id === 'receipt')!;
      expect(pending.shell?.command).toBe(command);
      expect(pending.shell?.jobStatus).toBeUndefined();
      expect(pending.status).toBeUndefined();
      expect(pending.approval).toBeUndefined();
      expect(
        f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === row,
      ).toBe(true);
      expect(row.getAttribute('aria-expanded')).toBe('true');
      await act(async () => releaseReceipt());
      await render();
      expect(projected.find((model) => model.id === 'receipt')?.shell).toMatchObject({
        command,
        jobStatus: 'succeeded',
        output: 'done\n',
      });
      expect(f.host.querySelector('.shell-output') === card).toBe(true);
      expect(f.host.querySelector('.shell-output-viewport') === viewport).toBe(true);
      expect(
        requests.filter(
          (request) => request.method === 'toolMessages.list' && request.executionIds,
        ),
      ).toHaveLength(3);
    } finally {
      releaseCommand();
      releaseReceipt();
      manager.release();
      await f.close();
    }
  });

  test('live command pagination resumes when another tool changes the target list', async () => {
    const f = fixture();
    const command = `printf original\n${'雪🙂'.repeat(5000)}`;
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
    const makeExecution = (id: string, command: string): Execution => ({
      id,
      originStoreId: 'store',
      sessionId: 's',
      runId: run.id,
      kind: 'tool',
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'running',
      toolCallId: `call-${id}`,
      toolInput: { key: id, command },
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    });
    const original = makeExecution('original', command);
    const sibling = makeExecution('sibling', 'printf sibling');
    const newcomer = makeExecution('newcomer', 'printf newcomer');
    let selected = { ...selection(), runs: [run], executions: [original, sibling] };
    let originalGets = 0,
      siblingGets = 0,
      release!: () => void;
    let signal: AbortSignal | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = {
      verifyConnection: async () => {},
      getExecution: async (id: string, options?: { signal?: AbortSignal }) => {
        if (id === original.id && ++originalGets === 2) {
          signal = options?.signal;
          await gate;
        }
        if (id === sibling.id) siblingGets++;
        return [original, sibling, newcomer].find((execution) => execution.id === id)!;
      },
    } as unknown as AgentClient;
    const scope = {
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
    };
    const manager = new NativeToolMessages(
      client,
      () => scope,
      () => new Map(),
      () => selected.executions,
    );
    const bridge = {
      request: async (request: NativeRequest) => {
        if (request.method === 'toolMessages.list') return manager.list(request);
        if (request.method === 'toolMessages.close') manager.close(request.readId);
        return null;
      },
    } as NativeBridge;
    let facts: NativeToolMessageFact[] = [];
    function PaginationHarness({ selected }: { selected: NativeSelection }) {
      const read = useNativeToolMessages({
        bridge,
        generation: 1,
        selection: selected,
        historyEpoch: 0,
        messages: [],
        observationRevision: selected.viewGeneration,
      });
      facts = read.entries;
      return null;
    }
    const render = () => act(async () => f.root.render(<PaginationHarness selected={selected} />));
    try {
      await render();
      expect(originalGets).toBe(2);
      expect(
        facts.find((fact) => fact.executionId === original.id)?.shellInput?.command,
      ).toBeUndefined();
      expect(facts.find((fact) => fact.executionId === sibling.id)?.shellInput?.command).toBe(
        'printf sibling',
      );
      selected = { ...selected, viewGeneration: 2, executions: [original, sibling, newcomer] };
      await render();
      expect(signal?.aborted).toBe(true);
      await act(async () => release());
      expect(facts.find((fact) => fact.executionId === original.id)?.shellInput?.command).toBe(
        command,
      );
      expect(facts.find((fact) => fact.executionId === newcomer.id)?.shellInput?.command).toBe(
        'printf newcomer',
      );
      expect(siblingGets).toBe(1);
    } finally {
      release();
      manager.release();
      await f.close();
    }
  });
}
