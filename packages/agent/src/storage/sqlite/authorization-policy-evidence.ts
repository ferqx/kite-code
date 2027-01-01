import { createHash, randomUUID } from 'node:crypto';
import type { PermissionDecision } from '../../extensions';
import { canonicalJson } from '../../json';
import { isShellHandoffContract, selectedApprovalOption } from '../../permission-grants';
import { dispatchScopeLeaves } from '../../permissions/dispatch-scope';
import { isAutoWorktreeDecision } from '../../permissions/worktree-authorization';
import { shellOperationKey } from '../../shell-input';
import type { AutoAuthorizationEvidence, DispatchInput, Store } from '../port';
import { AgentError, type ExecutionAuthorizationObservation, type Json } from '../types';
import { authorizationCheckFact, verifyAuthorizationCheckDispatch } from './authorization-check';
import { assertCurrentChildPurpose } from './child-operations';
import { assertNoExecutionGroupFence } from './execution-group-safety';
import { verifyInteractionDispatch } from './interaction-operations';
import type { SqliteOperations } from './operations';
import { verifyPermissionGrantDispatch } from './permission-grants';
import { verifyActionReview } from './shell-review';
import { worktreeAuthorizationBoundary } from './worktree-authorization';

type Row = Record<string, string | number | bigint | null>;
const hash = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const obj = (value: unknown): Record<string, Json> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AgentError('authorization_policy_unverifiable');
  return value as Record<string, Json>;
};
const parsed = (value: unknown) => obj(JSON.parse(String(value)));
const reviewFingerprint = (payload: Record<string, Json>): Json =>
  payload.review ? (obj(payload.review).fingerprint ?? null) : null;
/** The selected owner computed this proof from both exact inputs; SQL checks identities only. */
function trustedParentBridge(
  db: SqliteOperations,
  job: Row,
  tool: Row,
  preparation: Json | undefined,
): boolean {
  if (
    !preparation ||
    job.parent_execution_id !== tool.id ||
    job.kind !== 'job' ||
    tool.kind !== 'tool'
  )
    return false;
  const proof = obj(preparation);
  const origin = db.row('SELECT * FROM command WHERE id=?', job.origin_command_id!);
  return (
    proof.parentExecutionId === tool.id &&
    proof.parentInputDigest === hash(JSON.parse(String(tool.intent_json))) &&
    typeof proof.operationDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(proof.operationDigest) &&
    Array.isArray(proof.parentBindings) &&
    proof.parentBindings.some((value) => {
      const binding = obj(value);
      return (
        binding.kind === tool.kind &&
        binding.definitionId === tool.adapter_id &&
        binding.definitionVersion === tool.definition_version
      );
    }) &&
    origin?.kind === 'operation.job' &&
    proof.cancelWithParent === Boolean(job.cancel_with_parent)
  );
}

function sameReviewFamily(a: Json | undefined, b: Json | undefined): boolean {
  if (!a || !b) return false;
  const left = obj(a),
    right = obj(b);
  return (
    left.contractRef === right.contractRef && left.configurationDigest === right.configurationDigest
  );
}
function autoScope(snapshot: Json): boolean {
  const leaves = [
    ...dispatchScopeLeaves(
      snapshot as unknown as NonNullable<DispatchInput['authorization']['snapshot']>,
      'authorization_policy_unverifiable',
    ),
  ];
  return (
    leaves.length > 0 &&
    leaves.every(
      ({ namespace, data }) => namespace === 'builtin.permissions' && data.mode === 'auto',
    )
  );
}

/** A Shell handoff covers this Tool only. Recheck it before the exact attached Job inherits it. */
function shellHandoff(db: SqliteOperations, parent: Row, accepted: Record<string, Json>) {
  if (
    !accepted.grant ||
    !parent.dispatched ||
    accepted.allowed !== true ||
    accepted.materialReviewed !== true ||
    !autoScope(accepted.snapshot!) ||
    !isShellHandoffContract(obj(obj(accepted.grant).offer).contractId)
  )
    return false;
  const input = {
    expectedStoreId: String(parent.origin_store_id),
    executionId: String(parent.id),
    authorization: accepted,
  } as unknown as DispatchInput;
  verifyPermissionGrantDispatch(db, input);
  verifyAuthorizationCheckDispatch(db, input);
  return true;
}

/** A currently valid human scope grant approves this Tool, not previously inspected code bytes. */
function parentGrant(db: SqliteOperations, parent: Row, accepted: Record<string, Json>) {
  const grant = obj(accepted.grant);
  const offer = grant.offer ? obj(grant.offer) : null;
  const binding = grant.binding ? obj(grant.binding) : null;
  const permission =
    offer && binding && Array.isArray(offer.policyBindings)
      ? offer.policyBindings.find((value) => {
          const candidate = obj(value);
          return canonicalJson(candidate.capability!) === canonicalJson(binding);
        })
      : null;
  if (
    !parent.dispatched ||
    accepted.allowed !== true ||
    !permission ||
    obj(permission).satisfiesCheck !== true ||
    obj(permission).requireApproval === true ||
    !autoScope(accepted.snapshot!)
  )
    throw new AgentError('authorization_policy_changed');
  verifyPermissionGrantDispatch(db, {
    expectedStoreId: String(parent.origin_store_id),
    executionId: String(parent.id),
    authorization: accepted,
  } as unknown as DispatchInput);
  return grant;
}

/** Stable authority changes only; reviewer/model telemetry never revokes its own evidence. */
export function autoAuthorizationContext(db: SqliteOperations, target: Row): string {
  const commands = db.rows(
    "SELECT id,request_digest,cancelled FROM command WHERE origin_store_id=? AND root_work_command_id=? AND (id=? OR (kind='child.start' AND session_id=?) OR (kind='input.steer' AND status='applied')) ORDER BY session_id,seq",
    target.origin_store_id!,
    target.root_work_command_id!,
    target.root_work_command_id!,
    target.session_id!,
  );
  const refusals = db.rows(
    "SELECT id,result_revision FROM execution WHERE origin_store_id=? AND session_id=? AND root_work_command_id=? AND state='failed' AND COALESCE(json_extract(result_json,'$.code'),json_extract(result_json,'$.details.code')) IN ('approval_denied','permission_denied') ORDER BY id",
    target.origin_store_id!,
    target.session_id!,
    target.root_work_command_id!,
  );
  return hash({
    origin: commands.map((r) => [String(r.id), String(r.request_digest), Boolean(r.cancelled)]),
    refusals: refusals.map((r) => [String(r.id), String(r.result_revision)]),
  });
}

export function currentTarget(
  db: SqliteOperations,
  input: Pick<
    Parameters<Store['resolveAutoAuthorization']>[0],
    'expectedStoreId' | 'owner' | 'targetExecutionId'
  >,
  phase: 'planned' | 'shell_recovery' = 'planned',
) {
  db.identity(input.expectedStoreId);
  const target = db.row('SELECT * FROM execution WHERE id=?', input.targetExecutionId);
  if (
    !target ||
    target.origin_store_id !== input.expectedStoreId ||
    !['tool', 'job'].includes(String(target.kind)) ||
    (phase === 'shell_recovery'
      ? target.kind !== 'job' ||
        target.adapter_id !== 'shell.command' ||
        target.state !== 'running' ||
        !target.dispatched
      : target.state !== 'planned' || !!target.dispatched) ||
    target.cancel_requested ||
    String(target.owner_generation) !== input.owner.generation
  )
    throw new AgentError('authorization_policy_target_unavailable');
  db.owner(input.owner, String(target.session_id));
  assertCurrentChildPurpose(db, String(target.session_id));
  db.active(
    input.owner,
    String(target.origin_command_id),
    target.run_id === null ? null : String(target.run_id),
  );
  db.ancestors(input.owner, String(target.id));
  assertNoExecutionGroupFence(db, String(target.session_id));
  return target;
}

