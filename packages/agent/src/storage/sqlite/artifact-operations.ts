import { lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { artifactPath, verifyPublishedArtifactSteps } from '../../artifacts-files';
import { inputImages } from '../../input-images';
import { canonicalJson } from '../../json';
import { readModelBodyParts } from '../../model-body/archive-files';
import { archivedModelBodyId, assertModelBodyParts } from '../../model-body/parts';
import { assertNoSymlinkPath } from '../../platform/profile-identity';
import {
  webSearchBlockBytes,
  webSearchMediaType,
  webSearchRefId,
  webSearchRefPrefix,
  webSearchRequestBytes,
} from '../../web-search-evidence-identity';
import type { Store } from '../port';
import { AgentError, type ArtifactReference, type ArtifactScope } from '../types';
import { isHumanBoundReviewRequest } from './authorization-review';
import { hasModelBodyParts, modelBodyParts, saveModelBodyParts } from './model-body-parts';
import type { SqliteOperations } from './operations';
import { drizzle } from './queries';
import { blobReferences, blobs } from './schema';

type Register = Parameters<Store['registerArtifact']>[0];
type Get = Parameters<Store['getArtifactReference']>[0];
/** Private pre-transaction continuation. Never decoded from a Store argument. */
export class ArtifactVerificationPending extends Error {}
type Verification = {
  input: Register;
  chunks: Generator<unknown, void, void>;
  identity: string;
  complete: boolean;
};
const verifications = new WeakMap<SqliteOperations, Map<number, Map<object, Verification>>>();
function physicalIdentity(profile: string, input: { hash: string; size: string }): string {
  const path = artifactPath(profile, input.hash);
  assertNoSymlinkPath(path);
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.size !== BigInt(input.size))
    throw new AgentError('artifact_content_mismatch');
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs, stat.mode].join(':');
}
function artifactIdentity(profile: string, input: Register): string {
  if (!input.parts) return physicalIdentity(profile, input);
  const identities = new Map<string, string>();
  for (const part of input.parts)
    if (!identities.has(part.hash))
      identities.set(
        part.hash,
        physicalIdentity(profile, { hash: part.hash, size: String(part.size) }),
      );
  return [...identities.values()].join('/');
}
/** Called only when the original request is finally ACKed, successfully or otherwise. */
export function disposeArtifactVerification(ops: SqliteOperations, requestId: number): void {
  const pending = verifications.get(ops);
  const state = pending?.get(requestId);
  pending?.delete(requestId);
  if (pending?.size === 0) verifications.delete(ops);
  if (state) for (const proof of state.values()) proof.chunks.return();
}
function verifyArtifact(
  ops: SqliteOperations,
  input: Register,
  requestId?: number,
  key: object = input,
): string {
  const profile = dirname(ops.db.filename);
  const chunks = () =>
    input.parts
      ? readModelBodyParts(profile, input.hash, input.size, input.parts)
      : verifyPublishedArtifactSteps(profile, input.hash, input.size);
  // Direct synchronous Operations callers retain the same complete validation.
  if (requestId === undefined) {
    const identity = artifactIdentity(profile, input);
    for (const _ of chunks()) {
      /* Complete the physical and logical EOF proofs. */
    }
    if (artifactIdentity(profile, input) !== identity)
      throw new AgentError('artifact_content_mismatch');
    return identity;
  }
  let pending = verifications.get(ops);
  if (!pending) {
    pending = new Map();
    verifications.set(ops, pending);
  }
  let batch = pending.get(requestId);
  if (!batch) {
    batch = new Map();
    pending.set(requestId, batch);
  }
  let state = batch.get(key);
  if (!state) {
    state = {
      input,
      identity: artifactIdentity(profile, input),
      chunks: chunks(),
      complete: false,
    };
    batch.set(key, state);
  }
  if (
    state.input !== input &&
    (state.input.hash !== input.hash ||
      state.input.size !== input.size ||
      state.input.parts ||
      input.parts)
  )
    throw new AgentError('artifact_scope_invalid');
  if (!state.complete) {
    const until = performance.now() + 8;
    for (let remaining = 64; remaining > 0; remaining--) {
      if (state.chunks.next().done) {
        state.complete = true;
        break;
      }
      if (performance.now() >= until) break;
    }
    if (!state.complete) throw new ArtifactVerificationPending();
  }
  // Keep a completed full proof across an unstarted BEGIN wait, but never reuse it
  // after the immutable object/path identity changed while other queries ran.
  if (artifactIdentity(profile, input) !== state.identity)
    throw new AgentError('artifact_content_mismatch');
  return state.identity;
}
export function assertInputImages(
  ops: SqliteOperations,
  input: { expectedStoreId: string; sessionId: string; subjectId: string; images: unknown },
): void {
  if (!Array.isArray(input.images) || input.images.length > 10)
    throw new AgentError('input_image_invalid');
  for (const image of inputImages(input.images)) {
    const ref = image.reference;
    if (
      ref.storeId !== input.expectedStoreId ||
      ref.sessionId !== input.sessionId ||
      ref.subjectId !== input.subjectId
    )
      throw new AgentError('input_image_scope_mismatch');
    const lookup = { ...input, refId: ref.id, scope: ref.scope };
    scope(ops, lookup, true);
    const original = get(ops, lookup);
    if (
      !original ||
      canonicalJson(original as unknown as import('../types').Json) !==
        canonicalJson(ref as unknown as import('../types').Json)
    )
      throw new AgentError('input_image_scope_mismatch');
  }
}
function validate(input: Get): void {
  if (
    !/^[A-Za-z0-9_-]{1,128}$/.test(input.refId) ||
    !input.subjectId ||
    input.subjectId.length > 256 ||
    !['session', 'execution', 'message'].includes(input.scope.kind) ||
    !input.scope.id ||
    input.scope.id.length > 256
  )
    throw new AgentError('artifact_scope_invalid');
}
function scope(ops: SqliteOperations, input: Get, live: boolean): void {
  validate(input);
  const session = ops.row('SELECT * FROM session WHERE id=?', input.sessionId);
  const creator = session?.parent_id
    ? ops.row(
        `SELECT start.subject_id FROM command start
         JOIN execution carrier ON carrier.child_session_id=start.session_id
         JOIN command origin ON origin.id=carrier.origin_command_id
         JOIN session parent ON parent.id=carrier.session_id
         WHERE start.session_id=? AND start.kind='child.start'
           AND carrier.root_session_id=? AND parent.id=? AND parent.root_id=?
           AND start.subject_id=origin.subject_id
           AND start.origin_store_id=carrier.origin_store_id
           AND origin.origin_store_id=carrier.origin_store_id`,
        input.sessionId,
        String(session.root_id),
        String(session.parent_id),
        String(session.root_id),
      )
    : ops.row(
        "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
        input.sessionId,
      );
  if (
    !session ||
    !creator ||
    creator.subject_id !== input.subjectId ||
    (live && session.delete_requested)
  )
    throw new AgentError('artifact_scope_denied');
  if (input.scope.kind === 'session') {
    if (input.scope.id !== input.sessionId) throw new AgentError('artifact_scope_denied');
  } else if (input.scope.kind === 'execution') {
    const origin = ops.row(
      'SELECT c.subject_id, e.origin_store_id, c.origin_store_id AS command_origin FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE e.id=? AND e.session_id=?',
      input.scope.id,
      input.sessionId,
    );
    if (
      !origin ||
      origin.subject_id !== input.subjectId ||
      (live &&
        (origin.origin_store_id !== input.expectedStoreId ||
          origin.command_origin !== input.expectedStoreId))
    )
      throw new AgentError('artifact_scope_denied');
  } else if (
    !ops.row('SELECT id FROM message WHERE id=? AND session_id=?', input.scope.id, input.sessionId)
  )
    throw new AgentError('artifact_scope_denied');
}
function get(ops: SqliteOperations, input: Get, publishing = false): ArtifactReference | null {
  const row = drizzle(ops.db)
    .select({
      id: blobReferences.id,
      hash: blobReferences.hash,
      sessionId: blobReferences.sessionId,
      subjectId: blobReferences.subjectId,
      originStoreId: blobReferences.originStoreId,
      scopeKind: blobReferences.scopeKind,
      scopeId: blobReferences.scopeId,
      size: sql<string>`CAST(${blobs.size} AS TEXT)`,
      mediaType: blobReferences.mediaType,
    })
    .from(blobReferences)
    .innerJoin(blobs, eq(blobs.hash, blobReferences.hash))
    .where(
      and(
        eq(blobReferences.id, input.refId),
        eq(blobReferences.sessionId, input.sessionId),
        eq(blobReferences.subjectId, input.subjectId),
        eq(blobReferences.scopeKind, input.scope.kind),
        eq(blobReferences.scopeId, input.scope.id),
        ...(publishing ? [eq(blobReferences.originStoreId, input.expectedStoreId)] : []),
      ),
    )
    .get();
  if (row && input.scope.kind === 'execution') {
    const execution = ops.row(
      'SELECT e.origin_store_id, c.origin_store_id AS command_origin FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE e.id=? AND e.session_id=?',
      input.scope.id,
      input.sessionId,
    );
    if (
      !execution ||
      execution.origin_store_id !== row.originStoreId ||
      execution.command_origin !== execution.origin_store_id
    )
      return null;
  }
  return row
    ? {
        id: String(row.id),
        storeId: String(row.originStoreId),
        sessionId: String(row.sessionId),
        subjectId: String(row.subjectId),
        scope: { kind: String(row.scopeKind) as ArtifactScope['kind'], id: String(row.scopeId) },
        hash: String(row.hash),
        size: String(row.size),
        mediaType: String(row.mediaType),
      }
    : null;
}
/** Internal lookup inside the caller's existing transaction; it does not establish byte integrity. */
export function lookupArtifactReference(
  ops: SqliteOperations,
  input: Get,
): ArtifactReference | null {
  ops.identity(input.expectedStoreId);
  scope(ops, input, false);
  return get(ops, input);
}
function webSearchReferences(
  ops: SqliteOperations,
  input: Parameters<Store['listWebSearchEvidenceReferences']>[0],
): ArtifactReference[] {
  ops.db.run('BEGIN');
  try {
    ops.identity(input.expectedStoreId);
    const prefix = webSearchRefPrefix(input.sessionId, input.executionId);
    const owner = { kind: 'execution', id: input.executionId } as const;
    // Even an empty legacy execution must pass the ordinary Artifact read ACL.
    scope(ops, { ...input, scope: owner, refId: prefix }, false);
    const execution = ops.row(
      `SELECT e.origin_store_id, e.kind FROM execution e JOIN command c ON c.id=e.origin_command_id
       WHERE e.id=? AND e.session_id=? AND c.origin_store_id=e.origin_store_id`,
      input.executionId,
      input.sessionId,
    );
    if (!execution || (execution.kind !== 'model' && execution.kind !== 'tool'))
      throw new AgentError('web_search_evidence_unavailable');
    // Even a minimal V1 envelope contains the 64-byte input digest and its identity.
    const minimumEnvelopeBytes = 128;
    const rows = ops.rows(
      `SELECT r.id,r.blob_hash,b.size FROM blob_ref r JOIN blob b ON b.hash=r.blob_hash
       WHERE r.id>=? AND r.id<? AND r.session_id=? AND r.owner_kind='execution'
         AND r.owner_id=? AND r.subject_id=? AND r.origin_store_id=? AND r.media_type=?
       ORDER BY r.id LIMIT ?`,
      prefix,
      prefix + '~',
      input.sessionId,
      input.executionId,
      input.subjectId,
      String(execution.origin_store_id),
      webSearchMediaType,
      Math.floor(webSearchRequestBytes / minimumEnvelopeBytes) + 1,
    );
    let bytes = 0;
    const refs = rows.map((row, i) => {
      const size = Number(row.size);
      bytes += size;
      if (
        row.id !== webSearchRefId(input.sessionId, input.executionId, i + 1) ||
        !Number.isSafeInteger(size) ||
        size < minimumEnvelopeBytes ||
        size > webSearchBlockBytes ||
        bytes > webSearchRequestBytes
      )
        throw new AgentError('web_search_evidence_invalid');
      return {
        id: String(row.id),
        hash: String(row.blob_hash),
        size: String(size),
        mediaType: webSearchMediaType,
        sessionId: input.sessionId,
        subjectId: input.subjectId,
        scope: owner,
        storeId: String(execution.origin_store_id),
      };
    });
    ops.db.run('COMMIT');
    return refs;
  } catch (error) {
    return ops.rollback(error);
  }
}
export function callArtifact(
  ops: SqliteOperations,
  method: string,
  args: unknown[],
  requestId?: number,
): unknown {
  if (method === 'listWebSearchEvidenceReferences')
    return webSearchReferences(
      ops,
      args[0] as Parameters<Store['listWebSearchEvidenceReferences']>[0],
    );
  const input = args[0] as Register;
  if (
    method === 'getArtifactReference' ||
    method === 'getLegacyReviewArtifactReference' ||
    method === 'getModelBodyParts'
  ) {
    ops.db.run('BEGIN');
    try {
      ops.identity(input.expectedStoreId);
      scope(ops, input, false);
      const reference = get(ops, input);
      const result =
        method === 'getLegacyReviewArtifactReference' && reference
          ? isHumanBoundReviewRequest(ops, reference)
            ? reference
            : null
          : method === 'getModelBodyParts'
            ? reference &&
              archivedModelBodyId.test(reference.id) &&
              reference.hash === input.hash &&
              hasModelBodyParts(ops.db)
              ? modelBodyParts(ops.db, reference.hash)
              : []
            : reference;
      ops.db.run('COMMIT');
      return result;
    } catch (error) {
      return ops.rollback(error);
    }
  }
  if (method !== 'registerArtifact') throw new AgentError('storage_method_invalid');
  return ops.tx(prepareRegistration(ops, input, requestId));
}

