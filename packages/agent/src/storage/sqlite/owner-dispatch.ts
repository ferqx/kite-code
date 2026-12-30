import { lifecycleActionCommandId } from '../../extensions/lifecycle';
import type { Json, OwnerRef } from '../types';
import { AgentError } from '../types';
import { verifiedJobProofPredicate } from './job-reconcile-operations';
import { runnableCommandPredicate } from './job-report-operations';
import type { SqliteOperations } from './operations';
import { outputCollectionCommandEffect, recoverOutputCollections } from './output-collection';
import { closeAbandonedAutomaticTitle } from './session-title-publication';
import { automaticTitleEffect } from './session-title-scope';

const unstartedOwnerInput = `c.origin_store_id=(SELECT store_id FROM storage_meta WHERE singleton=1)
  AND c.target_command_id IS NULL AND c.agent_source_execution_id IS NULL
  AND c.agent_carrier_execution_id IS NULL AND c.cancelled=0 AND c.cancel_requested_at IS NULL
  AND json_extract(c.receipt_json,'$.commandId')=c.id
  AND NOT EXISTS(SELECT 1 FROM run WHERE origin_command_id=c.id)
  AND NOT EXISTS(SELECT 1 FROM execution WHERE origin_command_id=c.id)`;

/** Public input that can begin independent work, without consuming an old effect. */
export const ordinaryOwnerInput = `c.kind IN ('run.start','input.follow_up') AND ${unstartedOwnerInput}`;

/** Manual compression has an additional history check at admission and before starting its Run. */
export const independentOwnerInput = `(c.kind IN ('run.start','input.follow_up') OR
  (c.kind='context.compress' AND EXISTS(
    SELECT 1 FROM session s WHERE s.id=c.session_id AND s.root_id=s.id AND s.parent_id IS NULL
  )))
  AND ${unstartedOwnerInput}`;

export const outputCollectionCandidate =
  "c.kind='extension.invoke' AND c.id GLOB 'output-collect-*'";

type Row = Record<string, string | number | bigint | null>;

export function pendingOutputCollectionCommand(db: SqliteOperations, command: Row) {
  if (command.status !== 'accepted' || command.cancelled || command.cancel_requested_at !== null)
    return false;
  const collection = outputCollectionCommandEffect(db, command);
  return collection?.state === 'pending' && collection.collectorExecutionId === null;
}

// Only an explicit input already under supervision can trigger its lifecycle actions.
export function verifyLifecycleOrigin(
  db: SqliteOperations,
  owner: OwnerRef,
  command: Row,
  source: Record<string, Json>,
) {
  const link = source.lifecycle;
  if (link === undefined) return false;
  if (
    !link ||
    typeof link !== 'object' ||
    Array.isArray(link) ||
    typeof source.extensionId !== 'string' ||
    typeof link.originCommandId !== 'string' ||
    (link.hook !== 'beforeRun' && link.hook !== 'beforeRunComplete') ||
    (link.hook === 'beforeRun'
      ? link.runId !== null
      : typeof link.runId !== 'string' || !link.runId) ||
    lifecycleActionCommandId(link.hook, link.originCommandId, source.extensionId) !== command.id
  )
    throw new AgentError('action_source_conflict');
  const origin = db.active(owner, link.originCommandId, link.runId as string | null);
  if (
    origin.session_id !== command.session_id ||
    origin.subject_id !== command.subject_id ||
    (origin.kind !== 'run.start' && origin.kind !== 'input.follow_up') ||
    origin.status !== (link.hook === 'beforeRun' ? 'accepted' : 'applied')
  )
    throw new AgentError('action_source_conflict');
  return true;
}

// A queue/wait observation never grants dispatch authority. Check the same
// root's effects again before planning and before entering the adapter.
export function blockedOwnerAction(db: SqliteOperations, command: Row, planned = false) {
  if (
    command.kind !== 'extension.invoke' ||
    command.status !== (planned ? 'applied' : 'accepted') ||
    command.cancelled ||
    command.cancel_requested_at !== null
  )
    return false;
  // A private nested Action is admitted by its live Tool, not by the public queue.
  if (!planned && JSON.parse(String(command.receipt_json)).kind === 'nested_action') return false;
  const session = db.row('SELECT root_id FROM session WHERE id=?', command.session_id!);
  return (
    !!session &&
    (planned ||
      !db.row('SELECT id FROM execution WHERE origin_command_id=? LIMIT 1', command.id!)) &&
    hasUnknownOwnerEffects(db, String(session.root_id), db.metadata().storeId) &&
    !(planned
      ? outputCollectionCommandEffect(db, command)
      : pendingOutputCollectionCommand(db, command))
  );
}

/** The prefix narrows the query. Only the original successful producer and allocation prove intake. */
export function listPendingOutputCollectionCommands(
  db: SqliteOperations,
  rootId: string,
  maximum: number,
  descendantsOnly = false,
): Row[] {
  // Start at session_group, not every command in this Store.
  const accepted: Row[] = [];
  const storeId = db.metadata().storeId;
  let after = '';
  for (;;) {
    const page = db.rows(
      "SELECT c.* FROM session s CROSS JOIN command c ON c.session_id=s.id WHERE s.root_id=? AND s.delete_requested=0 AND c.origin_store_id=? AND c.id>? AND c.status='accepted' AND c.cancelled=0 AND c.cancel_requested_at IS NULL AND " +
        outputCollectionCandidate +
        (descendantsOnly ? ' AND s.id<>s.root_id' : '') +
        ' ORDER BY c.id LIMIT 256',
      rootId,
      storeId,
      after,
    );
    for (const command of page) {
      if (pendingOutputCollectionCommand(db, command)) accepted.push(command);
      if (accepted.length === maximum) return accepted;
    }
    if (page.length < 256) return accepted;
    after = String(page.at(-1)!.id);
  }
}