function bridgePolicy(snapshot: Json): Json {
  const tree = obj(snapshot);
  if (tree.namespace === 'builtin.business.permissions') {
    const data = obj(tree.data);
    return {
      ...tree,
      data: {
        ...data,
        current: bridgePolicy(data.current!),
        gate: data.gate!,
      },
    };
  }
  if (tree.namespace === 'agent.permission-intersection') {
    const data = obj(tree.data);
    if (!Array.isArray(data.policies)) throw new AgentError('authorization_policy_unverifiable');
    return {
      namespace: tree.namespace,
      version: tree.version!,
      policies: data.policies.map((p) => {
        const leaf = obj(p);
        return { scope: leaf.scope!, snapshot: bridgePolicy(leaf.snapshot!) };
      }),
    };
  }
  const data = obj(tree.data),
    capability = obj(data.capability);
  if (tree.namespace !== 'builtin.permissions' || capability.hardAllowed !== true)
    throw new AgentError('authorization_policy_unverifiable');
  return {
    namespace: tree.namespace,
    version: tree.version!,
    mode: data.mode!,
    workspaceTrust: data.workspaceTrust!,
    policyRevision: data.policyRevision!,
    effects:
      capability.kind === 'tool' && Array.isArray(capability.effects)
        ? capability.effects.filter((e) => e !== 'record_write').sort()
        : capability.effects!,
    executionScope: capability.executionScope ?? null,
    autoReviewKey: capability.autoReviewKey ?? null,
  };
}

function sameScope(a: Row, b: Row) {
  return (
    a.origin_store_id === b.origin_store_id &&
    a.session_id === b.session_id &&
    a.root_work_command_id === b.root_work_command_id &&
    a.root_work_seq === b.root_work_seq &&
    a.owner_generation === b.owner_generation
  );
}

/** An observed intervening effect invalidates inference about mutable command inputs. */
function interveningEffect(db: SqliteOperations, original: Row, check: Row, target: Row): boolean {
  if (check.completed_cursor === null || check.completed_cursor === undefined) return true;
  const rows = db.rows(
    "SELECT * FROM execution WHERE origin_store_id=? AND root_work_command_id=? AND kind IN ('tool','job') AND dispatched=1 AND id<>? AND id<>? AND (completed_cursor>? OR state IN ('dispatching','running','outcome_unknown'))",
    original.origin_store_id!,
    original.root_work_command_id!,
    original.id!,
    target.id!,
    check.completed_cursor,
  );
  return rows.some((row) => {
    try {
      if (sameApprovedEffect(db, row, original, check)) return false;
      const accepted = parsed(row.dispatch_authorization_json);
      const leaves = [
        ...dispatchScopeLeaves(
          accepted.snapshot as unknown as NonNullable<DispatchInput['authorization']['snapshot']>,
          'authorization_policy_unverifiable',
        ),
      ];
      return (
        !leaves.length ||
        leaves.some(({ data }) => {
          const effects = obj(data.capability).effects;
          return (
            !Array.isArray(effects) || effects.some((e) => e !== 'read' && e !== 'record_write')
          );
        })
      );
    } catch {
      return true;
    }
  });
}

function checkSource(db: SqliteOperations, target: Row, checkId: string) {
  const check = db.row('SELECT * FROM execution WHERE id=?', checkId);
  const command = check && db.row('SELECT * FROM command WHERE id=?', check.origin_command_id!);
  if (
    !check ||
    !command ||
    check.parent_execution_id !== target.id ||
    command.kind !== 'authorization.check'
  )
    throw new AgentError('authorization_policy_unverifiable');
  const payload = obj(parsed(command.request_json).input);
  const fact = authorizationCheckFact(
    db,
    String(target.id),
    checkId,
    String(payload.policyRevision),
  );
  if (
    db.row(
      "SELECT id FROM command WHERE kind='authorization.invalidate' AND status='applied' AND cancelled=0 AND json_extract(receipt_json,'$.checkExecutionId')=?",
      checkId,
    )
  )
    throw new AgentError('authorization_policy_changed');
  return { ...fact, check };
}

/** Original sealed binding only; callers separately check current authority and source eligibility. */
function sealedPolicy(
  db: SqliteOperations,
  id: string,
): { payload: Record<string, Json>; target: Row } {
  const command = db.row('SELECT * FROM command WHERE id=?', id);
  if (command?.kind !== 'authorization.policy' || command.status !== 'applied' || command.cancelled)
    throw new AgentError('authorization_policy_unverifiable');
  const request = parsed(command.request_json),
    payload = obj(request.input);
  const target = db.row('SELECT * FROM execution WHERE id=?', String(payload.targetExecutionId));
  if (
    !target ||
    request.kind !== 'authorization.policy' ||
    request.parentExecutionId !== target.id ||
    command.origin_store_id !== target.origin_store_id ||
    command.session_id !== target.session_id ||
    command.root_work_command_id !== target.root_work_command_id ||
    command.root_work_seq !== target.root_work_seq ||
    command.request_digest !== hash(request) ||
    command.operation_key !== `policy/${hash(payload)}` ||
    parsed(command.receipt_json).policyEvidenceId !== command.id ||
    payload.inputDigest !== hash(JSON.parse(String(target.intent_json))) ||
    payload.sourceDigest !== hash(JSON.parse(String(target.decision_source_json))) ||
    payload.ownerGeneration !== String(target.owner_generation)
  )
    throw new AgentError('authorization_policy_changed');
  const origin = db.row('SELECT * FROM command WHERE id=?', target.origin_command_id!);
  if (!origin || origin.subject_id !== command.subject_id || origin.cancelled)
    throw new AgentError('authorization_policy_changed');
  return { payload, target };
}

/**
 * Only completed executions sealed to this exact original approval may be excluded.
 * This deliberately avoids evidence(), whose live effect scan would recurse here.
 */
