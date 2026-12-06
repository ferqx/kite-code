import { streamModelBody } from '../model-body/archive-storage';
import type { Database } from '../storage/sqlite/driver';
import { hasModelBodyParts, modelBodyParts } from '../storage/sqlite/model-body-parts';

export async function verifyModelBodyArchives(
  db: Database,
  profile: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!hasModelBodyParts(db)) return;
  const rows = db
    .query<{ hash: string; size: string }, []>(
      `SELECT b.hash,CAST(b.size AS TEXT) AS size FROM blob b
       WHERE EXISTS(SELECT 1 FROM model_body_part p WHERE p.body_hash=b.hash) ORDER BY b.hash`,
    )
    .iterate();
  for (const row of rows)
    for await (const _ of streamModelBody(
      profile,
      row.hash,
      row.size,
      modelBodyParts(db, row.hash),
      signal,
    )) {
      /* Recheck each original logical body as well as its physical parts. */
    }
}
