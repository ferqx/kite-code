import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, parse, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  canonicalFileRecoveryIntent,
  parseFileRecoveryIntent,
} from '@kite-ai/client/file-recovery-intent';
import { fitsPromptBudget } from '@kite-ai/trajectory';
import {
  annotationReceiptRefs,
  type BrowserSavedAnnotation,
  browserDraftMatches,
  browserDraftProofText,
  composeBrowserDraft,
  readBrowserAnnotations,
} from '../src/browser-annotation-content';
import { type ContentReference, readContentReferences } from '../src/content-references';
import type { NativePendingAttachment } from '../src/input-images-bridge';
import type {
  NativeCallerRecord,
  NativeCreation,
  NativeDraft,
  NativeRecoveryIntent,
  NativeRequest,
} from '../src/native-bridge';
import { type OutputDraftFile, readOutputDraftFiles } from '../src/output-files-bridge';
import {
  advanceAnswerRecord,
  answerIntentIdentity,
  assertAnswerRecords,
  type NativeAnswerData,
  type NativeAnswerQuery,
  type NativeAnswerRecord,
  validateAnswerRecord,
} from './answer-journal';
import { browserResults } from './browser-results';
import { callerCanonical, callerTextDigest, validateCallerRecord } from './caller-journal';
import {
  type NativeConfigurationData,
  type NativeConfigurationRecord,
  parseConfigurationRecord,
} from './configuration-journal';
import {
  assertFileRecoveryCommands,
  assertFileRecoveryTransition,
  fileRecoveryIntentId,
  fileRecoveryRow,
  type NativeFileRecoveryJournal,
  parseFileRecoveryRow,
} from './file-recovery-journal';
import {
  finishNativeStoredMcpRecord,
  type NativeMcpRecord,
  type NativeStoredMcpRecord,
  type NativeUserMcpData,
  type NativeUserMcpRecord,
  nativeStoredMcpIdentity,
  parseNativeMcpRecord,
  parseNativeStoredMcpRecord,
  parseNativeUserMcpRecord,
} from './mcp-journal';
import {
  assertQueueRecordTransition,
  type NativeQueueData,
  type NativeQueueRecord,
  parseNativeQueueRecord,
} from './native-input-queue-journal';
import {
  createPendingAttachments,
  type NativePendingAttachmentData,
  pendingAttachmentSchemas,
} from './pending-attachments';
import {
  attachDesktopProfileAccess,
  type DesktopProfileAccess,
  prepareWindowsPrivateUi,
  verifyWindowsPrivateUi,
  windowsOfficeStorage,
} from './profile-access';
import { recoveryPending, validateRecoveryIntent } from './recovery-journal';
import {
  createScheduledTaskData,
  type NativeScheduledTaskData,
  scheduledTaskSchemas,
} from './scheduled-tasks';
import type { WindowsOfficeStorage } from './windows-access';

import {
  parseWorkspaceRemovalIntent,
  type WorkspaceRemovalData,
  type WorkspaceRemovalIntent,
} from './workspace-removal';

export type DraftScope = { storeId: string; workspaceId: string; rootSessionId: string };
export type NativeWorktreeStart = {
  request: Extract<NativeRequest, { method: 'conversation.send' }>;
  draft: NativeDraft;
  prepared?: Extract<NativeRequest, { method: 'conversation.send' }>['intent'];
  cancel?: boolean;
  cancelSent?: boolean;
  continuation?: {
    commandId: string;
    prepared?: NativeWorktreeStart['prepared'];
    failure?: string;
  };
  failure?: string;
  settled?: boolean;
  terminal?: 'failed' | 'cancelled';
  fileImportsReleased?: true;
};
export const worktreeContinuationPrefix = 'local-worktree-';
export type StoredNativeWorktreeStart = NativeWorktreeStart & {
  frozenAttachmentItems?: readonly NativePendingAttachment[];
};
export type PrivateData = NativeScheduledTaskData &
  NativeQueueData &
  WorkspaceRemovalData &
  NativeFileRecoveryJournal &
  NativeAnswerData & {
    referenceSpan?(
      storeId: string,
      subjectId: string,
      sessionId: string,
      commandId: string,
      content: string,
    ): readonly [number, number] | undefined;
    browserResults?: ReturnType<typeof browserResults>;
    attachments?: NativePendingAttachmentData;
    officeEditorRoot?(): string;
    officeEditorStorage?(): WindowsOfficeStorage | undefined;
    readTurns(storeId: string): [string, string][];
    markTurnRead(input: Extract<NativeRequest, { method: 'session.markRead' }>): void;
    read(scope: DraftScope): NativeDraft;
    confirmedDraftConsumption?(
      scope: DraftScope,
      id: string,
      commandId: string,
      revision: string,
    ): number | undefined;
    consumePreparation?(revision: number, target: NativeDraft, commandId: string): void;
    save(
      scope: DraftScope,
      revision: number,
      content: string,
      browserAnnotations?: readonly BrowserSavedAnnotation[],
      annotationImageOffset?: number,
      outputFiles?: readonly OutputDraftFile[],
      references?: readonly ContentReference[],
    ): NativeDraft;
    list(after?: string): { drafts: Omit<NativeDraft, 'content'>[]; nextId: string | null };
    readId(id: string): NativeDraft;
    creations(): NativeCreation[];
    creation(commandId: string): NativeCreation | undefined;
    begin(input: NativeCreation['input']): { created: boolean; value: NativeCreation };
    finish(commandId: string, phase: NativeCreation['phase'], code?: string): NativeCreation;
    recoveries(): NativeRecoveryIntent[];
    beginRecovery(input: NativeRecoveryIntent): { created: boolean; value: NativeRecoveryIntent };
    finishRecovery(
      commandId: string,
      phase: NativeRecoveryIntent['phase'],
      error?: string,
    ): NativeRecoveryIntent;
    callers(): NativeCallerRecord[];
    caller(commandId: string): NativeCallerRecord | undefined;
    beginCaller(input: NativeCallerRecord): { created: boolean; value: NativeCallerRecord };
    finishCaller(
      commandId: string,
      phase: NativeCallerRecord['phase'],
      withdrawn?: boolean,
    ): NativeCallerRecord;
    clearCaller(commandId: string): void;
    worktreeStarts?(): StoredNativeWorktreeStart[];
    saveWorktreeStart?(value: NativeWorktreeStart): StoredNativeWorktreeStart;
    close(): void;
  } & NativeConfigurationData &
  NativeUserMcpData;
const require = createRequire(import.meta.url);
const referenceSchema =
  'CREATE TABLE reference_spans(identity TEXT PRIMARY KEY,start INTEGER NOT NULL,end INTEGER NOT NULL)';
const referenceIdentity = (
  storeId: string,
  subjectId: string,
  sessionId: string,
  commandId: string,
  content: string,
) => callerTextDigest(JSON.stringify([storeId, subjectId, sessionId, commandId, content]));
const worktreeStartSchemas = [
  'CREATE TABLE worktree_starts(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)',
  'CREATE TABLE worktree_attachment_chunks(draft_id TEXT NOT NULL,attachment_id TEXT NOT NULL,offset INTEGER NOT NULL,bytes BLOB NOT NULL,PRIMARY KEY(draft_id,attachment_id,offset))',
] as const;
// Applied ordinary inputs remain queryable by identity without occupying an admission slot.
const appliedOrdinary = `CASE WHEN json_valid(state) THEN COALESCE(
  json_extract(state,'$.phase')='applied'
    AND json_extract(state,'$.intent.request.kind') IN ('run.start','input.follow_up','input.steer'),
  0) ELSE 0 END`;
const identity = (scope: DraftScope) =>
  createHash('sha256').update(JSON.stringify(scope)).digest('hex');
function failure(): never {
  throw Error('draft_storage_unavailable');
}
function encodeDraft(
  content: string,
  notes?: readonly BrowserSavedAnnotation[],
  imageOffset = 0,
  outputFiles?: readonly OutputDraftFile[],
  references?: readonly ContentReference[],
): string {
  const annotations = readBrowserAnnotations(notes);
  const files = readOutputDraftFiles(outputFiles, { allowLegacyExcelRanges: true });
  const refs = readContentReferences(references);
  if (!refs.length && !annotations.length && !files.length) return JSON.stringify(content);
  composeBrowserDraft({
    content,
    browserAnnotations: annotations,
    annotationImageOffset: imageOffset,
  });
  const encoded = JSON.stringify({
    kind: 'browser_annotation_draft',
    ...(refs.length ? { references: refs } : {}),
    ...(files.length ? { outputFiles: files } : {}),
    content,
    browserAnnotations: annotations,
    annotationImageOffset: imageOffset,
  });
  if (
    Buffer.byteLength(encoded) > 4 * 1048576 ||
    !fitsPromptBudget(
      content,
      refs.map((r) => r.comment),
    )
  )
    throw Error('draft_capacity_exceeded');
  return encoded;
}