function sameApprovedEffect(db: SqliteOperations, row: Row, original: Row, check: Row): boolean {
  if (row.state !== 'succeeded' || row.cancel_requested || !sameScope(row, original)) return false;
  const accepted = parsed(row.dispatch_authorization_json);
  if (accepted.allowed !== true || typeof accepted.policyEvidenceId !== 'string') return false;
  const proof = sealedPolicy(db, accepted.policyEvidenceId);
  if (
    proof.target.id !== row.id ||
    proof.payload.policyRevision !== accepted.revision ||
    canonicalJson(proof.payload.snapshot!) !== canonicalJson(accepted.snapshot!) ||
    canonicalJson(proof.payload.controlReads!) !== canonicalJson(accepted.controlReads ?? null)
  )
    return false;
  const checked = checkSource(db, original, String(check.id));
  const originalAccepted = parsed(original.dispatch_authorization_json);
  if (
    checked.result.decision !== 'approve_once' ||
    checked.payload.requireApproval ||
    originalAccepted.allowed !== true ||
    originalAccepted.checkExecutionId !== check.id
  )
    return false;
  let tool = row,
    toolProof = proof;
  if (row.kind === 'job') {
    const source = obj(proof.payload.source);
    if (source.kind === 'check') {
      return (
        row.parent_execution_id === original.id &&
        original.kind === 'tool' &&
        proof.payload.reason === 'parent_review' &&
        source.id === check.id &&
        source.targetExecutionId === original.id &&
        proof.payload.operationKey === checked.payload.operationKey &&
        proof.payload.autoContext === checked.payload.autoContext &&
        canonicalJson(proof.payload.checker!) === canonicalJson(checked.payload.checker!) &&
        canonicalJson(proof.payload.controlReads!) ===
          canonicalJson(originalAccepted.controlReads ?? null) &&
        canonicalJson(bridgePolicy(proof.payload.snapshot!)) ===
          canonicalJson(bridgePolicy(originalAccepted.snapshot!))
      );
    }
    if (
      row.definition_version !== '1' ||
      proof.payload.reason !== 'parent_review' ||
      source.kind !== 'policy' ||
      typeof source.id !== 'string'
    )
      return false;
    toolProof = sealedPolicy(db, source.id);
    tool = toolProof.target;
    const parentAccepted = parsed(tool.dispatch_authorization_json);
    if (
      row.parent_execution_id !== tool.id ||
      tool.kind !== 'tool' ||
      tool.definition_version !== '1' ||
      tool.state !== 'succeeded' ||
      tool.cancel_requested ||
      !sameScope(tool, row) ||
      parentAccepted.allowed !== true ||
      parentAccepted.policyEvidenceId !== source.id ||
      toolProof.payload.policyRevision !== parentAccepted.revision ||
      canonicalJson(toolProof.payload.snapshot!) !== canonicalJson(parentAccepted.snapshot!) ||
      canonicalJson(toolProof.payload.controlReads!) !==
        canonicalJson(parentAccepted.controlReads ?? null) ||
      canonicalJson(bridgePolicy(proof.payload.snapshot!)) !==
        canonicalJson(bridgePolicy(toolProof.payload.snapshot!)) ||
      proof.payload.operationKey !== toolProof.payload.operationKey ||
      proof.payload.autoContext !== toolProof.payload.autoContext ||
      canonicalJson(proof.payload.checker!) !== canonicalJson(toolProof.payload.checker!) ||
      canonicalJson(proof.payload.controlReads!) !== canonicalJson(toolProof.payload.controlReads!)
    )
      return false;
  }
  const source = obj(toolProof.payload.source);
  if (
    tool.kind !== original.kind ||
    tool.adapter_id !== original.adapter_id ||
    tool.definition_version !== original.definition_version ||
    toolProof.payload.reason !== 'reused_approval' ||
    source.kind !== 'check' ||
    source.id !== check.id ||
    source.targetExecutionId !== original.id
  )
    return false;
  return (
    toolProof.payload.policyRevision === checked.payload.policyRevision &&
    toolProof.payload.operationKey === checked.payload.operationKey &&
    toolProof.payload.autoContext === checked.payload.autoContext &&
    canonicalJson(toolProof.payload.checker!) === canonicalJson(checked.payload.checker!) &&
    canonicalJson(toolProof.payload.controlReads!) ===
      canonicalJson(originalAccepted.controlReads ?? null) &&
    canonicalJson(toolProof.payload.snapshot!) === canonicalJson(originalAccepted.snapshot!) &&
    canonicalJson(toolProof.payload.requestedSnapshot!) ===
      canonicalJson(originalAccepted.snapshot!)
  );
}

function stockShellLeaf(snapshot: Json, execution: Row) {
  let tree = obj(snapshot);
  if (tree.namespace === 'builtin.business.permissions') {
    const data = obj(tree.data);
    const gate = obj(data.gate);
    if (tree.version !== '1' || gate.namespace !== 'builtin.planning' || gate.version !== '1')
      throw new AgentError('authorization_policy_unverifiable');
    const state = obj(obj(gate.data).planning).status;
    if (state !== 'disabled' && state !== 'approved')
      throw new AgentError('authorization_policy_unverifiable');
    tree = obj(data.current);
  }
  const data = obj(tree.data);
  const capability = obj(data.capability);
  const scope = obj(capability.executionScope);
  if (
    tree.namespace !== 'builtin.permissions' ||
    tree.version !== '1' ||
    data.mode !== 'accept_edits' ||
    data.workspaceTrust !== true ||
    capability.hardAllowed !== true ||
    capability.windowsNativeUserProcess ||
    capability.macosGuiShell ||
    capability.worktreeAuthorization ||
    capability.kind !== execution.kind ||
    capability.definitionId !== execution.adapter_id ||
    capability.definitionVersion !== execution.definition_version ||
    typeof capability.commandDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(capability.commandDigest) ||
    typeof capability.autoReviewKey !== 'string' ||
    !/^[a-f0-9]{64}$/.test(capability.autoReviewKey) ||
    !['workspace_write', 'full_access'].includes(String(scope.filesystem)) ||
    !['none', 'internet'].includes(String(scope.network)) ||
    (scope.filesystem !== 'full_access' && scope.network !== 'internet')
  )
    throw new AgentError('authorization_policy_unverifiable');
  return capability;
}

