import { randomUUID } from 'node:crypto';
import { existsSync, fstatSync, lstatSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isArtifactAddress } from '../artifact-port';
import { checkArtifactAddress } from '../artifact-publication';
import { readPublishedArtifactChunks } from '../artifacts-files';
import { acquireProfileAccess, type ProfileOptions } from '../platform/profile';
import {
  retainWindowsGcArtifact,
  WindowsGcArtifactAcquireUnknownError,
} from '../platform/windows-artifact-files';
import type { Database } from '../storage/sqlite/driver';
import { hasModelBodyParts } from '../storage/sqlite/model-body-parts';
import {
  checkpoint,
  closePrivate,
  maintenanceResourcesClosed,
  openMaintenanceDirectory,
  openPrivate,
  preserveMaintenanceFailure,
  privateDirectory,
  retainMaintenanceLease,
  retainMaintenanceResource,
  syncDirectory,
  syncFile,
  withMaintenanceResources,
  withPrivateDatabaseSnapshot,
} from './files';
import { collectHistory, planHistoryCollection } from './gc-history';
import { collectOutputStaging } from './output-staging';
import { capture, openBackupDatabase, openMaintenanceDatabase } from './sqlite';
import { MaintenanceError } from './types';
import { collectWorkingFiles } from './working-files';

