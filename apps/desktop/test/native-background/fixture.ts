import { expect } from 'bun:test';
import type { AgentClient, BackgroundExecutionItem, Command } from '@kite-ai/client';
import { NativeBackground } from '../../electron/background';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { readNativeBackgroundChild } from '../../src/native-background';
import type { NativeBridge } from '../../src/native-bridge';
import { backgroundItem } from '../background-item.fixture';

export function fixture(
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

export function pendingChildDirectoryFixture(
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
