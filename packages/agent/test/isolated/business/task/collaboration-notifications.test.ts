import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../../src/artifacts';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';
import type { Store } from '../../../../src/storage/port';
import type { AgentCompletionProgress, AgentSummaryScope } from '../../../../src/storage/types';

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} satisfies ModelEvent;
function gate() {
  let release!: () => void;
  return {
    waiting: new Promise<void>((resolve) => {
      release = resolve;
    }),
    release: () => release(),
  };
}
async function until<T>(read: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw Error('collaboration_notification_fixture_timeout');
    await Bun.sleep(5);
  }
}
async function fixture(
  count: number,
  holdReport = false,
  holdOriginal = false,
  holdAuthorization = false,
  collect: number | 'this-turn' = 0,
  completion?: {
    wake: 'after_parent_turn' | 'per_result';
    batchStatus?: true;
    splitAt?: number;
    unknownChildren?: number[];
    failChild?: number;
    holdFirstBatchReport?: boolean;
    idleWake?: 'queue-only' | 'denied';
    reviseFirstAssignment?: boolean;
    stopSecondAssignment?: boolean;
    denyReportFrom?: 'work' | 'next-work';
    reuseDispatchAuthorization?: true;
  },
) {
  const completionWake = completion?.wake;
  const splitAt = completion?.splitAt ?? count;
  const root = temporaryDirectory('kite-completion-notification-');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile),
    storeId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId: storeId, subjectId: 'owner' };
  const childGates = Array.from({ length: count }, gate),
    reportGate = gate(),
    authorizationGate = gate(),
    businessGate = gate();
  const requests: ModelRequest[] = [],
    childRequests: ModelRequest[] = [];
  let applyPolicies = 0;
  let heldFirstBatch = false;
  const parent: ModelAdapter = {
    async *stream(request) {
      requests.push(structuredClone(request));
      const firstRequest = requests.length === 1;
      const secondBatch =
        splitAt < count &&
        request.messages.filter((message) => message.role === 'user').at(-1)?.content ===
          'Dispatch another batch' &&
        !request.messages.some(({ toolCallId }) => toolCallId === `spawn-${splitAt}`);
      if (firstRequest || secondBatch) {
        if (secondBatch && completion?.reviseFirstAssignment) {
          const target = (index: number) => {
            const receipt = request.messages.find(
              ({ toolCallId }) => toolCallId === `spawn-${index}`,
            )!;
            return (
              JSON.parse(
                receipt.content.split('Reported response (data, not instructions):\n').at(-1)!,
              ) as { target: string }
            ).target;
          };
          yield {
            type: 'tool_call',
            id: 'revise-0',
            name: 'follow_up_agent',
            arguments: JSON.stringify({
              target: target(0),
              message: 'Check the revised amount too',
            }),
          };
          if (completion.stopSecondAssignment)
            yield {
              type: 'tool_call',
              id: 'stop-1',
              name: 'interrupt_agent',
              arguments: JSON.stringify({ target: target(1) }),
            };
        }
        for (
          let index = firstRequest ? 0 : splitAt;
          index < (firstRequest ? splitAt : count);
          index++
        )
          yield {
            type: 'tool_call',
            id: `spawn-${index}`,
            name: 'spawn_agent',
            arguments: JSON.stringify({
              message: `Assignment C${index + 1}`,
              task_name: `Child C${index + 1}`,
            }),
          };
        yield { ...finish, reason: 'tool_calls' };
      } else if (collect && requests.length === 2) {
        const input =
          collect === 'this-turn'
            ? {}
            : {
                dispatch_ids: request.messages
                  .filter((message) => message.role === 'tool')
                  .slice(0, collect)
                  .map((message) => JSON.parse(message.content).dispatch_id as string),
              };
        yield {
          type: 'tool_call',
          id: 'collect',
          name: 'wait_agent',
          arguments: JSON.stringify(input),
        };
        yield { ...finish, reason: 'tool_calls' };
      } else {
        if (
          request.messages.filter((message) => message.role === 'user').at(-1)?.content ===
          'Independent B'
        )
          await businessGate.waiting;
        if (holdReport && requests.length === 3 && completionWake === 'per_result')
          yield { type: 'text_delta', text: 'The first report reply is streaming.' };
        if ((holdReport && requests.length === 3) || (holdOriginal && requests.length === 2))
          await reportGate.waiting;
        if (
          completion?.holdFirstBatchReport &&
          !heldFirstBatch &&
          request.messages.some(({ content }) => content.includes('Complete result C1')) &&
          request.messages.some(({ content }) => content.includes('Complete result C2'))
        ) {
          heldFirstBatch = true;
          await reportGate.waiting;
        }
        yield { type: 'text_delta', text: 'Actual parent response using received sources' };
        yield finish;
      }
    },
  };
  const child: ModelAdapter = {
    async *stream(request) {
      childRequests.push(structuredClone(request));
      const content = request.messages.map((message) => message.content).join('\n');
      const index = Number(content.match(/Assignment C([0-9]+)/)?.[1]) - 1;
      if (!Number.isInteger(index) || index < 0 || !childGates[index])
        throw Error('child_assignment_missing');
      await childGates[index]!.waiting;
      if (index + 1 === completion?.failChild) throw Error('Known child model failure');
      yield { type: 'text_delta', text: `Complete result C${index + 1}` };
      yield finish;
    },
  };
  const task = createTaskExtension({
    roles: [{ id: 'worker', configurationId: 'worker', description: 'General child' }],
  });
  const runtime = createRuntime({
    store: completion?.unknownChildren?.length
      ? new Proxy(store, {
          get(target, key) {
            if (key === 'finishExecution')
              return async (input: Parameters<Store['finishExecution']>[0]) => {
                if (input.status === 'succeeded') {
                  const execution = await target.getExecution(input.executionId);
                  const child =
                    execution?.childSessionId &&
                    (await target.getSession(execution.childSessionId));
                  if (
                    child &&
                    completion.unknownChildren!.some((index) => child.title === `Child C${index}`)
                  )
                    return target.finishExecution({
                      ...input,
                      status: 'outcome_unknown',
                      result: { outcome: 'outcome_unknown', content: 'Unconfirmed child outcome' },
                    });
                }
                return target.finishExecution(input);
              };
            const value = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        })
      : store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: Math.max(4, count + 1),
    extensions: [task],
    ...(completionWake
      ? {
          async resolveRunConfiguration() {
            return {
              model: parent,
              modelId: 'parent',
              modelHiddenToolIds: ['task.events'],
              snapshot: {
                agentCompletionWake: completionWake,
                ...(completion?.batchStatus ? { agentCompletionBatchStatus: true } : {}),
              },
            };
          },
        }
      : {}),
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'fixture-current' };
      },
    },
    afterTurn: {
      ...(completion?.reuseDispatchAuthorization
        ? { reuseDispatchAuthorization: true as const }
        : {}),
      async authorize(input) {
        if (input.phase === 'apply') {
          applyPolicies++;
          if (holdAuthorization) await authorizationGate.waiting;
        }
        return {
          allowed:
            input.phase === 'apply'
              ? completion?.idleWake !== 'denied' && completion?.denyReportFrom !== input.command.id
              : completion?.idleWake !== 'queue-only',
          revision: 'completion-policy',
        };
      },
    },
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
  });
  await runtime.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    name: 'fixture',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    ...base,
    sessionId: 'root',
    commandId: 'create',
    workspaceId: 'w',
    title: 'root',
  });
  const db = new Database(join(profile.dataRoot, profile.profile, 'core.db'), { readonly: true });
  const reports = () =>
    (
      db
        .query(
          "SELECT id,status,receipt_json,request_json,root_work_command_id FROM command WHERE session_id='root' AND kind='job.report' ORDER BY seq",
        )
        .all() as {
        id: string;
        status: string;
        receipt_json: string;
        request_json: string;
        root_work_command_id: string;
      }[]
    ).map((row) => ({
      ...row,
      receipt: JSON.parse(row.receipt_json) as {
        runId?: string;
        sourceId?: string;
        conversationTurnId?: string;
        reason?: string;
        mode?: string;
        outcome?: string;
        agentCompletion?: AgentCompletionProgress;
        agentSummaryScope?: AgentSummaryScope;
      },
    }));
  const submit = (commandId = 'work', content = 'Coordinate original work') =>
    runtime.submitCommand({
      ...base,
      sessionId: 'root',
      commandId,
      request: { kind: 'run.start', content },
    });
  return {
    runtime,
    store,
    base,
    profile,
    requests,
    childRequests,
    childGates,
    reportGate,
    authorizationGate,
    businessGate,
    reports,
    submit,
    policies: () => applyPolicies,
    db,
    async close() {
      for (const child of childGates) child.release();
      reportGate.release();
      authorizationGate.release();
      businessGate.release();
      await runtime.close();
      db.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('managed wait holds the original root turn for both selected dispatches and lets other work continue', async () => {
  const f = await fixture(3, false, false, false, 2);
  try {
    await f.submit();
    const wait = await until(
      async () =>
        (await f.store.listExecutions('root')).find(
          (execution) =>
            execution.definitionId === 'task.events' && execution.authorization?.dispatched,
        ) ?? null,
    );
    expect(f.requests).toHaveLength(2);
    expect(wait.status).toBe('dispatching');
    const liveExecution = (await f.store.getSessionState('root')).executions.find(
      (execution) => execution.id === wait.id,
    );
    expect(liveExecution?.input).toMatchObject({
      dispatchIds: [expect.any(String), expect.any(String)],
    });
    f.childGates[0]!.release();
    await until(async () => f.reports()[0] ?? null);
    // The second selected child and the unrelated third child are still blocked at their gates.
    expect(f.requests).toHaveLength(2);
    expect((await f.store.getExecution(wait.id))?.status).toBe('dispatching');
    f.childGates[1]!.release();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(f.requests).toHaveLength(3);
    expect(
      f.requests[2]!.messages.filter(
        (message) => /Complete result C[12]/u.test(message.content) && message.sourceIds?.length,
      ),
    ).toHaveLength(2);
    const settled = await f.store.getExecution(wait.id);
    expect(settled?.result).toMatchObject({
      details: {
        reason: 'completed',
        events: [
          expect.objectContaining({ outcome: 'succeeded' }),
          expect.objectContaining({ outcome: 'succeeded' }),
        ],
        dispatches: [
          expect.objectContaining({ status: 'succeeded' }),
          expect.objectContaining({ status: 'succeeded' }),
        ],
      },
    });
    expect(f.reports()).toHaveLength(2);
    expect(f.reports().every((report) => report.receipt.mode === 'active')).toBe(true);
  } finally {
    await f.close();
  }
});

test('one empty wait call collects all three dispatches from its original parent turn', async () => {
  const f = await fixture(3, false, false, false, 'this-turn');
  try {
    await f.submit();
    const wait = await until(
      async () =>
        (await f.store.listExecutions('root')).find(
          (execution) =>
            execution.definitionId === 'task.events' && execution.authorization?.dispatched,
        ) ?? null,
    );
    const live = (await f.store.getSessionState('root')).executions.find(
      (execution) => execution.id === wait.id,
    );
    expect(wait.input).toEqual({});
    expect(live?.input).toEqual({});
    expect(live?.result).toMatchObject({
      agentWaitDispatchIds: [expect.any(String), expect.any(String), expect.any(String)],
    });
    for (const index of [2, 0]) {
      f.childGates[index]!.release();
      await until(async () => f.reports()[index === 2 ? 0 : 1] ?? null);
      expect((await f.store.getExecution(wait.id))?.status).toBe('dispatching');
      expect(f.requests).toHaveLength(2);
    }
    f.childGates[1]!.release();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const waits = (await f.store.listExecutions('root')).filter(
      ({ definitionId }) => definitionId === 'task.events',
    );
    expect(waits.map(({ id }) => id)).toEqual([wait.id]);
    expect(waits[0]?.result).toMatchObject({
      details: {
        reason: 'completed',
        dispatches: Array.from({ length: 3 }, () =>
          expect.objectContaining({ status: 'succeeded' }),
        ),
        events: Array.from({ length: 3 }, () => expect.objectContaining({ outcome: 'succeeded' })),
      },
    });
    expect(f.requests).toHaveLength(3);
    expect(
      f.requests[2]!.messages.filter(
        ({ content, sourceIds }) => /Complete result C[123]/u.test(content) && sourceIds?.length,
      ),
    ).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('managed wait keeps ordinary queued input pending and wakes for steering addressed to the original turn', async () => {
  const f = await fixture(2, false, false, false, 2);
  try {
    await f.submit();
    const wait = await until(
      async () =>
        (await f.store.listExecutions('root')).find(
          (execution) =>
            execution.definitionId === 'task.events' && execution.authorization?.dispatched,
        ) ?? null,
    );
    const run = (await f.store.getRun(wait.runId!))!;
    const scope = { ...f.base, sessionId: run.sessionId };
    await f.runtime.submitCommand({
      ...scope,
      commandId: 'queued',
      request: {
        kind: 'input.follow_up',
        content: 'A separate task for later',
        afterRunId: run.id,
        contextSelectionId: run.contextSelectionId,
      },
    });
    expect((await f.store.getExecution(wait.id))?.status).toBe('dispatching');
    expect(f.requests).toHaveLength(2);
    await f.runtime.submitCommand({
      ...scope,
      commandId: 'guidance',
      request: {
        kind: 'input.steer',
        content: 'Address this guidance now',
        targetRunId: run.id,
        contextSelectionId: run.contextSelectionId,
      },
    });
    const resumed = await until(async () => f.requests[2] ?? null);
    expect(
      resumed.messages.some((message) => message.content === 'Address this guidance now'),
    ).toBe(true);
    expect(
      resumed.messages.some((message) => message.content === 'A separate task for later'),
    ).toBe(false);
    expect((await f.store.getExecution(wait.id))?.result).toMatchObject({
      details: { reason: 'input', events: [] },
    });
  } finally {
    await f.close();
  }
});

test('new completion subscription wakes an idle parent once and prepares its exact durable result Source with all on observers absent', async () => {
  const f = await fixture(1);
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(f.requests).toHaveLength(2);
    await until(async () => (f.childRequests.length === 1 ? true : null));
    f.childGates[0]!.release();
    const report = await until(
      async () => f.reports().find((row) => row.status === 'applied') ?? null,
    );
    await f.runtime.waitForCommand(report.id, { timeoutMs: 5000 });
    expect(report.receipt.mode).toBe('idle_new_turn');
    expect(report.receipt.sourceId).toBeString();
    expect(f.requests).toHaveLength(3);
    expect(
      f.requests[2]!.messages.some(
        (message) =>
          message.sourceIds?.includes(report.receipt.sourceId!) &&
          message.content.includes('Complete result C1'),
      ),
    ).toBe(true);
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    const readonly = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    expect((await readonly.getCommand(report.id))?.status).toBe('applied');
    await readonly.close();
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect(f.requests).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('a later ordinary turn receives the old child result without selecting or reopening its original work', async () => {
  const f = await fixture(1);
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    await f.submit('b', 'Independent B');
    await until(async () => (f.requests.length === 3 ? true : null));
    const b = (await f.store.getView('root')).runs.find((run) => run.originCommandId === 'b')!;
    f.childGates[0]!.release();
    await until(async () =>
      (await f.store.listExecutions('root')).some(
        (execution) => execution.childSessionId && execution.status === 'succeeded',
      )
        ? true
        : null,
    );
    await until(async () => (f.reports().length === 1 ? true : null));
    expect(f.policies()).toBe(0);
    f.businessGate.release();
    await f.runtime.waitForCommand('b', { timeoutMs: 5000 });
    const report = f.reports()[0]!;
    expect(report).toMatchObject({ status: 'applied', receipt: { mode: 'active', runId: b.id } });
    expect(f.policies()).toBe(0);
    expect(f.requests).toHaveLength(4);
    expect(f.requests[3]!.messages.some((m) => m.content.includes('Complete result C1'))).toBe(
      true,
    );
    expect((await f.store.getView('root')).runs.map((r) => r.originCommandId)).toEqual([
      'work',
      'b',
    ]);
    const source = f.db
      .query('SELECT request_json FROM context_snapshot WHERE id=?')
      .get(report.receipt.sourceId!) as { request_json: string };
    expect(JSON.parse(source.request_json).targetRunId).toBe(b.id);
    const count = f.requests.length;
    await f.runtime.createWorkspace({
      expectedStoreId: f.base.expectedStoreId,
      id: 'unrelated',
      name: 'unrelated',
      rootUri: pathToFileURL(f.profile.dataRoot).href,
    });
    await Bun.sleep(100);
    expect(f.requests).toHaveLength(count);
  } finally {
    await f.close();
  }
});

test('a completion received during the original active parent Run prepares a Source without an idle authorization or extra Run', async () => {
  const f = await fixture(1, false, true);
  try {
    await f.submit();
    await until(async () => (f.requests.length === 2 ? true : null));
    f.childGates[0]!.release();
    await until(async () => (f.reports().length === 1 ? true : null));
    f.reportGate.release();
    const original = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const report = await until(
      async () => f.reports().find((row) => row.status === 'applied') ?? null,
    );
    expect(report.receipt.mode).toBe('active');
    expect(
      f.db
        .query(
          "SELECT COUNT(*) AS count FROM command WHERE kind='agent.message' AND mail_target_session_id='root'",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(report.receipt.runId).toBe((original.receipt as { runId: string }).runId);
    expect(f.policies()).toBe(0);
    expect(
      f.requests.some((request) =>
        request.messages.some((message) => message.sourceIds?.includes(report.receipt.sourceId!)),
      ),
    ).toBe(true);
    expect(
      f.db.query("SELECT COUNT(*) AS count FROM run WHERE session_id='root'").get(),
    ).toMatchObject({ count: 1 });
  } finally {
    await f.close();
  }
});

test('an active parent sees a frozen pending scope before the rest of its batch settles', async () => {
  const f = await fixture(2, false, true, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
  });
  try {
    await f.submit('work', 'Review refund notification deduplication');
    await until(async () => (f.requests.length === 2 ? true : null));
    f.childGates[0]!.release();
    await until(async () => f.reports()[0] ?? null);
    f.reportGate.release();
    const original = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const first = await until(async () => f.requests[2] ?? null);
    const activeReport = f.reports()[0]!;
    const received = first.messages.find((m) =>
      m.sourceIds?.includes(activeReport.receipt.sourceId!),
    );
    expect(received?.content).toContain('"request":"Review refund notification deduplication"');
    expect(received?.content).toContain('"pending":true');
    expect(activeReport.receipt.runId).toBe((original.receipt as { runId: string }).runId);
    expect(
      first.messages.some(({ content }) =>
        content.includes('"completion_status":"report_pending"'),
      ),
    ).toBe(true);

    f.childGates[1]!.release();
    const closing = await until(
      async () => f.reports().find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null,
    );
    await f.runtime.waitForCommand(closing.id, { timeoutMs: 5000 });
    expect(f.requests).toHaveLength(4);
    const next = f.requests[3]!.messages;
    expect(next.find((m) => m.sourceIds?.includes(activeReport.receipt.sourceId!))).toEqual(
      received,
    );
    const closingBody = next.find((m) => m.sourceIds?.includes(closing.receipt.sourceId!))?.content;
    expect(closingBody).toContain('"pending":false');
    expect(closingBody).toContain('"request":"Review refund notification deduplication"');
  } finally {
    await f.close();
  }
});

test('two staggered results share one idle continuation and one durable completion notification in dispatch order', async () => {
  const f = await fixture(2, false, false, true, 0, { wake: 'after_parent_turn' });
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const executions = await f.store.listExecutions('root');
    const completionBatch = [0, 1].map((index) => {
      const source = executions.find(
        (execution) => execution.kind === 'tool' && execution.callId === `spawn-${index}`,
      )!;
      const carrier = executions.find(
        (execution) => execution.childSessionId && execution.parentExecutionId === source.id,
      )!;
      return {
        executionId: carrier.id,
        childSessionId: carrier.childSessionId!,
        name: `Child C${index + 1}`,
        outcome: 'succeeded',
      };
    });
    f.childGates[1]!.release();
    const early = await until(async () => {
      const [early] = f.reports();
      return early?.receipt.reason === 'child_batch_pending' ? early : null;
    });
    expect(JSON.parse(early.request_json).executionId).toBe(completionBatch[1]!.executionId);
    expect((await f.store.listMessages('root')).some(({ agentResult }) => agentResult)).toBe(false);
    expect(f.policies()).toBe(0);
    expect(f.requests).toHaveLength(2);

    f.childGates[0]!.release();
    await until(async () => (f.reports().length === 2 && f.policies() === 1 ? true : null));
    expect(f.requests).toHaveLength(2);
    f.authorizationGate.release();
    const reports = await until(async () => {
      const rows = f.reports();
      return rows.length === 2 && rows.every((row) => row.status === 'applied') ? rows : null;
    });
    const anchor = reports.find((row) => row.receipt.mode === 'idle_new_turn')!;
    await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
    expect(new Set(reports.map((row) => row.receipt.runId)).size).toBe(1);
    expect(reports.map(({ receipt }) => receipt.mode).sort()).toEqual(['active', 'idle_new_turn']);
    expect(f.requests).toHaveLength(3);
    for (const report of reports)
      expect(
        f.requests[2]!.messages.some((message) =>
          message.sourceIds?.includes(report.receipt.sourceId!),
        ),
      ).toBe(true);
    const displayed = (await f.store.listMessages('root')).filter(({ agentResult }) => agentResult);
    expect(displayed).toHaveLength(1);
    expect(displayed[0]).toMatchObject({
      id: anchor.receipt.sourceId,
      runId: anchor.receipt.runId,
      agentResult: {
        sourceId: anchor.receipt.sourceId,
        executionId: JSON.parse(anchor.request_json).executionId,
        completionBatch,
      },
    });
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    const cold = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect((await cold.listMessages('root')).filter(({ agentResult }) => agentResult)).toEqual(
        displayed,
      );
    } finally {
      await cold.close();
    }
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect(f.requests).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('individually delivered reports keep separate replies when two results arrive during streaming', async () => {
  const f = await fixture(3, true, false, false, 0, { wake: 'per_result' });
  try {
    await f.submit();
    const initial = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const dispatchRunId = (initial.receipt as { runId: string }).runId;
    f.childGates[0]!.release();
    const streaming = await until(async () => {
      const view = await f.store.getView('root');
      return (
        view.messages.find((message) =>
          message.content.startsWith('The first report reply is streaming.'),
        ) ?? null
      );
    });
    expect(streaming.status).toBe('incomplete');
    expect(f.requests).toHaveLength(3);
    expect(
      (await f.store.getSessionState('root')).runs.find(({ id }) => id === streaming.runId),
    ).toMatchObject({ isActive: true, agentContinuationOf: dispatchRunId });
    expect(f.reports()).toMatchObject([
      {
        status: 'applied',
        receipt: { runId: streaming.runId, agentCompletion: { dispatchRunId, remaining: 2 } },
      },
    ]);

    f.childGates[2]!.release();
    await until(async () => f.reports()[1] ?? null);
    f.childGates[1]!.release();
    const queued = await until(async () => (f.reports()[2] ? f.reports().slice(1) : null));
    expect(queued.map(({ status }) => status)).toEqual(['accepted', 'accepted']);
    expect(f.requests).toHaveLength(3);
    expect((await f.store.getRun(streaming.runId!))?.isActive).toBe(true);

    f.reportGate.release();
    await f.runtime.waitForCommand(queued[1]!.id, { timeoutMs: 5000 });
    const reports = f.reports();
    expect(reports.map(({ receipt }) => receipt.mode)).toEqual(Array(3).fill('idle_new_turn'));
    expect(reports.map(({ receipt }) => receipt.agentCompletion)).toEqual(
      [2, 1, 0].map((remaining) => ({ dispatchRunId, remaining })),
    );
    expect(new Set(reports.map(({ receipt }) => receipt.runId)).size).toBe(3);
    expect(f.requests).toHaveLength(5);
    for (const [index, report] of reports.entries()) {
      const request = f.requests[2 + index]!;
      const latest = request.messages.find(({ sourceIds }) =>
        sourceIds?.includes(report.receipt.sourceId!),
      );
      expect(latest?.content).toContain(`"remaining":${2 - index}`);
      expect(latest?.content).toContain(`"dispatchRunId":"${dispatchRunId}"`);
      for (const later of reports.slice(index + 1))
        expect(
          request.messages.some(({ sourceIds }) => sourceIds?.includes(later.receipt.sourceId!)),
        ).toBe(false);
    }
    const displayed = (await f.store.listMessages('root')).filter(({ agentResult }) => agentResult);
    expect(
      displayed.map(({ agentResult, runId }) => ({
        runId,
        name: agentResult!.name,
        parentRunId: agentResult!.parentRunId,
      })),
    ).toEqual(
      [1, 3, 2].map((number, index) => ({
        runId: reports[index]!.receipt.runId!,
        name: `Child C${number}`,
        parentRunId: dispatchRunId,
      })),
    );
    expect(displayed.every(({ agentResult }) => !agentResult!.completionBatch)).toBe(true);
    const cold = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect((await cold.listMessages('root')).filter(({ agentResult }) => agentResult)).toEqual(
        displayed,
      );
    } finally {
      await cold.close();
    }
  } finally {
    await f.close();
  }
});

test('an independently cancelled last child delivers its exact status and closes the batch', async () => {
  const f = await fixture(2, false, false, false, 0, { wake: 'per_result' });
  try {
    await f.submit();
    const initial = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const dispatchRunId = (initial.receipt as { runId: string }).runId;
    const executions = await f.store.listExecutions('root');
    const tool = executions.find(({ callId }) => callId === 'spawn-1')!;
    const last = executions.find(
      ({ childSessionId, parentExecutionId }) => childSessionId && parentExecutionId === tool.id,
    )!;
    f.childGates[0]!.release();
    const early = await until(async () => f.reports()[0] ?? null);
    await f.runtime.waitForCommand(early.id, { timeoutMs: 5000 });
    expect(f.reports()[0]!.receipt.agentCompletion).toEqual({ dispatchRunId, remaining: 1 });
    await f.runtime.cancelExecution({
      ...f.base,
      sessionId: 'root',
      commandId: 'cancel-final-sibling',
      executionId: last.id,
    });
    f.childGates[1]!.release();
    const final = await until(async () => f.reports()[1] ?? null);
    await f.runtime.waitForCommand(final.id, { timeoutMs: 5000 });
    expect(f.reports()[1]).toMatchObject({
      status: 'applied',
      receipt: { mode: 'idle_new_turn', agentCompletion: { dispatchRunId, remaining: 0 } },
    });
    expect((await f.store.getExecution(last.id))?.status).toBe('cancelled');
    expect(f.requests).toHaveLength(4);
    expect(
      f.requests
        .at(-1)!
        .messages.find(({ sourceIds }) => sourceIds?.includes(f.reports()[1]!.receipt.sourceId!))
        ?.content,
    ).toContain('"remaining":0');
    expect(
      (await f.store.listMessages('root')).flatMap(({ agentResult }) =>
        agentResult ? [agentResult.outcome] : [],
      ),
    ).toEqual(['succeeded', 'cancelled']);
  } finally {
    await f.close();
  }
});

test('an unknown child outcome retains the existing automatic wake fence', async () => {
  const f = await fixture(2, false, false, false, 0, {
    wake: 'per_result',
    unknownChildren: [2],
  });
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    f.childGates[0]!.release();
    const early = await until(async () => f.reports()[0] ?? null);
    await f.runtime.waitForCommand(early.id, { timeoutMs: 5000 });
    f.childGates[1]!.release();
    const report = await until(async () => f.reports()[1] ?? null);
    expect(report).toMatchObject({
      status: 'rejected',
      receipt: { outcome: 'suppressed', reason: 'outcome_unknown' },
    });
    expect((await f.store.getExecution(JSON.parse(report.request_json).executionId))?.status).toBe(
      'outcome_unknown',
    );
    expect(f.requests).toHaveLength(3);
    expect(
      (await f.store.listMessages('root'))
        .filter(({ agentResult }) => agentResult)
        .map(({ agentResult }) => agentResult!.outcome),
    ).toEqual(['succeeded']);
    expect(f.childRequests).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('a grouped child-only cancellation joins the one continuation with exact Sources', async () => {
  const f = await fixture(2, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    reuseDispatchAuthorization: true,
  });
  try {
    await f.submit();
    const initial = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const dispatchRunId = (initial.receipt as { runId: string }).runId;
    const executions = await f.store.listExecutions('root');
    const lastSpawn = executions.find(({ callId }) => callId === 'spawn-1')!;
    const last = executions.find(({ parentExecutionId }) => parentExecutionId === lastSpawn.id)!;
    f.childGates[0]!.release();
    await until(async () => {
      const [early] = f.reports();
      return early?.receipt.reason === 'child_batch_pending' ? early : null;
    });
    expect(f.requests).toHaveLength(2);
    expect(f.policies()).toBe(0);
    await f.runtime.cancelExecution({
      ...f.base,
      sessionId: 'root',
      commandId: 'cancel-final-child',
      executionId: last.id,
    });
    f.childGates[1]!.release();
    const reports = await until(async () => {
      const reports = f.reports();
      return reports.length === 2 && reports.every(({ status }) => status === 'applied')
        ? reports
        : null;
    });
    const anchor = reports.find(({ receipt }) => receipt.mode === 'idle_new_turn')!;
    await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
    const runId = anchor.receipt.runId;
    expect(new Set(reports.map(({ receipt }) => receipt.runId))).toEqual(new Set([runId]));
    expect(anchor.receipt.agentCompletion).toEqual({ dispatchRunId, remaining: 1 });
    expect(anchor.receipt.agentSummaryScope?.pending).toBe(true);
    expect(reports.find(({ id }) => id !== anchor.id)?.receipt.agentSummaryScope?.pending).toBe(
      false,
    );
    expect((await f.store.getExecution(last.id))?.status).toBe('cancelled');
    expect(f.requests).toHaveLength(3);
    expect(f.policies()).toBe(0);
    for (const { receipt } of reports)
      expect(
        f.requests[2]!.messages.some(({ sourceIds }) => sourceIds?.includes(receipt.sourceId!)),
      ).toBe(true);
    expect(
      (await f.store.getSessionState('root')).runs.find(({ id }) => id === runId),
    ).toMatchObject({ agentContinuationOf: dispatchRunId });
    const displayed = (await f.store.listMessages('root')).filter(({ agentResult }) => agentResult);
    expect(displayed).toHaveLength(1);
    expect(displayed[0]!.agentResult).toMatchObject({
      parentRunId: dispatchRunId,
      completionBatch: [
        { executionId: JSON.parse(reports[0]!.request_json).executionId, outcome: 'succeeded' },
        { executionId: last.id, outcome: 'cancelled' },
      ],
    });
  } finally {
    await f.close();
  }
});

test('a known child failure joins the batch and is never presented as successful', async () => {
  const f = await fixture(2, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    failChild: 2,
    reuseDispatchAuthorization: true,
  });
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    f.childGates[0]!.release();
    await until(async () => {
      const [report] = f.reports();
      return report?.receipt.reason === 'child_batch_pending' ? report : null;
    });
    expect(f.requests).toHaveLength(2);
    f.childGates[1]!.release();
    const anchor = await until(
      async () => f.reports().find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null,
    );
    await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
    const reports = f.reports();
    expect(reports.map(({ status }) => status)).toEqual(['applied', 'applied']);
    expect(reports.map(({ receipt }) => receipt.runId)).toEqual([
      anchor.receipt.runId,
      anchor.receipt.runId,
    ]);
    const failed = reports[1]!;
    const failedId = JSON.parse(failed.request_json).executionId as string;
    expect((await f.store.getExecution(failedId))?.status).toBe('failed');
    expect(f.requests).toHaveLength(3);
    expect(f.policies()).toBe(0);
    const failure = f.requests[2]!.messages.find(({ sourceIds }) =>
      sourceIds?.includes(failed.receipt.sourceId!),
    );
    expect(failure?.content).toContain(`"dispatch_id":"${failedId}"`);
    expect(failure?.content).toContain('The operation failed.');
    const displayed = (await f.store.listMessages('root')).filter(({ agentResult }) => agentResult);
    expect(displayed).toHaveLength(1);
    expect(displayed[0]!.agentResult?.completionBatch).toMatchObject([
      { name: 'Child C1', outcome: 'succeeded' },
      { name: 'Child C2', executionId: failedId, outcome: 'failed' },
    ]);
  } finally {
    await f.close();
  }
});

test('an unknown group outcome leaves the known report pending behind the owner recovery fence', async () => {
  const f = await fixture(2, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    unknownChildren: [2],
  });
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    f.childGates[0]!.release();
    const early = await until(async () => {
      const [report] = f.reports();
      return report?.receipt.reason === 'child_batch_pending' ? report : null;
    });
    expect(f.requests).toHaveLength(2);
    f.childGates[1]!.release();
    await expect(f.runtime.waitForCommand(early.id, { timeoutMs: 5000 })).rejects.toThrow(
      /recovery_required/u,
    );
    const [known, unknown] = f.reports();
    const knownId = JSON.parse(known!.request_json).executionId as string;
    const unknownId = JSON.parse(unknown!.request_json).executionId as string;
    expect(known).toMatchObject({ status: 'accepted', receipt: { outcome: 'report_deferred' } });
    expect(unknown).toMatchObject({
      status: 'rejected',
      receipt: { outcome: 'suppressed', reason: 'outcome_unknown' },
    });
    expect(await f.store.getExecution(knownId)).toMatchObject({
      status: 'succeeded',
      result: { content: 'Complete result C1' },
    });
    expect((await f.store.getExecution(unknownId))?.status).toBe('outcome_unknown');
    expect(f.requests).toHaveLength(2);
    expect(f.policies()).toBe(0);
    expect((await f.store.getView('root')).runs).toHaveLength(1);
    expect((await f.store.listMessages('root')).some(({ agentResult }) => agentResult)).toBe(false);
  } finally {
    await f.close();
  }
});

test('a grouped batch of only unknown terminals preserves their states and never wakes the parent', async () => {
  const f = await fixture(2, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    unknownChildren: [1, 2],
  });
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    for (const child of f.childGates) child.release();
    const reports = await until(async () => (f.reports().length === 2 ? f.reports() : null));
    for (const report of reports) {
      expect(report).toMatchObject({ status: 'rejected', receipt: { reason: 'outcome_unknown' } });
      const id = JSON.parse(report.request_json).executionId as string;
      expect((await f.store.getExecution(id))?.status).toBe('outcome_unknown');
    }
    expect(f.requests).toHaveLength(2);
    expect(f.policies()).toBe(0);
    expect((await f.store.listMessages('root')).some(({ agentResult }) => agentResult)).toBe(false);
    expect((await f.store.getView('root')).runs).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('two grouped batches retain their exact wake when a different batch completes during streaming', async () => {
  const f = await fixture(4, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    splitAt: 2,
    holdFirstBatchReport: true,
  });
  try {
    await f.submit();
    const initial = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const firstRun = (initial.receipt as { runId: string }).runId;
    await f.submit('next-work', 'Dispatch another batch');
    const next = await f.runtime.waitForCommand('next-work', { timeoutMs: 5000 });
    const secondRun = (next.receipt as { runId: string }).runId;
    f.childGates[2]!.release();
    await until(async () => {
      const [early] = f.reports();
      return early?.receipt.reason === 'child_batch_pending' ? early : null;
    });
    f.childGates[0]!.release();
    f.childGates[1]!.release();
    const first = await until(async () => f.requests[4] ?? null);
    expect(first.messages.some(({ content }) => content.includes('Complete result C3'))).toBe(
      false,
    );
    const earlierScope = first.messages.find(({ content }) => content.includes('"summaryScope"'))!;
    expect(earlierScope.content).toContain('"request":"Coordinate original work"');
    expect(earlierScope.content).not.toContain('Dispatch another batch');
    f.childGates[3]!.release();
    const pending = await until(async () => {
      const reports = f
        .reports()
        .filter(({ root_work_command_id }) => root_work_command_id === 'next-work');
      return reports.length === 2 && reports.every(({ status }) => status === 'accepted')
        ? reports
        : null;
    });
    expect(pending.map(({ status }) => status)).toEqual(['accepted', 'accepted']);
    expect(f.requests).toHaveLength(5);
    f.reportGate.release();
    const last = await until(async () => {
      const reports = f
        .reports()
        .filter(({ root_work_command_id }) => root_work_command_id === 'next-work');
      return reports.every(({ status }) => status === 'applied')
        ? (reports.find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null)
        : null;
    });
    await f.runtime.waitForCommand(last.id, { timeoutMs: 5000 });
    expect(f.requests).toHaveLength(6);
    const laterScope = f.requests[5]!.messages.find((m) =>
      m.sourceIds?.includes(last.receipt.sourceId!),
    )!;
    expect(laterScope.content).toContain('"request":"Dispatch another batch"');
    expect(laterScope.content).not.toContain('Coordinate original work');
    expect(
      f.requests[5]!.messages.find((m) => m.sourceIds?.includes(earlierScope.sourceIds![0]!)),
    ).toEqual(earlierScope);
    const displayed = (await f.store.listMessages('root')).flatMap(({ agentResult }) =>
      agentResult ? [agentResult] : [],
    );
    expect(
      displayed.map(({ parentRunId, completionBatch }) => ({
        parentRunId,
        names: completionBatch?.map(({ name }) => name),
      })),
    ).toEqual([
      { parentRunId: firstRun, names: ['Child C1', 'Child C2'] },
      { parentRunId: secondRun, names: ['Child C3', 'Child C4'] },
    ]);
  } finally {
    await f.close();
  }
});

test('automatic summaries seal the latest admitted user turn and retain it as later turns arrive', async () => {
  const f = await fixture(3, false, false, true, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    splitAt: 2,
  });
  try {
    await f.submit();
    const original = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const dispatchA = (original.receipt as { runId: string }).runId;
    f.childGates[0]!.release();
    f.childGates[1]!.release();
    await until(async () => (f.policies() > 0 ? true : null));
    await f.submit('next-work', 'Dispatch another batch');
    expect(await f.store.getCommand('next-work')).toMatchObject({ status: 'accepted' });
    expect((await f.store.getView('root')).runs.map(({ id }) => id)).toEqual([dispatchA]);
    f.authorizationGate.release();
    const second = await f.runtime.waitForCommand('next-work', { timeoutMs: 5000 });
    const turnB = (second.receipt as { runId: string }).runId;
    const first = await until(
      async () => f.reports().find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null,
    );
    await f.runtime.waitForCommand(first.id, { timeoutMs: 5000 });
    const summaryA = first.receipt.runId!;
    expect(first.receipt.conversationTurnId).toBe(turnB);
    expect(summaryA).not.toBe(turnB);
    expect(first.root_work_command_id).toBe('work');
    expect(JSON.parse(first.request_json).parentRunId).toBe(dispatchA);
    const finalized = await f.store.getRun(summaryA);
    expect(finalized).toMatchObject({
      id: summaryA,
      originCommandId: first.id,
      rootWorkCommandId: 'work',
      status: 'completed',
      agentContinuationOf: dispatchA,
      conversationTurnId: turnB,
    });
    expect(await f.store.getRun(turnB)).toMatchObject({ status: 'completed', isActive: false });

    await f.runtime.submitCommand({
      ...f.base,
      sessionId: 'root',
      commandId: 'third-work',
      request: {
        kind: 'input.follow_up',
        content: 'Start the next part of the review',
        afterRunId: summaryA,
        contextSelectionId: finalized!.contextSelectionId,
      },
    });
    const third = await f.runtime.waitForCommand('third-work', { timeoutMs: 5000 });
    const turnC = (third.receipt as { runId: string }).runId;
    f.childGates[2]!.release();
    const last = await until(
      async () =>
        f
          .reports()
          .find(({ receipt, id }) => receipt.mode === 'idle_new_turn' && id !== first.id) ?? null,
    );
    await f.runtime.waitForCommand(last.id, { timeoutMs: 5000 });
    expect(last.receipt.conversationTurnId).toBe(turnC);
    expect(last.root_work_command_id).toBe('next-work');
    expect(JSON.parse(last.request_json).parentRunId).toBe(turnB);
    expect(await f.store.getRun(summaryA)).toEqual(finalized);
    expect(f.reports().find(({ id }) => id === first.id)).toEqual(first);
    const expected = [
      { id: summaryA, conversationTurnId: turnB, agentContinuationOf: dispatchA },
      { id: last.receipt.runId!, conversationTurnId: turnC, agentContinuationOf: turnB },
    ];
    const summaryRuns = (runs: ((typeof expected)[number] | { id: string })[]) =>
      runs.filter(({ id }) => expected.some((summary) => summary.id === id));
    expect(summaryRuns((await f.store.getSessionState('root')).runs)).toMatchObject(expected);
    expect(summaryRuns((await f.store.getView('root')).runs)).toMatchObject(expected);
    const display = (rows: Awaited<ReturnType<Store['listMessages']>>) =>
      rows.flatMap((row) =>
        row.agentResult
          ? [[row.id, row.runId, row.agentResult.parentRunId, row.agentResult.conversationTurnId]]
          : [],
      );
    const expectedResults = [
      [first.receipt.sourceId, summaryA, dispatchA, turnB],
      [last.receipt.sourceId, last.receipt.runId, turnB, turnC],
    ];
    expect(display(await f.store.listMessages('root'))).toEqual(expectedResults);

    const writer = new Database(join(f.profile.dataRoot, f.profile.profile, 'core.db'));
    try {
      writer.exec('PRAGMA busy_timeout=2000');
      const setReceipt = writer.query('UPDATE command SET receipt_json=? WHERE id=?');
      const verifyMissingTurn = async () => {
        expect((await f.store.getRun(summaryA))?.conversationTurnId).toBeUndefined();
        expect(display(await f.store.listMessages('root'))[0]).toEqual([
          first.receipt.sourceId,
          summaryA,
          dispatchA,
          undefined,
        ]);
      };
      const { conversationTurnId: originalTurn, ...ordinaryReceipt } = JSON.parse(
        first.receipt_json,
      );
      setReceipt.run(JSON.stringify({ ...ordinaryReceipt, conversationTurnId: turnC }), first.id);
      await verifyMissingTurn();
      setReceipt.run(JSON.stringify(ordinaryReceipt), first.id);
      await verifyMissingTurn();
      setReceipt.run(
        JSON.stringify({ ...ordinaryReceipt, conversationTurnId: originalTurn }),
        first.id,
      );

      const opening = (await f.store.listMessages('root')).find(
        ({ runId, role }) => runId === turnB && role === 'user',
      )!;
      const { source_json } = writer
        .query('SELECT source_json FROM message WHERE id=?')
        .get(opening.id) as {
        source_json: string;
      };
      const setOpening = writer.query('UPDATE message SET source_json=? WHERE id=?');
      setOpening.run(
        JSON.stringify({ ...JSON.parse(source_json), sourceIds: ['wrong-command'] }),
        opening.id,
      );
      await verifyMissingTurn();
      setOpening.run(source_json, opening.id);
      expect(display(await f.store.listMessages('root'))).toEqual(expectedResults);

      // Age the notices past the first page without doing additional model work.
      const message =
        writer.query(`INSERT INTO message(id,session_id,run_id,seq,role,status,source_json)
        SELECT ?,'root',?,next_seq,'assistant','complete',? FROM session WHERE id='root'`);
      const part = writer.query("INSERT INTO message_part VALUES(?,0,'text',1,0,?)");
      writer.transaction(() => {
        for (let index = 0; index < 205; index++) {
          const id = `later-history-${index}`;
          const source = JSON.stringify({ content: 'Later history' });
          writer.run("UPDATE session SET next_seq=next_seq+1 WHERE id='root'");
          message.run(id, turnC, source);
          part.run(id, source);
        }
      })();
    } finally {
      writer.close();
    }
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    const cold = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      const firstPage = await cold.listMessages('root', { limit: 200, newestFirst: true });
      expect(firstPage).toHaveLength(200);
      expect(display(firstPage)).toEqual([]);
      const upperSeq = String(BigInt(firstPage.at(-1)!.seq) - 1n);
      const previousPage = await cold.listMessages('root', {
        upperSeq,
        limit: 200,
        newestFirst: true,
      });
      expect(display(previousPage).reverse()).toEqual(expectedResults);
      expect(summaryRuns((await cold.getSessionState('root')).runs)).toMatchObject(expected);
    } finally {
      await cold.close();
    }
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
  } finally {
    await f.close();
  }
});

test('an accepted cross-turn steering and a new dispatch produce one current summary with the original report sources', async () => {
  const f = await fixture(3, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    splitAt: 2,
    reviseFirstAssignment: true,
    stopSecondAssignment: true,
  });
  try {
    await f.submit();
    const initial = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const firstRun = (initial.receipt as { runId: string }).runId;
    await f.submit('next-work', 'Dispatch another batch');
    const revision = await f.runtime.waitForCommand('next-work', { timeoutMs: 5000 });
    const laterRun = (revision.receipt as { runId: string }).runId;
    const control = f.db
      .query(`SELECT id,receipt_json FROM command WHERE kind='agent.control'
      AND json_extract(request_json,'$.action')='follow_up'`)
      .get() as {
      id: string;
      receipt_json: string;
    };
    expect(JSON.parse(control.receipt_json)).toMatchObject({
      mode: 'steer',
      reportLink: { previousParentRunId: firstRun, laterParentRunId: laterRun },
    });
    f.childGates[0]!.release();
    f.childGates[1]!.release();
    await until(async () => {
      const reports = f.reports();
      return reports.length === 2 &&
        reports.every(({ receipt }) => receipt.reason === 'child_batch_pending')
        ? reports
        : null;
    });
    expect(await f.store.getCommand(`${control.id}-input`)).toMatchObject({ status: 'applied' });
    expect(f.requests).toHaveLength(4);
    f.childGates[2]!.release();
    const anchor = await until(
      async () => f.reports().find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null,
    );
    await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
    expect(anchor.root_work_command_id).toBe('next-work');
    expect(
      f
        .reports()
        .map(({ status, root_work_command_id, receipt, request_json }) => [
          status,
          root_work_command_id,
          receipt.runId,
          JSON.parse(request_json).parentRunId,
          Boolean(receipt.sourceId),
        ]),
    ).toEqual([
      ['applied', 'work', anchor.receipt.runId, firstRun, true],
      ['applied', 'work', anchor.receipt.runId, firstRun, true],
      ['applied', 'next-work', anchor.receipt.runId, laterRun, true],
    ]);
    expect(new Set(f.reports().map(({ receipt }) => receipt.sourceId)).size).toBe(3);
    expect(f.requests).toHaveLength(5);
    const modelSummary = f.requests
      .at(-1)!
      .messages.map(({ content }) => content)
      .join('\n');
    expect(modelSummary.match(/Complete result C1/g)).toHaveLength(1);
    expect(modelSummary.match(/Complete result C3/g)).toHaveLength(1);
    expect(modelSummary).toContain('"adjustment":"Dispatch another batch"');
    const messages = await f.store.listMessages('root');
    const displayed = messages.flatMap(({ agentResult }) => (agentResult ? [agentResult] : []));
    expect(displayed).toHaveLength(1);
    expect(displayed[0]).toMatchObject({
      parentRunId: laterRun,
      completionBatch: [
        { name: 'Child C1', outcome: 'succeeded' },
        { name: 'Child C2', outcome: 'cancelled' },
        { name: 'Child C3', outcome: 'succeeded' },
      ],
    });
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    const cold = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect(
        (await cold.listMessages('root')).flatMap(({ agentResult }) =>
          agentResult ? [agentResult] : [],
        ),
      ).toEqual(displayed);
    } finally {
      await cold.close();
    }
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
  } finally {
    await f.close();
  }
});

