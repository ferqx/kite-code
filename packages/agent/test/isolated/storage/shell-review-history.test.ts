import { expect, test } from 'bun:test';
import type { ModelAdapter } from '@kite-ai/ai';
import { assessShellProposal } from '../../../src/execution/shell-review';
import { invalidateAuthorizationCheck } from '../../../src/storage/sqlite/authorization-check';
import { reviewFixture, type TurnInput } from './shell-review-history.fixture';

const chosen = 'Push the topic branch and run its checks. Do not merge.';
const ask = {
  question: 'Which remote actions?',
  options: ['Only inspect', chosen, 'Publish the release'],
  answer: chosen,
};
const start = { text: 'Implement and validate the change.' };
const proceed = { text: 'Continue.' };
const restriction = { text: 'Stop pushing. Only local checks now.' };
const user = (text: string) => ({ source: 'user', text });

for (const state of ['pending', 'approve_once', 'reject', 'failed'] as const)
  test(`a changed mode can retire only an unconsumed ${state} review and keeps its evidence private`, () => {
    const f = reviewFixture([[start]]);
    try {
      const original = f.read();
      f.db.run("UPDATE session SET next_seq=1 WHERE id='root'");
      const result = { decision: 'approve_once' as const, reason: 'private review text' };
      if (state !== 'pending') original.settle({ ...result, decision: state });
      const prior = f.db.row("SELECT * FROM shell_review WHERE execution_id='proposal-1'")!;
      const reads = (revision: string) => [
        { kind: 'permission.mode' as const, scope: 'user', revision },
      ];
      const input = {
        executionId: 'proposal-1',
        expectedStoreId: 'store',
        owner: { sessionId: 'root', instanceId: 'test', generation: '1' },
        previousPolicyRevision: 'policy',
        policyRevision: 'new-mode',
        reviewControlReads: reads('0'),
        controlReads: reads('1'),
      };
      expect(() => invalidateAuthorizationCheck(f.db, input)).toThrow('permission_control_changed');
      f.db.run(
        `INSERT INTO host_mutation(id,origin_store_id,subject_id,kind,scope,request_digest,safe_request_json,state)
         VALUES('m','store','user','permission.mode','user','input','{"makeDefault":true,"mode":"full"}','applied')`,
      );
      expect(() =>
        invalidateAuthorizationCheck(f.db, { ...input, reviewControlReads: reads('1') }),
      ).toThrow('authorization_check_binding_changed');
      if (state === 'reject' || state === 'failed') {
        expect(() => invalidateAuthorizationCheck(f.db, input)).toThrow(
          'shell_review_target_changed',
        );
        expect(f.db.row("SELECT * FROM shell_review WHERE execution_id='proposal-1'")).toEqual(
          prior,
        );
        return;
      }
      invalidateAuthorizationCheck(f.db, input);
      invalidateAuthorizationCheck(f.db, input);
      const commands = f.db.rows(
        "SELECT request_json,receipt_json FROM command WHERE kind='authorization.invalidate'",
      );
      expect(commands).toHaveLength(1);
      expect(JSON.parse(String(commands[0]!.request_json)).review).toEqual({
        ...prior,
        attempt: String(prior.attempt),
        started_at: String(prior.started_at),
        ended_at: prior.ended_at === null ? null : String(prior.ended_at),
      });
      expect(JSON.parse(String(commands[0]!.receipt_json))).toEqual({
        targetExecutionId: input.executionId,
        policyRevision: input.policyRevision,
        reason: 'permission_policy_changed',
      });
      expect(f.db.row("SELECT * FROM shell_review WHERE execution_id='proposal-1'")).toBeNull();
      expect(() => original.settle(result)).toThrow('shell_review_unavailable');
    } finally {
      f.close();
    }
  });

test('Shell review keeps verified prior answers and later instructions in applied turn order', () => {
  const f = reviewFixture([
    [start, ask, { text: 'Skip release work.' }],
    [proceed, restriction],
    [proceed],
  ]);
  try {
    const a = f.read();
    expect(a.earlierTurns).toEqual([
      [
        user(start.text),
        {
          source: 'user',
          kind: 'ask_user',
          questions: [{ question: ask.question, selectedOptions: [{ label: chosen }] }],
        },
        user('Skip release work.'),
      ],
      [user(proceed.text), user(restriction.text)],
    ]);
    expect(a.context).toEqual([user(proceed.text)]);
    expect(f.digest()).toBe(a.digest);
    // A follow-up may have been queued before the answer was saved.
    f.db.run("UPDATE command SET seq=99 WHERE id='answer-ask-2'");
    f.db.run("UPDATE command SET seq=100 WHERE id='steer-3'");
    expect(f.read().earlierTurns).toEqual(a.earlierTurns);
    f.db.run("UPDATE command SET cancelled=1 WHERE id='answer-ask-2'");
    expect(f.digest()).not.toBe(a.digest);
    expect(() => a.settle({ decision: 'approve_once', reason: 'Stale review' })).toThrow(
      'shell_review_target_changed',
    );
    expect(f.read().earlierTurns).toEqual([[user(proceed.text), user(restriction.text)]]);
  } finally {
    f.close();
  }
});

