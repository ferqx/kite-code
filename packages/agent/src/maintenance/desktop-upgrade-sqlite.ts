import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrationIds } from '../storage/sqlite/migration-ids';
import {
  type DesktopConversion,
  type DesktopRelease,
  desktopSchemaDigest,
  planDesktopUpgrade,
} from './desktop-upgrade-policy';

export const databases = {
  core: 'core.db',
  desktop: 'desktop-private/data.sqlite',
  trace: 'trace/consumer.sqlite',
} as const;
type Kind = keyof typeof databases;
type Script = { readonly sql: string; readonly sha256: string; readonly rejectIf?: string };
export type Migration = DesktopConversion & {
  readonly scripts: Partial<Record<Kind, Script>>;
};
export type UpgradeCatalogue = {
  readonly releases: readonly DesktopRelease[];
  readonly migrations: readonly Migration[];
};
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const names = Object.keys(databases) as Kind[];
const identifier = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const schemaSql =
  "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
function schema(db: DatabaseSync) {
  return desktopSchemaDigest(
    db.prepare(schemaSql).all() as {
      type: string;
      name: string;
      tbl_name: string;
      sql: string | null;
    }[],
  );
}
function validate(db: DatabaseSync, kind: Kind, release: DesktopRelease, storeId: string) {
  if (schema(db) !== release[`${kind}Schema`]) throw Error('desktop_upgrade_schema_mismatch');
  if (kind === 'core') {
    const meta = db
      .prepare('SELECT store_id,format_major FROM storage_meta WHERE singleton=1')
      .get();
    if (!storeId || meta?.store_id !== storeId || meta.format_major !== release.coreMajor)
      throw Error('desktop_upgrade_store_changed');
    const history = db.prepare('SELECT id,checksum FROM schema_migration ORDER BY id').all();
    if (
      history.length < 27 ||
      history.some(
        (row, i) =>
          (i < migrationIds.length && migrationIds[i] !== row.id) ||
          typeof row.id !== 'string' ||
          !row.id.startsWith(String(i + 1).padStart(4, '0') + '-') ||
          !/^([a-f0-9]{64})$/.test(String(row.checksum)),
      ) ||
      hash(history.map((row) => row.checksum).join(':')) !== release.coreChecksum
    )
      throw Error('desktop_upgrade_history_mismatch');
  } else {
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    const app = db.prepare('PRAGMA application_id').get()?.application_id;
    if (
      version !== (kind === 'desktop' ? release.desktopVersion : release.traceVersion) ||
      app !== (kind === 'desktop' ? release.desktopApplication : 0)
    )
      throw Error('desktop_upgrade_version_mismatch');
  }
  if (
    db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
    db.prepare('PRAGMA foreign_key_check').get()
  )
    throw Error('desktop_upgrade_integrity_failed');
}

function proof(db: DatabaseSync) {
  // A reverse operation must reproduce every logical value, including BLOBs and
  // 64-bit integers, when replayed forward. Physical row order is immaterial.
  const digest = createHash('sha256');
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND (name NOT LIKE 'sqlite_%' OR name='sqlite_sequence') ORDER BY name",
    )
    .all();
  for (const { name } of tables) {
    const table = identifier(String(name));
    const columns = db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => String(row.name))
      .filter((key) => name !== 'schema_migration' || key !== 'completed_at')
      .map(identifier);
    // Keep raw TEXT bytes including embedded NULs and distinguish TEXT from BLOB.
    const projection = columns.flatMap((key, i) => [
      `typeof(${key}) AS t${i}`,
      `CASE WHEN typeof(${key})='text' THEN CAST(${key} AS BLOB) ELSE ${key} END AS v${i}`,
    ]);
    const q = db.prepare(
      `SELECT ${projection.join(',')} FROM ${table} ORDER BY ${columns.map((key) => key + ' COLLATE BINARY').join(',')}`,
    );
    q.setReadBigInts(true);
    digest.update(JSON.stringify([name, columns]));
    for (const row of q.iterate()) {
      for (const value of Object.values(row)) {
        if (value instanceof Uint8Array) digest.update(`b${value.byteLength}:`).update(value);
        else digest.update(JSON.stringify([typeof value, String(value)]));
      }
    }
  }
  return digest.digest('hex');
}

function apply(
  db: DatabaseSync,
  kind: Kind,
  step: Migration,
  destination: DesktopRelease,
  down: boolean,
) {
  const script = step.scripts[kind];
  if (!script) return;
  if (hash(script.sql) !== script.sha256) throw Error('desktop_upgrade_script_changed');
  if (script.rejectIf && db.prepare(script.rejectIf).get())
    throw Error('desktop_upgrade_data_loss');
  db.exec(script.sql);
  if (!db.isTransaction) throw Error('desktop_upgrade_transaction_lost');
  if (kind === 'core') {
    if (down) {
      const last = db.prepare('SELECT id FROM schema_migration ORDER BY id DESC LIMIT 1').get();
      if (last?.id !== step.id) throw Error('desktop_upgrade_history_mismatch');
      db.prepare('DELETE FROM schema_migration WHERE id=?').run(step.id);
    } else {
      db.prepare('INSERT INTO schema_migration(id,checksum,completed_at) VALUES(?,?,?)').run(
        step.id,
        script.sha256,
        new Date().toISOString(),
      );
    }
  } else {
    const version = kind === 'desktop' ? destination.desktopVersion : destination.traceVersion;
    if (!Number.isSafeInteger(version) || version < 1)
      throw Error('desktop_upgrade_version_mismatch');
    db.exec(`PRAGMA user_version=${version}`);
  }
}

