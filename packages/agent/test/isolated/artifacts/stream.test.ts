import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../src/artifacts';
import { runFileEffects } from '../../../src/run-file-effects';
import { createAgentLoopScheduler } from '../../../src/run-loop-scheduler';
import { openAgentLoopThread } from '../../../src/run-loop-thread';
import { publishBody, sealSource } from '../../../src/runtime/model-storage';
import { openSqliteStore } from '../../../src/sqlite';

async function fixture(runFileWorkers = false, compactModelBodies = false) {
  const root = temporaryDirectory('kite-artifact-stream-');
  const profile = { dataRoot: root, profile: 'new' };
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store, runFileWorkers, compactModelBodies });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await store.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'w',
    rootUri: pathToFileURL(root).href,
  });
  await store.createSession({
    expectedStoreId,
    sessionId: 's',
    commandId: 'create',
    workspaceId: 'w',
    title: 's',
    subjectId: 'owner',
  });
  const input = {
    expectedStoreId,
    sessionId: 's',
    subjectId: 'owner',
    scope: { kind: 'session' as const, id: 's' },
    refId: 'large',
    mediaType: 'text/plain',
  };
  return {
    store,
    artifacts,
    input,
    root,
    async close() {
      await artifacts.close();
      await store.close();
      removeTemporaryDirectory(root);
    },
  };
}

test('bounded Artifact streams publish and verify more than the old whole-blob limit without truncating or granting a foreign scope', async () => {
  const { artifacts, input, root, store, close } = await fixture();
  try {
    const chunk = Buffer.from('完整 body\n'.repeat(4096));
    const expected = createHash('sha256');
    let bytes = 0;
    async function* content() {
      for (let i = 0; i < 400; i++) {
        expected.update(chunk);
        bytes += chunk.length;
        yield chunk;
      }
    }
    const reference = await artifacts.publishStream({ ...input, content: content() });
    expect(bytes).toBeGreaterThan(16 * 1024 * 1024);
    expect(reference.size).toBe(String(bytes));
    expect(reference.hash).toBe(expected.digest('hex'));
    const actual = createHash('sha256');
    let readBytes = 0;
    let largestChunk = 0;
    for await (const part of artifacts.readStream(input)) {
      largestChunk = Math.max(largestChunk, part.byteLength);
      readBytes += part.byteLength;
      actual.update(part);
    }
    expect(readBytes).toBe(bytes);
    expect(largestChunk).toBeLessThanOrEqual(64 * 1024);
    expect(actual.digest('hex')).toBe(reference.hash);
    let error: unknown;
    try {
      for await (const _part of artifacts.readStream({ ...input, subjectId: 'intruder' })) {
        throw new Error('foreign bytes');
      }
    } catch (caught) {
      error = caught;
    }
    expect((error as { code?: string })?.code).toBe('artifact_scope_denied');
    async function* broken() {
      yield Buffer.from('partial');
      throw new Error('source failed');
    }
    try {
      await artifacts.publishStream({ ...input, refId: 'broken', content: broken() });
    } catch (caught) {
      error = caught;
    }
    expect((error as Error).message).toBe('source failed');
    expect(await store.getArtifactReference({ ...input, refId: 'broken' })).toBeNull();
    expect(
      readdirSync(join(root, 'new', 'blobs')).filter((name) => name.startsWith('.publish-')),
    ).toEqual([]);
  } finally {
    await close();
  }
});

test.each([
  'dedicated',
  'scheduled',
])('%s: Run file work round trips bytes while SQL retains scoped admission and registration', async (mode) => {
  const { artifacts, input, store, root, close } = await fixture(true);
  const scheduler = mode === 'scheduled' ? createAgentLoopScheduler() : undefined;
  const worker =
    scheduler?.open() ?? openAgentLoopThread({ sessionId: input.sessionId, runId: 'fixture-run' });
  let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  const content = Buffer.from('UTF-8 存档\n'.repeat(9_000));
  const cancellation = new AbortController();
  const reason = new Error('cancel the in-flight publication');
  const effects: string[] = [];
  try {
    reader = await openSqliteStore({ dataRoot: root, profile: 'new', mode: 'readonly' });
    const registryRead = reader.getArtifactReference.bind(reader);
    let registryReads = 0;
    const registry = {
      async getArtifactReference(request: Parameters<typeof registryRead>[0]) {
        registryReads++;
        return registryRead(request);
      },
    };
    await runFileEffects.run(
      () => (effect, signal) => {
        effects.push(effect.kind);
        const work = worker.fileWork(effect, signal);
        if (signal === cancellation.signal) cancellation.abort(reason);
        return work;
      },
      async () => {
        const reference = await artifacts.publish({ ...input, content });
        expect(await store.getArtifactReference(input)).toEqual(reference);
        const bytes = await artifacts.readReference(
          { expectedStoreId: input.expectedStoreId, reference },
          registry,
        );
        expect(Buffer.from(bytes)).toEqual(content);
        const wrongOwner = await artifacts
          .readReference(
            {
              expectedStoreId: input.expectedStoreId,
              reference: { ...reference, subjectId: 'intruder' },
            },
            registry,
          )
          .catch((error: unknown) => error);
        expect(wrongOwner).toMatchObject({ code: 'artifact_scope_denied' });
        expect(registryReads).toBe(2);
        await expect(artifacts.read({ ...input, subjectId: 'intruder' })).rejects.toMatchObject({
          code: 'artifact_scope_denied',
        });
        expect(effects).toEqual(['publish-artifact', 'read-artifact']);
        const cancelled = { ...input, refId: 'cancelled', content, signal: cancellation.signal };
        const result = await artifacts.publish(cancelled).catch((error: unknown) => error);
        expect(result).toBe(reason);
        expect(effects.at(-1)).toBe('publish-artifact');
        expect(await store.getArtifactReference({ ...input, refId: cancelled.refId })).toBeNull();
      },
    );
  } finally {
    try {
      await Promise.all([worker.close(), reader?.close()]);
      await scheduler?.close();
    } finally {
      await close();
    }
  }
});

