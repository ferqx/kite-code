import { dispatchScopeLeaves } from '../../permissions/dispatch-scope';
import type { DispatchInput } from '../port';
import { AgentError, type Json } from '../types';
import type { SqliteOperations } from './operations';
import { proof } from './permission-grants';

const record = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

/** Run inside the consumer's dispatch transaction. The source grant proves only
 * access to the live transport. It is never the consumer's business approval. */
export function verifyMcpBorrow(db: SqliteOperations, input: DispatchInput) {
  const snapshot = input.authorization.snapshot;
  if (!snapshot || !JSON.stringify(snapshot).includes('"mcpBorrowProof"')) return;
  for (const leaf of dispatchScopeLeaves(snapshot, 'permission_grant_unverifiable')) {
    const capability = record(leaf.data.capability);
    if (!capability || !Object.hasOwn(capability, 'mcpBorrowProof')) continue;
    const binding = record(capability.mcpBorrowProof);
    if (
      leaf.namespace !== 'builtin.permissions' ||
      !binding ||
      typeof binding.sessionId !== 'string' ||
      typeof binding.grantId !== 'string' ||
      typeof binding.connectionExecutionId !== 'string' ||
      typeof binding.identity !== 'string' ||
      typeof binding.serverId !== 'string' ||
      typeof capability.definitionId !== 'string' ||
      !(
        (typeof capability.mcpRegistration === 'string' &&
          /^[a-f0-9]{64}$/.test(capability.mcpRegistration) &&
          capability.definitionId.startsWith('mcp.' + binding.serverId + '.')) ||
        (capability.definitionId === 'mcp.connect' &&
          capability.definitionVersion === '1' &&
          capability.safeRead === true)
      ) ||
      typeof capability.definitionVersion !== 'string' ||
      capability.hardAllowed !== true ||
      leaf.data.workspaceTrust !== true
    )
      throw new AgentError('permission_grant_unverifiable');
    const source = db.row(
      `SELECT g.* FROM permission_grant g
       JOIN execution p ON p.id=g.execution_id
       JOIN execution j ON j.parent_execution_id=p.id
       JOIN execution t ON t.id=?
       JOIN command c ON c.id=t.origin_command_id
       JOIN execution carrier ON carrier.child_session_id=t.session_id
       JOIN execution spawn ON spawn.id=carrier.parent_execution_id
       JOIN run parent_run ON parent_run.id=spawn.run_id
       JOIN command delegator ON delegator.id=spawn.origin_command_id
       JOIN session s ON s.id=t.session_id
       JOIN session root ON root.id=g.session_id AND root.delete_requested=0
         AND root.stop_boundary<p.root_work_seq
       JOIN run r ON r.id=t.run_id
       WHERE g.id=? AND g.origin_store_id=? AND g.session_id=? AND g.revoked_seq IS NULL
       AND g.subject_id=c.subject_id AND g.workspace_id=s.workspace_id
       AND json_extract(g.payload_json,'$.contractId') IN ('builtin.mcp.task-connection','builtin.mcp.session-connection')
       AND json_extract(g.payload_json,'$.scope.identity')=?
       AND json_extract(g.payload_json,'$.scope.serverId')=?
       AND p.session_id=g.session_id AND p.root_session_id=g.session_id AND p.origin_store_id=g.origin_store_id
       AND p.kind='tool' AND p.adapter_id='mcp.connect' AND p.dispatched=1 AND p.state='succeeded'
       AND json_extract(p.dispatch_authorization_json,'$.grant.grantId')=g.id
       AND j.id=? AND j.kind='job' AND j.adapter_id='mcp.source.connection' AND j.definition_version='1'
       AND j.origin_store_id=p.origin_store_id AND j.session_id=p.session_id AND j.dispatched=1
       AND j.state='running' AND j.cancel_requested=0 AND json_extract(j.intent_json,'$.serverId')=json_extract(p.intent_json,'$.serverId')
       AND json_extract(j.intent_json,'$.serverId')=json_extract(g.payload_json,'$.scope.serverId')
       AND s.parent_id=g.session_id AND s.root_id=g.session_id AND s.delete_requested=0
       AND t.cancel_requested=0 AND s.stop_boundary<t.root_work_seq AND t.kind='tool' AND t.adapter_id=? AND t.definition_version=? AND t.origin_store_id=g.origin_store_id
       AND c.origin_store_id=t.origin_store_id AND c.session_id=t.session_id AND c.status='applied'
       AND j.root_work_command_id=p.root_work_command_id AND j.root_work_seq=p.root_work_seq
       AND j.root_session_id=p.session_id AND t.parent_execution_id=carrier.id
       AND (t.adapter_id<>'mcp.connect' OR (carrier.adapter_id='agent/general'
         AND json_extract(t.intent_json,'$.serverId')=json_extract(g.payload_json,'$.scope.serverId')
         AND (SELECT COUNT(*) FROM json_each(t.intent_json))=1))
       AND c.kind='child.start' AND c.cancelled=0 AND c.id=r.origin_command_id
       AND json_extract(c.request_json,'$.parentExecutionId')=carrier.id
       AND carrier.session_id=p.session_id AND carrier.origin_store_id=p.origin_store_id
       AND carrier.state='running' AND carrier.dispatched=1 AND carrier.cancel_requested=0
       AND carrier.kind='job' AND carrier.adapter_id IN ('agent/general','agent/explore')
       AND carrier.adapter_id='agent/'||json_extract(carrier.child_configuration_json,'$.id')
       AND carrier.definition_version=json_extract(carrier.child_configuration_json,'$.version')
       AND json_extract(c.request_json,'$.configurationId')=json_extract(carrier.child_configuration_json,'$.id')
       AND json_extract(c.request_json,'$.configurationVersion')=carrier.definition_version
       AND r.origin_store_id=g.origin_store_id AND parent_run.origin_store_id=g.origin_store_id
       AND delegator.origin_store_id=g.origin_store_id AND delegator.status='applied' AND spawn.kind='tool'
       AND spawn.adapter_id='task.spawn' AND spawn.dispatched=1 AND spawn.state='succeeded'
       AND spawn.cancel_requested=0 AND spawn.session_id=p.session_id AND spawn.origin_store_id=p.origin_store_id
       AND delegator.subject_id=g.subject_id AND delegator.session_id=p.session_id AND delegator.cancelled=0
       AND parent_run.session_id=p.session_id AND parent_run.cancel_requested=0
       AND (parent_run.is_active=1 OR parent_run.status='completed')
       AND parent_run.root_work_command_id=t.root_work_command_id AND parent_run.root_work_seq=t.root_work_seq
       AND spawn.root_work_command_id=t.root_work_command_id AND spawn.root_work_seq=t.root_work_seq
       AND carrier.root_work_command_id=t.root_work_command_id AND carrier.root_work_seq=t.root_work_seq
       AND t.root_session_id=g.session_id AND r.root_work_command_id=t.root_work_command_id
       AND r.root_work_seq=t.root_work_seq AND r.session_id=s.id AND r.is_active=1 AND r.cancel_requested=0
       AND ((json_extract(g.payload_json,'$.contractId')='builtin.mcp.session-connection' AND t.root_work_seq>=p.root_work_seq)
         OR (json_extract(g.payload_json,'$.scope.task.rootSessionId')=g.session_id AND
            ((json_extract(g.payload_json,'$.scope.liveOwnerExecutionId')=p.id AND t.root_work_seq>=p.root_work_seq)
             OR (json_type(g.payload_json,'$.scope.liveOwnerExecutionId') IS NULL AND spawn.run_id=p.run_id
               AND t.root_work_command_id=p.root_work_command_id AND t.root_work_seq=p.root_work_seq))))`,
      input.executionId,
      binding.grantId,
      input.expectedStoreId,
      binding.sessionId,
      binding.identity,
      binding.serverId,
      binding.connectionExecutionId,
      capability.definitionId,
      capability.definitionVersion,
    );
    if (!source) throw new AgentError('permission_grant_changed');
    proof(db, source);
  }
}
