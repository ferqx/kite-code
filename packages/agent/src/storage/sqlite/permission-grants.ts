import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import {
  type GrantOffer,
  type GrantUse,
  grantTask,
  isShellHandoffContract,
  parseGrantOffer,
  retiredBrowserGrant,
  sameCapability,
  selectedApprovalOption,
} from '../../permission-grants';
import type { DispatchInput, Store } from '../port';
import { AgentError, type InteractionAnswer, type Json, type PermissionGrant } from '../types';
import type { SqliteOperations } from './operations';

const persistentPrefix = 'builtin.shell.workspace-command';
const workspaceRules = "('builtin.shell.persistent-prefix','builtin.shell.workspace-command')";
// A shared prefix keeps its original Session, interaction and decision. It is
// visible only to the same owner in the same workspace, even when clearing.
const visible = `(session_id=? OR
  (workspace_id=? AND json_extract(payload_json,'$.contractId') IN ${workspaceRules}
   AND EXISTS (SELECT 1 FROM session origin WHERE origin.id=permission_grant.session_id
     AND origin.workspace_id=permission_grant.workspace_id AND origin.delete_requested=0)))`;
// A root can inspect and revoke its explicit read groups and session-wide family approvals.
// Lookups deliberately continue to use the original, session-only predicate.
const groupMember = `EXISTS (
  SELECT 1 FROM permission_grant_change g JOIN session child ON child.id=permission_grant.session_id
  WHERE g.origin_store_id=permission_grant.origin_store_id AND g.subject_id=permission_grant.subject_id
  AND g.kind='read-group:'||permission_grant.id AND g.session_id=child.parent_id
  AND g.session_id=json_extract(permission_grant.payload_json,'$.scope.task.rootSessionId')
  AND child.workspace_id=permission_grant.workspace_id
)`;
const familyMember = `EXISTS (
  SELECT 1 FROM permission_grant_change marker JOIN session actor ON actor.id=permission_grant.session_id
  WHERE marker.origin_store_id=permission_grant.origin_store_id AND marker.subject_id=permission_grant.subject_id
    AND marker.session_id=actor.root_id AND marker.kind='read-family:'||permission_grant.id
    AND actor.workspace_id=permission_grant.workspace_id
)`;
const rootAudience = `(CASE WHEN ${familyMember} THEN (SELECT root_id FROM session WHERE id=permission_grant.session_id)
  WHEN ${groupMember} THEN json_extract(payload_json,'$.scope.task.rootSessionId') END)`;
const directory = `(${visible} OR ${rootAudience}=?)`;
// Legacy decisions survive only for the original child Runs. A live-owner
// grant may span root turns only while its own detached Job is still running.
// The original task remains the issuer, including its cancellation fences.
const activeTask = `EXISTS (
  SELECT 1 FROM execution source LEFT JOIN execution parent ON parent.id=source.parent_execution_id
  JOIN run r ON r.id=COALESCE(source.run_id,parent.run_id)
  JOIN session s ON s.id=r.session_id
  JOIN session root ON root.id=s.root_id
  WHERE source.id=permission_grant.execution_id AND source.cancel_requested=0
    AND r.session_id=permission_grant.session_id AND r.cancel_requested=0
    AND ((r.is_active=1 AND (json_type(permission_grant.payload_json,'$.scope.liveOwnerExecutionId') IS NULL
           OR source.state IN ('planned','dispatching','running')))
      OR ((r.is_active=1 OR r.status='completed') AND s.id=root.id
      AND json_extract(permission_grant.payload_json,'$.contractId')='builtin.mcp.task-connection'
      AND ((json_extract(permission_grant.payload_json,'$.scope.liveOwnerExecutionId')=source.id
        AND source.adapter_id='mcp.connect' AND source.dispatched=1 AND source.state='succeeded'
        AND json_extract(source.dispatch_authorization_json,'$.grant.grantId')=permission_grant.id
        AND EXISTS (
          SELECT 1 FROM execution j WHERE j.parent_execution_id=source.id
            AND j.origin_store_id=source.origin_store_id AND j.session_id=source.session_id
            AND j.adapter_id='mcp.source.connection' AND j.state='running'
            AND j.dispatched=1 AND j.cancel_requested=0
            AND json_extract(j.intent_json,'$.serverId')=json_extract(permission_grant.payload_json,'$.scope.serverId')
        ))
      OR (json_type(permission_grant.payload_json,'$.scope.liveOwnerExecutionId') IS NULL AND EXISTS (
        SELECT 1 FROM execution spawn JOIN execution carrier ON carrier.parent_execution_id=spawn.id
        JOIN run child ON child.session_id=carrier.child_session_id
        JOIN command origin ON origin.id=child.origin_command_id
        JOIN session consumer ON consumer.id=child.session_id
        WHERE spawn.run_id=r.id AND spawn.adapter_id='task.spawn' AND spawn.dispatched=1
          AND spawn.cancel_requested=0 AND spawn.state='succeeded'
          AND carrier.session_id=s.id AND carrier.dispatched=1 AND carrier.cancel_requested=0
          AND carrier.state='running' AND carrier.adapter_id IN ('agent/general','agent/explore')
          AND child.is_active=1 AND child.cancel_requested=0 AND consumer.parent_id=s.id
          AND consumer.delete_requested=0 AND child.root_work_command_id=r.root_work_command_id
          AND child.root_work_seq=r.root_work_seq AND origin.kind='child.start' AND origin.cancelled=0
          AND json_extract(origin.request_json,'$.parentExecutionId')=carrier.id
      )))))
    AND s.delete_requested=0 AND root.delete_requested=0
    AND s.stop_boundary<r.root_work_seq AND root.stop_boundary<r.root_work_seq
    AND r.root_work_command_id=json_extract(payload_json,'$.scope.task.rootWorkCommandId')
    AND CAST(r.root_work_seq AS TEXT)=json_extract(payload_json,'$.scope.task.rootWorkSeq')
)`;
// Keep retired wildcard decisions for history, never for lookup or the active directory.
const currentLifetime = `(json_extract(payload_json,'$.contractId') <> 'builtin.browser.session'
 OR json_extract(payload_json,'$.scope.origin') IS NOT '*') AND (json_extract(payload_json,'$.scope.task.rootWorkCommandId') IS NULL OR ${activeTask})`;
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
           AND (json_extract(payload_json,'$.contractId') IN ${workspaceRules}
                OR ${rootAudience}=?3
                OR (session_id=?3 AND revoked_seq IS NOT NULL))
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

