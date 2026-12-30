import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../../json';
import type { FinishExecutionInput, Store } from '../port';
import type { StartupWorktreeRoot } from '../startup-worktree';
import {
  AgentError,
  type Json,
  type SessionExecutionRoot,
  type SessionExecutionRootPreparation,
} from '../types';
import { verifiedCreatedExecutionRoot } from './created-execution-root';
import { verifyHostControlReads } from './host-control-dispatch';
import { modelOutputOf, verifyModelOutput } from './model-output';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
type Prepare = Parameters<Store['prepareSessionExecutionRoot']>[0];
type Identity = NonNullable<SessionExecutionRoot['identity']>;
interface Candidate {
  action: 'use' | 'exit' | 'create';
  expectedEpoch: string;
  source: Prepare['source'];
  target: Prepare['target'];
  binding: SessionExecutionRoot;
}
const namespace = 'host.session-execution-root';
const contentType = 'application/vnd.kite.session-execution-root+json';
const json = (value: unknown) => value as Json;
const equal = (a: unknown, b: unknown) => canonicalJson(json(a)) === canonicalJson(json(b));
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: object, keys: string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const decimal = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) &&
  BigInt(value) <= 9223372036854775807n;
function identity(value: unknown): value is Identity {
  return (
    object(value) &&
    Object.keys(value).sort().join(',') === 'dev,ino' &&
    ['dev', 'ino'].every(
      (key) => typeof value[key] === 'string' && /^[0-9]{1,40}$/.test(value[key] as string),
    )
  );
}
function uri(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 16384 || value.includes('\0'))
    return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'file:' && !url.hostname && !url.search && !url.hash && url.href === value
    );
  } catch {
    return false;
  }
}
function fail(code = 'execution_root_unverifiable'): never {
  throw new AgentError(code);
}
function session(db: SqliteOperations, sessionId: string) {
  const row = db.row(
    'SELECT s.id,s.workspace_id,s.parent_id,w.root_uri FROM session s JOIN workspace w ON w.id=s.workspace_id WHERE s.id=?',
    sessionId,
  );
  if (!row) fail('session_not_found');
  return row;
}
function read(db: SqliteOperations, sessionId: string, key: string): unknown {
  const row = db.row(
    `SELECT * FROM extension_record WHERE extension_id=? AND scope_kind='host' AND scope_id=? AND key=?`,
    namespace,
    sessionId,
    key,
  );
  return row ? decodeRootRecord(row) : undefined;
}
function decodeRootRecord(row: Row): unknown {
  if (
    row.content_type !== contentType ||
    Number(row.content_version) !== 1 ||
    !row.origin_store_id ||
    row.fork_provenance_json !== null
  )
    fail();
  try {
    return JSON.parse(String(row.json));
  } catch {
    return fail();
  }
}
function write(
  db: SqliteOperations,
  sessionId: string,
  key: string,
  value: unknown,
  replace = false,
) {
  db.run(
    `INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,content_type,content_version,origin_store_id,json)
     VALUES(?,'host',?,?,1,?,1,?,?)${replace ? ' ON CONFLICT(extension_id,scope_kind,scope_id,key) DO UPDATE SET revision=revision+1,origin_store_id=excluded.origin_store_id,json=excluded.json' : ''}`,
    namespace,
    sessionId,
    key,
    contentType,
    db.metadata().storeId,
    canonicalJson(json(value)),
  );
}
function binding(value: unknown, row: Row, epoch?: string): SessionExecutionRoot {
  if (
    !object(value) ||
    !exact(value, [
      'sessionId',
      'workspaceId',
      'effectiveRootUri',
      'epoch',
      'identity',
      'activationExecutionId',
    ]) ||
    value.sessionId !== row.id ||
    value.workspaceId !== row.workspace_id ||
    !uri(value.effectiveRootUri) ||
    !decimal(value.epoch) ||
    (epoch !== undefined && value.epoch !== epoch) ||
    (value.identity !== null && !identity(value.identity)) ||
    (value.epoch !== '0' && !identity(value.identity)) ||
    (value.activationExecutionId !== undefined &&
      (typeof value.activationExecutionId !== 'string' || !value.activationExecutionId))
  )
    fail();
  return value as unknown as SessionExecutionRoot;
}
/** Pure metadata read. Epoch zero is the old fixed Workspace until a real binding is published. */
export function getSessionExecutionRoot(
  db: SqliteOperations,
  input: Parameters<Store['getSessionExecutionRoot']>[0],
): SessionExecutionRoot {
  if (!exact(input, ['sessionId', 'epoch']) || (input.epoch !== undefined && !decimal(input.epoch)))
    fail();
  const row = db.row(
    `SELECT s.id,s.workspace_id,w.root_uri,r.extension_id,r.content_type,r.content_version,
            r.origin_store_id,r.fork_provenance_json,r.json
     FROM session s JOIN workspace w ON w.id=s.workspace_id
     LEFT JOIN extension_record r ON r.extension_id=? AND r.scope_kind='host'
       AND r.scope_id=s.id AND r.key=?
     WHERE s.id=?`,
    namespace,
    input.epoch === undefined ? 'current' : `epoch:${input.epoch}`,
    input.sessionId,
  );
  if (!row) fail('session_not_found');
  const saved = row.extension_id === null ? undefined : decodeRootRecord(row);
  if (saved !== undefined) return binding(saved, row, input.epoch);
  if (input.epoch !== undefined && input.epoch !== '0') fail('execution_root_epoch_unavailable');
  return {
    sessionId: String(row.id),
    workspaceId: String(row.workspace_id),
    effectiveRootUri: String(row.root_uri),
    epoch: '0',
    identity: null,
  };
}
const physical = (path: string) => {
  let current = resolve(path);
  for (;;) {
    try {
      return resolve(realpathSync.native(current), relative(current, path));
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      current = parent;
    }
  }
};

