import { createHash } from 'node:crypto';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputFileReferences } from '../../input-files';
import {
  isStartupWorkingInputStaging,
  type StartupWorkingInput,
  type WorkingInputScope,
  workingInputPath,
} from '../../input-working-files';
import { canonicalJson } from '../../json';
import type { AcceptCommandInput, Store } from '../port';
import {
  type AdmitStartupWorktree,
  type AdvanceStartupWorktree,
  type CancelStartupWorktree,
  type CommitStartupWorktree,
  type ListStartupWorktrees,
  type ReserveStartupWorktree,
  type StartupRunRequest,
  type StartupWorktreeAttempt,
  type StartupWorktreeIdentity,
  type StartupWorktreeScope,
  startupWorktreeContinuedLocally,
  startupWorktreeContinuingLocally,
} from '../startup-worktree';
import { AgentError, type Json } from '../types';
import { cancelWorkBody } from './cancel-operations';
import { assertWorkspaceTrustRevision } from './host-mutation-operations';
import { readInputFileImportInTransaction } from './input-file-imports';
import { validateInputRequest } from './input-operations';
import { readWorkingInputInTransaction } from './input-working-files';
import type { SqliteOperations } from './operations';
import {
  assertNoExecutionRootRemoval,
  bindStartupWorktreeExecutionRoot,
  getSessionExecutionRoot,
} from './session-execution-root';
import { workspaceRemoval } from './workspace-removal';

type Row = NonNullable<ReturnType<SqliteOperations['row']>>;
type OwnerScope = StartupWorktreeScope & { ownerId: string };
const stagingNamespace = 'host.startup-worktree-inputs';
const stagingType = 'application/vnd.kite.startup-worktree-input+json';
const stagingKey = (scope: WorkingInputScope) => `${scope.commandId}/${scope.importId}`;
const terminal = (state: StartupWorktreeAttempt['state']) =>
  ['accepted', 'failed', 'cancelled'].includes(state);
const continuesLocally = (code: string | null) =>
  code === startupWorktreeContinuingLocally || code === startupWorktreeContinuedLocally;
const sequence = (value: string) =>
  /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const stringify = (value: unknown) => canonicalJson(value as Json);
export const startupWorktreeMessageId = (commandId: string) =>
  `startup-input-${createHash('sha256').update(commandId).digest('hex')}`;
const evidenceJson = (evidence: Json | undefined): string | null => {
  if (evidence === undefined || evidence === null) return null;
  const json = stringify(evidence);
  if (Buffer.byteLength(json) > 512 * 1024) invalid();
  return json;
};
const parse = <T>(value: Row[string] | undefined): T | null =>
  value == null ? null : (JSON.parse(String(value)) as T);
const equal = (a: unknown, b: unknown) => stringify(a) === stringify(b);
const changed = (): never => {
  throw new AgentError('startup_worktree_changed');
};
const invalid = (): never => {
  throw new AgentError('startup_worktree_invalid');
};

function record(row: Row): StartupWorktreeAttempt {
  return {
    storeId: String(row.origin_store_id),
    subjectId: String(row.subject_id),
    workspaceId: String(row.workspace_id),
    sessionId: String(row.session_id),
    creationCommandId: String(row.creation_command_id),
    commandId: String(row.command_id),
    startBranch: row.start_branch as string | null,
    state: row.state as StartupWorktreeAttempt['state'],
    seq: String(row.seq),
    revision: String(row.revision),
    ownerId: row.owner_id as string | null,
    request: parse(row.request_json),
    source: parse(row.source_json),
    targetUri: row.target_uri as string | null,
    baseOid: row.base_oid as string | null,
    trustRevision: row.trust_revision as string | null,
    identity: parse(row.target_identity_json),
    evidence: parse(row.evidence_json),
    cancellationCommandId: row.cancellation_command_id as string | null,
    code: row.code as string | null,
  };
}

