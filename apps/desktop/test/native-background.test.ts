import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type {
  AgentClient,
  BackgroundExecutionItem,
  Command,
  Execution,
  ExecutionOutputPage,
  Message,
  ModelOutputSnapshot,
} from '@kite-ai/client';
import { NativeBackground, nativeAgentSteeringInputId } from '../electron/background';
import { NativeCallerJournal } from '../electron/caller-journal';
import { decodeNativeRequest } from '../electron/native-ipc';
import { readNativeBackground, readNativeBackgroundChild } from '../src/native-background';
import type { NativeBridge } from '../src/native-bridge';
import { readNativeJobOutput, readNativeShellCommand } from '../src/native-job-output';
import { readNativeModelOutput } from '../src/native-model-output';
import { backgroundItem, backgroundShellItem } from './background-item.fixture';
import { memoryPrivateData } from './private-data.fixture';

function fixture(
  items: BackgroundExecutionItem[],
  openingOutputs?: ConstructorParameters<typeof NativeBackground>[3],
) {
  const calls: string[] = [],
    sourceRequests: boolean[] = [],
    current = { generation: 1, storeId: 'store', subjectId: 'user' },
    selected = { rootSessionId: 'root', viewSelection: 1 };
  const port = {
    serverInfo: {
      storeId: 'store',
      subjectId: 'user',
      capabilities: ['sessions', 'model_outputs'],
    },
    verifyConnection: async () => {
      calls.push('GET server');
      return port.serverInfo;
    },
    listAllBackgroundExecutions: async (options: {
      rootSessionId?: string;
      includeSourceTool?: boolean;
    }) => {
      sourceRequests.push(options.includeSourceTool === true);
      calls.push('GET directory');
      return structuredClone(
        items.filter(
          (item) => !options.rootSessionId || item.rootSession.id === options.rootSessionId,
        ),
      );
    },
    listBackgroundExecutions: async (input: { executionId: string }) => {
      calls.push(`GET exact ${input.executionId}`);
      return {
        items: structuredClone(items.filter((item) => item.execution.id === input.executionId)),
      };
    },
    getExecution: async (id: string) => {
      calls.push(`GET execution ${id}`);
      return id === 'parent-tool'
        ? {
            id,
            kind: 'tool',
            sessionId: 'root',
            originStoreId: 'store',
            rootWorkCommandId: 'start',
            rootWorkSeq: '1',
            parentExecutionId: null,
            childSessionId: null,
          }
        : items.find((item) => item.execution.id === id)!.execution;
    },
    getRun: async (id: string) => {
      calls.push(`GET run ${id}`);
      const run = items.flatMap((item) => [item.run, item.childRun]).find((run) => run?.id === id);
      if (!run) throw Error('fixture_run_missing');
      return structuredClone(run);
    },
    listExecutionOutput: async (
      id: string,
      options: { afterSeq: string; upperSeq?: string; limit: number },
    ) => {
      calls.push(`GET output ${id}`);
      const first = Number(options.afterSeq),
        upper = Number(options.upperSeq ?? '301'),
        end = Math.min(upper, first + options.limit);
      return {
        highWaterSeq: options.upperSeq && options.upperSeq !== '0' ? '305' : '301',
        items: Array.from({ length: end - first }, (_, i) => ({
          executionId: id,
          seq: String(first + i + 1),
          throughSeq: String(first + i + 1),
          stream: i % 2 ? 'stdout' : 'stderr',
          content: `${'原文中🙂'.repeat(300)}-${first + i + 1}`,
          droppedBytes: '0',
        })),
      };
    },
  } as unknown as AgentClient;
  const main = new NativeBackground(port, () => current, {
    prepare: async (item, commandId) => {
      calls.push(`PREPARE ${item.execution.id}/${commandId}`);
    },
    submit: async (commandId) => {
      calls.push(`POST ${commandId}`);
      return { id: commandId, status: 'applied' } as Command;
    },
  });
  const environment = new NativeBackground(
    port,
    () => ({ ...current, ...selected }),
    {
      prepare: async (item, commandId) => {
        calls.push(`PREPARE ${item.execution.id}/${commandId}`);
      },
      submit: async (commandId) => {
        calls.push(`POST ${commandId}`);
        return { id: commandId, status: 'applied' } as Command;
      },
    },
    openingOutputs,
  );
  const bridge: NativeBridge = {
    watch: () => () => undefined,
    request: async (request) => {
      decodeNativeRequest(request);
      const owner = 'surface' in request && request.surface === 'environment' ? environment : main;
      switch (request.method) {
        case 'background.open':
          return owner.open(request.readId);
        case 'background.next':
          return owner.next(request.readId);
        case 'background.close':
          owner.close(request.readId);
          return null;
        case 'background.output.open':
          return owner.outputOpen(request);
        case 'background.shellCommand':
          return owner.shellCommand(request);
        case 'background.shellCommand.close':
          owner.closeShellCommand(request.readId);
          return null;
        case 'background.output.next':
          return owner.outputNext(request.readId);
        case 'background.output.close':
          owner.outputClose(request.readId);
          return null;
        case 'background.child.open':
          return owner.childOpen(request);
        case 'background.child.read':
          return owner.childRead(request);
        case 'background.child.close':
          owner.childClose(request.readId);
          return null;
        case 'background.child.file':
          return owner.childFile(request.changeId, request.readId, request.offset, request.view);
        case 'background.child.file.close':
          owner.childFileClose(request.readId);
          return null;
        case 'background.child.text':
          return owner.childText(request.handle, request.offset);
        case 'background.child.model.open':
          return owner.childModelOpen(request.handle, request.readId);
        case 'background.child.model.read':
          return owner.childModelRead(request);
        case 'background.child.model.close':
          owner.childModelClose(request.readId);
          return null;
        case 'background.child.image.open':
          return owner.childImageOpen(request.handle, request.readId, request.index);
        case 'background.child.image.read':
          return owner.childImageRead(request.readId, request.offset);
        case 'background.child.image.close':
          owner.childImageClose(request.readId);
          return null;
        case 'background.stop':
          return owner.stop(request.observationId, request.executionId, request.commandId);
        default:
          throw Error('unexpected_operation');
      }
    },
  };
  return { main, environment, bridge, port, calls, current, selected, sourceRequests };
}

test('selected environment exhausts the original root independently of the open global overview, and old selection loses control', async () => {
  const items = Array.from({ length: 206 }, (_, i) => backgroundItem(i + 1)),
    foreign = backgroundItem(207);
  foreign.rootSession = { ...foreign.rootSession, id: 'other', rootSessionId: 'other' };
  foreign.session = { ...foreign.session, id: 'other', rootSessionId: 'other' };
  foreign.execution = { ...foreign.execution, sessionId: 'other', rootSessionId: 'other' };
  const f = fixture([...items, foreign]);
  try {
    const global = await f.main.open('global');
    const read = () =>
      readNativeBackground({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
      });
    const selected = await read();
    expect(f.sourceRequests).toEqual([false, true]);
    expect(selected.items.map((item) => item.execution.id)).toEqual(
      items.map((item) => item.execution.id),
    );
    expect(f.main.next('global').observationId).toBe(global.observationId);
    await f.environment.stop(selected.observationId, items[205]!.execution.id, 'exact-stop');
    expect(f.calls.filter((call) => call.startsWith('POST'))).toEqual(['POST exact-stop']);
    f.selected.viewSelection = 2;
    await expect(
      f.environment.stop(selected.observationId, items[0]!.execution.id, 'late-stop'),
    ).rejects.toMatchObject({ code: 'background_observation_changed' });
    await expect(read()).rejects.toMatchObject({ code: 'background_page_invalid' });
    expect(f.calls.filter((call) => call.startsWith('POST'))).toEqual(['POST exact-stop']);
    expect(() =>
      decodeNativeRequest({
        method: 'background.open',
        generation: 1,
        readId: 'wrong',
        surface: 'other',
      }),
    ).toThrow('invalid_native_request');
  } finally {
    f.environment.release();
    f.main.release();
  }
});
test('complete Main/renderer background directory and pinned original output survive a new overview observation without truncation or mutations', async () => {
  const items = Array.from({ length: 241 }, (_, i) => backgroundItem(i + 1)),
    f = fixture(items);
  try {
    const facts = await readNativeBackground({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      signal: new AbortController().signal,
      isCurrent: () => true,
    });
    expect(facts.items.map((item) => item.execution.id)).toEqual(
      items.map((item) => item.execution.id),
    );
    let changed = false;
    const bridge: NativeBridge = {
      ...f.bridge,
      request: async (request) => {
        const value = await f.bridge.request(request);
        if (request.method === 'background.output.open' && !changed) {
          changed = true;
          await readNativeBackground({
            bridge: f.bridge,
            generation: 1,
            storeId: 'store',
            signal: new AbortController().signal,
            isCurrent: () => true,
          });
        }
        return value;
      },
    };
    const output = await readNativeJobOutput({
      bridge,
      scope: {
        generation: 1,
        viewSelection: facts.observationId,
        historyEpoch: 0,
        storeId: 'store',
        originStoreId: 'store',
        sessionId: 'root',
        workspaceId: 'w',
        executionId: 'job-1',
      },
      background: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
    });
    expect(output.items).toHaveLength(301);
    expect(output.highWaterSeq).toBe('301');
    expect(output.items.at(-1)!.content.endsWith('-301')).toBe(true);
    expect(f.calls.some((call) => call.startsWith('POST') || call.startsWith('PREPARE'))).toBe(
      false,
    );
    await expect(f.main.stop(facts.observationId, 'job-1', 'old-stop')).rejects.toMatchObject({
      code: 'background_observation_changed',
    });
  } finally {
    f.main.release();
  }
});
test('environment directory and output are independent of the exact Shell command read', async () => {
  const item = backgroundShellItem();
  const f = fixture([item]);
  const original = f.port.getExecution;
  const shortCommand = `Write-Output '首行'\r\nWrite-Error '诊断'`;
  const command = `${shortCommand}\r\nWrite-Output '${'长🙂'.repeat(60000)}'`;
  let sourceCommand = shortCommand;
  let sourceSession = item.session.id;
  let sourceReads = 0;
  let holdSource: Promise<void> | undefined;
  f.port.getExecution = async (id, options) => {
    if (id !== item.sourceTool!.id) return original(id, options);
    sourceReads++;
    await holdSource;
    return {
      ...item.execution,
      id,
      sessionId: sourceSession,
      kind: 'tool',
      result: null,
      definitionId: item.sourceTool!.definitionId,
      toolInput: { command: sourceCommand },
    } as Execution;
  };
  Object.assign(f.selected, { historyEpoch: 7 });
  try {
    const facts = await f.environment.open('shell-dir');
    f.environment.close('shell-dir');
    expect(facts.entries[0]?.execution.id).toBe(item.execution.id);
    expect(sourceReads).toBe(0);
    const scope = {
      generation: 1,
      viewSelection: facts.observationId,
      historyEpoch: 7,
      storeId: 'store',
      originStoreId: item.execution.originStoreId,
      sessionId: item.session.id,
      workspaceId: item.session.workspaceId,
      executionId: item.execution.id,
    };
    expect(await readNativeShellCommand(f.bridge, scope, true)).toBe(shortCommand);
    sourceSession = 'another-session';
    expect(await readNativeShellCommand(f.bridge, scope)).toBeUndefined();
    sourceSession = item.session.id;
    sourceCommand = command;
    const label = (await readNativeShellCommand(f.bridge, scope, true)) ?? '';
    expect(label.length).toBeLessThanOrEqual(8192);
    expect(label.endsWith('…')).toBe(true);
    expect(command.startsWith(label.slice(0, -1))).toBe(true);
    const held = Promise.withResolvers<void>();
    holdSource = held.promise;
    const pendingCommand = readNativeShellCommand(f.bridge, scope);
    const read = (previous?: ExecutionOutputPage) =>
      readNativeJobOutput({
        bridge: f.bridge,
        scope,
        background: 'environment',
        previous,
        signal: new AbortController().signal,
        isCurrent: () => true,
      });
    try {
      const snapshot = await read();
      expect(snapshot.items).toHaveLength(301);
      expect(sourceReads).toBe(4);
      const before = f.calls.length;
      expect(await read(snapshot)).toBe(snapshot);
      expect(f.calls.slice(before).filter((call) => call.startsWith('GET output'))).toHaveLength(1);
      expect(sourceReads).toBe(4);
      const getOutput = f.port.listExecutionOutput;
      f.port.listExecutionOutput = async (executionId, options) => {
        const page = await getOutput(executionId, {
          ...options,
          upperSeq: options?.upperSeq ?? '302',
        });
        return { ...page, highWaterSeq: '302' };
      };
      const updated = await read(snapshot);
      expect(updated.highWaterSeq).toBe('302');
      expect(updated.items).toHaveLength(302);
      expect(sourceReads).toBe(4);
    } finally {
      held.resolve();
      expect(await pendingCommand).toBe(command);
    }
    expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
  } finally {
    f.environment.release();
  }
});

