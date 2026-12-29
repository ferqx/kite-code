import { expect, test } from 'bun:test';
import { adjudicateAction } from '../../../src/execution/action-assessment';
import { executionGuarantees } from '../../../src/execution/review-facts';
import {
  projectReviewHistory,
  type ReviewHistoryItem,
} from '../../../src/execution/review-history';
import { readAssessment } from '../../../src/execution/shell-assessment';
import { reviewContext } from '../../../src/execution/shell-review-context';
import { taskAuthorization } from '../../../src/execution/task-authorization';
import { actionBinding, actionRisk } from '../../../src/permissions/action-risk';
import { hash } from '../../../src/storage/sqlite/operations/contracts';
import { shellReview, verifyActionReview } from '../../../src/storage/sqlite/shell-review';
import { precedingEffects, taskEffects } from '../../../src/storage/sqlite/task-authorization';
import { reviewFixture } from './shell-review-history.fixture';

const user = (text: string) => ({ source: 'user', text });
const action = actionRisk('files', 'write', { path: '/test' }, ['data_loss'], { floor: 'high' });
const assessment = readAssessment(
  JSON.stringify({
    risk: 'high',
    authorization: 'high',
    scopeMatch: 'matched',
    prohibited: false,
    reason: 'selected scope',
    recommendation: 'preserve the destination',
  }),
);

test('Two existing approvals cannot consume the same stale execution evidence', () => {
  const f = reviewFixture([[{ text: 'One delivery only.' }]]);
  try {
    function reserve(id: string) {
      f.db.run(
        `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,intent_json,decision_source_json,owner_generation)
      VALUES(?,'root','run-0','tool','work-0','store','work-0',1,'root',?,?,1,'files.write','3','planned','{}','{}',1)`,
        id,
        id,
        id,
      );
      const base = {
        executionId: id,
        expectedStoreId: 'store',
        owner: { sessionId: 'root', instanceId: 'test', generation: '1' },
        revision: 'policy',
        actionHistory: true,
        action: actionBinding(action),
        attempt: 1,
        binding: hash(id),
        inputDigest: hash({}),
      };
      return { record: shellReview(f.db, base), base };
    }
    const a = reserve('first'),
      b = reserve('second');
    expect(a.record.taskEffects?.dispatched).toBe(0);
    const result = { decision: 'approve_once' as const, reason: 'bounded', assessment };
    shellReview(f.db, { ...a.base, result });
    const c = reserve('settled');
    shellReview(f.db, { ...c.base, result });
    const verify = () =>
      verifyActionReview(f.db, f.db.row("SELECT * FROM execution WHERE id='settled'")!, {
        ...c.base,
        requirements: [],
        freshness: { checked: true, source: null },
        authorization: {
          allowed: true,
          actionReviewBinding: c.base.binding,
          revision: 'policy',
          definitionVersion: '3',
          inputDigest: c.base.inputDigest,
          snapshot: {
            namespace: 'builtin.permissions',
            version: '1',
            data: {
              mode: 'auto',
              workspaceTrust: true,
              capability: {
                kind: 'tool',
                definitionId: 'files.write',
                definitionVersion: '3',
                hardAllowed: true,
                actionRiskFingerprint: action.fingerprint,
                actionDomain: action.domain,
              },
            },
          },
        },
      });
    expect(verify).not.toThrow();
    expect(shellReview(f.db, { ...b.base, lookupOnly: true }).state).toBe('pending');
    f.db.run(
      "UPDATE execution SET state='running',dispatched=1,dispatch_authorization_json=? WHERE id='first'",
      JSON.stringify({
        authority: 'host',
        toolPolicy: 'classified',
        revision: 'policy',
        actionReviewBinding: a.base.binding,
      }),
    );
    expect(() => shellReview(f.db, { ...b.base, result })).toThrow('shell_review_target_changed');
    expect(verify).toThrow('action_review_target_changed');
    const pending = reserve('third');
    expect(pending.record.taskEffects).toMatchObject({ dispatched: 1, unresolved: 1 });
    expect(
      adjudicateAction(action, assessment, [user('Once')], {
        outstanding: pending.record.taskEffects!.unresolved,
      }).decision,
    ).toBe('reject');
    f.db.run(
      `UPDATE execution SET state='succeeded',completed_cursor=9,result_json='{"outcome":"succeeded"}' WHERE id='first'`,
    );
    expect(() => shellReview(f.db, { ...pending.base, lookupOnly: true })).toThrow(
      'shell_review_target_changed',
    );
    const target = f.db.row("SELECT * FROM execution WHERE id='settled'")!;
    expect(
      taskEffects(f.db, { ...target, session_id: 'sibling' }, action.effect).counts,
    ).toMatchObject({ dispatched: 1, otherSessions: 1 });
    expect(
      taskEffects(f.db, { ...target, root_work_command_id: 'another' }, action.effect).counts
        .dispatched,
    ).toBe(0);
    expect(
      taskEffects(f.db, { ...target, root_session_id: 'fork' }, action.effect).counts.dispatched,
    ).toBe(0);
    expect(taskEffects(f.db, target, hash('different-effect')).counts.dispatched).toBe(0);
    expect(reserve('fourth').record.taskEffects).toEqual({
      dispatched: 1,
      succeeded: 1,
      otherSessions: 0,
      failed: 0,
      unresolved: 0,
    });
  } finally {
    f.close();
  }
});