// Answering a card and accepting its decision are separate transactions. A clear
// must cover approvals in that gap without touching once-only or unanswered cards.
const invalidateAnswers = `INSERT INTO permission_grant_change(origin_store_id,subject_id,session_id,kind)
  SELECT i.origin_store_id,i.subject_id,i.session_id,'revoked-answer:'||i.id
  FROM interaction i JOIN session s ON s.id=i.session_id
  JOIN execution e ON e.id=i.execution_id AND e.state='planned'
  JOIN json_each(i.request_json,'$.options') o
  WHERE i.origin_store_id=?1 AND i.kind='approval' AND i.state='answered'
    AND i.accepted_decision_revision IS NULL AND json_extract(i.answer_json,'$.decision')='approve'
    AND o.type='object' AND json_extract(o.value,'$.kind')='scope'
    AND json_extract(o.value,'$.optionId')=json_extract(i.answer_json,'$.optionId')`;

function invalidateAnsweredScopes(
  db: SqliteOperations,
  input: Parameters<Store['clearPermissionGrants']>[0],
  session: Row,
) {
  db.run(
    `${invalidateAnswers} AND i.subject_id=?2 AND s.workspace_id=?3
       AND (i.session_id=?4 OR json_extract(o.value,'$.contractId')=?5
            OR EXISTS (SELECT 1 FROM permission_grant_change g
              WHERE g.origin_store_id=i.origin_store_id AND g.subject_id=i.subject_id
              AND g.session_id=?4 AND g.kind IN ('read-group:'||i.id,'read-family:'||i.id)))`,
    input.expectedStoreId,
    input.subjectId,
    session.workspace_id!,
    input.sessionId,
    persistentPrefix,
  );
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
  const revision = change(db, input.expectedStoreId, input.subjectId, input.sessionId, 'revoke');
  db.run(
    'UPDATE permission_grant SET revoked_seq=? WHERE id=? AND revoked_seq IS NULL',
    revision,
    input.interactionId,
  );
}
export function revokeWorkGrants(db: SqliteOperations, run: Row): void {
  // A child or attached Job can still be waiting for owner acceptance when
  // steering takes effect in the parent. Its old answer must not issue a grant.
  db.run(
    `${invalidateAnswers} AND (i.session_id=?2 OR i.presentation_session_id=?2)
       AND json_extract(o.value,'$.scope.task.rootWorkCommandId')=?
       AND json_extract(o.value,'$.scope.task.rootWorkSeq')=CAST(? AS TEXT)`,
    run.origin_store_id!,
    run.session_id!,
    run.root_work_command_id!,
    run.root_work_seq!,
  );
  const rows = db.rows(
    `SELECT g.id,g.subject_id,g.session_id FROM permission_grant g
    JOIN session s ON s.id=g.session_id
    WHERE g.origin_store_id=? AND (s.id=? OR s.parent_id=?) AND g.revoked_seq IS NULL
      AND json_extract(g.payload_json,'$.scope.task.rootWorkCommandId')=?
      AND json_extract(g.payload_json,'$.scope.task.rootWorkSeq')=CAST(? AS TEXT)`,
    run.origin_store_id!,
    run.session_id!,
    run.session_id!,
    run.root_work_command_id!,
    run.root_work_seq!,
  );
  for (const row of rows)
    revokePermissionGrant(db, {
      interactionId: String(row.id),
      expectedStoreId: String(run.origin_store_id),
      subjectId: String(row.subject_id),
      sessionId: String(row.session_id),
    });
}

