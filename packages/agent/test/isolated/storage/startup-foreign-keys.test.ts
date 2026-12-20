import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireProfileAccess } from '../../../src/platform/profile';
import { openSqliteStore } from '../../../src/sqlite';
import { openDatabase } from '../../../src/storage/sqlite/connection';
import { Database } from '../../../src/storage/sqlite/driver';
import { hasStartupForeignKeyViolations } from '../../../src/storage/sqlite/startup-foreign-keys';

function validate(db: Database, violation: boolean) {
  db.run('BEGIN IMMEDIATE');
  try {
    expect(!!db.query('PRAGMA foreign_key_check').get()).toBe(violation);
    expect(hasStartupForeignKeyViolations(db)).toBe(violation);
  } finally {
    db.run('ROLLBACK');
  }
}

test.each([
  'BINARY',
  'NOCASE',
] as const)('covered child lookup has native NULL, affinity and parent %s collation semantics', (collation) => {
  const db = new Database(':memory:');
  try {
    db.exec(`
        PRAGMA foreign_keys=OFF;
        CREATE TABLE session(id TEXT COLLATE ${collation} PRIMARY KEY);
        CREATE TABLE change_event(
          cursor INTEGER PRIMARY KEY, scope_session_id TEXT REFERENCES session(id),
          payload_json TEXT NOT NULL
        );
        CREATE INDEX change_event_session_cursor ON change_event(scope_session_id,cursor);
        INSERT INTO session VALUES('keep'),('7');
        INSERT INTO change_event VALUES(1,NULL,'{}'),(2,'keep','{}'),(3,7,'{}');
      `);
    validate(db, false);
    db.run("INSERT INTO change_event VALUES(4,'KEEP','{}')");
    validate(db, collation === 'BINARY');
    db.run('DELETE FROM change_event WHERE cursor=4');
    db.run("INSERT INTO change_event VALUES(5,X'6b656570','{}')");
    validate(db, true);
    db.run('DELETE FROM change_event WHERE cursor=5');
    validate(db, false);
    db.run("UPDATE change_event SET scope_session_id='missing' WHERE cursor=2");
    validate(db, true);
  } finally {
    db.close();
  }
});