function contains(parent: string, child: string) {
  const rest = relative(parent, child);
  return !isAbsolute(rest) && rest !== '..' && !rest.startsWith('..' + sep);
}

// Registration and selection are already serialized against pending removals.
// Resolve aliases once per location in this read transaction, never per session.
export function listSessionExecutionRoots(
  db: SqliteOperations,
  input: Parameters<Store['listSessionExecutionRoots']>[0],
) {
  if (
    !exact(input, [
      'expectedStoreId',
      'target',
      'startupReservation',
      'storageRemoval',
      'removalOwner',
    ])
  )
    fail();
  db.identity(input.expectedStoreId);
  const { target, startupReservation: own } = input;
  if (input.storageRemoval !== undefined && (input.storageRemoval !== true || !target || own))
    fail();
  if (target !== undefined && (!isAbsolute(target) || resolve(target) !== target)) fail();
  if (
    own &&
    (!target || !own.sessionId || !uri(own.targetUri) || fileURLToPath(own.targetUri) !== target)
  )
    fail();
  const owner = input.removalOwner;
  if (owner) {
    if (!input.storageRemoval || !target) fail();
    const source = db.row(
      `SELECT a.target_uri, s.control_revision, s.next_seq FROM startup_worktree a
       JOIN session s ON s.id=a.session_id AND s.workspace_id=a.workspace_id
       JOIN command c ON c.id=a.creation_command_id AND c.session_id=s.id AND c.subject_id=a.subject_id
       WHERE a.command_id=? AND a.origin_store_id=? AND a.session_id=? AND a.state='accepted'
       AND s.parent_id IS NULL AND s.delete_requested=0`,
      owner.commandId,
      input.expectedStoreId,
      owner.sessionId,
    );
    if (!source || fileURLToPath(String(source.target_uri)) !== target) fail();
    if (
      db.row(
        `SELECT 1 FROM session s WHERE s.root_id=? AND (
       EXISTS (SELECT 1 FROM run WHERE session_id=s.id AND is_active=1)
       OR EXISTS (SELECT 1 FROM command WHERE session_id=s.id AND status='accepted')
       OR EXISTS (SELECT 1 FROM execution WHERE session_id=s.id AND state IN ('planned','dispatching','running','outcome_unknown'))
       OR EXISTS (SELECT 1 FROM interaction WHERE session_id=s.id AND state='pending')) LIMIT 1`,
        owner.sessionId,
      )
    )
      throw new AgentError('worktree_occupied');
    if (
      String(source.control_revision) !== owner.revision ||
      String(source.next_seq) !== owner.nextSeq ||
      BigInt(owner.nextSeq) >= 9223372036854775807n ||
      BigInt(owner.revision) >= 9223372036854775807n
    )
      fail();
  }
  const result: Awaited<ReturnType<Store['listSessionExecutionRoots']>> = {
    roots: [],
    snapshotCursor: db.metadata().lastChangeCursor,
  };
  const seen = new Set<string>();
  function occupied(rootUri: string) {
    if (!target || seen.has(rootUri)) return false;
    seen.add(rootUri);
    if (!uri(rootUri)) fail();
    const path = fileURLToPath(rootUri);
    if (path.includes('\0')) fail();
    const overlaps = (p: string) =>
      contains(target, p) || ((!!own || !!input.storageRemoval) && contains(p, target));
    const match = overlaps(path) ? path : physical(path);
    if (!overlaps(match)) return false;
    result.occupiedPath = match;
    return true;
  }
  function include(root: SessionExecutionRoot) {
    if (target) return occupied(root.effectiveRootUri);
    const key = JSON.stringify([root.sessionId, root.epoch, root.effectiveRootUri]);
    if (!seen.has(key)) {
      seen.add(key);
      result.roots.push(root);
    }
    return false;
  }
  if (target) {
    for (const row of db.db
      .prepare<{ root_uri: string }, []>(
        `SELECT DISTINCT root_uri FROM workspace w
         WHERE json_type(metadata_json,'$.removal') IS NULL
            OR EXISTS (SELECT 1 FROM session s WHERE s.workspace_id=w.id)`,
      )
      .iterate())
      if (occupied(row.root_uri)) return result;
  }
  // Epoch zero without an explicit selection is covered by workspace registration.
  const sessions = target
    ? db.db
        .prepare<{ id: string }, [string, string]>(
          `SELECT MIN(e.scope_id) AS id FROM extension_record e
           WHERE e.extension_id=? AND e.scope_kind='host' AND e.key='current' AND e.scope_id<>?
           ${
             input.storageRemoval
               ? `AND NOT EXISTS (
             SELECT 1 FROM session s WHERE s.id=e.scope_id
             AND NOT EXISTS (SELECT 1 FROM run r WHERE r.session_id=s.id AND r.is_active=1)
             AND NOT EXISTS (SELECT 1 FROM command c WHERE c.session_id=s.id AND c.status='accepted')
             AND NOT EXISTS (SELECT 1 FROM interaction i WHERE i.session_id=s.id AND i.state='pending')
           )`
               : ''
}
           GROUP BY json_extract(e.json,'$.effectiveRootUri')`,
        )
        .iterate(namespace, owner?.sessionId ?? '')
    : db.db.prepare<{ id: string }, []>(`SELECT id FROM session`).iterate();
  for (const row of sessions)
    if (include(getSessionExecutionRoot(db, { sessionId: row.id }))) return result;
  {
    const reservations = db.rows(
      `SELECT a.session_id, a.workspace_id, a.target_uri, a.target_identity_json
       FROM startup_worktree a WHERE a.origin_store_id=? AND a.target_identity_json IS NOT NULL
       AND a.state IN ('ready','cleaning') ORDER BY a.seq`,
      input.expectedStoreId,
    );

    for (const reservation of reservations) {
      const targetIdentity = JSON.parse(String(reservation.target_identity_json));
      if (!identity(targetIdentity) || !uri(reservation.target_uri)) fail();
      if (
        own &&
        reservation.session_id === own.sessionId &&
        reservation.target_uri === own.targetUri
      )
        continue;
      if (
        include({
          sessionId: String(reservation.session_id),
          workspaceId: String(reservation.workspace_id),
          effectiveRootUri: reservation.target_uri,
          epoch: '1',
          identity: targetIdentity,
        })
      )
        return result;
    }
  }
  const executions = db.db.prepare<Row, []>(
    `SELECT id,session_id,kind,adapter_id,json_type(decision_source_json,'$.executionRoot') AS root_type,
      substr(json_extract(decision_source_json,'$.executionRoot'),1,32769) AS root_json
      FROM execution WHERE state IN ('planned','dispatching','running','outcome_unknown') ORDER BY id`,
  );

  for (const execution of executions.iterate()) {
    const sessionId = String(execution.session_id);
    if (
      execution.root_type !== null &&
      (execution.root_type !== 'object' || String(execution.root_json).length > 32768)
    )
      fail();
    const sealed =
      execution.root_type === null ? undefined : JSON.parse(String(execution.root_json));
    const original =
      sealed === undefined
        ? getSessionExecutionRoot(db, { sessionId, epoch: '0' })
        : binding(sealed, session(db, sessionId));
    const saved = getSessionExecutionRoot(db, { sessionId, epoch: original.epoch });
    if (
      saved.effectiveRootUri !== original.effectiveRootUri ||
      (saved.identity !== null && !equal(saved.identity, original.identity))
    )
      fail();
    if (include(original)) return result;
    if (execution.kind !== 'tool' || execution.adapter_id !== 'git.worktree') continue;
    const reservation = candidate(db, sessionId, String(execution.id));
    if (reservation && include(reservation.binding)) return result;
  }
  return result;
}

