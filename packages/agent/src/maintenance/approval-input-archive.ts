import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { acquireProfileAccess, type ProfileOptions } from '../platform/profile';
import {
  archiveApprovalInputs,
  expandApprovalInputs,
} from '../storage/sqlite/approval-input-archive';
import {
  maintenanceResourcesClosed,
  preserveMaintenanceFailure,
  retainMaintenanceLease,
  syncDirectory,
  syncFile,
  withMaintenanceResources,
  withPrivateDatabaseSnapshot,
} from './files';
import { capture, openMaintenanceDatabase, validateMaintenanceProfile } from './sqlite';
import { MaintenanceError } from './types';

interface ApprovalArchiveOptions {
  profile: ProfileOptions;
  expectedStoreId: string;
  mode: 'estimate' | 'archive' | 'expand';
  signal?: AbortSignal;
}

async function owned({ profile, expectedStoreId, mode, signal }: ApprovalArchiveOptions) {
  if (
    process.platform !== 'darwin' ||
    !['estimate', 'archive', 'expand'].includes(mode) ||
    !/^[A-Za-z0-9_-]{1,128}$/u.test(expectedStoreId)
  )
    throw new MaintenanceError('approval_archive_unavailable');
  signal?.throwIfAborted();
  const access = acquireProfileAccess(profile, 'exclusive');
  retainMaintenanceLease(access.lock);
  try {
    validateMaintenanceProfile(access.profilePath);
    if (existsSync(`${access.databasePath}-journal`))
      throw new MaintenanceError('backup_source_journal_present');
    const run = (path: string) => {
      const db = openMaintenanceDatabase(path);
      try {
        if (capture(db).storeId !== expectedStoreId)
          throw new MaintenanceError('store_identity_mismatch');
        db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;');
        if (
          db
            .query(`SELECT 1 WHERE
            EXISTS(SELECT 1 FROM run WHERE is_active=1) OR
            EXISTS(SELECT 1 FROM execution WHERE state IN ('planned','dispatching','running')) OR
            EXISTS(SELECT 1 FROM command WHERE status='accepted')`)
            .get()
        )
          throw new MaintenanceError('approval_archive_pending_work');
        const result =
          mode === 'expand'
            ? { events: expandApprovalInputs(db, signal) }
            : archiveApprovalInputs(db, signal);
        let repackPending = false;
        if (mode !== 'estimate') {
          // The exact transformation has committed. Report incomplete physical reclaim
          // separately when the OS refuses scratch space or another SQLite reader is busy.
          const checkpoint = () => {
            const row = db
              .query<{ busy: number; log: number; checkpointed: number }, []>(
                'PRAGMA wal_checkpoint(TRUNCATE)',
              )
              .get();
            if (row?.busy !== 0 || row.log !== row.checkpointed)
              throw new MaintenanceError('approval_archive_checkpoint_busy');
          };
          const reclaimErrors = new Set([
            'SQLITE_CANTOPEN',
            'SQLITE_FULL',
            'SQLITE_BUSY',
            'approval_archive_checkpoint_busy',
          ]);
          try {
            checkpoint();
            db.exec('VACUUM');
            checkpoint();
          } catch (error) {
            if (
              !error ||
              typeof error !== 'object' ||
              !('code' in error) ||
              typeof error.code !== 'string' ||
              !reclaimErrors.has(error.code)
            )
              throw error;
            repackPending = true;
          }
        }
        return { storeId: expectedStoreId, mode, ...result, repackPending };
      } catch (error) {
        preserveMaintenanceFailure(error);
        throw error;
      } finally {
        db.close(true);
      }
    };
    if (mode === 'estimate')
      return await withPrivateDatabaseSnapshot(
        access.databasePath,
        join(access.profilePath, `.approval-archive-${randomUUID()}`),
        run,
        signal,
      );
    const result = run(access.databasePath);
    syncFile(access.databasePath);
    syncDirectory(access.profilePath);
    return result;
  } finally {
    if (maintenanceResourcesClosed()) access.lock.release();
  }
}

/** Offline and explicitly selected. Never called by startup, GC, or normal session writes. */
export function maintainApprovalInputArchive(input: ApprovalArchiveOptions) {
  return withMaintenanceResources(() => owned(input));
}
