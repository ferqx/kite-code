import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pendingAttachmentSchemas } from '../../../../../apps/desktop/electron/pending-attachments';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { canonicalJson } from '../../../src/json';
import {
  createProfileBackup,
  inspectProfileBackup,
  inspectProfileRestore,
  restoreProfileBackup,
} from '../../../src/maintenance';
import { desktopPrivateIndexes } from '../../../src/maintenance/desktop-private';
import { acquireProfileAccess, selectProfile } from '../../../src/platform/profile';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json } from '../../../src/storage/types';

const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const proof = (value: Json) => hash(canonicalJson(value));
const payload = Buffer.from('完整原附件\r\n🙂'.repeat(9000));
const originalDraft = Buffer.from('原来的草稿\n');

function rows(db: Database) {
  return Object.fromEntries(
    db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name",
      )
      .all()
      .map(({ name }) => [name, db.query(`SELECT rowid,* FROM ${name} ORDER BY rowid`).all()]),
  );
}
function withDatabase<T>(path: string, work: (db: Database) => T): T {
  const db = new Database(path);
  try {
    return work(db);
  } finally {
    db.close(true);
  }
}

async function fixture(version: 10 | 11 | 12 | 13 | 14 | 15, wal = false, working = false) {
  const root = temporaryDirectory('kite-current-desktop-backup-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  try {
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'Private records',
      rootUri: pathToFileURL(root).href,
    });
    await store.createSession({
      expectedStoreId: storeId,
      workspaceId: 'w',
      sessionId: 's',
      commandId: 'seed-session',
      subjectId: 'owner',
      title: 'Original session',
    });
  } finally {
    await store.close();
  }
  const workPath = `files/${hash(storeId)}/${hash('s')}/plans/${hash('plan')}/plan.md`;
  if (working) {
    withDatabase(profile.databasePath, (db) =>
      db
        .query(
          "INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,content_type,content_version,origin_store_id,json) VALUES('builtin.planning','session','s','plan/original',1,'builtin.planning.record',1,?,?)",
        )
        .run(storeId, JSON.stringify({ kind: 'plan_document', file: { path: workPath } })),
    );
    privateDirectory(dirname(join(profile.profilePath, workPath)));
    writeFileSync(join(profile.profilePath, workPath), originalDraft, { mode: 0o600 });
  }
  const path = join(profile.profilePath, 'desktop-private/data.sqlite');
  privateDirectory(dirname(path));
  const writerPath = wal ? join(root, 'private-writer.sqlite') : path;
  const original = withDatabase(writerPath, (db) => {
    if (wal) db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    db.exec(`PRAGMA application_id=1263888689;
      PRAGMA user_version=${version};
      CREATE TABLE drafts(id TEXT PRIMARY KEY, store_id TEXT NOT NULL, workspace_id TEXT NOT NULL, root_session_id TEXT NOT NULL, revision INTEGER NOT NULL, content TEXT NOT NULL);
      CREATE TABLE creations(command_id TEXT PRIMARY KEY, input TEXT NOT NULL, phase TEXT NOT NULL, code TEXT);
      CREATE TABLE recovery_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL);
      CREATE TABLE caller_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL);
      CREATE TABLE file_recovery_intents(intent_id TEXT PRIMARY KEY,state TEXT NOT NULL);
      CREATE TABLE answer_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL);
      CREATE TABLE configuration_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL);
      CREATE TABLE model_routes(store_id TEXT NOT NULL,session_id TEXT NOT NULL,model_id TEXT NOT NULL,PRIMARY KEY(store_id,session_id));
      CREATE TABLE mcp_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL);
      CREATE TABLE workspace_removal_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL);
      CREATE TABLE scheduled_task_runs(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,occurrence_at INTEGER NOT NULL,state TEXT NOT NULL);
      CREATE TABLE scheduled_tasks(id TEXT PRIMARY KEY,state TEXT NOT NULL);`);
    for (const [, schema] of desktopPrivateIndexes) db.exec(schema);
    db.query('INSERT INTO drafts VALUES(?,?,?,?,?,?)').run(
      'saved-draft',
      storeId,
      'w',
      's',
      3,
      JSON.stringify(originalDraft.toString()),
    );
    if (version >= 11) {
      db.exec('CREATE TABLE input_queue_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)');
      const queueBody = {
        kind: 'input.withdraw',
        targetCommandId: 'original-follow-up',
        expectedRevision: 'a'.repeat(64),
      };
      db.query('INSERT INTO input_queue_intents VALUES(?,?)').run(
        'withdraw',
        JSON.stringify({
          scope: { storeId, workspaceId: 'w', sessionId: 's' },
          subjectId: 'owner',
          operation: 'edit',
          phase: 'unknown',
          text: '中文原待发\n',
          delivered: false,
          request: { ...queueBody, expectedStoreId: storeId, commandId: 'withdraw' },
          requestDigest: proof(queueBody),
        }),
      );
    }
    if (version >= 12) {
      db.exec(
        'CREATE TABLE session_read_turns(store_id TEXT NOT NULL,session_id TEXT NOT NULL,run_id TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(store_id,session_id))',
      );
      db.query('INSERT INTO session_read_turns VALUES(?,?,?,?)').run(
        storeId,
        's',
        'original-run',
        'interrupted',
      );
    }
    if (version >= 14) {
      db.exec('CREATE TABLE worktree_starts(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)');
      db.exec(
        'CREATE TABLE worktree_attachment_chunks(draft_id TEXT NOT NULL,attachment_id TEXT NOT NULL,offset INTEGER NOT NULL,bytes BLOB NOT NULL,PRIMARY KEY(draft_id,attachment_id,offset))',
      );
    }
    if (version === 15)
      db.exec(
        'CREATE TABLE reference_spans(identity TEXT PRIMARY KEY,start INTEGER NOT NULL,end INTEGER NOT NULL)',
      );
    if (version >= 13) {
      for (const schema of pendingAttachmentSchemas) db.exec(schema);
      const draftId = hash(JSON.stringify([storeId, 'w', 's']));
      const attachment = {
        id: 'file',
        kind: 'file',
        name: '原附件.txt',
        state: 'ready',
        size: payload.length,
        mediaType: 'text/plain',
        hash: hash(payload),
      };
      const consumed = {
        id: 'consumed',
        kind: 'reference',
        name: '引用.txt',
        state: 'ready',
        uri: 'file:///owned/source.txt',
      };
      db.query('INSERT INTO pending_attachment_drafts VALUES(?,?,?,?,?,?,?)').run(
        draftId,
        storeId,
        'w',
        's',
        7,
        0,
        JSON.stringify([attachment]),
      );
      db.query('INSERT INTO pending_attachment_deleted_sessions VALUES(?,?)').run(
        storeId,
        'previous-session',
      );
      for (let offset = 0; offset < payload.length; offset += 65536)
        db.query('INSERT INTO pending_attachment_chunks VALUES(?,?,?,?)').run(
          draftId,
          attachment.id,
          offset,
          payload.subarray(offset, offset + 65536),
        );
      const body = {
        kind: 'run.start',
        content: 'Original',
        files: [{ name: consumed.name, uri: consumed.uri }],
      };
      // Include the real modern caller archive's unbounded applied records and a rowid gap.
      for (let index = 0; index < 130; index++) {
        const commandId = `command-${index}`;
        const request = { ...body, commandId, expectedStoreId: storeId };
        const record = {
          phase: index === 0 ? 'accepted' : 'applied',
          intent: {
            request,
            scope: { storeId, workspaceId: 'w', sessionId: 's' },
            subjectId: 'owner',
            target: { kind: 'session', id: 's' },
            bodyDigest: proof(request),
            requestDigest: proof(body),
          },
        };
        db.query('INSERT INTO caller_intents(rowid,command_id,state) VALUES(?,?,?)').run(
          index * 2 + 1,
          commandId,
          JSON.stringify(record),
        );
      }
      db.query('INSERT INTO pending_attachment_commands VALUES(?,?,?,?,?,?,?)').run(
        'command-0',
        draftId,
        6,
        's',
        'w',
        JSON.stringify(['already-removed', 'consumed']),
        JSON.stringify({ consumed: true, items: [consumed] }),
      );
    }
    if (wal) {
      copyFileSync(writerPath, path);
      copyFileSync(`${writerPath}-wal`, `${path}-wal`);
      chmodSync(`${path}-wal`, 0o600);
    }
    chmodSync(path, 0o600);
    return rows(db);
  });
  return {
    root,
    profile,
    storeId,
    path,
    original,
    workPath,
    destinationRoot: join(root, 'backups'),
  };
}

