import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { PermissionDecision } from '../../../src/extensions';
import { canonicalJson } from '../../../src/json';
import { mcpHumanConnectionBoundary } from '../../../src/storage/sqlite/authorization-policy-evidence';
import type { SqliteOperations } from '../../../src/storage/sqlite/operations';
import type { Json } from '../../../src/storage/types';

const sha = (data: Json) => createHash('sha256').update(canonicalJson(data)).digest('hex');
const source = { serverId: 'mcp-workspace', serverName: 'owned', sourceKind: 'workspace' };
const approvalRequest = { reason: 'approval_required', mcpConnectionApproval: source };
const digest = 'd'.repeat(64);
const oldInput = { serverId: source.serverId };
const newInput = {
  ...oldInput,
  key: 'exact-opening',
  originStoreId: 'store',
  configDigest: 'a'.repeat(64),
  captureDigest: 'b'.repeat(64),
  bootstrapId: 'one-bootstrap',
  parentExecutionId: 'parent',
  parentInputDigest: sha(oldInput),
};
const snapshot = (kind: 'tool' | 'job', id: string) => ({
  namespace: 'builtin.permissions',
  version: '1',
  data: {
    mode: 'accept_edits',
    workspaceTrust: true,
    policyRevision: 'current-policy',
    capability: {
      kind,
      definitionId: id,
      definitionVersion: '1',
      hardAllowed: true,
      effects: ['unknown'],
      autoReviewKey: digest,
    },
  },
});
const sealed = {
  origin_store_id: 'store',
  session_id: 'session',
  root_session_id: 'root',
  root_work_command_id: 'root-work',
  root_work_seq: '7',
  owner_generation: '9',
  definition_version: '1',
  cancel_requested: 0,
};
const openingKey = 'connection/mcp-workspace/exact-opening';

function syntheticBoundary() {
  const accepted = {
    allowed: true,
    interactionId: 'confirmed-card',
    decisionRevision: '3',
    revision: 'parent-policy',
    inputDigest: sha(oldInput),
    snapshot: snapshot('tool', 'mcp.connect'),
    controlReads: [],
  };
  const parent = {
    ...sealed,
    id: 'parent',
    kind: 'tool',
    state: 'running',
    dispatched: 1,
    run_id: 'run',
    attempt: 1,
    adapter_id: 'mcp.connect',
    origin_command_id: 'parent-origin',
    intent_json: canonicalJson(oldInput),
    decision_source_json: '{}',
    interaction_binding_json: '{"interactionId":"confirmed-card","decisionRevision":"3"}',
    dispatch_authorization_json: canonicalJson(accepted),
  };
  const target = {
    ...sealed,
    id: 'opening',
    parent_execution_id: parent.id,
    adapter_id: 'mcp.source.connection',
    kind: 'job',
    run_id: null,
    cancel_with_parent: 0,
    origin_command_id: 'opening-origin',
    intent_json: canonicalJson(newInput),
  };
  const command = {
    kind: 'operation.job',
    operation_key: openingKey,
    origin_store_id: 'store',
    extension_id: 'builtin.mcp',
    scope_kind: 'session',
    scope_id: 'session',
    subject_id: 'owner',
    cancelled: 0,
    request_json: canonicalJson({
      kind: 'operation.job',
      extensionId: 'builtin.mcp',
      cancellation: 'detached',
      definitionId: target.adapter_id,
      definitionVersion: '1',
      parentExecutionId: parent.id,
      operationKey: openingKey,
      input: newInput,
    }),
  };
  const consent = {
    id: 'confirmed-card',
    kind: 'approval',
    state: 'answered',
    revision: 3,
    accepted_decision_revision: 3,
    policy_revision: accepted.revision,
    execution_id: parent.id,
    attempt: 1,
    definition_id: parent.adapter_id,
    definition_version: parent.definition_version,
    input_digest: sha(oldInput),
    ancestry_json: '[]',
    required_refs_json: '[]',
    source_json: '{}',
    request_json: canonicalJson({
      policy: approvalRequest,
      options: [{ optionId: 'once', kind: 'once' }],
    }),
    answer_json: '{"kind":"approval","decision":"approve","optionId":"once"}',
  };
  const proof = {
    operationDigest: digest,
    childInputDigest: sha(newInput),
    parentInputDigest: sha(oldInput),
    parentExecutionId: parent.id,
    configDigest: newInput.configDigest,
    captureDigest: newInput.captureDigest,
    parentBindings: [{ kind: 'tool', definitionId: 'mcp.connect', definitionVersion: '1' }],
    cancelWithParent: false,
  };
  const decision = {
    allowed: false,
    approval: { request: approvalRequest },
    revision: 'job-policy',
    reason: 'approval_required',
    snapshot: snapshot('job', 'mcp.source.connection'),
    controlReads: [],
  } satisfies PermissionDecision;
  let sibling = false;
  const db = {
    row(sql: string, key: string) {
      if (sql.includes("WHERE kind='job'")) return sibling ? { id: 'another-opening' } : null;
      if (key === parent.id) return parent;
      if (key === parent.origin_command_id) return { subject_id: 'owner', cancelled: 0 };
      if (key === target.origin_command_id) return command;
      if (key === consent.id) return consent;
      if (key === 'run') return { requirements_json: '[]' };
      throw Error('unexpected_read');
    },
  } as unknown as SqliteOperations;
  return {
    accepted,
    parent,
    target,
    command,
    consent,
    proof,
    decision,
    setSibling() {
      sibling = true;
    },
    verify: () => mcpHumanConnectionBoundary(db, target, decision, proof),
  };
}

test('one exact current human connection proof is read-only and bound to the original parent', () => {
  const f = syntheticBoundary();
  expect(f.verify().parent.id).toBe(f.parent.id);
});

test('no handoff on denial, drift, cancellation, old policy shape, broader effects or another attempt', () => {
  const rejectors: ((f: ReturnType<typeof syntheticBoundary>) => void)[] = [
    (f) => {
      f.consent.answer_json = '{"kind":"approval","decision":"deny"}';
    },
    (f) => {
      f.consent.revision++;
    },
    (f) => {
      f.proof.captureDigest = 'new-capture';
    },
    (f) => {
      f.proof.configDigest = 'new-config';
    },
    (f) => {
      f.target.intent_json = canonicalJson({ ...newInput, bootstrapId: 'other-bootstrap' });
    },
    (f) => {
      f.parent.cancel_requested = 1;
    },
    (f) => {
      f.accepted.snapshot.data.capability.autoReviewKey = '';
      f.parent.dispatch_authorization_json = canonicalJson(f.accepted);
    },
    (f) => {
      f.decision.snapshot.data.capability.effects.push('network');
    },
    (f) => {
      f.command.subject_id = 'stranger';
    },
    (f) => {
      f.target.root_work_command_id = 'other-work';
    },
    (f) => {
      f.target.owner_generation = '10';
    },
    (f) => {
      f.setSibling();
    },
  ];
  for (const edit of rejectors) {
    const f = syntheticBoundary();
    edit(f);
    expect(f.verify).toThrow();
  }
});
