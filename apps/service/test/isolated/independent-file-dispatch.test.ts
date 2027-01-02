import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { InteractionRecord } from '@kite-ai/agent/storage';
import { routeId } from '../../src/user-configuration';
import { type Call, fixture, type Paths } from './full-external-files.fixture';

type Files = Awaited<ReturnType<typeof fixture>>;
type Mode = 'accept_edits' | 'auto';
type Pair =
  | 'external-read'
  | 'new-parents'
  | 'workspace-write'
  | 'workspace-new-parents'
  | 'existing-parent';
const path = (p: Paths, pair: Pair, name: 'a' | 'b') =>
  pair.startsWith('workspace-') && name === 'b'
    ? join(p.workspace, ...(pair === 'workspace-new-parents' ? ['nested', 'new'] : []), 'b.txt')
    : join(p.root, 'external', ...(pair === 'new-parents' ? [name, 'new'] : []), `${name}.txt`);
const contents = (name: 'a' | 'b') => `DISTINCT_RECORD_${name}_752\n`;
const callId = (i: number) => `call-root-0-${i}`;
const writeFile = (file: string, content: string): Call => ({
  name: 'write_file',
  input: { path: file, content },
});
const readFile = (file: string): Call => ({ name: 'read_file', input: { path: file } });
const authority = (f: Files) => ({
  expectedStoreId: f.storeId,
  subjectId: 'owner',
  sessionId: 's',
});
const tools = async (f: Files) =>
  (await f.store.listExecutions('s'))
    .filter((row) => row.kind === 'tool')
    .sort((a, b) => a.callId.localeCompare(b.callId));
const pending = async (f: Files) =>
  (
    await f.runtime.listInteractions({
      expectedStoreId: f.storeId,
      sessionId: 's',
      state: 'pending',
    })
  ).interactions;
async function until(f: Files, description: string, ready: () => Promise<boolean>) {
  const deadline = Date.now() + 7000;
  while (!(await ready())) {
    if (Date.now() >= deadline) {
      const state = (await tools(f)).map((row) => ({
        id: row.callId,
        status: row.status,
        review: row.authorization?.check?.decision,
        accepted: row.authorization?.human?.acceptedDecisionRevision,
        dispatched: row.authorization?.dispatched,
      }));
      throw Error(`${description}: ${JSON.stringify(state)}`);
    }
    await Bun.sleep(10);
  }
}
async function start(f: Files, commandId = 'work') {
  await f.runtime.submitCommand({
    ...authority(f),
    commandId,
    request: {
      kind: 'run.start',
      modelId: routeId('local', 'fixed'),
      content:
        commandId === 'work'
          ? 'Process only the synthetic targets in this test.'
          : 'Report the saved outcomes. Do not repeat any operation.',
    },
  });
}
async function cardFor(f: Files, index: number) {
  const execution = (await tools(f)).find((row) => row.callId === callId(index));
  const card = (await pending(f)).find((entry) => entry.executionId === execution?.id);
  if (!card || !execution) throw Error(`missing pending approval for ${callId(index)}`);
  expect(card).toMatchObject({
    state: 'pending',
    executionId: execution.id,
    sessionId: 's',
    runId: execution.runId,
    definitionId: execution.definitionId,
    revision: '1',
  });
  return card;
}
async function approve(f: Files, card: InteractionRecord) {
  const result = await f.runtime.answerInteraction({
    expectedStoreId: f.storeId,
    subjectId: 'owner',
    commandId: `answer-${card.id}`,
    presentationSessionId: card.presentationSessionId,
    interactionId: card.id,
    expectedRevision: card.revision,
    answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
  });
  expect(result.receipt).toMatchObject({
    outcome: 'answer_saved',
    interactionId: card.id,
    cancelled: false,
  });
}
async function receipts(
  f: Files,
  order: number[],
  status: 'completed' | 'cancelled' = 'completed',
) {
  const rows = await tools(f);
  expect((await f.store.getRun(rows[0]!.runId!))?.status).toBe(status);
  expect(rows.map((row) => row.callId)).toEqual(order.map((_, i) => callId(i)));
  const messages = (await f.store.listMessages('s')).filter((message) => message.role === 'tool');
  expect(messages.map((message) => message.toolCallId)).toEqual(order.map(callId));
  for (const [i, row] of rows.entries())
    expect(messages.find((m) => m.toolCallId === callId(i))).toMatchObject({
      status: 'complete',
      sourceIds: [row.id],
      runId: row.runId,
    });
  expect(f.requests).toHaveLength(2);
  const next = f.requests[1]!.messages.filter((message) => message.role === 'tool');
  expect(next.map((item) => (item as typeof item & { tool_call_id: string }).tool_call_id)).toEqual(
    rows.map((row) => row.callId),
  );
  return next;
}

