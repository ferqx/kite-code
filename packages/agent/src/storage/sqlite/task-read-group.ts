import { canonicalJson } from '../../json';
import {
  type ApprovalOption,
  approvalOptions,
  grantDigest,
  grantTask,
  selectedApprovalOption,
  sessionScope,
} from '../../permission-grants';
import type { PermissionControlRead, Store } from '../port';
import { AgentError, type InteractionAnswer, type InteractionRecord, type Json } from '../types';
import { verifyHostControlReads } from './host-control-dispatch';
import type { SqliteOperations } from './operations';
import { proof } from './permission-grants';

type Row = Record<string, string | number | bigint | null | undefined>;
type ScopeOption = Extract<ApprovalOption, { kind: 'scope' }>;
type Response = Parameters<Store['answerInteraction']>[0];
const object = (v: Json): v is Record<string, Json> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function taskRead(request: Json, root: string): ScopeOption | undefined {
  if (!object(request) || !Array.isArray(request.options) || request.approvalRequestDigest) return;
  for (const candidate of request.options) {
    if (
      !object(candidate) ||
      candidate.kind !== 'scope' ||
      typeof candidate.optionId !== 'string' ||
      !candidate.optionId.startsWith('scope-') ||
      !['builtin.files.read-slot', 'builtin.web.exact-origin', 'builtin.mcp.session-tool'].includes(
        String(candidate.contractId),
      )
    )
      continue;
    const selected = selectedApprovalOption(request, candidate.optionId);
    if (
      selected.kind === 'scope' &&
      selected.bindings.length === 1 &&
      selected.optionId === 'scope-' + selected.scopeDigest &&
      grantTask(selected)?.rootSessionId === root
    ) {
      const binding = selected.bindings[0]!;
      if (
        binding.kind !== 'tool' ||
        binding.definitionId !== request.definitionId ||
        binding.definitionVersion !== request.definitionVersion
      )
        continue;
      if (
        (selected.contractId === 'builtin.files.read-slot' &&
          selected.ruleId === 'builtin.files.read' &&
          binding.definitionId === 'files.read' &&
          binding.definitionVersion === '5') ||
        (selected.contractId === 'builtin.web.exact-origin' &&
          selected.ruleId === 'builtin.web.origin' &&
          binding.definitionId === 'web_fetch') ||
        (selected.contractId === 'builtin.mcp.session-tool' &&
          selected.ruleId === 'builtin.mcp.tool' &&
          binding.definitionId.startsWith('mcp.'))
      )
        return selected;
    }
  }
  return;
}

// A common host proof permits comparing the resource and its operation across
// connections. Each card still signs its own connection, policy and task option.
function verifiedReadScope(scope: Json): scope is Record<string, Json> {
  return (
    object(scope) &&
    [scope.registration, scope.boundary, scope.mcpReadProof].every(
      (field) => typeof field === 'string' && /^[a-f0-9]{64}$/.test(field),
    )
  );
}
function equivalentRead(base: ScopeOption, other: ScopeOption) {
  if (base.contractId !== other.contractId || base.ruleId !== other.ruleId) return false;
  if (base.contractId !== 'builtin.mcp.session-tool') return base.scopeDigest === other.scopeDigest;
  const left = base.scope,
    right = other.scope;
  if (!verifiedReadScope(left) || !verifiedReadScope(right)) return false;
  // Compare all fields except the separately verified, per-owner registration.
  return (
    canonicalJson({ ...left, registration: null }) ===
    canonicalJson({ ...right, registration: null })
  );
}

function participant(db: SqliteOperations, execution: Row) {
  if (
    execution.kind !== 'tool' ||
    !execution.run_id ||
    execution.cancel_requested ||
    execution.state !== 'planned'
  )
    return;
  return db.row(
    `SELECT s.id FROM session s JOIN run r ON s.id=r.session_id
    WHERE s.id=? AND s.parent_id=? AND s.delete_requested=0 AND r.id=? AND r.is_active=1 AND
    r.cancel_requested=0 AND r.root_work_command_id=? AND r.root_work_seq=?`,
    execution.session_id!,
    execution.root_session_id!,
    execution.run_id!,
    execution.root_work_command_id!,
    execution.root_work_seq!,
  );
}