/** Root reservations serialize against previously planned destructive Tools. */
export function assertNoExecutionRootRemoval(db: SqliteOperations, rootUri: string): void {
  const pending = db.rows(
    `SELECT json_extract(intent_json,'$.path') AS target FROM execution
    WHERE origin_store_id=? AND kind='tool' AND adapter_id='git.worktree'
      AND definition_version='1' AND state IN ('planned','dispatching','running','outcome_unknown')
      AND json_extract(intent_json,'$.action')='remove'`,
    db.metadata().storeId,
  );
  for (const row of db.rows(
    `SELECT target_uri FROM startup_worktree WHERE origin_store_id=? AND target_uri IS NOT NULL
     AND (state='cleaning' OR (state='accepted' AND json_type(evidence_json,'$.storageRemoval')='text'))`,
    db.metadata().storeId,
  ))
    pending.push({ target: fileURLToPath(String(row.target_uri)), startup: 1 });
  if (!pending.length) return;
  const selected = physical(fileURLToPath(rootUri));
  for (const { target, startup } of pending) {
    if (typeof target !== 'string' || !isAbsolute(target)) fail('execution_root_remove_pending');
    const path = physical(target);
    if ((startup && contains(selected, path)) || contains(path, selected))
      fail('execution_root_remove_pending');
  }
}

