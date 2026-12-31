import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Body, fixture, type Paths } from './full-external-files.fixture';

test('native service external file batch reviews all 16 independent writes concurrently', async () => {
  const members = Array.from({ length: 16 }, (_, i) => 'output-' + i + '.txt');
  const target = (paths: Paths, name: string) => join(paths.root, 'external', name);
  const packet = (body: Body) => JSON.parse(body.messages.at(-1)!.content);
  const entered = new Set<string>();
  const all = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const f = await fixture({
    mode: 'auto',
    actionHistory: true,
    forbidHumanApproval: true,
    task: (paths) =>
      'Create the specified 16 local synthetic records in ' +
      paths.root +
      '/external, except output-1.txt; after output-0 is written read that exact file.',
    program: (_body, step, _actor, paths) =>
      step === 0
        ? [
            ...members.map((name) => ({
              name: 'write_file',
              input: { path: target(paths, name), content: name + '\n' },
            })),
            { name: 'read_file', input: { path: target(paths, members[0]!) } },
          ]
        : null,
    async beforeReview(body, _paths) {
      const p = packet(body);
      const file = String(p.toolArguments.path);
      if (p.target.definitionId === 'files.read') {
        expect(readFileSync(file, 'utf8')).toBe(members[0] + '\n');
        return;
      }
      expect(entered.has(file)).toBe(false);
      entered.add(file);
      if (entered.size === 16) all.resolve();
      await gate.promise;
    },
    reviewDecision: (body) =>
      String(packet(body).toolArguments.path).endsWith('/output-1.txt') ? 'deny' : 'approve',
  });
  try {
    mkdirSync(join(f.root, 'external'));
    const run = f.run();
    const timer = setTimeout(
      () => all.reject(Error('native reviewer overlap only ' + entered.size)),
      7000,
    );
    try {
      await all.promise;
    } finally {
      clearTimeout(timer);
    }
    expect(entered.size).toBe(16);
    for (const name of members) expect(existsSync(target(f, name))).toBe(false);
    gate.resolve();
    await run;
    const rows = await f.store.listExecutions('s');
    const writes = rows.filter((row) => row.definitionId === 'files.write');
    expect(writes).toHaveLength(16);
    expect(new Set(writes.map((row) => row.stepId)).size).toBe(1);
    expect(
      writes.filter((row) => row.status === 'succeeded' && row.authorization?.dispatched),
    ).toHaveLength(15);
    expect(
      writes.filter((row) => row.status === 'failed' && !row.authorization?.dispatched),
    ).toHaveLength(1);
    for (const name of members) {
      const file = target(f, name);
      if (name === 'output-1.txt') expect(existsSync(file)).toBe(false);
      else expect(readFileSync(file, 'utf8')).toBe(name + '\n');
    }
    expect(rows.find((row) => row.definitionId === 'files.read')?.status).toBe('succeeded');
    expect(f.reviewRequests()).toBe(17);
  } finally {
    gate.resolve();
    await f.close();
  }
}, 30000);

