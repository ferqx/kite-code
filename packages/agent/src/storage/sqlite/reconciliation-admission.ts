import type { AcceptCommandInput } from '../port';
import { matchesReconciledResult, reconciledToolHistoryText } from '../recovery-history';
import { AgentError } from '../types';
import type { SqliteOperations } from './operations';
import {
  finishRecoveryHistory,
  incompleteRecoverySteps,
  readReconciledInputHistory,
  shouldRecordToolReceipt,
} from './recovery-history';
import { verifyReconciledEdit } from './recovery-outcome';
import { withReconciledFrontier } from './session-reconciliation';

/** New ordinary work retires the old resume boundary while preserving uncertain effects. */
export function closeReconciledHistory(db: SqliteOperations, input: AcceptCommandInput): void {
  if (input.request.kind !== 'run.start' && input.request.kind !== 'input.follow_up') return;
  const saved = db.row(
    'SELECT * FROM session_reconciliation WHERE root_session_id=?',
    input.sessionId,
  );
  if (!saved) return;
  const admission = input.reconciliationAdmission;
  const root = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
  if (!admission || root?.owner_instance !== null)
    throw new AgentError('session_recovery_required');
  const { recovery, incomplete } = withReconciledFrontier(
    db,
    { ...input, expectedOwnerGeneration: admission.expectedOwnerGeneration },
    () => ({
      recovery: readReconciledInputHistory(db, input),
      incomplete: incompleteRecoverySteps(
        db,
        db.rows(
          'SELECT r.id FROM run r JOIN session s ON s.id=r.session_id WHERE s.root_id=? AND r.is_active=1',
          input.sessionId,
        ),
      ),
    }),
  );
  const { histories, fileEdits } = recovery;
  const proofs = admission.toolHistoryProofs;
  if (
    !Array.isArray(proofs) ||
    proofs.length !== histories.length ||
    new Set(proofs.map((proof) => proof.executionId)).size !== proofs.length ||
    histories.some(
      (history) =>
        !proofs.some(
          (proof) =>
            proof.executionId === history.executionId &&
            proof.bindingDigest === history.bindingDigest,
        ),
    )
  )
    throw new AgentError('recovery_tool_history_changed');
  for (const history of histories) {
    const tool = db.row('SELECT * FROM execution WHERE id=?', history.executionId);
    if (!tool) throw new AgentError('session_recovery_required');
    const edit = fileEdits.get(history.executionId);
    if (edit) {
      verifyReconciledEdit(db, tool, String(saved.command_id), edit);
      continue;
    }
    const result = JSON.parse(String(tool.result_json));
    if (result?.reconciliationCommandId !== saved.command_id)
      throw new AgentError('session_recovery_required');
    if (
      (tool.state !== 'cancelled' && tool.state !== 'outcome_unknown') ||
      !matchesReconciledResult(tool.state, result.code)
    )
      throw new AgentError('session_recovery_required');
    if (shouldRecordToolReceipt(history, incomplete, result.code))
      db.appendMessage(
        history.sessionId,
        history.runId,
        {
          content: reconciledToolHistoryText(tool.state, result),
          toolCallId: history.callId,
          sourceIds: [history.executionId],
        },
        'tool',
      );
  }
  finishRecoveryHistory(
    db,
    { expectedStoreId: input.expectedStoreId, commandId: String(saved.command_id) },
    recovery,
    incomplete,
    admission.stoppedModelProofs,
  );
  db.run('DELETE FROM session_reconciliation WHERE root_session_id=?', input.sessionId);
}
