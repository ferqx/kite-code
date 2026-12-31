import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { textHash } from '../../../src/execution/review-history';
import { canonicalJson } from '../../../src/json';
import { actionReviewHistory } from '../../../src/storage/sqlite/action-review-history';
import { hash } from '../../../src/storage/sqlite/operations/contracts';
import { shellReview } from '../../../src/storage/sqlite/shell-review';
import { reviewFixture } from './shell-review-history.fixture';

function fixture() {
  const { db, close } = reviewFixture([[{ text: 'Create the file once and verify it.' }]]);
  const path = resolve('report.txt');
  const content = 'local publication\n';
  const baseline = {
    device: '1',
    inode: '17',
    hash: textHash(content),
    size: Buffer.byteLength(content),
  };
  const write = { path, content };
  const read = { path };
  const executionRoot = {
    sessionId: 'root',
    workspaceId: 'w',
    epoch: '0',
    identity: { dev: '1', ino: '3' },
    effectiveRootUri: pathToFileURL(resolve('project')).href,
  };
  const source = { kind: 'model_decision', modelExecutionId: 'model', executionRoot };
  const model = {
    kind: 'model_request',
    executionRoot,
    capabilitySnapshot: { executionRoot },
    sourceIds: ['work-0'],
    toolBehaviorBindings: [],
    toolBindings: [
      { id: 'files.write', version: '3', extensionId: 'builtin.files' },
      { id: 'files.read', version: '5', extensionId: 'builtin.files' },
    ],
  };
  // The original order is intentionally the reverse of lexical call ID order.
  const toolCalls = [
    { id: 'z', name: 'files.write', arguments: canonicalJson(write) },
    { id: 'a', name: 'files.read', arguments: canonicalJson(read) },
  ];
  const publication = canonicalJson({
    runId: 'run-0',
    executionId: 'write',
    path,
    baseline,
    fileChange: { path, before: null, after: baseline },
  });
  db.run('UPDATE workspace SET root_uri=?', executionRoot.effectiveRootUri);
  db.run('UPDATE storage_meta SET last_change_cursor=30');
  db.run(
    `INSERT INTO execution(id,kind,session_id,run_id,origin_command_id,origin_store_id,root_work_command_id,
     root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,
     completed_cursor,result_revision,owner_generation,intent_json,decision_source_json,result_json,dispatch_authorization_json)
     VALUES('model','model','root','run-0','work-0','store','work-0',1,'root','step','model',1,'fixed','1','succeeded',1,10,1,1,'{}',?,?,NULL),
           ('write','tool','root','run-0','work-0','store','work-0',1,'root','step','z',1,'files.write','3','succeeded',1,20,1,1,?,?,?,?),
           ('read','tool','root','run-0','work-0','store','work-0',1,'root','step','a',1,'files.read','5','planned',0,NULL,0,1,?,?,NULL,NULL)`,
    canonicalJson(model),
    canonicalJson({ content: '', finishReason: 'tool_calls', toolCalls }),
    canonicalJson(write),
    canonicalJson(source),
    canonicalJson({ outcome: 'succeeded', content: publication }),
    canonicalJson({
      authority: 'host',
      allowed: true,
      definitionVersion: '3',
      inputDigest: hash(write),
    }),
    canonicalJson(read),
    canonicalJson(source),
  );
  db.run(
    `INSERT INTO message(id,session_id,run_id,seq,role,status,source_json)
     VALUES('assistant','root','run-0',2,'assistant','complete',?),
           ('receipt','root','run-0',3,'tool','complete',?)`,
    canonicalJson({ sourceIds: ['model'], content: '', toolCalls }),
    canonicalJson({ sourceIds: ['write'], toolCallId: 'z', content: publication }),
  );
  const evidence = () =>
    actionReviewHistory(db, db.row("SELECT * FROM execution WHERE id='read'")!, ['work-0']);
  const reservation = {
    expectedStoreId: 'store',
    owner: { sessionId: 'root', instanceId: 'test', generation: '1' },
    executionId: 'read',
    revision: 'policy',
    attempt: 1,
    binding: hash('binding'),
    inputDigest: hash(read),
    actionHistory: true,
    action: { domain: 'files' as const, fingerprint: hash('read'), effect: hash('effect') },
  };
  return { db, close, evidence, reservation, toolCalls, baseline, path };
}

test('Only a prior completed native creation can corroborate a sibling read outside Model history', () => {
  const f = fixture();
  try {
    expect(f.evidence()?.items).toEqual([]);
    expect(f.evidence()?.precedingFileCreation).toEqual({
      ...f.baseline,
      absolute: f.path,
      path: f.path,
      created: true,
    });
    for (const update of [
      'dispatched=0',
      'cancel_requested=1',
      "state='outcome_unknown'",
      "state='failed'",
      "result_json=json_set(result_json,'$.outcome','failed')",
      'completed_cursor=10',
      'completed_cursor=31',
      'root_work_seq=2',
      "step_id='other'",
      "decision_source_json=json_set(decision_source_json,'$.modelExecutionId','other')",
      "decision_source_json=json_set(decision_source_json,'$.executionRoot.epoch','2')",
      "dispatch_authorization_json=json_set(dispatch_authorization_json,'$.inputDigest','other')",
    ]) {
      f.db.run('SAVEPOINT variation');
      f.db.run(`UPDATE execution SET ${update} WHERE id='write'`);
      expect(f.evidence()?.precedingFileCreation, update).toBeUndefined();
      f.db.run('ROLLBACK TO variation');
      f.db.run('RELEASE variation');
    }
    for (const calls of [
      [...f.toolCalls].reverse(),
      [...f.toolCalls, f.toolCalls[0]!],
      [f.toolCalls[0]!, { ...f.toolCalls[1]!, arguments: '{}' }],
      [{ ...f.toolCalls[0]!, arguments: '{}' }, f.toolCalls[1]!],
    ]) {
      const updated = canonicalJson(calls);
      f.db.run(
        "UPDATE execution SET result_json=json_set(result_json,'$.toolCalls',json(?)) WHERE id='model'",
        updated,
      );
      f.db.run(
        "UPDATE message SET source_json=json_set(source_json,'$.toolCalls',json(?)) WHERE id='assistant'",
        updated,
      );
      expect(f.evidence()?.precedingFileCreation).toBeUndefined();
    }
  } finally {
    f.close();
  }
});

test('A changed creation receipt invalidates the read reservation even with unchanged visible history', () => {
  const f = fixture();
  try {
    const review = shellReview(f.db, f.reservation);
    expect(review.state).toBe('reserved');
    expect(review.history).toBeUndefined();
    expect(review.precedingFileCreation).toMatchObject(f.baseline);
    const validate = () => shellReview(f.db, { ...f.reservation, lookupOnly: true });
    expect(validate().state).toBe('pending');
    f.db.run("UPDATE execution SET result_revision=result_revision+1 WHERE id='write'");
    expect(validate).toThrow('shell_review_target_changed');
  } finally {
    f.close();
  }
});
