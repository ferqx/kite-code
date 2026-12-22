import { acquireProfileAccess, type ProfileOptions } from '../../platform/profile';
import { assertSelectedSqliteEngine, initializeDefaultSqliteEngine } from '../../sqlite-engine';
import type { Store } from '../port';
import { AgentError } from '../types';
import { openDatabase } from './connection';
import type { NativeSqliteDatabase } from './node-database';
import type { Row } from './operations/contracts';
import type { SqliteOperations } from './operations/core';
import {
  eventCursor,
  eventFromRow,
  eventQuery,
  metadataFromRow,
  metadataSql,
} from './operations/event-page';

// Owned exclusively by the desktop event host. No connection or statement crosses a JS isolate.
export function nativeEventReader(profile: ProfileOptions, expected: string, baseline: URL) {
  let access: ReturnType<typeof acquireProfileAccess> | undefined;
  let db: NativeSqliteDatabase | undefined;
  let operations: Pick<SqliteOperations, 'row' | 'recordedEvents'> | undefined;
  function release() {
    operations = undefined;
    db?.close();
    db = undefined;
    access?.lock.release();
    access = undefined;
  }
  function connect() {
    if (operations && db) return { db, operations };
    release();
    const selection = initializeDefaultSqliteEngine();
    const engine = selection.qualification === 'selected' ? selection.selection : null;
    if (engine) assertSelectedSqliteEngine(engine);
    access = acquireProfileAccess(profile);
    try {
      const connection = openDatabase(access, true, engine, baseline);
      db = connection as unknown as NativeSqliteDatabase;
      const native = db;
      operations = {
        recordedEvents: native
          .query("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='recorded_event'")
          .get()
          ? 'recorded_event'
          : 'change_event',
        row(sql, ...args) {
          return native
            .query(sql)
            .safeIntegers()
            .get(...args) as Row | null;
        },
      };
      return { db, operations };
    } catch (error) {
      release();
      throw error;
    }
  }
  async function read(signal?: AbortSignal, input?: Parameters<Store['getChanges']>[0]) {
    const { db, operations } = connect();
    try {
      if (input) db.run('BEGIN');
      const row = await db.query(metadataSql).safeIntegers().getAsync([], signal);
      const metadata = metadataFromRow(row as Row | null);
      if (metadata.storeId !== expected) throw new AgentError('store_changed');
      if (!input) return { metadata, events: [] };
      const [sql, ...args] = eventQuery(
        operations.recordedEvents,
        eventCursor(metadata, input),
        input,
      );
      // One native page, preserving 64-bit cursors and the original serialized payload.
      const statement = db.prepare(`SELECT json_group_array(json_object(
        'cursor', CAST(cursor AS TEXT), 'scope_session_id', scope_session_id,
        'object_id', object_id, 'revision', CAST(revision AS TEXT),
        'type', type, 'payload_json', payload_json)) AS events FROM (${sql})`);
      let rows: Row[];
      try {
        const page = await statement.getAsync(args, signal);
        rows = JSON.parse(String(page!.events)) as Row[];
      } finally {
        // Scope cardinality changes the SQL. Do not retain every IN-list shape.
        statement.finalize();
      }
      const events = rows.map((row) => eventFromRow(operations, row));
      db.run('COMMIT');
      return { metadata, events };
    } catch (error) {
      // Discard an unconfirmed transaction before the next request can use this lane.
      if (input) {
        try {
          db.run('ROLLBACK');
        } catch {
          release();
        }
      }
      if (!(error instanceof AgentError) && !signal?.aborted) release();
      throw error;
    }
  }
  return { read, release };
}