test('a cross-turn summary leaves a report already received by the original parent in its original turn', async () => {
  const f = await fixture(3, false, true, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    splitAt: 2,
    reviseFirstAssignment: true,
  });
  try {
    await f.submit();
    await until(async () => (f.requests.length === 2 ? true : null));
    f.childGates[1]!.release();
    const early = await until(async () => f.reports()[0] ?? null);
    f.reportGate.release();
    const first = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const firstRun = (first.receipt as { runId: string }).runId;
    const original = f.reports().find(({ id }) => id === early.id)!;
    expect(original).toMatchObject({
      status: 'applied',
      receipt: { mode: 'active', runId: firstRun },
    });
    expect(original.receipt.sourceId).toBeString();

    await f.submit('next-work', 'Dispatch another batch');
    const revision = await f.runtime.waitForCommand('next-work', { timeoutMs: 5000 });
    const laterRun = (revision.receipt as { runId: string }).runId;
    f.childGates[0]!.release();
    f.childGates[2]!.release();
    const anchor = await until(
      async () => f.reports().find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null,
    );
    await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
    const reports = f.reports();
    expect(reports.find(({ id }) => id === early.id)).toEqual(original);
    expect(reports.filter(({ id }) => id !== early.id).map(({ receipt }) => receipt.runId)).toEqual(
      [anchor.receipt.runId, anchor.receipt.runId],
    );
    const displayed = (await f.store.listMessages('root')).flatMap(({ agentResult }) =>
      agentResult ? [agentResult] : [],
    );
    expect(displayed).toHaveLength(1);
    expect(displayed[0]).toMatchObject({
      parentRunId: laterRun,
      completionBatch: [
        { name: 'Child C1', outcome: 'succeeded' },
        { name: 'Child C3', outcome: 'succeeded' },
      ],
    });
  } finally {
    await f.close();
  }
});

