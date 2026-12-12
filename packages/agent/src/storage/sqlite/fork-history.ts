import { canonicalJson } from '../../json';
import type { Store } from '../port';
import { AgentError, type Json } from '../types';
import { historyOnlyCompression } from './compression-operations';
import { readInitialForkLink } from './context-lineage';
import { filter } from './context-ranges';
import type { SqliteOperations } from './operations';

export type ForkRunSource = {
  sessionId: string;
  runId: string;
  storeId: string;
  upperCursor: string;
  timing?: { startedAtMs: number; finishedAtMs: number };
};
export type ForkHistorySnapshot = {
  selectionId: string;
  /** The selected branch cut. v0 records recover it from the initial selection. */
  cutSeq?: string;
  sources: ForkRunSource[];
  version: 0 | 1;
  /** The record exists but cannot be interpreted; inherited evidence stays unknown. */
  invalid?: boolean;
  /** At least one of the recorded sources can no longer be verified. */
  sourceUnavailable?: boolean;
};

const format = 'kite.fork-history';
const maxSources = 256;
const maxBytes = 64 * 1024;

function timing(startedAt: unknown, finishedAt: unknown): ForkRunSource['timing'] {
  if (startedAt == null || finishedAt == null) return undefined;
  const startedAtMs = Number(startedAt);
  const finishedAtMs = Number(finishedAt);
  if (
    Number.isSafeInteger(startedAtMs) &&
    startedAtMs > 0 &&
    Number.isSafeInteger(finishedAtMs) &&
    finishedAtMs >= startedAtMs
  )
    return { startedAtMs, finishedAtMs };
  return undefined;
}

const sequence = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) &&
  BigInt(value) <= 9223372036854775807n;
const id = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;

function source(value: unknown): ForkRunSource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (!id(row.sessionId) || !id(row.runId) || !id(row.storeId) || !sequence(row.upperCursor))
    return undefined;
  const interval =
    row.timing && typeof row.timing === 'object' && !Array.isArray(row.timing)
      ? timing(
          (row.timing as Record<string, unknown>).startedAtMs,
          (row.timing as Record<string, unknown>).finishedAtMs,
        )
      : undefined;
  return {
    sessionId: row.sessionId,
    runId: row.runId,
    storeId: row.storeId,
    upperCursor: row.upperCursor,
    ...(interval ? { timing: interval } : {}),
  };
}

/** Parse both the v1 self-describing record and the legacy `{sources,...}` shape. */
function parseHistory(
  raw: string,
  selectionId: string,
  selectionCut: string | undefined,
): ForkHistorySnapshot {
  const invalid = (): ForkHistorySnapshot => ({
    selectionId,
    sources: [],
    version: 1,
    invalid: true,
  });
  if (Buffer.byteLength(raw) > maxBytes) return invalid();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return invalid();
  }
  // Old non-desktop forks stored an empty array. An old desktop fork stored only
  // `{sources,estimateExecutionId}`; both shapes remain readable.
  if (Array.isArray(value)) {
    if (value.length !== 0) return invalid();
    return {
      selectionId,
      sources: [],
      version: 0,
      ...(selectionCut ? { cutSeq: selectionCut } : {}),
    };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const record = value as Record<string, unknown>;
  let version: 0 | 1;
  if (record.format !== undefined || record.version !== undefined) {
    if (record.format !== format || record.version !== 1) return invalid();
    version = 1;
  } else {
    version = 0;
  }
  if (!Array.isArray(record.sources) || record.sources.length > maxSources) return invalid();
  const sources = record.sources.map(source);
  if (
    sources.some((entry) => !entry) ||
    new Set(sources.map((entry) => entry!.runId)).size !== sources.length
  )
    return invalid();
  const cut = record.cutSeq;
  if (version === 1 && !sequence(cut)) return invalid();
  if (cut !== undefined && !sequence(cut)) return invalid();
  if (cut !== undefined && selectionCut !== undefined && cut !== selectionCut) return invalid();
  if (record.estimateExecutionId !== undefined && !id(record.estimateExecutionId)) return invalid();
  if (record.sourceUnavailable !== undefined && typeof record.sourceUnavailable !== 'boolean')
    return invalid();
  const cutSeq = version === 1 ? (cut as string) : selectionCut;
  return {
    selectionId,
    ...(cutSeq ? { cutSeq } : {}),
    sources: sources as ForkRunSource[],
    ...(record.sourceUnavailable ? { sourceUnavailable: true } : {}),
    version,
  };
}

