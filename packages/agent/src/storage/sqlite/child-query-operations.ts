import type {
  AgentEventPage,
  ListAgentEventsInput,
  ReadAgentTargetsInput,
} from '../agent-collaboration';
import type { Store } from '../port';
import { AgentError, type AgentSummary, type AgentSummaryPage, type OperationRef } from '../types';
import type { SqliteOperations } from './operations';

const decimal = (value: string) => {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]*)$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    throw new AgentError('invalid_cursor');
  return BigInt(value);
};
const directAgentSource = `FROM command c JOIN execution e ON e.origin_command_id=c.id
  JOIN session s ON s.id=e.child_session_id
  WHERE c.kind='operation.agent' AND c.session_id=? AND c.subject_id=?
  AND e.origin_store_id=c.origin_store_id AND s.parent_id=c.session_id`;
const stableAgentSource = `${directAgentSource} AND c.origin_store_id=? AND c.extension_id=?`;

/** The Stop write rejects the exact startup in the same transaction as its durable marks. */
export function confirmCancelledAgentStart(
  db: SqliteOperations,
  input: Parameters<Store['confirmCancelledAgentStart']>[0],
): boolean {
  db.identity(input.expectedStoreId);
  const { ref, toolExecutionId } = input;
  if (
    ref.originStoreId !== input.expectedStoreId ||
    ref.extensionId !== 'builtin.task' ||
    ref.key !== `spawn-${toolExecutionId}` ||
    !ref.executionId ||
    !ref.childSessionId
  )
    return false;
  return !!db.row(
    `SELECT 1 AS confirmed FROM command operation
    JOIN execution carrier ON carrier.origin_command_id=operation.id AND carrier.id=?
      AND carrier.kind='job' AND carrier.session_id=operation.session_id
      AND carrier.origin_store_id=operation.origin_store_id
      AND carrier.root_work_command_id=operation.root_work_command_id
      AND carrier.root_work_seq=operation.root_work_seq
    JOIN execution tool ON tool.id=carrier.parent_execution_id AND tool.id=?
      AND tool.kind='tool' AND tool.adapter_id='task.spawn' AND tool.definition_version='1'
      AND tool.session_id=operation.session_id AND tool.origin_store_id=operation.origin_store_id
      AND tool.root_session_id=carrier.root_session_id
      AND tool.root_work_command_id=operation.root_work_command_id
      AND tool.root_work_seq=operation.root_work_seq
    JOIN run parent ON parent.id=tool.run_id AND parent.session_id=tool.session_id
      AND parent.origin_command_id=tool.origin_command_id AND parent.origin_store_id=tool.origin_store_id
      AND parent.root_work_command_id=tool.root_work_command_id AND parent.root_work_seq=tool.root_work_seq
    JOIN command origin ON origin.id=parent.origin_command_id AND origin.subject_id=operation.subject_id
      AND origin.session_id=parent.session_id AND origin.origin_store_id=parent.origin_store_id
    JOIN session child ON child.id=carrier.child_session_id AND child.id=?
      AND child.parent_id=carrier.session_id AND child.root_id=carrier.root_session_id
    JOIN command start ON start.id='child-start-'||carrier.id AND start.kind='child.start'
      AND start.session_id=child.id AND start.origin_store_id=carrier.origin_store_id
      AND start.subject_id=operation.subject_id AND start.root_work_command_id=carrier.root_work_command_id
      AND start.root_work_seq=carrier.root_work_seq
    WHERE operation.id=? AND operation.session_id=? AND operation.subject_id=?
      AND operation.origin_store_id=? AND operation.extension_id='builtin.task'
      AND operation.scope_kind='session' AND operation.scope_id=operation.session_id AND operation.operation_key=?
      AND operation.kind='operation.agent' AND operation.status='applied' AND operation.cancelled=1
      AND json_extract(operation.request_json,'$.parentExecutionId')=tool.id
      AND json_extract(operation.receipt_json,'$.commandId')=operation.id
      AND json_extract(operation.receipt_json,'$.executionId')=carrier.id
      AND json_extract(operation.receipt_json,'$.childSessionId')=child.id
      AND parent.cancel_requested=1 AND parent.cancel_requested_at=operation.cancel_requested_at
      AND tool.cancel_requested=1 AND tool.cancel_requested_at=parent.cancel_requested_at
      AND carrier.cancel_with_parent=1 AND carrier.cancel_requested=1
      AND carrier.cancel_requested_at=parent.cancel_requested_at
      AND carrier.state IN ('planned','cancelled') AND carrier.dispatched=0 AND carrier.reference_json IS NULL
      AND start.status='rejected' AND start.cancelled=1 AND start.cancel_requested_at=parent.cancel_requested_at
      AND json_extract(start.request_json,'$.parentExecutionId')=carrier.id
      AND json_extract(start.receipt_json,'$.outcome')='cancelled_before_apply'
      AND NOT EXISTS (SELECT 1 FROM run WHERE origin_command_id=start.id)
      AND EXISTS (SELECT 1 FROM ${db.recordedEvents} change JOIN command stop
        ON stop.id=json_extract(change.payload_json,'$.payload.userStopCommandId')
        WHERE change.scope_session_id=parent.session_id AND change.object_id=parent.id
          AND change.type='run.cancel_requested' AND stop.status='applied'
          AND stop.origin_store_id=parent.origin_store_id AND stop.subject_id=origin.subject_id)`,
    ref.executionId,
    toolExecutionId,
    ref.childSessionId,
    ref.commandId,
    ref.sessionId,
    input.subjectId,
    ref.originStoreId,
    ref.key,
  );
}

