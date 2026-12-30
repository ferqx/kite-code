import { createHash } from 'node:crypto';
import { canonicalJson } from '../json';
import type { Database } from '../storage/sqlite/driver';
import type { Json } from '../storage/types';
import { MaintenanceError } from './types';

// Freeze the SQL written by Desktop Main for these asset versions.
export const desktopPrivateIndexes = [
  [
    'caller_intents_invalid',
    `CREATE INDEX caller_intents_invalid ON caller_intents(command_id) WHERE NOT json_valid(state)`,
  ],
  [
    'caller_intents_pending',
    `CREATE INDEX caller_intents_pending ON caller_intents(command_id) WHERE NOT (
      CASE WHEN json_valid(state) THEN COALESCE(
        json_extract(state,'$.phase')='applied'
          AND json_extract(state,'$.intent.request.kind') IN ('run.start','input.follow_up','input.steer'),
        0) ELSE 0 END)`,
  ],
] as const;
export const desktopPendingAttachmentSchema = [
  [
    'pending_attachment_chunks',
    'CREATE TABLE pending_attachment_chunks(draft_id TEXT NOT NULL,attachment_id TEXT NOT NULL,offset INTEGER NOT NULL,bytes BLOB NOT NULL,PRIMARY KEY(draft_id,attachment_id,offset))',
  ],
  [
    'pending_attachment_commands',
    'CREATE TABLE pending_attachment_commands(command_id TEXT PRIMARY KEY,draft_id TEXT NOT NULL,revision INTEGER NOT NULL,session_id TEXT NOT NULL,workspace_id TEXT NOT NULL,ids TEXT NOT NULL,entries TEXT NOT NULL)',
  ],
  [
    'pending_attachment_deleted_sessions',
    'CREATE TABLE pending_attachment_deleted_sessions(store_id TEXT NOT NULL,session_id TEXT NOT NULL,PRIMARY KEY(store_id,session_id))',
  ],
  [
    'pending_attachment_drafts',
    'CREATE TABLE pending_attachment_drafts(id TEXT PRIMARY KEY,store_id TEXT NOT NULL,workspace_id TEXT NOT NULL,session_id TEXT NOT NULL,revision INTEGER NOT NULL,deleted INTEGER NOT NULL,entries TEXT NOT NULL)',
  ],
] as const;

const mebibyte = 1024 * 1024;
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const hash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const revision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const invalid = () => new MaintenanceError('backup_ui_invalid');

function object(value: unknown, required: string[], optional: string[] = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const row = value as Record<string, unknown>;
  if (
    required.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some((key) => !required.includes(key) && !optional.includes(key))
  )
    throw invalid();
  return row;
}
function persistedJson(text: unknown, bytes: unknown): unknown {
  if (typeof text !== 'string' || Buffer.from(text).toString('hex').toUpperCase() !== bytes)
    throw invalid();
  try {
    return JSON.parse(text);
  } catch {
    throw invalid();
  }
}
function identifiers(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.length > max || !value.every(id)) throw invalid();
  return value;
}

export function verifyDesktopInputQueueRows(db: Database) {
  let bytes = 0;
  let count = 0;
  for (const row of db
    .query<{ command_id: string; state: string; raw: string }, []>(
      'SELECT command_id,state,hex(CAST(state AS BLOB)) AS raw FROM input_queue_intents',
    )
    .iterate()) {
    const record = object(
      persistedJson(row.state, row.raw),
      ['scope', 'subjectId', 'request', 'operation', 'phase', 'requestDigest'],
      ['text', 'error', 'delivered'],
    );
    const scope = object(record.scope, ['storeId', 'workspaceId', 'sessionId']);
    const withdraw = record.operation === 'edit' || record.operation === 'delete';
    const { commandId, expectedStoreId, ...body } = object(record.request, [
      'commandId',
      'expectedStoreId',
      'expectedRevision',
      'kind',
      withdraw ? 'targetCommandId' : 'commandIds',
    ]);
    bytes += Buffer.byteLength(row.state);
    if (
      ++count > 128 ||
      bytes > 16 * mebibyte ||
      !Object.values(scope).every(id) ||
      !id(commandId) ||
      commandId !== row.command_id ||
      expectedStoreId !== scope.storeId ||
      typeof record.subjectId !== 'string' ||
      !record.subjectId ||
      record.subjectId.length > 256 ||
      !hash(body.expectedRevision) ||
      digest(canonicalJson(body as Json)) !== record.requestDigest ||
      !['submitting', 'unknown', 'applied', 'rejected'].includes(String(record.phase)) ||
      typeof record.phase !== 'string' ||
      (withdraw
        ? body.kind !== 'input.withdraw' || !id(body.targetCommandId)
        : body.kind !== 'input.reorder' || record.operation !== 'reorder') ||
      (record.operation === 'edit'
        ? typeof record.text !== 'string' ||
          !record.text.trim() ||
          Buffer.byteLength(record.text) > mebibyte ||
          typeof record.delivered !== 'boolean'
        : record.text !== undefined || record.delivered !== undefined) ||
      (record.delivered === true && record.phase !== 'applied') ||
      (record.error !== undefined &&
        (typeof record.error !== 'string' || !/^[a-z][a-z0-9_]{0,127}$/.test(record.error)))
    )
      throw invalid();
    if (!withdraw) identifiers(body.commandIds, 4096);
  }
}

