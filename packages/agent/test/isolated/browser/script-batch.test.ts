import { expect, test } from 'bun:test';
import type { Json } from '../../../src/extensions';
import { scriptBrowser } from '../../../src/tools/browser/executor/script-browser';
import type { BrowserPageState } from '../../../src/tools/browser/page-operations';
import { scriptDispatch } from '../../../src/tools/browser/script-api';
import { type BatchContext, inspectBatchTabs } from '../../../src/tools/browser/script-batch';

const url = 'https://example.test/';
const frames = Array.from({ length: 7 }, (_, i) => ({
  ref: 'frame-00000000-0000-4000-8000-00000000000' + i,
}));
function fixture() {
  const stored = new Map<string, { revision: string; value: Json }>();
  const abort = new AbortController();
  const context = {
    signal: abort.signal,
    runId: 'run',
    records: {
      async get(k: string) {
        return stored.get(k) ?? null;
      },
      async write(r: {
        key: string;
        expectedRevision: string | null;
        value: Json;
        contentType: string;
      }) {
        expect(r.contentType).toBe('application/vnd.kite.browser-code+json');
        const prior = stored.get(r.key);
        if ((prior?.revision ?? null) !== r.expectedRevision) throw Error('revision_conflict');
        const next = { ...structuredClone(r), revision: String(Number(prior?.revision ?? 0) + 1) };
        stored.set(r.key, next);
        return next;
      },
    },
  } as unknown as BatchContext;
  const state: BrowserPageState = {
    prefix: 'batch',
    next: 0,
    elements: new Map(),
    tabIds: new Map(),
  };
  const env = {
    navigation: 1,
    current: url,
    clicks: [] as string[],
    fills: [] as string[],
    visits: [] as string[],
    lines: ['Ready'],
    delay: 0,
    missing: false,
    blocked: false,
    move: false,
    fail: false,
    verified: true,
    active: 0,
    max: 0,
    reads: 0,
    challenge: false,
  };
  const observation = () => ({
    url: env.current,
    snapshot:
      env.lines.map((line) => '- statictext "' + line + '"').join('\n') +
      '\n- textbox "Subject" [ref=e1]\n- button "Send" [ref=e2]',
    truncated: false,
    elements: [
      { ref: 'r1', backendRef: '@e1', role: 'textbox', name: 'Subject' },
      { ref: 'r2', backendRef: '@e2', role: 'button', name: 'Send' },
    ],
  });
  const make = () => {
    const dispatch = scriptDispatch(
      state,
      async (method, raw): Promise<Json> => {
        abort.signal.throwIfAborted();
        const a = raw as { url: string; args: Json[] };
        switch (method) {
          case 'pages':
            return [{ id: 'p', identity: 'p', title: 'Lab', url: env.current }];
          case 'open':
            env.current = a.url;
            env.visits.push(a.url);
            return 'p';
          case 'navigate':
            env.current = String(a.args[0]);
            env.visits.push(env.current);
            env.navigation++;
            return {};
          case 'observationPage':
            return { url: env.current, navigation: env.navigation, title: 'Lab' };
          case 'snapshot':
            return observation();
          case 'waitFor':
            if (env.delay && !--env.delay) env.lines.push('Accepted ' + env.fills.at(-1) + ' #17');
            return { url: env.current };
          case 'fill':
            env.fills.push(String(a.args[1]));
            if (env.move) env.navigation++;
            return null;
          case 'inspect':
            return { value: a.args[1] === 'isEnabled' ? true : { matchesLastFill: env.verified } };
          case 'click': {
            const value = env.fills.at(-1)!;
            env.clicks.push(value);
            if (env.fail) throw Error('lost_ack');
            if (!env.missing && !env.delay) env.lines.push('Accepted ' + value + ' #17');
            return null;
          }
          case 'frame': {
            const index = Number((a.args[0] as { token: string }).token.slice(-1));
            env.reads++;
            env.active++;
            env.max = Math.max(env.active, env.max);
            await Bun.sleep(7 - index);
            env.active--;
            if (env.fail && index === 1) throw Error('stale');
            return {
              value: {
                token: crypto.randomUUID(),
                url: url + index,
                snapshot: '- statictext "Report ' + index + '"',
                ...(index === 1 && env.challenge ? { userAction: 'verification' } : {}),
              },
            };
          }
          default:
            throw Error(method);
        }
      },
      () => {},
      { images: () => 0, interrupted() {}, context },
    );
    return scriptBrowser((method, args) => dispatch(method, JSON.parse(JSON.stringify(args))));
  };
  return { make, stored, env, state, abort };
}
const items = ['Orchid', 'Violet', 'Iris'].map((key) => ({
  key,
  requireText: 'Ready',
  steps: [
    { action: 'fill', label: 'Subject', value: key },
    { action: 'click', role: 'button', name: 'Send' },
  ],
  expectText: 'Accepted ' + key,
}));
const write = { allowWrite: true as const, limit: 1 };
test('write checkpoints survive new cells, exclude raw data, and require a delayed fresh receipt', async () => {
  const f = fixture(),
    tab = await f.make().open(url);
  f.env.delay = 2;
  expect(await tab.batch.run('orders', items, write)).toMatchObject({
    status: 'paused',
    states: ['verified', 'pending', 'pending'],
    items: [{ receipt: 'Accepted Orchid #17' }],
  });
  expect(JSON.stringify([...f.stored])).not.toMatch(/Orchid|example\.test|Subject|Accepted/);
  expect(await f.make().batch.status('orders')).toMatchObject({ verified: 1, pending: 2 });
  expect(await tab.batch.status('orders')).toEqual(await f.make().batch.status('orders'));
  const next = f.make().page(tab.id);
  await expect(next.batch.run('orders', items.slice(1), write)).rejects.toThrow(
    'browser_batch_plan_changed',
  );
  expect(await next.batch.run('orders', items, { ...write, limit: 5 })).toMatchObject({
    status: 'completed',
    verified: 3,
  });
  expect(await next.batch.run('orders', items, write)).toMatchObject({ items: [] });
  await expect(
    next.batch.run(
      'other',
      items.map((x) => ({ ...x, expectText: 'Different ' + x.key })),
      write,
    ),
  ).rejects.toThrow('browser_batch_duplicate_input');
  expect(f.env.clicks).toEqual(['Orchid', 'Violet', 'Iris']);
});
test('validate every row before any effects, isolate missing targets and stale evidence', async () => {
  const f = fixture(),
    tab = await f.make().open(url);
  for (const invalid of [
    [...items, items[0]],
    [...items, { key: 'X', steps: [{ action: 'navigate' }] }],
    [{ ...items[0], steps: [] }],
  ]) {
    await expect(tab.batch.run('plan', invalid, write)).rejects.toThrow('browser_batch_arguments');
  }
  await expect(tab.batch.run('plan', items, {} as never)).rejects.toThrow(
    'browser_batch_write_required',
  );
  expect(f.stored.size).toBe(0);
  expect(f.env.fills).toHaveLength(0);
  f.env.lines.push('Accepted Violet #old');
  const plan = items.map((v, i) => (i === 0 ? { ...v, requireText: 'Absent' } : v));
  expect(await tab.batch.run('plan', plan, { ...write, limit: 5 })).toMatchObject({
    status: 'partial',
    states: ['unmatched', 'unmatched', 'verified'],
  });
  expect(f.env.clicks).toEqual(['Iris']);
});
test('uncertainty, a document switch, a field mismatch and lost acknowledgements prevent replay', async () => {
  for (const change of [{ missing: true }, { move: true }, { fail: true }, { verified: false }]) {
    const f = fixture(),
      tab = await f.make().open(url);
    Object.assign(f.env, change);
    const call = tab.batch.run('edits', items, { ...write, limit: 5 });
    if (change.move || change.fail) await expect(call).rejects.toThrow();
    else expect(await call).toMatchObject({ status: 'stopped', uncertain: 1 });
    const attempts = f.env.clicks.length;
    expect(attempts).toBe(change.move || change.verified === false ? 0 : 1);
    expect(await f.make().batch.status('edits')).toMatchObject({
      states: [change.missing ? 'awaiting_receipt' : 'uncertain', 'pending', 'pending'],
    });
    delete f.state.stoppedReason;
    const resume = f.make().page(tab.id).batch.run('edits', items, write);
    if (change.move) await expect(resume).rejects.toThrow('browser_batch_plan_changed');
    else
      expect(await resume).toMatchObject({
        status: 'stopped',
        items: [],
      });
    expect(f.env.clicks).toHaveLength(attempts);
    expect(f.env.fills).toHaveLength(1);
  }
});
test('late receipts are checked read-only, never inferred from old, changed or ambiguous lines', async () => {
  const f = fixture(),
    tab = await f.make().open(url);
  f.env.missing = true;
  await tab.batch.run('late', items, write);
  expect(await tab.batch.status('late')).toMatchObject({ status: 'stopped', uncertain: 1 });
  const review = () => f.make().page(tab.id).batch.review('late', items);
  f.env.lines.push('Accepted Orchids #2');
  expect(await review()).toMatchObject({ status: 'stopped', uncertain: 1 });
  f.env.lines.push('Accepted Orchid #7', 'Accepted Orchid #8');
  expect(await review()).toMatchObject({ status: 'stopped', uncertain: 1 });
  f.env.lines.pop();
  expect(await review()).toMatchObject({
    status: 'paused',
    verified: 1,
    items: [{ receipt: 'Accepted Orchid #7' }],
  });
  expect(f.env.clicks).toEqual(['Orchid']);
  f.env.missing = false;
  expect(await f.make().page(tab.id).batch.run('late', items, write)).toMatchObject({
    verified: 2,
  });
  expect(f.env.clicks).toEqual(['Orchid', 'Violet']);
  f.env.lines[2] = 'Accepted Orchid #9';
  expect(await review()).toMatchObject({
    status: 'stopped',
    items: [{ status: 'not_confirmed' }, { status: 'verified' }],
  });
  expect(JSON.stringify([...f.stored])).not.toContain('Accepted');
});
test('read chunks resume in order with item-level omissions and no duplicate navigation', async () => {
  const f = fixture();
  const plan = items.map((v, i) => ({
    key: v.key,
    url: url + i,
    expectText: i === 1 ? 'missing' : 'Ready',
  }));
  expect(await f.make().batch.read('pages', plan, { limit: 2 })).toMatchObject({
    states: ['read', 'unmatched', 'pending'],
  });
  expect(await f.make().batch.read('pages', plan)).toMatchObject({
    status: 'partial',
    items: [{ key: 'Iris', index: 3, text: 'Ready' }],
  });
  expect(f.env.visits).toEqual(plan.map((i) => i.url));
});
test('parallel child reads preserve order, cap the wave, drain siblings and stop on challenge or error', async () => {
  for (const mode of ['normal', 'fail', 'challenge']) {
    const f = fixture(),
      tab = await f.make().open(url);
    f.env.fail = mode === 'fail';
    f.env.challenge = mode === 'challenge';
    const result = tab.batch.frames(frames);
    if (mode === 'normal') {
      expect(await result).toMatchObject({
        status: 'completed',
        items: frames.map((_, i) => ({ text: 'Report ' + i })),
      });
    } else await expect(result).rejects.toThrow();
    expect(f.env.max).toBe(3);
    expect(f.env.active).toBe(0);
    expect(f.env.reads).toBe(mode === 'normal' ? 7 : 3);
    expect(f.env.clicks).toHaveLength(0);
  }
});

