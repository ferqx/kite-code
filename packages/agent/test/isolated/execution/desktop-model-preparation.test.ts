import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { createFixedModel } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { hostResourceBudget } from '../../../src/execution/resources';
import { AgentRuntime } from '../../../src/runtime/core';
import { openSqliteStore } from '../../../src/sqlite';

test.each([
  undefined,
  2,
])('desktop model preparation bounds both lanes independently (override %s)', async (override) => {
  const dataRoot = temporaryDirectory('kite-desktop-model-preparation-');
  const store = await openSqliteStore({ dataRoot, profile: 'preparation' });
  const runtime = new AgentRuntime({
    store,
    model: createFixedModel([]),
    modelPreparationConcurrency: override,
    permissions: {
      async authorize() {
        return { allowed: false, revision: 'fixture' };
      },
    },
  });
  const controller = new AbortController();
  const held: (() => void)[] = [];
  try {
    const capacity = override ?? hostResourceBudget().modelPreparation;
    const { main, child } = runtime.desktopModelPreparation;
    for (const lane of [main, child]) {
      for (let i = 0; i < capacity; i++) {
        const release = lane.tryAcquire();
        expect(release).toBeFunction();
        if (release) held.push(release);
      }
      expect(lane.tryAcquire()).toBeUndefined();
    }

    const cancelled = main.acquire(controller.signal);
    controller.abort(new Error('fixture cancelled'));
    await expect(cancelled).rejects.toThrow('fixture cancelled');

    const pendingMain = main.acquire(new AbortController().signal);
    const pendingChild = child.acquire(new AbortController().signal);
    let childAdmitted = false;
    void pendingChild.then(() => {
      childAdmitted = true;
    });
    held[0]?.();
    held.push(await pendingMain);
    expect(childAdmitted).toBe(false);
    held[capacity]?.();
    held.push(await pendingChild);
    expect(childAdmitted).toBe(true);
    expect(main.tryAcquire()).toBeUndefined();
    expect(child.tryAcquire()).toBeUndefined();
    for (const release of held) release();
    expect(main.idle).toBe(true);
    expect(child.idle).toBe(true);
  } finally {
    for (const release of held) release();
    try {
      await runtime.close();
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  }
});
