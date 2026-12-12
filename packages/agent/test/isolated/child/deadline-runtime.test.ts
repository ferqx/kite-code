import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelAdapter, type ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import type { OperationRef, ToolDefinition } from '../../../src/extensions';
import { childDeadlineMessage, isChildDeadlineMessage } from '../../../src/run-budget-context';
import { openSqliteStore } from '../../../src/sqlite';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
async function fact<T>(read: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('deadline_fact_missing');
    await Bun.sleep(5);
  }
}
async function fixture(remainingMs: number, child: ModelAdapter, effect?: ToolDefinition) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-child-deadline-'))),
    profile = { dataRoot: join(root, 'data'), profile: 'new' };
  const store = await openSqliteStore(profile),
    db = new Database(join(profile.dataRoot, 'new', 'core.db'));
  // The private deadline writer competes with the real Worker; use its native busy handler.
  db.run('PRAGMA busy_timeout=1000');
  const activate = store.activateChildRun.bind(store);
  store.activateChildRun = async (input) => {
    const actual = await activate(input);
    expect(actual.run.deadlineAt! - actual.run.createdAt).toBe(1800000);
    // Only this private fixture changes persisted activation and its exact fixed-duration deadline.
    // There is no public/configurable production short deadline.
    const deadlineAt = Date.now() + remainingMs;
    db.query('UPDATE run SET started_at=?,deadline_at=? WHERE id=?').run(
      deadlineAt - 1800000,
      deadlineAt,
      actual.run.id,
    );
    return { ...actual, run: (await store.getRun(actual.run.id))! };
  };
  let ref: OperationRef | undefined;
  const parent = createFixedModel([
    [
      { type: 'tool_call', id: 'delegate', name: 'fixture.delegate', arguments: '{}' },
      { ...finish, type: 'finish', reason: 'tool_calls' } as ModelEvent,
    ],
    [finish],
  ]);
  const runtime = createRuntime({
    store,
    model: parent,
    modelId: 'parent',
    modelConcurrency: 1,
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'full' };
      },
    },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.delegate',
            version: '1',
            description: 'Detached bounded child',
            inputSchema: { type: 'object' },
            async execute(_input, context) {
              ref = await context.operations.ensure({
                key: 'child',
                cancellation: 'detached',
                request: {
                  kind: 'agent',
                  configurationId: 'child',
                  input: { content: 'actual deadline' },
                },
              });
              return { outcome: 'succeeded', content: 'child created' };
            },
          },
          ...(effect ? [effect] : []),
        ],
      },
    ],
    childConfigurations: [
      {
        id: 'child',
        version: '1',
        model: child,
        modelId: 'child',
        toolIds: effect ? [effect.id] : [],
        snapshot: {},
      },
    ],
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'w',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    sessionId: 's',
    workspaceId: 'w',
    commandId: 'create',
    subjectId: 'owner',
    title: 's',
  });
  return {
    store,
    runtime,
    expectedStoreId,
    get ref() {
      return ref;
    },
    submit: () =>
      runtime.submitCommand({
        expectedStoreId,
        sessionId: 's',
        commandId: 'work',
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'delegate' },
      }),
    async close() {
      await runtime.close();
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('bounded child deadline guidance derives from an exact Run and rejects lookalike data', () => {
  const now = Date.parse('2026-12-10T01:00:00Z');
  const deadline = now + 60_000;
  const message = childDeadlineMessage('child', deadline, now)!;
  expect(message.content).toContain('2026-12-10T01:01:00.000Z (~60s remaining');
  expect(isChildDeadlineMessage(message, 'child', deadline)).toBe(true);
  expect(
    isChildDeadlineMessage({ role: 'user', content: message.content }, 'child', deadline),
  ).toBe(false);
  expect(isChildDeadlineMessage(message, 'other', deadline)).toBe(false);
  expect(isChildDeadlineMessage(message, 'child', deadline + 1000)).toBe(false);
  expect(childDeadlineMessage('root', null, now)).toBeUndefined();
  expect(childDeadlineMessage('child', now, now)).toBeUndefined();
  expect(childDeadlineMessage('child', now + 300_001, now)).toBeUndefined();
});

test('fresh Model requests receive the host deadline only for a child near its limit', async () => {
  for (const remainingMs of [60_000, 600_000]) {
    const child = createFixedModel([[{ type: 'text_delta', text: 'Child result' }, finish]]);
    const f = await fixture(remainingMs, child);
    try {
      await f.submit();
      await f.runtime.waitForCommand('work');
      const ref = await fact(async () => f.ref);
      const request = await fact(async () => child.requests[0]);
      const run = (await f.store.getView(ref.childSessionId!)).runs[0]!;
      const messages = request.messages.filter(({ content }) =>
        content.includes('Child Run hard deadline:'),
      );
      expect(messages).toHaveLength(remainingMs < 300_000 ? 1 : 0);
      if (messages.length) {
        expect(isChildDeadlineMessage(messages[0], run.id, run.deadlineAt)).toBe(true);
        expect(request.messages.at(-1)).toEqual(messages[0]);
      }
    } finally {
      await f.close();
    }
  }
});

test('persisted expired child deadline prevents its first actual Model while the root Run remains unlimited', async () => {
  const child = createFixedModel([[finish]]),
    f = await fixture(-1, child);
  try {
    await f.submit();
    await f.runtime.waitForCommand('work');
    const ref = await fact(async () => f.ref);
    const run = await fact(async () => {
      const value = (await f.store.getView(ref.childSessionId!)).runs[0];
      return value && !value.isActive ? value : undefined;
    });
    expect(child.requests).toHaveLength(0);
    expect(run.status).toBe('cancelled');
    expect(run.reason).toBe('child_deadline_exceeded');
    expect((await f.store.getView('s')).runs[0]!.deadlineAt).toBeNull();
    expect((await f.store.getView('s')).runs[0]!.status).toBe('completed');
    expect(await f.store.getCommand(`deadline-${run.id}`)).not.toBeNull();
  } finally {
    await f.close();
  }
});

test('the deadline aborts the child Model while a held cancellation write still fences Run settlement', async () => {
  let calls = 0,
    aborts = 0;
  const child: ModelAdapter = {
    async *stream(_request, { signal }) {
      calls++;
      yield { type: 'text_delta', text: 'persisted deadline partial' };
      await new Promise<void>((resolve) => {
        const abort = () => {
          aborts++;
          resolve();
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
      signal.throwIfAborted();
      yield finish;
    },
  };
  const f = await fixture(1500, child);
  let cancellationWaiting = false;
  let releaseCancellation!: () => void;
  const hold = new Promise<void>((resolve) => {
    releaseCancellation = resolve;
  });
  const cancelWork = f.store.cancelWork.bind(f.store);
  f.store.cancelWork = async (input) => {
    if (input.commandId.startsWith('deadline-')) {
      cancellationWaiting = true;
      await hold;
    }
    return cancelWork(input);
  };
  try {
    await f.submit();
    await f.runtime.waitForCommand('work');
    const ref = await fact(async () => f.ref);
    await fact(async () => (cancellationWaiting ? true : undefined));
    expect(calls).toBe(1);
    expect(aborts).toBe(1);
    const unsettled = (await f.store.getView(ref.childSessionId!)).runs[0]!;
    expect(unsettled.isActive).toBe(true);
    expect(await f.store.getCommand(`deadline-${unsettled.id}`)).toBeNull();
    releaseCancellation();
    const run = await fact(async () => {
      const value = (await f.store.getView(ref.childSessionId!)).runs[0];
      return value && !value.isActive ? value : undefined;
    });
    expect(calls).toBe(1);
    expect(aborts).toBe(1);
    expect(run.status).toBe('cancelled');
    expect(run.reason).toBe('child_deadline_exceeded');
    expect(await f.store.getCommand(`deadline-${run.id}`)).not.toBeNull();
    expect(
      (await f.store.listMessages(ref.childSessionId!)).some(
        (m) => m.status === 'incomplete' && m.content === 'persisted deadline partial',
      ),
    ).toBe(true);
    expect((await f.store.getView('s')).runs[0]!.status).toBe('completed');
    // The child Run finishes before its parent carrier's separate terminal transaction.
    // Establish that exact settlement boundary before checking that views stay read-only.
    const carrier = await fact(async () => {
      const value = await f.store.getExecution(ref.executionId!);
      return value?.status === 'cancelled' ? value : undefined;
    });
    expect(carrier.status).toBe('cancelled');
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    await f.runtime.getView(ref.childSessionId!);
    await f.runtime.getView(ref.childSessionId!);
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect(calls).toBe(1);
  } finally {
    releaseCancellation();
    await f.close();
  }
});

test('deadline signal stops the exact attached in-flight Tool without fabricating its externally unknown outcome or replaying a next Model', async () => {
  let starts = 0,
    stops = 0;
  const child = createFixedModel([
    [
      { type: 'tool_call', id: 'effect', name: 'fixture.effect', arguments: '{}' },
      { ...finish, type: 'finish', reason: 'tool_calls' } as ModelEvent,
    ],
    [finish],
  ]);
  const effect: ToolDefinition = {
    id: 'fixture.effect',
    version: '1',
    description: 'Harmless ledger with an unconfirmed external fact',
    inputSchema: { type: 'object' },
    async execute(_input, { signal }) {
      starts++;
      await new Promise<void>((resolve) => {
        const abort = () => {
          stops++;
          resolve();
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
      return { outcome: 'outcome_unknown', content: 'unconfirmed effect after deadline' };
    },
  };
  const f = await fixture(500, child, effect);
  try {
    await f.submit();
    await f.runtime.waitForCommand('work');
    const ref = await fact(async () => f.ref);
    const run = await fact(async () => {
      const value = (await f.store.getView(ref.childSessionId!)).runs[0];
      return value && !value.isActive ? value : undefined;
    });
    expect(run.status).toBe('cancelled');
    expect(run.reason).toBe('child_deadline_exceeded');
    expect(starts).toBe(1);
    expect(stops).toBe(1);
    expect(child.requests).toHaveLength(1);
    const tool = (await f.store.listExecutions(ref.childSessionId!)).find(
      (value) => value.kind === 'tool',
    )!;
    expect(tool.status).toBe('outcome_unknown');
    expect(tool.result).toMatchObject({ content: 'unconfirmed effect after deadline' });
    await f.runtime.getView(ref.childSessionId!);
    await f.runtime.getView(ref.childSessionId!);
    expect(starts).toBe(1);
    expect(child.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});
