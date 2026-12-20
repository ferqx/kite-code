import { constants, Database } from 'bun:sqlite';
import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Inspect a closed, checkpointed backup only. Never open a running profile as immutable. */
export function storeSpace(snapshot: string) {
  if (
    ['-wal', '-journal'].some(
      (suffix) => existsSync(snapshot + suffix) && statSync(snapshot + suffix).size > 0,
    )
  )
    throw Error('checkpointed_snapshot_required');
  const url = pathToFileURL(snapshot);
  url.search = 'mode=ro&immutable=1';
  using db = new Database(url.href, constants.SQLITE_OPEN_URI | constants.SQLITE_OPEN_READONLY);
  if (!db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='storage_meta'").get())
    throw Error('not_a_kite_store');
  const pages = db
    .query<{ page_size: number; page_count: number; freelist_count: number }, []>(
      'SELECT * FROM pragma_page_size, pragma_page_count, pragma_freelist_count',
    )
    .get()!;
  // Group by closed categories only. No SQL text, record contents or user-defined names are emitted.
  const allocation = db
    .query<{ category: string; bytes: number }, []>(
      `SELECT CASE
      WHEN name IN (SELECT name FROM sqlite_schema WHERE type='index') THEN 'indexes'
      WHEN name IN ('message','message_part') THEN 'messages'
      WHEN name='event_history' THEN 'event_history'
      WHEN name='change_event' THEN 'events_and_inline_evidence'
      WHEN name IN ('history_body','history_link','request_link') THEN 'shared_history'
      WHEN name IN ('trajectory_evidence','approval_input_archive','approval_input_archive_link') THEN 'packed_evidence'
      WHEN name IN ('command','execution','run','context_snapshot','extension_record') THEN name
      ELSE 'other' END AS category, SUM(pgsize) AS bytes
     FROM dbstat WHERE aggregate=TRUE GROUP BY category ORDER BY bytes DESC`,
    )
    .all();
  return {
    databaseBytes: pages.page_size * pages.page_count,
    reusableBytes: pages.page_size * pages.freelist_count,
    allocatedBytes: Object.fromEntries(allocation.map((row) => [row.category, row.bytes])),
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--snapshot' || !args[1]) {
    console.error('Usage: bun scripts/operations/store-space.ts --snapshot <offline-core.db>');
    process.exitCode = 1;
  } else {
    try {
      console.log(JSON.stringify(storeSpace(args[1]), null, 2));
    } catch (error) {
      console.error(
        error instanceof Error &&
          ['checkpointed_snapshot_required', 'not_a_kite_store'].includes(error.message)
          ? error.message
          : 'store_space_unavailable',
      );
      process.exitCode = 1;
    }
  }
}
