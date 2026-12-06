import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { artifactPath, readPublishedArtifactAsync } from '../artifacts-files';
import {
  modelBodyPartExists,
  publishModelBodyParts,
  streamModelBody,
} from '../model-body/archive-storage';
import { jsonBody } from '../model-body/codec';
import { archivedRequestImages, splitModelBody } from '../model-body/parts';
import { acquireProfileAccess, type ProfileOptions } from '../platform/profile';
import { initializeStoreSchema } from '../storage/sqlite/connection';
import type { Database } from '../storage/sqlite/driver';
import {
  hasModelBodyParts,
  modelBodyParts,
  modelBodyReferenceSql,
  physicalBlobRequiredSql,
  saveModelBodyParts,
} from '../storage/sqlite/model-body-parts';
import {
  checkpoint,
  closePrivate,
  fingerprint,
  maintenanceResourcesClosed,
  openPrivate,
  preserveMaintenanceFailure,
  retainMaintenanceLease,
  syncDirectory,
  withMaintenanceResources,
  withPrivateDatabaseSnapshot,
} from './files';
import { retainGcArtifact } from './gc';
import { capture, openMaintenanceDatabase } from './sqlite';
import { MaintenanceError } from './types';

export interface ModelBodyCompactionInput {
  profile: ProfileOptions;
  expectedStoreId?: string;
  apply?: boolean;
  limit?: number;
  signal?: AbortSignal;
}

interface Candidate {
  hash: string;
  size: string;
}

function candidates(db: Database, after: string, latest: boolean) {
  return db
    .query<Candidate, [string]>(
      `SELECT b.hash,CAST(b.size AS TEXT) AS size FROM blob b
     WHERE b.hash>? AND b.size>=65536
        AND EXISTS(SELECT 1 FROM blob_ref r WHERE r.blob_hash=b.hash AND ${modelBodyReferenceSql})
        AND NOT (${
          latest
            ? physicalBlobRequiredSql
            : `
          EXISTS(SELECT 1 FROM blob_ref r WHERE r.blob_hash=b.hash AND NOT (${modelBodyReferenceSql}))
          OR EXISTS(SELECT 1 FROM execution_output o WHERE o.blob_hash=b.hash)`
        })
     ORDER BY b.hash LIMIT 128`,
    )
    .all(after);
}

function removeRawBody(profile: string, row: Candidate, signal?: AbortSignal): void {
  signal?.throwIfAborted();
  const path = artifactPath(profile, row.hash);
  if (process.platform === 'win32') {
    const held = retainGcArtifact(profile, { path, hash: row.hash });
    try {
      held.artifact.verify();
      signal?.throwIfAborted();
      held.artifact.remove();
    } finally {
      held.close();
    }
    return;
  }
  const before = lstatSync(path, { bigint: true });
  const proof = fingerprint(path, signal, true);
  const current = lstatSync(path, { bigint: true });
  if (
    proof.sha256 !== row.hash ||
    proof.byteLength !== row.size ||
    current.dev !== before.dev ||
    current.ino !== before.ino ||
    current.ctimeNs !== before.ctimeNs
  )
    throw new MaintenanceError('backup_content_changed');
  signal?.throwIfAborted();
  unlinkSync(path);
  syncDirectory(dirname(path));
}

