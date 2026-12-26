import { createHash } from 'node:crypto';
import { reasoningEfforts } from '@kite-ai/ai';
import { canonicalJson } from '../../json';
import type { Store } from '../port';
import type { SessionView } from '../types';
import { AgentError, type ContextSelection, type Json } from '../types';
import { compressionAt } from './compression-operations';
import { filter } from './context-ranges';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
const hash = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');
export const forkMessageId = (sessionId: string, messageId: string) =>
  `fork-message-${hash([sessionId, messageId])}`;
const parse = <T>(value: Row[string] | undefined): T => JSON.parse(String(value)) as T;
export function sessionForForkSubject(
  db: SqliteOperations,
  sessionId: string,
  subjectId: string,
): Row {
  const row = db.row('SELECT * FROM session WHERE id=?', sessionId);
  if (!row) throw new AgentError('session_not_found');
  const command = db.row(
    "SELECT * FROM command WHERE session_id=? AND kind='session.create'",
    row.root_id!,
  );
  if (!command || command.subject_id !== subjectId) throw new AgentError('permission_denied');
  return row;
}
export function messageOriginRow(db: SqliteOperations, row: Row, subjectId: string): Row {
  let current = row;
  const visited = new Set<string>();
  while (current.fork_source_message_id !== null && current.fork_source_message_id !== undefined) {
    if (visited.has(String(current.id)) || visited.size >= 64)
      throw new AgentError('fork_origin_unverifiable');
    visited.add(String(current.id));
    const session = sessionForForkSubject(db, String(current.session_id), subjectId);
    const command = db.row(
      "SELECT request_json FROM command WHERE session_id=? AND kind='session.create'",
      session.id!,
    );
    if (!command || !parse<Record<string, Json>>(command.request_json).fork)
      throw new AgentError('fork_origin_unverifiable');
    const next = db.row('SELECT * FROM message WHERE id=?', current.fork_source_message_id!);
    if (
      !next ||
      current.role !== next.role ||
      current.status !== next.status ||
      current.source_json !== next.source_json
    )
      throw new AgentError('fork_origin_unverifiable');
    sessionForForkSubject(db, String(next.session_id), subjectId);
    if (
      canonicalJson(
        db
          .rows(
            'SELECT ordinal,kind,content_version,revision,json FROM message_part WHERE message_id=? ORDER BY ordinal',
            current.id!,
          )
          .map((p) => [
            String(p.ordinal),
            String(p.kind),
            String(p.content_version),
            String(p.revision),
            String(p.json),
          ]),
      ) !==
      canonicalJson(
        db
          .rows(
            'SELECT ordinal,kind,content_version,revision,json FROM message_part WHERE message_id=? ORDER BY ordinal',
            next.id!,
          )
          .map((p) => [
            String(p.ordinal),
            String(p.kind),
            String(p.content_version),
            String(p.revision),
            String(p.json),
          ]),
      )
    )
      throw new AgentError('fork_origin_unverifiable');
    current = next;
  }
  sessionForForkSubject(db, String(current.session_id), subjectId);
  return current;
}

