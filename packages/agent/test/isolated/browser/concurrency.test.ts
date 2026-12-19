import { expect, test } from 'bun:test';
import type { Json, ToolResult } from '../../../src/extensions';
import { fixture, obj, open, pageCall, realTest } from './execute.fixture';

async function until(read: () => boolean | Promise<boolean>, phase: string) {
  const deadline = Date.now() + 12000;
  while (!(await read())) {
    if (Date.now() >= deadline) throw Error(`browser_concurrency_timeout:${phase}`);
    await Bun.sleep(10);
  }
}

async function verifyTen(real: boolean) {
  const sessions = ['session', ...Array.from({ length: 9 }, (_, i) => `browser-${i + 2}`)];
  const release = Promise.withResolvers<void>();
  const programs = sessions.map((id) => async (...args: Parameters<typeof open>): Promise<Json> => {
    const [batch, state] = args;
    const initial = obj(await open(...args));
    expect(initial.snapshot).toContain(`initial-${id}`);
    await pageCall(batch, state, 'fill', [state.ref!, `own-${id}`]);
    const after = obj(await pageCall(batch, state, 'snapshot'));
    return { ownedPage: state.page!, text: after.snapshot! };
  });
  const realCodes = sessions.map(
    (id) =>
      `var page = await browser.open("https://example.test/"); var seen = await page.snapshot();
    if (!seen.snapshot.includes(${JSON.stringify(`initial-${id}`)})) throw Error("foreign page");
    await page.fill(seen.elements[0].ref, ${JSON.stringify(`own-${id}`)});
    ({ownedPage: page.id, text: (await page.snapshot()).snapshot});`,
  );
  const f = await fixture(programs, {
    parallelSessions: sessions,
    sharedPage: true,
    waitForCompletion: false,
    // The synthetic run holds the only unrelated process permit throughout.
    ...(real
      ? { realCodes }
      : { processConcurrency: 1, occupyProcessSlot: true, shareProcessPool: false }),
    async beforeFinal() {
      await release.promise;
    },
  });
  try {
    await until(async () => {
      const rows = await Promise.all(sessions.map((id) => f.store.listExecutions(id)));
      return rows.every((list) =>
        list.some((row) => row.definitionId === 'browser.execute' && row.status === 'succeeded'),
      );
    }, 'ten active Browser Sessions');
    expect(f.executorCalls).toHaveLength(10);
    expect(f.owners).toBe(10);
    expect(f.executorCloses).toBe(0);
    expect(f.transportCloses).toBe(0);
    const pageIds: string[] = [];
    for (const id of sessions) {
      const view = f.controller.view(id);
      expect(view?.state).toBe('agent');
      const rows = await f.store.listExecutions(id);
      expect(rows.filter((row) => row.definitionId === 'browser.code_session')).toMatchObject([
        { status: 'running', sessionId: id },
      ]);
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toMatchObject([
        { status: 'running', sessionId: id },
      ]);
      const result = rows.find((row) => row.definitionId === 'browser.execute')!;
      expect(result.status, JSON.stringify(result.result)).toBe('succeeded');
      const details = (result.result as unknown as ToolResult).details!;
      const output = obj(obj(details).value!);
      expect(output.text).toBe(`textbox Name own-${id}; Clicks: 0`);
      pageIds.push(String(output.ownedPage));
      expect(f.isolatedPages.get(id)?.page.value).toBe(`own-${id}`);
    }
    expect(new Set(pageIds).size).toBe(10);
    expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(10);
    expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(10);
    release.resolve();
    await Promise.all(
      sessions.map((id) =>
        f.runtime.waitForCommand(id === 'session' ? 'work' : `work-${id}`, { timeoutMs: 8000 }),
      ),
    );
    await until(() => f.executorCloses === 10 && f.transportCloses === 10, 'ten confirmed stops');
    for (const id of sessions)
      expect((await f.store.getView(id)).runs.map(({ status }) => status)).toEqual(['completed']);
  } finally {
    release.resolve();
    await f.close();
  }
}

test(
  'ten independent Browser Sessions proceed with the generic process pool held',
  () => verifyTen(false),
  20000,
);
realTest(
  'ten real Seatbelt Browser interpreters run concurrently with isolated page leases',
  () => verifyTen(true),
  20000,
);

test('an unconfirmed interpreter cannot be replaced in its original Session', async () => {
  const f = await fixture(
    [
      async () => {
        throw new TypeError('fixture_interpreter_stop_unknown');
      },
      open,
    ],
    {
      runBreaks: [1],
      unconfirmedExecutorClose: true,
    },
  );
  try {
    await f.startNewRun();
    await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
    const rows = await f.store.listExecutions('session');
    expect(rows.filter((row) => row.definitionId === 'browser.execute')).toMatchObject([
      { status: 'outcome_unknown' },
      { status: 'failed', result: { details: { code: 'browser_admission_exhausted' } } },
    ]);
    expect(rows.filter((row) => row.definitionId === 'browser.code_session')).toMatchObject([
      { status: 'outcome_unknown' },
    ]);
    expect(f.executorCalls).toEqual(['0']);
    expect(f.owners).toBe(0);
  } finally {
    await f.close();
  }
}, 12000);
