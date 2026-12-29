import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  privateDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { defaultWindowsPathSecurity } from '../../../src/platform/windows-path-security';
import { openSqliteStore, preflightSqliteStore, sqliteStorageAssets } from '../../../src/sqlite';
import { activeGroupExecutionIdsSql } from '../../../src/storage/sqlite/execution-group-safety';
import {
  childEnvelope,
  readLinkedBody,
  restoreChildFields,
  restoreEvidence,
  saveBody,
  shareEvidence,
} from '../../../src/storage/sqlite/history-bodies';
import { matchingSchema, supportedSchemas } from '../../../src/storage/sqlite/migrations';

function legacyFixture(cursor = '9007199254740993') {
  const directory = temporaryDirectory('kite-trajectory-migration-');
  const profile = { dataRoot: directory, profile: 'legacy' };
  const path = join(directory, 'legacy');
  privateDirectory(path);
  const writePrivate = (name: string, text: string) => {
    const security = defaultWindowsPathSecurity();
    if (security) security.writePrivateFile(name, Buffer.from(text));
    else writeFileSync(name, text, { mode: 0o600 });
  };
  const databasePath = join(path, 'core.db');
  writePrivate(databasePath, '');
  const db = new Database(databasePath);
  const baseline = readFileSync(
    new URL('../../../src/storage/migrations/0001-baseline.sql', import.meta.url),
    'utf8',
  );
  const checksum = createHash('sha256').update(baseline).digest('hex');
  db.exec(baseline);
  db.run('INSERT INTO schema_migration VALUES(?,?,?)', ['0001-baseline', checksum, 'original']);
  db.run(
    'INSERT INTO storage_meta(singleton,store_id,format_major,replay_floor,last_change_cursor) VALUES(1,?,1,?,?)',
    ['legacy-origin', BigInt(cursor) < 0n ? -1n : 0n, BigInt(cursor)],
  );
  db.run(
    'INSERT INTO change_event(cursor,scope_session_id,object_id,revision,type,payload_json) VALUES(1,NULL,?,0,?,?)',
    ['original', 'workspace.created', '  {"original":true}  '],
  );
  db.close(true);
  writePrivate(
    join(path, 'profile.json'),
    JSON.stringify({ formatMajor: 1, schemaChecksum: checksum }),
  );
  return {
    profile,
    path,
    databasePath,
    checksum,
    close: () => rmSync(directory, { recursive: true, force: true }),
  };
}