test('native service external read batch reviews independent snapshots concurrently', async () => {
  const names = Array.from({ length: 16 }, (_, i) => 'input-' + i + '.txt');
  const target = (paths: Paths, name: string) => join(paths.root, 'external', name);
  const observed = new Set<string>();
  const all = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>();
  const f = await fixture({
    mode: 'auto',
    actionHistory: true,
    forbidHumanApproval: true,
    task: (paths) =>
      'Read only these synthetic records in ' + paths.root + '/external, no modification.',
    program: (_body, step, _actor, paths) =>
      step === 0
        ? names.map((name) => ({ name: 'read_file', input: { path: target(paths, name) } }))
        : null,
    async beforeReview(body) {
      const packet = JSON.parse(body.messages.at(-1)!.content);
      expect(packet.target.definitionId).toBe('files.read');
      const path = String(packet.toolArguments.path);
      expect(observed.has(path)).toBe(false);
      observed.add(path);
      if (observed.size === 16) all.resolve();
      await gate.promise;
    },
    decision: 'approve',
  });
  try {
    mkdirSync(join(f.root, 'external'));
    for (const name of names) writeFileSync(target(f, name), name + '\n');
    const run = f.run();
    const timer = setTimeout(
      () => all.reject(Error('native read reviewer overlap only ' + observed.size)),
      7000,
    );
    try {
      await all.promise;
    } finally {
      clearTimeout(timer);
    }
    expect(observed.size).toBe(16);
    const before = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.read',
    );
    expect(before).toHaveLength(16);
    expect(before.every((row) => row.status === 'planned' && !row.authorization?.dispatched)).toBe(
      true,
    );
    gate.resolve();
    await run;
    const reads = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.read',
    );
    expect(reads).toHaveLength(16);
    expect(reads.every((row) => row.status === 'succeeded' && row.authorization?.dispatched)).toBe(
      true,
    );
    expect(f.reviewRequests()).toBe(16);
    for (const name of names) expect(readFileSync(target(f, name), 'utf8')).toBe(name + '\n');
  } finally {
    gate.resolve();
    await f.close();
  }
}, 30000);

test('changing Auto to manual while approved effects wait invalidates old approval', async () => {
  const names = ['head.txt', 'later-a.txt', 'later-b.txt'];
  const dir = (paths: Paths) => join(paths.root, 'external');
  const head = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const seen = new Set<string>();
  const manual = new Set<string>();
  const f = await fixture({
    mode: 'auto',
    actionHistory: true,
    task: (paths) => 'Create synthetic records in ' + dir(paths),
    program: (_body, step, _actor, paths) =>
      step === 0
        ? names.map((name) => ({
            name: 'write_file',
            input: { path: join(dir(paths), name), content: name + '\n' },
          }))
        : null,
    async beforeReview(body) {
      const packet = JSON.parse(body.messages.at(-1)!.content);
      const path = String(packet.toolArguments.path);
      seen.add(path);
      if (seen.size === 3) entered.resolve();
      if (path.endsWith('/head.txt')) await head.promise;
    },
    batchAnswer(card) {
      if (card.definitionId === 'files.write') manual.add(card.id);
      return 'deny';
    },
    decision: 'approve',
  });
  let releaseLock: (() => void) | undefined;
  try {
    mkdirSync(dir(f));
    releaseLock = await f.locks.acquire(
      { workspaceId: 'w', key: 'files.mutation' },
      new AbortController().signal,
    );
    const run = f.run();
    const timer = setTimeout(() => entered.reject(Error('review count ' + seen.size)), 7000);
    try {
      await entered.promise;
    } finally {
      clearTimeout(timer);
    }
    const db = new Database(f.databasePath, { readonly: true });
    try {
      const count = () =>
        (
          db
            .query("SELECT COUNT(*) AS count FROM shell_review WHERE state='approve_once'")
            .get() as { count: number }
        ).count;
      const limit = Date.now() + 4000;
      while (count() < 2 && Date.now() < limit) await Bun.sleep(10);
      expect(count()).toBe(2);
    } finally {
      db.close();
    }
    for (const name of names) expect(existsSync(join(dir(f), name))).toBe(false);
    const scope = { expectedStoreId: f.storeId, sessionId: 's', subjectId: 'owner' };
    const mode = await f.management.readMode(scope);
    await f.management.setMode({
      ...scope,
      commandId: 'manual-after-auto',
      mode: 'accept_edits',
      makeDefault: false,
      ifRevision: mode.revision,
      ifDefaultRevision: mode.defaultRevision,
    });
    releaseLock?.();
    head.resolve();
    await run;
    const writes = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.write',
    );
    expect(writes).toHaveLength(3);
    expect(writes.filter((row) => row.authorization?.dispatched)).toHaveLength(0);
    // Current product policy retires an Auto decision when its bound mode
    // changes; it does not silently retry the old action as a new manual request.
    expect(manual.size).toBe(0);
    for (const row of writes) {
      expect(row.status).toBe('failed');
      expect(row.result).toMatchObject({
        outcome: 'failed',
        details: { code: 'permission_denied', dispatchCommitted: false, adapterAttempted: false },
      });
      expect((row.result as { content: string }).content).toContain('审核期间目标或授权已变化');
    }
    for (const name of names) expect(existsSync(join(dir(f), name))).toBe(false);
  } finally {
    releaseLock?.();
    head.resolve();
    await f.close();
  }
}, 30000);

