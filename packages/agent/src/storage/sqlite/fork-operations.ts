import { createHash, randomUUID } from 'node:crypto';
import { reasoningEfforts } from '@kite-ai/ai';
import { inputFileReferences } from '../../input-files';
import { canonicalJson } from '../../json';
import type { ConversationMessageOrigin, Store } from '../port';
import { AgentError, type ContextSelection, type Json, type MessageRecord } from '../types';
import { historyOnlyCompression } from './compression-operations';
import {
  compressionAtHistoryCut,
  forkMessageAliases,
  forkMessageId,
  messageOriginRow,
  projectCompressionAtSelection,
  readForkLineage,
  sessionForForkSubject,
} from './context-lineage';
import { filter, selected } from './context-ranges';
import { resolveHistoryCut } from './context-selection-operations';
import { bindDesktopShell } from './desktop-shell';
import { forkReplyTiming, sealForkHistory } from './fork-history';
import { applyNamespacePlan, validateNamespacePlan } from './fork-namespaces';
import { initializeForkPermissionMode } from './host-mutation-operations';
import { readBoundInputFileInTransaction } from './input-file-imports';
import type { SqliteOperations } from './operations';
import { forkSessionExecutionRoot } from './session-execution-root';
import { startupWorktreeMessageId } from './startup-worktree';

type Row = Record<string, string | number | bigint | null>;
const hash = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const parse = <T>(value: Row[string] | undefined): T => JSON.parse(String(value)) as T;
/** Verify the selected copy before observing original attachment metadata. */
function assertSelectedForkInput(
  db: SqliteOperations,
  current: Row,
  copy: Row,
  original: Row,
  subjectId: string,
  selectionId: string,
) {
  const deny = (): never => {
    throw new AgentError('fork_origin_unverifiable');
  };
  if (
    current.context_selection_id !== selectionId ||
    copy.status !== 'complete' ||
    copy.role !== 'user' ||
    copy.fork_source_message_id !== original.id ||
    String(copy.seq) !== String(original.seq)
  )
    return deny();
  const { selection, links } = readForkLineage(
    db,
    current,
    subjectId,
    deny,
    String(original.session_id),
  );
  const range = filter(selection, 'seq');
  if (!db.row(`SELECT id FROM message WHERE id=? AND ${range.sql}`, copy.id!, ...range.args))
    return deny();
  forkMessageAliases(db, links, copy, original, subjectId, deny);
}

/** A fork can end mid-turn. Only the original completed Run's final Model proves a reply. */
export function sealedCompletedReply(
  db: SqliteOperations,
  copy: Row,
  original: Awaited<ReturnType<Store['getMessageOrigin']>>['message'],
  originStoreId: unknown,
  upperCursor?: string,
) {
  if (
    !copy.fork_source_message_id ||
    String(copy.seq) !== original.seq ||
    original.role !== 'assistant' ||
    original.status !== 'complete' ||
    !original.runId ||
    original.compression ||
    original.toolCalls?.length ||
    original.sourceIds?.length !== 1 ||
    (original.modelOutput &&
      (!original.modelOutput.complete || original.modelOutput.toolCallCount !== 0)) ||
    typeof originStoreId !== 'string'
  )
    return false;
  const model = db.row(
    `SELECT e.id,e.state FROM execution e JOIN run r ON r.id=e.run_id
     WHERE e.run_id=? AND e.kind='model' AND e.parent_execution_id IS NULL
       AND e.session_id=? AND e.origin_store_id=? AND r.session_id=e.session_id
       AND r.origin_store_id=e.origin_store_id AND r.status='completed' AND r.is_active=0
       AND json_extract(e.decision_source_json,'$.compressionId') IS NULL
       AND (? IS NULL OR e.completed_cursor<=?)
     ORDER BY e.rowid DESC LIMIT 1`,
    original.runId,
    original.sessionId,
    originStoreId,
    upperCursor ?? null,
    upperCursor ?? null,
  );
  return model?.id === original.sourceIds[0] && model?.state === 'succeeded';
}

export function checkedForkHistoryCut(
  db: SqliteOperations,
  source: Row,
  boundary: Parameters<Store['forkSession']>[0]['boundary'],
) {
  if (
    db.row(
      'SELECT 1 FROM run WHERE session_id IN(SELECT id FROM session WHERE root_id=?) AND is_active=1 LIMIT 1',
      source.id!,
    )
  )
    throw new AgentError('context_execution_unsettled');
  const selection = selected(db, source);
  return { selection, upper: resolveHistoryCut(db, source, selection, boundary) };
}