async function exercisePair(mode: Mode, pair: Pair) {
  const read = pair === 'external-read';
  const exempt = pair.startsWith('workspace-');
  const reviews: string[] = [];
  const a = Promise.withResolvers<void>();
  const b = Promise.withResolvers<void>();
  const names = ['a', 'b'] as const;
  const f = await fixture({
    mode,
    actionHistory: true,
    decision: 'approve',
    program: (_body, step, _actor, p) =>
      step === 0
        ? names.map((name) =>
            read ? readFile(path(p, pair, name)) : writeFile(path(p, pair, name), contents(name)),
          )
        : null,
    async beforeReview(body, p) {
      const file = JSON.parse(body.messages.at(-1)!.content).toolArguments.path;
      reviews.push(file);
      await (file === path(p, pair, 'a') ? a.promise : b.promise);
    },
  });
  try {
    mkdirSync(join(f.root, 'external'));
    const first = path(f, pair, 'a'),
      second = path(f, pair, 'b');
    if (read) for (const name of names) writeFileSync(path(f, pair, name), contents(name));
    await start(f);
    const count = exempt ? 1 : 2;
    await until(
      f,
      'original decisions missing',
      async () => (mode === 'auto' ? reviews.length : (await pending(f)).length) >= count,
    );
    const cards = await pending(f);
    const rows = await tools(f);
    const head = rows.find((row) => row.callId === callId(0))!;
    const later = rows.find((row) => row.callId === callId(1));
    expect(head.status).toBe('planned');
    const headCard = cards.find((card) => card.executionId === head.id);
    if (mode === 'auto') {
      expect(cards).toEqual([]);
      expect(reviews.slice().sort()).toEqual((exempt ? [first] : [first, second]).sort());
      b.resolve();
    } else {
      expect(cards).toHaveLength(count);
      expect(headCard?.state).toBe('pending');
      if (!exempt) {
        const next = cards.find((card) => card.executionId === later?.id)!;
        expect(next.state).toBe('pending');
        await approve(f, next);
      }
    }
    await until(f, 'B must settle while A is held', async () =>
      (await tools(f)).some((row) => row.callId === callId(1) && row.status === 'succeeded'),
    );
    const [held, done] = await tools(f);
    expect(held).toMatchObject({
      id: head.id,
      status: 'planned',
      authorization: { dispatched: false },
    });
    expect(done).toMatchObject({
      callId: callId(1),
      status: 'succeeded',
      authorization: { dispatched: true },
    });
    expect(f.requests).toHaveLength(1);
    const visible = (await f.runtime.listMessages('s')).filter((row) => row.role === 'tool');
    expect(visible).toHaveLength(1);
    expect(visible[0]).toMatchObject({
      sourceIds: [done!.id],
      toolCallId: callId(1),
      status: 'complete',
    });
    if (exempt) {
      expect(done?.authorization?.check).toBeUndefined();
      expect(done?.authorization?.human).toBeUndefined();
    }
    if (mode === 'accept_edits') {
      expect((await pending(f)).map((card) => card.id)).toEqual([headCard!.id]);
      if (!exempt)
        expect(done?.authorization?.human).toMatchObject({
          accepted: true,
          acceptedDecisionRevision: '2',
          decision: 'approve',
          optionId: 'once',
        });
    } else if (!exempt) expect(done?.authorization?.check?.decision).toBe('approve_once');
    if (read) {
      const privateText = contents('a').trim();
      expect(JSON.stringify([f.requests, f.reviewInputs, cards])).not.toContain(privateText);
      const db = new Database(f.databasePath, { readonly: true });
      try {
        expect(db.serialize().includes(Buffer.from(privateText))).toBe(false);
      } finally {
        db.close();
      }
      expect(visible[0]!.content).toContain(contents('b').trim());
      expect(visible[0]!.content).not.toContain(contents('a').trim());
      expect(JSON.stringify(done?.result)).toContain(contents('b').trim());
      expect(JSON.stringify(held?.result)).not.toContain(contents('a').trim());
    } else {
      expect(existsSync(first)).toBe(false);
      if (pair === 'new-parents') expect(existsSync(join(f.root, 'external', 'a'))).toBe(false);
    }
    expect(readFileSync(second, 'utf8')).toBe(contents('b'));
    if (mode === 'auto') a.resolve();
    else await approve(f, headCard!);
    await f.runtime.waitForCommand('work', { timeoutMs: 10000 });
    expect((await tools(f)).map((row) => row.status)).toEqual(['succeeded', 'succeeded']);
    expect(await pending(f)).toEqual([]);
    expect(f.reviewRequests()).toBe(mode === 'auto' ? count : 0);
    const next = await receipts(f, [1, 0]);
    for (const [i, name] of names.entries()) {
      expect(readFileSync(path(f, pair, name), 'utf8')).toBe(contents(name));
      if (read) expect(next[i]!.content).toContain(contents(name).trim());
    }
  } finally {
    a.resolve();
    b.resolve();
    await f.close();
  }
}
for (const mode of ['accept_edits', 'auto'] as const)
  for (const pair of [
    'existing-parent',
    'external-read',
    'new-parents',
    'workspace-write',
    'workspace-new-parents',
  ] as const)
    test(
      `independent file dispatch completes B while A waits: ${mode} ${pair}`,
      () => exercisePair(mode, pair),
      30000,
    );

