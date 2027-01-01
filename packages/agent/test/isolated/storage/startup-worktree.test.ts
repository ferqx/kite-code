import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { canonicalJson, semanticDigest } from '../../../src/json';
import { openSqliteStore, preflightSqliteStore } from '../../../src/sqlite';
import type { Json, StartupRunRequest } from '../../../src/storage';
import { matchingSchema } from '../../../src/storage/sqlite/migrations';
import { supportedSchemas } from './schema-fixture';

const request: StartupRunRequest = {
  kind: 'run.start',
  content: 'original draft',
  selectedSkills: [],
};
const ownerId = 'startup-owner';

async function fixture() {
  const directory = temporaryDirectory('kite-startup-worktree-');
  const source = {
    rootUri: pathToFileURL(join(directory, 'source')).href,
    identity: { dev: '1', ino: '10' },
  };
  const options = { dataRoot: directory, profile: 'test' };
  const store = await openSqliteStore(options);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = { expectedStoreId, subjectId: 'user', sessionId: 'session' };
  const attempt = {
    ...scope,
    commandId: 'first',
    workspaceId: 'workspace',
    creationCommandId: 'create',
    title: '',
    startBranch: 'main',
  };
  await store.createWorkspace({
    expectedStoreId,
    id: attempt.workspaceId,
    rootUri: source.rootUri,
    name: 'source',
  });
  const trust = {
    expectedStoreId,
    subjectId: scope.subjectId,
    kind: 'workspace.trust' as const,
    scope: `workspace:${attempt.workspaceId}`,
  };
  async function setTrust(commandId: string, trusted: boolean) {
    const safeRequest = {
      scope: 'workspace',
      workspaceId: attempt.workspaceId,
      trusted,
      ifRevision: (await store.readHostControl(trust)).revision,
      canonicalIdentity: 'a'.repeat(64),
      scopeHashes: [],
      externalReadScopeDigest: 'b'.repeat(64),
    };
    const mutation = { ...trust, commandId, requestDigest: await semanticDigest(safeRequest) };
    await store.beginHostMutation({ ...mutation, safeRequest });
    await store.finishHostMutation({
      ...mutation,
      state: 'applied',
      receipt: { status: 'applied' },
    });
    return (await store.readHostControl(trust)).revision;
  }
  const trustRevision = await setTrust('allow-workspace', true);
  function submit(commandId: string, input: StartupRunRequest = request) {
    return {
      ...scope,
      commandId,
      request: input,
      source,
      targetUri: pathToFileURL(join(directory, 'managed', commandId)).href,
      baseOid: 'a'.repeat(40),
      trustRevision,
      evidence: { repository: 'proof' },
    };
  }
  async function ready(commandId: string, input?: StartupRunRequest) {
    const queued = await store.admitStartupWorktree(submit(commandId, input));
    const creating = await store.advanceStartupWorktree({
      ...scope,
      commandId,
      expectedRevision: queued.revision,
      change: { kind: 'creating', ownerId },
    });
    const identity = { dev: '1', ino: commandId === 'first' ? '20' : '30' };
    return store.advanceStartupWorktree({
      ...scope,
      commandId,
      expectedRevision: creating.revision,
      change: { kind: 'ready', ownerId, identity },
    });
  }
  return {
    options,
    store,
    scope,
    attempt,
    submit,
    ready,
    setTrust,
    source,
    databasePath: join(directory, 'test', 'core.db'),
    async close() {
      await store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('startup recovery pages accepted inputs and original Runs without picking up settled history', async () => {
  const f = await fixture();
  const { expectedStoreId, subjectId } = f.scope;
  try {
    async function prepare(sessionId: string, subject = subjectId) {
      const scope = { expectedStoreId, subjectId: subject, sessionId };
      await f.store.createSession({
        ...scope,
        commandId: `create-${sessionId}`,
        workspaceId: f.attempt.workspaceId,
        title: sessionId,
      });
      const commandId = `input-${sessionId}`;
      await f.store.acceptCommand({ ...scope, commandId, request });
      return { ...scope, commandId };
    }
    const cancelled = await prepare('a-cancelled');
    await f.store.cancelCommand({
      ...cancelled,
      targetCommandId: cancelled.commandId,
      commandId: 'cancel-input',
    });
    await prepare('b-other-subject', 'other');
    await prepare('c-queued');
    const active = await prepare('d-active');
    const owner = (await f.store.acquireSessionOwner(active.sessionId, 'prior-instance'))!;
    const run = await f.store.startRun({
      expectedStoreId,
      commandId: active.commandId,
      owner,
      configuration: {},
    });
    const page = (afterId: string, limit = 1) =>
      f.store.listStartupRecoveryTargets({ expectedStoreId, subjectId, afterId, limit });
    const queued = { sessionId: 'c-queued', ownerGeneration: '0', runId: null };
    const running = { sessionId: 'd-active', ownerGeneration: owner.generation, runId: run.id };
    expect(await page('', 20)).toEqual([queued, running]);
    expect(await page('')).toEqual([queued]);
    expect(await page('c-queued')).toEqual([running]);
    expect(await page('d-active')).toEqual([]);
    expect(await f.store.getCommand(cancelled.commandId)).toMatchObject({
      status: 'rejected',
      receipt: { outcome: 'cancelled_before_apply' },
    });
    expect(await f.store.getRun(run.id)).toMatchObject({ isActive: true });
  } finally {
    await f.close();
  }
});

test('startup recovery pages root Sessions with active children and keeps only original root Run IDs', async () => {
  const f = await fixture();
  const { expectedStoreId, subjectId } = f.scope;
  const db = new Database(f.databasePath);
  try {
    async function prepareRoot(sessionId: string, subject = subjectId, completed = false) {
      const identity = { expectedStoreId, sessionId, subjectId: subject };
      const commandId = `input-${sessionId}`;
      await f.store.createSession({
        ...identity,
        commandId: `create-${sessionId}`,
        workspaceId: f.attempt.workspaceId,
        title: sessionId,
      });
      await f.store.acceptCommand({ ...identity, commandId, request });
      const owner = (await f.store.acquireSessionOwner(sessionId, 'previous-startup'))!;
      const run = await f.store.startRun({ expectedStoreId, owner, commandId, configuration: {} });
      if (completed)
        await f.store.finishRun({
          expectedStoreId,
          owner,
          runId: run.id,
          status: 'completed',
          requirements: [],
        });
      return { identity, owner, run };
    }
    function addActiveChild(
      root: Awaited<ReturnType<typeof prepareRoot>>,
      childId: string,
      storeId = expectedStoreId,
    ) {
      const rootId = root.identity.sessionId;
      const selectionId = `selection-${childId}`;
      const commandId = `child-start-${childId}`;
      const work = [root.run.rootWorkCommandId, BigInt(root.run.rootWorkSeq)] as const;
      db.run(
        'INSERT INTO session(id,workspace_id,parent_id,root_id,title,context_selection_id) VALUES(?,?,?,?,?,?)',
        [childId, f.attempt.workspaceId, rootId, rootId, childId, selectionId],
      );
      db.run(
        `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,
          origin_store_id,root_work_command_id,root_work_seq)
          VALUES(?,?,1,'child.start',?,'fixture','{}','applied',?,?,?)`,
        [commandId, childId, root.identity.subjectId, storeId, ...work],
      );
      db.run(
        `INSERT INTO run(id,session_id,origin_command_id,origin_store_id,root_work_command_id,
          root_work_seq,status,is_active,config_json,started_at,context_selection_id)
          VALUES(?,?,?,?,?,?,'running',1,'{}','1',?)`,
        [`run-${childId}`, childId, commandId, storeId, ...work, selectionId],
      );
    }

    const active = await prepareRoot('a-active-root');
    const childOnly = await prepareRoot('b-child-only', subjectId, true);
    const foreign = await prepareRoot('c-foreign-store', subjectId, true);
    const otherSubject = await prepareRoot('d-other-subject', 'other', true);
    db.transaction(() => {
      addActiveChild(active, 'child-a');
      addActiveChild(childOnly, 'child-b1');
      addActiveChild(childOnly, 'child-b2');
      addActiveChild(foreign, 'child-c', 'restored-store');
      addActiveChild(otherSubject, 'child-d');
    })();

    const root = {
      sessionId: 'a-active-root',
      ownerGeneration: active.owner.generation,
      runId: active.run.id,
    };
    const pureChildren = {
      sessionId: 'b-child-only',
      ownerGeneration: childOnly.owner.generation,
      runId: null,
    };
    const page = (afterId: string, limit = 1) =>
      f.store.listStartupRecoveryTargets({ expectedStoreId, subjectId, afterId, limit });
    expect(await page('', 20)).toMatchObject([root, pureChildren]);
    expect(await page('')).toMatchObject([root]);
    expect(await page(root.sessionId)).toMatchObject([pureChildren]);
    expect(await page(pureChildren.sessionId)).toEqual([]);
  } finally {
    db.close();
    await f.close();
  }
});

test('authored startup messages belong to the published session before Git and enter context only at Run startup', async () => {
  const f = await fixture();
  const { store, scope, attempt } = f;
  const original = { ...attempt, content: request.content };
  try {
    const reserved = await store.reserveStartupWorktree(original);
    expect(await store.reserveStartupWorktree(original)).toEqual(reserved);
    expect(
      await store
        .reserveStartupWorktree({ ...original, content: 'changed' })
        .catch((error) => error),
    ).toMatchObject({ code: 'command_conflict' });
    const directorySessions = async () =>
      (
        await store.listSessionDirectory({
          expectedStoreId: scope.expectedStoreId,
          subjectId: scope.subjectId,
        })
      ).items.map(({ session }) => session.id);
    expect(await directorySessions()).toEqual([scope.sessionId]);
    expect(await store.getCommand(attempt.creationCommandId)).toMatchObject({ status: 'applied' });
    const [first, ...duplicates] = await store.listMessages(scope.sessionId);
    expect(duplicates).toEqual([]);
    expect(first).toMatchObject({
      role: 'user',
      runId: null,
      status: 'complete',
      content: request.content,
      originCommandId: attempt.commandId,
    });
    expect(await store.getMessageOrigin({ ...scope, messageId: first!.id })).toMatchObject({
      message: first,
      originStoreId: scope.expectedStoreId,
    });
    expect((await store.getModelContext(scope)).messages).toEqual([]);
    expect(
      await store.acceptCommand({ ...scope, commandId: 'bypass', request }).catch((error) => error),
    ).toMatchObject({ code: 'session_not_found' });
    expect(
      await store
        .admitStartupWorktree({
          ...f.submit(attempt.commandId),
          request: { ...request, content: 'changed' },
        })
        .catch((error) => error),
    ).toMatchObject({ code: 'command_conflict' });

    const beforeCancel = await store.getMetadata();
    const cleaning = await store.cancelStartupWorktree({
      ...attempt,
      cancellationCommandId: 'cancel-first',
    });
    expect(await store.listMessages(scope.sessionId)).toEqual([]);
    expect(await store.getMessageOrigin({ ...scope, messageId: first!.id })).toMatchObject({
      message: { content: '', id: first!.id, originCommandId: attempt.commandId },
      originStoreId: scope.expectedStoreId,
    });
    expect(await directorySessions()).toEqual([scope.sessionId]);
    expect(
      await store.listMessageChanges({
        ...scope,
        afterCursor: beforeCancel.lastChangeCursor,
        upperCursor: (await store.getMetadata()).lastChangeCursor,
      }),
    ).toMatchObject({ removedIds: [first!.id], messages: [] });
    const claimed = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: cleaning.revision,
      change: { kind: 'claimCleanup', ownerId },
    });

    const retry = { ...original, commandId: 'second' };
    await store.reserveStartupWorktree(retry);
    const [retryMessage] = await store.listMessages(scope.sessionId);
    expect(retryMessage!.id).not.toBe(first!.id);
    const ready = await f.ready(retry.commandId);
    await store.commitStartupWorktree({ ...retry, expectedRevision: ready.revision, ownerId });
    expect(
      await store.claimAutomaticSessionTitle({ ...scope, sourceCommandId: retry.commandId }),
    ).toMatchObject({
      command: { kind: 'session.rename', status: 'applied' },
      record: { value: { sourceCommandId: retry.commandId } },
    });
    const beforeRun = await store.getModelContext(scope);
    expect(beforeRun.messages).toEqual([]);
    const owner = (await store.acquireSessionOwner(scope.sessionId, 'runtime-owner'))!;
    const run = await store.startRun({ ...retry, owner, configuration: {} });
    expect(await store.getStartupWorktree(attempt)).toEqual(claimed);
    await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: claimed.revision,
      change: { kind: 'settled', ownerId },
    });
    expect(await store.listMessages(scope.sessionId)).toEqual([
      expect.objectContaining({
        id: retryMessage!.id,
        createdAt: retryMessage!.createdAt,
        runId: run.id,
        originCommandId: retry.commandId,
        content: request.content,
      }),
    ]);
    expect(
      (await store.getModelContext({ ...scope, upperSeq: beforeRun.highWaterSeq })).messages,
    ).toEqual([]);
    const activeContext = await store.getModelContext(scope);
    expect(activeContext.verifiedInputMessageIds).toEqual([retryMessage!.id]);
    expect(activeContext.messages.map(({ id }) => id)).toEqual([retryMessage!.id]);
    using db = new Database(f.databasePath, { readonly: true });
    const facts = db
      .query<{ trajectory_fact_json: string | null }, [string]>(
        "SELECT trajectory_fact_json FROM change_event WHERE object_id=? AND type='message.updated' ORDER BY cursor",
      )
      .all(retryMessage!.id)
      .map(({ trajectory_fact_json }) => JSON.parse(trajectory_fact_json ?? '{}').event);
    expect(facts.filter((event) => event?.kind === 'message')).toEqual([
      expect.objectContaining({ messageOriginStoreId: scope.expectedStoreId, runId: run.id }),
    ]);
  } finally {
    await f.close();
  }
});

