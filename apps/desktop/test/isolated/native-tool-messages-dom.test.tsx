import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { JobDefinition, ToolContext } from '@kite-ai/agent/extensions';
import { createShellExtension } from '@kite-ai/agent/shell';
import type { AgentClient, Execution, Message } from '@kite-ai/client';
import { canonicalSerialize } from '@kite-ai/trajectory';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { requestMcpProviderAction } from '../../../../packages/agent/src/mcp/provider-action';
import { createModelToolSurface } from '../../../../packages/agent/src/model-tools';
import { shellOperationKey } from '../../../../packages/agent/src/shell-input';
import { nativeToolMessageFact } from '../../electron/tool-message-fact';
import { NativeToolMessages } from '../../electron/tool-messages';
import type { NativeBridge, NativeRequest, NativeSelection } from '../../src/native-bridge';
import { nativeMcpToolLoginReceipt } from '../../src/native-mcp-auth-status';
import type { NativeToolMessageFact, NativeToolMessagePage } from '../../src/tool-messages-bridge';
import { nextDesktopPresentation, prepareDesktopDom } from '../native-page-dom.fixture';

// Radix chooses its browser layout hooks at module initialization. Load the
// actual UI with a DOM present, as in Native, rather than the server no-op path.
const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const originalGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
};
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { createRoot } = await import('react-dom/client');
const {
  ChildAgentIconSlotsContext,
  Conversation,
  DesktopDiagnosticsProvider,
  SessionPage,
  ToolActivity,
} = await import('@kite-ai/ui/desktop');
const {
  desktopToolMessage,
  desktopToolPresentation,
  groupNativeToolMessages,
  liveToolMessages,
  NativeLiveToolMessage,
  NativeToolMessage,
  NativeToolPresentation,
  useNativeToolMessages,
} = await import('../../src/native-tool-messages');
const { desktopTranscript } = await import('../../src/native-transcript');
const { projectNativeAgentGroups } = await import('../../src/native-agent-groups');
const { renderNativeToolGroup } = await import('../../src/native-tool-renderer');
Object.assign(globalThis, originalGlobals);
bootstrap.window.close();