const boundTaskModel = `JOIN execution model
  ON model.id=json_extract(tool.decision_source_json,'$.modelExecutionId')
  AND json_extract(tool.decision_source_json,'$.kind')='model_decision'
  AND model.kind='model' AND model.state='succeeded' AND model.dispatched=1
  AND model.completed_cursor IS NOT NULL
  AND model.session_id=tool.session_id AND model.run_id=tool.run_id AND model.step_id=tool.step_id
  AND model.origin_store_id=tool.origin_store_id AND model.origin_command_id=tool.origin_command_id
  AND model.root_session_id=tool.root_session_id AND model.root_work_command_id=tool.root_work_command_id
  AND model.root_work_seq=tool.root_work_seq
  AND json_extract(model.decision_source_json,'$.kind')='model_request'
  AND json_type(model.decision_source_json,'$.toolBindings')='array'
  AND (SELECT CASE WHEN count(*)=1 THEN max(
      json_extract(model.decision_source_json,binding.fullkey||'.version')=tool.definition_version
      AND json_extract(model.decision_source_json,binding.fullkey||'.extensionId')='builtin.task'
    ) END FROM json_each(model.decision_source_json,'$.toolBindings') binding
    WHERE json_extract(model.decision_source_json,binding.fullkey||'.id')=tool.adapter_id)=1
  AND (SELECT CASE WHEN count(*)=1 THEN max(
      json_extract(call.value,'$.name')=tool.adapter_id
    ) END FROM json_each(CASE
      WHEN json_type(model.result_json,'$.modelOutput') IS NULL
        AND json_type(model.result_json,'$.toolCalls')='array'
        THEN model.result_json -> '$.toolCalls'
      WHEN json_extract(model.result_json,'$.modelOutput.kind')='model_output'
        AND json_extract(model.result_json,'$.modelOutput.version')=1
        AND json_type(model.result_json,'$.modelOutput.complete')='true'
        AND json_extract(model.result_json,'$.modelOutput.head.scope.kind')='execution'
        AND json_extract(model.result_json,'$.modelOutput.head.scope.id')=model.id
        AND json_extract(model.result_json,'$.modelOutput.head.sessionId')=model.session_id
        AND json_extract(model.result_json,'$.modelOutput.head.storeId')=model.origin_store_id
        AND json_type(model.result_json,'$.modelToolCalls')='array'
        AND json_array_length(model.result_json,'$.modelToolCalls')=
          json_extract(model.result_json,'$.modelOutput.toolCallCount')
        THEN model.result_json -> '$.modelToolCalls'
    END) call WHERE CASE WHEN call.type='object' THEN json_extract(call.value,'$.id') END=tool.call_id)=1`;

type RunAgentWaitScope = Parameters<Store['listRunAgentWaitRefs']>[0];