test('fresh original identity and current lifecycle are required for stop, and only the explicit original target enters cancellation', async () => {
  const items = [backgroundItem(), backgroundItem(2)],
    f = fixture(items);
  try {
    let page = await f.main.open('first');
    f.main.close('first');
    items[0]!.execution.ownerGeneration = '2';
    await expect(f.main.stop(page.observationId, 'job-1', 'stale')).rejects.toMatchObject({
      code: 'background_stop_unavailable',
    });
    expect(f.calls.some((call) => call.startsWith('POST') || call.startsWith('PREPARE'))).toBe(
      false,
    );
    page = await f.main.open('second');
    f.main.close('second');
    await f.main.stop(page.observationId, 'job-1', 'exact-stop');
    expect(f.calls.filter((call) => call.startsWith('PREPARE') || call.startsWith('POST'))).toEqual(
      ['PREPARE job-1/exact-stop', 'POST exact-stop'],
    );
    expect(items[1]!.execution.status).toBe('running');
    items[0]!.execution.childSessionId = 'foreign';
    await expect(
      f.main.outputOpen({
        observationId: page.observationId,
        executionId: 'job-1',
        readId: 'foreign',
      }),
    ).rejects.toMatchObject({ code: 'background_identity_mismatch' });
  } finally {
    f.main.release();
  }
});
test('a newer directory observation cannot reauthorize a prepared environment stop', async () => {
  const f = fixture([backgroundItem()]);
  let writes = 0;
  const owner = new NativeBackground(f.port, () => ({ ...f.current, ...f.selected }), {
    prepare: async (_item, _commandId, verify) => verify!(),
    submit: async (commandId, verify) => {
      // Simulate a newer directory while the journal's final execution GET is pending.
      await owner.open('replacement');
      owner.close('replacement');
      verify!();
      writes++;
      return { id: commandId, status: 'applied' } as Command;
    },
  });
  try {
    const original = await owner.open('original');
    owner.close('original');
    await expect(
      owner.stop(original.observationId, 'job-1', 'stale', () => {}),
    ).rejects.toMatchObject({
      code: 'background_observation_changed',
    });
    expect(writes).toBe(0);
  } finally {
    owner.release();
  }
});
test('restored Native history pins original output provenance and refuses fresh stop even when old lifecycle says running', async () => {
  const item = backgroundItem();
  item.execution.originStoreId = 'original-store';
  item.run!.originStoreId = 'original-store';
  const f = fixture([item]);
  try {
    const facts = await readNativeBackground({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      signal: new AbortController().signal,
      isCurrent: () => true,
    });
    expect(facts.items[0]!.execution.originStoreId).toBe('original-store');
    const output = await readNativeJobOutput({
      bridge: f.bridge,
      scope: {
        generation: 1,
        viewSelection: facts.observationId,
        historyEpoch: 0,
        storeId: 'store',
        originStoreId: 'original-store',
        sessionId: 'root',
        workspaceId: 'w',
        executionId: item.execution.id,
      },
      background: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
    });
    expect(output.items).toHaveLength(301);
    expect(output.items.at(-1)!.content.endsWith('-301')).toBe(true);
    await expect(
      f.main.stop(facts.observationId, item.execution.id, 'restore-stop'),
    ).rejects.toMatchObject({ code: 'background_stop_unavailable' });
    expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
  } finally {
    f.main.release();
  }
});
for (const originStoreId of ['store', 'original-store']) {
  test(`child read preserves ${originStoreId} carrier Run, exhausts messages and verifies complete Unicode Model output under current Store`, async () => {
    const item = backgroundItem(1, true),
      f = fixture([item]),
      text = `${'完整子消息中文🙂'.repeat(16000)}END`,
      output = { complete: true, content: text, reasoning: '', toolCalls: [] };
    item.execution.originStoreId = originStoreId;
    item.run!.originStoreId = originStoreId;
    item.childRun!.originStoreId = originStoreId;
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) =>
      id === 'child-model'
        ? ({
            id,
            kind: 'model',
            sessionId: 'child',
            runId: 'original-child-run',
            originStoreId,
          } as never)
        : { ...(await getExecution(id, options)), originStoreId };
    const snapshot: ModelOutputSnapshot = {
      storeId: 'store',
      sessionId: 'child',
      rootSessionId: 'root',
      runId: 'original-child-run',
      executionId: 'child-model',
      originCommandId: 'child-start-job-1',
      rootWorkCommandId: 'start',
      rootWorkSeq: '1',
      attempt: 1,
      status: 'succeeded',
      bodyHash: createHash('sha256').update(JSON.stringify(output)).digest('hex'),
      bodyBytes: String(Buffer.byteLength(JSON.stringify(output))),
      contentBytes: String(Buffer.byteLength(text)),
      reasoningBytes: '0',
      snapshotCursor: '1',
      output,
    };
    const messages = Array.from({ length: 205 }, (_, i) => ({
      id: `m-${i + 1}`,
      sessionId: 'child',
      runId: 'original-child-run',
      seq: String(i + 1),
      status: 'complete' as const,
      role: 'user' as const,
      content: `原消息-${i + 1}`,
    }));
    const modelMessage = {
      ...messages.at(-1)!,
      role: 'assistant' as const,
      content: 'preview',
      originMessage: {
        storeId: originStoreId,
        sessionId: 'child',
        messageId: 'source-message',
        runId: 'original-child-run',
      },
      outputBody: {
        kind: 'model_output' as const,
        executionId: snapshot.executionId,
        complete: true,
        contentBytes: snapshot.contentBytes,
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
    const all = [...messages.slice(0, -1), modelMessage];
    f.port.getView = async () =>
      ({
        storeId: 'store',
        session: item.childSession,
        runs: [{ id: 'newer-child-run' }],
        executions: [],
      }) as never;
    const bounds: string[] = [];
    f.port.listMessages = async (_id, options) => {
      bounds.push(options!.upperSeq!);
      return all.filter((m) => BigInt(m.seq) > BigInt(options!.afterSeq!)).slice(0, options!.limit);
    };
    f.port.getModelOutput = async (_sessionId, _executionId, options) => {
      expect(options!.expectedStoreId).toBe('store');
      return snapshot;
    };
    try {
      const page = await f.main.open('directory');
      f.main.close('directory');
      let chunks = 0;
      const bridge: NativeBridge = {
        ...f.bridge,
        request: async (request) => {
          const result = await f.bridge.request(request);
          if (result && 'readId' in result && result.kind === 'background.child.chunk') {
            expect(Buffer.from(result.data, 'base64').length).toBeLessThanOrEqual(65536);
            chunks++;
          }
          return result;
        },
      };
      const body = await readNativeBackgroundChild({
        bridge,
        generation: 1,
        storeId: 'store',
        observationId: page.observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
      });
      expect(body.messages).toHaveLength(205);
      expect(body.modelOutputs[0]!.snapshot.output.content).toBe(text);
      expect(body.item.childRun!.id).toBe('original-child-run');
      expect(bounds).toEqual(['210', '210']);
      expect(chunks).toBeGreaterThan(5);
      expect(() => f.main.childRead({ readId: 'missing', offset: 0, limit: 1 })).toThrow(
        'background_read_missing',
      );
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
    } finally {
      f.main.release();
    }
  });
}
test('closed Native observations reject authority injection and releasing a held original directory prevents late publication', async () => {
  expect(() =>
    decodeNativeRequest({
      method: 'background.output.open',
      generation: 1,
      observationId: 1,
      executionId: 'job',
      readId: 'read',
      sessionId: 'arbitrary',
    }),
  ).toThrow('invalid_native_request');
  expect(() =>
    decodeNativeRequest({
      method: 'background.child.read',
      generation: 1,
      readId: 'read',
      offset: 0,
      limit: 65537,
    }),
  ).toThrow('invalid_native_request');
  const f = fixture([backgroundItem()]);
  let resolve!: (value: BackgroundExecutionItem[]) => void;
  f.port.listAllBackgroundExecutions = async () =>
    new Promise((done) => {
      resolve = done;
    });
  const read = f.main.open('held').catch((cause) => cause);
  await Bun.sleep(0);
  f.main.release();
  resolve([backgroundItem()]);
  expect(await read).toMatchObject({ code: 'background_observation_changed' });
  await expect(f.main.stop(1, 'job-1', 'late')).rejects.toMatchObject({
    code: 'background_observation_changed',
  });
  expect(f.calls.some((call) => call.startsWith('POST'))).toBe(false);
});
test('an authenticated observed descendant Job uses the original actual Session journal; ordinary child prepare stays read-only and cold submit only looks up original', async () => {
  const item = backgroundItem(),
    data = memoryPrivateData();
  item.session = { ...item.session, id: 'child', parentSessionId: 'root' };
  item.execution.sessionId = 'child';
  let posts = 0,
    lookups = 0;
  const request = {
    kind: 'execution.cancel' as const,
    expectedStoreId: 'store',
    commandId: 'stop',
    executionId: item.execution.id,
  };
  const client = {
    serverInfo: { storeId: 'store', subjectId: 'user' },
    getView: async (id: string) => ({
      storeId: 'store',
      session: id === 'root' ? item.rootSession : item.session,
    }),
    getExecution: async () => item.execution,
    getCommand: async (id: string) => {
      if (id === item.execution.originCommandId)
        return { id, sessionId: 'child', originStoreId: 'store', subjectId: 'user' };
      lookups++;
      throw Error('original_response_missing');
    },
    cancelExecution: async (sessionId: string, original: unknown) => {
      posts++;
      expect(sessionId).toBe('child');
      expect(original).toEqual(request);
      expect(data.callers()[0]!.intent.request).toEqual(request);
      throw Error('original_response_missing');
    },
  } as unknown as AgentClient;
  const warm = new NativeCallerJournal(client, data);
  await expect(warm.prepare('child', request)).rejects.toThrow('caller_scope_unavailable');
  await warm.prepareBackgroundStop(item, 'stop');
  await expect(warm.submit('stop')).rejects.toThrow('original_response_missing');
  expect(data.callers()[0]).toMatchObject({
    phase: 'unknown',
    intent: { scope: { sessionId: 'child', workspaceId: 'w', storeId: 'store' } },
  });
  const cold = new NativeCallerJournal(client, data);
  await expect(cold.submit('stop')).rejects.toThrow('original_response_missing');
  expect(posts).toBe(1);
  expect(lookups).toBe(1);

  let authorized = false;
  const verify = () => {
    if (!authorized) throw Error('background_stop_unavailable');
  };
  await expect(warm.prepareBackgroundStop(item, 'no-prepare', verify)).rejects.toThrow(
    'background_stop_unavailable',
  );
  expect(data.caller('no-prepare')).toBeUndefined();

  authorized = true;
  await warm.prepareBackgroundStop(item, 'retired', verify);
  expect(() => warm.submit('retired')).toThrow('caller_submission_pending');
  expect(warm.rejectUndispatched('retired', () => {})).toBe(false);
  expect(warm.rejectUndispatched('retired', verify)).toBe(true);
  expect(data.caller('retired')?.phase).toBe('rejected');

  await warm.prepareBackgroundStop(item, 'changed-before-post', verify);
  const getExecution = client.getExecution.bind(client);
  client.getExecution = async (id) => {
    authorized = false;
    return getExecution(id);
  };
  await expect(warm.submit('changed-before-post', verify)).rejects.toThrow(
    'background_stop_unavailable',
  );
  expect(data.caller('changed-before-post')?.phase).toBe('rejected');
  expect(posts).toBe(1);
});

test('live child tail reuses only stable verified rows and resets on context replacement', async () => {
  const item = backgroundItem(1, true),
    f = fixture([item]);
  const rows = [
    {
      id: 'stable',
      sessionId: 'child',
      runId: 'completed-child-run',
      seq: '1',
      status: 'complete' as const,
      role: 'user' as const,
      content: 'stable',
    },
    {
      id: 'active',
      sessionId: 'child',
      runId: 'original-child-run',
      seq: '2',
      status: 'incomplete' as const,
      role: 'assistant' as const,
      content: 'first',
    },
  ];
  let context = 'context';
  const after: string[] = [];
  f.port.getRun = async (id) => {
    expect(id).toBe('completed-child-run');
    return { ...item.childRun!, id, status: 'completed', isActive: false, finishedAt: 2 };
  };
  f.port.getView = async () =>
    ({
      storeId: 'store',
      session: { ...item.childSession!, contextSelectionId: context, nextSeq: '2' },
      runs: [{ ...item.childRun!, carrierExecutionId: item.execution.id }],
      executions: [],
    }) as never;
  f.port.listMessages = async (_id, options) => {
    after.push(options!.afterSeq!);
    return structuredClone(rows.filter((row) => BigInt(row.seq) > BigInt(options!.afterSeq!)));
  };
  const read = async (previous?: Awaited<ReturnType<typeof readNativeBackgroundChild>>) => {
    const page = await f.environment.open(crypto.randomUUID());
    f.environment.close(page.readId);
    return readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: page.observationId,
      item,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
      incremental: !!previous,
      previous,
    });
  };
  try {
    const initial = await read();
    rows[1]!.content = 'second prefix';
    const updated = await read(initial);
    expect(after).toEqual(['0', '1']);
    expect(updated.messages.map((row) => row.content)).toEqual(['stable', 'second prefix']);
    context = 'new-context';
    rows[0]!.content = 'replaced stable';
    const replaced = await read(updated);
    expect(after).toEqual(['0', '1', '0']);
    expect(replaced.messages[0]!.content).toBe('replaced stable');
  } finally {
    f.environment.release();
  }
});