test('numeric Shell receipts keep one command and expanded output through polling, failure and re-open', async () => {
  const f = fixture();
  const command = 'printf one && printf two';
  function receipt(
    seq: number,
    status: 'dispatching' | 'running' | 'failed',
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
    const input: Execution['toolInput'] = starter ? { command, yield_time_ms: 0 } : { shellId: 7 };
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
  const project = (receipts: ReturnType<typeof receipt>[]) => {
    const messages = receipts.map(({ message }) => message);
    return desktopTranscript({
      storeId: 'store',
      sessionId: 's',
      runs: [],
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
  try {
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
    { definitionId: id, definitionVersion: version, status: 'failed', failureOperation: operation },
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
    workStatus: 'planned' | 'running' = 'running',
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
              observationUnavailable: false,
              diagnostics: false,
              renderOriginal: () => null,
              agentProps: () =>
                started
                  ? {
                      childDispatchId: 'spawn-carrier',
                      childAgent: { name: '对账检查', workStatus },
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
    row.focus();
    await render(true, true, 'planned');
    expect(f.host.querySelector('.child-agent-creation-link')).toBe(row);
    expect(row.textContent).toBe('对账检查·工作中');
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
  const draw = (tools: readonly NativeToolMessageFact[]) =>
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
    await draw([fact]);
    const original = f.host.querySelector<HTMLElement>('.child-agent-creation-line')!;
    expect(original.textContent).toBe('子 Agent·已创建');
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
  const models = facts.map((fact) => desktopToolMessage(fact, fact.messageId, '{"accepted":true}'));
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
    expect(creation.closest('article')?.getAttribute('data-dispatch-id')).toBe('original-carrier');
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
              hasDeferredText: (model) => [interrupt.messageId, idle.messageId].includes(model.id),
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
    const emptyDirectory = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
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
    expect(f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === row).toBe(
      true,
    );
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
      requests.filter((request) => request.method === 'toolMessages.list' && request.executionIds),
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

function ShellMetadataHarness({
  bridge,
  messages,
  selected = selection(),
  observationRevision = 0,
}: {
  bridge: NativeBridge;
  messages: Message[];
  selected?: NativeSelection;
  observationRevision?: number;
}) {
  const facts = useNativeToolMessages({
    bridge,
    generation: 1,
    selection: selected,
    historyEpoch: 0,
    messages,
    observationRevision,
  });
  return (
    <>
      <output data-testid="shell-facts">
        {JSON.stringify({
          loading: facts.loading,
          error: facts.error,
          entries: facts.entries,
          pending: [...facts.pendingMessageIds],
        })}
      </output>
      {messages
        .filter((value) => value.role === 'tool')
        .map((value) => {
          const fact = facts.entries.find((entry) => entry.messageId === value.id);
          return (
            <NativeToolMessage
              key={value.id}
              message={
                fact
                  ? desktopToolMessage(fact, value.id, value.content)
                  : { id: value.id, role: 'tool', text: value.content, settled: true }
              }
            />
          );
        })}
      <button type="button" onClick={facts.retry}>
        retry
      </button>
    </>
  );
}

test('an open saved Shell body remains unchanged during prose and reads its own corrected receipt', async () => {
  const f = fixture();
  let receipt = message('settled-shell', 'saved original output');
  let currentResult = '1';
  const tail: Message = {
    ...receipt,
    id: 'current-reply',
    role: 'assistant',
    status: 'incomplete',
    seq: '12',
    runId: 'other-run',
    sourceIds: ['current-model'],
    content: 'live prose',
  };
  const reads: string[][] = [];
  const bridge = {
    async request(request: NativeRequest) {
      if (request.method !== 'toolMessages.list') return null;
      reads.push(request.messageIds);
      return {
        ...pageFor(request, 's'),
        entries: [
          {
            messageId: receipt.id,
            executionId: receipt.sourceIds![0],
            definitionId: 'shell.execute',
            definitionVersion: '1',
            status: 'succeeded',
            resultRevision: currentResult,
            shellDisplay: { output: `stdout:\n${receipt.content}` },
          },
        ],
      };
    },
  } as NativeBridge;
  const render = (content: string, observationRevision: number) =>
    act(async () =>
      f.root.render(
        <ShellMetadataHarness
          bridge={bridge}
          messages={[receipt, { ...tail, content }]}
          observationRevision={observationRevision}
        />,
      ),
    );
  try {
    await render(tail.content, 0);
    const button = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => button.click());
    const body = f.host.querySelector('.shell-console-output')!;
    expect(body.textContent).toContain(receipt.content);
    const changes: MutationRecord[] = [];
    const MutationObserver = f.host.ownerDocument.defaultView!.MutationObserver;
    const observer = new MutationObserver((updates) => changes.push(...updates));
    observer.observe(body, { subtree: true, childList: true, characterData: true });
    try {
      await render('live prose gains a new fragment', 0);
      await render('another unrelated fragment with a new observation', 1);
      expect(f.host.querySelector('.shell-console-output') === body).toBe(true);
      expect(changes).toHaveLength(0);
      expect(reads).toEqual([[receipt.id]]);
      receipt = { ...receipt, content: 'corrected saved output' };
      currentResult = '2';
      await render('another unrelated fragment with a new observation', 1);
      expect(f.host.querySelector('.shell-console-output')?.textContent).toContain(
        'corrected saved output',
      );
      expect(reads).toEqual([[receipt.id], [receipt.id]]);
    } finally {
      observer.disconnect();
    }
  } finally {
    await f.close();
  }
});

test('the exact saved Shell request is readable before Model history completes and visible conflicts still revoke its presentation', async () => {
  const f = fixture(),
    command = 'printf first\nprintf second\n',
    stdout = 'first\nsecond\n';
  const jobDefinition: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'unused registration',
    inputSchema: { type: 'object' },
    async start() {
      throw Error('no_process_start');
    },
    observe() {
      throw Error('no_process_observe');
    },
    async cancel() {
      throw Error('no_process_cancel');
    },
    async dispose() {},
  };
  const shell = createShellExtension({ job: jobDefinition });
  const surface = createModelToolSurface(
    {
      modelId: 'fixture',
      requestId: 'model-request',
      messages: [],
      tools: shell.tools!.map((tool) => ({
        id: tool.id,
        definitionVersion: tool.version,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    },
    new Map(shell.tools!.map((tool) => [tool.id, tool])),
  );
  const call = surface.decode({
    id: 'actual-call',
    name: 'exec_command',
    arguments: JSON.stringify({ cmd: command }),
  });
  expect(call.name).toBe('shell.execute');
  const ref = {
    key: shellOperationKey(undefined, 'actual-tool'),
    extensionId: 'builtin.shell',
    sessionId: 's',
    originStoreId: 'store',
    commandId: 'job-start',
    executionId: 'actual-job',
  };
  const job = {
    id: ref.executionId,
    kind: 'job',
    definitionId: 'shell.command',
    definitionVersion: '1',
    sessionId: 's',
    originStoreId: 'store',
    status: 'succeeded',
    result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
  };
  const result = await shell
    .tools!.find((tool) => tool.id === 'shell.execute')!
    .execute(JSON.parse(call.arguments), {
      executionId: 'actual-tool',
      signal: new AbortController().signal,
      records: { get: async () => null, write: async () => {} },
      operations: {
        ensure: async () => ref,
        wait: async () => job,
        readOutput: async () => ({
          highWaterSeq: '1',
          items: [
            {
              executionId: ref.executionId,
              seq: '1',
              throughSeq: '1',
              stream: 'stdout',
              content: stdout,
              droppedBytes: null,
            },
          ],
        }),
      },
    } as unknown as ToolContext);
  const declaration: Message = {
    id: 'actual-model',
    seq: '10',
    role: 'assistant',
    status: 'incomplete',
    sessionId: 's',
    runId: 'actual-run',
    content: '',
    firstOutput: 'tool_calls',
    toolCalls: [],
  };
  const receipt: Message = {
    id: 'actual-receipt',
    seq: '20',
    role: 'tool',
    status: 'complete',
    sessionId: 's',
    runId: 'actual-run',
    content: result.content,
    toolCallId: call.id,
    sourceIds: ['actual-tool'],
  };
  const sibling: Message = {
    ...receipt,
    id: 'file-receipt',
    seq: '21',
    toolCallId: undefined,
    sourceIds: ['file-tool'],
    content: 'file content',
  };
  const execution: Execution = {
    id: 'actual-tool',
    kind: 'tool',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    sessionId: 's',
    runId: 'actual-run',
    originStoreId: 'store',
    status: 'succeeded',
    result: JSON.parse(JSON.stringify(result)) as Execution['result'],
    resultRevision: '1',
    toolCallId: call.id,
    toolInput: JSON.parse(call.arguments),
    cancelRequestedAt: null,
  };
  const fileExecution: Execution = {
    ...execution,
    id: 'file-tool',
    definitionId: 'files.read',
    definitionVersion: '5',
    toolCallId: undefined,
    result: { outcome: 'succeeded', content: sibling.content },
  };
  const history = new Map([declaration, receipt, sibling].map((message) => [message.id, message]));
  const gets: string[] = [],
    requests: NativeRequest[] = [];
  let fail = false;
  let gate: Promise<void> | undefined, release!: () => void;
  const client = {
    verifyConnection: async () => {},
    getExecution: async (id: string) => {
      gets.push(id);
      if (id === execution.id) await gate;
      if (fail && id === execution.id) throw Error('read_unavailable');
      return id === execution.id ? execution : fileExecution;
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
  );
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method === 'toolMessages.list') return manager.list(request);
      if (request.method === 'toolMessages.close') manager.close(request.readId);
      return null;
    },
  } as NativeBridge;
  const render = () =>
    act(async () =>
      f.root.render(<ShellMetadataHarness bridge={bridge} messages={[...history.values()]} />),
    );
  const facts = () =>
    JSON.parse(f.host.querySelector('[data-testid="shell-facts"]')!.textContent!) as {
      entries: NativeToolMessageFact[];
      pending: string[];
      error?: string;
    };
  try {
    await render();
    expect(gets).toEqual(['actual-tool', 'file-tool']);
    expect(facts().entries.find((fact) => fact.messageId === receipt.id)?.shellInput?.command).toBe(
      command,
    );
    expect(facts().pending).toEqual([]);
    const item = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => item.click());
    const card = f.host.querySelector('.shell-output')!;
    expect(card.querySelector('.shell-console-output')?.textContent).toBe(result.content);
    history.set(declaration.id, { ...declaration, status: 'complete', toolCalls: [call] });
    await render();
    expect(gets).toEqual(['actual-tool', 'file-tool']);
    const fact = facts().entries.find((fact) => fact.messageId === receipt.id)!;
    expect(fact.shellInput?.command).toBe(command);
    expect(fact.shellResultVerified).toBe(true);
    expect(f.host.querySelector('.shell-output') === card).toBe(true);
    expect(item.getAttribute('aria-expanded')).toBe('true');
    expect(card.querySelector('.shell-command-text')?.textContent).toBe(command);
    expect(card.querySelector('.shell-console-output')?.textContent).toBe(result.content);
    expect(card.textContent).not.toContain('"execution"');
    const unrelated = {
      ...declaration,
      id: 'unrelated-model',
      seq: '30',
      content: 'new prose',
      status: 'incomplete' as const,
    };
    history.set(unrelated.id, unrelated);
    await render();
    history.set(unrelated.id, { ...unrelated, status: 'complete' });
    await render();
    expect(gets).toEqual(['actual-tool', 'file-tool']);
    expect(requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(1);
    // An earlier streamed Model may later expose a duplicate original call ID.
    const duplicate = { ...declaration, id: 'older-model', seq: '9' };
    history.set(duplicate.id, duplicate);
    await render();
    expect(gets).toHaveLength(2);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    history.set(duplicate.id, { ...duplicate, status: 'complete', toolCalls: [call] });
    await render();
    expect(gets).toEqual(['actual-tool', 'file-tool', 'actual-tool']);
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellResultVerified,
    ).toBeUndefined();
    expect(facts().pending).toEqual([]);
    expect(f.host.querySelector('.shell-output') === card).toBe(true);
    expect(item.getAttribute('aria-expanded')).toBe('true');
    await act(async () => release());
    gate = undefined;
    expect(facts().error).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBeUndefined();
    expect(card.textContent).toContain(result.content);
    history.delete(duplicate.id);
    await render();
    expect(gets).toHaveLength(4);
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBe(command);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    history.set(duplicate.id, { ...duplicate, status: 'complete', toolCalls: [call] });
    await render();
    expect(gets).toHaveLength(5);
    fail = true;
    await act(async () => release());
    gate = undefined;
    expect(facts().error).toBeDefined();
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBeUndefined();
    expect(facts().entries.some((entry) => entry.messageId === sibling.id)).toBe(true);
    expect(gets.filter((id) => id === fileExecution.id)).toHaveLength(1);
    history.delete(duplicate.id);
    await render();
    expect(gets).toHaveLength(5); // Failed reads require the existing explicit retry.
    expect(facts().error).toBeDefined();
    fail = false;
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    expect(facts().error).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBe(command);
    // A duplicate streamed or unreadable call stays disqualifying after Main replies.
    const recoveredItem = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    if (recoveredItem.getAttribute('aria-expanded') !== 'true')
      await act(async () => recoveredItem.click());
    const recoveredCard = f.host.querySelector('.shell-output');
    expect(recoveredCard).not.toBeNull();
    for (const state of [
      { status: 'incomplete' as const },
      { status: 'complete' as const, contentFormat: 'unsupported' as const },
    ]) {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      history.set(duplicate.id, { ...duplicate, ...state, toolCalls: [call] });
      await render();
      expect(
        facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
      ).toBeUndefined();
      await act(async () => release());
      gate = undefined;
      expect(facts().error).toBeUndefined();
      expect(
        facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
      ).toBeUndefined();
      expect(f.host.querySelector('.shell-output') === recoveredCard).toBe(true);
      expect(recoveredItem.getAttribute('aria-expanded')).toBe('true');
      history.delete(duplicate.id);
      await render();
      expect(
        facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
      ).toBe(command);
    }
    // No original source and future versions remain readable without busy retries.
    history.delete(declaration.id);
    history.delete(unrelated.id);
    await render();
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    const noSourceReads = gets.length;
    expect(facts().pending).toEqual([]);
    for (let index = 0; index < 3; index++) {
      history.set('foreign-model', {
        ...declaration,
        id: 'foreign-model',
        runId: 'other-run',
        status: 'complete',
        content: String(index),
        toolCalls: [call],
      });
      await render();
    }
    expect(gets).toHaveLength(noSourceReads);
    expect(f.host.querySelector('.shell-console-output')?.textContent).toBe(result.content);
    execution.definitionVersion = '9';
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    const futureReads = gets.length;
    history.set(declaration.id, { ...declaration, status: 'complete', toolCalls: [call] });
    await render();
    expect(gets).toHaveLength(futureReads);
    expect(facts().pending).toEqual([]);
    expect(facts().entries.find((entry) => entry.messageId === receipt.id)?.definitionVersion).toBe(
      '9',
    );
    expect(requests.some((request) => request.method === 'toolMessages.close')).toBe(true);
  } finally {
    fail = false;
    manager.release();
    await f.close();
  }
});

test('Shell command continuations retain verified siblings and the same disclosure, then publish only the full original command', async () => {
  const f = fixture(),
    command = `echo begin\n${'雪🙂'.repeat(1200)}\necho end`;
  const values = [
    message('command', 'original Shell receipt'),
    message('sibling', 'original file receipt'),
  ];
  let release!: (page: NativeToolMessagePage) => void;
  const requests: NativeRequest[] = [];
  let continuation: Extract<NativeRequest, { method: 'toolMessages.list' }> | undefined;
  const makePage = (request: Extract<NativeRequest, { method: 'toolMessages.list' }>) => {
    const page = pageFor(request, 's');
    page.entries = request.messageIds.map(
      (id): NativeToolMessageFact =>
        id === 'sibling'
          ? {
              messageId: id,
              executionId: `e-${id}`,
              definitionId: 'files.read',
              definitionVersion: '5',
              status: 'succeeded',
              resultRevision: '1',
              target: '/workspace/readme.md',
            }
          : {
              messageId: id,
              executionId: `e-${id}`,
              definitionId: 'shell.execute',
              definitionVersion: '1',
              status: 'succeeded',
              resultRevision: '1',
              ...(request.commandOffsets ? {} : { shellDisplay: { output: 'stdout:\n保留输出' } }),
              shellInput: request.commandOffsets
                ? {
                    operation: 'execute',
                    shellId: 'original',
                    command: command.slice(1000),
                    commandOffset: 1000,
                    commandNextOffset: null,
                  }
                : {
                    operation: 'execute',
                    shellId: 'original',
                    command: command.slice(0, 1000),
                    commandOffset: 0,
                    commandNextOffset: 1000,
                  },
            },
    );
    return page;
  };
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method !== 'toolMessages.list') return null;
      if (!request.commandOffsets) return makePage(request);
      continuation = request;
      return new Promise<NativeToolMessagePage>((resolve) => {
        release = resolve;
      });
    },
  } as NativeBridge;
  const facts = () =>
    JSON.parse(f.host.querySelector('[data-testid="shell-facts"]')!.textContent!) as {
      loading: boolean;
      entries: NativeToolMessageFact[];
      error?: string;
      pending: string[];
    };
  try {
    await act(async () =>
      f.root.render(<ShellMetadataHarness bridge={bridge} messages={values} />),
    );
    expect(continuation?.messageIds).toEqual(['command']);
    expect(continuation?.commandOffsets).toEqual({ command: 1000 });
    expect(facts().loading).toBe(true);
    expect(facts().pending).toEqual(['command']);
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBeUndefined();
    expect(facts().entries.find((entry) => entry.messageId === 'sibling')?.target).toBe(
      '/workspace/readme.md',
    );
    const disclosure = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => disclosure.click());
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    await act(async () => release(makePage(continuation!)));
    expect(facts().loading).toBe(false);
    expect(facts().pending).toEqual([]);
    expect(facts().error).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBe(command);
    expect(f.host.querySelector('button.tool-activity-summary')).toBe(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.shell-command-text')?.textContent).toContain(command);
    expect(f.host.querySelector('.shell-output pre')?.textContent).toBe('stdout:\n保留输出');
    expect(requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('Shell output metadata retries oversized batches before either disclosure is opened', async () => {
  const f = fixture();
  const messages = [message('first-shell', 'preview'), message('second-shell', 'preview')];
  const batches: string[][] = [];
  const bridge = {
    async request(request: NativeRequest) {
      if (request.method !== 'toolMessages.list') return null;
      batches.push(request.messageIds);
      if (request.messageIds.length > 1) throw Error('tool_message_page_too_large');
      const [id] = request.messageIds;
      return {
        ...pageFor(request, 's'),
        entries: [
          {
            messageId: id,
            executionId: `e-${id}`,
            definitionId: 'shell.execute',
            definitionVersion: '1',
            status: 'succeeded',
            resultRevision: '1',
            shellDisplay: { output: `stdout:\n${id}` },
          },
        ],
      };
    },
  } as NativeBridge;
  try {
    await act(async () =>
      f.root.render(<ShellMetadataHarness bridge={bridge} messages={messages} />),
    );
    const facts = JSON.parse(f.host.querySelector('[data-testid="shell-facts"]')!.textContent!);
    expect(batches).toEqual([['first-shell', 'second-shell'], ['first-shell'], ['second-shell']]);
    expect(facts.entries.map((entry: NativeToolMessageFact) => entry.shellDisplay?.output)).toEqual(
      ['stdout:\nfirst-shell', 'stdout:\nsecond-shell'],
    );
    expect(facts.error).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('bad Shell continuation offsets retain checked metadata and raw results; retry and selection release never reuse partial commands', async () => {
  const f = fixture(),
    values = [message('command', 'original raw result'), message('sibling', 'file record')];
  const requests: NativeRequest[] = [];
  let mode: 'bad-initial' | 'bad' | 'retry' | 'late' = 'bad-initial';
  let late!: (page: NativeToolMessagePage) => void;
  let lateRequest: Extract<NativeRequest, { method: 'toolMessages.list' }> | undefined;
  const makePage = (
    request: Extract<NativeRequest, { method: 'toolMessages.list' }>,
    sessionId = 's',
  ) => {
    const page = pageFor(request, sessionId);
    page.entries = page.entries.map((entry) =>
      entry.messageId === 'command'
        ? {
            ...entry,
            definitionId: 'shell.execute',
            shellInput: {
              operation: 'execute',
              shellId: 'original',
              command: request.commandOffsets ? 'end' : 'begin',
              commandOffset: request.commandOffsets
                ? mode === 'bad'
                  ? 999
                  : 5
                : mode === 'bad-initial'
                  ? 999
                  : 0,
              commandNextOffset: request.commandOffsets ? null : 5,
            },
          }
        : { ...entry, definitionId: 'files.read', definitionVersion: '5', target: 'original.md' },
    );
    return page;
  };
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method !== 'toolMessages.list') return null;
      if (mode === 'late' && request.commandOffsets) {
        lateRequest = request;
        return new Promise<NativeToolMessagePage>((resolve) => {
          late = resolve;
        });
      }
      return makePage(request, request.viewSelection === 3 ? 'later' : 's');
    },
  } as NativeBridge;
  const facts = () =>
    JSON.parse(f.host.querySelector('[data-testid="shell-facts"]')!.textContent!) as {
      loading: boolean;
      entries: NativeToolMessageFact[];
      error?: string;
    };
  const render = (selected = selection(), messages = values) =>
    act(async () =>
      f.root.render(
        <ShellMetadataHarness bridge={bridge} messages={messages} selected={selected} />,
      ),
    );
  try {
    await render();
    expect(facts().error).toBeDefined();
    expect(facts().loading).toBe(false);
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBeUndefined();
    expect(facts().entries.find((entry) => entry.messageId === 'sibling')?.target).toBe(
      'original.md',
    );
    const button = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => button.click());
    expect(f.host.querySelector('.shell-output pre')?.textContent).toContain(values[0]!.content);
    mode = 'bad';
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    expect(facts().error).toBeDefined();
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBeUndefined();
    expect(facts().entries.find((entry) => entry.messageId === 'sibling')?.target).toBe(
      'original.md',
    );
    mode = 'retry';
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    expect(facts().error).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBe('beginend');
    mode = 'late';
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    expect(lateRequest).toBeDefined();
    expect(facts().loading).toBe(true);
    mode = 'retry';
    const changed = values.map((value) => ({
      ...value,
      sessionId: 'later',
      content: 'new original record',
    }));
    await render(selection('later', 3), changed);
    expect(requests).toContainEqual({
      method: 'toolMessages.close',
      generation: 1,
      readId: lateRequest!.readId,
    });
    await act(async () => late(makePage(lateRequest!)));
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBe('beginend');
    expect(f.host.querySelector('.shell-output pre')?.textContent).toContain('new original record');
    expect(f.host.querySelector('.shell-output pre')?.textContent).not.toContain(
      'original raw result',
    );
  } finally {
    await f.close();
  }
});

test('the exact Native Tool keeps its reading identity and open Shell card from live carrier through unverified and verified receipts', async () => {
  const f = fixture();
  const run = {
    id: 'reading-run',
    originStoreId: 'store',
    sessionId: 's',
    isActive: true,
    status: 'running' as const,
    createdAt: 0,
    finishedAt: null,
    reason: null,
  };
  const execution: Execution = {
    id: 'reading-tool',
    originStoreId: 'store',
    sessionId: 's',
    runId: run.id,
    kind: 'tool',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'running',
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
  };
  const selected = { ...selection(), runs: [run], executions: [execution] };
  const live = liveToolMessages(selected, [] as Message[])[0]!.message;
  const ref = {
    extensionId: 'builtin.shell',
    key: 'original-command',
    sessionId: 's',
    originStoreId: 'store',
    commandId: 'original',
    executionId: 'original-job',
  };
  const command = 'printf first\nprintf second\n';
  const raw = JSON.stringify({
    ref,
    execution: {
      id: ref.executionId,
      sessionId: 's',
      originStoreId: 'store',
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
    },
    stdout: 'final output\n',
    stderr: '',
    stdoutBytes: '13',
    stderrBytes: '0',
    droppedBytes: '0',
    truncated: false,
    timedOut: false,
  });
  const receipt: Message = {
    id: 'reading-receipt',
    seq: '2',
    role: 'tool',
    status: 'complete',
    runId: run.id,
    sessionId: 's',
    content: raw,
    sourceIds: [execution.id],
  };
  const declaration: Message = {
    id: 'reading-model',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    sessionId: 's',
    runId: run.id,
    content: '',
    firstOutput: 'tool_calls',
  };
  const fact: NativeToolMessageFact = {
    messageId: receipt.id,
    executionId: execution.id,
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
    shellInput: {
      operation: 'execute',
      shellId: ref.key,
      command,
      commandOffset: 0,
      commandNextOffset: null,
    },
    shellResultVerified: true,
  };
  const projected = (tools: NativeToolMessageFact[]) =>
    groupNativeToolMessages(
      desktopTranscript({
        messages: [declaration, receipt],
        runs: [run],
        tools,
        executions: [execution],
        storeId: 'store',
        sessionId: 's',
      }).messages,
    );
  const render = (models: ReturnType<typeof projected>) =>
    act(async () =>
      f.root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="Native Shell identity"
          readingKey="native-shell-identity"
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          messages={models}
        />,
      ),
    );
  try {
    const initial = groupNativeToolMessages([live]);
    await render(initial);
    const aggregate = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => aggregate.click());
    const item = f.host.querySelector<HTMLButtonElement>(
      '.tool-activity-steps button.tool-activity-summary',
    )!;
    await act(async () => item.click());
    const shellCard = f.host.querySelector('.shell-output')!;
    expect(item.getAttribute('aria-expanded')).toBe('true');
    const pending = projected([]),
      pendingTool = pending.find((model) => model.id === receipt.id)!;
    expect(pendingTool.id).not.toBe(live.id);
    expect(pendingTool.presentationKey).toBe(live.presentationKey);
    expect(pendingTool.shell).toEqual({ operation: 'execute' });
    expect(pendingTool.status).toBeUndefined();
    expect(pendingTool.presentationGroupId).toBe(initial[0]!.presentationGroupId);
    await render(pending);
    expect(f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === item).toBe(
      true,
    );
    expect(item.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.shell-output') === shellCard).toBe(true);
    expect(f.host.querySelector('.shell-output pre')?.textContent).toContain(raw);
    await render(projected([fact]));
    expect(f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === item).toBe(
      true,
    );
    expect(item.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.shell-output') === shellCard).toBe(true);
    expect(f.host.querySelector('.shell-command-text')?.textContent).toBe(command);
    expect(f.host.querySelector('.shell-output pre')?.textContent).toContain('final output\n');
    expect(f.host.querySelectorAll('.shell-output')).toHaveLength(1);
    expect(projected([fact]).find((model) => model.id === receipt.id)?.id).toBe(receipt.id);
    const scoped = desktopTranscript({
      messages: [
        {
          ...receipt,
          originMessage: {
            storeId: 'other-store',
            sessionId: 's',
            runId: run.id,
            messageId: 'origin',
          },
        },
      ],
      runs: [run],
      tools: [],
      storeId: 'store',
      sessionId: 's',
    }).messages[0]!;
    expect(scoped.presentationKey).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('a saved file target is revoked immediately when a later visible call conflicts, then restored from its exact request', async () => {
  const f = fixture();
  const path = '/workspace/中文 空格🙂.md';
  const model: Message = {
    id: 'model',
    sessionId: 's',
    runId: 'run',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    content: '',
    toolCalls: [],
  };
  const receipt: Message = {
    id: 'receipt',
    sessionId: 's',
    runId: 'run',
    seq: '2',
    role: 'tool',
    status: 'complete',
    content: 'saved read',
    toolCallId: 'original-call',
    sourceIds: ['file-tool'],
  };
  const execution: Execution = {
    id: 'file-tool',
    originStoreId: 'store',
    sessionId: 's',
    runId: 'run',
    kind: 'tool',
    definitionId: 'files.read',
    definitionVersion: '5',
    status: 'succeeded',
    toolCallId: 'original-call',
    toolInput: { path },
    result: { outcome: 'succeeded', content: receipt.content },
    resultRevision: '1',
    cancelRequestedAt: null,
  };
  const history = new Map([model, receipt].map((value) => [value.id, value]));
  let gate: Promise<void> | undefined;
  let release!: () => void;
  const manager = new NativeToolMessages(
    {
      verifyConnection: async () => {},
      getExecution: async () => {
        await gate;
        return execution;
      },
    } as unknown as AgentClient,
    () => ({
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
    }),
    () => history,
  );
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method === 'toolMessages.list') return manager.list(request);
      if (request.method === 'toolMessages.close') manager.close(request.readId);
      return null;
    },
  } as NativeBridge;
  const render = () =>
    act(async () =>
      f.root.render(
        <Harness bridge={bridge} selected={selection()} messages={[...history.values()]} />,
      ),
    );
  try {
    await render();
    expect(f.host.querySelector('.tool-step-target')?.textContent).toBe(path);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = { id: 'original-call', name: 'files.read', arguments: JSON.stringify({ path }) };
    history.set(model.id, { ...model, toolCalls: [call, { ...call }] });
    await render();
    expect(f.host.querySelector('.tool-step-target')).toBeNull();
    await act(async () => release());
    gate = undefined;
    expect(f.host.querySelector('.tool-step-target')).toBeNull();
    history.set(model.id, model);
    await render();
    expect(f.host.querySelector('.tool-step-target')?.textContent).toBe(path);
    expect(f.host.querySelector('button.file-link:disabled')?.textContent).toBe(path);
  } finally {
    release?.();
    manager.release();
    await f.close();
  }
});

function fixture() {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const layout = prepareDesktopDom(dom),
    previous = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  return {
    dom,
    host,
    root,
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      layout();
      Object.assign(globalThis, previous);
    },
  };
}
const selection = (id = 's', viewSelection = 2) =>
  ({
    storeId: 'store',
    viewSelection,
    viewGeneration: 1,
    session: { id, workspaceId: 'w' },
    runs: [],
    executions: [],
  }) as unknown as NativeSelection;
const message = (id: string, content: string, sessionId = 's'): Message => ({
  id,
  seq: '1',
  role: 'tool',
  status: 'complete',
  runId: 'run',
  sessionId,
  content,
  sourceIds: [`e-${id}`],
});
function Harness({
  bridge,
  selected,
  messages,
  observationRevision = 0,
}: {
  bridge: NativeBridge;
  selected: NativeSelection;
  messages: Message[];
  observationRevision?: number;
}) {
  const facts = useNativeToolMessages({
    bridge,
    generation: 1,
    selection: selected,
    historyEpoch: 0,
    messages,
    observationRevision,
  });
  return (
    <>
      <SessionPage
        workspaces={[]}
        sessionLabel="tools"
        readingKey={selected.session.id}
        loading={false}
        connected
        connectionLabel="local"
        actions={{}}
        messages={messages.map((value) => ({
          id: value.id,
          text: value.content,
          role: value.role,
          settled: true,
        }))}
        renderMessage={(model) => {
          const fact = facts.entries.find((entry) => entry.messageId === model.id);
          return fact ? (
            <NativeToolMessage message={desktopToolMessage(fact, model.id, model.text)} />
          ) : (
            <pre>{model.text}</pre>
          );
        }}
      />
      {facts.error && <p role="alert">{facts.error}</p>}
      <button type="button" onClick={facts.retry}>
        retry
      </button>
    </>
  );
}
const pageFor = (
  request: Extract<NativeRequest, { method: 'toolMessages.list' }>,
  sessionId: string,
): NativeToolMessagePage => ({
  kind: 'toolMessages.page',
  readId: request.readId,
  scope: {
    generation: 1,
    viewSelection: request.viewSelection,
    historyEpoch: request.historyEpoch,
    storeId: 'store',
    sessionId,
    workspaceId: 'w',
  },
  entries: request.messageIds.map((id) => ({
    messageId: id,
    executionId: `e-${id}`,
    definitionId: id === 'failed' ? 'files.read' : id === 'future' ? 'task' : 'shell.launch',
    definitionVersion: id === 'failed' ? '3' : id === 'future' ? '9' : '1',
    status: id === 'failed' ? 'failed' : id === 'future' ? 'outcome_unknown' : 'succeeded',
    resultRevision: '1',
    target: id === 'failed' ? 'missing.txt' : 'echo 雪🙂',
  })),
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
      f.root.render(<Harness bridge={bridge} selected={selection('later', 3)} messages={values} />),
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
    runs: [{ id: 'run', isActive: true }] as unknown as NativeSelection['runs'],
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

const statusExecution = (definitionId: string, status: Execution['status']): Execution => ({
  id: `status-${definitionId}`,
  originStoreId: 'store',
  sessionId: 's',
  runId: 'run',
  kind: 'tool',
  definitionId,
  definitionVersion:
    definitionId === 'files.read' ? '4' : definitionId.startsWith('files.') ? '2' : '1',
  status,
  result: status === 'succeeded' ? { outcome: 'succeeded', content: 'done' } : null,
  resultRevision: status === 'succeeded' ? '1' : '0',
  cancelRequestedAt: null,
});
const statusSelection = (executions: Execution[]): NativeSelection => ({
  ...selection(),
  runs: [
    {
      id: 'run',
      isActive: true,
      originStoreId: 'store',
      originCommandId: 'work',
      sessionId: 's',
      status: 'running',
      createdAt: 1,
      finishedAt: null,
      reason: null,
    },
  ],
  executions,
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
        rows.map((row) => <NativeToolMessage key={row.presentationKey ?? row.id} message={row} />),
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
        expect(f.host.querySelectorAll(`.tool-approval[aria-label="${item.label}"]`)).toHaveLength(
          2,
        );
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
    expect(transcript.messages.filter((entry) => entry.status === 'not_executed')).toHaveLength(4);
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
    await act(async () => f.host.querySelector<HTMLButtonElement>('.agent-turn-summary')!.click());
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

test('MCP live metadata, original receipt and cold history keep one named row without leaking request input', async () => {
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
  const label = 'MCP · Docs-Service · <img src=x onerror=alert(1)>';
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
  function LiveHarness() {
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
    ).toBe(true);
    expect(f.host.textContent).toContain('MCP 工具');
    expect(f.host.textContent).not.toContain('DO_NOT_RENDER_ARGUMENT');
    const summary = f.host.querySelector('.tool-activity-summary');
    const row = f.host.querySelector('.tool-activity');
    await act(async () => release());
    await render();
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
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
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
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
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
    expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
    expect(f.host.querySelector('.tool-detail-viewport')).toBe(viewport);
    expect(f.host.textContent).not.toContain('DO_NOT_RENDER_ARGUMENT');
    // Fresh hook/cache, with only a saved receipt and no current live catalogue.
    await act(async () => f.root.render(<div />));
    await render();
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
    expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
    expect(f.host.querySelectorAll('.tool-activity-summary').length).toBe(1);
  } finally {
    release();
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
    agentMessageRecipient: '「会话界面 #94」Agent',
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
          initialReading={{ top: 0, follow: false, expanded: { 'turn:send-turn:complete': true } }}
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
                      childAgent: { identity: 'refunds', name: '部分退款', workStatus: 'running' },
                    };
                  if (model.id === create.messageId)
                    return {
                      childDispatchId: 'rollback-work',
                      childAgent: { identity: 'rollback', name: '回滚账务', workStatus: 'running' },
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

    await render([display(stop), display(read), display(guide), display(create, 'later')], 'cold');
    expect(group()).toBeNull();
  } finally {
    await f.close();
  }
});

test('mixed Trace keeps first-seen search, Skill, MCP category order and both search details independently addressable', async () => {
  const f = fixture();
  const mk = (messageId: string, definitionId: string, target?: string): NativeToolMessageFact => ({
    messageId,
    executionId: `exec-${messageId}`,
    definitionId,
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
    target,
  });
  const facts = [
    mk('a', 'web.search', '查询 A'),
    mk('skill', 'skills.load', 'S'),
    mk('b', 'web.search', '查询 B'),
    mk('mcp-directory', 'mcp.tools.search'),
    mk('mcp', `mcp.provider.${'a'.repeat(32)}`),
  ];
  const models = facts.map((f) => ({ ...desktopToolMessage(f, f.messageId, ''), turnId: 'mixed' }));
  try {
    await act(async () =>
      f.root.render(
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={models}
          saveReading={() => {}}
          turnActivity={{ turnId: 'mixed', status: 'completed' }}
          initialReading={{ top: 0, follow: false, expanded: { 'turn:mixed:complete': true } }}
          renderToolActivity={(group, controls) =>
            renderNativeToolGroup(group, controls, {
              tools: facts,
              retainedFact: () => undefined,
              liveTools: [],
              executionUnconfirmed: false,
              observationUnavailable: false,
              diagnostics: false,
              renderOriginal: () => null,
              hasDeferredText: () => false,
              renderSearch: (_m, id) => <span>sources:{id}</span>,
            })
          }
        />,
      ),
    );
    const group = f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(group.textContent).toBe('搜索了网页加载了技能调用了 MCP 工具');
    expect(f.host.textContent).not.toContain('sources:exec-');
    await act(async () => group.click());
    const find = (q: string) =>
      Array.from(
        f.host.querySelectorAll<HTMLButtonElement>(
          '.conversation-trace-steps button.tool-activity-summary',
        ),
      ).find((x) => x.textContent?.includes(q))!;
    expect(find('查询 A')).toBeDefined();
    expect(find('查询 B')).toBeDefined();
    expect(f.host.querySelector('.conversation-trace-steps')?.textContent).toContain(
      '搜索 MCP 工具',
    );
    await act(async () => find('查询 B').click());
    expect(f.host.textContent).toContain('sources:exec-b');
    expect(f.host.textContent).not.toContain('sources:exec-a');
    await act(async () => find('查询 A').click());
    expect(f.host.textContent).toContain('sources:exec-a');
    await act(async () => find('查询 B').click());
    expect(f.host.textContent).toContain('sources:exec-a');
    expect(f.host.textContent).not.toContain('sources:exec-b');
    expect(group.textContent).toBe('搜索了网页加载了技能调用了 MCP 工具');
  } finally {
    await f.close();
  }
});

test('single Native tools keep their own card, verified target and original result reader', async () => {
  const f = fixture();
  try {
    for (const [definitionId, definitionVersion, originalTitle, failureTitle] of [
      ['files.edit', '2', '编辑', '编辑失败'],
      ['task.events', '1', '等待 Agent 事件', '等待子 Agent 结果失败'],
      ['files.read', '4', '读取文件', '文件读取失败'],
    ] as const) {
      for (const verified of [false, true]) {
        for (const status of ['succeeded', 'running', 'failed'] as const) {
          const fact: NativeToolMessageFact = {
            messageId: 'single',
            executionId: 'execution',
            definitionId,
            definitionVersion,
            status,
            resultRevision: '1',
            target: definitionId.startsWith('files.') ? '已完成.txt' : undefined,
          };
          const model = {
            ...desktopToolMessage(fact, fact.messageId, 'Original result'),
            turnId: 'run',
          };
          await act(async () =>
            f.root.render(
              <Conversation
                key={`${definitionId}:${verified}:${status}`}
                traceTurns
                selected
                connected
                loading={false}
                messages={[model]}
                saveReading={() => {}}
                turnActivity={{
                  turnId: 'run',
                  status: status === 'running' ? 'running' : 'completed',
                }}
                initialReading={{
                  top: 0,
                  follow: false,
                  expanded: { 'turn:run:complete': true, 'activity:single': true },
                }}
                renderToolActivity={(group, controls) =>
                  renderNativeToolGroup(group, controls, {
                    tools: verified ? [fact] : [],
                    retainedFact: () => undefined,
                    liveTools: [],
                    executionUnconfirmed: false,
                    observationUnavailable: false,
                    diagnostics: false,
                    renderOriginal: () => <p key="original">Original result</p>,
                    hasDeferredText: () => true,
                  })
                }
              />,
            ),
          );
          const label = f.host.querySelector(
            '.conversation-trace article.tool-activity .tool-label',
          );
          const expected =
            status === 'succeeded' && definitionId === 'files.edit' && verified
              ? '已编辑'
              : status === 'succeeded' && definitionId === 'files.read'
                ? verified
                  ? '已读取文件'
                  : '读取了文件'
                : status === 'failed'
                  ? failureTitle
                  : originalTitle;
          expect(label?.textContent).toBe(expected);
          expect(f.host.querySelector('.conversation-trace > button')).toBeNull();
          expect(f.host.querySelector('.conversation-trace-steps')).toBeNull();
          expect(label?.closest('[data-direct-trace-tool]')).not.toBeNull();
          if (definitionId === 'files.read' && verified && status === 'succeeded')
            expect(f.host.querySelector('article.tool-activity button[aria-expanded]')).toBeNull();
          if (fact.target) expect(f.host.textContent).toContain(fact.target);
          if (!verified || definitionId === 'task.events')
            expect(f.host.textContent).toContain('Original result');
          if (status === 'failed')
            expect(f.host.querySelector('[data-status="error"]')).not.toBeNull();
        }
      }
    }
  } finally {
    await f.close();
  }
});

test('a single ordinary search keeps one stop notice until its execution settles', async () => {
  const f = fixture();
  const reads: string[] = [];
  try {
    for (const status of ['planned', 'running', 'succeeded'] as const) {
      const fact: NativeToolMessageFact = {
        definitionId: 'web.search',
        definitionVersion: '1',
        status,
        target: 'fixture',
        executionId: 'execution',
        messageId: 'search',
        resultRevision: '1',
        authorization:
          status === 'planned'
            ? {
                dispatched: false,
                human: {
                  interactionId: 'approval',
                  state: 'pending',
                  revision: '1',
                  acceptedDecisionRevision: null,
                  accepted: false,
                  decision: null,
                },
              }
            : { dispatched: true },
      };
      const model = {
        ...desktopToolMessage(fact, fact.messageId, ''),
        turnId: 'run',
        toolStopping: status === 'running',
      };
      await act(async () =>
        f.root.render(
          <Conversation
            traceTurns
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
                hasDeferredText: () => false,
                renderSearch: (_model, executionId) => {
                  reads.push(executionId);
                  return <p>Search evidence for {executionId}</p>;
                },
              })
            }
            turnActivity={{
              turnId: 'run',
              status: status === 'succeeded' ? 'completed' : 'running',
            }}
            initialReading={{ top: 0, follow: false, expanded: { 'turn:run:complete': true } }}
          />,
        ),
      );
      const notices = [...f.host.querySelectorAll('.conversation-turn-notice')].filter(
        (el) => el.textContent === '已请求停止，等待执行结果。',
      );
      expect(notices).toHaveLength(status === 'running' ? 1 : 0);
      expect(f.host.querySelector('.conversation-trace > button')).toBeNull();
      if (status === 'planned') {
        expect(f.host.querySelectorAll('.tool-approval[aria-label="等待人工审批"]')).toHaveLength(
          1,
        );
        expect(f.host.querySelector('article.tool-activity [data-status="running"]')).toBeNull();
        expect(reads).toEqual([]);
      }
      if (status === 'running') {
        expect(reads).toEqual([]);
        const card = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
        await act(async () => card.click());
        expect(f.host.textContent).toContain('Search evidence for execution');
        expect(new Set(reads)).toEqual(new Set(['execution']));
        expect(f.host.querySelectorAll('.conversation-turn-notice')).toHaveLength(1);
        await act(async () => card.click());
      }
    }
  } finally {
    await f.close();
  }
});
for (const [name, long, laterRows] of [
  ['short', false, 0],
  ['paged', true, 0],
  ['last retained (199 later records)', true, 199],
  ['evicted (200 later records)', true, 200],
] as const)
  test(`a warm background Shell reconciles its exact runless Job and preserves the ${name} launch row`, async () => {
    const f = fixture();
    const selected = selection();
    const run = {
      id: 'run',
      originStoreId: 'store',
      sessionId: 's',
      isActive: false,
      status: 'completed' as const,
      createdAt: 1,
      finishedAt: 2,
      reason: null,
    };
    const turnId = JSON.stringify(['native-run', 'store', 's', run.id]);
    const command = long ? `printf warm; ${' '.repeat(20000)}exit 7` : 'printf warm; exit 7';
    const ref = {
      extensionId: 'builtin.shell',
      key: 'warm-shell',
      sessionId: 's',
      originStoreId: 'store',
      executionId: 'warm-job',
      commandId: 'warm-job-command',
    };
    const details = { accepted: true, shellId: ref.key, shell_id: ref.key, ref };
    const receipt = { ...message('warm-launch', JSON.stringify(details)), toolCallId: 'warm-call' };
    const launch: Execution = {
      id: receipt.sourceIds![0]!,
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'tool',
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'succeeded',
      toolCallId: receipt.toolCallId,
      toolInput: { command, background: true },
      result: { outcome: 'succeeded', content: receipt.content, details },
      resultRevision: '1',
      cancelRequestedAt: null,
    };
    const job: Execution = {
      id: ref.executionId,
      parentExecutionId: launch.id,
      originStoreId: 'store',
      sessionId: 's',
      runId: null,
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      status: 'running',
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    };
    let fullJob = job;
    const reads: string[] = [];
    const requests: NativeRequest[] = [];
    const scope = {
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
    };
    const manager = new NativeToolMessages(
      {
        verifyConnection: async () => {},
        getExecution: async (id: string) => {
          reads.push(id);
          if (id === launch.id) return launch;
          if (id === job.id) return fullJob;
          throw Error('unexpected_execution_read');
        },
      } as unknown as AgentClient,
      () => scope,
      () => new Map([[receipt.id, receipt]]),
    );
    const bridge = {
      request: async (request: NativeRequest) => {
        requests.push(request);
        if (request.method === 'toolMessages.list') return manager.list(request);
        if (request.method === 'toolMessages.close') manager.close(request.readId);
        return null;
      },
    } as NativeBridge;
    const later = Array.from(
      { length: laterRows },
      (_, index): Execution => ({
        ...launch,
        id: `later-${index}`,
        result: null,
      }),
    );
    function WarmShell({
      observed,
      revision,
      unavailable,
    }: {
      observed: Execution | undefined;
      revision: number;
      unavailable: boolean;
    }) {
      const executionView = observed ? [observed, ...later] : later;
      const facts = useNativeToolMessages({
        bridge,
        generation: 1,
        selection: unavailable ? { ...selected, viewLoading: true } : selected,
        historyEpoch: 0,
        messages: [receipt],
        observationRevision: revision,
        executions: executionView,
        finishedShellJobs: manager.shellJobCompletions(scope, String(revision)),
      });
      const transcript = desktopTranscript({
        messages: [receipt],
        runs: [run],
        tools: facts.entries,
        executions: executionView,
        storeId: 'store',
        sessionId: 's',
        traceTurns: true,
      });
      return (
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          saveReading={() => {}}
          initialReading={{
            top: 0,
            follow: false,
            expanded: { [`turn:${turnId}:complete`]: true },
          }}
          renderToolActivity={(group, controls) =>
            renderNativeToolGroup(group, controls, {
              tools: facts.entries,
              retainedFact: () => undefined,
              liveTools: [],
              executionUnconfirmed: false,
              observationUnavailable: false,
              diagnostics: false,
              renderOriginal: () => null,
            })
          }
        />
      );
    }
    const render = (observed: Execution | undefined, revision: number, unavailable = false) =>
      act(async () =>
        f.root.render(
          <WarmShell observed={observed} revision={revision} unavailable={unavailable} />,
        ),
      );
    const result = () => f.host.querySelector('.shell-result')?.textContent;
    try {
      await render(job, 1);
      const row = f.host.querySelector('article.shell-activity')!;
      const button = row.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      const label = () => button.querySelector('.tool-label')?.textContent;
      expect(label()).toBe('已请求运行');
      await act(async () => {
        button.click();
        button.focus();
      });
      expect(result()).toBe('已受理');
      const output = row.querySelector('.shell-output');
      expect(output?.querySelector('.shell-command-text')?.textContent).toBe(command);
      const initialReads = [...reads];
      expect(initialReads.filter((id) => id === job.id)).toHaveLength(1);
      expect(initialReads.filter((id) => id === launch.id)).toHaveLength(long ? 3 : 1);

      fullJob = {
        ...job,
        status: 'failed',
        resultRevision: '1',
        result: { outcome: 'failed', content: 'Shell failed', details: { exitCode: 7 } },
      };
      const lightweight = { ...fullJob, result: null };
      await render({ ...lightweight, runId: 'other-run' }, 2);
      expect(result()).toBe('已受理');
      expect(reads).toEqual(initialReads);
      const bounded = laterRows === 200 ? undefined : lightweight;
      if (!bounded) {
        for (const wrong of [
          { generation: 2 },
          { storeId: 'other-store' },
          { sessionId: 'other-session' },
          { viewSelection: 3 },
          { historyEpoch: 1 },
        ])
          manager.observeShellJobFinished({ ...scope, ...wrong }, job.id, '3');
        manager.observeShellJobFinished(scope, 'unwatched-execution', '3');
        await render(undefined, 3);
        expect(manager.shellJobCompletions(scope, '3')).toEqual([]);
        expect(result()).toBe('已受理');
        expect(reads).toEqual(initialReads);
      }
      manager.observeShellJobFinished(scope, job.id, '4');
      expect(manager.shellJobCompletions(scope, '3')).toEqual([]);
      expect(manager.shellJobCompletions({ ...scope, historyEpoch: 1 }, '4')).toEqual([]);
      expect(manager.shellJobCompletions(scope, '4')).toEqual([[job.id, '4']]);
      if (!bounded) {
        await render(bounded, 4, true);
        expect(result()).toBe('已受理');
        expect(reads).toEqual(initialReads);
      }
      await render(bounded, 4);
      expect(result()).toBe('已执行 · 非零退出 · 退出码 7');
      expect(row.querySelector('.shell-result')?.getAttribute('role')).toBe('status');
      expect(f.host.querySelector('article.shell-activity')).toBe(row);
      expect(row.querySelector('.shell-output')).toBe(output);
      expect(output?.querySelector('.shell-command-text')?.textContent).toBe(command);
      expect(f.host.ownerDocument.activeElement).toBe(button);
      expect(label()).toBe('命令执行失败');
      expect(button.getAttribute('data-status')).toBeNull();
      manager.observeShellJobFinished(scope, job.id, '4');
      await render(undefined, 5); // warm hint stays, recent projection no longer contains the Job
      expect(result()).toBe('已执行 · 非零退出 · 退出码 7');
      expect(requests.filter(({ method }) => method === 'toolMessages.list')).toHaveLength(
        long ? 4 : 2,
      );
      expect(reads).toEqual([...initialReads, launch.id, job.id]);
      expect(
        requests.every(({ method }) =>
          ['toolMessages.list', 'toolMessages.close'].includes(method),
        ),
      ).toBe(true);
    } finally {
      await f.close();
      manager.release();
    }
  });

test('reconciled unknown tool receipts require the original call and exact saved evidence', () => {
  const result = {
    code: 'recovery_outcome_unknown',
    evidenceSource: 'owner_lost',
    incomplete: false,
    reconciliationCommandId: 'original-reconciliation',
    content: 'The original file edit outcome could not be confirmed.',
  };
  const execution = {
    id: 'exec',
    sessionId: 's',
    runId: 'run',
    originStoreId: 'store',
    kind: 'tool',
    definitionId: 'files.edit',
    definitionVersion: '2',
    status: 'outcome_unknown',
    resultRevision: '1',
    cancelRequestedAt: null,
    toolCallId: 'call',
    result,
  } satisfies Execution;
  const normalized = { ...result, outcome: 'outcome_unknown' };
  const message = {
    id: 'receipt',
    seq: '1',
    sessionId: 's',
    runId: 'run',
    role: 'tool',
    status: 'complete',
    toolCallId: 'call',
    sourceIds: [execution.id],
    content: canonicalSerialize(normalized),
  } satisfies Message;
  const read = (message: Message, executionRecord: Execution = execution) =>
    nativeToolMessageFact({
      execution: executionRecord,
      message,
      messages: [message],
      sessionId: 's',
    });
  expect(read(message)).toMatchObject({ status: 'outcome_unknown', executionId: execution.id });
  expect(read({ ...message, toolCallId: 'other-call' })).toBeUndefined();
  expect(
    read({ ...message, content: canonicalSerialize({ ...normalized, outcome: 'succeeded' }) }),
  ).toBeUndefined();
  expect(
    read({ ...message, content: result.content }, { ...execution, result: normalized }),
  ).toMatchObject({ status: 'outcome_unknown', executionId: execution.id });
});

test('persisted same-file batch companions show the verified outcome without a second dispatch', async () => {
  const leaderId = 'approved-batch-leader';
  const input = { path: 'shared.ts', find: 'old', replace: 'new' };
  const fact = (
    id: string,
    status: 'succeeded' | 'failed' | 'outcome_unknown',
    body: string,
    details: Record<string, string>,
    authorization?: Execution['authorization'],
  ) => {
    const message = {
      id,
      seq: '1',
      sessionId: 's',
      runId: 'run',
      role: 'tool',
      status: 'complete',
      toolCallId: id,
      sourceIds: [id],
      content: body,
    } satisfies Message;
    const record = {
      id,
      sessionId: 's',
      runId: 'run',
      originStoreId: 'store',
      kind: 'tool',
      definitionId: 'files.edit',
      definitionVersion: '2',
      status,
      resultRevision: '1',
      rootWorkCommandId: 'work',
      rootWorkSeq: '2',
      cancelRequestedAt: null,
      toolCallId: id,
      toolInput: input,
      result: { outcome: status, content: body, details },
      ...(authorization ? { authorization } : {}),
    } satisfies Execution;
    const projected = nativeToolMessageFact({
      execution: record,
      message,
      messages: [message],
      sessionId: 's',
    });
    expect(projected).toBeDefined();
    return desktopToolMessage(projected!, message.id, message.content);
  };
  const denial = {
    kind: 'file_edit_batch@1',
    leaderExecutionId: leaderId,
    digest: 'a'.repeat(64),
    code: 'approval_denied',
  };
  const companion = fact('companion', 'failed', 'Original companion receipt', denial);
  expect(companion).toMatchObject({ status: 'not_executed', settled: true, text: '' });
  expect(companion.approval).toBeUndefined();
  const wrong = fact(
    'other',
    'failed',
    'Approval for the file edit batch was denied. This edit was not applied.',
    {},
  );
  expect(wrong.status).toBe('failed');
  expect(fact('unknown', 'outcome_unknown', 'Unknown effect', denial).status).toBe('unknown');
  expect(
    fact('conflict', 'failed', 'Conflict', { ...denial, code: 'file_baseline_conflict' }).status,
  ).toBe('failed');
  const { code: _code, ...applied } = denial;
  const edits = [
    fact(leaderId, 'succeeded', 'Original leader receipt', {}, { dispatched: true }),
    ...['edit-2', 'edit-3'].map((id) =>
      fact(id, 'succeeded', 'Original companion receipt', applied, { dispatched: false }),
    ),
  ];
  expect(edits.slice(1).map((row) => row.dispatchCommitted)).toEqual([false, false]);
  expect(
    fact(
      'wrong-leader',
      'succeeded',
      'Original receipt',
      { ...applied, leaderExecutionId: 'wrong-leader' },
      { dispatched: false },
    ).fileEditBatchAppliedMember,
  ).toBeUndefined();

  const leader = fact(
    leaderId,
    'failed',
    'approval_denied',
    { code: 'approval_denied' },
    {
      dispatched: false,
      human: {
        interactionId: 'batch-card',
        state: 'answered',
        revision: '1',
        acceptedDecisionRevision: null,
        accepted: false,
        decision: 'deny',
      },
    },
  );
  const f = fixture();
  try {
    await act(async () =>
      f.root.render(
        <>
          {[leader, companion].map((row) => (
            <ToolActivity
              key={row.id}
              messages={[row]}
              onToggle={() => {}}
              renderChildren={() => null}
              expanded
              inTrace
              directTraceDetails
            />
          ))}
        </>,
      ),
    );
    expect([...f.host.querySelectorAll('.tool-approval')].map((node) => node.textContent)).toEqual([
      '人工审批已拒绝',
    ]);
    expect(f.host.querySelector('[data-status="error"], [aria-label="工具异常详情"]')).toBeNull();
    expect(f.host.textContent).not.toMatch(/未执行|Original companion receipt/);
    await act(async () =>
      f.root.render(
        <>
          {edits.map((row) => (
            <ToolActivity
              key={row.id}
              messages={[row]}
              onToggle={() => {}}
              renderChildren={() => null}
              inTrace
            />
          ))}
        </>,
      ),
    );
    expect(
      [...f.host.querySelectorAll('.tool-edit-heading .tool-label')].map(
        (node) => node.textContent,
      ),
    ).toEqual(['已编辑', '已编辑', '已编辑']);
  } finally {
    await f.close();
  }
});

const mcpLoginDefinitionId = `mcp.server.${'a'.repeat(32)}`;

async function mcpLoginToolReceipt(
  choice: 'login' | 'later',
  loginStatus: 'succeeded' | 'outcome_unknown',
  confirmedRejection = false,
) {
  const originalTool = {
    kind: 'tool',
    sessionId: 'session',
    originStoreId: 'store',
    definitionId: mcpLoginDefinitionId,
    definitionVersion: 'v',
  } as const;
  const receipt = await requestMcpProviderAction(
    {
      serverId: 'server',
      serverName: 'Server',
      code: 'mcp_oauth_reauth_required',
      login: async () => ({ status: loginStatus, commandId: 'login', executionId: 'login-job' }),
      ...(confirmedRejection
        ? {
            rejection: {
              httpStatus: 401,
              rpcMethod: 'tools/call',
              requestId: 'original-rpc',
              serverId: 'server',
              originalStoreId: originalTool.originStoreId,
              sessionId: originalTool.sessionId,
              connectionExecutionId: 'connection',
              configDigest: 'b'.repeat(64),
            },
          }
        : {}),
    },
    {
      executionId: 'mcp',
      sessionId: originalTool.sessionId,
      getExecution: async () => originalTool,
      requestInteraction: async () => ({ action: choice }),
    } as unknown as ToolContext,
  );
  const status = confirmedRejection ? 'failed' : 'outcome_unknown';
  expect(receipt.outcome).toBe(status);
  const mcpLogin = nativeMcpToolLoginReceipt(
    { ...originalTool, status },
    receipt.content,
    receipt.details as Record<string, unknown>,
  );
  return desktopToolMessage(
    { ...originalTool, status, target: undefined, mcpLogin },
    'mcp',
    receipt.content,
  );
}

test('a single MCP tool row shows auth progress and does not claim the original call succeeded', async () => {
  const f = fixture();
  try {
    const base = desktopToolMessage(
      {
        definitionId: mcpLoginDefinitionId,
        definitionVersion: 'v',
        status: 'running',
        target: undefined,
      },
      'mcp',
      '',
    );
    for (const [state, text] of [
      ['required', '等待登录'],
      ['preparing', '准备登录'],
      ['approval', '等待授权审批'],
      ['authorizing', '正在授权'],
    ] as const) {
      await act(async () =>
        f.root.render(<NativeToolMessage message={{ ...base, mcpLogin: state }} />),
      );
      expect(f.host.textContent).toContain(text);
      expect(f.host.querySelector('.conversation-trace-trigger')).toBeNull();
    }

    const result = await mcpLoginToolReceipt('login', 'succeeded', true);
    await act(async () => f.root.render(<NativeToolMessage message={result} />));
    expect(f.host.textContent).toContain('已登录 · 工具未执行');
    expect(f.host.textContent).not.toContain('等待登录');
    expect(f.host.textContent).not.toContain('provider_auth_required');
    expect(f.host.querySelector('[data-status="error"]')).toBeNull();
    expect(result.status).toBe('failed');
    await act(async () =>
      f.root.render(
        <NativeToolMessage
          message={{ ...result, mcpLogin: 'failed', mcpLoginFailure: '授权超时' }}
        />,
      ),
    );
    expect(f.host.textContent).toContain('登录失败 · 授权超时');
    expect(f.host.textContent).not.toContain('provider_auth_required');
    expect(f.host.querySelector('[data-status="error"]')).toBeNull();
    const skipped = await mcpLoginToolReceipt('later', 'succeeded', true);
    await act(async () => f.root.render(<NativeToolMessage message={skipped} />));
    expect(f.host.textContent).toContain('未登录 · 工具未执行');
  } finally {
    await f.close();
  }
});

test.each([
  ['successful login', 'login', 'succeeded', '已登录', 'MCP 登录成功', 'completed'],
  ['skipped login', 'later', 'succeeded', '未登录', 'MCP 登录已跳过', 'completed'],
  [
    'unknown login',
    'login',
    'outcome_unknown',
    '授权结果待确认',
    'MCP 登录结果待确认',
    'completed',
  ],
  ['parallel approval', 'login', 'succeeded', '已登录', '等待审批', 'waiting'],
] as const)('an unknown MCP call keeps its outcome with %s', async (_scenario, choice, loginStatus, loginLabel, traceLabel, turnStatus) => {
  const f = fixture();
  try {
    const result = await mcpLoginToolReceipt(choice, loginStatus);
    expect(result.status).toBe('unknown');
    const unknownCall = '原调用结果待确认';
    const rowLabel = `${loginLabel} · ${unknownCall}`;
    await act(async () => f.root.render(<NativeToolMessage message={result} />));
    const singleRow = f.host.textContent;

    const messages = [{ ...result, turnId: 'mcp-auth' }];
    if (turnStatus === 'waiting') {
      const sibling = desktopToolMessage(
        {
          definitionId: 'files.read',
          definitionVersion: '1',
          status: 'planned',
          target: 'example.txt',
          authorization: {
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
        },
        'awaiting',
        '',
      );
      messages.push({ ...sibling, turnId: 'mcp-auth' });
    }
    await act(async () =>
      f.root.render(
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={messages}
          saveReading={() => {}}
          turnActivity={{ turnId: 'mcp-auth', status: turnStatus }}
          initialReading={{ top: 0, follow: false, expanded: { 'turn:mcp-auth:complete': true } }}
          renderToolActivity={(group, controls) =>
            renderNativeToolGroup(group, controls, {
              tools: [],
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
    const trace = f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger');
    if (turnStatus === 'waiting') {
      expect(trace?.getAttribute('aria-expanded')).toBe('false');
      expect(trace?.textContent).toBe(`${traceLabel} · ${unknownCall}`);
      await act(async () => trace?.click());
      expect(trace?.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.querySelector('.conversation-trace-steps')?.textContent).toContain(rowLabel);
    } else {
      expect(trace).toBeNull();
      const row = f.host.querySelector<HTMLButtonElement>(
        '[data-direct-trace-tool] button.tool-activity-summary',
      );
      expect(row?.textContent).toContain(rowLabel);
      expect(row?.getAttribute('aria-expanded')).toBe('false');
      await act(async () => row?.click());
      expect(row?.getAttribute('aria-expanded')).toBe('true');
    }
    expect(f.host.textContent).not.toContain('工具未执行');
    expect(singleRow).toContain(rowLabel);
    expect(singleRow).not.toContain('工具未执行');
  } finally {
    await f.close();
  }
});

test('MCP discovery rows and successful text output stay in their own tool cards', async () => {
  const f = fixture();
  try {
    const search = desktopToolMessage(
      {
        definitionId: 'mcp.tools.search',
        definitionVersion: '1',
        status: 'succeeded',
        target: 'example',
        mcpSearch: {
          items: [
            { name: 'lookup', server: 'Test Server', description: 'Find example entries' },
            { name: 'read_entry', server: 'Test Server' },
          ],
          incomplete: false,
        },
      },
      'search',
      '{"definitionId":"hidden","inputSchema":{}}',
    );
    const result = desktopToolMessage(
      {
        definitionId: `mcp.server.${'a'.repeat(32)}`,
        definitionVersion: 'v',
        status: 'succeeded',
        target: undefined,
      },
      'result',
      '[{"type":"text","text":"owned-callback-result-911"}]',
    );
    await act(async () =>
      f.root.render(
        <>
          {[search, result].map((message) => (
            <ToolActivity
              key={message.id}
              messages={[message]}
              expanded
              onToggle={() => {}}
              renderChildren={() => null}
            />
          ))}
        </>,
      ),
    );
    const rows = [...f.host.querySelectorAll('[aria-label="MCP 工具搜索结果"] > li')];
    expect(rows.map((row) => row.textContent)).toEqual([
      'lookup · Test ServerFind example entries',
      'read_entry · Test Server',
    ]);
    expect(f.host.querySelector('pre.tool-detail')?.textContent).toBe('owned-callback-result-911');
    expect(f.host.textContent).not.toMatch(/inputSchema|definitionId|本次调用未重试/);
  } finally {
    await f.close();
  }
});