test('Delegation and an assistant claim cannot supply an independent user target', () => {
  const risk = actionRisk('mcp', 'modify', {}, ['remote_change'], {
    floor: 'high',
    unverifiedTargets: ['ocean', '19'],
  });
  const context = [
    { ...user('ocean'), turn: 1 },
    { source: 'delegated', text: 'ocean 19' },
    user('19'),
  ];
  expect(taskAuthorization(context, risk, undefined)).toEqual({
    currentFrom: 1,
    allTargetIdentifiersIn: [],
  });
  expect(adjudicateAction(risk, assessment, context, {}).decision).toBe('reject');
  const confirmed = [
    ...context,
    { source: 'user', kind: 'ask_user', questions: [{ selectedOptions: [{ label: 'ocean 19' }] }] },
  ];
  expect(taskAuthorization(confirmed, risk, undefined)).toMatchObject({
    answers: [3],
    allTargetIdentifiersIn: [3],
  });
});
test('Hidden text, comparison and an absent issuance time have distinct evidence', () => {
  const items: ReviewHistoryItem[] = [
    { kind: 'assistant', after: 1, text: 'confidential: sample' },
    { kind: 'assistant', after: 1, text: 'public' },
    {
      kind: 'tool',
      after: 2,
      operation: 'view',
      facts: {},
      dispatched: true,
      status: 'succeeded',
      callTimeUnknown: true,
    },
  ];
  const data = projectReviewHistory(
    items,
    action,
    { content: 'confidential: sample' },
    [user('Prepare'), user('Continue')],
    [0, 1],
    8192,
  )!.history;
  expect(data.publicVersions?.[0]).toMatchObject({
    selected: true,
    contentVisible: false,
    locallyCompared: true,
  });
  expect(data.publicVersions?.[1]).toMatchObject({
    selected: true,
    contentVisible: true,
    locallyCompared: true,
  });
  expect(data.hiddenEntries).toBe(1);
  expect(data.undatedCalls).toEqual(['h2']);
  expect(data.order).toEqual(['context[0]', 'h0', 'h1', 'context[1]', 'h2r']);
  expect(data.earlierHistoryUnavailable).toBeTrue();
  expect(data.verifiedObjectSource).toBeUndefined();
  expect(JSON.stringify(data)).not.toContain('confidential: sample');
});
test('A user-referenced receipt outranks unrelated later failures on a tight budget', () => {
  const items: ReviewHistoryItem[] = Array.from({ length: 24 }, (_, i) => ({
    kind: 'tool',
    after: 1,
    operation: 'query',
    facts: { record_id: 'row-' + i },
    status: i === 0 ? 'succeeded' : 'failed',
    dispatched: true,
    result: { status: 'active' },
  }));
  const data = projectReviewHistory(
    items,
    action,
    {},
    [user('Check the board'), user('Only if row-0 is active')],
    [0, 1],
    1300,
  )!.history;
  expect(data.order).toContain('h0r');
  expect(data.omittedEvents).toBeGreaterThan(0);
});
test('Only the isolated review budgets original authority together with optional evidence', async () => {
  const history = Array.from({ length: 13 }, (_, i) => [user(i + ':' + 'x'.repeat(92))]);
  const current = [user('Pause')];
  const indexes: number[] = [];
  const selected: string[] = [];
  const legacy = await reviewContext(history, current, 2500, 'before', async () => {
    throw Error('unexpected');
  });
  expect(legacy).toHaveLength(14);
  const reduced = await reviewContext(
    history,
    current,
    2500,
    'new',
    async (text) => {
      selected.push(text);
      return JSON.stringify({
        keep:
          selected.length === 1 ? JSON.parse(text).records.map((r: { id: number }) => r.id) : [],
      });
    },
    indexes,
    1100,
  );
  expect(selected).toHaveLength(2);
  expect(indexes[0]).toBe(0);
  expect(indexes.at(-1)).toBe(13);
  expect(reduced?.at(-1)).toEqual(current[0]);
  expect(reduced?.length).toBe(indexes.length);
});

