import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from '../../json';
import type { AcceptCommandInput, Store } from '../port';
import {
  AgentError,
  type CommandRecord,
  type ContextSelection,
  type Json,
  type PendingRunIntake,
  type ResultContextSource,
} from '../types';
import { originalCompressionInput } from './compression-inputs';
import { activeCompression, historyOnlyCompression } from './compression-operations';
import {
  compressionAtHistoryCut,
  messageOriginRow,
  projectCompressionAtSelection,
  validForkDesktop,
} from './context-lineage';
import { decimal, filter, has, selected } from './context-ranges';
import { readInputProofPage } from './input-proof-page';
import {
  modelStepContext,
  modelStepContextMessage,
  unrolledModelStep,
} from './model-step-rollback';
import type { SqliteOperations } from './operations';
import { readPendingInputQueue } from './pending-input-queue';
import { type ReadPlan, runReadPlan } from './read-plan';
import { retireReconciliationForRewind } from './session-reconciliation';
import { assertTurnContextReplay } from './turn-context-estimates';

type Row = Record<string, string | number | bigint | null>;
const hash = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const parse = <T>(value: Row[string] | undefined): T => JSON.parse(String(value)) as T;
export function resolveHistoryCut(
  db: SqliteOperations,
  source: Row,
  selection: ContextSelection,
  boundary: Parameters<Store['forkSession']>[0]['boundary'],
) {
  let upper = BigInt(source.next_seq!);
  if (boundary === null) upper = 0n;
  else if (boundary !== undefined) {
    const seq = decimal(boundary.seq);
    const selected = filter(selection, 'seq');
    if (
      (boundary.before === true && seq === 0n) ||
      !db.row(
        `SELECT id FROM message WHERE id=? AND session_id=? AND seq=? AND status='complete' AND ${selected.sql} AND ${historyOnlyCompression()}`,
        boundary.messageId,
        source.id!,
        seq,
        ...selected.args,
      )
    )
      throw new AgentError('context_boundary_invalid');
    upper = boundary.before === true ? seq - 1n : seq;
  }
  pairBoundary(db, String(source.id), selection, String(upper));
  return upper;
}
function session(db: SqliteOperations, id: string, root = false): Row {
  const row = db.row('SELECT * FROM session WHERE id=?', id);
  if (!row || row.delete_requested) throw new AgentError('session_not_found');
  if (root && row.parent_id !== null) throw new AgentError('group_root_required');
  return row;
}
function subject(db: SqliteOperations, id: string): string {
  const current = session(db, id);
  const creator =
    current.parent_id === null
      ? db.row("SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'", id)
      : db.row(
          `SELECT start.subject_id FROM command start JOIN execution carrier ON carrier.child_session_id=start.session_id JOIN command origin ON origin.id=carrier.origin_command_id JOIN session parent ON parent.id=carrier.session_id JOIN command root ON root.session_id=carrier.root_session_id AND root.kind='session.create' WHERE start.session_id=? AND start.kind='child.start' AND carrier.root_session_id=? AND parent.id=? AND parent.root_id=? AND start.subject_id=origin.subject_id AND start.subject_id=root.subject_id AND start.origin_store_id=carrier.origin_store_id`,
          id,
          String(current.root_id),
          String(current.parent_id),
          String(current.root_id),
        );
  if (!creator) throw new AgentError('context_scope_denied');
  return String(creator.subject_id);
}
/** Ordinary chat reads retain edits across restarts. Model and audit reads use their own scope. */
export function conversationHistoryWhere(db: SqliteOperations, sessionId: string, column: string) {
  const edit = db.row(
    `SELECT s.request_json FROM command c JOIN context_snapshot s
      ON s.id=json_extract(c.receipt_json,'$.selectionId') AND s.session_id=c.session_id
      WHERE c.session_id=? AND c.kind='context.select' AND c.status='applied'
        AND json_extract(c.request_json,'$.boundary.before')=1
      ORDER BY c.seq DESC LIMIT 1`,
    sessionId,
  );
  return edit
    ? filter(parse<ContextSelection>(edit.request_json), column)
    : { sql: '1=1', args: [] };
}

type MessageEdit = NonNullable<
  Extract<AcceptCommandInput['request'], { kind: 'run.start' }>['edit']
>;
const editSelectionCommandId = (storeId: string, commandId: string) =>
  `edit-context-${hash([storeId, commandId])}`;

function assertContextIdle(db: SqliteOperations, sessionId: string, edit?: { commandId?: string }) {
  if (
    db.row(
      'SELECT id FROM run WHERE session_id IN(SELECT id FROM session WHERE root_id=?) AND is_active=1 LIMIT 1',
      sessionId,
    ) ||
    db.row(
      "SELECT id FROM execution WHERE root_session_id=? AND state IN ('planned','dispatching','running','outcome_unknown') LIMIT 1",
      sessionId,
    ) ||
    (edit &&
      db.row(
        "SELECT id FROM command WHERE session_id IN(SELECT id FROM session WHERE root_id=?) AND status='accepted' AND id IS NOT ? LIMIT 1",
        sessionId,
        edit.commandId ?? null,
      ))
  )
    throw new AgentError('context_execution_unsettled');
}

export function validateMessageEdit(db: SqliteOperations, input: AcceptCommandInput, current: Row) {
  const request = input.request;
  if (request.kind !== 'run.start' || !request.edit) return;
  const edit = request.edit;
  if (
    edit.expectedContextSelectionId !== current.context_selection_id ||
    edit.expectedHighWaterSeq !== String(current.next_seq)
  )
    throw new AgentError('context_selection_changed');
  const row = db.row(
    "SELECT * FROM message WHERE id=? AND session_id=? AND seq=? AND role='user' AND status='complete'",
    edit.messageId,
    input.sessionId,
    decimal(edit.seq),
  );
  const proof = row && originalCompressionInput(db, row, input.subjectId);
  if (!row || !proof) throw new AgentError('context_boundary_invalid');
  const original = db.message(messageOriginRow(db, row, input.subjectId));
  const command =
    original.sourceIds?.[0] && db.row('SELECT kind FROM command WHERE id=?', original.sourceIds[0]);
  if (!command || !['run.start', 'input.follow_up'].includes(String(command.kind)))
    throw new AgentError('context_boundary_invalid');
  const attachment = ({
    name,
    reference,
    uri,
  }: {
    name: string;
    reference?: { hash: string; size: string; mediaType: string };
    uri?: string;
  }) => (reference ? [name, reference.hash, reference.size, reference.mediaType] : [name, uri]);
  if (
    hash((original.images ?? []).map(attachment) as Json) !==
      hash((request.images ?? []).map(attachment) as Json) ||
    hash((original.files ?? []).map(attachment) as Json) !==
      hash((request.files ?? []).map(attachment) as Json) ||
    (!request.content.trim() && !original.images?.length && !original.files?.length)
  )
    throw new AgentError('invalid_input_request');
  const selection = selected(db, current);
  if (!has(selection, edit.seq)) throw new AgentError('context_boundary_invalid');
  assertContextIdle(db, input.sessionId, {});
  return original;
}