/** Shared by Runtime and SessionState under their existing read snapshots. */
export function readRunAgentWaitRefs(
  db: SqliteOperations,
  input: Omit<RunAgentWaitScope, 'subjectId'> & { subjectId?: string },
): OperationRef[] | undefined {
  const wait = db.row(
    `SELECT tool.run_id,tool.origin_command_id,tool.root_work_command_id,tool.root_work_seq,
      model.completed_cursor,origin.subject_id,parent.workspace_id
    FROM execution tool ${boundTaskModel}
    JOIN run ON run.id=tool.run_id AND run.session_id=tool.session_id
      AND run.origin_command_id=tool.origin_command_id AND run.origin_store_id=tool.origin_store_id
      AND run.root_work_command_id=tool.root_work_command_id AND run.root_work_seq=tool.root_work_seq
    JOIN command origin ON origin.id=run.origin_command_id AND origin.session_id=run.session_id
      AND origin.origin_store_id=run.origin_store_id AND origin.root_work_command_id=run.root_work_command_id
      AND origin.root_work_seq=run.root_work_seq AND origin.status='applied'
    JOIN session parent ON parent.id=run.session_id AND parent.parent_id IS NULL AND parent.root_id=parent.id
    WHERE tool.id=? AND tool.session_id=? AND tool.origin_store_id=? AND tool.root_session_id=parent.id
      AND tool.kind='tool' AND tool.adapter_id='task.events' AND tool.definition_version='1'
      AND tool.state IN ('dispatching','running') AND tool.dispatched=1
      AND json_type(tool.intent_json)='object' AND NOT EXISTS (SELECT 1 FROM json_each(tool.intent_json))`,
    input.executionId,
    input.sessionId,
    input.expectedStoreId,
  );
  if (!wait || (input.subjectId !== undefined && wait.subject_id !== input.subjectId)) return;

  // The original Model completion bounds the set even if earlier operations settle while waiting.
  // A Tool from the wait's own Model batch or from a later decision cannot enter the set.
  return db
    .rows(
      `SELECT operation.id AS command_id,operation.operation_key,job.id AS execution_id,child.id AS child_session_id
      FROM execution tool ${boundTaskModel}
      JOIN execution job ON job.parent_execution_id=tool.id AND job.kind='job' AND job.run_id IS NULL
        AND job.session_id=tool.session_id AND job.root_session_id=tool.root_session_id
        AND job.origin_store_id=tool.origin_store_id AND job.root_work_command_id=tool.root_work_command_id
        AND job.root_work_seq=tool.root_work_seq
      JOIN session child ON child.id=job.child_session_id AND child.parent_id=tool.session_id
        AND child.root_id=tool.root_session_id AND child.workspace_id=?
      JOIN command operation ON operation.id=job.origin_command_id AND operation.kind='operation.agent'
        AND operation.status='applied' AND operation.session_id=tool.session_id AND operation.extension_id='builtin.task'
        AND operation.scope_kind='session' AND operation.scope_id=tool.session_id AND operation.subject_id=?
        AND operation.origin_store_id=job.origin_store_id AND operation.root_work_command_id=job.root_work_command_id
        AND operation.root_work_seq=job.root_work_seq
        AND json_extract(operation.receipt_json,'$.commandId')=operation.id
        AND json_extract(operation.receipt_json,'$.executionId')=job.id
        AND json_extract(operation.receipt_json,'$.childSessionId')=child.id
        AND json_extract(operation.request_json,'$.kind')='operation.agent'
        AND json_extract(operation.request_json,'$.parentExecutionId')=tool.id
        AND json_extract(operation.request_json,'$.extensionId')=operation.extension_id
        AND json_extract(operation.request_json,'$.operationKey')=operation.operation_key
        AND json_extract(operation.request_json,'$.definitionId')=job.adapter_id
        AND json_extract(operation.request_json,'$.definitionVersion')=job.definition_version
      WHERE tool.run_id=? AND tool.session_id=? AND tool.origin_command_id=? AND tool.origin_store_id=?
        AND tool.root_session_id=tool.session_id AND tool.root_work_command_id=? AND tool.root_work_seq=?
        AND tool.state='succeeded' AND tool.dispatched=1 AND tool.completed_cursor<?
        AND tool.kind='tool' AND tool.definition_version='1'
        AND ((tool.adapter_id='task.spawn' AND job.predecessor_execution_id IS NULL)
          OR (tool.adapter_id='task.follow_up' AND job.predecessor_execution_id IS NOT NULL))
        AND model.completed_cursor<tool.completed_cursor
      ORDER BY operation.seq`,
      wait.workspace_id!,
      wait.subject_id!,
      wait.run_id!,
      input.sessionId,
      wait.origin_command_id!,
      input.expectedStoreId,
      wait.root_work_command_id!,
      wait.root_work_seq!,
      wait.completed_cursor!,
    )
    .map((row) => ({
      commandId: String(row.command_id),
      sessionId: input.sessionId,
      extensionId: 'builtin.task',
      originStoreId: input.expectedStoreId,
      key: String(row.operation_key),
      executionId: String(row.execution_id),
      childSessionId: String(row.child_session_id),
    }));
}