test('a failed worktree keeps its authored message and cleanup while the same session retries', async () => {
  const f = await fixture();
  const { store, attempt, scope } = f;
  try {
    await store.reserveStartupWorktree({ ...attempt, content: request.content });
    const ready = await f.ready(attempt.commandId);
    const published = await store.listMessages(scope.sessionId);
    expect(published).toEqual([
      expect.objectContaining({
        role: 'user',
        content: request.content,
        status: 'complete',
        runId: null,
        originCommandId: attempt.commandId,
      }),
    ]);
    const beforeFailure = await store.getMetadata();
    const failure = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: ready.revision,
      change: { kind: 'cleaning', ownerId, reason: 'worktree_target_changed' },
    });
    expect(await store.listMessages(scope.sessionId)).toEqual(published);
    expect(
      await store.listMessageChanges({
        ...scope,
        afterCursor: beforeFailure.lastChangeCursor,
        upperCursor: (await store.getMetadata()).lastChangeCursor,
      }),
    ).toMatchObject({ removedIds: [], messages: published });
    expect(
      await store.cancelStartupWorktree({ ...attempt, cancellationCommandId: 'late-stop' }),
    ).toEqual(failure);
    expect(await store.getCommand('late-stop')).toBeNull();
    expect(failure).toMatchObject({
      state: 'cleaning',
      code: 'worktree_target_changed',
      cancellationCommandId: null,
      ownerId,
    });
    const reopened = await openSqliteStore({ ...f.options, mode: 'readonly' });
    try {
      expect(await reopened.listMessages(scope.sessionId)).toEqual(published);
      expect(await reopened.getMessageOrigin({ ...scope, messageId: published[0]!.id })).toEqual({
        message: published[0]!,
        originStoreId: scope.expectedStoreId,
        subjectId: scope.subjectId,
      });
      expect((await reopened.getModelContext(scope)).messages).toEqual([]);
    } finally {
      await reopened.close();
    }
    expect(await store.getCommand(attempt.commandId)).toBeNull();

    const input = { ...request, content: 'retry with a different request' };
    const retry = { ...attempt, commandId: 'retry', content: input.content };
    expect(await store.reserveStartupWorktree(retry)).toMatchObject({ state: 'reserved' });
    expect(
      await store.reserveStartupWorktree({ ...retry, commandId: 'extra' }).catch((error) => error),
    ).toMatchObject({ code: 'startup_worktree_changed' });
    const [original, replacement] = await store.listMessages(scope.sessionId);
    expect(original).toEqual(published[0]);
    expect(replacement?.id).not.toBe(original?.id);
    expect(
      await store
        .admitStartupWorktree({
          ...f.submit(retry.commandId, input),
          targetUri: ready.targetUri!,
        })
        .catch((error) => error),
    ).toMatchObject({ code: 'startup_worktree_target_conflict' });
    const retryReady = await f.ready(retry.commandId, input);
    expect(retryReady.targetUri).not.toBe(failure.targetUri);
    expect(
      await store.listStartupWorktrees({
        ...scope,
        pendingOnly: true,
      }),
    ).toEqual([failure, retryReady]);
    const roots = await store.listSessionExecutionRoots({ expectedStoreId: scope.expectedStoreId });
    expect(
      roots.roots
        .filter(({ epoch }) => epoch === '1')
        .map(({ effectiveRootUri }) => effectiveRootUri),
    ).toEqual([failure.targetUri!, retryReady.targetUri!]);
    await store.commitStartupWorktree({ ...retry, expectedRevision: retryReady.revision, ownerId });
    expect(await store.getStartupWorktree(attempt)).toEqual(failure);
    expect(
      await store.claimAutomaticSessionTitle({ ...scope, sourceCommandId: retry.commandId }),
    ).toMatchObject({ record: { value: { sourceCommandId: retry.commandId } } });
    const owner = (await store.acquireSessionOwner(scope.sessionId, 'runtime-owner'))!;
    const run = await store.startRun({ ...retry, owner, configuration: {} });
    expect(await store.listMessages(scope.sessionId)).toEqual([
      original,
      expect.objectContaining({ id: replacement!.id, content: input.content, runId: run.id }),
    ]);
    const context = await store.getModelContext(scope);
    expect(context.messages.map(({ id }) => id)).toEqual([replacement!.id]);
    expect(context.verifiedInputMessageIds).toEqual([replacement!.id]);
    const evidence = {
      cleanup: { outcome: 'retained', reason: 'worktree_allocation_unverified' },
    };
    const settled = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: failure.revision,
      change: { kind: 'settled', ownerId, evidence },
    });
    expect(settled).toMatchObject({
      state: 'failed',
      code: 'worktree_target_changed',
      cancellationCommandId: null,
      ownerId: null,
      evidence,
    });
    expect(await store.getSessionExecutionRoot({ sessionId: scope.sessionId })).toMatchObject({
      effectiveRootUri: retryReady.targetUri,
      identity: retryReady.identity,
    });
  } finally {
    await f.close();
  }
});