/** Commit the cut only in the same transaction as the replacement Message. */
export function applyMessageEdit(db: SqliteOperations, command: CommandRecord, edit: MessageEdit) {
  const current = session(db, command.sessionId, true);
  if (
    edit.expectedContextSelectionId !== current.context_selection_id ||
    decimal(edit.expectedHighWaterSeq) + 1n !== decimal(command.seq) ||
    String(current.next_seq) !== command.seq
  )
    throw new AgentError('context_selection_changed');
  const result = callContextSelection(
    db,
    'selectContext',
    [
      {
        expectedStoreId: command.originStoreId,
        subjectId: command.subjectId,
        sessionId: command.sessionId,
        commandId: editSelectionCommandId(command.originStoreId, command.id),
        editCommandId: command.id,
        expectedContextSelectionId: edit.expectedContextSelectionId,
        boundary: { messageId: edit.messageId, seq: edit.seq, before: true },
      },
    ],
    true,
  ) as { selection: ContextSelection };
  return result.selection.id;
}
function source(db: SqliteOperations, row: Row): ResultContextSource {
  const execution = db.row(
    'SELECT result_json,result_revision,origin_store_id,state FROM execution WHERE id=?',
    String(row.execution_id),
  );
  if (
    !execution ||
    String(execution.result_revision) !== String(row.result_revision) ||
    execution.origin_store_id !== row.origin_store_id
  )
    throw new AgentError('context_source_unverifiable');
  const request = parse<{
    statusOnly?: boolean;
    agentCompletion?: ResultContextSource['agentCompletion'];
    agentSummaryScope?: ResultContextSource['agentSummaryScope'];
  }>(row.request_json);
  if (request.statusOnly) throw new AgentError('context_source_unverifiable');
  return {
    id: String(row.id),
    seq: String(row.seq),
    sessionId: String(row.session_id),
    createdSelectionId: String(row.selection_id),
    executionId: String(row.execution_id),
    resultRevision: String(row.result_revision),
    originStoreId: String(row.origin_store_id),
    inclusion: row.inclusion as ResultContextSource['inclusion'],
    result: parse(execution.result_json),
    ...(request.agentCompletion ? { agentCompletion: request.agentCompletion } : {}),
    ...(request.agentSummaryScope ? { agentSummaryScope: request.agentSummaryScope } : {}),
  };
}
function explicitInSelection(
  db: SqliteOperations,
  row: Row,
  selection: ContextSelection,
  upper: string,
): boolean {
  if (
    row.selection_id !== selection.id &&
    !db.row(
      "SELECT id FROM context_snapshot WHERE id=? AND session_id=? AND kind='selection'",
      selection.id,
      row.session_id!,
    )
  )
    return false;
  const scope = filter(selection, 'seq');
  // Later cancellation stops work; it does not revoke an already published
  // historical Include. A cancelled queued command has no applied proof.
  const includes = db.rows(
    `SELECT * FROM command WHERE session_id=? AND kind='result.include' AND status='applied' AND seq<=? AND json_extract(receipt_json,'$.sourceId')=? AND ${scope.sql} ORDER BY seq`,
    row.session_id!,
    upper,
    row.id!,
    ...scope.args,
  );
  for (const include of includes) {
    const request = parse<Record<string, Json>>(include.request_json);
    const receipt = parse<Record<string, Json>>(include.receipt_json);
    if (
      include.subject_id !== subject(db, String(row.session_id)) ||
      include.request_digest !== hash(request) ||
      request.kind !== 'result.include' ||
      request.expectedContextSelectionId !== include.input_context_selection_id ||
      request.executionId !== row.execution_id ||
      request.resultRevision !== String(row.result_revision) ||
      receipt.executionId !== row.execution_id ||
      receipt.resultRevision !== String(row.result_revision) ||
      receipt.outcome !== 'result_included'
    )
      continue;
    if (request.targetRunId === null) return true;
    if (typeof request.targetRunId !== 'string' || receipt.runId !== request.targetRunId) continue;
    const publication = db.row(
      "SELECT * FROM message WHERE id=? AND session_id=? AND run_id=? AND role='user' AND status='complete'",
      String(receipt.messageId),
      row.session_id!,
      request.targetRunId,
    );
    if (!publication) continue;
    const binding = parse<Record<string, Json>>(publication.source_json);
    // The accepted command already existed before application. Only its actual
    // checkpoint publication can give a later frozen snapshot explicit access.
    if (
      BigInt(publication.seq!) <= BigInt(upper) &&
      has(selection, String(publication.seq)) &&
      binding.originCommandId === include.id &&
      binding.inputKind === 'result.include' &&
      binding.contextSelectionId === include.input_context_selection_id &&
      canonicalJson(binding.sourceIds!) === canonicalJson([String(include.id)])
    )
      return true;
  }
  return false;
}
function prior(
  db: SqliteOperations,
  input: { expectedStoreId: string; commandId: string; sessionId: string },
  request: Json,
  user: string,
): Row | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.commandId)) throw new AgentError('invalid_command');
  const row = db.row('SELECT * FROM command WHERE id=?', input.commandId);
  if (
    row &&
    (row.origin_store_id !== input.expectedStoreId ||
      row.session_id !== input.sessionId ||
      row.subject_id !== user ||
      row.request_digest !== hash(request))
  )
    throw new AgentError('command_conflict');
  return row;
}
function command(
  db: SqliteOperations,
  input: { expectedStoreId: string; commandId: string; sessionId: string },
  request: Json,
  user: string,
  receipt: Json,
  origin?: Row,
  accepted = false,
): Row {
  db.allocateSessionSequence(input.sessionId);
  const row = db.row('SELECT next_seq FROM session WHERE id=?', input.sessionId)!;
  db.run(
    'INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq,input_context_selection_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    input.commandId,
    input.sessionId,
    row.next_seq,
    (request as { kind: string }).kind,
    user,
    hash(request),
    canonicalJson(request),
    accepted ? 'accepted' : 'applied',
    canonicalJson(receipt),
    input.expectedStoreId,
    origin?.root_work_command_id ?? input.commandId,
    origin?.root_work_seq ?? row.next_seq,
    session(db, input.sessionId).context_selection_id,
  );
  db.event(
    input.sessionId,
    input.commandId,
    accepted ? 'context.command_accepted' : 'context.command_applied',
  );
  return db.row('SELECT * FROM command WHERE id=?', input.commandId)!;
}
export function pairBoundary(
  db: SqliteOperations,
  id: string,
  selection: ContextSelection,
  boundary: string,
): void {
  const a = filter(selection, 'assistant.seq'),
    t = filter(selection, 'tool.seq');
  if (
    db.row(
      `SELECT assistant.id FROM message assistant, json_each(json_extract(assistant.source_json,'$.toolCalls')) call WHERE assistant.session_id=? AND assistant.seq<=? AND ${a.sql} AND ${historyOnlyCompression('assistant')} AND ${unrolledModelStep('assistant')} AND assistant.role='assistant' AND NOT EXISTS(SELECT 1 FROM message tool WHERE tool.session_id=assistant.session_id AND tool.role='tool' AND ${unrolledModelStep('tool')} AND json_extract(tool.source_json,'$.toolCallId')=json_extract(call.value,'$.id') AND tool.seq>assistant.seq AND tool.seq<=? AND ${t.sql}) LIMIT 1`,
      id,
      boundary,
      ...a.args,
      boundary,
      ...t.args,
    )
  )
    throw new AgentError('context_boundary_unpaired');
  // Large original output stores calls in immutable Artifact segments. Its sealed
  // count must agree with exact persisted Tool result identities in this prefix.
  // Visit the selected messages and their source IDs before looking up executions.
  if (
    db.row(
      `SELECT assistant.id FROM message assistant
       WHERE assistant.session_id=? AND assistant.seq<=? AND ${a.sql}
         AND ${historyOnlyCompression('assistant')} AND ${unrolledModelStep('assistant')} AND assistant.role='assistant'
         AND COALESCE(json_extract(assistant.source_json,'$.modelOutput.toolCallCount'),0)>0
         AND json_extract(assistant.source_json,'$.modelOutput.toolCallCount')<>(
           SELECT COUNT(DISTINCT execution.call_id)
           FROM message tool
           CROSS JOIN json_each(json_extract(tool.source_json,'$.sourceIds')) source
           CROSS JOIN execution
           WHERE tool.session_id=assistant.session_id AND tool.role='tool' AND ${unrolledModelStep('tool')}
             AND tool.seq>assistant.seq AND tool.seq<=? AND ${t.sql}
             AND execution.id=source.value AND execution.kind='tool'
             AND json_extract(execution.decision_source_json,'$.modelExecutionId')
               =json_extract(assistant.source_json,'$.sourceIds[0]')
         ) LIMIT 1`,
      id,
      boundary,
      ...a.args,
      boundary,
      ...t.args,
    )
  )
    throw new AgentError('context_boundary_unpaired');
}
function originalRunSelection(
  db: SqliteOperations,
  input: Parameters<Store['readOriginalRunSelection']>[0],
) {
  const deny = (): never => {
    throw new AgentError('original_run_selection_unverifiable');
  };
  db.identity(input.expectedStoreId);
  const current = session(db, input.sessionId);
  if (subject(db, input.sessionId) !== input.subjectId)
    throw new AgentError('context_scope_denied');
  const run = db.row('SELECT * FROM run WHERE id=? AND session_id=?', input.runId, input.sessionId);
  const origin =
    run &&
    db.row(
      'SELECT * FROM command WHERE id=? AND session_id=?',
      run.origin_command_id!,
      input.sessionId,
    );
  if (
    !run ||
    !origin ||
    origin.subject_id !== input.subjectId ||
    origin.origin_store_id !== run.origin_store_id ||
    origin.input_context_selection_id !== run.context_selection_id ||
    !run.context_selection_id ||
    origin.request_digest !== hash(parse<Json>(origin.request_json))
  )
    deny();
  const upper = String(current.next_seq);
  decimal(upper);
  const creator = db.row(
    "SELECT * FROM command WHERE session_id=? AND kind='session.create' AND status='applied' ORDER BY seq LIMIT 1",
    input.sessionId,
  );
  const firstSelection = db.row(
    "SELECT * FROM command WHERE session_id=? AND kind='context.select' AND status='applied' ORDER BY seq LIMIT 1",
    input.sessionId,
  );
  let bytes = 0;
  const seen = new Set<string>();
  const load = (id: string, depth: number): ContextSelection => {
    if (depth > 64 || seen.has(id)) return deny();
    seen.add(id);
    const producing = db.rows(
      "SELECT * FROM command WHERE session_id=? AND status='applied' AND kind IN('context.select','session.create') AND json_extract(receipt_json,'$.selectionId')=? LIMIT 2",
      input.sessionId,
      id,
    );
    if (producing.length > 1) return deny();
    const raw = db.row('SELECT * FROM context_snapshot WHERE id=?', id);
    if (!raw) {
      if (producing.length) return deny();
      if (
        !creator ||
        parse<Record<string, Json>>(creator.receipt_json).selectionId !== undefined ||
        parse<Record<string, Json>>(creator.request_json).kind !== 'session.create' ||
        parse<Record<string, Json>>(creator.request_json).workspaceId !== current.workspace_id ||
        creator.subject_id !== input.subjectId ||
        creator.request_digest !== hash(parse<Json>(creator.request_json)) ||
        Object.keys(parse<Record<string, Json>>(creator.receipt_json)).sort().join(',') !==
          'sessionId' ||
        parse<Record<string, Json>>(creator.receipt_json).sessionId !== input.sessionId
      )
        return deny();
      const first = firstSelection;
      if (first) {
        if (
          parse<Record<string, Json>>(first.request_json).expectedContextSelectionId !== id ||
          (depth === 0 && BigInt(origin!.seq!) >= BigInt(first.seq!))
        )
          return deny();
      } else if (id !== current.context_selection_id) return deny();
      return {
        id,
        sessionId: input.sessionId,
        previousSelectionId: null,
        boundaryMessageId: null,
        boundarySeq: '0',
        tailFromSeq: '0',
        ranges: [],
      };
    }
    bytes += Buffer.byteLength(String(raw.request_json));
    if (
      bytes > 1024 * 1024 ||
      raw.session_id !== input.sessionId ||
      raw.kind !== 'selection' ||
      raw.selection_id !== id ||
      producing.length !== 1
    )
      return deny();
    const value = parse<ContextSelection>(raw.request_json);
    if (
      !value ||
      Object.keys(value).sort().join(',') !==
        'boundaryMessageId,boundarySeq,id,previousSelectionId,ranges,sessionId,tailFromSeq' ||
      value.id !== id ||
      value.sessionId !== input.sessionId ||
      !Array.isArray(value.ranges) ||
      value.ranges.length > 256 ||
      !(value.previousSelectionId === null || typeof value.previousSelectionId === 'string') ||
      !(value.boundaryMessageId === null || typeof value.boundaryMessageId === 'string')
    )
      return deny();
    for (const cursor of [value.boundarySeq, value.tailFromSeq])
      if (typeof cursor !== 'string' || decimal(cursor) > decimal(upper)) return deny();
    for (const range of value.ranges) {
      if (
        !range ||
        Object.keys(range).sort().join(',') !== 'afterSeq,throughSeq' ||
        typeof range.afterSeq !== 'string' ||
        typeof range.throughSeq !== 'string' ||
        decimal(range.afterSeq) >= decimal(range.throughSeq) ||
        decimal(range.throughSeq) > decimal(upper)
      )
        return deny();
    }
    const producer = producing[0]!;
    const request = parse<Record<string, Json>>(producer.request_json);
    const receipt = parse<Record<string, Json>>(producer.receipt_json);
    const edit =
      depth === 0 && origin?.kind === 'run.start'
        ? parse<{ edit?: MessageEdit }>(origin.request_json).edit
        : undefined;
    // An edit's selection is committed when its already-admitted input is applied.
    const producedByThisEdit =
      edit &&
      origin &&
      producer.kind === 'context.select' &&
      producer.id === editSelectionCommandId(String(origin.origin_store_id), String(origin.id)) &&
      BigInt(producer.seq!) === BigInt(origin.seq!) + 1n &&
      origin.input_context_selection_id === id &&
      BigInt(origin.seq!) === decimal(edit.expectedHighWaterSeq) + 1n &&
      request.expectedContextSelectionId === edit.expectedContextSelectionId &&
      canonicalJson(request.boundary ?? null) ===
        canonicalJson({ messageId: edit.messageId, seq: edit.seq, before: true });
    if (
      producer.subject_id !== input.subjectId ||
      producer.request_digest !== hash(request) ||
      request.kind !== producer.kind ||
      decimal(String(producer.seq)) > decimal(upper) ||
      (BigInt(producer.seq!) >= BigInt(origin!.seq!) && !producedByThisEdit)
    )
      return deny();
    if (producer.kind === 'context.select') {
      if (
        Object.keys(receipt).sort().join(',') !== 'outcome,selectionId' ||
        receipt.outcome !== 'context_selected' ||
        Object.keys(request).sort().join(',') !== 'boundary,expectedContextSelectionId,kind' ||
        request.expectedContextSelectionId !== value.previousSelectionId ||
        value.tailFromSeq !== String(BigInt(producer.seq!) - 1n)
      )
        return deny();
      const parent = load(value.previousSelectionId!, depth + 1);
      const boundary = request.boundary as { messageId: string; seq: string; before?: true } | null;
      if (
        boundary === null
          ? value.boundaryMessageId !== null || value.boundarySeq !== '0'
          : !boundary ||
            Object.keys(boundary).sort().join(',') !==
              (boundary.before === true ? 'before,messageId,seq' : 'messageId,seq') ||
            boundary.messageId !== value.boundaryMessageId ||
            String(decimal(boundary.seq) - (boundary.before === true ? 1n : 0n)) !==
              value.boundarySeq
      )
        return deny();
      if (
        boundary &&
        (!has(parent, boundary.seq) ||
          !db.row(
            "SELECT id FROM message WHERE id=? AND session_id=? AND seq=? AND status='complete'",
            boundary.messageId,
            input.sessionId,
            BigInt(boundary.seq),
          ))
      )
        return deny();
      const ranges = parent.ranges
        .map((range) => ({
          afterSeq: range.afterSeq,
          throughSeq: String(
            BigInt(range.throughSeq) > BigInt(value.boundarySeq)
              ? BigInt(value.boundarySeq)
              : BigInt(range.throughSeq),
          ),
        }))
        .filter((range) => BigInt(range.afterSeq) < BigInt(range.throughSeq));
      if (BigInt(value.boundarySeq) > BigInt(parent.tailFromSeq))
        ranges.push({ afterSeq: parent.tailFromSeq, throughSeq: value.boundarySeq });
      if (canonicalJson(ranges) !== canonicalJson(value.ranges)) return deny();
    } else {
      const keys = Object.keys(receipt);
      if (
        keys.some(
          (key) =>
            ![
              'sessionId',
              'selectionId',
              'sourceSessionId',
              'sourceSelectionId',
              'sourceUpperSeq',
              'settings',
              'omittedExtensionState',
              'namespaceReport',
            ].includes(key),
        ) ||
        receipt.sessionId !== input.sessionId ||
        typeof receipt.sourceSessionId !== 'string' ||
        typeof receipt.sourceSelectionId !== 'string' ||
        typeof receipt.omittedExtensionState !== 'boolean' ||
        value.previousSelectionId !== null ||
        value.boundaryMessageId !== null ||
        receipt.sourceUpperSeq !== value.boundarySeq ||
        value.tailFromSeq !== value.boundarySeq ||
        canonicalJson(value.ranges) !==
          canonicalJson(
            BigInt(value.boundarySeq) > 0n
              ? [{ afterSeq: '0', throughSeq: value.boundarySeq }]
              : [],
          )
      )
        return deny();
      const sourceSession = db.row(
        'SELECT * FROM session WHERE id=?',
        String(receipt.sourceSessionId),
      );
      if (
        !sourceSession ||
        sourceSession.workspace_id !== current.workspace_id ||
        sourceSession.parent_id !== null ||
        subject(db, String(sourceSession.id)) !== input.subjectId ||
        decimal(String(receipt.sourceUpperSeq)) > decimal(String(sourceSession.next_seq))
      )
        return deny();
      const fork = request.fork as Record<string, Json> | null;
      // Modern Forks also persist the initial model and permission settings.
      // These are metadata, not a substitute for the original selection proof.
      if (
        Object.keys(request).sort().join(',') !== 'fork,kind,title' ||
        !fork ||
        !validForkDesktop(fork.desktop) ||
        Object.keys(fork).sort().join(',') !==
          (fork.desktop === undefined
            ? 'boundary,expectedContextSelectionId,sourceSessionId'
            : 'boundary,desktop,expectedContextSelectionId,sourceSessionId') ||
        fork.sourceSessionId !== receipt.sourceSessionId ||
        fork.expectedContextSelectionId !== receipt.sourceSelectionId
      )
        return deny();
      const settings = receipt.settings as Record<string, Json> | undefined;
      if (settings !== undefined) {
        const desktop = fork.desktop;
        if (
          !settings ||
          typeof settings !== 'object' ||
          Array.isArray(settings) ||
          Object.keys(settings).some(
            (key) =>
              !['mode', 'modeSource', 'modeSourceRevision', 'modelId', 'reasoningEffort'].includes(
                key,
              ),
          ) ||
          typeof settings.mode !== 'string' ||
          !['accept_edits', 'auto', 'full'].includes(settings.mode) ||
          typeof settings.modeSource !== 'string' ||
          !['session', 'default', 'product'].includes(settings.modeSource) ||
          typeof settings.modeSourceRevision !== 'string' ||
          !/^(0|[1-9][0-9]*)$/.test(settings.modeSourceRevision) ||
          settings.modelId !== desktop?.model?.modelId ||
          settings.reasoningEffort !== desktop?.model?.reasoningEffort
        )
          return deny();
      } else if (fork.desktop !== undefined) return deny();
    }
    return value;
  };
  const selection = load(String(run!.context_selection_id), 0);
  return { selection, highWaterSeq: upper };
}

