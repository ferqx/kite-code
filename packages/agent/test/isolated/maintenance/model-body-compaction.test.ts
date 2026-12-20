import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel } from '@kite-ai/ai';
import { privateDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../src/artifacts';
import { artifactPath } from '../../../src/artifacts-files';
import { canonicalJson } from '../../../src/json';
import {
  collectProfileGarbage,
  compactProfileModelBodies,
  createProfileBackup,
  restoreProfileBackup,
} from '../../../src/maintenance';
import { requireModelBodySpace } from '../../../src/model-body/archive-storage';
import { selectProfile } from '../../../src/profile';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import { modelBodyParts } from '../../../src/storage/sqlite/model-body-parts';
import type { ArtifactReference } from '../../../src/storage/types';

function mediaBytes(profile: string) {
  const root = join(profile, 'blobs');
  return readdirSync(root)
    .filter((prefix) => /^[a-f0-9]{2}$/.test(prefix))
    .flatMap((prefix) => readdirSync(join(root, prefix)).map((hash) => join(root, prefix, hash)))
    .reduce((sum, path) => sum + statSync(path).size, 0);
}

function digest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

test('reused images grow only by request metadata; legacy packing, cold reads, backup restore and GC preserve exact bytes', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kite-model-body-archives-')));
  const profile = { dataRoot: join(dir, 'data'), profile: 'original' };
  const restored = { ...profile, profile: 'restored' };
  const originalPath = selectProfile(profile).profilePath;
  const backupRoot = join(dir, 'backup');
  mkdirSync(backupRoot, { mode: 0o700 });
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store });
  const runtime = createRuntime({
    store,
    artifacts,
    model: createFixedModel([]),
    modelId: 'fixed',
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = { kind: 'session' as const, id: 's' };
  const common = { expectedStoreId, sessionId: 's', subjectId: 'owner', scope };
  const image = randomBytes(3 * 1024 * 1024 + 2);
  const data = image.toString('base64');
  const request = (requestId: string) =>
    Buffer.from(
      canonicalJson({
        modelId: 'fixed',
        requestId,
        messages: [
          { role: 'user', content: 'Read the image.', images: [{ mediaType: 'image/png', data }] },
          { role: 'assistant', content: 'Repeated original history. '.repeat(4096) },
        ],
        tools: [],
      }),
    );
  const bodies: { reference: ArtifactReference; bytes: Buffer }[] = [];
  try {
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        rootUri: pathToFileURL(dir).href,
        name: 'archive test',
      });
      await runtime.createSession({
        expectedStoreId,
        workspaceId: 'w',
        sessionId: 's',
        commandId: 'create',
        subjectId: 'owner',
        title: 'archive test',
      });
      await artifacts.publish({
        ...common,
        refId: 'input-image',
        mediaType: 'image/png',
        content: image,
      });
      const baseline = mediaBytes(originalPath);
      let logicalBytes = 0;
      for (let index = 0; index < 24; index++) {
        const bytes = request(`request-${index}`);
        logicalBytes += bytes.length;
        const reference = await artifacts.publishModelBody({
          ...common,
          refId: `model-body-${digest(bytes)}`,
          mediaType: 'application/json',
          content: bytes,
          images: [data],
        });
        expect(reference.hash).toBe(digest(bytes));
        expect(reference.size).toBe(String(bytes.length));
        expect(existsSync(artifactPath(originalPath, reference.hash))).toBe(false);
        bodies.push({ reference, bytes });
      }
      expect(mediaBytes(originalPath) - baseline).toBeLessThan(logicalBytes / 10);
      const last = bodies.at(-1)!;
      expect(
        digest(await artifacts.readReference({ expectedStoreId, reference: last.reference })),
      ).toBe(digest(last.bytes));
      const failure = await artifacts
        .readReference({
          expectedStoreId,
          reference: { ...last.reference, subjectId: 'another-user' },
        })
        .then(
          () => 'unexpected success',
          (error) => error.code,
        );
      expect(failure).toBe('artifact_scope_denied');

      const bytes = request('legacy-request');
      const reference = await artifacts.publish({
        ...common,
        refId: `model-body-${digest(bytes)}`,
        mediaType: 'application/json',
        content: bytes,
      });
      expect(existsSync(artifactPath(originalPath, reference.hash))).toBe(true);
      bodies.push({ reference, bytes });
      const retained = bodies[0]!;
      // Recreate the state after the manifest committed and before the obsolete
      // raw file was unlinked. A second pass must release the same raw body.
      await artifacts.publish({
        ...common,
        refId: retained.reference.id,
        mediaType: 'application/json',
        content: retained.bytes,
      });
      expect(existsSync(artifactPath(originalPath, retained.reference.hash))).toBe(true);
      const activeFailure = await compactProfileModelBodies({ profile, expectedStoreId }).then(
        () => 'unexpected success',
        (error) => error.code,
      );
      expect(activeFailure).toBe('owner_busy');
    } finally {
      await runtime.close();
    }
    const legacy = bodies.at(-1)!;
    const legacyPath = artifactPath(originalPath, legacy.reference.hash);
    const dbPath = selectProfile(profile).databasePath;
    const previousDbHash = digest(readFileSync(dbPath));
    const estimate = await compactProfileModelBodies({ profile, limit: 2 });
    expect(estimate.storeId).toBe(expectedStoreId);
    expect(estimate.selected).toBe(2);
    expect(Number(estimate.estimatedReclaimableBytes)).toBeGreaterThan(legacy.bytes.length * 0.9);
    expect(digest(readFileSync(dbPath))).toBe(previousDbHash);
    expect(existsSync(legacyPath)).toBe(true);
    const applied = await compactProfileModelBodies({
      profile,
      expectedStoreId,
      limit: 2,
      apply: true,
    });
    expect(applied.removedRawBytes).toBe(String(legacy.bytes.length + bodies[0]!.bytes.length));
    expect(existsSync(legacyPath)).toBe(false);
    expect(
      (await compactProfileModelBodies({ profile, expectedStoreId, apply: true })).selected,
    ).toBe(0);

    await collectProfileGarbage({ profile, expectedStoreId });
    const backup = await createProfileBackup({ profile, destinationRoot: backupRoot });
    expect(mediaBytes(backup.directory)).toBeLessThan(10 * 1024 * 1024);
    const target = await openSqliteStore(restored);
    const targetId = (await target.getMetadata()).storeId;
    await target.close();
    const result = await restoreProfileBackup({
      profile: restored,
      expectedStoreId: targetId,
      intent: 'replace_with_selected_backup',
      backup,
    });
    expect(result.outcome).toBe('restored');
    const recovered = await openSqliteStore({ ...restored, mode: 'readonly' });
    const reader = createArtifactStore({ profile: restored, store: recovered });
    try {
      const newId = (await recovered.getMetadata()).storeId;
      for (const body of [bodies[0]!, bodies.at(-2)!, legacy]) {
        const read = await reader.readReference({
          expectedStoreId: newId,
          reference: body.reference,
        });
        expect(digest(read)).toBe(digest(body.bytes));
      }
    } finally {
      await reader.close();
      await recovered.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 45_000);