test('formal file worker stores only compressed model text and verifies cold logical bytes', async () => {
  const { artifacts, input, store, close } = await fixture(true, true);
  const worker = openAgentLoopThread({ sessionId: input.sessionId, runId: 'compact-body' });
  const body = Buffer.from(JSON.stringify({ metadata: 'metadata text 中文'.repeat(1500) }));
  const hash = createHash('sha256').update(body).digest('hex');
  const scope = { ...input, refId: 'model-body-' + hash, mediaType: 'application/json' };
  const effects: string[] = [];
  try {
    await runFileEffects.run(
      () => (effect, signal) => {
        effects.push(effect.kind);
        return worker.fileWork(effect, signal);
      },
      async () => {
        const ref = await artifacts.publishModelBody({ ...scope, content: body, images: [] });
        expect(ref.hash).toBe(hash);
        const parts = await store.getModelBodyParts({ ...scope, hash });
        expect(parts.some((part) => part.rawSize)).toBe(true);
        expect(parts.reduce((n, p) => n + p.size, 0)).toBeLessThan(body.length / 4);
        expect(
          Buffer.from(
            await artifacts.readReference({
              reference: ref,
              expectedStoreId: input.expectedStoreId,
            }),
          ),
        ).toEqual(body);
        expect(effects).toEqual(['publish-model-body', 'read-artifact']);
        const runtime = {
          options: { artifacts, store },
          publishBody,
        } as unknown as ThisParameterType<typeof sealSource>;
        const target = {
          command: {
            originStoreId: input.expectedStoreId,
            sessionId: input.sessionId,
            subjectId: input.subjectId,
          },
          signal: new AbortController().signal,
        } as unknown as Parameters<typeof sealSource>[0];
        const source = {
          kind: 'model_request',
          sources: [{ id: 'a', digest: hash, content: 'a'.repeat(20000) }],
          sourceIds: ['a'],
        };
        const sealed = (await sealSource.call(runtime, target, source)) as unknown as {
          sources: unknown[];
          sourceIds: string[];
          sourceBody: { reference: typeof ref };
        };
        expect(sealed.sources).toEqual([{ id: 'a', digest: hash }]);
        expect(sealed.sourceIds).toEqual(['a']);
        expect(
          JSON.parse(
            Buffer.from(
              await artifacts.readReference({
                reference: sealed.sourceBody.reference,
                expectedStoreId: input.expectedStoreId,
              }),
            ).toString(),
          ),
        ).toEqual(source);
        expect(effects.slice(2)).toEqual(['publish-model-body', 'read-artifact']);
      },
    );
  } finally {
    await worker.close();
    await close();
  }
});

test('file workers are shared between bursts, never across busy Runs, and retire while a Run waits', async () => {
  const f = await fixture(true);
  const scheduler = createAgentLoopScheduler();
  const parent = scheduler.open();
  const child = scheduler.open();
  const observed: Worker[] = [];
  const exited = new Set<Worker>();
  const post = Worker.prototype.postMessage;
  try {
    const content = Buffer.from('verified physical bytes');
    const ref = await f.artifacts.publish({ ...f.input, content });
    const work = {
      kind: 'read-artifact' as const,
      profilePath: join(f.root, 'new'),
      hash: ref.hash,
      size: ref.size,
    };
    Worker.prototype.postMessage = function (message, options) {
      if (message?.kind === 'file-effect') {
        observed.push(this);
        this.addEventListener('close', () => exited.add(this), { once: true });
      }
      return post.call(this, message, Array.isArray(options) ? { transfer: options } : options);
    };
    expect(Buffer.from(await parent.fileWork(work))).toEqual(content);
    expect(Buffer.from(await child.fileWork(work))).toEqual(content);
    expect(observed[1]).toBe(observed[0]);
    const reads = await Promise.all([parent.fileWork(work), child.fileWork(work)]);
    expect(reads.map((bytes) => Buffer.from(bytes))).toEqual([content, content]);
    expect(observed[2]).not.toBe(observed[3]);
    const deadline = Date.now() + 5000;
    while (exited.size < 2 && Date.now() < deadline) await Bun.sleep(25);
    expect(exited.size).toBe(2);
    expect(Buffer.from(await child.fileWork(work))).toEqual(content);
    expect(exited.has(observed[4]!)).toBe(false);
    await child.close();
    await expect(child.fileWork(work)).rejects.toThrow('agent_loop_thread_unavailable');
    const lastExit = Promise.withResolvers<void>();
    observed[4]!.addEventListener('close', () => lastExit.resolve(), { once: true });
    await parent.close();
    await lastExit.promise;
    expect(exited.size).toBe(3);
  } finally {
    Worker.prototype.postMessage = post;
    await Promise.all([parent.close(), child.close()]);
    await scheduler.close();
    await f.close();
  }
}, 15000);