function hostIdentity(value: unknown): value is StartupWorktreeIdentity {
  return (
    !!value &&
    typeof value === 'object' &&
    Object.keys(value).length === 2 &&
    ['dev', 'ino'].every((key) => {
      const item = (value as Record<string, unknown>)[key];
      return typeof item === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(item);
    })
  );
}

function hostPath(uri: string): string {
  try {
    const url = new URL(uri);
    if (
      url.protocol === 'file:' &&
      !url.hostname &&
      !url.search &&
      !url.hash &&
      url.href === uri &&
      uri.length <= 16384
    )
      return fileURLToPath(url);
  } catch {
    invalid();
  }
  return invalid();
}

function within(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function admission(attempt: StartupWorktreeAttempt, request: AcceptCommandInput['request']) {
  return {
    expectedStoreId: attempt.storeId,
    subjectId: attempt.subjectId,
    sessionId: attempt.sessionId,
    commandId: attempt.commandId,
    request,
  };
}

function validateStartupInput(
  db: SqliteOperations,
  attempt: StartupWorktreeAttempt,
  request: StartupRunRequest,
) {
  validateInputRequest(db, admission(attempt, request), false);
  if (inputFileReferences(request.files ?? []).some((file) => !file.reference))
    throw new AgentError('input_file_invalid');
}

function startupAttachments({ images, files }: StartupRunRequest) {
  return images?.length || files?.length
    ? { ...(images ? { images } : {}), ...(files ? { files } : {}) }
    : undefined;
}

function assertTrust(
  db: SqliteOperations,
  attempt: StartupWorktreeAttempt,
  revision = attempt.trustRevision,
) {
  assertWorkspaceTrustRevision(db, {
    expectedStoreId: attempt.storeId,
    subjectId: attempt.subjectId,
    workspaceId: attempt.workspaceId,
    revision,
  });
}

function activeSession(db: SqliteOperations, attempt: StartupWorktreeAttempt): string {
  const row = db.row(
    `SELECT s.delete_requested, s.workspace_id, c.id, c.origin_store_id, c.subject_id,
       w.root_uri, w.metadata_json
     FROM session s JOIN command c ON c.session_id=s.id AND c.kind='session.create'
     JOIN workspace w ON w.id=s.workspace_id WHERE s.id=?`,
    attempt.sessionId,
  );
  if (
    !row ||
    row.delete_requested ||
    row.workspace_id !== attempt.workspaceId ||
    row.id !== attempt.creationCommandId ||
    row.origin_store_id !== attempt.storeId ||
    row.subject_id !== attempt.subjectId
  )
    throw new AgentError('session_not_found');
  if (workspaceRemoval(row.metadata_json)) throw new AgentError('workspace_removed');
  return String(row.root_uri);
}

function event(db: SqliteOperations, attempt: StartupWorktreeAttempt): StartupWorktreeAttempt {
  db.event(attempt.sessionId, attempt.commandId, 'session.startup_worktree.changed');
  return record(db.row('SELECT * FROM startup_worktree WHERE command_id=?', attempt.commandId)!);
}

function pendingMessage(db: SqliteOperations, sessionId: string, commandId: string) {
  return db.row(
    "SELECT * FROM message WHERE id=? AND session_id=? AND status='startup_pending' AND run_id IS NULL",
    startupWorktreeMessageId(commandId),
    sessionId,
  );
}

function updateStartupMessage(
  db: SqliteOperations,
  message: Row,
  content: Record<string, unknown>,
  status: 'startup_pending' | 'startup_withdrawn' | 'complete',
  runId: string | null = null,
) {
  const sessionId = String(message.session_id);
  const source = stringify(content);
  if (runId) db.allocateSessionSequence(sessionId);
  db.run(
    `UPDATE message SET run_id=?,status=?,source_json=?,
       seq=CASE WHEN ? IS NULL THEN seq ELSE (SELECT next_seq FROM session WHERE id=?) END
     WHERE id=?`,
    runId,
    status,
    source,
    runId,
    sessionId,
    message.id!,
  );
  db.run(
    'UPDATE message_part SET json=?,revision=revision+1 WHERE message_id=? AND ordinal=0',
    source,
    message.id!,
  );
  db.event(sessionId, String(message.id), 'message.updated');
}

/** The existing turn takes over the authored message at its normal model-context boundary. */
export function adoptStartupWorktreeMessage(
  db: SqliteOperations,
  sessionId: string,
  commandId: string,
  runId: string,
  content: Record<string, Json>,
): boolean {
  const continuation = db.row(
    'SELECT command_id FROM startup_worktree WHERE session_id=? AND cancellation_command_id=? AND code=?',
    sessionId,
    commandId,
    startupWorktreeContinuedLocally,
  );
  const message = pendingMessage(
    db,
    sessionId,
    continuation ? String(continuation.command_id) : commandId,
  );
  if (!message) return false;
  const original = parse<Record<string, Json>>(message.source_json)!;
  if (
    original.content !== content.content ||
    (!continuation &&
      !db.row(
        "SELECT 1 FROM startup_worktree WHERE command_id=? AND session_id=? AND state='accepted'",
        commandId,
        sessionId,
      ))
  )
    throw new AgentError('command_conflict');
  // Allocate context visibility at activation without changing the message identity.
  updateStartupMessage(
    db,
    message,
    { ...content, createdAt: original.createdAt! },
    'complete',
    runId,
  );
  return true;
}

function withdrawStartupMessage(db: SqliteOperations, attempt: StartupWorktreeAttempt) {
  const message = pendingMessage(db, attempt.sessionId, attempt.commandId);
  if (!message) return;
  const original = parse<Record<string, Json>>(message.source_json)!;
  updateStartupMessage(
    db,
    message,
    { originCommandId: attempt.commandId, createdAt: original.createdAt! },
    'startup_withdrawn',
  );
}

function retainPreparedStartupAttachments(
  db: SqliteOperations,
  attempt: StartupWorktreeAttempt,
  preparedInput: StartupRunRequest,
) {
  if (attempt.state !== 'reserved' || preparedInput.kind !== 'run.start') return;
  const message = pendingMessage(db, attempt.sessionId, attempt.commandId);
  if (!message) return;
  const original = parse<Record<string, Json>>(message.source_json)!;
  if (original.content !== preparedInput.content) return;
  try {
    validateStartupInput(db, attempt, preparedInput);
  } catch (error) {
    // Invalid attachment metadata cannot replace the already saved input or block failure.
    if (!(error instanceof AgentError)) throw error;
    return;
  }
  const attachments = startupAttachments(preparedInput);
  if (attachments)
    updateStartupMessage(db, message, { ...original, ...attachments }, 'startup_pending');
}

export function getStartupWorktree(db: SqliteOperations, input: StartupWorktreeScope) {
  db.identity(input.expectedStoreId);
  if (!db.hasStartupWorktrees) return null;
  const row = db.row(
    'SELECT * FROM startup_worktree WHERE command_id=? AND subject_id=?',
    input.commandId,
    input.subjectId,
  );
  return row ? record(row) : null;
}

function original(db: SqliteOperations, input: StartupWorktreeScope): StartupWorktreeAttempt {
  const attempt = getStartupWorktree(db, input);
  if (!attempt || attempt.storeId !== input.expectedStoreId)
    throw new AgentError('startup_worktree_not_found');
  return attempt;
}

export function listStartupWorktrees(db: SqliteOperations, input: ListStartupWorktrees) {
  db.identity(input.expectedStoreId);
  if (!db.hasStartupWorktrees) return [];
  const after = input.afterSeq ?? '0';
  const limit = input.limit ?? 200;
  if (!sequence(after) || !Number.isInteger(limit) || limit < 1 || limit > 512) invalid();
  const conditions = ['subject_id=?', 'seq>?'];
  const args: (string | bigint | number)[] = [input.subjectId, BigInt(after)];
  if (input.sessionId !== undefined) {
    conditions.push('session_id=?');
    args.push(input.sessionId);
  }
  if (input.pendingOnly) {
    conditions.push('origin_store_id=?', "state NOT IN ('accepted','failed','cancelled')");
    args.push(input.expectedStoreId);
  }
  return db
    .rows(
      `SELECT * FROM startup_worktree WHERE ${conditions.join(' AND ')} ORDER BY seq LIMIT ?`,
      ...args,
      limit,
    )
    .map(record);
}

/** Called inside one read transaction. A bound URI or name alone has no private-data exception. */
export function isAcceptedStartupWorktreeRoot(
  db: SqliteOperations,
  { expectedStoreId, root }: Parameters<Store['isAcceptedStartupWorktreeRoot']>[0],
): boolean {
  db.identity(expectedStoreId);
  if (!db.hasStartupWorktrees || !root.identity) return false;
  const current = getSessionExecutionRoot(db, { sessionId: root.sessionId });
  if (!equal(current, root)) return false;
  const owner = db.row(
    `SELECT a.session_id, a.target_identity_json FROM startup_worktree a
     JOIN command c ON c.id=a.command_id AND c.session_id=a.session_id
       AND c.origin_store_id=a.origin_store_id AND c.subject_id=a.subject_id AND c.kind='run.start'
     WHERE a.target_uri=? AND a.origin_store_id=? AND a.workspace_id=? AND a.state='accepted'`,
    root.effectiveRootUri,
    expectedStoreId,
    root.workspaceId,
  );
  if (!owner || !equal(parse(owner.target_identity_json), root.identity)) return false;
  // Compare the original accepted owner's epoch, even when a child or Fork is using the root.
  const original = getSessionExecutionRoot(db, { sessionId: String(owner.session_id), epoch: '1' });
  return (
    original.workspaceId === root.workspaceId &&
    original.effectiveRootUri === root.effectiveRootUri &&
    equal(original.identity, root.identity)
  );
}

export function reserveStartupWorktree(
  db: SqliteOperations,
  input: ReserveStartupWorktree,
  shell?: Parameters<Store['createSession']>[1],
) {
  return db.tx(() => {
    db.identity(input.expectedStoreId);
    if (
      ![input.commandId, input.creationCommandId, input.sessionId, input.workspaceId].every(id) ||
      input.commandId === input.creationCommandId ||
      (input.content !== undefined &&
        (typeof input.content !== 'string' || input.content.length > 262144)) ||
      (input.startBranch !== undefined &&
        (typeof input.startBranch !== 'string' ||
          !input.startBranch.length ||
          input.startBranch.length > 1024 ||
          Array.from(input.startBranch).some(
            (character) => character.charCodeAt(0) < 32 || character === '\x7f',
          )))
    )
      invalid();
    const reserveDigest = createHash('sha256')
      .update(
        stringify({
          title: input.title,
          startBranch: input.startBranch ?? null,
          ...(input.content !== undefined ? { content: input.content } : {}),
        }),
      )
      .digest('hex');
    const existing = db.row('SELECT * FROM startup_worktree WHERE command_id=?', input.commandId);
    if (existing) {
      const attempt = record(existing);
      if (
        attempt.storeId !== input.expectedStoreId ||
        attempt.subjectId !== input.subjectId ||
        attempt.creationCommandId !== input.creationCommandId ||
        attempt.sessionId !== input.sessionId ||
        attempt.workspaceId !== input.workspaceId ||
        existing.reserve_digest !== reserveDigest
      )
        throw new AgentError('command_conflict');
      return attempt;
    }
    if (
      db.row('SELECT id FROM command WHERE id=?', input.commandId) ||
      db.row(
        'SELECT command_id FROM startup_worktree WHERE cancellation_command_id=?',
        input.commandId,
      )
    )
      throw new AgentError('command_conflict');
    const previous = db.row(
      'SELECT * FROM startup_worktree WHERE session_id=? ORDER BY seq DESC LIMIT 1',
      input.sessionId,
    );
    if (previous) {
      const attempt = record(previous);
      if (
        attempt.storeId !== input.expectedStoreId ||
        attempt.subjectId !== input.subjectId ||
        attempt.creationCommandId !== input.creationCommandId ||
        attempt.workspaceId !== input.workspaceId
      )
        throw new AgentError('session_not_found');
      if (
        !['cleaning', 'failed', 'cancelled'].includes(attempt.state) ||
        continuesLocally(attempt.code)
      )
        changed();
      activeSession(db, attempt);
    } else {
      if (db.row('SELECT id FROM session WHERE id=?', input.sessionId))
        throw new AgentError('command_conflict');
      db.createSessionInTransaction(
        {
          expectedStoreId: input.expectedStoreId,
          subjectId: input.subjectId,
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          title: input.title,
          commandId: input.creationCommandId,
          firstInputCommandId: input.commandId,
        },
        shell,
      );
    }
    db.run(
      `INSERT INTO startup_worktree(command_id,session_id,creation_command_id,workspace_id,
       origin_store_id,subject_id,start_branch,reserve_digest,state) VALUES(?,?,?,?,?,?,?,?,'reserved')`,
      input.commandId,
      input.sessionId,
      input.creationCommandId,
      input.workspaceId,
      input.expectedStoreId,
      input.subjectId,
      input.startBranch ?? null,
      reserveDigest,
    );
    if (input.content !== undefined)
      db.appendMessage(
        input.sessionId,
        null,
        { content: input.content, sourceIds: [input.commandId], originCommandId: input.commandId },
        'user',
        'startup_pending',
        startupWorktreeMessageId(input.commandId),
      );
    return event(db, original(db, input));
  });
}

export function admitStartupWorktree(db: SqliteOperations, input: AdmitStartupWorktree) {
  return db.tx(() => {
    const attempt = original(db, input);
    if (attempt.request) {
      if (!equal(attempt.request, input.request)) throw new AgentError('command_conflict');
      return attempt;
    }
    if (attempt.state !== 'reserved') return attempt;
    const registeredUri = activeSession(db, attempt);
    assertTrust(db, attempt, input.trustRevision);
    if (
      input.request?.kind !== 'run.start' ||
      input.source?.rootUri !== registeredUri ||
      !hostIdentity(input.source.identity) ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.baseOid)
    )
      invalid();
    const source = hostPath(input.source.rootUri);
    const target = hostPath(input.targetUri);
    if (within(source, target) || within(target, source)) invalid();
    if (db.row('SELECT command_id FROM startup_worktree WHERE target_uri=?', input.targetUri))
      throw new AgentError('startup_worktree_target_conflict');
    validateStartupInput(db, attempt, input.request);
    const message = pendingMessage(db, attempt.sessionId, attempt.commandId);
    if (message) {
      const original = parse<Record<string, Json>>(message.source_json)!;
      if (original.content !== input.request.content) throw new AgentError('command_conflict');
      const attachments = startupAttachments(input.request);
      if (attachments)
        updateStartupMessage(db, message, { ...original, ...attachments }, 'startup_pending');
    }
    db.run(
      `UPDATE startup_worktree SET state='queued',revision=revision+1,request_json=?,
       source_json=?,target_uri=?,base_oid=?,trust_revision=?,evidence_json=? WHERE command_id=?`,
      stringify(input.request),
      stringify(input.source),
      input.targetUri,
      input.baseOid,
      input.trustRevision,
      evidenceJson(input.evidence),
      attempt.commandId,
    );
    return event(db, attempt);
  });
}

