import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { canonicalJson } from '../../../src/json';
import {
  createProfileBackup,
  inspectProfileBackup,
  inspectProfileRestore,
  restoreProfileBackup,
} from '../../../src/maintenance';
import { selectProfile } from '../../../src/platform/profile';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json } from '../../../src/storage';
import { type CallerAssetRow, nodeCallerAssets } from './desktop-callers-fixture';

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
function proofs(row: CallerAssetRow) {
  row.intent.bodyDigest = hash(canonicalJson(row.intent.request as Json));
  const request: Record<string, unknown> = { ...row.intent.request };
  delete request.expectedStoreId;
  delete request.commandId;
  row.intent.requestDigest = hash(canonicalJson(request as Json));
  return row;
}
async function fixture() {
  const root = temporaryDirectory('kite-native-caller-maintenance-');
  const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  await store.close();
  const selected = selectProfile(profile);
  const path = join(selected.profilePath, 'desktop-private/data.sqlite');
  return {
    root,
    profile,
    storeId,
    selected,
    path,
    destinationRoot: join(root, 'backups'),
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function code(work: Promise<unknown>) {
  try {
    await work;
    return 'success';
  } catch (error) {
    return (error as { code?: string }).code;
  }
}
function mutate(path: string, work: (db: Database) => void) {
  const db = new Database(path);
  try {
    work(db);
  } finally {
    db.close(true);
  }
}

test('actual Node DB15 keeps all five full requests and original draft/scope across v21 backup and new-Store cold read', async () => {
  const f = await fixture();
  try {
    const original = await nodeCallerAssets(f.root, f.profile, f.storeId);
    expect(original.records).toHaveLength(5);
    expect(original.httpRequests).toBe(0);
    expect(Buffer.byteLength(original.records[0]!.intent.request.content!)).toBeGreaterThan(300000);
    expect(
      original.records[0]!.intent.request.content!.endsWith('ORIGINAL_FULL_CALLER_TAIL\r\n'),
    ).toBe(true);
    const before = readFileSync(f.path);
    const backup = await createProfileBackup(f);
    expect(backup.manifest.version).toBe(21);
    expect(backup.manifest.assets.desktopUi.format).toEqual({
      applicationId: 1263888689,
      userVersion: 15,
    });
    expect(readFileSync(f.path)).toEqual(before);
    expect((await inspectProfileBackup(backup)).manifest).toEqual(backup.manifest);
    const restored = await restoreProfileBackup({
      profile: f.profile,
      expectedStoreId: f.storeId,
      backup,
      intent: 'replace_with_selected_backup',
    });
    expect(restored.storeId).not.toBe(f.storeId);
    const cold = await nodeCallerAssets(f.root, f.profile, f.storeId, 'read');
    expect(cold).toEqual(original);
    expect(
      cold.records.every(
        (row) =>
          row.intent.scope.storeId === f.storeId &&
          row.intent.request.expectedStoreId === f.storeId,
      ),
    ).toBe(true);
    expect(cold.records[0]!.intent.request.extensionInputs).toEqual([
      { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'plan' } },
    ]);
    expect(cold.records[2]!.intent.target).toEqual({
      kind: 'after_run',
      id: null,
      contextSelectionId: 'original_context',
    });
    expect(cold.records[0]!.intent.draft).toBeDefined();
  } finally {
    f.close();
  }
});

test('Native caller rows reject wrong PK, content proofs, UTF8, phase, target and authority before ready publication', async () => {
  const f = await fixture();
  try {
    const seeded = await nodeCallerAssets(f.root, f.profile, f.storeId);
    const row = seeded.records[0]!;
    const commandId = row.intent.request.commandId;
    const change: ((row: CallerAssetRow) => void)[] = [
      (r) => {
        r.phase = 'future';
      },
      (r) => {
        r.intent.request.token = 'forged';
      },
      (r) => {
        r.intent.request.commandId = 'wrong-key';
      },
      (r) => {
        r.intent.target.id = 'wrong-session';
      },
      (r) => {
        r.intent.scope.storeId = 'wrong-store';
      },
      (r) => {
        r.intent.bodyDigest = '0'.repeat(64);
      },
      (r) => {
        r.intent.requestDigest = '0'.repeat(64);
      },
      (r) => {
        r.intent.draft!.revision = '9223372036854775808';
      },
    ];
    for (const work of change) {
      const next = structuredClone(row);
      work(next);
      mutate(f.path, (db) =>
        db
          .query('UPDATE caller_intents SET state=? WHERE command_id=?')
          .run(JSON.stringify(next), commandId),
      );
      const before = readFileSync(f.path);
      expect(await code(createProfileBackup(f))).toBe('backup_ui_invalid');
      expect(readFileSync(f.path)).toEqual(before);
      expect(existsSync(f.destinationRoot) ? readdirSync(f.destinationRoot) : []).toEqual([]);
    }
    mutate(f.path, (db) =>
      db
        .query("UPDATE caller_intents SET state=CAST(x'ff' AS TEXT) WHERE command_id=?")
        .run(commandId),
    );
    const before = readFileSync(f.path);
    expect(await code(createProfileBackup(f))).toBe('backup_ui_invalid');
    expect(readFileSync(f.path)).toEqual(before);
  } finally {
    f.close();
  }
});

test('current Desktop caller rows are preserved across the active lookup window', async () => {
  const f = await fixture();
  try {
    const rows = (await nodeCallerAssets(f.root, f.profile, f.storeId)).records;
    mutate(f.path, (db) => {
      db.exec('DELETE FROM caller_intents');
      for (let i = 0; i < 129; i++) {
        const row = structuredClone(rows[3]!);
        row.intent.request.commandId = 'capacity-' + i;
        delete row.intent.draft;
        proofs(row);
        db.query('INSERT INTO caller_intents VALUES(?,?)').run(
          row.intent.request.commandId,
          JSON.stringify(row),
        );
      }
    });
    const before = readFileSync(f.path);
    const backup = await createProfileBackup(f);
    expect((await inspectProfileBackup(backup)).manifest).toEqual(backup.manifest);
    expect(readFileSync(f.path)).toEqual(before);
  } finally {
    f.close();
  }
});

test('a rehashed damaged Native Journal candidate cannot publish a restore or change the current Store', async () => {
  const f = await fixture();
  try {
    const original = await nodeCallerAssets(f.root, f.profile, f.storeId);
    const backup = await createProfileBackup(f);
    const path = join(backup.directory, 'desktop-private/data.sqlite');
    mutate(path, (db) => {
      const row = structuredClone(original.records[0]!);
      row.intent.bodyDigest = '0'.repeat(64);
      db.query('UPDATE caller_intents SET state=? WHERE command_id=?').run(
        JSON.stringify(row),
        row.intent.request.commandId,
      );
    });
    const bytes = readFileSync(path);
    backup.manifest.assets.desktopUi.proof = {
      sha256: hash(bytes),
      byteLength: String(bytes.length),
    };
    writeFileSync(join(backup.directory, 'ready.json'), JSON.stringify(backup.manifest), {
      mode: 0o600,
    });
    expect(await code(inspectProfileBackup(backup))).toBe('backup_ui_invalid');
    expect(
      await code(
        restoreProfileBackup({
          profile: f.profile,
          expectedStoreId: f.storeId,
          backup,
          intent: 'replace_with_selected_backup',
        }),
      ),
    ).toBe('backup_ui_invalid');
    expect(await inspectProfileRestore({ profile: f.profile })).toBeNull();
    const store = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect((await store.getMetadata()).storeId).toBe(f.storeId);
    } finally {
      await store.close();
    }
    expect(await nodeCallerAssets(f.root, f.profile, f.storeId, 'read')).toEqual(original);
  } finally {
    f.close();
  }
});

test('only the current manifest and DB15 may be read', async () => {
  const f = await fixture();
  try {
    await nodeCallerAssets(f.root, f.profile, f.storeId);
    const current = await createProfileBackup(f);
    for (let version = 2; version < 21; version++) {
      writeFileSync(
        join(current.directory, 'ready.json'),
        JSON.stringify({ ...current.manifest, version }),
        { mode: 0o600 },
      );
      expect(await code(inspectProfileBackup(current))).toBe('backup_invalid_manifest');
    }
    mutate(f.path, (db) => db.exec('PRAGMA user_version=14'));
    await expect(createProfileBackup(f)).rejects.toThrow();
  } finally {
    f.close();
  }
});