/** Private pre-Run handoff, called in the same transaction as first-input admission. */
export function bindStartupWorktreeExecutionRoot(
  db: SqliteOperations,
  input: {
    sessionId: string;
    commandId: string;
    source: StartupWorktreeRoot;
    target: StartupWorktreeRoot;
  },
): void {
  const previous = getSessionExecutionRoot(db, { sessionId: input.sessionId });
  if (
    previous.epoch !== '0' ||
    previous.effectiveRootUri !== input.source.rootUri ||
    (previous.identity !== null && !equal(previous.identity, input.source.identity)) ||
    !identity(input.source.identity) ||
    !identity(input.target.identity) ||
    !uri(input.target.rootUri)
  )
    fail();
  assertNoExecutionRootRemoval(db, input.target.rootUri);
  const next = {
    sessionId: previous.sessionId,
    workspaceId: previous.workspaceId,
    effectiveRootUri: input.target.rootUri,
    epoch: '1',
    identity: input.target.identity,
  };
  if (read(db, input.sessionId, 'epoch:0') === undefined)
    write(db, input.sessionId, 'epoch:0', { ...previous, identity: input.source.identity });
  write(db, input.sessionId, 'epoch:1', next);
  write(db, input.sessionId, 'current', next);
  db.event(input.sessionId, input.commandId, 'session.execution_root.changed');
}
function candidate(
  db: SqliteOperations,
  sessionId: string,
  executionId: string,
): Candidate | undefined {
  const value = read(db, sessionId, `prepare:${executionId}`);
  if (value === undefined) return;
  if (
    !object(value) ||
    !exact(value, ['action', 'expectedEpoch', 'source', 'target', 'binding']) ||
    !['use', 'exit', 'create'].includes(String(value.action)) ||
    !decimal(value.expectedEpoch) ||
    !object(value.source) ||
    !exact(value.source, ['rootUri', 'identity']) ||
    !uri(value.source.rootUri) ||
    !identity(value.source.identity) ||
    !object(value.target) ||
    !exact(value.target, ['rootUri', 'identity', 'requestedPath']) ||
    !uri(value.target.rootUri) ||
    !identity(value.target.identity)
  )
    fail();
  const next = binding(
    value.binding,
    session(db, sessionId),
    String(BigInt(value.expectedEpoch) + 1n),
  );
  if (
    next.activationExecutionId !== executionId ||
    next.effectiveRootUri !== value.target.rootUri ||
    !equal(next.identity, value.target.identity)
  )
    fail();
  return value as unknown as Candidate;
}
export function getSessionExecutionRootPreparation(
  db: SqliteOperations,
  input: Parameters<Store['getSessionExecutionRootPreparation']>[0],
): SessionExecutionRootPreparation | null {
  if (!exact(input, ['sessionId', 'executionId'])) fail();
  session(db, input.sessionId);
  const prepared = candidate(db, input.sessionId, input.executionId);
  if (!prepared) return null;
  const committed = read(db, input.sessionId, `activation:${input.executionId}`);
  if (committed !== undefined && !equal(committed, prepared.binding)) fail();
  return { state: committed === undefined ? 'prepared' : 'committed', binding: prepared.binding };
}
/** Verify the genuine single-call Model batch, not a marker from Tool input. */
function sourceTool(db: SqliteOperations, execution: Row): Candidate['action'] {
  const input = JSON.parse(String(execution.intent_json));
  const source = JSON.parse(String(execution.decision_source_json));
  const model =
    source && typeof source.modelExecutionId === 'string'
      ? db.row('SELECT * FROM execution WHERE id=?', source.modelExecutionId)
      : null;
  const run = execution.run_id && db.row('SELECT * FROM run WHERE id=?', execution.run_id);
  const config = run && JSON.parse(String(run.config_json));
  if (
    execution.kind !== 'tool' ||
    execution.adapter_id !== 'git.worktree' ||
    execution.definition_version !== '1' ||
    (execution.dispatched !== 1n && execution.dispatched !== 1) ||
    !object(input) ||
    !['use', 'exit', 'create'].includes(String(input.action)) ||
    (input.action !== 'create' &&
      !exact(input, input.action === 'use' ? ['action', 'path'] : ['action'])) ||
    (input.action === 'use' && (typeof input.path !== 'string' || !input.path)) ||
    !object(source) ||
    source.kind !== 'model_decision' ||
    source.toolBatchSize !== 1 ||
    !model ||
    model.kind !== 'model' ||
    model.state !== 'succeeded' ||
    [
      'session_id',
      'run_id',
      'origin_store_id',
      'origin_command_id',
      'root_work_command_id',
      'root_work_seq',
    ].some((key) => model[key] !== execution[key]) ||
    !config ||
    !Array.isArray(config.tools) ||
    !config.tools.some(
      (tool: Record<string, unknown>) =>
        tool.id === 'git.worktree' && tool.version === '1' && tool.extensionId === 'builtin.shell',
    ) ||
    !Array.isArray(config.extensions) ||
    !config.extensions.some(
      (extension: Record<string, unknown>) =>
        extension.id === 'builtin.shell' && extension.version === '1',
    )
  )
    fail('execution_root_source_invalid');
  const output = JSON.parse(String(model.result_json));
  const descriptor = modelOutputOf(output);
  if (descriptor !== undefined) {
    const verified = verifyModelOutput(db, descriptor, model);
    if (!verified.complete || verified.toolCallCount !== 1) fail('execution_root_batch_invalid');
  } else {
    const calls = output?.toolCalls;
    const call = Array.isArray(calls) && calls.length === 1 ? calls[0] : null;
    if (!call || call.id !== execution.call_id || call.name !== execution.adapter_id)
      fail('execution_root_batch_invalid');
    try {
      if (!equal(JSON.parse(call.arguments), input)) fail('execution_root_batch_invalid');
    } catch {
      fail('execution_root_batch_invalid');
    }
  }
  return input.action as Candidate['action'];
}
// Only finishExecution publishes a switch, atomically with success. Unlike
// Git mutations, a dispatched but unfinished switch has no external effect.
export function unpublishedRootSwitch(db: SqliteOperations, execution: Row) {
  if (
    execution.kind !== 'tool' ||
    execution.adapter_id !== 'git.worktree' ||
    !['dispatching', 'running'].includes(String(execution.state))
  )
    return false;
  if (!['use', 'exit'].includes(JSON.parse(String(execution.intent_json))?.action)) return false;
  try {
    sourceTool(db, execution);
  } catch {
    return false;
  }
  return read(db, String(execution.session_id), `activation:${execution.id}`) === undefined;
}