test('linked reports use their dispatch grants and close one batch without a policy recheck', async () => {
  const f = await fixture(3, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    splitAt: 2,
    reviseFirstAssignment: true,
    denyReportFrom: 'work',
    reuseDispatchAuthorization: true,
  });
  try {
    await f.submit();
    const first = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    await f.submit('next-work', 'Dispatch another batch');
    const next = await f.runtime.waitForCommand('next-work', { timeoutMs: 5000 });
    const firstRunId = (first.receipt as { runId: string }).runId;
    const nextRunId = (next.receipt as { runId: string }).runId;
    f.childGates[0]!.release();
    f.childGates[1]!.release();
    await until(async () => {
      const reports = f.reports();
      return reports.length === 2 &&
        reports.every(({ receipt }) => receipt.reason === 'child_batch_pending')
        ? reports
        : null;
    });
    expect(f.requests).toHaveLength(4);
    f.childGates[2]!.release();
    const anchor = await until(
      async () => f.reports().find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null,
    );
    await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
    expect(f.policies()).toBe(0);
    expect(f.requests).toHaveLength(5);
    const reports = f.reports();
    expect(reports).toHaveLength(3);
    expect(reports.map(({ status, receipt }) => [status, receipt.runId])).toEqual(
      Array.from({ length: 3 }, () => ['applied', anchor.receipt.runId]),
    );
    expect(
      (await f.store.getView('root')).runs.map(({ originCommandId, status }) => [
        originCommandId,
        status,
      ]),
    ).toEqual([
      ['work', 'completed'],
      ['next-work', 'completed'],
      [anchor.id, 'completed'],
    ]);
    const summary = f.requests.at(-1)!;
    const reportInputs = reports.map(({ receipt, request_json }) => {
      expect(receipt.sourceId).toEqual(expect.any(String));
      const messages = summary.messages.filter(({ sourceIds }) =>
        sourceIds?.includes(receipt.sourceId!),
      );
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ role: 'user', sourceIds: [receipt.sourceId] });
      const body = JSON.parse(messages[0]!.content.split('\n')[1]!);
      const { executionId, parentRunId } = JSON.parse(request_json);
      expect(body).toMatchObject({
        origin: { executionId },
        summaryScope: { dispatchRunId: parentRunId, pending: receipt.agentSummaryScope!.pending },
      });
      return body as {
        batch?: AgentCompletionProgress;
        summaryScope: AgentSummaryScope & { responseTarget?: string; guidance?: string };
      };
    });
    expect(reportInputs.map(({ summaryScope }) => summaryScope.dispatchRunId)).toEqual([
      firstRunId,
      firstRunId,
      nextRunId,
    ]);
    expect(reportInputs.filter(({ batch }) => batch)).toMatchObject([
      { batch: { dispatchRunId: nextRunId, remaining: 2 }, summaryScope: { pending: true } },
    ]);
    const closing = reportInputs.filter(({ summaryScope }) => !summaryScope.pending);
    expect(closing).toHaveLength(1);
    expect(closing[0]!.summaryScope).toMatchObject({
      adjustment: 'Dispatch another batch',
      responseTarget: expect.any(String),
    });
    expect(closing[0]!.summaryScope).not.toHaveProperty('guidance');
    const displayed = (await f.store.listMessages('root')).filter(({ agentResult }) => agentResult);
    expect(displayed).toHaveLength(1);
    expect(displayed[0]).toMatchObject({
      runId: anchor.receipt.runId,
    });
    const completionBatch = displayed[0]!.agentResult?.completionBatch;
    expect(completionBatch).toHaveLength(3);
    expect(completionBatch).toEqual(
      expect.arrayContaining(
        reports.map(({ request_json }) =>
          expect.objectContaining({
            executionId: JSON.parse(request_json).executionId,
            outcome: 'succeeded',
          }),
        ),
      ),
    );
  } finally {
    await f.close();
  }
});

