import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  assertNoSymlinkPath,
  assertProfileAccess,
  type ProfileAccess,
} from '../../platform/profile';
import { defaultWindowsPathSecurity, privateDirectory } from '../../platform/windows-path-security';
import { initializeDefaultSqliteEngine, type SqliteEngineSelection } from '../../sqlite-engine';
import { constants, Database } from './driver';
import { matchingSchema, supportedSchemas } from './migrations';
import { type FileCheckStage, observeOwnerCheck } from './owner-check';
import {
  hasStartupForeignKeyViolations,
  startupForeignKeyIndexMigration,
} from './startup-foreign-keys';
export const FORMAT_MAJOR = 1;
export class StoreOpenError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
function validateFiles(access: ProfileAccess, stage: FileCheckStage): void {
  // The caller already holds shared profile use before any data-unit inspection.
  assertNoSymlinkPath(access.profilePath);
  for (const [suffix, kind] of [
    ['', 'database'],
    ['-wal', 'wal'],
    ['-shm', 'shm'],
  ] as const) {
    assertNoSymlinkPath(access.databasePath + suffix);
    if (existsSync(access.databasePath + suffix))
      privateRegular(access.databasePath + suffix, stage, kind);
  }
  if (existsSync(access.profilePath)) {
    observeOwnerCheck(stage, 'profile-directory', () =>
      defaultWindowsPathSecurity()?.verifyDirectory(access.profilePath),
    );
    const stat = lstatSync(access.profilePath);
    if (
      !stat.isDirectory() ||
      (process.platform !== 'win32' &&
        ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())))
    )
      throw new StoreOpenError('store_access_denied', 'Profile must be a private owned directory.');
  }
}
/** Reject an unsupported profile before SQLite can create WAL sidecars.
 * The schema fingerprint also distinguishes prior unpublished schemas with major 1.
 * This is only an early refusal; the database's own major/schema are still checked. */
function validateProfileFormat(access: ProfileAccess, baseline?: URL): void {
  const path = join(access.profilePath, 'profile.json');
  assertNoSymlinkPath(path);
  if (!existsSync(path)) return;
  privateRegular(path, 'format-read', 'marker');
  if (lstatSync(path).size > 1024)
    throw new StoreOpenError('store_incompatible', 'Unsupported profile format.');
  // Read failures describe access/assets, not the profile's format. Keep them
  // outside the parser catch so development recovery cannot offer a reset.
  const contents = readFileSync(path, 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new StoreOpenError('store_incompatible', 'Unsupported profile format.');
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('formatMajor' in value) ||
    value.formatMajor !== FORMAT_MAJOR ||
    !('schemaChecksum' in value) ||
    !supportedSchemas(baseline).some((schema) => schema.checksum === value.schemaChecksum)
  )
    throw new StoreOpenError('store_incompatible', 'Unsupported profile format.');
}
/** The marker is an early refusal hint; SQLite independently validates the exact schema.
 * Publish after its commit, atomically, so either supported marker survives interruption. */