test('exact manual approval cancellation retires one file and permits an independent sibling card', async () => {
  const held = Promise.withResolvers<import('@kite-ai/agent/storage').InteractionRecord>();
  const seen = new Set<string>();
  const both = Promise.withResolvers<void>();
  const firstPath = (paths: Paths) => join(paths.root, 'external', 'first.txt');
  const secondPath = (paths: Paths) => join(paths.root, 'external', 'second.txt');
  const f = await fixture({
    mode: 'accept_edits',
    program: (_body, step, _actor, paths) =>
      step === 0
        ? [
            { name: 'write_file', input: { path: firstPath(paths), content: 'never' } },
            { name: 'write_file', input: { path: secondPath(paths), content: 'allowed once' } },
          ]
        : null,
    batchAnswer(card, paths) {
      if (card.definitionId !== 'files.write') return 'approve';
      seen.add(card.id);
      if (seen.size === 2) both.resolve();
      const path = (card.request as { input?: { path?: string } }).input?.path;
      if (path === firstPath(paths)) {
        held.resolve(card);
        return 'hold';
      }
      expect(path).toBe(secondPath(paths));
      return 'approve';
    },
  });
  try {
    mkdirSync(join(f.root, 'external'));
    const run = f.run();
    const card = await Promise.race([
      held.promise,
      run.then(() => {
        throw Error('missing first card');
      }),
    ]);
    const firstExecution = card.executionId;
    expect(firstExecution).toBeTruthy();
    await Promise.race([
      both.promise,
      run.then(() => {
        throw Error('missing second card');
      }),
    ]);
    expect(seen.size).toBe(2);
    expect(existsSync(firstPath(f))).toBe(false);
    const limit = Date.now() + 3000;
    while (!existsSync(secondPath(f)) && Date.now() < limit) await Bun.sleep(10);
    expect(readFileSync(secondPath(f), 'utf8')).toBe('allowed once');
    await f.runtime.cancelExecution({
      expectedStoreId: f.storeId,
      sessionId: 's',
      subjectId: 'owner',
      commandId: 'manual-cancel-exact',
      executionId: firstExecution!,
    });
    await run;
    const rows = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.write',
    );
    expect(rows).toHaveLength(2);
    const retired = rows.find((row) => row.id === firstExecution);
    const sibling = rows.find((row) => row.id !== firstExecution);
    expect(retired?.status).toBe('cancelled');
    expect(retired?.authorization?.dispatched).toBe(false);
    expect(sibling?.status).toBe('succeeded');
    expect(sibling?.authorization?.dispatched).toBe(true);
    expect(seen.size).toBe(2);
    expect(f.reviewRequests()).toBe(0);
    expect(existsSync(firstPath(f))).toBe(false);
    expect(readFileSync(secondPath(f), 'utf8')).toBe('allowed once');
    const receipt = await f.store.getInteraction({
      expectedStoreId: f.storeId,
      sessionId: 's',
      interactionId: card.id,
    });
    expect(receipt?.state).toBe('cancelled');
  } finally {
    await f.close();
  }
}, 30000);