export function advanceStartupWorktree(db: SqliteOperations, input: AdvanceStartupWorktree) {
  return db.tx(() => {
    const attempt = original(db, input);
    const { change } = input;
    if (!id(change.ownerId) || !sequence(input.expectedRevision)) invalid();
    if (attempt.revision !== input.expectedRevision || terminal(attempt.state)) changed();
    let { state, identity, code } = attempt;
    let ownerId: string | null = change.ownerId;
    const evidence = change.evidence === undefined ? attempt.evidence : change.evidence;
    const savedEvidence = evidenceJson(evidence);
    switch (change.kind) {
      case 'creating':
        if (state !== 'queued' || attempt.ownerId !== null) changed();
        activeSession(db, attempt);
        assertTrust(db, attempt);
        state = 'creating';
        break;
      case 'claimCleanup':
        if (state !== 'cleaning' || attempt.ownerId !== null) changed();
        break;
      case 'reclaim':
        if (
          !['creating', 'ready', 'cleaning'].includes(state) ||
          !id(change.priorOwnerId) ||
          change.priorOwnerId !== attempt.ownerId ||
          change.priorOwnerId === change.ownerId
        )
          changed();
        break;
      case 'record':
        if (!['creating', 'ready', 'cleaning'].includes(state) || attempt.ownerId !== ownerId)
          changed();
        break;
      case 'ready':
        if (state !== 'creating' || attempt.ownerId !== ownerId) changed();
        if (!hostIdentity(change.identity)) invalid();
        activeSession(db, attempt);
        assertTrust(db, attempt);
        assertNoExecutionRootRemoval(db);
        identity = change.identity;
        state = 'ready';
        break;
      case 'cleaning':
        if (
          !(attempt.ownerId === null && ['reserved', 'queued'].includes(state)) &&
          (!['creating', 'ready', 'cleaning'].includes(state) || attempt.ownerId !== ownerId)
        )
          changed();
        if (change.reason !== undefined && !/^[a-z][a-z0-9_]{1,80}$/.test(change.reason)) invalid();
        code = continuesLocally(code)
          ? code
          : attempt.cancellationCommandId
            ? null
            : (code ?? change.reason ?? 'worktree_create_failed');
        state = 'cleaning';
        if (attempt.cancellationCommandId && !continuesLocally(code))
          withdrawStartupMessage(db, attempt);
        else if (change.preparedInput)
          retainPreparedStartupAttachments(db, attempt, change.preparedInput);
        break;
      case 'settled':
        if (state !== 'cleaning' || attempt.ownerId !== ownerId) changed();
        state = attempt.cancellationCommandId ? 'cancelled' : 'failed';
        code = continuesLocally(code)
          ? code
          : state === 'failed'
            ? (code ?? 'worktree_create_failed')
            : null;
        ownerId = null;
        break;
      default:
        invalid();
    }
    db.run(
      `UPDATE startup_worktree SET state=?,revision=revision+1,owner_id=?,target_identity_json=?,
       evidence_json=?,code=? WHERE command_id=?`,
      state,
      ownerId,
      identity === null ? null : stringify(identity),
      savedEvidence,
      code,
      attempt.commandId,
    );
    return event(db, attempt);
  });
}