/** Only the attached Job of this exact human-confirmed Mac Shell Tool may consume this proof. */
function shellAuthorizationBoundary(
  db: SqliteOperations,
  target: Row,
  decision: PermissionDecision,
  proof: Json,
) {
  const jobProof = obj(proof);
  const parent = target.parent_execution_id
    ? db.row('SELECT * FROM execution WHERE id=?', target.parent_execution_id)
    : undefined;
  if (
    !parent?.dispatched ||
    parent.cancel_requested ||
    !['dispatching', 'running', 'succeeded'].includes(String(parent.state)) ||
    parent.run_id === null ||
    (target.run_id !== null && target.run_id !== parent.run_id) ||
    target.root_session_id !== parent.root_session_id ||
    !sameScope(target, parent) ||
    parent.definition_version !== '1' ||
    !['shell.execute', 'shell.launch'].includes(String(parent.adapter_id)) ||
    target.adapter_id !== 'shell.command' ||
    target.definition_version !== '1' ||
    !target.cancel_with_parent ||
    !trustedParentBridge(db, target, parent, proof) ||
    jobProof.childInputDigest !== hash(JSON.parse(String(target.intent_json))) ||
    db.row(
      "SELECT id FROM execution WHERE kind='job' AND parent_execution_id=? AND id<>? LIMIT 1",
      parent.id!,
      target.id!,
    ) ||
    !parent.dispatch_authorization_json ||
    !decision.snapshot ||
    !decision.approval ||
    decision.allowed ||
    decision.reason !== 'approval_required' ||
    decision.check
  )
    throw new AgentError('authorization_policy_unverifiable');
  const originalJob = db.row('SELECT * FROM command WHERE id=?', target.origin_command_id!);
  if (
    originalJob?.kind !== 'operation.job' ||
    originalJob.extension_id !== 'builtin.shell' ||
    originalJob.scope_kind !== 'session' ||
    originalJob.scope_id !== target.session_id ||
    originalJob.cancelled ||
    originalJob.subject_id !==
      db.row('SELECT subject_id FROM command WHERE id=?', parent.origin_command_id!)?.subject_id
  )
    throw new AgentError('authorization_policy_unverifiable');
  const operation = parsed(originalJob.request_json);
  const operationKey = shellOperationKey(parsed(parent.intent_json).key ?? null, String(parent.id));
  if (
    operation.kind !== 'operation.job' ||
    operation.parentExecutionId !== parent.id ||
    operation.definitionId !== target.adapter_id ||
    operation.definitionVersion !== target.definition_version ||
    operation.extensionId !== 'builtin.shell' ||
    operation.cancellation !== 'attached' ||
    operation.operationKey !== operationKey ||
    originalJob.operation_key !== operationKey ||
    canonicalJson(operation.input!) !== target.intent_json
  )
    throw new AgentError('authorization_policy_unverifiable');

  const accepted = parsed(parent.dispatch_authorization_json);
  if (
    accepted.allowed !== true ||
    (!accepted.interactionId && !accepted.grant) ||
    accepted.policyEvidenceId ||
    accepted.checkExecutionId ||
    accepted.executionConfirmation ||
    accepted.inputDigest !== jobProof.parentInputDigest ||
    canonicalJson(accepted.controlReads ?? null) !==
      canonicalJson((decision.controlReads as unknown as Json) ?? null)
  )
    throw new AgentError('authorization_policy_unverifiable');
  const childSnapshot = decision.snapshot as unknown as Json;
  const capability = stockShellLeaf(accepted.snapshot!, parent);
  stockShellLeaf(childSnapshot, target);
  if (
    canonicalJson(bridgePolicy(accepted.snapshot!)) !== canonicalJson(bridgePolicy(childSnapshot))
  )
    throw new AgentError('authorization_policy_unverifiable');
  if (accepted.grant) {
    const offer = obj(obj(accepted.grant).offer);
    if (
      !(
        offer.contractId === 'builtin.shell.workspace-command' &&
        typeof capability.workspaceCommandDigest === 'string' &&
        offer.scopeDigest === capability.workspaceCommandDigest
      ) &&
      (offer.contractId !== 'builtin.shell.exact-command' ||
        obj(offer.scope).commandDigest !== capability.commandDigest)
    )
      throw new AgentError('authorization_policy_unverifiable');
  }
  return { parent, accepted };
}

function verifyShellSource(db: SqliteOperations, parent: Row, accepted: Record<string, Json>) {
  const input = {
    expectedStoreId: String(parent.origin_store_id),
    executionId: String(parent.id),
    authorization: accepted,
  } as unknown as DispatchInput;
  verifyInteractionDispatch(db, parent, input);
  verifyPermissionGrantDispatch(db, input);
}

// Every challenge must describe the same source. Never reuse an independent injected
// policy, a missing contributor, or a child challenge against a root-only decision.
function connectionSource(
  value: Json | undefined,
  snapshot: Json | undefined,
  depth = 0,
): Record<string, Json> {
  if (depth > 8) throw new AgentError('authorization_policy_unverifiable');
  const policy = obj(value),
    tree = obj(snapshot);
  if (tree.namespace !== 'agent.permission-intersection') {
    if (policy.reason !== 'approval_required')
      throw new AgentError('authorization_policy_unverifiable');
    return obj(policy.mcpConnectionApproval);
  }
  const policies = obj(tree.data).policies;
  if (
    policy.kind !== 'parent_child_permission_intersection' ||
    !Array.isArray(policy.policies) ||
    !policy.policies.length ||
    policy.policies.length > 2 ||
    !Array.isArray(policies) ||
    policies.length !== policy.policies.length
  )
    throw new AgentError('authorization_policy_unverifiable');
  const sources = policy.policies.map((entry, index) => {
    const challenge = obj(entry),
      contributor = obj(policies[index]);
    if (
      contributor.allowed !== false ||
      contributor.scope !== challenge.scope ||
      contributor.revision !== challenge.revision
    )
      throw new AgentError('authorization_policy_unverifiable');
    return connectionSource(challenge.request, contributor.snapshot, depth + 1);
  });
  if (sources.length === 2 && !sameWorktreeJson(sources[0]!, sources[1]!))
    throw new AgentError('authorization_policy_unverifiable');
  return sources[0]!;
}