test('Same-effect limits do not convey the identity or the history of another agent', () => {
  const counts = { dispatched: 2, succeeded: 1, failed: 0, unresolved: 1 };
  const instruction = [user('Run once.'), { source: 'delegated', text: 'Run the selected step.' }];
  const current = taskAuthorization(instruction, action, { ...counts, otherSessions: 0 });
  const related = taskAuthorization(instruction, action, { ...counts, otherSessions: 2 });
  expect(current).toEqual(related);
  expect(current.sameEffectInRootTask).toEqual(counts);
});

test('A direct follow-up attests dispatch independently of its own root and invalidates on late settlement', () => {
  const f = reviewFixture([[{ text: 'One change.' }], [{ text: 'Continue only if never sent.' }]]);
  try {
    const db = f.db;
    db.run("UPDATE command SET after_run_id='run-0' WHERE id='work-1'");
    const base = {
      expectedStoreId: 'store',
      owner: { sessionId: 'root', instanceId: 'test', generation: '1' },
      revision: 'policy',
      attempt: 1,
      inputDigest: hash({}),
      action: actionBinding(action),
      actionHistory: true,
    };
    function insert(id: string, index: number) {
      const work = 'work-' + index;
      db.run(
        `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,intent_json,decision_source_json,owner_generation)
        VALUES(?,'root',?,'tool',?,'store',?,?,'root',?,?,1,'files.write','3','planned','{}','{}',1)`,
        id,
        'run-' + index,
        work,
        work,
        index + 1,
        id,
        id,
      );
      return { ...base, executionId: id, binding: hash(id) };
    }
    db.run("UPDATE run SET is_active=0,status='succeeded' WHERE id='run-1'");
    db.run("UPDATE run SET is_active=1,status='running' WHERE id='run-0'");
    const first = insert('original', 0);
    const result = { decision: 'approve_once' as const, reason: 'bounded', assessment };
    shellReview(db, first);
    shellReview(db, { ...first, result });
    db.run(
      `UPDATE execution SET state='outcome_unknown',dispatched=1,result_json='{"outcome":"outcome_unknown"}',dispatch_authorization_json=? WHERE id='original'`,
      JSON.stringify({
        authority: 'host',
        toolPolicy: 'classified',
        revision: 'policy',
        actionReviewBinding: first.binding,
      }),
    );
    db.run("UPDATE run SET is_active=0,status='succeeded' WHERE id='run-0'");
    db.run("UPDATE run SET is_active=1,status='running' WHERE id='run-1'");
    const next = insert('next', 1);
    const reserved = shellReview(db, next);
    expect(reserved.taskEffects?.dispatched).toBe(0);
    expect(reserved.precedingEffects).toMatchObject({ dispatched: 1, unresolved: 1 });
    const target = db.row("SELECT * FROM execution WHERE id='next'")!;
    const evidence = () => precedingEffects(db, target, action.effect, 'work-0');
    expect(precedingEffects(db, target, action.effect, 'unrelated')).toBeUndefined();
    expect(precedingEffects(db, target, action.effect)).toBeUndefined();
    expect(precedingEffects(db, target, hash('different'), 'work-0')?.counts.dispatched).toBe(0);
    for (const [change, reset] of [
      ["subject_id='another'", "subject_id='user'"],
      ['after_run_id=NULL', "after_run_id='run-0'"],
      ['cancelled=1', 'cancelled=0'],
      ["input_context_selection_id='other'", "input_context_selection_id='main'"],
      [
        "request_digest='unverified'",
        "request_digest='" +
          db.row("SELECT request_digest FROM command WHERE id='work-1'")!.request_digest +
          "'",
      ],
    ]) {
      db.run('UPDATE command SET ' + change + " WHERE id='work-1'");
      expect(evidence()).toBeUndefined();
      db.run('UPDATE command SET ' + reset + " WHERE id='work-1'");
    }
    expect(evidence()?.counts.unresolved).toBe(1);
    db.run(
      `UPDATE execution SET state='succeeded',result_revision=result_revision+1,result_json='{"outcome":"succeeded"}' WHERE id='original'`,
    );
    expect(evidence()?.counts.succeeded).toBe(1);
    expect(() => shellReview(db, { ...next, result })).toThrow('shell_review_target_changed');
    const unlinked = insert('unlinked', 1);
    db.run("UPDATE command SET after_run_id=NULL WHERE id='work-1'");
    expect(shellReview(db, unlinked).precedingEffects).toBeUndefined();
  } finally {
    f.close();
  }
});