function publishProfileFormat(profilePath: string): void {
  const path = join(profilePath, 'profile.json');
  assertNoSymlinkPath(path);
  const checksum = supportedSchemas().at(-1)!.checksum;
  if (existsSync(path)) {
    privateRegular(path, 'format-publish', 'marker');
    if (JSON.parse(readFileSync(path, 'utf8')).schemaChecksum === checksum) return;
  }
  const temporary = join(profilePath, `.profile-${randomUUID()}.tmp`);
  try {
    const marker = JSON.stringify({ formatMajor: FORMAT_MAJOR, schemaChecksum: checksum });
    if (process.platform === 'win32') {
      // Establish the private descriptor at CREATE_NEW, then verify and flush that same handle.
      observeOwnerCheck('format-publish', 'marker-temp', () =>
        defaultWindowsPathSecurity()!.writePrivateFile(temporary, Buffer.from(marker, 'utf8')),
      );
    } else {
      writeFileSync(temporary, marker, { flag: 'wx', mode: 0o600 });
      const file = openSync(temporary, 'r+');
      try {
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
    }
    renameSync(temporary, path);
    if (process.platform !== 'win32') {
      const directory = openSync(profilePath, 'r');
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
    }
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}
export function openDatabase(
  access: ProfileAccess,
  readOnly: boolean,
  engine?: SqliteEngineSelection | null,
  baseline?: URL,
): Database {
  if (engine === undefined) initializeDefaultSqliteEngine();
  validateFiles(access, 'before-open');
  validateProfileFormat(access, baseline);
  if (readOnly && !existsSync(access.databasePath))
    throw new StoreOpenError('store_not_found', 'Profile has no Store.');
  if (existsSync(access.databasePath)) preflight(access.databasePath, baseline);
  if (!readOnly) {
    observeOwnerCheck('create', 'profile-directory', () => privateDirectory(access.profilePath));
    if (!existsSync(access.databasePath)) {
      try {
        if (process.platform === 'win32')
          observeOwnerCheck('create', 'database', () =>
            defaultWindowsPathSecurity()!.createFile(access.databasePath),
          );
        else writeFileSync(access.databasePath, '', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      }
    }
  }
  const database = new Database(
    access.databasePath,
    (readOnly ? constants.SQLITE_OPEN_READONLY : constants.SQLITE_OPEN_READWRITE) |
      constants.SQLITE_OPEN_NOFOLLOW,
  );
  try {
    // A peer writer may be descheduled while holding WAL. Keep the native lock wait
    // bounded on this dedicated Worker; readonly inspection retains its shorter wait.
    database.run(readOnly ? 'PRAGMA busy_timeout=100' : 'PRAGMA busy_timeout=1000');
    database.run('PRAGMA foreign_keys=ON');
    if (readOnly) database.run('PRAGMA query_only=ON');
    else {
      database.run('PRAGMA synchronous=FULL');
      initializeStoreSchema(database);
      database.run('PRAGMA journal_mode=WAL');
      database.run('PRAGMA synchronous=FULL');
      chmodSync(access.databasePath, 0o600);
      publishProfileFormat(access.profilePath);
    }
    validateFiles(access, 'after-open');
    if (existsSync(join(access.profilePath, 'profile.json')))
      privateRegular(join(access.profilePath, 'profile.json'), 'after-open', 'marker');
    return database;
  } catch (error) {
    database.close(true);
    throw error;
  }
}
function privateRegular(
  path: string,
  stage: Parameters<typeof observeOwnerCheck>[0],
  kind: Parameters<typeof observeOwnerCheck>[1],
): void {
  observeOwnerCheck(stage, kind, () => defaultWindowsPathSecurity()?.verifyFile(path));
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    (process.platform !== 'win32' &&
      ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())))
  )
    throw new StoreOpenError('store_access_denied', 'Store must be a private owned regular file.');
}
export type StorePreflight =
  | { status: 'absent' }
  | { status: 'uninitialized' }
  | { status: 'compatible'; storeId: string; formatMajor: 1 };

export function preflightDatabase(access: ProfileAccess, baseline: URL): StorePreflight {
  initializeDefaultSqliteEngine();
  validateFiles(access, 'preflight');
  validateProfileFormat(access, baseline);
  const journal = `${access.databasePath}-journal`;
  assertNoSymlinkPath(journal);
  if (existsSync(journal)) {
    privateRegular(journal, 'preflight', 'journal');
    throw new StoreOpenError('store_journal_present', 'Store rollback journal requires recovery.');
  }
  if (!existsSync(access.databasePath)) return { status: 'absent' };
  return preflight(access.databasePath, baseline);
}

/** Existing Store only. No initialization, migration, or write to its contents. */
export function openStorePublicationConnection(access: ProfileAccess): Database {
  assertProfileAccess(access);
  validateFiles(access, 'publication');
  return new Database(
    access.databasePath,
    constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_NOFOLLOW,
  );
}

