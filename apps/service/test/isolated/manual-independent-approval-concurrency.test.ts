import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InteractionRecord } from '@kite-ai/agent/storage';
import { readApprovalOptions } from '@kite-ai/client';
import { routeId } from '../../src/user-configuration';
import { type Call, fixture, type Paths } from './full-external-files.fixture';

for (const stopFirst of [false, true])
  test(`five project sessions retain two exact pending approvals each across reverse decisions, stop first=${stopFirst}`, async () => {
    const sessions = ['s', 'second', 'third', 'fourth', 'fifth'];
    const target = (paths: Paths, id: string) => join(paths.root, 'external', `${id}.txt`);
    const f = await fixture({
      mode: 'accept_edits',
      program({ messages }, _step, _actor, paths) {
        if (messages.some((message) => message.role === 'tool')) return null;
        const session = sessions.find((id) =>
          messages.some((m) => m.content === `Write pair ${id}`),
        );
        if (!session) throw Error('missing project session');
        return [0, 1].map((index) => {
          const id = `${session}-${index}`;
          return { name: 'write_file', input: { path: target(paths, id), content: id } };
        });
      },
    });
    const owner = { expectedStoreId: f.storeId, subjectId: 'owner' };
    const pending = async (sessionId: string) =>
      (
        await f.runtime.listInteractions({
          expectedStoreId: f.storeId,
          sessionId,
          state: 'pending',
        })
      ).interactions;
    try {
      mkdirSync(join(f.root, 'external'));
      for (const sessionId of sessions) {
        if (sessionId !== 's') {
          await f.runtime.createSession({
            ...owner,
            commandId: `create-${sessionId}`,
            sessionId,
            workspaceId: 'w',
            title: sessionId,
          });
          const mode = await f.management.readMode({ ...owner, sessionId });
          await f.management.setMode({
            ...owner,
            commandId: `mode-${sessionId}`,
            sessionId,
            mode: 'accept_edits',
            makeDefault: false,
            ifRevision: mode.revision,
            ifDefaultRevision: mode.defaultRevision,
          });
        }
        await f.runtime.submitCommand({
          ...owner,
          sessionId,
          commandId: `start-${sessionId}`,
          request: {
            kind: 'run.start',
            modelId: routeId('local', 'fixed'),
            content: `Write pair ${sessionId}`,
          },
        });
      }
      const cards = new Map<string, InteractionRecord>();
      const deadline = Date.now() + 12000;
      for (const session of sessions) {
        let pair = await pending(session);
        while (pair.length < 2 && Date.now() < deadline) {
          await Bun.sleep(15);
          pair = await pending(session);
        }
        expect(pair).toHaveLength(2);
        const executions = await f.store.listExecutions(session);
        for (const index of [0, 1]) {
          const row = executions.find(
            (e) => e.definitionId === 'files.write' && e.callId.endsWith(`-${index}`),
          )!;
          const card = pair.find((item) => item.executionId === row.id)!;
          expect(card).toMatchObject({
            sessionId: session,
            presentationSessionId: session,
            state: 'pending',
          });
          expect(row.authorization?.dispatched).toBe(false);
          cards.set(`${session}-${index}`, card);
        }
      }
      expect(new Set([...cards.values()].map((card) => card.id)).size).toBe(10);
      const stopped = stopFirst ? cards.get('s-0') : undefined;
      if (stopped) {
        const stop = await f.runtime.cancelExecution({
          ...owner,
          commandId: 'stop-first',
          sessionId: stopped.sessionId,
          executionId: stopped.executionId!,
        });
        expect(stop.receipt).toMatchObject({ executionId: stopped.executionId, affectedCount: 1 });
      }
      const approved = new Set<string>();
      for (const [id, card] of [...cards].reverse()) {
        if (card.id === stopped?.id) continue;
        const fresh = (await pending(card.presentationSessionId)).find(
          (item) => item.id === card.id,
        );
        expect(fresh).toMatchObject({ executionId: card.executionId, revision: card.revision });
        await f.runtime.answerInteraction({
          ...owner,
          commandId: `reverse-${id}`,
          presentationSessionId: card.presentationSessionId,
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
        approved.add(id);
        const limit = Date.now() + 3000;
        while (!existsSync(target(f, id)) && Date.now() < limit) await Bun.sleep(10);
        for (const name of cards.keys()) {
          if (approved.has(name)) expect(readFileSync(target(f, name), 'utf8')).toBe(name);
          else expect(existsSync(target(f, name))).toBe(false);
        }
      }
      for (const session of sessions) {
        const command = await f.runtime.waitForCommand(`start-${session}`, { timeoutMs: 7000 });
        expect((await f.store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
          'completed',
        );
        expect(await pending(session)).toEqual([]);
        const writes = (await f.store.listExecutions(session)).filter(
          (e) => e.definitionId === 'files.write',
        );
        expect(writes).toHaveLength(2);
        for (const row of writes) {
          if (row.id === stopped?.executionId) {
            expect(row.status).toBe('cancelled');
            expect(row.authorization?.dispatched).toBe(false);
            expect(existsSync(target(f, 's-0'))).toBe(false);
            continue;
          }
          expect(row.status).toBe('succeeded');
          expect(row.authorization?.human).toMatchObject({ accepted: true, decision: 'approve' });
        }
      }
    } finally {
      await f.close();
    }
  }, 30000);

test('ten independent native manual approvals execute exact effects in reverse without unnecessary blocking', async () => {
  const names = Array.from({ length: 10 }, (_, i) => 'group-' + i);
  const target = (paths: Paths, name: string) => join(paths.root, 'external', name, 'result.txt');
  const observed = new Map<string, InteractionRecord>();
  const all = Promise.withResolvers<void>();
  const f = await fixture({
    mode: 'accept_edits',
    task: (paths) => 'Create 10 distinct local records in ' + paths.root + '/external.',
    program: (_body, step, _actor, paths) =>
      step === 0
        ? names.map((name) => ({
            name: 'write_file',
            input: { path: target(paths, name), content: name + '\n' },
          }))
        : null,
    batchAnswer(card) {
      if (card.definitionId !== 'files.write') return 'approve';
      observed.set(card.id, card);
      if (observed.size === 10) all.resolve();
      return 'hold';
    },
  });
  let run: Promise<unknown> | undefined;
  try {
    for (const name of names) mkdirSync(join(f.root, 'external', name), { recursive: true });
    run = f.run();
    const timer = setTimeout(
      () => all.reject(Error('manual pending count ' + observed.size)),
      7000,
    );
    try {
      await all.promise;
    } finally {
      clearTimeout(timer);
    }
    const rows = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.write',
    );
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((row) => row.stepId)).size).toBe(1);
    expect(rows.every((row) => row.status === 'planned' && !row.authorization?.dispatched)).toBe(
      true,
    );
    const rawScope = (card: InteractionRecord) =>
      (
        card.request as { options?: { kind?: string; scopeDigest?: string; contractId?: string }[] }
      ).options?.find((option) => option.kind === 'scope');
    expect(new Set([...observed.values()].map((card) => rawScope(card)?.scopeDigest)).size).toBe(
      10,
    );
    expect(
      [...observed.values()].every(
        (card) => rawScope(card)?.contractId === 'builtin.files.exact-location',
      ),
    ).toBe(true);
    const db = new Database(f.databasePath, { readonly: true });
    try {
      const pending = db
        .query(
          "SELECT i.id,i.execution_id,i.state,e.step_id,e.call_id,e.dispatched FROM interaction i JOIN execution e ON e.id=i.execution_id WHERE e.session_id='s' AND i.state='pending' AND e.adapter_id='files.write' ORDER BY e.call_id",
        )
        .all();
      expect(pending).toHaveLength(10);
      for (let i = 9; i >= 0; i--) {
        const row = rows.find((member) => member.callId === 'call-root-0-' + i)!;
        const card = [...observed.values()].find((member) => member.executionId === row.id)!;
        await f.runtime.answerInteraction({
          expectedStoreId: f.storeId,
          subjectId: 'owner',
          commandId: 'reverse-' + i,
          presentationSessionId: card.presentationSessionId,
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
        const limit = Date.now() + 3000;
        while (!existsSync(target(f, names[i]!)) && Date.now() < limit) await Bun.sleep(10);
        for (let j = 0; j < names.length; j++) {
          const path = target(f, names[j]!);
          if (j < i) expect(existsSync(path)).toBe(false);
          else expect(readFileSync(path, 'utf8')).toBe(names[j] + '\n');
        }
      }
      await run;
      const afterRows = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'files.write',
      );
      expect(afterRows).toHaveLength(10);
      expect(
        afterRows.every((row) => row.status === 'succeeded' && row.authorization?.dispatched),
      ).toBe(true);
      for (const name of names) expect(readFileSync(target(f, name), 'utf8')).toBe(name + '\n');
      expect(f.reviewRequests()).toBe(0);
      expect(observed.size).toBe(10);
      const answers = db
        .query(
          "SELECT i.id,i.answer_json,i.accepted_decision_revision FROM interaction i JOIN execution e ON e.id=i.execution_id WHERE e.session_id='s' AND e.adapter_id='files.write'",
        )
        .all() as { id: string; answer_json: string; accepted_decision_revision: number }[];
      expect(answers).toHaveLength(10);
      expect(
        answers.every(
          (answer) =>
            JSON.parse(answer.answer_json).optionId === 'once' &&
            answer.accepted_decision_revision === 2,
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
  } finally {
    if (run) void run.catch(() => {});
    await f.close();
  }
}, 30000);

for (const scopeGrant of [false, true])
  test(`same path manual read retains dependency and exact once/family behavior, scope=${scopeGrant}`, async () => {
    const cards: InteractionRecord[] = [];
    const first = Promise.withResolvers<InteractionRecord>();
    const second = Promise.withResolvers<InteractionRecord>();
    const f = await fixture({
      mode: 'accept_edits',
      program: (_body, step, _actor, paths) =>
        step === 0
          ? [
              { name: 'read_file', input: { path: paths.target } },
              { name: 'read_file', input: { path: paths.target } },
            ]
          : null,
      batchAnswer(card) {
        if (card.definitionId !== 'files.read') return 'approve';
        if (!cards.some((c) => c.id === card.id)) {
          cards.push(card);
          if (cards.length === 1) first.resolve(card);
          else if (cards.length === 2) second.resolve(card);
        }
        return 'hold';
      },
    });
    let run: Promise<unknown> | undefined;
    const answer = async (card: InteractionRecord, optionId: string, id: string) => {
      await f.runtime.answerInteraction({
        expectedStoreId: f.storeId,
        subjectId: 'owner',
        commandId: id,
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId },
      });
    };
    try {
      mkdirSync(join(f.target, '..'), { recursive: true });
      writeFileSync(f.target, 'stable');
      run = f.run();
      const card = await Promise.race([
        first.promise,
        run.then(() => {
          throw Error('missing first read card');
        }),
      ]);
      for (let i = 0; i < 3; i++) {
        const pending = await f.runtime.listInteractions({
          expectedStoreId: f.storeId,
          sessionId: 's',
          state: 'pending',
        });
        expect(
          pending.interactions.filter((c) => c.definitionId === 'files.read').map((c) => c.id),
        ).toEqual([card.id]);
        await Bun.sleep(75);
      }
      const options = readApprovalOptions(card.request);
      const option = scopeGrant ? options.find((o) => o.kind === 'scope')!.optionId : 'once';
      // Keep an actual external approval pending, then change only the default from
      // a sibling. The original pinned scope and its scheduled sibling still differ.
      const own = { expectedStoreId: f.storeId, subjectId: 'owner' };
      const pinned = await f.management.readMode({ ...own, sessionId: 's' });
      expect(pinned.revision).not.toBe('0');
      for (const id of ['other-mode', 'inheritor'])
        await f.runtime.createSession({
          ...own,
          sessionId: id,
          workspaceId: 'w',
          commandId: 'create-' + id,
          title: id,
        });
      const other = { ...own, sessionId: 'other-mode' };
      const previous = await f.management.readMode(other);
      await f.management.setMode({
        ...other,
        commandId: 'change-default',
        mode: 'auto',
        makeDefault: true,
        ifRevision: previous.revision,
        ifDefaultRevision: previous.defaultRevision,
      });
      const read = await f.management.readMode({ ...own, sessionId: 's' });
      expect(read.defaultRevision).not.toBe(pinned.defaultRevision);
      expect(read.mode).toBe('accept_edits');
      expect((await f.management.readMode({ ...own, sessionId: 'inheritor' })).mode).toBe('auto');
      await answer(card, option, 'first-answer');
      if (!scopeGrant) {
        const next = await Promise.race([
          second.promise,
          run.then(() => {
            throw Error('once incorrectly reused');
          }),
        ]);
        expect(next.id).not.toBe(card.id);
        await answer(next, 'once', 'second-answer');
      }
      await run;
      expect(cards).toHaveLength(scopeGrant ? 1 : 2);
      const reads = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'files.read',
      );
      expect(reads).toHaveLength(2);
      expect(
        reads.every((row) => row.status === 'succeeded' && row.authorization?.dispatched),
      ).toBe(true);
      expect(f.reviewRequests()).toBe(0);
      expect(readFileSync(f.target, 'utf8')).toBe('stable');
    } finally {
      if (run) void run.catch(() => {});
      await f.close();
    }
  }, 30000);

for (const action of ['deny', 'cancel', 'revoke', 'identity'] as const)
  test(`independent manual later card accepted before first, ${action}`, async () => {
    const target = (paths: Paths, name: string) => join(paths.root, 'external', name + '.txt');
    const cards = new Map<string, InteractionRecord>();
    const all = Promise.withResolvers<void>();
    const f = await fixture({
      pauseFileRecheck: action === 'revoke' || action === 'identity',
      mode: 'accept_edits',
      program: (_body, step, _actor, paths) =>
        step === 0
          ? ['first', 'second'].map((name) => ({
              name: 'write_file',
              input: { path: target(paths, name), content: name + '\n' },
            }))
          : null,
      batchAnswer(card) {
        if (card.definitionId !== 'files.write') return 'approve';
        cards.set(card.id, card);
        if (cards.size === 2) all.resolve();
        return 'hold';
      },
    });
    let run: Promise<unknown> | undefined;
    try {
      mkdirSync(join(f.root, 'external'));
      run = f.run();
      const timer = setTimeout(() => all.reject(Error('missing two manual cards')), 7000);
      try {
        await all.promise;
      } finally {
        clearTimeout(timer);
      }
      const rows = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'files.write',
      );
      const first = rows.find((row) => row.callId === 'call-root-0-0')!,
        second = rows.find((row) => row.callId === 'call-root-0-1')!;
      const firstCard = [...cards.values()].find((card) => card.executionId === first.id)!,
        secondCard = [...cards.values()].find((card) => card.executionId === second.id)!;
      const shared = { expectedStoreId: f.storeId, subjectId: 'owner' };
      await f.runtime.answerInteraction({
        ...shared,
        commandId: 'later-approve',
        presentationSessionId: secondCard.presentationSessionId,
        interactionId: secondCard.id,
        expectedRevision: secondCard.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      const db = new Database(f.databasePath, { readonly: true });
      try {
        const accepted = () =>
          db
            .query('SELECT accepted_decision_revision AS revision FROM interaction WHERE id=?')
            .get(secondCard.id) as { revision: number | null };
        const limit = Date.now() + 4000;
        while (accepted().revision === null && Date.now() < limit) await Bun.sleep(10);
        expect(accepted().revision).toBe(2);
      } finally {
        db.close();
      }
      expect(existsSync(target(f, 'first'))).toBe(false);
      let before = false;
      if (action === 'deny' || action === 'cancel') {
        const limit = Date.now() + 2500;
        while (
          Date.now() < limit &&
          (await f.store.getExecution(second.id))?.status !== 'succeeded'
        )
          await Bun.sleep(10);
        const actual = await f.store.listExecutions('s');
        before =
          existsSync(target(f, 'second')) &&
          readFileSync(target(f, 'second'), 'utf8') === 'second\n' &&
          actual.find((row) => row.id === second.id)?.authorization?.dispatched === true;
        console.log(
          'B before A resolved',
          before,
          actual.map((r) => [r.callId, r.status, r.authorization?.dispatched]),
        );
        expect(actual.find((row) => row.id === first.id)?.authorization?.dispatched).toBe(false);
        expect(
          (
            await f.store.getInteraction({
              expectedStoreId: f.storeId,
              sessionId: firstCard.presentationSessionId,
              interactionId: firstCard.id,
            })
          )?.state,
        ).toBe('pending');
      }
      if (action === 'identity') {
        renameSync(join(f.root, 'external'), join(f.root, 'external-original'));
        mkdirSync(join(f.root, 'external'));
        writeFileSync(join(f.root, 'external', 'keep.txt'), 'new-parent');
      }
      if (action === 'deny' || action === 'identity')
        await f.runtime.answerInteraction({
          ...shared,
          commandId: 'first-deny',
          presentationSessionId: firstCard.presentationSessionId,
          interactionId: firstCard.id,
          expectedRevision: firstCard.revision,
          answer: { kind: 'approval', decision: 'deny' },
        });
      else if (action === 'cancel')
        await f.runtime.cancelExecution({
          ...shared,
          sessionId: 's',
          commandId: 'first-cancel',
          executionId: first.id,
        });
      else {
        const scope = { ...shared, workspaceId: 'w' };
        const trust = await f.management.readTrust(scope);
        await f.management.setTrust({
          ...scope,
          commandId: 'revoke-while-waiting',
          trusted: false,
          ifRevision: trust.revision,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
        });
      }
      f.releaseRecheck();
      await run;
      expect(cards.size).toBe(2);
      const after = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'files.write',
      );
      expect(after).toHaveLength(2);
      expect(after.find((row) => row.id === first.id)?.authorization?.dispatched).toBe(false);
      expect(existsSync(target(f, 'first'))).toBe(false);
      if (action === 'revoke' || action === 'identity') {
        expect(after.find((row) => row.id === second.id)?.authorization?.dispatched).toBe(false);
        expect(existsSync(target(f, 'second'))).toBe(false);
        if (action === 'identity') {
          expect(readFileSync(join(f.root, 'external', 'keep.txt'), 'utf8')).toBe('new-parent');
          expect(existsSync(join(f.root, 'external-original', 'second.txt'))).toBe(false);
        }
      } else {
        expect(after.find((row) => row.id === second.id)?.status).toBe('succeeded');
        expect(after.find((row) => row.id === second.id)?.authorization?.dispatched).toBe(true);
        expect(readFileSync(target(f, 'second'), 'utf8')).toBe('second\n');
      }
      expect(f.reviewRequests()).toBe(0);
      if (action === 'deny' || action === 'cancel') expect(before).toBe(true);
    } finally {
      if (run) void run.catch(() => {});
      await f.close();
    }
  }, 30000);

test('independent external manual reads can all await approval without exposing private document bytes', async () => {
  const names = ['a', 'b', 'c'];
  const marker = 'OWNED_PRIVATE_MANUAL_SOURCE_713';
  const target = (paths: Paths, name: string) => join(paths.root, 'external', name + '.txt');
  const cards = new Map<string, InteractionRecord>(),
    all = Promise.withResolvers<void>();
  const f = await fixture({
    mode: 'accept_edits',
    program: (_body, step, _actor, paths) =>
      step === 0
        ? names.map((name) => ({ name: 'read_file', input: { path: target(paths, name) } }))
        : null,
    batchAnswer(card) {
      if (card.definitionId !== 'files.read') return 'approve';
      cards.set(card.id, card);
      if (cards.size === 3) all.resolve();
      return 'hold';
    },
  });
  let run: Promise<unknown> | undefined;
  try {
    mkdirSync(join(f.root, 'external'));
    for (const name of names) writeFileSync(target(f, name), marker + name);
    run = f.run();
    const timer = setTimeout(
      () => all.reject(Error('manual read pending count ' + cards.size)),
      7000,
    );
    try {
      await all.promise;
    } finally {
      clearTimeout(timer);
    }
    const before = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.read',
    );
    expect(before).toHaveLength(3);
    expect(before.every((row) => row.status === 'planned' && !row.authorization?.dispatched)).toBe(
      true,
    );
    expect(JSON.stringify(f.requests)).not.toContain(marker);
    expect(JSON.stringify([...cards.values()])).not.toContain(marker);
    const db = new Database(f.databasePath, { readonly: true });
    try {
      expect(db.serialize().includes(Buffer.from(marker))).toBe(false);
    } finally {
      db.close();
    }
    for (let i = 2; i >= 0; i--) {
      const row = before.find((member) => member.callId === 'call-root-0-' + i)!;
      const card = [...cards.values()].find((member) => member.executionId === row.id)!;
      await f.runtime.answerInteraction({
        expectedStoreId: f.storeId,
        subjectId: 'owner',
        commandId: 'read-reverse-' + i,
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
    }
    await run;
    const after = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.read',
    );
    expect(after).toHaveLength(3);
    expect(after.every((row) => row.status === 'succeeded' && row.authorization?.dispatched)).toBe(
      true,
    );
    expect(f.reviewRequests()).toBe(0);
    for (const name of names) expect(readFileSync(target(f, name), 'utf8')).toBe(marker + name);
  } finally {
    if (run) void run.catch(() => {});
    await f.close();
  }
}, 30000);

test('manual ancestor mutation fences a descendant until the predecessor settles', async () => {
  const ancestor = (paths: Paths) => join(paths.root, 'external', 'parent');
  const descendant = (paths: Paths) => join(ancestor(paths), 'child.txt');
  const first = Promise.withResolvers<InteractionRecord>(),
    seen = new Set<string>();
  const f = await fixture({
    mode: 'accept_edits',
    program: (_body, step, _actor, paths) =>
      step === 0
        ? [
            { name: 'write_file', input: { path: ancestor(paths), content: 'parent is a file' } },
            {
              name: 'write_file',
              input: { path: descendant(paths), content: 'cannot write beneath a file' },
            },
          ]
        : null,
    batchAnswer(card) {
      if (card.definitionId !== 'files.write') return 'approve';
      seen.add(card.id);
      first.resolve(card);
      return 'hold';
    },
  });
  let run: Promise<unknown> | undefined;
  try {
    mkdirSync(join(f.root, 'external'));
    run = f.run();
    const card = await Promise.race([
      first.promise,
      run.then(() => {
        throw Error('missing ancestor approval');
      }),
    ]);
    for (let j = 0; j < 4; j++) {
      const pending = await f.runtime.listInteractions({
        expectedStoreId: f.storeId,
        sessionId: 's',
        state: 'pending',
      });
      expect(
        pending.interactions.filter((c) => c.definitionId === 'files.write').map((c) => c.id),
      ).toEqual([card.id]);
      await Bun.sleep(75);
    }
    await f.runtime.answerInteraction({
      expectedStoreId: f.storeId,
      subjectId: 'owner',
      commandId: 'ancestor-approved',
      presentationSessionId: card.presentationSessionId,
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    await run;
    const rows = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.write',
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.callId === 'call-root-0-0')?.status).toBe('succeeded');
    expect(rows.find((row) => row.callId === 'call-root-0-1')?.status).toBe('failed');
    expect(
      rows.find((row) => row.callId === 'call-root-0-1')?.authorization?.dispatched ?? false,
    ).toBe(false);
    expect(seen.size).toBe(1);
    expect(readFileSync(ancestor(f), 'utf8')).toBe('parent is a file');
    expect(existsSync(descendant(f))).toBe(false);
  } finally {
    if (run) void run.catch(() => {});
    await f.close();
  }
}, 30000);

test('an exact external read holds its card while trusted Shell and workspace reads finish', async () => {
  let release = false;
  const f = await fixture({
    mode: 'accept_edits',
    shellComparison: true,
    program: (_body, step, _actor, paths): Call[] | null =>
      step
        ? null
        : [
            { name: 'read_file', input: { path: join(paths.root, 'external.log') } },
            { name: 'exec_command', input: { cmd: 'wc -l sample.txt' } },
            { name: 'read_file', input: { path: 'lane.log' } },
          ],
    batchAnswer() {
      return release ? 'deny' : 'hold';
    },
  });
  try {
    writeFileSync(join(f.root, 'external.log'), 'NEVER_SENT');
    writeFileSync(join(f.workspace, 'sample.txt'), 'sample\n');
    writeFileSync(join(f.workspace, 'lane.log'), 'LANE_COMPLETE');
    const done = f.run();
    const end = Date.now() + 7000;
    let independent = false;
    while (Date.now() < end) {
      const tools = (await f.store.listExecutions('s')).filter((row) => row.kind === 'tool');
      if (
        tools.filter((row) => row.status === 'succeeded').length === 2 &&
        tools.some((row) => row.status === 'planned' && !row.authorization?.dispatched)
      ) {
        independent = true;
        break;
      }
      await Bun.sleep(35);
    }
    const observation = (await f.store.listExecutions('s')).map((row) => [
      row.definitionId,
      row.status,
      row.authorization?.dispatched,
    ]);
    release = true;
    await done;
    expect(independent, JSON.stringify(observation)).toBe(true);
    expect(f.requests).toHaveLength(1);
    const reads = (await f.store.listExecutions('s')).filter(
      (r) => r.definitionId === 'files.read',
    );
    expect(reads).toHaveLength(2);
    expect(reads.filter((r) => r.status === 'succeeded').map((r) => r.result)).toEqual([
      expect.objectContaining({ content: expect.stringContaining('LANE_COMPLETE') }),
    ]);
    expect(JSON.stringify(reads)).not.toContain('NEVER_SENT');
    await f.run('followup', 'Explain the previous reads.');
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).toContain('LANE_COMPLETE');
    expect(JSON.stringify(f.requests)).not.toContain('NEVER_SENT');
  } finally {
    await f.close();
  }
}, 30000);

test('a full pending window defers the next original without rejecting or dispatching it', async () => {
  const ids = new Set<string>();
  const full = Promise.withResolvers<InteractionRecord>();
  const f = await fixture({
    mode: 'accept_edits',
    program: (_body, step, _actor, paths) =>
      step
        ? null
        : Array.from({ length: 65 }, (_, index) => ({
            name: 'read_file',
            input: { path: join(paths.root, 'outside-' + index + '.txt') },
          })),
    batchAnswer(card) {
      if (ids.has(card.id)) return 'hold';
      ids.add(card.id);
      if (ids.size === 64) full.resolve(card);
      return ids.size === 65 ? 'deny' : 'hold';
    },
  });
  try {
    for (let i = 0; i < 65; i++)
      writeFileSync(join(f.root, 'outside-' + i + '.txt'), 'DO_NOT_READ');
    const run = f.run();
    const card = await Promise.race([full.promise, run]);
    if (!card) throw Error('Run ended before the approval window filled');
    expect(ids.size).toBe(64);
    // Release a single slot. A refusal would cancel the entire run.
    await f.runtime.cancelExecution({
      expectedStoreId: f.storeId,
      subjectId: 'owner',
      sessionId: 's',
      commandId: 'release-slot',
      executionId: card.executionId!,
    });
    await run;
    const reads = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.read',
    );
    expect(ids.size).toBe(65);
    expect(reads).toHaveLength(65);
    expect(reads.every((row) => !row.authorization?.dispatched)).toBe(true);
    expect(JSON.stringify(reads.map((row) => row.result))).not.toContain('interaction_limit');
  } finally {
    await f.close();
  }
}, 30000);
