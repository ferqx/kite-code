import { expect, test } from 'bun:test';
import type { JobDefinition, ToolContext } from '@kite-ai/agent/extensions';
import { createShellExtension } from '@kite-ai/agent/shell';
import type { Execution, Run } from '@kite-ai/client';
import { nativeMcpServerName, nativeMcpToolName } from '../electron/mcp-tool-label';
import { decodeNativeRequest } from '../electron/native-ipc';
import { nativeLiveShellInputFact, nativeToolMessageFact } from '../electron/tool-message-fact';
import { NativeToolMessages } from '../electron/tool-messages';
import { desktopToolMessage, desktopToolPresentation } from '../src/native-tool-messages';
import { desktopTranscript } from '../src/native-transcript';
import type { NativeToolMessageFact } from '../src/tool-messages-bridge';
import { registerAgentsTests } from './native-tool-messages/agents.cases';
import { registerContextTests } from './native-tool-messages/context.cases';
import { registerFilesTests } from './native-tool-messages/files.cases';
import { fixture } from './native-tool-messages/fixture';

registerAgentsTests();
registerFilesTests();
registerContextTests();

test('unavailable model tools show one name and a localized reason', () => {
  const row = desktopToolMessage(
    { definitionId: 'exec_command', definitionVersion: 'unavailable', status: 'failed' },
    'id',
    'tool_not_available',
  );
  expect(row.title).toBe('exec_command');
  expect(row.target).toBeUndefined();
  expect(row.text).toBe('工具不可用');
});

test('an unrecognized failed tool does not repeat its name as a target', () => {
  const row = desktopToolMessage(
    {
      definitionId: 'exec_command',
      definitionVersion: '1',
      status: 'failed',
      target: 'exec_command',
    },
    'id',
    'tool_not_available',
  );
  expect(row.title).toBe('exec_command');
  expect(row.target).toBeUndefined();
});

