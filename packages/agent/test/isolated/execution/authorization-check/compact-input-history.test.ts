import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { openSqliteStore } from '../../../../src/sqlite';
import { constants, Database } from '../../../../src/storage/sqlite/driver';
import { eventually, finish, fixture } from './fixture';

const prefix = 'review thought';
const decision = '{"decision":"approve_once","reason":"exact operation"}';

async function capture(compact: boolean) {
  const gate = Promise.withResolvers<void>();
  const f = await fixture(
    {
      async *stream() {
        yield { type: 'reasoning_delta', text: prefix };
        for (let i = 0; i < 5; i++)
          yield {
            type: 'usage',
            usage: { inputTokens: 170, outputTokens: 2 + i, totalTokens: 172 + i },
          };
        await gate.promise;
        yield { type: 'text_delta', text: decision };
        yield finish;
      },
    },
    undefined,
    {},
    compact ? { compactDesktopHistory: true } : {},
  );
  const scope = { storeId: f.expectedStoreId, sessionId: 's', subjectId: 'owner' };
  const events = async (store = f.store) => {
    const { upperCursor } = await store.openTrajectory(scope);
    const page = await store.readTrajectoryEvents({ ...scope, afterCursor: '0', upperCursor });
    expect(page.exhausted).toBe(true);
    return page.events;
  };
  try {
    const { check, partials } = await eventually(async () => {
      const check = (await f.store.listExecutions('s')).find(
        (record) => record.kind === 'model' && record.runId === null,
      );
      if (!check) return null;
      const partials = (await events()).filter(
        (event) =>
          event.executionId === check.id && event.sourceEventType === 'authorization.check.partial',
      );
      return partials.length >= 6 ? { check, partials } : null;
    });
    expect(check.status).toBe('running');
    expect(check.result).toMatchObject({ reviewAttempts: [{ status: 'running' }] });
    expect(f.effects()).toBe(0);
    const live = await f.store.getChanges({ after: '0', limit: 128 });
    expect(
      live.events
        .filter((event) => event.type === 'authorization.check.partial')
        .map((event) => event.cursor),
    ).toEqual(partials.map((event) => event.sequence));
    for (const checkpoint of partials) {
      expect(checkpoint.evidenceRefs.some((evidence) => evidence.kind === 'model_input')).toBe(
        !compact,
      );
      expect(checkpoint.evidenceRefs.some((evidence) => evidence.kind === 'model_output')).toBe(
        true,
      );
    }
    const partial = partials.at(-1)!;
    const inputEvent = (await events()).find(
      (event) =>
        event.executionId === check.id &&
        event.sourceEventType !== 'authorization.check.partial' &&
        event.evidenceRefs.some((ref) => ref.kind === 'model_input'),
    )!;
    const inputRef = inputEvent.evidenceRefs.find((evidence) => evidence.kind === 'model_input')!;
    const upperCursor = (await f.store.openTrajectory(scope)).upperCursor;
    const dispatchInput = await f.store.readTrajectoryBinding({
      ...scope,
      eventId: inputEvent.eventId,
      evidenceId: inputRef.evidenceId,
      contentVersion: inputRef.contentVersion,
      atCursor: inputEvent.sequence,
      upperCursor,
    });
    expect(dispatchInput.binding.kind).toBe('model_input');
    const ref = partial.evidenceRefs.find((evidence) => evidence.kind === 'model_output')!;
    expect(ref.availability).toBe('partial');
    const evidenceInput = {
      ...scope,
      eventId: partial.eventId,
      evidenceId: ref.evidenceId,
      contentVersion: ref.contentVersion,
      atCursor: partial.sequence,
      upperCursor,
    };
    const original = await f.store.readTrajectoryBinding(evidenceInput);
    expect(original.binding).toMatchObject({
      kind: 'model_output',
      value: { output: { reviewAttempts: [{ status: 'running' }] } },
    });
    const bytesDB = new Database(
      join(f.storeProfile.dataRoot, f.storeProfile.profile, 'core.db'),
      constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_NOFOLLOW,
    );
    let bytes: number;
    try {
      const row = bytesDB
        .query<{ bytes: number }, []>(
          "SELECT SUM(length(CAST(trajectory_fact_json AS BLOB))) AS bytes FROM recorded_event WHERE type='authorization.check.partial'",
        )
        .get()!;
      bytes = Number(row.bytes);
    } finally {
      bytesDB.close();
    }
    gate.resolve();
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(1);
    const final = (await events())
      .filter(
        (event) => event.executionId === check.id && event.sourceEventType === 'execution.finished',
      )
      .at(-1)!;
    expect(final.recordedStatus).toBe('succeeded');
    expect(final.evidenceRefs.map((entry) => entry.kind)).toEqual(['model_input', 'model_output']);
    expect((await f.store.getExecution(check.id))?.result).toMatchObject({ content: decision });
    const receipt = await f.store.getCommand(check.originCommandId);
    expect(receipt).toMatchObject({ kind: 'authorization.check', status: 'applied' });
    expect((await f.runtime.listMessages('s')).some((message) => message.role === 'user')).toBe(
      true,
    );
    await f.runtime.close();
    const reopened = await openSqliteStore({
      ...f.storeProfile,
      ...(compact ? {} : { compactApprovalInputHistory: true }),
    });
    try {
      expect(await reopened.getCommand(check.originCommandId)).toEqual(receipt);
      expect(await reopened.readTrajectoryBinding(evidenceInput)).toEqual(original);
      expect((await events(reopened)).find((event) => event.eventId === partial.eventId)).toEqual(
        partial,
      );
    } finally {
      await reopened.close();
    }
    return bytes;
  } finally {
    gate.resolve();
    await f.close();
  }
}

test('formal approval input history omits repeated input only, including across cold reopen', async () => {
  const full = await capture(false);
  const compact = await capture(true);
  expect(compact).toBeLessThan(full * 0.8);
  console.log(JSON.stringify({ fullBytes: full, compactBytes: compact }));
}, 20_000);

test('lean desktop review waits for approval and retains the decision after cold reopen', async () => {
  const gate = Promise.withResolvers<void>();
  const f = await fixture(
    {
      async *stream() {
        yield { type: 'reasoning_delta', text: prefix };
        await gate.promise;
        yield { type: 'text_delta', text: decision };
        yield finish;
      },
    },
    undefined,
    {},
    { compactDesktopHistory: true, leanHistory: true },
  );
  try {
    const check = await eventually(async () => {
      const events = await f.store.getChanges({ after: '0', limit: 128 });
      if (!events.events.some((e) => e.type === 'authorization.check.partial')) return null;
      return (
        (await f.store.listExecutions('s')).find((e) => e.kind === 'model' && e.runId === null) ??
        null
      );
    });
    expect(f.effects()).toBe(0);
    gate.resolve();
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(1);
    await f.runtime.close();
    const cold = await openSqliteStore({ ...f.storeProfile, mode: 'readonly' });
    try {
      expect(await cold.getCommand(check.originCommandId)).toMatchObject({
        kind: 'authorization.check',
        status: 'applied',
      });
      expect((await cold.getExecution(check.id))?.result).toMatchObject({ content: decision });
    } finally {
      await cold.close();
    }
  } finally {
    gate.resolve();
    await f.close();
  }
}, 15000);