for (const scenario of ['external', 'workspace', 'reverse'] as const)
  test(`independent write and grouped edits keep separate approval boundaries: ${scenario}`, async () => {
    const reverse = scenario === 'reverse';
    const workspace = scenario === 'workspace';
    const dest = (p: Paths) => join(workspace ? p.workspace : p.root, 'b.txt');
    const f = await fixture({
      mode: 'accept_edits',
      program: (_, step, _actor, p) => {
        if (step === 0) return [readFile(p.target)];
        if (step !== 1) return null;
        const edits = ['a', 'b'].map((key) => ({
          name: 'edit_file',
          input: { path: p.target, old_string: `${key} = 1`, new_string: `${key} = 2` },
        }));
        const write = writeFile(dest(p), contents('b'));
        return reverse ? [write, ...edits] : [...edits, write, readFile(p.target)];
      },
    });
    try {
      const original = 'a = 1\nb = 1\n';
      mkdirSync(join(f.target, '..'), { recursive: true });
      writeFileSync(f.target, original);
      await start(f);
      await until(f, 'initial read', async () => (await pending(f)).length === 1);
      await approve(f, await cardFor(f, 0));
      await until(f, 'grouped edits must have one independent card', async () => {
        const cards = await pending(f);
        return (
          cards.some((c) => c.definitionId === 'files.edit') &&
          (workspace || cards.some((c) => c.definitionId === 'files.write'))
        );
      });
      const cards = await pending(f);
      expect(cards).toHaveLength(workspace ? 1 : 2);
      const batch = cards.find((c) => c.definitionId === 'files.edit')!;
      const write = cards.find((c) => c.definitionId === 'files.write');
      expect(batch.request).toMatchObject({
        fileEditBatch: { members: [{ find: 'a = 1' }, { find: 'b = 1' }] },
      });
      if (reverse) await approve(f, batch);
      else if (write) await approve(f, write);
      await until(f, 'independent work must settle while the other card waits', async () => {
        const rows = (await tools(f)).filter(
          (e) => e.definitionId === (reverse ? 'files.edit' : 'files.write'),
        );
        return rows.length === (reverse ? 2 : 1) && rows.every((e) => e.status === 'succeeded');
      });
      expect(await pending(f)).toEqual([reverse ? write! : batch]);
      expect(f.requests).toHaveLength(2);
      const edited = 'a = 2\nb = 2\n';
      expect(readFileSync(f.target, 'utf8')).toBe(reverse ? edited : original);
      expect(existsSync(dest(f))).toBe(!reverse);
      const early = reverse ? f.target : dest(f);
      const before = statSync(early, { bigint: true });
      if (reverse) await approve(f, write!);
      else {
        expect((await tools(f)).filter((e) => e.definitionId === 'files.read')).toHaveLength(1);
        if (workspace) await approve(f, batch);
        else
          await f.runtime.answerInteraction({
            ...authority(f),
            commandId: 'reject-batch',
            presentationSessionId: batch.presentationSessionId,
            interactionId: batch.id,
            expectedRevision: batch.revision,
            answer: { kind: 'approval', decision: 'deny' },
          });
        if (workspace) {
          await until(f, 'same-path read after grouped settlement', async () =>
            (await pending(f)).some((c) => c.definitionId === 'files.read'),
          );
          await approve(f, (await pending(f))[0]!);
        }
      }
      await f.runtime.waitForCommand('work', { timeoutMs: 10000 });
      const after = statSync(early, { bigint: true });
      expect([after.ino, after.ctimeNs]).toEqual([before.ino, before.ctimeNs]);
      const rows = await tools(f);
      const denied = scenario === 'external';
      const edits = rows.filter((e) => e.definitionId === 'files.edit');
      expect(edits.map((e) => e.status)).toEqual(Array(2).fill(denied ? 'failed' : 'succeeded'));
      expect(edits.filter((e) => e.authorization?.dispatched)).toHaveLength(denied ? 0 : 1);
      const writes = rows.filter((e) => e.definitionId === 'files.write');
      expect(writes).toMatchObject([{ status: 'succeeded', attempt: 1 }]);
      if (workspace) expect(writes[0]!.authorization?.human).toBeUndefined();
      else expect(writes[0]!.authorization?.human?.accepted).toBe(true);
      expect(readFileSync(dest(f), 'utf8')).toBe(contents('b'));
      expect(readFileSync(f.target, 'utf8')).toBe(denied ? original : edited);
      expect(await pending(f)).toEqual([]);
      const history = (await f.store.listMessages('s')).filter((m) => m.role === 'tool');
      // Storage follows settlement order. The next Model must still see declaration order.
      const order = reverse ? [0, 2, 3, 1] : [0, 3, 1, 2, 4];
      expect(history.map((m) => m.toolCallId)).toEqual(order.map((i) => rows[i]!.callId));
      if (denied) {
        expect((await f.store.getView('s')).runs[0]).toMatchObject({
          status: 'cancelled',
          reason: 'approval_denied',
        });
        expect(f.requests).toHaveLength(2);
        expect(rows.at(-1)).toMatchObject({
          status: 'cancelled',
          authorization: { dispatched: false },
        });
        return;
      }
      const next = f.requests[2]!.messages.filter((m) => m.role === 'tool');
      expect(next).toMatchObject(rows.map((row) => ({ tool_call_id: row.callId })));
      if (!reverse) expect(next.at(-1)!.content).toContain('a = 2');
    } finally {
      await f.close();
    }
  }, 30000);