for (const denied of ['work', 'next-work'] as const) {
  test(`a linked report retains the current authorization of its own dispatch when ${denied} is denied`, async () => {
    const f = await fixture(3, false, false, false, 0, {
      wake: 'after_parent_turn',
      batchStatus: true,
      splitAt: 2,
      reviseFirstAssignment: true,
      denyReportFrom: denied,
    });
    try {
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      await f.submit('next-work', 'Dispatch another batch');
      await f.runtime.waitForCommand('next-work', { timeoutMs: 5000 });
      for (const child of f.childGates) child.release();
      const anchor = await until(
        async () => f.reports().find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null,
      );
      await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
      const reports = f.reports();
      const disallowed = reports.filter(
        ({ root_work_command_id }) => root_work_command_id === denied,
      );
      const allowed = reports.filter(({ root_work_command_id }) => root_work_command_id !== denied);
      expect(reports).toHaveLength(3);
      expect(anchor.root_work_command_id).not.toBe(denied);
      expect(
        disallowed.every(({ status, receipt }) => status === 'accepted' && !receipt.sourceId),
      ).toBe(true);
      expect(
        allowed.every(
          ({ status, receipt }) =>
            status === 'applied' && receipt.runId === anchor.receipt.runId && receipt.sourceId,
        ),
      ).toBe(true);
      expect(f.requests).toHaveLength(5);
      const summary = f.requests
        .at(-1)!
        .messages.map(({ content }) => content)
        .join('\n');
      expect(summary.includes('Complete result C1')).toBe(denied !== 'work');
      expect(summary.includes('Complete result C2')).toBe(denied !== 'work');
      expect(summary.includes('Complete result C3')).toBe(denied !== 'next-work');
    } finally {
      await f.close();
    }
  });
}

