import type { Page } from 'playwright';
import type { NativeState } from '../src/native-bridge';

// Transfer only identities and status, even when the transcript contains a large reply.
async function runFacts(page: Page) {
  return page.evaluate(async () => {
    const generation = Reflect.get(window, 'nativeFixtureRendererGeneration') ?? 1;
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation,
    })) as NativeState;
    const selected = state.selection;
    if (state.generation !== generation || !selected || selected.viewLoading) return null;
    const {
      storeId,
      session: { id: sessionId },
    } = selected;
    return {
      storeId,
      sessionId,
      submissions: state.inputSubmissions
        .filter(
          (row) =>
            row.sessionId === sessionId &&
            row.intent.expectedStoreId === storeId &&
            row.intent.kind === 'run.start',
        )
        .map((row) => row.intent.commandId),
      runs: selected.runs
        .filter((run) => run.sessionId === sessionId && run.originStoreId === storeId)
        .map(({ id, originCommandId, status, isActive }) => ({
          id,
          originCommandId,
          status,
          isActive,
        })),
    };
  });
}

type Target = { storeId: string; sessionId: string; commandId: string };
function track(
  page: Page,
  scope: Omit<Target, 'commandId'>,
  commandId?: string,
  prior?: Set<string>,
) {
  let runId: string | undefined;
  async function terminal() {
    const facts = await runFacts(page);
    if (!facts) return;
    if (facts.storeId !== scope.storeId || facts.sessionId !== scope.sessionId)
      throw Error('native_run_scope_changed');
    if (!commandId) {
      const added = facts.submissions.filter((id) => !prior?.has(id));
      if (added.length > 1) throw Error('native_run_submission_ambiguous');
      commandId = added[0];
      if (!commandId) return;
    }
    const matches = facts.runs.filter((run) => run.originCommandId === commandId);
    const run = matches[0];
    if (!run) return;
    if (matches.length !== 1 || (runId && runId !== run.id))
      throw Error('native_run_identity_changed');
    runId = run.id;
    if (
      !run.isActive &&
      ['completed', 'failed', 'cancelled', 'outcome_unknown', 'interrupted'].includes(run.status)
    )
      return run.status;
    return undefined;
  }
  async function completed(timeout = 10000) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const status = await terminal();
      if (status === 'completed') return;
      if (status) throw Error(`native_run_incomplete: ${status}`);
      if (Date.now() >= deadline) throw Error('native_run_completion_timeout');
      await page.waitForTimeout(50);
    }
  }
  return { terminal, completed };
}

// A UI submission gets a new command ID. Take the baseline before the real click.
export async function nextNativeRun(page: Page, sessionId: string) {
  const before = await runFacts(page);
  if (!before || before.sessionId !== sessionId) throw Error('native_run_selection_unavailable');
  return track(
    page,
    { storeId: before.storeId, sessionId },
    undefined,
    new Set([...before.submissions, ...before.runs.map((run) => run.originCommandId)]),
  );
}

export function waitForNativeRun(page: Page, target: Target, timeout?: number) {
  return track(page, target, target.commandId).completed(timeout);
}
