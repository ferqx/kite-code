import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { artifactRelativePath } from '../../artifact-port';
import {
  workingInputRecordType as contentType,
  workingInputRecordVersion as contentVersion,
  isWorkingInputRecord,
  workingInputNamespace as namespace,
  workingInputRecordKey as recordKey,
  type WorkingInputRecord,
  type WorkingInputRoot,
  type WorkingInputScope,
} from '../../input-working-files';
import { canonicalJson } from '../../json';
import {
  startupWorktreeContinuedLocally,
  startupWorktreeContinuingLocally,
} from '../startup-worktree';
import { AgentError, type Json } from '../types';
import type { SqliteOperations } from './operations';
import { getSessionExecutionRoot } from './session-execution-root';

function root(
  ops: SqliteOperations,
  input: Omit<WorkingInputScope, 'importId'>,
  registering: boolean,
): WorkingInputRoot {
  ops.identity(input.expectedStoreId);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.commandId))
    throw new AgentError('input_preparation_invalid');
  const row = ops.row(
    `SELECT s.delete_requested, c.subject_id, w.root_uri
    FROM session s JOIN command c ON c.session_id=s.id AND c.kind='session.create'
    JOIN workspace w ON w.id=s.workspace_id WHERE s.id=?`,
    input.sessionId,
  );
  if (!row || row.subject_id !== input.subjectId || row.delete_requested)
    throw new AgentError('input_file_scope_denied');
  if (ops.hasStartupWorktrees) {
    const startup = input.startupWorktreeOwnerId !== undefined;
    const attempt = ops.row(
      `SELECT command_id,origin_store_id,owner_id,state,target_uri,target_identity_json,code,cancellation_command_id
       FROM startup_worktree WHERE session_id=? ${startup ? 'AND command_id=?' : 'ORDER BY seq DESC LIMIT 1'}`,
      input.sessionId,
      ...(startup ? [input.commandId] : []),
    );
    if (
      !startup &&
      attempt?.origin_store_id === input.expectedStoreId &&
      (attempt.state === 'accepted' ||
        attempt.code === startupWorktreeContinuedLocally ||
        (attempt.code === startupWorktreeContinuingLocally &&
          attempt.cancellation_command_id === input.commandId))
    ) {
      const bound = getSessionExecutionRoot(ops, { sessionId: input.sessionId });
      return {
        rootUri: bound.effectiveRootUri,
        identity: bound.identity && { device: bound.identity.dev, inode: bound.identity.ino },
      };
    }
    if (attempt) {
      if (
        !input.startupWorktreeOwnerId ||
        attempt.command_id !== input.commandId ||
        attempt.origin_store_id !== input.expectedStoreId ||
        attempt.owner_id !== input.startupWorktreeOwnerId ||
        !(attempt.state === 'ready' || (registering && attempt.state === 'cleaning')) ||
        !attempt.target_uri ||
        !attempt.target_identity_json
      )
        throw new AgentError('input_preparation_scope_denied');
      const identity = JSON.parse(String(attempt.target_identity_json));
      return {
        rootUri: String(attempt.target_uri),
        identity: { device: identity.dev, inode: identity.ino },
      };
    }
  }
  if (input.startupWorktreeOwnerId !== undefined)
    throw new AgentError('input_preparation_scope_denied');
  return { rootUri: String(row.root_uri), identity: null };
}

export function getWorkingInputRoot(
  ops: SqliteOperations,
  input: Omit<WorkingInputScope, 'importId'>,
): WorkingInputRoot {
  ops.db.run('BEGIN');
  try {
    const result = root(ops, input, false);
    ops.db.run('COMMIT');
    return result;
  } catch (error) {
    return ops.rollback(error);
  }
}