test('readonly old schema stays byte-identical; writer upgrades once at the exact Decimal64 cursor', async () => {
  const f = legacyFixture();
  try {
    const databaseBytes = readFileSync(f.databasePath),
      markerBytes = readFileSync(join(f.path, 'profile.json'));
    expect(await preflightSqliteStore(f.profile)).toEqual({
      status: 'compatible',
      storeId: 'legacy-origin',
      formatMajor: 1,
    });
    const readonly = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    expect((await readonly.getMetadata()).lastChangeCursor).toBe('9007199254740993');
    expect(
      await readonly.readSavedTurnContext({
        expectedStoreId: 'legacy-origin',
        sessionId: 'legacy',
        executionId: 'before-upgrade',
        subjectId: 'owner',
      }),
    ).toBeNull();
    await readonly.close();
    expect(readFileSync(f.databasePath)).toEqual(databaseBytes);
    expect(readFileSync(join(f.path, 'profile.json'))).toEqual(markerBytes);
    const writer = await openSqliteStore(f.profile);
    expect((await writer.getMetadata()).lastChangeCursor).toBe('9007199254740993');
    await writer.close();
    const db = new Database(f.databasePath);
    expect(matchingSchema(db)?.migrations.map((item) => item.id)).toEqual([
      '0001-baseline',
      '0002-trajectory-facts',
      '0003-model-body-parts',
      '0004-session-state-indexes',
      '0005-startup-worktrees',
      '0006-startup-worktree-failure-retry',
      '0007-startup-worktree-cancellation-retry',
      '0008-turn-context-estimates',
      '0009-pending-turn-context',
      '0010-session-project-instructions',
      '0011-startup-foreign-key-indexes',
      '0012-approval-input-archive',
      '0013-recovery-directory-indexes',
      '0014-trajectory-evidence',
      '0015-model-body-compression',
      '0016-history-bodies',
      '0017-request-bodies',
      '0018-event-history',
      '0019-indexed-facts',
      '0020-event-lookup-indexes',
      '0021-context-calibration',
      '0022-retire-model-authorization',
      '0023-shell-review',
      '0024-shell-review-stop',
      '0025-shell-assessment',
      '0026-shell-recovery',
      '0027-tool-review',
    ]);
    expect(
      db
        .query('SELECT CAST(trajectory_enabled_after_cursor AS TEXT) AS cursor FROM storage_meta')
        .get(),
    ).toEqual({ cursor: '9007199254740993' });
    expect(db.query('SELECT payload_json,trajectory_fact_json FROM change_event').get()).toEqual({
      payload_json: '  {"original":true}  ',
      trajectory_fact_json: null,
    });
    db.run('UPDATE storage_meta SET last_change_cursor=last_change_cursor+1');
    db.close(true);
    const reopened = await openSqliteStore(f.profile);
    await reopened.close();
    const cold = new Database(f.databasePath, { readonly: true });
    expect(
      cold
        .query('SELECT CAST(trajectory_enabled_after_cursor AS TEXT) AS cursor FROM storage_meta')
        .get(),
    ).toEqual({ cursor: '9007199254740993' });
    cold.close(true);
    expect(JSON.parse(readFileSync(join(f.path, 'profile.json'), 'utf8'))).toEqual({
      formatMajor: 1,
      schemaChecksum: supportedSchemas().at(-1)!.checksum,
    });
    expect(supportedSchemas()[0]!.checksum).toBe(f.checksum);
  } finally {
    f.close();
  }
});

test('failed marker migration rolls back columns and migration identity without rewriting the profile hint', async () => {
  const f = legacyFixture('-1');
  try {
    const marker = readFileSync(join(f.path, 'profile.json'));
    await expect(openSqliteStore(f.profile)).rejects.toBeDefined();
    const db = new Database(f.databasePath, { readonly: true });
    expect(matchingSchema(db)?.migrations.map((item) => item.id)).toEqual(['0001-baseline']);
    expect(
      db
        .query('PRAGMA table_info(change_event)')
        .all()
        .some((row) => (row as { name: string }).name === 'trajectory_fact_json'),
    ).toBe(false);
    expect(db.query('SELECT payload_json FROM change_event').get()).toEqual({
      payload_json: '  {"original":true}  ',
    });
    db.close(true);
    expect(readFileSync(join(f.path, 'profile.json'))).toEqual(marker);
  } finally {
    f.close();
  }
});