test.each([
  { migrationId: '0005-startup-worktrees', outcome: 'failure' },
  { migrationId: '0006-startup-worktree-failure-retry', outcome: 'cancellation' },
])('$migrationId with $outcome cleanup cannot resume on the current Store', async ({
  migrationId,
  outcome,
}) => {
  const f = await fixture();
  const { store, attempt } = f;
  try {
    await store.reserveStartupWorktree({ ...attempt, content: request.content });
    const ready = await f.ready(attempt.commandId);
    await (outcome === 'failure'
      ? await store.advanceStartupWorktree({
          ...attempt,
          expectedRevision: ready.revision,
          change: { kind: 'cleaning', ownerId, reason: 'worktree_target_changed' },
        })
      : await store.cancelStartupWorktree({
          ...attempt,
          cancellationCommandId: 'cancel-first',
        }));
    await store.close();

    const schemas = supportedSchemas();
    const previous = schemas.find(({ migrations }) => migrations.at(-1)?.id === migrationId)!;
    const latest = schemas.at(-1)!;
    {
      using database = new Database(f.databasePath);
      // Use the reviewed migration snapshots so later migrations cannot leave behind
      // unrelated indexes or triggers in this historical startup fixture.
      type SchemaObject = { name: string; type: string; sql: string };
      const before = JSON.parse(previous.schema) as SchemaObject[];
      const after = JSON.parse(latest.schema) as SchemaObject[];
      for (const { type, name, sql } of after) {
        if (before.some((entry) => entry.sql === sql)) continue;
        if (type === 'table') {
          // The startup fixture contains no model bodies or archived history.
          expect(database.query(`SELECT count(*) AS n FROM "${name}"`).get()).toEqual({ n: 0 });
        }
        database.exec(`DROP ${type} IF EXISTS "${name}"`);
      }
      for (const { name, sql } of [...before].reverse()) {
        const current = database.query('SELECT sql FROM sqlite_schema WHERE name=?').get(name);
        if (!current) database.exec(sql);
      }
      for (const { id } of latest.migrations.slice(previous.migrations.length)) {
        database.run('DELETE FROM schema_migration WHERE id=?', [id]);
      }
      expect(matchingSchema(database)).toBeUndefined();
    }
    writeFileSync(
      join(f.options.dataRoot, f.options.profile, 'profile.json'),
      JSON.stringify({ formatMajor: 1, schemaChecksum: previous.checksum }),
    );
    const original = readFileSync(f.databasePath);
    await expect(preflightSqliteStore(f.options)).rejects.toMatchObject({
      code: 'store_incompatible',
    });
    await expect(openSqliteStore(f.options)).rejects.toMatchObject({ code: 'store_incompatible' });
    expect(readFileSync(f.databasePath)).toEqual(original);
  } finally {
    await f.close();
  }
});