/** Consumed in the same transaction as the user's original answer. */
export function readGroupAnswer(
  db: SqliteOperations,
  execution: Row,
  row: Row,
  input: Response,
): Response | undefined {
  if (
    input.answer.kind !== 'approval' ||
    input.answer.decision !== 'approve' ||
    !input.answer.optionId.startsWith('group-')
  )
    return;
  const request = JSON.parse(String(row.request_json)) as Json;
  const option = selectedApprovalOption(request, input.answer.optionId) as unknown as Record<
    string,
    Json
  >;
  const group = option.group;
  const root = String(execution.root_session_id);
  const base = taskRead(request, root);
  if (
    !group ||
    !object(group) ||
    group.root !== root ||
    !base ||
    base.scopeDigest !== option.scopeDigest ||
    input.answer.optionId !== 'group-' + grantDigest(group) ||
    !object(group.self!) ||
    !object(group.member!) ||
    group.self!.executionId !== execution.id ||
    !participant(db, execution) ||
    row.state !== 'pending'
  )
    throw new AgentError('interaction_revision_conflict');
  const peer = db.row(
    `SELECT * FROM interaction WHERE id=? AND presentation_session_id=? AND origin_store_id=?
    AND subject_id=? AND session_id<>? AND session_id=? AND execution_id=? AND definition_id=? AND definition_version=?
    AND revision=? AND kind='approval' AND state='pending' AND answer_json IS NULL`,
    String(group.interactionId),
    root,
    input.expectedStoreId,
    input.subjectId,
    row.session_id!,
    String(group.member!.sessionId),
    String(group.member!.executionId),
    execution.adapter_id!,
    execution.definition_version!,
    String(group.expectedRevision),
  );
  const other = peer && taskRead(JSON.parse(String(peer.request_json)), root);
  const original = peer && db.row('SELECT * FROM execution WHERE id=?', peer.execution_id!);
  if (
    !other ||
    peer?.input_digest !== row.input_digest ||
    !equivalentRead(base, other) ||
    other.optionId !== group.optionId ||
    !original ||
    !participant(db, original) ||
    original.root_work_command_id !== execution.root_work_command_id ||
    original.root_work_seq !== execution.root_work_seq
  )
    throw new AgentError('interaction_revision_conflict');
  for (const id of [String(row.id), String(peer!.id)])
    db.run(
      'INSERT INTO permission_grant_change(origin_store_id,subject_id,session_id,kind) VALUES(?,?,?,?)',
      input.expectedStoreId,
      input.subjectId,
      root,
      'read-group:' + id,
    );
  return {
    ...input,
    commandId: 'group-' + grantDigest({ id: input.commandId, peer: String(peer!.id) }),
    interactionId: String(peer!.id),
    expectedRevision: String(peer!.revision),
    answer: { kind: 'approval', decision: 'approve', optionId: other.optionId },
  };
}

