import type { ModelBodyPart } from '../../model-body/parts';
import type { Database } from './driver';

export function hasModelBodyParts(db: Database): boolean {
  return !!db
    .query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='model_body_part'")
    .get();
}

export function modelBodyParts(db: Database, hash: string): ModelBodyPart[] {
  return (
    db
      // The pre-0015 table has no raw_size column. Read either layout without a schema probe per part.
      .query<
        { part_hash: string; part_size: number; base64: number; raw_size?: number | null },
        [string]
      >('SELECT * FROM model_body_part WHERE body_hash=? ORDER BY ordinal')
      .all(hash)
      .map((row) => ({
        hash: row.part_hash,
        size: row.part_size,
        base64: row.base64 === 1,
        ...(row.raw_size == null ? {} : { rawSize: row.raw_size }),
      }))
  );
}

export function saveModelBodyParts(
  db: Database,
  hash: string,
  parts: readonly ModelBodyPart[],
): void {
  if (db.query('SELECT 1 FROM model_body_part WHERE body_hash=? LIMIT 1').get(hash)) return;
  // Offline packing may write plain parts to a supported pre-0015 snapshot.
  const compressed = parts.some((part) => part.rawSize !== undefined);
  const insert = db.query(
    compressed
      ? 'INSERT INTO model_body_part(body_hash,ordinal,part_hash,part_size,base64,raw_size) VALUES(?,?,?,?,?,?)'
      : 'INSERT INTO model_body_part(body_hash,ordinal,part_hash,part_size,base64) VALUES(?,?,?,?,?)',
  );
  for (const [ordinal, part] of parts.entries())
    insert.run(
      hash,
      ordinal,
      part.hash,
      part.size,
      Number(part.base64),
      ...(compressed ? [part.rawSize ?? null] : []),
    );
}

/** SQL predicates for both compaction and backup. Public file/Job consumers need raw bytes at the hash path. */
export const modelBodyReferenceSql =
  "length(r.id)=75 AND substr(r.id,1,11)='model-body-' AND substr(r.id,12) NOT GLOB '*[^0-9a-f]*' AND r.media_type='application/json' AND r.owner_kind='session' AND r.owner_id=r.session_id";

export const physicalBlobRequiredSql = `
  EXISTS(SELECT 1 FROM blob_ref r WHERE r.blob_hash=b.hash AND NOT (${modelBodyReferenceSql}))
  OR EXISTS(SELECT 1 FROM execution_output o WHERE o.blob_hash=b.hash)
  OR EXISTS(SELECT 1 FROM model_body_part p WHERE p.part_hash=b.hash)`;
