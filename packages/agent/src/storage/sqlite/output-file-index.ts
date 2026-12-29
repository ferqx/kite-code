import { canonicalJson } from '../../json';
import type { Json } from '../types';
import type { SqliteOperations } from './operations';
import { projectOutputDeliveries } from './output-file-projection';

const namespace = 'builtin.files';
const headKey = 'output-index/state';
const indexPrefix = 'output-index/';
const contentType = 'builtin.files.output-index';
const sourceEvents = `(type='extension.record_updated' AND
  (object_id LIKE 'builtin.files/delivery/%' OR object_id LIKE 'builtin.files/collection/%'))
  OR type IN ('run.started','run.finished','run.interrupted','session.forked')`;
type Changes = { prefixes: Set<string> | null; cursor: string; previousCursor: string };
const producerFields =
  'id,kind,run_id,parent_execution_id,session_id,root_work_command_id,root_work_seq,origin_store_id';

export function outputProducerRun(
  db: Pick<SqliteOperations, 'row'>,
  producer: NonNullable<ReturnType<SqliteOperations['row']>>,
) {
  let ancestor = producer;
  let toolId = '';
  const visited = new Set<string>();
  while (ancestor.run_id === null) {
    if (!ancestor.parent_execution_id || visited.size >= 32 || visited.has(String(ancestor.id)))
      return;
    visited.add(String(ancestor.id));
    const parent = db.row(
      `SELECT ${producerFields} FROM execution WHERE id=?`,
      ancestor.parent_execution_id,
    );
    if (
      !parent ||
      parent.session_id !== producer.session_id ||
      parent.root_work_command_id !== producer.root_work_command_id ||
      parent.root_work_seq !== producer.root_work_seq ||
      parent.origin_store_id !== producer.origin_store_id
    )
      return;
    ancestor = parent;
    if (parent.kind === 'tool') toolId = String(parent.id);
  }
  const run = db.row(
    'SELECT r.id,r.session_id,r.origin_store_id,c.seq AS origin_seq FROM run r JOIN command c ON c.id=r.origin_command_id WHERE r.id=?',
    ancestor.run_id!,
  );
  if (
    !run ||
    run.session_id !== producer.session_id ||
    run.origin_store_id !== producer.origin_store_id
  )
    return;
  return { run, toolId: toolId || String(ancestor.id) };
}

/** Recover the immutable producer's Run for old and new collection/delivery events. */
export function outputChangeRunId(
  db: Pick<SqliteOperations, 'row'>,
  sessionId: string,
  objectId: string,
) {
  const key =
    /^builtin\.files\/(?:collection\/([0-9]{20})\/([A-Za-z0-9_.:-]+)|delivery\/([0-9]{20})\/([A-Za-z0-9_.:-]+)\/[A-Za-z0-9_.:-]+)$/.exec(
      objectId,
    );
  if (!key) return;
  const sequence = BigInt(key[1] ?? key[3]!);
  if (sequence > 9223372036854775807n) return;
  const producer = db.row(
    `SELECT ${producerFields} FROM execution WHERE id=? AND session_id=? AND (kind IN ('tool','job') OR (kind='model' AND ?=1))`,
    (key[2] ?? key[4])!,
    sessionId,
    key[4] ? 1 : 0,
  );
  if (!producer) return;
  const binding = outputProducerRun(db, producer);
  return binding && String(binding.run.origin_seq) === sequence.toString()
    ? String(binding.run.id)
    : undefined;
}

function head(db: SqliteOperations, sessionId: string) {
  const row = db.row(
    "SELECT json,content_version,origin_store_id FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key=?",
    namespace,
    sessionId,
    headKey,
  );
  if (row?.content_version !== 1n || row.origin_store_id !== db.metadata().storeId) return null;
  let value: { format?: unknown; sourceCursor?: unknown };
  try {
    value = JSON.parse(String(row.json));
  } catch {
    return null;
  }
  return value?.format === 'output-delivery-index' &&
    typeof value.sourceCursor === 'string' &&
    /^(0|[1-9][0-9]*)$/.test(value.sourceCursor)
    ? { sourceCursor: value.sourceCursor }
    : null;
}

function latestOutputSourceCursor(db: SqliteOperations, sessionId: string): string {
  const event = db.row(
    `SELECT cursor FROM change_event
     WHERE scope_session_id=? AND (${sourceEvents}) ORDER BY cursor DESC LIMIT 1`,
    sessionId,
  );
  return String(event?.cursor ?? 0);
}