export function hasPendingOwnerCommands(
  db: SqliteOperations,
  rootId: string,
  storeId: string,
  sessionId?: string,
  outputCollectionsOnly = false,
): boolean {
  if (!outputCollectionsOnly) {
    const filter = hasUnknownOwnerEffects(db, rootId, storeId)
      ? independentOwnerInput
      : runnableCommandPredicate('c');
    const scope = sessionId
      ? 'c.session_id=?'
      : 'c.session_id IN(SELECT id FROM session WHERE root_id=?)';
    if (
      db.row(
        `SELECT c.id FROM command c WHERE ${scope} AND c.status='accepted'
         AND c.kind NOT IN('job.reconcile','run.resume') AND ${filter} LIMIT 1`,
        sessionId ?? rootId,
      )
    )
      return true;
  }
  return (
    (!sessionId || sessionId === rootId) &&
    listPendingOutputCollectionCommands(db, rootId, 1).length !== 0
  );
}

/** Physical lock acquisition already excluded the old supervising instance. The enclosing
 * transaction rolls these closures back if any ordinary recovery gate still fails. */
export function closeAbandonedOwnerTitles(db: SqliteOperations, rootId: string): void {
  recoverOutputCollections(db, rootId);
  for (const execution of db.rows(
    "SELECT * FROM execution WHERE root_session_id=? AND run_id IS NULL AND kind='job' AND adapter_id='builtin.session-title/generate' AND state IN('planned','dispatching','running','outcome_unknown') LIMIT 3",
    rootId,
  )) {
    const title = automaticTitleEffect(db, execution);
    if (title) closeAbandonedAutomaticTitle(db, title);
  }
}

/** Shared acquire/release/idle-dispatch group gate; a query does not confer recovery authority. */
export function hasUnsettledOwnerGroup(
  db: SqliteOperations,
  rootId: string,
  storeId: string,
  effects: 'all' | 'live' = 'all',
): boolean {
  if (
    db.row(
      'SELECT id FROM run WHERE session_id IN(SELECT id FROM session WHERE root_id=?) AND is_active=1',
      rootId,
    )
  )
    return true;
  return hasUnsettledOwnerExecution(db, rootId, storeId, effects);
}

export function hasUnknownOwnerEffects(db: SqliteOperations, rootId: string, storeId: string) {
  return hasUnsettledOwnerExecution(db, rootId, storeId, 'unknown');
}

export function assertManualCompressionHistoryReady(
  db: SqliteOperations,
  sessionId: string,
  storeId: string,
): void {
  if (
    db.row('SELECT root_session_id FROM session_reconciliation WHERE root_session_id=?', sessionId)
  )
    throw new AgentError('recovery_required');
  if (hasUnsettledOwnerExecution(db, sessionId, storeId, 'manual-compression'))
    throw new AgentError('compression_execution_outcome_unknown');
}

function isFinishedShellRead(
  db: SqliteOperations,
  execution: Row,
  rootId: string,
  storeId: string,
) {
  return (
    execution.kind === 'tool' &&
    execution.dispatched === 1n &&
    execution.adapter_id === 'shell.read' &&
    execution.definition_version === '1' &&
    execution.session_id === rootId &&
    execution.origin_store_id === storeId &&
    execution.run_id !== null &&
    execution.parent_execution_id === null &&
    !!db.row(
      `SELECT r.id FROM run r
       WHERE r.id=? AND r.session_id=? AND r.origin_store_id=?
         AND r.origin_command_id=? AND r.root_work_command_id=? AND r.root_work_seq=?
         AND r.is_active=0 AND r.status IN('completed','failed','cancelled','interrupted')
         AND EXISTS (SELECT 1 FROM json_each(r.config_json,'$.tools') tool
           WHERE CASE WHEN tool.type='object' THEN
             json_extract(tool.value,'$.id')='shell.read' AND
             json_extract(tool.value,'$.version')='1' AND
             json_extract(tool.value,'$.extensionId')='builtin.shell' END)`,
      execution.run_id!,
      rootId,
      storeId,
      execution.origin_command_id!,
      execution.root_work_command_id!,
      execution.root_work_seq!,
    )
  );
}

function hasUnsettledOwnerExecution(
  db: SqliteOperations,
  rootId: string,
  storeId: string,
  effects: 'all' | 'live' | 'unknown' | 'manual-compression',
) {
  // SQLite needs the exact partial-index predicate even for a subset of states.
  const filter =
    effects === 'all'
      ? ''
      : effects === 'live'
        ? " AND e.state<>'outcome_unknown'"
        : " AND e.state='outcome_unknown'";
  let after = '';
  for (;;) {
    const executions = db.rows(
      `SELECT e.* FROM execution e WHERE e.root_session_id=? AND e.id>? AND e.state IN('planned','dispatching','running','outcome_unknown')${filter} AND (e.origin_store_id=? OR NOT EXISTS(SELECT 1 FROM command WHERE session_id=? AND kind='session.create' AND origin_store_id<>?)) AND ${verifiedJobProofPredicate('e')} ORDER BY e.id LIMIT 50`,
      rootId,
      after,
      storeId,
      rootId,
      storeId,
    );
    for (const execution of executions) {
      if (effects === 'manual-compression' && isFinishedShellRead(db, execution, rootId, storeId))
        continue;
      const title = automaticTitleEffect(db, execution);
      if (!title || title.attempt.publication === 'pending') return true;
    }
    if (executions.length < 50) return false;
    after = String(executions.at(-1)!.id);
  }
}
