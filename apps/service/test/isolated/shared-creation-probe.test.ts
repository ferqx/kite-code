import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InteractionRecord } from '@kite-ai/agent/storage';
import { type Call, fixture, type Paths } from './full-external-files.fixture';

for (const scenario of ['shared', 'distinct', 'cancel', 'deny'] as const)
  test(`native missing creation probe gets fresh exact approval, ${scenario}`, async () => {
    const target = (paths: Paths, side: string) =>
      join(
        paths.root,
        'external',
        scenario === 'distinct' ? side + '-new' : 'new',
        side,
        side + '.txt',
      );
    const observed = new Map<string, InteractionRecord>();
    const first = Promise.withResolvers<InteractionRecord>(),
      second = Promise.withResolvers<InteractionRecord>();
    const f = await fixture({
      mode: 'accept_edits',
      task: (paths) =>
        'Create the two local synthetic records ' +
        target(paths, 'left') +
        ' and ' +
        target(paths, 'right') +
        '; keep existing records unchanged.',
      program: (_body, step, _actor, paths) =>
        step === 0
          ? ['left', 'right'].map((side) => ({
              name: 'write_file',
              input: { path: target(paths, side), content: side + '\n' },
            }))
          : null,
      batchAnswer(card) {
        if (card.definitionId !== 'files.write') return 'approve';
        observed.set(card.id, card);
        const path = (card.request as { input?: { path?: string } }).input?.path;
        if (path?.endsWith('/left.txt')) first.resolve(card);
        if (path?.endsWith('/right.txt')) second.resolve(card);
        return 'hold';
      },
    });
    let run: Promise<unknown> | undefined;
    const answer = async (card: InteractionRecord, decision: 'approve' | 'deny') =>
      f.runtime.answerInteraction({
        expectedStoreId: f.storeId,
        subjectId: 'owner',
        commandId: 'answer-' + card.id,
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer:
          decision === 'approve'
            ? { kind: 'approval', decision: 'approve', optionId: 'once' }
            : { kind: 'approval', decision: 'deny' },
      });
    const awaitCard = async (promise: Promise<InteractionRecord>) => {
      const timeout = Promise.withResolvers<never>();
      const timer = setTimeout(() => timeout.reject(Error('missing expected card')), 4500);
      try {
        return await Promise.race([
          promise,
          timeout.promise,
          run!.then(() => {
            throw Error('run finished before expected card');
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      mkdirSync(join(f.root, 'external'));
      writeFileSync(join(f.root, 'external', 'keep.txt'), 'keep\n');
      run = f.run();
      const a = await awaitCard(first.promise);
      let b: InteractionRecord;
      if (scenario === 'distinct') {
        b = await awaitCard(second.promise);
        expect(observed.size).toBe(2);
        expect(existsSync(target(f, 'left'))).toBe(false);
        expect(existsSync(target(f, 'right'))).toBe(false);
        await answer(b, 'approve');
        await answer(a, 'approve');
      } else {
        await Bun.sleep(350);
        expect(observed.size).toBe(1);
        expect(existsSync(join(f.root, 'external', 'new'))).toBe(false);
        if (scenario === 'cancel')
          await f.runtime.cancelExecution({
            expectedStoreId: f.storeId,
            subjectId: 'owner',
            sessionId: 's',
            commandId: 'cancel-A',
            executionId: a.executionId!,
          });
        else await answer(a, scenario === 'deny' ? 'deny' : 'approve');
        if (scenario === 'deny') {
          await run;
          const writes = (await f.store.listExecutions('s')).filter(
            (e) => e.definitionId === 'files.write',
          );
          expect(writes).toMatchObject([
            { id: a.executionId, status: 'failed', authorization: { dispatched: false } },
            { status: 'cancelled', authorization: { dispatched: false } },
          ]);
          expect((await f.store.getView('s')).runs[0]).toMatchObject({
            status: 'cancelled',
            reason: 'approval_denied',
          });
          expect(f.reviewRequests()).toBe(0);
          expect(observed.size).toBe(1);
          expect(existsSync(target(f, 'left')) || existsSync(target(f, 'right'))).toBe(false);
          expect(readFileSync(join(f.root, 'external', 'keep.txt'), 'utf8')).toBe('keep\n');
          return;
        }
        b = await awaitCard(second.promise);
        const prior = await f.store.getExecution(a.executionId!);
        expect(prior?.status).toBe(scenario === 'shared' ? 'succeeded' : 'cancelled');
        if (scenario === 'shared') {
          expect(prior?.authorization?.dispatched).toBe(true);
          expect(readFileSync(target(f, 'left'), 'utf8')).toBe('left\n');
          expect(existsSync(join(f.root, 'external', 'new', 'left'))).toBe(true);
        } else {
          expect(prior?.authorization?.dispatched).toBe(false);
          expect(existsSync(target(f, 'left'))).toBe(false);
        }
        expect(existsSync(target(f, 'right'))).toBe(false);
        await answer(b, 'approve');
      }
      await run;
      const rows = (await f.store.listExecutions('s')).filter(
        (r) => r.definitionId === 'files.write',
      );
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.stepId)).size).toBe(1);
      expect(observed.size).toBe(2);
      const left = rows.find((r) => r.id === a.executionId)!;
      const right = rows.find((r) => r.id === b.executionId)!;
      expect(right.status).toBe('succeeded');
      expect(right.authorization?.dispatched).toBe(true);
      expect(readFileSync(target(f, 'right'), 'utf8')).toBe('right\n');
      if (scenario === 'shared' || scenario === 'distinct') {
        expect(left.status).toBe('succeeded');
        expect(left.authorization?.dispatched).toBe(true);
        expect(readFileSync(target(f, 'left'), 'utf8')).toBe('left\n');
      } else expect(existsSync(target(f, 'left'))).toBe(false);
      expect(readFileSync(join(f.root, 'external', 'keep.txt'), 'utf8')).toBe('keep\n');
      const db = new Database(f.databasePath, { readonly: true });
      try {
        const decisions = db
          .query(
            'SELECT execution_id,state,answer_json,accepted_decision_revision FROM interaction WHERE execution_id IN (?,?)',
          )
          .all(a.executionId!, b.executionId!) as {
          execution_id: string;
          state: string;
          answer_json: string | null;
          accepted_decision_revision: number | null;
        }[];
        expect(decisions).toHaveLength(2);
        const accepted = decisions.find((d) => d.execution_id === b.executionId)!;
        expect(accepted.state).toBe('answered');
        expect(accepted.accepted_decision_revision).toBe(2);
        expect(JSON.parse(accepted.answer_json!).optionId).toBe('once');
      } finally {
        db.close();
      }
      expect(f.reviewRequests()).toBe(0);
    } finally {
      if (run) void run.catch(() => {});
      await f.close();
    }
  }, 30000);

test.each([
  'approve',
  'deny',
] as const)('native missing creation probe does not wait for an unrelated read-only sibling: %s', async (decision) => {
  const cards = new Map<string, InteractionRecord>();
  const all = Promise.withResolvers<void>();
  const target = (p: Paths) => join(p.root, 'external', 'new', 'right', 'right.txt');
  const f = await fixture({
    mode: 'accept_edits',
    program: (_body, step, _actor, p) =>
      step === 0
        ? ([
            {
              name: 'read_file',
              input: { path: join(p.root, 'external', 'new', 'left', 'left.txt') },
            },
            { name: 'write_file', input: { path: target(p), content: 'fresh\n' } },
          ] as Call[])
        : null,
    batchAnswer(card) {
      if (!['files.read', 'files.write'].includes(card.definitionId)) return 'approve';
      cards.set(card.id, card);
      if (cards.size === 2) all.resolve();
      return 'hold';
    },
  });
  let run: Promise<unknown> | undefined;
  try {
    mkdirSync(join(f.root, 'external'));
    run = f.run();
    const timer = setTimeout(() => all.reject(Error('read sibling blocks write approval')), 4500);
    try {
      await all.promise;
    } finally {
      clearTimeout(timer);
    }
    expect(cards.size).toBe(2);
    expect(existsSync(target(f))).toBe(false);
    for (const card of [...cards.values()].sort((a, b) =>
      b.definitionId.localeCompare(a.definitionId),
    )) {
      const writing = card.definitionId === 'files.write';
      await f.runtime.answerInteraction({
        expectedStoreId: f.storeId,
        subjectId: 'owner',
        commandId: 'answer-' + card.id,
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer:
          writing || decision === 'approve'
            ? { kind: 'approval', decision: 'approve', optionId: 'once' }
            : { kind: 'approval', decision: 'deny' },
      });
    }
    await run;
    const rows = await f.store.listExecutions('s');
    expect(rows.find((r) => r.definitionId === 'files.read')?.authorization?.dispatched).toBe(
      decision === 'approve',
    );
    const write = rows.find((r) => r.definitionId === 'files.write');
    if (decision === 'approve') {
      expect(write).toMatchObject({ status: 'succeeded', authorization: { dispatched: true } });
      expect(readFileSync(target(f), 'utf8')).toBe('fresh\n');
    } else {
      expect(write).toMatchObject({ status: 'cancelled', authorization: { dispatched: false } });
      expect(existsSync(target(f))).toBe(false);
    }
    expect(cards.size).toBe(2);
  } finally {
    if (run) void run.catch(() => {});
    await f.close();
  }
}, 30000);

test('native Auto review for shared missing creation probe starts after earlier effect, exactly once', async () => {
  const first = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const entered = new Set<string>();
  const target = (p: Paths, side: string) => join(p.root, 'external', 'new', side, side + '.txt');
  const f = await fixture({
    mode: 'auto',
    actionHistory: true,
    forbidHumanApproval: true,
    task: (p) =>
      'Create the two local synthetic records ' +
      target(p, 'left') +
      ' and ' +
      target(p, 'right') +
      '.',
    program: (_body, step, _actor, p) =>
      step === 0
        ? ['left', 'right'].map((side) => ({
            name: 'write_file',
            input: { path: target(p, side), content: side + '\n' },
          }))
        : null,
    async beforeReview(body, paths) {
      const packet = JSON.parse(body.messages.at(-1)!.content),
        path = String(packet.toolArguments.path);
      expect(entered.has(path)).toBe(false);
      entered.add(path);
      if (path === target(paths, 'left')) {
        first.resolve();
        await release.promise;
      } else {
        expect(path).toBe(target(paths, 'right'));
        expect(readFileSync(target(paths, 'left'), 'utf8')).toBe('left\n');
        expect(existsSync(target(paths, 'right'))).toBe(false);
      }
    },
    decision: 'approve',
  });
  try {
    mkdirSync(join(f.root, 'external'));
    const run = f.run();
    const timer = setTimeout(() => first.reject(Error('never entered first review')), 4500);
    try {
      await first.promise;
    } finally {
      clearTimeout(timer);
    }
    await Bun.sleep(350);
    expect(entered.size).toBe(1);
    expect(existsSync(join(f.root, 'external', 'new'))).toBe(false);
    release.resolve();
    await run;
    expect(entered.size).toBe(2);
    expect(f.reviewRequests()).toBe(2);
    const rows = (await f.store.listExecutions('s')).filter(
      (r) => r.definitionId === 'files.write',
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === 'succeeded' && r.authorization?.dispatched)).toBe(true);
    for (const side of ['left', 'right'])
      expect(readFileSync(target(f, side), 'utf8')).toBe(side + '\n');
  } finally {
    release.resolve();
    await f.close();
  }
}, 30000);

test('native missing creation probe refreshes if predecessor completes during first policy observation', async () => {
  const old = Promise.withResolvers<string>(),
    unblock = Promise.withResolvers<void>();
  const first = Promise.withResolvers<InteractionRecord>(),
    second = Promise.withResolvers<InteractionRecord>();
  const target = (p: Paths, side: string) => join(p.root, 'external', 'new', side, side + '.txt');
  const revisions: string[] = [];
  let held = false;
  const f = await fixture({
    mode: 'accept_edits',
    program: (_body, step, _actor, p) =>
      step === 0
        ? ['left', 'right'].map((side) => ({
            name: 'write_file',
            input: { path: target(p, side), content: side + '\n' },
          }))
        : null,
    async afterAuthorize(request, decision, p) {
      if (
        request.definitionId !== 'files.write' ||
        (request.input as { path?: string }).path !== target(p, 'right')
      )
        return;
      revisions.push(decision.revision);
      if (!held) {
        held = true;
        // Hold the actual native decision after it observed the absent shared
        // ancestor, before the gate can select a creation predecessor.
        expect(JSON.stringify(decision.snapshot)).toContain('nativeCreationProbe');
        expect(existsSync(join(p.root, 'external', 'new'))).toBe(false);
        old.resolve(decision.revision);
        await unblock.promise;
      }
    },
    batchAnswer(card) {
      const path = (card.request as { input?: { path?: string } }).input?.path;
      if (path?.endsWith('/left.txt')) first.resolve(card);
      if (path?.endsWith('/right.txt')) second.resolve(card);
      return 'hold';
    },
  });
  let run: Promise<unknown> | undefined;
  const answer = (card: InteractionRecord) =>
    f.runtime.answerInteraction({
      expectedStoreId: f.storeId,
      subjectId: 'owner',
      commandId: 'answer-' + card.id,
      presentationSessionId: card.presentationSessionId,
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
  const bounded = async <T>(pending: Promise<T>) => {
    const deadline = Promise.withResolvers<never>();
    const timer = setTimeout(() => deadline.reject(Error('missing controlled observation')), 4500);
    try {
      return await Promise.race([
        pending,
        deadline.promise,
        run!.then(() => {
          throw Error('premature run completion');
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    mkdirSync(join(f.root, 'external'));
    run = f.run();
    const a = await bounded(first.promise),
      stale = await bounded(old.promise);
    await answer(a);
    const limit = Date.now() + 3500;
    while (
      (await f.store.getExecution(a.executionId!))?.status !== 'succeeded' &&
      Date.now() < limit
    )
      await Bun.sleep(10);
    expect((await f.store.getExecution(a.executionId!))?.status).toBe('succeeded');
    expect(readFileSync(target(f, 'left'), 'utf8')).toBe('left\n');
    expect(existsSync(target(f, 'right'))).toBe(false);
    // Let the completed call settle its ordinary fileOrder completion before
    // allowing the already-observed stale decision to reach the gate.
    await Bun.sleep(150);
    unblock.resolve();
    const b = await bounded(second.promise);

    // The public card revision wraps the underlying native leaf in the
    // runtime intersection; do not compare the two different digest domains.
    expect(revisions[0]).toBe(stale);
    expect(revisions).toHaveLength(2);
    expect(revisions[1]).not.toBe(stale);
    await answer(b);
    await run;
    const writes = (await f.store.listExecutions('s')).filter(
      (r) => r.definitionId === 'files.write',
    );
    expect(writes).toHaveLength(2);
    expect(writes.every((r) => r.status === 'succeeded' && r.authorization?.dispatched)).toBe(true);
    expect(readFileSync(target(f, 'right'), 'utf8')).toBe('right\n');
    const db = new Database(f.databasePath, { readonly: true });
    try {
      const cards = db
        .query(
          'SELECT execution_id,accepted_decision_revision FROM interaction WHERE execution_id IN (?,?)',
        )
        .all(a.executionId!, b.executionId!);
      expect(cards).toHaveLength(2);
      expect(
        cards.every(
          (c) => (c as { accepted_decision_revision: number }).accepted_decision_revision === 2,
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
  } finally {
    unblock.resolve();
    if (run) void run.catch(() => {});
    await f.close();
  }
}, 30000);
