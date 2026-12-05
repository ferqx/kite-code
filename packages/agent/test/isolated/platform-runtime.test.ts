import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

test.skipIf(process.platform !== 'win32')('reads mixed-case Path in a Windows worker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kite-worker-path-'));
  writeFileSync(join(dir, 'fixture-tool.exe'), '');
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (['PATH', 'PATHEXT'].includes(key.toUpperCase())) delete env[key];
  const worker = new Worker(
    `const {parentPort,workerData}=require('node:worker_threads');import(workerData).then(({findExecutable})=>parentPort.postMessage(!!findExecutable('fixture-tool')));`,
    {
      eval: true,
      workerData: new URL('../../src/platform/runtime.ts', import.meta.url).href,
      env: { ...env, Path: dir, PathExt: '.EXE' },
    },
  );
  try {
    expect(
      await new Promise((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
      }),
    ).toBe(true);
  } finally {
    await worker.terminate();
    rmSync(dir, { recursive: true, force: true });
  }
});
