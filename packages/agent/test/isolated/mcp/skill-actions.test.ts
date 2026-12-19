import { expect, test } from 'bun:test';
import type { PublicExecution, ToolResult } from '../../../src/extensions';
import {
  createSkillActions,
  type McpSkillSource,
  UnconfirmedSkillRead,
} from '../../../src/mcp/lifecycle/skill-actions';

function fixture() {
  const actions = createSkillActions();
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let reads = 0,
    approvals = 0;
  const receipts = new Map<string, ToolResult>();
  const signals: AbortSignal[] = [];
  const source: McpSkillSource = {
    identity: 'connection',
    serverId: 'docs',
    label: 'docs',
    configDigest: 'a'.repeat(64),
    generation: 1,
    async assertFresh() {},
    reader: {
      async list(signal, attempt) {
        reads++;
        signals.push(signal);
        attempt.attempted = attempt.unconfirmed = true;
        started.resolve();
        await release.promise;
        attempt.unconfirmed = false;
        return [];
      },
      async read() {
        throw Error('unexpected_read');
      },
    },
  };
  function run(
    parentExecutionId: string,
    controller = new AbortController(),
    allowed = true,
    runId = 'run',
  ) {
    const scope = { parentExecutionId, storeId: 'db', sessionId: 's', runId };
    return actions.invoke(source, scope, undefined, async (actionId, input) => {
      approvals++;
      if (!allowed) return undefined;
      const own = {
        id: parentExecutionId,
        definitionId: `builtin.mcp/${actionId}`,
        sessionId: 's',
        originStoreId: 'db',
        parentExecutionId,
      } as PublicExecution;
      const result = await actions.execute(actionId, input, own, controller.signal);
      if (result) receipts.set(parentExecutionId, result);
      return result?.outcome === 'succeeded' ? own.id : undefined;
    });
  }
  return {
    run,
    started: started.promise,
    release,
    receipts,
    signals,
    counts: () => [approvals, reads],
  };
}

test('separate approved parents share only the same live Run listing and denial never joins', async () => {
  const f = fixture();
  const first = f.run('first');
  await f.started;
  const second = f.run('second');
  const other = f.run('other', undefined, true, 'another-run');
  await expect(f.run('refused', undefined, false)).rejects.toThrow('mcp_skill_unavailable');
  expect(f.counts()).toEqual([4, 2]);
  f.release.resolve();
  expect((await Promise.all([first, second, other])).map((x) => x.executionId)).toEqual([
    'first',
    'second',
    'other',
  ]);
  await f.run('later');
  expect(f.counts()).toEqual([5, 3]);
});
test('cancelling one approved caller preserves the other and records unknown after dispatch', async () => {
  const f = fixture(),
    controller = new AbortController();
  const first = f.run('first', controller);
  await f.started;
  const second = f.run('second');
  await Promise.resolve();
  controller.abort();
  await expect(first).rejects.toBeInstanceOf(UnconfirmedSkillRead);
  expect(f.receipts.get('first')).toMatchObject({
    outcome: 'outcome_unknown',
    details: { adapterAttempted: true, remoteStopConfirmed: false, code: 'mcp_cancel_unconfirmed' },
  });
  expect(f.signals[0]!.aborted).toBe(false);
  f.release.resolve();
  expect((await second).executionId).toBe('second');
  expect(f.counts()).toEqual([2, 1]);
});
test('lost reply remains unknown, pre-dispatch cancellation makes no request', async () => {
  const f = fixture(),
    controller = new AbortController();
  controller.abort();
  await expect(f.run('early', controller)).rejects.toThrow('mcp_skill_unavailable');
  expect(f.receipts.get('early')).toMatchObject({
    outcome: 'cancelled',
    details: { adapterAttempted: false },
  });
  const call = f.run('late');
  await f.started;
  f.release.reject(Error('transport closed'));
  await expect(call).rejects.toBeInstanceOf(UnconfirmedSkillRead);
  expect(f.receipts.get('late')).toMatchObject({
    outcome: 'outcome_unknown',
    details: { adapterAttempted: true, remoteStopConfirmed: false, code: 'mcp_read_unconfirmed' },
  });
  expect(f.counts()).toEqual([2, 1]);
});