test('invalid attachment refs cannot erase the saved message or block a reserved failure', async () => {
  const f = await fixture();
  const { store, scope, attempt } = f;
  try {
    const reserved = await store.reserveStartupWorktree({ ...attempt, content: request.content });
    const published = await store.listMessages(scope.sessionId);
    const cleaning = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: reserved.revision,
      change: {
        kind: 'cleaning',
        ownerId,
        preparedInput: {
          ...request,
          files: [{ name: 'missing-verified-reference.txt', uri: 'file:///unverified.txt' }],
        },
      },
    });
    expect(cleaning).toMatchObject({ state: 'cleaning', code: 'worktree_create_failed' });
    const settled = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: cleaning.revision,
      change: { kind: 'settled', ownerId },
    });
    expect(settled).toMatchObject({ state: 'failed', request: null, targetUri: null });
    expect(await store.listMessages(scope.sessionId)).toEqual(published);
    expect((await store.getModelContext(scope)).messages).toEqual([]);
  } finally {
    await f.close();
  }
});

test('legacy reservations can retry while exact cancelled resources remain in cleanup', async () => {
  const f = await fixture();
  const peer = await openSqliteStore(f.options);
  const { store, scope, attempt, source } = f;
  try {
    const reserved = await store.reserveStartupWorktree(attempt);
    expect(await peer.reserveStartupWorktree(attempt)).toEqual(reserved);
    expect(await peer.getStartupWorktree({ ...attempt, subjectId: 'someone-else' })).toBeNull();
    expect(await store.listSessions()).toEqual([]);
    expect(
      await store.acceptCommand({ ...attempt, request }).catch((error) => error),
    ).toMatchObject({ code: 'command_conflict' });
    expect(
      await store.acceptCommand({ ...scope, commandId: 'bypass', request }).catch((error) => error),
    ).toMatchObject({ code: 'session_not_found' });
    const ready = await f.ready(attempt.commandId);
    expect(ready).toMatchObject({ state: 'ready', evidence: { repository: 'proof' }, request });
    expect(await peer.admitStartupWorktree(f.submit(attempt.commandId))).toEqual(ready);
    expect(
      await peer
        .admitStartupWorktree({
          ...f.submit(attempt.commandId),
          request: { kind: 'run.start', content: 'changed draft' },
        })
        .catch((error) => error),
    ).toMatchObject({ code: 'command_conflict' });
    expect(await store.getSessionExecutionRoot({ sessionId: scope.sessionId })).toMatchObject({
      epoch: '0',
      effectiveRootUri: source.rootUri,
    });
    expect(
      (await store.listSessionExecutionRoots({ expectedStoreId: scope.expectedStoreId })).roots,
    ).toContainEqual({
      sessionId: scope.sessionId,
      workspaceId: attempt.workspaceId,
      epoch: '1',
      effectiveRootUri: ready.targetUri!,
      identity: ready.identity,
    });
    const cleaning = await peer.cancelStartupWorktree({
      ...attempt,
      cancellationCommandId: 'cancel-first',
    });
    expect(cleaning).toMatchObject({
      state: 'cleaning',
      ownerId,
      cancellationCommandId: 'cancel-first',
    });
    expect(
      await store.cancelStartupWorktree({ ...attempt, cancellationCommandId: 'cancel-first' }),
    ).toEqual(cleaning);
    expect(
      await store
        .commitStartupWorktree({ ...attempt, ownerId, expectedRevision: ready.revision })
        .catch((error) => error),
    ).toMatchObject({ code: 'startup_worktree_changed' });
    expect(await store.getCommand(attempt.commandId)).toBeNull();
    expect(
      await store
        .commitStartupWorktree({ ...attempt, ownerId, expectedRevision: cleaning.revision })
        .catch((error) => error),
    ).toMatchObject({ code: 'startup_worktree_changed' });

    const retry = { ...attempt, commandId: 'second' };
    const proposed = await store.reserveStartupWorktree(retry);
    expect(proposed.creationCommandId).toBe(attempt.creationCommandId);
    expect(await store.getCommand(attempt.creationCommandId)).toMatchObject({
      request: { firstInputCommandId: attempt.commandId },
    });
    expect(
      await peer.reserveStartupWorktree({ ...attempt, commandId: 'extra' }).catch((error) => error),
    ).toMatchObject({ code: 'startup_worktree_changed' });
    expect(
      await store
        .admitStartupWorktree({ ...f.submit(retry.commandId), targetUri: ready.targetUri! })
        .catch((error) => error),
    ).toMatchObject({ code: 'startup_worktree_target_conflict' });
    const prepared = await f.ready(retry.commandId);
    expect(prepared.targetUri).not.toBe(ready.targetUri);
    expect(await peer.listStartupWorktrees({ ...scope, pendingOnly: true })).toEqual([
      cleaning,
      prepared,
    ]);
    expect(
      (await store.listSessionExecutionRoots({ expectedStoreId: scope.expectedStoreId })).roots
        .filter(({ epoch }) => epoch === '1')
        .map(({ effectiveRootUri }) => effectiveRootUri),
    ).toEqual([ready.targetUri!, prepared.targetUri!]);
    const input = { ...retry, expectedRevision: prepared.revision, ownerId };
    const committed = await peer.commitStartupWorktree(input);
    expect(await store.commitStartupWorktree(input)).toEqual(committed);
    expect(await store.getStartupWorktree(attempt)).toEqual(cleaning);
    const settled = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: cleaning.revision,
      change: { kind: 'settled', ownerId },
    });
    expect(settled).toMatchObject({
      state: 'cancelled',
      cancellationCommandId: 'cancel-first',
      ownerId: null,
      targetUri: ready.targetUri,
    });
    expect(await peer.listStartupWorktrees({ ...scope, pendingOnly: true })).toEqual([]);
    expect(
      (await store.listSessionExecutionRoots({ expectedStoreId: scope.expectedStoreId })).roots
        .filter(({ epoch }) => epoch === '1')
        .map(({ effectiveRootUri }) => effectiveRootUri),
    ).toEqual([prepared.targetUri!]);
    expect(
      await peer.cancelStartupWorktree({ ...attempt, cancellationCommandId: 'cancel-first' }),
    ).toEqual(settled);
    expect(await store.getCommand(retry.commandId)).toMatchObject({
      status: 'accepted',
      request,
      requestDigest: createHash('sha256')
        .update(canonicalJson(request as unknown as Json))
        .digest('hex'),
    });
    expect(await store.getSessionExecutionRoot({ sessionId: scope.sessionId })).toMatchObject({
      epoch: '1',
      effectiveRootUri: prepared.targetUri,
      identity: prepared.identity,
    });
    expect(
      await store.getSessionExecutionRoot({ sessionId: scope.sessionId, epoch: '0' }),
    ).toMatchObject({ effectiveRootUri: source.rootUri, identity: source.identity });
    expect(await store.listSessions()).toEqual([]);
    expect(
      await store.listStartupRecoveryTargets({ ...scope, afterId: '', limit: 20 }),
    ).toContainEqual({ sessionId: scope.sessionId, ownerGeneration: '0', runId: null });
    const owner = (await store.acquireSessionOwner(scope.sessionId, 'runtime-owner'))!;
    await store.startRun({
      expectedStoreId: scope.expectedStoreId,
      commandId: retry.commandId,
      owner,
      configuration: {},
    });
    expect((await store.listSessions()).map(({ id }) => id)).toEqual([scope.sessionId]);
    expect(
      (
        await store.listSessionDirectory({
          expectedStoreId: scope.expectedStoreId,
          subjectId: scope.subjectId,
        })
      ).items.map(({ session }) => session.id),
    ).toEqual([scope.sessionId]);
    expect((await store.listStartupWorktrees(scope)).map(({ state }) => state)).toEqual([
      'cancelled',
      'accepted',
    ]);
  } finally {
    await peer.close();
    await f.close();
  }
});