// Only the copied files can be probed. Opening a hot journal may itself perform recovery.
export function identifySource(
  directory: string,
  catalogue: UpgradeCatalogue,
  identity: { formatMajor: number; schemaChecksum: string } | undefined,
  target: string,
) {
  // A restored Store can legitimately lack the optional early-refusal marker.
  // Its ledger, complete DDL and store identity must still match a single known format.
  let matches = catalogue.releases.filter(
    (r) =>
      !identity ||
      (r.coreMajor === identity.formatMajor && r.coreChecksum === identity.schemaChecksum),
  );
  for (const kind of names) {
    const path = join(directory, databases[kind]);
    if (!existsSync(path)) continue;
    const db = new DatabaseSync(path, { allowExtension: false });
    try {
      const ddl = schema(db);
      if (kind === 'core') {
        const major = db
          .prepare('SELECT format_major FROM storage_meta WHERE singleton=1')
          .get()?.format_major;
        const history = db.prepare('SELECT checksum FROM schema_migration ORDER BY id').all();
        const checksum = hash(history.map((row) => row.checksum).join(':'));
        matches = matches.filter((r) => r.coreMajor === major && r.coreChecksum === checksum);
      }
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      matches = matches.filter(
        (r) =>
          r[`${kind}Schema`] === ddl &&
          (kind === 'core' || version === (kind === 'desktop' ? r.desktopVersion : r.traceVersion)),
      );
    } finally {
      db.close();
    }
  }
  const first = matches[0];
  if (
    !first ||
    matches.some((r) => r.semantics !== first.semantics || r.backupVersion !== first.backupVersion)
  )
    throw Error('unsupported_desktop_format');
  return matches.find((r) => r.release === target) ?? first;
}

function coreStoreId(db: DatabaseSync) {
  const id = db.prepare('SELECT store_id FROM storage_meta WHERE singleton=1').get()?.store_id;
  if (typeof id !== 'string' || !id) throw Error('desktop_upgrade_store_changed');
  return id;
}

export function validateDesktopDatabases(directory: string, release: DesktopRelease) {
  let storeId = '';
  for (const kind of names) {
    const path = join(directory, databases[kind]);
    if (kind !== 'core' && !existsSync(path)) continue;
    const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
    try {
      if (kind === 'core') storeId = coreStoreId(db);
      validate(db, kind, release, storeId);
    } finally {
      db.close();
    }
  }
  return storeId;
}

/** Only called on the private staging copy under the Profile EX lease. */
export function convertStagedDatabases(
  directory: string,
  catalogue: UpgradeCatalogue,
  source: DesktopRelease,
  target: string,
  intent: 'upgrade' | 'downgrade' | 'rollback',
) {
  const plan = planDesktopUpgrade(catalogue.releases, catalogue.migrations, source, target, intent);
  const release = (version: string) => catalogue.releases.find((row) => row.release === version)!;
  const down = intent !== 'upgrade';
  const steps = plan.steps.map(
    (item) =>
      catalogue.migrations.find(
        (step) => step.id === item.id && step.from === item.from && step.to === item.to,
      )!,
  );
  for (const step of steps) {
    if (!Object.keys(step.scripts).length) throw Error('desktop_upgrade_missing_script');
    for (const script of Object.values(step.scripts))
      if (!script || hash(script.sql) !== script.sha256)
        throw Error('desktop_upgrade_script_changed');
  }
  let storeId = '';
  for (const kind of names) {
    const path = join(directory, databases[kind]);
    if (kind !== 'core' && !existsSync(path)) continue;
    if (!existsSync(path)) throw Error('desktop_upgrade_missing_core');
    const db = new DatabaseSync(path, { allowExtension: false });
    try {
      db.exec('PRAGMA busy_timeout=0; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
      if (db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode !== 'delete')
        throw Error('desktop_upgrade_normalization_failed');
      if (kind === 'core') storeId = coreStoreId(db);
      validate(db, kind, source, storeId);
      for (const step of steps) {
        const before = release(step.from),
          after = release(step.to);
        const original = step.scripts[kind] ? proof(db) : undefined;
        db.exec('BEGIN IMMEDIATE');
        try {
          apply(db, kind, step, after, down);
          validate(db, kind, after, storeId);
          if (step.scripts[kind]) {
            const inverses = catalogue.migrations.filter(
              (m) => m.from === step.to && m.to === step.from,
            );
            const inverse = inverses[0];
            if (inverses.length !== 1 || !inverse?.lossless || !inverse.scripts[kind])
              throw Error('desktop_upgrade_inverse_missing');
            db.exec('SAVEPOINT verify_inverse');
            apply(db, kind, inverse, before, !down);
            validate(db, kind, before, storeId);
            if (proof(db) !== original) throw Error('desktop_upgrade_data_loss');
            db.exec('ROLLBACK TO verify_inverse; RELEASE verify_inverse');
          }
          db.exec('COMMIT');
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK');
          throw error;
        }
      }
      validate(db, kind, release(target), storeId);
    } finally {
      db.close();
    }
  }
  return {
    storeId,
    steps: steps.map((step) => ({
      id: step.id,
      from: step.from,
      to: step.to,
      checksums: Object.fromEntries(Object.entries(step.scripts).map(([k, v]) => [k, v.sha256])),
    })),
  };
}