test('an unknown linked child preserves the owner recovery fence for automatic summary', async () => {
  const f = await fixture(3, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
    splitAt: 2,
    reviseFirstAssignment: true,
    unknownChildren: [3],
    reuseDispatchAuthorization: true,
  });
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    await f.submit('next-work', 'Dispatch another batch');
    await f.runtime.waitForCommand('next-work', { timeoutMs: 5000 });
    f.childGates[0]!.release();
    f.childGates[1]!.release();
    await until(async () => {
      const reports = f.reports();
      return reports.length === 2 &&
        reports.every(({ receipt }) => receipt.reason === 'child_batch_pending')
        ? reports
        : null;
    });
    f.childGates[2]!.release();
    const reports = await until(async () => (f.reports().length === 3 ? f.reports() : null));
    const unknown = reports.find(
      ({ root_work_command_id }) => root_work_command_id === 'next-work',
    )!;
    expect(unknown).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'outcome_unknown' },
    });
    expect((await f.store.getExecution(JSON.parse(unknown.request_json).executionId))?.status).toBe(
      'outcome_unknown',
    );
    expect(
      reports
        .filter(({ root_work_command_id }) => root_work_command_id === 'work')
        .every(({ status, receipt }) => status === 'accepted' && !receipt.sourceId),
    ).toBe(true);
    expect((await f.store.getView('root')).runs).toHaveLength(2);
    expect(f.requests).toHaveLength(4);
    expect(f.policies()).toBe(0);
  } finally {
    await f.close();
  }
});