export function prepareFinalRegistrations(
  ops: SqliteOperations,
  finish: Parameters<Store['finishRun']>[0],
) {
  if (!finish.finalFiles?.records.length) return;
  if (finish.status !== 'completed' || finish.finalFiles.records.length > 100)
    throw new AgentError('output_reference_invalid');
  const writes = finish.finalFiles.records.map(({ reference: ref }) => {
    if (
      ref.scope.kind !== 'session' ||
      ref.scope.id !== finish.owner.sessionId ||
      ref.sessionId !== finish.owner.sessionId ||
      ref.storeId !== finish.expectedStoreId ||
      !/^reply-[a-f0-9]{64}$/.test(ref.id)
    )
      throw new AgentError('output_reference_invalid');
    return prepareRegistration(
      ops,
      {
        expectedStoreId: ref.storeId,
        sessionId: ref.sessionId,
        subjectId: ref.subjectId,
        scope: ref.scope,
        refId: ref.id,
        mediaType: ref.mediaType,
        hash: ref.hash,
        size: ref.size,
      },
      ops.requestId,
      ref,
    );
  });
  return (index: number) => writes[index]!();
}

function prepareRegistration(
  ops: SqliteOperations,
  input: Register,
  requestId?: number,
  key: object = input,
) {
  // Full file validation belongs outside the short identity/reference commit.
  ops.identity(input.expectedStoreId);
  scope(ops, input, true);
  if (
    !/^[a-f0-9]{64}$/.test(input.hash) ||
    !/^(0|[1-9][0-9]*)$/.test(input.size) ||
    BigInt(input.size) > 9223372036854775807n ||
    !input.mediaType ||
    input.mediaType.length > 256 ||
    [...input.mediaType].some((character) => character.charCodeAt(0) < 32)
  )
    throw new AgentError('artifact_metadata_invalid');
  if (input.parts) {
    if (
      !archivedModelBodyId.test(input.refId) ||
      input.scope.kind !== 'session' ||
      input.scope.id !== input.sessionId ||
      input.mediaType !== 'application/json'
    )
      throw new AgentError('model_body_archive_invalid');
    assertModelBodyParts(input.parts, input.size);
    if (input.parts.some((part) => part.hash === input.hash))
      throw new AgentError('model_body_archive_invalid');
  }
  const verifiedIdentity = verifyArtifact(ops, input, requestId, key);
  return () => {
    // BEGIN may itself wait for a writer. Recheck the private complete proof
    // after that wait, before any registration effect, without whole-body IO.
    if (artifactIdentity(dirname(ops.db.filename), input) !== verifiedIdentity)
      throw new AgentError('artifact_content_mismatch');
    ops.identity(input.expectedStoreId);
    scope(ops, input, true);

    const old = ops.row('SELECT * FROM blob_ref WHERE id=?', input.refId);
    if (old) {
      const ref = get(ops, input, true);
      if (
        !ref ||
        ref.hash !== input.hash ||
        ref.size !== input.size ||
        ref.mediaType !== input.mediaType
      )
        throw new AgentError('artifact_reference_conflict');
      if (input.parts) saveModelBodyParts(ops.db, input.hash, input.parts);
      return ref;
    }
    const blob = ops.row('SELECT * FROM blob WHERE hash=?', input.hash);
    if (blob && String(blob.size) !== input.size)
      throw new AgentError('artifact_metadata_conflict');
    if (!blob)
      ops.run(
        'INSERT INTO blob(hash,size,published_at) VALUES(?,?,?)',
        input.hash,
        BigInt(input.size),
        String(Date.now()),
      );
    if (input.parts) saveModelBodyParts(ops.db, input.hash, input.parts);
    ops.run(
      'INSERT INTO blob_ref(id,blob_hash,session_id,owner_kind,owner_id,subject_id,origin_store_id,media_type) VALUES(?,?,?,?,?,?,?,?)',
      input.refId,
      input.hash,
      input.sessionId,
      input.scope.kind,
      input.scope.id,
      input.subjectId,
      input.expectedStoreId,
      input.mediaType,
    );
    ops.event(input.sessionId, input.refId, 'artifact.published');

    return get(ops, input, true)!;
  };
}