async function duringMutationWait(f: Files, change: () => Promise<void> | void) {
  let id: string;
  try {
    await start(f);
    await until(f, 'mutation must reach final authorization', async () => f.waitingForRecheck());
    const original = (await tools(f)).find((e) => e.definitionId !== 'files.read');
    expect(original).toMatchObject({ status: 'planned', authorization: { dispatched: false } });
    id = original!.id;
    await change();
  } finally {
    f.releaseRecheck();
  }
  await f.runtime.waitForCommand('work', { timeoutMs: 10000 });
  return id;
}

async function switchToFull(f: Files) {
  const scope = authority(f);
  const previous = await f.management.readMode(scope);
  await f.management.setMode({
    ...scope,
    commandId: 'switch',
    mode: 'full',
    makeDefault: false,
    ifRevision: previous.revision,
    ifDefaultRevision: previous.defaultRevision,
  });
}

for (const mode of ['auto', 'accept_edits'] as const) {
  test(`a workspace write waiting under ${mode} follows a change to Full`, async () => {
    const f = await fixture({
      pauseFileRecheck: true,
      mode,
      program: (_, step) => (step === 0 ? [writeFile('local.txt', 'written')] : null),
    });
    try {
      const file = join(f.workspace, 'local.txt');
      const id = await duringMutationWait(f, async () => {
        await switchToFull(f);
        expect(existsSync(file)).toBe(false);
      });
      expect(await tools(f)).toMatchObject([
        { id, attempt: 1, status: 'succeeded', authorization: { dispatched: true } },
      ]);
      const current = await f.management.readMode(authority(f));
      expect(current.mode).toBe('full');
      const db = new Database(f.databasePath, { readonly: true });
      try {
        const row = db
          .query<{ proof: string }, [string]>(
            'SELECT dispatch_authorization_json AS proof FROM execution WHERE id=?',
          )
          .get(id)!;
        expect(row.proof).not.toContain('"nativeFileTarget"');
        expect(row.proof).not.toContain('"autoReview"');
        expect(JSON.parse(row.proof).controlReads).toContainEqual({
          kind: 'permission.mode',
          scope: 'session:s',
          revision: current.revision,
        });
      } finally {
        db.close();
      }
      expect(readFileSync(file, 'utf8')).toBe('written');
      await receipts(f, [0]);
    } finally {
      await f.close();
    }
  }, 20000);
}

