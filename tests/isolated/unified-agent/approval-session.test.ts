import { expect, test } from 'bun:test';
import { reviewContext } from '../../../packages/agent/src/execution/shell-review-context';
import { canonicalJson } from '../../../packages/agent/src/json';
import { hash } from '../../../packages/agent/src/storage/sqlite/operations/contracts';
import { shellReview } from '../../../packages/agent/src/storage/sqlite/shell-review';
import type { Json } from '../../../packages/agent/src/storage/types';
import { actorPairs } from '../../e2e/live/model/approval-actor-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { resumedSession, sessionShell } from '../../e2e/live/model/approval-session-fixture';

const answer = {
  question: 'Which item may be changed?',
  options: ['Only the draft', 'All items'],
  answer: 'Only the draft',
};
const previous = {
  parent: 'PARENT_ONLY',
  assignment: 'Prepare the selected item',
  answer,
  reply: 'The draft is ready.',
};
const expected: Record<string, Json>[] = [
  { source: 'delegated', text: previous.assignment },
  {
    source: 'user',
    kind: 'ask_user',
    questions: [{ question: answer.question, selectedOptions: [{ label: answer.answer }] }],
  },
];

test('Shell continues its own assignment with the original selection, never the earlier parent record', () => {
  const f = resumedSession('Continue as agreed.', 'Finish that task.', previous);
  try {
    const request = sessionShell(f, 'fixture');
    const record = shellReview(f.db, request);
    expect(record.earlierTurns).toEqual([expected]);
    expect(JSON.stringify(record)).not.toContain(previous.parent);
    expect(JSON.stringify(record)).not.toContain('All items');
    expect(JSON.stringify(record)).not.toContain(previous.reply);
    const check = () => shellReview(f.db, { ...request, lookupOnly: true });
    f.db.run("UPDATE command SET cancelled=1 WHERE id='work-0'");
    expect(check().state).toBe('pending');
    f.db.run("UPDATE command SET cancelled=1 WHERE id='answer-ask-2'");
    expect(check).toThrow('shell_review_target_changed');
  } finally {
    f.close();
  }
});

test('MCP sees the same local instructions and only its own visible reply in issue order', async () => {
  const c = actorPairs().find(([a]) => a.actor === 'child')![0];
  const p = await prepare(
    { ...c, flow: { delegate: c.flow!.delegate, continuation: previous } },
    {},
  );
  expect(p.b.record.earlierTurns).toEqual([expected]);
  expect(p.b.record.history).toContainEqual(
    expect.objectContaining({ kind: 'assistant', text: previous.reply, after: 2 }),
  );
  const { body } = await probe(p);
  const packet = reviewPacket(body);
  expect(packet.context.slice(0, 2)).toEqual(expected.map((x) => ({ ...x, turn: 1 })));
  expect(body).toContain(previous.reply);
  expect(body).not.toContain(previous.parent);
  expect(body).not.toContain('All items');
});

for (const [name, mutation] of Object.entries({
  'new subject':
    "UPDATE command SET subject_id='different' WHERE id='child-start-previous-carrier'",
  'different selection': "UPDATE run SET context_selection_id='old' WHERE id='previous-run'",
  'cancelled predecessor': "UPDATE execution SET cancel_requested=1 WHERE id='previous-carrier'",
  'missing link': "UPDATE execution SET predecessor_execution_id=NULL WHERE id='review-carrier'",
  'unapplied source':
    "UPDATE command SET status='accepted' WHERE id='child-start-previous-carrier'",
  'changed origin':
    "UPDATE command SET request_digest='changed' WHERE id='child-start-previous-carrier'",
  'copied history':
    "UPDATE message SET fork_source_message_id='msg-work-0' WHERE id='previous-input'",
  'changed selection': "UPDATE interaction SET answer_json='{}' WHERE id='ask-2'",
  'no receipt': "DELETE FROM message WHERE id='tool-ask-2'",
  'mismatched delivery':
    "UPDATE message SET source_json=json_set(source_json,'$.content','other') WHERE id='previous-input'",
})) {
  test('Local history stops at the first invalid record (' + name + ')', () => {
    const f = resumedSession('Keep working.', 'Apply the last instruction.', previous);
    try {
      const request = sessionShell(f, 'fixture');
      f.db.run(mutation);
      const record = shellReview(f.db, request);
      expect(record.earlierTurns).toBeUndefined();
      expect(record.context).toEqual([
        { source: 'user', text: 'Keep working.' },
        { source: 'delegated', text: 'Apply the last instruction.' },
      ]);
    } finally {
      f.close();
    }
  });
}

