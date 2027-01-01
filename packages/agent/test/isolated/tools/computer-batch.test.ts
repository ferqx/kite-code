import { expect, test } from 'bun:test';
import type { Json, ToolContext } from '../../../src/extensions';
import { computerBatchApi } from '../../../src/tools/browser/executor/computer-methods';
import { type BatchWindow, computerBatch } from '../../../src/tools/computer-batch';
import { ComputerTrace } from '../../../src/tools/computer-trace';
import { formSubmission } from '../../../src/tools/windows-computer-form';

const options = { windowId: 'w-1', allowWrite: true, limit: 3 };
const rows = ['Amber', 'Ochre', 'Slate'].map((key) => ({
  key,
  requireText: key + ' pending',
  expectText: key + ' accepted',
  steps: [
    { action: 'setValue', name: 'Note', text: key + ' record' },
    { action: 'click', name: 'Save' },
  ],
}));
function fixture(platform: 'win32' | 'darwin' = 'win32') {
  const db = new Map<string, { revision: string; value: Json }>();
  const abort = new AbortController();
  const sessionId = crypto.randomUUID();
  const env = {
    identity: 'window1',
    value: '',
    dispatches: [] as string[],
    index: 0,
    late: false,
    lost: false,
    drift: false,
    duplicate: false,
    denied: false,
    cancel: false,
    reads: 0,
    receipts: [] as string[],
  };
  function cell() {
    const context = {
      sessionId,
      executionId: crypto.randomUUID(),
      signal: abort.signal,
      runId: 'job',
      records: {
        async get(key: string) {
          return db.get(key) ?? null;
        },
        async write(r: { key: string; expectedRevision: string | null; value: Json }) {
          const prior = db.get(r.key);
          if ((prior?.revision ?? null) !== r.expectedRevision) throw Error('conflict');
          const next = {
            ...structuredClone(r),
            revision: String(Number(prior?.revision ?? 0) + 1),
          };
          db.set(r.key, next);
          return next;
        },
      },
    } as unknown as ToolContext;
    const trace = new ComputerTrace(context, platform);
    const host = computerBatch({
      context,
      app: 'Archive',
      platform,
      trace,
      authorize: async () => {},
      window(): BatchWindow {
        const field = {
          name: 'Note',
          role: 'textfield',
          actions: env.value ? [] : ['setValue'],
          ref: 'f' + env.reads,
          value: env.value,
        };
        return {
          identity: env.identity,
          state: String(env.reads),
          lines: [rows[env.index]?.requireText ?? 'end', ...env.receipts],
          controls: [
            field,
            ...(env.duplicate ? [field] : []),
            { name: 'Save', role: 'button', ref: 'b' + env.reads, actions: ['click'] },
          ],
        };
      },
      async dispatch(method, raw): Promise<Json> {
        const arg = raw as Record<string, Json>;
        if (method === 'listWindows') return { windows: [{ id: 'w-1' }, { id: 'w-2' }] };
        if (method === 'snapshot') {
          env.reads++;
          return { window: arg.windowId! };
        }
        if (platform === 'darwin') expect(arg.state).toBe(String(env.reads));
        else expect(arg.ref).toBe((method === 'click' ? 'b' : 'f') + env.reads);
        if (env.denied) throw Error('computer_action_not_authorized');
        env.dispatches.push(method);
        if (method === 'setValue') {
          env.value = env.drift ? 'changed' : String(arg.text);
          if (env.cancel) abort.abort();
        } else {
          const r = rows[env.index]!;
          if (!env.late) env.receipts.push(r.expectText + ' #' + env.index);
          env.index++;
          env.value = '';
          if (env.lost) throw Error('lost');
        }
        return { delivery: 'delivered_verified' };
      },
    });
    return computerBatchApi((method, args) => host.call(method, JSON.parse(JSON.stringify(args))));
  }
  return { cell, env, db };
}
for (const platform of ['win32', 'darwin'] as const)
  test(
    platform +
      ' batches re-resolve controls across redraws, persist only evidence and resume the original plan',
    async () => {
      const { cell, env, db } = fixture(platform);
      expect(await cell().batch.run('forms', rows, { ...options, limit: 1 })).toMatchObject({
        verified: 1,
        pending: 2,
      });
      expect(await cell().batch.status('forms')).toMatchObject({
        states: ['verified', 'pending', 'pending'],
      });
      expect(JSON.stringify([...db])).not.toMatch(/Amber|#0|Note|window1/);
      await expect(cell().batch.resume('forms', rows.slice(1), options)).rejects.toThrow(
        'plan_changed',
      );
      env.identity = 'replacement';
      await expect(cell().batch.resume('forms', rows, options)).rejects.toThrow('plan_changed');
      env.identity = 'window1';
      expect(await cell().batch.resume('forms', rows, options)).toMatchObject({
        verified: 3,
        status: 'completed',
      });
      expect(await cell().batch.run('forms', rows, options)).toMatchObject({ items: [] });
      expect(env.dispatches).toEqual(Array(3).fill(['setValue', 'click']).flat());
      env.receipts[1] = 'Ochre accepted replacement';
      expect(await cell().batch.review('forms', rows, { windowId: 'w-1' })).toMatchObject({
        status: 'stopped',
      });
    },
  );
test('late receipts require a fresh matching observation, with no extra click', async () => {
  const { env, cell } = fixture();
  env.late = true;
  expect(await cell().batch.run('late', rows, options)).toMatchObject({
    status: 'stopped',
    uncertain: 1,
  });
  expect(await cell().batch.resume('late', rows, options)).toMatchObject({ items: [] });
  env.receipts = ['Amber accepted #1', 'Amber accepted #2'];
  expect(await cell().batch.review('late', rows, { windowId: 'w-1' })).toMatchObject({
    status: 'stopped',
    uncertain: 1,
  });
  env.receipts = ['Amber accepted #1', 'Amber accepted #1'];
  expect(await cell().batch.review('late', rows, { windowId: 'w-1' })).toMatchObject({
    verified: 1,
    pending: 2,
  });
  expect(env.dispatches).toEqual(['setValue', 'click']);
});
test('a stale field, denial, cancellation or lost reply cannot start the next record or replay the first', async () => {
  for (const change of ['denied', 'lost', 'drift', 'cancel'] as const) {
    const { env, cell } = fixture();
    env[change] = true;
    const result = cell().batch.run('archive', rows, options);
    if (change === 'drift') expect(await result).toMatchObject({ status: 'stopped' });
    else await expect(result).rejects.toThrow();
    expect(env.dispatches.length).toBe(change === 'denied' ? 0 : change === 'lost' ? 2 : 1);
    if (change !== 'cancel') {
      expect(await cell().batch.resume('archive', rows, options)).toMatchObject({
        states: ['uncertain', 'pending', 'pending'],
      });
      expect(await cell().batch.review('archive', rows, options)).toMatchObject({ uncertain: 1 });
    }
  }
});
test('reads, window scoping, flows and preflight isolation', async () => {
  const { env, cell } = fixture();
  expect(await cell().batch.windows(['w-1', 'w-3'])).toMatchObject([
    { status: 'read' },
    { status: 'unavailable' },
  ]);
  expect(
    await cell().batch.read(
      'read',
      [
        { key: 'a', prefix: 'Amber' },
        { key: 'b', prefix: 'Empty' },
      ],
      { windowId: 'w-1' },
    ),
  ).toMatchObject({ read: 1, unmatched: 1 });
  await expect(cell().batch.run('none', rows, { windowId: 'w-1' })).rejects.toThrow(
    'write_required',
  );
  await expect(cell().batch.run('bad', [...rows, rows[0]], options)).rejects.toThrow();
  await expect(cell().batch.resume('absent', rows, options)).rejects.toThrow('not_found');
  env.duplicate = true;
  expect(await cell().batch.run('skipped', rows, options)).toMatchObject({ unmatched: 3 });
  expect(env.dispatches).toHaveLength(0);
  env.duplicate = false;
  const steps = [
    { action: 'setValue', name: 'Note', field: 'memo' },
    { action: 'click', name: 'Save' },
  ];
  await cell().flows.save('log', steps);
  expect(await cell().flows.list()).toEqual([{ name: 'log', steps: 2 }]);
  expect(await cell().flows.steps('log')).toEqual(steps);
  const work = rows.map(({ key, requireText, expectText }) => ({
    key,
    requireText,
    expectText,
    fields: { memo: key },
  }));
  expect(await cell().flows.run('log', work, { ...options, batch: 'write' })).toMatchObject({
    verified: 3,
  });
});
test('same button remains locked unless the previous record has a receipt and left the window', () => {
  const scope = crypto.randomUUID();
  const first = formSubmission(scope, 'button', 'record-a');
  first.reserve();
  const next = formSubmission(scope, 'button', 'record-b');
  expect(() => next.available()).toThrow();
  first.complete(true);
  expect(() => first.available()).toThrow();
  expect(() => formSubmission(scope, 'button').available()).toThrow();
  next.reserve();
  next.complete(false);
  expect(() => formSubmission(scope, 'button', 'record-c').available()).toThrow();
});
test('parallel snapshots drain started reads and keep one event per native window', async () => {
  const trace = new ComputerTrace(
    { sessionId: 's', executionId: 'e', signal: new AbortController().signal },
    'win32',
  );
  const finished: string[] = [];
  const wave = trace.snapshots(['one', 'two', 'three'], async (id) => {
    if (id === 'two') throw Error('changed');
    await Bun.sleep(5);
    finished.push(id);
    return [id];
  });
  await expect(trace.snapshots(['later'], async () => [])).rejects.toThrow();
  await expect(wave).rejects.toThrow('changed');
  expect(finished).toEqual(['one', 'three']);
  expect(trace.remaining).toBe(29);
});