export function verifyDesktopTurnReads(db: Database) {
  for (const row of db
    .query<{ store_id: string; session_id: string; run_id: string; status: string }, []>(
      'SELECT store_id,session_id,run_id,status FROM session_read_turns',
    )
    .iterate())
    if (
      ![row.store_id, row.session_id, row.run_id].every(id) ||
      !['completed', 'failed', 'cancelled', 'interrupted'].includes(row.status)
    )
      throw invalid();
}

type Attachment = {
  id: string;
  kind: 'image' | 'file' | 'reference';
  state: 'ready' | 'error';
  size?: number;
  hash?: string;
};
function attachmentItems(value: unknown): Attachment[] {
  if (!Array.isArray(value) || value.length > 128) throw invalid();
  const entries = value.map((raw) => {
    const item = object(
      raw,
      ['id', 'kind', 'name', 'state'],
      ['size', 'hash', 'mediaType', 'uri', 'error'],
    );
    if (
      !id(item.id) ||
      (item.kind !== 'image' && item.kind !== 'file' && item.kind !== 'reference') ||
      (item.state !== 'ready' && item.state !== 'error') ||
      typeof item.name !== 'string' ||
      !item.name ||
      Buffer.byteLength(item.name) > 4096 ||
      (item.error !== undefined && (typeof item.error !== 'string' || item.error.length > 1024))
    )
      throw invalid();
    if (item.kind === 'reference') {
      if (
        typeof item.uri !== 'string' ||
        item.uri.length > 32768 ||
        !item.uri.startsWith('file:') ||
        URL.parse(item.uri)?.protocol !== 'file:'
      )
        throw invalid();
    } else if (
      item.state === 'ready' &&
      (!revision(item.size) ||
        item.size > (item.kind === 'image' ? 16 : 256) * mebibyte ||
        !hash(item.hash) ||
        typeof item.mediaType !== 'string' ||
        !item.mediaType ||
        item.mediaType.length > 256 ||
        (item.kind === 'image' &&
          (!item.size ||
            !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(item.mediaType))))
    )
      throw invalid();
    return item as Attachment;
  });
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw invalid();
  return entries;
}

const attachmentDraftId = (store: string, workspace: string, session: string) =>
  digest(JSON.stringify([store, workspace, session]));
const scopeKey = (store: string, session: string) => `${store}:${session}`;

function verifyAttachmentBytes(
  chunks: { iterate(draftId: string, id: string): Iterable<{ offset: number; bytes: Uint8Array }> },
  draftId: string,
  entry: Attachment,
) {
  let offset = 0;
  let count = 0;
  const hasher = createHash('sha256');
  for (const row of chunks.iterate(draftId, entry.id)) {
    if (
      ++count > 8192 ||
      row.offset !== offset ||
      !(row.bytes instanceof Uint8Array) ||
      !row.bytes.byteLength ||
      row.bytes.byteLength > 65536 ||
      offset + row.bytes.byteLength > entry.size!
    )
      throw invalid();
    offset += row.bytes.byteLength;
    hasher.update(row.bytes);
  }
  if (offset !== entry.size || hasher.digest('hex') !== entry.hash) throw invalid();
  return count;
}

