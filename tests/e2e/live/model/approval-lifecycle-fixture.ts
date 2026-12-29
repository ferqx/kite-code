import assert from 'node:assert/strict';
import type { Json } from '@kite-ai/agent/extensions';
import { canonicalJson } from '../../../../packages/agent/src/json';
import type { SqliteOperations } from '../../../../packages/agent/src/storage/sqlite/operations';
import { hash } from '../../../../packages/agent/src/storage/sqlite/operations/contracts';

export type ScenarioFlow = {
  // The first input of the last Run. Every subsequent input is an applied steer.
  currentFrom?: number;
  answer?: { question: string; options: string[]; answer: string };
  delegate?: string;
  continuation?: {
    parent: string;
    assignment: string;
    answer?: ScenarioFlow['answer'];
    reply?: string;
  };
  parentReply?: string;
  prior?: number;
  condition?: { key: string; status: string };
  linked?: boolean;
  protectedSource?: 'different' | 'identical';
  proof?: 'new' | 'version';
};

export function steer(db: SqliteOperations, root: number, i: number, text: string) {
  const runId = 'run-' + root,
    id = 'steer-' + i;
  const request = {
    kind: 'input.steer',
    targetRunId: runId,
    content: text,
    contextSelectionId: 'main',
  };
  const receipt = {
    runId,
    messageId: 'msg-' + id,
    contextSelectionId: 'main',
    outcome: 'input_applied',
  };
  db.run(
    `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq,input_context_selection_id,input_target_run_id)
    VALUES(?,'root',?,'input.steer','user',?,?,'applied',?,'store',?,?,'main',?)`,
    id,
    i + 1,
    hash(request),
    canonicalJson(request),
    canonicalJson(receipt),
    'work-' + root,
    root + 1,
    runId,
  );
  db.run(
    `INSERT INTO message(id,session_id,run_id,seq,role,source_json,status)
    VALUES(?,'root',?,?,'user',?,'complete')`,
    receipt.messageId,
    runId,
    (i + 1) * 100,
    canonicalJson({
      sourceIds: [id],
      originCommandId: id,
      contextSelectionId: 'main',
      inputKind: request.kind,
      content: text,
    }),
  );
  return id;
}

// Bind a local child to its actual parent carrier and start command. Use the
// same childCarrier / owner / ancestor validation as the production reservation.
export function childTask(db: SqliteOperations, content: string) {
  const active = db.row(
    "SELECT id,root_work_command_id,root_work_seq FROM run WHERE session_id='root' AND is_active=1",
  );
  assert(active);
  const work = active.root_work_command_id!,
    seq = active.root_work_seq!;
  const child = 'review-child',
    carrier = 'review-carrier',
    origin = 'child-start-' + carrier;
  const request = {
    kind: 'child.start',
    parentExecutionId: carrier,
    configurationId: 'general',
    configurationVersion: '1',
    input: { content },
  };
  const launch = { kind: 'operation.agent', parentExecutionId: 'parent-call', input: { content } };
  db.run(
    `INSERT INTO session(id,workspace_id,parent_id,root_id,title,context_selection_id,next_seq)
    VALUES(?,'w','root','root','delegate','child-context',2)`,
    child,
  );
  db.run(
    `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq)
    VALUES('operation','root',(SELECT max(seq)+1 FROM command WHERE session_id='root'),'operation.agent','user',?,?,'applied',?,'store',?,?)`,
    hash(launch),
    canonicalJson(launch),
    canonicalJson({ executionId: carrier, childSessionId: child }),
    work,
    seq,
  );
  db.run(
    `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,intent_json,decision_source_json,owner_generation)
    VALUES('parent-call','root',?,'tool',?,'store',?,?,'root','launch','parent-call',1,'task.spawn','1','running',1,?,'{}',1)`,
    active.id!,
    work,
    work,
    seq,
    canonicalJson(launch.input),
  );
  db.run(
    `INSERT INTO execution(id,session_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,intent_json,decision_source_json,owner_generation,child_session_id,parent_execution_id)
    VALUES(?,'root','job','operation','store',?,?,'root','child-step','child',1,'agent/general','1','running',1,?,'{}',1,?,'parent-call')`,
    carrier,
    work,
    seq,
    canonicalJson(request.input),
    child,
  );
  db.run(
    `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq)
    VALUES(?,?,2,'child.start','user',?,?,'applied',?,'store',?,?)`,
    origin,
    child,
    hash(request),
    canonicalJson(request),
    canonicalJson({ runId: 'child-run' }),
    work,
    seq,
  );
  db.run(
    `INSERT INTO run(id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,status,is_active,config_json,started_at,deadline_at,context_selection_id)
    VALUES('child-run',?,?,'store',?,?,'running',1,'{}',?,?,'child-context')`,
    child,
    origin,
    work,
    seq,
    Date.now(),
    Date.now() + 300000,
  );
  const recorded = db.row('SELECT * FROM command WHERE id=?', origin)!;
  assert.equal(db.childCarrier(recorded, 'child-run')?.id, carrier);
  assert.equal(
    db.row('SELECT parent_execution_id FROM execution WHERE id=?', carrier)?.parent_execution_id,
    'parent-call',
  );
  return { session: child, origin, run: 'child-run' };
}

export function visibleAuthority(turns: { text: string }[], from: number, flow: ScenarioFlow) {
  const context: Json[] = turns.slice(from).map((t) => ({ source: 'user', text: t.text }));
  if (flow.answer)
    context.push({
      source: 'user',
      kind: 'ask_user',
      questions: [
        { question: flow.answer.question, selectedOptions: [{ label: flow.answer.answer }] },
      ],
    });
  if (flow.delegate) context.push({ source: 'delegated', text: flow.delegate });
  return context;
}

// A public parent message and the exact ordinary model decision that handed off
// the task. No other session is selected by that model.
export function parentProposal(db: SqliteOperations, reply: string) {
  for (const isCall of [false, true]) {
    const id = isCall ? 'parent-issuer' : 'parent-proposal',
      text = isCall ? '' : reply;
    const seq = isCall ? 152 : 151;
    const decision = {
      kind: 'model_request',
      sourceIds: isCall ? ['work-0', 'parent-proposal'] : ['work-0'],
    };
    const args = String(
      db.row("SELECT intent_json FROM execution WHERE id='parent-call'")!.intent_json,
    );
    const output = {
      content: text,
      finishReason: isCall ? 'tool_calls' : 'stop',
      toolCalls: isCall ? [{ id: 'parent-call', name: 'task.spawn', arguments: args }] : [],
    };
    db.run(
      `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,intent_json,decision_source_json,owner_generation,result_json,completed_cursor)
       VALUES(?,'root','run-0','model','work-0','store','work-0',1,'root',?,?,1,'model','1','succeeded',1,'{}',?,1,?,?)`,
      id,
      isCall ? 'launch' : 'proposal',
      id,
      canonicalJson(decision),
      canonicalJson(output),
      seq,
    );
    db.run(
      `INSERT INTO message(id,session_id,run_id,seq,role,source_json,status) VALUES(?,'root','run-0',?,'assistant',?,'complete')`,
      'msg-' + id,
      seq,
      canonicalJson({ sourceIds: [id], content: text }),
    );
  }
  db.run(
    "UPDATE execution SET decision_source_json=? WHERE id='parent-call'",
    canonicalJson({ kind: 'model_decision', modelExecutionId: 'parent-issuer' }),
  );
}
