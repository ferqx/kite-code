import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { createFixedModel } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { openSqliteStore } from '../../../src/sqlite';

test('Runtime rejects retired checker bindings before any model or execution can start', async () => {
  const root = temporaryDirectory('kite-check-timeout-');
  const store = await openSqliteStore({ dataRoot: root, profile: 'new' });
  const model = createFixedModel([]);
  const permissions = {
    async authorize(): Promise<never> {
      throw new Error('No execution was requested');
    },
  };
  try {
    const before = await store.getMetadata();
    for (const timeoutMs of [undefined, 3000, 0])
      expect(() =>
        createRuntime({
          store,
          model,
          modelId: 'fixture',
          permissions,
          // @ts-expect-error Retired injection must also fail for untyped callers.
          authorizationCheck: { id: 'checker', version: '1', modelId: 'checker', model, timeoutMs },
        }),
      ).toThrow('authorization_check_unavailable');
    expect(model.requests).toEqual([]);
    expect((await store.getMetadata()).lastChangeCursor).toBe(before.lastChangeCursor);
  } finally {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
