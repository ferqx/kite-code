import { Database } from 'bun:sqlite';
import { canonicalJson } from '../../../src/json';
import { supportedSchemas } from '../../../src/storage/sqlite/migrations';
import { SqliteOperations } from '../../../src/storage/sqlite/operations';
import { hash } from '../../../src/storage/sqlite/operations/contracts';
import { shellReview } from '../../../src/storage/sqlite/shell-review';
import type { Json } from '../../../src/storage/types';

export type TurnInput = { text: string } | { question: string; options: string[]; answer: string };

// Reconstruct the durable inputs only. No runtime, job dispatcher or process adapter.
export function reviewFixture(turns: TurnInput[][]) {
  const sql = new Database(':memory:');
  for (const migration of supportedSchemas().at(-1)!.migrations) sql.exec(migration.sql);
  const db = new SqliteOperations(sql, false);
  db.run("INSERT INTO storage_meta(singleton,store_id,format_major) VALUES(1,'store',1)");
  db.run("INSERT INTO workspace(id,root_uri,name) VALUES('w','file:///project','project')");
  db.run(
    "INSERT INTO session(id,workspace_id,root_id,title,context_selection_id) VALUES('root','w','root','project','main')",
  );
  let seq = 0;
  let work = '';
  let workSeq = 0;
  let run = '';
  function command(id: string, kind: string, request: Json, receipt: Json) {
    db.run(
      `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq)
      VALUES(?,'root',?,?,'user',?,?,'applied',?,'store',?,?)`,
      id,
      ++seq,
      kind,
      hash(request),
      canonicalJson(request),
      canonicalJson(receipt),
      work,
      workSeq,
    );
  }
  function message(id: string, role: string, source: Json) {
    db.run(
      "INSERT INTO message(id,session_id,run_id,seq,role,source_json,status) VALUES(?,'root',?,?,?,?,'complete')",
      id,
      run,
      seq,
      role,
      canonicalJson(source),
    );
  }
  function answerQuestion(item: Extract<TurnInput, { question: string }>) {
    const id = `ask-${seq + 1}`;
    const intent = { questions: [{ question: item.question }] };
    const source = { kind: 'model_decision', modelExecutionId: `model-${id}` };
    const content = 'Answered';
    const choice = item.options.indexOf(item.answer);
    const options = item.options.map((title, i) => ({ const: String(i), title }));
    const request = {
      schema: { oneOf: [{ properties: { q: { title: item.question, anyOf: options } } }] },
    };
    const answer = {
      kind: 'question',
      answers: { q: choice < 0 ? { text: item.answer } : String(choice) },
    };
    const inputDigest = hash(intent);
    const requestDigest = hash({
      executionId: id,
      attempt: 1,
      kind: 'question',
      definitionId: 'ask_user',
      definitionVersion: '1',
      inputDigest,
      policyRevision: 'policy',
      requiredRefs: [],
      source,
      request,
    });
    db.run(
      `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,intent_json,decision_source_json,owner_generation,result_json)
      VALUES(?,'root',?,'tool',?,'store',?,?,'root',?,?,1,'ask_user','1','succeeded',1,?,?,1,?)`,
      id,
      run,
      work,
      work,
      workSeq,
      id,
      id,
      canonicalJson(intent),
      canonicalJson(source),
      canonicalJson({ outcome: 'succeeded', content }),
    );
    db.run(
      `INSERT INTO interaction(id,origin_store_id,subject_id,session_id,run_id,execution_id,attempt,presentation_session_id,ancestry_json,kind,definition_id,definition_version,input_digest,policy_revision,required_refs_json,source_json,request_digest,request_json,answer_json,revision,state,accepted_decision_revision)
     VALUES(?,'store','user','root',?,?,1,'root','[]','question','ask_user','1',?,'policy','[]',?,?,?,?,2,'answered',2)`,
      id,
      run,
      id,
      inputDigest,
      canonicalJson(source),
      requestDigest,
      canonicalJson(request),
      canonicalJson(answer),
    );
    command(
      `answer-${id}`,
      'interaction.answer',
      { interactionId: id, expectedRevision: '1', answer },
      { interactionId: id, decisionRevision: '2', outcome: 'answer_saved', cancelled: false },
    );
    message(`tool-${id}`, 'tool', { toolCallId: id, sourceIds: [id], content });
  }
  for (const [i, turn] of turns.entries()) {
    work = `work-${i}`;
    workSeq = seq + 1;
    run = `run-${i}`;
    for (const [j, item] of turn.entries()) {
      if ('question' in item) {
        answerQuestion(item);
        continue;
      }
      const id = j ? `steer-${seq + 1}` : work;
      const kind = j ? 'input.steer' : i ? 'input.follow_up' : 'run.start';
      const text = item.text;
      const control: Record<string, Json> = j
        ? { targetRunId: run }
        : i
          ? { afterRunId: `run-${i - 1}` }
          : {};
      command(
        id,
        kind,
        { kind, content: text, ...control, contextSelectionId: 'main' },
        {
          runId: run,
          messageId: `msg-${id}`,
          contextSelectionId: 'main',
          outcome: 'input_applied',
        },
      );
      if (!j) {
        const active = i === turns.length - 1;
        db.run(
          `INSERT INTO run(id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,status,is_active,config_json,started_at,context_selection_id)
          VALUES(?,'root',?,'store',?,?,?,?,?,'0','main')`,
          run,
          work,
          work,
          workSeq,
          active ? 'running' : 'succeeded',
          active ? 1 : 0,
          canonicalJson({
            tools: [{ extensionId: 'builtin.ask-user', id: 'ask_user', version: '1' }],
          }),
        );
      }
      db.run(
        "UPDATE command SET input_context_selection_id='main', input_target_run_id=? WHERE id=?",
        j ? run : null,
        id,
      );
      message(`msg-${id}`, 'user', {
        sourceIds: [id],
        originCommandId: id,
        contextSelectionId: 'main',
        inputKind: kind,
        content: text,
      });
    }
  }
  db.run("UPDATE session SET owner_instance='test',owner_generation=1 WHERE id='root'");
  let n = 0;
  function read(proposal = 'proposal') {
    const id = `proposal-${++n}`;
    const intent = { command: proposal };
    db.run(
      `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,intent_json,decision_source_json,owner_generation)
      VALUES(?,'root',?,'job',?,'store',?,?,'root',?,?,1,'shell.command','1','planned',?,'{}',1)`,
      id,
      run,
      work,
      work,
      workSeq,
      id,
      id,
      canonicalJson(intent),
    );
    const reservation = {
      executionId: id,
      expectedStoreId: 'store',
      owner: { sessionId: 'root', instanceId: 'test', generation: '1' },
      revision: 'policy',
      attempt: 1,
      binding: hash(id),
      inputDigest: hash(intent),
    };
    const result = shellReview(db, reservation);
    if (result.state !== 'reserved') throw Error('Review was not reserved');
    return {
      ...result,
      earlierTurns: result.earlierTurns ?? [],
      digest: db.row('SELECT context_digest FROM shell_review WHERE execution_id=?', id)!
        .context_digest,
      revalidate: async () => {
        shellReview(db, { ...reservation, lookupOnly: true });
      },
      settle: (decision: NonNullable<Parameters<typeof shellReview>[1]['result']>) =>
        shellReview(db, { ...reservation, result: decision }),
    };
  }
  return { db, read, digest: () => read().digest, close: () => sql.close() };
}
