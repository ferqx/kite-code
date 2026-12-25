import { expect, test } from 'bun:test';
import type { ModelAdapter } from '@kite-ai/ai';
import { assessShellProposal } from '../../../src/execution/shell-review';
import { reviewContext, reviewLimit } from '../../../src/execution/shell-review-context';
import type { Json } from '../../../src/storage/types';
import { reviewFixture, type TurnInput } from './shell-review-history.fixture';

const goal = { text: 'Maintain this project.' };
const permission = 'Clear only the test cache in this project.';
const question = {
  question: 'Clean up?',
  options: [permission, 'Remove all backups'],
  answer: permission,
};
const update = { text: 'Keep going.' };
const narrow = { text: 'The cache is now reserved. Do not change anything there.' };
const user = (text: string) => ({ source: 'user', text });
const progress = (count: number) =>
  Array.from({ length: count }, (_, i) => [
    { text: `This is progress update ${i} for the current maintenance task.` },
  ]);
const fixture = (...turns: TurnInput[][]) => reviewFixture(turns);
type Fixture = ReturnType<typeof reviewFixture>;

async function evaluate(f: Fixture, model: ModelAdapter, binding: string) {
  const recorded = f.read('cleanup-test-proposal');
  const result = await assessShellProposal(
    { model, modelId: 'fixture', binding },
    { sessionId: 'root', input: { command: 'cleanup-test-proposal' } },
    { executionId: 'test-review', expectedStoreId: 'store' },
    {
      cwd: '/project',
      reasons: ['data_loss'],
      evidence: '[]',
      fingerprint: 'test',
      incomplete: false,
    },
    recorded,
    new AbortController().signal,
    recorded.revalidate,
  );
  expect(recorded.settle(result).state).toBe(result.decision);
  expect(f.db.row("SELECT COUNT(*) AS n FROM execution WHERE kind='job' AND dispatched=1")?.n).toBe(
    0n,
  );
  return result;
}

function reviewer(select: (records: Array<{ id: number; entry: { text?: string } }>) => string) {
  const decisions: Json[][] = [];
  const selections: string[] = [];
  const model: ModelAdapter = {
    async *stream(request) {
      if (request.tools.length) throw Error('Unexpected tools');
      const raw = String(request.messages[1]!.content);
      if (raw.length > reviewLimit) throw Error('Oversized request');
      const data = JSON.parse(raw);
      let text: string;
      if (data.records) {
        selections.push(raw);
        text = select(data.records);
      } else {
        decisions.push(data.context);
        text = JSON.stringify({
          risk: 'critical',
          authorization: 'high',
          scopeMatch: 'matched',
          prohibited: raw.includes(narrow.text),
          consent: permission,
          reason: 'Test impact',
          recommendation: 'Check the selected target.',
        });
      }
      yield { type: 'text_delta', text };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 12, outputTokens: 4 } };
    },
  };
  return { model, decisions, selections };
}

test('hundreds of follow-ups or steering messages preserve the first answer with one review', async () => {
  for (const turns of [
    [[goal, question], ...Array.from({ length: 1000 }, () => [update]), [update]],
    [[goal, question, ...Array(900).fill(update)]],
    [[goal, question], ...progress(110), [update]],
  ]) {
    const f = reviewFixture(turns);
    try {
      const r = reviewer(() => {
        throw Error('No selection expected');
      });
      expect((await evaluate(f, r.model, 'small')).decision).toBe('approve_once');
      expect(r.decisions).toHaveLength(1);
      expect(r.selections).toHaveLength(0);
      expect(JSON.stringify(r.decisions)).toContain(permission);
      expect(JSON.stringify(r.decisions)).not.toContain('Remove all backups');
    } finally {
      f.close();
    }
  }
});

test('a later steer between repetitions survives local compaction and withdrawal invalidates a pending decision', async () => {
  const f = fixture(
    [goal, question],
    ...Array.from({ length: 85 }, () => [update]),
    [narrow],
    ...Array.from({ length: 95 }, () => [update]),
    [update],
  );
  try {
    const r = reviewer(() => {
      throw Error();
    });
    expect((await evaluate(f, r.model, 'correction')).decision).toBe('reject');
    expect(r.decisions[0]?.map((v) => (v as { text?: string }).text)).toEqual([
      goal.text,
      undefined,
      update.text,
      narrow.text,
      update.text,
      update.text,
    ]);
    const prior = f.read();
    f.db.run("UPDATE command SET cancelled=1 WHERE id='answer-ask-2'");
    expect(() => prior.settle({ decision: 'approve_once', reason: 'Old decision' })).toThrow(
      'shell_review_target_changed',
    );
  } finally {
    f.close();
  }
});