export function listRunAgentWaitRefs(
  db: SqliteOperations,
  input: RunAgentWaitScope,
): OperationRef[] {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    if (typeof input.subjectId !== 'string' || !input.subjectId)
      throw new AgentError('operation_unverifiable');
    const refs = readRunAgentWaitRefs(db, input);
    if (!refs) throw new AgentError('operation_unverifiable');
    db.db.run('COMMIT');
    return refs;
  } catch (error) {
    return db.rollback(error);
  }
}

function validateAgentIds(ids: string[]) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 200 ||
    ids.some((id) => typeof id !== 'string' || !id) ||
    new Set(ids).size !== ids.length
  )
    throw new AgentError('invalid_request');
}

/** Rank distinct children by their first committed operation, including retained deleted children. */
export function directAgentOrdinal(
  db: SqliteOperations,
  parentSessionId: string,
  subjectId: string,
  childSessionId: string,
): number {
  const row = db.row(
    `WITH anchors AS (SELECT s.id,MIN(c.seq) AS anchor ${directAgentSource} GROUP BY s.id)
     SELECT COUNT(*) AS ordinal FROM anchors WHERE anchor <= (SELECT anchor FROM anchors WHERE id=?)`,
    parentSessionId,
    subjectId,
    childSessionId,
  );
  return Number(row?.ordinal ?? 0);
}
const columns = `SELECT c.id AS command_id,c.session_id,c.operation_key,c.extension_id,c.origin_store_id,c.seq,c.subject_id,c.root_work_command_id AS command_root_work,c.root_work_seq AS command_root_seq,
 (SELECT i.id FROM interaction i JOIN execution ie ON ie.id=i.execution_id JOIN command ic ON ic.id=ie.origin_command_id
 WHERE i.origin_store_id=c.origin_store_id AND ie.root_work_command_id=e.root_work_command_id AND ie.root_work_seq=e.root_work_seq
 AND i.state='pending' AND ie.state IN ('planned','dispatching','running') AND ie.cancel_requested=0 AND ic.cancelled=0
 AND (i.execution_id=e.id OR EXISTS(SELECT 1 FROM json_each(i.ancestry_json) a WHERE a.value=e.child_session_id)) ORDER BY i.rowid LIMIT 1) AS waiting_interaction_id,
 e.id AS execution_id,e.origin_store_id AS execution_store,e.state,e.attempt,e.parent_execution_id,e.root_work_command_id,e.root_work_seq,e.child_session_id,e.root_session_id,
 child.context_selection_id,child.parent_id,r.id AS run_id,r.status AS run_status,r.is_active,r.deadline_at,
 r.origin_store_id AS run_store,r.root_work_command_id AS run_root_work,r.root_work_seq AS run_root_seq
 FROM command c JOIN execution e ON e.origin_command_id=c.id JOIN session child ON child.id=e.child_session_id
 LEFT JOIN run r ON r.id=json_extract(e.reference_json,'$.runId') AND r.origin_command_id=('child-start-'||e.id) AND r.session_id=child.id
 WHERE c.kind='operation.agent' AND e.kind='job' AND c.session_id=? AND c.extension_id=? AND c.subject_id=?`;