test('a failed input insertion rolls back the new root, ownership transfer, and change cursor', async () => {
  const f = await fixture();
  const { store, attempt } = f;
  const physical = new Database(f.databasePath);
  try {
    await store.reserveStartupWorktree(attempt);
    const ready = await f.ready(attempt.commandId);
    const commit = { ...attempt, ownerId, expectedRevision: ready.revision };
    physical.run(`CREATE TRIGGER fail_startup_input BEFORE INSERT ON command WHEN new.id='first'
      BEGIN SELECT RAISE(ABORT,'injected_startup_input'); END`);
    const cursor = (await store.getMetadata()).lastChangeCursor;
    const failure = await store.commitStartupWorktree(commit).catch((error) => error);
    expect(failure.message).toContain('injected_startup_input');
    expect(await store.getStartupWorktree(attempt)).toEqual(ready);
    expect(await store.getCommand(attempt.commandId)).toBeNull();
    expect(await store.getSessionExecutionRoot({ sessionId: attempt.sessionId })).toMatchObject({
      epoch: '0',
    });
    expect((await store.getMetadata()).lastChangeCursor).toBe(cursor);
    physical.run('DROP TRIGGER fail_startup_input');
    await f.setTrust('revoke-workspace', false);
    const denied = await store.commitStartupWorktree(commit).catch((error) => error);
    expect(denied).toMatchObject({
      code: 'workspace_trust_changed',
    });
    expect(await store.getStartupWorktree(attempt)).toEqual(ready);
    expect(await store.getSessionExecutionRoot({ sessionId: attempt.sessionId })).toMatchObject({
      epoch: '0',
    });
  } finally {
    physical.close();
    await f.close();
  }
});