test('new Store starts with zero history boundary and exact checked-in migration assets', async () => {
  const directory = temporaryDirectory('kite-trajectory-new-store-');
  try {
    const store = await openSqliteStore({ dataRoot: directory, profile: 'fresh' });
    await store.close();
    const db = new Database(join(directory, 'fresh', 'core.db'), { readonly: true });
    expect(db.query('SELECT trajectory_enabled_after_cursor FROM storage_meta').get()).toEqual({
      trajectory_enabled_after_cursor: 0,
    });
    expect(matchingSchema(db)?.checksum).toBe(supportedSchemas().at(-1)!.checksum);
    db.close(true);
    expect(sqliteStorageAssets().migrations.map((url) => url.pathname.split('/').at(-1))).toEqual([
      '0001-baseline.sql',
      '0002-trajectory-facts.sql',
      '0003-model-body-parts.sql',
      '0004-session-state-indexes.sql',
      '0005-startup-worktrees.sql',
      '0006-startup-worktree-failure-retry.sql',
      '0007-startup-worktree-cancellation-retry.sql',
      '0008-turn-context-estimates.sql',
      '0009-pending-turn-context.sql',
      '0010-session-project-instructions.sql',
      '0011-startup-foreign-key-indexes.sql',
      '0012-approval-input-archive.sql',
      '0013-recovery-directory-indexes.sql',
      '0014-trajectory-evidence.sql',
      '0015-model-body-compression.sql',
      '0016-history-bodies.sql',
      '0017-request-bodies.sql',
      '0018-event-history.sql',
      '0019-indexed-facts.sql',
      '0020-event-lookup-indexes.sql',
      '0021-context-calibration.sql',
      '0022-retire-model-authorization.sql',
      '0023-shell-review.sql',
      '0024-shell-review-stop.sql',
      '0025-shell-assessment.sql',
      '0026-shell-recovery.sql',
      '0027-tool-review.sql',
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  '0004-session-state-indexes',
  '0006-startup-worktree-failure-retry',
  '0007-startup-worktree-cancellation-retry',
  '0008-turn-context-estimates',
  '0009-pending-turn-context',
  '0010-session-project-instructions',
  '0011-startup-foreign-key-indexes',
  '0012-approval-input-archive',
  '0013-recovery-directory-indexes',
  '0014-trajectory-evidence',
  '0015-model-body-compression',
  '0016-history-bodies',
  '0017-request-bodies',
  '0018-event-history',
  '0019-indexed-facts',
  '0020-event-lookup-indexes',
  '0021-context-calibration',
  '0022-retire-model-authorization',
  '0023-shell-review',
  '0024-shell-review-stop',
  '0025-shell-assessment',
  '0026-shell-recovery',
  '0027-tool-review',
])('%s carries forward only the previous valid recovery cookie', (id) => {
  const db = new Database(':memory:');
  try {
    const migrations = supportedSchemas().at(-1)!.migrations;
    const indexMigration = migrations.findIndex((item) => item.id === id);
    for (const migration of migrations.slice(0, indexMigration)) db.exec(migration.sql);
    db.run("INSERT INTO storage_meta(singleton,store_id,format_major) VALUES(1,'original',1)");
    const cookie = () =>
      db.query<{ schema_version: number }, []>('PRAGMA schema_version').get()!.schema_version;
    const before = cookie();
    db.run('UPDATE recovery_audit_writer SET writing=1 WHERE singleton=1');
    db.run("INSERT INTO recovery_audit VALUES('valid',1,'original',?,7)", [before]);
    db.run("INSERT INTO recovery_audit VALUES('stale',1,'original',?,8)", [before - 1]);
    db.run('UPDATE recovery_audit_writer SET writing=0 WHERE singleton=1');
    db.exec(migrations[indexMigration]!.sql);
    expect(cookie()).toBeGreaterThan(before);
    expect(db.query('SELECT * FROM recovery_audit ORDER BY run_id').all()).toEqual([
      {
        run_id: 'stale',
        version: 1,
        store_id: 'original',
        schema_cookie: before - 1,
        covered_seq: 8,
      },
      {
        run_id: 'valid',
        version: 1,
        store_id: 'original',
        schema_cookie: cookie(),
        covered_seq: 7,
      },
    ]);
    expect(db.query('SELECT writing FROM recovery_audit_writer').get()).toEqual({ writing: 0 });
  } finally {
    db.close(true);
  }
});

test.each([
  false,
  true,
])('index-only startup upgrade preserves the prior marker or advances without rewriting history (orphan=%s)', async (orphan) => {
  const f = legacyFixture();
  try {
    const schemas = supportedSchemas();
    const latest = schemas.at(-1)!;
    const previous = schemas.find(
      (schema) => schema.migrations.at(-1)?.id === '0010-session-project-instructions',
    )!;
    const original = new Database(f.databasePath);
    try {
      for (const migration of previous.migrations.slice(1)) {
        original.exec(migration.sql);
        original.run('INSERT INTO schema_migration VALUES(?,?,?)', [
          migration.id,
          migration.checksum,
          'fixture',
        ]);
      }
      if (orphan) {
        original.run('PRAGMA foreign_keys=OFF');
        original.run("UPDATE change_event SET scope_session_id='missing' WHERE cursor=1");
      }
    } finally {
      original.close();
    }
    const marker = join(f.path, 'profile.json');
    writeFileSync(marker, JSON.stringify({ formatMajor: 1, schemaChecksum: previous.checksum }));
    if (orphan)
      await expect(openSqliteStore(f.profile)).rejects.toMatchObject({
        code: 'store_incompatible',
      });
    else await (await openSqliteStore(f.profile)).close();
    const checked = new Database(f.databasePath);
    try {
      expect(matchingSchema(checked)?.checksum).toBe(orphan ? previous.checksum : latest.checksum);
      expect(JSON.parse(readFileSync(marker, 'utf8')).schemaChecksum).toBe(
        orphan ? previous.checksum : latest.checksum,
      );
      expect(
        checked.query('SELECT cursor,scope_session_id,payload_json FROM change_event').all(),
      ).toEqual([
        {
          cursor: 1,
          scope_session_id: orphan ? 'missing' : null,
          payload_json: '  {"original":true}  ',
        },
      ]);
    } finally {
      checked.close();
    }
  } finally {
    f.close();
  }
});

test('recovery, sidebar and event lookups seek partial indexes without sorting', () => {
  const db = new Database(':memory:');
  try {
    for (const migration of supportedSchemas().at(-1)!.migrations) db.exec(migration.sql);
    const seek = (index: string, query: string) => {
      const plan = db.query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${query}`).all();
      const searches = plan.filter(({ detail }) => detail.startsWith('SEARCH '));
      expect(searches.map(({ detail }) => detail).join(' ')).toContain(index);
      expect(plan.some(({ detail }) => detail.includes('TEMP B-TREE'))).toBe(false);
    };
    seek(
      'change_event_message_update',
      `SELECT cursor,scope_session_id,object_id,type,trajectory_fact_json FROM recorded_event
       WHERE scope_session_id='local' AND object_id='new' AND type='message.updated'
       ORDER BY cursor DESC LIMIT 1`,
    );
    const agentEvents = `FROM change_event v WHERE v.scope_session_id='local'
      AND v.type IN ('execution.finished','agent.message_ready')`;
    seek('COVERING INDEX change_event_agent_wait', `SELECT MAX(v.cursor) ${agentEvents}`);
    seek(
      'COVERING INDEX change_event_agent_wait',
      `SELECT v.cursor,v.type,v.object_id ${agentEvents} AND v.cursor>0 ORDER BY v.cursor LIMIT 100`,
    );
    seek(
      'execution_collect_recovery',
      `SELECT * FROM execution WHERE root_session_id='root' AND id>'last'
       AND adapter_id='builtin.files/collect'
       AND state IN('planned','dispatching','running','outcome_unknown','failed','cancelled')
       ORDER BY id LIMIT 50`,
    );
    seek(
      'collection_recovery_page',
      `SELECT r.key,r.scope_id,r.json FROM extension_record r JOIN session s ON s.id=r.scope_id
       WHERE r.extension_id='builtin.files' AND r.scope_kind='session'
       AND r.content_type='builtin.files.collection' AND r.fork_provenance_json IS NULL
       AND s.root_id='root' AND r.key>'last' ORDER BY r.key LIMIT 50`,
    );
    seek(
      'worktree_source_target (extension_id=? AND scope_kind=? AND origin_store_id=? AND <expr>=?',
      `SELECT json FROM extension_record WHERE extension_id='builtin.shell' AND scope_kind='session'
       AND content_type='application/vnd.kite.git-worktree-operation+json' AND content_version=1
       AND origin_store_id='local' AND fork_provenance_json IS NULL
       AND json_extract(CASE WHEN json_valid(json) THEN json END,'$.plan.targetPath') IN ('a','b')`,
    );
    seek(
      'message_local_user_latest',
      `SELECT source_json FROM message WHERE session_id='local' AND role='user'
       AND status='complete' AND fork_source_message_id IS NULL ORDER BY seq DESC LIMIT 1`,
    );
    seek(
      'change_event_fork_latest',
      `SELECT payload_json FROM change_event WHERE scope_session_id='local'
       AND type='session.forked' ORDER BY cursor DESC LIMIT 1`,
    );
  } finally {
    db.close();
  }
});

test('group boundaries include both root claims once and exclude unrelated or settled executions', () => {
  using db = new Database(':memory:');
  db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY,root_id TEXT);
    CREATE TABLE execution(id TEXT PRIMARY KEY,session_id TEXT,root_session_id TEXT,state TEXT);
    INSERT INTO session VALUES ('child','a'),('other','b');
    INSERT INTO execution VALUES ('both','child','a','running'),('lineage','child','b','planned'),
      ('recorded','other','a','dispatching'),('missing','gone','a','outcome_unknown'),
      ('foreign','other','b','running'),('done','child','a','succeeded');`);
  expect(
    db
      .query(`SELECT id FROM execution WHERE id IN (${activeGroupExecutionIdsSql}) ORDER BY id`)
      .values('a', 'a')
      .flat(),
  ).toEqual(['both', 'lineage', 'missing', 'recorded']);
});

test('trajectory evidence belongs to one live change event and expires with it', () => {
  const db = new Database(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    const { migrations } = supportedSchemas().find(
      (version) => version.migrations.at(-1)?.id === '0014-trajectory-evidence',
    )!;
    for (const migration of migrations.slice(0, -1)) db.exec(migration.sql);
    db.exec(
      "INSERT INTO change_event(cursor,object_id,revision,type,payload_json) VALUES(42,'id',1,'test','{}')",
    );
    db.exec(migrations.at(-1)!.sql);
    const evidence = db.query('SELECT cursor FROM trajectory_evidence');
    expect(evidence.all()).toEqual([]);
    const insert = db.query("INSERT INTO trajectory_evidence VALUES(?,2,X'0102')");
    expect(() => insert.run(43)).toThrow();
    insert.run(42);
    expect(() => insert.run(42)).toThrow();
    expect(evidence.all()).toEqual([{ cursor: 42 }]);
    db.exec('DELETE FROM change_event WHERE cursor=42');
    expect(evidence.all()).toEqual([]);
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('model body compression migration preserves legacy text and binary parts', () => {
  const db = new Database(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    const { migrations } = supportedSchemas().find(
      (version) => version.migrations.at(-1)?.id === '0015-model-body-compression',
    )!;
    for (const migration of migrations.slice(0, -1)) db.exec(migration.sql);
    db.exec(`
      INSERT INTO blob VALUES('body',12,'fixture');
      INSERT INTO model_body_part VALUES('body',0,'text',8,0),('body',1,'binary',3,1);
    `);
    db.exec(migrations.at(-1)!.sql);
    db.exec("INSERT INTO model_body_part VALUES('body',2,'compressed',10,0,32)");
    expect(
      db
        .query('SELECT part_hash,part_size,base64,raw_size FROM model_body_part ORDER BY ordinal')
        .all(),
    ).toEqual([
      { part_hash: 'text', part_size: 8, base64: 0, raw_size: null },
      { part_hash: 'binary', part_size: 3, base64: 1, raw_size: null },
      { part_hash: 'compressed', part_size: 10, base64: 0, raw_size: 32 },
    ]);
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('shared history rejects foreign child configuration and releases only the final owner', () => {
  using db = new Database(':memory:');
  db.exec(
    'PRAGMA foreign_keys=ON; CREATE TABLE execution(id TEXT PRIMARY KEY);CREATE TABLE command(id TEXT PRIMARY KEY);CREATE TABLE change_event(cursor INTEGER PRIMARY KEY);CREATE TABLE recovery_audit_writer(singleton,writing);CREATE TABLE recovery_audit(schema_cookie,version,store_id);CREATE TABLE storage_meta(store_id,singleton);',
  );
  db.exec(
    supportedSchemas()
      .at(-1)!
      .migrations.find((m) => m.id === '0016-history-bodies')!.sql,
  );
  db.exec(
    supportedSchemas()
      .at(-1)!
      .migrations.find((m) => m.id === '0017-request-bodies')!.sql,
  );
  db.exec(
    "INSERT INTO command VALUES('a'),('b'); INSERT INTO execution VALUES('e'); INSERT INTO change_event VALUES(1),(2)",
  );
  const fixed = { instructions: 'long input'.repeat(3000) };
  const digest = saveBody(db, fixed)!;
  const owners = new Map<string, number>();
  shareEvidence(db, [{ input: fixed }], owners);
  expect([...owners.keys()]).toEqual([digest]);
  db.run("INSERT INTO request_link(execution_id,digest) VALUES('e',?)", [digest]);
  db.run('INSERT INTO history_link(cursor,digest) VALUES(1,?)', [digest]);
  db.run("INSERT INTO request_link(command_id,digest) VALUES('a',?)", [digest]);
  expect(() => readLinkedBody(db, 'command_id', 'b', digest)).toThrow('history_body_invalid');
  db.exec('DELETE FROM history_link WHERE cursor=1;DELETE FROM execution');
  expect(readLinkedBody(db, 'command_id', 'a', digest)).toEqual(fixed);
  db.exec('DELETE FROM request_link');
  expect(db.query('SELECT 1 FROM history_body WHERE digest=?').get(digest)).toBeNull();
  const a = saveBody(db, { id: 'a', data: 'A'.repeat(4000) })!;
  const b = saveBody(db, { id: 'b', data: 'B'.repeat(4000) })!;
  db.run("INSERT INTO history_link(command_id,digest) VALUES('a',?),('b',?)", [a, b]);
  const get = (digest: string) =>
    restoreChildFields(db, {
      origin_command_id: 'a',
      child_configuration_json: childEnvelope(digest, {}),
    });
  expect(() => get(b)).toThrow('history_body_invalid');
  expect(JSON.parse(String(get(a).child_configuration_json)).id).toBe('a');
  db.run("UPDATE history_body SET content=x'00' WHERE digest=?", [a]);
  expect(() => get(a)).toThrow();
  db.exec("DELETE FROM command WHERE id='a'");
  expect(() => get(a)).toThrow('history_body_invalid');
  const original = '🙂'.repeat(10000);
  for (const cursor of [1, 2]) {
    const material = [{ body: original + cursor }];
    const links = new Map<string, number>();
    const fields = shareEvidence(db, material, links);
    for (const digest of links.keys())
      db.run('INSERT INTO history_link(cursor,digest) VALUES(?,?)', [cursor, digest]);
    restoreEvidence(db, String(cursor), fields, material);
    expect(material[0]!.body).toBe(original + cursor);
  }
  const shared = db
    .query<{ digest: string }, []>(
      'SELECT digest FROM history_link GROUP BY digest HAVING count(*)>1',
    )
    .get()!.digest;
  db.exec('DELETE FROM change_event WHERE cursor=1');
  expect(db.query('SELECT 1 FROM history_body WHERE digest=?').get(shared)).toBeTruthy();
  db.exec('DELETE FROM change_event; DELETE FROM command');
  expect(db.query('SELECT 1 FROM history_body').get()).toBeNull();
});

test('indexed facts preserve 0018 rows and exact decimal cursors on migration', () => {
  using db = new Database(':memory:');
  const steps = supportedSchemas().find(
    (schema) => schema.migrations.at(-1)?.id === '0019-indexed-facts',
  )!.migrations;
  for (const step of steps.slice(0, -1)) db.exec(step.sql);
  db.exec(
    "INSERT INTO change_event(cursor,object_id,revision,type,payload_json) VALUES(1,'a',0,'original','null'),(9007199254740993,'b',0,'new','null')",
  );
  const legacy = JSON.stringify({
    format: 'kite.trajectory-fact',
    version: 1,
    event: { sequence: '1', origin: { storeId: 'original', cursor: '1' } },
  });
  db.run(
    "INSERT INTO event_history(cursor,occurred_at,category,details_json,payload_json,trajectory_fact_json) VALUES(1,11,'command','{}','null',?)",
    [legacy],
  );
  db.exec(steps.at(-1)!.sql);
  expect(db.query('SELECT trajectory_fact_json FROM recorded_event WHERE cursor=1').get()).toEqual({
    trajectory_fact_json: legacy,
  });
  db.run(
    "INSERT INTO event_history(cursor,occurred_at,category,details_json,payload_json,trajectory_fact_json,indexed_fact) VALUES(9007199254740993,12,'command','{}','null',?,1)",
    [JSON.stringify({ event: { origin: { storeId: 'other' } } })],
  );
  const row = db
    .query<{ trajectory_fact_json: string }, []>(
      'SELECT trajectory_fact_json FROM recorded_event WHERE cursor>1',
    )
    .get()!;
  expect(JSON.parse(row.trajectory_fact_json).event).toMatchObject({
    sequence: '9007199254740993',
    origin: { storeId: 'other', cursor: '9007199254740993' },
    sourceEventType: 'new',
    occurredAt: 12,
  });
});

test('an already open legacy connection cannot create, dispatch or complete checks across upgrade', () => {
  const root = temporaryDirectory('kite-check-upgrade-');
  const path = join(root, 'legacy.db');
  const writer = new Database(path);
  const old = new Database(path);
  try {
    writer.exec(`CREATE TABLE command(id TEXT PRIMARY KEY,kind TEXT);
    CREATE TABLE execution(id TEXT PRIMARY KEY,kind TEXT,run_id TEXT,origin_command_id TEXT,state TEXT,dispatched INTEGER,dispatch_authorization_json TEXT,result_json TEXT);
    CREATE TABLE recovery_audit_writer(singleton,writing);
    CREATE TABLE recovery_audit(schema_cookie,version,store_id);
    CREATE TABLE storage_meta(store_id,singleton);
    INSERT INTO command VALUES ('old','authorization.check'),('business','run.start');
    INSERT INTO execution VALUES
      ('queued','model',NULL,'old','planned',0,NULL,NULL),
      ('running','model',NULL,'old','running',1,NULL,'partial'),
      ('historical','model',NULL,'old','succeeded',1,NULL,'approve_once'),
      ('tool','tool','r','business','planned',0,NULL,NULL),
      ('sent','job',NULL,'business','running',1,NULL,NULL);`);
    const dispatch = old.query(
      "UPDATE execution SET dispatched=1, state='dispatching', dispatch_authorization_json=? WHERE id=?",
    );
    expect(old.query('SELECT COUNT(*) AS n FROM execution').get()).toEqual({ n: 5 });
    const migration = supportedSchemas()
      .at(-1)!
      .migrations.find((m) => m.id === '0022-retire-model-authorization')!;
    writer.exec(migration.sql);
    expect(() => old.run("INSERT INTO command VALUES ('next','authorization.check')")).toThrow(
      'authorization_check_unavailable',
    );
    expect(() => dispatch.run('{}', 'queued')).toThrow('authorization_check_unavailable');
    expect(() =>
      old.run(
        "UPDATE execution SET state='succeeded',result_json='approve_once' WHERE id='running'",
      ),
    ).toThrow('authorization_check_unavailable');
    for (const auth of [
      {},
      { checkExecutionId: 'old' },
      { authority: 'host', checkExecutionId: 'old' },
      { authority: 'host', materialReviewed: true },
    ])
      expect(() => dispatch.run(JSON.stringify(auth), 'tool')).toThrow(
        'authorization_policy_changed',
      );
    expect(old.query("SELECT result_json FROM execution WHERE id='historical'").get()).toEqual({
      result_json: 'approve_once',
    });
    expect(old.query("SELECT state,result_json FROM execution WHERE id='running'").get()).toEqual({
      state: 'running',
      result_json: 'partial',
    });
    expect(old.query("SELECT state FROM execution WHERE id='tool'").get()).toEqual({
      state: 'planned',
    });
    writer.run("UPDATE execution SET state='cancelled' WHERE id='queued'");
    writer.run("UPDATE execution SET state='failed' WHERE id='running'");
    old.run("UPDATE execution SET state='succeeded' WHERE id='sent'");
    expect(old.query("SELECT state FROM execution WHERE id='sent'").get()).toEqual({
      state: 'succeeded',
    });

    writer.exec(
      'ALTER TABLE execution ADD COLUMN adapter_id TEXT; ALTER TABLE execution ADD COLUMN attempt INTEGER; ALTER TABLE execution ADD COLUMN cancel_requested INTEGER DEFAULT 0',
    );
    writer.run(
      "INSERT INTO execution(id,kind,adapter_id,attempt,state,dispatched) VALUES('shell','job','shell.command',1,'planned',0)",
    );
    for (const migration of supportedSchemas()
      .at(-1)!
      .migrations.filter((m) =>
        ['0023-shell-review', '0024-shell-review-stop', '0025-shell-assessment'].includes(m.id),
      ))
      writer.exec(migration.sql);
    expect(() => dispatch.run('{"authority":"host"}', 'shell')).toThrow('shell_policy_changed');
    const expected = {
      authority: 'host',
      shellPolicy: 'classified',
      revision: 'original',
      shellReviewBinding: 'binding',
    };
    writer.run(
      "INSERT INTO shell_review(execution_id,attempt,policy,binding,context_digest,state,started_at) VALUES ('shell',1,'original','binding','input','pending',1)",
    );
    const attempt = (changes = {}) =>
      dispatch.run(JSON.stringify({ ...expected, ...changes }), 'shell');
    expect(() => attempt()).toThrow('shell_review_unavailable');
    writer.run("UPDATE shell_review SET state='reject' WHERE execution_id='shell'");
    expect(() => attempt({ interactionId: 'manual' })).toThrow('shell_review_unavailable');
    writer.run("UPDATE shell_review SET state='ask_user' WHERE execution_id='shell'");
    expect(() => attempt({ interactionId: 'manual' })).toThrow('shell_review_unavailable');
    writer.run("UPDATE shell_review SET state='approve_once' WHERE execution_id='shell'");
    expect(() => attempt()).toThrow('shell_review_unavailable');
    writer.run("UPDATE shell_review SET assessment_json='{}' WHERE execution_id='shell'");
    expect(() => attempt({ interactionId: 'manual' })).toThrow('shell_review_unavailable');
    for (const changed of [{ revision: 'changed' }, { shellReviewBinding: 'another' }])
      expect(() => attempt(changed)).toThrow('shell_review_unavailable');
    expect(old.query("SELECT state FROM execution WHERE id='shell'").get()).toEqual({
      state: 'planned',
    });
    // A writer already connected before 0027 only knows 'authority: host'.
    // It must neither bypass action review nor change a pending Shell verdict.
    const upgrade = supportedSchemas()
      .at(-1)!
      .migrations.find((m) => m.id === '0027-tool-review')!;
    writer.exec(upgrade.sql);
    writer.run("UPDATE execution SET attempt=1, adapter_id='files.write' WHERE id='tool'");
    expect(() => dispatch.run('{"authority":"host"}', 'tool')).toThrow('tool_policy_changed');
    const tool = {
      authority: 'host',
      toolPolicy: 'classified',
      revision: 'original',
      actionReviewBinding: 'once',
    };
    const sendTool = (changes = {}) =>
      dispatch.run(JSON.stringify({ ...tool, ...changes }), 'tool');
    writer.run(
      "INSERT INTO shell_review(execution_id,attempt,policy,binding,context_digest,state,started_at,action_domain,action_fingerprint) VALUES ('tool',1,'original','once','input','pending',1,'files','stamp')",
    );
    expect(() => sendTool()).toThrow('action_review_unavailable');
    writer.run(
      "UPDATE shell_review SET state='approve_once',assessment_json='{}' WHERE execution_id='tool'",
    );
    for (const changes of [
      { interactionId: 'manual' },
      { revision: 'changed' },
      { actionReviewBinding: 'another' },
      { actionReviewBinding: null },
    ]) {
      expect(() => sendTool(changes)).toThrow('action_review_unavailable');
    }
    sendTool();
    expect(old.query("SELECT state FROM execution WHERE id='tool'").get()).toEqual({
      state: 'dispatching',
    });
    attempt();
    expect(old.query("SELECT state FROM execution WHERE id='shell'").get()).toEqual({
      state: 'dispatching',
    });
  } finally {
    old.close();
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});
