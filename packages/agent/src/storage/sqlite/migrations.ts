import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Database } from './driver';

export const schemaQuery =
  "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
export type SchemaVersion = {
  schema: string;
  checksum: string;
  migrations: { id: string; checksum: string; sql: string }[];
};
const cache = new Map<string, SchemaVersion[]>();
/** Closed, explicitly supported reviewed schema versions; no arbitrary migration discovery. */
export function supportedSchemas(
  baseline = new URL('../migrations/0001-baseline.sql', import.meta.url),
): SchemaVersion[] {
  const cached = cache.get(baseline.href);
  if (cached) return cached;
  const db = new Database(':memory:');
  const result: SchemaVersion[] = [];
  const migrations: SchemaVersion['migrations'] = [];
  try {
    for (const id of [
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
    ]) {
      const sql = readFileSync(new URL(`./${id}.sql`, baseline), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      db.exec(sql);
      migrations.push({ id, checksum, sql });
      result.push({
        schema: JSON.stringify(db.query(schemaQuery).all()),
        checksum:
          migrations.length === 1
            ? checksum
            : createHash('sha256')
                .update(migrations.map((item) => item.checksum).join(':'))
                .digest('hex'),
        migrations: [...migrations],
      });
    }
    cache.set(baseline.href, result);
    return result;
  } finally {
    db.close(true);
  }
}
export function matchingSchema(db: Database, baseline?: URL): SchemaVersion | undefined {
  const schema = JSON.stringify(db.query(schemaQuery).all());
  const version = supportedSchemas(baseline).find((candidate) => candidate.schema === schema);
  if (!version) return undefined;
  const migrations = db
    .query<{ id: string; checksum: string }, []>(
      'SELECT id,checksum FROM schema_migration ORDER BY id',
    )
    .all();
  if (
    migrations.length !== version.migrations.length ||
    version.migrations.some(
      (item, index) =>
        migrations[index]?.id !== item.id || migrations[index]?.checksum !== item.checksum,
    )
  )
    return undefined;
  return version;
}