/** Existing transaction only: exact authorization and immutable ref lookup. */
export function artifactReferenceInTransaction(
  ops: SqliteOperations,
  input: Get,
): ArtifactReference | null {
  ops.identity(input.expectedStoreId);
  scope(ops, input, false);
  return get(ops, input);
}

/** Authorization-only companion for host metadata indexes using the same session/child scope. */
export function assertArtifactSessionScope(
  ops: SqliteOperations,
  input: { expectedStoreId: string; sessionId: string; subjectId: string },
) {
  ops.identity(input.expectedStoreId);
  scope(
    ops,
    { ...input, refId: 'output-scope-probe', scope: { kind: 'session', id: input.sessionId } },
    true,
  );
}

/** Only for a source proved by a durable input message in the current transaction. */
export function linkMessageInputArtifact(
  ops: SqliteOperations,
  source: ArtifactReference,
  target: ArtifactReference,
): void {
  const actual = lookupArtifactReference(ops, {
    expectedStoreId: target.storeId,
    sessionId: source.sessionId,
    subjectId: target.subjectId,
    refId: source.id,
    scope: source.scope,
  });
  if (
    !actual ||
    canonicalJson(actual as unknown as import('../types').Json) !==
      canonicalJson(source as unknown as import('../types').Json)
  )
    throw new AgentError('message_edit_attachment_unavailable');
  try {
    // No bytes are transferred or published again. Ordinary reads still verify the blob.
    physicalIdentity(dirname(ops.db.filename), source);
  } catch {
    throw new AgentError('message_edit_attachment_unavailable');
  }
  const input = {
    expectedStoreId: target.storeId,
    sessionId: target.sessionId,
    subjectId: target.subjectId,
    scope: target.scope,
    refId: target.id,
  };
  scope(ops, input, true);
  if (ops.row('SELECT id FROM blob_ref WHERE id=?', target.id)) {
    const existing = get(ops, input, true);
    if (
      !existing ||
      canonicalJson(existing as unknown as import('../types').Json) !==
        canonicalJson(target as unknown as import('../types').Json)
    )
      throw new AgentError('artifact_reference_conflict');
    return;
  }
  ops.run(
    'INSERT INTO blob_ref(id,blob_hash,session_id,owner_kind,owner_id,subject_id,origin_store_id,media_type) VALUES(?,?,?,?,?,?,?,?)',
    target.id,
    target.hash,
    target.sessionId,
    target.scope.kind,
    target.scope.id,
    target.subjectId,
    target.storeId,
    target.mediaType,
  );
  ops.event(target.sessionId, target.id, 'artifact.published');
}
