import { expect, test } from 'bun:test';
import type { AgentClient, Command } from '@kite-ai/client';
import { decodeNativeRequest } from '../electron/native-ipc';
import { jobReportCommandId, NativeRecovery } from '../electron/recovery';
import { memoryPrivateData } from './private-data.fixture';

function gate<T>() {
  let resolve!: (v: T) => void;
  return {
    promise: new Promise<T>((r) => {
      resolve = r;
    }),
    resolve: (v: T) => resolve(v),
  };
}
function fixture() {
  const journal = memoryPrivateData();
  let posts = 0,
    gets = 0,
    scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 's' };
  const run = {
    id: 'original-run',
    sessionId: 's',
    originStoreId: 'store',
    originCommandId: 'original-work',
    status: 'active',
  };
  let mode = 'lost';
  let held: ReturnType<typeof gate<Command>> | undefined;
  const response = (id: string) =>
    ({
      id,
      sessionId: 's',
      originStoreId: 'store',
      kind: 'run.resume',
      status: 'applied',
      cancelRequestedAt: null,
      receipt: {
        outcome: 'run_resumed',
        runId: 'original-run',
        originalCommandId: 'original-work',
        boundary: 'tool_calls',
      },
    }) as Command;
  const client = {
    getView: async () => ({
      storeId: 'store',
      session: { id: 's', rootSessionId: 's', parentSessionId: null },
    }),
    getRun: async () => run,
    resumeRun: async (_s: string, input: { commandId: string }) => {
      posts++;
      if (mode === 'lost') throw Error('wire_lost');
      return response(input.commandId);
    },
    getCommand: async (id: string) => {
      gets++;
      return held ? held.promise : response(id);
    },
  } as unknown as AgentClient;
  const owner = new NativeRecovery(
    client,
    () => scope,
    () => {},
    journal,
  );
  return {
    owner,
    journal,
    client,
    run,
    response,
    get posts() {
      return posts;
    },
    get gets() {
      return gets;
    },
    setMode: (v: string) => {
      mode = v;
    },
    hold: () => {
      held = gate<Command>();
      return held;
    },
    switch: () => {
      scope = { ...scope, selection: 2, sessionId: 'other' };
      owner.release();
    },
  };
}
test('report choices come only from exact pending jobs and original accepted commands without posting', async () => {
  const f = fixture();
  const request = { method: 'recovery.reports', generation: 1, readId: 'read' } as const;
  expect(decodeNativeRequest(request)).toEqual(request);
  expect(() => decodeNativeRequest({ ...request, sessionId: 'other' })).toThrow(
    'invalid_native_request',
  );
  const job = {
    id: 'job',
    originStoreId: 'store',
    kind: 'job',
    sessionId: 's',
    runId: 'original-run',
    delivery: 'pending',
    resultRevision: '1',
    definitionId: 'agent/reader',
  };
  const report = jobReportCommandId(job);
  const getView = f.client.getView.bind(f.client);
  Object.assign(f.client, {
    async getView() {
      const view = await getView('s');
      return {
        ...view,
        session: { ...view.session, deletedAt: null },
        runs: [{ ...f.run, createdAt: 101 }],
        executions: [
          job,
          { ...job, id: 'settled' },
          { ...job, originStoreId: 'other' },
          { ...job, sessionId: 'other' },
          { ...job, delivery: 'consumed' },
        ],
      };
    },
  });
  const lookups: string[] = [];
  f.client.getCommand = async (id) => {
    lookups.push(id);
    return {
      ...f.response(id),
      kind: 'job.report',
      status: id === report ? 'accepted' : 'applied',
    };
  };
  expect((await f.owner.reports('read')).reports).toEqual([
    { commandId: report, definitionId: job.definitionId, createdAt: 101 },
  ]);
  expect(lookups).toHaveLength(2);
  expect(f.posts).toBe(0);
  expect(f.journal.recoveries()).toEqual([]);
  f.client.getCommand = async (id) => ({
    ...f.response(id),
    kind: 'job.report',
    sessionId: 'other',
    status: 'accepted',
  });
  await expect(f.owner.reports('changed')).rejects.toThrow('recovery_scope_unavailable');
  f.client.getCommand = async (id) => {
    f.switch();
    return { ...f.response(id), kind: 'job.report', status: 'accepted' };
  };
  await expect(f.owner.reports('late')).rejects.toThrow('native_selection_changed');
});