// A session query is separate from a two-card task decision. The host binds
// the additional audience when the card is created. No old scope can acquire
// this audience merely because a later connection has the same name.
function caller(db: SqliteOperations, execution: Row, subject: string, current: boolean): boolean {
  // Native application Jobs and scripted navigation operations have no Run
  // of their own. Check delegation on the exact dispatched Tool that owns
  // them, retaining the nested operation's approval and policy bindings.
  const navigation =
    execution.kind === 'tool' &&
    !execution.run_id &&
    execution.definition_version === '1' &&
    (execution.adapter_id === 'browser.open' || execution.adapter_id === 'browser.navigate');
  if (
    (navigation || (execution.kind === 'job' && execution.adapter_id === 'shell.command')) &&
    execution.parent_execution_id &&
    !execution.cancel_requested
  ) {
    const owner = db.row(
      `SELECT * FROM execution WHERE id=? AND kind='tool' AND dispatched=1
      AND CASE WHEN ? THEN adapter_id='browser.execute' AND definition_version='1' AND run_id IS NOT NULL
        ELSE adapter_id IN ('computer.execute','shell.execute','shell.launch') END
      AND session_id=? AND origin_store_id=? AND root_session_id=? AND root_work_command_id=? AND root_work_seq=?`,
      execution.parent_execution_id,
      navigation ? 1 : 0,
      execution.session_id!,
      execution.origin_store_id!,
      execution.root_session_id!,
      execution.root_work_command_id!,
      execution.root_work_seq!,
    );
    return !!owner && caller(db, owner, subject, current);
  }
  if (
    execution.kind !== 'tool' ||
    !execution.run_id ||
    execution.cancel_requested ||
    (current &&
      execution.state !== 'planned' &&
      !(
        execution.dispatched &&
        (execution.state === 'running' || execution.state === 'dispatching')
      ))
  )
    return false;
  return !!db.row(
    `SELECT 1 FROM run r JOIN session s ON s.id=r.session_id
      JOIN session root ON root.id=s.root_id AND root.parent_id IS NULL
      JOIN command c ON c.id=r.origin_command_id AND c.session_id=s.id
      LEFT JOIN execution carrier ON carrier.id=? AND carrier.child_session_id=s.id
      LEFT JOIN execution spawn ON spawn.id=carrier.parent_execution_id
      LEFT JOIN command sponsor ON sponsor.id=spawn.origin_command_id
      LEFT JOIN run rootRun ON rootRun.id=spawn.run_id
      WHERE r.id=? AND s.id=? AND root.id=? AND s.workspace_id=root.workspace_id
        AND s.delete_requested=0 AND root.delete_requested=0
        AND r.origin_store_id=? AND r.root_work_command_id=? AND r.root_work_seq=?
        AND c.subject_id=? AND c.origin_store_id=r.origin_store_id AND c.status='applied'
        AND r.cancel_requested=0 AND c.cancelled=0 AND c.id=?
        AND (?=0 OR (r.is_active=1 AND s.stop_boundary<r.root_work_seq AND root.stop_boundary<r.root_work_seq))
        AND ((s.id=root.id AND ? IS NULL) OR
          (s.parent_id=root.id AND carrier.session_id=root.id AND carrier.kind='job'
           AND carrier.origin_store_id=r.origin_store_id AND carrier.dispatched=1
           AND carrier.adapter_id IN ('agent/general','agent/explore')
           AND carrier.adapter_id='agent/'||json_extract(carrier.child_configuration_json,'$.id')
           AND carrier.definition_version=json_extract(carrier.child_configuration_json,'$.version')
           AND spawn.session_id=root.id AND spawn.origin_store_id=r.origin_store_id AND spawn.dispatched=1
           AND spawn.kind='tool' AND spawn.state IN ('dispatching','running','succeeded')
           AND spawn.root_work_command_id=r.root_work_command_id AND spawn.root_work_seq=r.root_work_seq
           AND sponsor.session_id=root.id AND sponsor.subject_id=c.subject_id AND sponsor.origin_store_id=r.origin_store_id
           AND rootRun.session_id=root.id AND rootRun.root_work_command_id=r.root_work_command_id
           AND rootRun.root_work_seq=r.root_work_seq AND rootRun.origin_store_id=r.origin_store_id
           AND carrier.root_work_command_id=r.root_work_command_id AND carrier.root_work_seq=r.root_work_seq
           AND carrier.cancel_requested=0 AND spawn.cancel_requested=0 AND sponsor.cancelled=0 AND rootRun.cancel_requested=0
           AND (?=0 OR (carrier.state='running' AND (rootRun.is_active=1 OR rootRun.status='completed')))
           AND ((c.kind='child.start' AND spawn.adapter_id='task.spawn' AND json_extract(c.request_json,'$.parentExecutionId')=carrier.id
             AND json_extract(c.request_json,'$.configurationId')=json_extract(carrier.child_configuration_json,'$.id')
             AND json_extract(c.request_json,'$.configurationVersion')=carrier.definition_version)
             OR (c.kind='input.follow_up' AND spawn.adapter_id='task.follow_up' AND c.agent_carrier_execution_id=carrier.id AND c.agent_source_execution_id=spawn.id))))`,
    execution.parent_execution_id!,
    execution.run_id,
    execution.session_id!,
    execution.root_session_id!,
    execution.origin_store_id!,
    execution.root_work_command_id!,
    execution.root_work_seq!,
    subject,
    execution.origin_command_id!,
    current ? 1 : 0,
    execution.parent_execution_id!,
    current ? 1 : 0,
  );
}

