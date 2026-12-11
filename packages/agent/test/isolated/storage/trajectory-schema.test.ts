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