test('a racing stop affects only the original accepted input and never rolls back root handoff', async () => {
  const f = await fixture();
  const peer = await openSqliteStore(f.options);
  try {
    const { store, attempt, scope } = f;
    await store.reserveStartupWorktree(attempt);
    const ready = await f.ready(attempt.commandId);
    const committed = await store.commitStartupWorktree({
      ...attempt,
      expectedRevision: ready.revision,
      ownerId,
    });
    expect(committed.state).toBe('accepted');
    expect(
      await peer.cancelStartupWorktree({
        ...attempt,
        cancellationCommandId: 'local-after-handoff',
        continueInWorkspace: true,
      }),
    ).toEqual(committed);
    expect(await store.getCommand(attempt.commandId)).toMatchObject({ status: 'accepted' });
    expect(await store.getCommand('local-after-handoff')).toBeNull();
    const stopped = await peer.cancelStartupWorktree({
      ...attempt,
      cancellationCommandId: 'cancel-accepted',
    });
    expect(stopped).toMatchObject({
      state: 'accepted',
      ownerId: null,
      cancellationCommandId: 'cancel-accepted',
    });
    expect(await store.getCommand(attempt.commandId)).toMatchObject({
      status: 'rejected',
      receipt: { outcome: 'cancelled_before_apply' },
    });
    expect(await store.getCommand('cancel-accepted')).toMatchObject({
      kind: 'command.cancel',
      request: { kind: 'command.cancel', targetCommandId: attempt.commandId },
    });
    expect(await store.getSessionExecutionRoot({ sessionId: scope.sessionId })).toMatchObject({
      epoch: '1',
      effectiveRootUri: ready.targetUri,
    });
    expect(await store.listSessions()).toEqual([]);
    const nextInput = { ...scope, commandId: 'next-ordinary', request };
    expect(await store.acceptCommand(nextInput)).toMatchObject({ status: 'accepted' });
    const owner = (await store.acquireSessionOwner(scope.sessionId, 'runtime-owner'))!;
    await store.startRun({
      expectedStoreId: scope.expectedStoreId,
      commandId: nextInput.commandId,
      owner,
      configuration: {},
    });
    expect((await store.listSessions()).map(({ id }) => id)).toEqual([scope.sessionId]);
    expect(await store.getSessionExecutionRoot({ sessionId: scope.sessionId })).toMatchObject({
      epoch: '1',
      effectiveRootUri: ready.targetUri,
    });
  } finally {
    await peer.close();
    await f.close();
  }
});

