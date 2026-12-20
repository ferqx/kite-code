import type { ModelBodyPart } from '../../model-body/parts';
import type { Database } from './driver';

export function hasModelBodyParts(db: Database): boolean {
  return !!db
    .query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='model_body_part'")
    .get();
}

export function modelBodyParts(db: Database, hash: string): ModelBodyPart[] {
  return db
    .query<{ hash: string; size: number; base64: number }, [string]>(
      'SELECT part_hash AS hash,part_size AS size,base64 FROM model_body_part WHERE body_hash=? ORDER BY ordinal',
    )
    .all(hash)
    .map((row) => ({ ...row, base64: row.base64 === 1 }));
}

export function saveModelBodyParts(
  db: Database,
  hash: string,
  parts: readonly ModelBodyPart[],
): void {
  if (db.query('SELECT 1 FROM model_body_part WHERE body_hash=? LIMIT 1').get(hash)) return;
  const insert = db.query('INSERT INTO model_body_part VALUES(?,?,?,?,?)');
  for (const [ordinal, part] of parts.entries())
    insert.run(hash, ordinal, part.hash, part.size, Number(part.base64));
}

/** SQL predicates for both compaction and backup. Public file/Job consumers need raw bytes at the hash path. */
export const modelBodyReferenceSql =
  "length(r.id)=75 AND substr(r.id,1,11)='model-body-' AND substr(r.id,12) NOT GLOB '*[^0-9a-f]*' AND r.media_type='application/json' AND r.owner_kind='session' AND r.owner_id=r.session_id";

export const physicalBlobRequiredSql = `
  EXISTS(SELECT 1 FROM blob_ref r WHERE r.blob_hash=b.hash AND NOT (${modelBodyReferenceSql}))
  OR EXISTS(SELECT 1 FROM execution_output o WHERE o.blob_hash=b.hash)
  OR EXISTS(SELECT 1 FROM model_body_part p WHERE p.part_hash=b.hash)`;
