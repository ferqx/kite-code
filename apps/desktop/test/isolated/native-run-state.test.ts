import { expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import type { Page } from 'playwright';
import { nextNativeRun, waitForNativeRun } from '../native-run-state.fixture';

function submission(commandId: string, sessionId = 'current', expectedStoreId = 'store') {
  return { sessionId, intent: { kind: 'run.start', commandId, expectedStoreId } };
}
function run(originCommandId: string, id: string, status = 'completed') {
  return {
    id,
    sessionId: 'current',
    originStoreId: 'store',
    originCommandId,
    status,
    isActive: status === 'running',
  };
}

function fixture() {
  const state = {
    generation: 3,
    inputSubmissions: [submission('old')],
    selection: {
      storeId: 'store',
      session: { id: 'current' },
      viewLoading: false,
      runs: [run('old', 'original')],
    },
  };
  const page = {
    evaluate(fn: () => unknown) {
      const window = {
        nativeFixtureRendererGeneration: 3,
        kiteNative: {
          request(request: unknown) {
            expect(request).toEqual({ method: 'state', generation: 3 });
            return state;
          },
        },
      };
      return runInNewContext(`(${fn.toString()})()`, { window });
    },
  } as unknown as Page;
  return { state, page };
}

test('new input waits for its exact Run even with completed history, foreign submissions and refreshes', async () => {
  const { page, state } = fixture();
  const current = await nextNativeRun(page, 'current');
  state.inputSubmissions.push(
    submission('unrelated', 'other'),
    submission('another', 'current', 'stale'),
  );
  expect(await current.terminal()).toBeUndefined();
  state.inputSubmissions.push(submission('new'));
  state.selection.runs.push({ ...run('new', 'other'), originStoreId: 'other' });
  expect(await current.terminal()).toBeUndefined();
  state.inputSubmissions = [];
  const live = run('new', 'correct', 'running');
  state.selection.runs.push(live);
  expect(await current.terminal()).toBeUndefined();
  state.selection.viewLoading = true;
  live.isActive = false;
  live.status = 'completed';
  expect(await current.terminal()).toBeUndefined();
  state.selection.viewLoading = false;
  await current.completed();
  live.id = 'different';
  await expect(current.terminal()).rejects.toThrow('native_run_identity_changed');
});

test('ambiguous input, a session switch or cancellation cannot satisfy an earlier completion check', async () => {
  const { page, state } = fixture();
  const current = await nextNativeRun(page, 'current');
  state.inputSubmissions.push(submission('a'), submission('b'));
  await expect(current.terminal()).rejects.toThrow('native_run_submission_ambiguous');
  state.selection.runs.push(run('a', 'cancelled-run', 'cancelled'));
  await expect(
    waitForNativeRun(page, { storeId: 'store', sessionId: 'current', commandId: 'a' }),
  ).rejects.toThrow('native_run_incomplete: cancelled');
  state.selection.session.id = 'other';
  await expect(current.terminal()).rejects.toThrow('native_run_scope_changed');
});
