import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { desktopApprovalCandidatesSql } from '../../../src/storage/sqlite/permission-grants';

test('desktop lookup keeps the original approved scope behind 100 unrelated reviews and respects clear', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE command(id TEXT,subject_id TEXT);
 INSERT INTO command VALUES('cmd','owner');
 CREATE TABLE execution(id TEXT,origin_command_id TEXT,origin_store_id TEXT,session_id TEXT,kind TEXT,adapter_id TEXT,definition_version TEXT,state TEXT,dispatched INTEGER,cancel_requested INTEGER,dispatch_authorization_json TEXT)`);
    const insert = db.query(
      "INSERT INTO execution VALUES(?,'cmd','store','session','job','shell.command','1','succeeded',1,0,?)",
    );
    for (let i = 0; i <= 100; i++)
      insert.run(
        String(i),
        JSON.stringify({
          desktopGrantEpoch: '0',
          snapshot: {
            data: { current: { data: { desktopReview: { scopeDigest: 'scope-' + i } } } },
          },
        }),
      );
    const query = db.query(desktopApprovalCandidatesSql);
    expect(query.all('store', 'session', 'owner', '0', 'scope-0')).toMatchObject([{ id: '0' }]);
    expect(query.all('store', 'session', 'owner', '1', 'scope-0')).toEqual([]);
    expect(query.all('store', 'session', 'other', '0', 'scope-0')).toEqual([]);
    expect(query.all('store', 'other', 'owner', '0', 'scope-0')).toEqual([]);
  } finally {
    db.close();
  }
});