function frontier(db: SqliteOperations, execution: Row) {
  if (
    db.row(
      `SELECT id FROM execution WHERE session_id=? AND id<>? AND kind IN ('tool','model')
     AND state IN ('planned','dispatching','running','outcome_unknown') LIMIT 1`,
      execution.session_id!,
      execution.id!,
    )
  )
    fail('execution_root_busy');
}
function fresh(db: SqliteOperations, execution: Row, prepared: Candidate) {
  const current = getSessionExecutionRoot(db, { sessionId: String(execution.session_id) });
  if (
    current.epoch !== prepared.expectedEpoch ||
    current.effectiveRootUri !== prepared.source.rootUri ||
    (current.identity !== null && !equal(current.identity, prepared.source.identity))
  )
    fail('execution_root_conflict');
  const input = JSON.parse(String(execution.intent_json));
  if (input.action !== prepared.action) fail('execution_root_target_invalid');
  if (prepared.action === 'create')
    verifiedCreatedExecutionRoot(db, execution, prepared.source, prepared.target);
  else if (
    prepared.action === 'use'
      ? input.path !== prepared.target.requestedPath
      : prepared.target.requestedPath !== undefined ||
        prepared.target.rootUri !== session(db, String(execution.session_id)).root_uri
  )
    fail('execution_root_target_invalid');
  frontier(db, execution);
  const accepted = JSON.parse(String(execution.dispatch_authorization_json));
  if (accepted?.allowed !== true) fail('execution_root_source_invalid');
  verifyHostControlReads(db, execution, db.metadata().storeId, accepted.controlReads);
  return current;
}
export function prepareSessionExecutionRoot(
  db: SqliteOperations,
  input: Prepare,
): SessionExecutionRoot {
  return db.tx(() => {
    db.identity(input.expectedStoreId);
    db.owner(input.owner, input.sessionId);
    if (
      !exact(input, [
        'expectedStoreId',
        'owner',
        'sessionId',
        'executionId',
        'expectedEpoch',
        'action',
        'source',
        'target',
      ]) ||
      !decimal(input.expectedEpoch) ||
      BigInt(input.expectedEpoch) === 9223372036854775807n ||
      !object(input.source) ||
      !uri(input.source.rootUri) ||
      !identity(input.source.identity) ||
      !exact(input.source, ['rootUri', 'identity']) ||
      !object(input.target) ||
      !uri(input.target.rootUri) ||
      !identity(input.target.identity) ||
      !exact(input.target, ['rootUri', 'identity', 'requestedPath'])
    )
      fail('execution_root_target_invalid');
    const execution = db.row('SELECT * FROM execution WHERE id=?', input.executionId);
    if (
      !execution ||
      execution.session_id !== input.sessionId ||
      execution.origin_store_id !== input.expectedStoreId ||
      String(execution.owner_generation) !== input.owner.generation ||
      !['dispatching', 'running'].includes(String(execution.state))
    )
      fail('execution_root_source_invalid');
    const action = sourceTool(db, execution);
    if (action !== input.action) fail('execution_root_source_invalid');
    db.active(input.owner, String(execution.origin_command_id), String(execution.run_id));
    db.ancestors(input.owner, input.executionId);
    const row = session(db, input.sessionId);
    const next: SessionExecutionRoot = {
      sessionId: input.sessionId,
      workspaceId: String(row.workspace_id),
      effectiveRootUri: input.target.rootUri,
      epoch: String(BigInt(input.expectedEpoch) + 1n),
      identity: input.target.identity,
      activationExecutionId: input.executionId,
    };
    const value: Candidate = {
      action,
      expectedEpoch: input.expectedEpoch,
      source: input.source,
      target: input.target,
      binding: next,
    };
    fresh(db, execution, value);
    const prior = candidate(db, input.sessionId, input.executionId);
    if (prior) {
      if (!equal(prior, value)) fail('execution_root_conflict');
      return prior.binding;
    }
    // Serialize the admission of root reservations against already planned destructive Tools.
    // The opposite order is guarded by occupancy including this private reservation.
    assertNoExecutionRootRemoval(db, input.target.rootUri);
    write(db, input.sessionId, `prepare:${input.executionId}`, value);
    db.event(input.sessionId, input.executionId, 'session.execution_root.prepared');
    return next;
  });
}
/** Runs inside finishExecution, before Tool result/message publication; rollback covers every fact. */
export function finalizeSessionExecutionRoot(
  db: SqliteOperations,
  execution: Row,
  input: Pick<FinishExecutionInput, 'owner' | 'result'> & { status: string },
): { result: Json; content: string } | undefined {
  if (
    execution.kind !== 'tool' ||
    execution.adapter_id !== 'git.worktree' ||
    input.status !== 'succeeded'
  )
    return;
  const intent = JSON.parse(String(execution.intent_json));
  const claim =
    object(input.result) && object(input.result.details) ? input.result.details : undefined;
  if (
    !(intent?.action === 'create'
      ? claim?.cwdChanged === true
      : ['use', 'exit'].includes(intent?.action))
  )
    return;
  sourceTool(db, execution);
  const prepared = candidate(db, String(execution.session_id), String(execution.id));
  if (!prepared) fail('execution_root_preparation_missing');
  const result = input.result;
  if (
    !object(result) ||
    result.outcome !== 'succeeded' ||
    !object(result.details) ||
    result.details.action !== prepared.action ||
    result.details.cwdChanged !== true ||
    !equal(result.details.executionRoot, prepared.binding)
  )
    fail('execution_root_result_invalid');
  if (
    Object.hasOwn(result.details, 'previousWorktreePath') &&
    (prepared.action !== 'exit' ||
      fileURLToPath(prepared.source.rootUri) === fileURLToPath(prepared.target.rootUri) ||
      result.details.previousWorktreePath !== fileURLToPath(prepared.source.rootUri))
  )
    fail('execution_root_result_invalid');
  db.active(input.owner, String(execution.origin_command_id), String(execution.run_id));
  db.ancestors(input.owner, String(execution.id));
  if (prepared.action === 'create') {
    const details = result.details;
    const created = verifiedCreatedExecutionRoot(db, execution, prepared.source, prepared.target);
    if (
      details.activationStatus !== 'activated' ||
      ['path', 'checkoutIdentity', 'head', 'branch', 'key', 'mutation', 'operation'].some(
        (key) => !equal(details[key] ?? null, created[key] ?? null),
      )
    )
      fail('execution_root_result_invalid');
  }
  let previous: SessionExecutionRoot;
  try {
    previous = fresh(db, execution, prepared);
  } catch (error) {
    if (
      prepared.action !== 'create' ||
      !(error instanceof AgentError) ||
      ![
        'execution_root_conflict',
        'execution_root_busy',
        'execution_root_changed',
        'permission_control_changed',
      ].includes(error.code)
    )
      throw error;
    // The checkout creation already succeeded. A late change to the active
    // root cannot retroactively turn that fact into a failed Git mutation.
    const { executionRoot: _root, ...original } = result.details;
    const details: Record<string, Json> = {
      ...original,
      cwdChanged: false,
      activationStatus: 'unconfirmed',
    };
    const {
      operation: _operation,
      operation_ref: _ref,
      key: _key,
      checkoutIdentity: _identity,
      ...visible
    } = details;
    const content = canonicalJson(visible);
    return { result: { ...result, details, content }, content };
  }
  const sessionId = String(execution.session_id);
  if (read(db, sessionId, `epoch:${previous.epoch}`) === undefined)
    write(db, sessionId, `epoch:${previous.epoch}`, {
      ...previous,
      identity: prepared.source.identity,
    });
  write(db, sessionId, `epoch:${prepared.binding.epoch}`, prepared.binding);
  write(db, sessionId, `activation:${execution.id}`, prepared.binding);
  write(db, sessionId, 'current', prepared.binding, true);
  db.event(sessionId, String(execution.id), 'session.execution_root.changed');
  return undefined;
}