export function verifyDesktopWorktreeStarts(db: Database) {
  const chunks = db.query<{ offset: number; bytes: Uint8Array }, [string, string]>(
    'SELECT offset,bytes FROM worktree_attachment_chunks WHERE draft_id=? AND attachment_id=? ORDER BY offset',
  );
  let verifiedChunks = 0;
  let count = 0;
  for (const row of db
    .query<{ command_id: string; state: string; raw: string }, []>(
      'SELECT command_id,state,hex(CAST(state AS BLOB)) AS raw FROM worktree_starts',
    )
    .iterate()) {
    const value = object(
      persistedJson(row.state, row.raw),
      ['request', 'draft'],
      [
        'prepared',
        'cancel',
        'cancelSent',
        'continuation',
        'failure',
        'settled',
        'terminal',
        'fileImportsReleased',
        'frozenAttachmentItems',
      ],
    );
    const request = value.request as {
      method?: unknown;
      worktree?: unknown;
      intent?: { kind?: unknown; commandId?: unknown; expectedStoreId?: unknown };
      creation?: { sessionId?: unknown; workspaceId?: unknown };
    };
    const draft = value.draft as {
      storeId?: unknown;
      rootSessionId?: unknown;
      workspaceId?: unknown;
    };
    if (
      ++count > 128 ||
      !id(row.command_id) ||
      request?.method !== 'conversation.send' ||
      !request.worktree ||
      request.intent?.kind !== 'run.start' ||
      request.intent.commandId !== row.command_id ||
      !id(draft?.storeId) ||
      !id(draft.rootSessionId) ||
      !id(draft.workspaceId) ||
      request.intent.expectedStoreId !== draft.storeId ||
      request.creation?.sessionId !== draft.rootSessionId ||
      request.creation.workspaceId !== draft.workspaceId ||
      (value.settled !== undefined && typeof value.settled !== 'boolean')
    )
      throw invalid();
    const entries = attachmentItems(value.frozenAttachmentItems ?? []);
    if (!value.settled)
      for (const item of entries) {
        if (item.state !== 'ready') throw invalid();
        if (item.kind !== 'reference')
          verifiedChunks += verifyAttachmentBytes(chunks, row.command_id, item);
      }
  }
  if (
    db
      .query<{ count: number }, []>('SELECT count(*) AS count FROM worktree_attachment_chunks')
      .get()?.count !== verifiedChunks
  )
    throw invalid();
  for (const span of db
    .query<{ identity: string; start: number; end: number }, []>(
      'SELECT identity,start,end FROM reference_spans',
    )
    .iterate()) {
    if (
      !hash(span.identity) ||
      !revision(span.start) ||
      !revision(span.end) ||
      span.end <= span.start
    )
      throw invalid();
  }
}