async function compactOwned(input: ModelBodyCompactionInput) {
  const { signal, expectedStoreId, apply = false, limit = 64 } = input;
  if (
    ((apply || expectedStoreId !== undefined) &&
      !/^[A-Za-z0-9_-]{1,128}$/.test(expectedStoreId ?? '')) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 256
  )
    throw new MaintenanceError('model_body_compaction_invalid');
  signal?.throwIfAborted();
  const access = acquireProfileAccess(input.profile, 'exclusive');
  retainMaintenanceLease(access.lock);
  async function run(databasePath: string) {
    const db = openMaintenanceDatabase(databasePath);
    try {
      if (!apply) db.run('PRAGMA query_only=ON');
      const storeId = capture(db).storeId;
      if (expectedStoreId !== undefined && storeId !== expectedStoreId)
        throw new MaintenanceError('store_identity_mismatch');
      if (apply) {
        db.run('PRAGMA foreign_keys=ON');
        if (!hasModelBodyParts(db)) initializeStoreSchema(db);
      }
      const latest = hasModelBodyParts(db);
      const estimatedParts = new Set<string>();
      let after = '';
      let scanned = 0;
      let selected = 0;
      let skipped = 0;
      let rawBytes = 0n;
      let newBytes = 0n;
      let removed = 0n;
      for (;;) {
        const batch = candidates(db, after, latest);
        if (!batch.length || selected === limit) break;
        for (const row of batch) {
          signal?.throwIfAborted();
          after = row.hash;
          scanned++;
          const stored = latest ? modelBodyParts(db, row.hash) : [];
          if (stored.length && !existsSync(artifactPath(access.profilePath, row.hash))) continue;
          const raw = await readPublishedArtifactAsync(
            access.profilePath,
            row.hash,
            row.size,
            signal,
          );
          const content = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          const images = archivedRequestImages(jsonBody(content));
          if (!images) {
            skipped++;
            continue;
          }
          const parts = stored.length
            ? stored
            : [...splitModelBody(content, images)].map((item) => item.part);
          if (parts.some((part) => part.hash === row.hash)) {
            skipped++;
            continue;
          }
          for (const part of parts) {
            if (estimatedParts.has(part.hash)) continue;
            estimatedParts.add(part.hash);
            if (!modelBodyPartExists(access.profilePath, part)) newBytes += BigInt(part.size);
          }
          selected++;
          rawBytes += BigInt(row.size);
          if (apply) {
            if (!stored.length) {
              const next = await publishModelBodyParts(access.profilePath, content, images, signal);
              if (next.hash !== row.hash || next.size !== row.size || !next.parts)
                throw new MaintenanceError('model_body_archive_invalid');
            }
            for (const hash of new Set(parts.map((part) => part.hash)))
              closePrivate(openPrivate(artifactPath(access.profilePath, hash), true));
            for await (const _ of streamModelBody(
              access.profilePath,
              row.hash,
              row.size,
              parts,
              signal,
            )) {
              /* Validate the complete new representation before making it authoritative. */
            }
            signal?.throwIfAborted();
            db.run('BEGIN IMMEDIATE');
            try {
              if (
                db
                  .query(`SELECT 1 FROM blob b WHERE b.hash=? AND (${physicalBlobRequiredSql})`)
                  .get(row.hash)
              )
                throw new MaintenanceError('model_body_compaction_scope_changed');
              saveModelBodyParts(db, row.hash, parts);
              db.run('COMMIT');
            } catch (error) {
              db.run('ROLLBACK');
              throw error;
            }
            // A crash before unlink leaves both verified representations. The next
            // invocation checks and retires the raw one under the same Profile lock.
            removeRawBody(access.profilePath, row, signal);
            removed += BigInt(row.size);
          }
          if (selected === limit) break;
          await checkpoint(signal);
        }
      }
      return {
        storeId,
        outcome: apply ? ('compacted' as const) : ('estimated' as const),
        scanned,
        selected,
        skipped,
        rawBytes: String(rawBytes),
        newPartBytes: String(newBytes),
        estimatedReclaimableBytes: String(rawBytes > newBytes ? rawBytes - newBytes : 0n),
        removedRawBytes: String(removed),
        batchLimitReached: selected === limit,
      };
    } catch (error) {
      preserveMaintenanceFailure(error);
      throw error;
    } finally {
      db.close(true);
    }
  }
  try {
    if (existsSync(`${access.databasePath}-journal`))
      throw new MaintenanceError('backup_source_journal_present');
    if (apply) return await run(access.databasePath);
    return await withPrivateDatabaseSnapshot(
      access.databasePath,
      join(access.profilePath, `.model-body-compaction-${randomUUID()}`),
      run,
      signal,
    );
  } finally {
    if (maintenanceResourcesClosed()) access.lock.release();
  }
}

/** Explicit Profile-exclusive operation; the default only proves and estimates the current batch. */
export function compactProfileModelBodies(input: ModelBodyCompactionInput) {
  return withMaintenanceResources(() => compactOwned(input));
}
