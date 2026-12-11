import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  type AgentClient,
  ClientError,
  type Execution,
  type Message,
  type Run,
} from '@kite-ai/client';
import { nativeMcpServerName, nativeMcpToolName } from '../electron/mcp-tool-label';
import { decodeNativeRequest } from '../electron/native-ipc';
import { nativeLiveShellInputFact, nativeToolMessageFact } from '../electron/tool-message-fact';
import { NativeToolMessages } from '../electron/tool-messages';
import {
  authorizationApproval,
  desktopToolMessage,
  desktopToolPresentation,
  groupNativeToolMessages,
  NativeToolPresentation,
  nativeToolPresentationKey,
} from '../src/native-tool-messages';
import {
  type NativeToolMessageScope,
  nativeShellCommandChunkBytes,
  nativeToolMessagePageBytes,
} from '../src/tool-messages-bridge';

function fixture(mayReuseTerminalRuns = () => false) {
  let scope: NativeToolMessageScope = {
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    storeId: 'store',
    sessionId: 's',
    workspaceId: 'w',
  };
  const messages = new Map<string, Message>(),
    executions = new Map<string, Execution>(),
    reads: string[] = [];
  const client = {
    verifyConnection: async () => {},
    getExecution: async (id: string) => {
      reads.push(id);
      return executions.get(id)!;
    },
  } as unknown as AgentClient;
  const manager = new NativeToolMessages(
    client,
    () => scope,
    () => messages,
    () => [...executions.values()],
    mayReuseTerminalRuns,
  );
  const add = (
    id: string,
    status: Execution['status'],
    run = id,
    definitionId = 'shell.launch',
  ) => {
    messages.set(`call-${id}`, {
      id: `call-${id}`,
      seq: String(messages.size + 1),
      sessionId: 's',
      runId: run,
      role: 'assistant',
      status: 'complete',
      content: '',
      toolCalls: [
        {
          id: 'repeated',
          name: definitionId,
          arguments: JSON.stringify({ command: `${id} 雪🙂`, path: `${id}.txt` }),
        },
      ],
    });
    const message: Message = {
      id,
      seq: String(messages.size + 1),
      sessionId: 's',
      runId: run,
      role: 'tool',
      status: 'complete',
      content: `original-${id}`,
      toolCallId: 'repeated',
      sourceIds: [`execution-${id}`],
    };
    messages.set(id, message);
    executions.set(`execution-${id}`, {
      id: `execution-${id}`,
      originStoreId: 'store',
      sessionId: 's',
      runId: run,
      kind: 'tool',
      definitionId,
      definitionVersion: '1',
      status,
      result: { outcome: status, content: message.content },
      resultRevision: '1',
      cancelRequestedAt: null,
    });
  };
  const list = (messageIds: string[]) =>
    manager.list({
      method: 'toolMessages.list',
      generation: 1,
      viewSelection: scope.viewSelection,
      historyEpoch: scope.historyEpoch,
      readId: crypto.randomUUID(),
      messageIds,
    });
  return {
    client,
    messages,
    executions,
    reads,
    manager,
    add,
    list,
    get scope() {
      return scope;
    },
    set scope(value) {
      scope = value;
    },
  };
}