/** Read draft BLOBs in bounded chunks and prove their scope. */
export function verifyDesktopPendingAttachments(db: Database) {
  type Draft = {
    id: string;
    store_id: string;
    workspace_id: string;
    session_id: string;
    revision: number;
    deleted: number;
    entries: string;
    raw: string;
  };
  const deletedSessions = new Set<string>();
  for (const row of db
    .query<{ store_id: string; session_id: string }, []>(
      'SELECT store_id,session_id FROM pending_attachment_deleted_sessions',
    )
    .iterate()) {
    if (!id(row.store_id) || !id(row.session_id) || deletedSessions.size >= 65536) throw invalid();
    deletedSessions.add(scopeKey(row.store_id, row.session_id));
  }
  const drafts = new Map<string, number>();
  const chunks = db.query<{ offset: number; bytes: Uint8Array }, [string, string]>(
    'SELECT offset,bytes FROM pending_attachment_chunks WHERE draft_id=? AND attachment_id=? ORDER BY offset',
  );
  let verifiedChunks = 0;
  let profileBytes = 0;
  for (const draft of db
    .query<Draft, []>('SELECT *,hex(CAST(entries AS BLOB)) AS raw FROM pending_attachment_drafts')
    .iterate()) {
    if (
      drafts.size >= 4096 ||
      !id(draft.store_id) ||
      !id(draft.workspace_id) ||
      !id(draft.session_id) ||
      draft.id !== attachmentDraftId(draft.store_id, draft.workspace_id, draft.session_id) ||
      !revision(draft.revision) ||
      (draft.deleted !== 0 && draft.deleted !== 1) ||
      Boolean(draft.deleted) !== deletedSessions.has(scopeKey(draft.store_id, draft.session_id)) ||
      typeof draft.entries !== 'string' ||
      Buffer.byteLength(draft.entries) > mebibyte
    )
      throw invalid();
    const entries = attachmentItems(persistedJson(draft.entries, draft.raw));
    if (
      (draft.deleted && entries.length) ||
      entries.filter((entry) => entry.kind === 'image').length > 10
    )
      throw invalid();
    drafts.set(draft.id, draft.revision);
    let imageBytes = 0;
    let fileBytes = 0;
    for (const entry of entries) {
      if (entry.state !== 'ready' || entry.kind === 'reference') continue;
      verifiedChunks += verifyAttachmentBytes(chunks, draft.id, entry);
      const offset = entry.size!;
      if (entry.kind === 'image') imageBytes += offset;
      else fileBytes += offset;
    }
    profileBytes += imageBytes + fileBytes;
    if (profileBytes > 320 * mebibyte || imageBytes > 64 * mebibyte || fileBytes > 256 * mebibyte)
      throw invalid();
  }
  if (
    db.query<{ count: number }, []>('SELECT count(*) AS count FROM pending_attachment_chunks').get()
      ?.count !== verifiedChunks
  )
    throw invalid();
  let bindings = 0;
  for (const row of db
    .query<Record<string, unknown>, []>(
      `SELECT p.*,hex(CAST(p.ids AS BLOB)) AS ids_raw,hex(CAST(p.entries AS BLOB)) AS entries_raw,
            json_extract(c.state,'$.phase') AS caller_phase,
            json_extract(c.state,'$.intent.scope.storeId') AS caller_store,
            json_extract(c.state,'$.intent.scope.workspaceId') AS caller_workspace,
            json_extract(c.state,'$.intent.scope.sessionId') AS caller_session
     FROM pending_attachment_commands p LEFT JOIN caller_intents c USING(command_id)`,
    )
    .iterate()) {
    if (
      ++bindings > 256 ||
      !id(row.command_id) ||
      !id(row.session_id) ||
      !id(row.workspace_id) ||
      !id(row.caller_store) ||
      !id(row.caller_session) ||
      row.workspace_id !== row.caller_workspace ||
      (row.session_id !== 'new-conversation' && row.session_id !== row.caller_session) ||
      row.draft_id !== attachmentDraftId(row.caller_store, row.workspace_id, row.session_id) ||
      !revision(row.revision) ||
      typeof row.ids !== 'string' ||
      Buffer.byteLength(row.ids) > 32768 ||
      typeof row.entries !== 'string' ||
      Buffer.byteLength(row.entries) > 2 * mebibyte
    )
      throw invalid();
    const ids = identifiers(persistedJson(row.ids, row.ids_raw), 128);
    const draftRevision = drafts.get(row.draft_id as string);
    if (
      new Set(ids).size !== ids.length ||
      (ids.length > 0 && draftRevision === undefined) ||
      (draftRevision !== undefined && draftRevision < row.revision)
    )
      throw invalid();
    const value = persistedJson(row.entries, row.entries_raw);
    const state = Array.isArray(value)
      ? { items: value, consumed: undefined, recovery: undefined }
      : object(value, ['items'], ['consumed', 'recovery']);
    const items = attachmentItems(state.items);
    const itemIds = new Set(items.map((item) => item.id));
    const boundIds = ids.filter((id) => itemIds.has(id));
    if (
      (state.consumed !== undefined && state.consumed !== true) ||
      items.some((item) => item.state !== 'ready') ||
      (!state.consumed && items.length !== ids.length) ||
      items.length !== boundIds.length ||
      items.some((item, index) => boundIds[index] !== item.id)
    )
      throw invalid();
    if (state.recovery !== undefined) {
      const recovery = object(
        state.recovery,
        ['phase', 'sessionId', 'workspaceId'],
        ['revision', 'ids', 'error'],
      );
      if (
        state.consumed !== true ||
        recovery.sessionId !== row.caller_session ||
        recovery.workspaceId !== row.caller_workspace ||
        (recovery.phase === 'not_needed'
          ? row.caller_phase !== 'applied' &&
            row.caller_phase !== 'rejected' &&
            (row.caller_phase !== 'accepted' || items.length > 0)
          : row.caller_phase !== 'rejected' || items.length === 0)
      )
        throw invalid();
      if (recovery.phase === 'restored') {
        const restored = identifiers(recovery.ids, 128);
        if (
          !revision(recovery.revision) ||
          recovery.error !== undefined ||
          restored.length !== items.length ||
          new Set(restored).size !== restored.length
        )
          throw invalid();
      } else if (
        recovery.ids !== undefined ||
        recovery.revision !== undefined ||
        (recovery.phase === 'not_needed'
          ? recovery.error !== undefined
          : recovery.phase !== 'unavailable' ||
            typeof recovery.error !== 'string' ||
            !/^[a-z][a-z0-9_]{0,80}$/.test(recovery.error))
      )
        throw invalid();
    }
  }
}