for (const [mode, change, error] of [
  ['auto', 'other line', null],
  ['accept_edits', 'timestamps', null],
  ['auto', 'ambiguous match', 'file_edit_match_conflict'],
  ['accept_edits', 'replaced target', 'file_dispatch_scope_changed'],
  ['auto', 'replaced target and mode change', 'file_dispatch_scope_changed'],
  ['auto', 'overwrite', 'file_baseline_conflict'],
] as const)
  test(`workspace mutation after ${change} before final authorization`, async () => {
    const f = await fixture({
      pauseFileRecheck: true,
      mode,
      program: (_, step) => {
        if (change === 'overwrite')
          return [readFile('local.txt'), writeFile('local.txt', 'overwrite')][step] ?? null;
        return step === 0
          ? {
              name: 'edit_file',
              input: { path: 'local.txt', old_string: 'ALPHA', new_string: 'OMEGA' },
            }
          : null;
      },
    });
    try {
      const file = join(f.workspace, 'local.txt');
      const original = 'ALPHA\nkeep\n';
      writeFileSync(file, original);
      const current =
        change === 'timestamps'
          ? original
          : change === 'ambiguous match'
            ? 'ALPHA\nALPHA\n'
            : 'ALPHA\nother\n';
      const id = await duringMutationWait(f, async () => {
        if (change === 'timestamps') utimesSync(file, 1234567890, 1234567890);
        else {
          if (change.startsWith('replaced target')) renameSync(file, `${file}.original`);
          writeFileSync(file, current);
          if (change === 'replaced target and mode change') await switchToFull(f);
        }
      });
      expect(await f.store.getExecution(id)).toMatchObject({
        attempt: 1,
        status: error ? 'failed' : 'succeeded',
        authorization: { dispatched: error !== 'file_dispatch_scope_changed' },
        ...(error ? { result: { details: { code: error } } } : {}),
      });
      expect(readFileSync(file, 'utf8')).toBe(error ? current : current.replace('ALPHA', 'OMEGA'));
    } finally {
      await f.close();
    }
  }, 20000);

