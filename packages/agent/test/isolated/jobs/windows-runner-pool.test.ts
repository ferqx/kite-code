import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createRunnerPool, runnerStamp, spareBudget } from '../../../src/jobs/windows-runner-pool';
import type { WindowsOwnedChild } from '../../../src/platform/process/windows-owned-child';

test('spares scale with CPU, memory and bursts without allocating a slot for live jobs', () => {
  const free = 16 * 1024 ** 3;
  expect(spareBudget(1, free, 40)).toBe(1);
  expect(spareBudget(64, free, 0)).toBe(4);
  expect(spareBudget(64, free, 20)).toBe(8);
  expect(spareBudget(64, 0, 20)).toBe(0);
});

test('standby transfers once, never queues misses, and only closes unclaimed children', async () => {
  const root = temporaryDirectory('kite-runner-pool-');
  const path = join(realpathSync.native(root), 'runner.exe');
  const hash = createHash('sha256').update('fake').digest('hex');
  writeFileSync(path, 'fake');
  const spawned: {
    child: WindowsOwnedChild;
    env: Readonly<Record<string, string>>;
    closed: boolean;
    dead: boolean;
  }[] = [];
  const pool = createRunnerPool(
    { executable: path, stamp: runnerStamp(path), digest: hash },
    root,
    (input) => {
      const row = { env: input.env, closed: false, dead: false, child: {} as WindowsOwnedChild };
      row.child = {
        claimStandby: () => !row.dead,
        async close() {
          row.closed = true;
        },
      } as WindowsOwnedChild;
      spawned.push(row);
      return row.child;
    },
  );
  async function ready(n: number) {
    const end = performance.now() + 2000;
    while (spawned.length < n && performance.now() < end) await Bun.sleep(10);
    expect(spawned.length).toBeGreaterThanOrEqual(n);
  }
  try {
    expect(pool.take(path, hash, {})).toBeUndefined();
    await ready(1);
    const first = spawned[0]!;
    expect(pool.take(path, 'wrong', first.env)).toBeUndefined();
    expect(pool.take(path + 'x', hash, first.env)).toBeUndefined();
    expect(pool.take(path, hash, first.env)).toBe(first.child);
    await ready(2);
    const second = spawned[1]!;
    second.dead = true;
    expect(pool.take(path, hash, second.env)).not.toBe(first.child);
    expect(second.closed).toBe(true);
    await ready(3);
    const third = spawned.at(-1)!;
    expect(pool.take(path, hash, { ...third.env, CHANGED: 'yes' })).toBeUndefined();
    expect(third.closed).toBe(true);
    await ready(spawned.length + 1);
    const pending = spawned.at(-1)!;
    await pool.close();
    expect(first.closed).toBe(false);
    expect(pending.closed).toBe(true);
    expect(pool.take(path, hash, first.env)).toBeUndefined();
  } finally {
    await pool.close();
    removeTemporaryDirectory(root);
  }
});