test('only a verified page operation can restore a browser card from a settled local turn', () => {
  const f = fixture();
  f.add('browser', 'succeeded', 'run', 'browser.execute');
  const message = f.messages.get('browser')!;
  const execution = f.executions.get('execution-browser')!;
  const operation = {
    definitionId: 'browser.open',
    commandId: 'command',
    executionId: 'operation',
    outcome: 'succeeded',
  };
  const factFor = (
    operations: (typeof operation)[],
    definitionId = 'browser.execute',
    outcome: 'succeeded' | 'failed' = 'succeeded',
    evidence: Record<string, unknown> = {},
  ) =>
    nativeToolMessageFact({
      execution: {
        ...execution,
        definitionId,
        status: outcome,
        result: {
          outcome,
          content: message.content,
          details: { operations, ...evidence },
        } as Execution['result'],
      },
      message,
      messages: f.messages.values(),
      sessionId: 's',
    })!;
  const rowFor = (fact: NativeToolMessageFact, active = false, storeId = 'store') =>
    desktopTranscript({
      storeId,
      sessionId: 's',
      messages: [message],
      tools: [fact],
      runs: [
        {
          id: 'run',
          sessionId: 's',
          originStoreId: 'store',
          status: active ? 'running' : 'completed',
          isActive: active,
          createdAt: 1,
          finishedAt: active ? null : 2,
          reason: null,
        },
      ],
      traceTurns: true,
    }).messages.find((item) => item.id === message.id);
  const project = (fact: NativeToolMessageFact, active = false, storeId = 'store') =>
    rowFor(fact, active, storeId)?.browserPageReceipt;
  const fact = factFor([operation]);
  const browserTask = {
    id: crypto.randomUUID(),
    pages: [crypto.randomUUID()],
    phase: 'handoff' as const,
  };
  const close = { ...operation, definitionId: 'browser.close' };
  const receipt = factFor([operation, close], 'browser.execute', 'succeeded', { browserTask });
  expect(rowFor(receipt, true)?.browserTask).toEqual(browserTask);
  expect(rowFor(receipt, false)?.browserTask).toEqual(browserTask);
  const handoff = { ...browserTask, handoffPage: browserTask.pages[0]! };
  for (const phase of ['finish', 'ended', 'handoff'] as const) {
    const task = { ...browserTask, phase };
    const confirmed = factFor([operation, close], 'browser.execute', 'failed', {
      browserTask: task,
      releaseConfirmed: true,
    });
    expect(rowFor(confirmed)?.browserTask).toEqual(task);
    expect(
      factFor([operation], 'browser.execute', 'failed', {
        browserTask: task,
        releaseConfirmed: true,
      }).browserTask,
    ).toBeUndefined();
    expect(
      factFor([operation, close], 'browser.execute', 'failed', {
        browserTask: task,
        value: { releaseConfirmed: true },
      }).browserTask,
    ).toBeUndefined();
  }
  expect(
    factFor([operation, close], 'browser.execute', 'succeeded', { browserTask: handoff })
      .browserTask,
  ).toEqual(handoff);
  expect(rowFor(receipt, false, 'other-store')?.browserTask).toBeUndefined();
  expect(rowFor({ ...receipt, authorization: { dispatched: false } })?.browserTask).toBeUndefined();
  for (const unsafe of [
    factFor([operation], 'browser.execute', 'succeeded', { browserTask }),
    factFor([operation, close], 'browser.execute', 'succeeded', {
      browserTask: { ...handoff, handoffPage: crypto.randomUUID() },
    }),
    factFor([operation, close], 'browser.execute', 'succeeded', {
      browserTask: { ...handoff, phase: 'finish' },
    }),
    factFor([close], 'browser.execute', 'succeeded', { value: { browserTask } }),
    factFor([close], 'browser.structured.tabs', 'succeeded', { browserTask }),
    factFor([close], 'browser.execute', 'failed', { browserTask }),
    factFor([{ ...close, outcome: 'failed' }], 'browser.execute', 'succeeded', { browserTask }),
    factFor([close], 'browser.execute', 'succeeded', {
      browserTask: { ...browserTask, pages: ['https://example.test'] },
    }),
  ])
    expect(unsafe.browserTask).toBeUndefined();
  expect(project(fact)).toBe(true);
  expect(project({ ...fact, authorization: { dispatched: false } })).toBeUndefined();
  expect(project(fact, true)).toBeUndefined();
  expect(project(fact, false, 'other-store')).toBeUndefined();
  expect(project({ ...fact, executionId: 'other-execution' })).toBeUndefined();
  expect(project(factFor([]))).toBeUndefined();
  const listOnly = factFor([]);
  expect(rowFor(listOnly, true)?.browserNoPage).toBe(true);
  expect(rowFor(listOnly, false)?.browserNoPage).toBe(true);
  expect(rowFor(listOnly, false, 'other-store')?.browserNoPage).toBeUndefined();
  expect(rowFor(factFor([], 'browser.execute', 'failed'))?.browserNoPage).toBe(true);
  expect(rowFor(factFor([operation], 'browser.execute', 'failed'))?.browserNoPage).toBeUndefined();
  expect(rowFor(fact)?.browserNoPage).toBeUndefined();
  expect(rowFor(receipt)?.browserNoPage).toBeUndefined();
  expect(project(factFor([], 'browser.structured.tabs'))).toBeUndefined();
  expect(project(factFor([{ ...operation, outcome: 'failed' }]))).toBeUndefined();
  expect(project(factFor([{ ...operation, executionId: '' }]))).toBeUndefined();
  expect(
    project(factFor([{ ...operation, definitionId: 'browser.code_session' }])),
  ).toBeUndefined();
  expect(factFor([operation], 'files.read').browserPageReceipt).toBeUndefined();
  const deferred = { ...factFor([]), deferredReceipt: true as const };
  expect(project(deferred)).toBeUndefined();
  expect(project({ ...deferred, definitionId: 'browser.structured.tabs' })).toBeUndefined();
  expect(project({ ...deferred, definitionId: 'browser.structured.navigate' })).toBe(true);
  expect(
    project({ ...deferred, definitionId: 'browser.structured.navigate', definitionVersion: '2' }),
  ).toBeUndefined();
  expect(
    project({ ...deferred, definitionId: 'browser.structured.navigate', status: 'failed' }),
  ).toBeUndefined();
  const partial = factFor(
    [operation, { ...operation, definitionId: 'browser.click', outcome: 'failed' }],
    'browser.execute',
    'failed',
  );
  expect(project(partial)).toBe(true);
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
  ).toBe('调用 MCP 工具 · Docs · snake_case');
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

for (const outputReadable of [true, false])
  test(`model Shell stop projects a verified original Job when output is ${outputReadable ? 'saved' : 'unavailable'}`, async () => {
    const f = fixture();
    f.add('stop-receipt', 'cancelled', 'run', 'shell.execute');
    const message = f.messages.get('stop-receipt')!;
    const execution = {
      ...f.executions.get('execution-stop-receipt')!,
      rootWorkCommandId: 'root-command',
      rootWorkSeq: '1',
    };
    const ref = {
      originStoreId: 'store',
      sessionId: 's',
      extensionId: 'builtin.shell',
      key: 'original-shell',
      commandId: 'job-command',
      executionId: 'job',
    };
    const job: JobDefinition = {
      id: 'shell.command',
      version: '1',
      description: 'Test-owned Job',
      inputSchema: { type: 'object' },
      start() {
        throw Error('must_not_restart');
      },
      async *observe() {},
      async cancel() {
        throw Error('must_not_cancel_again');
      },
      async dispose() {},
    };
    const shell = createShellExtension({ job }).tools!.find((tool) => tool.id === 'shell.execute')!;
    const controller = new AbortController();
    const records = new Map();
    const receipt = await shell.execute({ key: ref.key, command: 'stop-receipt 雪🙂' }, {
      executionId: execution.id,
      signal: controller.signal,
      readDecisionToolResults: async () => [],
      records: {
        get: (key: string) => records.get(key) ?? null,
        write: (record: { key: string }) => records.set(record.key, record),
      },
      operations: {
        ensure: async () => ref,
        waitAny: async () => {
          controller.abort();
          throw controller.signal.reason;
        },
        get: async () => ({
          id: ref.executionId,
          status: 'cancelled',
          kind: 'job',
          definitionId: 'shell.command',
          definitionVersion: '1',
          originStoreId: ref.originStoreId,
          sessionId: ref.sessionId,
          originCommandId: ref.commandId,
          rootWorkCommandId: execution.rootWorkCommandId,
          rootWorkSeq: execution.rootWorkSeq,
          parentExecutionId: execution.id,
          result: { outcome: 'cancelled', content: 'confirmed stop', details: { exitCode: 130 } },
        }),
        readOutput: async () => {
          if (!outputReadable) throw Error('output_unavailable');
          return {
            highWaterSeq: '1',
            items: [
              {
                executionId: ref.executionId,
                seq: '1',
                throughSeq: '1',
                stream: 'stdout',
                droppedBytes: '0',
                content: 'original output\n',
              },
            ],
          };
        },
      },
    } as unknown as ToolContext);
    message.content = receipt.content;
    const fact = nativeToolMessageFact({
      execution: { ...execution, result: JSON.parse(JSON.stringify(receipt)) },
      message,
      messages: f.messages.values(),
      sessionId: 's',
    })!;
    expect(fact.shellSession).toMatchObject({ jobExecutionId: ref.executionId, terminal: true });
    const rendered = desktopToolMessage(fact, message.id, message.content);
    expect(rendered).toMatchObject({
      status: 'cancelled',
      shell: {
        jobStatus: 'cancelled',
        outputComplete: outputReadable,
        ...(outputReadable ? { output: 'original output\n' } : {}),
      },
    });
    expect(rendered.shell?.exitCode).toBeUndefined();
  });

test('original MCP body is loaded only on disclosure, from the exact saved artifact without an RPC', async () => {
  const f = fixture();
  f.add('saved', 'succeeded', 'saved', 'mcp.resources.read');
  const e = f.executions.get('execution-saved')!;
  e.authorization = { dispatched: true };
  const text = 'FIRST' + '界'.repeat(12000) + 'LAST';
  const ref = {
    id: 'saved-output',
    mediaType: 'text/plain; charset=utf-8',
    scope: { kind: 'execution', id: e.id },
    size: String(Buffer.byteLength(text)),
  };
  e.result = {
    outcome: 'succeeded',
    content: 'original-saved',
    details: { mcpDelivery: 1, truncated: true, bodyArtifactId: ref.id },
    artifactRefs: [ref],
  };
  let reads = 0;
  f.client.readArtifact = (async (sessionId: string, input: unknown) => {
    expect(sessionId).toBe('s');
    expect(input).toEqual({ expectedStoreId: 'store', scope: ref.scope, refId: ref.id });
    reads++;
    return { content: Buffer.from(text) };
  }) as unknown as typeof f.client.readArtifact;
  expect((await f.list(['saved'])).entries[0]?.mcpSavedText).toBe(true);
  expect(reads).toBe(0);
  const read = () =>
    f.manager.list({
      method: 'toolMessages.list',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      messageIds: ['saved'],
      includeMcpBody: true,
      readId: crypto.randomUUID(),
    });
  expect((await read()).entries[0]?.mcpFullBody).toBe(text);
  ref.scope.id = 'unrelated';
  expect((await read()).entries[0]?.mcpFullBody).toBeUndefined();
  expect(reads).toBe(1);
});