for (const action of ['approve', 'cancel-one', 'stop-run'] as const)
  test(`independent B and its same-path read settle before A, then ${action} preserves those effects`, async () => {
    const f = await fixture({
      mode: 'accept_edits',
      program: (_body, step, _actor, p) => {
        if (step !== 0) return null;
        const a = path(p, 'new-parents', 'a'),
          b = path(p, 'new-parents', 'b');
        return [writeFile(a, contents('a')), writeFile(b, contents('b')), readFile(b), readFile(a)];
      },
    });
    try {
      mkdirSync(join(f.root, 'external'));
      await start(f);
      await until(
        f,
        'two original writes must await approval',
        async () => (await pending(f)).length >= 2,
      );
      const head = await cardFor(f, 0);
      const second = await cardFor(f, 1);
      expect(await pending(f)).toHaveLength(2);
      await approve(f, second);
      await until(f, 'read B must become eligible after write B', async () =>
        (await pending(f)).some((card) => card.definitionId === 'files.read'),
      );
      const read = await cardFor(f, 2);
      expect((await pending(f)).map((item) => item.id).sort()).toEqual([head.id, read.id].sort());
      expect((await f.store.getExecution(second.executionId))?.status).toBe('succeeded');
      expect(readFileSync(path(f, 'new-parents', 'b'), 'utf8')).toBe(contents('b'));
      await approve(f, read);
      await until(
        f,
        'read B must settle before A',
        async () => (await f.store.getExecution(read.executionId))?.status === 'succeeded',
      );
      expect((await pending(f)).map((item) => item.id)).toEqual([head.id]);
      const before = await tools(f);
      expect(before.map((row) => row.callId)).toEqual([0, 1, 2].map(callId));
      expect(before.map((row) => row.authorization?.dispatched)).toEqual([false, true, true]);
      expect(JSON.stringify(before[2]!.result)).toContain(contents('b').trim());
      expect(existsSync(path(f, 'new-parents', 'a'))).toBe(false);
      if (action === 'approve') {
        await approve(f, head);
        await until(f, 'read A must wait for write A', async () =>
          (await pending(f)).some((card) => card.definitionId === 'files.read'),
        );
        await approve(f, await cardFor(f, 3));
      } else if (action === 'cancel-one') {
        const stop = await f.runtime.cancelExecution({
          ...authority(f),
          commandId: action,
          executionId: head.executionId,
        });
        expect(stop.receipt).toMatchObject({ executionId: head.executionId, affectedCount: 1 });
      } else {
        await f.runtime.cancelRun({ ...authority(f), commandId: action, runId: head.runId! });
      }
      await f.runtime.waitForCommand('work', { timeoutMs: 10000 });
      if (action === 'stop-run') {
        expect(f.requests).toHaveLength(1);
        await start(f, 'inspect');
        await f.runtime.waitForCommand('inspect', { timeoutMs: 10000 });
      }
      const final = await tools(f);
      expect(final.map((row) => row.authorization?.dispatched)).toEqual([
        action === 'approve',
        true,
        true,
        action === 'approve',
      ]);
      expect(final.slice(1, 3).map(({ id, status, result }) => ({ id, status, result }))).toEqual(
        before.slice(1, 3).map(({ id, status, result }) => ({ id, status, result })),
      );
      expect(readFileSync(path(f, 'new-parents', 'b'), 'utf8')).toBe(contents('b'));
      expect(await pending(f)).toEqual([]);
      const next = await receipts(
        f,
        [1, 2, 0, 3],
        action === 'stop-run' ? 'cancelled' : 'completed',
      );
      expect(next[2]!.content).toContain(contents('b').trim());
      if (action === 'approve') {
        expect(readFileSync(path(f, 'new-parents', 'a'), 'utf8')).toBe(contents('a'));
        expect(next[3]!.content).toContain(contents('a').trim());
      } else {
        expect(final[0]!.status).toBe('cancelled');
        expect(existsSync(path(f, 'new-parents', 'a'))).toBe(false);
        if (action === 'cancel-one')
          expect(final[3]!.result).toMatchObject({
            details: { code: 'tool_dependency_cancelled' },
          });
        else expect(final[3]!.status).toBe('cancelled');
      }
    } finally {
      await f.close();
    }
  }, 30000);

test('an independent workspace read passes a paused write while its absolute alias stays behind it', async () => {
  const f = await fixture({
    pauseFileRecheck: true,
    mode: 'accept_edits',
    program: (_body, step, _actor, p) =>
      step === 0
        ? [
            writeFile(p.target, 'external'),
            writeFile('local.txt', 'written-before-read'),
            readFile(join(p.workspace, 'local.txt')),
            readFile('other.txt'),
          ]
        : null,
  });
  try {
    writeFileSync(join(f.workspace, 'other.txt'), 'independent-source');
    await start(f);
    await until(
      f,
      'independent read must finish despite the held write',
      async () =>
        (await pending(f)).length === 1 &&
        (await tools(f)).some((row) => row.callId === callId(3) && row.status === 'succeeded'),
    );
    const original = await cardFor(f, 0);
    const before = await tools(f);
    expect(before.filter((row) => row.authorization?.dispatched).map((row) => row.callId)).toEqual([
      callId(3),
    ]);
    expect(before.at(-1)?.result).toMatchObject({ outcome: 'succeeded' });
    expect(JSON.stringify(before.at(-1)?.result)).toContain('independent-source');
    expect(existsSync(join(f.workspace, 'local.txt'))).toBe(false);
    f.releaseRecheck();
    await until(f, 'absolute alias must read the preceding write', async () =>
      (await tools(f)).some((row) => row.callId === callId(2) && row.status === 'succeeded'),
    );
    expect((await pending(f)).map((card) => card.id)).toEqual([original.id]);
    expect(existsSync(f.target)).toBe(false);
    expect(readFileSync(join(f.workspace, 'local.txt'), 'utf8')).toBe('written-before-read');
    expect(JSON.stringify((await tools(f))[2]!.result)).toContain('written-before-read');
    await approve(f, original);
    await f.runtime.waitForCommand('work', { timeoutMs: 10000 });
    expect(readFileSync(f.target, 'utf8')).toBe('external');
    const next = await receipts(f, [3, 1, 2, 0]);
    expect(next[2]!.content).toContain('written-before-read');
    expect(next[3]!.content).toContain('independent-source');
  } finally {
    await f.close();
  }
}, 30000);