function familyId(execution: Row, subject: string, option: ScopeOption) {
  if (
    execution.kind !== 'tool' &&
    !(
      execution.kind === 'job' &&
      execution.adapter_id === 'shell.command' &&
      execution.definition_version === '1' &&
      option.contractId === 'builtin.gui.session' &&
      option.ruleId === 'builtin.gui.session' &&
      object(option.scope) &&
      option.scope.tool === 'computer.execute' &&
      typeof option.scope.app === 'string' &&
      typeof option.scope.identity === 'string'
    )
  )
    return;
  if (
    !option.bindings.some(
      (binding) =>
        binding.kind === execution.kind &&
        binding.definitionId === execution.adapter_id &&
        binding.definitionVersion === execution.definition_version,
    )
  )
    return;
  if (option.contractId === 'builtin.mcp.session-tool') {
    if (
      option.ruleId !== 'builtin.mcp.tool' ||
      option.bindings.length !== 1 ||
      !/^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(String(execution.adapter_id)) ||
      !/^[a-f0-9]{64}$/.test(String(execution.definition_version)) ||
      !verifiedReadScope(option.scope) ||
      Object.keys(option.scope).sort().join(',') !== 'boundary,mcpReadProof,registration'
    )
      return;
  } else if (option.contractId === 'builtin.mcp.session-connection') {
    if (
      !object(option.scope) ||
      option.scope.serverId !== JSON.parse(String(execution.intent_json)).serverId
    )
      return;
  } else if (!sessionScope(option) || String(execution.adapter_id).startsWith('mcp.')) return;
  return (
    'family-' +
    grantDigest({
      store: String(execution.origin_store_id),
      subject,
      root: String(execution.root_session_id),
      session: String(execution.session_id),
      execution: String(execution.id),
      attempt: String(execution.attempt),
      input: grantDigest(JSON.parse(String(execution.intent_json))),
      scope: option.scopeDigest,
      bindings: option.policyBindings as unknown as Json,
    })
  );
}
export function withSessionAudience(
  db: SqliteOperations,
  execution: Row,
  subject: string,
  request: Json,
): Json {
  if (!object(request) || !Array.isArray(request.options) || request.approvalRequestDigest)
    return request;
  const options: Json[] = [];
  for (const value of request.options) {
    if (
      !value ||
      !object(value) ||
      value.kind !== 'scope' ||
      value.contractId === 'builtin.mcp.task-connection'
    ) {
      options.push(value);
      continue;
    }
    const original = selectedApprovalOption(request, value.optionId);
    if (
      original.kind !== 'scope' ||
      (original.contractId !== 'builtin.mcp.session-tool' && !sessionScope(original))
    ) {
      options.push(value);
      continue;
    }
    if (grantTask(original)) continue;
    if (original.optionId !== 'scope-' + original.scopeDigest)
      throw new AgentError('interaction_answer_invalid');
    const id = familyId(execution, subject, original);
    options.push(
      id && caller(db, execution, subject, true)
        ? {
            ...value,
            optionId: id,
            presentation:
              original.contractId === 'builtin.mcp.session-tool'
                ? { label: '允许后续执行', details: [] }
                : value.presentation!,
          }
        : value,
    );
  }
  return { ...request, options };
}

function familyOption(request: Record<string, Json>, execution: Row, subject: string) {
  if (!Array.isArray(request.options)) return;
  const choice = request.options.find(
    (o) => object(o) && typeof o.optionId === 'string' && o.optionId.startsWith('family-'),
  );
  if (!choice || !object(choice)) return;
  const option = selectedApprovalOption(request, choice.optionId);
  if (option.kind !== 'scope' || option.optionId !== familyId(execution, subject, option)) return;
  return option;
}