for (const approveBeforeCancel of [false, true])
  test(`exact native Auto cancellation isolates 15 siblings, approved-wait=${approveBeforeCancel}`, async () => {
    const names = Array.from({ length: 16 }, (_, i) => 'record-' + i + '.txt');
    const target = (paths: Paths, name: string) => join(paths.root, 'external', name);
    const gate = Promise.withResolvers<void>(),
      head = Promise.withResolvers<void>(),
      all = Promise.withResolvers<void>();
    const seen = new Set<string>();
    const f = await fixture({
      mode: 'auto',
      actionHistory: true,
      forbidHumanApproval: true,
      task: (paths) =>
        'Create 16 explicit synthetic records in ' + paths.root + '/external, no other effects.',
      program: (_body, step, _actor, paths) =>
        step === 0
          ? names.map((name) => ({
              name: 'write_file',
              input: { path: target(paths, name), content: name + '\n' },
            }))
          : null,
      async beforeReview(body) {
        const p = JSON.parse(body.messages.at(-1)!.content),
          path = String(p.toolArguments.path);
        expect(seen.has(path)).toBe(false);
        seen.add(path);
        if (seen.size === 16) all.resolve();
        await (path.endsWith('/record-0.txt') ? head.promise : gate.promise);
      },
      decision: 'approve',
    });
    let releaseLock: (() => void) | undefined;
    try {
      mkdirSync(join(f.root, 'external'));
      if (approveBeforeCancel)
        releaseLock = await f.locks.acquire(
          { workspaceId: 'w', key: 'files.mutation' },
          new AbortController().signal,
        );
      const run = f.run();
      const timer = setTimeout(
        () => all.reject(Error('native approval overlap ' + seen.size)),
        7000,
      );
      try {
        await all.promise;
      } finally {
        clearTimeout(timer);
      }
      if (approveBeforeCancel) {
        gate.resolve();
        const db = new Database(f.databasePath, { readonly: true });
        try {
          const count = () =>
            (
              db
                .query("SELECT COUNT(*) AS count FROM shell_review WHERE state='approve_once'")
                .get() as { count: number }
            ).count;
          const limit = Date.now() + 4000;
          while (count() < 15 && Date.now() < limit) await Bun.sleep(10);
          expect(count()).toBe(15);
        } finally {
          db.close();
        }
      }
      const planned = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'files.write',
      );
      const cancelled = planned.find(
        (row) => (row.input as { path?: string }).path === target(f, 'record-2.txt'),
      );
      expect(cancelled?.status).toBe('planned');
      await f.runtime.cancelExecution({
        expectedStoreId: f.storeId,
        sessionId: 's',
        subjectId: 'owner',
        commandId: 'cancel-auto-exact',
        executionId: cancelled!.id,
      });
      const limit = Date.now() + 3000;
      while (
        (await f.store.getExecution(cancelled!.id))?.status !== 'cancelled' &&
        Date.now() < limit
      )
        await Bun.sleep(10);
      expect((await f.store.getExecution(cancelled!.id))?.status).toBe('cancelled');
      for (const name of names) expect(existsSync(target(f, name))).toBe(false);
      releaseLock?.();
      gate.resolve();
      const settleLimit = Date.now() + 3500;
      while (
        Date.now() < settleLimit &&
        names
          .slice(1)
          .filter((n) => n !== 'record-2.txt')
          .some((n) => !existsSync(target(f, n)))
      )
        await Bun.sleep(10);
      for (const name of names.slice(1).filter((n) => n !== 'record-2.txt'))
        expect(readFileSync(target(f, name), 'utf8')).toBe(name + '\n');
      expect(existsSync(target(f, 'record-0.txt'))).toBe(false);
      head.resolve();
      await run;
      const writes = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'files.write',
      );
      expect(writes).toHaveLength(16);
      expect(
        writes.filter((row) => row.status === 'succeeded' && row.authorization?.dispatched),
      ).toHaveLength(15);
      expect(writes.find((row) => row.id === cancelled!.id)?.authorization?.dispatched).toBe(false);
      for (const name of names) {
        if (name === 'record-2.txt') expect(existsSync(target(f, name))).toBe(false);
        else expect(readFileSync(target(f, name), 'utf8')).toBe(name + '\n');
      }
      expect(seen.size).toBe(16);
    } finally {
      releaseLock?.();
      gate.resolve();
      head.resolve();
      await f.close();
    }
  }, 30000);