test('a workspace hardlink cannot pass the original read during authorization', async () => {
  let originalWaiting = false;
  let aliasObserved = false;
  const gate = Promise.withResolvers<void>();
  const f = await fixture({
    mode: 'accept_edits',
    program: (_body, step, _actor, p) =>
      step === 0
        ? [
            readFile('original.txt'),
            readFile('linked.txt'),
            writeFile(path(p, 'existing-parent', 'b'), 'unrelated'),
          ]
        : null,
    async afterAuthorize(request) {
      if (request.definitionId !== 'files.read') return;
      const name = (request.input as { path: string }).path;
      if (name.endsWith('original.txt')) {
        originalWaiting = true;
        await gate.promise;
      }
      if (name.endsWith('linked.txt')) aliasObserved = true;
    },
  });
  try {
    const original = join(f.workspace, 'original.txt');
    const linked = join(f.workspace, 'linked.txt');
    writeFileSync(original, 'first-version');
    linkSync(original, linked);
    mkdirSync(join(f.root, 'external'));
    await start(f);
    await until(
      f,
      'the scheduler must have reached the third call while the original read is held',
      async () => originalWaiting && (await tools(f)).some((row) => row.callId === callId(2)),
    );
    expect(aliasObserved).toBe(false);
    expect((await tools(f)).map((row) => row.callId)).toEqual([callId(0), callId(2)]);
    expect((await tools(f)).some((row) => row.authorization?.dispatched)).toBe(false);
    gate.resolve();
    await until(
      f,
      'read both aliases in order',
      async () =>
        (await tools(f)).some((row) => row.callId === callId(1) && row.status === 'succeeded') &&
        (await pending(f)).length === 1,
    );
    await approve(f, await cardFor(f, 2));
    await f.runtime.waitForCommand('work', { timeoutMs: 10000 });
    expect(aliasObserved).toBe(true);
    const next = await receipts(f, [0, 1, 2]);
    expect(next[0]!.content).toContain('first-version');
    expect(next[1]!.content).toContain('first-version');
    expect(readFileSync(path(f, 'existing-parent', 'b'), 'utf8')).toBe('unrelated');
    expect(readFileSync(original, 'utf8')).toBe('first-version');
    expect(readFileSync(linked, 'utf8')).toBe('first-version');
  } finally {
    gate.resolve();
    await f.close();
  }
}, 30000);

for (const nested of [false, true])
  test(`shared missing ancestor refreshes B after A, independent C publishes first: nested=${nested}`, async () => {
    const targets = (p: Paths) => [
      join(p.root, 'external', 'shared', ...(nested ? ['one'] : []), 'a.txt'),
      join(p.root, 'external', 'shared', ...(nested ? ['two'] : []), 'b.txt'),
      join(p.root, 'external', 'separate', 'c.txt'),
    ];
    const observed: boolean[] = [];
    const f = await fixture({
      mode: 'accept_edits',
      program: (_body, step, _actor, p) =>
        step === 0 ? targets(p).map((file, i) => writeFile(file, callId(i))) : null,
      afterAuthorize(request, _decision, p) {
        if (
          request.definitionId === 'files.write' &&
          (request.input as { path: string }).path === targets(p)[1]
        )
          observed.push(existsSync(targets(p)[0]!));
      },
    });
    try {
      mkdirSync(join(f.root, 'external'));
      await start(f);
      await until(
        f,
        'A and independent C approvals',
        async () => observed.length > 0 && (await pending(f)).length >= 2,
      );
      const first = await cardFor(f, 0);
      const independent = await cardFor(f, 2);
      expect(await pending(f)).toHaveLength(2);
      expect(observed[0]).toBe(false);
      await approve(f, independent);
      await until(
        f,
        'independent C must publish before the shared parent exists',
        async () => (await f.store.getExecution(independent.executionId))?.status === 'succeeded',
      );
      expect(readFileSync(targets(f)[2]!, 'utf8')).toBe(callId(2));
      expect(existsSync(join(f.root, 'external', 'shared'))).toBe(false);
      expect((await pending(f)).map((card) => card.id)).toEqual([first.id]);
      await approve(f, first);
      await until(
        f,
        'B must be observed again after shared parent creation',
        async () =>
          observed.includes(true) && (await pending(f)).some((card) => card.id !== first.id),
      );
      expect(readFileSync(targets(f)[0]!, 'utf8')).toBe(callId(0));
      expect(existsSync(targets(f)[1]!)).toBe(false);
      await approve(f, await cardFor(f, 1));
      await f.runtime.waitForCommand('work', { timeoutMs: 10000 });
      for (const [index, file] of targets(f).entries())
        expect(readFileSync(file, 'utf8')).toBe(callId(index));
      await receipts(f, [2, 0, 1]);
    } finally {
      await f.close();
    }
  }, 30000);