/** Older desktop forks saved the terminal cursor but no timing pair. Read the same settlement. */
export function forkReplyTiming(
  db: SqliteOperations,
  sessionId: string,
  subjectId: string,
  original: Omit<ForkRunSource, 'upperCursor' | 'timing'>,
): ForkRunSource['timing'] {
  const source = forkHistory(db, sessionId, subjectId)?.sources.find(
    (run) =>
      run.runId === original.runId &&
      run.sessionId === original.sessionId &&
      run.storeId === original.storeId,
  );
  if (!source || source.timing) return source?.timing;
  const run = db.row(
    `SELECT started_at,finished_at FROM run
     WHERE id=? AND session_id=? AND origin_store_id=? AND is_active=0
       AND EXISTS (SELECT 1 FROM change_event WHERE scope_session_id=run.session_id
         AND object_id=run.id AND type='run.finished' AND cursor=?)
       AND NOT EXISTS (SELECT 1 FROM change_event WHERE scope_session_id=run.session_id
         AND object_id=run.id AND type='run.finished' AND cursor>?)`,
    source.runId,
    source.sessionId,
    source.storeId,
    BigInt(source.upperCursor),
    BigInt(source.upperCursor),
  );
  return timing(run?.started_at, run?.finished_at);
}

/** The list belongs to the original Fork selection, even after a later Rewind. */
export function forkHistory(
  db: SqliteOperations,
  sessionId: string,
  subjectId: string,
): ForkHistorySnapshot | undefined {
  return readHistory(db, sessionId, subjectId, 0);
}

function readHistory(
  db: SqliteOperations,
  sessionId: string,
  subjectId: string,
  legacyDepth: number,
): ForkHistorySnapshot | undefined {
  const row = db.row(
    `SELECT s.id AS selection_id,s.sources_json,
        CASE WHEN json_valid(s.request_json) THEN json_extract(s.request_json,'$.boundarySeq') END AS cut_seq,
        CASE WHEN json_valid(c.receipt_json) THEN json_extract(c.receipt_json,'$.sourceUpperSeq') END AS receipt_cut,
        (SELECT MIN(e.cursor) FROM change_event e WHERE e.scope_session_id=c.session_id
          AND e.object_id=c.session_id AND e.type='session.forked') AS fork_cursor
     FROM command c LEFT JOIN context_snapshot s
       ON s.id=CASE WHEN json_valid(c.receipt_json) THEN json_extract(c.receipt_json,'$.selectionId') END
         AND s.session_id=c.session_id
         AND s.selection_id=s.id AND s.kind='selection'
     WHERE c.session_id=? AND c.subject_id=? AND c.kind='session.create' AND c.status='applied'
       AND CASE WHEN json_valid(c.request_json) THEN json_type(c.request_json,'$.fork') END='object'`,
    sessionId,
    subjectId,
  );
  if (!row) return undefined;
  const selectionCut =
    typeof row.cut_seq === 'string' && sequence(row.cut_seq) ? row.cut_seq : undefined;
  const history = parseHistory(String(row.sources_json), String(row.selection_id), selectionCut);
  if (history.invalid || selectionCut === undefined || selectionCut !== row.receipt_cut)
    return { ...history, invalid: true, sources: [] };
  if (row.fork_cursor == null) return { ...history, sourceUnavailable: true, sources: [] };
  if (history.version === 0) {
    const sources = recoverLegacySources(
      db,
      sessionId,
      subjectId,
      history.selectionId,
      selectionCut,
      String(row.fork_cursor),
      legacyDepth,
    );
    return sources ? { ...history, sources } : { ...history, invalid: true, sources: [] };
  }
  if (!history.sources.length) return history;
  const available = new Set(
    db
      .rows(
        `SELECT r.id FROM json_each(?) h
       JOIN run r ON r.id=json_extract(h.value,'$.runId')
         AND r.session_id=json_extract(h.value,'$.sessionId')
         AND r.origin_store_id=json_extract(h.value,'$.storeId')
       JOIN command c ON c.id=r.origin_command_id AND c.subject_id=?
         AND c.origin_store_id=r.origin_store_id
       JOIN session origin ON origin.id=r.session_id
       JOIN session branch ON branch.id=? AND branch.workspace_id=origin.workspace_id
       JOIN change_event e ON e.cursor=CAST(json_extract(h.value,'$.upperCursor') AS INTEGER)
         AND e.scope_session_id=r.session_id AND e.object_id=r.id AND e.type='run.finished'
       WHERE e.cursor<?`,
        JSON.stringify(history.sources),
        subjectId,
        sessionId,
        row.fork_cursor,
      )
      .map((source) => source.id),
  );
  const sources = history.sources.filter((source) => available.has(source.runId));
  return sources.length === history.sources.length
    ? history
    : { ...history, sources, sourceUnavailable: true };
}

