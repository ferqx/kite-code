import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mcpArgumentMatches } from '../../../src/storage/sqlite/authorization-mcp-matches';
import { SqliteOperations } from '../../../src/storage/sqlite/operations';

test('MCP matches are bounded selected observations and never cross a task, service or session', () => {
  const db = new Database(':memory:');
  const ops = new SqliteOperations(db, true);
  try {
    db.run(
      `CREATE TABLE execution(id,adapter_id,origin_store_id,session_id,run_id,root_work_command_id,root_work_seq,origin_command_id,completed_cursor,kind,state,dispatched,cancel_requested,result_json)`,
    );
    const id = 'mcp.local.' + 'a'.repeat(32);
    const result = JSON.stringify({
      outcome: 'succeeded',
      content: JSON.stringify({
        isError: false,
        structuredContent: { id: 'page-123', private: 'not needed' },
        content: [],
      }),
    });
    db.run(
      "INSERT INTO execution VALUES('prior',?,'store','s','run','work',1,'command',2,'tool','succeeded',1,0,?)",
      [id, result],
    );
    const target = {
      kind: 'tool',
      adapter_id: id,
      intent_json: JSON.stringify({ items: [{ id: 'page-123' }] }),
    };
    const model = {
      origin_store_id: 'store',
      session_id: 's',
      run_id: 'run',
      root_work_command_id: 'work',
      root_work_seq: 1,
      origin_command_id: 'command',
      completed_cursor: 3,
    };
    const read = (overrides = {}, sources = '["prior"]') =>
      mcpArgumentMatches(ops, target, { ...model, ...overrides }, sources);
    expect(read()).toEqual([
      { argumentPath: '/items/0/id', sourceExecutionId: 'prior', trustedAsAuthority: false },
    ]);
    for (const key of Object.keys(model))
      expect(read({ [key]: key === 'completed_cursor' ? 2 : 'other' })).toEqual([]);
    expect(read({}, '[]')).toEqual([]);
    for (const update of [
      "adapter_id='mcp.other.'||substr(adapter_id,11)",
      "state='failed'",
      'dispatched=0',
      'cancel_requested=1',
      "result_json='{}'",
    ]) {
      db.run('SAVEPOINT before_change');
      db.run('UPDATE execution SET ' + update);
      expect(read()).toEqual([]);
      db.run('ROLLBACK TO before_change');
      db.run('RELEASE before_change');
    }
  } finally {
    ops.releaseStatements();
    db.close();
  }
});