export function commitStartupWorktree(db: SqliteOperations, input: CommitStartupWorktree) {
  return db.tx(() => {
    const attempt = original(db, input);
    if ('local' in input) {
      const { commandId, input: delivery } = input.local;
      if (!continuesLocally(attempt.code) || attempt.cancellationCommandId !== commandId)
        return changed();
      if (attempt.code === startupWorktreeContinuedLocally) {
        const previous = db.row(
          "SELECT request_json FROM command WHERE id=? AND session_id=? AND subject_id=? AND origin_store_id=? AND kind='run.start'",
          commandId,
          attempt.sessionId,
          attempt.subjectId,
          attempt.storeId,
        );
        if (
          !!delivery !== !!previous ||
          (delivery && !equal(delivery.request, parse(previous?.request_json)))
        )
          throw new AgentError('command_conflict');
        return attempt;
      }
      const message = pendingMessage(db, attempt.sessionId, attempt.commandId);
      const originalContent = message && parse<Record<string, Json>>(message.source_json)!;
      if (delivery && originalContent && originalContent.content !== delivery.request.content)
        throw new AgentError('command_conflict');
      db.run(
        'UPDATE startup_worktree SET code=?,revision=revision+1 WHERE command_id=?',
        startupWorktreeContinuedLocally,
        attempt.commandId,
      );
      if (delivery) {
        const sourceUri = activeSession(db, attempt);
        assertTrust(db, attempt, delivery.trustRevision);
        const local = { ...attempt, commandId };
        validateStartupInput(db, local, delivery.request);
        for (const file of inputFileReferences(delivery.request.files ?? [])) {
          const prepared = readWorkingInputInTransaction(db, {
            ...input,
            sessionId: attempt.sessionId,
            commandId,
            importId: file.reference!.id.slice('input-file-'.length),
          });
          if (prepared?.state !== 'ready' || prepared.workspaceRootUri !== sourceUri)
            throw new AgentError('input_preparation_invalid');
        }
        if (message && originalContent) {
          const attachments = startupAttachments(delivery.request);
          if (attachments)
            updateStartupMessage(
              db,
              message,
              { ...originalContent, ...attachments },
              'startup_pending',
            );
        }
        db.acceptCommandInTransaction(admission(local, delivery.request));
      } else withdrawStartupMessage(db, attempt);
      return event(db, attempt);
    }
    if (attempt.state === 'accepted') return attempt;
    if (
      attempt.state !== 'ready' ||
      attempt.revision !== input.expectedRevision ||
      attempt.ownerId !== input.ownerId ||
      !attempt.request ||
      !attempt.source ||
      !attempt.identity ||
      !attempt.targetUri ||
      attempt.cancellationCommandId
    )
      return changed();
    activeSession(db, attempt);
    assertTrust(db, attempt);
    if (db.row('SELECT id FROM command WHERE id=?', attempt.commandId))
      throw new AgentError('command_conflict');
    for (const { record } of workingInputs(db, attempt)) {
      if (!record) throw new AgentError('input_preparation_invalid');
    }
    bindStartupWorktreeExecutionRoot(db, {
      sessionId: attempt.sessionId,
      commandId: attempt.commandId,
      source: attempt.source,
      target: { rootUri: attempt.targetUri, identity: attempt.identity },
    });
    db.run(
      "UPDATE startup_worktree SET state='accepted',revision=revision+1,owner_id=NULL WHERE command_id=?",
      attempt.commandId,
    );
    db.acceptCommandInTransaction(admission(attempt, attempt.request));
    return event(db, attempt);
  });
}