/** A precise parent permit covers only its own verified internal opening. */
export function mcpHumanConnectionBoundary(
  db: SqliteOperations,
  target: Row,
  decision: PermissionDecision,
  proof: Json,
) {
  const witness = obj(proof);
  const parent = target.parent_execution_id
    ? db.row('SELECT * FROM execution WHERE id=?', target.parent_execution_id)
    : undefined;
  if (
    !parent?.dispatched ||
    parent.cancel_requested ||
    !['dispatching', 'running'].includes(String(parent.state)) ||
    parent.run_id === null ||
    (target.run_id !== null && target.run_id !== parent.run_id) ||
    target.root_session_id !== parent.root_session_id ||
    !sameScope(target, parent) ||
    parent.adapter_id !== 'mcp.connect' ||
    parent.definition_version !== '1' ||
    target.adapter_id !== 'mcp.source.connection' ||
    target.definition_version !== '1' ||
    target.cancel_with_parent ||
    !trustedParentBridge(db, target, parent, proof) ||
    !parent.dispatch_authorization_json ||
    witness.childInputDigest !== hash(JSON.parse(String(target.intent_json))) ||
    !decision.snapshot ||
    !decision.approval ||
    decision.allowed ||
    decision.check ||
    (decision.reason !== 'approval_required' &&
      decision.snapshot.namespace !== 'agent.permission-intersection') ||
    db.row(
      "SELECT id FROM execution WHERE kind='job' AND parent_execution_id=? AND id<>? LIMIT 1",
      parent.id!,
      target.id!,
    )
  )
    throw new AgentError('authorization_policy_unverifiable');
  const parentOrigin = db.row(
    'SELECT subject_id, cancelled FROM command WHERE id=?',
    parent.origin_command_id!,
  );
  const jobOrigin = db.row('SELECT * FROM command WHERE id=?', target.origin_command_id!);
  const job = parsed(target.intent_json),
    parentInput = parsed(parent.intent_json);
  const operation = parsed(jobOrigin?.request_json);
  if (
    !parentOrigin ||
    parentOrigin.cancelled ||
    jobOrigin?.kind !== 'operation.job' ||
    jobOrigin.extension_id !== 'builtin.mcp' ||
    jobOrigin.scope_kind !== 'session' ||
    jobOrigin.scope_id !== target.session_id ||
    jobOrigin.origin_store_id !== parent.origin_store_id ||
    jobOrigin.subject_id !== parentOrigin.subject_id ||
    jobOrigin.cancelled ||
    operation.kind !== 'operation.job' ||
    operation.extensionId !== 'builtin.mcp' ||
    operation.cancellation !== 'detached' ||
    operation.definitionId !== target.adapter_id ||
    operation.definitionVersion !== target.definition_version ||
    operation.parentExecutionId !== parent.id ||
    operation.operationKey !== jobOrigin.operation_key ||
    operation.operationKey !== `connection/${job.serverId}/${job.key}` ||
    canonicalJson(operation.input!) !== target.intent_json ||
    typeof job.serverId !== 'string' ||
    job.serverId !== parentInput.serverId ||
    job.originStoreId !== parent.origin_store_id ||
    job.configDigest !== witness.configDigest ||
    job.captureDigest !== witness.captureDigest ||
    job.parentExecutionId !== parent.id ||
    job.parentInputDigest !== witness.parentInputDigest
  )
    throw new AgentError('authorization_policy_unverifiable');
  const accepted = parsed(parent.dispatch_authorization_json);
  if (
    accepted.allowed !== true ||
    typeof accepted.interactionId !== 'string' ||
    accepted.policyEvidenceId ||
    accepted.checkExecutionId ||
    accepted.executionConfirmation ||
    accepted.inputDigest !== witness.parentInputDigest ||
    !sameWorktreeJson(accepted.controlReads, decision.controlReads)
  )
    throw new AgentError('authorization_policy_unverifiable');
  for (const [snapshot, execution] of [
    [accepted.snapshot!, parent],
    [decision.snapshot as unknown as Json, target],
  ] as const) {
    const leaves = [
      ...dispatchScopeLeaves(
        snapshot as unknown as NonNullable<DispatchInput['authorization']['snapshot']>,
        'authorization_policy_unverifiable',
      ),
    ];
    if (!leaves.length || leaves.length > 8)
      throw new AgentError('authorization_policy_unverifiable');
    for (const { namespace, data } of leaves) {
      const capability = obj(data.capability);
      if (
        namespace !== 'builtin.permissions' ||
        (data.mode !== 'accept_edits' && data.mode !== 'auto') ||
        data.workspaceTrust !== true ||
        capability.hardAllowed !== true ||
        capability.kind !== execution.kind ||
        capability.definitionId !== execution.adapter_id ||
        capability.definitionVersion !== execution.definition_version ||
        capability.autoReviewKey !== witness.operationDigest
      )
        throw new AgentError('authorization_policy_unverifiable');
    }
  }
  if (
    !sameWorktreeJson(
      bridgePolicy(accepted.snapshot!),
      bridgePolicy(decision.snapshot as unknown as Json),
    )
  )
    throw new AgentError('authorization_policy_unverifiable');
  const approval = db.row(
    'SELECT request_json, answer_json FROM interaction WHERE id=?',
    accepted.interactionId,
  );
  const recorded = parsed(approval?.request_json),
    answer = parsed(approval?.answer_json);
  const oldSource = connectionSource(recorded.policy, accepted.snapshot);
  const newSource = connectionSource(
    decision.approval.request,
    decision.snapshot as unknown as Json,
  );
  if (
    oldSource.serverId !== job.serverId ||
    !['workspace', 'user'].includes(String(oldSource.sourceKind)) ||
    !sameWorktreeJson(oldSource, newSource) ||
    answer.kind !== 'approval' ||
    answer.decision !== 'approve'
  )
    throw new AgentError('authorization_policy_unverifiable');
  const option = selectedApprovalOption(recorded, answer.optionId);
  if (option.kind === 'scope') {
    const grant = obj(accepted.grant);
    if (
      (option.contractId !== 'builtin.mcp.session-connection' &&
        (option.contractId !== 'builtin.mcp.task-connection' ||
          parent.root_session_id !== parent.session_id ||
          obj(obj(option.scope).task).rootSessionId !== parent.session_id)) ||
      option.ruleId !== 'builtin.mcp.connection' ||
      grant.grantId !== accepted.interactionId ||
      obj(option.scope).serverId !== job.serverId
    )
      throw new AgentError('authorization_policy_unverifiable');
    verifyPermissionGrantDispatch(db, {
      expectedStoreId: String(parent.origin_store_id),
      executionId: String(parent.id),
      authorization: accepted,
    } as unknown as DispatchInput);
  } else if (accepted.grant) throw new AgentError('authorization_policy_unverifiable');
  verifyInteractionDispatch(db, parent, {
    expectedStoreId: String(parent.origin_store_id),
    executionId: String(parent.id),
    authorization: accepted,
  } as unknown as DispatchInput);
  return { parent };
}