/** Node-only UI user data, never a substitute for Service command authority. */
export function openPrivateData(profilePath: string, access: DesktopProfileAccess): PrivateData {
  const releaseAccess = attachDesktopProfileAccess(access, profilePath);
  let db: DatabaseSync | undefined;
  try {
    if (!isAbsolute(profilePath)) failure();
    let path: string;
    if (process.platform === 'win32') {
      prepareWindowsPrivateUi(access);
      path = join(realpathSync(profilePath), 'desktop-private', 'data.sqlite');
    } else {
      // Walk all ancestors: no attacker-controlled symlink target is accepted as a private path.
      let cursor = parse(profilePath).root;
      for (const part of resolve(profilePath).slice(cursor.length).split('/')) {
        cursor = join(cursor, part);
        if (lstatSync(cursor).isSymbolicLink()) failure();
      }
      const directory = join(realpathSync(profilePath), 'desktop-private');
      try {
        mkdirSync(directory, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const dir = lstatSync(directory);
      if (
        !dir.isDirectory() ||
        dir.isSymbolicLink() ||
        (dir.mode & 0o077) !== 0 ||
        dir.uid !== process.getuid?.()
      )
        failure();
      path = join(directory, 'data.sqlite');
      try {
        const fd = openSync(path, 'wx', 0o600);
        closeSync(fd);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        try {
          const stat = lstatSync(path + suffix);
          if (
            !stat.isFile() ||
            stat.nlink !== 1 ||
            stat.isSymbolicLink() ||
            (stat.mode & 0o077) !== 0 ||
            stat.uid !== process.getuid?.()
          )
            failure();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    }
    const SQLite = require('node:sqlite') as typeof import('node:sqlite');
    db = new SQLite.DatabaseSync(path);
    db.exec('PRAGMA busy_timeout=1000;');
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version;
    if (
      version !== 0 &&
      version !== 1 &&
      version !== 2 &&
      version !== 3 &&
      version !== 4 &&
      version !== 5 &&
      version !== 6 &&
      version !== 7 &&
      version !== 8 &&
      version !== 9 &&
      version !== 10 &&
      version !== 11 &&
      version !== 12 &&
      version !== 13 &&
      version !== 14 &&
      version !== 15
    )
      failure();
    if (
      version !== 0 &&
      Number(db.prepare('PRAGMA application_id').get()!.application_id) !== 1263888689
    )
      failure();
    if (version === 0) {
      // Existing nonempty databases of another application are never treated as empty UI stores.
      if (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length) failure();
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE drafts(id TEXT PRIMARY KEY, store_id TEXT NOT NULL, workspace_id TEXT NOT NULL, root_session_id TEXT NOT NULL, revision INTEGER NOT NULL, content TEXT NOT NULL);
        CREATE TABLE creations(command_id TEXT PRIMARY KEY, input TEXT NOT NULL, phase TEXT NOT NULL, code TEXT);
        PRAGMA application_id=1263888689; PRAGMA user_version=1; COMMIT;`);
    }
    if (version < 2) {
      db.exec(
        'PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE recovery_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL); PRAGMA user_version=2; COMMIT;',
      );
    }
    if (version < 3)
      db.exec(
        'PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE caller_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL); PRAGMA user_version=3; COMMIT;',
      );
    if (version < 4)
      db.exec(
        'PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE file_recovery_intents(intent_id TEXT PRIMARY KEY,state TEXT NOT NULL); PRAGMA user_version=4; COMMIT;',
      );
    if (version < 5)
      db.exec(
        'PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE answer_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL); PRAGMA user_version=5; COMMIT;',
      );
    if (version < 6)
      db.exec(
        'PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE configuration_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL); CREATE TABLE model_routes(store_id TEXT NOT NULL,session_id TEXT NOT NULL,model_id TEXT NOT NULL,PRIMARY KEY(store_id,session_id)); PRAGMA user_version=6; COMMIT;',
      );
    if (version < 7)
      db.exec(
        'PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE mcp_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL); PRAGMA user_version=7; COMMIT;',
      );
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((row) => row.name);
    if (
      JSON.stringify(tables) !==
      JSON.stringify([
        'answer_intents',
        'caller_intents',
        'configuration_intents',
        'creations',
        'drafts',
        'file_recovery_intents',
        ...(version >= 11 ? ['input_queue_intents'] : []),
        'mcp_intents',
        'model_routes',
        ...(version >= 13
          ? [
              'pending_attachment_chunks',
              'pending_attachment_commands',
              'pending_attachment_deleted_sessions',
              'pending_attachment_drafts',
            ]
          : []),
        'recovery_intents',
        ...(version >= 15 ? ['reference_spans'] : []),
        ...(version >= 10 ? ['scheduled_task_runs', 'scheduled_tasks'] : []),
        ...(version >= 12 ? ['session_read_turns'] : []),
        ...(version >= 8 ? ['workspace_removal_intents'] : []),
        ...(version >= 14 ? ['worktree_attachment_chunks', 'worktree_starts'] : []),
      ])
    )
      failure();
    if (
      version >= 12 &&
      db.prepare("SELECT sql FROM sqlite_master WHERE name='session_read_turns'").get()?.sql !==
        'CREATE TABLE session_read_turns(store_id TEXT NOT NULL,session_id TEXT NOT NULL,run_id TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(store_id,session_id))'
    )
      failure();
    if (
      db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='answer_intents'").get()
        ?.sql !== 'CREATE TABLE answer_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)'
    )
      failure();
    const fileSchema = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='file_recovery_intents'")
      .get();
    if (
      fileSchema?.sql !==
      'CREATE TABLE file_recovery_intents(intent_id TEXT PRIMARY KEY,state TEXT NOT NULL)'
    )
      failure();
    db.prepare('SELECT command_id,state FROM caller_intents LIMIT 0').all();
    if (
      version >= 11 &&
      db
        .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='input_queue_intents'")
        .get()?.sql !==
        'CREATE TABLE input_queue_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)'
    )
      failure();
    if (
      db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type='table' AND name='configuration_intents'",
        )
        .get()?.sql !==
        'CREATE TABLE configuration_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)' ||
      db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='model_routes'").get()
        ?.sql !==
        'CREATE TABLE model_routes(store_id TEXT NOT NULL,session_id TEXT NOT NULL,model_id TEXT NOT NULL,PRIMARY KEY(store_id,session_id))'
    )
      failure();
    if (
      version >= 8 &&
      db.prepare("SELECT sql FROM sqlite_master WHERE name='workspace_removal_intents'").get()
        ?.sql !==
        'CREATE TABLE workspace_removal_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)'
    )
      failure();
    if (version >= 10) {
      for (const schema of scheduledTaskSchemas) {
        const name = schema.split(' ')[2]!.split('(')[0]!;
        if (
          db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)
            ?.sql !== schema
        )
          failure();
      }
    }
    if (version >= 13)
      for (const schema of pendingAttachmentSchemas) {
        const name = schema.split(' ')[2]!.split('(')[0]!;
        if (
          db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)
            ?.sql !== schema
        )
          failure();
      }
    if (
      version >= 15 &&
      db.prepare("SELECT sql FROM sqlite_master WHERE name='reference_spans'").get()?.sql !==
        referenceSchema
    )
      failure();
    if (version >= 14)
      for (const schema of worktreeStartSchemas) {
        const name = schema.split(' ')[2]!.split('(')[0]!;
        if (db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name)?.sql !== schema)
          failure();
      }
    db.prepare('SELECT command_id,state FROM recovery_intents LIMIT 0').all();
    if (
      db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='mcp_intents'").get()
        ?.sql !== 'CREATE TABLE mcp_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)'
    )
      failure();
    db.prepare(
      'SELECT id,store_id,workspace_id,root_session_id,revision,content FROM drafts LIMIT 0',
    ).all();
    db.prepare('SELECT command_id,input,phase,code FROM creations LIMIT 0').all();
    db.exec(`CREATE INDEX IF NOT EXISTS caller_intents_pending ON caller_intents(command_id)
      WHERE NOT (${appliedOrdinary})`);
    db.exec(`CREATE INDEX IF NOT EXISTS caller_intents_invalid ON caller_intents(command_id)
      WHERE NOT json_valid(state)`);
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;');
    if (process.platform === 'win32') verifyWindowsPrivateUi(access);
  } catch {
    db?.close();
    db = undefined;
    releaseAccess();
  }
  const database = () => db ?? failure();
  function inputQueueRows(): NativeQueueRecord[] {
    if (Number(database().prepare('PRAGMA user_version').get()!.user_version) < 11) return [];
    const records: NativeQueueRecord[] = [];
    let bytes = 0;
    for (const row of database()
      .prepare(
        'SELECT command_id,state,hex(CAST(state AS BLOB)) AS state_hex FROM input_queue_intents ORDER BY command_id',
      )
      .iterate()) {
      if (typeof row.state !== 'string' || typeof row.state_hex !== 'string')
        throw Error('input_queue_storage_unavailable');
      const original = Buffer.from(row.state_hex, 'hex');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(original);
      bytes += original.byteLength;
      if (
        text !== row.state ||
        Buffer.byteLength(text) !== original.byteLength ||
        records.length >= 128 ||
        bytes > 16777216
      )
        throw Error('input_queue_storage_unavailable');
      const record = parseNativeQueueRecord(JSON.parse(text));
      if (record.request.commandId !== row.command_id)
        throw Error('input_queue_storage_unavailable');
      records.push(record);
    }
    return records;
  }
  function mcpRows(commandId?: string): NativeStoredMcpRecord[] {
    const result: NativeStoredMcpRecord[] = [];
    for (const row of database()
      .prepare(
        'SELECT command_id,state,hex(CAST(state AS BLOB)) AS state_hex FROM mcp_intents' +
          (commandId === undefined ? ' ORDER BY command_id' : ' WHERE command_id=?'),
      )
      .iterate(...(commandId === undefined ? [] : [commandId]))) {
      if (typeof row.state !== 'string' || typeof row.state_hex !== 'string')
        throw Error('mcp_storage_unavailable');
      const original = Buffer.from(row.state_hex, 'hex');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(original);
      if (
        text !== row.state ||
        Buffer.byteLength(text) !== original.byteLength ||
        original.byteLength > 16777216
      )
        throw Error('mcp_storage_unavailable');
      const value = parseNativeStoredMcpRecord(JSON.parse(text));
      if (value.request.commandId !== row.command_id) throw Error('mcp_storage_unavailable');
      result.push(value);
    }
    return result;
  }
  function beginMcpStored<T extends NativeStoredMcpRecord>(
    value: T,
  ): { created: boolean; value: T } {
    if (value.phase !== 'submitting') throw Error('mcp_intent_conflict');
    return transaction(() => {
      const old = mcpRows(value.request.commandId)[0];
      if (old) {
        if (nativeStoredMcpIdentity(old) !== nativeStoredMcpIdentity(value))
          throw Error('mcp_intent_conflict');
        return { created: false, value: old as T };
      }
      if (Buffer.byteLength(JSON.stringify(value)) > 16777216) throw Error('mcp_capacity_exceeded');
      database()
        .prepare('INSERT INTO mcp_intents VALUES(?,?)')
        .run(value.request.commandId, JSON.stringify(value));
      return { created: true, value };
    });
  }
  function finishMcpStored(
    commandId: string,
    phase: NativeStoredMcpRecord['phase'],
    version: 1 | 2,
  ): NativeStoredMcpRecord {
    return transaction(() => {
      const old = mcpRows(commandId)[0];
      if (!old || old.version !== version) throw Error('mcp_intent_missing');
      const value = finishNativeStoredMcpRecord(old, phase);
      if (Buffer.byteLength(JSON.stringify(value)) > 16777216) throw Error('mcp_capacity_exceeded');
      database()
        .prepare('UPDATE mcp_intents SET state=? WHERE command_id=?')
        .run(JSON.stringify(value), commandId);
      return value;
    });
  }
  function configurationRows(): NativeConfigurationRecord[] {
    const result: NativeConfigurationRecord[] = [];
    let bytes = 0;
    for (const row of database()
      .prepare(
        'SELECT command_id,state,hex(CAST(state AS BLOB)) AS state_hex FROM configuration_intents ORDER BY command_id',
      )
      .iterate()) {
      if (typeof row.state !== 'string' || typeof row.state_hex !== 'string')
        throw Error('configuration_storage_unavailable');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.from(row.state_hex, 'hex'),
      );
      bytes += Buffer.byteLength(text);
      if (text !== row.state || bytes > 16777216 || result.length >= 128)
        throw Error('configuration_storage_unavailable');
      const record = parseConfigurationRecord(JSON.parse(text));
      if (
        record.input.commandId !== row.command_id ||
        !['unknown', 'submitting'].includes(record.state.phase)
      )
        throw Error('configuration_storage_unavailable');
      result.push(record);
    }
    return result;
  }
  function workspaceRemovalRows(): WorkspaceRemovalIntent[] {
    if (Number(database().prepare('PRAGMA user_version').get()!.user_version) < 8) return [];
    const rows: WorkspaceRemovalIntent[] = [];
    let bytes = 0;
    for (const row of database()
      .prepare(
        'SELECT command_id,state,hex(CAST(state AS BLOB)) AS state_hex FROM workspace_removal_intents ORDER BY command_id',
      )
      .iterate()) {
      if (typeof row.state !== 'string' || typeof row.state_hex !== 'string')
        throw Error('workspace_storage_unavailable');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.from(row.state_hex, 'hex'),
      );
      const intent = parseWorkspaceRemovalIntent(JSON.parse(text));
      bytes += Buffer.byteLength(text);
      if (
        text !== row.state ||
        intent.request.commandId !== row.command_id ||
        rows.length >= 128 ||
        bytes > 262144 ||
        rows.some(
          (r) =>
            r.request.expectedStoreId === intent.request.expectedStoreId &&
            r.workspaceId === intent.workspaceId,
        )
      )
        throw Error('workspace_storage_unavailable');
      rows.push(intent);
    }
    return rows;
  }
  function callerRecord(row: Record<string, unknown>): NativeCallerRecord {
    if (typeof row.state !== 'string') throw Error('caller_storage_unavailable');
    const value = validateCallerRecord(JSON.parse(row.state));
    if (
      (value.intent.request.kind === 'extension.invoke' ||
        (value.intent.request.kind === 'input.steer' &&
          value.intent.request.queuedInputCommandId !== undefined)) &&
      Number(database().prepare('PRAGMA user_version').get()!.user_version) < 9
    )
      throw Error('caller_storage_unavailable');
    if (value.intent.request.commandId !== row.command_id)
      throw Error('caller_storage_unavailable');
    return value;
  }
  function caller(commandId: string) {
    const row = database()
      .prepare('SELECT command_id,state FROM caller_intents WHERE command_id=?')
      .get(commandId);
    return row ? callerRecord(row) : undefined;
  }
  function callerRows() {
    const rows: NativeCallerRecord[] = [];
    let bytes = 0;
    for (const row of database()
      .prepare(
        `SELECT command_id,state FROM caller_intents WHERE NOT (${appliedOrdinary}) ORDER BY command_id`,
      )
      .iterate()) {
      if (typeof row.state !== 'string') throw Error('caller_storage_unavailable');
      bytes += Buffer.byteLength(row.state);
      rows.push(callerRecord(row));
    }
    for (const row of database()
      .prepare(`SELECT command_id,state FROM caller_intents WHERE (${appliedOrdinary})
          ORDER BY rowid DESC LIMIT ?`)
      .iterate(Math.max(0, 128 - rows.length))) {
      if (typeof row.state !== 'string') throw Error('caller_storage_unavailable');
      bytes += Buffer.byteLength(row.state);
      if (bytes > 16777216) break;
      rows.push(callerRecord(row));
    }
    return rows;
  }
  function answerRows(query?: NativeAnswerQuery): NativeAnswerRecord[] {
    let where = '',
      params: string[] = [];
    if (query && 'commandId' in query) {
      where = ' WHERE command_id=?';
      params = [query.commandId];
    } else if (query && 'target' in query) {
      where =
        " WHERE json_extract(state,'$.intent.scope.storeId')=? AND json_extract(state,'$.intent.interaction.id')=? AND json_extract(state,'$.intent.interaction.revision')=?";
      params = [query.target.storeId, query.target.interactionId, query.target.revision];
    } else if (query && 'pendingPlanExits' in query) {
      where = " WHERE json_extract(state,'$.planModeExit')='pending'";
    } else if (query && 'observation' in query) {
      where =
        " WHERE (json_extract(state,'$.phase') IS NOT 'accepted' AND (json_extract(state,'$.phase') IS NOT 'failed' OR json_extract(state,'$.verifiedRejection') IS NOT 1)) OR json_extract(state,'$.planModeExit')='pending'";
      if (query.observation.storeId && query.observation.sessionId) {
        where +=
          " OR (json_extract(state,'$.intent.scope.storeId')=? AND json_extract(state,'$.intent.scope.sessionId')=?)";
        params = [query.observation.storeId, query.observation.sessionId];
      }
    }
    const rows: NativeAnswerRecord[] = [];
    for (const raw of database()
      .prepare(
        `SELECT command_id,state,hex(CAST(state AS BLOB)) AS state_hex FROM answer_intents${where} ORDER BY command_id`,
      )
      .iterate(...params)) {
      if (typeof raw.state !== 'string' || typeof raw.state_hex !== 'string')
        throw Error('answer_storage_unavailable');
      const original = Buffer.from(raw.state_hex, 'hex');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(original);
      if (
        text !== raw.state ||
        Buffer.byteLength(text) !== original.length ||
        original.length > 4 * 1048576
      )
        throw Error('answer_storage_unavailable');
      const record = validateAnswerRecord(JSON.parse(text));
      if (record.intent.request.commandId !== raw.command_id)
        throw Error('answer_storage_unavailable');
      rows.push(record);
    }
    assertAnswerRecords(rows);
    return rows;
  }
  function fileRows() {
    const rows: Record<string, unknown>[] = [];
    for (const row of database()
      .prepare(
        'SELECT intent_id,state,hex(CAST(state AS BLOB)) AS state_hex FROM file_recovery_intents ORDER BY intent_id',
      )
      .iterate()) {
      const value = row as Record<string, unknown>;
      if (Buffer.byteLength(fileRecoveryRow(value)) > 16777216)
        throw Error('file_recovery_capacity_exceeded');
      rows.push(value);
    }
    return rows;
  }
  function transaction<T>(action: () => T): T {
    const current = database();
    try {
      current.exec('BEGIN IMMEDIATE');
      const result = action();
      current.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        current.exec('ROLLBACK');
      } catch {}
      throw error;
    }
  }
  const draft = (row: Record<string, unknown>): NativeDraft => {
    const scope = {
      storeId: row.store_id,
      workspaceId: row.workspace_id,
      rootSessionId: row.root_session_id,
    };
    if (
      Object.values(scope).some(
        (value) => typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value),
      ) ||
      !Number.isSafeInteger(row.revision) ||
      Number(row.revision) < 1 ||
      row.id !== identity(scope as DraftScope)
    )
      failure();
    let content: unknown;
    try {
      content = JSON.parse(String(row.content));
    } catch {
      failure();
    }
    let references: readonly ContentReference[] = [];
    let outputFiles: readonly OutputDraftFile[] = [];
    let browserAnnotations: readonly BrowserSavedAnnotation[] = [],
      annotationImageOffset = 0;
    if (content && typeof content === 'object' && !Array.isArray(content)) {
      const envelope = content as Record<string, unknown>;
      if (
        ![
          'annotationImageOffset,browserAnnotations,content,kind',
          'annotationImageOffset,browserAnnotations,content,kind,outputFiles',
          'annotationImageOffset,browserAnnotations,content,kind,references',
          'annotationImageOffset,browserAnnotations,content,kind,outputFiles,references',
        ].includes(Object.keys(envelope).sort().join(',')) ||
        envelope.kind !== 'browser_annotation_draft' ||
        Buffer.byteLength(String(row.content)) > 4 * 1048576
      )
        failure();
      try {
        references = readContentReferences(envelope.references);
        outputFiles = readOutputDraftFiles(envelope.outputFiles, { allowLegacyExcelRanges: true });
        browserAnnotations = readBrowserAnnotations(envelope.browserAnnotations);
        if (typeof envelope.annotationImageOffset !== 'number') failure();
        annotationImageOffset = envelope.annotationImageOffset;
        composeBrowserDraft({
          content: envelope.content as string,
          browserAnnotations,
          annotationImageOffset,
        });
      } catch {
        failure();
      }
      content = envelope.content;
    }
    if (typeof content !== 'string' || Buffer.byteLength(content) > 1048576) failure();
    return {
      id: String(row.id),
      ...(scope as DraftScope),
      revision: Number(row.revision),
      content,
      ...(browserAnnotations.length ? { browserAnnotations, annotationImageOffset } : {}),
      ...(references.length ? { references } : {}),
      ...(outputFiles.length ? { outputFiles } : {}),
    };
  };
  const creation = (row: Record<string, unknown>): NativeCreation => {
    let input: NativeCreation['input'];
    try {
      input = JSON.parse(String(row.input));
    } catch {
      failure();
    }
    if (
      !input ||
      Object.keys(input).sort().join(',') !==
        (input.firstInputCommandId === undefined
          ? 'commandId,expectedStoreId,sessionId,title,workspaceId'
          : 'commandId,expectedStoreId,firstInputCommandId,sessionId,title,workspaceId') ||
      (input.firstInputCommandId !== undefined &&
        (typeof input.firstInputCommandId !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(input.firstInputCommandId) ||
          input.firstInputCommandId === input.commandId)) ||
      [input.commandId, input.expectedStoreId, input.workspaceId, input.sessionId].some(
        (value) => typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value),
      ) ||
      input.commandId !== row.command_id ||
      typeof input.title !== 'string' ||
      Buffer.byteLength(input.title) > 8192 ||
      !['pending', 'unknown', 'created', 'rejected'].includes(String(row.phase)) ||
      (row.code !== null &&
        (typeof row.code !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(row.code)))
    )
      failure();
    return {
      input,
      phase: row.phase as NativeCreation['phase'],
      ...(row.code ? { code: String(row.code) } : {}),
    };
  };
  const readDraft = (scope: DraftScope): NativeDraft => {
    const id = identity(scope),
      row = database().prepare('SELECT * FROM drafts WHERE id=?').get(id);
    return row ? draft(row) : { id, ...scope, revision: 0, content: '' };
  };
  type DraftConsumption = {
    id: string;
    revision: number;
    from: NonNullable<NativeDraft['consumedFrom']>;
  };
  const draftConsumptions = new Map<string, DraftConsumption & { fromSubmit: boolean }>();
  function rememberConsumption(consumed: DraftConsumption | undefined, fromSubmit = false) {
    if (!consumed) return;
    // Publish only after COMMIT. This is a bounded hot-client CAS aid, not durable state.
    draftConsumptions.delete(consumed.id);
    draftConsumptions.set(consumed.id, { ...consumed, fromSubmit });
    if (draftConsumptions.size > 128)
      draftConsumptions.delete(draftConsumptions.keys().next().value!);
  }
  function withConsumption(saved: NativeDraft): NativeDraft {
    const consumed = draftConsumptions.get(saved.id);
    if (!consumed) return saved;
    if (
      saved.revision !== consumed.revision ||
      saved.content !== '' ||
      saved.browserAnnotations?.length
    ) {
      draftConsumptions.delete(saved.id);
      return saved;
    }
    return { ...saved, consumedFrom: { ...consumed.from } };
  }
  function submittedDraft(
    record: NativeCallerRecord,
    saved: NativeDraft,
    withdrawn = false,
  ): boolean {
    const { intent, phase } = record,
      proof = intent.draft;
    return (
      (withdrawn || phase === 'accepted' || phase === 'applied') &&
      !!proof &&
      proof.id === saved.id &&
      proof.revision === String(saved.revision) &&
      intent.scope.storeId === saved.storeId &&
      intent.scope.workspaceId === saved.workspaceId &&
      intent.scope.sessionId === saved.rootSessionId &&
      'content' in intent.request &&
      browserDraftMatches(saved, intent.request.content) &&
      callerTextDigest(browserDraftProofText(saved)) === proof.textDigest &&
      (!saved.browserAnnotations?.length ||
        callerCanonical(proof.browserAnnotations) === callerCanonical(annotationReceiptRefs(saved)))
    );
  }
  // Caller receipt and consumption share one transaction. A later edit owns a new revision.
  function consumeDraft(
    record: NativeCallerRecord,
    withdrawn = false,
  ): DraftConsumption | undefined {
    const proof = record.intent.draft;
    if (!proof || (!withdrawn && !['accepted', 'applied'].includes(record.phase))) return;
    const row = database().prepare('SELECT * FROM drafts WHERE id=?').get(proof.id);
    if (!row) return;
    const saved = draft(row);
    const exact = submittedDraft(record, saved, withdrawn);
    const refs = proof.browserAnnotations;
    const partial =
      !exact &&
      refs?.length &&
      saved.revision > Number(proof.revision) &&
      record.intent.scope.storeId === saved.storeId &&
      record.intent.scope.workspaceId === saved.workspaceId &&
      record.intent.scope.sessionId === saved.rootSessionId;
    const remaining = partial
      ? (saved.browserAnnotations ?? []).filter(
          (note) =>
            !refs.some(
              (ref) =>
                ref.id === note.id &&
                ref.version === note.version &&
                ref.imageHash === note.imageHash,
            ),
        )
      : [];
    if (!exact && (!partial || remaining.length === (saved.browserAnnotations?.length ?? 0)))
      return;
    if (
      !saved.references?.length &&
      !saved.content &&
      !saved.browserAnnotations?.length &&
      !saved.outputFiles?.length
    )
      return;
    if (!Number.isSafeInteger(saved.revision + 1)) throw Error('draft_revision_conflict');
    const result = database()
      .prepare('UPDATE drafts SET revision=?,content=? WHERE id=? AND revision=?')
      .run(
        saved.revision + 1,
        encodeDraft(
          exact ? '' : saved.content,
          remaining,
          saved.annotationImageOffset,
          exact ? [] : saved.outputFiles,
          exact ? [] : saved.references,
        ),
        saved.id,
        saved.revision,
      );
    if (Number(result.changes) !== 1) throw Error('draft_revision_conflict');
    if (!exact) return;
    return {
      id: saved.id,
      revision: saved.revision + 1,
      from: { commandId: record.intent.request.commandId, revision: saved.revision },
    };
  }
  const read = (scope: DraftScope): NativeDraft => {
    const saved = readDraft(scope);
    if (!saved.references?.length && !saved.content && !saved.browserAnnotations?.length)
      return withConsumption(saved);
    // Older clients kept accepted input as a saved draft. Reconcile only its exact proof;
    // opening history performs no command lookup, retry or new submission.
    const accepted = [
      ...database()
        .prepare(`SELECT command_id,state FROM caller_intents
        WHERE CASE WHEN json_valid(state) THEN json_extract(state,'$.intent.draft.id')=?
          AND json_extract(state,'$.intent.draft.revision')=?
          AND json_extract(state,'$.phase') IN ('accepted','applied') ELSE 0 END`)
        .iterate(saved.id, String(saved.revision)),
    ]
      .map(callerRecord)
      .find((record) => submittedDraft(record, saved));
    if (!accepted) return withConsumption(saved);
    let consumed: DraftConsumption | undefined;
    const result = transaction(() => {
      consumed = consumeDraft(accepted);
      return readDraft(scope);
    });
    rememberConsumption(consumed);
    return withConsumption(result);
  };
  function ensureAttachmentSchema() {
    const version = Number(database().prepare('PRAGMA user_version').get()!.user_version);
    if (version >= 13) return;
    if (version < 8)
      database().exec(
        'CREATE TABLE workspace_removal_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)',
      );
    if (version < 10) for (const schema of scheduledTaskSchemas) database().exec(schema);
    if (version < 11)
      database().exec(
        'CREATE TABLE input_queue_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)',
      );
    if (version < 12)
      database().exec(
        'CREATE TABLE session_read_turns(store_id TEXT NOT NULL,session_id TEXT NOT NULL,run_id TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(store_id,session_id))',
      );
    for (const schema of pendingAttachmentSchemas) database().exec(schema);
    database().exec('PRAGMA user_version=13');
  }
  const attachments = createPendingAttachments(database, transaction, ensureAttachmentSchema);
  function removeCaller(commandId: string) {
    attachments.clearCommand(commandId);
    database().prepare('DELETE FROM caller_intents WHERE command_id=?').run(commandId);
  }
  function removeSupersededStarts() {
    const current = database();
    if (current.prepare('SELECT 1 FROM caller_intents WHERE NOT json_valid(state) LIMIT 1').get())
      return;
    const candidates = current
      .prepare(`
      SELECT old.command_id, old.state FROM caller_intents AS old
      WHERE NOT (${appliedOrdinary})
        AND json_extract(old.state, '$.phase') = 'rejected'
        AND json_extract(old.state, '$.intent.request.kind') = 'run.start'
        AND NOT EXISTS (SELECT 1 FROM creations WHERE command_id = old.command_id)
        AND EXISTS (
          SELECT 1 FROM caller_intents AS later
          WHERE later.rowid > old.rowid
            AND json_extract(later.state, '$.phase') = 'applied'
            AND json_extract(later.state, '$.intent.request.kind') = 'run.start'
            AND json_extract(later.state, '$.intent.scope.storeId') = json_extract(old.state, '$.intent.scope.storeId')
            AND json_extract(later.state, '$.intent.scope.workspaceId') = json_extract(old.state, '$.intent.scope.workspaceId')
            AND json_extract(later.state, '$.intent.scope.sessionId') = json_extract(old.state, '$.intent.scope.sessionId')
            AND json_extract(later.state, '$.intent.subjectId') = json_extract(old.state, '$.intent.subjectId')
        )
    `)
      .all();
    const worktreeStart =
      Number(current.prepare('PRAGMA user_version').get()!.user_version) >= 14
        ? current.prepare('SELECT 1 FROM worktree_starts WHERE command_id=?')
        : undefined;
    for (const row of candidates) {
      const commandId = callerRecord(row).intent.request.commandId;
      if (!worktreeStart?.get(commandId) && !attachments.recoveryItems(commandId))
        removeCaller(commandId);
    }
  }
  function reclaimSupersededStarts() {
    try {
      transaction(removeSupersededStarts);
    } catch {
      // Keep the original records if local maintenance cannot finish.
    }
  }
  if (db) reclaimSupersededStarts();
  function ensureWorktreeTables() {
    ensureAttachmentSchema();
    if (Number(database().prepare('PRAGMA user_version').get()!.user_version) < 14) {
      for (const schema of worktreeStartSchemas) database().exec(schema);
      database().exec('PRAGMA user_version=14');
    }
  }
  const port: PrivateData = {
    referenceSpan(store, subject, session, command, content) {
      if (
        !content.includes('<reference ') ||
        Number(database().prepare('PRAGMA user_version').get()!.user_version) < 15
      )
        return;
      const row = database()
        .prepare('SELECT start,end FROM reference_spans WHERE identity=?')
        .get(referenceIdentity(store, subject, session, command, content));
      if (
        row &&
        typeof row.start === 'number' &&
        typeof row.end === 'number' &&
        row.start >= 0 &&
        row.end <= content.length &&
        row.end > row.start
      )
        return [row.start, row.end];
      return undefined;
    },
    browserResults: browserResults(join(profilePath, 'desktop-private')),
    attachments,
    worktreeStarts() {
      if (Number(database().prepare('PRAGMA user_version').get()!.user_version) < 14) return [];
      return database()
        .prepare('SELECT command_id,state FROM worktree_starts ORDER BY rowid')
        .all()
        .map((row) => {
          const value: StoredNativeWorktreeStart = JSON.parse(String(row.state));
          if (
            value?.request?.method !== 'conversation.send' ||
            !value.request.worktree ||
            value.request.intent?.kind !== 'run.start' ||
            value.request.intent.commandId !== row.command_id ||
            value.request.intent.expectedStoreId !== value.draft?.storeId ||
            value.request.creation?.sessionId !== value.draft.rootSessionId ||
            value.request.creation.workspaceId !== value.draft.workspaceId ||
            (value.prepared && value.prepared.commandId !== row.command_id) ||
            (value.continuation?.prepared &&
              value.continuation.prepared.commandId !== value.continuation.commandId)
          )
            failure();
          return value;
        });
    },
    saveWorktreeStart(value) {
      return transaction(() => {
        ensureWorktreeTables();
        const table = database();
        table
          .prepare(`DELETE FROM worktree_starts WHERE command_id IN (
          SELECT command_id FROM worktree_starts WHERE json_extract(state,'$.settled')=1
          AND (coalesce(json_extract(state,'$.cancel'),0)=0 OR json_extract(state,'$.cancelSent')=1 OR json_extract(state,'$.terminal') IS NOT NULL)
          AND (json_extract(state,'$.terminal') IS NULL OR json_extract(state,'$.fileImportsReleased')=1
            OR coalesce(json_array_length(state,'$.request.fileIds'),0)=0)
          ORDER BY rowid DESC LIMIT -1 OFFSET 63)`)
          .run();
        const commandId = value.request.intent.commandId;
        const previous = table
          .prepare('SELECT state FROM worktree_starts WHERE command_id=?')
          .get(commandId);
        let frozenAttachmentItems: StoredNativeWorktreeStart['frozenAttachmentItems'];
        if (previous) {
          const original: StoredNativeWorktreeStart = JSON.parse(String(previous.state));
          if (
            callerCanonical(original.request) !== callerCanonical(value.request) ||
            callerCanonical(original.draft) !== callerCanonical(value.draft) ||
            (original.prepared &&
              callerCanonical(original.prepared) !== callerCanonical(value.prepared))
          )
            throw Error('caller_intent_conflict');
          frozenAttachmentItems = original.frozenAttachmentItems;
        } else {
          if (
            Number(table.prepare('SELECT count(*) AS count FROM worktree_starts').get()!.count) >=
            128
          )
            throw Error('conversation_submission_pending');
          const { request } = value;
          if (request.attachmentRevision !== undefined) {
            frozenAttachmentItems = attachments.freezeWorktree(
              commandId,
              {
                storeId: request.creation.expectedStoreId,
                workspaceId: request.creation.workspaceId,
                rootSessionId: request.attachmentSessionId ?? 'new-conversation',
              },
              request.attachmentRevision,
              request.imageIds ?? [],
              request.fileIds ?? [],
              request.intent.files ?? [],
            );
          }
        }
        if (value.settled) {
          table.prepare('DELETE FROM worktree_attachment_chunks WHERE draft_id=?').run(commandId);
          if (value.terminal) attachments.clearCommand(commandId);
        }
        const saved = { ...value, frozenAttachmentItems };
        table
          .prepare(`INSERT INTO worktree_starts VALUES (?,?)
          ON CONFLICT(command_id) DO UPDATE SET state=excluded.state`)
          .run(commandId, JSON.stringify(saved));
        return saved;
      });
    },
    officeEditorStorage() {
      database();
      return process.platform === 'win32' ? windowsOfficeStorage(access) : undefined;
    },
    officeEditorRoot() {
      database();
      return join(realpathSync(profilePath), 'desktop-private', 'office-editor');
    },
    readTurns(storeId) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(storeId)) throw Error('turn_read_storage_unavailable');
      if (Number(database().prepare('PRAGMA user_version').get()!.user_version) < 12) return [];
      return database()
        .prepare('SELECT session_id,run_id,status FROM session_read_turns WHERE store_id=?')
        .all(storeId)
        .map((row) => {
          if (
            typeof row.session_id !== 'string' ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(row.session_id) ||
            typeof row.run_id !== 'string' ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(row.run_id) ||
            !['completed', 'failed', 'cancelled', 'interrupted'].includes(String(row.status))
          )
            throw Error('turn_read_storage_unavailable');
          return [row.session_id, JSON.stringify([row.run_id, row.status])];
        });
    },
    markTurnRead(input) {
      if (
        [input.expectedStoreId, input.sessionId, input.runId].some(
          (value) => typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value),
        ) ||
        !['completed', 'failed', 'cancelled', 'interrupted'].includes(input.status)
      )
        throw Error('turn_read_storage_unavailable');
      transaction(() => {
        const version = Number(database().prepare('PRAGMA user_version').get()!.user_version);
        if (version < 12) {
          if (version < 8)
            database().exec(
              'CREATE TABLE workspace_removal_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)',
            );
          if (version < 10) for (const schema of scheduledTaskSchemas) database().exec(schema);
          if (version < 11)
            database().exec(
              'CREATE TABLE input_queue_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)',
            );
          database().exec(
            'CREATE TABLE session_read_turns(store_id TEXT NOT NULL,session_id TEXT NOT NULL,run_id TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(store_id,session_id)); PRAGMA user_version=12;',
          );
        }
        database()
          .prepare(
            'INSERT INTO session_read_turns VALUES(?,?,?,?) ON CONFLICT(store_id,session_id) DO UPDATE SET run_id=excluded.run_id,status=excluded.status',
          )
          .run(input.expectedStoreId, input.sessionId, input.runId, input.status);
      });
    },
    ...createScheduledTaskData(database),
    workspaceRemovals: workspaceRemovalRows,
    saveWorkspaceRemoval(input) {
      const intent = parseWorkspaceRemovalIntent(input);
      transaction(() => {
        const rows = workspaceRemovalRows();
        const prior = rows.find((r) => r.request.commandId === intent.request.commandId);
        if (
          prior &&
          JSON.stringify({ ...prior, phase: 'unknown' }) !==
            JSON.stringify({ ...intent, phase: 'unknown' })
        )
          throw Error('workspace_storage_unavailable');
        if (
          !prior &&
          rows.some(
            (r) =>
              r.request.expectedStoreId === intent.request.expectedStoreId &&
              r.workspaceId === intent.workspaceId,
          )
        )
          throw Error('workspace_removal_pending');
        if (
          (!prior && rows.length >= 128) ||
          rows
            .filter((r) => r !== prior)
            .reduce(
              (n, r) => n + Buffer.byteLength(JSON.stringify(r)),
              Buffer.byteLength(JSON.stringify(intent)),
            ) > 262144
        )
          throw Error('workspace_storage_unavailable');
        if (Number(database().prepare('PRAGMA user_version').get()!.user_version) < 8)
          database().exec(
            'CREATE TABLE workspace_removal_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL); PRAGMA user_version=8;',
          );
        database()
          .prepare(
            'INSERT INTO workspace_removal_intents VALUES(?,?) ON CONFLICT(command_id) DO UPDATE SET state=excluded.state',
          )
          .run(intent.request.commandId, JSON.stringify(intent));
      });
    },
    clearWorkspaceRemoval(commandId) {
      transaction(() => {
        if (!workspaceRemovalRows().some((r) => r.request.commandId === commandId))
          throw Error('workspace_storage_unavailable');
        database()
          .prepare('DELETE FROM workspace_removal_intents WHERE command_id=?')
          .run(commandId);
      });
    },
    configurations: configurationRows,
    saveConfiguration(input) {
      const record = parseConfigurationRecord(input);
      transaction(() => {
        const rows = configurationRows();
        const existing = rows.find((row) => row.input.commandId === record.input.commandId);
        if (
          existing &&
          (existing.kind !== record.kind ||
            (existing.kind === 'provider' &&
              record.kind === 'provider' &&
              JSON.stringify(existing.detachModelIds) !== JSON.stringify(record.detachModelIds)) ||
            JSON.stringify(existing.input) !== JSON.stringify(record.input))
        )
          throw Error('configuration_storage_unavailable');
        if (['applied', 'failed'].includes(record.state.phase)) {
          if (!existing) throw Error('configuration_storage_unavailable');
          database()
            .prepare('DELETE FROM configuration_intents WHERE command_id=?')
            .run(record.input.commandId);
          return;
        }
        const text = JSON.stringify(record);
        if (
          (!existing && rows.length >= 128) ||
          Buffer.byteLength(text) +
            rows.reduce(
              (total, row) =>
                total +
                (row.input.commandId === record.input.commandId
                  ? 0
                  : Buffer.byteLength(JSON.stringify(row))),
              0,
            ) >
            16777216
        )
          throw Error('configuration_storage_unavailable');
        database()
          .prepare(
            'INSERT INTO configuration_intents VALUES(?,?) ON CONFLICT(command_id) DO UPDATE SET state=excluded.state',
          )
          .run(record.input.commandId, text);
      });
    },
    modelRoute(storeId, sessionId) {
      const row = database()
        .prepare('SELECT model_id FROM model_routes WHERE store_id=? AND session_id=?')
        .get(storeId, sessionId);
      if (!row) return undefined;
      if (typeof row.model_id !== 'string' || !/^[A-Za-z0-9_.:/-]{1,128}$/.test(row.model_id))
        throw Error('configuration_storage_unavailable');
      return row.model_id;
    },
    rememberModelRoute(storeId, sessionId, modelId) {
      if (
        [storeId, sessionId].some((value) => !/^[A-Za-z0-9_-]{1,128}$/.test(value)) ||
        !/^[A-Za-z0-9_.:/-]{1,128}$/.test(modelId)
      )
        throw Error('configuration_storage_unavailable');
      database()
        .prepare(
          'INSERT INTO model_routes VALUES(?,?,?) ON CONFLICT(store_id,session_id) DO UPDATE SET model_id=excluded.model_id',
        )
        .run(storeId, sessionId, modelId);
    },
    read,
    inputQueueRecords: inputQueueRows,
    saveInputQueueRecord(raw) {
      const record = parseNativeQueueRecord(raw);
      transaction(() => {
        const rows = inputQueueRows();
        const old = rows.find((row) => row.request.commandId === record.request.commandId);
        if (old) assertQueueRecordTransition(old, record);
        else if (record.phase !== 'submitting') throw Error('input_queue_intent_conflict');
        const removable = rows.filter(
          (row) =>
            row.phase === 'rejected' ||
            (row.phase === 'applied' && (row.operation !== 'edit' || row.delivered)),
        );
        const remove = old ? [] : removable.slice(0, Math.max(0, removable.length - 31));
        const kept = rows.filter((row) => !remove.includes(row) && row !== old);
        if (
          kept.length >= 128 ||
          kept.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)), 0) +
            Buffer.byteLength(JSON.stringify(record)) >
            16777216
        )
          throw Error('input_queue_capacity_exceeded');
        const version = Number(database().prepare('PRAGMA user_version').get()!.user_version);
        if (version < 11) {
          if (version < 8)
            database().exec(
              'CREATE TABLE workspace_removal_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)',
            );
          if (version < 10) for (const schema of scheduledTaskSchemas) database().exec(schema);
          database().exec(
            'CREATE TABLE input_queue_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL); PRAGMA user_version=11;',
          );
        }
        for (const row of remove)
          database()
            .prepare('DELETE FROM input_queue_intents WHERE command_id=?')
            .run(row.request.commandId);
        database()
          .prepare(
            'INSERT INTO input_queue_intents VALUES(?,?) ON CONFLICT(command_id) DO UPDATE SET state=excluded.state',
          )
          .run(record.request.commandId, JSON.stringify(record));
      });
    },
    confirmedDraftConsumption(scope, id, commandId, revision) {
      const proof = draftConsumptions.get(id);
      if (
        !proof?.fromSubmit ||
        proof.from.commandId !== commandId ||
        String(proof.from.revision) !== revision
      )
        return;
      try {
        const saved = readDraft(scope);
        if (
          saved.id === id &&
          saved.revision === proof.revision &&
          saved.revision === proof.from.revision + 1 &&
          saved.content === '' &&
          !saved.browserAnnotations?.length &&
          !saved.references?.length &&
          !saved.outputFiles?.length
        )
          return saved.revision;
      } catch {
        // Losing an optional optimization must not overwrite the submit outcome.
      }
      return undefined;
    },
    consumePreparation(revision, target, commandId) {
      let consumed: DraftConsumption | undefined;
      transaction(() => {
        const scope = {
          storeId: target.storeId,
          workspaceId: 'new-conversation',
          rootSessionId: 'new-conversation',
        };
        if (target.rootSessionId === scope.rootSessionId)
          throw Error('draft_association_unavailable');
        const retained = readDraft({
          storeId: target.storeId,
          workspaceId: target.workspaceId,
          rootSessionId: target.rootSessionId,
        });
        if (
          retained.id !== target.id ||
          retained.revision !== target.revision ||
          retained.content !== target.content ||
          retained.browserAnnotations?.length ||
          retained.references?.length ||
          retained.outputFiles?.length
        ) {
          // The applied receipt may already have consumed the target copy.
          const receipt = caller(commandId);
          if (!receipt || receipt.phase !== 'applied' || !submittedDraft(receipt, target))
            throw Error('draft_revision_conflict');
        }
        const source = readDraft(scope);
        // Creation owns only the exact preparation. Later edits remain in their own revision.
        if (source.revision !== revision) return;
        if (
          source.content !== target.content ||
          source.browserAnnotations?.length ||
          source.references?.length ||
          source.outputFiles?.length
        )
          throw Error('draft_content_mismatch');
        if (!Number.isSafeInteger(revision + 1)) throw Error('draft_revision_conflict');
        const changed = database()
          .prepare('UPDATE drafts SET revision=?,content=? WHERE id=? AND revision=?')
          .run(revision + 1, encodeDraft(''), source.id, revision);
        if (Number(changed.changes) !== 1) throw Error('draft_revision_conflict');
        consumed = { id: source.id, revision: revision + 1, from: { commandId, revision } };
      });
      rememberConsumption(consumed);
    },
    save(
      scope,
      revision,
      content,
      browserAnnotations,
      annotationImageOffset,
      outputFiles,
      references,
    ) {
      if (Buffer.byteLength(content) > 1048576) throw Error('draft_capacity_exceeded');
      const result = transaction(() => {
        const previous = readDraft(scope);
        if (previous.references?.length && references === undefined)
          throw Error('content_references_required');
        if (previous.outputFiles?.length && outputFiles === undefined)
          throw Error('output_draft_required');
        readOutputDraftFiles(outputFiles, { allowLegacyExcelRanges: true });
        if (previous.browserAnnotations?.length && browserAnnotations === undefined)
          throw Error('browser_annotation_draft_required');
        if (previous.revision !== revision) throw Error('draft_revision_conflict');
        if (!Number.isSafeInteger(revision + 1)) throw Error('draft_revision_conflict');
        database()
          .prepare(
            'INSERT INTO drafts VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,content=excluded.content',
          )
          .run(
            previous.id,
            scope.storeId,
            scope.workspaceId,
            scope.rootSessionId,
            revision + 1,
            encodeDraft(
              content,
              browserAnnotations,
              annotationImageOffset,
              outputFiles,
              references,
            ),
          );
        const {
          browserAnnotations: _notes,
          annotationImageOffset: _offset,
          references: _references,
          outputFiles: _files,
          ...base
        } = previous;
        return {
          ...base,
          content,
          ...(references?.length ? { references: structuredClone(references) } : {}),
          ...(outputFiles?.length ? { outputFiles: structuredClone(outputFiles) } : {}),
          ...(browserAnnotations?.length
            ? {
                browserAnnotations: structuredClone(browserAnnotations),
                annotationImageOffset: annotationImageOffset ?? 0,
              }
            : {}),
          revision: revision + 1,
        };
      });
      draftConsumptions.delete(result.id);
      return result;
    },
    list(after = '') {
      const rows = database()
        .prepare(
          'SELECT id,store_id,workspace_id,root_session_id,revision,\'""\' AS content FROM drafts WHERE id>? ORDER BY id LIMIT 101',
        )
        .all(after);
      return {
        drafts: rows.slice(0, 100).map((row) => {
          const { content: _content, ...summary } = draft(row);
          return summary;
        }),
        nextId: rows.length > 100 ? String(rows[99]!.id) : null,
      };
    },
    readId(id) {
      const row = database().prepare('SELECT * FROM drafts WHERE id=?').get(id);
      if (!row) throw Error('draft_not_found');
      return draft(row);
    },
    creations() {
      return database()
        .prepare("SELECT * FROM creations WHERE phase IN ('pending','unknown') ORDER BY command_id")
        .all()
        .map(creation);
    },
    creation(commandId) {
      const row = database().prepare('SELECT * FROM creations WHERE command_id=?').get(commandId);
      return row ? creation(row) : undefined;
    },
    begin(input) {
      return transaction(() => {
        const row = database()
          .prepare('SELECT * FROM creations WHERE command_id=?')
          .get(input.commandId);
        if (row) {
          const value = creation(row);
          if (JSON.stringify(value.input) !== JSON.stringify(input))
            throw Error('creation_intent_conflict');
          return { created: false, value };
        }
        database()
          .prepare('INSERT INTO creations VALUES(?,?,?,NULL)')
          .run(input.commandId, JSON.stringify(input), 'pending');
        return { created: true, value: { input, phase: 'pending' } };
      });
    },
    finish(commandId, phase, code) {
      return transaction(() => {
        const row = database().prepare('SELECT * FROM creations WHERE command_id=?').get(commandId);
        if (!row) throw Error('creation_intent_missing');
        const value = creation(row);
        if (value.phase === 'created' || value.phase === 'rejected') return value;
        database()
          .prepare('UPDATE creations SET phase=?,code=? WHERE command_id=?')
          .run(phase, code ?? null, commandId);
        return { input: value.input, phase, ...(code ? { code } : {}) };
      });
    },
    recoveries() {
      const unresolved: NativeRecoveryIntent[] = [];
      for (const row of database()
        .prepare('SELECT command_id,state FROM recovery_intents ORDER BY command_id')
        .iterate()) {
        const value = validateRecoveryIntent(JSON.parse(String(row.state)));
        if (value.commandId !== row.command_id) throw Error('recovery_storage_unavailable');
        if (recoveryPending(value)) {
          unresolved.push(value);
          if (unresolved.length > 128) throw Error('recovery_capacity_exceeded');
        }
      }
      return unresolved;
    },
    beginRecovery(input) {
      const value = validateRecoveryIntent(input);
      if (value.phase !== 'submitting') throw Error('recovery_intent_conflict');
      return transaction(() => {
        const row = database()
          .prepare('SELECT state FROM recovery_intents WHERE command_id=?')
          .get(value.commandId);
        if (row) {
          const original = validateRecoveryIntent(JSON.parse(String(row.state)));
          if (
            [
              'observationId',
              'storeId',
              'sessionId',
              'kind',
              'targetId',
              'originalCommandId',
              'commandId',
            ].some(
              (key) =>
                original[key as keyof NativeRecoveryIntent] !==
                value[key as keyof NativeRecoveryIntent],
            )
          )
            throw Error('recovery_intent_conflict');
          return { created: false, value: original };
        }
        const pending = database()
          .prepare(
            "SELECT state FROM recovery_intents WHERE json_extract(state,'$.phase') IN ('submitting','accepted','outcome_unknown')",
          )
          .all();
        if (pending.length >= 128) throw Error('recovery_capacity_exceeded');
        for (const row of pending) {
          const old = validateRecoveryIntent(JSON.parse(String(row.state)));
          if (
            old.storeId === value.storeId &&
            old.sessionId === value.sessionId &&
            recoveryPending(old)
          )
            throw Error('recovery_intent_pending');
        }
        database()
          .prepare('INSERT INTO recovery_intents VALUES(?,?)')
          .run(value.commandId, JSON.stringify(value));
        return { created: true, value };
      });
    },
    finishRecovery(commandId, phase, error) {
      return transaction(() => {
        const row = database()
          .prepare('SELECT state FROM recovery_intents WHERE command_id=?')
          .get(commandId);
        if (!row) throw Error('recovery_intent_missing');
        const original = validateRecoveryIntent(JSON.parse(String(row.state)));
        if (!recoveryPending(original)) return original;
        const { error: previousError, ...identity } = original;
        const value = validateRecoveryIntent({ ...identity, phase, ...(error ? { error } : {}) });
        database()
          .prepare('UPDATE recovery_intents SET state=? WHERE command_id=?')
          .run(JSON.stringify(value), commandId);
        return value;
      });
    },
    answers(query) {
      return answerRows(query);
    },
    beginAnswer(input) {
      const value = validateAnswerRecord(input);
      if (value.phase !== 'submitting') throw Error('answer_intent_conflict');
      return transaction(() => {
        const { intent } = value;
        const old = answerRows({ commandId: intent.request.commandId })[0];
        if (old) {
          if (answerIntentIdentity(old) !== answerIntentIdentity(value))
            throw Error('answer_intent_conflict');
          return { created: false, value: old };
        }
        // Exact target uniqueness remains transactionally checked, independent
        // of unrelated historical records or any cumulative lifetime quota.
        const sameTarget = answerRows({
          target: {
            storeId: intent.scope.storeId,
            interactionId: intent.interaction.id,
            revision: intent.interaction.revision,
          },
        });
        if (sameTarget.length) throw Error('answer_intent_conflict');
        database()
          .prepare('INSERT INTO answer_intents VALUES(?,?)')
          .run(intent.request.commandId, JSON.stringify(value));
        return { created: true, value };
      });
    },
    finishAnswer(commandId, phase, verifiedRejection, planModeExit, compactVerified) {
      return transaction(() => {
        const old = answerRows({ commandId })[0];
        if (!old) throw Error('answer_intent_missing');
        const value = advanceAnswerRecord(
          old,
          phase,
          verifiedRejection,
          planModeExit,
          compactVerified,
        );
        database()
          .prepare('UPDATE answer_intents SET state=? WHERE command_id=?')
          .run(JSON.stringify(value), commandId);
        return value;
      });
    },
    callers() {
      return callerRows();
    },
    caller,
    mcps() {
      return mcpRows().filter((row): row is NativeMcpRecord => row.version === 1);
    },
    userMcps() {
      return mcpRows().filter((row): row is NativeUserMcpRecord => row.version === 2);
    },
    beginMcp(input) {
      return beginMcpStored(parseNativeMcpRecord(input));
    },
    beginUserMcp(input) {
      return beginMcpStored(parseNativeUserMcpRecord(input));
    },
    finishMcp(commandId, phase) {
      return finishMcpStored(commandId, phase, 1) as NativeMcpRecord;
    },
    finishUserMcp(commandId, phase) {
      return finishMcpStored(commandId, phase, 2) as NativeUserMcpRecord;
    },
    clearMcp(commandId) {
      transaction(() => {
        const old = mcpRows(commandId)[0];
        if (!old || !['completed', 'failed', 'cancelled'].includes(old.phase))
          throw Error('mcp_clear_unconfirmed');
        database().prepare('DELETE FROM mcp_intents WHERE command_id=?').run(commandId);
      });
    },
    beginCaller(input) {
      const value = validateCallerRecord(input);
      if (value.phase !== 'submitting') throw Error('caller_intent_conflict');
      return transaction(() => {
        const old = caller(value.intent.request.commandId);
        if (old) {
          if (callerCanonical(old.intent) !== callerCanonical(value.intent))
            throw Error('caller_intent_conflict');
          return { created: false, value: old };
        }
        if (
          database()
            .prepare('SELECT 1 FROM caller_intents WHERE NOT json_valid(state) LIMIT 1')
            .get()
        )
          throw Error('draft_storage_unavailable');
        if (
          (value.intent.request.kind === 'extension.invoke' ||
            (value.intent.request.kind === 'input.steer' &&
              value.intent.request.queuedInputCommandId !== undefined)) &&
          Number(database().prepare('PRAGMA user_version').get()!.user_version) < 9
        ) {
          if (Number(database().prepare('PRAGMA user_version').get()!.user_version) < 8)
            database().exec(
              'CREATE TABLE workspace_removal_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL);',
            );
          database().exec('PRAGMA user_version=9;');
        }
        database()
          .prepare('INSERT INTO caller_intents VALUES(?,?)')
          .run(value.intent.request.commandId, JSON.stringify(value));
        return { created: true, value };
      });
    },
    finishCaller(commandId, phase, withdrawn) {
      let consumed: DraftConsumption | undefined;
      const result = transaction(() => {
        const old = caller(commandId);
        if (!old) throw Error('caller_intent_missing');
        const original = commandId.startsWith(worktreeContinuationPrefix)
          ? port
              .worktreeStarts?.()
              .find(
                ({ continuation, request }) =>
                  continuation?.commandId === commandId &&
                  request.creation.expectedStoreId === old.intent.scope.storeId &&
                  request.creation.sessionId === old.intent.scope.sessionId &&
                  request.creation.workspaceId === old.intent.scope.workspaceId,
              )?.request.intent.commandId
          : undefined;
        let value = old;
        if (!['applied', 'rejected'].includes(old.phase)) {
          value = validateCallerRecord({ ...old, phase });
          database()
            .prepare('UPDATE caller_intents SET state=? WHERE command_id=?')
            .run(JSON.stringify(value), commandId);
        }
        if (!original || value.phase === 'applied') {
          const { referenceSpan, request, scope, subjectId } = value.intent;
          if (
            referenceSpan &&
            !withdrawn &&
            ['accepted', 'applied'].includes(value.phase) &&
            'content' in request
          ) {
            ensureWorktreeTables();
            if (Number(database().prepare('PRAGMA user_version').get()!.user_version) < 15) {
              database().exec(referenceSchema);
              database().exec('PRAGMA user_version=15');
            }
            database()
              .prepare('INSERT OR IGNORE INTO reference_spans VALUES(?,?,?)')
              .run(
                referenceIdentity(
                  scope.storeId,
                  subjectId,
                  scope.sessionId,
                  request.commandId,
                  request.content,
                ),
                ...referenceSpan,
              );
          }
          consumed = consumeDraft(value, withdrawn);
          attachments.consume(value, withdrawn, original);
        }
        return value;
      });
      rememberConsumption(consumed, true);
      if (result.phase === 'applied' && result.intent.request.kind === 'run.start')
        reclaimSupersededStarts();
      return result;
    },
    clearCaller(commandId) {
      transaction(() => {
        const old = caller(commandId);
        if (!old || !['applied', 'rejected'].includes(old.phase))
          throw Error('caller_clear_unconfirmed');
        removeCaller(commandId);
      });
    },
    async fileRecoveries() {
      const rows = fileRows();
      const values = await Promise.all(rows.map(parseFileRecoveryRow));
      assertFileRecoveryCommands(values);
      // Digest work owns no SQL transaction. Close/release during await denies this read.
      database();
      return values;
    },
    async prepareFileRecovery(input) {
      const value = await parseFileRecoveryIntent(input);
      if (
        (value.code?.phase !== undefined && value.code.phase !== 'not_started') ||
        (value.fork?.phase !== undefined && value.fork.phase !== 'not_started')
      )
        throw Error('file_recovery_intent_conflict');
      const rows = fileRows(),
        validated = await Promise.all(rows.map(parseFileRecoveryRow));
      assertFileRecoveryCommands(validated);
      return transaction(() => {
        const current = fileRows();
        if (JSON.stringify(current) !== JSON.stringify(rows))
          throw Error('file_recovery_intent_conflict');
        const id = fileRecoveryIntentId(value),
          old = validated.find((item) => fileRecoveryIntentId(item) === id);
        if (old) {
          if (canonicalFileRecoveryIntent(old) !== canonicalFileRecoveryIntent(value))
            throw Error('file_recovery_intent_conflict');
          return { created: false, value: old };
        }
        assertFileRecoveryCommands([...validated, value]);
        const state = JSON.stringify(value);
        if (Buffer.byteLength(state) > 16777216) throw Error('file_recovery_capacity_exceeded');
        database().prepare('INSERT INTO file_recovery_intents VALUES(?,?)').run(id, state);
        return { created: true, value };
      });
    },
    async updateFileRecovery(input, expected) {
      const value = await parseFileRecoveryIntent(input),
        previous = await parseFileRecoveryIntent(expected);
      assertFileRecoveryTransition(previous, value);
      const id = fileRecoveryIntentId(value),
        rows = fileRows(),
        validated = await Promise.all(rows.map(parseFileRecoveryRow));
      assertFileRecoveryCommands(validated);
      const original = validated.find((item) => fileRecoveryIntentId(item) === id),
        originalRow = rows.find((row) => row.intent_id === id);
      if (!original || !originalRow) throw Error('file_recovery_intent_missing');
      if (
        canonicalFileRecoveryIntent(original) !== canonicalFileRecoveryIntent(previous) ||
        original.code?.phase !== previous.code?.phase ||
        original.fork?.phase !== previous.fork?.phase
      )
        throw Error('file_recovery_phase_conflict');
      return transaction(() => {
        // database() proves the same attached Profile lease is still live; it cannot be closed externally while attached.
        const current = fileRows(),
          found = current.find((row) => row.intent_id === id);
        if (!found || fileRecoveryRow(found) !== fileRecoveryRow(originalRow))
          throw Error('file_recovery_phase_conflict');
        const state = JSON.stringify(value);
        if (Buffer.byteLength(state) > 16777216) throw Error('file_recovery_capacity_exceeded');
        database()
          .prepare('UPDATE file_recovery_intents SET state=? WHERE intent_id=?')
          .run(state, id);
        return value;
      });
    },
    close() {
      db?.close();
      db = undefined;
      releaseAccess();
    },
  };
  const localCodes = new Set([
    'scheduled_task_invalid',
    'scheduled_task_not_found',
    'scheduled_task_run_not_found',
    'scheduled_task_capacity_exceeded',
    'scheduled_task_active',
    'scheduled_task_store_changed',
    'mcp_storage_unavailable',
    'mcp_capacity_exceeded',
    'mcp_intent_conflict',
    'mcp_intent_missing',
    'mcp_clear_unconfirmed',
    'configuration_storage_unavailable',
    'file_recovery_intent_invalid',
    'file_recovery_storage_unavailable',
    'file_recovery_capacity_exceeded',
    'file_recovery_intent_conflict',
    'file_recovery_phase_conflict',
    'file_recovery_intent_missing',
    'answer_storage_unavailable',
    'answer_capacity_exceeded',
    'answer_intent_conflict',
    'answer_intent_missing',
    'caller_storage_unavailable',
    'caller_capacity_exceeded',
    'caller_intent_conflict',
    'caller_intent_missing',
    'caller_clear_unconfirmed',
    'input_queue_storage_unavailable',
    'input_queue_capacity_exceeded',
    'input_queue_intent_conflict',
    'draft_storage_unavailable',
    'draft_capacity_exceeded',
    'draft_revision_conflict',
    'draft_content_mismatch',
    'draft_association_unavailable',
    'browser_annotation_draft_required',
    'output_draft_required',
    'output_draft_invalid',
    'draft_not_found',
    'creation_intent_conflict',
    'creation_capacity_exceeded',
    'creation_intent_missing',
    'recovery_storage_unavailable',
    'recovery_intent_conflict',
    'recovery_capacity_exceeded',
    'recovery_intent_pending',
    'recovery_intent_missing',
  ]);
  return new Proxy(port, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        try {
          const result = Reflect.apply(value, target, args);
          return result instanceof Promise
            ? result.catch((error: unknown) => {
                if (error instanceof Error && localCodes.has(error.message)) throw error;
                failure();
              })
            : result;
        } catch (error) {
          if (error instanceof Error && localCodes.has(error.message)) throw error;
          failure();
        }
      };
    },
  });
}