function pendingJobPage(
  db: SqliteOperations,
  input: Omit<Parameters<Store['listPendingJobResults']>[0], 'expectedStoreId'>,
  snapshotCursor: string,
) {
  const after = input.afterCursor ?? '0',
    upper = input.upperCursor ?? snapshotCursor;
  decimal(after);
  decimal(upper);
  if (BigInt(upper) > BigInt(snapshotCursor) || BigInt(after) > BigInt(upper))
    throw new AgentError('cursor_ahead');
  const limit = input.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new AgentError('invalid_context_cursor');
  const rows = db.rows(
    `SELECT e.id,e.result_revision,e.origin_store_id,e.context_selection_id,e.completed_cursor AS cursor FROM execution e WHERE e.kind='job' AND e.after_turn_json IS NULL AND e.delivery='pending' AND e.delivery_target_session_id=? AND e.state IN ('succeeded','failed','cancelled','outcome_unknown') AND e.completed_cursor>? AND e.completed_cursor<=? ORDER BY e.completed_cursor LIMIT ?`,
    input.sessionId,
    after,
    upper,
    limit + 1,
  );
  const page = rows.slice(0, limit);
  return {
    jobs: page.map((row) => ({
      executionId: String(row.id),
      resultRevision: String(row.result_revision),
      originStoreId: String(row.origin_store_id),
      contextSelectionId: String(row.context_selection_id),
      completedCursor: String(row.cursor),
    })),
    nextAfterCursor: rows.length > limit ? String(page[page.length - 1]!.cursor) : null,
    highWaterCursor: upper,
    snapshotCursor,
  };
}