function evidence(
  db: SqliteOperations,
  id: string,
  depth = 0,
): { payload: Record<string, Json>; target: Row; materialReviewed?: true } {
  if (depth > 4) throw new AgentError('authorization_policy_unverifiable');
  const { payload, target } = sealedPolicy(db, id);
  if (target.cancel_requested || payload.autoContext !== autoAuthorizationContext(db, target))
    throw new AgentError('authorization_policy_changed');
  const source = obj(payload.source);
  let materialReviewed = false;
  if (source.kind === 'shell') {
    const decision = obj(payload.shellDecision) as unknown as PermissionDecision;
    const boundary = shellAuthorizationBoundary(db, target, decision, payload.parentProof!);
    if (
      payload.reason !== 'parent_review' ||
      source.targetExecutionId !== boundary.parent.id ||
      payload.policyRevision !== decision.revision ||
      !sameWorktreeJson(payload.snapshot, decision.snapshot) ||
      !sameWorktreeJson(payload.controlReads, decision.controlReads)
    )
      throw new AgentError('authorization_policy_changed');
    verifyShellSource(db, boundary.parent, boundary.accepted);
  } else if (source.kind === 'mcp_connection') {
    const decision = obj(payload.mcpDecision) as unknown as PermissionDecision;
    const boundary = mcpHumanConnectionBoundary(db, target, decision, payload.parentProof!);
    if (
      payload.reason !== 'parent_review' ||
      source.targetExecutionId !== boundary.parent.id ||
      payload.policyRevision !== decision.revision ||
      !sameWorktreeJson(payload.snapshot, decision.snapshot) ||
      !sameWorktreeJson(payload.controlReads, decision.controlReads)
    )
      throw new AgentError('authorization_policy_changed');
  } else if (source.kind === 'worktree') {
    const decision = obj(payload.worktreeDecision) as unknown as PermissionDecision;
    const boundary = worktreeAuthorizationBoundary(db, target, decision);
    if (
      payload.reason !== 'parent_review' ||
      source.targetExecutionId !== boundary.parent.id ||
      source.recordKey !== boundary.recordKey ||
      source.stepKind !== boundary.stepKind ||
      source.stepDigest !== boundary.stepDigest ||
      source.planDigest !== boundary.planDigest ||
      payload.policyRevision !== decision.revision ||
      !sameWorktreeJson(payload.snapshot, decision.snapshot) ||
      !sameWorktreeJson(payload.controlReads, decision.controlReads)
    )
      throw new AgentError('authorization_policy_changed');
    verifyWorktreeSource(db, boundary.parent, boundary.accepted, boundary.original);
  } else if (source.kind === 'check') {
    const sourceTarget = db.row(
      'SELECT * FROM execution WHERE id=?',
      String(source.targetExecutionId),
    );
    if (!sourceTarget || !sameScope(target, sourceTarget))
      throw new AgentError('authorization_policy_changed');
    const checked = checkSource(db, sourceTarget, String(source.id));
    if (
      checked.payload.operationKey !== payload.operationKey ||
      checked.payload.autoContext !== payload.autoContext ||
      canonicalJson(checked.payload.checker!) !== canonicalJson(payload.checker!) ||
      (payload.reason === 'parent_review'
        ? !sameReviewFamily(checked.payload.behavior, payload.behavior)
        : canonicalJson(checked.payload.behavior ?? null) !==
          canonicalJson(payload.behavior ?? null)) ||
      reviewFingerprint(checked.payload) !== reviewFingerprint(payload)
    )
      throw new AgentError('authorization_policy_changed');
    if (payload.reason === 'timeout_continue') {
      const result = parsed(checked.check.result_json),
        timeout = obj(checked.payload.timeout);
      if (
        sourceTarget.id !== target.id ||
        checked.payload.stopOnTimeout === true ||
        checked.check.state !== 'failed' ||
        result.code !== 'authorization_check_timeout' ||
        result.deadlineAt !== timeout.deadlineAt ||
        typeof timeout.deadlineAt !== 'number' ||
        Date.now() < timeout.deadlineAt
      )
        throw new AgentError('authorization_policy_changed');
    } else if (
      (checked.result.decision !== 'approve_once' &&
        !(
          payload.reason === 'parent_review' &&
          checked.result.decision === 'ask_user' &&
          sourceTarget.dispatch_authorization_json &&
          shellHandoff(db, sourceTarget, parsed(sourceTarget.dispatch_authorization_json))
        )) ||
      checked.payload.requireApproval === true
    )
      throw new AgentError('authorization_policy_changed');
    else materialReviewed = checked.result.materialReviewed === true;
    if (payload.reason === 'parent_review') {
      if (
        target.parent_execution_id !== sourceTarget.id ||
        target.kind !== 'job' ||
        sourceTarget.kind !== 'tool' ||
        !trustedParentBridge(db, target, sourceTarget, payload.parentProof) ||
        !sourceTarget.dispatch_authorization_json
      )
        throw new AgentError('authorization_policy_changed');
      const accepted = parsed(sourceTarget.dispatch_authorization_json);
      if (
        accepted.checkExecutionId !== source.id ||
        canonicalJson(bridgePolicy(accepted.snapshot!)) !==
          canonicalJson(bridgePolicy(payload.snapshot!))
      )
        throw new AgentError('authorization_policy_changed');
    }
    if (
      payload.reason !== 'parent_review' &&
      checked.payload.policyRevision !== payload.policyRevision
    )
      throw new AgentError('authorization_policy_changed');
    if (
      payload.reason === 'reused_approval' &&
      interveningEffect(db, sourceTarget, checked.check, target)
    )
      throw new AgentError('authorization_policy_changed');
  } else if (source.kind === 'policy') {
    const prior = evidence(db, String(source.id), depth + 1);
    if (
      payload.reason !== 'parent_review' ||
      target.parent_execution_id !== prior.target.id ||
      !sameScope(target, prior.target) ||
      prior.payload.operationKey !== payload.operationKey ||
      canonicalJson(prior.payload.checker!) !== canonicalJson(payload.checker!) ||
      sameReviewFamily(prior.payload.behavior, payload.behavior) === false ||
      reviewFingerprint(prior.payload) !== reviewFingerprint(payload) ||
      canonicalJson(prior.payload.controlReads ?? null) !==
        canonicalJson(payload.controlReads ?? null)
    )
      throw new AgentError('authorization_policy_changed');
    materialReviewed = prior.materialReviewed === true;
    if (
      target.kind !== 'job' ||
      prior.target.kind !== 'tool' ||
      !trustedParentBridge(db, target, prior.target, payload.parentProof) ||
      canonicalJson(bridgePolicy(prior.payload.snapshot!)) !==
        canonicalJson(bridgePolicy(payload.snapshot!))
    )
      throw new AgentError('authorization_policy_changed');
    const accepted = prior.target.dispatch_authorization_json
      ? parsed(prior.target.dispatch_authorization_json)
      : undefined;
    if (accepted?.allowed !== true || accepted.policyEvidenceId !== source.id)
      throw new AgentError('authorization_policy_changed');
  } else if (source.kind === 'grant') {
    const parent = db.row('SELECT * FROM execution WHERE id=?', String(source.targetExecutionId));
    if (
      payload.reason !== 'parent_review' ||
      !parent ||
      parent.cancel_requested ||
      !sameScope(target, parent) ||
      target.parent_execution_id !== parent.id ||
      target.kind !== 'job' ||
      parent.kind !== 'tool' ||
      !trustedParentBridge(db, target, parent, payload.parentProof) ||
      !parent.dispatch_authorization_json ||
      !autoScope(payload.snapshot!)
    )
      throw new AgentError('authorization_policy_changed');
    const accepted = parsed(parent.dispatch_authorization_json);
    const grant = parentGrant(db, parent, accepted);
    if (
      grant.grantId !== source.id ||
      grant.revision !== source.revision ||
      canonicalJson(grant.offer!) !== canonicalJson(source.offer!) ||
      canonicalJson(accepted.controlReads ?? null) !== canonicalJson(payload.controlReads!) ||
      canonicalJson(bridgePolicy(accepted.snapshot!)) !==
        canonicalJson(bridgePolicy(payload.snapshot!))
    )
      throw new AgentError('authorization_policy_changed');
    // The grant is current human authority, not a fresh model review of this material.
  } else if (source.kind === 'interaction') {
    const parent = db.row('SELECT * FROM execution WHERE id=?', String(source.targetExecutionId));
    if (
      !parent ||
      !sameScope(target, parent) ||
      target.parent_execution_id !== parent.id ||
      !trustedParentBridge(db, target, parent, payload.parentProof) ||
      target.kind !== 'job' ||
      parent.kind !== 'tool' ||
      !parent.dispatch_authorization_json ||
      payload.reason !== 'parent_review'
    )
      throw new AgentError('authorization_policy_changed');
    const accepted = parsed(parent.dispatch_authorization_json);
    const checked = checkSource(db, parent, String(source.checkExecutionId));
    if (
      accepted.allowed !== true ||
      accepted.interactionId !== source.id ||
      accepted.decisionRevision !== source.decisionRevision ||
      checked.result.decision !== 'ask_user' ||
      checked.result.materialReviewed !== true ||
      checked.payload.requireApproval ||
      checked.payload.operationKey !== payload.operationKey ||
      checked.payload.autoContext !== payload.autoContext ||
      (payload.reason === 'parent_review'
        ? !sameReviewFamily(checked.payload.behavior, payload.behavior)
        : canonicalJson(checked.payload.behavior ?? null) !==
          canonicalJson(payload.behavior ?? null)) ||
      reviewFingerprint(checked.payload) !== reviewFingerprint(payload) ||
      canonicalJson(checked.payload.checker!) !== canonicalJson(payload.checker!) ||
      canonicalJson(bridgePolicy(accepted.snapshot!)) !==
        canonicalJson(bridgePolicy(payload.snapshot!))
    )
      throw new AgentError('authorization_policy_changed');
    verifyInteractionDispatch(db, parent, { authorization: accepted } as unknown as DispatchInput);
    if (accepted.grant)
      verifyPermissionGrantDispatch(db, {
        expectedStoreId: String(parent.origin_store_id),
        executionId: String(parent.id),
        authorization: accepted,
      } as unknown as DispatchInput);
    materialReviewed = true;
  } else throw new AgentError('authorization_policy_unverifiable');
  return { payload, target, ...(materialReviewed ? { materialReviewed: true as const } : {}) };
}