test('child steering projection uses the original command, carrier Run and verified incremental history', async () => {
  const item = backgroundItem(1, true);
  const f = fixture([item]);
  const dispatchId = item.execution.id;
  const steerId = nativeAgentSteeringInputId('store', 'root', 'parent-steering-tool');
  const envelope = JSON.stringify({
    carrierExecutionId: dispatchId,
    content: '补核门店B。',
    kind: 'agent_message',
    sourceExecutionId: 'parent-steering-tool',
    sourceSessionId: 'root',
  });
  const accepted: Message = {
    id: 'owned-steer',
    sessionId: item.childSession!.id,
    runId: item.childRun!.id,
    status: 'complete',
    role: 'user',
    seq: '1',
    inputKind: 'input.steer',
    originCommandId: steerId,
    sourceIds: [steerId],
    content: envelope,
  };
  const rows: Message[] = [
    accepted,
    { ...accepted, id: 'different-source', seq: '2', sourceIds: ['manual-input'] },
    {
      ...accepted,
      id: 'different-parent',
      seq: '3',
      content: envelope.replace('"sourceSessionId":"root"', '"sourceSessionId":"other-root"'),
    },
  ];
  f.port.getView = async () =>
    ({
      storeId: 'store',
      session: { ...item.childSession!, nextSeq: String(rows.length) },
      runs: [{ ...item.childRun!, carrierExecutionId: dispatchId }],
      executions: [],
    }) as never;
  f.port.listMessages = async (_id, options) =>
    structuredClone(rows.filter((row) => BigInt(row.seq) > BigInt(options!.afterSeq!)));
  const read = async (previous?: Awaited<ReturnType<typeof readNativeBackgroundChild>>) => {
    const page = await f.environment.open(crypto.randomUUID());
    f.environment.close(page.readId);
    return readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: page.observationId,
      item,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
      incremental: !!previous,
      previous,
    });
  };
  try {
    const before = await read();
    expect(before.presentation?.steering).toEqual([{ messageId: accepted.id, dispatchId }]);
    expect(before.messages[0]?.content).toBe(envelope);
    rows.push({
      ...accepted,
      id: 'ordinary-user',
      seq: '4',
      sourceIds: ['manual-input'],
      originCommandId: 'manual-input',
      content: '普通用户引导',
    });
    const later = await read(before);
    expect(later.presentation?.steering).toEqual(before.presentation?.steering);
    expect(later.messages.at(-1)?.content).toBe('普通用户引导');
  } finally {
    f.environment.release();
  }
});

test('the child file card uses the saved receipt only on disclosure and rejects changed child history', async () => {
  const item = backgroundItem(1, true);
  const f = fixture([item]);
  const path = 'project.ts';
  const delivered = Buffer.from('new 🙂');
  const baseline = {
    hash: createHash('sha256').update(delivered).digest('hex'),
    size: delivered.length,
    device: '1',
    inode: '1',
  };
  const content = JSON.stringify({ path, baseline });
  const preview = 'Line diff (bounded alignment; unchanged gaps omitted)\n 1 -old\n 1 +new\n';
  const run = {
    ...item.childRun!,
    configuration: { tools: [{ id: 'files.edit', version: '2', extensionId: 'builtin.files' }] },
  } as unknown as NonNullable<typeof item.childRun>;
  const message: Message = {
    id: 'saved-edit',
    sessionId: 'child',
    runId: run.id,
    seq: '1',
    role: 'tool',
    status: 'complete',
    sourceIds: ['edit'],
    toolCallId: 'edit-call',
    content,
  };
  const execution = {
    ...item.execution,
    id: 'edit',
    kind: 'tool',
    sessionId: 'child',
    runId: run.id,
    definitionId: 'files.edit',
    definitionVersion: '2',
    status: 'succeeded',
    toolCallId: message.toolCallId,
    result: {
      outcome: 'succeeded',
      content,
      details: {
        fileChange: {
          version: 1,
          path,
          before: baseline,
          after: baseline,
          format: 'line_diff',
          text: preview,
          truncated: false,
        },
      },
    },
  } as Execution;
  const reference = {
    id: 'snapshot-original',
    size: String(delivered.length),
    mediaType: 'text/plain',
    scope: { kind: 'execution', id: execution.id },
  };
  execution.result = {
    outcome: 'succeeded',
    content,
    artifactRefs: [reference],
    details: {
      fileChange: {
        version: 1,
        path,
        before: baseline,
        after: baseline,
        format: 'line_diff',
        text: preview,
        truncated: false,
      },
      fileOutput: { path, snapshot: reference },
    },
  };
  f.port.readArtifact = async (sessionId, query, options) => {
    f.calls.push('GET delivery body');
    expect({ sessionId, ...query }).toMatchObject({
      sessionId: 'child',
      refId: reference.id,
      expectedStoreId: 'store',
      scope: reference.scope,
    });
    expect(options?.expectedReference?.hash).toBe(baseline.hash);
    return { content: delivered } as never;
  };
  let selection = 'child-history';
  const getOriginal = f.port.getExecution;
  f.port.getExecution = async (id) => (id === execution.id ? execution : getOriginal(id));
  f.port.getView = async () =>
    ({
      storeId: 'store',
      session: { ...item.childSession!, contextSelectionId: selection, nextSeq: '1' },
      runs: [run],
      executions: [],
    }) as never;
  f.port.listMessages = async () => [message];
  try {
    const directory = await f.environment.open('child-files');
    const child = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: directory.observationId,
      item,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    const entry = child.presentation?.fileTargets?.[0];
    if (!entry) throw Error('child_file_target_missing');
    expect(entry).toMatchObject({
      messageId: message.id,
      operation: 'edit',
      openable: false,
      snapshot: true,
      diffCounts: { added: 1, removed: 1 },
    });
    expect(JSON.stringify(child)).not.toContain(preview.trimEnd());
    const request = {
      method: 'background.child.file',
      surface: 'environment',
      generation: 1,
      changeId: entry.changeId,
      readId: 'operation',
    } as const;
    expect(await f.bridge.request(request)).toMatchObject({
      kind: 'fileChanges.detail',
      text: preview,
    });
    expect(f.calls).not.toContain('GET delivery body');
    expect(await f.bridge.request({ ...request, view: 'snapshot', offset: 4 })).toMatchObject({
      kind: 'fileChanges.detail',
      snapshot: true,
      text: '🙂',
      nextOffset: null,
    });
    expect(() => decodeNativeRequest({ ...request, surface: undefined })).toThrow(
      'invalid_native_request',
    );
    selection = 'rewound';
    await expect(f.bridge.request(request)).rejects.toMatchObject({
      code: 'background_child_binding_changed',
    });
  } finally {
    f.environment.release();
  }
});