/** Old snapshots can be recovered only from the original source selection and creation cursor. */
function recoverLegacySources(
  db: SqliteOperations,
  sessionId: string,
  subjectId: string,
  selectionId: string,
  cutSeq: string,
  forkCursor: string,
  depth: number,
): ForkRunSource[] | undefined {
  if (depth >= 64) return undefined;
  const deny = () => {
    throw new AgentError('fork_history_unverifiable');
  };
  try {
    const source = readInitialForkLink(db, sessionId, subjectId, selectionId, cutSeq, deny);
    const selection = source.selection;
    if (
      !sequence(selection.boundarySeq) ||
      !sequence(selection.tailFromSeq) ||
      selection.ranges.length > 256 ||
      selection.ranges.some(
        (range) =>
          !range ||
          !sequence(range.afterSeq) ||
          !sequence(range.throughSeq) ||
          BigInt(range.afterSeq) >= BigInt(range.throughSeq),
      )
    )
      return undefined;
    const range = filter(selection, 'm.seq');
    const inconsistent = db.row(
      `WITH expected AS (
         SELECT m.seq,COALESCE(m.fork_source_message_id,m.id) AS original_id,
           m.role,m.status,m.source_json
         FROM message m WHERE m.session_id=? AND m.seq<=? AND ${range.sql}
           AND ${historyOnlyCompression('m')}
       ), copied AS (
         SELECT seq,fork_source_message_id,role,status,source_json,run_id
         FROM message WHERE session_id=? AND seq<=?
       ) SELECT 1 WHERE EXISTS (
         SELECT 1 FROM expected m LEFT JOIN copied c ON c.seq=m.seq
         WHERE c.fork_source_message_id IS NOT m.original_id OR c.run_id IS NOT NULL
           OR c.role IS NOT m.role OR c.status IS NOT m.status OR c.source_json IS NOT m.source_json
       ) OR EXISTS (
         SELECT 1 FROM copied c WHERE NOT EXISTS (SELECT 1 FROM expected m WHERE m.seq=c.seq)
       ) OR EXISTS (
         SELECT 1 FROM copied c LEFT JOIN message original ON original.id=c.fork_source_message_id
         WHERE c.seq IS NOT original.seq OR c.role IS NOT original.role
           OR c.status IS NOT original.status OR c.source_json IS NOT original.source_json
       )`,
      source.sessionId,
      BigInt(cutSeq),
      ...range.args,
      sessionId,
      BigInt(cutSeq),
    );
    if (inconsistent) return undefined;
    const parent = readHistory(db, source.sessionId, subjectId, depth + 1);
    const candidates = completeRuns(db, sessionId, source.sessionId, cutSeq, subjectId, parent);
    if (
      candidates.sourceUnavailable ||
      candidates.sources.some((run) => BigInt(run.upperCursor) >= BigInt(forkCursor))
    )
      return undefined;
    return encodeHistory(cutSeq, candidates.sources) === undefined ? undefined : candidates.sources;
  } catch (error) {
    if (error instanceof AgentError && error.code === 'fork_history_unverifiable') return undefined;
    throw error;
  }
}