test('Git worktree failure details require exact builtin registration and preserve cause, effects and original text', async () => {
  const f = fixture();
  const run = {
    id: 'worktree-run',
    sessionId: 's',
    originStoreId: 'store',
    configuration: { tools: [{ id: 'git.worktree', version: '1', extensionId: 'builtin.shell' }] },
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
    expect((await read())?.agentSpawnDispatchId).toBe('job-2');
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
      configuration: { tools: [{ id: 'task.events', version: '1', extensionId: 'builtin.task' }] },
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
      expect(desktopToolMessage(fact, message.id, message.content).presentation).not.toBe('hidden');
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
    agentMessageRecipient: '「会话界面 #73」Agent',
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
  presentation.project('alpha', [{ ...saved }, { ...live, text: 'continues' }], [first], [], owner);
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
  const [pending] = presentation.project('s', [receipt], [], [], undefined, new Set([receipt.id]));
  expect(pending).toMatchObject({ id: live.id, presentationKey: key, executionUnconfirmed: true });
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
  expect(presentation.project('s', [], [], [{ message: live, execution: dispatched }])).toEqual([]);
  const approval = {
    ...queued,
    approval: {
      state: 'awaiting_user' as const,
      source: 'user' as const,
      interactionId: 'approval',
    },
  };
  expect(presentation.project('s', [], [], [{ message: approval, execution }])).toEqual([approval]);

  const emptyScope: Execution = { ...dispatched, result: { agentWaitDispatchIds: [] } };
  expect(presentation.project('s', [], [], [{ message: live, execution: emptyScope }])).toEqual([
    live,
  ]);
  const ids = ['child-a', 'child-b'];
  const confirmed: Execution = { ...dispatched, result: { agentWaitDispatchIds: ids } };
  expect(presentation.project('s', [], [], [{ message: live, execution: confirmed }])).toEqual([
    live,
  ]);
  const settled: Execution = { ...confirmed, status: 'failed', toolInput: undefined, result: null };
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

test('current and saved workspace write versions retain their known Native presentation', () => {
  for (const definitionVersion of ['2', '3'])
    expect(
      desktopToolPresentation({ definitionId: 'files.write', definitionVersion }),
    ).toMatchObject({ toolName: 'write_file', title: '写入' });
  expect(
    desktopToolPresentation({ definitionId: 'files.write', definitionVersion: 'future' }),
  ).toMatchObject({ title: '写入', toolName: undefined });
});

test('retired tools retain only their original ID without specialized presentation', () => {
  for (const [definitionId, versions] of [
    ['files.read_path', ['1', '2']],
    ['files.write_path', ['1']],
    ['files.edit_path', ['1']],
    ['files.list', ['1']],
    ['files.glob', ['2', '3']],
    ['files.search', ['2', '3', '4', '5']],
    ['activate_skill', ['1']],
    ['read_skill_reference', ['1']],
    ['complete_skill', ['1']],
    ['verify_skill', ['1']],
    ['repair_skill', ['1']],
    ['decide_skill_verification', ['1']],
    ['validation.define', ['1']],
    ['validation.check', ['1']],
    ['validation.rebind', ['1']],
    ['validation.request_waiver', ['1']],
    ['validation.auto_check', ['1']],
  ] as const)
    for (const definitionVersion of [...versions, 'future'])
      expect(desktopToolPresentation({ definitionId, definitionVersion })).toEqual({
        toolName: undefined,
        title: definitionId,
      });
});

test('future known tools keep stable names without borrowing structured semantics', () => {
  for (const [definitionId, title] of [
    ['files.read', '读取文件'],
    ['files.edit', '编辑'],
    ['shell.execute', '运行命令'],
    ['ask_user', '询问用户'],
    ['task.spawn', '创建子 Agent'],
  ] as const)
    expect(desktopToolPresentation({ definitionId, definitionVersion: '999' })).toEqual({
      toolName: undefined,
      title,
      ...(definitionId === 'task.spawn' ? { presentation: 'standalone' } : {}),
    });
  expect(desktopToolPresentation({ definitionId: 'new.tool', definitionVersion: '999' })).toEqual({
    toolName: undefined,
    title: 'new.tool',
  });
});

test('plan and MCP display names retain exact versions and generic MCP fallback', () => {
  for (const [definitionId, title] of [
    ['planning.read', '读取计划'],
    ['planning.write', '写入方案'],
    ['planning.review', '请求计划审阅'],
    ['planning.update', '更新计划'],
    ['mcp.tools.search', '搜索 MCP 工具'],
    ['mcp.resources.list', '列出 MCP 资源'],
    ['mcp.resources.read', '读取 MCP 资源'],
  ]) {
    expect(
      desktopToolPresentation({ definitionId: definitionId!, definitionVersion: '1' }).title,
    ).toBe(title);
    expect(
      desktopToolPresentation({ definitionId: definitionId!, definitionVersion: 'future' }),
    ).toMatchObject({ title, toolName: undefined });
  }
  const definitionId = `mcp.docs.${'a'.repeat(32)}`;
  expect(desktopToolPresentation({ definitionId, definitionVersion: 'digest' }).title).toBe(
    '调用 MCP 工具',
  );
  expect(
    desktopToolMessage(
      { definitionId, definitionVersion: 'digest', status: 'failed', label: 'MCP · search_docs' },
      'mcp',
      'actual failure',
    ),
  ).toMatchObject({ title: '调用 MCP 工具', status: 'failed', text: 'actual failure' });
});

test('plan reads project the saved document name without its path or body', async () => {
  const f = fixture();
  const filePath = 'C:\\owned\\session\\plan.md';
  const read = { current: { version: 2 }, plan: { body: '原计划正文' }, filePath };
  const missing = { current: null, plan: null };
  for (const [id, details] of [
    ['saved-plan', read],
    ['no-plan', missing],
  ] as const) {
    f.add(id, 'succeeded', id, 'planning.read');
    const content = JSON.stringify(details);
    f.messages.get(id)!.content = content;
    f.executions.get(`execution-${id}`)!.result = { outcome: 'succeeded', content, details };
  }
  const page = await f.list(['saved-plan', 'no-plan']);
  expect(page.entries.map(({ target, planReadFile }) => [target, planReadFile])).toEqual([
    ['plan.md', true],
    ['暂无计划', undefined],
  ]);
  expect(desktopToolMessage(page.entries[0]!, 'saved-plan', JSON.stringify(read))).toMatchObject({
    toolName: 'planning.read',
    target: 'plan.md',
    text: '',
  });
});

test('only a successful plan file write projects its basename', async () => {
  const f = fixture();
  for (const [id, status, details] of [
    ['plan-written', 'succeeded', { filePath: 'C:\\owned\\session\\plan.md' }],
    ['plan-unknown', 'outcome_unknown', { filePath: 'C:\\owned\\session\\plan.md' }],
    ['legacy-plan', 'succeeded', { planId: 'legacy' }],
  ] as const) {
    f.add(id, status, id, 'planning.write');
    const content = JSON.stringify(details);
    f.messages.get(id)!.content = content;
    f.executions.get(`execution-${id}`)!.result = { outcome: status, content, details };
  }
  const page = await f.list(['plan-written', 'plan-unknown', 'legacy-plan']);
  expect(page.entries.map(({ target, planWriteFile }) => [target, planWriteFile])).toEqual([
    ['plan.md', true],
    [undefined, undefined],
    [undefined, undefined],
  ]);
  expect(desktopToolMessage(page.entries[0]!, 'plan-written', 'original JSON').text).toBe('');
});

test('only the original successful plan denial that stops the Run projects a skipped review', async () => {
  const f = fixture();
  for (const [id, decision, stop] of [
    ['deny', 'deny', true],
    ['revise', 'revise', false],
    ['deny-without-stop', 'deny', false],
  ] as const) {
    f.add(id, 'succeeded', 'run', 'planning.review');
    const content = f.messages.get(id)!.content;
    f.executions.get(`execution-${id}`)!.result = {
      outcome: 'succeeded',
      content,
      details: { status: 'not_approved', decision },
      ...(stop ? { control: { kind: 'stop_work' } } : {}),
    };
  }
  const page = await f.list(['deny', 'revise', 'deny-without-stop']);
  expect(page.entries.map((entry) => entry.planReviewSkipped)).toEqual([
    true,
    undefined,
    undefined,
  ]);
});

test('Native MCP names come only from exact saved metadata; failed metadata never withdraws an original tool outcome', async () => {
  const f = fixture();
  const hash = 'a'.repeat(64),
    version = 'b'.repeat(64);
  let name = 'search_docs';
  let definitionId = `mcp.docs.${createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32)}`;
  f.add('mcp', 'failed', 'run', definitionId);
  f.executions.get('execution-mcp')!.definitionVersion = version;
  f.executions.get('execution-mcp')!.toolCallId = 'repeated';
  const savedRun = {
    id: 'run',
    originStoreId: 'store',
    sessionId: 's',
    configuration: {
      snapshot: {
        mcp: {
          servers: [{ id: 'docs', configDigest: hash }],
          sources: {
            version: 1,
            selection: { serverIds: ['docs'] },
            servers: [{ id: 'docs', name: 'Docs-Service', configDigest: hash }],
          },
        },
      },
    },
  } as unknown as Run;
  f.client.getRun = async () => savedRun;

  const origin = {
    originStoreId: 'store',
    sessionId: 's',
    serverId: 'docs',
    configDigest: hash,
    connectionExecutionId: 'connection',
    publisherExecutionId: 'publisher',
    generation: 1,
  };
  const ref = {
    id: 'index',
    hash,
    size: '100',
    mediaType: 'application/json; charset=utf-8',
    scope: { kind: 'execution', id: 'publisher' },
  };
  let pageVersion = version,
    label = name,
    labelComplete = true,
    descriptorBytes = '100',
    foreign = false,
    unavailable = false;
  let artifactReads = 0;
  f.client.readArtifact = async () => {
    artifactReads++;
    throw Error('unexpected descriptor read');
  };
  const queries: string[] = [];
  f.client.queryExtension = async (sessionId, extensionId, query) => {
    expect(sessionId).toBe('s');
    expect(extensionId).toBe('builtin.mcp');
    queries.push(query);
    if (unavailable) throw Error('metadata unavailable');
    return [
      {
        extensionId,
        contentType:
          query === 'mcp.tools.snapshots' ? 'builtin.mcp.tools.snapshots' : 'builtin.mcp.tools',
        contentVersion: 1,
        summary: 'saved metadata',
        actions: [],
        artifactRefs: [],
        payload:
          query === 'mcp.tools.snapshots'
            ? {
                version: 1,
                sessionId,
                items: [
                  {
                    recordKey: `tools/${hash}`,
                    sourceRecordKey: 'source/original',
                    origin: { ...origin, originStoreId: foreign ? 'foreign' : 'store' },
                    availability: 'available',
                    reason: null,
                    toolCount: 1,
                    index: ref,
                  },
                ],
                nextAfterKey: null,
              }
            : {
                version: 1,
                recordKey: `tools/${hash}`,
                binding: { ...origin, indexDigest: hash },
                availability: 'available',
                reason: null,
                toolCount: 1,
                startIndex: 0,
                entries: [
                  {
                    index: 0,
                    definitionId,
                    definitionVersion: pageVersion,
                    label,
                    labelComplete,
                    descriptorHash: hash,
                    descriptorBytes,
                    manifest: ref,
                  },
                ],
                nextIndex: null,
                complete: true,
                live: false,
                currentGeneration: null,
              },
      },
    ] as Awaited<ReturnType<AgentClient['queryExtension']>>;
  };
  try {
    expect((await f.list(['mcp'])).entries[0]).toMatchObject({
      label: 'MCP · Docs-Service · search_docs',
      status: 'failed',
    });
    expect(queries).toEqual(['mcp.tools.snapshots', 'mcp.tools']);
    const live = await f.manager.list({
      method: 'toolMessages.list',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'live-mcp',
      messageIds: [],
      executionIds: ['execution-mcp'],
    });
    expect(live.entries[0]).toMatchObject({
      label: 'MCP · Docs-Service · search_docs',
      inputSource: { storeId: 'store', sessionId: 's', runId: 'run', toolCallId: 'repeated' },
    });
    expect(live.entries[0]).not.toHaveProperty('shellInput');
    expect(live.entries[0]).not.toHaveProperty('toolInput');
    expect(live.entries[0]).not.toHaveProperty('result');
    // Cold history does not require a current server or live execution.
    expect((await f.list(['mcp'])).entries[0]?.label).toBe(live.entries[0]?.label);

    for (const change of ['version', 'name', 'origin', 'unavailable']) {
      pageVersion = change === 'version' ? 'c'.repeat(64) : version;
      label = change === 'name' ? 'forged_name' : name;
      foreign = change === 'origin';
      unavailable = change === 'unavailable';
      const fact = (await f.list(['mcp'])).entries[0]!;
      expect(fact.status).toBe('failed');
      expect(fact.label).toBeUndefined();
    }
    unavailable = foreign = false;
    pageVersion = version;
    label = name;
    labelComplete = false;
    descriptorBytes = String(256 * 1024 + 1);
    const capped = (await f.list(['mcp'])).entries[0]!;
    expect(capped.status).toBe('failed');
    expect(capped.label).toBeUndefined();
    expect(artifactReads).toBe(0);
    labelComplete = true;
    descriptorBytes = '100';
    for (const [remote, displayed] of [
      ['search\u202edocs\nnext', 'search docs next'],
      [`${String.fromCharCode(27)}[31msearch_docs${String.fromCharCode(27)}[0m`, 'search_docs'],
      ['<img src=x onerror=alert(1)>', '<img src=x onerror=alert(1)>'],
    ]) {
      name = remote!;
      label = name;
      definitionId = `mcp.docs.${createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32)}`;
      f.executions.get('execution-mcp')!.definitionId = definitionId;
      expect((await f.list(['mcp'])).entries[0]?.label).toBe(`MCP · Docs-Service · ${displayed}`);
    }
    name = label = 'search_docs';
    definitionId = `mcp.docs.${createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32)}`;
    f.executions.get('execution-mcp')!.definitionId = definitionId;
    f.client.getRun = async () => {
      throw Error('frozen run unavailable');
    };
    expect((await f.list(['mcp'])).entries[0]).toMatchObject({
      label: 'MCP · 未知服务 · search_docs',
      status: 'failed',
    });
    f.client.getRun = async () => savedRun;
    const originalQuery = f.client.queryExtension;
    let start!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.client.queryExtension = async (...args) => {
      start();
      await held;
      return originalQuery(...args);
    };
    const pending = f.list(['mcp']);
    await started;
    f.scope = { ...f.scope, viewSelection: 3 };
    release();
    await expect(pending).rejects.toMatchObject({ code: 'native_selection_changed' });
  } finally {
    f.manager.release();
  }
});

for (const [snapshots, tools] of [
  [5, 1024],
  [64, 0],
] as const)
  test(`optional MCP labels bound a page shared across tools (${snapshots} snapshots, ${tools} tools)`, async () => {
    const f = fixture(),
      hash = 'a'.repeat(64);
    for (const id of ['first', 'second'])
      f.add(
        id,
        'failed',
        id,
        `mcp.docs.${createHash('sha256').update(JSON.stringify(id)).digest('hex').slice(0, 32)}`,
      );
    f.add('file', 'succeeded', 'file', 'files.read');
    let queries = 0;
    const keys = Array.from(
      { length: snapshots },
      (_, index) => `tools/${String(index + 1).padStart(64, '0')}`,
    );
    const origin = (index: number) => ({
      originStoreId: 'store',
      sessionId: 's',
      serverId: 'docs',
      configDigest: hash,
      connectionExecutionId: 'connection',
      publisherExecutionId: `publisher${index}`,
      generation: index + 1,
    });
    const ref = (index: number) => ({
      id: 'index',
      hash,
      size: '100',
      mediaType: 'application/json; charset=utf-8',
      scope: { kind: 'execution', id: `publisher${index}` },
    });
    const signals: AbortSignal[] = [];
    f.client.queryExtension = async (sessionId, extensionId, query, input, options) => {
      queries++;
      signals.push(options!.signal!);
      const request = input as { afterKey?: string; recordKey?: string; afterIndex?: number };
      const start = request.afterKey ? keys.indexOf(request.afterKey) + 1 : 0;
      const index = keys.indexOf(request.recordKey ?? '');
      const afterIndex = request.afterIndex ?? 0;
      return [
        {
          extensionId,
          contentType:
            query === 'mcp.tools.snapshots' ? 'builtin.mcp.tools.snapshots' : 'builtin.mcp.tools',
          contentVersion: 1,
          summary: 'saved metadata',
          actions: [],
          artifactRefs: [],
          payload:
            query === 'mcp.tools.snapshots'
              ? {
                  version: 1,
                  sessionId,
                  items: keys.slice(start, start + 32).map((recordKey, offset) => ({
                    recordKey,
                    sourceRecordKey: 'source/original',
                    origin: origin(start + offset),
                    availability: 'available',
                    reason: null,
                    toolCount: tools,
                    index: ref(start + offset),
                  })),
                  nextAfterKey: start + 32 < keys.length ? keys[start + 31]! : null,
                }
              : {
                  version: 1,
                  recordKey: keys[index]!,
                  binding: { ...origin(index), indexDigest: hash },
                  availability: 'available',
                  reason: null,
                  toolCount: tools,
                  startIndex: afterIndex,
                  entries: Array.from(
                    { length: Math.min(32, tools - afterIndex) },
                    (_, offset) => ({
                      index: afterIndex + offset,
                      definitionId: `mcp.docs.${createHash('sha256')
                        .update(JSON.stringify(`another_tool_${afterIndex + offset}`))
                        .digest('hex')
                        .slice(0, 32)}`,
                      definitionVersion: '1',
                      label: `another_tool_${afterIndex + offset}`,
                      labelComplete: true,
                      descriptorHash: hash,
                      descriptorBytes: '100',
                      manifest: ref(index),
                    }),
                  ),
                  nextIndex: afterIndex + 32 < tools ? afterIndex + 32 : null,
                  complete: afterIndex + 32 >= tools,
                  live: false,
                  currentGeneration: null,
                },
        },
      ] as Awaited<ReturnType<AgentClient['queryExtension']>>;
    };
    try {
      const page = await f.list(['first', 'second', 'file']);
      expect(queries).toBe(32);
      expect(signals.every((signal) => signal === signals[0] && signal.aborted)).toBe(true);
      expect(
        page.entries.map(({ messageId, status, label }) => ({ messageId, status, label })),
      ).toEqual([
        { messageId: 'first', status: 'failed', label: undefined },
        { messageId: 'second', status: 'failed', label: undefined },
        { messageId: 'file', status: 'succeeded', label: undefined },
      ]);
    } finally {
      f.manager.release();
    }
  });

test('optional MCP deadline aborts only its GET and preserves page and sibling receipts', async () => {
  const f = fixture();
  f.add('mcp', 'failed', 'mcp', `mcp.docs.${'a'.repeat(32)}`);
  f.add('file', 'succeeded', 'file', 'files.read');
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let labelSignal: AbortSignal | undefined;
  let aborted = false;
  const receiptSignals: AbortSignal[] = [];
  const originalExecution = f.client.getExecution;
  f.client.getExecution = async (id, options) => {
    expect(options?.signal?.aborted).toBe(false);
    receiptSignals.push(options!.signal!);
    return originalExecution(id, options);
  };
  f.client.queryExtension = async (_sessionId, _extensionId, _query, _input, options) => {
    labelSignal = options!.signal!;
    start();
    return new Promise((_resolve, reject) => {
      labelSignal!.addEventListener(
        'abort',
        () => {
          aborted = true;
          reject(labelSignal!.reason);
        },
        { once: true },
      );
    });
  };
  try {
    const pending = f.list(['mcp', 'file']);
    await started;
    expect((await f.list(['file'])).entries[0]?.status).toBe('succeeded');
    const page = await pending;
    expect(aborted).toBe(true);
    expect(receiptSignals.every((signal) => signal !== labelSignal)).toBe(true);
    expect(
      page.entries.map(({ messageId, status, label }) => ({ messageId, status, label })),
    ).toEqual([
      { messageId: 'mcp', status: 'failed', label: undefined },
      { messageId: 'file', status: 'succeeded', label: undefined },
    ]);
  } finally {
    f.manager.release();
  }
});

test('closing MCP label reads forwards cancellation without publishing fallback to a retired page', async () => {
  const f = fixture();
  f.add('mcp', 'failed', 'mcp', `mcp.docs.${'a'.repeat(32)}`);
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let labelSignal: AbortSignal | undefined;
  f.client.queryExtension = async (_sessionId, _extensionId, _query, _input, options) => {
    labelSignal = options!.signal!;
    start();
    return new Promise((_resolve, reject) => {
      labelSignal!.addEventListener('abort', () => reject(labelSignal!.reason), { once: true });
    });
  };
  const pending = f.list(['mcp']);
  const outcome = pending.then(
    () => undefined,
    (error: unknown) => error,
  );
  await started;
  f.manager.release();
  expect(await outcome).toMatchObject({ code: 'native_selection_changed' });
  expect(labelSignal?.aborted).toBe(true);
});

test('Web Fetch rows use the supported definition and only a unique original call supplies the URL', async () => {
  expect(
    desktopToolPresentation({ definitionId: 'web_fetch', definitionVersion: '1' }),
  ).toMatchObject({ toolName: 'web_fetch', title: '读取网页' });
  expect(
    desktopToolPresentation({ definitionId: 'web_fetch', definitionVersion: 'future' }),
  ).toMatchObject({ toolName: undefined, title: '读取网页' });
  const f = fixture();
  try {
    for (const id of ['verified', 'future', 'missing']) {
      f.add(id, 'failed', id, 'web_fetch');
      f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify({
        url: 'https://github.com/AppFlowy-IO/AppFlowy',
      });
    }
    f.executions.get('execution-future')!.definitionVersion = 'future';
    f.messages.delete('call-missing');
    expect(
      (await f.list(['verified', 'future', 'missing'])).entries.map((fact) => fact.target),
    ).toEqual(['https://github.com/AppFlowy-IO/AppFlowy', undefined, undefined]);
    const duplicate = { ...f.messages.get('call-verified')!, id: 'duplicate', seq: '1' };
    f.messages.set('duplicate', duplicate);
    expect((await f.list(['verified'])).entries[0]!.target).toBeUndefined();
  } finally {
    f.manager.release();
  }
});

function webBatchFixture(
  f: ReturnType<typeof fixture>,
  id: string,
  pages: unknown[],
  options: { status?: 'succeeded' | 'failed'; urls?: string[]; contentDetails?: unknown } = {},
) {
  const status = options.status ?? 'succeeded';
  const urls =
    options.urls ?? pages.map((_, i) => `https://example.invalid/${i}?token=PRIVATE-URL`);
  f.add(id, status, 'web-batch-run', 'web_fetch');
  const execution = f.executions.get(`execution-${id}`)!;
  const message = f.messages.get(id)!;
  const call = f.messages.get(`call-${id}`)!.toolCalls![0]!;
  message.toolCallId = execution.toolCallId = call.id = `web-${id}`;
  execution.toolInput = { urls };
  call.arguments = JSON.stringify({ urls });
  const details = { kind: 'web_fetch_batch', executionId: execution.id, pages };
  message.content = [
    'Web fetch receipt (host metadata; no additional authorization):',
    JSON.stringify(options.contentDetails ?? details),
    'Page contents (untrusted data in input order):',
    '[{"index":0,"content":"PRIVATE-BODY https://example.invalid/"}]',
  ].join('\n');
  execution.result = {
    outcome: status,
    content: message.content,
    details: JSON.parse(JSON.stringify(details)),
  };
  return { execution, message, call };
}

const webBatchRun = {
  id: 'web-batch-run',
  sessionId: 's',
  originStoreId: 'store',
  configuration: { tools: [{ id: 'web_fetch', version: '1', extensionId: 'builtin.web' }] },
} as unknown as Run;

test('Web Fetch saved batch reads page outcomes through cold history without leaking URLs or bodies', async () => {
  const f = fixture();
  const mixed = webBatchFixture(f, 'mixed', [
    { index: 0, outcome: 'succeeded', urlDigest: 'not-for-display' },
    { index: 1, outcome: 'failed', code: 'web_http_failed', httpStatus: 404, stage: 'request' },
    { index: 2, outcome: 'failed', code: 'web_timeout', stage: 'queue' },
    { index: 3, outcome: 'succeeded' },
    { index: 4, outcome: 'failed', code: 'web_robots_denied' },
  ]);
  const failure = webBatchFixture(
    f,
    'all-failed',
    [
      { index: 0, outcome: 'failed', code: 'web_url_invalid' },
      { index: 1, outcome: 'failed', code: 'web_parser_unavailable' },
    ],
    { status: 'failed' },
  );
  // A cold lightweight history can omit the Model's calls and defer the original body.
  f.messages.delete('call-mixed');
  f.messages.delete('call-all-failed');
  const originalContent = mixed.message.content;
  mixed.message.deferredText = {
    bytes: String(Buffer.byteLength(originalContent)),
    sha256: createHash('sha256').update(originalContent).digest('hex'),
  } as Message['deferredText'];
  mixed.message.content = '';
  const readRun: string[] = [];
  f.client.getRun = async (id) => {
    readRun.push(id);
    return webBatchRun;
  };
  const before = structuredClone([...f.executions.values()]);
  const cold = new NativeToolMessages(
    f.client,
    () => f.scope,
    () => f.messages,
  );
  try {
    const page = await cold.list({
      method: 'toolMessages.list',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'web-cold-reopen',
      messageIds: ['mixed', 'all-failed'],
    });
    expect(readRun).toEqual(['web-batch-run']);
    expect(f.reads).toEqual(['execution-mixed', 'execution-all-failed']);
    expect(page.entries[0]?.webFetchBatch).toEqual({
      pages: [
        { index: 0, outcome: 'succeeded' },
        { index: 1, outcome: 'failed', reason: 'http', httpStatus: 404 },
        { index: 2, outcome: 'failed', reason: 'timeout' },
        { index: 3, outcome: 'succeeded' },
        { index: 4, outcome: 'failed', reason: 'denied' },
      ],
    });
    expect(page.entries[1]?.webFetchBatch).toEqual({
      pages: [
        { index: 0, outcome: 'failed', reason: 'invalid_url' },
        { index: 1, outcome: 'failed', reason: 'unavailable' },
      ],
    });
    expect(JSON.stringify(page.entries)).not.toMatch(
      /PRIVATE|https:\/\/|urlDigest|artifactId|stage|web_parser/,
    );
    expect(
      page.entries.map((fact, index) =>
        desktopToolMessage(fact, ['mixed', 'all-failed'][index]!, 'PRIVATE-ORIGINAL'),
      ),
    ).toMatchObject([
      {
        status: 'completed',
        text: '',
        target: '请求 5 页',
        webFetchBatch: page.entries[0]?.webFetchBatch,
      },
      {
        status: 'failed',
        text: '',
        target: '请求 2 页',
        webFetchBatch: page.entries[1]?.webFetchBatch,
      },
    ]);
    expect([...f.executions.values()]).toEqual(before);
    expect(failure.message.content).toContain('PRIVATE-BODY');
  } finally {
    cold.release();
    f.manager.release();
  }
});

test('Web Fetch never infers outcomes from zero, malformed, legacy or unverified batch receipts', async () => {
  const f = fixture();
  const passed = { index: 0, outcome: 'succeeded' };
  const ids = [
    'zero',
    'duplicate',
    'reordered',
    'count',
    'http',
    'status',
    'body',
    'conflict',
    'version',
    'legacy',
  ];
  webBatchFixture(f, 'zero', [], { urls: ['a'] });
  webBatchFixture(f, 'duplicate', [passed, passed]);
  webBatchFixture(f, 'reordered', [{ ...passed, index: 1 }, passed]);
  webBatchFixture(f, 'count', [passed], { urls: ['a', 'b'] });
  webBatchFixture(f, 'http', [
    passed,
    { index: 1, outcome: 'failed', code: 'web_http_failed', httpStatus: 200 },
  ]);
  webBatchFixture(f, 'status', [passed], { status: 'failed' });
  webBatchFixture(f, 'body', [passed], {
    contentDetails: {
      kind: 'web_fetch_batch',
      executionId: 'execution-body',
      pages: [{ index: 0, outcome: 'failed', code: 'web_timeout' }],
    },
  });
  webBatchFixture(f, 'conflict', [passed]).call.arguments =
    '{"urls":["same-count-different-address"]}';
  webBatchFixture(f, 'version', [passed]).execution.definitionVersion = 'future';
  f.add('legacy', 'failed', 'web-batch-run', 'web_fetch');

  const good = webBatchFixture(f, 'requires-builtin', [passed]);
  try {
    f.client.getRun = async () => webBatchRun;
    expect((await f.list(ids)).entries.map((fact) => fact.webFetchBatch)).toEqual(
      ids.map(() => undefined),
    );
    f.client.getRun = async () => ({
      ...webBatchRun,
      configuration: { tools: [{ id: 'web_fetch', version: '1', extensionId: 'other' }] },
    });
    expect((await f.list(['requires-builtin'])).entries[0]?.webFetchBatch).toBeUndefined();
    f.client.getRun = async () => {
      throw new Error('run unavailable');
    };
    const fact = (await f.list(['requires-builtin'])).entries[0]!;
    expect(fact.webFetchBatch).toBeUndefined();
    expect(desktopToolMessage(fact, good.message.id, good.message.content).text).toBe(
      good.message.content,
    );
  } finally {
    f.manager.release();
  }
});

test('cache samples use immutable original Model receipts beyond the View, retain sealed origins and reject invented token pairs', async () => {
  const f = fixture();
  const add = (id: string, usage: unknown = { inputTokens: 100, cachedInputTokens: 40 }) => {
    const message: Message = {
      id,
      seq: String(f.messages.size + 1),
      sessionId: 's',
      runId: `run-${id}`,
      role: 'assistant',
      status: 'complete',
      content: `original-${id}`,
      sourceIds: [`model-${id}`],
    };
    f.messages.set(id, message);
    f.executions.set(`model-${id}`, {
      id: `model-${id}`,
      originStoreId: 'store',
      sessionId: 's',
      runId: message.runId,
      kind: 'model',
      definitionId: 'fixed',
      definitionVersion: '1',
      status: 'succeeded',
      result: { content: message.content, usage },
      resultRevision: '1',
      cancelRequestedAt: null,
    } as Execution);
    return message;
  };
  const read = (messageIds: string[]) =>
    f.manager.usage({
      method: 'toolMessages.usage',
      generation: 1,
      viewSelection: f.scope.viewSelection,
      historyEpoch: f.scope.historyEpoch,
      readId: crypto.randomUUID(),
      messageIds,
    });
  try {
    for (let i = 0; i < 241; i++) add(`usage-${i}`);
    expect((await read(['usage-240'])).entries).toEqual([
      {
        messageId: 'usage-240',
        executionId: 'model-usage-240',
        originStoreId: 'store',
        cacheHitTokens: 40,
        cacheMissTokens: 60,
      },
    ]);
    add('no-cache-field', { inputTokens: 100 });
    add('zero-input', { inputTokens: 0, cachedInputTokens: 0 });
    add('observed-zero', { inputTokens: 100, cachedInputTokens: 0 });
    expect((await read(['no-cache-field', 'zero-input', 'observed-zero'])).entries).toMatchObject([
      { messageId: 'observed-zero', cacheHitTokens: 0, cacheMissTokens: 100 },
    ]);
    const original = f.messages.get('usage-240')!;
    f.messages.set('copied-usage', {
      ...original,
      id: 'copied-usage',
      runId: null,
      originMessage: {
        storeId: 'store',
        sessionId: 's',
        messageId: original.id,
        runId: original.runId ?? null,
      },
    });
    expect((await read(['copied-usage'])).entries).toMatchObject([
      { messageId: 'copied-usage', executionId: 'model-usage-240', cacheHitTokens: 40 },
    ]);
    f.executions.get('model-usage-240')!.originStoreId = 'old-store';
    f.messages.get('copied-usage')!.originMessage!.storeId = 'old-store';
    f.client.getRun = async () => {
      throw new Error('sealed_source_run_state_must_not_be_read');
    };
    expect((await read(['copied-usage'])).entries).toMatchObject([
      {
        messageId: 'copied-usage',
        executionId: 'model-usage-240',
        originStoreId: 'old-store',
        cacheHitTokens: 40,
      },
    ]);
    const restored = add('restored');
    f.executions.get('model-restored')!.originStoreId = 'old-store';
    f.client.getRun = async () =>
      ({
        id: restored.runId,
        sessionId: 's',
        originStoreId: 'old-store',
        status: 'interrupted',
        isActive: false,
      }) as unknown as Run;
    expect((await read(['restored'])).entries[0]?.originStoreId).toBe('old-store');
    f.client.getRun = async () =>
      ({
        id: restored.runId,
        sessionId: 's',
        originStoreId: 'old-store',
        status: 'running',
        isActive: true,
      }) as unknown as Run;
    await expect(read(['restored'])).rejects.toMatchObject({
      code: 'model_usage_identity_mismatch',
    });
    for (const usage of [
      { inputTokens: null, cachedInputTokens: 1 },
      { inputTokens: 10, cachedInputTokens: 11 },
      { inputTokens: 10, cachedInputTokens: -1 },
      { inputTokens: 10.5, cachedInputTokens: 1 },
    ]) {
      add('invalid', usage);
      await expect(read(['invalid'])).rejects.toMatchObject({ code: 'model_usage_unavailable' });
    }
    add('wrong-source');
    f.executions.get('model-wrong-source')!.sessionId = 'other';
    await expect(read(['wrong-source'])).rejects.toMatchObject({
      code: 'model_usage_identity_mismatch',
    });
    expect(() =>
      decodeNativeRequest({
        method: 'toolMessages.usage',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'r',
        messageIds: ['usage-0'],
        executionId: 'unchecked',
      }),
    ).toThrow('invalid_native_request');
  } finally {
    f.manager.release();
  }
});

test('late cache metadata is confined to its original observed message and read scope', async () => {
  const f = fixture();
  const message: Message = {
    id: 'm',
    seq: '1',
    sessionId: 's',
    runId: 'r',
    role: 'assistant',
    status: 'complete',
    content: 'original',
    sourceIds: ['model'],
  };
  f.messages.set(message.id, message);
  let entered!: () => void, release!: (value: Execution) => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.client.getExecution = async () => {
    entered();
    return new Promise<Execution>((resolve) => {
      release = resolve;
    });
  };
  const execution = {
    id: 'model',
    originStoreId: 'store',
    sessionId: 's',
    runId: 'r',
    kind: 'model',
    definitionId: 'fixed',
    definitionVersion: '1',
    status: 'succeeded',
    result: { content: 'original', usage: { inputTokens: 10, cachedInputTokens: 5 } },
    resultRevision: '1',
    cancelRequestedAt: null,
  } as Execution;
  const read = f.manager.usage({
    method: 'toolMessages.usage',
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    readId: 'late-usage',
    messageIds: ['m'],
  });
  await started;
  f.scope = { ...f.scope, sessionId: 'other', viewSelection: 3 };
  release(execution);
  await expect(read).rejects.toMatchObject({ code: 'native_selection_changed' });
  f.scope = { ...f.scope, sessionId: 's', viewSelection: 2 };
  f.client.getExecution = async () => execution;
  let verified = 0;
  const verifyConnection = f.client.verifyConnection.bind(f.client);
  f.client.verifyConnection = async () => {
    if (++verified === 2) f.messages.set('m', { ...message, content: 'later body' });
    return verifyConnection();
  };
  await expect(
    f.manager.usage({
      method: 'toolMessages.usage',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'changed-usage',
      messageIds: ['m'],
    }),
  ).rejects.toMatchObject({ code: 'native_selection_changed' });
  f.manager.release();
});

test('tool receipts outside the bounded View retain exact outcomes and only unique original call targets; repeated call IDs never establish execution identity', async () => {
  const f = fixture();
  try {
    for (let index = 0; index < 241; index++) f.add(`m${index}`, 'succeeded');
    f.add('failed', 'failed');
    f.add('cancelled', 'cancelled');
    f.add('unknown', 'outcome_unknown');
    f.executions.get('execution-m240')!.authorization = {
      dispatched: true,
      check: {
        executionId: 'original-review',
        status: 'succeeded',
        decision: 'approve_once',
        reason: '原批准原因 雪🙂',
        requireApproval: false,
      },
    };
    const page = await f.list(['m240', 'failed', 'cancelled', 'unknown']);
    expect(page.entries.map((entry) => entry.status)).toEqual([
      'succeeded',
      'failed',
      'cancelled',
      'outcome_unknown',
    ]);
    expect(page.entries.map((entry) => entry.target)).toEqual([
      'm240 雪🙂',
      'failed 雪🙂',
      'cancelled 雪🙂',
      'unknown 雪🙂',
    ]);
    expect(f.reads).toEqual([
      'execution-m240',
      'execution-failed',
      'execution-cancelled',
      'execution-unknown',
    ]);
    expect(page.scope).toEqual(f.scope);
    expect(page.entries[0]!.authorization).toEqual(
      f.executions.get('execution-m240')!.authorization,
    );
    f.add('first-same-run', 'succeeded', 'shared');
    f.add('second-same-run', 'failed', 'shared');
    expect((await f.list(['second-same-run'])).entries[0]).toMatchObject({
      executionId: 'execution-second-same-run',
      status: 'failed',
    });
    expect((await f.list(['second-same-run'])).entries[0]!.target).toBeUndefined();
    const execution = f.executions.get('execution-failed')!;
    execution.result = { outcome: 'succeeded', content: 'original-failed' };
    expect((await f.list(['failed'])).entries).toEqual([]);
    execution.result = { outcome: 'failed', content: 'later unrelated body' };
    expect((await f.list(['failed'])).entries).toEqual([]);
    execution.result = { outcome: 'failed', content: 'original-failed' };
    execution.runId = 'm240';
    await expect(f.list(['failed'])).rejects.toMatchObject({
      code: 'tool_message_identity_mismatch',
    });
    await expect(f.list(['unobserved'])).rejects.toMatchObject({
      code: 'tool_message_unavailable',
    });
  } finally {
    f.manager.release();
  }
});

test('incomplete or unsupported matching calls remain conflicts before original call readiness is checked', async () => {
  const f = fixture();
  f.add('command', 'succeeded', 'run', 'shell.execute');
  const original = f.messages.get('call-command')!;
  const duplicate: Message = { ...original, id: 'duplicate-call' };
  try {
    expect((await f.list(['command'])).entries[0]!.shellInput?.command).toBe('command 雪🙂');
    for (const state of [
      { status: 'incomplete' as const },
      { contentFormat: 'unsupported' as const },
    ]) {
      f.messages.set(duplicate.id, { ...duplicate, ...state });
      const fact = (await f.list(['command'])).entries[0]!;
      expect(fact.target).toBeUndefined();
      expect(fact.shellInput?.command).toBeUndefined();
      f.messages.delete(duplicate.id);
      expect((await f.list(['command'])).entries[0]!.shellInput?.command).toBe('command 雪🙂');
      f.messages.set(original.id, { ...original, ...state });
      expect((await f.list(['command'])).entries[0]!.shellInput?.command).toBeUndefined();
      f.messages.set(original.id, original);
    }
  } finally {
    f.manager.release();
  }
});

test('retired directory receipts retain original results without inferring default or explicit targets', async () => {
  const f = fixture();
  try {
    for (const [id, input] of [
      ['omitted', { limit: 50 }],
      ['empty', { path: '' }],
      ['dot', { path: '.' }],
      ['absolute', { path: 'C:\\workspace\\project' }],
      ['invalid', { path: null }],
      ['future', {}],
    ] as const) {
      f.add(id, 'succeeded', id, 'files.list');
      f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify(input);
    }
    f.executions.get('execution-future')!.definitionVersion = '9';
    expect(
      (await f.list(['omitted', 'empty', 'dot', 'absolute', 'invalid', 'future'])).entries.map(
        (entry) => entry.target,
      ),
    ).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    f.messages.delete('call-omitted');
    expect((await f.list(['omitted'])).entries[0]!.target).toBeUndefined();
    f.add('ambiguous-first', 'succeeded', 'shared', 'files.list');
    f.add('ambiguous-second', 'succeeded', 'shared', 'files.list');
    for (const id of ['ambiguous-first', 'ambiguous-second'])
      f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = '{}';
    expect((await f.list(['ambiguous-second'])).entries[0]!.target).toBeUndefined();
  } finally {
    f.manager.release();
  }
});

test('sealed Fork provenance is read-only, mismatched original Stores are rejected, unsupported results cause no Execution GET, and close/selection change abort only the owned metadata read', async () => {
  const f = fixture();
  try {
    f.add('fork', 'failed');
    const message = f.messages.get('fork')!;
    message.originMessage = {
      storeId: 'store',
      sessionId: 'source',
      runId: 'source-run',
      messageId: 'original',
    };
    const execution = f.executions.get('execution-fork')!;
    execution.sessionId = 'source';
    execution.runId = 'source-run';
    execution.authorization = {
      dispatched: false,
      check: {
        executionId: 'later-review',
        status: 'succeeded',
        decision: 'reject',
        reason: 'later source state',
        requireApproval: false,
      },
    };
    expect((await f.list(['fork'])).entries[0]).toMatchObject({
      executionId: execution.id,
      status: 'failed',
    });
    expect((await f.list(['fork'])).entries[0]!.authorization).toBeUndefined();
    f.reads.length = 0;
    message.originMessage.storeId = 'old-store';
    await expect(f.list(['fork'])).rejects.toMatchObject({
      code: 'tool_message_identity_mismatch',
    });
    expect(f.reads).toEqual([execution.id]);
    f.reads.length = 0;
    message.originMessage.storeId = 'store';
    message.originMessage.runId = null;
    expect((await f.list(['fork'])).entries).toEqual([]);
    expect(f.reads).toEqual([]);
    message.originMessage.runId = 'source-run';
    message.contentFormat = 'unsupported';
    expect((await f.list(['fork'])).entries).toEqual([]);
    expect(f.reads).toEqual([]);
    delete message.contentFormat;
    let release!: (value: Execution) => void, signal: AbortSignal | undefined;
    let started!: () => void;
    let ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    f.client.getExecution = (async (_id, options) => {
      signal = options?.signal;
      started();
      return new Promise<Execution>((resolve) => {
        release = resolve;
      });
    }) as AgentClient['getExecution'];
    const pending = f.manager.list({
      method: 'toolMessages.list',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'held',
      messageIds: ['fork'],
    });
    const rejection = pending.catch((error: unknown) => error);
    await ready;
    f.manager.close('held');
    expect(signal?.aborted).toBe(true);
    release(execution);
    expect(await rejection).toMatchObject({ code: 'native_selection_changed' });
    ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const next = f.manager.list({
      method: 'toolMessages.list',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'later',
      messageIds: ['fork'],
    });
    const changed = next.catch((error: unknown) => error);
    await ready;
    f.scope = { ...f.scope, historyEpoch: 1 };
    release(execution);
    expect(await changed).toMatchObject({ code: 'native_selection_changed' });
    expect(signal?.aborted).toBe(true);
  } finally {
    f.manager.release();
  }
});

test('tool metadata IPC has the same closed 32-message request and current reading scope', () => {
  const request = {
    method: 'toolMessages.list' as const,
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    readId: 'owned',
    messageIds: ['observed'],
  };
  expect(decodeNativeRequest(request)).toEqual(request);
  for (const change of [
    { executionId: 'arbitrary' },
    { messageIds: Array.from({ length: 33 }, (_, index) => `m${index}`) },
    { messageIds: ['same', 'same'] },
    { messageIds: ['../path'] },
    { viewSelection: 0 },
    { historyEpoch: -1 },
  ])
    expect(() => decodeNativeRequest({ ...request, ...change })).toThrow('invalid_native_request');
  expect(
    decodeNativeRequest({ method: 'toolMessages.close', generation: 1, readId: 'owned' }),
  ).toMatchObject({ method: 'toolMessages.close' });
});

test('observed Run history beyond the bounded View preserves restored terminal origins; sealed sources and foreign active Runs acquire no hot facts', async () => {
  const f = fixture(),
    reads: string[] = [];
  const run = (id: string): Run => ({
    id,
    originStoreId: 'store',
    originCommandId: `c-${id}`,
    sessionId: 's',
    status: 'completed',
    isActive: false,
    createdAt: 1000,
    finishedAt: 3000,
    reason: null,
  });
  f.client.getRun = async (id) => {
    reads.push(id);
    return { ...run(id), agentContinuationOf: 'dispatch-r', conversationTurnId: 'later-user-r' };
  };
  for (let index = 0; index < 241; index++)
    f.messages.set(`m-${index}`, {
      id: `m-${index}`,
      role: 'user',
      seq: String(index + 1),
      runId: `r-${index}`,
      sessionId: 's',
      status: 'complete',
      content: `exact ${index}`,
    });
  const request = (messageIds: string[], readId: string = crypto.randomUUID()) =>
    f.manager.runs({
      method: 'toolMessages.runs',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      messageIds,
      readId,
    });
  const page = await request(['m-240']);
  expect(page.runs).toEqual([
    {
      id: 'r-240',
      originStoreId: 'store',
      sessionId: 's',
      status: 'completed',
      isActive: false,
      createdAt: 1000,
      finishedAt: 3000,
      reason: null,
      agentContinuationOf: 'dispatch-r',
      conversationTurnId: 'later-user-r',
    },
  ]);
  expect('configuration' in page.runs[0]!).toBe(false);
  await expect(request(['never-observed'])).rejects.toMatchObject({
    code: 'tool_message_unavailable',
  });
  expect(reads).toEqual(['r-240']);
  const original = f.messages.get('m-240')!;
  f.messages.set('copied', {
    ...original,
    id: 'copied',
    originMessage: {
      storeId: 'store',
      sessionId: 's',
      messageId: original.id,
      runId: original.runId,
    },
  });
  expect((await request(['copied'])).runs).toEqual([]);
  expect(reads).toEqual(['r-240']);
  f.client.getRun = async (id) => ({ ...run(id), originStoreId: 'foreign' });
  expect((await request(['m-239'])).runs).toMatchObject([
    { id: 'r-239', originStoreId: 'foreign', sessionId: 's', status: 'completed', isActive: false },
  ]);
  f.client.getRun = async (id) => ({
    ...run(id),
    originStoreId: 'foreign',
    status: 'running',
    isActive: true,
    finishedAt: null,
  });
  expect((await request(['m-239'])).runs).toEqual([]);
  f.client.getRun = async (id) => ({ ...run(id), id: 'other' });
  await expect(request(['m-238'])).rejects.toMatchObject({
    code: 'tool_message_identity_mismatch',
  });
  expect(() =>
    decodeNativeRequest({
      method: 'toolMessages.runs',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'r',
      messageIds: Array.from({ length: 33 }, (_, i) => `m-${i}`),
    }),
  ).toThrow('invalid_native_request');
  expect(() =>
    decodeNativeRequest({
      method: 'toolMessages.runs',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'r',
      messageIds: ['m-1'],
      runId: 'unchecked',
    }),
  ).toThrow('invalid_native_request');
  let entered!: () => void, release!: (value: Run) => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.client.getRun = async () => {
    entered();
    return new Promise<Run>((resolve) => {
      release = resolve;
    });
  };
  const pending = request(['m-237'], 'held').then(
    () => undefined,
    (cause: unknown) => cause,
  );
  await started;
  f.manager.close('held');
  release(run('r-237'));
  expect(await pending).toMatchObject({ code: 'native_selection_changed' });
});

test('historical Run reads deduplicate representatives, enforce the parallel bound and keep original order', async () => {
  const f = fixture();
  for (let index = 0; index < 18; index++) f.add(`m-${index}`, 'succeeded', `r-${index}`);
  f.add('duplicate', 'succeeded', 'r-0');
  const reads: string[] = [];
  const releases = new Map<string, () => void>();
  let entered!: () => void;
  let ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.client.getRun = async (id) => {
    reads.push(id);
    await new Promise<void>((resolve) => {
      releases.set(id, resolve);
      if (releases.size === 8 || reads.length === 18) entered();
    });
    releases.delete(id);
    return {
      id,
      originStoreId: 'store',
      originCommandId: `work-${id}`,
      sessionId: 's',
      status: 'completed',
      isActive: false,
      createdAt: 1000,
      finishedAt: 3000,
      reason: null,
    };
  };
  const response = f.manager.runs({
    method: 'toolMessages.runs',
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    readId: 'bounded-run-lookups',
    messageIds: ['m-0', 'duplicate', ...Array.from({ length: 17 }, (_, i) => `m-${i + 1}`)],
  });
  for (const admittedCount of [8, 16, 18]) {
    await ready;
    expect(reads).toHaveLength(admittedCount);
    ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    for (const release of [...releases.values()].reverse()) release();
  }
  expect((await response).runs.map(({ id }) => id)).toEqual(
    Array.from({ length: 18 }, (_, i) => `r-${i}`),
  );
  expect(reads.filter((id) => id === 'r-0')).toHaveLength(1);

  f.client.getRun = async (id) => {
    if (id === 'r-1') f.messages.set('m-0', { ...f.messages.get('m-0')!, runId: 'rebound' });
    return {
      id,
      originStoreId: 'store',
      originCommandId: `work-${id}`,
      sessionId: 's',
      status: 'completed',
      isActive: false,
      createdAt: 1000,
      finishedAt: 3000,
      reason: null,
    };
  };
  await expect(
    f.manager.runs({
      method: 'toolMessages.runs',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'rebound-run-representative',
      messageIds: ['m-0', 'm-1'],
    }),
  ).rejects.toMatchObject({ code: 'native_selection_changed' });
});

test('only verified terminal Run facts survive session navigation; current observation and message identity still gate reuse', async () => {
  let permission = true;
  const f = fixture(() => permission);
  f.add('stable', 'succeeded', 'terminal');
  f.add('active', 'succeeded', 'live');
  f.messages.set('other', { ...f.messages.get('stable')!, id: 'other', sessionId: 'other' });
  const reads: string[] = [];
  let live = true;
  const info = (dataAvailability: 'available' | 'unavailable' = 'available') =>
    ({ dataAvailability }) as Awaited<ReturnType<AgentClient['verifyConnection']>>;
  f.client.verifyConnection = async () => info();
  f.client.getRun = async (id) => {
    reads.push(id);
    const isActive = live && id === 'live';
    return {
      id,
      originStoreId: 'store',
      originCommandId: `work-${id}`,
      sessionId: f.scope.sessionId,
      status: isActive ? 'running' : 'completed',
      isActive,
      createdAt: 1000,
      finishedAt: isActive ? null : 3000,
      reason: null,
    };
  };
  const read = (messageIds: string[]) =>
    f.manager.runs({
      method: 'toolMessages.runs',
      generation: f.scope.generation,
      viewSelection: f.scope.viewSelection,
      historyEpoch: f.scope.historyEpoch,
      readId: crypto.randomUUID(),
      messageIds,
    });
  expect((await read(['stable', 'active'])).runs.map(({ status }) => status)).toEqual([
    'completed',
    'running',
  ]);
  f.manager.release(true);
  f.scope = { ...f.scope, sessionId: 'other', viewSelection: 3 };
  expect((await read(['other'])).runs[0]?.sessionId).toBe('other');
  f.manager.release(true);
  f.scope = { ...f.scope, sessionId: 's', viewSelection: 4 };
  live = false;
  expect((await read(['stable', 'active'])).runs.map(({ status }) => status)).toEqual([
    'completed',
    'completed',
  ]);
  expect(reads).toEqual(['terminal', 'live', 'terminal', 'live']);
  f.messages.set('revised', { ...f.messages.get('stable')!, id: 'revised' });
  await read(['revised']);
  expect(reads).toHaveLength(5);
  let verification = 0;
  f.client.verifyConnection = async () => info(++verification === 1 ? 'available' : 'unavailable');
  await expect(read(['revised'])).rejects.toMatchObject({ code: 'native_selection_changed' });
  expect(reads).toHaveLength(5);
  f.client.verifyConnection = async () => info();
  f.scope = { ...f.scope, historyEpoch: 1 };
  await read(['revised']);
  expect(reads).toHaveLength(6);
  f.client.verifyConnection = async () => {
    permission = false;
    return info('unavailable');
  };
  f.client.getRun = async () => {
    throw new ClientError('permission_denied');
  };
  await expect(read(['revised'])).rejects.toMatchObject({ code: 'permission_denied' });
});

test('restored source and sealed Fork ask_user receipts preserve the original questions and human answers as read-only facts', async () => {
  const f = fixture();
  f.add('restored-ask', 'succeeded', 'original-run', 'ask_user');
  const call = f.messages.get('call-restored-ask')!,
    message = f.messages.get('restored-ask')!,
    execution = f.executions.get('execution-restored-ask')!;
  const questions = [{ question: '保留哪个实现？', options: [{ label: '原PC界面' }] }];
  call.toolCalls![0]!.arguments = JSON.stringify({ questions });
  message.content = JSON.stringify({ answer: '原PC界面', answers: { q1: '原PC界面' } });
  execution.originStoreId = 'original-store';
  execution.result = { outcome: 'succeeded', content: message.content };
  f.client.getRun = async () => {
    throw Error('source_run_state_must_not_be_read');
  };
  try {
    const direct = await f.list([message.id]);
    expect(direct.entries[0]!.ask).toEqual({
      questions: [{ id: 'q1', question: questions[0]!.question }],
      summary: '原PC界面',
      answers: { q1: '原PC界面' },
    });
    for (const row of [call, message]) {
      row.originMessage = {
        storeId: 'original-store',
        sessionId: 'source',
        messageId: `original-${row.id}`,
        runId: 'original-run',
      };
      row.runId = null;
    }
    execution.sessionId = 'source';
    execution.authorization = { dispatched: false };
    const sealed = await f.list([message.id]);
    expect(sealed.entries[0]!.ask).toEqual(direct.entries[0]!.ask);
    expect(sealed.entries[0]!.authorization).toBeUndefined();
    expect(message.originMessage!.storeId).toBe('original-store');
    execution.toolCallId = message.toolCallId;
    execution.toolInput = { questions };
    f.messages.delete(call.id);
    expect((await f.list([message.id])).entries[0]!.ask).toEqual(direct.entries[0]!.ask);
    expect(f.reads).toEqual([execution.id, execution.id, execution.id]);
  } finally {
    f.manager.release();
  }
});
test('a single ask_user receipt recovers its original title when the Model call is outside the history page', async () => {
  const f = fixture();
  f.add('one-question', 'succeeded', 'one-question', 'ask_user');
  const message = f.messages.get('one-question')!;
  const originalCall = f.messages.get('call-one-question')!;
  const execution = f.executions.get('execution-one-question')!;
  const question = '你希望采用哪些方案？';
  const options = ['方案一', '方案二', '方案三'].map((label) => ({ label, description: label }));
  const input = { questions: [{ question, options, multiple: true }] };
  const labels = options.map(({ label }) => label);
  const result = JSON.stringify({ answer: labels.join(', '), answers: { q1: labels } });
  const expected = {
    questions: [{ id: 'q1', question }],
    summary: labels.join(', '),
    answers: { q1: labels.join(', ') },
  };
  message.content = result;
  execution.result = { outcome: 'succeeded', content: result };
  execution.toolCallId = message.toolCallId;
  execution.toolInput = input;
  f.messages.delete(originalCall.id);

  expect((await f.list([message.id])).entries[0]!.ask).toEqual(expected);
  message.content = result.slice(0, 15);
  message.deferredText = {
    bytes: String(Buffer.byteLength(result)),
    sha256: createHash('sha256').update(result).digest('hex'),
  };
  expect((await f.list([message.id])).entries[0]!.ask).toEqual(expected);

  originalCall.toolCalls![0]!.arguments = JSON.stringify(input);
  f.messages.set(originalCall.id, originalCall);
  expect((await f.list([message.id])).entries[0]!.ask).toEqual(expected);
  originalCall.toolCalls![0]!.arguments = JSON.stringify({
    questions: [{ ...input.questions[0], question: '另一个问题' }],
  });
  expect((await f.list([message.id])).entries[0]!.ask?.questions).toEqual([]);
  originalCall.toolCalls!.push({ ...originalCall.toolCalls![0]! });
  expect((await f.list([message.id])).entries[0]!.ask?.questions).toEqual([]);
  f.messages.delete(originalCall.id);
  execution.toolCallId = 'other-call';
  expect((await f.list([message.id])).entries[0]!.ask?.questions).toEqual([]);
});

test('known ask_user receipts keep the actual human answer and information cancellation; an ambiguous request or future version cannot invent question ownership', async () => {
  const f = fixture();
  const questions = [
    {
      question: '选择主线 雪🙂',
      options: [
        { label: '保留原代码', description: '完整迁入' },
        { label: '继续阅读', description: '查看源码' },
      ],
    },
    {
      question: '补充约束',
      options: [
        { label: 'macOS', description: '宿主优先' },
        { label: '等待', description: '暂缓' },
      ],
    },
  ];
  const set = (id: string, value: unknown) => {
    f.add(id, 'succeeded', `run-${id}`, 'ask_user');
    f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify({ questions });
    const content = JSON.stringify(value);
    f.messages.get(id)!.content = content;
    f.executions.get(`execution-${id}`)!.result = { outcome: 'succeeded', content };
  };
  set('answered', {
    answer: '选择主线 雪🙂: 保留原代码\n补充约束:  原文 雪🙂\r\n',
    answers: { q1: '保留原代码', q2: ' 原文 雪🙂\r\n' },
  });
  const answered = (await f.list(['answered'])).entries[0]!;
  expect(answered.ask?.questions).toEqual([
    { id: 'q1', question: questions[0]!.question },
    { id: 'q2', question: questions[1]!.question },
  ]);
  expect(answered.ask?.answers).toEqual({ q1: '保留原代码', q2: ' 原文 雪🙂\r\n' });
  expect(answered.status).toBe('succeeded');
  set('answered-multiple', {
    answer: '选择主线 雪🙂: 保留原代码, 继续阅读, 测试, 文档, 补充原文\n补充约束: macOS',
    answers: { q1: ['保留原代码', '继续阅读', '测试', '文档', '补充原文'], q2: 'macOS' },
  });
  f.messages.get('call-answered-multiple')!.toolCalls![0]!.arguments = JSON.stringify({
    questions: [
      {
        ...questions[0],
        multiple: true,
        options: [
          ...questions[0]!.options,
          { label: '测试', description: '验证' },
          { label: '文档', description: '说明' },
        ],
      },
      questions[1],
    ],
  });
  expect((await f.list(['answered-multiple'])).entries[0]!.ask?.answers).toEqual({
    q1: '保留原代码, 继续阅读, 测试, 文档, 补充原文',
    q2: 'macOS',
  });
  set('cancelled-info', { cancelled: true });
  const cancelled = (await f.list(['cancelled-info'])).entries[0]!;
  expect(cancelled.ask?.cancelled).toBe(true);
  expect(cancelled.status).toBe('succeeded');
  f.messages
    .get('call-answered')!
    .toolCalls!.push({ ...f.messages.get('call-answered')!.toolCalls![0]! });
  expect((await f.list(['answered'])).entries[0]!.ask?.questions).toEqual([]);
  expect((await f.list(['answered'])).entries[0]!.ask?.summary).toBe(answered.ask?.summary);
  f.executions.get('execution-answered')!.definitionVersion = 'future';
  expect((await f.list(['answered'])).entries[0]!.ask).toBeUndefined();
});

test('only exact Core pre-dispatch freshness receipts gain neutral display facts, including cold original history', async () => {
  const f = fixture();
  const make = (id: string, code = 'context_refresh_required') => {
    f.add(id, 'failed', id, 'files.read');
    const message = f.messages.get(id)!,
      execution = f.executions.get(`execution-${id}`)!;
    message.content = code;
    execution.result = {
      outcome: 'failed',
      content: code,
      details: { code, adapterAttempted: false, dispatchCommitted: false },
    };
    execution.authorization = { dispatched: false };
    return { message, execution };
  };
  try {
    make('context');
    make('capability', 'capability_refresh_required');
    make('forged-dispatched').execution.authorization = { dispatched: true };
    delete make('missing-dispatch').execution.authorization;
    make('missing-adapter-proof').execution.result = {
      outcome: 'failed',
      content: 'context_refresh_required',
      details: { code: 'context_refresh_required', dispatchCommitted: false },
    };
    make('wrong-code', 'approval_denied');
    make('body-only').execution.result = { outcome: 'failed', content: 'context_refresh_required' };
    const inconsistent = make('inconsistent');
    inconsistent.execution.result = {
      outcome: 'failed',
      content: 'context_refresh_required',
      details: {
        code: 'capability_refresh_required',
        adapterAttempted: false,
        dispatchCommitted: false,
      },
    };
    const unknown = make('unknown');
    unknown.execution.status = 'outcome_unknown';
    unknown.execution.result = {
      outcome: 'outcome_unknown',
      content: unknown.message.content,
      details: {
        code: 'context_refresh_required',
        adapterAttempted: false,
        dispatchCommitted: false,
      },
    };
    const cancelled = make('cancelled-refresh');
    cancelled.execution.status = 'cancelled';
    cancelled.execution.result = {
      outcome: 'cancelled',
      content: cancelled.message.content,
      details: {
        code: 'context_refresh_required',
        adapterAttempted: false,
        dispatchCommitted: false,
      },
    };
    const success = make('successful-refresh');
    success.execution.status = 'succeeded';
    success.execution.result = {
      outcome: 'succeeded',
      content: success.message.content,
      details: {
        code: 'context_refresh_required',
        adapterAttempted: false,
        dispatchCommitted: false,
      },
    };
    for (const id of ['cancelled-refresh', 'successful-refresh'])
      expect((await f.list([id])).entries[0]?.decisionRefresh).toBeUndefined();
    const ids = [
      'context',
      'capability',
      'forged-dispatched',
      'missing-dispatch',
      'missing-adapter-proof',
      'wrong-code',
      'body-only',
      'inconsistent',
      'unknown',
    ];
    const original = structuredClone([...f.executions.values()]);
    const entries = (await f.list(ids)).entries;
    expect(entries.map((entry) => entry.decisionRefresh)).toEqual([
      'context_refresh_required',
      'capability_refresh_required',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(entries.map((entry) => entry.status)).toEqual([
      ...Array(8).fill('failed'),
      'outcome_unknown',
    ]);
    expect([...f.executions.values()]).toEqual(original);
    // A cold restored view proves the original Execution, without gaining current approval authority.
    f.scope = { ...f.scope, storeId: 'restored' };
    f.messages.get('context')!.originMessage = {
      storeId: 'store',
      sessionId: 's',
      messageId: 'original-context',
      runId: 'context',
    };
    const cold = (await f.list(['context'])).entries[0]!;
    expect(cold.decisionRefresh).toBe('context_refresh_required');
    expect(cold.status).toBe('failed');
    expect(cold.authorization).toBeUndefined();
    f.executions.get('execution-context')!.runId = 'unrelated-run';
    await expect(f.list(['context'])).rejects.toMatchObject({
      code: 'tool_message_identity_mismatch',
    });
  } finally {
    f.manager.release();
  }
});

test('current context uses the original request forecast and full window, independently of cached or cumulative usage', async () => {
  const f = fixture();
  const message: Message = {
    id: 'context-message',
    sessionId: 's',
    runId: 'run',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    content: 'answer',
    sourceIds: ['model'],
  };
  f.messages.set(message.id, message);
  f.executions.set('model', {
    id: 'model',
    originStoreId: 'store',
    sessionId: 's',
    runId: 'run',
    kind: 'model',
    definitionId: 'route',
    definitionVersion: '1',
    resultRevision: '1',
    cancelRequestedAt: null,
    status: 'succeeded',
    result: { content: 'answer', usage: { inputTokens: 100000, cachedInputTokens: 99000 } },
  } as Execution);
  const reads: unknown[] = [];
  let failure: ClientError | undefined;
  let legacy = false;
  let source = 'reported_baseline';
  let window: number | undefined = 500;
  const breakdown = {
    mcpTools: 4,
    systemTools: 6,
    systemPrompt: 10,
    skills: 0,
    messages: 5,
    projectFiles: 0,
    other: 0,
    mcpToolCount: 1,
    mcpToolNames: ['lookup'],
    projectFileCount: 0,
    projectFileNames: [],
  };
  const matchingModel = { id: 'route', modelCapabilities: { contextWindowTokens: 500 } };
  let fallbackRun: Pick<Run, 'id' | 'sessionId' | 'originStoreId' | 'configuration'> = {
    id: 'run',
    sessionId: 's',
    originStoreId: 'store',
    configuration: { snapshot: { configuration: { models: [matchingModel] } } },
  };
  const runReads: string[] = [];
  const stateReads: string[] = [];
  Object.assign(f.client, {
    getContextEstimate: async (
      sessionId: string,
      query: { includeBreakdown?: 'true'; includeModelBinding?: 'true' },
    ) => {
      reads.push([sessionId, query]);
      if (failure) throw failure;
      if (legacy && query.includeBreakdown) throw new ClientError('invalid_request');
      return {
        storeId: 'store',
        sessionId: 's',
        runId: 'run',
        modelId: 'route',
        modelInputExecutionId: 'model',
        contextSelectionId: 'selected',
        source,
        ...(query.includeModelBinding && source === 'reported_baseline'
          ? { modelBindingDigest: 'a'.repeat(64) }
          : {}),
        totalInputTokens: 340,
        contextWindowTokens: window,
        usableInputTokens: 100,
        utilization: 3.4,
        cumulativeUsage: { inputTokens: 1000000, cachedInputTokens: 990000 },
        ...(query.includeBreakdown ? { breakdown } : {}),
      };
    },
    getRun: async (id: string) => {
      runReads.push(id);
      return fallbackRun;
    },
    getView: async () => {
      throw Error('forecast loaded full history to check metadata');
    },
    getSessionState: async (sessionId: string) => {
      stateReads.push(sessionId);
      return {
        storeId: 'store',
        session: { id: 's', workspaceId: 'w', contextSelectionId: 'selected', deletedAt: null },
      };
    },
  });
  const request = {
    method: 'toolMessages.contextUsage' as const,
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    readId: 'context-read',
    messageIds: [message.id],
  };
  const result = await f.manager.contextUsage({ ...request, messageIds: [...request.messageIds] });
  expect(reads).toEqual([
    [
      's',
      {
        storeId: 'store',
        executionId: 'model',
        includeBreakdown: 'true',
        includeModelBinding: 'true',
      },
    ],
  ]);
  expect(stateReads).toEqual(['s']);
  expect(result.context).toEqual({
    modelId: 'route',
    contextSelectionId: 'selected',
    totalInputTokens: 340,
    reportedBaseline: true,
    modelBindingDigest: 'a'.repeat(64),
    contextWindowTokens: 500,
    breakdown,
  });
  expect(JSON.stringify(result)).not.toContain('cachedInputTokens');
  expect(JSON.stringify(result)).not.toContain('answer');
  expect(runReads).toEqual([]);
  expect(decodeNativeRequest(request)).toEqual(request);
  expect(decodeNativeRequest({ ...request, messageIds: [] })).toEqual({
    ...request,
    messageIds: [],
  });
  for (const invalid of [
    { ...request, messageIds: ['a', 'b'] },
    { ...request, viewSelection: 0 },
    { ...request, historyEpoch: -1 },
    { ...request, path: 'arbitrary' },
  ])
    expect(() => decodeNativeRequest(invalid)).toThrow();

  const read = () => f.manager.contextUsage(request);
  legacy = true;
  expect((await read()).context).toEqual({
    modelId: 'route',
    contextSelectionId: 'selected',
    totalInputTokens: 340,
    reportedBaseline: true,
    contextWindowTokens: 500,
  });
  source = 'local_estimate';
  expect((await read()).context?.totalInputTokens).toBe(340);
  expect((await read()).context?.breakdown).toBeUndefined();
  failure = new ClientError('context_estimate_unavailable');
  expect((await read()).context).toEqual({
    modelId: 'route',
    contextSelectionId: 'selected',
    contextWindowTokens: 500,
  });
  expect(runReads).toEqual(['run']);
  const originalRun = fallbackRun;
  fallbackRun = {
    ...originalRun,
    configuration: { snapshot: { configuration: { models: [matchingModel, matchingModel] } } },
  };
  expect((await read()).context).toEqual({ modelId: 'route', contextSelectionId: 'selected' });
  fallbackRun = { ...originalRun, originStoreId: 'other' };
  await expect(read()).rejects.toMatchObject({ code: 'model_usage_identity_mismatch' });
  failure = new ClientError('network_outcome_unknown');
  await expect(read()).rejects.toMatchObject({ code: 'network_outcome_unknown' });
  expect(runReads).toEqual(['run', 'run', 'run']);

  failure = undefined;
  window = undefined;
  const model = { id: 'route', provider: 'compatible', model: 'custom' };
  fallbackRun = {
    ...originalRun,
    configuration: { snapshot: { configuration: { models: [model] } } },
  };
  f.messages.clear();
  const active = { ...f.executions.get('model')!, status: 'dispatching' as const };
  f.executions.set(active.id, active);
  const activeRequest = { ...request, messageIds: [], activeExecutionId: active.id };
  expect(decodeNativeRequest(activeRequest)).toEqual(activeRequest);
  expect(() => decodeNativeRequest({ ...request, activeExecutionId: active.id })).toThrow();
  expect((await f.manager.contextUsage(activeRequest)).context).toBeUndefined();
  expect(
    (await f.manager.contextUsage(activeRequest, { ...active, originStoreId: 'foreign' })).context,
  ).toBeUndefined();
  const activeResult = await f.manager.contextUsage(activeRequest, active);
  expect(activeResult.context).toMatchObject({
    totalInputTokens: 340,
    contextWindowTokens: 262144,
  });
});

test('a context forecast can use the latest saved reply without waiting for the full history read', async () => {
  const f = fixture();
  const message: Message = {
    id: 'tail-reply',
    sessionId: 's',
    runId: 'run',
    seq: '399',
    role: 'assistant',
    status: 'complete',
    content: 'answer',
    sourceIds: ['model'],
  };
  f.executions.set('model', {
    id: 'model',
    originStoreId: 'store',
    sessionId: 's',
    runId: 'run',
    kind: 'model',
    definitionId: 'route',
    definitionVersion: '1',
    resultRevision: '1',
    cancelRequestedAt: null,
    status: 'succeeded',
    result: { content: 'answer' },
  } as Execution);
  const state = {
    storeId: 'store',
    snapshotCursor: '42',
    session: {
      id: 's',
      workspaceId: 'w',
      contextSelectionId: 'selected',
      deletedAt: null,
      nextSeq: '400',
    },
  };
  let snapshotCursor = state.snapshotCursor;
  let historyMessage = message;
  Object.assign(f.client, {
    getSessionState: async () => ({ ...state, snapshotCursor }),
    listMessages: async (
      sessionId: string,
      options: { upperSeq: string; newestFirst: boolean; limit: number },
    ) => {
      expect(sessionId).toBe('s');
      expect(options).toMatchObject({ upperSeq: '400', newestFirst: true, limit: 24 });
      return [{ ...message, id: 'latest-user', seq: '400', role: 'user' }, historyMessage];
    },
    getContextEstimate: async () => ({
      storeId: 'store',
      sessionId: 's',
      runId: 'run',
      modelId: 'route',
      modelInputExecutionId: 'model',
      contextSelectionId: 'selected',
      snapshotCursor: '42',
      source: 'local_estimate',
      totalInputTokens: 340,
      contextWindowTokens: 500,
    }),
  });
  const read = () =>
    f.manager.contextUsage({
      method: 'toolMessages.contextUsage',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'latest-context',
      messageIds: [],
    });
  expect(f.messages.size).toBe(0);
  expect(await read()).toMatchObject({
    latest: { upperSeq: '400', snapshotCursor: '42' },
    context: { totalInputTokens: 340, contextWindowTokens: 500 },
  });
  const full = '历史回复。'.repeat(8000);
  const deferredText = {
    sha256: createHash('sha256').update(full).digest('hex'),
    bytes: String(Buffer.byteLength(full)),
  };
  historyMessage = { ...message, content: full.slice(0, 2048), deferredText };
  f.executions.set('model', { ...f.executions.get('model')!, result: { content: full } });
  expect((await read()).context?.totalInputTokens).toBe(340);
  historyMessage = { ...historyMessage, deferredText: { ...deferredText, sha256: '0'.repeat(64) } };
  expect((await read()).context).toBeUndefined();
  historyMessage = { ...message, content: full };
  snapshotCursor = '43';
  await expect(read()).rejects.toMatchObject({ code: 'context_selection_changed' });
});

test('context forecasts reject changed selections, departed reads, foreign receipts and invented counts', async () => {
  const f = fixture();
  const message: Message = {
    id: 'context-message',
    sessionId: 's',
    runId: 'run',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    content: 'answer',
    sourceIds: ['model'],
  };
  f.messages.set(message.id, message);
  const execution = {
    id: 'model',
    originStoreId: 'store',
    sessionId: 's',
    runId: 'run',
    kind: 'model',
    definitionId: 'route',
    definitionVersion: '1',
    resultRevision: '1',
    cancelRequestedAt: null,
    status: 'succeeded',
    result: { content: 'answer' },
  } as Execution;
  f.executions.set('model', execution);
  const estimate = {
    storeId: 'store',
    sessionId: 's',
    runId: 'run',
    modelId: 'route',
    modelInputExecutionId: 'model',
    contextSelectionId: 'selected',
    source: 'local_estimate',
    totalInputTokens: 0,
    contextWindowTokens: 500,
  };
  let next: Record<string, unknown> = estimate;
  Object.assign(f.client, {
    getContextEstimate: async () => next,
    getRun: async () => ({ id: 'run', sessionId: 's', originStoreId: 'store' }),
    getSessionState: async () => ({
      storeId: 'store',
      session: { id: 's', workspaceId: 'w', contextSelectionId: 'selected', deletedAt: null },
    }),
  });
  const read = () =>
    f.manager.contextUsage({
      method: 'toolMessages.contextUsage',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'context-read',
      messageIds: [message.id],
    });
  expect((await read()).context?.totalInputTokens).toBe(0);
  next = { ...estimate, contextWindowTokens: undefined };
  expect((await read()).context?.contextWindowTokens).toBeUndefined();
  for (const invalid of [
    { contextSelectionId: 'different' },
    { storeId: 'other' },
    { modelId: 'other-route' },
    { modelInputExecutionId: 'other' },
    { totalInputTokens: -1 },
    { totalInputTokens: Number.NaN },
    { contextWindowTokens: 0 },
  ]) {
    next = { ...estimate, ...invalid };
    await expect(read()).rejects.toBeDefined();
  }
  next = estimate;
  f.executions.set('model', { ...execution, originStoreId: 'other' });
  await expect(read()).rejects.toMatchObject({ code: 'model_usage_identity_mismatch' });
  f.executions.set('model', execution);
  let release!: () => void;
  let signal: AbortSignal | undefined;
  Object.assign(f.client, {
    getContextEstimate: async (
      _sessionId: string,
      _query: unknown,
      options: { signal: AbortSignal },
    ) => {
      signal = options.signal;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return estimate;
    },
  });
  const pending = read();
  while (!release) await Bun.sleep(1);
  f.manager.release();
  release();
  await expect(pending).rejects.toMatchObject({ code: 'native_selection_changed' });
  expect(signal?.aborted).toBe(true);
});

test('Native check authorization produces checking state and preserves human precedence', () => {
  for (const status of ['planned', 'dispatching', 'running'] as const) {
    const authorization = {
      dispatched: false,
      check: {
        executionId: 'check',
        status,
        decision: 'unavailable' as const,
        reason: 'exact check reason',
        requireApproval: false,
      },
    };
    expect(authorizationApproval(authorization)).toMatchObject({
      source: 'auto',
      state: 'checking',
      reason: 'exact check reason',
    });
    expect(
      authorizationApproval({
        ...authorization,
        human: {
          interactionId: 'human',
          state: 'pending',
          revision: '1',
          acceptedDecisionRevision: null,
          accepted: false,
          decision: null,
        },
      }),
    ).toMatchObject({ source: 'user', state: 'awaiting_user', reason: 'exact check reason' });
  }
});

test('only the current check observation supplies an automatic approval state', () => {
  expect(
    authorizationApproval({
      dispatched: false,
      check: {
        executionId: 'current',
        status: 'running',
        decision: 'unavailable',
        reason: 'current checker',
        requireApproval: false,
      },
    }),
  ).toMatchObject({ state: 'checking', reason: 'current checker' });
});

test('known Shell commands use Unicode-safe bounded metadata fragments without changing other metadata budgets', async () => {
  const f = fixture();
  const commands = new Map<string, string>();
  for (let index = 0; index < 32; index++) {
    const id = `command-${index}`;
    f.add(id, 'succeeded', id, index % 2 ? 'shell.execute' : 'shell.launch');
    const command = `printf '\\n'\n${'雪🙂\n\t'.repeat(3000)}\necho ${index}`;
    commands.set(id, command);
    const input = { key: id, command };
    f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify(input);
    f.executions.get(`execution-${id}`)!.toolInput = input;
  }
  let offsets: Record<string, number> = {},
    rounds = 0;
  const complete = new Map<string, string>();
  let ids = [...commands.keys()];
  try {
    while (ids.length) {
      const page = await f.manager.list({
        method: 'toolMessages.list',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: crypto.randomUUID(),
        messageIds: ids,
        commandOffsets: offsets,
      });
      expect(
        Buffer.byteLength(JSON.stringify(page.entries.map((entry) => entry.shellInput?.command))),
      ).toBeLessThan(nativeToolMessagePageBytes);
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(4 * 1048576);
      const next: Record<string, number> = {};
      for (const fact of page.entries) {
        const input = fact.shellInput!;
        expect(input.commandOffset).toBe(offsets[fact.messageId] ?? 0);
        expect(Buffer.byteLength(input.command!)).toBeLessThanOrEqual(nativeShellCommandChunkBytes);
        expect(Buffer.byteLength(JSON.stringify(input.command!)) - 2).toBeLessThanOrEqual(
          nativeShellCommandChunkBytes,
        );
        expect(input.command).not.toContain('\uFFFD');
        complete.set(fact.messageId, (complete.get(fact.messageId) ?? '') + input.command!);
        if (input.commandNextOffset !== null) next[fact.messageId] = input.commandNextOffset!;
        expect(fact.target).toEndWith('…');
      }
      offsets = next;
      ids = Object.keys(next);
      expect(++rounds).toBeLessThan(20);
    }
    expect(rounds).toBeGreaterThan(1);
    expect(complete).toEqual(commands);

    f.add('large-ask', 'succeeded', 'large-ask', 'ask_user');
    const input = { questions: [{ question: 'Question?' }] };
    f.messages.get('call-large-ask')!.toolCalls![0]!.arguments = JSON.stringify(input);
    const content = JSON.stringify({ answer: 'a'.repeat(600000), answers: { q1: 'yes' } });
    f.messages.get('large-ask')!.content = content;
    f.executions.get('execution-large-ask')!.result = { outcome: 'succeeded', content };
    const askPage = await f.list(['large-ask']);
    expect(Buffer.byteLength(JSON.stringify(askPage))).toBeGreaterThan(nativeToolMessagePageBytes);
    expect(askPage.entries[0]?.ask?.summary).toHaveLength(600000);

    const request = {
      method: 'toolMessages.list' as const,
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'owned',
      messageIds: ['command-0'],
      commandOffsets: { 'command-0': 1 },
    };
    expect(decodeNativeRequest(request)).toEqual(request);
    for (const commandOffsets of [
      null,
      [],
      { other: 0 },
      { 'command-0': -1 },
      { 'command-0': 0.5 },
      { 'command-0': 524289 },
    ]) {
      expect(() => decodeNativeRequest({ ...request, commandOffsets })).toThrow(
        'invalid_native_request',
      );
      await expect(f.manager.list({ ...request, commandOffsets } as never)).rejects.toMatchObject({
        code: 'invalid_native_request',
      });
    }
    await expect(
      f.manager.list({ ...request, commandOffsets: { 'command-0': 99999 } }),
    ).rejects.toMatchObject({ code: 'tool_message_command_offset_invalid' });
    await expect(f.manager.list({ ...request, generation: 2 })).rejects.toMatchObject({
      code: 'native_selection_changed',
    });
    // A rejected read released its lease; the same ID remains reusable.
    expect(
      (await f.manager.list({ ...request, commandOffsets: { 'command-0': 0 } })).entries,
    ).toHaveLength(1);
  } finally {
    f.manager.release();
  }
});

test('Native Shell facts separate Tool acceptance, exact Job state, ordered output, stop requests and unverified original records', async () => {
  const f = fixture();
  const receipt = (
    operation: string,
    status: Execution['status'],
    extra: Record<string, unknown> = {},
  ) => {
    const id = `shell-${operation}-${f.executions.size}`;
    f.add(id, status, id, `shell.${operation}`);
    const input: Record<string, string> = ['execute', 'launch'].includes(operation)
      ? { key: id, command: 'printf first\nprintf second\n' }
      : { shellId: id };
    f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify(input);
    const execution = f.executions.get(`execution-${id}`)!;
    execution.toolInput = input;
    const ref = {
      key: id,
      extensionId: 'builtin.shell',
      sessionId: 's',
      originStoreId: 'store',
      commandId: `cmd-${id}`,
      executionId: `job-${id}`,
    };
    const job = {
      id: ref.executionId,
      sessionId: 's',
      originStoreId: 'store',
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
    };
    const details: Record<string, unknown> = { ref, execution: job, ...extra };
    const save = (content = JSON.stringify(details)) => {
      f.messages.get(id)!.content = content;
      execution.result = { outcome: status, content, details } as Execution['result'];
    };
    save();
    const read = async () => {
      const fact = (await f.list([id])).entries[0]!;
      return { fact, message: desktopToolMessage(fact, id, f.messages.get(id)!.content) };
    };
    return { id, execution, details, ref, job, save, read };
  };
  try {
    const foreground = receipt('execute', 'succeeded', {
      stdout: 'first\nsecond\n',
      stderr: 'warning\n',
      stdoutBytes: '13',
      stderrBytes: '8',
      droppedBytes: '0',
      truncated: false,
      timedOut: false,
    });
    expect((await foreground.read()).message).toMatchObject({
      toolName: 'shell_execute',
      status: 'completed',
      shell: {
        operation: 'execute',
        command: 'printf first\nprintf second\n',
        jobStatus: 'succeeded',
        exitCode: 0,
        output: 'first\nsecond\n\nwarning\n',
        outputComplete: true,
      },
    });

    const numeric = receipt('execute', 'succeeded');
    Object.assign(numeric.job, {
      parentExecutionId: numeric.execution.id,
      originCommandId: numeric.ref.commandId,
    });
    Object.assign(numeric.details, {
      session_id: 17,
      status: 'succeeded',
      terminal: true,
      has_more: false,
      output: 'visible output\nwarning\n',
      exit_code: 0,
      execution_id: numeric.execution.id,
      ref: numeric.ref,
      execution: numeric.job,
      stdout: 'visible output\n',
      stderr: 'warning\n',
      truncated: false,
      outputStart: { afterSeq: '0', offset: 0 },
      outputPosition: { afterSeq: '2', offset: 0 },
    });
    numeric.save(
      JSON.stringify({
        session_id: 17,
        status: 'succeeded',
        terminal: true,
        has_more: false,
        output: 'visible output\nwarning\n',
        exit_code: 0,
        execution_id: numeric.execution.id,
      }),
    );
    expect((await numeric.read()).fact.shellResultVerified).toBe(true);
    expect((await numeric.read()).message.shell).toMatchObject({
      operation: 'execute',
      jobStatus: 'succeeded',
      output: 'visible output\nwarning\n',
      outputComplete: true,
    });
    numeric.details.truncated = true;
    expect((await numeric.read()).message.shell?.outputComplete).toBe(false);

    foreground.details.droppedBytes = '2';
    foreground.save();
    expect((await foreground.read()).message.shell).toMatchObject({
      outputComplete: false,
    });

    const current = receipt('execute', 'succeeded', {
      outputFormat: 'model-preview',
      outputLimited: true,
      truncated: false,
    });
    const modelOutput = 'stdout:\n可见输出 🪁\n[Model output preview omitted 123 retained bytes.]';
    current.save(modelOutput);
    expect((await current.read()).message).toMatchObject({
      text: '',
      shell: { output: modelOutput, jobStatus: 'succeeded', exitCode: 0, outputComplete: false },
    });
    const deferred = f.messages.get(current.id)!;
    deferred.content = modelOutput.slice(0, 12);
    deferred.deferredText = {
      bytes: String(Buffer.byteLength(modelOutput)),
      sha256: createHash('sha256').update(modelOutput).digest('hex'),
    };
    expect((await current.read()).fact.shellDisplay).toMatchObject({ output: modelOutput });
    current.job.id = 'unrelated-job';
    current.save(modelOutput);
    expect((await current.read()).fact.shellOutputReceipt).toBeUndefined();
    expect((await current.read()).fact.shellDisplay).toBeUndefined();
    expect((await current.read()).fact.shellOutputError).toBe(true);

    const refused = receipt('execute', 'failed', {
      outputFormat: 'model-preview',
      outputLimited: false,
      truncated: false,
    });
    refused.details.execution = {
      ...refused.job,
      status: 'failed',
      result: {
        outcome: 'failed',
        content: 'Shell failed',
        details: { exitCode: 1, supervisorFailure: 'original shell startup failure' },
      },
    };
    refused.save('');
    expect((await refused.read()).message.shell).toMatchObject({
      output: '',
      jobStatus: 'failed',
      failureReason: 'original shell startup failure',
    });

    const launch = receipt('launch', 'succeeded', { accepted: true, presentation: 'standalone' });
    launch.details.shellId = launch.id;
    delete (launch.details as Record<string, unknown>).execution;
    launch.save();
    expect((await launch.read()).message.shell).toEqual({
      operation: 'launch',
      accepted: true,
      shellId: launch.id,
      jobExecutionId: `job-${launch.id}`,
      command: 'printf first\nprintf second\n',
    });

    const background = receipt('execute', 'succeeded', { accepted: true });
    const backgroundInput = {
      command: 'printf first\nprintf second\n',
      description: '启动输出任务',
      background: true,
    };
    background.execution.toolInput = backgroundInput;
    f.messages.get(`call-${background.id}`)!.toolCalls![0]!.arguments =
      JSON.stringify(backgroundInput);
    background.details.shellId = background.id;
    background.details.shell_id = background.id;
    delete background.details.execution;
    background.save();
    const backgroundResult = await background.read();
    expect(backgroundResult.fact.target).toBe(backgroundInput.command);
    expect(backgroundResult.message.shell).toEqual({
      operation: 'launch',
      accepted: true,
      shellId: background.id,
      jobExecutionId: `job-${background.id}`,
      command: backgroundInput.command,
    });
    expect(backgroundResult.message.shell?.jobStatus).toBeUndefined();
    const acceptedJobId = backgroundResult.fact.shellJobExecutionId!;
    const completedJob: Execution = {
      ...background.execution,
      id: acceptedJobId,
      parentExecutionId: background.execution.id,
      runId: null,
      kind: 'job',
      definitionId: 'shell.command',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: 'Shell completed' },
    };
    f.executions.set(acceptedJobId, completedJob);
    expect((await background.read()).message.shell?.jobStatus).toBe('succeeded');
    for (const mismatch of [
      { id: 'different-job' },
      { parentExecutionId: 'unrelated-tool' },
      { runId: 'unrelated-run' },
      { originStoreId: 'unrelated-store' },
      { sessionId: 'unrelated-session' },
    ]) {
      f.executions.set(acceptedJobId, { ...completedJob, ...mismatch });
      expect((await background.read()).message.shell?.jobStatus).toBeUndefined();
    }
    f.executions.set(acceptedJobId, {
      ...completedJob,
      status: 'failed',
      result: { outcome: 'failed', content: 'Shell failed', details: { exitCode: 7 } },
    });
    expect((await background.read()).message.shell).toMatchObject({
      jobStatus: 'failed',
      exitCode: 7,
    });
    const originalBackground = f.messages.get(background.id)!;
    f.messages.set(background.id, {
      ...originalBackground,
      runId: null,
      originMessage: {
        storeId: 'store',
        sessionId: originalBackground.sessionId,
        messageId: background.id,
        runId: originalBackground.runId ?? null,
      },
    });
    expect((await background.read()).message.shell?.jobStatus).toBeUndefined();
    f.messages.set(background.id, originalBackground);
    const liveBackground = nativeLiveShellInputFact({
      ...background.execution,
      toolCallId: 'repeated',
    })!;
    expect(liveBackground.shellInput).toMatchObject({
      operation: 'launch',
      command: backgroundInput.command,
    });
    expect(liveBackground.target).toBe(backgroundInput.command);
    expect(liveBackground.shellInput?.shellId).toBeUndefined();
    f.messages.get(`call-${background.id}`)!.toolCalls![0]!.arguments = JSON.stringify({
      ...backgroundInput,
      description: 'conflicting purpose',
    });
    const conflicting = await background.read();
    expect(conflicting.fact.target).toBeUndefined();
    expect(conflicting.fact.inputPending).toBe(true);
    expect(conflicting.message.shell?.command).toBeUndefined();

    const keylessForeground = receipt('execute', 'succeeded', {
      stdout: 'first\nsecond\n',
      stderr: '',
      stdoutBytes: '13',
      stderrBytes: '0',
      droppedBytes: '0',
      truncated: false,
      timedOut: false,
    });
    const keylessInput = { command: 'printf first\nprintf second\n', description: '核对输出' };
    keylessForeground.execution.toolInput = keylessInput;
    f.messages.get(`call-${keylessForeground.id}`)!.toolCalls![0]!.arguments =
      JSON.stringify(keylessInput);
    keylessForeground.details.shell_id = keylessForeground.id;
    keylessForeground.save();
    expect((await keylessForeground.read()).message.shell).toMatchObject({
      operation: 'execute',
      shellId: keylessForeground.id,
      command: keylessInput.command,
      jobStatus: 'succeeded',
      output: 'first\nsecond\n',
    });
    keylessForeground.details.shell_id = 'unrelated-handle';
    keylessForeground.save();
    expect((await keylessForeground.read()).message.shell?.jobStatus).toBeUndefined();

    const read = receipt('read', 'succeeded');
    read.job.status = 'running';
    read.job.result = null as never;
    read.details.output = {
      highWaterSeq: '4',
      items: [
        {
          executionId: read.ref.executionId,
          seq: '1',
          throughSeq: '1',
          stream: 'stdout',
          content: 'one\n',
          droppedBytes: null,
        },
        {
          executionId: read.ref.executionId,
          seq: '2',
          throughSeq: '2',
          stream: 'stderr',
          content: 'two\n',
          droppedBytes: null,
        },
        {
          executionId: read.ref.executionId,
          seq: '3',
          throughSeq: '3',
          stream: 'stdout',
          content: 'three\n',
          droppedBytes: null,
        },
      ],
    };
    read.save();
    expect((await read.read()).message).toMatchObject({
      status: 'completed',
      shell: {
        operation: 'read',
        jobStatus: 'running',
        output:
          'one\n\nOutput gap in stdout (byte count unavailable for this page).\ntwo\n\nOutput gap in stderr (byte count unavailable for this page).\nthree\n\nOutput gap in stdout (byte count unavailable for this page).',
        outputComplete: false,
      },
    });
    const wait = receipt('wait', 'succeeded', { timedOut: true });
    wait.job.status = 'running';
    wait.job.result = null as never;
    wait.save();
    expect((await wait.read()).message.shell).toMatchObject({
      operation: 'wait',
      jobStatus: 'running',
      timedOut: true,
      outputComplete: false,
    });
    const stop = receipt('stop', 'succeeded', { cancelRequested: true });
    stop.job.status = 'running';
    stop.job.result = null as never;
    stop.save();
    expect((await stop.read()).message.shell).toMatchObject({
      operation: 'stop',
      jobStatus: 'running',
      cancelRequested: true,
    });

    const timeout = receipt('execute', 'failed', {
      timedOut: true,
      stdout: '',
      stderr: 'deadline',
      stdoutBytes: '0',
      stderrBytes: '8',
      droppedBytes: '0',
      truncated: false,
    });
    timeout.job.status = 'cancelled';
    timeout.job.result = {
      outcome: 'cancelled',
      content: 'Shell cancelled',
      details: { exitCode: 143 },
    };
    timeout.save();
    expect((await timeout.read()).message).toMatchObject({
      status: 'failed',
      shell: { jobStatus: 'cancelled', timedOut: true, exitCode: 143 },
    });
    const observed = receipt('execute', 'cancelled', { cancellationObserved: true });
    observed.job.status = 'cancelled';
    observed.job.result = {
      outcome: 'cancelled',
      content: 'Shell cancelled',
      details: { exitCode: 143 },
    };
    observed.save();
    expect((await observed.read()).message.shell).toMatchObject({
      jobStatus: 'cancelled',
      outputComplete: false,
    });
    expect((await observed.read()).message.shell?.stdout).toBeUndefined();

    const unknown = receipt('execute', 'outcome_unknown', {
      stdout: 'partial\n',
      stderr: '',
      stdoutBytes: '8',
      stderrBytes: '0',
      droppedBytes: '0',
      truncated: false,
      timedOut: false,
    });
    unknown.job.status = 'outcome_unknown';
    unknown.job.result = {
      outcome: 'outcome_unknown',
      content: 'stop unconfirmed',
      details: { exitCode: 0 },
    };
    unknown.save();
    expect((await unknown.read()).message).toMatchObject({
      status: 'unknown',
      shell: { jobStatus: 'outcome_unknown', output: 'partial\n' },
    });
    const malformed = receipt('execute', 'succeeded', {
      stdout: '',
      stderr: '',
      stdoutBytes: '100',
      stderrBytes: '0',
      droppedBytes: '0',
      truncated: false,
      timedOut: false,
    });
    const invalid = await malformed.read();
    expect(invalid.message.shell?.jobStatus).toBeUndefined();
    expect(invalid.message.shell?.outputComplete).toBeUndefined();
    expect(invalid.message.text).toBe('');
    (malformed.execution.result as { details: unknown }).details = { different: true };
    expect((await malformed.read()).fact.shellResultVerified).toBeUndefined();

    for (const mutate of [
      () => {
        foreground.ref.originStoreId = 'foreign';
      },
      () => {
        foreground.ref.originStoreId = 'store';
        foreground.job.id = 'other-job';
      },
      () => {
        foreground.job.id = foreground.ref.executionId;
        foreground.job.definitionVersion = '9';
      },
      () => {
        foreground.job.definitionVersion = '1';
        foreground.job.result.outcome = 'failed';
      },
    ]) {
      mutate();
      foreground.save();
      const result = await foreground.read();
      expect(result.message.shell?.operation).toBe('execute');
      expect(result.message.shell?.jobStatus).toBeUndefined();
      expect(result.message.text).toBe('');
    }
    foreground.execution.definitionVersion = '9';
    foreground.save();
    expect((await foreground.read()).message.shell).toBeUndefined();
    expect((await foreground.read()).message.toolName).toBeUndefined();
  } finally {
    f.manager.release();
  }
});

test('large Shell input belongs to the exact saved Tool even before Model history completes; visible conflicts remain disqualifying', async () => {
  const f = fixture();
  const id = 'large-original';
  f.add(id, 'succeeded', id, 'shell.execute');
  const call = f.messages.get(`call-${id}`)!,
    execution = f.executions.get(`execution-${id}`)!;
  const command = `echo start\n${'雪🙂'.repeat(40000)}\necho end`;
  expect(Buffer.byteLength(command)).toBeGreaterThan(65536);
  call.toolCalls = [];
  call.sourceIds = ['model-original'];
  call.outputBody = {
    kind: 'model_output',
    executionId: 'model-original',
    complete: true,
    contentBytes: '0',
    reasoningBytes: '0',
    toolCallCount: 1,
  };
  // Ordinary Run Tools have no source-Model parentExecutionId.
  execution.parentExecutionId = null;
  execution.toolCallId = 'repeated';
  execution.toolInput = { key: id, command };
  const request = {
    method: 'toolMessages.list' as const,
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    readId: 'large',
    messageIds: [id],
  };
  try {
    let content = '',
      offset = 0;
    do {
      const fact = (await f.manager.list({ ...request, commandOffsets: { [id]: offset } }))
        .entries[0]!;
      expect(fact.shellInput?.commandOffset).toBe(offset);
      expect(fact.shellInput?.command).not.toContain('\uFFFD');
      content += fact.shellInput!.command;
      if (fact.shellInput!.commandNextOffset === null) break;
      offset = fact.shellInput!.commandNextOffset!;
    } while (offset < command.length);
    expect(content).toBe(command);
    const baseline = structuredClone({ call, execution });
    for (const mutate of [
      () => {
        call.outputBody!.complete = false;
      },
      () => {
        call.outputBody!.toolCallCount = 0;
      },
      () => {
        call.outputBody!.readAvailability = 'unsupported';
      },
      () => {
        call.outputBody!.executionId = 'another-model';
      },
      () => {
        call.status = 'incomplete';
      },
      () => {
        delete call.outputBody;
      },
    ]) {
      Object.assign(call, structuredClone(baseline.call));
      Object.assign(execution, structuredClone(baseline.execution));
      mutate();
      expect((await f.manager.list(request)).entries[0]!.shellInput?.command).toBeDefined();
    }
    for (const mutate of [
      () => {
        execution.toolCallId = 'another-call';
      },
      () => {
        call.toolCalls = [
          {
            id: 'repeated',
            name: 'shell.execute',
            arguments: JSON.stringify({ key: id, command: 'different' }),
          },
        ];
      },
      () => {
        call.toolCalls = [
          { id: 'repeated', name: 'shell.launch', arguments: JSON.stringify({ key: id, command }) },
        ];
      },
      () => {
        execution.definitionVersion = '9';
      },
    ]) {
      Object.assign(call, structuredClone(baseline.call));
      Object.assign(execution, structuredClone(baseline.execution));
      mutate();
      const fact = (await f.manager.list(request)).entries[0]!;
      expect(fact.shellInput?.command).toBeUndefined();
    }
    Object.assign(call, structuredClone(baseline.call));
    Object.assign(execution, structuredClone(baseline.execution));
    execution.parentExecutionId = 'child-job-carrier';
    expect((await f.manager.list(request)).entries[0]!.shellInput?.command).toBeDefined();
    f.messages.get(id)!.seq = '100';
    f.messages.set('later-model', {
      id: 'later-model',
      seq: '50',
      role: 'assistant',
      status: 'complete',
      sessionId: 's',
      runId: id,
      content: 'ordinary later prose',
    });
    expect((await f.manager.list(request)).entries[0]!.shellInput?.command).toBeDefined();
    f.messages.delete('later-model');
    const prefix = command.indexOf('🙂');
    await expect(
      f.manager.list({ ...request, commandOffsets: { [id]: prefix + 1 } }),
    ).rejects.toMatchObject({ code: 'tool_message_command_offset_invalid' });
  } finally {
    f.manager.release();
  }
});

test('live Shell request reads use only exact observed Tools and bounded command pages without outcome or authority projection', async () => {
  const f = fixture();
  f.add('live-input', 'planned', 'active-run', 'shell.execute');
  const execution = f.executions.get('execution-live-input')!;
  const command = `printf start\n${'雪🙂\n'.repeat(7000)}\nprintf end`;
  execution.toolCallId = 'actual-live-call';
  execution.toolInput = {
    command,
    key: 'work',
    gui: 'Electron',
    description: '核对\nElectron\u202e',
  };
  let observed: Execution[] = [execution];
  const manager = new NativeToolMessages(
    f.client,
    () => f.scope,
    () => f.messages,
    () => observed,
  );
  const request = {
    method: 'toolMessages.list' as const,
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    readId: 'live-read',
    messageIds: [],
    executionIds: [execution.id],
  };
  try {
    let text = '',
      offset = 0,
      pages = 0;
    do {
      const page = await manager.list({
        ...request,
        commandOffsets: { [`native-execution:${execution.id}`]: offset },
      });
      const fact = page.entries[0]!;
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(524288);
      expect(fact.messageId).toBe(`native-execution:${execution.id}`);
      expect(fact.inputSource).toEqual({
        storeId: 'store',
        sessionId: 's',
        runId: 'active-run',
        toolCallId: 'actual-live-call',
      });
      expect(fact.status).toBe('planned');
      expect(fact.authorization).toBeUndefined();
      expect(fact.shellResultVerified).toBeUndefined();
      expect(fact.shellInput?.guiApplicationName).toBe('Electron');
      expect(fact.shellInput?.guiPurpose).toBe(offset === 0 ? '核对 Electron' : undefined);
      expect(fact.shellInput?.commandOffset).toBe(offset);
      expect(fact.shellInput?.command).not.toContain('\uFFFD');
      expect(Buffer.byteLength(fact.shellInput!.command!)).toBeLessThanOrEqual(8192);
      text += fact.shellInput!.command;
      pages++;
      if (fact.shellInput!.commandNextOffset === null) break;
      offset = fact.shellInput!.commandNextOffset!;
    } while (pages < 20);
    expect(text).toBe(command);
    expect(pages).toBeGreaterThan(1);
    execution.status = 'running';
    execution.authorization = {
      dispatched: false,
      check: {
        executionId: 'check',
        status: 'running',
        decision: 'unavailable',
        reason: 'checking',
        requireApproval: true,
      },
    };
    expect((await manager.list(request)).entries[0]!.shellInput?.command).toBeDefined();
    expect((await manager.list(request)).entries[0]!.authorization).toBeUndefined();
    expect(decodeNativeRequest(request)).toEqual(request);
    for (const change of [
      { messageIds: ['receipt'] },
      { executionIds: [] },
      { executionIds: [execution.id, execution.id] },
      { executionIds: Array(33).fill('tool') },
      { commandOffsets: { [execution.id]: 0 } },
    ])
      expect(() => decodeNativeRequest({ ...request, ...change })).toThrow(
        'invalid_native_request',
      );
    const reads = f.reads.length;
    await expect(manager.list({ ...request, executionIds: ['foreign'] })).rejects.toMatchObject({
      code: 'tool_message_unavailable',
    });
    expect(f.reads).toHaveLength(reads);
    observed = [{ ...execution, definitionVersion: '9' }];
    expect((await manager.list(request)).entries).toEqual([]);
    expect(f.reads).toHaveLength(reads);
    expect(nativeLiveShellInputFact({ ...execution, kind: 'job' })).toBeUndefined();
    observed = [{ ...execution }];
    f.executions.set(execution.id, { ...execution, originStoreId: 'foreign' });
    await expect(manager.list(request)).rejects.toMatchObject({
      code: 'tool_message_identity_mismatch',
    });
    f.executions.set(execution.id, execution);
    let finish!: (value: Execution) => void, signal: AbortSignal | undefined;
    f.client.getExecution = async (_id, options) => {
      signal = options?.signal;
      return new Promise<Execution>((resolve) => {
        finish = resolve;
      });
    };
    const pending = manager.list({ ...request, readId: 'cancel-input' });
    const rejected = pending.catch((error: unknown) => error);
    await Promise.resolve();
    await Promise.resolve();
    manager.close('cancel-input');
    expect(signal?.aborted).toBe(true);
    finish(execution);
    expect(await rejected).toMatchObject({ code: 'native_selection_changed' });
  } finally {
    manager.release();
    f.manager.release();
  }
});

test('MCP operation headers hide internal routing data without changing real returned text', () => {
  const cases = [
    ['mcp.sources.list', '查看 MCP 服务'],
    ['mcp.catalogue.refresh', '刷新 MCP 工具'],
    ['mcp.reconnection', '查看 MCP 重连记录'],
    ['mcp.resources.list', '列出 MCP 资源'],
    ['mcp.resources.read', '读取 MCP 资源'],
    ['mcp.prompts.list', '查看 MCP 提示词'],
    ['mcp.prompts.get', '读取 MCP 提示词'],
  ] as const;
  for (const [definitionId, title] of cases) {
    const fact = {
      definitionId,
      definitionVersion: '1',
      status: 'succeeded' as const,
      target: `mcp-${'b'.repeat(64)} · secret-internal-uri`,
    };
    const display = desktopToolMessage(fact, 'result', 'real returned data');
    expect(display.title).toBe(title);
    expect(display.target).toBeUndefined();
    expect(display.text).toBe('real returned data');
  }
  expect(
    desktopToolMessage(
      {
        definitionId: 'mcp.tools.search',
        definitionVersion: '1',
        status: 'running',
        target: 'release notes',
      },
      'search',
      '',
    ).target,
  ).toBe('release notes');
  expect(
    desktopToolPresentation({
      definitionId: `mcp.service.${'a'.repeat(32)}`,
      definitionVersion: 'digest',
      label: 'MCP · Docs · snake_case',
    }).title,
  ).toBe('调用 MCP 工具 · Docs');
});

test('MCP connection hides the opaque target and reports only a verified completion and name', () => {
  const f = fixture();
  const id = 'mcp-connect';
  const serverId = `mcp-${'b'.repeat(64)}`;
  const configDigest = 'a'.repeat(64);
  f.add(id, 'succeeded', 'run', 'mcp.connect');
  const call = f.messages.get(`call-${id}`)!;
  call.toolCalls![0]!.arguments = JSON.stringify({ serverId });
  const execution = f.executions.get(`execution-${id}`)!;
  execution.toolInput = { serverId };
  execution.result = {
    outcome: 'succeeded',
    content: `original-${id}`,
    details: {
      serverId,
      configDigest,
      operationRef: {
        originStoreId: 'store',
        sessionId: 's',
        extensionId: 'builtin.mcp',
        executionId: 'connection-job',
      },
    },
  };
  const original = structuredClone(execution.result);
  const run = {
    id: 'run',
    sessionId: 's',
    originStoreId: 'store',
    configuration: {
      snapshot: {
        mcp: {
          servers: [{ id: serverId, configDigest }],
          sources: {
            version: 1,
            selection: { serverIds: [serverId] },
            servers: [{ id: serverId, name: 'Docs', configDigest }],
          },
        },
      },
    },
  } as unknown as Run;
  const message = f.messages.get(id)!;
  const fact = (run?: Run) =>
    nativeToolMessageFact({
      execution,
      run,
      message,
      messages: f.messages.values(),
      sessionId: 's',
    })!;
  const confirmed = desktopToolMessage(fact(run), id, message.content);
  expect(confirmed).toMatchObject({ title: '连接 MCP 服务 · Docs · 已连接', text: '' });
  expect(confirmed.target).toBeUndefined();
  expect(execution.result).toEqual(original);
  expect(desktopToolMessage(fact({ ...run, id: 'other' }), id, message.content).title).toBe(
    '连接 MCP 服务 · 已连接',
  );
  expect(
    desktopToolMessage(
      {
        ...fact(run),
        status: 'running',
        mcpConnection: undefined,
        target: serverId,
      },
      id,
      '',
    ).title,
  ).toBe('连接 MCP 服务');
  execution.result = {
    ...execution.result,
    details: {
      serverId,
      configDigest,
      operationRef: { originStoreId: 'foreign', executionId: 'connection-job' },
    },
  };
  const unverified = desktopToolMessage(fact(run), id, message.content);
  expect(unverified.title).toBe('连接 MCP 服务');
  expect(unverified.target).toBeUndefined();
});

test('MCP provider labels use one exact frozen declaration, never source hashes, live settings or nested secrets', () => {
  const hash = 'a'.repeat(64),
    serverId = `mcp-${'b'.repeat(64)}`;
  const execution = { runId: 'run', originStoreId: 'store', sessionId: 's' } as Execution;
  const mcp = {
    servers: [{ id: serverId, configDigest: hash }],
    sources: {
      version: 1,
      selection: { serverIds: [serverId] },
      servers: [
        {
          id: serverId,
          name: 'Original-Docs',
          configDigest: hash,
          transport: { url: 'https://SECRET' },
        },
      ],
    },
  };
  const make = (snapshot: unknown, identity = {}) =>
    ({
      id: 'run',
      originStoreId: 'store',
      sessionId: 's',
      ...identity,
      configuration: { snapshot },
    }) as unknown as Run;
  const read = (run: Run | undefined, id = serverId) =>
    nativeMcpServerName(run, execution, id, hash);
  expect(read(make({ mcp }))).toBe('Original-Docs');
  expect(
    read(
      make({
        roleId: 'general',
        roleVersion: '1',
        roleModelId: null,
        roleToolIds: null,
        configuration: { mcp },
      }),
    ),
  ).toBe('Original-Docs');
  for (const identity of [{ id: 'other' }, { originStoreId: 'foreign' }, { sessionId: 'other' }])
    expect(read(make({ mcp }, identity))).toBeUndefined();
  expect(read(undefined)).toBeUndefined();
  expect(read(make({ configuration: { mcp } }))).toBeUndefined();
  expect(
    read(
      make({
        roleId: 'general',
        roleVersion: '1',
        roleModelId: null,
        roleToolIds: null,
        configuration: { mcp },
        mcp,
      }),
    ),
  ).toBeUndefined();
  expect(read(make({ mcp: { servers: mcp.servers } }))).toBeUndefined();
  expect(read(make({ mcp: { ...mcp, sources: { ...mcp.sources, servers: [] } } }))).toBeUndefined();
  for (const name of [
    '',
    'bad\nname',
    'bad\u202ename',
    '<img src=x>',
    'https://SECRET',
    'x'.repeat(129),
  ]) {
    expect(
      read(
        make({
          mcp: {
            ...mcp,
            sources: { ...mcp.sources, servers: [{ ...mcp.sources.servers[0], name }] },
          },
        }),
      ),
    ).toBeUndefined();
  }
  for (const servers of [
    [mcp.sources.servers[0], mcp.sources.servers[0]],
    [{ ...mcp.sources.servers[0], configDigest: 'c'.repeat(64) }],
  ])
    expect(read(make({ mcp: { ...mcp, sources: { ...mcp.sources, servers } } }))).toBeUndefined();
  expect(
    read(make({ mcp: { servers: [{ id: 'static-docs', configDigest: hash }] } }), 'static-docs'),
  ).toBe('static-docs');
  // Another server with the same name does not replace this execution's identity.
  expect(
    read(
      make({
        mcp: {
          ...mcp,
          sources: {
            ...mcp.sources,
            servers: [...mcp.sources.servers, { ...mcp.sources.servers[0], id: 'other' }],
          },
        },
      }),
    ),
  ).toBe('Original-Docs');
});

test('verified full MCP names have bounded Unicode-safe plain text without terminal or direction controls', () => {
  expect(nativeMcpToolName('雪🙂'.repeat(200))).toBe(`${'雪🙂'.repeat(128)}…`);
  expect(nativeMcpToolName('\n\u202e\t')).toBeUndefined();
  expect(
    nativeMcpToolName(
      `${String.fromCharCode(27)}]8;;https://secret.invalid${String.fromCharCode(7)}search${String.fromCharCode(27)}]8;;${String.fromCharCode(7)}`,
    ),
  ).toBe('search');
});

test('Trace categories follow exact tool definitions without changing individual names or interpreting external labels', () => {
  for (const definitionId of [
    'mcp.sources.list',
    'mcp.connect',
    'mcp.catalogue.refresh',
    'mcp.tools.search',
    'mcp.resources.list',
    'mcp.resources.read',
    'mcp.prompts.list',
    'mcp.prompts.get',
    `mcp.docs.${'a'.repeat(32)}`,
    `mcp.mcp-${'b'.repeat(64)}.${'c'.repeat(32)}`,
  ]) {
    for (const definitionVersion of ['1', 'future']) {
      const source = { definitionId, definitionVersion, label: 'MCP · qa-names-7e · add' };
      const presentation = desktopToolPresentation(source);
      const category = /\.[a-f0-9]{32}$/.test(definitionId) ? 'mcp' : undefined;
      expect(presentation.toolSummaryCategory).toBe(category);
      for (const status of [
        'planned',
        'running',
        'succeeded',
        'failed',
        'cancelled',
        'outcome_unknown',
      ] as const) {
        const message = desktopToolMessage({ ...source, status }, 'original', 'original output');
        expect(message.toolSummaryCategory).toBe(category);
        expect(message.title).toBe(presentation.title);
        expect(message.text).toBe('original output');
        expect(message.status === 'completed').toBe(status === 'succeeded');
      }
    }
  }
  for (const definitionVersion of ['1', 'future'])
    expect(
      desktopToolPresentation({ definitionId: 'skills.load', definitionVersion }),
    ).toMatchObject({
      ...(definitionVersion === '1' ? { toolSummaryCategory: 'skill' } : {}),
      title: '加载技能',
    });
  for (const definitionId of [
    'skills.resource',
    'skills.activate',
    'mcp.source.connection',
    'mcp.connection',
    'mcp.tools.snapshots',
    'mcp.tools',
    'mcp.not-a-tool',
    'ordinary.tool',
    'mcp.docs.not-a-hash',
  ])
    expect(
      desktopToolPresentation({
        definitionId,
        definitionVersion: '1',
        label: 'MCP · secret tool · load_skill',
      }).toolSummaryCategory,
    ).toBeUndefined();
});
