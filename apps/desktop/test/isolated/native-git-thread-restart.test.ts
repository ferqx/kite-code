import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeGitThread } from '../../electron/git-thread';
import type { ExecutionRoot } from '../../electron/git-thread-protocol';

test('late cleanup in a retired Git worker cannot discard cancellation for its successor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-git-thread-restart-'));
  const fixture = join(root, 'worker.cjs');
  writeFileSync(
    fixture,
    `const {parentPort} = require('node:worker_threads');
let read;
parentPort.on('message', ({kind, id, scope, command}) => {
  if (kind !== 'command') return;
  if (command.method === 'selection.prepare') {
    read = id;
    parentPort.postMessage({kind:'executionRoot', id:1, scope});
    if (scope.generation === 1) parentPort.close();
  } else if (command.method === 'selection.invalidate') {
    parentPort.postMessage({kind:'cancelExecutionRoot', id:1});
    parentPort.postMessage({kind:'result', id:read});
    parentPort.postMessage({kind:'result', id});
  } else if (command.method === 'shutdown') {
    parentPort.postMessage({kind:'result', id});
    parentPort.close();
  }
});`,
  );
  const first = Promise.withResolvers<AbortSignal>();
  const second = Promise.withResolvers<AbortSignal>();
  const oldResponse = Promise.withResolvers<ExecutionRoot>();
  const newResponse = Promise.withResolvers<ExecutionRoot>();
  const response = { rootUri: 'file:///workspace', revision: 'test' };
  let generation = 1;
  const thread = new NativeGitThread(
    () => ({
      generation,
      viewSelection: 1,
      storeId: 'store',
      sessionId: 'session',
      workspaceId: 'work',
    }),
    [],
    (scope, signal) => {
      if (scope.generation === 1) {
        first.resolve(signal);
        return oldResponse.promise;
      }
      second.resolve(signal);
      return newResponse.promise;
    },
    () => {},
    () => {},
    fixture,
  );
  try {
    const rejected = expect(thread.prepareSelectedBranch()).rejects.toThrow(
      'native_git_worker_unavailable',
    );
    const oldSignal = await first.promise;
    await rejected;
    expect(oldSignal.aborted).toBe(true);
    generation = 2;
    const prepared = thread.prepareSelectedBranch();
    const currentSignal = await second.promise;
    oldResponse.resolve(response);
    await Promise.resolve();
    expect(currentSignal.aborted).toBe(false);
    await thread.invalidateExecutionRoot();
    await prepared;
    expect(currentSignal.aborted).toBe(true);
  } finally {
    oldResponse.resolve(response);
    newResponse.resolve(response);
    await thread.close();
    rmSync(root, { recursive: true, force: true });
  }
});