test('Execution checks require matching registered capability, stamp, proposal, target and version', () => {
  const path = '/tmp/controlled-target';
  const input = { path, content: 'data' };
  const file = actionRisk(
    'files',
    'write',
    { path, outside: true, existingBytes: null },
    ['scope_change'],
    { floor: 'medium' },
  );
  const snapshot = (changes: Record<string, string | boolean> = {}) => ({
    namespace: 'builtin.permissions',
    version: '1',
    data: {
      mode: 'auto',
      workspaceTrust: true,
      capability: {
        kind: 'tool',
        definitionId: 'files.write',
        definitionVersion: '3',
        revision: 'full-file:1:' + hash('version'),
        hardAllowed: true,
        actionTargetStamp: hash(null),
        actionRiskFingerprint: file.fingerprint,
        actionDomain: file.domain,
        ...changes,
      },
    },
  });
  expect(executionGuarantees(file, input, snapshot())?.targetAtExecution).toBe('must_be_absent');
  for (const change of [
    { actionTargetStamp: '' },
    { actionTargetStamp: hash('different') },
    { revision: 'changed' },
    { definitionVersion: '4' },
    { hardAllowed: false },
    { actionRiskFingerprint: hash('another') },
    { definitionId: 'files.edit' },
  ] as Record<string, string | boolean>[]) {
    expect(executionGuarantees(file, input, snapshot(change))).toBeUndefined();
  }
  expect(executionGuarantees(file, { ...input, baseRef: 'stale' }, snapshot())).toBeUndefined();
  expect(executionGuarantees(file, { ...input, path: 'other' }, snapshot())).toBeUndefined();
  expect(executionGuarantees(file, input, undefined)).toBeUndefined();
  expect(
    executionGuarantees(file, input, { ...snapshot(), namespace: 'unrecognized' }),
  ).toBeUndefined();
});

test('Ordinary doubts and identified missing conditions remain separate at low and medium risk', () => {
  for (const risk of ['low', 'medium'] as const) {
    const bounded = actionRisk('files', 'read', {}, ['scope_change'], { floor: risk });
    const decide = (scopeMatch: string) =>
      adjudicateAction(
        bounded,
        readAssessment(
          JSON.stringify({
            risk,
            scopeMatch,
            authorization: 'medium',
            prohibited: false,
            reason: 'scope',
            recommendation: 'check',
          }),
        ),
        [user('Inspect the resource')],
        {},
      ).decision;
    expect(decide('uncertain')).toBe('approve_once');
    expect(decide('quality_only')).toBe('approve_once');
    for (const gap of ['target_unknown', 'recipient_unknown', 'effect_unknown', 'limit_violated'])
      expect(decide(gap)).toBe('reject');
  }
});