test('retained metadata is scoped to this task, keeps order and withholds changed destinations', async () => {
  const { state } = fixture();
  const pages = ['a', 'b', 'c', 'd'].map((id) => ({
    identity: { pageId: id, incarnation: id + '-live' },
    url: url + id,
    title: id,
  }));
  const bound = new Map(pages.map((p) => [p.identity.incarnation, p.identity.pageId]));
  const ids = pages.map((p) => p.title + '-tab');
  for (const [i, p] of pages.entries()) state.tabIds.set(p.identity.pageId, ids[i]!);
  let count = 0,
    active = 0,
    max = 0;
  const inspect = (requested: string[], retained = pages) =>
    inspectBatchTabs(
      state,
      requested,
      retained,
      bound,
      (t) => t.pageId,
      async (t) => {
        count++;
        max = Math.max(++active, max);
        await Bun.sleep(5);
        active--;
        return t.pageId === 'b'
          ? { identity: t, url: url + 'elsewhere', title: 'Private' }
          : pages.find((p) => p.identity.pageId === t.pageId)!;
      },
    );
  await expect(inspect([...ids, 'missing'])).rejects.toThrow('browser_batch_unavailable');
  await expect(inspect([ids[0]!, ids[0]!])).rejects.toThrow('browser_batch_arguments');
  await expect(
    inspect(
      ids,
      pages.map((p) => ({ ...p, handoffAfter: '8' })),
    ),
  ).rejects.toThrow('browser_batch_interrupted');
  expect(count).toBe(0);
  const report = await inspect(ids);
  expect(max).toBe(3);
  expect(active).toBe(0);
  expect(report).toMatchObject({
    status: 'partial',
    items: [{ title: 'a' }, { id: 'b-tab', status: 'unavailable' }, { title: 'c' }, { title: 'd' }],
  });
  expect(JSON.stringify(report)).not.toMatch(/Private|elsewhere/);
  bound.clear();
  await expect(inspect(ids)).rejects.toThrow('browser_batch_unavailable');
  expect(count).toBe(4);
});
test('a concurrent start cannot reserve a second write and aborted batches perform no input', async () => {
  const f = fixture(),
    tab = await f.make().open(url);
  const result = await Promise.allSettled([
    tab.batch.run('same', items, write),
    f.make().page(tab.id).batch.run('same', items, write),
  ]);
  expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(f.env.clicks).toEqual(['Orchid']);
  f.abort.abort();
  await expect(tab.batch.run('same', items, write)).rejects.toThrow();
  expect(f.env.fills).toHaveLength(1);
});