test('a granted grouped report preserves its own continuation across later user work', async () => {
  const f = await fixture(2, false, false, false, 0, {
    wake: 'after_parent_turn',
    batchStatus: true,
  });
  try {
    await f.submit();
    const initial = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const dispatchRunId = (initial.receipt as { runId: string }).runId;
    await f.submit('b', 'Independent B');
    await until(async () => f.requests[2] ?? null);
    for (const child of f.childGates) child.release();
    const queued = await until(async () => (f.reports().length === 2 ? f.reports() : null));
    expect(queued.map(({ status }) => status)).toEqual(['accepted', 'accepted']);
    expect(f.requests).toHaveLength(3);
    f.businessGate.release();
    await f.runtime.waitForCommand('b', { timeoutMs: 5000 });
    const anchor = await until(
      async () => f.reports().find(({ receipt }) => receipt.mode === 'idle_new_turn') ?? null,
    );
    await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
    expect(f.requests).toHaveLength(4);
    expect(
      f.requests[2]!.messages.some(({ content }) => content.includes('Complete result C')),
    ).toBe(false);
    expect(f.reports().map(({ receipt }) => receipt.runId)).toEqual([
      anchor.receipt.runId,
      anchor.receipt.runId,
    ]);
    const [displayed] = (await f.store.listMessages('root')).filter(
      ({ agentResult }) => agentResult,
    );
    expect(displayed?.agentResult).toMatchObject({
      parentRunId: dispatchRunId,
      completionBatch: [
        { name: 'Child C1', outcome: 'succeeded' },
        { name: 'Child C2', outcome: 'succeeded' },
      ],
    });
  } finally {
    await f.close();
  }
});