function preflight(
  path: string,
  baseline = new URL('../migrations/0001-baseline.sql', import.meta.url),
): StorePreflight {
  privateRegular(path, 'preflight', 'database');
  const database = new Database(
    path,
    constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_NOFOLLOW,
  );
  try {
    database.run('PRAGMA query_only=ON');
    database.run('PRAGMA busy_timeout=100');
    const tables = database
      .query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type='table'")
      .all();
    if (tables.length === 0) {
      const objects = database
        .query("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")
        .all();
      if (objects.length !== 0)
        throw new StoreOpenError('store_incompatible', 'Unknown Store format.');
      return { status: 'uninitialized' };
    }
    if (!tables.some((table) => table.name === 'storage_meta'))
      throw new StoreOpenError('store_incompatible', 'Unknown Store format.');
    const meta = database
      .query<{ format_major: number }, []>(
        'SELECT format_major FROM storage_meta WHERE singleton=1',
      )
      .get();
    if (Number(meta?.format_major) !== FORMAT_MAJOR)
      throw new StoreOpenError('store_incompatible', 'Unsupported Store format.');
    validateBaseline(database, baseline);
    const identity = database
      .query<{ store_id: string }, []>('SELECT store_id FROM storage_meta WHERE singleton=1')
      .get();
    if (typeof identity?.store_id !== 'string' || identity.store_id.length === 0)
      throw new StoreOpenError('store_incompatible', 'Store identity is invalid.');
    return { status: 'compatible', storeId: identity.store_id, formatMajor: FORMAT_MAJOR };
  } finally {
    closeReadonly(database);
  }
}
function closeReadonly(database: Database): void {
  try {
    database.close(true);
  } catch {
    throw new StoreOpenError(
      'store_preflight_cleanup_failed',
      'Readonly Store close was not confirmed.',
    );
  }
}

export function initializeStoreSchema(database: Database): void {
  database.run('BEGIN IMMEDIATE');
  try {
    const exists = database
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name='storage_meta'",
      )
      .get();
    if (!exists) {
      const sql = readFileSync(new URL('../migrations/0001-baseline.sql', import.meta.url), 'utf8');
      database.exec(sql);
      database.run('INSERT INTO storage_meta(singleton,store_id,format_major) VALUES(1,?,?)', [
        randomUUID(),
        FORMAT_MAJOR,
      ]);
      database.run('INSERT INTO schema_migration VALUES(?,?,?)', [
        '0001-baseline',
        createHash('sha256').update(sql).digest('hex'),
        new Date().toISOString(),
      ]);
    } else {
      const meta = database
        .query<{ format_major: number }, []>(
          'SELECT format_major FROM storage_meta WHERE singleton=1',
        )
        .get();
      if (Number(meta?.format_major) !== FORMAT_MAJOR)
        throw new StoreOpenError('store_incompatible', 'Unsupported Store format.');
    }
    const current = matchingSchema(database);
    if (!current)
      throw new StoreOpenError('store_incompatible', 'Store migration identity is invalid.');
    const latest = supportedSchemas().at(-1)!;
    const remaining = latest.migrations.slice(current.migrations.length);
    for (const migration of remaining) {
      database.exec(migration.sql);
      database.run('INSERT INTO schema_migration VALUES(?,?,?)', [
        migration.id,
        migration.checksum,
        new Date().toISOString(),
      ]);
    }
    if (matchingSchema(database)?.checksum !== latest.checksum)
      throw new StoreOpenError('store_incompatible', 'Store migration identity is invalid.');
    // Validating the supported schema is required on every open, but walking
    // existing rows is a migration check. Ordinary writes still enforce foreign
    // keys on this connection, and backup/restore validates its own snapshot.
    if (remaining.length > 0) {
      const supportsStartupForeignKeyCheck = remaining.every(
        ({ id }) =>
          id === startupForeignKeyIndexMigration ||
          id === '0012-approval-input-archive' ||
          id === '0013-recovery-directory-indexes' ||
          id === '0014-trajectory-evidence' ||
          id === '0015-model-body-compression' ||
          id === '0016-history-bodies' ||
          id === '0017-request-bodies' ||
          id === '0018-event-history' ||
          id === '0019-indexed-facts' ||
          id === '0020-event-lookup-indexes' ||
          id === '0021-context-calibration' ||
          id === '0022-retire-model-authorization' ||
          id === '0023-shell-review' ||
          id === '0024-shell-review-stop' ||
          id === '0025-shell-assessment' ||
          id === '0026-shell-recovery' ||
          id === '0027-tool-review',
      );
      const violation = supportsStartupForeignKeyCheck
        ? hasStartupForeignKeyViolations(database)
        : !!database.query('PRAGMA foreign_key_check').get();
      if (violation)
        throw new StoreOpenError('store_incompatible', 'Store foreign keys are invalid.');
    }
    database.run('COMMIT');
  } catch (error) {
    try {
      database.run('ROLLBACK');
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Database initialization and rollback failed.', {
        cause: error,
      });
    }
    throw error;
  }
}

function validateBaseline(database: Database, baseline: URL): void {
  if (!matchingSchema(database, baseline))
    throw new StoreOpenError(
      'store_incompatible',
      'Store schema or migration identity is invalid.',
    );
}
