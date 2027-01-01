import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json } from '@kite-ai/agent/extensions';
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
    async call(method, args): Promise<Json> {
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
test('Windows projects scoped control methods and rejects additional arguments before dispatch', async () => {
  const executor = await windowsComputerExecutor(root)!.create('control-queries');
  const methods: string[] = [];
  const result = await executor.execute({
    signal,
    code: `
    const {windows}=await computer.listWindows();
    const {matches}=await computer.find({windowId:windows[0].id,role:'checkbox'});
    const ref=matches[0].ref;
    await computer.get({ref,property:'role'});
    await computer.is({ref,property:'checked'});
    await computer.waitFor({element:ref,predicate:'enabled'});
    await computer.check({ref});
    [typeof computer.open,typeof computer.save,typeof computer.toggle,typeof computer.type]`,
    async call(method, args): Promise<Json> {
      methods.push(method);
      if (method === 'listWindows') return { windows: [{ id: 'w-1' }] };
      if (method === 'find') {
        expect(args).toEqual({ windowId: 'w-1', role: 'checkbox' });
        return { matches: [{ ref: 'token' }] };
      }
      expect(JSON.stringify(args)).toContain('token');
      return null;
    },
  });
  expect(methods).toEqual(['listWindows', 'find', 'get', 'is', 'waitFor', 'check']);
  expect(result.value).toEqual(['undefined', 'undefined', 'function', 'function']);
  await executor.close();
  const invalid = await windowsComputerExecutor(root)!.create('extra-args');
  await expect(
    invalid.execute({
      signal,
      code: 'try { await computer.listWindows({},{}); } catch {} await computer.launch()',
      async call(method) {
        methods.push(method);
        return null;
      },
    }),
  ).rejects.toThrow();
  expect(methods).not.toContain('launch');
  await invalid.close();
});