const localRequest = { ...request, content: 'long local instruction '.repeat(150) };
test('continuing in the project fences the ready worktree and adopts the same first message', async () => {
  const request = localRequest;
  const f = await fixture();
  const peer = await openSqliteStore({ ...f.options, compactDesktopHistory: true });
  const { store, attempt, scope, source } = f;
  const commandId = 'continue-in-project';
  const local = {
    ...attempt,
    local: {
      commandId,
      input: { request, trustRevision: f.submit(attempt.commandId).trustRevision },
    },
  };
  try {
    await store.reserveStartupWorktree({ ...attempt, content: request.content });
    const [authored] = await store.listMessages(scope.sessionId);
    if (!authored) throw Error('missing authored message');
    const ready = await f.ready(attempt.commandId, request);
    const switching = await peer.cancelStartupWorktree({
      ...attempt,
      cancellationCommandId: commandId,
      continueInWorkspace: true,
    });
    expect(switching).toMatchObject({ state: 'cleaning', cancellationCommandId: commandId });
    expect(await store.listMessages(scope.sessionId)).toEqual([authored]);
    expect(await store.getWorkingInputRoot({ ...scope, commandId })).toMatchObject({
      rootUri: source.rootUri,
    });
    expect(
      await store.acceptCommand({ ...scope, commandId, request }).catch((error) => error),
    ).toMatchObject({
      code: 'session_not_found',
    });
    expect(
      await store
        .commitStartupWorktree({ ...attempt, ownerId, expectedRevision: ready.revision })
        .catch((error) => error),
    ).toMatchObject({ code: 'startup_worktree_changed' });
    expect(
      await store
        .commitStartupWorktree({ ...local, local: { ...local.local, commandId: 'other' } })
        .catch((error) => error),
    ).toMatchObject({ code: 'startup_worktree_changed' });
    expect(
      await store
        .commitStartupWorktree({
          ...local,
          local: {
            commandId,
            input: { ...local.local.input, request: { ...request, content: 'Changed' } },
          },
        })
        .catch((error) => error),
    ).toMatchObject({ code: 'command_conflict' });
    const completed = await peer.commitStartupWorktree(local);
    expect(await store.commitStartupWorktree(local)).toEqual(completed);
    expect(await store.getCommand(attempt.commandId)).toBeNull();
    expect(await store.getCommand(commandId)).toMatchObject({ status: 'accepted' });
    expect(await store.getSessionExecutionRoot({ sessionId: scope.sessionId })).toMatchObject({
      epoch: '0',
      effectiveRootUri: source.rootUri,
    });
    expect(await store.listMessages(scope.sessionId)).toHaveLength(1);
    const owner = (await store.acquireSessionOwner(scope.sessionId, 'runtime-owner'))!;
    const run = await store.startRun({ ...scope, commandId, owner, configuration: {} });
    const message = {
      id: authored.id,
      createdAt: authored.createdAt,
      content: authored.content,
      runId: run.id,
      originCommandId: commandId,
      sourceIds: [commandId],
    };
    expect(await store.listMessages(scope.sessionId)).toEqual([expect.objectContaining(message)]);
    expect((await store.getModelContext(scope)).messages).toEqual([
      expect.objectContaining(message),
    ]);
    const settled = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: completed.revision,
      change: { kind: 'settled', ownerId },
    });
    expect(settled).toMatchObject({ state: 'cancelled', code: completed.code });
    expect(await store.commitStartupWorktree(local)).toEqual(settled);
  } finally {
    await peer.close();
    await f.close();
  }
});