test.each([
  10, 11, 12, 13, 14,
] as const)('DB%d is rejected without altering source bytes', async (version) => {
  const f = await fixture(version);
  try {
    const bytes = readFileSync(f.path);
    await expect(createProfileBackup(f)).rejects.toMatchObject({ code: 'backup_ui_incompatible' });
    expect(readFileSync(f.path)).toEqual(bytes);
  } finally {
    removeTemporaryDirectory(f.root);
  }
});

test.each([
  false,
  true,
])('closed v21 captures and restores unmodified Desktop DB15 facts (WAL=%s)', async (wal) => {
  const version = 15;
  const f = await fixture(version, wal, wal);
  try {
    const originDb = readFileSync(f.path);
    const originWal = wal ? readFileSync(`${f.path}-wal`) : undefined;
    const lease = acquireProfileAccess(f.profile, 'shared');
    try {
      await expect(createProfileBackup(f)).rejects.toMatchObject({ code: 'owner_busy' });
    } finally {
      lease.lock.release();
    }
    const backup = await createProfileBackup(f);
    expect(backup.manifest.version).toBe(21);
    expect(backup.manifest.assets.desktopUi.format?.userVersion).toBe(version);
    expect(backup.manifest.workingFiles).toEqual(
      wal ? expect.objectContaining({ fileCount: '1' }) : null,
    );
    expect((await inspectProfileBackup(backup)).manifest).toEqual(backup.manifest);
    const candidate = join(backup.directory, 'desktop-private/data.sqlite');
    expect(withDatabase(candidate, rows)).toEqual(f.original);
    expect(readFileSync(f.path)).toEqual(originDb);
    if (wal) expect(readFileSync(`${f.path}-wal`)).toEqual(originWal!);
    expect(existsSync(`${f.path}-shm`)).toBe(false);
    const restore = {
      profile: f.profile,
      expectedStoreId: f.storeId,
      backup,
      intent: 'replace_with_selected_backup' as const,
    };
    await expect(
      restoreProfileBackup({ ...restore, expectedStoreId: 'foreign' }),
    ).rejects.toMatchObject({ code: 'store_identity_mismatch' });
    expect(await inspectProfileRestore({ profile: f.profile })).toBeNull();
    const result = await restoreProfileBackup(restore);
    expect(result.storeId).not.toBe(f.storeId);
    expect(readFileSync(f.path)).toEqual(readFileSync(candidate));
    expect(withDatabase(f.path, rows)).toEqual(f.original);
    expect(readFileSync(join(result.preservedDirectory, 'desktop-private/data.sqlite'))).toEqual(
      originDb,
    );
    if (wal) expect(readFileSync(join(f.profile.profilePath, f.workPath))).toEqual(originalDraft);
    const active = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect((await active.getMetadata()).storeId).toBe(result.storeId);
      expect((await active.getCommand('seed-session'))?.originStoreId).toBe(f.storeId);
      expect(await active.getCommand('command-0')).toBeNull();
    } finally {
      await active.close();
    }
  } finally {
    removeTemporaryDirectory(f.root);
  }
});