function pendingRunJobResults(db: SqliteOperations, sessionId: string, snapshotCursor: string) {
  return {
    contextSelectionId: String(session(db, sessionId).context_selection_id),
    page: pendingJobPage(db, { sessionId, limit: 100 }, snapshotCursor),
  };
}

export function callContextSelection(
  db: SqliteOperations,
  method: string,
  args: unknown[],
  inTransaction = false,
): unknown {
  if (method === 'readOriginalRunSelection') {
    db.db.run('BEGIN');
    try {
      const result = originalRunSelection(
        db,
        args[0] as Parameters<Store['readOriginalRunSelection']>[0],
      );
      db.db.run('COMMIT');
      return result;
    } catch (error) {
      return db.rollback(error);
    }
  }
  if (method === 'listPendingJobResults') {
    const input = args[0] as Parameters<Store['listPendingJobResults']>[0];
    return db.db.transaction(() => {
      db.identity(input.expectedStoreId);
      session(db, input.sessionId);
      return pendingJobPage(db, input, db.metadata().lastChangeCursor);
    })();
  }
  if (method === 'readPendingRunIntake') {
    const { expectedStoreId, sessionId, owner, runId } = args[0] as Parameters<
      Store['readPendingRunIntake']
    >[0];
    return db.db.transaction((): PendingRunIntake => {
      const inputs = readPendingInputQueue(db, {
        expectedStoreId,
        sessionId,
        owner,
        targetRunId: runId,
        kind: 'input.steer',
        limit: 50,
      });
      return {
        inputs,
        jobResults: pendingRunJobResults(db, sessionId, inputs.snapshotCursor),
      };
    })();
  }
  if (method === 'refreshPendingRunJobResults') {
    const { expectedStoreId, sessionId, prefetchCursor } = args[0] as Parameters<
      Store['refreshPendingRunJobResults']
    >[0];
    return db.db.transaction(() => {
      db.identity(expectedStoreId);
      const snapshotCursor = db.metadata().lastChangeCursor;
      return snapshotCursor === prefetchCursor
        ? null
        : pendingRunJobResults(db, sessionId, snapshotCursor);
    })();
  }
  if (method === 'readCoveredShellReceipts') {
    const i = args[0] as Parameters<Store['readCoveredShellReceipts']>[0];
    return db.db.transaction(() => {
      db.identity(i.expectedStoreId);
      const current = session(db, i.sessionId);
      if (
        current.context_selection_id !== i.selectionId ||
        subject(db, i.sessionId) !== i.subjectId
      )
        throw new AgentError('context_scope_denied');
      const checkpoint = activeCompression(
        db,
        i.sessionId,
        i.selectionId,
        String(current.next_seq),
      );
      if (
        !checkpoint ||
        checkpoint.id !== i.compressionId ||
        checkpoint.originSessionId !== i.sessionId ||
        checkpoint.originStoreId !== i.expectedStoreId
      )
        return [];
      const selection = filter(selected(db, current), 'm.seq');
      // A produced output watermark proves no delivery. Look only for the
      // selected call/result pair and an actual successful model input naming it.
      return ['shell.execute', 'shell.read'].flatMap((tool) => {
        const row = db.row(
          `SELECT e.*,CAST(m.seq AS TEXT) AS receipt_seq FROM message m
           JOIN execution e ON e.id=json_extract(m.source_json,'$.sourceIds[0]')
              AND e.session_id=m.session_id AND e.run_id=m.run_id
           JOIN execution job ON job.id=? AND job.kind='job' AND job.adapter_id='shell.command'
              AND job.session_id=e.session_id AND job.origin_store_id=e.origin_store_id
              AND (e.adapter_id='shell.read' OR job.parent_execution_id=e.id)
              AND json_extract(e.result_json,'$.details.ref.executionId')=job.id
           WHERE m.session_id=? AND m.role='tool' AND m.status='complete' AND m.fork_source_message_id IS NULL
             AND e.origin_store_id=? AND e.kind='tool' AND e.adapter_id=? AND e.definition_version='1'
             AND e.dispatched=1 AND e.state='succeeded' AND e.cancel_requested=0
             AND json_extract(m.source_json,'$.sourceIds')=json_array(e.id)
             AND json_extract(m.source_json,'$.toolCallId')=e.call_id
             AND ${unrolledModelStep('m')} AND m.seq<=? AND ${selection.sql}
             AND EXISTS(SELECT 1 FROM execution model
                WHERE model.session_id=e.session_id AND model.origin_store_id=e.origin_store_id
                AND model.kind='model' AND model.dispatched=1 AND model.state='succeeded'
                AND model.completed_cursor>e.completed_cursor
                AND json_extract(model.decision_source_json,'$.kind')='model_request'
                AND e.id IN (SELECT value FROM json_each(model.decision_source_json,'$.sourceIds')))
           ORDER BY m.seq DESC LIMIT 1`,
          i.operationId,
          i.sessionId,
          i.expectedStoreId,
          tool,
          decimal(checkpoint.coveredThroughSeq),
          ...selection.args,
        );
        return row ? [{ execution: db.execution(row), seq: String(row.receipt_seq) }] : [];
      });
    })();
  }
  if (method === 'readRunSkillReceipts') {
    const input = args[0] as Parameters<Store['readRunSkillReceipts']>[0];
    return db.db.transaction(() => {
      db.identity(input.expectedStoreId);
      const current = session(db, input.sessionId);
      if (current.context_selection_id !== input.selectionId)
        throw new AgentError('context_selection_changed');
      if (subject(db, input.sessionId) !== input.subjectId)
        throw new AgentError('context_scope_denied');
      const upper = decimal(input.upperSeq ?? String(current.next_seq));
      const after = decimal(input.afterSeq ?? '0');
      if (upper > BigInt(current.next_seq!) || after > upper) throw new AgentError('cursor_ahead');
      const messages = filter(selected(db, current), 'm.seq');
      return db
        .rows(
          `SELECT m.id AS receipt_message_id, m.seq AS receipt_seq, e.id AS execution_id,
                  json_extract(e.decision_source_json,'$.executionRoot') AS execution_root,
                  json_extract(e.intent_json,'$.id') AS skill_id,
                  CASE WHEN e.adapter_id='skills.resource' THEN json_extract(e.intent_json,'$.path') END AS resource_path,
                  json_extract(e.result_json,'$.details.version') AS version,
                  json_extract(e.result_json,'$.details.sourceId') AS source_id,
                  json_extract(e.result_json,'$.details.catalogueDigest') AS catalogue_digest,
                  json_type(e.result_json,'$.details.alreadyLoaded')='true' AS already_loaded,
                  CASE WHEN model.id IS NOT NULL THEN json_extract(e.result_json,'$.details.verifiedModelContentDigest') END AS verified_model_content_digest
           FROM message m JOIN execution e ON e.id=json_extract(m.source_json,'$.sourceIds[0]')
           JOIN run r ON r.id=m.run_id AND r.session_id=m.session_id
           LEFT JOIN execution model ON model.id=json_extract(e.decision_source_json,'$.modelExecutionId')
             AND model.kind='model' AND model.state='succeeded' AND model.dispatched=1
             AND model.run_id=e.run_id AND model.session_id=e.session_id AND model.origin_store_id=e.origin_store_id
             AND model.root_work_command_id=e.root_work_command_id AND model.root_work_seq=e.root_work_seq
             AND model.step_id=e.step_id
           WHERE m.session_id=? AND m.run_id=? AND r.origin_store_id=? AND r.context_selection_id=?
             AND e.session_id=m.session_id AND e.run_id=m.run_id AND e.origin_store_id=r.origin_store_id
             AND e.root_work_command_id=r.root_work_command_id AND e.root_work_seq=r.root_work_seq
             AND (e.context_selection_id IS NULL OR e.context_selection_id=r.context_selection_id)
             AND e.kind='tool' AND m.role='tool' AND m.status='complete'
             AND json_array_length(m.source_json,'$.sourceIds')=1
             AND json_extract(m.source_json,'$.toolCallId')=e.call_id
             AND e.adapter_id IN ('skills.load','skills.resource') AND e.dispatched=1
             AND e.state='succeeded' AND json_extract(e.result_json,'$.outcome')='succeeded'
             AND json_type(e.intent_json,'$.id')='text'
             AND (e.adapter_id='skills.load' OR json_type(e.intent_json,'$.path')='text')
             AND json_type(e.result_json,'$.details.version')='text'
             AND json_type(e.result_json,'$.details.sourceId')='text'
             AND COALESCE(json_type(e.decision_source_json,'$.executionRoot'),'null') IN ('object','null')
             AND CASE WHEN json_type(e.decision_source_json,'$.modelExecutionId')='text' THEN
               (SELECT CASE WHEN COUNT(*)=1 THEN MAX(binding.value ->> '$.extensionId') END
                FROM json_each(model.decision_source_json,'$.toolBindings') binding
                WHERE binding.type='object' AND binding.value ->> '$.id'=e.adapter_id
                  AND binding.value ->> '$.version'=e.definition_version)='builtin.skills'
             ELSE
               EXISTS (SELECT 1 FROM json_each(r.config_json,'$.tools') tool
                 WHERE tool.type='object' AND tool.value ->> '$.id'=e.adapter_id
                   AND tool.value ->> '$.version'=e.definition_version
                   AND tool.value ->> '$.extensionId'='builtin.skills')
               AND EXISTS (SELECT 1 FROM json_each(r.config_json,'$.extensions') extension
                 WHERE extension.type='object' AND extension.value ->> '$.id'='builtin.skills')
             END
             AND m.seq>? AND m.seq<=? AND ${messages.sql}
           ORDER BY m.seq`,
          input.sessionId,
          input.runId,
          input.expectedStoreId,
          input.selectionId,
          after,
          upper,
          ...messages.args,
        )
        .map((row) => ({
          messageId: String(row.receipt_message_id),
          seq: String(row.receipt_seq),
          executionId: String(row.execution_id),
          executionRoot: row.execution_root === null ? null : parse<Json>(row.execution_root),
          skillId: String(row.skill_id),
          ...(typeof row.resource_path === 'string' ? { path: row.resource_path } : {}),
          version: String(row.version),
          recordedSourceId: String(row.source_id),
          ...(typeof row.catalogue_digest === 'string'
            ? { catalogueDigest: row.catalogue_digest }
            : {}),
          alreadyLoaded: Boolean(row.already_loaded),
          ...(typeof row.verified_model_content_digest === 'string'
            ? { verifiedModelContentDigest: row.verified_model_content_digest }
            : {}),
        }));
    })();
  }
  if (method === 'readSelectedToolLocators') {
    const i = args[0] as Parameters<Store['readSelectedToolLocators']>[0];
    return db.db.transaction(() => {
      db.identity(i.expectedStoreId);
      const current = session(db, i.sessionId);
      if (
        subject(db, i.sessionId) !== i.subjectId ||
        current.context_selection_id !== i.selectionId
      )
        throw new AgentError('context_scope_denied');
      const hi = decimal(i.hi),
        lo = decimal(i.lo);
      if (lo < 1n || lo > hi || hi - lo >= 16n || hi > BigInt(current.next_seq!))
        throw new AgentError('invalid_context_cursor');
      const mf = filter(selected(db, current), 'seq');
      return db
        .rows(
          `SELECT id,seq FROM message WHERE session_id=? AND seq>=? AND seq<=? AND role='tool' AND status='complete' AND ${modelStepContext()} AND ${mf.sql} ORDER BY seq DESC LIMIT 16`,
          i.sessionId,
          lo,
          hi,
          ...mf.args,
        )
        .map((r) => ({ id: String(r.id), seq: String(r.seq) }));
    })();
  }
  if (['getSelectedContext', 'getExpandedContext', 'getModelContext'].includes(method)) {
    return runReadPlan(readContext(db, method, args));
  }
  const mutate = () => {
    const input = args[0] as Parameters<Store['selectContext']>[0] & {
      boundary: Parameters<Store['forkSession']>[0]['boundary'];
      editCommandId?: string;
    } & Parameters<Store['consumeJobResult']>[0] &
      Parameters<Store['includeResult']>[0];
    db.identity(input.expectedStoreId);
    const current = session(db, input.sessionId, method !== 'consumeJobResult');
    const user = subject(db, input.sessionId);
    const explicit = method !== 'consumeJobResult';
    if (explicit && input.subjectId !== user) throw new AgentError('permission_denied');
    const expected =
      method === 'consumeJobResult' ? input.contextSelectionId : input.expectedContextSelectionId;
    const request: Json =
      method === 'selectContext'
        ? { kind: 'context.select', expectedContextSelectionId: expected, boundary: input.boundary }
        : method === 'consumeJobResult'
          ? {
              kind: 'job_result.consume',
              contextSelectionId: expected,
              executionId: input.executionId,
              resultRevision: input.resultRevision,
              targetRunId: input.targetRunId ?? null,
              requiredRef: null,
              requiredDiagnostic: false,
            }
          : {
              kind: 'result.include',
              expectedContextSelectionId: expected,
              executionId: input.executionId,
              resultRevision: input.resultRevision,
              targetRunId: input.targetRunId ?? null,
            };
    const existing = prior(db, input, request, user);
    if (existing) {
      const receipt = parse<{ selectionId?: string; sourceId?: string }>(existing.receipt_json);
      if (method === 'selectContext') {
        const stored = db.row(
          "SELECT request_json FROM context_snapshot WHERE id=? AND kind='selection'",
          receipt.selectionId!,
        );
        if (!stored) throw new AgentError('context_receipt_invalid');
        return { command: db.command(existing), selection: parse(stored.request_json) };
      }
      const stored = db.row(
        "SELECT * FROM context_snapshot WHERE id=? AND kind='result_ref'",
        receipt.sourceId!,
      );
      if (!stored) throw new AgentError('context_receipt_invalid');
      return { command: db.command(existing), source: source(db, stored) };
    }
    if (expected !== current.context_selection_id)
      throw new AgentError(
        method === 'consumeJobResult' ? 'context_rewound' : 'context_selection_changed',
      );
    const selection = selected(db, current);
    if (method === 'selectContext') {
      const editing = input.boundary?.before === true;
      assertContextIdle(
        db,
        input.sessionId,
        editing ? { commandId: input.editCommandId } : undefined,
      );
      const upper = resolveHistoryCut(db, current, selection, input.boundary);
      const boundary = String(upper);
      const ranges = selection.ranges
        .map((range) => ({
          afterSeq: range.afterSeq,
          throughSeq: String(
            BigInt(range.throughSeq) > BigInt(boundary)
              ? BigInt(boundary)
              : BigInt(range.throughSeq),
          ),
        }))
        .filter((range) => BigInt(range.afterSeq) < BigInt(range.throughSeq));
      if (BigInt(boundary) > BigInt(selection.tailFromSeq))
        ranges.push({ afterSeq: selection.tailFromSeq, throughSeq: boundary });
      if (ranges.length > 256) throw new AgentError('context_selection_too_complex');
      const next: ContextSelection = {
        id: randomUUID(),
        sessionId: input.sessionId,
        previousSelectionId: selection.id,
        boundaryMessageId: input.boundary?.messageId ?? null,
        boundarySeq: boundary,
        tailFromSeq: String(current.next_seq),
        ranges,
      };
      retireReconciliationForRewind(db, input);
      db.run(
        "INSERT INTO context_snapshot(id,session_id,selection_id,sources_json,request_json,kind) VALUES(?,?,?,'[]',?,'selection')",
        next.id,
        input.sessionId,
        next.id,
        canonicalJson(next as unknown as Json),
      );
      if (editing) {
        const point = compressionAtHistoryCut(db, current, selection, user, upper);
        if (point) {
          const copy = projectCompressionAtSelection(point, input.sessionId, next.id);
          db.run(
            "INSERT INTO context_snapshot(id,session_id,selection_id,sources_json,request_json,kind,seq) VALUES(?,?,?,'[]',?,'compression',?)",
            copy.id,
            input.sessionId,
            next.id,
            canonicalJson(copy as unknown as Json),
            BigInt(copy.publishedSeq),
          );
        }
      }
      db.run('UPDATE session SET context_selection_id=? WHERE id=?', next.id, input.sessionId);
      db.run(
        "UPDATE execution SET delivery='suppressed',delivery_reason='context_rewound' WHERE delivery_target_session_id=? AND delivery='pending'",
        input.sessionId,
      );
      db.run(
        "UPDATE command SET status='rejected',cancelled=1,receipt_json=CASE WHEN kind='job.report' THEN json_object('outcome','suppressed','reason','context_rewound') ELSE ? END WHERE session_id IN(SELECT id FROM session WHERE root_id=?) AND status='accepted' AND id IS NOT ?",
        canonicalJson({ outcome: 'context_rewound' }),
        input.sessionId,
        input.editCommandId ?? null,
      );
      const saved = command(db, input, request, user, {
        selectionId: next.id,
        outcome: 'context_selected',
      });
      db.event(input.sessionId, next.id, 'context.selected');
      return { command: db.command(saved), selection: next };
    }
    const revision = decimal(input.resultRevision);
    if (revision === 0n) throw new AgentError('result_revision_conflict');
    const execution = db.row(
      'SELECT e.*,c.subject_id FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE e.id=?',
      input.executionId,
    );
    if (
      !execution ||
      execution.subject_id !== user ||
      (execution.delivery_target_session_id ?? execution.session_id) !== input.sessionId
    )
      throw new AgentError('context_result_scope_denied');
    if (
      String(execution.result_revision) !== input.resultRevision ||
      !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(String(execution.state))
    )
      throw new AgentError('result_revision_conflict');
    const reportConsumption = method === 'consumeJobResult' && execution.after_turn_json !== null;
    let agentCompletion: ResultContextSource['agentCompletion'];
    let agentSummaryScope: ResultContextSource['agentSummaryScope'];
    let cancelledChildReport = false;
    if (reportConsumption) {
      const reportRun =
        input.targetRunId &&
        db.row('SELECT * FROM run WHERE id=? AND session_id=?', input.targetRunId, input.sessionId);
      const report =
        reportRun &&
        db.row(
          "SELECT * FROM command WHERE session_id=? AND kind ='job.report' AND status='applied' AND json_extract(request_json,'$.executionId')=? AND json_extract(request_json,'$.resultRevision')=? AND json_extract(receipt_json,'$.runId')=?",
          input.sessionId,
          input.executionId,
          input.resultRevision,
          input.targetRunId!,
        );
      if (
        !report ||
        !reportRun ||
        report.subject_id !== user ||
        report.origin_store_id !== input.expectedStoreId ||
        report.root_work_command_id !== execution.root_work_command_id ||
        String(report.root_work_seq) !== String(execution.root_work_seq) ||
        reportRun.origin_store_id !== input.expectedStoreId ||
        reportRun.context_selection_id !== execution.context_selection_id ||
        (parse<Record<string, Json>>(execution.after_turn_json).kind !== 'agent_completion' &&
          (reportRun.root_work_command_id !== execution.root_work_command_id ||
            String(reportRun.root_work_seq) !== String(execution.root_work_seq)))
      )
        throw new AgentError('result_not_pending');
      const receipt = parse<{
        mode?: string;
        reportCancellation?: boolean;
        agentCompletion?: ResultContextSource['agentCompletion'];
        agentSummaryScope?: ResultContextSource['agentSummaryScope'];
      }>(report.receipt_json);
      cancelledChildReport = receipt.reportCancellation === true && execution.state === 'cancelled';
      if (receipt.agentSummaryScope) {
        if (
          receipt.agentSummaryScope.dispatchRunId !==
            parse<Record<string, Json>>(report.request_json).parentRunId ||
          receipt.agentSummaryScope.dispatchRunId !==
            parse<Record<string, Json>>(execution.after_turn_json).parentRunId
        )
          throw new AgentError('context_source_unverifiable');
        agentSummaryScope = receipt.agentSummaryScope;
      }
      if (receipt.agentCompletion) {
        const { dispatchRunId, remaining } = receipt.agentCompletion;
        if (
          receipt.mode !== 'idle_new_turn' ||
          reportRun.origin_command_id !== report.id ||
          typeof dispatchRunId !== 'string' ||
          dispatchRunId !== parse<Record<string, Json>>(execution.after_turn_json).parentRunId ||
          dispatchRunId !== parse<Record<string, Json>>(report.request_json).parentRunId ||
          !Number.isSafeInteger(remaining) ||
          remaining < 0
        )
          throw new AgentError('context_source_unverifiable');
        agentCompletion = receipt.agentCompletion;
      }
    }
    const active = db.row('SELECT * FROM run WHERE session_id=? AND is_active=1', input.sessionId);
    if (method === 'includeResult') {
      if (active) {
        if (input.targetRunId !== active.id) throw new AgentError('input_target_changed');
        const origin = db.row(
          'SELECT subject_id,cancelled FROM command WHERE id=?',
          active.origin_command_id!,
        );
        if (active.origin_store_id !== input.expectedStoreId || origin?.subject_id !== user)
          throw new AgentError('operation_unverifiable');
        if (
          active.cancel_requested ||
          origin.cancelled ||
          BigInt(active.root_work_seq!) <= BigInt(current.stop_boundary!)
        )
          throw new AgentError('input_target_stopped');
      } else if (input.targetRunId !== undefined) throw new AgentError('input_target_stopped');
    } else {
      db.owner(input.owner, input.sessionId);
      if (active) {
        if (input.targetRunId !== active.id) throw new AgentError('input_target_changed');
        db.active(input.owner, String(active.origin_command_id), String(active.id));
      } else if (input.targetRunId !== undefined) throw new AgentError('input_target_stopped');
      if (execution.origin_store_id !== input.expectedStoreId)
        throw new AgentError('operation_unverifiable');
      if (execution.context_selection_id !== expected) throw new AgentError('context_rewound');
      if (execution.kind !== 'job' || execution.delivery !== 'pending')
        throw new AgentError('result_not_pending');
      if (
        (execution.cancel_requested && !cancelledChildReport) ||
        BigInt(execution.root_work_seq!) <= BigInt(current.stop_boundary!)
      )
        throw new AgentError('result_delivery_cancelled');
      if (!reportConsumption) db.active(input.owner, String(execution.origin_command_id));
    }
    const sf = filter(selection, 'seq');
    let existingSource = db.row(
      `SELECT * FROM context_snapshot WHERE session_id=? AND kind='result_ref' AND execution_id=? AND result_revision=? AND COALESCE(json_extract(request_json,'$.diagnostic'),0)=? AND ${sf.sql} ORDER BY seq LIMIT 1`,
      input.sessionId,
      input.executionId,
      input.resultRevision,
      0,
      ...sf.args,
    );
    if (!existingSource) {
      db.allocateSessionSequence(input.sessionId);
      const seq = db.row('SELECT next_seq FROM session WHERE id=?', input.sessionId)!.next_seq;
      const id = `result-${hash([input.sessionId, selection.id, input.executionId, input.resultRevision, false])}`;
      db.run(
        "INSERT INTO context_snapshot(id,session_id,selection_id,sources_json,request_json,kind,seq,execution_id,result_revision,inclusion,origin_store_id,subject_id) VALUES(?,?,?,'[]',?,'result_ref',?,?,?,?,?,?)",
        id,
        input.sessionId,
        selection.id,
        canonicalJson({
          targetRunId: input.targetRunId ?? null,
          pendingInput: method === 'includeResult' && Boolean(active),
          statusOnly: false,
          diagnostic: false,
          ...(agentCompletion ? { agentCompletion } : {}),
          ...(agentSummaryScope ? { agentSummaryScope } : {}),
        }),
        seq,
        input.executionId,
        input.resultRevision,
        method === 'includeResult' ? 'explicit' : 'automatic',
        execution.origin_store_id,
        user,
      );
      existingSource = db.row('SELECT * FROM context_snapshot WHERE id=?', id)!;
      db.event(input.sessionId, id, 'context.result_included');
    }
    if (method === 'consumeJobResult')
      db.run(
        "UPDATE execution SET delivery='consumed',delivery_reason=NULL WHERE id=?",
        input.executionId,
      );
    const saved = command(
      db,
      input,
      request,
      user,
      {
        sourceId: String(existingSource.id),
        executionId: input.executionId,
        resultRevision: input.resultRevision,
        outcome: method === 'includeResult' ? 'result_included' : 'result_consumed',
      },
      method === 'consumeJobResult' ? execution : (active ?? undefined),
      method === 'includeResult' && Boolean(active),
    );
    if (method === 'includeResult' && active) {
      db.run(
        "UPDATE command SET status='accepted',input_target_run_id=?,receipt_json=? WHERE id=?",
        active.id!,
        canonicalJson({
          sourceId: String(existingSource.id),
          executionId: input.executionId,
          resultRevision: input.resultRevision,
          runId: String(active.id),
          outcome: 'result_queued',
        }),
        saved.id!,
      );
      db.event(input.sessionId, String(saved.id), 'command.accepted');
    }
    return {
      command: db.command(db.row('SELECT * FROM command WHERE id=?', saved.id!)!),
      source: source(db, existingSource),
    };
  };
  return inTransaction ? mutate() : db.tx(mutate);
}