function project(
  row: Record<string, string | number | bigint | null>,
  storeId: string,
): AgentSummary {
  if (
    row.origin_store_id !== storeId ||
    row.execution_store !== storeId ||
    row.command_root_work !== row.root_work_command_id ||
    String(row.command_root_seq) !== String(row.root_work_seq) ||
    row.parent_id !== row.session_id ||
    (row.run_id !== null &&
      (row.run_store !== storeId ||
        row.run_root_work !== row.root_work_command_id ||
        String(row.run_root_seq) !== String(row.root_work_seq)))
  )
    throw new AgentError('operation_unverifiable');
  return {
    ref: {
      commandId: String(row.command_id),
      sessionId: String(row.session_id),
      extensionId: String(row.extension_id),
      originStoreId: storeId,
      key: String(row.operation_key),
      executionId: String(row.execution_id),
      childSessionId: String(row.child_session_id),
    },
    seq: String(row.seq),
    executionId: String(row.execution_id),
    waitingInteractionId:
      row.waiting_interaction_id === null ? null : String(row.waiting_interaction_id),
    status: String(row.state) as AgentSummary['status'],
    attempt: Number(row.attempt),
    originCommandId: String(row.command_id),
    parentExecutionId: row.parent_execution_id === null ? null : String(row.parent_execution_id),
    rootSessionId: String(row.root_session_id),
    rootWorkCommandId: String(row.root_work_command_id),
    rootWorkSeq: String(row.root_work_seq),
    childSessionId: String(row.child_session_id),
    contextSelectionId: String(row.context_selection_id),
    run:
      row.run_id === null
        ? null
        : {
            id: String(row.run_id),
            status: String(row.run_status) as NonNullable<AgentSummary['run']>['status'],
            isActive: !!row.is_active,
            deadlineAt: row.deadline_at === null ? null : Number(row.deadline_at),
          },
  };
}
export function getAgentSummary(
  db: SqliteOperations,
  input: Parameters<Store['getAgentSummary']>[0],
): AgentSummary {
  db.identity(input.expectedStoreId);
  const ref = input.ref;
  if (ref.originStoreId !== input.expectedStoreId) throw new AgentError('store_identity_mismatch');
  const row = db.row(
    `${columns} AND c.id=? AND c.operation_key=?`,
    ref.sessionId,
    ref.extensionId,
    input.subjectId,
    ref.commandId,
    ref.key,
  );
  if (
    !row ||
    row.execution_id !== ref.executionId ||
    (ref.childSessionId !== undefined && row.child_session_id !== ref.childSessionId)
  )
    throw new AgentError('operation_not_found');
  return project(row, input.expectedStoreId);
}
export function listAgentSummaries(
  db: SqliteOperations,
  input: Parameters<Store['listAgentSummaries']>[0],
): AgentSummaryPage {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const session = db.row('SELECT root_id FROM session WHERE id=?', input.sessionId);
    if (!session) throw new AgentError('session_not_found');
    const limit = input.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new AgentError('invalid_page_limit');
    const after = decimal(input.afterSeq ?? '0');
    const water = BigInt(
      db.row(
        "SELECT COALESCE(MAX(seq),0) AS water FROM command WHERE kind='operation.agent' AND session_id=? AND extension_id=? AND subject_id=?",
        input.sessionId,
        input.extensionId,
        input.subjectId,
      )!.water!,
    );
    const upper = decimal(input.upperSeq ?? String(water));
    if (after > upper || upper > water) throw new AgentError('cursor_ahead');
    const rows = db.rows(
      `${columns} AND c.seq>? AND c.seq<=? ORDER BY c.seq LIMIT ?`,
      input.sessionId,
      input.extensionId,
      input.subjectId,
      after,
      upper,
      limit,
    );
    const items = rows.map((row) => project(row, input.expectedStoreId));
    const snapshotCursor = db.metadata().lastChangeCursor;
    db.db.run('COMMIT');
    return {
      storeId: input.expectedStoreId,
      sessionId: input.sessionId,
      rootSessionId: String(session.root_id),
      extensionId: input.extensionId,
      items,
      upperSeq: String(upper),
      highWaterSeq: String(water),
      nextAfterSeq: items.length === limit ? items.at(-1)!.seq : null,
      snapshotCursor,
    };
  } catch (error) {
    return db.rollback(error);
  }
}

/** Stable collaborators are ordinary child Sessions, anchored at their first operation Command. */
/** Resolve immutable directory anchors without reading the mutable work summary. */
export function readAgentTargets(db: SqliteOperations, input: ReadAgentTargetsInput) {
  db.identity(input.expectedStoreId);
  const scope = [input.sessionId, input.subjectId, input.expectedStoreId, input.extensionId];
  const anchors = `SELECT s.id, MIN(c.seq) AS anchor ${stableAgentSource}`;
  let rows: ReturnType<SqliteOperations['rows']>;
  if ('anchor' in input) {
    const anchor = decimal(input.anchor);
    rows = db.rows(
      `WITH selected AS (SELECT s.id ${stableAgentSource} AND c.seq=?)
       ${anchors} AND s.id IN (SELECT id FROM selected) GROUP BY s.id HAVING MIN(c.seq)=?`,
      ...scope,
      anchor,
      ...scope,
      anchor,
    );
  } else {
    validateAgentIds(input.agentIds);
    rows = db.rows(
      `${anchors} AND s.id IN (${input.agentIds.map(() => '?').join(',')}) GROUP BY s.id ORDER BY anchor`,
      ...scope,
      ...input.agentIds,
    );
    if (rows.length !== input.agentIds.length) throw new AgentError('agent_unavailable');
  }
  return rows.map((row) => ({ agentId: String(row.id), seq: String(row.anchor) }));
}

