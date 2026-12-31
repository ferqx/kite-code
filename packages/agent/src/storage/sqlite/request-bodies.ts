import { canonicalJson } from '../../json';
import { AgentError, type Json } from '../types';
import type { Database } from './driver';
import {
  childEnvelope,
  type HistoryBody,
  readLinkedBody,
  saveBody,
  saveBytes,
} from './history-bodies';
import type { Row } from './operations/contracts';
import type { SqliteOperations } from './operations/core';

// Leading whitespace is absent from canonical input. SQL retains the searchable fields.
const prefix = ' {"$kiteRequest":';
// View budgets count the original input, never the smaller storage header.
export function intentBytesSql(column: 'intent_json' | 'e.intent_json') {
  return `CASE WHEN substr(${column},1,${prefix.length})='${prefix}' THEN json_extract(${column},'$."$bytes"') ELSE length(CAST(${column} AS BLOB)) END`;
}

export function commandText(
  store: SqliteOperations,
  id: string,
  request: Json,
  childHash?: string,
) {
  if (
    store.compactDesktopHistory &&
    request &&
    typeof request === 'object' &&
    !Array.isArray(request) &&
    !Object.hasOwn(request, '$kiteRequest') &&
    !Object.hasOwn(request, '$kiteChild')
  ) {
    const field =
      request.kind === 'run.start' ||
      request.kind === 'input.follow_up' ||
      request.kind === 'input.steer'
        ? 'content'
        : request.kind === 'operation.agent' ||
            request.kind === 'operation.tool' ||
            request.kind === 'operation.job' ||
            request.kind === 'child.start'
          ? 'input'
          : undefined;
    if (field && request[field] != null) {
      const digest = saveBody(store.db, request[field]!);
      if (digest) {
        store.run('INSERT INTO request_link(command_id,digest) VALUES(?,?)', id, digest);
        return (
          ' ' +
          JSON.stringify({
            $kiteRequest: digest,
            ...(childHash ? { $kiteChild: childHash } : {}),
            ...request,
            [field]: field === 'content' ? '' : null,
          })
        );
      }
    }
  }
  return childHash
    ? childEnvelope(childHash, request as Record<string, Json>)
    : canonicalJson(request);
}
export function intentText(store: SqliteOperations, id: string, value: Json, adapter?: string) {
  if (!store.compactDesktopHistory || !value || typeof value !== 'object' || Array.isArray(value))
    return canonicalJson(value);
  // These keys are also inspected by SQL before a full execution is materialized.
  const projection: Record<string, Json> = {};
  for (const k of ['action', 'background', 'content', 'gui', 'id', 'path', 'prompt']) {
    if (
      (k === 'content' || k === 'prompt') &&
      adapter !== 'task.spawn' &&
      adapter !== 'task.follow_up'
    )
      continue;
    if (Object.hasOwn(value, k)) projection[k] = value[k]!;
  }
  const text = canonicalJson(value);
  const size = Buffer.byteLength(text);
  if (size < 2048 || size - Buffer.byteLength(canonicalJson(projection)) < 1024) return text;
  const digest = saveBytes(store.db, Buffer.from(text));
  if (!digest) return text;
  store.run('INSERT INTO request_link(execution_id,digest) VALUES(?,?)', id, digest);
  return ' ' + JSON.stringify({ $kiteRequest: digest, $bytes: size, ...projection });
}
// A joined intent must come from request_link for this exact execution.
export function restoreRequests(db: Database, row: Row, joinedIntent?: HistoryBody | null) {
  for (const key of ['request_json', 'intent_json', 'owner_input', 'job_input']) {
    const raw = row[key];
    if (typeof raw !== 'string' || !raw.startsWith(prefix)) continue;
    const { $kiteRequest, ...header } = JSON.parse(raw);
    const command = key === 'request_json';
    const owner =
      key === 'owner_input'
        ? row.owner_id
        : key === 'job_input'
          ? row.job_id
          : command
            ? (row.request_owner_id ?? row.id)
            : (row.intent_owner_id ?? row.id);
    if (typeof owner !== 'string' || typeof $kiteRequest !== 'string')
      throw new AgentError('history_body_invalid');
    const body = readLinkedBody(
      db,
      command ? 'command_id' : 'execution_id',
      owner,
      $kiteRequest,
      key === 'intent_json' ? joinedIntent : undefined,
    );
    if (command) {
      const field =
        header.kind === 'run.start' ||
        header.kind === 'input.follow_up' ||
        header.kind === 'input.steer'
          ? 'content'
          : 'input';
      const { $kiteChild, ...fields } = header;
      row[key] = $kiteChild
        ? childEnvelope($kiteChild, { ...fields, [field]: body })
        : canonicalJson({ ...header, [field]: body });
    } else row[key] = canonicalJson(body);
  }
}