// Read the original host labels for old and new grants. Never use remote
// arguments or dynamic registration IDs as a user-facing service name.
function mcpResource(policy: Json): string | undefined {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return;
  if (Array.isArray(policy.policies)) {
    const labels = new Set(
      policy.policies
        .map((entry) =>
          mcpResource(
            policy.kind === 'parent_child_permission_intersection' &&
              entry &&
              typeof entry === 'object' &&
              !Array.isArray(entry)
              ? (entry.request ?? null)
              : entry,
          ),
        )
        .filter(Boolean),
    );
    return labels.size === 1 ? [...labels][0] : undefined;
  }
  if (policy.kind === 'approval_after_check_timeout')
    return mcpResource(policy.originalRequest ?? null);
  const names = policy.mcpApprovalNames ?? policy.mcpConnectionApproval;
  if (
    !names ||
    typeof names !== 'object' ||
    Array.isArray(names) ||
    typeof names.serverName !== 'string'
  )
    return;
  return [names.serverName, names.toolName]
    .filter((v) => typeof v === 'string' && v)
    .join(' · ')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .slice(0, 400);
}
function projection(row: Row, sessionId: string): PermissionGrant {
  const offer = publicOffer(parseGrantOffer(JSON.parse(String(row.payload_json))));
  const label = row.mcp_policy && mcpResource(JSON.parse(String(row.mcp_policy)));
  return {
    ...offer,
    ...(label ? { presentation: { label, details: [] } } : {}),
    ...(row.family_root_id === sessionId && row.session_id !== sessionId
      ? { familyRootSessionId: String(row.family_root_id) }
      : {}),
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
function taskMatches(execution: Row, offer: GrantOffer): boolean {
  const task = grantTask(offer);
  return (
    !task ||
    ((!task.rootSessionId || execution.root_session_id === task.rootSessionId) &&
      execution.root_work_command_id === task.rootWorkCommandId &&
      String(execution.root_work_seq) === task.rootWorkSeq &&
      !execution.cancel_requested)
  );
}
function workspaceCommandShape(offer: GrantOffer, execution: Row) {
  const { scope } = offer;
  return (
    offer.ruleId === 'builtin.shell.command' &&
    (execution.kind === 'job'
      ? execution.adapter_id === 'shell.command'
      : execution.kind === 'tool' &&
        ['shell.execute', 'shell.launch'].includes(String(execution.adapter_id))) &&
    execution.definition_version === '1' &&
    offer.bindings.length === 1 &&
    !!scope &&
    typeof scope === 'object' &&
    !Array.isArray(scope) &&
    Object.keys(scope).length === 2 &&
    typeof scope.environmentDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(scope.environmentDigest) &&
    Array.isArray(scope.prefix) &&
    scope.prefix.length === 2 &&
    scope.prefix[0] === 'git' &&
    scope.prefix[1] === 'ls-remote'
  );
}
function exact(
  db: SqliteOperations,
  row: Row,
  value: ReturnType<typeof target>,
  offer: GrantOffer,
): boolean {
  if (
    offer.contractId === persistentPrefix &&
    (value.session.parent_id !== null ||
      !workspaceCommandShape(offer, value.execution) ||
      !db.row(
        'SELECT id FROM session WHERE id=? AND workspace_id=? AND delete_requested=0 AND parent_id IS NULL',
        row.session_id!,
        row.workspace_id!,
      ))
  )
    return false;
  return (
    taskMatches(value.execution, offer) &&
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
export function proof(db: SqliteOperations, row: Row): void {
  const interaction = db.row('SELECT * FROM interaction WHERE id=?', row.id!);
  const original = db.row('SELECT * FROM execution WHERE id=?', row.execution_id!);
  const offer = parseGrantOffer(JSON.parse(String(row.payload_json)));
  if (
    !original ||
    !taskMatches(original, offer) ||
    (grantTask(offer) &&
      !db.row(`SELECT id FROM permission_grant WHERE id=? AND ${activeTask}`, row.id!))
  )
    throw new AgentError('permission_grant_changed');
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
  if (retiredBrowserGrant(offer)) throw new AgentError('permission_grant_changed');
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
  if (!taskMatches(execution, offer) || offer.contractId === 'builtin.shell.task-command')
    throw new AgentError('permission_grant_unverifiable');
  if (isShellHandoffContract(offer.contractId))
    throw new AgentError('permission_grant_unverifiable');
  const value = target(db, String(execution.id), String(interaction.origin_store_id));
  if (
    offer.contractId === persistentPrefix &&
    (value.session.parent_id !== null || !workspaceCommandShape(offer, execution))
  )
    throw new AgentError('permission_grant_unverifiable');
  if (
    db.row(
      `SELECT seq FROM permission_grant_change WHERE origin_store_id=? AND subject_id=?
        AND session_id=? AND kind='revoked-answer:'||?`,
      interaction.origin_store_id!,
      interaction.subject_id!,
      execution.session_id!,
      interaction.id!,
    )
  )
    throw new AgentError('permission_grant_changed');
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
const desktopContract = 'builtin.shell.desktop-application';
const queryContract = 'builtin.mcp.auto-query';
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
  if (retiredBrowserGrant(offer)) throw new AgentError('permission_grant_changed');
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
    throw new AgentError('permission_grant_changed');
  }
  const row = db.row('SELECT * FROM permission_grant WHERE id=?', reference.grantId);
  if (
    !row ||
    row.origin_store_id !== input.expectedStoreId ||
    row.revoked_seq !== null ||
    !exact(db, row, value, offer) ||
    row.payload_json !== canonicalJson(offer as unknown as Json) ||
    String(row.decision_revision) !== reference.acceptedRevision ||
    !sameCapability(reference.binding, {
      kind: String(value.execution.kind) as 'tool' | 'job',
      definitionId: String(value.execution.adapter_id),
      definitionVersion: String(value.execution.definition_version),
    }) ||
    isShellHandoffContract(offer.contractId) ||
    reference.revision !==
      epoch(
        db,
        String(row.origin_store_id),
        String(value.command.subject_id),
        String(value.execution.session_id),
      )
  )
    throw new AgentError('permission_grant_changed');
  proof(db, row);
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
        invalidateAnsweredScopes(db, input, session);
        const revision = change(
          db,
          input.expectedStoreId,
          input.subjectId,
          input.sessionId,
          'clear',
        );
        db.run(
          `UPDATE permission_grant SET revoked_seq=? WHERE origin_store_id=? AND subject_id=? AND ${directory} AND revoked_seq IS NULL`,
          revision,
          input.expectedStoreId,
          input.subjectId,
          input.sessionId,
          session.workspace_id!,
          input.sessionId,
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
            `SELECT * FROM permission_grant WHERE origin_store_id=? AND subject_id=? AND ${visible}
              AND scope_digest=? AND revoked_seq IS NULL AND ${currentLifetime}
              ORDER BY (execution_id=?) DESC, seq DESC`,
          )
          .all(
            input.expectedStoreId,
            value.command.subject_id!,
            value.execution.session_id!,
            value.session.workspace_id!,
            current.scopeDigest,
            input.executionId,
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
            !exact(db, row, value, current) ||
            !prior ||
            !now ||
            canonicalJson(prior as unknown as Json) !== canonicalJson(now as unknown as Json) ||
            canonicalJson(offer.scope) !== canonicalJson(current.scope) ||
            offer.ruleId !== current.ruleId ||
            offer.contractId !== current.contractId
          )
            continue;
          proof(db, row);
          if (isShellHandoffContract(offer.contractId)) continue;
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
          `SELECT *,CAST(seq AS TEXT) AS page_seq,
            CASE WHEN json_extract(payload_json,'$.contractId') IN ('builtin.mcp.session-tool','builtin.mcp.task-connection')
              THEN (SELECT json_extract(i.request_json,'$.policy') FROM interaction i WHERE i.id=permission_grant.id AND json_type(i.request_json,'$.policy')='object')
            END AS mcp_policy, CASE WHEN ${familyMember}
            THEN (SELECT root_id FROM session WHERE id=permission_grant.session_id) END AS family_root_id FROM permission_grant
            WHERE origin_store_id=? AND subject_id=? AND ${directory}
             AND seq>? AND seq<=? AND revoked_seq IS NULL
             AND json_extract(payload_json,'$.contractId')<>'builtin.shell.task-command'
             AND ${currentLifetime}
             ORDER BY seq LIMIT ?`,
        )
        .all(
          input.expectedStoreId,
          input.subjectId,
          input.sessionId,
          session.workspace_id!,
          input.sessionId,
          after,
          upper,
          limit + 1,
        ) as Row[];
      const items = rows
        .slice(0, limit)
        .map((row) => ({ seq: String(row.page_seq), grant: projection(row, input.sessionId) }));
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
