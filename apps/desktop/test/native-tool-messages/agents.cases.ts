import { expect, test } from 'bun:test';
import type { AgentClient, Execution, Run } from '@kite-ai/client';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { nativeToolMessageFact } from '../../electron/tool-message-fact';
import {
  desktopToolMessage,
  groupNativeToolMessages,
  NativeToolPresentation,
  nativeToolPresentationKey,
} from '../../src/native-tool-messages';
import { fixture } from './fixture';

export function registerAgentsTests() {
  test('Git worktree titles distinguish verified create, observe and list through the Main reader', async () => {
    const f = fixture();
    f.client.getRun = async () =>
      ({
        id: 'worktree-run',
        sessionId: 's',
        originStoreId: 'store',
        configuration: {
          tools: [{ id: 'git.worktree', version: '1', extensionId: 'builtin.shell' }],
        },
      }) as unknown as Run;
    const cases = [
      ['create', 'create', '创建 Git 工作树'],
      ['observe', 'observe', '读取工作树操作记录'],
      ['list', 'list', '列出 Git 工作树'],
      ['mismatch', 'observe', 'Git 工作树'],
    ] as const;
    for (const [id, action] of cases) {
      f.add(id, 'succeeded', 'worktree-run', 'git.worktree');
      const execution = f.executions.get(`execution-${id}`)!;
      execution.toolInput = { action };
      execution.result = {
        outcome: 'succeeded',
        content: `original-${id}`,
        details: { action: id },
      };
    }
    const page = await f.list(cases.map(([id]) => id));
    expect(page.entries).toHaveLength(4);
    for (const [index, [id, , title]] of cases.entries()) {
      const message = desktopToolMessage(page.entries[index]!, id, `original-${id}`);
      expect(message.title).toBe(title);
      expect(message.text).toBe(
        {
          create: '已创建工作树。',
          observe: '已读取操作记录。',
          list: '',
          mismatch: 'original-mismatch',
        }[id],
      );
    }
  });

  test('verified Worktree cards show readable bounded summaries without leaking receipt internals', async () => {
    const f = fixture();
    f.client.getRun = async () =>
      ({
        id: 'worktree-run',
        sessionId: 's',
        originStoreId: 'store',
        configuration: {
          tools: [{ id: 'git.worktree', version: '1', extensionId: 'builtin.shell' }],
        },
      }) as unknown as Run;
    const creation = { action: 'create', path: '/fixture/new', branch: null, head: '1'.repeat(40) };
    const cases = {
      create: creation,
      list: {
        action: 'list',
        worktrees: Array.from({ length: 8 }, (_, n) => ({ path: `/fixture/tree-${n}` })),
      },
      observe: {
        action: 'observe',
        original_result: { outcome: 'succeeded', details: creation },
      },
      mismatch: { action: 'create', path: '/fixture/do-not-show' },
      entered: {
        ...creation,
        cwdChanged: true,
        executionRoot: { effectiveRootUri: 'file:///fixture/new' },
      },
      wrongRoot: {
        ...creation,
        cwdChanged: true,
        executionRoot: { effectiveRootUri: 'file:///fixture/other' },
      },
      partial: { ...creation, cwdChanged: false, activationStatus: 'unconfirmed' },
    };
    for (const [id, details] of Object.entries(cases)) {
      f.add(id, 'succeeded', 'worktree-run', 'git.worktree');
      const row = f.executions.get(`execution-${id}`)!;
      row.toolInput = { action: id === 'mismatch' ? 'list' : details.action };
      const content = JSON.stringify(details);
      f.messages.get(id)!.content = content;
      row.result = { outcome: 'succeeded', content, details };
    }
    const page = await f.list(Object.keys(cases));
    const messages = page.entries.map((fact, index) =>
      desktopToolMessage(fact, fact.messageId, JSON.stringify(Object.values(cases)[index])),
    );
    expect(messages[0]?.text).toContain('目录：/fixture/new');
    expect(messages[0]?.text).toContain('分支：未附着（detached HEAD）');
    expect(messages[0]?.text).toContain('提交：111111111111');
    expect(messages[1]?.text).toContain('共 8 个工作树');
    expect(messages[1]?.text).toContain('另有 2 个工作树');
    expect(messages[1]?.text).not.toContain('/fixture/tree-6');
    expect(messages[2]?.text).toContain('原操作：创建 Git 工作树（成功）');
    expect(messages[2]?.text).toContain('目录：/fixture/new');
    expect(messages[3]?.text).toBe('');
    expect(page.entries[4]?.worktreeSummary?.entered).toBe(true);
    expect(messages[4]?.text).toContain('已创建并进入工作树。');
    expect(page.entries[5]?.worktreeSummary?.entered).toBeUndefined();
    expect(messages[6]?.text).toContain('工作树已创建，但尚未确认进入。');
    for (const message of messages) expect(message.text).not.toContain('{"action"');
  });

  test('Git worktree failure details require exact builtin registration and preserve cause, effects and original text', async () => {
    const f = fixture();
    const run = {
      id: 'worktree-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: {
        tools: [{ id: 'git.worktree', version: '1', extensionId: 'builtin.shell' }],
      },
    } as unknown as Run;
    let runReads = 0;
    f.client.getRun = async () => {
      runReads++;
      return run;
    };
    const cases = [
      {
        id: 'spawn',
        details: {
          code: 'git_process_start_failed',
          mutation: 'not_started',
          failure: { category: 'process_start', errno: 'EPERM' },
        },
        text: 'Git 进程启动失败',
      },
      {
        id: 'filesystem',
        details: {
          code: 'git_permission_denied',
          mutation: 'not_started',
          failure: { category: 'permission_denied', errno: 'EACCES' },
        },
        text: 'Git 工作树权限拒绝（文件系统）',
      },
      {
        id: 'command',
        details: {
          code: 'git_operation_failed',
          mutation: 'partial',
          failure: { category: 'git_command', exitCode: 128 },
        },
        text: '退出码 128',
      },
      {
        id: 'cleanup',
        details: {
          code: 'worktree_output_cleanup_unconfirmed',
          mutation: 'partial',
          failure: { category: 'process_start', errno: 'EPERM', cleanupUnconfirmed: true },
        },
        text: '清理尚未确认',
      },
      {
        id: 'policy',
        details: { code: 'permission_denied', adapterAttempted: false, dispatchCommitted: false },
        text: '当前权限策略未批准',
      },
      {
        id: 'old',
        details: { code: 'git_operation_failed', mutation: 'not_started' },
        text: '旧记录未提供失败分类',
      },
      {
        id: 'malformed',
        details: {
          code: 'git_operation_failed',
          mutation: 'not_started',
          failure: { category: 'git_command', exitCode: 0 },
        },
        text: undefined,
      },
    ];
    for (const item of cases) {
      f.add(item.id, 'failed', 'worktree-run', 'git.worktree');
      const execution = f.executions.get(`execution-${item.id}`)!;
      execution.result = {
        outcome: 'failed',
        content: `original-${item.id}`,
        details: JSON.parse(JSON.stringify(item.details)),
      };
    }
    const before = structuredClone([...f.executions.values()]);
    const page = await f.list(cases.map((item) => item.id));
    expect(runReads).toBe(1);
    for (const [index, item] of cases.entries()) {
      const message = desktopToolMessage(page.entries[index]!, item.id, `original-${item.id}`);
      expect(message.text).toBe(`original-${item.id}`);
      expect(message.status).toBe('failed');
      if (item.text) expect(message.toolResult?.stderr).toContain(item.text);
      else expect(message.toolResult).toBeUndefined();
      if (item.id === 'spawn') expect(message.toolResult?.stderr).not.toContain('扩大');
      if (item.id === 'command' || item.id === 'cleanup')
        expect(message.toolResult?.stderr).toContain('已发生部分变更');
    }
    expect([...f.executions.values()]).toEqual(before);
    f.client.getRun = async () => {
      throw Error('run_metadata_unavailable');
    };
    expect((await f.list(['spawn'])).entries[0]?.worktreeFailure).toBeUndefined();
    f.client.getRun = async () =>
      ({
        ...run,
        configuration: { tools: [{ id: 'git.worktree', version: '1', extensionId: 'custom' }] },
      }) as unknown as Run;
    expect((await f.list(['spawn'])).entries[0]?.worktreeFailure).toBeUndefined();
    f.client.getRun = async () => run;
    const original = f.executions.get('execution-spawn')!;
    for (const failure of [
      { category: 'future' },
      { category: 'process_start', errno: 'SECRET' },
      { category: 'process_start', cleanupUnconfirmed: false },
      { category: 'process_start', extra: true },
      { category: { toString: null, valueOf: null } },
    ]) {
      original.result = {
        outcome: 'failed',
        content: 'original-spawn',
        details: { failure: JSON.parse(JSON.stringify(failure)) },
      };
      expect((await f.list(['spawn'])).entries[0]?.worktreeFailure).toBeUndefined();
    }
    original.result = {
      outcome: 'outcome_unknown',
      content: 'original-spawn',
      details: { mutation: 'not_started', failure: { category: 'process_start', errno: 'EPERM' } },
    };
    original.status = 'outcome_unknown';
    const unknown = desktopToolMessage(
      (await f.list(['spawn'])).entries[0]!,
      'spawn',
      'original-spawn',
    );
    expect(unknown.status).toBe('unknown');
    expect(unknown.toolResult?.stderr).toContain('变更结果仍未确认');
    expect(unknown.toolResult?.stderr).not.toContain('尚未开始');
    original.status = 'failed';
    original.result = {
      outcome: 'failed',
      content: 'original-spawn',
      details: {
        mutation: { toString: null, valueOf: null },
        failure: { category: 'process_start', errno: 'EPERM' },
      },
    };
    expect((await f.list(['spawn'])).entries[0]?.worktreeFailure?.mutation).toBe('unknown');
    original.status = 'failed';
    for (const mutation of ['partial', 'unknown', 'completed'] as const) {
      original.result = {
        outcome: 'failed',
        content: 'original-spawn',
        details: {
          code: 'permission_denied',
          adapterAttempted: false,
          dispatchCommitted: false,
          mutation,
        },
      };
      const fact = (await f.list(['spawn'])).entries[0]!;
      expect(fact.worktreeFailure?.mutation).toBe(mutation);
      expect(desktopToolMessage(fact, 'spawn', 'original-spawn').toolResult?.stderr).not.toContain(
        '尚未开始',
      );
    }
    original.definitionVersion = 'future';
    original.result = { ...original.result!, outcome: 'failed' };
    expect((await f.list(['spawn'])).entries[0]?.worktreeFailure).toBeUndefined();
  });

  test('a missing-file read keeps its original successful receipt and exact builtin registration through the Main reader and reopen', async () => {
    const f = fixture();
    f.add('absent', 'succeeded', 'absent', 'files.read');
    const path = 'absent.txt';
    const content = `File does not exist: ${JSON.stringify(path)}.`;
    const receipt = { ...f.messages.get('absent')!, content };
    f.messages.set(receipt.id, receipt);
    const execution = {
      ...f.executions.get('execution-absent')!,
      definitionVersion: '5',
      toolInput: { path },
      result: { outcome: 'succeeded', content, details: { path, exists: false } },
    };
    f.executions.set(execution.id, execution);
    const run = {
      id: 'absent',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'files.read', version: '5', extensionId: 'builtin.files' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    const before = structuredClone(execution);
    for (let reopen = 0; reopen < 2; reopen++) {
      const page = await f.list(['absent']);
      expect(page.entries).toHaveLength(1);
      const fact = page.entries[0]!;
      expect(fact.fileMissing).toBe(true);
      const display = desktopToolMessage(fact, 'tool:absent', content);
      expect(display.status).toBe('completed');
      expect(display.fileMissing).toBe(true);
      expect(display.text).toBe(content);
    }
    for (const invalid of [
      { run: undefined },
      { run: { ...run, originStoreId: 'other' } },
      {
        run: {
          ...run,
          configuration: { tools: [{ id: 'files.read', version: '5', extensionId: 'fixture' }] },
        },
      },
      { execution: { ...execution, definitionVersion: 'future' } },
      {
        execution: {
          ...execution,
          status: 'failed',
          result: { ...execution.result, outcome: 'failed' },
        },
      },
      {
        execution: {
          ...execution,
          result: { ...execution.result, details: { path, exists: false, baseline: {} } },
        },
      },
      {
        execution: {
          ...execution,
          result: { ...execution.result, details: { path: 'other.txt', exists: false } },
        },
      },
    ]) {
      const input = { execution, run, ...invalid };
      expect(
        nativeToolMessageFact({
          ...input,
          execution: input.execution as Execution,
          message: receipt,
          messages: f.messages.values(),
          sessionId: 's',
        })?.fileMissing,
      ).toBeUndefined();
    }
    expect(execution).toEqual(before);
  });

  test('the Main reader reports file creation only for a verified new file receipt', async () => {
    const f = fixture();
    const path = 'new.txt';
    f.add('write', 'succeeded', 'write', 'files.write');
    const original = f.executions.get('execution-write')!;
    const receipt = f.messages.get('write')!;
    const change = { version: 1, path, before: null };
    f.messages.get('call-write')!.toolCalls![0]!.arguments = JSON.stringify({ path });
    const execution: Execution = {
      ...original,
      definitionVersion: '3',
      toolInput: { path },
      result: { outcome: 'succeeded', content: receipt.content, details: { fileChange: change } },
    };
    f.executions.set(execution.id, execution);
    const run = {
      id: 'write',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'files.write', version: '3', extensionId: 'builtin.files' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    const fact = (await f.list(['write'])).entries[0]!;
    expect(fact.fileCreated).toBe(true);
    expect(desktopToolMessage(fact, receipt.id, receipt.content).fileCreated).toBe(true);
    f.executions.set(execution.id, {
      ...execution,
      result: {
        outcome: 'succeeded',
        content: receipt.content,
        details: { fileChange: { ...change, before: {} } },
      },
    });
    expect((await f.list(['write'])).entries[0]?.fileCreated).toBeUndefined();
    f.executions.set(execution.id, execution);
    f.client.getRun = async () => ({ ...run, originStoreId: 'foreign' });
    expect((await f.list(['write'])).entries[0]?.fileCreated).toBeUndefined();
    f.client.getRun = async () => {
      throw Error('optional_run_unavailable');
    };
    expect((await f.list(['write'])).entries[0]).toMatchObject({ status: 'succeeded' });
  });

  test('a verified spawn receipt identifies its exact wait carrier before the directory arrives', async () => {
    const f = fixture();
    f.add('spawn', 'succeeded', 'spawn-run', 'task.spawn');
    const message = f.messages.get('spawn')!;
    const execution = f.executions.get('execution-spawn')!;
    const run = {
      id: 'spawn-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'task.spawn', version: '1', extensionId: 'builtin.task' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    execution.toolCallId = message.toolCallId;
    const read = async () => (await f.list([message.id])).entries[0];
    for (const state of ['queued', 'running']) {
      const details = { accepted: true, state, agent_id: 'child', work_ref: 'aw_sam9iLTI' };
      message.content = JSON.stringify(details);
      execution.result = { outcome: 'succeeded', content: message.content, details };
      execution.agentSpawnDisplay = { dispatchId: 'job-2', childSessionId: 'child', iconSlot: 0 };
      expect(await read()).toMatchObject({
        agentSpawnDispatchId: 'job-2',
        agentSpawnIcon: { identity: JSON.stringify(['store', 'child']), slot: 0 },
      });
      execution.agentSpawnDisplay.childSessionId = 'other';
      expect((await read())?.agentSpawnIcon).toBeUndefined();
      execution.agentSpawnDisplay.childSessionId = 'child';
      execution.agentSpawnDisplay.dispatchId = 'job-3';
      expect((await read())?.agentSpawnIcon).toBeUndefined();
      execution.result = {
        outcome: 'succeeded',
        content: message.content,
        details: { ...details, work_ref: 'aw_sam9iLTM' },
      };
      expect((await read())?.agentSpawnDispatchId).toBeUndefined();
    }
  });

  test('only the original builtin receipt verifies a creation stopped before startup', async () => {
    const f = fixture();
    f.add('stopped-spawn', 'cancelled', 'spawn-run', 'task.spawn');
    const message = f.messages.get('stopped-spawn')!;
    const execution = f.executions.get('execution-stopped-spawn')!;
    const run = {
      id: 'spawn-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'task.spawn', version: '1', extensionId: 'builtin.task' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    execution.toolCallId = message.toolCallId;
    execution.toolInput = { taskName: '  \u202e回滚方案 ', prompt: '检查回滚案。' };
    const receipt = {
      accepted: true,
      error: {
        code: 'operation_cancelled',
        message: 'The Agent assignment was accepted and stopped before the child started.',
        next_action: 'none',
      },
    };
    message.content = JSON.stringify(receipt);
    const result = {
      outcome: 'cancelled',
      content: message.content,
      details: { ...receipt, diagnostic: { code: 'agent_start_cancelled_after_admission' } },
    };
    execution.result = result;
    const read = async () => (await f.list([message.id])).entries[0]!;
    const fact = await read();
    expect(fact.agentSpawnCancelledBeforeStart).toEqual({ name: '回滚方案' });
    expect(fact.agentSpawnDispatchId).toBeUndefined();
    expect(fact.agentDispatchAcceptanceUnknown).toBeUndefined();
    expect(desktopToolMessage(fact, message.id, message.content)).toMatchObject({
      title: '创建「回滚方案」· 启动前已停止',
      status: 'cancelled',
      text: '',
    });
    execution.toolInput = { prompt: '检查回滚案。' };
    expect(desktopToolMessage(await read(), message.id, message.content).title).toBe(
      '创建子 Agent · 启动前已停止',
    );

    execution.result = { ...result, details: receipt };
    expect((await read()).agentSpawnCancelledBeforeStart).toBeUndefined();
    message.content = JSON.stringify({ ...receipt, accepted: false });
    execution.result = { ...result, content: message.content };
    expect((await read()).agentSpawnCancelledBeforeStart).toBeUndefined();
    message.content = result.content;
    execution.result = result;
    f.client.getRun = async () => ({ ...run, originStoreId: 'foreign' });
    expect((await read()).agentSpawnCancelledBeforeStart).toBeUndefined();
    f.client.getRun = async () => run;
    execution.toolCallId = 'other-call';
    expect((await read()).agentSpawnCancelledBeforeStart).toBeUndefined();
  });

  test('only the exact undispatched builtin creation receipt names a malformed assignment as unstarted', async () => {
    const f = fixture();
    f.add('spawn-rejected', 'failed', 'spawn-run', 'task.spawn');
    const message = f.messages.get('spawn-rejected')!;
    const originalCall = f.messages.get('call-spawn-rejected')!;
    const execution = f.executions.get('execution-spawn-rejected')!;
    const input = {
      task_name: '  \u202e回滚方案 ',
      parameters: { message: '可读任务指令不能从错误中泄露。' },
    };
    const run = {
      id: 'spawn-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'task.spawn', version: '1', extensionId: 'builtin.task' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    message.content = 'invalid_tool_arguments';
    execution.toolCallId = message.toolCallId;
    execution.toolInput = input;
    execution.authorization = { dispatched: false };
    originalCall.toolCalls![0]!.arguments = JSON.stringify(input);
    const read = async () => (await f.list([message.id])).entries[0];
    for (const schemaError of [
      "#/required: must have required property 'message'",
      'The required message field belongs at the top level. Move it out of parameters and omit the parameters object.',
    ]) {
      execution.result = {
        outcome: 'failed',
        content: message.content,
        details: { code: message.content, schemaError },
      };
      const fact = (await read())!;
      expect(fact.agentSpawnInputRejected).toEqual({ reason: 'nested_message', name: '回滚方案' });
      expect(fact.agentSpawnDispatchId).toBeUndefined();
      expect(desktopToolMessage(fact, message.id, message.content)).toMatchObject({
        title: '创建「回滚方案」· 未启动',
        status: 'failed',
        text: '',
      });
    }
    originalCall.toolCalls![0]!.arguments = JSON.stringify({ ...input, task_name: '其他任务' });
    expect((await read())?.agentSpawnInputRejected).toBeUndefined();
    f.messages.delete(originalCall.id);
    expect((await read())?.agentSpawnInputRejected?.name).toBe('回滚方案');
    execution.toolInput = { parameters: { message: '指令' } };
    const unnamed = (await read())!;
    expect(unnamed.agentSpawnInputRejected).toEqual({ reason: 'nested_message' });
    expect(desktopToolMessage(unnamed, message.id, message.content).title).toBe(
      '创建子 Agent · 未启动',
    );
    execution.toolInput = { ...input, message: '已有顶层内容' };
    expect((await read())?.agentSpawnInputRejected).toBeUndefined();
    execution.toolInput = input;
    execution.authorization = { dispatched: true };
    const dispatched = (await read())!;
    expect(dispatched.agentSpawnInputRejected).toBeUndefined();
    expect(desktopToolMessage(dispatched, message.id, message.content)).toMatchObject({
      title: '创建子 Agent',
      status: 'failed',
      text: message.content,
    });
    execution.authorization = { dispatched: false };
    f.client.getRun = async () => ({ ...run, originStoreId: 'foreign' });
    expect((await read())?.agentSpawnInputRejected).toBeUndefined();
    f.client.getRun = async () => run;
    execution.result = {
      outcome: 'failed',
      content: message.content,
      details: { code: message.content, schemaError: '#/required: other field missing' },
    };
    expect((await read())?.agentSpawnInputRejected).toBeUndefined();
  });

  test('child control projects the original steering, new work or stop receipt and resolves only an owned child name', async () => {
    const f = fixture();
    let parent = 's';
    let childReads = 0;
    f.client.getSessionState = async (id) => {
      childReads++;
      return {
        storeId: 'store',
        session: {
          id,
          title: '退款状态链路',
          parentSessionId: parent,
          rootSessionId: 's',
          workspaceId: 'w',
          deletedAt: null,
        },
      } as Awaited<ReturnType<AgentClient['getSessionState']>>;
    };
    const instruction = '请补查 3.8 日志。\n原来的 3.7 结论分开写。';
    for (const [id, definitionId, receipt, projected] of [
      [
        'steer',
        'task.follow_up',
        { mode: 'steer', state: 'running' },
        { kind: 'follow_up', mode: 'steer', state: 'running' },
      ],
      [
        'waiting',
        'task.follow_up',
        { mode: 'steer', state: 'waiting' },
        { kind: 'follow_up', mode: 'steer', state: 'waiting' },
      ],
      [
        'queued',
        'task.follow_up',
        { mode: 'steer', state: 'queued' },
        { kind: 'follow_up', mode: 'steer', state: 'queued' },
      ],
      [
        'continue',
        'task.follow_up',
        { mode: 'new_turn', state: 'running' },
        { kind: 'follow_up', mode: 'new_turn', state: 'running' },
      ],
      [
        'continue-historical',
        'task.follow_up',
        { mode: 'new_turn', state: 'queued' },
        { kind: 'follow_up', mode: 'new_turn', state: 'queued' },
      ],
      [
        'stop',
        'task.interrupt',
        { outcome: 'cancel_requested', state: 'running' },
        { kind: 'interrupt', outcome: 'cancel_requested', state: 'running' },
      ],
      [
        'stop-waiting',
        'task.interrupt',
        { outcome: 'cancel_requested', state: 'waiting' },
        { kind: 'interrupt', outcome: 'cancel_requested', state: 'waiting' },
      ],
      [
        'idle',
        'task.interrupt',
        { outcome: 'idle', state: 'idle' },
        { kind: 'interrupt', outcome: 'idle', state: 'idle' },
      ],
    ] as const) {
      const runId = `${id}-run`;
      f.add(id, 'succeeded', runId, definitionId);
      f.messages.delete(`call-${id}`);
      const message = f.messages.get(id)!;
      const execution = f.executions.get(message.sourceIds![0]!)!;
      const run = {
        id: runId,
        sessionId: 's',
        originStoreId: 'store',
        configuration: { tools: [{ id: definitionId, version: '1', extensionId: 'builtin.task' }] },
      } as unknown as Run;
      f.client.getRun = async () => run;
      const details = {
        accepted: true,
        agent_id: 'child',
        target: 'a5',
        work_ref: 'aw_sam9iLTI',
        ...receipt,
      };
      message.content = JSON.stringify(details);
      Object.assign(execution, {
        rootSessionId: 's',
        toolCallId: message.toolCallId,
        toolInput:
          definitionId === 'task.follow_up'
            ? { agentId: 'a5', content: instruction }
            : { agentId: 'a5' },
        result: { outcome: 'succeeded', content: message.content, details },
      });
      const fact = (await f.list([id])).entries[0]!;
      expect(fact.agentControl).toEqual({
        ...projected,
        childSessionId: 'child',
        dispatchId: 'job-2',
        target: 'a5',
        name: '退款状态链路',
      });
      if (definitionId === 'task.follow_up')
        expect(fact.agentMessageBody).toEqual({ text: instruction, truncated: false });
      parent = 'other';
      expect((await f.list([id])).entries[0]?.agentControl).not.toHaveProperty('name');
      parent = 's';
      const priorReads = childReads;
      execution.toolInput = { agentId: 'a6', content: instruction };
      expect((await f.list([id])).entries[0]?.agentControl).toBeUndefined();
      expect(childReads).toBe(priorReads);
    }
  });

  test('a saved Agent directory keeps its exact original Tool output', async () => {
    const f = fixture();
    f.add('list', 'succeeded', 'list-run', 'task.list');
    const message = f.messages.get('list')!;
    const execution = f.executions.get(message.sourceIds![0]!)!;
    const run = {
      id: 'list-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'task.list', version: '1', extensionId: 'builtin.task' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    const details = {
      next_cursor: null,
      items: [
        {
          target: 'a5',
          task_name: '账单核对',
          state: 'idle',
          work_ref: 'aw_sam9iLTI',
          last_result_work_ref: 'aw_sam9iLTI',
          last_outcome: 'succeeded',
        },
        {
          target: 'a7',
          task_name: '账单核对',
          state: 'running',
          work_ref: 'aw_sam9iLTM',
          last_result_work_ref: 'aw_sam9iLTI',
          last_outcome: 'failed',
        },
      ],
    };
    message.content = '账单核对 [a5] — idle · succeeded\n账单核对 [a7] — running';
    Object.assign(execution, {
      toolCallId: message.toolCallId,
      result: { outcome: 'succeeded', content: message.content, details },
    });
    const fact = (await f.list(['list'])).entries[0]!;
    expect(fact.agentControl).toBeUndefined();
    expect(desktopToolMessage(fact, message.id, message.content)).toMatchObject({
      toolName: 'list_agents',
      title: '列出子 Agent',
      text: message.content,
    });
  });

  test('unknown Agent dispatch acceptance comes only from the exact saved builtin receipt', async () => {
    const f = fixture();
    for (const [definitionId, title] of [
      ['task.spawn', '创建子 Agent'],
      ['task.follow_up', '向子 Agent 发送消息'],
    ] as const) {
      const runId = `${definitionId}-run`;
      f.add(definitionId, 'failed', runId, definitionId);
      const message = f.messages.get(definitionId)!;
      const execution = f.executions.get(message.sourceIds![0]!)!;
      const run = {
        id: runId,
        sessionId: 's',
        originStoreId: 'store',
        configuration: { tools: [{ id: definitionId, version: '1', extensionId: 'builtin.task' }] },
      } as unknown as Run;
      f.client.getRun = async () => run;
      execution.toolCallId = message.toolCallId;
      const error = {
        code: 'receipt_unverifiable',
        message: 'The original acceptance could not be verified.',
        next_action: 'inspect_original',
      };
      const setReceipt = (accepted: null | false, savedAccepted = accepted) => {
        message.content = JSON.stringify({ accepted, error });
        execution.result = {
          outcome: 'failed',
          content: message.content,
          details: { accepted: savedAccepted, error, diagnostic: { code: 'internal_fault' } },
        };
      };
      const read = async () => (await f.list([message.id])).entries[0]!;
      setReceipt(null);
      const fact = await read();
      expect(fact).toMatchObject({ status: 'failed', agentDispatchAcceptanceUnknown: true });
      expect(fact.agentSpawnDispatchId).toBeUndefined();
      expect(desktopToolMessage(fact, message.id, message.content)).toMatchObject({
        status: 'unknown',
        title: `${title} · 受理结果未知`,
      });

      setReceipt(false);
      expect((await read()).agentDispatchAcceptanceUnknown).toBeUndefined();
      setReceipt(false, null);
      expect((await read()).agentDispatchAcceptanceUnknown).toBeUndefined();
      setReceipt(null);
      execution.toolCallId = 'another-call';
      expect((await read()).agentDispatchAcceptanceUnknown).toBeUndefined();
      execution.toolCallId = message.toolCallId;
      f.client.getRun = async () => ({ ...run, originStoreId: 'another-store' });
      const unverified = await read();
      expect(unverified.agentDispatchAcceptanceUnknown).toBeUndefined();
      expect(desktopToolMessage(unverified, message.id, message.content)).toMatchObject({
        status: 'failed',
        title,
      });
    }
  });

  test('the verified Task wait exposes a readable status without its cursor', async () => {
    const f = fixture();
    const details = { events: [], next_cursor: 'opaque-cursor', reason: 'timeout' };
    const content = JSON.stringify(details);
    f.add('wait', 'succeeded', 'wait-run', 'task.events');
    f.messages.get('wait')!.content = content;
    f.executions.get('execution-wait')!.result = { outcome: 'succeeded', content, details };
    f.client.getRun = async () =>
      ({
        id: 'wait-run',
        sessionId: 's',
        originStoreId: 'store',
        configuration: {
          tools: [{ id: 'task.events', version: '1', extensionId: 'builtin.task' }],
        },
      }) as unknown as Run;
    const [fact] = (await f.list(['wait'])).entries;
    expect(fact?.agentWait).toEqual({ reason: 'timeout', events: 0 });
    expect(desktopToolMessage(fact!, 'wait', content)).toMatchObject({
      status: 'completed',
      text: '等待期间暂无新事件',
      agentWait: true,
    });
    const resumed = { reason: 'timeout', events: [], history_gap: true };
    const resumedContent = JSON.stringify(resumed);
    f.messages.get('wait')!.content = resumedContent;
    f.executions.get('execution-wait')!.result = {
      outcome: 'succeeded',
      content: resumedContent,
      details: { ...resumed, agentEventObservation: { scope: '[]', nextSeq: '71' } },
    };
    const [gap] = (await f.list(['wait'])).entries;
    expect(gap?.agentWait).toEqual({ reason: 'timeout', events: 0, historyGap: true });
    expect(desktopToolMessage(gap!, 'wait', resumedContent)).toMatchObject({
      status: 'completed',
      text: '较早的子 Agent 事件已过期，已从保留位置继续',
      agentWait: true,
    });
  });

  test('a Task wait projects the exact managed request and ordered original completions', async () => {
    const f = fixture();
    f.add('wait', 'succeeded', 'wait-run', 'task.events');
    const receipt = f.messages.get('wait')!;
    const execution = f.executions.get('execution-wait')!;
    const firstId = '01020304-0506-0708-090a-0b0c0d0e0f01';
    const secondId = 'job-2';
    const dispatchIds = [firstId, secondId];
    execution.toolCallId = receipt.toolCallId;
    execution.toolInput = { dispatchIds };
    const run = {
      id: 'wait-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'task.events', version: '1', extensionId: 'builtin.task' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    const events = [
      { kind: 'completed', work_ref: 'aw_sam9iLTI', outcome: 'succeeded', seq: '9007199254740992' },
      {
        kind: 'completed',
        work_ref: 'aw_uAQIDBAUGBwgJCgsMDQ4PAQ',
        outcome: 'failed',
        seq: '9007199254740993',
      },
    ];
    const visible = { reason: 'events', events };
    receipt.content = JSON.stringify(visible);
    execution.result = {
      outcome: 'succeeded',
      content: receipt.content,
      details: {
        ...visible,
        agentEventObservation: { scope: JSON.stringify(dispatchIds), nextSeq: events[1]!.seq },
      },
    };
    const read = async () => (await f.list([receipt.id])).entries[0]!;
    const expectedCompletions = [
      { executionId: secondId, status: 'succeeded', seq: events[0]!.seq },
      { executionId: firstId, status: 'failed', seq: events[1]!.seq },
    ];
    expect(await read()).toMatchObject({
      agentWaitDispatchIds: dispatchIds,
      agentWaitCompletions: expectedCompletions,
    });
    execution.toolInput = {};
    expect(await read()).toMatchObject({ agentWaitCompletions: expectedCompletions });
    expect((await read()).agentWaitDispatchIds).toBeUndefined();
    execution.toolInput = { dispatchIds: ['other-dispatch'] };
    expect((await read()).agentWaitCompletions).toBeUndefined();
    execution.toolInput = { dispatchIds };
    execution.toolCallId = 'different-call';
    expect((await read()).agentWaitDispatchIds).toBeUndefined();
    expect((await read()).agentWaitCompletions).toBeUndefined();
    execution.toolCallId = receipt.toolCallId;
    f.client.getRun = async () => ({ ...run, originStoreId: 'foreign' });
    expect((await read()).agentWaitDispatchIds).toBeUndefined();
    expect((await read()).agentWaitCompletions).toBeUndefined();
    f.client.getRun = async () => run;
    execution.result = {
      outcome: 'succeeded',
      content: receipt.content,
      details: { ...visible, events: [...events].reverse() },
    };
    expect((await read()).agentWaitCompletions).toBeUndefined();
    for (const status of ['failed', 'cancelled', 'outcome_unknown'] as const) {
      execution.status = status;
      receipt.content = '本次等待已结束';
      execution.result = { outcome: status, content: receipt.content };
      expect(await read()).toMatchObject({ status, agentWaitDispatchIds: dispatchIds });
      expect((await read()).agentWaitCompletions).toBeUndefined();
    }
  });

  test('a saved no-argument Task wait retains only the verified effective dispatch scope', async () => {
    const f = fixture();
    f.add('default-wait', 'succeeded', 'wait-run', 'task.events');
    const message = f.messages.get('default-wait')!;
    const execution = f.executions.get('execution-default-wait')!;
    execution.toolInput = {};
    execution.toolCallId = message.toolCallId;
    const run = {
      id: 'wait-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'task.events', version: '1', extensionId: 'builtin.task' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    const first = { work_ref: 'aw_sam9iLTE', status: 'succeeded' };
    const second = { work_ref: 'aw_sam9iLTI', status: 'running' };
    const visible = {
      reason: 'input',
      dispatches: [first, second],
      events: [{ work_ref: first.work_ref, kind: 'completed', outcome: 'succeeded', seq: '173' }],
    };
    const read = async () => (await f.list([message.id])).entries[0]!;
    function save(receipt: typeof visible, details = receipt) {
      message.content = JSON.stringify(receipt);
      execution.result = {
        outcome: 'succeeded',
        content: message.content,
        details: {
          ...details,
          agentEventObservation: { scope: '["job-1","job-2"]', nextSeq: '173' },
        },
      };
    }
    save(visible);
    expect(await read()).toMatchObject({
      agentWait: { reason: 'input', events: 1 },
      agentWaitDispatchIds: ['job-1', 'job-2'],
      agentWaitCompletions: [{ executionId: 'job-1', status: 'succeeded', seq: '173' }],
    });
    execution.toolInput = { waitMs: 0 };
    expect((await read()).agentWaitDispatchIds).toBeUndefined();
    execution.toolInput = { dispatchIds: ['job-2'] };
    expect((await read()).agentWaitDispatchIds).toEqual(['job-2']);
    execution.toolInput = {};
    save(visible, { ...visible, dispatches: [second] });
    expect((await read()).agentWaitDispatchIds).toBeUndefined();
    for (const dispatches of [
      [first, first],
      [first, { ...second, work_ref: `${second.work_ref}=` }],
      [first, { ...second, status: 'unrecognized' }],
    ]) {
      save({ ...visible, dispatches });
      const original = await read();
      expect(original.agentWaitDispatchIds).toBeUndefined();
      expect(original.agentWaitCompletions).toBeUndefined();
    }
    save(visible);
    f.client.getRun = async () => ({ ...run, sessionId: 'another-session' });
    expect((await read()).agentWaitDispatchIds).toBeUndefined();
    f.client.getRun = async () => run;
    save({ reason: 'completed', dispatches: [], events: [] });
    expect((await read()).agentWaitDispatchIds).toEqual([]);
  });

  test('only the verified builtin Task wait envelope supplies a compact failure', async () => {
    const f = fixture();
    const error = {
      code: 'invalid_cursor',
      message: 'The observation cursor is invalid or ahead.',
      next_action: 'restart_observation',
    };
    const content = JSON.stringify({ error });
    f.add('wait', 'failed', 'wait-run', 'task.events');
    f.messages.get('wait')!.content = content;
    const execution = f.executions.get('execution-wait')!;
    execution.result = {
      outcome: 'failed',
      content,
      details: { error, diagnostic: { code: 'invalid_cursor' } },
    };
    let extensionId = 'builtin.task';
    f.client.getRun = async () =>
      ({
        id: 'wait-run',
        sessionId: 's',
        originStoreId: 'store',
        configuration: { tools: [{ id: 'task.events', version: '1', extensionId }] },
      }) as unknown as Run;
    const [fact] = (await f.list(['wait'])).entries;
    expect(fact?.agentWait).toEqual({ reason: 'failed', code: 'invalid_cursor' });
    expect(desktopToolMessage(fact!, 'wait', content)).toMatchObject({
      status: 'failed',
      text: '事件游标无效，子 Agent 可继续运行。',
      agentWait: true,
    });
    extensionId = 'other.task';
    expect((await f.list(['wait'])).entries[0]?.agentWait).toBeUndefined();
    extensionId = 'builtin.task';
    execution.result = {
      outcome: 'failed',
      content,
      details: { error: { ...error, code: 'cursor_expired' } },
    };
    const [inconsistent] = (await f.list(['wait'])).entries;
    expect(inconsistent?.agentWait).toBeUndefined();
    expect(desktopToolMessage(inconsistent!, 'wait', content).text).toBe(content);
  });

  test('only an exact builtin Task message acknowledgment produces the submitted receipt wording', async () => {
    const f = fixture();
    const content = '{"accepted":true,"delivery":"queued"}';
    const successResult = {
      outcome: 'succeeded',
      content,
      details: { accepted: true, delivery: 'queued' },
    };
    const tools = [{ id: 'task.message', version: '1', extensionId: 'builtin.task' }];
    for (const id of ['mail-one', 'mail-two']) {
      f.add(id, 'succeeded', 'mail-run', 'task.message');
      f.messages.get(id)!.content = content;
      Object.assign(f.executions.get(`execution-${id}`)!, {
        toolCallId: 'repeated',
        result: successResult,
      });
    }
    const run = {
      id: 'mail-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools },
    } as unknown as Run;
    let runReads = 0;
    f.client.getRun = async () => {
      runReads++;
      return run;
    };
    const before = structuredClone([...f.executions.values()]);
    const page = await f.list(['mail-one', 'mail-two']);
    expect(runReads).toBe(1);
    expect(page.entries).toHaveLength(2);
    for (const fact of page.entries) {
      expect(fact.agentMessageAccepted).toBe(true);
      expect(desktopToolMessage(fact, fact.messageId, content)).toMatchObject({
        status: 'completed',
        toolName: 'send_agent_message',
        text: '',
        title: '发送 Agent 消息',
      });
    }
    const execution = f.executions.get('execution-mail-one')!;
    const message = f.messages.get('mail-one')!;
    const implicitParent = nativeToolMessageFact({
      execution: { ...execution, toolInput: { content: 'Status update' } },
      run,
      message,
      messages: f.messages.values(),
      sessionId: 's',
    });
    expect(implicitParent).toMatchObject({ target: 'parent', agentMessageAccepted: true });
    expect(desktopToolMessage(implicitParent!, message.id, content).title).toBe('发给主 Agent');
    const withoutVerifiedBinding = nativeToolMessageFact({
      execution: { ...execution, toolInput: { content: 'Not verified' } },
      run: { ...run, configuration: { tools: [] } },
      message,
      messages: f.messages.values(),
      sessionId: 's',
    });
    expect(withoutVerifiedBinding?.target).toBeUndefined();
    const changedResult = (patch: Record<string, unknown>) => ({
      ...execution,
      result: { ...successResult, ...patch },
    });
    for (const invalid of [
      { run: undefined },
      { run: { ...run, id: 'other-run' } },
      { run: { ...run, sessionId: 'other-session' } },
      { run: { ...run, originStoreId: 'other-store' } },
      { run: { ...run, configuration: { tools: [] } } },
      {
        run: {
          ...run,
          configuration: { tools: [{ id: 'task.message', version: '1', extensionId: 'custom' }] },
        },
      },
      {
        run: {
          ...run,
          configuration: { tools: [...tools, ...tools] },
        },
      },
      { execution: { ...execution, definitionVersion: '2' } },
      { execution: { ...execution, definitionId: 'other.message' } },
      { execution: changedResult({ details: { accepted: false, delivery: 'queued' } }) },
      { execution: changedResult({ details: { accepted: true, delivery: 'received' } }) },
      {
        execution: changedResult({
          details: { accepted: true, delivery: 'queued', error: 'unknown' },
        }),
      },
      { execution: changedResult({ extra: 'unrecognized detail' }) },
      {
        execution: changedResult({ content: 'Message sent' }),
        message: { ...message, content: 'Message sent' },
      },
      {
        execution: changedResult({ content: '{ "accepted":true,"delivery":"queued"}' }),
        message: { ...message, content: '{ "accepted":true,"delivery":"queued"}' },
      },
      ...(['failed', 'cancelled', 'outcome_unknown'] as const).map((status) => ({
        execution: { ...execution, status, result: { ...successResult, outcome: status } },
      })),
    ]) {
      const fact = nativeToolMessageFact({
        execution,
        run,
        message,
        messages: f.messages.values(),
        sessionId: 's',
        ...invalid,
      } as Parameters<typeof nativeToolMessageFact>[0]);
      expect(fact?.agentMessageAccepted).toBeUndefined();
      if (fact)
        expect(desktopToolMessage(fact, message.id, message.content).presentation).not.toBe(
          'hidden',
        );
    }
    expect([...f.executions.values()]).toEqual(before);
    expect(f.messages.get('mail-one')!.content).toBe(content);
    f.client.getRun = async () => {
      runReads++;
      throw Error('optional_original_run_unavailable');
    };
    const unavailable = await f.list(['mail-one', 'mail-two']);
    expect(runReads).toBe(2);
    expect(unavailable.entries).toHaveLength(2);
    for (const fact of unavailable.entries) {
      expect(fact.agentMessageAccepted).toBeUndefined();
      expect(desktopToolMessage(fact, fact.messageId, content)).toMatchObject({
        status: 'completed',
        text: content,
      });
      expect(desktopToolMessage(fact, fact.messageId, content).presentation).not.toBe('hidden');
    }
    f.add('absent-after-mail', 'succeeded', 'mail-run', 'files.read');
    const absent = f.executions.get('execution-absent-after-mail')!;
    absent.definitionVersion = '5';
    absent.result = { outcome: 'succeeded', content: 'File is absent', details: { exists: false } };
    f.messages.get('absent-after-mail')!.content = 'File is absent';
    await expect(f.list(['mail-one', 'absent-after-mail'])).rejects.toThrow(
      'optional_original_run_unavailable',
    );
    // A Task-only optional failure cannot satisfy the existing required Files Run read.
    expect(runReads).toBe(4);
  });

  test('Task message rows identify the exact recipient and provide the complete original body only on demand', async () => {
    const f = fixture();
    const run = {
      id: 'send-run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'task.message', version: '1', extensionId: 'builtin.task' }] },
    } as unknown as Run;
    f.client.getRun = async () => run;
    const sent = '核对重开\n' + '保留界面 🙂'.repeat(2048);
    const receipt = '{"accepted":true,"delivery":"queued"}';
    f.add('to-child', 'succeeded', run.id, 'task.message');
    f.messages.delete('call-to-child'); // Cold history may lack the Model output material.
    const execution = f.executions.get('execution-to-child')!;
    const message = f.messages.get('to-child')!;
    message.content = receipt;
    Object.assign(execution, {
      toolCallId: message.toolCallId,
      toolInput: { agentId: 'a73', content: sent },
      result: {
        outcome: 'succeeded',
        content: receipt,
        details: {
          accepted: true,
          delivery: 'queued',
          agentMessageRecipient: { name: '会话界面', seq: '73', duplicateName: true },
        },
      },
    });
    const [fact] = (await f.list([message.id])).entries;
    expect(fact).toMatchObject({
      agentMessageAccepted: true,
      agentMessageRecipient: '会话界面 #73',
      agentMessageBody: { truncated: true },
    });
    expect(fact?.agentMessageBody?.text).toStartWith('核对重开\n');
    expect(fact?.agentMessageFullBody).toBeUndefined();
    expect(desktopToolMessage(fact!, message.id, receipt)).toMatchObject({
      title: '发给「会话界面 #73」Agent · 已发送',
      text: '',
    });
    expect(
      desktopToolMessage(
        { ...fact!, target: 'parent', agentMessageRecipient: undefined },
        message.id,
        receipt,
      ),
    ).toMatchObject({ title: '发给主 Agent', text: '' });
    const request = {
      method: 'toolMessages.list',
      generation: f.scope.generation,
      viewSelection: f.scope.viewSelection,
      historyEpoch: f.scope.historyEpoch,
      readId: crypto.randomUUID(),
      messageIds: [message.id],
      includeAgentMessageBody: true,
    } as const;
    const [expanded] = (await f.manager.list({ ...request, messageIds: [message.id] })).entries;
    expect(Buffer.from(expanded!.agentMessageFullBody!, 'base64').toString('utf8')).toBe(sent);
    expect(() => decodeNativeRequest(request)).not.toThrow();
    await expect(f.manager.list({ ...request, messageIds: [message.id, 'other'] })).rejects.toThrow(
      'invalid_native_request',
    );
    const original = execution.result as {
      details: { agentMessageRecipient: { name: string } };
    };
    original.details.agentMessageRecipient.name = '\u200B';
    const [withoutDisplayName] = (await f.list([message.id])).entries;
    expect(withoutDisplayName?.agentMessageRecipient).toBeUndefined();
    expect(withoutDisplayName?.agentMessageAccepted).toBe(true);
    expect(desktopToolMessage(withoutDisplayName!, message.id, receipt)).toMatchObject({
      title: '发给 a73 · 已发送',
      text: '',
    });

    execution.toolInput = { agentId: 'a74', content: sent };
    const [different] = (await f.list([message.id])).entries;
    expect(different?.agentMessageRecipient).toBeUndefined();
    expect(different?.agentMessageAccepted).toBeUndefined();
    expect(desktopToolMessage(different!, message.id, receipt).title).toBe('发给 a74');
    expect(
      desktopToolMessage(
        { ...different!, status: 'outcome_unknown', target: 'parent' },
        message.id,
        '',
      ).title,
    ).toBe('发给主 Agent · 投递结果未知');
  });

  test('a Task message keeps its original row while its exact receipt is being read', () => {
    const presentation = new NativeToolPresentation();
    for (const status of ['succeeded', 'failed', 'outcome_unknown'] as const) {
      const execution = {
        id: `mail-${status}`,
        originStoreId: 'store',
        sessionId: 's',
        runId: 'run',
        kind: 'tool' as const,
        definitionId: 'task.message',
        definitionVersion: '1',
        status,
        resultRevision: '1',
        cancelRequestedAt: null,
        inputReady: true,
      };
      const live = {
        ...desktopToolMessage(execution, `native-execution:${execution.id}`, ''),
        presentationKey: execution.id,
      };
      const receipt = { ...live, id: `receipt-${execution.id}`, text: 'original receipt' };
      expect(presentation.project(status, [], [], [{ message: live, execution }])).toEqual([live]);
      const pending = presentation.project(status, [receipt], [], []);
      expect(pending).toMatchObject([
        {
          id: receipt.id,
          presentationKey: live.presentationKey,
          status: live.status,
          executionUnconfirmed: true,
        },
      ]);
    }
  });

  test('a saved settled tool keeps its row through unrelated updates and accepts exact corrections', () => {
    const presentation = new NativeToolPresentation();
    const fact = {
      messageId: 'receipt',
      executionId: 'read',
      definitionId: 'files.read',
      definitionVersion: '5',
      resultRevision: '1',
      status: 'succeeded' as const,
      target: '/workspace/original.md',
    };
    const saved = { ...desktopToolMessage(fact, fact.messageId, 'saved'), turnId: 'old-run' };
    const owner = { bridge: {}, key: 'verified-store' };
    const project = (message: typeof saved, facts = [fact], boundary = owner) =>
      groupNativeToolMessages(presentation.project('session', [message], facts, [], boundary))[0]!;
    const first = project(saved);
    expect(project({ ...saved })).toBe(first);
    const corrected = { ...fact, resultRevision: '2', target: '/workspace/corrected.md' };
    const next = project({ ...saved, target: corrected.target }, [corrected]);
    expect(next).not.toBe(first);
    expect(next.target).toBe(corrected.target);
    expect(project({ ...saved }, [], { ...owner, key: 'different-store' })).toBeUndefined();
    expect(project({ ...saved }, [fact], { ...owner, key: 'different-store' })).not.toBe(first);
  });

  test('prepended historical tool receipts keep persisted order across a cold open and a cached return', () => {
    const presentation = new NativeToolPresentation();
    const first = {
      messageId: 'saved-read',
      executionId: 'read',
      definitionId: 'files.read',
      definitionVersion: '5',
      resultRevision: '1',
      status: 'succeeded' as const,
    };
    const later = {
      ...first,
      messageId: 'saved-command',
      executionId: 'command',
      definitionId: 'shell.execute',
      definitionVersion: '1',
    };
    const messages = [first, later].map((receipt) => ({
      ...desktopToolMessage(receipt, receipt.messageId, ''),
      turnId: 'run',
      presentationKey: receipt.executionId,
    }));
    const known = [first, later];
    const ids = (rows: typeof messages, facts = known) =>
      presentation.project('session', rows, facts, []).map(({ id }) => id);
    expect(ids(messages.slice(1), [later])).toEqual([later.messageId]);
    const complete = [first.messageId, later.messageId];
    expect(ids(messages)).toEqual(complete);
    presentation.project('another-session', [], [], []);
    expect(ids(messages)).toEqual(complete);
  });

  test('settled tool snapshots are charged at the active update, not on prose or navigation', () => {
    const presentation = new NativeToolPresentation();
    let estimated = 0;
    const receipt = (resultRevision: string, target: string) => ({
      messageId: 'receipt',
      executionId: 'read',
      definitionId: 'files.read',
      definitionVersion: '5',
      resultRevision,
      status: 'succeeded' as const,
      target,
      get snapshotBudgetWitness() {
        estimated++;
        return true;
      },
    });
    const first = receipt('1', '/workspace/original.md');
    const saved = { ...desktopToolMessage(first, first.messageId, 'saved'), turnId: 'old-run' };
    const owner = { bridge: {}, key: 'verified-store' };
    const live = { id: 'reply', role: 'assistant' as const, text: 'live', settled: false };
    presentation.project('alpha', [saved, live], [first], [], owner);
    expect(estimated).toBe(1);
    presentation.project(
      'alpha',
      [{ ...saved }, { ...live, text: 'continues' }],
      [first],
      [],
      owner,
    );
    expect(estimated).toBe(1);
    presentation.project('bravo', [], [], [], owner);
    expect(estimated).toBe(1);
    expect(presentation.project('alpha', [saved], [], [], owner)).toMatchObject([
      { id: saved.id, target: first.target, executionUnconfirmed: true },
    ]);
    expect(estimated).toBe(1);
    const corrected = receipt('2', '/workspace/corrected.md');
    presentation.project('alpha', [{ ...saved, target: corrected.target }], [corrected], [], owner);
    expect(estimated).toBe(2);
    presentation.project('bravo', [], [], [], owner);
    expect(presentation.project('alpha', [saved], [], [], owner)).toMatchObject([
      { id: saved.id, target: corrected.target, executionUnconfirmed: true },
    ]);
    expect(estimated).toBe(2);
  });

  test.each([
    'explicit',
    'default',
  ] as const)('a managed wait keeps its %s group targets while the saved receipt takes over', (scope) => {
    const presentation = new NativeToolPresentation();
    const dispatchIds = ['child-a', 'child-b'];
    const execution: Execution = {
      id: 'wait',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'tool' as const,
      definitionId: 'task.events',
      definitionVersion: '1',
      status: 'running' as const,
      toolInput: scope === 'explicit' ? { dispatchIds } : {},
      result: scope === 'default' ? { agentWaitDispatchIds: dispatchIds } : null,
      resultRevision: '0',
      cancelRequestedAt: null,
      authorization: { dispatched: true },
    };
    const key = nativeToolPresentationKey('store', 's', 'run', execution.id);
    const live = {
      ...desktopToolMessage(execution, `native-execution:${execution.id}`, ''),
      presentationKey: key,
    };
    const receipt = {
      ...live,
      id: 'saved-wait',
      settled: true,
      status: 'completed' as const,
    };
    presentation.project('s', [], [], [{ message: live, execution }]);
    const [pending] = presentation.project(
      's',
      [receipt],
      [],
      [],
      undefined,
      new Set([receipt.id]),
    );
    expect(pending).toMatchObject({
      id: live.id,
      presentationKey: key,
      executionUnconfirmed: true,
    });
    expect(presentation.retainedAgentWaitDispatchIds(pending!)).toEqual(dispatchIds);
    const [saved] = presentation.project(
      's',
      [receipt],
      [
        {
          messageId: receipt.id,
          executionId: execution.id,
          definitionId: execution.definitionId,
          definitionVersion: execution.definitionVersion,
          resultRevision: '1',
          status: 'succeeded',
          agentWaitDispatchIds: dispatchIds,
        },
      ],
      [],
    );
    expect(saved).toMatchObject({ id: receipt.id, presentationKey: key });
    expect(presentation.retainedAgentWaitDispatchIds(saved!)).toBeUndefined();
    presentation.project('another-session', [], [], []);
    expect(presentation.retainedAgentWaitDispatchIds(pending!)).toBeUndefined();
  });

  test('the default wait publishes after its exact scope, and a saved refusal owns the original row', () => {
    const presentation = new NativeToolPresentation();
    const execution: Execution = {
      id: 'wait',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'tool',
      definitionId: 'task.events',
      definitionVersion: '1',
      status: 'planned',
      toolInput: {},
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
      authorization: { dispatched: false },
    };
    const key = nativeToolPresentationKey('store', 's', 'run', execution.id);
    const queued = {
      ...desktopToolMessage(execution, `native-execution:${execution.id}`, ''),
      presentationKey: key,
    };
    expect(presentation.project('s', [], [], [{ message: queued, execution }])).toEqual([]);

    const dispatched: Execution = {
      ...execution,
      status: 'dispatching',
      authorization: { dispatched: true },
    };
    const live = { ...desktopToolMessage(dispatched, queued.id, ''), presentationKey: key };
    expect(presentation.project('s', [], [], [{ message: live, execution: dispatched }])).toEqual(
      [],
    );
    const approval = {
      ...queued,
      approval: {
        state: 'awaiting_user' as const,
        source: 'user' as const,
        interactionId: 'approval',
      },
    };
    expect(presentation.project('s', [], [], [{ message: approval, execution }])).toEqual([
      approval,
    ]);

    const emptyScope: Execution = { ...dispatched, result: { agentWaitDispatchIds: [] } };
    expect(presentation.project('s', [], [], [{ message: live, execution: emptyScope }])).toEqual([
      live,
    ]);
    const ids = ['child-a', 'child-b'];
    const confirmed: Execution = { ...dispatched, result: { agentWaitDispatchIds: ids } };
    expect(presentation.project('s', [], [], [{ message: live, execution: confirmed }])).toEqual([
      live,
    ]);
    const settled: Execution = {
      ...confirmed,
      status: 'failed',
      toolInput: undefined,
      result: null,
    };
    const settledLive = { ...desktopToolMessage(settled, queued.id, ''), presentationKey: key };
    const [transfer] = presentation.project(
      's',
      [],
      [],
      [{ message: settledLive, execution: settled }],
    );
    expect(transfer).toMatchObject({
      executionUnconfirmed: true,
      settled: true,
      presentationKey: key,
    });
    expect(presentation.retainedAgentWaitDispatchIds(transfer!)).toEqual(ids);

    const fact = {
      ...settled,
      messageId: 'saved-refusal',
      executionId: settled.id,
      agentWait: { reason: 'failed' as const, code: 'permission_denied' as const },
    };
    const receipt = { ...desktopToolMessage(fact, fact.messageId, ''), presentationKey: key };
    const fresh = new NativeToolPresentation();
    expect(fresh.project('s', [receipt], [], [], undefined, new Set([receipt.id]))).toEqual([]);
    expect(fresh.project('s', [receipt], [fact], [])).toEqual([receipt]);
    expect(presentation.project('s', [receipt], [fact], [])).toEqual([receipt]);
  });

  test('a stopped default wait keeps its confirmed targets until the window leaves its verified reading', () => {
    const presentation = new NativeToolPresentation();
    const dispatchIds = ['child-a', 'child-b'];
    const execution: Execution = {
      id: 'wait',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'tool',
      definitionId: 'task.events',
      definitionVersion: '1',
      status: 'running',
      toolInput: {},
      result: { agentWaitDispatchIds: dispatchIds },
      resultRevision: '0',
      cancelRequestedAt: null,
      authorization: { dispatched: true },
    };
    const key = nativeToolPresentationKey('store', 's', 'run', execution.id);
    const live = {
      ...desktopToolMessage(execution, `native-execution:${execution.id}`, ''),
      presentationKey: key,
    };
    presentation.project('s', [], [], [{ message: live, execution }]);
    const [stopping] = presentation.project(
      's',
      [],
      [],
      [
        {
          message: { ...live, toolStopping: true },
          execution: { ...execution, result: null, cancelRequestedAt: 2 },
        },
      ],
    );
    expect(presentation.retainedAgentWaitDispatchIds(stopping!)).toEqual(dispatchIds);
    const fact = {
      messageId: 'stopped-wait',
      executionId: execution.id,
      definitionId: execution.definitionId,
      definitionVersion: execution.definitionVersion,
      status: 'cancelled' as const,
      resultRevision: '1',
    };
    const receipt = { ...desktopToolMessage(fact, fact.messageId, ''), presentationKey: key };
    const [stopped] = presentation.project('s', [receipt], [fact], []);
    expect(stopped).toMatchObject({ status: 'cancelled', presentationKey: key });
    expect(presentation.retainedAgentWaitDispatchIds(stopped!)).toEqual(dispatchIds);
    const cold = new NativeToolPresentation();
    const [reopened] = cold.project('s', [receipt], [fact], []);
    expect(cold.retainedAgentWaitDispatchIds(reopened!)).toBeUndefined();
  });

  test('saved browser purposes survive large code and sealed Model calls through the Main reader', async () => {
    const f = fixture();
    const purposes = ['打开天气网页', '读取北京天气', '核对更新时间'];
    const ids = purposes.map((_, index) => `browser-${index}`);
    for (const [index, id] of ids.entries()) {
      f.add(id, 'succeeded', id, 'browser.execute');
      const call = f.messages.get(`call-${id}`)!;
      call.toolCalls = [];
      call.sourceIds = [`model-${id}`];
      call.outputBody = {
        kind: 'model_output',
        executionId: `model-${id}`,
        complete: true,
        contentBytes: '0',
        reasoningBytes: '0',
        toolCallCount: 1,
      };
      Object.assign(f.executions.get(`execution-${id}`)!, {
        parentExecutionId: null,
        toolCallId: 'repeated',
        toolInput: { code: `void 0; //${'x'.repeat(16000)}`, description: purposes[index] },
      });
    }
    try {
      const result = await f.list(ids);
      expect(result.entries.map((entry) => entry.target)).toEqual(purposes);
      expect(result.entries.every((entry) => entry.inputPending !== true)).toBe(true);
      // A visible conflicting call must still withdraw the purpose.
      f.messages.get(`call-${ids[1]}`)!.toolCalls = [
        { id: 'repeated', name: 'files.read', arguments: '{}' },
      ];
      const conflict = await f.list([ids[1]!]);
      expect(conflict.entries[0]?.target).toBeUndefined();
      expect(conflict.entries[0]?.inputPending).toBe(true);
    } finally {
      f.manager.release();
    }
  });
}