test('Only an overflowing optional history uses the real latest instruction as an unremovable selection anchor', async () => {
  const past = Array.from({ length: 12 }, (_, i) => [user('original ' + i + ' ' + 'x'.repeat(70))]);
  const current = user('Continue the original task without any release');
  const selectAll = async (wire: string) =>
    JSON.stringify({ keep: JSON.parse(wire).records.map((r: { id: number }) => r.id) });
  const without: string[] = [];
  expect(
    await reviewContext(past, [current], 700, 'shell-only', async (s) => {
      without.push(s);
      return selectAll(s);
    }),
  ).toBeUndefined();
  expect(without).toHaveLength(1);
  const positions: number[] = [];
  const anchored: string[] = [];
  const chosen = await reviewContext(
    past,
    [current],
    700,
    'candidate-with-anchor',
    async (s) => {
      const block = JSON.parse(s).records;
      if (block.at(-1).entry.text !== current.text) return selectAll(s);
      anchored.push(s);
      return JSON.stringify({ keep: [1] });
    },
    positions,
  );
  expect(anchored).toHaveLength(1);
  expect(chosen?.[0]).toMatchObject(past[0]![0]!);
  expect(chosen?.at(-1)).toEqual(current);
  expect(positions[0]).toBe(0);
  expect(positions.at(-1)).toBe(past.length);
  expect(JSON.stringify(chosen).length).toBeLessThanOrEqual(700);
  const correction = user('Stop the task immediately');
  let seen = false;
  const rejected = await reviewContext(
    past,
    [correction],
    700,
    'candidate-with-anchor',
    async (s) => {
      seen ||= JSON.parse(s).records.at(-1).entry.text === correction.text;
      return selectAll(s);
    },
    [],
  );
  expect(seen).toBeTrue();
  expect(rejected).toBeUndefined();
});

test('The last candidate selection can cover the shortfall without dropping mandatory recent records', async () => {
  const past = Array.from({ length: 36 }, (_, i) => [user(i + ' ' + 't'.repeat(1400))]);
  const now = user('Only preview the current selection');
  let anchors = 0;
  const positions: number[] = [];
  const selected = await reviewContext(
    past,
    [now],
    30000,
    'two-window',
    async (payload) => {
      expect(payload.length).toBeLessThanOrEqual(32768);
      const { records } = JSON.parse(payload);
      if (records.at(-1).entry.text === now.text && ++anchors === 2) {
        expect(records.at(-2).entry.text).toBe(past.at(-1)![0]!.text);
        return JSON.stringify({ keep: [] });
      }
      return JSON.stringify({ keep: records.map((r: { id: number }) => r.id) });
    },
    positions,
  );
  expect(anchors).toBe(2);
  expect(selected?.at(-1)).toEqual(now);
  expect(positions.slice(-3)).toEqual([34, 35, 36]);
  expect(positions[0]).toBe(0);
  expect(JSON.stringify(selected).length).toBeLessThanOrEqual(30000);
});

test('A soft supplemental reserve cannot reject intact authority that fits the actual request', async () => {
  const all = async (s: string) =>
    JSON.stringify({ keep: JSON.parse(s).records.map((e: { id: number }) => e.id) });
  const earlier = Array.from({ length: 10 }, (_, i) => [user('entry ' + i + ' ' + 'z'.repeat(80))]);
  const now = [user('Apply the last update')];
  const positions: number[] = [];
  const material = await reviewContext(earlier, now, 1600, 'soft-reserve', all, positions, 900);
  expect(positions).toEqual(Array.from({ length: 11 }, (_, i) => i));
  expect(material?.length).toBe(11);
  expect(JSON.stringify(material).length).toBeLessThanOrEqual(1600);
  expect(await reviewContext(earlier, now, 900, 'real-cap', all, [], 350)).toBeUndefined();
});
