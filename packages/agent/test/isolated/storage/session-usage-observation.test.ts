import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { SqliteOperations } from '../../../src/storage/sqlite/operations';

test('usage observation caches exact scoped receipt revisions, not streaming snapshot churn', () => {
  const db = new Database(':memory:');
  db.exec(
    readFileSync(
      new URL('../../../src/storage/migrations/0001-baseline.sql', import.meta.url),
      'utf8',
    ),
  );
  db.run("INSERT INTO storage_meta(singleton,store_id,format_major) VALUES(1,'store',1)");
  db.run("INSERT INTO workspace(id,root_uri,name) VALUES('w','file:///owned','owned')");
  for (const sessionId of ['s', 'child', 'sibling']) {
    db.run(
      "INSERT INTO session(id,workspace_id,root_id,parent_id,title,context_selection_id) VALUES(?,'w',?,?,?,'context')",
      [
        sessionId,
        sessionId === 'child' ? 's' : sessionId,
        sessionId === 'child' ? 's' : null,
        sessionId,
      ],
    );
    db.run(
      "INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,origin_store_id,root_work_command_id,root_work_seq) VALUES(?,?,1,'run.start','owner','digest','{}','applied','store',?,1)",
      [`work-${sessionId}`, sessionId, `work-${sessionId}`],
    );
    db.run(
      "INSERT INTO run(id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,status,is_active,config_json,started_at,finished_at,context_selection_id) VALUES(?,?,?,'store',?,1,'completed',0,'{}','0','1','context')",
      [`run-${sessionId}`, sessionId, `work-${sessionId}`, `work-${sessionId}`],
    );
  }
  const insert = (
    id: string,
    sessionId: string,
    originStoreId: string,
    state: string,
    result: unknown,
    kind = 'model',
  ) =>
    db.run(
      `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,
        root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,intent_json,decision_source_json,
        result_json,result_revision,owner_generation) VALUES(?,?,?,?,?,?,?,1,?,?,?,1,'fixture','1',?,'{}','{}',?,1,1)`,
      [
        id,
        sessionId,
        `run-${sessionId}`,
        kind,
        `work-${sessionId}`,
        originStoreId,
        `work-${sessionId}`,
        sessionId === 'child' ? 's' : sessionId,
        id,
        id,
        state,
        JSON.stringify(result),
      ],
    );
  const usage = { usage: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 8 } };
  for (let i = 0; i < 256; i++) insert(`old-${i}`, 's', 'store', 'succeeded', usage);
  insert('child-model', 'child', 'store', 'succeeded', usage);
  insert('sibling-model', 'sibling', 'store', 'succeeded', usage);
  insert('foreign-history', 's', 'another-store', 'succeeded', usage);
  insert('tool', 's', 'store', 'succeeded', usage, 'tool');
  insert('active-model', 's', 'store', 'running', usage);
  const ops = new SqliteOperations(db, true);
  const aggregate = spyOn(ops, 'sessionTokenUsage');
  const rows = spyOn(ops, 'rows');
  const revisionReads = () =>
    rows.mock.calls.filter(([sql]) => sql.includes('SELECT id,result_revision,state')).length;
  const observe = (id: string, cursor: string) => {
    try {
      return ops.observedSessionTokenUsage('store', id, cursor);
    } finally {
      ops.releaseStatements();
    }
  };
  try {
    const first = observe('s', '1');
    expect(first).toEqual({
      executionCount: 256,
      inputTokens: 2560,
      outputTokens: 512,
      cachedInputTokens: 2048,
      missingInputCount: 0,
      missingOutputCount: 0,
    });
    expect(aggregate).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 30; i++) expect(observe('s', '1')).toEqual(first);
    expect(aggregate).toHaveBeenCalledTimes(1);
    expect(revisionReads()).toBe(1);
    db.run("UPDATE execution SET result_json='{}' WHERE id='active-model'");
    expect(observe('s', '2')).toEqual(first);
    expect(aggregate).toHaveBeenCalledTimes(1);
    expect(revisionReads()).toBe(2);
    db.run(
      "UPDATE execution SET state='failed',result_revision=result_revision+1 WHERE id='active-model'",
    );
    expect(observe('s', '3')).toEqual({
      ...first,
      executionCount: 257,
      missingInputCount: 1,
      missingOutputCount: 1,
      cachedInputTokens: undefined,
      reportedCache: {
        inputTokens: 2560,
        cachedInputTokens: 2048,
        executionCount: 256,
        missingCount: 1,
      },
    });
    expect(aggregate).toHaveBeenCalledTimes(2);
    db.run(
      "UPDATE execution SET result_json=?,state='succeeded',result_revision=result_revision+1 WHERE id='active-model'",
      [JSON.stringify(usage)],
    );
    expect(observe('s', '4')).toEqual({
      ...first,
      executionCount: 257,
      inputTokens: 2570,
      outputTokens: 514,
      cachedInputTokens: 2056,
    });
    expect(aggregate).toHaveBeenCalledTimes(3);
    const beforeLocalRefusal = observe('s', '4');
    insert('local-refusal', 's', 'store', 'failed', { dispatchCommitted: false });
    insert('local-cancel', 's', 'store', 'cancelled', { dispatchCommitted: false, usage: null });
    expect(observe('s', '5')).toEqual(beforeLocalRefusal);
    expect(aggregate).toHaveBeenCalledTimes(3);
    // Any actual usage, dispatch proof, unknown outcome or absence of the exact
    // local non-dispatch receipt remains visible to coverage.
    insert('reported-despite-flag', 's', 'store', 'failed', { ...usage, dispatchCommitted: false });
    insert('unknown', 's', 'store', 'outcome_unknown', { dispatchCommitted: false });
    insert('sent-failure', 's', 'store', 'failed', { dispatchCommitted: false });
    db.run("UPDATE execution SET dispatched=1 WHERE id='sent-failure'");
    insert('cancel-no-proof', 's', 'store', 'cancelled', {});
    insert('null-fields-receipt', 's', 'store', 'failed', {
      dispatchCommitted: false,
      usage: { inputTokens: null, outputTokens: null },
    });
    insert('string-not-proof', 's', 'store', 'failed', { dispatchCommitted: 'false' });
    const covered = {
      executionCount: 263,
      inputTokens: 2580,
      outputTokens: 516,
      missingInputCount: 5,
      missingOutputCount: 5,
      reportedCache: {
        inputTokens: 2580,
        cachedInputTokens: 2064,
        executionCount: 258,
        missingCount: 5,
      },
    };
    expect(observe('s', '6')).toEqual(covered);
    expect(aggregate).toHaveBeenCalledTimes(4);
    expect(ops.sessionTokenUsage('store', 's')).toEqual(covered);
    expect(observe('child', '6').executionCount).toBe(1);
    expect(observe('sibling', '6').executionCount).toBe(1);
    expect(observe('s', '6')).toEqual(covered);
    expect(aggregate).toHaveBeenCalledTimes(8);
    expect(() => ops.observedSessionTokenUsage('foreign', 's', '6')).toThrow(
      'store_identity_mismatch',
    );
  } finally {
    rows.mockRestore();
    aggregate.mockRestore();
    ops.releaseStatements();
    db.close();
  }
});