const sourceKey = (option: ScopeOption) =>
  option.contractId === 'builtin.mcp.session-tool' ? 'mcpReadSource' : 'sessionGrantSource';
export const familyCommandId = (source: string, id: string) =>
  `family-${grantDigest([source, id])}`;

export function familyAnswerSources(
  db: SqliteOperations,
  storeId: string,
  subject: string,
  root: string,
) {
  return db
    .rows(
      `SELECT kind FROM permission_grant_change
     WHERE origin_store_id=? AND subject_id=? AND session_id=? AND kind GLOB 'read-family:*'`,
      storeId,
      subject,
      root,
    )
    .map((row) => String(row.kind).slice('read-family:'.length));
}

// The request digest covers the offer before the host bound its audience.
// A derived one-use answer also binds its source in the original command ID.
export function originalApprovalRequest(
  card: InteractionRecord,
  execution: Row,
): { request: Json; commandId?: string; onceId?: string } {
  const { request, answer } = card;
  if (!object(request) || !Array.isArray(request.options)) return { request };
  const option = familyOption(request, execution, card.subjectId);
  if (!option) return { request };
  const options = request.options.map((value) =>
    object(value) && value.optionId === option.optionId
      ? { ...value, optionId: `scope-${option.scopeDigest}` }
      : value,
  );
  const key = sourceKey(option);
  const { [key]: source, ...original } = request;
  const once =
    answer?.kind === 'approval' && answer.decision === 'approve' && answer.optionId === 'once';
  if (source === undefined)
    return { request: { ...original, options }, ...(once ? { onceId: card.id } : {}) };
  if (typeof source !== 'string' || !source || !once)
    throw new AgentError('interaction_answer_invalid');
  if (approvalOptions([option]).length === 1) {
    if (canonicalJson(options[0]!) !== canonicalJson(approvalOptions()[0] as unknown as Json))
      throw new AgentError('interaction_answer_invalid');
    options.shift();
  }
  return { request: { ...original, options }, commandId: familyCommandId(source, card.id) };
}

export function familyCard(
  db: SqliteOperations,
  row: Row,
  execution: Row,
  current: boolean,
  request = JSON.parse(String(row.request_json)) as Record<string, Json>,
) {
  if (
    !Array.isArray(request.options) ||
    row.kind !== 'approval' ||
    row.execution_id !== execution.id ||
    row.presentation_session_id !== execution.root_session_id ||
    row.session_id !== execution.session_id ||
    row.origin_store_id !== execution.origin_store_id ||
    row.run_id !== execution.run_id ||
    row.definition_id !== execution.adapter_id ||
    row.definition_version !== execution.definition_version ||
    row.attempt !== execution.attempt ||
    row.input_digest !== grantDigest(JSON.parse(String(execution.intent_json)))
  )
    return;
  const option = familyOption(request, execution, String(row.subject_id));
  if (!option || !caller(db, execution, String(row.subject_id), current)) return;
  try {
    verifyHostControlReads(
      db,
      execution,
      String(row.origin_store_id),
      request.approvalControlReads as unknown as PermissionControlRead[] | undefined,
    );
  } catch (e) {
    if (e instanceof AgentError) return;
    throw e;
  }
  return { option, request };
}

// For the same registration we must not convert a locally rejected policy
// revision into a one-shot approval by routing it through the family fallback.
function matchesReader(issuer: Row, earlier: ScopeOption, target: Row, local: ScopeOption) {
  if (!equivalentRead(earlier, local)) return false;
  return (
    issuer.session_id !== target.session_id ||
    earlier.scopeDigest !== local.scopeDigest ||
    canonicalJson(earlier.policyBindings as unknown as Json) ===
      canonicalJson(local.policyBindings as unknown as Json)
  );
}