export function cancelStartupWorktree(db: SqliteOperations, input: CancelStartupWorktree) {
  return db.tx(() => {
    const attempt = original(db, input);
    if (
      attempt.cancellationCommandId ||
      (input.continueInWorkspace && attempt.state === 'accepted') ||
      ['cleaning', 'failed', 'cancelled'].includes(attempt.state)
    )
      return attempt;
    if (!id(input.cancellationCommandId)) invalid();
    if (
      db.row('SELECT id FROM command WHERE id=?', input.cancellationCommandId) ||
      db.row(
        'SELECT command_id FROM startup_worktree WHERE command_id=? OR cancellation_command_id=?',
        input.cancellationCommandId,
        input.cancellationCommandId,
      )
    )
      throw new AgentError('command_conflict');
    if (attempt.state === 'accepted') {
      cancelWorkBody(db, {
        expectedStoreId: input.expectedStoreId,
        commandId: input.cancellationCommandId,
        subjectId: input.subjectId,
        sessionId: attempt.sessionId,
        targetCommandId: attempt.commandId,
        userInitiated: true,
      });
    } else if (!input.continueInWorkspace) withdrawStartupMessage(db, attempt);
    db.run(
      `UPDATE startup_worktree SET state=?,revision=revision+1,cancellation_command_id=?,
       code=? WHERE command_id=?`,
      attempt.state === 'accepted' ? 'accepted' : 'cleaning',
      input.cancellationCommandId,
      input.continueInWorkspace ? startupWorktreeContinuingLocally : null,
      attempt.commandId,
    );
    return event(db, attempt);
  });
}