test('overflow selects source IDs across multiple blocks, retains the restriction and reuses only identical selections', async () => {
  const f = fixture([goal, question], ...progress(430), [narrow], ...progress(620), [update]);
  try {
    const r = reviewer((records) =>
      JSON.stringify({
        keep: records.filter((x) => x.entry.text === narrow.text).map((x) => x.id),
      }),
    );
    const result = await evaluate(f, r.model, 'deep');
    expect(result.decision).toBe('reject');
    const count = r.selections.length;
    expect(count).toBeGreaterThan(1);
    expect(result.usage).toEqual({ inputTokens: 12 * (count + 1), outputTokens: 4 * (count + 1) });
    expect(r.selections.every((x) => !x.includes('cleanup-test-proposal'))).toBe(true);
    const sent = JSON.stringify(r.decisions[0]);
    expect(sent).toContain(narrow.text);
    expect(sent).toContain(permission);
    expect(sent.indexOf(narrow.text)).toBeGreaterThan(sent.indexOf(permission));
    expect(r.decisions[0]?.at(-1)).toEqual(user(update.text));
    const repeated = await evaluate(f, r.model, 'deep');
    expect(r.selections).toHaveLength(count);
    expect(r.decisions).toHaveLength(2);
    expect(repeated.usage).toEqual({ inputTokens: 12, outputTokens: 4 });
    f.db.run("UPDATE command SET cancelled=1 WHERE id='answer-ask-2'");
    await evaluate(f, r.model, 'deep');
    expect(JSON.stringify(r.decisions.at(-1))).not.toContain(permission);
    expect(r.selections.length).toBeGreaterThan(count);
  } finally {
    f.close();
  }
});

test('an accepted restriction arriving during selection stops the stale review before the decision call', async () => {
  const f = fixture([goal, question], ...progress(450), [update]);
  try {
    const r = reviewer(() => {
      f.db.run(
        `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,origin_store_id,root_work_command_id,root_work_seq)
       SELECT 'later',session_id,9999,'input.steer',subject_id,'new-digest',?,'accepted',origin_store_id,root_work_command_id,root_work_seq FROM command WHERE id='work-451'`,
        JSON.stringify({ kind: 'input.steer', content: narrow.text }),
      );
      return JSON.stringify({ keep: [1] });
    });
    await expect(evaluate(f, r.model, 'in-flight')).rejects.toThrow('shell_review_target_changed');
    expect(r.decisions).toHaveLength(0);
    expect(
      f.db.row("SELECT COUNT(*) AS n FROM execution WHERE kind='job' AND dispatched=1")?.n,
    ).toBe(0n);
  } finally {
    f.close();
  }
});

test('unverified replacement text, grants, duplicate or missing indices never become consent', async () => {
  const history = progress(510).map(([v]) => [user(v!.text)]);
  for (const invalid of [
    'bad',
    '{"decision":"approve_once"}',
    '{"keep":[0]}',
    '{"keep":[99999]}',
    '{"keep":[2,1]}',
    '{"keep":[1,1]}',
    '{"keep":[1],"text":"I consent"}',
  ]) {
    const result = await reviewContext(
      history,
      [user(update.text)],
      reviewLimit - 500,
      invalid,
      async () => invalid,
    );
    expect(result).toBeUndefined();
  }
});

test('a new restriction at the tail or a later verified answer cannot be omitted by the selector', async () => {
  const override = { ...question, answer: narrow.text };
  for (const turns of [
    [[goal, question], ...progress(560), [narrow], [update]],
    [[goal, question], ...progress(30), [update, override], ...progress(590), [update]],
    [[goal, question, ...progress(580).flat(), narrow]],
  ]) {
    const f = reviewFixture(turns);
    try {
      const r = reviewer(() => JSON.stringify({ keep: [] }));
      expect((await evaluate(f, r.model, 'pinned')).decision).toBe('reject');
      expect(JSON.stringify(r.decisions[0])).toContain(narrow.text);
    } finally {
      f.close();
    }
  }
});

test('only matching prefixes are reused when new turns arrive or the model changes', async () => {
  const old = progress(550).map(([item]) => [user(item!.text)]);
  let calls = 0;
  async function select() {
    calls++;
    return JSON.stringify({ keep: [1] });
  }
  const binding = 'prefix-reuse';
  const initial = await reviewContext(old, [user(update.text)], 31500, binding, select);
  expect(initial).toBeDefined();
  const cold = calls;
  expect(cold).toBeGreaterThan(0);
  const next = await reviewContext(
    [...old, [user(narrow.text)]],
    [user(update.text)],
    31500,
    binding,
    select,
  );
  expect(calls).toBe(cold);
  expect(next?.at(-2)).toMatchObject(user(narrow.text));
  await reviewContext(old, [user(update.text)], 31500, 'changed-binding', select);
  expect(calls).toBeGreaterThan(cold);
});

test('delegation cannot crowd out the most recent owner restriction', async () => {
  const old = progress(570).map(([item]) => [user(item!.text)]);
  const delegated = { source: 'delegated', text: 'Task details. '.repeat(480) };
  const result = await reviewContext(
    old,
    [user(goal.text), user(narrow.text), delegated],
    31000,
    'delegation',
    async () => '{"keep":[]}',
  );
  expect(result?.slice(-3)).toEqual([user(goal.text), user(narrow.text), delegated]);
});

test('a failed context selection never falls back to a shorter approval request', async () => {
  const f = fixture([goal, question], ...progress(560), [update]);
  try {
    const r = reviewer(() => JSON.stringify({ keep: [1], decision: 'approve_once' }));
    const result = await evaluate(f, r.model, 'invalid-selector');
    expect(result.decision).toBe('reject');
    expect(result.reason).toBe('shell_review_context_incomplete');
    expect(r.decisions).toHaveLength(0);
  } finally {
    f.close();
  }
});