test('child body handles are typed, lazy and bound to the original child selection', async () => {
  const item = backgroundItem(1, true);
  const f = fixture([item]);
  const childId = item.childSession!.id;
  const body = Buffer.from('原始正文🙂');
  const sha256 = createHash('sha256').update(body).digest('hex');
  const bytes = String(body.length);
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
    'base64',
  );
  const reference = {
    id: 'image-original',
    storeId: 'store',
    sessionId: childId,
    subjectId: 'user',
    scope: { kind: 'session' as const, id: childId },
    hash: createHash('sha256').update(image).digest('hex'),
    size: String(image.length),
    mediaType: 'image/png' as const,
  };
  const message: Message = {
    id: 'child-input',
    sessionId: childId,
    runId: item.childRun!.id,
    seq: '1',
    role: 'user',
    status: 'complete',
    content: '原始',
    deferredText: { sha256, bytes },
    images: [{ name: 'source.png', reference }],
  };
  let contextSelectionId = 'child-history';
  f.port.getView = async () =>
    ({
      storeId: 'store',
      session: { ...item.childSession!, contextSelectionId, nextSeq: '1' },
      runs: [item.childRun!],
      executions: [],
    }) as never;
  f.port.listMessages = async () => [message];
  f.port.readMessageText = async (sessionId, messageId, query) => {
    f.calls.push('GET message body');
    expect({ sessionId, messageId, ...query }).toMatchObject({
      sessionId: childId,
      messageId: message.id,
      storeId: 'store',
      sha256,
      seq: '1',
      offset: '0',
    });
    return {
      ...query,
      sessionId,
      messageId,
      bytes,
      nextOffset: bytes,
      data: body.toString('base64'),
    };
  };
  f.port.readArtifact = async (sessionId, query, options) => {
    f.calls.push('GET image body');
    expect(sessionId).toBe(childId);
    expect(query).toMatchObject({ refId: reference.id, expectedStoreId: 'store' });
    expect(options?.expectedReference).toEqual(reference);
    return { reference, content: image } as never;
  };
  const surface = { surface: 'environment', generation: 1 } as const;
  try {
    const directory = await f.environment.open('child-bodies');
    const child = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: directory.observationId,
      item,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(f.calls).not.toContain('GET message body');
    expect(f.calls).not.toContain('GET image body');
    const textHandle = child.presentation!.textHandles![0]!.handle;
    const imageHandle = child.presentation!.imageHandles![0]!.handle;
    const textRead = {
      ...surface,
      method: 'background.child.text',
      handle: textHandle,
      offset: '0',
    } as const;
    const imageRead = {
      ...surface,
      method: 'background.child.image.open',
      handle: imageHandle,
      readId: 'preview',
      index: 0,
    } as const;
    await expect(f.bridge.request({ ...textRead, handle: imageHandle })).rejects.toMatchObject({
      code: 'background_child_text_unavailable',
    });
    expect(await f.bridge.request(textRead)).toMatchObject({
      kind: 'messages.text',
      data: body.toString('base64'),
    });
    expect(await f.bridge.request(imageRead)).toMatchObject({
      kind: 'input.image.open',
      hash: reference.hash,
    });
    const next = {
      ...surface,
      method: 'background.child.image.read',
      readId: imageRead.readId,
      offset: 0,
    } as const;
    expect(await f.bridge.request(next)).toMatchObject({
      kind: 'input.image.chunk',
      data: image.toString('base64'),
      done: true,
    });
    await f.bridge.request({
      ...surface,
      method: 'background.child.image.close',
      readId: imageRead.readId,
    });
    await expect(f.bridge.request(next)).rejects.toMatchObject({
      code: 'background_child_image_unavailable',
    });
    contextSelectionId = 'replaced-child-history';
    await expect(f.bridge.request(textRead)).rejects.toMatchObject({
      code: 'background_child_binding_changed',
    });
    await expect(f.bridge.request(imageRead)).rejects.toMatchObject({
      code: 'background_child_binding_changed',
    });
  } finally {
    f.environment.release();
  }
});