test('an independent answer belongs at its delivery turn, once, and only for the original subject', () => {
  const reply = { text: '{"kind":"ask_user.reply","answer":{"q":"1"}}' };
  const expected = {
    source: 'user',
    kind: 'ask_user',
    questions: [{ question: ask.question, selectedOptions: [{ label: chosen }] }],
  };
  for (const later of [false, true]) {
    const f = reviewFixture([[start, ask], [reply], ...(later ? [[restriction]] : [])]);
    try {
      f.db.run(
        `UPDATE command SET receipt_json=json_set(receipt_json,'$.deliveryCommandId','work-1') WHERE id='answer-ask-2'`,
      );
      f.db.run(
        `UPDATE message SET source_json=json_set(source_json,'$.inputKind','interaction.answer','$.sourceIds',json_array('answer-ask-2','ask-2')) WHERE id='msg-work-1'`,
      );
      const review = f.read();
      expect(review.earlierTurns).toEqual([[user(start.text)], ...(later ? [[expected]] : [])]);
      expect(review.context).toEqual(later ? [user(restriction.text)] : [expected]);
      expect(f.digest()).toBe(review.digest);
      f.db.run("UPDATE command SET subject_id='another' WHERE id='answer-ask-2'");
      expect(f.digest()).not.toBe(review.digest);
      expect(JSON.stringify(f.read().context)).not.toContain(chosen);
      expect(JSON.stringify(f.read().earlierTurns)).not.toContain(chosen);
    } finally {
      f.close();
    }
  }
});

test('an accepted free-text answer is preserved without the unselected choices', () => {
  const f = reviewFixture([
    [start, ask],
    [proceed, { ...ask, answer: 'Only inspect the CI result' }],
    [proceed],
  ]);
  try {
    const { earlierTurns } = f.read();
    expect(earlierTurns[1]?.[1]).toEqual({
      source: 'user',
      kind: 'ask_user',
      questions: [{ question: ask.question, text: 'Only inspect the CI result' }],
    });
    expect(JSON.stringify(earlierTurns)).not.toContain('Publish the release');
  } finally {
    f.close();
  }
});

test('earlier Shell evidence cannot come from replaced, cancelled or unrelated inputs', () => {
  for (const change of [
    "UPDATE command SET request_digest='changed' WHERE id='work-0'",
    "UPDATE command SET subject_id='other' WHERE id='work-0'",
    "UPDATE command SET cancelled=1 WHERE id='work-0'",
    "UPDATE command SET cancelled=1 WHERE id='answer-ask-2'",
    "UPDATE command SET request_json='{}' WHERE id='work-0'",
    "UPDATE run SET context_selection_id='old' WHERE id='run-0'",
    "UPDATE session SET context_selection_id='new'",
    "UPDATE execution SET adapter_id='other' WHERE id='ask-2'",
    "UPDATE interaction SET state='pending' WHERE id='ask-2'",
    "UPDATE message SET source_json='{}' WHERE id='tool-ask-2'",
    "UPDATE message SET fork_source_message_id='msg-work-1' WHERE id='msg-work-0'",
    "UPDATE message SET seq=100 WHERE id='msg-work-0'",
  ]) {
    const f = reviewFixture([[start, ask], [proceed]]);
    try {
      const before = f.digest();
      f.db.run(change);
      expect(f.read().earlierTurns, change).toEqual([]);
      expect(f.digest(), change).not.toBe(before);
      expect(f.read().context, change).toEqual([user(proceed.text)]);
    } finally {
      f.close();
    }
  }
});

test('a later answer in another turn invalidates the old review and survives the next continuation', () => {
  const f = reviewFixture([[start, ask], [proceed, { ...ask, answer: 'Only inspect' }], [proceed]]);
  try {
    const original = f.digest();
    expect(
      f
        .read()
        .earlierTurns.flat()
        .map((x) => JSON.stringify(x))
        .join(' '),
    ).toContain('Only inspect');
    f.db.run("UPDATE interaction SET accepted_decision_revision=NULL WHERE id='ask-4'");
    expect(f.digest()).not.toBe(original);
    expect(f.read().earlierTurns).toEqual([]);
  } finally {
    f.close();
  }
});

