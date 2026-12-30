import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Database } from './driver';
import { migrationIds } from './migration-ids';

export const schemaQuery =
  "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
export type SchemaVersion = {
  schema: string;
  checksum: string;
  migrations: { id: string; checksum: string; sql: string }[];
};
const cache = new Map<string, SchemaVersion>();
/** Only the complete reviewed schema is accepted by a Store. */
export function currentSchema(
  baseline = new URL('../migrations/0001-baseline.sql', import.meta.url),
): SchemaVersion {
  const cached = cache.get(baseline.href);
  if (cached) return cached;
  const db = new Database(':memory:');
  const migrations: SchemaVersion['migrations'] = [];
  try {
    for (const id of migrationIds) {
      const sql = readFileSync(new URL(`./${id}.sql`, baseline), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      db.exec(sql);
      migrations.push({ id, checksum, sql });
    }
    const result = {
      schema: JSON.stringify(db.query(schemaQuery).all()),
      checksum: createHash('sha256')
        .update(migrations.map((item) => item.checksum).join(':'))
        .digest('hex'),
      migrations,
    };
    cache.set(baseline.href, result);
    return result;
  } finally {
    db.close(true);
  }
}
export function matchingSchema(db: Database, baseline?: URL): SchemaVersion | undefined {
  const schema = JSON.stringify(db.query(schemaQuery).all());
  const version = currentSchema(baseline);
  if (version.schema !== schema) return undefined;
  if (
    db
      .query(
        "SELECT 1 FROM command WHERE kind IN ('human.input','human.input.decision','job.report.continue','job.report.qualification') LIMIT 1",
      )
      .get()
  )
    return undefined;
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
