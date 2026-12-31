import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { Json } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { createDefaultFileCheckpointConfiguration } from '../../src/file-checkpoint-configuration';

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} as const satisfies ModelEvent;
const call = (id: string, name: string, input: Json) => [
  { type: 'tool_call', id, name, arguments: JSON.stringify(input) } as const,
  { ...finish, reason: 'tool_calls' } as const,
];
async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 8000;
  for (;;) {
    const v = await read();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw Error('fixture_timeout');
    await Bun.sleep(10);
  }
}
for (const mode of [
  'valid',
  'manual',
  'fork',
  'ordinary',
  'forged-content',
  'wrong-original',
  'wrong-session',
  'missing-lineage',
  'wrong-selection',
  'wrong-receipt',
  'wrong-role',
] as const)
  test(`native checkpoint proof after stopped task: ${mode}`, async () => {
    const negative = !['valid', 'manual', 'fork', 'ordinary'].includes(mode);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-files-continuation-')));
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const path = join(workspace, 'records.txt');
    writeFileSync(path, 'line 1\n');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
    let store = await openSqliteStore({
      ...profile,
      compactDesktopHistory: true,
      leanHistory: true,
    });
    let runtime: ReturnType<typeof createRuntime> | undefined;
    let held = false,
      firstRequests = 0;
    const input = 'Update records.txt to contain line 1, line 2; then write summary.txt with done.';
    function start(model: Parameters<typeof createRuntime>[0]['model'], inject = false) {
      const files = createDefaultFileCheckpointConfiguration({
        profile,
        runtime: () =>
          !inject || !negative
            ? runtime!
            : new Proxy(runtime!, {
                get(target, key) {
                  if (
                    key === 'getRun' &&
                    (mode === 'missing-lineage' || mode === 'wrong-selection')
                  )
                    return async (id: string) => {
                      const run = await target.getRun(id);
                      return run?.originCommandId === 'resume' && mode === 'missing-lineage'
                        ? { ...run, continuedFromRunId: undefined }
                        : run?.originCommandId === 'original' && mode === 'wrong-selection'
                          ? { ...run, contextSelectionId: 'foreign-selection' }
                          : run;
                    };
                  if (key === 'getCommand' && mode === 'wrong-receipt')
                    return async (id: string) => {
                      const command = await target.getCommand(id);
                      return command?.id === 'resume'
                        ? {
                            ...command,
                            receipt: {
                              ...(command.receipt as Record<string, Json>),
                              previousRunId: 'foreign-run',
                            },
                          }
                        : command;
                    };
                  if (key === 'readModelInput' && mode !== 'missing-lineage')
                    return async (input: Parameters<typeof target.readModelInput>[0]) => {
                      const result = await target.readModelInput(input);
                      if (result.originCommandId !== 'resume') return result;
                      const messages = result.request.messages.map((message) => {
                        if (
                          message.role !== 'user' ||
                          !message.content.startsWith(
                            'The user explicitly continued this stopped task.\n',
                          )
                        )
                          return message;
                        if (mode === 'wrong-role')
                          return { ...message, role: 'assistant' as const };
                        if (mode === 'forged-content')
                          return {
                            ...message,
                            content: message.content.replace(
                              'Update records.txt',
                              'Substitute records.txt',
                            ),
                          };
                        if (mode === 'wrong-original')
                          return {
                            ...message,
                            content: message.content.replace('"runId":"', '"runId":"other-run-'),
                          };
                        if (mode === 'wrong-session')
                          return {
                            ...message,
                            content: message.content.replace(
                              '"sessionId":"s"',
                              '"sessionId":"other-session"',
                            ),
                          };
                        return message;
                      });
                      return { ...result, request: { ...result.request, messages } };
                    };
                  const value = Reflect.get(target, key);
                  return typeof value === 'function' ? value.bind(target) : value;
                },
              }),
        isolatedRoots: [profile.dataRoot],
        runtimeAssets: () => [],
      });
      return createRuntime({
        store,
        artifacts: createArtifactStore({ profile, store, compactModelBodies: true }),
        workspaceSerialLocks: createWorkspaceSerialLocks(profile),
        extensions: [files.extension],
        modelId: 'fixed',
        model,
        sources: { freezeSessionSystem: true, capture: async () => [] },
        permissions: {
          async authorize(request) {
            const capability = await files.describeRequest(request);
            return {
              allowed: true,
              revision: capability?.revision ?? 'fixture-permission',
              ...(capability
                ? {
                    snapshot: {
                      namespace: 'builtin.permissions',
                      version: '1',
                      data: { capability } as unknown as Json,
                    },
                  }
                : {}),
            };
          },
        },
      });
    }
    try {
      runtime = start({
        async *stream(_request, { signal }) {
          if (firstRequests++ === 0) {
            yield* call('original-read', 'read_file', { path: 'records.txt' });
            return;
          }
          held = true;
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener('abort', () => resolve(), { once: true });
          });
          signal.throwIfAborted();
          yield finish;
        },
      });
      const expectedStoreId = (await store.getMetadata()).storeId;
      const base = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'owned',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        ...base,
        commandId: 'create',
        workspaceId: 'w',
        title: 'owned',
      });
      await runtime.submitCommand({
        ...base,
        commandId: 'original',
        request: { kind: 'run.start', content: input },
      });
      const read = await until(async () => {
        const r = (await store.listExecutions('s')).find(
          (e) => e.callId === 'original-read' && e.status === 'succeeded',
        );
        return held ? r : undefined;
      });
      expect(read.authorization?.dispatched).toBe(true);
      if (mode === 'manual') {
        await runtime.cancelRun({ ...base, commandId: 'stop', runId: read.runId! });
        await until(async () => {
          const run = await store.getRun(read.runId!);
          return run && !run.isActive ? run : undefined;
        });
      }
      await runtime.close();
      runtime = undefined;
      store = await openSqliteStore({ ...profile, compactDesktopHistory: true, leanHistory: true });
      const prev = (await store.getRun(read.runId!))!;
      expect(prev).toMatchObject({
        status: 'cancelled',
        reason: mode === 'manual' ? 'cancel_requested' : 'service_shutdown',
      });
      const oldHuman = (await store.listMessages('s')).filter((m) => m.role === 'user');
      expect(oldHuman).toHaveLength(1);
      const next = createFixedModel([
        call('next-read', 'read_file', { path: 'records.txt' }),
        call('next-edit', 'edit_file', {
          path: 'records.txt',
          old_string: 'line 1\n',
          new_string: 'line 1\nline 2\n',
        }),
        call('next-write', 'write_file', { path: 'summary.txt', content: 'done\n' }),
        [{ type: 'text_delta', text: 'done' }, finish],
      ]);
      runtime = start(next, true);
      if (mode === 'valid') {
        await runtime.createSession({
          ...base,
          sessionId: 'other',
          commandId: 'create-other',
          workspaceId: 'w',
          title: 'other',
        });
        const error = await runtime
          .submitCommand({
            ...base,
            sessionId: 'other',
            commandId: 'foreign',
            request: {
              kind: 'run.start',
              content: '',
              continuation: { runId: prev.id, contextSelectionId: prev.contextSelectionId },
            },
          })
          .then(
            () => 'unexpected-success',
            (e: { code?: string }) => e.code,
          );
        expect(error).not.toBe('unexpected-success');
        expect(await store.listExecutions('other')).toHaveLength(0);
      }

      await runtime.submitCommand({
        ...base,
        commandId: 'resume',
        request: {
          kind: 'run.start',
          content: mode === 'ordinary' ? input : '',
          ...(mode === 'ordinary'
            ? {}
            : { continuation: { runId: prev.id, contextSelectionId: prev.contextSelectionId } }),
        },
      });
      const receipt = await runtime.waitForCommand('resume', { timeoutMs: 8000 });
      const resumed = await until(async () => {
        const r = await store.getRun((receipt.receipt as { runId: string }).runId);
        return r && !r.isActive ? r : undefined;
      });
      const tools = (await store.listExecutions('s')).filter(
        (e) => e.runId === resumed.id && e.kind === 'tool',
      );
      console.log(
        JSON.stringify({
          mode,
          tools: tools.map((e) => ({
            id: e.id,
            callId: e.callId,
            status: e.status,
            dispatched: e.authorization?.dispatched,
            content: (e.result as { content?: string })?.content?.slice(0, 100),
          })),
        }),
      );
      expect(resumed).toMatchObject({
        status: 'completed',
        ...(mode === 'ordinary' ? {} : { continuedFromRunId: prev.id }),
      });
      const humans = (await store.listMessages('s')).filter((m) => m.role === 'user');
      if (mode === 'ordinary') expect(humans).toHaveLength(2);
      else expect(humans).toEqual(oldHuman);
      expect(
        next.requests[0]?.messages.some(
          (m) =>
            m.role === 'user' &&
            m.content.startsWith('The user explicitly continued this stopped task.\n'),
        ),
      ).toBe(mode !== 'ordinary');
      if (mode !== 'ordinary') {
        for (const request of next.requests) {
          const user = request.messages.filter(
            (m) => m.role === 'user' && m.sourceIds?.includes('original'),
          );
          expect(user).toHaveLength(1);
          expect(user[0]?.content).toStartWith(
            'The user explicitly continued this stopped task.\n',
          );
          expect(user[0]?.content).not.toBe(input);
        }
      }
      expect(tools.map((e) => [e.callId, e.status])).toEqual([
        ['next-read', 'succeeded'],
        ['next-edit', negative ? 'failed' : 'succeeded'],
        ['next-write', negative ? 'failed' : 'succeeded'],
      ]);
      if (negative) {
        expect(tools.slice(1).map((e) => (e.result as { content: string }).content)).toEqual([
          'checkpoint_model_boundary_unavailable',
          'checkpoint_model_boundary_unavailable',
        ]);
        expect(readFileSync(path, 'utf8')).toBe('line 1\n');
        expect(existsSync(join(workspace, 'summary.txt'))).toBe(false);
        return;
      }
      expect(readFileSync(path, 'utf8')).toBe('line 1\nline 2\n');
      expect(readFileSync(join(workspace, 'summary.txt'), 'utf8')).toBe('done\n');
      const records = await store.listExtensionRecords({
        sessionId: 's',
        extensionId: 'builtin.files',
        limit: 200,
      });
      const point = records.find((r) => r.contentType === 'builtin.files.checkpoint');
      expect(point?.value).toMatchObject({
        boundary: {
          runId: mode === 'ordinary' ? resumed.id : prev.id,
          triggerMessageId: (mode === 'ordinary' ? humans[1] : oldHuman[0])!.id,
          contextSelectionId: resumed.contextSelectionId,
        },
      });
      const details = await runtime.queryExtension({
        ...base,
        extensionId: 'builtin.files',
        queryId: 'files.checkpoint.detail',
        input: { pointId: (point!.value as { id: string }).id },
      });
      expect(
        (details[0]!.payload as { files: { path: string; status: string }[] }).files
          .map((f) => [f.path, f.status])
          .sort(),
      ).toEqual([
        ['records.txt', 'restore'],
        ['summary.txt', 'remove'],
      ]);
      if (mode === 'valid' || mode === 'fork') {
        if (mode === 'fork') {
          await runtime.forkSession({
            expectedStoreId,
            sourceSessionId: 's',
            expectedContextSelectionId: resumed.contextSelectionId,
            newSessionId: 'fork',
            commandId: 'fork-command',
            subjectId: 'owner',
            title: 'fork',
          });
        }
        await runtime.submitCommand({
          ...base,
          ...(mode === 'fork' ? { sessionId: 'fork' } : {}),
          commandId: 'restore',
          request: {
            kind: 'extension.invoke',
            extensionId: 'builtin.files',
            actionId: 'files.checkpoint.restore',
            definitionVersion: '1',
            input: {
              checkpointId: (point!.value as { id: string }).id,
              restoreId: 'restore-owned',
            },
          },
        });
        await runtime.waitForCommand('restore', { timeoutMs: 8000 });
        expect(readFileSync(path, 'utf8')).toBe('line 1\n');
        expect(existsSync(join(workspace, 'summary.txt'))).toBe(false);
      }
    } finally {
      await runtime?.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 25000);