/** A new child inherits the exact parent dispatch epoch, never the parent's later current root. */
export function inheritSessionExecutionRoot(
  db: SqliteOperations,
  parent: Row,
  childSessionId: string,
) {
  const accepted = JSON.parse(String(parent.dispatch_authorization_json));
  const reads = accepted?.controlReads;
  const selected = Array.isArray(reads)
    ? reads.filter(
        (read) =>
          read.kind === 'session.execution_root' && read.scope === `session:${parent.session_id}`,
      )
    : [];
  if (selected.length > 1) fail();
  const source = getSessionExecutionRoot(db, {
    sessionId: String(parent.session_id),
    epoch: selected[0]?.revision ?? '0',
  });
  const child = session(db, childSessionId);
  if (child.workspace_id !== source.workspaceId || child.parent_id !== parent.session_id) fail();
  const value: SessionExecutionRoot = {
    sessionId: childSessionId,
    workspaceId: source.workspaceId,
    effectiveRootUri: source.effectiveRootUri,
    epoch: '0',
    identity: source.identity,
  };
  // Keep the untouched default implicit, so its first validated host source can pin epoch zero.
  if (source.identity === null && source.effectiveRootUri === child.root_uri) return;
  write(db, childSessionId, 'epoch:0', value);
  write(db, childSessionId, 'current', value);
}

/** Fork gets a new epoch-zero binding, not authority from source candidates or receipts. */
export function forkSessionExecutionRoot(
  db: SqliteOperations,
  sourceSessionId: string,
  targetSessionId: string,
) {
  const source = getSessionExecutionRoot(db, { sessionId: sourceSessionId });
  const target = session(db, targetSessionId);
  if (target.workspace_id !== source.workspaceId || target.parent_id !== null) fail();
  if (source.identity === null && source.effectiveRootUri === target.root_uri) return;
  const value: SessionExecutionRoot = {
    sessionId: targetSessionId,
    workspaceId: source.workspaceId,
    effectiveRootUri: source.effectiveRootUri,
    epoch: '0',
    identity: source.identity,
  };
  write(db, targetSessionId, 'epoch:0', value);
  write(db, targetSessionId, 'current', value);
}
