import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createFileTools, createWorkspaceFiles } from '../../../src/files';
import { createNativeWorkspaceFileIo } from '../../../src/files-native-binding';
import { openSqliteStore } from '../../../src/sqlite';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
function call(name: string, input: unknown): ModelEvent[] {
  return [
    { type: 'tool_call', id: 'call', name, arguments: JSON.stringify(input) },
    { ...finish, reason: 'tool_calls' },
  ];
}
// The hosted runner can reject the fixture before any file-tool assertions run.
// Log only path classes and the index of the first failing prefix, never the path.
function diagnoseWindowsRoot(root: string) {
  const pathClass = /^[a-z]:\\/i.test(root)
    ? 'drive-absolute'
    : root.startsWith('\\\\?\\')
      ? 'extended'
      : 'other';
  if (pathClass !== 'drive-absolute') return { pathClass };
  const drive = win32.parse(root).root;
  const parts = root.slice(drive.length).split('\\').filter(Boolean);
  if (parts.length > 16) return { pathClass, depth: parts.length };
  for (let index = 0; index <= parts.length; index++) {
    const prefix = win32.join(drive, ...parts.slice(0, index));
    try {
      createNativeWorkspaceFileIo(prefix, [], false).close();
    } catch (error) {
      let nativePathDiffers: boolean | null = null;
      try {
        nativePathDiffers = realpathSync.native(prefix).toLowerCase() !== prefix.toLowerCase();
      } catch {
        // Capture the original failure, even if Bun's native path query also fails.
      }
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      return {
        pathClass,
        depth: parts.length,
        firstRejectedIndex: index,
        nativePathDiffers,
        code,
      };
    }
  }
  return { pathClass, depth: parts.length, firstRejectedIndex: null };
}

test('fixed model uses ordinary UnifiedExecution file tools; read returns the exact persisted baseline, unknown/denied tools have no file I/O', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'kite-files-runtime-'));
  // Native Files checks each physical ancestor against the path we pass it.
  const root =
    process.platform === 'win32' ? realpathSync.native(temporary) : realpathSync(temporary);
  let files: ReturnType<typeof createWorkspaceFiles>;
  try {
    files = createWorkspaceFiles({ root });
  } catch (error) {
    if (process.platform === 'win32') {
      console.error(
        'Windows Files runtime fixture root:',
        JSON.stringify(diagnoseWindowsRoot(root)),
      );
    }
    throw error;
  }
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'new' });
  const model = createFixedModel([
    call('write_file', { path: 'actual.txt', content: 'hello' }),
    [finish],
    call('read_file', { path: 'actual.txt' }),
    [finish],
    call('files.unknown', { path: 'unknown', content: 'bad' }),
    [finish],
    call('write_file', { path: 'denied', content: 'bad' }),
    [finish],
  ]);
  let deny = false;
  let fileAuthorization = 0;
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    permissions: {
      async authorize(request) {
        if (request.definitionId.startsWith('files.')) {
          fileAuthorization++;
          return { allowed: !deny, revision: '1' };
        }
        return { allowed: true, revision: '1' };
      },
    },
    extensions: [{ id: 'files', version: '1', apiMajor: 1, tools: createFileTools(files) }],
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'temp',
    });
    await runtime.createSession({
      expectedStoreId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      subjectId: 'owner',
      title: 'files',
    });
    const submit = async (commandId: string) => {
      await runtime.submitCommand({
        expectedStoreId,
        commandId,
        sessionId: 's',
        subjectId: 'owner',
        request: { kind: 'run.start', content: `New task: ${commandId}` },
      });
      const command = await runtime.waitForCommand(commandId);
      expect(command.status).toBe('applied');
      const receipt = command.receipt as { runId: string; businessCommandId?: string };
      const businessId = receipt.businessCommandId ?? command.id;
      const business = await store.getCommand(businessId);
      expect(business).toMatchObject({
        status: 'applied',
        sessionId: 's',
        rootWorkCommandId: commandId,
      });
      expect((business!.request as { content: string }).content).toBe(`New task: ${commandId}`);
      const actualRun = await store.getRun(receipt.runId);
      expect(actualRun).toMatchObject({
        status: 'completed',
        originCommandId: businessId,
        rootWorkCommandId: commandId,
      });
      const executions = (await store.listExecutions('s')).filter(
        (execution) => execution.runId === actualRun!.id,
      );
      const models = executions.filter((execution) => execution.kind === 'model');
      expect(models).toHaveLength(2);
      for (const execution of models) {
        expect(execution).toMatchObject({
          status: 'succeeded',
          originCommandId: businessId,
          rootWorkCommandId: commandId,
        });
        expect(
          model.requests
            .find((request) => request.requestId === execution.id)
            ?.messages.find((message) => message.sourceIds?.includes(businessId)),
        ).toMatchObject({ content: `New task: ${commandId}`, sourceIds: [businessId] });
      }
      for (const tool of executions.filter((execution) => execution.kind === 'tool'))
        expect(tool).toMatchObject({ originCommandId: businessId, rootWorkCommandId: commandId });
    };
    await submit('write');
    expect(readFileSync(join(root, 'actual.txt'), 'utf8')).toBe('hello');
    const written = (await store.listExecutions('s')).find((e) => e.definitionId === 'files.write');
    expect(written?.status).toBe('succeeded');
    await submit('read');
    const read = (await store.listExecutions('s')).find((e) => e.definitionId === 'files.read');
    expect(read?.status).toBe('succeeded');
    const result = read?.result as { content: string };
    const observed = JSON.parse(result.content) as { baseline: unknown; content: string };
    expect(observed.content).toBe('hello');
    expect(observed.baseline).toEqual((await files.read('actual.txt')).baseline);
    await submit('unknown');
    expect(existsSync(join(root, 'unknown'))).toBe(false);
    deny = true;
    await submit('deny');
    expect(existsSync(join(root, 'denied'))).toBe(false);
    expect(fileAuthorization).toBe(5);
    expect(
      (await store.listExecutions('s')).find(
        (e) => e.definitionId === 'files.write' && e.status === 'failed',
      )?.status,
    ).toBe('failed');
  } finally {
    await runtime.close();
    await files.close();
    rmSync(root, { recursive: true, force: true });
  }
});