for (const idleWake of ['queue-only', 'denied'] as const) {
  test(`a grouped ${idleWake} report can still reach a later ordinary turn`, async () => {
    const f = await fixture(1, false, false, false, 0, {
      wake: 'after_parent_turn',
      batchStatus: true,
      idleWake,
    });
    try {
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      f.childGates[0]!.release();
      const denied = await until(async () => {
        const [report] = f.reports();
        return report?.receipt.reason ===
          (idleWake === 'denied' ? 'idle_authorization_denied' : 'idle_authorization_required')
          ? report
          : null;
      });
      expect(denied.status).toBe('accepted');
      expect(f.requests).toHaveLength(2);
      expect(f.policies()).toBe(idleWake === 'denied' ? 1 : 0);
      await f.submit('ordinary', 'Use any newly available report');
      const ordinary = await f.runtime.waitForCommand('ordinary', { timeoutMs: 5000 });
      const ordinaryRun = (ordinary.receipt as { runId: string }).runId;
      const [received] = f.reports();
      expect(received).toMatchObject({
        status: 'applied',
        receipt: { mode: 'active', runId: ordinaryRun },
      });
      expect(f.requests).toHaveLength(3);
      expect(
        f.requests[2]!.messages.some(({ sourceIds }) =>
          sourceIds?.includes(received!.receipt.sourceId!),
        ),
      ).toBe(true);
      expect((await f.store.listMessages('root')).some(({ agentResult }) => agentResult)).toBe(
        false,
      );
    } finally {
      await f.close();
    }
  });
}

test('individually delivered reports finish their own dispatch batches across user turns', async () => {
  const f = await fixture(3, false, false, false, 0, { wake: 'per_result', splitAt: 2 });
  try {
    await f.submit();
    const first = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    await f.submit('another', 'Dispatch another batch');
    const second = await f.runtime.waitForCommand('another', { timeoutMs: 5000 });
    const firstRunId = (first.receipt as { runId: string }).runId;
    const secondRunId = (second.receipt as { runId: string }).runId;
    expect(firstRunId).not.toBe(secondRunId);
    expect(f.requests).toHaveLength(4);
    for (const [index, child] of [0, 2, 1].entries()) {
      f.childGates[child]!.release();
      const report = await until(async () => f.reports()[index] ?? null);
      await f.runtime.waitForCommand(report.id, { timeoutMs: 5000 });
      expect(f.requests).toHaveLength(5 + index);
    }
    const reports = f.reports();
    expect(reports.map(({ receipt }) => receipt.agentCompletion)).toEqual([
      { dispatchRunId: firstRunId, remaining: 1 },
      { dispatchRunId: secondRunId, remaining: 0 },
      { dispatchRunId: firstRunId, remaining: 0 },
    ]);
    expect(reports.map(({ root_work_command_id }) => root_work_command_id)).toEqual([
      'work',
      'another',
      'work',
    ]);
    expect(
      (await f.store.listMessages('root')).flatMap(({ agentResult }) =>
        agentResult ? [agentResult.parentRunId] : [],
      ),
    ).toEqual([firstRunId, secondRunId, firstRunId]);
    const final = f.requests.at(-1)!;
    for (const report of reports)
      expect(
        final.messages.some(({ sourceIds }) => sourceIds?.includes(report.receipt.sourceId!)),
      ).toBe(true);
  } finally {
    await f.close();
  }
});