// MCP proof spans registrations only for identical inputs. Other tools
// already bind their exact reusable operation in the scope digest.
export function familyMatch(row: Row, grant?: ScopeOption) {
  const alias = grant ? 'g' : 'i';
  if (row.definition_id !== 'mcp.connect' && String(row.definition_id).startsWith('mcp.'))
    return {
      sql: `${alias}.definition_id=? AND ${alias}.definition_version=? AND ${alias}.input_digest=?`,
      args: [row.definition_id!, row.definition_version!, row.input_digest!],
    };
  if (grant) return { sql: 'g.scope_digest=?', args: [grant.scopeDigest] };
  const options = JSON.parse(String(row.request_json)).options as ApprovalOption[];
  const choice = options.find(
    (o): o is ScopeOption => o.kind === 'scope' && o.optionId.startsWith('family-'),
  );
  if (!choice) throw new AgentError('interaction_answer_invalid');
  return {
    sql: `EXISTS (SELECT 1 FROM json_each(i.request_json,'$.options') o
    WHERE json_extract(o.value,'$.scopeDigest')=?)`,
    args: [choice.scopeDigest],
  };
}

// The marker is written only for the user's explicit family answer. It makes
// the original grant visible and clearable from the root, even before acceptance.
export function markFamilyAnswer(db: SqliteOperations, execution: Row, row: Row, input: Response) {
  if (
    input.answer.kind !== 'approval' ||
    input.answer.decision !== 'approve' ||
    !input.answer.optionId.startsWith('family-')
  )
    return;
  const card = familyCard(db, row, execution, true);
  if (
    !card ||
    card.option.optionId !== input.answer.optionId ||
    row.state !== 'pending' ||
    card.request.mcpReadSource ||
    card.request.sessionGrantSource
  )
    throw new AgentError('interaction_revision_conflict');
  // A second client may still have a sibling card open during the gap
  // between the first answer and owner acceptance. Never mint two grants.
  if (queuedFamilyAnswer(db, row, card.option))
    throw new AgentError('interaction_revision_conflict');
  db.run(
    'INSERT INTO permission_grant_change(origin_store_id,subject_id,session_id,kind) VALUES(?,?,?,?)',
    row.origin_store_id!,
    row.subject_id!,
    row.presentation_session_id!,
    'read-family:' + row.id,
  );
}

// While the original owner is accepting a future answer, a sibling is
// still pending in storage but no further user decision is needed.
export function queuedFamilyAnswer(db: SqliteOperations, row: Row, option: ScopeOption) {
  const match = familyMatch(row);
  const queued = db.rows(
    `SELECT i.* FROM interaction i JOIN permission_grant_change m
    ON m.kind='read-family:'||i.id AND m.origin_store_id=i.origin_store_id
      AND m.subject_id=i.subject_id AND m.session_id=i.presentation_session_id
    WHERE i.presentation_session_id=? AND i.origin_store_id=? AND i.subject_id=?
      AND ${match.sql}
      AND i.kind='approval' AND i.state='answered' AND i.accepted_decision_revision IS NULL
      AND NOT EXISTS (SELECT 1 FROM permission_grant_change revoked
        WHERE revoked.origin_store_id=m.origin_store_id AND revoked.subject_id=m.subject_id
          AND (revoked.kind='revoked-answer:'||i.id OR
            (revoked.kind='clear' AND revoked.session_id=? AND revoked.seq>m.seq)))`,
    row.presentation_session_id!,
    row.origin_store_id!,
    row.subject_id!,
    ...match.args,
    row.session_id!,
  );
  for (const prior of queued) {
    const owner = db.row('SELECT * FROM execution WHERE id=?', prior.execution_id!);
    const pending = owner && familyCard(db, prior, owner, true);
    if (pending && matchesReader(prior, pending.option, row, option)) return true;
  }
  return false;
}

