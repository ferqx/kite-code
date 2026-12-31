import { coveredFileEdit, fileEditBatchSeal } from '../file-edit-batch';
import type { RecoveryToolHistory } from '../recovery-history';
import { AgentError, type Json, USER_STOPPED_UNDISPATCHED_TOOL } from '../types';
import { undispatchedToolSettlement, userStopCommand } from './cancel-operations';
import type { SqliteOperations } from './operations';
import type { Row } from './operations/contracts';

export type RecoveredFileEdit = {
  outcome: 'cancelled' | 'failed' | 'outcome_unknown';
  content: string;
  details: {
    kind: 'file_edit_batch@1';
    leaderExecutionId: string;
    digest: string;
    code: string;
  };
};

/** Read the original group before any member is settled. Preparation creates
 * rows independently; only a bound approval or a dispatch proves the group
 * reached a shared decision. Never infer publication from current file bytes. */
export function recoveredFileEdits(db: SqliteOperations, executions: readonly Row[]) {
  const pending = new Set(executions.map(({ id }) => id));
  const byExecution = new Map<string, RecoveredFileEdit>();
  for (const row of executions) {
    const seal = fileEditBatchSeal(JSON.parse(String(row.decision_source_json)) as Json);
    if (!seal || row.id !== seal.leaderExecutionId) continue;
    const dispatched = row.dispatched === 1n;
    if (!dispatched && !row.interaction_binding_json) continue;
    const batch = db.fileEditBatchRows(row, 'settlement');
    if (
      !batch ||
      (!dispatched && (row.state !== 'planned' || !batch.leader.interactionBinding)) ||
      batch.members.some(({ id }) => !pending.has(id))
    )
      throw new AgentError('file_edit_batch_binding_changed');
    const result = dispatched
      ? {
          outcome: 'outcome_unknown' as const,
          content: 'The shared file edit outcome could not be confirmed. Do not repeat this edit.',
          details: { code: 'recovery_outcome_unknown' },
        }
      : undispatchedToolSettlement(
          db,
          userStopCommand(db, String(row.run_id))
            ? USER_STOPPED_UNDISPATCHED_TOOL
            : '上一轮已停止，此工具未执行',
          row,
        );
    const details = {
      ...result.details,
      kind: seal.kind,
      leaderExecutionId: batch.leader.id,
      digest: seal.digest,
    };
    byExecution.set(batch.leader.id, { ...result, details });
    for (const member of batch.members) {
      const content =
        result.outcome === 'failed'
          ? coveredFileEdit(batch.leader, member, batch.model, { status: 'failed', result }).content
          : result.content;
      byExecution.set(member.id, { outcome: result.outcome, content, details });
    }
  }
  return byExecution;
}

/** Only the transaction that retires the resume boundary publishes receipts.
 * Execution rows are read in UUID order; the seal records the original edit order. */
export function appendRecoveredFileEdits(
  db: SqliteOperations,
  fileEdits: ReadonlyMap<string, RecoveredFileEdit>,
  histories: readonly RecoveryToolHistory[],
) {
  if (!fileEdits.size) return;
  const byId = new Map(histories.map((history) => [history.executionId, history]));
  for (const [id, edit] of fileEdits) {
    const history = byId.get(id);
    if (!history) throw new AgentError('recovery_tool_history_unverifiable');
    db.appendMessage(
      history.sessionId,
      history.runId,
      { content: edit.content, toolCallId: history.callId, sourceIds: [id] },
      'tool',
    );
  }
}
