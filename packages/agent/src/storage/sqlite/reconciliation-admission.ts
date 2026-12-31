import type { AcceptCommandInput } from '../port';
import { matchesReconciledResult, reconciledToolHistoryText } from '../recovery-history';
import { AgentError } from '../types';
import { recordStoppedTools, userStopCommand } from './cancel-operations';
import {
  markRolledBackModelStep,
  modelStepTools,
  uncommittedModelStep,
} from './model-step-rollback';
import type { SqliteOperations } from './operations';
import { readReconciledInputHistory, validateStoppedModelProofs } from './recovery-history';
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
  const { histories, stoppedBatches, rollbackModels } = withReconciledFrontier(
    db,
    { ...input, expectedOwnerGeneration: admission.expectedOwnerGeneration },
    () => ({
      ...readReconciledInputHistory(db, input),
      rollbackModels: db
        .rows(
          'SELECT r.id FROM run r JOIN session s ON s.id=r.session_id WHERE s.root_id=? AND r.is_active=1',
          input.sessionId,
        )
        .flatMap(({ id }) => {
          if (userStopCommand(db, String(id))) return [];
          const model = uncommittedModelStep(db, String(id));
          return model ? [model] : [];
        }),
    }),
  );
  const rollbackToolIds = new Set(
    rollbackModels.flatMap((model) => modelStepTools(db, model).map((tool) => String(tool.id))),
  );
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
  const stoppedByModel = validateStoppedModelProofs(stoppedBatches, admission.stoppedModelProofs);
  for (const history of histories) {
    const tool = db.row('SELECT * FROM execution WHERE id=?', history.executionId);
    if (tool?.state !== 'cancelled' && tool?.state !== 'outcome_unknown')
      throw new AgentError('session_recovery_required');
    const result = JSON.parse(String(tool.result_json));
    if (
      !matchesReconciledResult(tool.state, result.code) ||
      result.reconciliationCommandId !== saved.command_id
    )
      throw new AgentError('session_recovery_required');
    if (!rollbackToolIds.has(history.executionId))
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
  for (const batch of stoppedByModel.values())
    recordStoppedTools(db, input.expectedStoreId, batch, String(saved.command_id));
  for (const model of rollbackModels) markRolledBackModelStep(db, model, modelStepTools(db, model));
  db.run('DELETE FROM session_reconciliation WHERE root_session_id=?', input.sessionId);
}
