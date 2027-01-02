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
import { NativeBackground, nativeAgentSteeringInputId } from '../../electron/background';
import { NativeCallerJournal } from '../../electron/caller-journal';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { readNativeBackground, readNativeBackgroundChild } from '../../src/native-background';
import type { NativeBridge } from '../../src/native-bridge';
import { readNativeJobOutput, readNativeShellCommand } from '../../src/native-job-output';
import { readNativeModelOutput } from '../../src/native-model-output';
import { backgroundItem, backgroundShellItem } from '../background-item.fixture';
import { memoryPrivateData } from '../private-data.fixture';
import { fixture } from './fixture';

export function registerDirectoryTests() {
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
        expect(f.calls.slice(before).filter((call) => call.startsWith('GET output'))).toHaveLength(
          1,
        );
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
      expect(
        f.calls.filter((call) => call.startsWith('PREPARE') || call.startsWith('POST')),
      ).toEqual(['PREPARE job-1/exact-stop', 'POST exact-stop']);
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
        return all
          .filter((m) => BigInt(m.seq) > BigInt(options!.afterSeq!))
          .slice(0, options!.limit);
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
    'inline' as const,
  ])('selected live child accepts a newer verified active Model prefix (deferred: %s)', async (deferred) => {
    const item = backgroundItem(1, true),
      f = fixture([item]);
    const content = 'old, now updated 中文🙂 prefix';
    const inline = deferred === 'inline';
    const reasoning = inline ? '公开的思考'.repeat(1000) : '';
    const output = { complete: false, content, reasoning, toolCalls: [] };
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
      reasoningBytes: String(Buffer.byteLength(reasoning)),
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
        ...(inline
          ? {
              firstOutput: 'reasoning' as const,
              sourceIds: ['child-model'],
              inlineReasoningBytes: '9',
            }
          : {
              outputBody: {
                kind: 'model_output',
                executionId: 'child-model',
                complete: false,
                contentBytes: '3',
                reasoningBytes: '0',
                toolCallCount: 0,
              },
            }),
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
      if (inline) return;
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
}
