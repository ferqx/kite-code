import type { DispatchInput, PermissionControlRead } from '../port';
import { AgentError } from '../types';
import { assertHumanWorkDispatch } from './human-work-control';
import type { SqliteOperations } from './operations';
import { getSessionExecutionRoot } from './session-execution-root';

type Row = Record<string, string | number | bigint | null | undefined>;
/** Called inside markDispatching's owner transaction; proof never supplies subject or Store identity. */
export function verifyHostControlDispatch(
  db: SqliteOperations,
  execution: Row,
  input: DispatchInput,
): void {
  assertHumanWorkDispatch(db, execution as Parameters<typeof assertHumanWorkDispatch>[1]);
  const root = getSessionExecutionRoot(db, { sessionId: String(execution.session_id) });
  const workspace = db.row('SELECT root_uri FROM workspace WHERE id=?', root.workspaceId);
  if (
    (root.epoch !== '0' || root.effectiveRootUri !== workspace?.root_uri) &&
    !input.authorization.controlReads?.some(
      (read) =>
        read.kind === 'session.execution_root' && read.scope === `session:${execution.session_id}`,
    )
  )
    throw new AgentError('execution_root_read_required');
  verifyControls(
    db,
    execution,
    input.expectedStoreId,
    input.authorization.controlReads,
    root.epoch,
  );
}
export function verifyHostControlReads(
  db: SqliteOperations,
  execution: Row,
  expectedStoreId: string,
  reads: readonly PermissionControlRead[] | undefined,
): void {
  verifyControls(db, execution, expectedStoreId, reads);
}
function verifyControls(
  db: SqliteOperations,
  execution: Row,
  expectedStoreId: string,
  reads: readonly PermissionControlRead[] | undefined,
  epoch?: string,
): void {
  if (reads === undefined) return; // Explicit injected policies need not read persistent controls.
  if (!Array.isArray(reads) || reads.length > 4)
    throw new AgentError('invalid_permission_control_reads');
  if (!reads.length) return;
  const binding = db.row(
    `SELECT c.subject_id, s.id, s.workspace_id, s.root_id
     FROM command c
     JOIN session s ON s.id=?
     JOIN workspace w ON w.id=s.workspace_id AND json_type(w.metadata_json,'$.removal') IS NULL
     JOIN session root ON root.id=s.root_id AND root.parent_id IS NULL AND root.workspace_id=s.workspace_id
     JOIN session owner ON owner.id=c.session_id AND owner.root_id=root.id AND owner.workspace_id=s.workspace_id
     WHERE c.id=? AND c.origin_store_id=?`,
    execution.session_id!,
    execution.origin_command_id!,
    expectedStoreId,
  );
  if (!binding || execution.origin_store_id !== expectedStoreId)
    throw new AgentError('permission_control_scope_denied');
  const seen = new Set<string>();
  for (const read of reads) {
    if (
      !read ||
      typeof read !== 'object' ||
      Array.isArray(read) ||
      Object.keys(read).some((key) => !['kind', 'scope', 'revision'].includes(key)) ||
      !['permission.mode', 'workspace.trust', 'session.execution_root'].includes(read.kind) ||
      typeof read.scope !== 'string' ||
      read.scope.length < 1 ||
      read.scope.length > 256 ||
      typeof read.revision !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(read.revision) ||
      BigInt(read.revision) > 9223372036854775807n
    )
      throw new AgentError('invalid_permission_control_reads');
    const identity = JSON.stringify([read.kind, read.scope]);
    if (seen.has(identity)) throw new AgentError('invalid_permission_control_reads');
    seen.add(identity);
    if (read.kind === 'session.execution_root') {
      if (read.scope !== `session:${binding.id}`)
        throw new AgentError('permission_control_scope_denied');
      if (
        (epoch ?? getSessionExecutionRoot(db, { sessionId: String(binding.id) }).epoch) !==
        read.revision
      )
        throw new AgentError('permission_control_changed');
      continue;
    }
    if (read.kind === 'permission.mode') {
      if (read.scope !== 'user' && read.scope !== `session:${binding.root_id}`)
        throw new AgentError('permission_control_scope_denied');
      if (read.scope !== 'user') {
        const creator = db.row(
          "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
          binding.root_id!,
        );
        if (!creator || creator.subject_id !== binding.subject_id)
          throw new AgentError('permission_control_scope_denied');
      }
    } else if (read.scope !== `workspace:${binding.workspace_id}`)
      throw new AgentError('permission_control_scope_denied');
    // Same definition as readHostControl, including user default selected across roots.
    const current =
      read.kind === 'permission.mode' && read.scope === 'user'
        ? db.row(
            "SELECT rowid AS revision FROM host_mutation WHERE origin_store_id=? AND subject_id=? AND kind='permission.mode' AND state='applied' AND json_extract(safe_request_json,'$.makeDefault')=1 ORDER BY rowid DESC LIMIT 1",
            expectedStoreId,
            binding.subject_id!,
          )
        : db.row(
            "SELECT rowid AS revision FROM host_mutation WHERE origin_store_id=? AND subject_id=? AND kind=? AND scope=? AND state='applied' ORDER BY rowid DESC LIMIT 1",
            expectedStoreId,
            binding.subject_id!,
            read.kind,
            read.scope,
          );
    if (String(current?.revision ?? '0') !== read.revision)
      throw new AgentError('permission_control_changed');
  }
}