test('an owned preflight failure stays durable, with no provisional input or worker dispatch', async () => {
  const f = await fixture();
  try {
    const { store, attempt, scope } = f;
    const reserved = await store.reserveStartupWorktree(attempt);
    const cleaning = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: reserved.revision,
      change: { kind: 'cleaning', ownerId, reason: 'worktree_branch_unavailable' },
    });
    expect(await store.getStartupWorktreeWorkingInputs({ ...attempt, ownerId })).toEqual([]);
    const failed = await store.advanceStartupWorktree({
      ...attempt,
      expectedRevision: cleaning.revision,
      change: { kind: 'settled', ownerId },
    });
    expect(failed).toMatchObject({
      state: 'failed',
      ownerId: null,
      code: 'worktree_branch_unavailable',
      request: null,
    });
    const cold = await openSqliteStore({ ...f.options, mode: 'readonly' });
    try {
      expect(await cold.getStartupWorktree(attempt)).toEqual(failed);
      expect(await cold.listStartupWorktrees({ ...scope, pendingOnly: true })).toEqual([]);
      expect(await cold.getCommand(attempt.commandId)).toBeNull();
      expect(await cold.listSessions()).toEqual([]);
    } finally {
      await cold.close();
    }
  } finally {
    await f.close();
  }
});

test('linked removal fences concurrent input and keeps the original chat on an unknown outcome', async () => {
  const f = await fixture();
  try {
    const { store, attempt, scope } = f;
    await store.reserveStartupWorktree(attempt);
    const ready = await f.ready(attempt.commandId);
    const accepted = await store.commitStartupWorktree({
      ...attempt,
      expectedRevision: ready.revision,
      ownerId,
    });
    const snapshot = async () => {
      const s = (await store.getSession(scope.sessionId))!;
      return { revision: s.controlRevision, nextSeq: s.nextSeq };
    };
    const token = 'c'.repeat(64);
    const reserve = async (expectedRevision: string) =>
      store.advanceStartupWorktree({
        ...scope,
        commandId: attempt.commandId,
        expectedRevision,
        change: { kind: 'reserveRemoval', token, ownerId, sessionSnapshot: await snapshot() },
      });
    expect(
      await reserve(accepted.revision).then(
        () => '',
        (e) => e.code,
      ),
    ).toBe('worktree_occupied');
    const stopped = await store.cancelStartupWorktree({
      ...attempt,
      cancellationCommandId: 'stop-before-remove',
    });
    const pending = await reserve(stopped.revision);
    const input = { ...scope, commandId: 'new-message', request };
    expect(
      await store.acceptCommand(input).then(
        () => '',
        (e) => e.code,
      ),
    ).toBe('execution_root_remove_pending');
    expect(await store.getCommand('new-message')).toBeNull();
    await store.advanceStartupWorktree({
      ...scope,
      commandId: attempt.commandId,
      expectedRevision: pending.revision,
      change: { kind: 'finishRemoval', token, ownerId, removed: false, unknown: true },
    });
    expect((await store.getSession(scope.sessionId))!.deletedAt).toBeNull();
  } finally {
    await f.close();
  }
});