function hasOutputRecords(db: SqliteOperations, sessionId: string) {
  return !!db.row(
    `SELECT 1 FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=?
      AND ((key>='delivery/' AND key<'delivery0') OR (key>='collection/' AND key<'collection0')) LIMIT 1`,
    namespace,
    sessionId,
  );
}

/** Derived rows are private metadata. They neither publish content nor grant a read capability. */
function put(db: SqliteOperations, sessionId: string, key: string, value: Json) {
  const text = canonicalJson(value);
  db.run(
    `INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,content_type,content_version,origin_store_id,json)
     VALUES(?,'session',?,?,1,?,1,?,?)
     ON CONFLICT(extension_id,scope_kind,scope_id,key) DO UPDATE SET
       revision=extension_record.revision+1,json=excluded.json,origin_store_id=excluded.origin_store_id,
       content_type=excluded.content_type,content_version=excluded.content_version
     WHERE extension_record.json<>excluded.json OR extension_record.origin_store_id<>excluded.origin_store_id
       OR extension_record.content_type<>excluded.content_type OR extension_record.content_version<>excluded.content_version`,
    namespace,
    sessionId,
    key,
    contentType,
    db.metadata().storeId,
    text,
  );
}

/** Must run inside the source writer's transaction. Original deliveries remain untouched. */
function refresh(db: SqliteOperations, sessionId: string, prefix: string) {
  const wanted = new Set<string>();
  for (const row of projectOutputDeliveries(db, sessionId, prefix)) {
    const key = `${indexPrefix}${row.key}`;
    wanted.add(key);
    put(db, sessionId, key, { deliveryKey: String(row.key) });
  }
  const indexedPrefix = `${indexPrefix}${prefix}`;
  for (const row of db.rows(
    "SELECT key FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key>=? AND key<?",
    namespace,
    sessionId,
    indexedPrefix,
    `${indexedPrefix}\uffff`,
  )) {
    if (!wanted.has(String(row.key)))
      db.run(
        "DELETE FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key=?",
        namespace,
        sessionId,
        String(row.key),
      );
  }
}

/** One writer-owned read model. The queue is transaction-local, including on rollback. */
export class OutputFileIndex {
  private readonly pending = new Map<string, Changes>();
  private readonly db: SqliteOperations;
  constructor(db: SqliteOperations) {
    this.db = db;
  }

  note(sessionId: string | null, object: string, type: string) {
    if (!sessionId) return;
    let prefix: string | null;
    const record = /^builtin\.files\/(?:delivery|collection)\/([0-9]{20})\//.exec(object);
    if (type === 'extension.record_updated' && record) prefix = `delivery/${record[1]}/`;
    else if (type === 'run.finished' || type === 'run.started' || type === 'run.interrupted') {
      const run = this.db.row(
        'SELECT c.seq FROM run r JOIN command c ON c.id=r.origin_command_id WHERE r.id=? AND r.session_id=?',
        object,
        sessionId,
      );
      if (!run) return;
      prefix = `delivery/${String(run.seq).padStart(20, '0')}/`;
    } else if (type === 'session.forked') prefix = null;
    else return;
    const cursor = this.db.metadata().lastChangeCursor;
    const prior = this.pending.get(sessionId);
    if (prior) {
      prior.cursor = cursor;
      if (prefix === null) prior.prefixes = null;
      else prior.prefixes?.add(prefix);
    } else {
      const previousCursor = String(
        this.db.row(
          `SELECT COALESCE(MAX(cursor),0) AS cursor FROM change_event WHERE scope_session_id=? AND cursor<? AND (${sourceEvents})`,
          sessionId,
          BigInt(cursor),
        )!.cursor,
      );
      this.pending.set(sessionId, {
        prefixes: prefix === null ? null : new Set([prefix]),
        cursor,
        previousCursor,
      });
    }
  }

  discard() {
    this.pending.clear();
  }

  flush() {
    for (const [sessionId, change] of this.pending) {
      const session = this.db.row('SELECT delete_requested FROM session WHERE id=?', sessionId);
      if (!session || session.delete_requested) continue;
      // Do not manufacture a Files namespace in sessions that never produced outputs.
      if (!hasOutputRecords(this.db, sessionId)) continue;
      // A missing head means legacy data, not an empty prior result.
      const saved = head(this.db, sessionId);
      // A previous binary may have changed a different Run before this transaction.
      // Never certify its stale rows by advancing the head for only our current prefix.
      const prefixes = saved?.sourceCursor === change.previousCursor ? change.prefixes : null;
      if (prefixes === null) refresh(this.db, sessionId, 'delivery/');
      else for (const prefix of prefixes) refresh(this.db, sessionId, prefix);
      put(this.db, sessionId, headKey, {
        format: 'output-delivery-index',
        sourceCursor: change.cursor,
      });
    }
    this.discard();
  }

