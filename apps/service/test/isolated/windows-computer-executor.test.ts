import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTraceEngineAssets } from '../../src/trace-extensions/engine/build-assets';
import { windowsComputerExecutor } from '../../src/windows-computer-executor';

let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'kite-computer-'));
  await buildTraceEngineAssets(root);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const signal = new AbortController().signal;
test('isolated Windows computer calls return the final expression and expose no host runtime', async () => {
  const executor = await windowsComputerExecutor(root)!.create('test');
  const calls: unknown[] = [];
  const result = await executor.execute({
    signal,
    code: `console.log(typeof process, typeof Bun, typeof fetch, typeof require);
      const view = await computer.snapshot({windowId:'1'});
      await computer.click({ref:view.ref});
      view`,
    async call(method, args) {
      calls.push({ method, args });
      return { ref: '@s:e1' };
    },
  });
  expect(calls).toEqual([
    { method: 'snapshot', args: { windowId: '1' } },
    { method: 'click', args: { ref: '@s:e1' } },
  ]);
  expect(result).toEqual({
    output: 'undefined undefined undefined undefined\n',
    value: { ref: '@s:e1' },
  });
  expect(await executor.close()).toEqual({ confirmed: true });
});
test('failed or concurrent calls stop and never dispatch later actions', async () => {
  for (const code of [
    'await computer.status(); await computer.launch()',
    'await Promise.all([computer.click(), computer.launch()])',
    'while(true){}',
  ]) {
    const executor = await windowsComputerExecutor(root)!.create('test');
    const calls: string[] = [];
    await expect(
      executor.execute({
        signal,
        code,
        async call(method) {
          calls.push(method);
          throw Error('denied');
        },
      }),
    ).rejects.toThrow();
    expect(calls).toEqual(code.startsWith('await computer.status') ? ['status'] : []);
    expect(await executor.close()).toEqual({ confirmed: true });
  }
});
test('cancellation during a native wait seals the next action', async () => {
  const controller = new AbortController();
  const executor = await windowsComputerExecutor(root)!.create('test');
  const calls: string[] = [];
  await expect(
    executor.execute({
      signal: controller.signal,
      code: 'await computer.status(); await computer.launch()',
      async call(method) {
        calls.push(method);
        controller.abort();
        return { ok: true };
      },
    }),
  ).rejects.toThrow();
  expect(calls).toEqual(['status']);
  expect(await executor.close()).toEqual({ confirmed: true });
  expect(windowsComputerExecutor(join(root, 'missing'))).toBeUndefined();
});
