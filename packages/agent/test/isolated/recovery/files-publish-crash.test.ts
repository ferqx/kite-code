import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { AgentRuntime } from '../../../src/runtime/core';
import { openSqliteStore } from '../../../src/sqlite';
import type { OwnerRef } from '../../../src/storage/types';

test('desktop startup recovery never redispatches a native Files write killed after publication', async () => {
  const dataRoot = temporaryDirectory('kite-files-publish-crash-');
  const workspace = join(dataRoot, 'workspace');
  mkdirSync(workspace, { mode: 0o700 });
  const path = join(workspace, 'delivery.txt');
  const profile = { dataRoot, profile: 'test' };
  const child = Bun.spawn(
    [process.execPath, fileURLToPath(new URL('./files-publish-crash-child.ts', import.meta.url))],
    {
      env: { ...process.env, TEST_DATA_ROOT: dataRoot, TEST_WORKSPACE: workspace },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let before: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let after: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let runtime: AgentRuntime | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    reader = child.stdout.getReader();
    const readLine = async () => {
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes('\n')) {
        const next = await reader!.read();
        if (next.done) throw Error(await new Response(child.stderr).text());
        text += decoder.decode(next.value, { stream: true });
      }
      return text.split('\n')[0]!;
    };
    const ready = JSON.parse(
      await Promise.race([
        readLine(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('files_publish_barrier_timeout')), 10000);
        }),
      ]),
    ) as { phase: string; owner: OwnerRef; storeId: string; runId: string };
    clearTimeout(timeout);
    expect(ready.phase).toBe('actual_files_after_publish_before_ack');
    expect(readFileSync(path, 'utf8')).toBe('verified-native-write\r\n');
    const published = statSync(path, { bigint: true });
    expect(published.nlink).toBe(1n);

    child.kill('SIGKILL');
    await child.exited;
    if (process.platform !== 'win32') expect(child.signalCode).toBe('SIGKILL');

    before = await openSqliteStore({ ...profile, mode: 'readonly' });
    const crossed = await before.getView('crashed');
    expect(crossed.runs).toHaveLength(1);
    expect(crossed.runs[0]).toMatchObject({ id: ready.runId, isActive: true });
    expect(crossed.executions).toHaveLength(1);
    const original = crossed.executions[0]!;
    expect(original).toMatchObject({
      originStoreId: ready.storeId,
      sessionId: 'crashed',
      runId: ready.runId,
      definitionId: 'files.write',
      definitionVersion: '3',
      status: 'dispatching',
      result: null,
    });

    after = await openSqliteStore(profile);
    let requests = 0;
    let authorizations = 0;
    runtime = new AgentRuntime({
      store: after,
      permissions: {
        async authorize() {
          authorizations++;
          throw Error('desktop_recovery_must_not_authorize_redispatch');
        },
      },
      model: {
        stream() {
          requests++;
          throw Error('desktop_recovery_must_not_request_model');
        },
      },
    });
    runtime.startDesktopRecovery('user');
    await runtime.startupRecovery;
    runtime.startDesktopRecovery('user');
    await runtime.startupRecovery;

    const recovered = await before.getView('crashed');
    expect(recovered.executions).toHaveLength(1);
    expect(recovered.executions[0]).toMatchObject({
      id: original.id,
      input: original.input,
      decisionSource: original.decisionSource,
      status: 'outcome_unknown',
    });
    expect(recovered.runs).toHaveLength(1);
    expect(recovered.runs[0]).toMatchObject({ id: ready.runId, isActive: false });
    expect(requests).toBe(0);
    expect(authorizations).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe('verified-native-write\r\n');
    expect(statSync(path, { bigint: true })).toMatchObject({
      dev: published.dev,
      ino: published.ino,
      ctimeNs: published.ctimeNs,
      mtimeNs: published.mtimeNs,
    });
  } finally {
    clearTimeout(timeout);
    child.kill('SIGKILL');
    await child.exited;
    reader?.releaseLock();
    await runtime?.close();
    await after?.close();
    await before?.close();
    removeTemporaryDirectory(dataRoot);
  }
}, 15000);