  /** Read/write Store startup only: metadata backfill, never execution-owner acquisition.
   * Source event watermarks also catch writes made by an older producer since the last open.
   * Seek backwards only in sessions that have output records; never scan the full history
   * (including large unrelated diagnostic rows) just to find their source cursors. */
  initialize() {
    if (this.db.readonly) return;
    if (
      !this.db.row(
        `SELECT 1 FROM extension_record WHERE extension_id='builtin.files'
        AND content_type IN ('builtin.files.delivery','builtin.files.collection') LIMIT 1`,
      )
    )
      return;
    let after = '';
    for (;;) {
      const sessions = this.db.rows(
        `SELECT id FROM session s WHERE id>? AND delete_requested=0 AND EXISTS (
          SELECT 1 FROM extension_record r WHERE r.extension_id='builtin.files' AND r.scope_kind='session' AND r.scope_id=s.id
          AND ((r.key>='delivery/' AND r.key<'delivery0') OR (r.key>='collection/' AND r.key<'collection0')))
          ORDER BY id LIMIT 50`,
        after,
      );
      for (const session of sessions) {
        const sessionId = String(session.id);
        const observed = latestOutputSourceCursor(this.db, sessionId);
        const saved = head(this.db, sessionId);
        if (saved && BigInt(saved.sourceCursor) >= BigInt(observed)) continue;
        // Recheck both sides under the writer lock, including a peer's newer source fact.
        this.db.tx(() => {
          const prior = head(this.db, sessionId);
          const sourceCursor = latestOutputSourceCursor(this.db, sessionId);
          if (prior && prior.sourceCursor === sourceCursor) return;
          refresh(this.db, sessionId, 'delivery/');
          put(this.db, sessionId, headKey, { format: 'output-delivery-index', sourceCursor });
        });
      }
      if (sessions.length < 50) return;
      after = String(sessions.at(-1)!.id);
    }
  }
}

/** Normal reads are key-range reads of the saved projection. Readonly legacy inspection
 * remains possible without granting a GET permission to migrate or recover work. */
export function readOutputFileIndex(
  db: SqliteOperations,
  sessionId: string,
  prefix: string,
  beforeKey: string | undefined,
  limit: number,
  generatedImagesOnly = false,
) {
  if (!hasOutputRecords(db, sessionId)) return [];
  return (
    indexedOutputFiles(db, sessionId, prefix, beforeKey, limit, generatedImagesOnly) ??
    projectOutputDeliveries(db, sessionId, prefix, beforeKey, limit, generatedImagesOnly)
  );
}

function indexedOutputFiles(
  db: SqliteOperations,
  sessionId: string,
  prefix: string,
  beforeKey: string | undefined,
  limit: number,
  generatedImagesOnly = false,
) {
  const saved = head(db, sessionId);
  const sourceCursor = String(
    db.row(
      `SELECT COALESCE(MAX(cursor),0) AS cursor FROM change_event WHERE scope_session_id=? AND (${sourceEvents})`,
      sessionId,
    )!.cursor,
  );
  // A previous binary can still write this Store schema. Its original events
  // invalidate the saved projection instead of allowing stale indexed reads.
  if (!saved || saved.sourceCursor !== sourceCursor) return;
  const indexedPrefix = `${indexPrefix}${prefix}`;
  return db.rows(
    `SELECT d.key,d.json FROM extension_record i
     JOIN extension_record d ON d.extension_id=i.extension_id AND d.scope_kind=i.scope_kind
       AND d.scope_id=i.scope_id AND d.key=json_extract(i.json,'$.deliveryKey')
     WHERE i.extension_id=? AND i.scope_kind='session' AND i.scope_id=?
       AND i.key>=? AND i.key<? AND i.key<?
       AND (json_extract(d.json,'$.generatedImage') IS 1)=?
     ORDER BY i.key DESC LIMIT ?`,
    namespace,
    sessionId,
    indexedPrefix,
    `${indexedPrefix}\uffff`,
    beforeKey ? `${indexPrefix}${beforeKey}` : `${indexedPrefix}\uffff`,
    generatedImagesOnly ? 1 : 0,
    limit,
  );
}

/** The optional opening projection never rebuilds a stale index on the read path. */
export function readIndexedOutputHead(
  db: SqliteOperations,
  sessionId: string,
  prefix: string,
  limit: number,
) {
  if (!hasOutputRecords(db, sessionId)) return [];
  return indexedOutputFiles(db, sessionId, prefix, undefined, limit);
}
