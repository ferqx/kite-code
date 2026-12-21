import { verifiedJobProofPredicate } from './job-reconcile-operations';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;

/** A recovery receipt reports the partials of the executions it is interrupting.
 * Earlier attempts remain durable history and do not spend this frontier's budget.
 */
export function recoveryPartialMessageIds(db: SqliteOperations, executions: readonly Row[]) {
  return executions
    .flatMap((execution) => {
      if (execution.kind !== 'model' || execution.run_id === null) return [];
      const row = db.row(
        "SELECT id FROM message WHERE id=? AND session_id=? AND run_id=? AND role='assistant' AND status='incomplete'",
        `partial_${execution.id}`,
        execution.session_id!,
        execution.run_id!,
      );
      return row ? [String(row.id)] : [];
    })
    .sort();
}

/** A confirmed Job reconciliation preserves the original outcome_unknown row
 * and its receipt for audit, but that row is not an unresolved effect anymore.
 */
export function unresolvedRecoveryExecutions(db: SqliteOperations, rootSessionId: string) {
  return db.rows(
    `SELECT e.id FROM execution e WHERE e.root_session_id=? AND e.state='outcome_unknown'
      AND ${verifiedJobProofPredicate('e')} ORDER BY e.id LIMIT 4097`,
    rootSessionId,
  );
}