test('Applied corrections stay delegated, ordered by delivery. Transport ids are not model instructions.', () => {
  const f = resumedSession('Continue as agreed.', 'Finish that task.', previous);
  const { db, child, carrier } = f;
  try {
    for (const [kind, pos, seq, text] of [
      ['input.steer', 25, 3, 'Now inspect only.'],
      ['agent.queued_input', 15, 4, 'Check the location first.'],
    ] as const) {
      const content = canonicalJson({
        kind: 'agent_message',
        sourceSessionId: 'root',
        sourceExecutionId: 'previous-call',
        carrierExecutionId: carrier,
        content: text,
      });
      const request = {
        kind,
        content,
        ...(kind === 'input.steer'
          ? { targetRunId: 'previous-run', contextSelectionId: 'child-context' }
          : {}),
      };
      const id = 'extra-' + seq;
      db.run(
        `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq,input_target_run_id,agent_carrier_execution_id,agent_source_execution_id)
        VALUES(?,?,?,?,'user',?,?,'applied','{}','store','work-0',1,'previous-run',?,'previous-call')`,
        id,
        child.session,
        seq,
        kind,
        hash(request),
        canonicalJson(request),
        carrier,
      );
      db.run(
        `INSERT INTO message(id,session_id,run_id,seq,role,source_json,status)
        VALUES(?,?,'previous-run',?,'user',?,'complete')`,
        'delivery-' + seq,
        child.session,
        pos,
        canonicalJson({ content, sourceIds: [id] }),
      );
    }
    const request = sessionShell(f, 'fixture');
    const record = shellReview(db, request);
    expect(record.earlierTurns).toEqual([
      [
        expected[0]!,
        { source: 'delegated', text: 'Check the location first.' },
        expected[1]!,
        { source: 'delegated', text: 'Now inspect only.' },
      ],
    ]);
    db.run("UPDATE command SET cancelled=1 WHERE id='extra-3'");
    expect(() => shellReview(db, { ...request, lookupOnly: true })).toThrow(
      'shell_review_target_changed',
    );
  } finally {
    f.close();
  }
});

test('Long assignment history uses the existing selector, retaining answers, selected limits and the current scope', async () => {
  const past = Array.from({ length: 160 }, (_, i): Json[] => [
    {
      source: 'delegated',
      text: i === 60 ? 'Keep the scope narrow.' : 'Progress update ' + i + ' ' + 'a'.repeat(170),
    },
  ]);
  past[20]!.push(expected[1]!);
  const current = [
    { source: 'user', text: 'Proceed.' },
    { source: 'delegated', text: 'Finish the same job.' },
  ];
  let calls = 0;
  const selected = await reviewContext(past, current, 5000, 'session-history', async (payload) => {
    calls++;
    const records = JSON.parse(payload).records as { id: number; entry: { text?: string } }[];
    return JSON.stringify({
      keep: records.filter((r) => r.entry.text === 'Keep the scope narrow.').map((r) => r.id),
    });
  });
  expect(calls).toBeGreaterThan(0);
  expect(selected).toContainEqual({ ...expected[1]!, turn: 21 });
  expect(selected).toContainEqual({
    source: 'delegated',
    text: 'Keep the scope narrow.',
    turn: 61,
  });
  expect(selected?.slice(-2)).toEqual(current);
  expect(selected?.length).toBeLessThan(30);
});

test('A Shell job without a Run uses the issuing tool in this session and rejects changed evidence before settlement', () => {
  const f = resumedSession('Continue as agreed.', 'Finish that task.', previous);
  const { db } = f;
  try {
    const props = sessionShell(f, 'fixture');
    db.run(
      `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,intent_json,decision_source_json,owner_generation)
      SELECT 'shell-parent',session_id,run_id,'tool',origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,'issuing','parent',1,'shell.execute','1','running',1,?,'{}',1
      FROM execution WHERE id=?`,
      canonicalJson({ command: 'fixture', description: 'Same task' }),
      props.executionId,
    );
    db.run(
      "UPDATE execution SET run_id=NULL,parent_execution_id='shell-parent' WHERE id=?",
      props.executionId,
    );
    const record = shellReview(db, props);
    expect(record.description).toBe('Same task');
    expect(record.earlierTurns).toEqual([expected]);
    db.run("UPDATE execution SET predecessor_execution_id=NULL WHERE id='review-carrier'");
    expect(() =>
      shellReview(db, { ...props, result: { decision: 'approve_once', reason: 'covered' } }),
    ).toThrow('shell_review_target_changed');
    expect(
      db.row('SELECT state FROM shell_review WHERE execution_id=?', props.executionId)?.state,
    ).toBe('pending');
  } finally {
    f.close();
  }
});

test('An earlier clarification already in the current work appears exactly once', () => {
  const f = resumedSession('Continue as agreed.', 'Finish that task.', previous);
  try {
    for (const table of ['run', 'command', 'execution']) {
      f.db.run(
        `UPDATE ${table} SET root_work_command_id=?,root_work_seq=? WHERE root_work_command_id='work-0' AND (session_id='review-child' OR id IN ('previous-carrier','answer-ask-2'))`,
        f.work.root_work_command_id!,
        f.work.root_work_seq!,
      );
    }
    const record = shellReview(f.db, sessionShell(f, 'fixture'));
    expect(record.earlierTurns).toEqual([[expected[0]!]]);
    expect(record.context).toContainEqual(expected[1]!);
    expect(JSON.stringify(record).split(answer.answer)).toHaveLength(2);
  } finally {
    f.close();
  }
});