export function getMessageOrigin(
  db: SqliteOperations,
  input: Parameters<Store['getMessageOrigin']>[0],
) {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const current = sessionForForkSubject(db, input.sessionId, input.subjectId);
    const message = db.row(
      'SELECT * FROM message WHERE id=? AND session_id=?',
      input.messageId,
      input.sessionId,
    );
    if (!message) throw new AgentError('message_not_found');
    const result = readMessageOrigin(db, current, message, input);
    db.db.run('COMMIT');
    return result;
  } catch (error) {
    return db.rollback(error);
  }
}

function readMessageOrigin(
  db: SqliteOperations,
  current: Row,
  message: Row,
  input: Omit<Parameters<Store['getMessageOrigin']>[0], 'messageId'>,
) {
  const actual = messageOriginRow(db, message, input.subjectId);
  if (
    message.fork_source_message_id &&
    db.row(
      "SELECT message_id FROM message_part WHERE message_id=? AND (kind<>'text' OR content_version<>1) LIMIT 1",
      actual.id!,
    )
  )
    throw new AgentError('fork_content_unsupported');
  const original = db.messageRecords([actual])[0]!;
  // Read only immutable provenance. A source Run's later state is not a sealed-copy fact.
  let provenance = original.originCommandId
    ? db.row(
        'SELECT origin_store_id FROM command WHERE id=? AND session_id=?',
        original.originCommandId,
        original.sessionId,
      )
    : original.runId
      ? db.row(
          'SELECT origin_store_id FROM run WHERE id=? AND session_id=?',
          original.runId,
          original.sessionId,
        )
      : undefined;
  if (
    !provenance &&
    db.hasStartupWorktrees &&
    actual.role === 'user' &&
    ['startup_pending', 'startup_withdrawn'].includes(String(actual.status)) &&
    actual.run_id === null &&
    original.originCommandId &&
    actual.id === startupWorktreeMessageId(original.originCommandId)
  )
    provenance = db.row(
      `SELECT a.origin_store_id FROM startup_worktree a JOIN command c ON c.id=a.creation_command_id
       WHERE a.command_id=? AND a.session_id=? AND a.subject_id=?
         AND c.kind='session.create' AND c.session_id=a.session_id
         AND c.origin_store_id=a.origin_store_id AND c.subject_id=a.subject_id`,
      original.originCommandId,
      original.sessionId,
      input.subjectId,
    );
  if ((original.originCommandId || original.runId) && !provenance)
    throw new AgentError('fork_origin_unverifiable');
  let boundInputFiles: (import('../../input-working-files').BoundInputFile | null)[] | undefined;
  if (
    input.forkInputSelectionId !== undefined &&
    message.fork_source_message_id &&
    original.files !== undefined
  ) {
    const files = inputFileReferences(original.files);
    if (files.some((file) => file.reference)) {
      assertSelectedForkInput(
        db,
        current,
        message,
        actual,
        input.subjectId,
        input.forkInputSelectionId,
      );
      if (typeof provenance?.origin_store_id !== 'string')
        throw new AgentError('fork_origin_unverifiable');
      const scope = {
        expectedStoreId: input.expectedStoreId,
        originStoreId: provenance.origin_store_id,
        sessionId: original.sessionId,
        subjectId: input.subjectId,
      };
      boundInputFiles = files.map((file) =>
        file.reference ? readBoundInputFileInTransaction(db, scope, file) : null,
      );
    }
  }
  const completedReply = sealedCompletedReply(db, message, original, provenance?.origin_store_id);
  const turnTiming =
    completedReply && original.runId && typeof provenance?.origin_store_id === 'string'
      ? forkReplyTiming(db, input.sessionId, input.subjectId, {
          runId: original.runId,
          sessionId: original.sessionId,
          storeId: provenance.origin_store_id,
        })
      : undefined;
  return {
    message: original,
    subjectId: input.subjectId,
    ...(provenance ? { originStoreId: String(provenance.origin_store_id) } : {}),
    ...(completedReply ? { completedReply: true as const } : {}),
    ...(turnTiming ? { turnTiming } : {}),
    ...(boundInputFiles ? { boundInputFiles } : {}),
  };
}