export function listStableAgents(
  db: SqliteOperations,
  input: import('../agent-collaboration').ListStableAgentsInput,
): import('../agent-collaboration').StableAgentPage {
  db.db.run('BEGIN');
  try {
    const page = stableAgentsBody(db, input);
    db.db.run('COMMIT');
    return page;
  } catch (error) {
    return db.rollback(error);
  }
}
export function stableAgentsBody(
  db: SqliteOperations,
  input: import('../agent-collaboration').ListStableAgentsInput,
): import('../agent-collaboration').StableAgentPage {
  db.identity(input.expectedStoreId);
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    throw new AgentError('invalid_request');
  if (input.agentIds !== undefined) validateAgentIds(input.agentIds);
  const base = stableAgentSource;
  const args = [input.sessionId, input.subjectId, input.expectedStoreId, input.extensionId];
  if (input.agentIds) {
    for (const id of input.agentIds) {
      if (!db.row(`SELECT s.id ${base} AND s.id=? LIMIT 1`, ...args, id))
        throw new AgentError('agent_unavailable');
    }
  }
  const anchors = `SELECT s.id,MIN(c.seq) AS anchor ${base} GROUP BY s.id`;
  const water = String(
    db.row(`SELECT COALESCE(MAX(anchor),0) AS water FROM (${anchors})`, ...args)!.water,
  );
  const after = decimal(input.afterSeq ?? '0');
  const upper = decimal(input.upperSeq ?? water);
  if (after > upper || upper > BigInt(water)) throw new AgentError('invalid_cursor');
  const filter = input.agentIds ? ` AND id IN (${input.agentIds.map(() => '?').join(',')})` : '';
  const identities = db.rows(
    `SELECT * FROM (${anchors}) WHERE anchor>? AND anchor<=?${filter} ORDER BY anchor LIMIT ?`,
    ...args,
    after,
    upper,
    ...(input.agentIds ?? []),
    limit + 1,
  );
  const items = identities.slice(0, limit).map((identity) => {
    const first = db.row(
      `SELECT c.id,c.request_json ${base} AND s.id=? ORDER BY c.seq LIMIT 1`,
      ...args,
      identity.id!,
    )!;
    const current = db.row(
      `SELECT c.*,e.id AS carrier_id,e.state AS carrier_state,e.reference_json,e.result_json,
      e.origin_command_id,e.child_configuration_json,e.child_session_id,s.context_selection_id ${base} AND s.id=? ORDER BY c.seq DESC LIMIT 1`,
      ...args,
      identity.id!,
    )!;
    const original = JSON.parse(String(first.request_json)) as { input?: unknown };
    const request = JSON.parse(String(current.request_json)) as { input?: unknown };
    const display = (value: unknown): { content: string; name: string | null } => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const body = value as { content?: unknown; name?: unknown };
        if (typeof body.content === 'string') {
          const content = body.content;
          return { content, name: typeof body.name === 'string' ? body.name : null };
        }
      }
      return { content: JSON.stringify(value ?? null), name: null };
    };
    const assignment = display(original.input);
    let work = display(request.input);
    const recent = db.row(
      `SELECT request_json FROM command WHERE session_id=? AND extension_id=?
      AND kind='agent.control' AND agent_carrier_execution_id=? AND json_extract(request_json,'$.action')='follow_up'
      ORDER BY seq DESC LIMIT 1`,
      input.sessionId,
      input.extensionId,
      current.carrier_id!,
    );
    if (recent) {
      const update = JSON.parse(String(recent.request_json)) as { content?: unknown };
      if (typeof update.content === 'string') work = { content: update.content, name: null };
    }
    const state = String(current.carrier_state);
    const ref = JSON.parse(String(current.reference_json)) as { runId?: string } | null;
    const run = ref?.runId
      ? db.row(
          'SELECT * FROM run WHERE id=? AND session_id=? AND origin_command_id=?',
          ref.runId,
          identity.id!,
          `child-start-${current.carrier_id}`,
        )
      : null;
    if (ref?.runId && (!run || run.origin_store_id !== input.expectedStoreId))
      throw new AgentError('operation_unverifiable');
    const last = db.row(
      `SELECT e.state,e.result_json,e.id AS carrier_id,c.id,c.operation_key ${base} AND s.id=? AND e.state IN ('succeeded','failed','cancelled','outcome_unknown') ORDER BY c.seq DESC LIMIT 1`,
      ...args,
      identity.id!,
    );
    const terminal = ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(state);
    const pending =
      !terminal &&
      db.row(
        `SELECT i.id FROM interaction i JOIN execution ie ON ie.id=i.execution_id
      WHERE ie.session_id=? AND ie.run_id=? AND i.state='pending' AND ie.cancel_requested=0 LIMIT 1`,
        identity.id!,
        run?.id ?? null,
      );
    return {
      agentId: String(identity.id),
      seq: String(identity.anchor),
      taskName: assignment.name,
      assignmentSummary: assignment.content.slice(0, 512),
      assignmentSource: { content: assignment.content },
      currentWorkSummary: work.content.slice(0, 512),
      currentWorkSource: { content: work.content },
      workRelation:
        input.callerRootWorkCommandId === undefined
          ? ('unknown' as const)
          : current.root_work_command_id === input.callerRootWorkCommandId &&
              String(current.root_work_seq) === input.callerRootWorkSeq
            ? ('same_work' as const)
            : ('other_work' as const),
      state: (state === 'outcome_unknown'
        ? 'waiting'
        : terminal
          ? 'idle'
          : state === 'planned'
            ? 'queued'
            : pending ||
                run?.status === 'waiting_interaction' ||
                run?.status === 'waiting_execution'
              ? 'waiting'
              : 'running') as import('../agent-collaboration').AgentState,
      lastOutcome: last
        ? (String(last.state) as import('../agent-collaboration').StableAgentSummary['lastOutcome'])
        : null,
      lastResultSource: last ? { content: String(last.result_json) } : null,
      lastResultRef: last
        ? {
            commandId: String(last.id),
            sessionId: input.sessionId,
            extensionId: input.extensionId,
            originStoreId: input.expectedStoreId,
            key: String(last.operation_key),
            executionId: String(last.carrier_id),
            childSessionId: String(identity.id),
          }
        : null,
      ref: {
        commandId: String(current.id),
        sessionId: input.sessionId,
        extensionId: input.extensionId,
        originStoreId: input.expectedStoreId,
        key: String(current.operation_key),
        executionId: String(current.carrier_id),
        childSessionId: String(identity.id),
      },
      runId: run ? String(run.id) : null,
      contextSelectionId: String(current.context_selection_id),
      configurationId: String(
        (JSON.parse(String(current.child_configuration_json)) as { id: string }).id,
      ),
    };
  });
  return {
    items,
    upperSeq: String(upper),
    nextAfterSeq: identities.length > limit ? items.at(-1)!.seq : null,
  };
}

