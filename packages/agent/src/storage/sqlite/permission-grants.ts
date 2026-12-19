import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import {
  type GrantOffer,
  type GrantUse,
  isShellHandoffContract,
  parseGrantOffer,
  sameCapability,
  selectedApprovalOption,
} from '../../permission-grants';
import type { DispatchInput, Store } from '../port';
import { AgentError, type InteractionAnswer, type Json, type PermissionGrant } from '../types';
import { authorizationCheckFact, shellGrantReview } from './authorization-check';
import type { SqliteOperations } from './operations';

const sessionCommand = 'builtin.shell.session-command';
const persistentPrefix = 'builtin.shell.persistent-prefix';
// A shared prefix keeps its original Session, interaction and decision. It is
// visible only to the same owner in the same workspace, even when clearing.
const visible = `(session_id=? OR
  (workspace_id=? AND json_extract(payload_json,'$.contractId')='${persistentPrefix}'
   AND EXISTS (SELECT 1 FROM session origin WHERE origin.id=permission_grant.session_id
     AND origin.workspace_id=permission_grant.workspace_id AND origin.delete_requested=0)))`;
type Row = Record<string, string | number | bigint | null | undefined>;
function decimal(value: string): bigint {
  if (!/^(0|[1-9]\d{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new AgentError('invalid_permission_revision');
  return BigInt(value);
}
function scope(db: SqliteOperations, sessionId: string, subjectId: string) {
  const session = db.row('SELECT * FROM session WHERE id=?', sessionId);
  const root =
    session && db.row('SELECT * FROM session WHERE id=? AND parent_id IS NULL', session.root_id!);
  const creator =
    root &&
    db.row(
      "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
      session.root_id!,
    );
  if (
    !session ||
    !root ||
    root.workspace_id !== session.workspace_id ||
    !creator ||
    creator.subject_id !== subjectId
  )
    throw new AgentError('permission_grant_scope_denied');
  if (session.delete_requested || root.delete_requested) throw new AgentError('session_deleted');
  return session;
}
function epoch(
  db: SqliteOperations,
  storeId: string,
  subjectId: string,
  sessionId: string,
): string {
  return String(
    db.row(
      `SELECT CAST(MAX(seq) AS TEXT) AS revision FROM (
         SELECT MAX(seq) AS seq FROM permission_grant_change
         WHERE origin_store_id=?1 AND subject_id=?2 AND session_id=?3
         UNION ALL
         SELECT MAX(COALESCE(revoked_seq,seq)) FROM permission_grant
         WHERE origin_store_id=?1 AND subject_id=?2
           AND workspace_id=(SELECT workspace_id FROM session WHERE id=?3)
           AND json_extract(payload_json,'$.contractId')='${persistentPrefix}'
       )`,
      storeId,
      subjectId,
      sessionId,
    )?.revision ?? '0',
  );
}
function change(
  db: SqliteOperations,
  storeId: string,
  subjectId: string,
  sessionId: string,
  kind: string,
): string {
  db.run(
    'INSERT INTO permission_grant_change(origin_store_id,subject_id,session_id,kind) VALUES(?,?,?,?)',
    storeId,
    subjectId,
    sessionId,
    kind,
  );
  return epoch(db, storeId, subjectId, sessionId);
}
/** The caller owns the transaction that invalidates this exact approval. */
export function revokePermissionGrant(
  db: SqliteOperations,
  input: {
    interactionId: string;
    expectedStoreId: string;
    subjectId: string;
    sessionId: string;
  },
): void {
  if (
    !db.row(
      'SELECT id FROM permission_grant WHERE id=? AND origin_store_id=? AND subject_id=? AND session_id=? AND revoked_seq IS NULL',
      input.interactionId,
      input.expectedStoreId,
      input.subjectId,
      input.sessionId,
    )
  )
    return;
  const revision = change(db, input.expectedStoreId, input.subjectId, input.sessionId, 'clear');
  db.run(
    'UPDATE permission_grant SET revoked_seq=? WHERE id=? AND revoked_seq IS NULL',
    revision,
    input.interactionId,
  );
}
function projection(row: Row): PermissionGrant {
  return {
    ...publicOffer(parseGrantOffer(JSON.parse(String(row.payload_json)))),
    id: String(row.id),
    originStoreId: String(row.origin_store_id),
    sessionId: String(row.session_id),
    workspaceId: String(row.workspace_id),
    kind: String(row.kind),
    definitionId: String(row.definition_id),
    definitionVersion: String(row.definition_version),
    inputDigest: String(row.input_digest),
    interactionId: String(row.id),
    decisionRevision: String(row.decision_revision),
    executionId: String(row.execution_id),
  };
}
function target(db: SqliteOperations, executionId: string, storeId: string) {
  const execution = db.row('SELECT * FROM execution WHERE id=?', executionId);
  const command =
    execution && db.row('SELECT * FROM command WHERE id=?', execution.origin_command_id!);
  if (
    !execution ||
    !command ||
    execution.origin_store_id !== storeId ||
    command.origin_store_id !== storeId
  )
    throw new AgentError('operation_unverifiable');
  const session = scope(db, String(execution.session_id), String(command.subject_id));
  return { execution, command, session };
}
function publicOffer(offer: GrantOffer) {
  const { policyBindings: _bindings, ...publicValue } = offer;
  return publicValue;
}
function exact(row: Row, value: ReturnType<typeof target>, offer: GrantOffer): boolean {
  return (
    row.subject_id === value.command.subject_id &&
    (row.session_id === value.execution.session_id || offer.contractId === persistentPrefix) &&
    offer.contractId !== 'builtin.shell.task-command' &&
    row.workspace_id === value.session.workspace_id &&
    row.scope_digest === offer.scopeDigest &&
    offer.bindings.some((binding) =>
      sameCapability(binding, {
        kind: String(value.execution.kind) as 'tool' | 'job',
        definitionId: String(value.execution.adapter_id),
        definitionVersion: String(value.execution.definition_version),
      }),
    )
  );
}
function eligible(offer: GrantOffer, review: ReturnType<typeof shellGrantReview>, execution: Row) {
  const scope = offer.scope;
  const binding = offer.policyBindings[0];
  if (
    !review ||
    offer.bindings.length !== 1 ||
    !binding ||
    binding.satisfiesCheck ||
    binding.requireApproval ||
    !scope ||
    typeof scope !== 'object' ||
    Array.isArray(scope) ||
    typeof review.command !== 'string' ||
    JSON.parse(String(execution.intent_json)).command !== review.command
  )
    return false;
  if (offer.contractId === sessionCommand)
    return (
      offer.ruleId === 'builtin.shell.command' &&
      typeof scope.commandDigest === 'string' &&
      scope.commandDigest === review.commandDigest &&
      /^[a-f0-9]{64}$/.test(scope.commandDigest)
    );
  const argv = review.argv;
  return (
    offer.ruleId === 'builtin.shell.command' &&
    typeof scope.environmentDigest === 'string' &&
    scope.environmentDigest === review.environmentDigest &&
    /^[a-f0-9]{64}$/.test(scope.environmentDigest) &&
    Array.isArray(argv) &&
    argv.every((token) => typeof token === 'string') &&
    Array.isArray(scope.prefix) &&
    scope.prefix.length === 2 &&
    scope.prefix.every(
      (token, index) => typeof token === 'string' && token.length > 0 && argv[index] === token,
    )
  );
}

/** Both invocations must match the same sealed offer. Only the explicitly
 * selected prefix may have different trailing arguments and file evidence. */
function commandGrantProof(db: SqliteOperations, row: Row, current: Row, offer: GrantOffer) {
  const original = db.row(
    `SELECT e.*,i.policy_revision FROM execution e JOIN interaction i ON i.execution_id=e.id
     JOIN session s ON s.id=e.session_id
     WHERE e.id=? AND i.id=? AND e.kind=? AND e.adapter_id=? AND e.definition_version=?
       AND s.workspace_id=? AND s.delete_requested=0`,
    row.execution_id!,
    row.id!,
    current.kind!,
    current.adapter_id!,
    current.definition_version!,
    row.workspace_id!,
  );
  if (!original) return null;
  const first = original.id === current.id;
  if (!first) {
    if (!original.dispatched || !original.dispatch_authorization_json) return null;
    const dispatch = JSON.parse(String(original.dispatch_authorization_json));
    if (
      dispatch.interactionId !== row.id ||
      dispatch.grant?.grantId !== row.id ||
      dispatch.materialReviewed !== true ||
      dispatch.revision !== original.policy_revision
    )
      return null;
  }
  const prior = shellGrantReview(db, String(original.id), !first);
  if (!prior || prior.revision !== original.policy_revision || !eligible(offer, prior, original))
    return null;
  const latest = first ? prior : shellGrantReview(db, String(current.id));
  if (!latest || latest.environment !== prior.environment || !eligible(offer, latest, current))
    return null;
  if (
    latest.uncertainty !== prior.uncertainty ||
    (offer.contractId === sessionCommand &&
      (latest.command !== prior.command || latest.fingerprint !== prior.fingerprint))
  )
    return null;
  return { first, revision: latest.revision, checkId: latest.checkId };
}
function proof(db: SqliteOperations, row: Row): void {
  const interaction = db.row('SELECT * FROM interaction WHERE id=?', row.id!);
  const original = db.row('SELECT * FROM execution WHERE id=?', row.execution_id!);
  const answer = interaction && (JSON.parse(String(interaction.answer_json)) as InteractionAnswer);
  if (
    !interaction ||
    !original ||
    interaction.kind !== 'approval' ||
    interaction.state !== 'answered' ||
    interaction.origin_store_id !== row.origin_store_id ||
    interaction.subject_id !== row.subject_id ||
    interaction.session_id !== row.session_id ||
    interaction.execution_id !== row.execution_id ||
    interaction.input_digest !== row.input_digest ||
    interaction.definition_id !== row.definition_id ||
    interaction.definition_version !== row.definition_version ||
    String(interaction.accepted_decision_revision) !== row.decision_revision ||
    String(interaction.revision) !== row.decision_revision ||
    answer?.kind !== 'approval' ||
    answer.decision !== 'approve' ||
    !answer.optionId ||
    original.origin_store_id !== row.origin_store_id ||
    original.session_id !== row.session_id ||
    Number(original.attempt) !== Number(interaction.attempt) ||
    original.kind !== row.kind ||
    original.adapter_id !== row.definition_id ||
    original.definition_version !== row.definition_version ||
    row.input_digest !==
      createHash('sha256')
        .update(canonicalJson(JSON.parse(String(original.intent_json)) as Json))
        .digest('hex') ||
    canonicalJson(
      parseGrantOffer(
        selectedApprovalOption(
          JSON.parse(String(interaction.request_json)),
          answer.kind === 'approval' && answer.decision === 'approve' ? answer.optionId : null,
        ),
      ) as unknown as Json,
    ) !== row.payload_json
  )
    throw new AgentError('permission_grant_unverifiable');
}
/** Called only after the genuine owner has accepted the exact original human decision. */
export function savePermissionGrant(db: SqliteOperations, interaction: Row, execution: Row): void {
  const answer = JSON.parse(String(interaction.answer_json)) as InteractionAnswer;
  if (
    interaction.kind !== 'approval' ||
    answer.kind !== 'approval' ||
    answer.decision !== 'approve' ||
    !answer.optionId
  )
    return;
  if (execution.kind === 'model') throw new AgentError('permission_denied');
  const selected = selectedApprovalOption(
    JSON.parse(String(interaction.request_json)),
    answer.optionId,
  );
  if (selected.kind === 'once') return;
  const offer = parseGrantOffer(selected);
  if (
    !offer.bindings.some((binding) =>
      sameCapability(binding, {
        kind: String(execution.kind) as 'tool' | 'job',
        definitionId: String(execution.adapter_id),
        definitionVersion: String(execution.definition_version),
      }),
    )
  )
    throw new AgentError('interaction_answer_invalid');
  if (db.row('SELECT id FROM permission_grant WHERE id=?', interaction.id!)) return;
  if (offer.contractId === 'builtin.shell.task-command')
    throw new AgentError('permission_grant_unverifiable');
  if (isShellHandoffContract(offer.contractId)) {
    const check = shellGrantReview(db, String(execution.id));
    if (
      !check ||
      check.revision !== interaction.policy_revision ||
      !eligible(offer, check, execution)
    )
      throw new AgentError('permission_grant_unverifiable');
  }
  const value = target(db, String(execution.id), String(interaction.origin_store_id));
  const seq = change(
    db,
    String(interaction.origin_store_id),
    String(interaction.subject_id),
    String(execution.session_id),
    'grant',
  );
  db.run(
    'INSERT INTO permission_grant(id,origin_store_id,subject_id,session_id,workspace_id,kind,definition_id,definition_version,input_digest,scope_digest,payload_json,execution_id,decision_revision,seq) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    interaction.id!,
    interaction.origin_store_id!,
    interaction.subject_id!,
    execution.session_id!,
    value.session.workspace_id!,
    execution.kind!,
    interaction.definition_id!,
    interaction.definition_version!,
    interaction.input_digest!,
    offer.scopeDigest,
    canonicalJson(offer as unknown as Json),
    execution.id!,
    String(interaction.revision),
    seq,
  );
  db.event(String(execution.session_id), String(interaction.id), 'permission.granted');
}
// A catalog change is not necessarily a change to this specific authorization.
// Accept only an authentic earlier observation followed exclusively by additions.
// The caller still verifies the exact live row, decision and current Shell review.
function dispatchEpochMatches(
  db: SqliteOperations,
  value: ReturnType<typeof target>,
  row: Row,
  offer: GrantOffer,
  observed: string,
) {
  const store = String(row.origin_store_id);
  const subject = String(value.command.subject_id);
  const session = String(value.execution.session_id);
  const current = epoch(db, store, subject, session);
  if (observed === current) return true;
  if (
    !isShellHandoffContract(offer.contractId) ||
    decimal(observed) < BigInt(String(row.seq)) ||
    decimal(observed) > decimal(current)
  )
    return false;
  return !!db.row(
    `SELECT 1 FROM permission_grant_change c
     WHERE c.seq=?1 AND c.origin_store_id=?2 AND c.subject_id=?3
       AND (c.session_id=?4 OR EXISTS (
         SELECT 1 FROM permission_grant g WHERE g.origin_store_id=?2 AND g.subject_id=?3
           AND g.workspace_id=?5 AND (g.seq=c.seq OR g.revoked_seq=c.seq)
           AND json_extract(g.payload_json,'$.contractId')='${persistentPrefix}'))
       AND NOT EXISTS (
         SELECT 1 FROM permission_grant_change d WHERE d.origin_store_id=?2 AND d.subject_id=?3
           AND d.session_id=?4 AND d.seq>?1 AND d.kind<>'grant')
       AND NOT EXISTS (
         SELECT 1 FROM permission_grant g WHERE g.origin_store_id=?2 AND g.subject_id=?3
           AND g.workspace_id=?5 AND g.revoked_seq>?1
           AND json_extract(g.payload_json,'$.contractId')='${persistentPrefix}')`,
    decimal(observed),
    store,
    subject,
    session,
    value.session.workspace_id!,
  );
}
const desktopContract = 'builtin.shell.desktop-application';
const queryContract = 'builtin.mcp.auto-query';
function reviewedScope(snapshot: DispatchInput['authorization']['snapshot']) {
  if (snapshot?.namespace === 'builtin.business.permissions') {
    const wrapper = snapshot.data;
    if (!wrapper || typeof wrapper !== 'object' || Array.isArray(wrapper)) return;
    if (wrapper.gate !== null) {
      const gate = wrapper.gate;
      if (
        !gate ||
        typeof gate !== 'object' ||
        Array.isArray(gate) ||
        gate.namespace !== 'builtin.planning' ||
        gate.version !== '1'
      )
        return;
      const plan = gate.data;
      if (
        !plan ||
        typeof plan !== 'object' ||
        Array.isArray(plan) ||
        !plan.planning ||
        typeof plan.planning !== 'object' ||
        Array.isArray(plan.planning) ||
        plan.planning.status !== 'disabled'
      )
        return;
    }
    snapshot = wrapper.current as NonNullable<typeof snapshot>;
  }
  const data = snapshot?.data;
  if (
    snapshot?.namespace !== 'builtin.permissions' ||
    snapshot.version !== '1' ||
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    data.mode !== 'auto' ||
    data.workspaceTrust !== true ||
    (!data.desktopReview && !data.mcpQueryReview)
  )
    return;
  const cap = data.capability;
  if (data.mcpQueryReview) {
    const offer = parseGrantOffer(data.mcpQueryReview);
    const binding = offer.policyBindings[0];
    if (
      !cap ||
      typeof cap !== 'object' ||
      Array.isArray(cap) ||
      cap.kind !== 'tool' ||
      cap.hardAllowed !== true ||
      typeof cap.definitionId !== 'string' ||
      !/^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(cap.definitionId) ||
      offer.contractId !== queryContract ||
      offer.ruleId !== 'builtin.mcp.query' ||
      offer.bindings.length !== 1 ||
      !binding?.satisfiesCheck ||
      binding.requireApproval ||
      binding.capability.kind !== 'tool' ||
      binding.capability.definitionId !== cap.definitionId ||
      binding.capability.definitionVersion !== cap.definitionVersion
    )
      return;
    return offer;
  }
  const offer = parseGrantOffer(data.desktopReview);
  const binding = offer.policyBindings[0];
  const app = offer.scope;
  if (
    !cap ||
    typeof cap !== 'object' ||
    Array.isArray(cap) ||
    cap.macosGuiShell !== true ||
    cap.hardAllowed !== true ||
    !app ||
    typeof app !== 'object' ||
    Array.isArray(app) ||
    !app.identity ||
    cap.desktopApplication !== app.identity ||
    offer.contractId !== desktopContract ||
    offer.ruleId !== 'builtin.shell.application' ||
    offer.bindings.length !== 1 ||
    !binding?.satisfiesCheck ||
    binding.requireApproval ||
    binding.capability.kind !== 'job' ||
    binding.capability.definitionId !== 'shell.command' ||
    binding.capability.definitionVersion !== '1'
  )
    return;
  return offer;
}
// New grants for unrelated apps do not revoke a checked application. A clear always does.
function desktopEpoch(db: SqliteOperations, store: string, subject: string, session: string) {
  return String(
    db.row(
      "SELECT CAST(MAX(seq) AS TEXT) AS revision FROM permission_grant_change WHERE origin_store_id=? AND subject_id=? AND session_id=? AND kind='clear'",
      store,
      subject,
      session,
    )?.revision ?? '0',
  );
}
// Only directly reviewed app and MCP query scopes can be sources. No synthetic human interaction.
export function desktopApprovalStamp(db: SqliteOperations, input: DispatchInput, execution: Row) {
  const auth = input.authorization;
  if (!auth.checkExecutionId || auth.interactionId || auth.grant || auth.policyEvidenceId)
    return {};
  const offer = reviewedScope(auth.snapshot);
  if (
    offer?.contractId === queryContract &&
    execution.kind === 'tool' &&
    execution.adapter_id === offer.bindings[0]?.definitionId
  ) {
    const value = target(db, input.executionId, input.expectedStoreId);
    return {
      mcpQueryEpoch: desktopEpoch(
        db,
        input.expectedStoreId,
        String(value.command.subject_id),
        String(execution.session_id),
      ),
    };
  }
  if (
    execution.kind !== 'job' ||
    execution.adapter_id !== 'shell.command' ||
    !auth.materialReviewed ||
    offer?.contractId !== desktopContract
  )
    return {};
  const value = target(db, input.executionId, input.expectedStoreId);
  return {
    desktopGrantEpoch: desktopEpoch(
      db,
      input.expectedStoreId,
      String(value.command.subject_id),
      String(execution.session_id),
    ),
  };
}

export const desktopApprovalCandidatesSql = `SELECT e.id,e.dispatch_authorization_json FROM execution e JOIN command c ON e.origin_command_id=c.id
    WHERE e.origin_store_id=? AND e.session_id=? AND c.subject_id=? AND e.kind='job' AND e.adapter_id='shell.command'
    AND e.definition_version='1' AND e.state='succeeded' AND e.dispatched=1 AND e.cancel_requested=0
    AND json_extract(e.dispatch_authorization_json,'$.desktopGrantEpoch')=?
    AND coalesce(json_extract(e.dispatch_authorization_json,'$.snapshot.data.current.data.desktopReview.scopeDigest'),
                 json_extract(e.dispatch_authorization_json,'$.snapshot.data.desktopReview.scopeDigest'))=?
    ORDER BY e.rowid DESC`;

const queryCandidatesSql = `SELECT e.id,e.dispatch_authorization_json FROM execution e JOIN command c ON e.origin_command_id=c.id
 WHERE e.origin_store_id=? AND e.session_id=? AND c.subject_id=? AND e.kind='tool'
 AND e.adapter_id=? AND e.definition_version=? AND e.state='succeeded' AND e.dispatched=1 AND e.cancel_requested=0
 AND json_extract(e.dispatch_authorization_json,'$.mcpQueryEpoch')=?
 AND coalesce(json_extract(e.dispatch_authorization_json,'$.snapshot.data.current.data.mcpQueryReview.scopeDigest'),
 json_extract(e.dispatch_authorization_json,'$.snapshot.data.mcpQueryReview.scopeDigest'))=?
 ORDER BY e.rowid DESC`;

function priorReviewedApproval(
  db: SqliteOperations,
  value: ReturnType<typeof target>,
  offer: GrantOffer,
): GrantUse | null {
  const current = value.execution;
  const query = offer.contractId === queryContract;
  if (
    value.session.parent_id !== null ||
    (query
      ? current.kind !== 'tool' ||
        current.adapter_id !== offer.bindings[0]?.definitionId ||
        current.definition_version !== offer.bindings[0]?.definitionVersion
      : offer.contractId !== desktopContract ||
        current.kind !== 'job' ||
        current.adapter_id !== 'shell.command' ||
        current.definition_version !== '1')
  )
    return null;
  const revision = epoch(
    db,
    String(current.origin_store_id),
    String(value.command.subject_id),
    String(current.session_id),
  );
  const rows = db.rows(
    query ? queryCandidatesSql : desktopApprovalCandidatesSql,
    current.origin_store_id!,
    current.session_id!,
    value.command.subject_id!,
    ...(query ? [current.adapter_id!, current.definition_version!] : []),
    desktopEpoch(
      db,
      String(current.origin_store_id),
      String(value.command.subject_id),
      String(current.session_id),
    ),
    offer.scopeDigest,
  );
  for (const row of rows) {
    const auth = JSON.parse(
      String(row.dispatch_authorization_json),
    ) as DispatchInput['authorization'];
    const original = reviewedScope(auth.snapshot);
    if (
      !original ||
      !auth.allowed ||
      !auth.checkExecutionId ||
      (!query && !auth.materialReviewed) ||
      auth.interactionId ||
      auth.grant ||
      auth.policyEvidenceId ||
      canonicalJson(original as unknown as Json) !== canonicalJson(offer as unknown as Json)
    )
      continue;
    if (
      db.row(
        "SELECT id FROM command WHERE kind='authorization.invalidate' AND status='applied' AND cancelled=0 AND origin_store_id=? AND json_extract(receipt_json,'$.checkExecutionId')=?",
        current.origin_store_id!,
        auth.checkExecutionId,
      )
    )
      continue;
    try {
      const { payload, result } = authorizationCheckFact(
        db,
        String(row.id),
        auth.checkExecutionId,
        auth.revision,
      );
      if (
        result.decision !== 'approve_once' ||
        (!query && !result.materialReviewed) ||
        payload.requireApproval !== false
      )
        continue;
      const binding = offer.policyBindings[0]!;
      return {
        grantId: `${query ? 'mcp-query' : 'desktop'}-${auth.checkExecutionId}`,
        revision,
        acceptedRevision: auth.revision,
        offer,
        binding: binding.capability,
        reuseRevision: binding.reuseRevision,
      };
    } catch (error) {
      if (!(error instanceof AgentError)) throw error;
    }
  }
  return null;
}

export function verifyPermissionGrantDispatch(db: SqliteOperations, input: DispatchInput): void {
  const reference = input.authorization.grant;
  if (!reference) return;
  if (
    typeof reference !== 'object' ||
    Array.isArray(reference) ||
    typeof reference.grantId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(reference.grantId) ||
    typeof reference.revision !== 'string'
  )
    throw new AgentError('permission_grant_unverifiable');
  if (
    Object.keys(reference).some(
      (key) =>
        !['grantId', 'revision', 'acceptedRevision', 'offer', 'binding', 'reuseRevision'].includes(
          key,
        ),
    )
  )
    throw new AgentError('permission_grant_unverifiable');
  decimal(reference.revision);
  const offer = parseGrantOffer(reference.offer);
  const policyBinding = offer.policyBindings.find((binding) =>
    sameCapability(binding.capability, reference.binding),
  );
  if (!policyBinding || policyBinding.reuseRevision !== reference.reuseRevision)
    throw new AgentError('permission_grant_changed');
  const value = target(db, input.executionId, input.expectedStoreId);
  if (
    (offer.contractId === desktopContract && reference.grantId.startsWith('desktop-')) ||
    offer.contractId === queryContract
  ) {
    const expected = reviewedScope(input.authorization.snapshot);
    const actual = expected && priorReviewedApproval(db, value, expected);
    if (
      !actual ||
      input.authorization.interactionId ||
      input.authorization.checkExecutionId ||
      input.authorization.policyEvidenceId ||
      canonicalJson(actual as unknown as Json) !== canonicalJson(reference as unknown as Json)
    )
      throw new AgentError('permission_grant_changed');
    return;
  }
  const row = db.row('SELECT * FROM permission_grant WHERE id=?', reference.grantId);
  if (
    !row ||
    row.origin_store_id !== input.expectedStoreId ||
    row.revoked_seq !== null ||
    !exact(row, value, offer) ||
    row.payload_json !== canonicalJson(offer as unknown as Json) ||
    String(row.decision_revision) !== reference.acceptedRevision ||
    !sameCapability(reference.binding, {
      kind: String(value.execution.kind) as 'tool' | 'job',
      definitionId: String(value.execution.adapter_id),
      definitionVersion: String(value.execution.definition_version),
    }) ||
    !dispatchEpochMatches(db, value, row, offer, reference.revision)
  )
    throw new AgentError('permission_grant_changed');
  proof(db, row);
  if (isShellHandoffContract(offer.contractId)) {
    const accepted = commandGrantProof(db, row, value.execution, offer);
    const auth = input.authorization;
    if (
      !accepted ||
      auth.revision !== accepted.revision ||
      auth.materialReviewed !== true ||
      auth.policyEvidenceId ||
      auth.executionConfirmation ||
      (accepted.first
        ? auth.interactionId !== row.id || auth.checkExecutionId !== undefined
        : auth.interactionId !== undefined || auth.checkExecutionId !== accepted.checkId)
    )
      throw new AgentError('permission_grant_changed');
  }
}
export function callPermissionGrant(
  db: SqliteOperations,
  method: string,
  args: unknown[],
): unknown {
  if (method === 'clearPermissionGrants') {
    const input = args[0] as Parameters<Store['clearPermissionGrants']>[0];
    return db.tx(() => {
      db.identity(input.expectedStoreId);
      const session = scope(db, input.sessionId, input.subjectId);
      decimal(input.ifRevision);
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.commandId))
        throw new AgentError('invalid_host_mutation');
      const request: Json = { sessionId: input.sessionId, ifRevision: input.ifRevision };
      const requestDigest = createHash('sha256').update(canonicalJson(request)).digest('hex');
      const prior = db.row('SELECT * FROM host_mutation WHERE id=?', input.commandId);
      if (prior) {
        if (
          prior.origin_store_id !== input.expectedStoreId ||
          prior.subject_id !== input.subjectId ||
          prior.kind !== 'permission.grants.clear' ||
          prior.scope !== `session:${input.sessionId}` ||
          prior.request_digest !== requestDigest
        )
          throw new AgentError('host_mutation_conflict');
      } else {
        if (epoch(db, input.expectedStoreId, input.subjectId, input.sessionId) !== input.ifRevision)
          throw new AgentError('host_control_conflict');
        const revision = change(
          db,
          input.expectedStoreId,
          input.subjectId,
          input.sessionId,
          'clear',
        );
        db.run(
          `UPDATE permission_grant SET revoked_seq=? WHERE origin_store_id=? AND subject_id=? AND ${visible} AND revoked_seq IS NULL`,
          revision,
          input.expectedStoreId,
          input.subjectId,
          input.sessionId,
          session.workspace_id!,
        );
        db.run(
          "INSERT INTO host_mutation(id,origin_store_id,subject_id,kind,scope,request_digest,safe_request_json,state,receipt_json) VALUES(?,?,?,'permission.grants.clear',?,?,?,'applied',?)",
          input.commandId,
          input.expectedStoreId,
          input.subjectId,
          `session:${input.sessionId}`,
          requestDigest,
          canonicalJson(request),
          canonicalJson({ status: 'applied', sessionId: input.sessionId, revision }),
        );
        db.event(input.sessionId, input.commandId, 'permission.grants.cleared');
      }
      const saved = db.row('SELECT * FROM host_mutation WHERE id=?', input.commandId)!;
      return {
        id: String(saved.id),
        originStoreId: String(saved.origin_store_id),
        subjectId: String(saved.subject_id),
        kind: 'permission.grants.clear',
        scope: String(saved.scope),
        requestDigest: String(saved.request_digest),
        safeRequest: JSON.parse(String(saved.safe_request_json)),
        state: saved.state,
        receipt: JSON.parse(String(saved.receipt_json)),
      };
    });
  }
  db.db.run('BEGIN');
  try {
    const input = args[0] as Parameters<Store['listPermissionGrants']>[0] & {
      executionId: string;
      offers: readonly GrantOffer[];
    };
    db.identity(input.expectedStoreId);
    let result: unknown;
    if (method === 'getPermissionGrant') {
      const value = target(db, input.executionId, input.expectedStoreId);
      result = null;
      for (const current of input.offers) {
        parseGrantOffer(current);
        const rows = db.db
          .query(
            `SELECT * FROM permission_grant WHERE origin_store_id=? AND subject_id=? AND ${visible} AND scope_digest=? AND revoked_seq IS NULL ORDER BY seq DESC`,
          )
          .all(
            input.expectedStoreId,
            value.command.subject_id!,
            value.execution.session_id!,
            value.session.workspace_id!,
            current.scopeDigest,
          ) as Row[];
        for (const row of rows) {
          const offer = parseGrantOffer(JSON.parse(String(row.payload_json)));
          const binding = {
            kind: String(value.execution.kind) as 'tool' | 'job',
            definitionId: String(value.execution.adapter_id),
            definitionVersion: String(value.execution.definition_version),
          };
          const prior = offer.policyBindings.find((entry) =>
            sameCapability(entry.capability, binding),
          );
          const now = current.policyBindings.find((entry) =>
            sameCapability(entry.capability, binding),
          );
          if (
            !exact(row, value, current) ||
            !prior ||
            !now ||
            canonicalJson(prior as unknown as Json) !== canonicalJson(now as unknown as Json) ||
            canonicalJson(offer.scope) !== canonicalJson(current.scope) ||
            offer.ruleId !== current.ruleId ||
            offer.contractId !== current.contractId
          )
            continue;
          proof(db, row);
          if (isShellHandoffContract(offer.contractId)) {
            try {
              if (!commandGrantProof(db, row, value.execution, offer)) continue;
            } catch (error) {
              // Changes to an earlier review invalidate only that candidate.
              if (
                error instanceof AgentError &&
                error.code === 'authorization_check_binding_changed'
              )
                continue;
              throw error;
            }
          }
          result = {
            grantId: String(row.id),
            revision: epoch(
              db,
              input.expectedStoreId,
              String(value.command.subject_id),
              String(value.execution.session_id),
            ),
            acceptedRevision: String(row.decision_revision),
            offer,
            binding,
            reuseRevision: now.reuseRevision,
          } satisfies GrantUse;
          break;
        }
        if (
          !result &&
          (current.contractId === desktopContract || current.contractId === queryContract)
        )
          result = priorReviewedApproval(db, value, current);
        if (result) break;
      }
    } else {
      const session = scope(db, input.sessionId, input.subjectId);
      const highWaterSeq = String(
        db.row('SELECT CAST(MAX(seq) AS TEXT) AS seq FROM permission_grant_change')?.seq ?? '0',
      );
      const after = decimal(input.afterSeq ?? '0'),
        upper = decimal(input.upperSeq ?? highWaterSeq);
      const limit = input.limit ?? 100;
      if (
        after > upper ||
        upper > decimal(highWaterSeq) ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 200
      )
        throw new AgentError('invalid_permission_grant_page');
      const rows = db.db
        .query(
          `SELECT *,CAST(seq AS TEXT) AS page_seq FROM permission_grant
            WHERE origin_store_id=? AND subject_id=? AND ${visible}
             AND seq>? AND seq<=? AND revoked_seq IS NULL
             AND json_extract(payload_json,'$.contractId')<>'builtin.shell.task-command'
             ORDER BY seq LIMIT ?`,
        )
        .all(
          input.expectedStoreId,
          input.subjectId,
          input.sessionId,
          session.workspace_id!,
          after,
          upper,
          limit + 1,
        ) as Row[];
      const items = rows
        .slice(0, limit)
        .map((row) => ({ seq: String(row.page_seq), grant: projection(row) }));
      result = {
        storeId: input.expectedStoreId,
        sessionId: input.sessionId,
        revision: epoch(db, input.expectedStoreId, input.subjectId, input.sessionId),
        items,
        highWaterSeq,
        upperSeq: String(upper),
        nextAfterSeq: rows.length > limit ? items.at(-1)!.seq : null,
        snapshotCursor: String(
          db.row('SELECT CAST(MAX(cursor) AS TEXT) AS cursor FROM change_event')?.cursor ?? '0',
        ),
      };
    }
    db.db.run('COMMIT');
    return result;
  } catch (error) {
    return db.rollback(error);
  }
}