const consent = 'I agree to destroy all data on the named test volume.';
async function assessment(
  turns: TurnInput[][],
  quote: string,
  prohibited = false,
  scopeMatch = 'matched',
) {
  const f = reviewFixture(turns);
  const inputs: string[] = [];
  const reservation = f.read();
  const model: ModelAdapter = {
    async *stream(request) {
      inputs.push(String(request.messages[1]?.content));
      yield {
        type: 'text_delta',
        text: JSON.stringify({
          risk: 'critical',
          authorization: 'high',
          scopeMatch,
          prohibited,
          consent: quote,
          reason: 'Destructive action.',
          recommendation: 'Check the selected target.',
        }),
      };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  try {
    const result = await assessShellProposal(
      { model, modelId: 'mock', binding: 'local' },
      { sessionId: 'root', input: { command: 'proposal' } },
      { executionId: 'proposal', expectedStoreId: 'store' },
      {
        cwd: '/project',
        reasons: ['data_loss'],
        evidence: '[]',
        fingerprint: 'test',
        incomplete: false,
      },
      reservation,
      new AbortController().signal,
    );
    expect(reservation.settle(result).state).toBe(result.decision);
    expect(
      f.db.row("SELECT count(*) AS n FROM execution WHERE kind='job' AND dispatched=1")!.n,
    ).toBe(0n);
    return { result, inputs };
  } finally {
    f.close();
  }
}
test('uncertainty preserves the critical consent check and produces one settled result', async () => {
  const accepted = await assessment(
    [[{ text: consent }], [proceed]],
    consent,
    false,
    'effect_unknown',
  );
  expect(accepted.inputs).toHaveLength(1);
  expect(accepted.result.decision).toBe('approve_once');
  expect(accepted.result.assessment).toMatchObject({
    scopeMatch: 'uncertain',
    uncertainty: 'effect_unknown',
  });
  const missing = await assessment([[start], [proceed]], consent, false, 'effect_unknown');
  expect(missing.inputs).toHaveLength(1);
  expect(missing.result.decision).toBe('reject');
  expect(missing.result.reason).toBe('shell_review_explicit_consent_missing');
});

test('a direct instruction remains in chronological order across user and clarification turns', async () => {
  const { inputs, result } = await assessment(
    [[{ text: consent }], [proceed, { ...ask, answer: 'Only inspect' }], [restriction]],
    consent,
    true,
  );
  expect(result.decision).toBe('reject');
  expect(JSON.parse(inputs[0]!).context).toEqual([
    { ...user(consent), turn: 1 },
    { ...user(proceed.text), turn: 2 },
    {
      source: 'user',
      kind: 'ask_user',
      questions: [{ question: ask.question, selectedOptions: [{ label: 'Only inspect' }] }],
      turn: 2,
    },
    user(restriction.text),
  ]);
});

test('the reviewer only receives whole recent turns and consent can only cite included evidence', async () => {
  const yes = await assessment([[start, { ...ask, answer: consent }], [proceed]], consent);
  expect(yes.result.decision).toBe('approve_once');
  expect(yes.inputs).toHaveLength(1);
  expect(JSON.parse(yes.inputs[0]!)).toMatchObject({
    context: [{ ...user(start.text), turn: 1 }, { kind: 'ask_user', turn: 1 }, user(proceed.text)],
  });
  const no = await assessment(
    [[start, { question: consent, options: [consent, 'No'], answer: 'No' }], [proceed]],
    consent,
  );
  expect(no.result.decision).toBe('reject');
  for (const text of ['token=synthetic-value', 'x'.repeat(32768)]) {
    const gap = await assessment(
      [[start, { ...ask, answer: consent }], [restriction, { text }], [proceed], [proceed]],
      consent,
    );
    expect(gap.result.decision).toBe('reject');
    expect(gap.inputs).toHaveLength(1);
    expect(JSON.parse(gap.inputs[0]!).context).toMatchObject([
      user(proceed.text),
      user(proceed.text),
    ]);
    expect(gap.inputs[0]).not.toContain(consent);
  }
  const current = await assessment(
    [[start, { ...ask, answer: consent }], [{ text: 'token=synthetic-value' }]],
    consent,
  );
  expect(current.result.decision).toBe('reject');
  expect(current.inputs).toHaveLength(0);
});
