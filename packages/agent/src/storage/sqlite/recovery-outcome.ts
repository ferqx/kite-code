import type { SqliteOperations } from './operations';
import { unpublishedRootSwitch } from './session-execution-root';

// Both recovery entry points settle the same evidence. Only the command
// envelope and the ability to resume the original frontier differ.
export function recoveryOutcome(
  db: SqliteOperations,
  execution: Record<string, string | number | bigint | null>,
  storeId: string,
  uncertainBatch: boolean,
  unstartedCode: 'owner_lost_before_dispatch' | 'recovery_cancelled_unstarted',
) {
  // Reconciliation preserves the resumable checkpoint and reports an
  // undispatched Model as cancelled. Explicit interruption ends its Run.
  const unstarted =
    !uncertainBatch &&
    execution.state === 'planned' &&
    execution.dispatched === 0n &&
    execution.origin_store_id === storeId;
  if (
    execution.kind === 'model' &&
    (!unstarted || unstartedCode === 'recovery_cancelled_unstarted')
  )
    return { state: 'failed', code: 'model_interrupted' } as const;
  if (unstarted) return { state: 'cancelled', code: unstartedCode } as const;
  if (
    !uncertainBatch &&
    execution.origin_store_id === storeId &&
    unpublishedRootSwitch(db, execution)
  )
    return { state: 'cancelled', code: 'recovery_switch_not_activated' } as const;
  return { state: 'outcome_unknown', code: 'recovery_outcome_unknown' } as const;
}