function workingInputs(
  db: SqliteOperations,
  attempt: StartupWorktreeAttempt,
): StartupWorkingInput[] {
  if (!attempt.request || !attempt.targetUri) return [];
  return inputFileReferences(attempt.request.files ?? []).map((file) => {
    if (!file.reference) throw new AgentError('input_file_invalid');
    const scope = {
      expectedStoreId: attempt.storeId,
      subjectId: attempt.subjectId,
      sessionId: attempt.sessionId,
      commandId: attempt.commandId,
      importId: file.reference.id.slice('input-file-'.length),
    };
    const imported = readInputFileImportInTransaction(db, { ...scope, id: scope.importId });
    if (
      !imported ||
      imported.originStoreId !== attempt.storeId ||
      imported.name !== file.name ||
      !equal(imported.reference, file.reference)
    )
      throw new AgentError('input_file_scope_denied');
    const record = readWorkingInputInTransaction(db, scope);
    const staged = readStaging(db, scope);
    const relativePath = workingInputPath(scope, imported.name);
    if (
      record &&
      (record.workspaceRootUri !== attempt.targetUri ||
        record.workingRelativePath !== relativePath ||
        record.state !== 'ready')
    )
      throw new AgentError('input_preparation_conflict');
    if (
      record &&
      staged &&
      (!equal(record.rootIdentity, staged.rootIdentity) ||
        !equal(record.fileIdentity, staged.fileIdentity))
    )
      throw new AgentError('input_preparation_conflict');
    return { record, staged, relativePath, reference: imported.reference };
  });
}

