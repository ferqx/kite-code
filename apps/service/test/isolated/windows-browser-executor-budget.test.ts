import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createWindowsBrowserExecutor } from '../../src/windows-browser-executor';

test('actual QuickJS browser executor completes 100 sequential calls and large Unicode results', async () => {
  const wasmPath = join(
    dirname(require.resolve('@jitl/quickjs-wasmfile-release-sync')),
    'emscripten-module.wasm',
  );
  const executor = await createWindowsBrowserExecutor('owned-fixture', readFileSync(wasmPath));
  let calls = 0;
  try {
    const result = await executor.execute({
      code: 'for(let i=0;i<100;i++) await browser.tabs.list(); console.log("界".repeat(35000)); return "🪁".repeat(300000)',
      signal: new AbortController().signal,
      call: async () => {
        calls++;
        return [];
      },
    });
    expect(calls).toBe(100);
    expect(result.value).toBe('🪁'.repeat(300000));
    expect(result.output).toBe(`${'界'.repeat(35000)}\n`);
    expect(
      await executor.execute({
        code: 'return 7',
        signal: new AbortController().signal,
        call: async () => null,
      }),
    ).toEqual({ value: 7, output: '' });
  } finally {
    await executor.close();
  }
}, 30000);