function committedAgentEventPosition(
  db: SqliteOperations,
  input: ListAgentEventsInput,
  contextSelectionId: string,
  scope: string,
): bigint {
  // The position is recorded in the same transaction as the corresponding Tool message.
  // MAX also covers overlapping reads whose receipts commit out of order.
  const row = db.row(
    `SELECT COALESCE(MAX(CAST(json_extract(e.result_json,'$.details.agentEventObservation.nextSeq') AS INTEGER)),0) AS position
     FROM execution e JOIN run r ON r.id=e.run_id
     JOIN command c ON c.id=e.origin_command_id
     JOIN execution model ON model.id=json_extract(e.decision_source_json,'$.modelExecutionId')
     WHERE e.session_id=? AND e.origin_store_id=? AND c.subject_id=? AND r.context_selection_id=?
       AND e.kind='tool' AND e.adapter_id='task.events' AND e.definition_version='1'
       AND e.state='succeeded' AND e.dispatched=1 AND e.completed_cursor IS NOT NULL
       AND json_extract(e.decision_source_json,'$.kind')='model_decision'
       AND json_extract(e.result_json,'$.details.agentEventObservation.scope')=?
       AND model.kind='model' AND model.state='succeeded' AND model.run_id=e.run_id
       AND model.session_id=e.session_id AND model.origin_store_id=e.origin_store_id
       AND EXISTS (SELECT 1 FROM json_each(model.decision_source_json,'$.toolBindings') binding
         WHERE json_extract(binding.value,'$.id')=e.adapter_id
           AND json_extract(binding.value,'$.version')=e.definition_version
           AND json_extract(binding.value,'$.extensionId')='builtin.task')
       AND EXISTS (SELECT 1 FROM message m WHERE m.session_id=e.session_id AND m.run_id=e.run_id
         AND m.role='tool' AND m.status='complete'
         AND json_extract(m.source_json,'$.sourceIds[0]')=e.id
         AND json_extract(m.source_json,'$.toolCallId')=e.call_id)`,
    input.sessionId,
    input.expectedStoreId,
    input.subjectId,
    contextSelectionId,
    scope,
  );
  return BigInt(row!.position!);
}