/** Reuse the window's transaction and read only the provenance used by desktop display. */
export function readConversationOrigins(
  db: SqliteOperations,
  input: Omit<Parameters<Store['getMessageOrigin']>[0], 'messageId'>,
  messages: readonly MessageRecord[],
): ConversationMessageOrigin[] {
  const ids = [
    ...new Set(
      messages.flatMap((message) =>
        message.runId === null && !message.agentResult && !message.agentMessage ? [message.id] : [],
      ),
    ),
  ];
  if (!ids.length) return [];
  const current = sessionForForkSubject(db, input.sessionId, input.subjectId);
  const rows = new Map(
    db
      .rows(
        'SELECT * FROM message WHERE session_id=? AND id IN (' + ids.map(() => '?').join(',') + ')',
        input.sessionId,
        ...ids,
      )
      .map((row) => [String(row.id), row]),
  );
  return ids.flatMap((id): ConversationMessageOrigin[] => {
    const row = rows.get(id);
    if (!row) throw new AgentError('message_not_found');
    try {
      const origin = readMessageOrigin(db, current, row, input);
      const storeId = origin.originStoreId ?? origin.message.modelOutput?.head.storeId;
      if (!storeId) return [];
      const { id: messageId, sessionId, runId, createdAt, compression } = origin.message;
      return [
        {
          id,
          storeId,
          message: { id: messageId, sessionId, runId, createdAt, compression },
          ...(origin.completedReply ? { completedReply: origin.completedReply } : {}),
          ...(origin.turnTiming ? { turnTiming: origin.turnTiming } : {}),
        },
      ];
    } catch (error) {
      if (error instanceof AgentError && error.code === 'fork_content_unsupported')
        return [{ id, unsupported: true }];
      throw error;
    }
  });
}
export function forkSession(
  db: SqliteOperations,
  input: Parameters<Store['forkSession']>[0],
  desktopShell?: Parameters<Store['forkSession']>[1],
) {
  validateNamespacePlan(input.namespacePlan);
  const desktop = input.desktop;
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
    throw new AgentError('invalid_fork');
  return db.tx(() => {
    db.identity(input.expectedStoreId);
    if (
      !/^[A-Za-z0-9_-]{1,128}$/.test(input.newSessionId) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(input.commandId) ||
      !input.title ||
      Buffer.byteLength(input.title) > 4096
    )
      throw new AgentError('invalid_fork');
    const request: Json = {
      kind: 'session.create',
      title: input.title,
      fork: {
        sourceSessionId: input.sourceSessionId,
        expectedContextSelectionId: input.expectedContextSelectionId,
        boundary: input.boundary === undefined ? 'current' : (input.boundary as unknown as Json),
        ...(desktop ? { desktop: model ? { model } : {} } : {}),
      },
    };
    const digest = hash(request);
    const prior = db.row('SELECT * FROM command WHERE id=?', input.commandId);
    if (prior) {
      if (
        prior.origin_store_id !== input.expectedStoreId ||
        prior.session_id !== input.newSessionId ||
        prior.subject_id !== input.subjectId ||
        prior.request_digest !== digest
      )
        throw new AgentError('command_conflict');
      const session = db.row('SELECT * FROM session WHERE id=?', input.newSessionId)!;
      const snapshot = db.row(
        "SELECT request_json FROM context_snapshot WHERE id=? AND kind='selection'",
        String(parse<Record<string, Json>>(prior.receipt_json).selectionId),
      );
      if (!snapshot) throw new AgentError('context_receipt_invalid');
      return {
        command: db.command(prior),
        session: db.session(session),
        selection: parse<ContextSelection>(snapshot.request_json),
        omittedExtensionState:
          parse<Record<string, Json>>(prior.receipt_json).omittedExtensionState === true,
        namespaceReport: parse<Record<string, Json>>(prior.receipt_json)
          .namespaceReport as unknown as import('../types').ForkNamespaceReport[] | undefined,
      };
    }
    const source = sessionForForkSubject(db, input.sourceSessionId, input.subjectId);
    if (source.parent_id !== null) throw new AgentError('group_root_required');
    if (source.delete_requested) throw new AgentError('session_not_found');
    if (source.context_selection_id !== input.expectedContextSelectionId)
      throw new AgentError('context_selection_changed');
    const { selection, upper } = checkedForkHistoryCut(db, source, input.boundary);
    if (db.row('SELECT id FROM session WHERE id=?', input.newSessionId))
      throw new AgentError('identity_conflict');
    const selectionId = randomUUID();
    db.run(
      'INSERT INTO session(id,workspace_id,root_id,title,context_selection_id) VALUES(?,?,?,?,?)',
      input.newSessionId,
      source.workspace_id!,
      input.newSessionId,
      input.title,
      selectionId,
    );
    bindDesktopShell(db, input.expectedStoreId, input.newSessionId, desktopShell);
    forkSessionExecutionRoot(db, input.sourceSessionId, input.newSessionId);
    const permission = initializeForkPermissionMode(db, input);
    applyNamespacePlan(db, input, String(upper));
    db.insertCommand(
      {
        expectedStoreId: input.expectedStoreId,
        commandId: input.commandId,
        sessionId: input.newSessionId,
        subjectId: input.subjectId,
      } as Parameters<SqliteOperations['insertCommand']>[0],
      request,
      digest,
      'applied',
      {
        sessionId: input.newSessionId,
        selectionId,
        sourceSessionId: input.sourceSessionId,
        sourceSelectionId: input.expectedContextSelectionId,
        sourceUpperSeq: String(upper),
        settings: {
          ...(model ? { modelId: model.modelId } : {}),
          ...(model?.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
          ...permission,
        },
        omittedExtensionState:
          !input.namespacePlan || input.namespacePlan.report.some((r) => r.omitted > 0),
        ...(input.namespacePlan
          ? { namespaceReport: input.namespacePlan.report as unknown as Json }
          : {}),
      },
    );
    const f = filter(selection, 'seq');
    for (const row of db.rows(
      `SELECT * FROM message WHERE session_id=? AND seq<=? AND ${f.sql} AND ${historyOnlyCompression()} ORDER BY seq`,
      source.id!,
      upper,
      ...f.args,
    )) {
      const original = messageOriginRow(db, row, input.subjectId),
        id = forkMessageId(input.newSessionId, String(row.id));
      db.run(
        'INSERT INTO message(id,session_id,run_id,seq,role,status,source_json,fork_source_message_id) VALUES(?,?,NULL,?,?,?,?,?)',
        id,
        input.newSessionId,
        row.seq!,
        row.role!,
        row.status!,
        row.source_json!,
        original.id!,
      );
      db.run(
        'INSERT INTO message_part(message_id,ordinal,kind,content_version,revision,json) SELECT ?,ordinal,kind,content_version,revision,json FROM message_part WHERE message_id=?',
        id,
        row.id!,
      );
    }
    for (const row of db.rows(
      `SELECT * FROM context_snapshot WHERE session_id=? AND kind='result_ref' AND seq<=? AND COALESCE(json_extract(request_json,'$.pendingInput'),0)=0 AND ${f.sql}`,
      source.id!,
      upper,
      ...f.args,
    )) {
      const provenance = parse<Record<string, Json>>(row.request_json);
      db.run(
        "INSERT INTO context_snapshot(id,session_id,selection_id,sources_json,request_json,kind,seq,execution_id,result_revision,inclusion,origin_store_id,subject_id) VALUES(?,?,?,'[]',?,'result_ref',?,?,?,?,?,?)",
        `fork-result-${hash([input.newSessionId, String(row.id)])}`,
        input.newSessionId,
        selectionId,
        canonicalJson({
          ...provenance,
          forkOrigin: {
            sessionId: String(source.id),
            sourceId: String(row.id),
            storeId: input.expectedStoreId,
          },
        }),
        row.seq!,
        row.execution_id!,
        row.result_revision!,
        row.inclusion!,
        row.origin_store_id!,
        input.subjectId,
      );
    }
    const compression = compressionAtHistoryCut(db, source, selection, input.subjectId, upper);
    if (compression) {
      const copy = projectCompressionAtSelection(compression, input.newSessionId, selectionId);
      db.run(
        "INSERT INTO context_snapshot(id,session_id,selection_id,sources_json,request_json,kind,seq) VALUES(?,?,?,'[]',?,'compression',?)",
        copy.id,
        input.newSessionId,
        selectionId,
        canonicalJson(copy as unknown as Json),
        BigInt(copy.publishedSeq),
      );
    }
    const next: ContextSelection = {
      id: selectionId,
      sessionId: input.newSessionId,
      previousSelectionId: null,
      boundaryMessageId: null,
      boundarySeq: String(upper),
      tailFromSeq: String(upper),
      ranges: upper > 0n ? [{ afterSeq: '0', throughSeq: String(upper) }] : [],
    };
    db.run(
      "INSERT INTO context_snapshot(id,session_id,selection_id,sources_json,request_json,kind) VALUES(?,?,?,?,?,'selection')",
      selectionId,
      input.newSessionId,
      selectionId,
      sealForkHistory(db, input, String(upper)),
      canonicalJson(next as unknown as Json),
    );
    db.run('UPDATE session SET next_seq=MAX(next_seq,?) WHERE id=?', upper, input.newSessionId);
    db.event(input.newSessionId, input.newSessionId, 'session.forked');
    return {
      command: db.command(db.row('SELECT * FROM command WHERE id=?', input.commandId)!),
      session: db.session(db.row('SELECT * FROM session WHERE id=?', input.newSessionId)!),
      selection: next,
      omittedExtensionState:
        !input.namespacePlan || input.namespacePlan.report.some((r) => r.omitted > 0),
      namespaceReport: input.namespacePlan?.report,
    };
  });
}