function completeRuns(
  db: SqliteOperations,
  sessionId: string,
  sourceSessionId: string,
  cutSeq: string,
  subjectId: string,
  parent: ForkHistorySnapshot | undefined,
) {
  const rows = db.rows(
    `WITH copied AS (
      SELECT c.fork_source_message_id AS original_id,c.seq
      FROM message c WHERE c.session_id=? AND c.seq<=?
    ), runs AS (
      SELECT DISTINCT r.id,r.session_id,r.origin_store_id,r.started_at,r.finished_at,r.is_active
      FROM copied x JOIN message m ON m.id=x.original_id AND m.seq=x.seq
      JOIN run r ON r.id=m.run_id AND r.session_id=m.session_id
      JOIN command c ON c.id=r.origin_command_id AND c.session_id=r.session_id
      JOIN session origin ON origin.id=r.session_id
      JOIN session branch ON branch.id=? AND branch.workspace_id=origin.workspace_id
      WHERE c.subject_id=? AND c.origin_store_id=r.origin_store_id
    ) SELECT runs.*, CASE WHEN runs.session_id=? THEN (
        SELECT MAX(e.cursor) FROM change_event e WHERE e.scope_session_id=runs.session_id
          AND e.object_id=runs.id AND e.type='run.finished'
      ) END AS terminal_cursor
      FROM runs WHERE NOT EXISTS (
        SELECT 1 FROM message m WHERE m.run_id=runs.id AND m.session_id=runs.session_id
          AND NOT EXISTS (SELECT 1 FROM copied x WHERE x.original_id=m.id AND x.seq=m.seq)
      )`,
    sessionId,
    BigInt(cutSeq),
    sessionId,
    subjectId,
    sourceSessionId,
  );
  const inherited = new Map(parent?.sources.map((source) => [source.runId, source]));
  const sources: ForkRunSource[] = [];
  let sourceUnavailable = false;
  for (const row of rows) {
    if (row.session_id !== sourceSessionId) {
      const source = inherited.get(String(row.id));
      if (source && source.sessionId === row.session_id && source.storeId === row.origin_store_id)
        sources.push(source);
      else if (parent?.invalid || parent?.sourceUnavailable) sourceUnavailable = true;
      continue;
    }
    if (row.is_active !== 0n || row.finished_at == null || row.terminal_cursor == null) {
      sourceUnavailable = true;
      continue;
    }
    const interval = timing(row.started_at, row.finished_at);
    sources.push({
      sessionId: String(row.session_id),
      runId: String(row.id),
      storeId: String(row.origin_store_id),
      upperCursor: String(row.terminal_cursor),
      ...(interval ? { timing: interval } : {}),
    });
  }
  sources.sort((a, b) => (BigInt(a.upperCursor) < BigInt(b.upperCursor) ? -1 : 1));
  return { sources, sourceUnavailable };
}

function encodeHistory(
  cutSeq: string,
  sources: ForkRunSource[],
  sourceUnavailable = false,
): string | undefined {
  if (sources.length > maxSources) return undefined;
  const encoded = canonicalJson({
    format,
    version: 1,
    cutSeq,
    sources,
    ...(sourceUnavailable ? { sourceUnavailable } : {}),
  } as unknown as Json);
  return Buffer.byteLength(encoded) <= maxBytes ? encoded : undefined;
}

/** Seal only original Runs for which the selected copy contains the whole turn. */
export function sealForkHistory(
  db: SqliteOperations,
  input: Parameters<Store['forkSession']>[0],
  cutSeq: string,
): string {
  const parent = forkHistory(db, input.sourceSessionId, input.subjectId);
  const { sources, sourceUnavailable } = completeRuns(
    db,
    input.newSessionId,
    input.sourceSessionId,
    cutSeq,
    input.subjectId,
    parent,
  );
  const encoded = encodeHistory(cutSeq, sources, sourceUnavailable);
  if (encoded === undefined) throw new AgentError('fork_history_too_large');
  return encoded;
}