test('insufficient space ends the original Run before Provider dispatch and keeps saved input', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kite-model-body-space-')));
  const profile = { dataRoot: join(dir, 'data'), profile: 'space' };
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store });
  const model = createFixedModel([]);
  const runtime = createRuntime({
    store,
    artifacts: {
      ...artifacts,
      async publishModelBody() {
        // Exercise the real volume preflight with a request larger than this test volume.
        requireModelBodySpace(selectProfile(profile).profilePath, 2 ** 50);
        throw Error('insufficient space was not rejected');
      },
    },
    model,
    modelId: 'fixed',
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'space',
      rootUri: pathToFileURL(dir).href,
    });
    await runtime.createSession({
      expectedStoreId,
      workspaceId: 'w',
      sessionId: 's',
      commandId: 'create',
      subjectId: 'owner',
      title: 'space',
    });
    const content = randomBytes(75 * 1024).toString('hex');
    await runtime.submitCommand({
      expectedStoreId,
      sessionId: 's',
      subjectId: 'owner',
      commandId: 'work',
      request: { kind: 'run.start', content },
    });
    await runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect((await store.getSessionState('s')).runs.at(-1)).toMatchObject({
      status: 'failed',
      reason: 'model_body_storage_full',
    });
    expect(model.requests).toHaveLength(0);
    expect(await store.listMessages('s')).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: 'user', content })]),
    );
  } finally {
    await runtime.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

test('formal private model text uses smaller physical parts while images, attachments, backup and cold reads remain exact', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kite-formal-text-')));
  const profile = { dataRoot: join(dir, 'data'), profile: 'source' };
  const path = selectProfile(profile).profilePath;
  try {
    const store = await openSqliteStore({ ...profile, compactDesktopHistory: true });
    const artifacts = createArtifactStore({ profile, store, compactModelBodies: true });
    const expectedStoreId = (await store.getMetadata()).storeId;
    const scope = { kind: 'session' as const, id: 's' };
    const common = { expectedStoreId, sessionId: 's', subjectId: 'owner', scope };
    const image = randomBytes(19000);
    const data = image.toString('base64');
    const bytes = Buffer.from(
      canonicalJson({
        modelId: 'test',
        requestId: '1',
        tools: [],
        messages: [
          {
            role: 'user',
            content: '中文 fixture '.repeat(6000),
            images: [{ mediaType: 'image/png', data }],
          },
        ],
      }),
    );
    let reference: ArtifactReference;
    try {
      await store.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'test',
        rootUri: pathToFileURL(dir).href,
      });
      await store.createSession({
        expectedStoreId,
        workspaceId: 'w',
        sessionId: 's',
        commandId: 'create',
        subjectId: 'owner',
        title: 'fixture',
      });
      const attachment = await artifacts.publish({
        ...common,
        refId: 'attachment',
        mediaType: 'image/png',
        content: image,
      });
      expect(readFileSync(artifactPath(path, attachment.hash))).toEqual(image);
      const legacy = Buffer.from(JSON.stringify({ text: 'old body '.repeat(16000) }));
      const original = {
        ...common,
        refId: 'model-body-' + digest(legacy),
        mediaType: 'application/json',
        content: legacy,
      };
      await artifacts.publish(original);
      const baseline = mediaBytes(path);
      expect((await artifacts.publishModelBody({ ...original, images: [] })).hash).toBe(
        digest(legacy),
      );
      expect(mediaBytes(path)).toBe(baseline);
      reference = await artifacts.publishModelBody({
        ...common,
        refId: 'model-body-' + digest(bytes),
        mediaType: 'application/json',
        content: bytes,
        images: [data],
      });
      expect(reference.hash).toBe(digest(bytes));
      expect(reference.size).toBe(String(bytes.length));
      expect(mediaBytes(path) - baseline).toBeLessThan(bytes.length / 4);
      using db = new Database(join(path, 'core.db'), { readonly: true });
      const parts = modelBodyParts(db, reference.hash);
      expect(parts.some((part) => part.rawSize && part.rawSize > part.size)).toBe(true);
      expect(
        parts.some(
          (part) => part.base64 && part.hash === attachment.hash && part.rawSize === undefined,
        ),
      ).toBe(true);
      expect(digest(await artifacts.readReference({ expectedStoreId, reference }))).toBe(
        reference.hash,
      );
    } finally {
      await artifacts.close();
      await store.close();
    }
    const backupRoot = join(dir, 'backup');
    privateDirectory(backupRoot);
    const backup = await createProfileBackup({ profile, destinationRoot: backupRoot });
    expect(mediaBytes(backup.directory)).toBe(mediaBytes(path));
    const cold = await openSqliteStore({ ...profile, mode: 'readonly' });
    const reader = createArtifactStore({ profile, store: cold });
    try {
      expect(digest(await reader.readReference({ expectedStoreId, reference }))).toBe(
        digest(bytes),
      );
    } finally {
      await reader.close();
      await cold.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