function* readContext(db: SqliteOperations, method: string, args: unknown[]): ReadPlan<unknown> {
  const input = args[0] as Parameters<Store['getModelContext']>[0];
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const current = session(db, input.sessionId);
    const replay = method === 'getModelContext' ? input.replayTurnContext : undefined;
    if (replay) {
      if (
        input.expectedStoreId !== replay.expectedStoreId ||
        input.sessionId !== replay.sessionId ||
        input.contextSelectionId !== replay.contextSelectionId ||
        input.upperSeq !== replay.highWaterSeq
      )
        throw new AgentError('context_estimate_unavailable');
      assertTurnContextReplay(db, replay);
    }
    if (
      !replay &&
      input.contextSelectionId !== undefined &&
      input.contextSelectionId !== current.context_selection_id
    )
      throw new AgentError('context_selection_changed');
    const selection = selected(
      db,
      replay ? { ...current, context_selection_id: replay.contextSelectionId } : current,
    );
    const after = input.afterSeq ?? '0';
    const upper = input.upperSeq ?? String(current.next_seq);
    decimal(upper);
    decimal(after);
    if (BigInt(upper) > BigInt(current.next_seq!) || BigInt(after) > BigInt(upper))
      throw new AgentError('cursor_ahead');
    if (BigInt(after) > BigInt(current.next_seq!)) throw new AgentError('cursor_ahead');
    const messageLimit = input.messageLimit ?? 50,
      sourceLimit = input.sourceLimit ?? 50,
      byteLimit = input.byteLimit ?? 1024 * 1024;
    if (
      !Number.isSafeInteger(messageLimit) ||
      messageLimit < 1 ||
      messageLimit > 200 ||
      !Number.isSafeInteger(sourceLimit) ||
      sourceLimit < 1 ||
      sourceLimit > 100 ||
      !Number.isSafeInteger(byteLimit) ||
      byteLimit < 1024 ||
      byteLimit > 8 * 1024 * 1024 ||
      (input.afterSourceId?.length ?? 0) > 128
    )
      throw new AgentError('invalid_context_cursor');
    let compression =
      method === 'getExpandedContext'
        ? undefined
        : activeCompression(db, input.sessionId, selection.id, upper);
    if (
      method === 'getSelectedContext' &&
      !compression &&
      BigInt(upper) < BigInt(selection.boundarySeq)
    ) {
      const point = compressionAtHistoryCut(
        db,
        current,
        selection,
        subject(db, input.sessionId),
        BigInt(upper),
      );
      if (point) compression = projectCompressionAtSelection(point, input.sessionId, selection.id);
    }
    const mf = filter(selection, 'seq'),
      sf = filter(selection, 'seq');
    if (method === 'getExpandedContext') {
      const unsupported = db.row(
        `SELECT message.fork_source_message_id FROM message WHERE message.session_id=? AND message.seq>? AND message.seq<=? AND message.status='complete' AND ${mf.sql} AND ${historyOnlyCompression()} AND ${modelStepContext()} AND message.seq>${compression ? BigInt(compression.coveredThroughSeq) : 0n} AND (NOT EXISTS(SELECT 1 FROM message_part part WHERE part.message_id=message.id AND part.ordinal=0) OR EXISTS(SELECT 1 FROM message_part part WHERE part.message_id=message.id AND (part.kind<>'text' OR part.content_version<>1 OR part.ordinal<>0))) LIMIT 1`,
        input.sessionId,
        after,
        upper,
        ...mf.args,
      );
      if (unsupported)
        throw new AgentError(
          unsupported.fork_source_message_id
            ? 'fork_content_unsupported'
            : 'context_content_unsupported',
        );
    }
    const covered = compression ? BigInt(compression.coveredThroughSeq) : 0n;
    const modelContext = method === 'getModelContext';
    const identifyInputs = modelContext || method === 'getExpandedContext';
    const retainedRuns =
      modelContext &&
      (input.boundRetainedInputs || compression?.inputHighWaterSeq !== undefined) &&
      input.retainedInputRunIds !== undefined
        ? new Set(input.retainedInputRunIds)
        : undefined;
    const restrictedCoverage = retainedRuns && compression?.inputHighWaterSeq !== undefined;
    const coveredInputs = restrictedCoverage
      ? `role='user' AND (
            run_id IN (SELECT value FROM json_each(?)) OR EXISTS (
              SELECT 1 FROM run r WHERE r.id=message.run_id AND r.session_id=message.session_id
                AND r.origin_store_id=? AND r.is_active=0
                AND r.status IN ('interrupted','cancelled','failed')
            )
          )`
      : "role='user'";
    const modelContentCheck = modelContext
      ? `, (NOT EXISTS(SELECT 1 FROM message_part p WHERE p.message_id=message.id AND p.ordinal=0)
            OR EXISTS(SELECT 1 FROM message_part p WHERE p.message_id=message.id AND (p.kind<>'text' OR p.content_version<>1 OR p.ordinal<>0))) AS unsupported_content`
      : '';
    const inputsOnly = modelContext && input.workingInputsOnly;
    const messageRows = yield* db.batch(
      `SELECT message.*${modelContentCheck}, CASE WHEN json_extract(message.source_json,'$.modelStepRollback.version')=1 THEN json_extract(message.source_json,'$.modelStepRollback.summary') END AS model_step_summary FROM message WHERE session_id=? ${inputsOnly ? "AND role='user'" : ''} AND seq>? AND seq<=? AND status='complete' AND ${mf.sql} AND ${historyOnlyCompression()} AND ${modelStepContext()} AND ${modelContext ? `(seq>${covered} OR (${coveredInputs}))` : `seq>${covered}`} ORDER BY seq LIMIT ?`,
      input.sessionId,

      after,
      upper,
      ...mf.args,
      ...(restrictedCoverage ? [JSON.stringify([...retainedRuns]), input.expectedStoreId] : []),
      messageLimit + 1,
    );
    const sourceRows = inputsOnly
      ? []
      : yield* db.batch(
          `SELECT * FROM context_snapshot WHERE session_id=? AND kind='result_ref' AND COALESCE(json_extract(request_json,'$.pendingInput'),0)=0 AND id>? AND seq<=? AND ${sf.sql} AND seq>${compression ? BigInt(compression.coveredThroughSeq) : 0n} ORDER BY id LIMIT ?`,
          input.sessionId,
          input.afterSourceId ?? '',
          upper,
          ...sf.args,
          sourceLimit + 1,
        );
    const messages: ReturnType<SqliteOperations['message']>[] = [];
    const verifiedInputMessageIds: string[] = [];
    const retainedInputMessageIds: string[] = [];
    const resultSources: ResultContextSource[] = [];
    const inputSubject = identifyInputs ? subject(db, input.sessionId) : undefined;
    const pageRows = messageRows.slice(0, messageLimit);
    const inputPage =
      identifyInputs && current.parent_id === null
        ? readInputProofPage(db, input.sessionId, pageRows)
        : undefined;
    let scannedMessageSeq = after;
    let scannedMessages = 0;
    let bytes = compression ? Buffer.byteLength(JSON.stringify(compression)) : 0;
    if (bytes > byteLimit) throw new AgentError('context_item_too_large');
    for (const row of pageRows) {
      const originalInput = identifyInputs
        ? originalCompressionInput(db, row, inputSubject!, inputPage)
        : null;
      if (modelContext && BigInt(row.seq!) <= covered && !originalInput) {
        scannedMessageSeq = String(row.seq);
        scannedMessages++;
        continue;
      }
      if (row.unsupported_content === 1n)
        throw new AgentError(
          row.fork_source_message_id ? 'fork_content_unsupported' : 'context_content_unsupported',
        );
      const value = modelStepContextMessage(db, row),
        size = Buffer.byteLength(JSON.stringify(value));
      if (size > byteLimit) throw new AgentError('context_item_too_large');
      if (bytes + size > byteLimit) {
        if (modelContext && messages.length === 0) throw new AgentError('context_item_too_large');
        break;
      }
      messages.push(value);
      if (originalInput) {
        if (modelContext) verifiedInputMessageIds.push(value.id);
        if (!retainedRuns || retainedRuns.has(String(row.run_id)))
          retainedInputMessageIds.push(value.id);
      }
      scannedMessageSeq = String(row.seq);
      scannedMessages++;
      bytes += size;
    }
    for (const row of sourceRows.slice(0, sourceLimit)) {
      const value = source(db, row);
      if (value.inclusion === 'automatic' && explicitInSelection(db, row, selection, upper))
        value.inclusion = 'explicit';
      const size = Buffer.byteLength(JSON.stringify(value));
      if (size > byteLimit) throw new AgentError('context_item_too_large');
      if (bytes + size > byteLimit) break;
      resultSources.push(value);
      bytes += size;
    }
    const value = {
      selection,
      ...(compression ? { compression } : {}),
      highWaterSeq: upper,
      messages,
      ...(modelContext ? { verifiedInputMessageIds } : {}),
      ...(identifyInputs ? { retainedInputMessageIds } : {}),
      resultSources,
      nextAfterSeq: modelContext
        ? messageRows.length > scannedMessages
          ? scannedMessageSeq
          : null
        : messageRows.length > messages.length
          ? (messages.at(-1)?.seq ?? after)
          : null,
      nextAfterSourceId:
        sourceRows.length > resultSources.length
          ? (resultSources.at(-1)?.id ?? input.afterSourceId ?? '')
          : null,
      snapshotCursor: db.metadata().lastChangeCursor,
    };
    const executionFacts = [];
    if (modelContext && (input as Parameters<Store['getModelContext']>[0]).includeExecutionFacts) {
      const ids = [
        ...new Set(
          messages.flatMap((message) =>
            message.runId && (message.role === 'tool' || message.modelOutput)
              ? (message.sourceIds ?? [])
              : [],
          ),
        ),
      ].slice(0, 400);
      if (ids.length) {
        let factBytes = 0;
        for (const row of yield* db.batch(
          `SELECT * FROM execution WHERE session_id=? AND id IN (${ids.map(() => '?').join(',')})`,
          input.sessionId,
          ...ids,
        )) {
          const fact = db.execution(row);
          factBytes += Buffer.byteLength(JSON.stringify(fact));
          if (factBytes > 2 * 1024 * 1024) break;
          executionFacts.push(fact);
        }
      }
    }
    db.db.run('COMMIT');
    return executionFacts.length ? { ...value, executionFacts } : value;
  } catch (error) {
    return db.rollback(error);
  }
}