function readStaging(db: SqliteOperations, input: WorkingInputScope) {
  const row = db.row(
    `SELECT json,content_type,content_version,origin_store_id,fork_provenance_json FROM extension_record
     WHERE extension_id=? AND scope_kind='host' AND scope_id=? AND key=?`,
    stagingNamespace,
    input.sessionId,
    stagingKey(input),
  );
  if (!row) return null;
  const evidence = parse(row.json);
  if (
    !isStartupWorkingInputStaging(evidence) ||
    row.content_type !== stagingType ||
    Number(row.content_version) !== 1 ||
    row.origin_store_id !== input.expectedStoreId ||
    row.fork_provenance_json !== null
  )
    throw new AgentError('input_preparation_conflict');
  return evidence;
}

export function recordStartupWorkingInputStaging(
  db: SqliteOperations,
  input: Parameters<Store['recordStartupWorkingInputStaging']>[0],
) {
  return db.tx(() => {
    const attempt = original(db, input);
    if (
      !['ready', 'cleaning'].includes(attempt.state) ||
      !attempt.identity ||
      attempt.ownerId !== input.startupWorktreeOwnerId ||
      attempt.sessionId !== input.sessionId ||
      !inputFileReferences(attempt.request?.files ?? []).some(
        (file) => file.reference?.id === `input-file-${input.importId}`,
      ) ||
      !isStartupWorkingInputStaging(input.staged)
    )
      changed();
    const previous = readStaging(db, input);
    if (previous) {
      if (!equal(previous, input.staged)) throw new AgentError('input_preparation_conflict');
      return;
    }
    db.run(
      `INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,
       content_type,content_version,origin_store_id,json) VALUES(?,'host',?,?,1,?,1,?,?)`,
      stagingNamespace,
      input.sessionId,
      stagingKey(input),
      stagingType,
      input.expectedStoreId,
      stringify(input.staged),
    );
    db.event(attempt.sessionId, attempt.commandId, 'session.startup_worktree.input_staged');
  });
}

export function getStartupWorktreeWorkingInputs(db: SqliteOperations, input: OwnerScope) {
  db.db.run('BEGIN');
  try {
    const attempt = original(db, input);
    if (attempt.state !== 'cleaning' || attempt.ownerId !== input.ownerId) changed();
    const result = attempt.identity ? workingInputs(db, attempt) : [];
    db.db.run('COMMIT');
    return result;
  } catch (error) {
    return db.rollback(error);
  }
}
