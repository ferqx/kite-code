import type { ExecutionRecord } from '../types';
import type { SqliteOperations } from './operations';

// Match the environment directory's first carrier per child, including deleted siblings.
// A new child has no carrier yet. Old receipts use the same order up to their own carrier.
export function childIconSlot(db: SqliteOperations, parentId: string, before?: bigint) {
  const count = db.row(
    `SELECT count(DISTINCT child_session_id) AS siblings FROM execution
     WHERE session_id=? AND kind='job' AND child_session_id IS NOT NULL
       AND adapter_id!='agent/session-title' ${before === undefined ? '' : 'AND rowid<?'}`,
    parentId,
    ...(before === undefined ? [] : [before]),
  );
  return Number(count!.siblings);
}

export function spawnDisplay(db: SqliteOperations, tool: ExecutionRecord) {
  const row = db.row(
    `SELECT e.id,e.child_session_id,e.rowid AS position,
            json_extract(c.receipt_json,'$.iconSlot') AS slot
     FROM execution e JOIN command c ON c.id=e.origin_command_id
     WHERE e.parent_execution_id=? AND e.session_id=? AND e.origin_store_id=?
       AND e.kind='job' AND e.child_session_id IS NOT NULL AND e.predecessor_execution_id IS NULL
       AND c.kind='operation.agent' AND c.extension_id='builtin.task' AND c.status='applied'
       AND c.session_id=e.session_id AND c.origin_store_id=e.origin_store_id
       AND json_extract(c.receipt_json,'$.executionId')=e.id
       AND json_extract(c.receipt_json,'$.childSessionId')=e.child_session_id`,
    tool.id,
    tool.sessionId,
    tool.originStoreId,
  );
  if (!row) return;
  const iconSlot =
    row.slot === null ? childIconSlot(db, tool.sessionId, BigInt(row.position!)) : Number(row.slot);
  if (!Number.isSafeInteger(iconSlot) || iconSlot < 0) return;
  return { dispatchId: String(row.id), childSessionId: String(row.child_session_id), iconSlot };
}