const sameWorktreeJson = (a: unknown, b: unknown) =>
  canonicalJson((a ?? null) as Json) === canonicalJson((b ?? null) as Json);

function verifyWorktreeSource(
  db: SqliteOperations,
  parent: Row,
  accepted: Record<string, Json>,
  original: PermissionDecision,
): void {
  if (
    accepted.worktreeAuthorizationContext !== autoAuthorizationContext(db, parent) ||
    (!accepted.interactionId &&
      !accepted.checkExecutionId &&
      !accepted.policyEvidenceId &&
      !accepted.grant &&
      !accepted.actionReviewBinding &&
      !isAutoWorktreeDecision({
        ...original,
        worktreeDecisionSeal:
          accepted.worktreeDecisionSeal as unknown as PermissionDecision['worktreeDecisionSeal'],
      }))
  )
    throw new AgentError('authorization_policy_changed');
  const input = {
    expectedStoreId: String(parent.origin_store_id),
    executionId: String(parent.id),
    authorization: accepted,
  } as unknown as DispatchInput;
  if (accepted.actionReviewBinding) {
    if (original.actionRisk?.domain !== 'worktree')
      throw new AgentError('authorization_policy_changed');
    verifyActionReview(db, parent, input);
  }
  verifyInteractionDispatch(db, parent, input);
  verifyPermissionGrantDispatch(db, input);
  verifyAuthorizationCheckDispatch(db, input);
}

/** This business intent has already been approved; the frozen internal stages get no new authority. */
export function resolveWorktreeAuthorization(
  db: SqliteOperations,
  input: Parameters<Store['resolveWorktreeAuthorization']>[0],
): AutoAuthorizationEvidence | null {
  return db.tx(() => {
    const target = currentTarget(db, input);
    let boundary: ReturnType<typeof worktreeAuthorizationBoundary>;
    try {
      boundary = worktreeAuthorizationBoundary(db, target, input.decision);
      verifyWorktreeSource(db, boundary.parent, boundary.accepted, boundary.original);
    } catch (error) {
      if (error instanceof AgentError && error.code === 'worktree_scope_changed') throw error;
      return null;
    }
    const payload: Json = {
      targetExecutionId: String(target.id),
      inputDigest: hash(JSON.parse(String(target.intent_json))),
      sourceDigest: hash(JSON.parse(String(target.decision_source_json))),
      ownerGeneration: String(target.owner_generation),
      policyRevision: input.decision.revision,
      operationKey: hash({ parent: String(boundary.parent.id), step: boundary.stepDigest }),
      autoContext: autoAuthorizationContext(db, target),
      worktreeDecision: input.decision as unknown as Json,
      controlReads: (input.decision.controlReads as unknown as Json) ?? null,
      snapshot: input.decision.snapshot as unknown as Json,
      requestedSnapshot: input.decision.snapshot as unknown as Json,
      reason: 'parent_review',
      source: {
        kind: 'worktree',
        targetExecutionId: String(boundary.parent.id),
        recordKey: boundary.recordKey,
        stepKind: boundary.stepKind,
        stepDigest: boundary.stepDigest,
        planDigest: boundary.planDigest,
      },
    };
    return persistParentAuthorization(db, target, payload, input.decision);
  });
}

export function resolveShellAuthorization(
  db: SqliteOperations,
  input: Parameters<Store['resolveShellAuthorization']>[0],
): AutoAuthorizationEvidence | null {
  return db.tx(() => {
    const target = currentTarget(db, input);
    let boundary: ReturnType<typeof shellAuthorizationBoundary>;
    try {
      boundary = shellAuthorizationBoundary(db, target, input.decision, input.proof);
    } catch (error) {
      if (error instanceof AgentError && error.code === 'authorization_policy_unverifiable')
        return null;
      throw error;
    }
    // A cleared grant or changed original human decision cannot turn into Job authority.
    verifyShellSource(db, boundary.parent, boundary.accepted);
    const payload: Json = {
      targetExecutionId: String(target.id),
      inputDigest: hash(JSON.parse(String(target.intent_json))),
      sourceDigest: hash(JSON.parse(String(target.decision_source_json))),
      ownerGeneration: String(target.owner_generation),
      policyRevision: input.decision.revision,
      operationKey: obj(input.proof).operationDigest!,
      autoContext: autoAuthorizationContext(db, target),
      shellDecision: input.decision as unknown as Json,
      parentProof: input.proof,
      controlReads: (input.decision.controlReads as unknown as Json) ?? null,
      snapshot: input.decision.snapshot as unknown as Json,
      requestedSnapshot: input.decision.snapshot as unknown as Json,
      reason: 'parent_review',
      source: { kind: 'shell', targetExecutionId: String(boundary.parent.id) },
    };
    return persistParentAuthorization(db, target, payload, input.decision);
  });
}

export function resolveMcpConnectionAuthorization(
  db: SqliteOperations,
  input: Parameters<Store['resolveMcpConnectionAuthorization']>[0],
): AutoAuthorizationEvidence | null {
  return db.tx(() => {
    const target = currentTarget(db, input);
    let boundary: ReturnType<typeof mcpHumanConnectionBoundary>;
    try {
      boundary = mcpHumanConnectionBoundary(db, target, input.decision, input.proof);
    } catch {
      // No exact human proof: fall back to this Job's own policy, never to allow.
      return null;
    }
    const payload: Json = {
      targetExecutionId: String(target.id),
      inputDigest: hash(JSON.parse(String(target.intent_json))),
      sourceDigest: hash(JSON.parse(String(target.decision_source_json))),
      ownerGeneration: String(target.owner_generation),
      policyRevision: input.decision.revision,
      operationKey: obj(input.proof).operationDigest!,
      autoContext: autoAuthorizationContext(db, target),
      mcpDecision: input.decision as unknown as Json,
      parentProof: input.proof,
      controlReads: (input.decision.controlReads as unknown as Json) ?? null,
      snapshot: input.decision.snapshot as unknown as Json,
      requestedSnapshot: input.decision.snapshot as unknown as Json,
      reason: 'parent_review',
      source: { kind: 'mcp_connection', targetExecutionId: String(boundary.parent.id) },
    };
    return persistParentAuthorization(db, target, payload, input.decision);
  });
}

function persistParentAuthorization(
  db: SqliteOperations,
  target: Row,
  payload: Json,
  decision: PermissionDecision,
): AutoAuthorizationEvidence {
  const key = `policy/${hash(payload)}`;
  let command = db.row(
    "SELECT * FROM command WHERE kind='authorization.policy' AND session_id=? AND operation_key=?",
    target.session_id!,
    key,
  );
  if (!command) {
    const id = randomUUID(),
      request: Json = {
        kind: 'authorization.policy',
        parentExecutionId: String(target.id),
        input: payload,
      };
    const origin = db.row('SELECT * FROM command WHERE id=?', target.origin_command_id!)!;
    db.allocateSessionSequence(String(target.session_id));
    const seq = db.row('SELECT next_seq FROM session WHERE id=?', target.session_id!)!.next_seq!;
    db.run(
      "INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq,extension_id,scope_kind,scope_id,operation_key) VALUES(?,?,?,'authorization.policy',?,?,?,'applied',?,?,?,?,?,'execution',?,?)",
      id,
      target.session_id!,
      seq,
      origin.subject_id!,
      hash(request),
      canonicalJson(request),
      canonicalJson({ policyEvidenceId: id }),
      target.origin_store_id!,
      target.root_work_command_id!,
      target.root_work_seq!,
      '__authorization_policy__',
      target.id!,
      key,
    );
    db.event(String(target.session_id), String(target.id), 'authorization.policy', {
      targetExecutionId: String(target.id),
      policyEvidenceId: id,
      reason: 'parent_review',
      source: obj(payload).source!,
      requestedScope:
        (publicScope(decision.snapshot as unknown as Json) as unknown as Json) ?? null,
      effectiveScope:
        (publicScope(decision.snapshot as unknown as Json) as unknown as Json) ?? null,
    });
    command = db.row('SELECT * FROM command WHERE id=?', id)!;
  }
  evidence(db, String(command.id));
  return {
    policyEvidenceId: String(command.id),
    reason: 'parent_review',
    snapshot: decision.snapshot,
  };
}