test.each([
  false,
  true,
])('selected live child accepts a newer verified active Model prefix (deferred: %s)', async (deferred) => {
  const item = backgroundItem(1, true),
    f = fixture([item]);
  const content = 'old, now updated 中文🙂 prefix';
  const output = { complete: false, content, reasoning: '', toolCalls: [] };
  const snapshot: ModelOutputSnapshot = {
    storeId: 'store',
    sessionId: 'child',
    rootSessionId: 'root',
    runId: 'original-child-run',
    executionId: 'child-model',
    originCommandId: 'child-start-job-1',
    rootWorkCommandId: 'start',
    rootWorkSeq: '1',
    attempt: 1,
    status: 'running',
    snapshotCursor: '1',
    bodyHash: createHash('sha256').update(JSON.stringify(output)).digest('hex'),
    bodyBytes: String(Buffer.byteLength(JSON.stringify(output))),
    contentBytes: String(Buffer.byteLength(content)),
    reasoningBytes: '0',
    output,
  };
  f.port.getView = async () =>
    ({
      storeId: 'store',
      session: { ...item.childSession!, nextSeq: '1' },
      runs: [{ ...item.childRun!, carrierExecutionId: item.execution.id }],
      executions: [],
    }) as never;
  f.port.listMessages = async () => [
    {
      id: 'active',
      sessionId: 'child',
      runId: 'original-child-run',
      seq: '1',
      status: 'incomplete',
      role: 'assistant',
      content: 'old',
      outputBody: {
        kind: 'model_output',
        executionId: 'child-model',
        complete: false,
        contentBytes: '3',
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    },
  ];
  f.port.getSessionState = f.port.getView as AgentClient['getSessionState'];
  let fetched = 0;
  f.port.getModelOutput = async () => {
    fetched++;
    return snapshot;
  };
  try {
    const directory = await f.environment.open('live-directory');
    f.environment.close(directory.readId);
    const body = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: directory.observationId,
      item,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
      deferredBodies: deferred ? true : undefined,
    });
    expect(body.messages[0]!.status).toBe('incomplete');
    if (deferred) {
      expect(fetched).toBe(0);
      expect(body.messages[0]!.content).toBe('old');
      const request = {
        bridge: f.bridge,
        generation: 1,
        expectedStoreId: 'store',
        sessionId: 'child',
        executionId: 'child-model',
        childHandle: body.presentation!.modelHandles![0]!.handle,
        signal: new AbortController().signal,
        isCurrent: () => true,
      };
      expect(await readNativeModelOutput(request)).toEqual(snapshot);
      expect(fetched).toBe(1);
      f.selected.viewSelection++;
      await expect(readNativeModelOutput(request)).rejects.toMatchObject({
        code: 'background_observation_changed',
      });
      expect(fetched).toBe(1);
    } else {
      expect(body.messages[0]!.content).toBe(content);
      expect(body.messages[0]!.outputBody!.contentBytes).toBe(snapshot.contentBytes);
      expect(body.modelOutputs[0]!.snapshot.output.complete).toBe(false);
    }
    const fixed = await f.main.open('fixed-directory');
    f.main.close(fixed.readId);
    await expect(
      readNativeBackgroundChild({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        observationId: fixed.observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
      }),
    ).rejects.toMatchObject({ code: 'background_child_history_mismatch' });
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('child IPC cursor and recent preview stay environment-only and mutually exclusive', () => {
  const request = {
    method: 'background.child.open' as const,
    generation: 1,
    observationId: 1,
    executionId: 'job-1',
    readId: 'read',
    surface: 'environment' as const,
    cursor: { afterSeq: '1', contextSelectionId: 'context' },
  };
  expect(decodeNativeRequest(request)).toEqual(request);
  expect(() => decodeNativeRequest({ ...request, surface: undefined })).toThrow(
    'invalid_native_request',
  );
  for (const cursor of [
    { afterSeq: '-1', contextSelectionId: 'context' },
    { afterSeq: '9223372036854775808', contextSelectionId: 'context' },
    { afterSeq: '1', contextSelectionId: '' },
    { afterSeq: '1', contextSelectionId: 'context', extra: true },
  ])
    expect(() => decodeNativeRequest({ ...request, cursor })).toThrow('invalid_native_request');
  expect(() => decodeNativeRequest({ ...request, method: 'background.output.open' })).toThrow(
    'invalid_native_request',
  );
  const preview = { ...request, cursor: undefined, preview: true };
  expect(decodeNativeRequest(preview)).toMatchObject({ preview: true });
  for (const invalid of [
    { ...preview, surface: undefined },
    { ...preview, cursor: request.cursor },
    { ...preview, preview: false },
  ])
    expect(() => decodeNativeRequest(invalid)).toThrow('invalid_native_request');
});

function pendingChildDirectoryFixture(
  openingOutputs?: ConstructorParameters<typeof NativeBackground>[3],
) {
  const item = backgroundItem(1, true),
    f = fixture([item], openingOutputs);
  const rows = [
    {
      id: 'child-original',
      sessionId: 'child',
      runId: 'original-child-run',
      seq: '1',
      role: 'user' as const,
      status: 'complete' as const,
      content: 'original bounded assignment',
    },
    {
      id: 'child-active',
      sessionId: 'child',
      runId: 'original-child-run',
      seq: '2',
      role: 'assistant' as const,
      status: 'incomplete' as const,
      content: 'current verified child prefix 雪🙂',
    },
  ];
  f.port.getView = async (sessionId) => {
    f.calls.push(`GET child-view ${sessionId}`);
    return {
      storeId: 'store',
      session: { ...item.childSession!, nextSeq: '2' },
      runs: [{ ...item.childRun!, carrierExecutionId: item.execution.id }],
      executions: [],
    } as never;
  };
  f.port.listMessages = async (sessionId, options) => {
    f.calls.push(`GET child-messages ${sessionId}/${options!.afterSeq}/${options!.upperSeq}`);
    return structuredClone(rows.filter((row) => BigInt(row.seq) > BigInt(options!.afterSeq!)));
  };
  let release!: () => void,
    reject!: (cause: Error) => void,
    entered = false;
  const gate = new Promise<BackgroundExecutionItem[]>((resolve, fail) => {
    release = () => resolve(structuredClone([item]));
    reject = fail;
  });
  return {
    ...f,
    item,
    rows,
    release: () => release(),
    reject: () => reject(Error('owned_directory_failed')),
    async start() {
      const original = await f.environment.open('original-directory');
      expect(original.complete).toBe(true);
      f.environment.close(original.readId);
      f.port.listAllBackgroundExecutions = async () => {
        entered = true;
        return gate;
      };
      const pending = f.environment.open('pending-directory').catch((cause: unknown) => cause);
      await Bun.sleep(0);
      expect(entered).toBe(true);
      return { original, pending };
    },
    async oldChild(observationId: number) {
      return readNativeBackgroundChild({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
      });
    },
  };
}

test.each([
  'legacy',
  'complete output window',
  'scoped output window',
  'foreign output window',
])('selected child recent messages stay scoped before full history (%s)', async (mode) => {
  const window = mode !== 'legacy';
  const complete = mode === 'complete output window';
  const f = pendingChildDirectoryFixture((page, item) => ({
    storeId: page.storeId,
    rootSessionId: item.rootSession.id,
    sessionId: page.session.id,
    snapshotCursor: page.snapshotCursor,
    epoch: 1,
    fileRevision: 1,
    rootRevision: 1,
    pages: [
      {
        sessionId: mode === 'foreign output window' ? 'other-child' : page.session.id,
        turnRunId: item.childRun!.id,
        runId: item.childRun!.id,
        items: [],
      },
    ],
  }));
  f.port.serverInfo!.capabilities.push('session_state', 'message_changes');
  const tail: Message = {
    ...f.rows[1]!,
    status: 'complete',
    content: 'bounded reply preview',
    outputBody: {
      kind: 'model_output',
      executionId: 'saved-model',
      complete: true,
      contentBytes: '20000',
      reasoningBytes: '0',
      toolCallCount: 0,
    },
  };
  const tool: Message = {
    ...f.rows[0]!,
    id: 'saved-child-tool',
    seq: '209',
    role: 'tool',
    runId: f.item.childRun!.id,
    sourceIds: ['saved-child-execution'],
    toolCallId: 'saved-child-call',
    content: 'saved child list result',
  };
  const execution: Execution = {
    ...f.item.execution,
    id: 'saved-child-execution',
    sessionId: 'child',
    runId: tool.runId,
    kind: 'tool',
    status: 'succeeded',
    definitionId: 'files.list',
    definitionVersion: '1',
    toolCallId: tool.toolCallId,
    result: { outcome: 'succeeded', content: tool.content },
  };
  const recentInput = { ...f.rows[0]!, id: 'new-saved-user', seq: '211' };
  f.port.getSessionState = async (id) => {
    f.calls.push(`GET child-state ${id}`);
    return {
      storeId: 'store',
      session: { ...f.item.childSession!, nextSeq: '211' },
      snapshotCursor: '9',
      runs: [f.item.childRun!],
      executions: [execution],
    } as never;
  };
  if (window) {
    f.port.serverInfo!.capabilities.push('conversation_window');
    f.port.readConversationWindow = async (id, query) => {
      expect(id).toBe('child');
      expect(query).toMatchObject({
        storeId: 'store',
        parentSessionId: 'root',
        childDispatchId: f.item.execution.id,
        upperSeq: '211',
      });
      return {
        storeId: 'store',
        session: { ...f.item.childSession!, nextSeq: '211' },
        snapshotCursor: '10',
        highWaterSeq: '211',
        nextBeforeSeq: complete ? null : '209',
        messages: [...(complete ? [f.rows[0]!] : []), tool, { ...tail, seq: '210' }, recentInput],
        runs: [f.item.childRun!],
        tools: [{ messageId: tool.id, execution }],
        models: [],
        reviews: [],
      };
    };
  }
  f.port.listMessages = async (id, options) => {
    expect(id).toBe('child');
    expect(options).toMatchObject({ upperSeq: '210', previews: true });
    if (options?.newestFirst) {
      expect(options.limit).toBe(24);
      return structuredClone([{ ...tail, seq: '210' }, tool]);
    }
    expect(options).toMatchObject({ afterSeq: '0', limit: 8 });
    return structuredClone(f.rows);
  };
  f.port.getModelOutput = async () => {
    throw Error('unexpected_model_body');
  };
  try {
    const directory = await f.environment.open('selected-children');
    const detail = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      ...(window
        ? { exact: { executionId: f.item.execution.id, childSessionId: 'child' } }
        : { observationId: directory.observationId, item: f.item }),
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
      preview: true,
    });
    expect(detail.messages).toEqual(
      window
        ? [...(complete ? [f.rows[0]!] : []), tool, { ...tail, seq: '210' }, recentInput]
        : [f.rows[0]!, tool],
    );
    expect(detail.preview).toBe(true);
    expect(detail.beforeSeq).toBe(complete ? null : window ? '209' : undefined);
    expect(detail.historyStart).toBe(complete ? 'included' : 'unconfirmed');
    expect(detail.upperSeq).toBe(window ? '211' : '210');
    expect(detail.historyCursor).toBe(window ? '9' : undefined);
    expect(detail.control).toBeUndefined();
    expect(detail.presentation).toMatchObject({
      tools: [{ messageId: tool.id, executionId: execution.id, status: 'succeeded' }],
    });
    expect(detail.presentation?.fileTargets).toBeUndefined();
    expect(detail.presentation?.window).toBe(window ? true : undefined);
    if (mode === 'scoped output window' || complete)
      expect(detail.presentation?.openingOutputs?.pages).toEqual([
        {
          sessionId: 'child',
          turnRunId: f.item.childRun!.id,
          runId: f.item.childRun!.id,
          items: [],
        },
      ]);
    else expect(detail.presentation?.openingOutputs).toBeUndefined();
    expect(detail.presentation?.textHandles).toEqual(window ? [] : undefined);
    expect(detail.modelOutputs).toEqual([]);
    expect(f.calls.filter((call) => call === 'GET child-state child')).toHaveLength(1);
    expect(f.calls).not.toContain('GET execution parent-tool');
    expect(f.calls).not.toContain(`GET execution ${execution.id}`);
    expect(f.calls).not.toContain('GET child-view child');
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('an exact child window waits for paired Service identity even when its directory arrives first', async () => {
  const f = pendingChildDirectoryFixture();
  f.port.serverInfo!.capabilities.push('session_state', 'conversation_window');
  const identity = Promise.withResolvers<never>();
  f.port.verifyConnection = () => identity.promise;
  f.port.readConversationWindow = async () => {
    throw Error('unexpected_window');
  };
  try {
    const result = f.environment.childOpen({
      executionId: f.item.execution.id,
      target: { rootSessionId: 'root', viewSelection: 1, childSessionId: 'child' },
      readId: 'identity-before-window',
      preview: true,
    });
    expect(f.calls).toContain(`GET exact ${f.item.execution.id}`);
    identity.reject(Error('connection_identity_mismatch'));
    await expect(result).rejects.toThrow('connection_identity_mismatch');
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('exact child previews use the paired root identity while parent detail admission is pending', async () => {
  const f = pendingChildDirectoryFixture();
  f.port.serverInfo!.capabilities.push(
    'session_state',
    'message_changes',
    'conversation_window',
    'conversation_window_latest',
    'conversation_window_anchor',
  );
  const session = { ...f.item.childSession!, nextSeq: '2' };
  f.port.readConversationWindow = async (id, query) => {
    expect(id).toBe(session.id);
    expect(query).toEqual({
      storeId: 'store',
      contextSelectionId: session.contextSelectionId,
      parentSessionId: 'root',
      childDispatchId: f.item.execution.id,
      anchor: 'turn',
      limit: 24,
    });
    return {
      storeId: 'store',
      highWaterSeq: '2',
      snapshotCursor: '10',
      session,
      nextBeforeSeq: null,
      messages: f.rows,
      runs: [],
      tools: [],
      models: [],
      reviews: [],
    };
  };
  const scoped = () => ({ ...f.current, ...f.selected, historyEpoch: 2 });
  const owner = new NativeBackground(
    f.port,
    () => undefined,
    {
      prepare: async () => {
        throw Error('unexpected_control');
      },
      submit: async () => {
        throw Error('unexpected_control');
      },
    },
    undefined,
    scoped,
  );
  const target = { rootSessionId: 'root', viewSelection: 1, childSessionId: 'child' };
  const request = { target, executionId: f.item.execution.id, readId: 'preview' };
  try {
    await expect(owner.open('parent')).rejects.toThrow('background_unavailable');
    await expect(owner.childOpen(request)).rejects.toThrow('background_unavailable');
    const opened = await owner.childOpen({ ...request, preview: true, deferredBodies: true });
    const chunk = owner.childRead({ readId: opened.readId, offset: 0, limit: 65536 });
    expect(chunk.eof).toBe(true);
    expect(JSON.parse(Buffer.from(chunk.data, 'base64').toString())).toMatchObject({
      preview: true,
      beforeSeq: null,
      messages: f.rows,
      historyCursor: '10',
    });
    f.selected.viewSelection++;
    expect(() => owner.childRead({ readId: opened.readId, offset: 0, limit: 65536 })).toThrow(
      'background_observation_changed',
    );
    await expect(owner.childOpen({ ...request, readId: 'retired', preview: true })).rejects.toThrow(
      'background_observation_changed',
    );
    expect(f.calls).not.toContain('GET child-view child');
  } finally {
    owner.release();
    f.environment.release();
    f.main.release();
  }
});

test.each([
  'before',
  'during',
] as const)('an observed child admits its exact first Run when it starts %s the detail read', async (timing) => {
  const f = pendingChildDirectoryFixture();
  const observed = { ...f.item, childRun: null };
  f.port.listAllBackgroundExecutions = async () => [observed];
  let reads = 0;
  f.port.listBackgroundExecutions = async () => ({
    storeId: 'store',
    highWaterSeq: '1',
    upperSeq: '1',
    nextAfterSeq: null,
    snapshotCursor: '1',
    items: [timing === 'during' && ++reads === 1 ? observed : f.item],
  });
  try {
    const directory = await f.environment.open('before-child-start');
    const detail = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: directory.observationId,
      item: observed,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(detail.item.childRun?.id).toBe(f.item.childRun!.id);
    expect(detail.messages).toEqual(f.rows);
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('child changes cover same-sequence edits and removals without reading its full history', async () => {
  const f = pendingChildDirectoryFixture();
  f.port.serverInfo!.capabilities.push('session_state', 'message_changes');
  const session = f.item.childSession!;
  const revised = { ...f.rows[1]!, content: 'New prefix in the original row' };
  const calls: string[] = [];
  f.port.getSessionState = async (id) => {
    expect(id).toBe(session.id);
    return {
      storeId: 'store',
      session,
      snapshotCursor: '12',
      runs: [f.item.childRun!],
      executions: [],
    } as never;
  };
  f.port.listMessageChanges = async (id, input) => {
    expect(id).toBe(session.id);
    expect(input).toMatchObject({
      storeId: 'store',
      afterCursor: '8',
      upperCursor: '12',
      upperSeq: session.nextSeq,
    });
    calls.push(input.afterSeq!);
    const first = input.afterSeq === '0';
    return {
      storeId: 'store',
      sessionId: session.id,
      afterCursor: '8',
      upperCursor: '12',
      nextCursor: '11',
      highWaterSeq: session.nextSeq,
      messages: first ? [revised] : [],
      removedIds: first ? [] : ['withdrawn'],
      nextAfterSeq: first ? revised.seq : null,
    };
  };
  f.port.listMessages = async () => {
    throw Error('unexpected_full_history');
  };
  f.port.getExecution = async () => {
    throw Error('unexpected_old_execution');
  };
  try {
    const directory = await f.environment.open('child-cursor');
    const changed = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: directory.observationId,
      item: f.item,
      previous: {
        item: f.item,
        session,
        upperSeq: session.nextSeq,
        historyCursor: '8',
        messages: f.rows,
        modelOutputs: [],
      },
      changes: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(changed.messages).toEqual([revised]);
    expect(changed.historyCursor).toBe('11');
    expect(changed.changes).toEqual({
      afterCursor: '8',
      upperCursor: '12',
      removedIds: ['withdrawn'],
    });
    expect(changed.control).toBeUndefined();
    expect(calls).toEqual(['0', revised.seq]);
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('pending same-scope directory permits only fresh exact child readonly from its prior complete observation', async () => {
  const f = pendingChildDirectoryFixture();
  const { original, pending } = await f.start();
  try {
    await expect(
      f.environment.stop(original.observationId, f.item.execution.id, 'stale-stop'),
    ).rejects.toMatchObject({ code: 'background_observation_changed' });
    await expect(
      f.environment.outputOpen({
        observationId: original.observationId,
        executionId: f.item.execution.id,
        readId: 'stale-output',
      }),
    ).rejects.toMatchObject({ code: 'background_observation_changed' });
    const child = await f.oldChild(original.observationId);
    expect(child.messages).toEqual(f.rows);
    expect(child.upperSeq).toBe('2');
    expect(child.item.execution.id).toBe(f.item.execution.id);
    expect(child.item.childRun!.id).toBe('original-child-run');
    expect(f.calls).toContain(`GET exact ${f.item.execution.id}`);
    expect(f.calls).toContain('GET execution parent-tool');
    expect(f.calls).toContain('GET child-view child');
    expect(f.calls).toContain('GET child-messages child/0/2');
    expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
  } finally {
    f.release();
    await pending;
    f.environment.release();
    f.main.release();
  }
});

test('cold exact child detail verifies the selected root without waiting for its first directory', async () => {
  const f = pendingChildDirectoryFixture();
  f.port.listAllBackgroundExecutions = async () => {
    throw Error('unrelated_directory_failure');
  };
  const read = (rootSessionId = 'root', viewSelection = 1, childSessionId = 'child') =>
    readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      exact: { executionId: f.item.execution.id, childSessionId },
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId, viewSelection },
    });
  try {
    await expect(f.environment.open('unavailable-first-directory')).rejects.toThrow(
      'unrelated_directory_failure',
    );
    const child = await read();
    expect(child.messages).toEqual(f.rows);
    expect(child.item.childRun?.id).toBe('original-child-run');
    expect(child.upperSeq).toBe('2');
    await expect(read('other-root')).rejects.toMatchObject({
      code: 'background_observation_changed',
    });
    await expect(read('root', 2)).rejects.toMatchObject({
      code: 'background_observation_changed',
    });
    await expect(read('root', 1, 'other-child')).rejects.toMatchObject({
      code: 'background_child_unavailable',
    });
    expect(f.calls.filter((call) => call === 'GET child-view child')).toHaveLength(2);
    expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
  } finally {
    f.environment.release();
    f.main.release();
  }
});

for (const boundary of ['failed', 'closed', 'new-scope'] as const) {
  test(`prior child readonly candidate is revoked when pending directory is ${boundary}`, async () => {
    const f = pendingChildDirectoryFixture();
    const { original, pending } = await f.start();
    try {
      if (boundary === 'failed') f.reject();
      else {
        if (boundary === 'closed') f.environment.close('pending-directory');
        if (boundary === 'new-scope') f.selected.viewSelection++;
        f.release();
      }
      const result = await pending;
      if (boundary === 'failed') expect(result).toBeInstanceOf(Error);
      await expect(f.oldChild(original.observationId)).rejects.toMatchObject({
        code: 'background_observation_changed',
      });
      await expect(
        f.environment.stop(original.observationId, f.item.execution.id, 'stale-stop'),
      ).rejects.toMatchObject({ code: 'background_observation_changed' });
      expect(f.calls.some((call) => call.startsWith('PREPARE') || call.startsWith('POST'))).toBe(
        false,
      );
    } finally {
      f.release();
      await pending;
      f.environment.release();
      f.main.release();
    }
  });
}

for (const handoff of ['published', 'closed'] as const) {
  test(`exact child readonly survives completed directory ${handoff} before renderer commits its new observation`, async () => {
    const f = pendingChildDirectoryFixture();
    const { original, pending } = await f.start();
    try {
      f.release();
      const replacement = (await pending) as Awaited<ReturnType<typeof f.environment.open>>;
      expect(replacement.complete).toBe(true);
      expect(replacement.observationId).not.toBe(original.observationId);
      if (handoff === 'closed') f.environment.close(replacement.readId);
      const before = f.calls.filter((call) => call === `GET exact ${f.item.execution.id}`).length;
      const child = await f.oldChild(original.observationId);
      expect(child.messages).toEqual(f.rows);
      expect(child.upperSeq).toBe('2');
      expect(child.item.execution.id).toBe(f.item.execution.id);
      expect(child.item.childRun!.id).toBe('original-child-run');
      expect(f.calls.filter((call) => call === `GET exact ${f.item.execution.id}`)).toHaveLength(
        before + 2,
      );
      await expect(
        f.environment.stop(original.observationId, f.item.execution.id, 'handoff-stop'),
      ).rejects.toMatchObject({ code: 'background_observation_changed' });
      await expect(
        f.environment.outputOpen({
          observationId: original.observationId,
          executionId: f.item.execution.id,
          readId: 'handoff-output',
        }),
      ).rejects.toMatchObject({ code: 'background_observation_changed' });
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
      f.environment.close(replacement.readId);
      const next = await f.environment.open('next-directory');
      f.environment.close(next.readId);
      await expect(f.oldChild(original.observationId)).rejects.toMatchObject({
        code: 'background_observation_changed',
      });
      expect((await f.oldChild(replacement.observationId)).messages).toEqual(f.rows);
      f.environment.release();
      await expect(f.oldChild(replacement.observationId)).rejects.toMatchObject({
        code: 'background_observation_changed',
      });
    } finally {
      f.release();
      await pending;
      f.environment.release();
      f.main.release();
    }
  });
}

for (const boundary of ['identity', 'scope'] as const) {
  test(`completed previous child observation cannot bypass fresh ${boundary}`, async () => {
    const f = pendingChildDirectoryFixture();
    const { original, pending } = await f.start();
    try {
      f.release();
      const replacement = (await pending) as Awaited<ReturnType<typeof f.environment.open>>;
      f.environment.close(replacement.readId);
      if (boundary === 'scope') f.selected.viewSelection++;
      else
        f.port.listBackgroundExecutions = async () =>
          ({
            items: [
              { ...f.item, execution: { ...f.item.execution, childSessionId: 'different-child' } },
            ],
          }) as never;
      await expect(f.oldChild(original.observationId)).rejects.toMatchObject({
        code:
          boundary === 'identity'
            ? 'background_identity_mismatch'
            : 'background_observation_changed',
      });
      expect(f.calls.some((call) => call.startsWith('GET child-messages'))).toBe(false);
      expect(f.calls.some((call) => call.startsWith('PREPARE') || call.startsWith('POST'))).toBe(
        false,
      );
    } finally {
      f.release();
      await pending;
      f.environment.release();
      f.main.release();
    }
  });
}

for (const corruption of ['none', 'foreign run', 'foreign tool'] as const) {
  test(`environment child presentation reuses exact historical Run and tool facts with ${corruption}`, async () => {
    const item = backgroundItem(1, true),
      f = fixture([item]);
    const oldRun = {
      ...item.childRun!,
      id: 'old-child-run',
      status: 'completed' as const,
      isActive: false,
      finishedAt: 2,
    };
    const currentRun = { ...item.childRun!, carrierExecutionId: item.execution.id };
    const askContent = JSON.stringify({ answer: 'Use blue', answers: { q1: 'blue' } });
    const rows: Message[] = [
      {
        id: 'old-request',
        seq: '1',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'list-call', name: 'files.list', arguments: '{}' }],
      },
      {
        id: 'old-result',
        seq: '2',
        role: 'tool',
        content: 'listed original directory',
        toolCallId: 'list-call',
        sourceIds: ['list-execution'],
      },
      {
        id: 'question-request',
        seq: '3',
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 'ask-call',
            name: 'ask_user',
            arguments: JSON.stringify({ questions: [{ question: 'Which color?' }] }),
          },
        ],
      },
      {
        id: 'question-result',
        seq: '4',
        role: 'tool',
        content: askContent,
        toolCallId: 'ask-call',
        sourceIds: ['ask-execution'],
      },
    ].map((row, index) => ({
      ...row,
      sessionId: 'child',
      runId: index < 2 ? oldRun.id : currentRun.id,
      status: 'complete',
    })) as Message[];
    const tool = (id: string, runId: string, definitionId: string, content: string): Execution =>
      ({
        ...item.execution,
        id,
        sessionId: 'child',
        runId,
        kind: 'tool',
        definitionId,
        definitionVersion: '1',
        status: 'succeeded',
        resultRevision: '7',
        result: { outcome: 'succeeded', content },
      }) as Execution;
    // Retired IDs remain original historical facts, without current tool semantics.
    const listExecution = tool('list-execution', oldRun.id, 'files.list', rows[1]!.content),
      askExecution = tool('ask-execution', currentRun.id, 'ask_user', askContent);
    f.port.getView = async () =>
      ({
        storeId: 'store',
        session: { ...item.childSession!, nextSeq: '4' },
        runs: [currentRun],
        executions: [askExecution],
      }) as never;
    f.port.listMessages = async (_id, options) =>
      structuredClone(rows.filter((row) => BigInt(row.seq) > BigInt(options!.afterSeq!)));
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) => {
      const execution =
        id === listExecution.id ? listExecution : id === askExecution.id ? askExecution : undefined;
      if (!execution) return getExecution(id, options);
      f.calls.push(`GET execution ${id}`);
      return structuredClone(
        corruption === 'foreign tool' && id === listExecution.id
          ? { ...execution, sessionId: 'another-child' }
          : execution,
      );
    };
    const getRun = f.port.getRun;
    f.port.getRun = async (id, options) => {
      if (id !== oldRun.id) return getRun(id, options);
      f.calls.push(`GET run ${id}`);
      return structuredClone(
        corruption === 'foreign run' ? { ...oldRun, sessionId: 'another-child' } : oldRun,
      );
    };
    try {
      const page = await f.environment.open('presentation-directory');
      f.environment.close(page.readId);
      const reading = readNativeBackgroundChild({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        observationId: page.observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
      });
      if (corruption !== 'none') {
        await expect(reading).rejects.toMatchObject({
          code:
            corruption === 'foreign run'
              ? 'background_child_history_mismatch'
              : 'tool_message_identity_mismatch',
        });
      } else {
        const body = await reading;
        expect(body.session.id).toBe('child');
        expect(body.session.rootSessionId).toBe('root');
        expect(body.item.execution.id).toBe(item.execution.id);
        expect(body.presentation!.runs.map((run) => run.id).sort()).toEqual(
          [oldRun.id, currentRun.id].sort(),
        );
        expect(body.presentation!.runs.find((run) => run.id === oldRun.id)!.status).toBe(
          'completed',
        );
        expect(body.presentation!.runs.find((run) => run.id === currentRun.id)!.status).toBe(
          'running',
        );
        expect(body.presentation!.tools).toMatchObject([
          {
            messageId: 'old-result',
            executionId: listExecution.id,
            definitionId: 'files.list',
            definitionVersion: '1',
            status: 'succeeded',
            resultRevision: '7',
          },
          {
            messageId: 'question-result',
            executionId: askExecution.id,
            definitionId: 'ask_user',
            ask: {
              questions: [{ id: 'q1', question: 'Which color?' }],
              summary: 'Use blue',
              answers: { q1: 'blue' },
            },
          },
        ]);
        expect(body.presentation!.tools[0]).not.toHaveProperty('target');
        expect(body.presentation!.executions).toHaveLength(1);
        expect(body.presentation!.executions[0]!.id).toBe(askExecution.id);
        expect(body.presentation!.executions[0]).not.toHaveProperty('result');
        expect(body.presentation!.executions[0]).not.toHaveProperty('childSessionId');
        const refreshedDirectory = await f.environment.open('presentation-refresh');
        f.environment.close(refreshedDirectory.readId);
        const refreshed = await readNativeBackgroundChild({
          bridge: f.bridge,
          generation: 1,
          storeId: 'store',
          observationId: refreshedDirectory.observationId,
          item,
          signal: new AbortController().signal,
          isCurrent: () => true,
          environment: { rootSessionId: 'root', viewSelection: 1 },
          incremental: true,
          previous: body,
        });
        expect(refreshed.messages).toEqual(body.messages);
        expect(refreshed.presentation!.tools).toEqual(body.presentation!.tools);
        expect(refreshed.presentation!.runs.map((run) => run.id).sort()).toEqual(
          [oldRun.id, currentRun.id].sort(),
        );
      }
      expect(f.calls.filter((call) => call === `GET run ${oldRun.id}`)).toHaveLength(1);
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
    } finally {
      f.environment.release();
      f.main.release();
    }
  });
}

for (const scenario of [
  'run unavailable',
  'tool unavailable',
  'active Run retires',
  'incomplete Tool',
] as const) {
  test(`child presentation preserves readable history and recalibrates ${scenario}`, async () => {
    const item = backgroundItem(1, true),
      f = fixture([item]);
    let first = true;
    const run = {
      ...item.childRun!,
      status: scenario === 'active Run retires' ? 'running' : 'completed',
      isActive: scenario === 'active Run retires',
      finishedAt: scenario === 'active Run retires' ? null : 2,
    };
    const rows: Message[] = [
      { id: 'user', role: 'user', content: 'Read the original child file' },
      {
        id: 'request',
        role: 'assistant',
        content: 'Original request',
        toolCalls: [
          { id: 'read-call', name: 'files.read', arguments: '{"path":"original-child.txt"}' },
        ],
      },
      {
        id: 'receipt',
        role: 'tool',
        content: 'Original file result',
        sourceIds: ['read-execution'],
        toolCallId: 'read-call',
      },
    ].map((row, index) => ({
      ...row,
      sessionId: 'child',
      runId: run.id,
      seq: String(index + 1),
      status: scenario === 'incomplete Tool' && index === 2 ? 'incomplete' : 'complete',
    })) as Message[];
    const execution = {
      ...item.execution,
      id: 'read-execution',
      sessionId: 'child',
      runId: run.id,
      kind: 'tool',
      definitionId: 'files.read',
      definitionVersion: '3',
      status: 'succeeded',
      resultRevision: '1',
      result: { outcome: 'succeeded', content: rows[2]!.content },
    } as Execution;
    f.port.getView = async () =>
      ({
        storeId: 'store',
        session: { ...item.childSession!, nextSeq: '3' },
        runs: scenario === 'active Run retires' && first ? [structuredClone(run)] : [],
        executions: [],
        compressionProgress:
          scenario === 'active Run retires'
            ? { runId: run.id, originStoreId: 'store', phase: 'summarizing' }
            : undefined,
      }) as never;
    const cursors: string[] = [];
    f.port.listMessages = async (_id, options) => {
      cursors.push(options!.afterSeq!);
      return structuredClone(rows.filter((row) => BigInt(row.seq) > BigInt(options!.afterSeq!)));
    };
    f.port.getRun = async (id) => {
      f.calls.push(`GET run ${id}`);
      if (first && scenario === 'run unavailable') throw Error('temporary_run_read_failure');
      expect(id).toBe(run.id);
      return structuredClone(run) as never;
    };
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) => {
      if (id !== execution.id) return getExecution(id, options);
      f.calls.push(`GET execution ${id}`);
      if (first && scenario === 'tool unavailable') throw Error('temporary_execution_read_failure');
      return structuredClone(execution);
    };
    const read = async (previous?: Awaited<ReturnType<typeof readNativeBackgroundChild>>) => {
      const directory = await f.environment.open(crypto.randomUUID());
      f.environment.close(directory.readId);
      return readNativeBackgroundChild({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        observationId: directory.observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
        incremental: !!previous,
        previous,
      });
    };
    try {
      const initial = await read();
      expect(initial.messages.map((message) => message.content)).toEqual(
        rows.map((message) => message.content),
      );
      if (scenario.endsWith('unavailable')) {
        expect(initial.presentation!.unavailable).toBe(true);
        expect(initial.presentation!.tools).toEqual([]);
      } else if (scenario === 'active Run retires') {
        expect(initial.presentation!.runs[0]).toMatchObject({
          id: run.id,
          isActive: true,
          status: 'running',
        });
        expect(initial.presentation!.compressionProgress).toMatchObject({
          runId: run.id,
          phase: 'summarizing',
        });
      } else {
        expect(initial.messages[2]!.status).toBe('incomplete');
        expect(initial.presentation!.tools).toEqual([]);
      }
      first = false;
      run.status = 'completed';
      run.isActive = false;
      run.finishedAt = 2;
      rows[2]!.status = 'complete';
      const recovered = await read(initial);
      expect(recovered.messages).toEqual(rows);
      expect(recovered.presentation!.unavailable).toBeUndefined();
      expect(recovered.presentation!.compressionProgress).toBeUndefined();
      expect(recovered.presentation!.runs).toMatchObject([
        { id: run.id, status: 'completed', isActive: false },
      ]);
      expect(recovered.presentation!.tools).toMatchObject([
        {
          messageId: 'receipt',
          executionId: execution.id,
          status: 'succeeded',
          target: 'original-child.txt',
        },
      ]);
      // Failed metadata forces a full read. Active Runs and unresolved requests remain in the tail.
      expect(cursors).toEqual(['0', scenario === 'incomplete Tool' ? '1' : '0']);
      expect(f.calls.filter((call) => call === `GET run ${run.id}`).length).toBeGreaterThan(0);
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
    } finally {
      f.environment.release();
      f.main.release();
    }
  });
}

for (const inView of [true, false]) {
  test(`child Task acknowledgments use the exact ${inView ? 'View' : 'historical'} Run without changing the original receipt`, async () => {
    const item = backgroundItem(1, true);
    const f = fixture([item]);
    const content = '{"accepted":true,"delivery":"queued"}';
    const run = {
      ...item.childRun!,
      configuration: { tools: [{ id: 'task.message', version: '1', extensionId: 'builtin.task' }] },
    };
    const rows: Message[] = [
      { id: 'mail-model', role: 'assistant', content },
      {
        id: 'mail-receipt',
        role: 'tool',
        content,
        sourceIds: ['mail-tool'],
        toolCallId: 'mail-call',
      },
    ].map((row, index) => ({
      ...row,
      sessionId: 'child',
      runId: run.id,
      seq: String(index + 1),
      status: 'complete',
    })) as Message[];
    const execution = {
      ...item.execution,
      id: 'mail-tool',
      kind: 'tool',
      sessionId: 'child',
      runId: run.id,
      definitionId: 'task.message',
      toolCallId: 'mail-call',
      status: 'succeeded',
      resultRevision: '1',
      result: { outcome: 'succeeded', content, details: { accepted: true, delivery: 'queued' } },
    } as Execution;
    f.port.getView = async () =>
      ({
        storeId: 'store',
        session: { ...item.childSession!, nextSeq: '2' },
        runs: inView ? [run] : [],
        executions: [],
      }) as never;
    f.port.listMessages = async () => structuredClone(rows);
    let runReads = 0;
    const getRun = f.port.getRun;
    f.port.getRun = async (id, options) => {
      if (id !== run.id) return getRun(id, options);
      runReads++;
      return structuredClone(run) as never;
    };
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) =>
      id === execution.id ? structuredClone(execution) : getExecution(id, options);
    try {
      const page = await f.environment.open(crypto.randomUUID());
      f.environment.close(page.readId);
      const body = await readNativeBackgroundChild({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        observationId: page.observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
      });
      expect(body.messages).toEqual(rows);
      expect(body.presentation!.tools).toMatchObject([
        { messageId: 'mail-receipt', executionId: 'mail-tool', agentMessageAccepted: true },
      ]);
      expect(runReads).toBe(inView ? 0 : 1);
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
    } finally {
      f.main.release();
      f.environment.release();
    }
  });
}

test('exact child snapshots collect live Shell command fragments within the added budget without directory or control payloads', async () => {
  const item = backgroundItem(1, true);
  const f = fixture([item]);
  const command = `printf '%s' '${'雪🙂"\\\n'.repeat(16000)}'\n# ORIGINAL_COMMAND_TAIL`;
  const executions = Array.from({ length: 3 }, (_, index) => ({
    ...item.execution,
    id: `live-shell-${index}`,
    kind: 'tool',
    sessionId: 'child',
    runId: item.childRun!.id,
    definitionId: 'shell.execute',
    toolCallId: `live-call-${index}`,
    toolInput: { command, key: `shell-${index}` },
    result: null,
  })) as Execution[];
  executions.push(
    { ...executions[0]!, id: 'future', definitionVersion: '2' },
    { ...executions[0]!, id: 'foreign', sessionId: 'other-child' },
    { ...executions[0]!, id: 'legacy-no-call', toolCallId: undefined },
  );
  const model: Execution = {
    ...executions[0]!,
    id: 'child-model',
    kind: 'model',
    definitionId: 'model',
    parentExecutionId: null,
    toolInput: undefined,
  };
  executions.push(model, { ...model, id: 'approval-model', parentExecutionId: 'live-shell-0' });
  const rows: Message[] = [];
  f.port.getView = async () =>
    ({
      storeId: 'store',
      session: { ...item.childSession!, nextSeq: rows.at(-1)?.seq ?? '0' },
      runs: [item.childRun!],
      executions,
    }) as never;
  f.port.listMessages = async () => structuredClone(rows);
  const chunks: { offset: number; limit: number }[] = [];
  const bridge: NativeBridge = {
    watch: f.bridge.watch,
    async request(input) {
      if (input.method === 'background.child.read') chunks.push(input);
      return f.bridge.request(input);
    },
  };
  try {
    const page = await f.environment.open('live-shell-directory');
    expect(page.entries).toEqual([item]);
    f.environment.close(page.readId);
    const body = await readNativeBackgroundChild({
      bridge,
      generation: 1,
      storeId: 'store',
      observationId: page.observationId,
      item,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(body.presentation!.liveTools).toHaveLength(3);
    expect(body.presentation!.executions.filter((entry) => entry.kind === 'model')).toMatchObject([
      {
        id: model.id,
        sessionId: 'child',
        runId: model.runId,
        status: 'running',
        parentExecutionId: null,
      },
    ]);
    const [first, second, preview] = body.presentation!.liveTools!;
    expect(first!.shellInput).toEqual({
      operation: 'execute',
      shellId: 'shell-0',
      command,
      commandOffset: 0,
      commandNextOffset: null,
    });
    expect(second!.shellInput!.command).toBe(command);
    expect(first!.inputSource).toEqual({
      storeId: 'store',
      sessionId: 'child',
      runId: item.childRun!.id,
      toolCallId: 'live-call-0',
    });
    expect(preview!.target).toEndWith('…');
    expect(preview!.shellInput).toEqual({ operation: 'execute', shellId: 'shell-2' });
    expect(preview!.shellInput).not.toHaveProperty('command');
    expect(
      Buffer.byteLength(JSON.stringify(first!.shellInput!.command)) +
        Buffer.byteLength(JSON.stringify(second!.shellInput!.command)),
    ).toBeLessThanOrEqual(524288);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.limit === 65536)).toBe(true);
    expect(chunks.map((chunk) => chunk.offset)).toEqual(chunks.map((_, index) => index * 65536));
    expect(body.presentation!.executions.every((entry) => !('toolInput' in entry))).toBe(true);
    expect(
      body.control!.executions.every((entry) => !('toolInput' in entry) && !('command' in entry)),
    ).toBe(true);
    expect(f.calls.some((call) => call.startsWith('POST') || call.startsWith('PREPARE'))).toBe(
      false,
    );
    const receipt: Message = {
      id: 'saved-live-receipt',
      sessionId: 'child',
      runId: item.childRun!.id,
      seq: '1',
      role: 'tool',
      status: 'complete',
      content: 'saved Shell output',
      sourceIds: ['live-shell-0'],
      toolCallId: 'live-call-0',
    };
    const saved = {
      ...executions[0]!,
      status: 'succeeded' as const,
      resultRevision: '1',
      result: { outcome: 'succeeded' as const, content: receipt.content },
    };
    executions.splice(0, executions.length, saved);
    rows.push(receipt);
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) =>
      id === saved.id ? structuredClone(saved) : getExecution(id, options);
    const updated = await readNativeBackgroundChild({
      bridge,
      generation: 1,
      storeId: 'store',
      observationId: page.observationId,
      item,
      previous: body,
      incremental: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(updated.presentation!.liveTools).toEqual([]);
    expect(updated.presentation!.tools[0]!.shellInput).toEqual({
      operation: 'execute',
      shellId: 'shell-0',
      command,
      commandOffset: 0,
      commandNextOffset: null,
    });
    expect(updated.messages.map((entry) => entry.id)).toEqual([receipt.id]);
    expect(body.presentation!.liveTools).toHaveLength(3);
  } finally {
    f.main.release();
    f.environment.release();
  }
});

for (const corruption of ['foreign', 'future', 'budget', 'partial', 'authority'] as const) {
  test(`child live Shell facts reject ${corruption} input without relaxing the verified child binding`, async () => {
    const item = backgroundItem(1, true);
    const execution = {
      ...item.execution,
      id: 'live-shell',
      kind: 'tool',
      sessionId: 'child',
      runId: item.childRun!.id,
      definitionId: 'shell.execute',
    };
    const fact = {
      messageId: 'native-execution:live-shell',
      executionId: execution.id,
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: execution.status,
      resultRevision: execution.resultRevision,
      inputSource: {
        storeId: 'store',
        sessionId: corruption === 'foreign' ? 'other-child' : 'child',
        runId: item.childRun!.id,
        toolCallId: 'original-call',
      },
      shellInput: {
        operation: 'execute',
        command: corruption === 'budget' ? '雪'.repeat(180000) : 'pwd',
        commandOffset: 0,
        commandNextOffset: corruption === 'partial' ? 3 : null,
      },
      ...(corruption === 'authority' ? { shellResultVerified: true } : {}),
    };
    if (corruption === 'future') fact.definitionVersion = '2';
    const bytes = Buffer.from(
      JSON.stringify({
        item,
        session: item.childSession!,
        upperSeq: '0',
        messages: [],
        modelOutputs: [],
        presentation: {
          runs: [item.childRun!],
          tools: [],
          executions: [execution],
          liveTools: [fact],
        },
      }),
    );
    const closed: string[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      async request(input) {
        if (input.method === 'background.child.open')
          return {
            kind: 'background.child.opened',
            viewGeneration: 1,
            rootSessionId: 'root',
            viewSelection: 1,
            storeId: 'store',
            observationId: 1,
            readId: input.readId,
            executionId: item.execution.id,
            childSessionId: 'child',
            childRunId: item.childRun!.id,
            wireBytes: String(bytes.length),
            wireHash: createHash('sha256').update(bytes).digest('hex'),
          };
        if (input.method === 'background.child.read') {
          const chunk = bytes.subarray(input.offset, input.offset + input.limit);
          return {
            kind: 'background.child.chunk',
            readId: input.readId,
            offset: input.offset,
            nextOffset: input.offset + chunk.length,
            eof: input.offset + chunk.length === bytes.length,
            data: chunk.toString('base64'),
          };
        }
        if (input.method === 'background.child.close') closed.push(input.readId);
        return null;
      },
    };
    await expect(
      readNativeBackgroundChild({
        bridge,
        generation: 1,
        storeId: 'store',
        observationId: 1,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
      }),
    ).rejects.toMatchObject({ code: 'background_child_history_mismatch' });
    expect(closed).toHaveLength(1);
  });
}