function forkFact<T extends object>(raw: Row[string] | undefined, deny: () => never): T {
  let value: unknown;
  try {
    value = JSON.parse(String(raw));
  } catch {
    return deny();
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return deny();
  return value as T;
}

function forkCreation(db: SqliteOperations, session: Row, subjectId: string, deny: () => never) {
  const command = db.row(
    "SELECT * FROM command WHERE session_id=? AND kind='session.create'",
    session.id!,
  );
  if (!command || command.status !== 'applied' || command.subject_id !== subjectId) return deny();
  const request = forkFact<{
    kind: string;
    workspaceId?: string;
    fork?: { sourceSessionId: string; expectedContextSelectionId: string };
  }>(command.request_json, deny);
  const receipt = forkFact<{
    sessionId: string;
    sourceSessionId?: string;
    sourceSelectionId?: string;
    sourceUpperSeq?: string;
    selectionId?: string;
  }>(command.receipt_json, deny);
  if (
    request.kind !== 'session.create' ||
    hash(request as Json) !== command.request_digest ||
    receipt.sessionId !== session.id
  )
    return deny();
  return { command, request, receipt };
}

/** Direct source and cut for history presentation, including when the source was deleted. */
export function readForkOrigin(db: SqliteOperations, session: Row) {
  if (session.parent_id !== null) return;
  const row = db.row(
    `SELECT source.id AS source_id, json_extract(c.receipt_json,'$.sourceUpperSeq') AS upper_seq
     FROM command c
     JOIN session source ON source.id=json_extract(c.request_json,'$.fork.sourceSessionId')
     WHERE c.session_id=? AND c.kind='session.create' AND c.status='applied'
       AND source.id<>c.session_id AND source.parent_id IS NULL AND source.workspace_id=?
       AND json_extract(c.receipt_json,'$.sessionId')=c.session_id
       AND json_extract(c.receipt_json,'$.sourceSessionId')=source.id
       AND json_extract(c.receipt_json,'$.sourceSelectionId')=json_extract(c.request_json,'$.fork.expectedContextSelectionId')`,
    session.id!,
    session.workspace_id!,
  );
  const upper = row?.upper_seq;
  if (
    typeof row?.source_id === 'string' &&
    typeof upper === 'string' &&
    /^(0|[1-9][0-9]{0,18})$/.test(upper) &&
    BigInt(upper) <= 9223372036854775807n
  )
    return { sourceSessionId: row.source_id, sourceUpperSeq: upper };
  return undefined;
}

type ForkDesktop = Parameters<Store['forkSession']>[0]['desktop'];
export function validForkDesktop(value: unknown): value is ForkDesktop {
  const desktop = value as ForkDesktop;
  const model = desktop?.model;
  if (
    (desktop !== undefined &&
      (!desktop ||
        typeof desktop !== 'object' ||
        Array.isArray(desktop) ||
        Object.keys(desktop).some((key) => key !== 'model'))) ||
    (model !== undefined &&
      (!model ||
        typeof model !== 'object' ||
        Array.isArray(model) ||
        Object.keys(model).some((key) => key !== 'modelId' && key !== 'reasoningEffort') ||
        typeof model.modelId !== 'string' ||
        !/^[A-Za-z0-9_.:/-]{1,128}$/.test(model.modelId) ||
        (model.reasoningEffort !== undefined && !reasoningEfforts.includes(model.reasoningEffort))))
  )
    return false;
  return true;
}

export function readForkModel(db: SqliteOperations, session: Row): SessionView['forkModel'] {
  if (session.parent_id !== null) return undefined;
  const model = db.row(
    `SELECT COALESCE(
        json_extract(receipt_json,'$.settings.modelId'),
        json_extract(request_json,'$.fork.desktop.model.modelId')
      ) AS model_id,
      COALESCE(
        json_extract(receipt_json,'$.settings.reasoningEffort'),
        json_extract(request_json,'$.fork.desktop.model.reasoningEffort')
      ) AS effort
      FROM command WHERE session_id=? AND kind='session.create' AND status='applied'`,
    session.id!,
  );
  if (typeof model?.model_id !== 'string' || !/^[A-Za-z0-9_.:/-]{1,128}$/.test(model.model_id))
    return undefined;
  const effort = reasoningEfforts.find((value) => value === model.effort);
  return { modelId: model.model_id, ...(effort === undefined ? {} : { reasoningEffort: effort }) };
}

function forkSelection(
  db: SqliteOperations,
  session: Row,
  creation: ReturnType<typeof forkCreation>,
  selectionId: string,
  deny: () => never,
) {
  const snapshot = db.row('SELECT * FROM context_snapshot WHERE id=?', selectionId);
  if (snapshot) {
    const selection = forkFact<ContextSelection>(snapshot.request_json, deny);
    if (
      snapshot.session_id !== session.id ||
      snapshot.selection_id !== selectionId ||
      snapshot.kind !== 'selection' ||
      selection.id !== selectionId ||
      selection.sessionId !== session.id ||
      !Array.isArray(selection.ranges)
    )
      return deny();
    return { selection, raw: snapshot.request_json };
  }
  // An ordinary Session starts with an implicit selection. A Fork always saves
  // its initial selection, as does each later explicit selection change.
  if (
    creation.request.fork !== undefined ||
    creation.receipt.selectionId !== undefined ||
    creation.request.workspaceId !== session.workspace_id
  )
    return deny();
  const first = db.row(
    "SELECT * FROM command WHERE session_id=? AND kind='context.select' AND status='applied' ORDER BY seq LIMIT 1",
    session.id!,
  );
  const request =
    first && forkFact<{ expectedContextSelectionId: string }>(first.request_json, deny);
  if (
    request
      ? request.expectedContextSelectionId !== selectionId ||
        first.subject_id !== creation.command.subject_id ||
        hash(request as Json) !== first.request_digest
      : session.context_selection_id !== selectionId
  )
    return deny();
  const selection: ContextSelection = {
    id: selectionId,
    sessionId: String(session.id),
    previousSelectionId: null,
    boundaryMessageId: null,
    boundarySeq: '0',
    tailFromSeq: '0',
    ranges: [],
  };
  return { selection, raw: null };
}

type ForkLink = {
  sessionId: string;
  upper: bigint;
  selection: ContextSelection;
  proof: [Row[string], Row[string], Row[string]];
};

function* forkLinks(
  db: SqliteOperations,
  current: Row,
  creation: ReturnType<typeof forkCreation>,
  subjectId: string,
  deny: () => never,
  throughSessionId?: string,
  maximumLinks?: number,
): Generator<ForkLink> {
  let node = current;
  const seen = new Set([node.id]);
  while (node.id !== throughSessionId && creation.request.fork !== undefined) {
    const { command, request, receipt } = creation;
    const fork = request.fork;
    if (
      typeof fork?.sourceSessionId !== 'string' ||
      typeof fork.expectedContextSelectionId !== 'string' ||
      receipt.sourceSessionId !== fork.sourceSessionId ||
      receipt.sourceSelectionId !== fork.expectedContextSelectionId ||
      typeof receipt.sourceUpperSeq !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(receipt.sourceUpperSeq) ||
      BigInt(receipt.sourceUpperSeq) > 9223372036854775807n ||
      (maximumLinks !== undefined && seen.size > maximumLinks) ||
      seen.has(fork.sourceSessionId)
    )
      return deny();
    const source = db.row('SELECT * FROM session WHERE id=?', fork.sourceSessionId);
    if (
      !source ||
      source.parent_id !== null ||
      source.workspace_id !== current.workspace_id ||
      db.session(source).historyPurgedAt !== undefined
    )
      return deny();
    creation = forkCreation(db, source, subjectId, deny);
    const saved = forkSelection(db, source, creation, fork.expectedContextSelectionId, deny);
    yield {
      sessionId: fork.sourceSessionId,
      upper: BigInt(receipt.sourceUpperSeq),
      selection: saved.selection,
      proof: [command.request_json!, command.receipt_json!, saved.raw ?? null],
    };
    seen.add(source.id);
    node = source;
  }
  if (throughSessionId !== undefined && node.id !== throughSessionId) return deny();
}

/** Verifies the sealed source selections used by bounded historical material reads. */
export function readForkLineage(
  db: SqliteOperations,
  current: Row,
  subjectId: string,
  deny: () => never,
  throughSessionId?: string,
) {
  if (current.delete_requested || current.parent_id !== null) return deny();
  const creation = forkCreation(db, current, subjectId, deny);
  const { selection } = forkSelection(
    db,
    current,
    creation,
    String(current.context_selection_id),
    deny,
  );
  const links = [...forkLinks(db, current, creation, subjectId, deny, throughSessionId, 64)];
  return { selection, links };
}

/** Verify the creation boundary and its original, direct source selection. */
export function readInitialForkLink(
  db: SqliteOperations,
  sessionId: string,
  subjectId: string,
  selectionId: string,
  cutSeq: string,
  deny: () => never,
): ForkLink {
  const session = sessionForForkSubject(db, sessionId, subjectId);
  const creation = forkCreation(db, session, subjectId, deny);
  const { selection } = forkSelection(db, session, creation, selectionId, deny);
  if (
    session.parent_id !== null ||
    creation.receipt.selectionId !== selectionId ||
    creation.receipt.sourceUpperSeq !== cutSeq ||
    selection.previousSelectionId !== null ||
    selection.boundarySeq !== cutSeq ||
    selection.tailFromSeq !== cutSeq
  )
    return deny();
  const direct = forkLinks(db, session, creation, subjectId, deny).next();
  return direct.done ? deny() : direct.value;
}

export function compressionAtHistoryCut(
  db: SqliteOperations,
  source: Row,
  selection: ContextSelection,
  subjectId: string,
  upper: bigint,
) {
  if (source.parent_id !== null) return undefined;
  const deny = () => {
    throw new AgentError('context_receipt_invalid');
  };
  const read = (row: Row, initial: ContextSelection) => {
    const creation = forkCreation(db, row, subjectId, deny);
    const seen = new Set<string>();
    let point = initial;
    for (;;) {
      if (seen.has(point.id)) return deny();
      seen.add(point.id);
      const state = compressionAt(db, String(row.id), point.id, String(upper));
      if (state !== undefined || point.previousSelectionId === null) return { state, point };
      const prior = db.row(
        `SELECT request_json,request_digest,seq FROM command WHERE session_id=? AND kind='context.select'
          AND status='applied' AND subject_id=? AND json_extract(receipt_json,'$.selectionId')=?`,
        row.id!,
        subjectId,
        point.id,
      );
      if (!prior) return deny();
      const request = forkFact<{
        kind: string;
        expectedContextSelectionId: string;
        boundary: { before?: true; seq: string; messageId: string } | null;
      }>(prior.request_json, deny);
      if (request.boundary?.before !== true) return { state, point };
      if (
        hash(request as Json) !== prior.request_digest ||
        request.kind !== 'context.select' ||
        request.expectedContextSelectionId !== point.previousSelectionId ||
        request.boundary.messageId !== point.boundaryMessageId ||
        BigInt(request.boundary.seq) - 1n !== BigInt(point.boundarySeq) ||
        BigInt(prior.seq!) - 1n !== BigInt(point.tailFromSeq)
      )
        return deny();
      if (BigInt(point.boundarySeq) < upper) upper = BigInt(point.boundarySeq);
      point = forkSelection(db, row, creation, point.previousSelectionId, deny).selection;
    }
  };
  const { state, point } = read(source, selection);
  if (state !== undefined || point.previousSelectionId !== null) return state;
  const creation = forkCreation(db, source, subjectId, deny);
  for (const link of forkLinks(db, source, creation, subjectId, deny)) {
    if (link.upper < upper) upper = link.upper;
    const ancestor = read(
      db.row('SELECT * FROM session WHERE id=?', link.sessionId)!,
      link.selection,
    );
    if (ancestor.state !== undefined || ancestor.point.previousSelectionId !== null)
      return ancestor.state;
  }
  return undefined;
}

export function projectCompressionAtSelection(
  compression: NonNullable<ReturnType<typeof compressionAtHistoryCut>>,
  sessionId: string,
  selectionId: string,
) {
  if (compression.sessionId === sessionId && compression.contextSelectionId === selectionId)
    return compression;
  return {
    ...compression,
    id: `fork-compression-${hash([sessionId, selectionId, compression.originCompressionId])}`,
    sessionId,
    contextSelectionId: selectionId,
  };
}

export function forkMessageAliases(
  db: SqliteOperations,
  links: readonly ForkLink[],
  copy: Row,
  original: Row,
  subjectId: string,
  deny: () => never,
) {
  const rows = [copy];
  let alias = copy;
  for (const link of links) {
    if (alias.id === original.id) break;
    if (BigInt(alias.seq!) > link.upper) return deny();
    const range = filter(link.selection, 'seq');
    const next = db.row(
      `SELECT * FROM message WHERE session_id=? AND seq=? AND role=? AND status='complete' AND ${range.sql}`,
      link.sessionId,
      alias.seq!,
      alias.role!,
      ...range.args,
    );
    if (
      !next ||
      next.source_json !== alias.source_json ||
      forkMessageId(String(alias.session_id), String(next.id)) !== alias.id ||
      messageOriginRow(db, next, subjectId).id !== original.id
    )
      return deny();
    rows.push(next);
    alias = next;
  }
  if (alias.id !== original.id) return deny();
  return rows;
}
