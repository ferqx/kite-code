import { verifiedJobProofPredicate } from './job-reconcile-operations';
import { runnableCommandPredicate } from './job-report-operations';
import type { SqliteOperations } from './operations';
import { outputCollectionCommandEffect, recoverOutputCollections } from './output-collection';
import { closeAbandonedAutomaticTitle } from './session-title-publication';
import { automaticTitleEffect } from './session-title-scope';

/** Public input that can begin independent work, without consuming an old effect. */
export const ordinaryOwnerInput = `c.kind IN ('run.start','input.follow_up')
  AND c.origin_store_id=(SELECT store_id FROM storage_meta WHERE singleton=1)
  AND c.target_command_id IS NULL AND c.agent_source_execution_id IS NULL
  AND c.agent_carrier_execution_id IS NULL AND c.cancelled=0 AND c.cancel_requested_at IS NULL
  AND json_extract(c.receipt_json,'$.commandId')=c.id
  AND NOT EXISTS(SELECT 1 FROM run WHERE origin_command_id=c.id)
  AND NOT EXISTS(SELECT 1 FROM execution WHERE origin_command_id=c.id)`;

export const outputCollectionCandidate =
  "c.kind='extension.invoke' AND c.id GLOB 'output-collect-*'";

type Row = Record<string, string | number | bigint | null>;

export function pendingOutputCollectionCommand(db: SqliteOperations, command: Row) {
  if (command.status !== 'accepted' || command.cancelled || command.cancel_requested_at !== null)
    return false;
  const collection = outputCollectionCommandEffect(db, command);
  return collection?.state === 'pending' && collection.collectorExecutionId === null;
}

/** The prefix narrows the query. Only the original successful producer and allocation prove intake. */
export function listPendingOutputCollectionCommands(
  db: SqliteOperations,
  rootId: string,
  maximum: number,
  descendantsOnly = false,
): Row[] {
  const accepted: Row[] = [];
  const storeId = db.metadata().storeId;
  let after = '';
  for (;;) {
    const page = db.rows(
      "SELECT c.* FROM command c JOIN session s ON s.id=c.session_id WHERE s.root_id=? AND s.delete_requested=0 AND c.origin_store_id=? AND c.id>? AND c.status='accepted' AND c.cancelled=0 AND c.cancel_requested_at IS NULL AND " +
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
      ? ordinaryOwnerInput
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

function hasUnsettledOwnerExecution(
  db: SqliteOperations,
  rootId: string,
  storeId: string,
  effects: 'all' | 'live' | 'unknown',
) {
  const states = {
    all: "('planned','dispatching','running','outcome_unknown')",
    live: "('planned','dispatching','running')",
    unknown: "('outcome_unknown')",
  };
  let after = '';
  for (;;) {
    const executions = db.rows(
      `SELECT e.* FROM execution e WHERE e.root_session_id=? AND e.id>? AND e.state IN ${states[effects]} AND (e.origin_store_id=? OR NOT EXISTS(SELECT 1 FROM command WHERE session_id=? AND kind='session.create' AND origin_store_id<>?)) AND ${verifiedJobProofPredicate('e')} ORDER BY e.id LIMIT 50`,
      rootId,
      after,
      storeId,
      rootId,
      storeId,
    );
    for (const execution of executions) {
      const title = automaticTitleEffect(db, execution);
      if (!title || title.attempt.publication === 'pending') return true;
    }
    if (executions.length < 50) return false;
    after = String(executions.at(-1)!.id);
  }
}
