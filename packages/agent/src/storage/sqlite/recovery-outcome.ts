import { canonicalJson } from '../../json';
import { AgentError } from '../types';
import type { RecoveredFileEdit } from './file-edit-batch-recovery';
import type { SqliteOperations } from './operations';
import type { Row } from './operations/contracts';
import { unpublishedRootSwitch } from './session-execution-root';

// Both recovery entry points settle the same evidence. Only the command
// envelope and the ability to resume the original frontier differ.
export function recoveryOutcome(
  db: SqliteOperations,
  execution: Row,
  storeId: string,
  edit: RecoveredFileEdit | undefined,
  unstartedCode: 'owner_lost_before_dispatch' | 'recovery_cancelled_unstarted',
) {
  if (edit)
    return {
      state: edit.outcome,
      code: edit.outcome === 'cancelled' ? unstartedCode : edit.details.code,
    };
  // Reconciliation preserves the resumable checkpoint and reports an
  // undispatched Model as cancelled. Explicit interruption ends its Run.
  const unstarted =
    execution.state === 'planned' &&
    execution.dispatched === 0n &&
    execution.origin_store_id === storeId;
  if (
    execution.kind === 'model' &&
    (!unstarted || unstartedCode === 'recovery_cancelled_unstarted')
  )
    return { state: 'failed', code: 'model_interrupted' } as const;
  if (unstarted) return { state: 'cancelled', code: unstartedCode } as const;
  if (execution.origin_store_id === storeId && unpublishedRootSwitch(db, execution))
    return { state: 'cancelled', code: 'recovery_switch_not_activated' } as const;
  return { state: 'outcome_unknown', code: 'recovery_outcome_unknown' } as const;
}

export function reconciliationResult(
  db: SqliteOperations,
  execution: Row,
  commandId: string,
  storeId: string,
  edit?: RecoveredFileEdit,
) {
  const { state, code } = recoveryOutcome(
    db,
    execution,
    storeId,
    edit,
    'owner_lost_before_dispatch',
  );
  const result = canonicalJson({
    code,
    incomplete: execution.kind === 'model',
    reconciliationCommandId: commandId,
    evidenceSource: 'owner_lost',
    ...edit,
  });
  return { state, result };
}

/** Only an open, verified checkpoint can still have the old generic
 * cancellation. Its historical observation receipt remains immutable. */
export function verifyReconciledEdit(
  db: SqliteOperations,
  tool: Row,
  commandId: string,
  edit: RecoveredFileEdit,
) {
  const { state, result } = reconciliationResult(
    db,
    tool,
    commandId,
    String(tool.origin_store_id),
    edit,
  );
  if (tool.state === state && tool.result_json === result) return;
  if (
    edit.outcome === 'outcome_unknown' ||
    tool.dispatched !== 0n ||
    tool.state !== 'cancelled' ||
    tool.result_json !==
      canonicalJson({
        code: 'owner_lost_before_dispatch',
        incomplete: false,
        reconciliationCommandId: commandId,
        evidenceSource: 'owner_lost',
      })
  )
    throw new AgentError('session_recovery_required');
  if (BigInt(tool.result_revision!) >= 9223372036854775807n)
    throw new AgentError('sequence_exhausted');
  db.run(
    'UPDATE execution SET state=?,result_json=?,result_revision=result_revision+1 WHERE id=?',
    state,
    result,
    tool.id!,
  );
  db.event(String(tool.session_id), String(tool.id), 'execution.finished');
  db.run(
    'UPDATE execution SET completed_cursor=(SELECT last_change_cursor FROM storage_meta WHERE singleton=1) WHERE id=?',
    tool.id!,
  );
}