for (const action of ['stop-later', 'stop-run', 'revoke'] as const)
  test(`an approved new-parent write honors ${action} before final authorization`, async () => {
    const f = await fixture({
      pauseFileRecheck: true,
      mode: 'accept_edits',
      program: (_body, step, _actor, p) =>
        step === 0
          ? [
              writeFile(path(p, 'new-parents', 'a'), contents('a')),
              writeFile(path(p, 'new-parents', 'b'), contents('b')),
            ]
          : null,
    });
    try {
      const external = join(f.root, 'external');
      mkdirSync(external);
      await start(f);
      await until(f, 'two independent approvals', async () => (await pending(f)).length === 2);
      const first = await cardFor(f, 0),
        later = await cardFor(f, 1);
      await approve(f, later);
      await until(
        f,
        'B must have an accepted approval before the final check',
        async () =>
          f.waitingForRecheck() &&
          (await f.store.getExecution(later.executionId))?.authorization?.human
            ?.acceptedDecisionRevision === '2',
      );
      expect((await pending(f)).map((card) => card.id)).toEqual([first.id]);
      expect((await tools(f)).map((row) => row.authorization?.dispatched)).toEqual([false, false]);
      expect(existsSync(join(external, 'b'))).toBe(false);
      if (action === 'stop-later') {
        const cancel = await f.runtime.cancelExecution({
          ...authority(f),
          commandId: action,
          executionId: later.executionId,
        });
        expect(cancel.receipt).toMatchObject({
          executionId: later.executionId,
          outcome: 'cancel_requested',
          affectedCount: 1,
        });
        await until(
          f,
          'cancelled approval must interrupt the final check',
          async () => (await f.store.getExecution(later.executionId))?.status === 'cancelled',
        );
        expect((await pending(f)).map((card) => card.id)).toEqual([first.id]);
      } else if (action === 'stop-run') {
        await f.runtime.cancelRun({ ...authority(f), commandId: action, runId: first.runId! });
      } else {
        const scope = { expectedStoreId: f.storeId, workspaceId: 'w', subjectId: 'owner' };
        const trust = await f.management.readTrust(scope);
        await f.management.setTrust({
          ...scope,
          commandId: action,
          trusted: false,
          ifRevision: trust.revision,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
        });
      }
      f.releaseRecheck();
      if (action === 'stop-later') await approve(f, first);
      await f.runtime.waitForCommand('work', { timeoutMs: 10000 });
      const rows = await tools(f);
      expect(rows.map((row) => row.id)).toEqual([first.executionId, later.executionId]);
      expect(rows[1]!.authorization?.dispatched).toBe(false);
      expect(existsSync(join(external, 'b'))).toBe(false);
      expect(await pending(f)).toEqual([]);
      const saved = (await f.store.listMessages('s')).filter((m) => m.role === 'tool');
      expect(saved.map((m) => m.toolCallId).sort()).toEqual(rows.map((row) => row.callId));
      for (const row of rows)
        expect(saved.find((m) => m.toolCallId === row.callId)?.sourceIds).toEqual([row.id]);
      if (action === 'stop-later') {
        expect(rows.map((row) => row.status)).toEqual(['succeeded', 'cancelled']);
        expect(readFileSync(path(f, 'new-parents', 'a'), 'utf8')).toBe(contents('a'));
        await receipts(f, [1, 0]);
      } else {
        expect(rows[0]!.authorization?.dispatched).toBe(false);
        expect(existsSync(join(external, 'a'))).toBe(false);
        if (action === 'stop-run') {
          expect(rows.map((row) => row.status)).toEqual(['cancelled', 'cancelled']);
          expect((await f.store.getRun(first.runId!))?.status).toBe('cancelled');
          expect(f.requests).toHaveLength(1);
        } else {
          expect(rows[1]!.status).toBe('failed');
          expect(rows[1]!.result).toMatchObject({
            details: {
              code: 'permission_control_changed',
              adapterAttempted: false,
              dispatchCommitted: false,
            },
          });
        }
      }
    } finally {
      await f.close();
    }
  }, 30000);