test('original observation shares one POST, journal exists before wire, unknown only queries original Command', async () => {
  const f = fixture();
  const facts = await f.owner.prepare('run', 'original-run', 'read');
  expect(facts.originalCommandId).toBe('original-work');
  const one = f.owner.submit(facts.observationId, false),
    two = f.owner.submit(facts.observationId, false);
  expect(one).toBe(two);
  expect(f.journal.recoveries()[0]?.phase).toBe('submitting');
  const unknown = await one;
  expect(unknown.phase).toBe('outcome_unknown');
  expect(f.posts).toBe(1);
  expect(f.gets).toBe(0);
  f.owner.release();
  const again = await f.owner.prepare('run', 'original-run', 'again');
  await expect(f.owner.submit(again.observationId, false)).rejects.toMatchObject({
    code: 'recovery_intent_pending',
  });
  const applied = await f.owner.lookup(unknown.commandId, 'lookup');
  expect(applied.phase).toBe('resumed');
  expect(f.posts).toBe(1);
  expect(f.gets).toBe(1);
});
test('closing or switching held lookup preserves independently unknown intent and performs no mutation', async () => {
  for (const close of ['close', 'switch']) {
    const f = fixture(),
      facts = await f.owner.prepare('run', 'original-run', 'r');
    const saved = await f.owner.submit(facts.observationId, false);
    const held = f.hold();
    const read = f.owner.lookup(saved.commandId, 'held');
    await Promise.resolve();
    if (close === 'close') f.owner.close('held');
    else f.switch();
    held.resolve(f.response(saved.commandId));
    expect((await read).phase).toBe('outcome_unknown');
    expect(f.journal.recoveries()[0]?.phase).toBe('outcome_unknown');
    expect(f.posts).toBe(1);
  }
});
test('cold unresolved journal keeps original GET identity, submitting is converted to unknown and cannot repost', async () => {
  const f = fixture(),
    facts = await f.owner.prepare('run', 'original-run', 'r');
  const saved = await f.owner.submit(facts.observationId, false);
  const cold = new NativeRecovery(
    f.client,
    () => ({ generation: 9, selection: 4, storeId: 'store', sessionId: 's' }),
    () => {},
    f.journal,
  );
  expect(cold.submissions[0]?.commandId).toBe(saved.commandId);
  expect((await cold.lookup(saved.commandId, 'cold')).phase).toBe('resumed');
  expect(f.posts).toBe(1);
});
test('interrupt requires explicit confirmation and renderer cannot inject private authority', async () => {
  const f = fixture();
  const facts = await f.owner.prepare('interrupt', undefined, 'r');
  await expect(f.owner.submit(facts.observationId, false)).rejects.toMatchObject({
    code: 'recovery_confirmation_required',
  });
  expect(f.posts).toBe(0);
  for (const key of ['token', 'profile', 'runtime', 'ownerGeneration', 'storeId', 'sessionId'])
    expect(() =>
      decodeNativeRequest({
        method: 'recovery.submit',
        generation: 1,
        observationId: 1,
        confirm: true,
        [key]: 'forged',
      }),
    ).toThrow();
});
test('missing persistent port forbids even qualified mutation', async () => {
  const f = fixture(),
    owner = new NativeRecovery(
      f.client,
      () => ({ generation: 1, selection: 1, storeId: 'store', sessionId: 's' }),
      () => {},
    );
  const facts = await owner.prepare('run', 'original-run', 'r');
  await expect(owner.submit(facts.observationId, false)).rejects.toMatchObject({
    code: 'recovery_storage_unavailable',
  });
  expect(f.posts).toBe(0);
});
test('report receipt remains tied to original job.report Command and resulting Run origin; malformed receipt stays unknown', async () => {
  for (const outcome of ['correct', 'wrong_report', 'wrong_origin']) {
    const f = fixture();
    let reportId = '';
    f.client.getCommand = (async (id) => ({
      id,
      kind: 'job.report',
      originStoreId: 'store',
      sessionId: 's',
    })) as AgentClient['getCommand'];
    f.client.resumeJobReport = (async (_s, id, input) => {
      reportId = id;
      return {
        id: input.commandId,
        originStoreId: 'store',
        sessionId: 's',
        kind: 'job.report.resume',
        status: 'applied',
        cancelRequestedAt: null,
        receipt: {
          reportCommandId: outcome === 'wrong_report' ? 'other' : id,
          runId: 'report-run',
          outcome: 'report_resumed',
        },
      };
    }) as AgentClient['resumeJobReport'];
    f.client.getRun = (async () => ({
      ...f.run,
      id: 'report-run',
      originCommandId: outcome === 'wrong_origin' ? 'other' : 'original-report',
    })) as unknown as AgentClient['getRun'];
    const facts = await f.owner.prepare('report', 'original-report', 'read');
    const result = await f.owner.submit(facts.observationId, false);
    expect(reportId).toBe('original-report');
    expect(facts.originalCommandId).toBe('original-report');
    expect(result.phase).toBe(outcome === 'correct' ? 'resumed' : 'outcome_unknown');
  }
});
test('deferred report is durable and lookup never reads a nonexistent Run or submits again', async () => {
  const f = fixture();
  let posts = 0;
  f.client.getCommand = (async (id) =>
    id === 'report'
      ? { id, kind: 'job.report', originStoreId: 'store', sessionId: 's' }
      : {
          id,
          kind: 'job.report.resume',
          originStoreId: 'store',
          sessionId: 's',
          status: 'applied',
          cancelRequestedAt: null,
          receipt: {
            reportCommandId: 'report',
            runId: null,
            outcome: 'report_deferred',
            reason: 'human_business_queued',
          },
        }) as AgentClient['getCommand'];
  f.client.resumeJobReport = (async (_s, _id, input) => {
    posts++;
    return f.client.getCommand(input.commandId);
  }) as AgentClient['resumeJobReport'];
  f.client.getRun = async () => {
    throw Error('deferred report has no Run');
  };
  const facts = await f.owner.prepare('report', 'report', 'read');
  const result = await f.owner.submit(facts.observationId, false);
  expect(result.phase).toBe('deferred');
  expect(result.run).toBeUndefined();
  // Applied receipts are complete caller intents, so the pending journal omits them.
  expect(f.journal.recoveries()).toEqual([]);
  const journal = memoryPrivateData();
  journal.beginRecovery({ ...facts, commandId: result.commandId, phase: 'outcome_unknown' });
  const cold = new NativeRecovery(
    f.client,
    () => ({ generation: 1, selection: 1, storeId: 'store', sessionId: 's' }),
    () => {},
    journal,
  );
  expect((await cold.lookup(result.commandId, 'lookup')).phase).toBe('deferred');
  expect(posts).toBe(1);
});