test('v21 rejects rehashed corruption, off-scope bindings, extra database objects and older manifest aliases', async () => {
  const f = await fixture(15);
  try {
    const backup = await createProfileBackup(f);
    const readyPath = join(backup.directory, 'ready.json');
    const privatePath = join(backup.directory, 'desktop-private/data.sqlite');
    const ready = readFileSync(readyPath);
    const database = readFileSync(privatePath);
    const original = readFileSync(f.path);
    for (const [sql, error] of [
      ["UPDATE pending_attachment_chunks SET bytes=X'FF' WHERE offset=0", 'backup_ui_invalid'],
      ['DELETE FROM pending_attachment_chunks WHERE offset=0', 'backup_ui_invalid'],
      ["UPDATE pending_attachment_commands SET session_id='foreign'", 'backup_ui_invalid'],
      [
        `UPDATE pending_attachment_commands SET entries=json_set(entries,'$.recovery',json_object('phase','restored','sessionId','s','workspaceId','w','revision',8,'ids',json_array('retry')))`,
        'backup_ui_invalid',
      ],
      [
        "UPDATE input_queue_intents SET state=json_set(state,'$.request.expectedStoreId','foreign')",
        'backup_ui_invalid',
      ],
      ["UPDATE session_read_turns SET status='running'", 'backup_ui_invalid'],
      ["INSERT INTO worktree_starts VALUES ('bad','{}')", 'backup_ui_invalid'],
      [
        "INSERT INTO worktree_attachment_chunks VALUES ('foreign','foreign',0,X'FF')",
        'backup_ui_invalid',
      ],
      ["INSERT INTO reference_spans VALUES ('bad',2,1)", 'backup_ui_invalid'],
      ['CREATE TABLE sqlitex_unlisted(content BLOB)', 'backup_ui_incompatible'],
      [
        `DROP INDEX caller_intents_pending; ${desktopPrivateIndexes[1][1].replace("'run.start'", "'RUN.START'")}`,
        'backup_ui_incompatible',
      ],
    ] as const) {
      writeFileSync(privatePath, database);
      withDatabase(privatePath, (db) => db.exec(sql));
      const bytes = readFileSync(privatePath);
      const manifest = JSON.parse(JSON.stringify(backup.manifest));
      manifest.assets.desktopUi.proof = { sha256: hash(bytes), byteLength: String(bytes.length) };
      writeFileSync(readyPath, JSON.stringify(manifest));
      await expect(inspectProfileBackup(backup)).rejects.toMatchObject({ code: error });
      await expect(
        restoreProfileBackup({
          profile: f.profile,
          expectedStoreId: f.storeId,
          backup: { ...backup, manifest },
          intent: 'replace_with_selected_backup',
        }),
      ).rejects.toMatchObject({ code: error });
      expect(readFileSync(f.path)).toEqual(original);
      expect(await inspectProfileRestore({ profile: f.profile })).toBeNull();
    }
    writeFileSync(privatePath, database);
    const manifest = JSON.parse(ready.toString());
    for (const change of [
      { ...manifest, version: 19, workingFiles: undefined },
      { ...manifest, version: 20, assetFormatVersion: 21 },
      { ...manifest, workingFiles: undefined },
      { ...manifest, extra: true },
    ]) {
      writeFileSync(readyPath, JSON.stringify(change));
      await expect(inspectProfileBackup(backup)).rejects.toMatchObject({
        code: 'backup_invalid_manifest',
      });
    }
  } finally {
    removeTemporaryDirectory(f.root);
  }
});