function scope(ops: SqliteOperations, input: WorkingInputScope, registering = false) {
  const workingRoot = root(ops, input, registering);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.importId))
    throw new AgentError('input_preparation_invalid');
  const imported = ops.row(
    'SELECT * FROM input_file_import WHERE id=? AND session_id=? AND subject_id=?',
    input.importId,
    input.sessionId,
    input.subjectId,
  );
  if (
    !imported ||
    imported.origin_store_id !== input.expectedStoreId ||
    imported.state === 'released'
  )
    throw new AgentError('input_file_scope_denied');
  if (imported.state === 'bound' && imported.bound_command_id !== input.commandId)
    throw new AgentError('input_file_already_bound');
  const command = ops.row('SELECT session_id,subject_id FROM command WHERE id=?', input.commandId);
  if (command && (command.session_id !== input.sessionId || command.subject_id !== input.subjectId))
    throw new AgentError('input_preparation_conflict');
  return { ...workingRoot, imported, command };
}
/** Internal exact-row reader for callers that already proved the original scope in this transaction. */
export function readWorkingInputInTransaction(
  ops: SqliteOperations,
  input: WorkingInputScope,
): WorkingInputRecord | null {
  const row = ops.row(
    "SELECT * FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key=?",
    namespace,
    input.sessionId,
    recordKey(input),
  );
  if (!row) return null;
  if (
    row.content_type !== contentType ||
    Number(row.content_version) !== contentVersion ||
    row.origin_store_id !== input.expectedStoreId ||
    row.fork_provenance_json !== null
  )
    throw new AgentError('input_preparation_conflict');
  let value: unknown;
  try {
    value = JSON.parse(String(row.json));
  } catch {
    throw new AgentError('input_preparation_conflict');
  }
  if (
    !isWorkingInputRecord(value) ||
    value.commandId !== input.commandId ||
    value.importId !== input.importId
  )
    throw new AgentError('input_preparation_conflict');
  return value;
}
export function getWorkingInput(
  ops: SqliteOperations,
  input: WorkingInputScope,
): WorkingInputRecord | null {
  ops.db.run('BEGIN');
  try {
    scope(ops, input);
    const result = readWorkingInputInTransaction(ops, input);
    ops.db.run('COMMIT');
    return result;
  } catch (error) {
    ops.db.run('ROLLBACK');
    throw error;
  }
}
export function registerWorkingInput(
  ops: SqliteOperations,
  input: WorkingInputScope & {
    record: WorkingInputRecord;
    executionRootIdentity?: WorkingInputRecord['rootIdentity'];
  },
): WorkingInputRecord {
  return ops.tx(() => {
    const actual = scope(ops, input, true),
      record = input.record,
      old = readWorkingInputInTransaction(ops, input);
    if (
      record.commandId !== input.commandId ||
      record.importId !== input.importId ||
      record.inputRefId !== `input-file-${input.importId}` ||
      record.workingRelativePath !==
        artifactRelativePath(
          JSON.parse(String(actual.imported.reference_json)).hash,
          String(actual.imported.name),
        ) ||
      record.workspaceRootUri !== actual.rootUri ||
      record.resourceRootUri !== pathToFileURL(dirname(ops.db.filename)).href ||
      (actual.identity &&
        (actual.identity.device !== input.executionRootIdentity?.device ||
          actual.identity.inode !== input.executionRootIdentity?.inode)) ||
      record.state !== 'ready' ||
      ![record.rootIdentity, record.fileIdentity].every(
        (identity) => identity && /^\d+$/.test(identity.device) && /^\d+$/.test(identity.inode),
      )
    )
      throw new AgentError('input_preparation_invalid');
    if (old) {
      if (
        canonicalJson({ ...old, state: 'ready' } as unknown as Json) !==
        canonicalJson(record as unknown as Json)
      )
        throw new AgentError('input_preparation_conflict');
      return old;
    }
    if (actual.command || actual.imported.state !== 'prepared')
      throw new AgentError('input_preparation_too_late');
    ops.run(
      "INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,content_type,content_version,origin_store_id,json) VALUES(?,'session',?,?,1,?,?,?,?)",
      namespace,
      input.sessionId,
      recordKey(input),
      contentType,
      contentVersion,
      input.expectedStoreId,
      canonicalJson(record as unknown as Json),
    );
    ops.event(input.sessionId, `${namespace}/${recordKey(input)}`, 'extension.record_updated');
    return record;
  });
}
/** Called within original input admission: never changes a frozen command afterwards. */
export function bindWorkingInput(ops: SqliteOperations, input: WorkingInputScope): void {
  const record = readWorkingInputInTransaction(ops, input);
  if (!record) return; // Previously persisted inputs remain readable.
  if (
    record.commandId !== input.commandId ||
    record.importId !== input.importId ||
    !['ready', 'bound'].includes(record.state)
  )
    throw new AgentError('input_preparation_conflict');
  if (record.state === 'bound') return;
  ops.run(
    "UPDATE extension_record SET json=?,revision=revision+1 WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key=?",
    canonicalJson({ ...record, state: 'bound' } as unknown as Json),
    namespace,
    input.sessionId,
    recordKey(input),
  );
}