test('wrong original Run receipt and cold submitting journal fail closed without replay', async () => {
  const f = fixture();
  f.journal.beginRecovery({
    observationId: 42,
    storeId: 'store',
    sessionId: 's',
    kind: 'run',
    targetId: 'original-run',
    originalCommandId: 'original-work',
    commandId: 'cold-submitting',
    phase: 'submitting',
  });
  const cold = new NativeRecovery(
    f.client,
    () => ({ generation: 1, selection: 1, storeId: 'store', sessionId: 's' }),
    () => {},
    f.journal,
  );
  expect(cold.submissions[0]?.phase).toBe('outcome_unknown');
  expect(f.journal.recoveries()[0]?.phase).toBe('outcome_unknown');
  const held = f.hold();
  const lookup = cold.lookup('cold-submitting', 'lookup');
  held.resolve({
    ...f.response('cold-submitting'),
    receipt: {
      outcome: 'run_resumed',
      runId: 'other',
      originalCommandId: 'original-work',
      boundary: 'tool_calls',
    },
  } as Command);
  expect((await lookup).phase).toBe('outcome_unknown');
  expect(f.posts).toBe(0);
});
test('restored current Store never relabels or automatically posts an old journal intent; old observation and lookup preserve original IDs', async () => {
  const f = fixture(),
    facts = await f.owner.prepare('run', 'original-run', 'read'),
    saved = await f.owner.submit(facts.observationId, false);
  const cold = new NativeRecovery(
    f.client,
    () => ({ generation: 7, selection: 2, storeId: 'restored-store', sessionId: 's' }),
    () => {},
    f.journal,
  );
  expect(cold.submissions[0]).toMatchObject({
    storeId: 'store',
    sessionId: 's',
    targetId: 'original-run',
    commandId: saved.commandId,
    phase: 'outcome_unknown',
  });
  expect((await cold.submit(saved.observationId, false)).commandId).toBe(saved.commandId);
  expect(f.posts).toBe(1);
  await expect(cold.prepare('run', 'original-run', 'new-read')).rejects.toMatchObject({
    code: 'recovery_scope_unavailable',
  });
  expect((await cold.lookup(saved.commandId, 'original-get')).commandId).toBe(saved.commandId);
  expect(f.gets).toBe(1);
  expect(f.posts).toBe(1);
});

test('completed recovery history never caps later observations, while old receipts remain exact', async () => {
  const f = fixture();
  f.setMode('ok');
  const first = await f.owner.prepare('run', 'original-run', 'first');
  const original = await f.owner.submit(first.observationId, false);
  expect(original.phase).toBe('resumed');
  for (let i = 0; i < 129; i++) {
    const facts = await f.owner.prepare('run', 'original-run', 'read-' + i);
    expect((await f.owner.submit(facts.observationId, false)).phase).toBe('resumed');
  }
  expect((await f.owner.submit(first.observationId, false)).commandId).toBe(original.commandId);
  expect((await f.owner.lookup(original.commandId, 'lookup')).phase).toBe('resumed');
  expect([f.posts, f.gets]).toEqual([130, 1]);
});
