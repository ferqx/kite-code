import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Json } from '@kite-ai/agent/extensions';
import type { ModelMessage, ModelRequest } from '@kite-ai/ai';
import type { ArtifactContentStore } from '../../../../packages/agent/src/artifact-port';
import { canonicalJson } from '../../../../packages/agent/src/json';
import { persistedModelRequest } from '../../../../packages/agent/src/model-body';
import { assembleModelContext } from '../../../../packages/agent/src/model-context';
import {
  openModelInput,
  publishBody,
  sealModelInput,
} from '../../../../packages/agent/src/runtime/model-storage';
import type { SqliteOperations } from '../../../../packages/agent/src/storage/sqlite/operations';

// The approval replay has no tool dispatcher. Production projection, body
// sealing and expansion use a private in-memory registry scoped to this case.
export function requestFixture(db: SqliteOperations, sessionId: string) {
  const blobs = new Map<string, Uint8Array>();
  const history: ModelMessage[] = [];
  const publish: ArtifactContentStore['publish'] = async ({
    content,
    refId,
    scope,
    sessionId,
    subjectId,
    expectedStoreId,
    mediaType,
  }) => {
    const hash = createHash('sha256').update(content).digest('hex');
    blobs.set(refId, content);
    db.run(
      'INSERT OR IGNORE INTO blob(hash,size,published_at) VALUES(?,?,?)',
      hash,
      content.length,
      1,
    );
    db.run(
      'INSERT INTO blob_ref(id,blob_hash,session_id,owner_kind,owner_id,subject_id,origin_store_id,media_type) VALUES(?,?,?,?,?,?,?,?)',
      refId,
      hash,
      sessionId,
      scope.kind,
      scope.id,
      subjectId,
      expectedStoreId,
      mediaType,
    );
    return {
      id: refId,
      hash,
      sessionId,
      scope,
      subjectId,
      storeId: expectedStoreId,
      size: String(content.length),
      mediaType,
    };
  };
  const artifacts: ArtifactContentStore = {
    publish,
    publishModelBody: publish,
    async read({ refId }) {
      const bytes = blobs.get(refId);
      assert(bytes);
      return bytes;
    },
    async close() {
      blobs.clear();
    },
  };
  const runtime = {
    options: {
      artifacts,
      store: {
        getCommand(id: string) {
          const row = db.row('SELECT * FROM command WHERE id=?', id);
          assert.equal(row?.session_id, sessionId);
          return db.command(row!);
        },
      },
    },
    publishBody,
    readBody(ref: { id: string }) {
      const data = blobs.get(ref.id);
      assert(data);
      return data;
    },
  } as unknown as ThisParameterType<typeof sealModelInput>;
  let last: ModelRequest | undefined;
  async function seal(
    id: string,
    originCommandId: string,
    defs: { id: string; version: string }[],
  ) {
    const messages = assembleModelContext([], history);
    const request: ModelRequest = {
      modelId: 'model',
      requestId: id,
      messages,
      tools: defs.map((t) => ({
        id: t.id,
        definitionVersion: t.version,
        description: 'FIXTURE_CONTENT_MUST_NOT_LEAVE',
        inputSchema: { type: 'object' },
      })),
    };
    const scope = { run: { originCommandId }, signal: new AbortController().signal } as Parameters<
      typeof sealModelInput
    >[0];
    const input = await sealModelInput.call(runtime, scope, request);
    const opened = await openModelInput.call(runtime, scope, input);
    const actual = persistedModelRequest(JSON.parse(JSON.stringify(opened)));
    assert.equal(
      canonicalJson(request as unknown as Json),
      canonicalJson(actual as unknown as Json),
    );
    last = actual;
    return { input, sourceIds: actual.messages.flatMap((m) => m.sourceIds ?? []) };
  }
  return {
    history,
    artifacts,
    seal,
    get last() {
      assert(last);
      return last;
    },
  };
}