export function verifyAutoAuthorizationDispatch(db: SqliteOperations, input: DispatchInput): void {
  const value = evidence(db, input.authorization.policyEvidenceId!);
  const source = obj(value.payload.source);
  if (source.kind !== 'shell' && source.kind !== 'worktree' && source.kind !== 'mcp_connection')
    throw new AgentError('authorization_policy_changed');
  if (
    value.target.id !== input.executionId ||
    value.target.origin_store_id !== input.expectedStoreId ||
    value.payload.policyRevision !== input.authorization.revision ||
    value.payload.inputDigest !== input.authorization.inputDigest ||
    (value.materialReviewed === true) !== (input.authorization.materialReviewed === true) ||
    canonicalJson(value.payload.snapshot!) !==
      canonicalJson((input.authorization.snapshot as unknown as Json) ?? null) ||
    canonicalJson(value.payload.controlReads!) !==
      canonicalJson((input.authorization.controlReads as unknown as Json) ?? null)
  )
    throw new AgentError('authorization_policy_changed');
}

function publicScope(
  snapshot: Json,
): NonNullable<ExecutionAuthorizationObservation['policy']>['effectiveScope'] {
  try {
    let filesystem: 'workspace_write' | 'full_access' = 'full_access',
      network: 'none' | 'internet' = 'internet';
    let count = 0;
    for (const { namespace, data } of dispatchScopeLeaves(
      snapshot as unknown as NonNullable<DispatchInput['authorization']['snapshot']>,
      'authorization_policy_unverifiable',
    )) {
      if (namespace !== 'builtin.permissions') return undefined;
      const scope = obj(data.capability).executionScope;
      if (!scope) return undefined;
      const value = obj(scope);
      if (
        !['workspace_write', 'full_access'].includes(String(value.filesystem)) ||
        !['none', 'internet'].includes(String(value.network))
      )
        return undefined;
      if (value.filesystem === 'workspace_write') filesystem = 'workspace_write';
      if (value.network === 'none') network = 'none';
      count++;
    }
    return count ? { filesystem, network } : undefined;
  } catch {
    return undefined;
  }
}

/** Historical display checks the sealed original binding, never today's revocation epoch. */
export function authorizationPolicyObservation(
  db: SqliteOperations,
  target: Row,
): ExecutionAuthorizationObservation['policy'] {
  try {
    const accepted = target.dispatch_authorization_json
      ? parsed(target.dispatch_authorization_json)
      : null;
    if (typeof accepted?.policyEvidenceId !== 'string') return undefined;
    const row = db.row('SELECT * FROM command WHERE id=?', accepted.policyEvidenceId);
    if (
      row?.kind !== 'authorization.policy' ||
      row.status !== 'applied' ||
      row.session_id !== target.session_id ||
      row.origin_store_id !== target.origin_store_id
    )
      return undefined;
    const request = parsed(row.request_json),
      payload = obj(request.input);
    if (
      row.request_digest !== hash(request) ||
      row.operation_key !== `policy/${hash(payload)}` ||
      request.parentExecutionId !== target.id ||
      payload.targetExecutionId !== target.id ||
      payload.ownerGeneration !== String(target.owner_generation) ||
      payload.inputDigest !== hash(JSON.parse(String(target.intent_json))) ||
      payload.sourceDigest !== hash(JSON.parse(String(target.decision_source_json))) ||
      parsed(row.receipt_json).policyEvidenceId !== row.id ||
      payload.policyRevision !== accepted.revision ||
      canonicalJson(payload.snapshot!) !== canonicalJson(accepted.snapshot!) ||
      !['reused_approval', 'parent_review', 'timeout_continue'].includes(String(payload.reason))
    )
      return undefined;
    let source = obj(payload.source),
      sourceExecutionId: string | undefined,
      checkExecutionId: string | undefined;
    for (let depth = 0; depth < 5; depth++) {
      if (source.kind === 'worktree' || source.kind === 'mcp_connection') {
        sourceExecutionId = String(source.targetExecutionId);
        const parent = db.row(
          'SELECT dispatch_authorization_json FROM execution WHERE id=?',
          sourceExecutionId,
        );
        const accepted =
          parent?.dispatch_authorization_json && parsed(parent.dispatch_authorization_json);
        if (accepted && typeof accepted.checkExecutionId === 'string')
          checkExecutionId = accepted.checkExecutionId;
        else if (accepted && typeof accepted.policyEvidenceId === 'string') {
          const inherited = db.row(
            "SELECT request_json FROM command WHERE id=? AND kind='authorization.policy'",
            accepted.policyEvidenceId,
          );
          if (inherited) {
            const previous = obj(parsed(inherited.request_json).input),
              origin = obj(previous.source);
            if (origin.kind === 'check' && typeof origin.id === 'string')
              checkExecutionId = origin.id;
          }
        }
        break;
      }
      if (source.kind === 'shell') {
        sourceExecutionId = String(source.targetExecutionId);
        break;
      }
      if (source.kind === 'grant') {
        sourceExecutionId = String(source.targetExecutionId);
        break;
      }
      if (source.kind === 'interaction') {
        sourceExecutionId = String(source.targetExecutionId);
        checkExecutionId = String(source.checkExecutionId);
        break;
      }
      if (source.kind === 'check') {
        checkExecutionId = String(source.id);
        sourceExecutionId = String(source.targetExecutionId);
        break;
      }
      if (source.kind !== 'policy') break;
      const prior = db.row(
        "SELECT * FROM command WHERE id=? AND kind='authorization.policy'",
        String(source.id),
      );
      if (!prior) break;
      const priorRequest = parsed(prior.request_json);
      if (prior.request_digest !== hash(priorRequest)) break;
      const previous = obj(priorRequest.input);
      sourceExecutionId = String(previous.targetExecutionId);
      source = obj(previous.source);
    }
    const requestedScope = publicScope(payload.requestedSnapshot!),
      effectiveScope = publicScope(payload.snapshot!);
    return {
      evidenceId: String(row.id),
      reason: payload.reason as NonNullable<ExecutionAuthorizationObservation['policy']>['reason'],
      ...(sourceExecutionId ? { sourceExecutionId } : {}),
      ...(checkExecutionId ? { checkExecutionId } : {}),
      ...(requestedScope ? { requestedScope } : {}),
      ...(effectiveScope ? { effectiveScope } : {}),
    };
  } catch {
    return undefined;
  }
}