function sourceFor(db: SqliteOperations, row: Row, local: ScopeOption, sourceId?: string) {
  const match = familyMatch(row, local);
  const records = db.rows(
    `SELECT g.* FROM permission_grant g
      JOIN permission_grant_change marker ON marker.kind='read-family:'||g.id
        AND marker.session_id=? AND marker.subject_id=g.subject_id AND marker.origin_store_id=g.origin_store_id
      JOIN session root ON root.id=marker.session_id AND root.workspace_id=g.workspace_id
      WHERE g.origin_store_id=? AND g.subject_id=? AND ${match.sql} AND g.revoked_seq IS NULL AND (? IS NULL OR g.id=?)
        AND NOT EXISTS (SELECT 1 FROM permission_grant_change revoked
          WHERE revoked.origin_store_id=g.origin_store_id AND revoked.subject_id=g.subject_id
            AND revoked.session_id IN (marker.session_id,?,g.session_id)
            AND revoked.kind='clear' AND revoked.seq>marker.seq)
      ORDER BY g.seq DESC`,
    row.presentation_session_id!,
    row.origin_store_id!,
    row.subject_id!,
    ...match.args,
    sourceId ?? null,
    sourceId ?? null,
    row.session_id!,
  );
  for (const grant of records) {
    const original = db.row('SELECT * FROM interaction WHERE id=?', grant.id!);
    const source = db.row('SELECT * FROM execution WHERE id=?', grant.execution_id!);
    if (
      !original ||
      !source ||
      source.root_session_id !== row.presentation_session_id ||
      source.id === row.execution_id
    )
      continue;
    const card = familyCard(db, original, source, false);
    if (
      !card ||
      card.request.mcpReadSource ||
      card.request.sessionGrantSource ||
      !matchesReader(original, card.option, row, local)
    )
      continue;
    const answer = JSON.parse(String(original.answer_json)) as InteractionAnswer & {
      optionId?: string;
    };
    if (answer.optionId !== card.option.optionId) continue;
    proof(db, grant, {
      issuer: { interaction: original, execution: source, request: card.request, answer },
    });
    return String(grant.id);
  }
  return;
}

// Each target has its own normal one-use decision tied to its current policy.
// It cannot mint a new reusable grant or transitively authorize another reader.
export function derivedAnswer(
  db: SqliteOperations,
  row: Row,
  execution: Row,
  sourceId?: string,
): Response | undefined {
  if (row.state !== 'pending' || row.answer_json !== null) return;
  const card = familyCard(db, row, execution, true);
  if (!card) return;
  const source = sourceFor(db, row, card.option, sourceId);
  if (!source) return;
  // Site and app cards offer only the session choice to people. A derived
  // receipt still consumes the original grant once without issuing another.
  const options = card.request.options as Json[];
  const request = canonicalJson({
    ...card.request,
    ...(options.length === 1
      ? { options: [...(approvalOptions() as unknown as Json[]), ...options] }
      : {}),
    [sourceKey(card.option)]: source,
  });
  if (Buffer.byteLength(request) > 32768) return;
  db.run("UPDATE interaction SET request_json=? WHERE id=? AND state='pending'", request, row.id!);
  return {
    commandId: familyCommandId(source, String(row.id)),
    expectedStoreId: String(row.origin_store_id),
    presentationSessionId: String(row.presentation_session_id),
    subjectId: String(row.subject_id),
    interactionId: String(row.id),
    expectedRevision: String(row.revision),
    answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
  };
}

export function verifySessionConsent(
  db: SqliteOperations,
  row: Row,
  execution: Row,
  request: Record<string, Json>,
  answer: InteractionAnswer,
) {
  const decision = answer as InteractionAnswer & { optionId?: string };
  if (!Object.hasOwn(request, 'mcpReadSource') && !Object.hasOwn(request, 'sessionGrantSource')) {
    const { optionId } = decision;
    if (typeof optionId !== 'string' || !optionId.startsWith('family-')) return;
    const original = familyCard(db, row, execution, true, request);
    if (
      !original ||
      original.option.optionId !== optionId ||
      !db.row(
        `SELECT 1 FROM permission_grant_change WHERE origin_store_id=? AND subject_id=?
          AND session_id=? AND kind='read-family:'||?`,
        row.origin_store_id!,
        row.subject_id!,
        row.presentation_session_id!,
        row.id!,
      )
    )
      throw new AgentError('permission_grant_changed');
    return;
  }
  const card = familyCard(db, row, execution, true, request);
  const source = request.mcpReadSource ?? request.sessionGrantSource;
  if (
    !card ||
    typeof source !== 'string' ||
    decision.optionId !== 'once' ||
    !sourceFor(db, row, card.option, source)
  )
    throw new AgentError('permission_grant_changed');
}
