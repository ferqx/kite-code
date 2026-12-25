import { expect, test } from 'bun:test';
import { openSqliteStore } from '../../../../src/sqlite';
import { finish, fixture } from './fixture';

for (const storage of [
  {},
  { compactApprovalInputHistory: true },
  { compactDesktopHistory: true },
  { leanHistory: true },
] as const) {
  test(`cold reopen preserves denied target without review material ${JSON.stringify(storage)}`, async () => {
    let calls = 0;
    const f = await fixture(
      {
        async *stream() {
          calls++;
          yield finish;
        },
      },
      undefined,
      {},
      storage,
    );
    try {
      await f.runtime.waitForCommand('work');
      const before = await f.store.listExecutions('s');
      expect(before.filter((e) => e.kind === 'model' && e.runId === null)).toEqual([]);
      const tool = before.find((e) => e.kind === 'tool')!;
      const result = await f.store.getExecution(tool.id);
      expect(result?.status).toBe('failed');
      expect(result?.authorization?.check).toBeUndefined();
      expect(f.effects()).toBe(0);
      await f.runtime.close();
      const cold = await openSqliteStore({ ...f.storeProfile, mode: 'readonly' });
      try {
        expect(await cold.getExecution(tool.id)).toEqual(result);
        expect(await cold.listExecutions('s')).toEqual(before);
        expect(calls).toBe(0);
      } finally {
        await cold.close();
      }
    } finally {
      await f.close();
    }
  });
}