/** A bounded read of durable mailbox/completion facts; observing never acknowledges a result. */
export function listAgentEvents(db: SqliteOperations, input: ListAgentEventsInput): AgentEventPage {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const session = db.row('SELECT id FROM session WHERE id=?', input.sessionId);
    const creator = db.row(
      "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create' LIMIT 1",
      input.sessionId,
    );
    if (!session || creator?.subject_id !== input.subjectId)
      throw new AgentError('permission_denied');
    const limit = input.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new AgentError('invalid_request');
    const observation = input.observation;
    const targets = observation?.targets ?? [];
    const executionIds = [...new Set(targets.map((target) => target.executionId))].sort();
    const scope = JSON.stringify(executionIds);
    let after =
      input.afterSeq === undefined && observation
        ? committedAgentEventPosition(db, input, observation.contextSelectionId, scope)
        : decimal(input.afterSeq ?? '0');
    const metadata = db.metadata();
    const floor = BigInt(metadata.replayFloor);
    const historyGap = after < floor;
    if (historyGap) {
      if (!observation) throw new AgentError('cursor_expired', metadata.replayFloor);
      after = floor;
    }
    const targetFilter = targets.length
      ? `AND ((v.type='execution.finished' AND e.id IN (SELECT value FROM json_each(?)))
         OR (v.type='agent.message_ready' AND m.session_id IN (SELECT value FROM json_each(?))))`
      : '';
    const predicate = `FROM change_event v LEFT JOIN execution e ON e.id=v.object_id
      LEFT JOIN command c ON c.id=e.origin_command_id
      LEFT JOIN command m ON m.id=v.object_id AND m.kind='agent.message'
      WHERE v.scope_session_id=? AND v.type IN ('execution.finished','agent.message_ready') AND (
       (v.type='execution.finished' AND e.child_session_id IS NOT NULL AND c.kind='operation.agent'
        AND c.extension_id=? AND c.subject_id=? AND c.origin_store_id=? AND e.origin_store_id=c.origin_store_id)
       OR (v.type='agent.message_ready' AND m.mail_target_session_id=? AND m.subject_id=? AND m.origin_store_id=?
        AND m.mail_confirmed=1 AND m.status='applied')) ${targetFilter}`;
    const args = [
      input.sessionId,
      input.extensionId,
      input.subjectId,
      input.expectedStoreId,
      input.sessionId,
      input.subjectId,
      input.expectedStoreId,
      ...(targets.length
        ? [
            JSON.stringify(executionIds),
            JSON.stringify(targets.map((target) => target.childSessionId)),
          ]
        : []),
    ];
    const observedWater = BigInt(
      db.row(`SELECT COALESCE(MAX(v.cursor),0) AS water ${predicate}`, ...args)!.water!,
    );
    const water = String(observedWater > floor ? observedWater : floor);
    if (after > BigInt(observation ? metadata.lastChangeCursor : water))
      throw new AgentError(observation ? 'receipt_unverifiable' : 'invalid_cursor');
    const rows =
      after >= observedWater
        ? []
        : db.rows(
            `SELECT v.cursor,v.type,e.child_session_id,e.state,e.id AS carrier_id,c.id AS command_id,c.operation_key,m.session_id AS sender_session ${predicate} AND v.cursor>? ORDER BY v.cursor LIMIT ?`,
            ...args,
            after,
            limit,
          );
    const events = rows.map((row) => ({
      seq: String(row.cursor),
      agentId: String(
        row.type === 'execution.finished' ? row.child_session_id : row.sender_session,
      ),
      kind: row.type === 'execution.finished' ? ('completed' as const) : ('message' as const),
      ...(row.type === 'execution.finished' ? { outcome: String(row.state) } : {}),
      ...(row.type === 'execution.finished'
        ? {
            workRef: {
              commandId: String(row.command_id),
              sessionId: input.sessionId,
              extensionId: input.extensionId,
              originStoreId: input.expectedStoreId,
              key: String(row.operation_key),
              executionId: String(row.carrier_id),
              childSessionId: String(row.child_session_id),
            },
          }
        : {}),
      summary:
        row.type === 'execution.finished'
          ? `Child execution ended: ${row.state}. Full result remains in its original source.`
          : 'A complete Agent message is available at the next safe checkpoint.',
    }));
    db.db.run('COMMIT');
    const nextSeq = events.at(-1)?.seq ?? String(after);
    return {
      events,
      nextSeq,
      highWaterSeq: water,
      ...(observation ? { observation: { scope, nextSeq } } : {}),
      ...(historyGap ? { historyGap: true } : {}),
    };
  } catch (error) {
    return db.rollback(error);
  }
}
