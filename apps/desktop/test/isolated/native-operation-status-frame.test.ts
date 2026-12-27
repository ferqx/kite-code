import { expect, test } from 'bun:test';
import type { AgentClient, Command, Run } from '@kite-ai/client';
import type { IpcMainInvokeEvent } from 'electron';
import { NativeCompression } from '../../electron/compression';
import { registerNativeIpc } from '../../electron/native-ipc';
import { NativeRecovery } from '../../electron/recovery';
import { nativeChannel } from '../../src/native-bridge';
import { memoryPrivateData } from '../private-data.fixture';

const frame = { url: new URL('./index.html', import.meta.url).href },
  contents = { mainFrame: frame };
const event = { sender: contents, senderFrame: frame };
const view = { storeId: 'store', session: { id: 's', rootSessionId: 's', parentSessionId: null } };
const run = (id: string, cmd: string) =>
  ({
    id,
    originStoreId: 'store',
    sessionId: 's',
    originCommandId: cmd,
    status: 'completed',
    isActive: false,
    createdAt: 1,
    finishedAt: 2,
    reason: null,
    configuration: { summary: 'x'.repeat(32768) },
  }) as Run;
async function invokeFrame(project: () => unknown) {
  let handler!: (event: IpcMainInvokeEvent, value: unknown) => Promise<unknown>;
  const stop = registerNativeIpc({
    ipcMain: {
      handle(ch: string, h: typeof handler) {
        if (ch === nativeChannel) handler = h;
      },
      removeHandler() {},
    } as never,
    window: () => ({ isDestroyed: () => false, webContents: contents }) as never,
    rendererUrl: frame.url,
    caller: async () => ({ invoke: async () => project() }) as never,
  });
  try {
    return await handler(event as unknown as IpcMainInvokeEvent, {
      method: 'state',
      generation: 1,
    });
  } finally {
    stop();
  }
}
test('completed compression history stays out of actual native IPC frames', async () => {
  const commands = new Map<string, Command>();
  const client = {
    serverInfo: { storeId: 'store' },
    compressContext: async (_s: string, input: { commandId: string }) => {
      const command = {
        id: input.commandId,
        originStoreId: 'store',
        sessionId: 's',
        kind: 'context.compress',
        status: 'applied',
        receipt: { runId: 'run-' + input.commandId },
        cancelRequestedAt: null,
      } as Command;
      commands.set(command.id, command);
      return command;
    },
    getView: async () => view,
    getRun: async (id: string) => run(id, id.slice(4)),
    getCommand: async (id: string) => commands.get(id)!,
  } as unknown as AgentClient;
  const host = new NativeCompression(client, () => {});
  for (let n = 0; n < 130; n++)
    await host.submit(
      {
        kind: 'compress',
        storeId: 'store',
        sessionId: 's',
        rootSessionId: 's',
        selectionId: 'selection-' + n,
        compressionId: null,
        commandId: 'c-' + n,
      },
      async () => {},
    );
  const project = () => ({
    compressionSubmissions: host.submissionsFor({ sessionId: 's', storeId: 'store' }),
  });
  const bytes = Buffer.byteLength(JSON.stringify(project()));
  expect(bytes).toBeLessThan(4096);
  expect(await invokeFrame(project)).toMatchObject({ ok: true });
  expect((await host.lookup('c-0')).id).toBe('c-0');
  expect(project().compressionSubmissions).toHaveLength(2);
});
test('completed recovery history stays out of actual native IPC frames', async () => {
  const commands = new Map<string, Command>();
  const client = {
    getView: async () => view,
    getRun: async (id: string) => run(id, 'origin'),
    resumeRun: async (_s: string, input: { commandId: string; runId: string }) => {
      const command = {
        id: input.commandId,
        originStoreId: 'store',
        sessionId: 's',
        kind: 'run.resume',
        status: 'applied',
        receipt: {
          outcome: 'run_resumed',
          runId: input.runId,
          originalCommandId: 'origin',
          boundary: 'tool_calls',
        },
        cancelRequestedAt: null,
      } as Command;
      commands.set(command.id, command);
      return command;
    },
    getCommand: async (id: string) => commands.get(id)!,
  } as unknown as AgentClient;
  const host = new NativeRecovery(
    client,
    () => ({ generation: 1, selection: 1, storeId: 'store', sessionId: 's' }),
    () => {},
    memoryPrivateData(),
  );
  let original = '';
  for (let n = 0; n < 130; n++) {
    const facts = await host.prepare('run', 'run-' + n, 'read-' + n);
    const receipt = await host.submit(facts.observationId, false);
    expect(receipt.phase).toBe('resumed');
    if (n === 0) original = receipt.commandId;
  }
  const project = () => ({ recoverySubmissions: host.submissions });
  const bytes = Buffer.byteLength(JSON.stringify(project()));
  expect(bytes).toBeLessThan(4096);
  expect(await invokeFrame(project)).toMatchObject({ ok: true });
  expect((await host.lookup(original, 'original')).commandId).toBe(original);
  expect(project().recoverySubmissions).toHaveLength(2);
});