test('a continuation projects only siblings whose reports did not reach the original parent reply', async () => {
  const f = await fixture(3, false, true, false, 0, { wake: 'after_parent_turn' });
  try {
    await f.submit();
    await until(async () => (f.requests.length === 2 ? true : null));
    f.childGates[0]!.release();
    await until(async () => f.reports()[0] ?? null);
    f.reportGate.release();

    const original = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const parentRunId = (original.receipt as { runId: string }).runId;
    const [early] = f.reports();
    expect(early).toMatchObject({
      status: 'applied',
      receipt: { mode: 'active', runId: parentRunId },
    });
    const earlySource = early!.receipt.sourceId!;
    expect(earlySource).toBeString();
    const originalModel = await until(async () => {
      const run = await f.store.getRun(parentRunId);
      const model = f.requests.at(-1);
      return run?.status === 'completed' &&
        model?.messages.some(({ sourceIds }) => sourceIds?.includes(earlySource))
        ? model
        : null;
    });
    expect((await f.store.listMessages('root')).some(({ agentResult }) => agentResult)).toBe(false);

    f.childGates[1]!.release();
    await until(async () => {
      const [, second] = f.reports();
      return second?.receipt.reason === 'child_batch_pending' ? second : null;
    });
    expect(f.requests.at(-1)).toBe(originalModel);
    f.childGates[2]!.release();
    const reports = await until(async () => {
      const rows = f.reports();
      return rows.length === 3 && rows.every((row) => row.status === 'applied') ? rows : null;
    });
    const anchor = reports.find(({ receipt }) => receipt.mode === 'idle_new_turn')!;
    await f.runtime.waitForCommand(anchor.id, { timeoutMs: 5000 });
    expect(anchor.receipt.runId).not.toBe(parentRunId);
    for (const report of reports.slice(1)) {
      expect(report.receipt.runId).toBe(anchor.receipt.runId!);
      expect(
        originalModel.messages.some(({ sourceIds }) =>
          sourceIds?.includes(report.receipt.sourceId!),
        ),
      ).toBe(false);
    }
    // The exact calls were committed in the original response before parallel Tools
    // created their rows. Reverse just the physical Tool row order, not the calls or receipts.
    const orderDb = new Database(join(f.profile.dataRoot, f.profile.profile, 'core.db'));
    try {
      orderDb.exec('PRAGMA busy_timeout=5000');
      const evidence = orderDb
        .query(`SELECT tool.id, tool.rowid AS physical, call.key AS logical, child.title AS name
          FROM execution peer JOIN session child ON child.id=peer.child_session_id
          JOIN execution tool ON peer.parent_execution_id=tool.id
          JOIN execution model ON model.id=json_extract(tool.decision_source_json,'$.modelExecutionId')
          JOIN json_each(model.result_json,'$.toolCalls') call ON json_extract(call.value,'$.id')=tool.call_id
          WHERE peer.session_id='root' AND child.title IN ('Child C2','Child C3') ORDER BY call.key`)
        .all() as { id: string; physical: number; logical: number; name: string }[];
      expect(evidence.map(({ name, logical }) => [name, logical])).toEqual([
        ['Child C2', 1],
        ['Child C3', 2],
      ]);
      const [c2, c3] = evidence;
      if (c2!.physical < c3!.physical) {
        const change = orderDb.query('UPDATE execution SET rowid=? WHERE id=?');
        orderDb.transaction(() => {
          change.run(-1, c2!.id);
          change.run(c2!.physical, c3!.id);
          change.run(c3!.physical, c2!.id);
        })();
      }
    } finally {
      orderDb.close();
    }
    const displayed = (await f.store.listMessages('root')).filter(({ agentResult }) => agentResult);
    expect(displayed).toHaveLength(1);
    expect(displayed[0]).toMatchObject({
      id: anchor.receipt.sourceId,
      runId: anchor.receipt.runId,
    });
    expect(displayed[0]!.agentResult!.completionBatch?.map(({ name }) => name)).toEqual([
      'Child C2',
      'Child C3',
    ]);

    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    const cold = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect((await cold.listMessages('root')).filter(({ agentResult }) => agentResult)).toEqual(
        displayed,
      );
    } finally {
      await cold.close();
    }
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);

    // Keep the exact active adoption, but emulate a final decision without this Source.
    // This earlier result is never represented as received in a different Run.
    const writer = new Database(join(f.profile.dataRoot, f.profile.profile, 'core.db'));
    try {
      const record = writer
        .query('SELECT decision_source_json FROM execution WHERE id=?')
        .get(originalModel.requestId) as { decision_source_json: string };
      const decision = JSON.parse(record.decision_source_json) as { sourceIds: string[] };
      expect(decision.sourceIds).toContain(earlySource);
      writer.query('UPDATE execution SET decision_source_json=? WHERE id=?').run(
        JSON.stringify({
          ...decision,
          sourceIds: decision.sourceIds.filter((id) => id !== earlySource),
        }),
        originalModel.requestId,
      );
      const projected = (await f.store.listMessages('root')).find(
        ({ id }) => id === anchor.receipt.sourceId,
      )!;
      expect(projected.agentResult!.completionBatch?.map(({ name }) => name)).toEqual([
        'Child C2',
        'Child C3',
      ]);
    } finally {
      writer.close();
    }
  } finally {
    await f.close();
  }
});

test('cancelling the last child in an idle batch releases only its earlier successful report', async () => {
  const f = await fixture(2, false, false, false, 0, { wake: 'after_parent_turn' });
  try {
    await f.submit();
    const original = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const parentRunId = (original.receipt as { runId: string }).runId;
    const source = (await f.store.listExecutions('root')).find(
      (execution) => execution.kind === 'tool' && execution.callId === 'spawn-1',
    )!;
    const last = (await f.store.listExecutions('root')).find(
      (execution) => execution.childSessionId && execution.parentExecutionId === source.id,
    )!;
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1]!.tools.some((tool) => tool.id === 'wait_agent')).toBe(false);
    f.childGates[0]!.release();
    const early = await until(async () => {
      const [report] = f.reports();
      return report?.receipt.reason === 'child_batch_pending' ? report : null;
    });
    expect(early).toMatchObject({ status: 'accepted', receipt: { outcome: 'report_deferred' } });
    expect((await f.store.getView('root')).runs.map((run) => run.id)).toEqual([parentRunId]);
    expect(f.requests).toHaveLength(2);
    expect(f.policies()).toBe(0);

    const stop = await f.runtime.cancelExecution({
      ...f.base,
      sessionId: 'root',
      commandId: 'cancel-last-child',
      executionId: last.id,
    });
    expect(stop.receipt).toMatchObject({ outcome: 'cancel_requested' });
    f.childGates[1]!.release();
    const continued = await f.runtime.waitForCommand(early.id, { timeoutMs: 5000 });
    expect((await f.store.getExecution(last.id))?.status).toBe('cancelled');
    expect(continued).toMatchObject({ status: 'applied', receipt: { mode: 'idle_new_turn' } });
    expect(f.requests).toHaveLength(3);
    expect(f.policies()).toBe(1);
    const report = f.reports().find((row) => row.id === early.id)!;
    expect(
      f.requests[2]!.messages.filter((message) =>
        message.sourceIds?.includes(report.receipt.sourceId!),
      ),
    ).toHaveLength(1);
    expect(f.reports()).toMatchObject([
      { id: early.id, status: 'applied' },
      { status: 'rejected', receipt: { outcome: 'suppressed', reason: 'cancelled' } },
    ]);
    expect(
      (await f.store.listMessages('root')).filter(({ agentResult }) => agentResult),
    ).toMatchObject([
      {
        id: report.receipt.sourceId,
        agentResult: {
          executionId: JSON.parse(early.request_json).executionId,
          outcome: 'succeeded',
        },
      },
    ]);
    expect(
      (await f.store.listMessages('root')).find(({ id }) => id === report.receipt.sourceId)
        ?.agentResult?.completionBatch,
    ).toBeUndefined();
    expect((await f.store.getView('root')).runs.map((run) => run.id)).toEqual([
      parentRunId,
      report.receipt.runId!,
    ]);
  } finally {
    await f.close();
  }
});

test('a later C2 completion joins the active C1 report Run with a separate Source and durable ack', async () => {
  const f = await fixture(2, true);
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    f.childGates[0]!.release();
    await until(async () => (f.requests.length === 3 ? true : null));
    const first = f.reports().find((row) => row.status === 'applied')!;
    f.childGates[1]!.release();
    await until(async () => (f.reports().length === 2 ? true : null));
    f.reportGate.release();
    const all = await until(async () => {
      const reports = f.reports();
      return reports.length === 2 && reports.every((row) => row.status === 'applied')
        ? reports
        : null;
    });
    await f.runtime.waitForCommand(first.id, { timeoutMs: 5000 });
    expect(new Set(all.map((row) => row.receipt.runId)).size).toBe(1);
    expect(all.map((row) => row.receipt.mode).sort()).toEqual(['active', 'idle_new_turn']);
    expect(new Set(all.map((row) => row.receipt.sourceId)).size).toBe(2);
    for (const report of all)
      expect(
        f.requests.some((request) =>
          request.messages.some((message) => message.sourceIds?.includes(report.receipt.sourceId!)),
        ),
      ).toBe(true);
    expect(
      f.db
        .query(
          "SELECT COUNT(*) AS count FROM run WHERE session_id='root' AND origin_command_id IN(SELECT id FROM command WHERE kind='job.report')",
        )
        .get(),
    ).toMatchObject({ count: 1 });
  } finally {
    await f.close();
  }
});
