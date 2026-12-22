import type { Store } from '../../port';
import { AgentError } from '../../types';
import { outputChangeRunId } from '../output-file-index';
import { notificationPayload } from '../session-logs';
import { limit, parse, type Row } from './contracts';
import type { SqliteOperations } from './core';
export const metadataSql =
  'SELECT store_id,format_major,replay_floor,last_change_cursor,sqlite_version() AS version,sqlite_source_id() AS source FROM storage_meta WHERE singleton=1';
export function metadataFromRow(row: Row | null | undefined) {
  if (!row) throw new AgentError('metadata_conflict');
  return {
    storeId: String(row.store_id),
    formatMajor: Number(row.format_major),
    replayFloor: String(row.replay_floor),
    lastChangeCursor: String(row.last_change_cursor),
    engine: { version: String(row.version), sourceId: String(row.source) },
  };
}

type EventInput = Parameters<Store['getChanges']>[0];
export function eventCursor(
  meta: ReturnType<typeof metadataFromRow>,
  input: Pick<EventInput, 'after'>,
) {
  const after = String(input.after);
  if (!/^(0|[1-9][0-9]*)$/.test(after) || BigInt(after) > 9223372036854775807n)
    throw new AgentError('invalid_cursor');
  if (BigInt(after) > BigInt(meta.lastChangeCursor)) throw new AgentError('cursor_ahead');
  if (BigInt(after) < BigInt(meta.replayFloor)) throw new AgentError('cursor_expired');

  return after;
}
export function eventQuery(
  table: SqliteOperations['recordedEvents'],
  after: string,
  input: EventInput,
) {
  const scopes = input.sessionIds as string[] | undefined;
  const filter = scopes
    ? ` AND scope_session_id IN (${scopes.map(() => '?').join(',') || 'NULL'})`
    : '';
  return [
    `SELECT cursor,scope_session_id,object_id,revision,type,payload_json FROM ${table} WHERE cursor>?${filter} ORDER BY cursor LIMIT ?`,
    after,
    ...(scopes ?? []),
    limit(input.limit),
  ] as const;
}
export function eventFromRow(db: Pick<SqliteOperations, 'row'>, row: Row) {
  const sessionId = row.scope_session_id === null ? null : String(row.scope_session_id);
  const objectId = String(row.object_id);
  const type = String(row.type);
  const saved = parse(row.payload_json);
  let payload = notificationPayload(sessionId, type, saved);
  if (payload === null && sessionId && type === 'extension.record_updated') {
    const outputRunId = outputChangeRunId(db, sessionId, objectId);
    if (outputRunId) payload = { outputRunId };
  }
  return {
    cursor: String(row.cursor),
    sessionId,
    objectId,
    revision: String(row.revision),
    type,
    payload,
  };
}