export interface CollectProfileGarbageInput {
  profile: ProfileOptions;
  expectedStoreId: string;
  gracePeriodMs?: number;
  signal?: AbortSignal;
}
export interface ProfileGarbageCollection {
  storeId: string;
  outcome: 'collected';
  gracePeriodMs: number;
  purgedWorkspaces: number;
  purgedSessionGroups: number;
  purgedSessions: number;
  retainedRecentWorkspaces: number;
  retainedUnsettledWorkspaces: number;
  retainedRecentSessionGroups: number;
  retainedUnsettledSessionGroups: number;
  retainedReferencedSessionGroups: number;
  scannedFiles: number;
  retainedReferenced: number;
  retainedRecent: number;
  removedFiles: number;
  removedBytes: string;
}
function* entries(
  root: string,
): Generator<{ path: string; hash: string | null; aliases?: string[] }> {
  if (!existsSync(root)) return;
  privateDirectory(root);
  const top = openMaintenanceDirectory(root);
  try {
    for (let entry = top.readSync(); entry; entry = top.readSync()) {
      if (/^\.publish-[a-f0-9-]{36}$/.test(entry.name)) {
        yield { path: join(root, entry.name), hash: null };
        continue;
      }
      if (!/^[a-f0-9]{2}$/.test(entry.name)) throw new MaintenanceError('gc_unexpected_asset');
      const directory = privateDirectory(join(root, entry.name)),
        children = openMaintenanceDirectory(directory);
      try {
        // Group derived names by digest within this shard. Never follow a
        // directory entry as a source of content or count it as another blob.
        const files = new Set<string>();
        const aliases = new Map<string, string[]>();
        for (let child = children.readSync(); child; child = children.readSync()) {
          const hash = child.name.slice(0, 64);
          const address = `blobs/${entry.name}/${child.name}`;
          if (!/^[a-f0-9]{64}$/.test(hash) || !isArtifactAddress(address, hash))
            throw new MaintenanceError('gc_unexpected_asset');
          if (child.name === hash) files.add(hash);
          else {
            checkArtifactAddress(dirname(root), hash, address);
            const names = aliases.get(hash) ?? [];
            names.push(address);
            aliases.set(hash, names);
          }
        }
        for (const hash of files)
          yield { path: join(directory, hash), hash, aliases: aliases.get(hash) };
      } catch (error) {
        preserveMaintenanceFailure(error);
        throw error;
      } finally {
        children.closeSync();
      }
    }
  } catch (error) {
    preserveMaintenanceFailure(error);
    throw error;
  } finally {
    top.closeSync();
  }
}
/** Acquisition-close failures also keep the original Profile EX, before a port can return. */
export function retainGcArtifact(
  profilePath: string,
  entry: { path: string; hash: string | null },
) {
  const release = retainMaintenanceResource({ path: entry.path });
  try {
    const artifact = retainWindowsGcArtifact(profilePath, entry.hash ?? basename(entry.path));
    return {
      artifact,
      close() {
        artifact.close();
        release();
      },
    };
  } catch (error) {
    if (!(error instanceof WindowsGcArtifactAcquireUnknownError)) release();
    preserveMaintenanceFailure(error);
    throw error;
  }
}
async function collectWindowsArtifact(
  profilePath: string,
  entry: { path: string; hash: string | null },
  result: ProfileGarbageCollection,
  now: number,
  signal?: AbortSignal,
): Promise<bigint> {
  const held = retainGcArtifact(profilePath, entry);
  try {
    const before = held.artifact.metadata;
    if (
      before.ctimeMs > now - result.gracePeriodMs ||
      before.mtimeMs > now - result.gracePeriodMs
    ) {
      result.retainedRecent++;
      return 0n;
    }
    let work = 0;
    for (const chunk of held.artifact.chunks()) {
      signal?.throwIfAborted();
      work += chunk.byteLength;
      if (work >= 1048576) {
        await checkpoint(signal);
        work = 0;
      }
    }
    held.artifact.verify();
    signal?.throwIfAborted();
    held.artifact.remove();
    result.removedFiles++;
    return before.size;
  } catch (error) {
    preserveMaintenanceFailure(error);
    throw error;
  } finally {
    held.close();
  }
}
async function collectArtifacts(
  db: Database,
  profilePath: string,
  result: ProfileGarbageCollection,
  now: number,
  signal?: AbortSignal,
) {
  const referenced = db.query(
    `SELECT 1 FROM blob_ref WHERE blob_hash=? UNION ALL SELECT 1 FROM execution_output WHERE blob_hash=?
    ${hasModelBodyParts(db) ? 'UNION ALL SELECT 1 FROM model_body_part WHERE part_hash=?2' : ''} LIMIT 1`,
  );
  const root = join(profilePath, 'blobs');
  let removedBytes = 0n;
  for (const entry of entries(root)) {
    signal?.throwIfAborted();
    result.scannedFiles++;
    if (entry.hash && referenced.get(entry.hash, entry.hash)) {
      result.retainedReferenced++;
      continue;
    }
    if (process.platform === 'win32') {
      removedBytes += await collectWindowsArtifact(profilePath, entry, result, now, signal);
      await checkpoint(signal);
      continue;
    }
    const fd = openPrivate(entry.path, entry.hash !== null);
    try {
      const before = fstatSync(fd, { bigint: true });
      if (
        Number(before.ctimeMs) > now - result.gracePeriodMs ||
        Number(before.mtimeMs) > now - result.gracePeriodMs
      ) {
        result.retainedRecent++;
        continue;
      }
      if (entry.hash) {
        let work = 0;
        for (const chunk of readPublishedArtifactChunks(
          profilePath,
          entry.hash,
          String(before.size),
        )) {
          work += chunk.byteLength;
          signal?.throwIfAborted();
          if (work >= 1048576) {
            await checkpoint(signal);
            work = 0;
          }
        }
      }
      const current = lstatSync(entry.path, { bigint: true });
      if (
        current.dev !== before.dev ||
        current.ino !== before.ino ||
        current.ctimeNs !== before.ctimeNs ||
        current.size !== before.size ||
        current.nlink !== 1n
      )
        throw new MaintenanceError('backup_content_changed');
      signal?.throwIfAborted();
      if (entry.hash && entry.aliases)
        for (const address of entry.aliases) {
          checkArtifactAddress(profilePath, entry.hash, address);
          unlinkSync(join(profilePath, address));
        }
      unlinkSync(entry.path);
      syncDirectory(dirname(entry.path));
      result.removedFiles++;
      removedBytes += before.size;
    } catch (error) {
      preserveMaintenanceFailure(error);
      throw error;
    } finally {
      closePrivate(fd);
    }
    await checkpoint(signal);
  }
  result.removedBytes = String(removedBytes);
  return result;
}
/** Explicit offline collection; unresolved work and immutable safety facts are never expired. */
async function collectProfileGarbageOwned(
  input: CollectProfileGarbageInput,
): Promise<ProfileGarbageCollection> {
  if (!['darwin', 'win32'].includes(process.platform))
    throw new MaintenanceError('maintenance_platform_unsupported');
  const gracePeriodMs = input.gracePeriodMs ?? 7 * 86400000;
  if (
    !Number.isSafeInteger(gracePeriodMs) ||
    gracePeriodMs < 86400000 ||
    gracePeriodMs > 365 * 86400000 ||
    typeof input.expectedStoreId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(input.expectedStoreId)
  )
    throw new MaintenanceError('gc_invalid_request');
  input.signal?.throwIfAborted();
  const access = acquireProfileAccess(input.profile, 'exclusive');
  retainMaintenanceLease(access.lock);
  try {
    privateDirectory(access.profilePath);
    if (existsSync(`${access.databasePath}-journal`))
      throw new MaintenanceError('backup_source_journal_present');
    const now = Date.now();
    const result: ProfileGarbageCollection = {
      storeId: input.expectedStoreId,
      outcome: 'collected',
      gracePeriodMs,
      purgedWorkspaces: 0,
      purgedSessionGroups: 0,
      purgedSessions: 0,
      retainedRecentWorkspaces: 0,
      retainedUnsettledWorkspaces: 0,
      retainedRecentSessionGroups: 0,
      retainedUnsettledSessionGroups: 0,
      retainedReferencedSessionGroups: 0,
      scannedFiles: 0,
      retainedReferenced: 0,
      retainedRecent: 0,
      removedFiles: 0,
      removedBytes: '0',
    };
    const snapshot = <T>(read: (db: Database) => T | Promise<T>) =>
      withPrivateDatabaseSnapshot(
        access.databasePath,
        join(access.profilePath, `.gc-${randomUUID()}`),
        async (path) => {
          const db = openBackupDatabase(path);
          try {
            if (capture(db).storeId !== input.expectedStoreId)
              throw new MaintenanceError('store_identity_mismatch');
            return await read(db);
          } catch (error) {
            preserveMaintenanceFailure(error);
            throw error;
          } finally {
            db.close(true);
          }
        },
        input.signal,
      );
    const plan = await snapshot(async (db) => {
      const plan = planHistoryCollection(db, now - gracePeriodMs);
      result.retainedRecentWorkspaces = plan.retainedRecentWorkspaces;
      result.retainedUnsettledWorkspaces = plan.retainedUnsettledWorkspaces;
      result.retainedRecentSessionGroups = plan.retainedRecentSessionGroups;
      result.retainedUnsettledSessionGroups = plan.retainedUnsettledSessionGroups;
      result.retainedReferencedSessionGroups = plan.retainedReferencedSessionGroups;
      // The entire namespace is checked before either SQL bodies or artifact files are removed.
      for (const entry of entries(join(access.profilePath, 'blobs'))) {
        input.signal?.throwIfAborted();
        if (process.platform === 'win32') {
          const held = retainGcArtifact(access.profilePath, entry);
          try {
            held.artifact.verify();
          } catch (error) {
            preserveMaintenanceFailure(error);
            throw error;
          } finally {
            held.close();
          }
        } else closePrivate(openPrivate(entry.path, entry.hash !== null));
        await checkpoint(input.signal);
      }
      if (!plan.workspaces.length && !plan.sessionGroups.length && !plan.previouslyCollected)
        await collectArtifacts(db, access.profilePath, result, now, input.signal);
      return plan;
    });
    if (plan.workspaces.length || plan.sessionGroups.length || plan.previouslyCollected) {
      // The unchanged-source snapshot proof has finished before original SQL may be mutated.
      input.signal?.throwIfAborted();
      const db = openMaintenanceDatabase(access.databasePath);
      try {
        if (
          capture(db).storeId !== input.expectedStoreId ||
          JSON.stringify(planHistoryCollection(db, now - gracePeriodMs)) !== JSON.stringify(plan)
        )
          throw new MaintenanceError('backup_content_changed');
        collectHistory(db, plan, now);
        result.purgedWorkspaces = plan.workspaces.length;
        result.purgedSessionGroups = plan.sessionGroups.length;
        result.purgedSessions = [...plan.workspaces, ...plan.sessionGroups].reduce(
          (n, w) => n + w.sessions,
          0,
        );
      } catch (error) {
        preserveMaintenanceFailure(error);
        throw error;
      } finally {
        db.close(true);
      }
      syncFile(access.databasePath);
      syncDirectory(access.profilePath);
      input.signal?.throwIfAborted();
      await snapshot((db) => collectArtifacts(db, access.profilePath, result, now, input.signal));
    }
    await snapshot(async (db) => {
      const managed = await collectWorkingFiles(
        access.profilePath,
        db,
        now - gracePeriodMs,
        input.signal,
      );
      result.removedFiles += managed.removedFiles;
      result.removedBytes = String(BigInt(result.removedBytes) + managed.removedBytes);
    });
    await snapshot((db) => collectOutputStaging(db, access.coordinationPath, now, input.signal));
    return result;
  } finally {
    if (maintenanceResourcesClosed()) access.lock.release();
  }
}

export function collectProfileGarbage(
  ...args: Parameters<typeof collectProfileGarbageOwned>
): ReturnType<typeof collectProfileGarbageOwned> {
  return withMaintenanceResources(() => collectProfileGarbageOwned(...args));
}
