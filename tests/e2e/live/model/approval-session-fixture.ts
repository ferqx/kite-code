import assert from 'node:assert/strict';
import { canonicalJson } from '../../../../packages/agent/src/json';
import { hash } from '../../../../packages/agent/src/storage/sqlite/operations/contracts';
import { reviewFixture } from '../../../../packages/agent/test/isolated/storage/shell-review-history.fixture';
import { childTask, type ScenarioFlow } from './approval-lifecycle-fixture';

// Two independent work commands address the same collaborator. The original
// question is answered on the root surface and delivered only in the child.
export function resumedSession(
  current: string,
  delegate: string,
  prior: NonNullable<ScenarioFlow['continuation']>,
) {
  const f = reviewFixture([
    [{ text: prior.parent }, ...(prior.answer ? [prior.answer] : [])],
    [{ text: current }],
  ]);
  const { db } = f;
  const child = childTask(db, delegate);
  const carrier = 'previous-carrier',
    origin = 'child-start-' + carrier,
    run = 'previous-run';
  const start = {
    kind: 'child.start',
    parentExecutionId: carrier,
    configurationId: 'general',
    configurationVersion: '1',
    input: { content: prior.assignment },
  };
  const continuation = {
    kind: 'input.follow_up',
    content: delegate,
    afterRunId: run,
    contextSelectionId: 'child-context',
  };
  db.run(
    `UPDATE command SET kind='input.follow_up',seq=6,after_run_id=?,input_context_selection_id='child-context',
    agent_carrier_execution_id='review-carrier',agent_source_execution_id='parent-call',request_json=?,request_digest=?,receipt_json=?
    WHERE id=?`,
    run,
    canonicalJson(continuation),
    hash(continuation),
    canonicalJson({
      runId: child.run,
      messageId: 'child-input',
      contextSelectionId: 'child-context',
      outcome: 'input_applied',
    }),
    child.origin,
  );
  db.run(
    `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq)
    VALUES(?,?,2,'child.start','user',?,?,'applied',?,'store','work-0',1)`,
    origin,
    child.session,
    hash(start),
    canonicalJson(start),
    canonicalJson({ runId: run, executionId: carrier, childSessionId: child.session }),
  );
  db.run(
    `INSERT INTO run(id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,status,is_active,config_json,started_at,context_selection_id)
    SELECT ?,?,?,'store','work-0',1,'completed',0,config_json,0,'child-context' FROM run WHERE id='run-0'`,
    run,
    child.session,
    origin,
  );
  db.run(
    `INSERT INTO execution(id,session_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,intent_json,decision_source_json,owner_generation,child_session_id)
    VALUES(?,'root','job','work-0','store','work-0',1,'root','previous','previous',1,'agent/general','1','succeeded',1,?,'{}',1,?)`,
    carrier,
    canonicalJson(start.input),
    child.session,
  );
  db.run("UPDATE execution SET predecessor_execution_id=? WHERE id='review-carrier'", carrier);
  db.run(
    `INSERT INTO message(id,session_id,run_id,seq,role,source_json,status)
    VALUES('previous-input',?,?,10,'user',?,'complete'),('child-input',?,?,100,'user',?,'complete')`,
    child.session,
    run,
    canonicalJson({ content: prior.assignment, sourceIds: [origin, carrier] }),
    child.session,
    child.run,
    canonicalJson({
      content: delegate,
      sourceIds: [child.origin],
      originCommandId: child.origin,
      inputKind: continuation.kind,
      contextSelectionId: continuation.contextSelectionId,
    }),
  );
  if (prior.answer) {
    db.run(
      "UPDATE execution SET session_id=?,run_id=?,origin_command_id=? WHERE id='ask-2'",
      child.session,
      run,
      origin,
    );
    db.run(
      "UPDATE interaction SET session_id=?,run_id=? WHERE execution_id='ask-2'",
      child.session,
      run,
    );
    db.run(
      "UPDATE message SET session_id=?,run_id=?,seq=20 WHERE id='tool-ask-2'",
      child.session,
      run,
    );
  }
  if (prior.reply) {
    db.run(
      `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,intent_json,decision_source_json,owner_generation,result_json,completed_cursor)
      VALUES('previous-reply',?,?,'model',?,'store','work-0',1,'root','earlier','earlier',1,'model','1','succeeded',1,'{}',?,1,?,30)`,
      child.session,
      run,
      origin,
      canonicalJson({ kind: 'model_request', sourceIds: [origin, carrier] }),
      canonicalJson({ content: prior.reply, finishReason: 'stop', toolCalls: [] }),
    );
    db.run(
      `INSERT INTO message(id,session_id,run_id,seq,role,source_json,status)
      VALUES('previous-message',?,?,30,'assistant',?,'complete')`,
      child.session,
      run,
      canonicalJson({ content: prior.reply, sourceIds: ['previous-reply'] }),
    );
  }
  const work = db.row('SELECT root_work_command_id,root_work_seq FROM run WHERE id=?', child.run)!;
  assert.equal(
    db.childCarrier(db.row('SELECT * FROM command WHERE id=?', child.origin)!, child.run)
      ?.predecessor_execution_id,
    carrier,
  );
  return { ...f, child, work, origin, carrier };
}

export function sessionShell(session: ReturnType<typeof resumedSession>, command: string) {
  const { db, child, work } = session;
  const intent = { command, permissions: { filesystem: 'workspace_write', network: 'none' } };
  db.run(
    `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,intent_json,decision_source_json,owner_generation)
      VALUES('session-command',?,?,'job',?,'store',?,?,'root','stage','job',1,'shell.command','1','planned',?,'{}',1)`,
    child.session,
    child.run,
    child.origin,
    work.root_work_command_id!,
    work.root_work_seq!,
    canonicalJson(intent),
  );
  return {
    executionId: 'session-command',
    expectedStoreId: 'store',
    owner: { sessionId: 'root', instanceId: 'test', generation: '1' },
    revision: 'policy',
    attempt: 1,
    binding: hash('session-command'),
    inputDigest: hash(intent),
  };
}