test('other tables still run the native composite check and do not treat NULL as an orphan', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      PRAGMA foreign_keys=OFF;
      CREATE TABLE session(id TEXT PRIMARY KEY);
      CREATE TABLE change_event(cursor INTEGER PRIMARY KEY, scope_session_id TEXT REFERENCES session(id));
      CREATE INDEX change_event_session_cursor ON change_event(scope_session_id,cursor);
      CREATE TABLE parent(a INTEGER,b TEXT,PRIMARY KEY(a,b));
      CREATE TABLE other(a INTEGER,b TEXT,FOREIGN KEY(a,b) REFERENCES parent(a,b));
      INSERT INTO session VALUES('s');
      INSERT INTO change_event VALUES(1,'s'),(2,NULL);
      INSERT INTO parent VALUES(1,'a'),(2,'b');
      INSERT INTO other VALUES(1,'a'),(9,NULL),(NULL,'x');
    `);
    validate(db, false);
    db.run("INSERT INTO other VALUES(1,'b')");
    validate(db, true);
  } finally {
    db.close();
  }
});

test.each([
  'no index',
  'partial index',
  'changed relation',
] as const)('%s stays on native validation', (variant) => {
  const db = new Database(':memory:');
  try {
    db.exec(`
        PRAGMA foreign_keys=OFF;
        CREATE TABLE session(id TEXT PRIMARY KEY);
        CREATE TABLE alt(id TEXT PRIMARY KEY);
      `);
    if (variant === 'changed relation')
      db.exec(`
          CREATE TABLE change_event(
            cursor INTEGER PRIMARY KEY, scope_session_id TEXT REFERENCES session(id),
            extra TEXT REFERENCES alt(id)
          );
          CREATE INDEX change_event_session_cursor ON change_event(scope_session_id,cursor);
          INSERT INTO change_event VALUES(1,NULL,'missing');
        `);
    else {
      db.exec(`
          CREATE TABLE change_event(cursor INTEGER PRIMARY KEY, scope_session_id TEXT REFERENCES session(id));
          INSERT INTO change_event VALUES(1,'missing');
        `);
      if (variant === 'partial index')
        db.run(
          'CREATE INDEX change_event_session_cursor ON change_event(scope_session_id,cursor) WHERE cursor>1',
        );
    }
    validate(db, true);
  } finally {
    db.close();
  }
});

test('current Store reopens with an orphan history event without repairing it or disabling write constraints', async () => {
  const dataRoot = realpathSync(mkdtempSync(join(tmpdir(), 'kite-startup-fk-')));
  const profile = 'default';
  const options = { dataRoot, profile };
  try {
    const original = await openSqliteStore(options);
    let storeId: string;
    try {
      storeId = (await original.getMetadata()).storeId;
      await original.createWorkspace({
        expectedStoreId: storeId,
        id: 'project',
        rootUri: 'file:///fixture',
        name: 'fixture',
      });
      await original.createSession({
        expectedStoreId: storeId,
        commandId: 'create',
        subjectId: 'owner',
        workspaceId: 'project',
        sessionId: 'healthy',
        title: 'Keep me',
      });
    } finally {
      await original.close();
    }
    const raw = new Database(join(dataRoot, profile, 'core.db'));
    try {
      raw.run('PRAGMA foreign_keys=OFF');
      raw.run("UPDATE change_event SET scope_session_id='missing' WHERE cursor=1");
      expect(raw.query('PRAGMA foreign_key_check').all()).toHaveLength(1);
    } finally {
      raw.close();
    }
    const reopened = await openSqliteStore(options);
    try {
      expect((await reopened.getMetadata()).storeId).toBe(storeId);
      expect(await reopened.getSession('healthy')).toMatchObject({ title: 'Keep me' });
    } finally {
      await reopened.close();
    }
    const access = acquireProfileAccess(options);
    try {
      const connection = openDatabase(access, false);
      try {
        expect(connection.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
        expect(() =>
          connection.run(
            "UPDATE change_event SET scope_session_id='another-missing' WHERE cursor=2",
          ),
        ).toThrow(/FOREIGN KEY/i);
        expect(connection.query('PRAGMA foreign_key_check').all()).toHaveLength(1);
        expect(
          connection.query('SELECT scope_session_id FROM change_event WHERE cursor=1').get(),
        ).toEqual({ scope_session_id: 'missing' });
      } finally {
        connection.close(true);
      }
    } finally {
      access.lock.release();
    }
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('execution and command covering checks match SQLite for composite, nullable and orphan keys', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      PRAGMA foreign_keys=OFF;
      CREATE TABLE session(id TEXT PRIMARY KEY);
      CREATE TABLE change_event(cursor INTEGER PRIMARY KEY, scope_session_id TEXT REFERENCES session(id));
      CREATE INDEX change_event_session_cursor ON change_event(scope_session_id,cursor);
      CREATE TABLE run(id TEXT COLLATE NOCASE, session_id TEXT, PRIMARY KEY(id,session_id));
      CREATE TABLE message(id TEXT PRIMARY KEY);
      CREATE TABLE execution(
        id TEXT PRIMARY KEY, scope TEXT REFERENCES session(id), run_id TEXT,
        parent TEXT REFERENCES execution(id), FOREIGN KEY(run_id,scope) REFERENCES run(id,session_id)
      );
      CREATE TABLE command(
        id TEXT PRIMARY KEY, result TEXT REFERENCES message(id),
        parent TEXT REFERENCES command(id), scope TEXT REFERENCES session(id)
      );
      CREATE INDEX execution_startup_foreign_keys ON execution(scope,run_id,parent);
      CREATE INDEX command_startup_foreign_keys ON command(result,parent,scope);
      INSERT INTO session VALUES('s'),('other');
      INSERT INTO run VALUES('RUN','s');
      INSERT INTO message VALUES('msg');
      INSERT INTO execution VALUES('parent','s','run',NULL),('child','s',NULL,'parent'),('nullable',NULL,'absent',NULL);
      INSERT INTO command VALUES('first','msg',NULL,'s'),('second',NULL,'first','s');
    `);
    validate(db, false);
    for (const statement of [
      "UPDATE execution SET scope='other' WHERE id='parent'",
      "UPDATE execution SET parent='missing' WHERE id='child'",
      "UPDATE execution SET run_id=X'52554E' WHERE id='parent'",
      "UPDATE command SET result='missing' WHERE id='first'",
      "UPDATE command SET parent='missing' WHERE id='second'",
    ]) {
      db.run('SAVEPOINT orphan');
      db.run(statement);
      expect(!!db.query('PRAGMA foreign_key_check').get()).toBe(true);
      expect(hasStartupForeignKeyViolations(db)).toBe(true);
      db.run('ROLLBACK TO orphan');
      db.run('RELEASE orphan');
    }
    validate(db, false);
    // A look-alike index covering only part of the key set cannot hide an orphan.
    db.exec(`
      DROP INDEX command_startup_foreign_keys;
      CREATE INDEX command_startup_foreign_keys ON command(scope);
      UPDATE command SET result='missing' WHERE id='first';
    `);
    validate(db, true);
  } finally {
    db.close();
  }
});
