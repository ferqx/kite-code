import {
  defaultWindowsPathSecurity,
  type WindowsPrivateRead,
} from '../platform/windows-path-security';
import { initializeDefaultSqliteEngine } from '../sqlite-engine';
import { constants, Database } from '../storage/sqlite/driver';
import { matchingSchema } from '../storage/sqlite/migrations';
import { hasModelBodyParts, physicalBlobRequiredSql } from '../storage/sqlite/model-body-parts';
import {
  closePrivate as closeSync,
  decimal,
  openPrivate,
  preserveMaintenanceFailure,
  retainMaintenanceResource,
} from './files';
import { MaintenanceError } from './types';

const maintenanceBaseline = new URL('../storage/migrations/0001-baseline.sql', import.meta.url);

/** Only this maintenance connection's successful strict close releases its ownership. */
export function createMaintenanceDatabase(
  ...args: ConstructorParameters<typeof Database>
): Database {
  const db = new Database(...args);
  const release = retainMaintenanceResource(db);
  const close = db.close.bind(db);
  db.close = (strict?: boolean) => {
    close(strict);
    release();
  };
  return db;
}

/** Windows keeps the original private file/ancestry alive through the SQL connection. */
export function openPrivateDatabase(path: string): Database {
  if (process.platform !== 'win32') {
    closeSync(openPrivate(path));
    initializeDefaultSqliteEngine();
    return createMaintenanceDatabase(
      path,
      constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_NOFOLLOW,
    );
  }
  let held: WindowsPrivateRead | undefined = defaultWindowsPathSecurity()!.retainPrivateFile(path);
  const releasePin = retainMaintenanceResource(held);
  try {
    initializeDefaultSqliteEngine();
    const db = createMaintenanceDatabase(
      path,
      constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_NOFOLLOW,
    );
    const close = db.close.bind(db);
    let databaseClosed = false;
    db.close = (throwOnError?: boolean) => {
      if (!databaseClosed) {
        close(throwOnError);
        databaseClosed = true;
      }
      if (!held) return;
      let error: unknown;
      try {
        held.verify();
      } catch (caught) {
        error = caught;
      }
      if (error) preserveMaintenanceFailure(error);
      // A failed native close leaves its remaining handles available for another close.
      held.close();
      releasePin();
      held = undefined;
      if (error) throw error;
    };
    return db;
  } catch (error) {
    try {
      held.close();
      releasePin();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'backup_database_cleanup_failed');
    }
    throw error;
  }
}
function validateDatabase(db: Database): Database {
  try {
    db.run('PRAGMA busy_timeout=100');
    db.run('PRAGMA synchronous=FULL');
    if (!matchingSchema(db, maintenanceBaseline))
      throw new MaintenanceError('backup_store_incompatible');
    if (
      db.query<{ integrity_check: string }, []>('PRAGMA integrity_check(1)').get()
        ?.integrity_check !== 'ok' ||
      db.query('SELECT * FROM pragma_foreign_key_check LIMIT 1').get()
    )
      throw new MaintenanceError('backup_database_invalid');
    if (
      db
        .query(
          `SELECT 1 FROM execution_output o WHERE o.blob_hash IS NOT NULL
           AND NOT EXISTS(SELECT 1 FROM blob_ref r WHERE r.blob_hash=o.blob_hash) LIMIT 1`,
        )
        .get()
    )
      throw new MaintenanceError('backup_media_reference_invalid');
    return db;
  } catch (error) {
    preserveMaintenanceFailure(error);
    db.close(true);
    throw error;
  }
}
export function openBackupDatabase(path: string): Database {
  return validateDatabase(openPrivateDatabase(path));
}
/** Caller must retain the external exclusive profile lease for the entire mutation. */
export function openMaintenanceDatabase(path: string): Database {
  closeSync(openPrivate(path));
  initializeDefaultSqliteEngine();
  return validateDatabase(
    createMaintenanceDatabase(
      path,
      constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_NOFOLLOW,
    ),
  );
}
export function capture(db: Database) {
  const row = db
    .query<{ storeId: string; formatMajor: number; snapshotCursor: string }, []>(
      `SELECT store_id AS storeId,format_major AS formatMajor,
       CAST(last_change_cursor AS TEXT) AS snapshotCursor FROM storage_meta WHERE singleton=1`,
    )
    .get();
  if (row?.formatMajor !== 1 || !row.storeId)
    throw new MaintenanceError('backup_store_incompatible');
  return {
    ...row,
    snapshotCursor: decimal(row.snapshotCursor),
    migrationChecksum: matchingSchema(db, maintenanceBaseline)!.checksum,
  };
}
export interface MediaRow {
  hash: string;
  size: string;
  referenceCount: string;
}
const legacyMediaRows = `
  SELECT b.hash,CAST(b.size AS TEXT) AS size,CAST(COUNT(*) AS TEXT) AS referenceCount
  FROM blob b JOIN blob_ref r ON r.blob_hash=b.hash GROUP BY b.hash`;
const compactMediaRows = `
  WITH physical AS (
    SELECT b.hash,b.size,COUNT(*) AS references_count
    FROM blob b JOIN blob_ref r ON r.blob_hash=b.hash
    WHERE NOT EXISTS(SELECT 1 FROM model_body_part p WHERE p.body_hash=b.hash)
         OR ${physicalBlobRequiredSql}
    GROUP BY b.hash
    UNION ALL
    SELECT part_hash,part_size,COUNT(*) FROM model_body_part GROUP BY part_hash,part_size
  )
  SELECT hash,CAST(MAX(size) AS TEXT) AS size,CAST(SUM(references_count) AS TEXT) AS referenceCount
  FROM physical GROUP BY hash`;

export function mediaRows(db: Database): IterableIterator<MediaRow> {
  const rows = hasModelBodyParts(db) ? compactMediaRows : legacyMediaRows;
  return db.query<MediaRow, []>(`${rows} ORDER BY hash`).iterate();
}

export function hasBackupMedia(db: Database, hash: string): boolean {
  if (!hasModelBodyParts(db))
    return !!db.query('SELECT 1 FROM blob_ref WHERE blob_hash=? LIMIT 1').get(hash);
  return !!db
    .query(`
    SELECT 1 FROM model_body_part WHERE part_hash=?
    UNION ALL
    SELECT 1 FROM blob b WHERE b.hash=?
      AND EXISTS(SELECT 1 FROM blob_ref WHERE blob_hash=b.hash)
      AND (NOT EXISTS(SELECT 1 FROM model_body_part p WHERE p.body_hash=b.hash)
           OR ${physicalBlobRequiredSql}) LIMIT 1
  `)
    .get(hash, hash);
}
