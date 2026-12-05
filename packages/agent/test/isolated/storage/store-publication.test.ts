import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { semanticDigest } from '../../../src/json';
import { selectProfile } from '../../../src/platform/profile';
import {
  openSqliteStore,
  publishWithIdleSqliteStore,
  publishWithVerifiedSqliteStore,
  type StorePublicationIdleMcpCarrier,
} from '../../../src/sqlite';

test('a host publication and peer admission contend for the same real Store writer', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-store-publication-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owner' });
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const peer = new Database(profile.databasePath);
  peer.run('PRAGMA busy_timeout=0');
  let published = 0;
  const publish = () => {
    // Once idle has been observed, an unrelated writer cannot open the admission gap.
    expect(() => peer.run('BEGIN IMMEDIATE')).toThrow('database is locked');
    published++;
    return undefined;
  };
  try {
    await expect(
      publishWithIdleSqliteStore(profile, { expectedStoreId: 'elsewhere' }, publish),
    ).rejects.toMatchObject({ code: 'store_identity_mismatch' });
    const cancelled = AbortSignal.abort(Error('fixture_cancelled'));
    await expect(
      publishWithIdleSqliteStore(profile, { expectedStoreId, signal: cancelled }, publish),
    ).rejects.toThrow('fixture_cancelled');
    peer.run('BEGIN IMMEDIATE');
    try {
      await expect(
        publishWithIdleSqliteStore(profile, { expectedStoreId }, publish),
      ).rejects.toMatchObject({ code: 'store_publication_busy' });
      await expect(
        publishWithVerifiedSqliteStore(profile, { expectedStoreId }, publish),
      ).rejects.toMatchObject({ code: 'store_publication_busy' });
    } finally {
      peer.run('ROLLBACK');
    }
    expect(published).toBe(0);
    await publishWithIdleSqliteStore(profile, { expectedStoreId }, publish);
    await publishWithVerifiedSqliteStore(profile, { expectedStoreId }, publish);
    expect(published).toBe(2);
    peer.run('BEGIN IMMEDIATE');
    const abort = new AbortController();
    const cancelledWait = publishWithVerifiedSqliteStore(
      profile,
      { expectedStoreId, waitForWriter: true, signal: abort.signal },
      publish,
    );
    await Bun.sleep(60);
    abort.abort();
    await expect(cancelledWait).rejects.toMatchObject({ name: 'AbortError' });
    expect(published).toBe(2);
    const waiting = publishWithVerifiedSqliteStore(
      profile,
      { expectedStoreId, waitForWriter: true },
      publish,
    );
    await Bun.sleep(60);
    expect(published).toBe(2);
    peer.run('ROLLBACK');
    await waiting;
    expect(published).toBe(3);
  } finally {
    peer.close(true);
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a confirmed publication observes earlier admitted work anywhere in the Profile', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-profile-publication-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owner' });
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const sessionId = 'other-workspace-session';
  const subjectId = 'owner';
  const scope = { expectedStoreId, sessionId, subjectId };
  const neverPublish = () => {
    throw Error('fixture_attempted_publication');
  };
  const verifyBusy = () =>
    expect(
      publishWithIdleSqliteStore(profile, { expectedStoreId }, neverPublish),
    ).rejects.toMatchObject({ code: 'store_publication_active_work' });
  try {
    await store.createWorkspace({
      expectedStoreId,
      id: 'first',
      rootUri: 'file:///first',
      name: 'first',
    });
    await store.createWorkspace({
      expectedStoreId,
      id: 'other',
      rootUri: 'file:///other',
      name: 'other',
    });
    await store.createSession({
      ...scope,
      commandId: 'create',
      workspaceId: 'other',
      title: 'other',
    });
    const commandId = 'pending';
    await store.acceptCommand({
      ...scope,
      commandId,
      request: { kind: 'run.start', content: 'earlier work' },
    });
    await verifyBusy();
    const owner = (await store.acquireSessionOwner(sessionId, 'instance'))!;
    const run = await store.startRun({ expectedStoreId, owner, commandId, configuration: {} });
    expect(run.isActive).toBe(true);
    await verifyBusy();
    expect((await store.getRun(run.id))?.isActive).toBe(true);
  } finally {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('only an exact detached MCP carrier reserved under the writer lock is excluded from publication work', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-publication-mcp-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owner' });
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const sessionId = 'owned-session';
  const subjectId = 'owner';
  const scope = { expectedStoreId, sessionId, subjectId };
  const peer = new Database(profile.databasePath);
  peer.run('PRAGMA busy_timeout=0');
  const configDigest = 'a'.repeat(64);
  let publications = 0;
  const neverPublish = () => {
    throw Error('unexpected_fixture_publication');
  };
  const verifyBusy = (proofs: readonly StorePublicationIdleMcpCarrier[]) =>
    expect(
      publishWithIdleSqliteStore(
        profile,
        { expectedStoreId, readIdleMcpCarriers: () => proofs },
        neverPublish,
      ),
    ).rejects.toMatchObject({ code: 'store_publication_active_work' });
  try {
    await store.createWorkspace({
      expectedStoreId,
      id: 'workspace',
      rootUri: 'file:///workspace',
      name: 'workspace',
    });
    await store.createSession({
      ...scope,
      commandId: 'create',
      workspaceId: 'workspace',
      title: 'workspace',
    });
    const owner = (await store.acquireSessionOwner(sessionId, 'host'))!;
    const startCarrier = async (key: string): Promise<StorePublicationIdleMcpCarrier> => {
      const commandId = `connect-${key}`;
      const parentExecutionId = `parent-${key}`;
      const extensionId = 'builtin.mcp';
      const actionId = 'mcp.connect';
      const serverId = `server-${key}`;
      const input = { serverId, key };
      const jobInput = { serverId, configDigest, originStoreId: expectedStoreId, key };
      await store.acceptCommand({
        ...scope,
        commandId,
        request: { kind: 'extension.invoke', extensionId, actionId, definitionVersion: '1', input },
      });
      const source = {
        kind: 'action_decision',
        commandId,
        extensionId,
        actionId,
        definitionVersion: '1',
        preparedDigest: await semanticDigest(input),
      };
      await store.planAction({
        expectedStoreId,
        owner,
        commandId,
        executionId: parentExecutionId,
        extensionId,
        definitionId: `${extensionId}/${actionId}`,
        definitionVersion: '1',
        input,
        decisionSource: source,
      });
      const dispatch = async (executionId: string, value: Record<string, string>) =>
        store.markDispatching({
          expectedStoreId,
          owner,
          executionId,
          authorization: {
            allowed: true,
            revision: '0',
            definitionVersion: '1',
            inputDigest: await semanticDigest(value),
          },
          requirements: [],
          freshness: { checked: true, source },
        });
      await dispatch(parentExecutionId, input);
      const operation = await store.ensureOperation({
        expectedStoreId,
        owner,
        sessionId,
        extensionId,
        originCommandId: commandId,
        parentExecutionId,
        operationKey: `connection/${serverId}/${key}`,
        cancellation: 'detached',
        request: {
          kind: 'job',
          definitionId: 'mcp.source.connection',
          definitionVersion: '1',
          input: jobInput,
        },
      });
      const executionId = operation.executionId!;
      await dispatch(executionId, jobInput);
      await store.markRunning({
        expectedStoreId,
        owner,
        executionId,
        reference: {
          executionId,
          serverId,
          configDigest,
          scopeId: JSON.stringify([expectedStoreId, sessionId, serverId]),
        },
      });
      await store.applyExtensionAction({
        expectedStoreId,
        owner,
        executionId: parentExecutionId,
        extensionId,
        status: 'succeeded',
        result: {},
      });
      return {
        originStoreId: expectedStoreId,
        sessionId,
        executionId,
        commandId: operation.commandId,
        serverId,
        configDigest,
      };
    };
    const original = await startCarrier('original');
    expect((await store.getExecution(original.executionId))?.status).toBe('running');
    await verifyBusy([]);
    for (const wrong of [
      { originStoreId: 'foreign-store' },
      { sessionId: 'other-session' },
      { executionId: 'other-execution' },
      { commandId: 'other-command' },
      { serverId: 'other-server' },
      { configDigest: 'b'.repeat(64) },
    ])
      await verifyBusy([{ ...original, ...wrong }]);
    await verifyBusy([original, original]);

    let reads = 0;
    let yielded = false;
    await publishWithIdleSqliteStore(
      profile,
      {
        expectedStoreId,
        readIdleMcpCarriers: () => {
          expect(() => peer.run('BEGIN IMMEDIATE')).toThrow('database is locked');
          queueMicrotask(() => {
            yielded = true;
          });
          reads++;
          return [original];
        },
      },
      () => {
        expect(reads).toBe(1);
        expect(yielded).toBe(false);
        publications++;
        return undefined;
      },
    );
    expect(publications).toBe(1);
    expect(yielded).toBe(true);

    const pendingId = 'pending-work';
    await store.acceptCommand({
      ...scope,
      commandId: pendingId,
      request: { kind: 'run.start', content: 'other work' },
    });
    await verifyBusy([original]);
    const activeRun = await store.startRun({
      expectedStoreId,
      owner,
      commandId: pendingId,
      configuration: {},
    });
    expect(activeRun.isActive).toBe(true);
    await verifyBusy([original]);
    await store.finishRun({
      expectedStoreId,
      owner,
      runId: activeRun.id,
      status: 'failed',
      requirements: [],
    });

    const unrelated = await startCarrier('unrelated');
    await verifyBusy([original]);
    await store.cancelCommand({
      ...scope,
      commandId: 'cancel-unrelated',
      targetCommandId: unrelated.commandId,
    });
    expect((await store.getExecution(unrelated.executionId))?.cancelRequestedAt).not.toBeNull();
    await verifyBusy([original, unrelated]);
    await store.finishExecution({
      expectedStoreId,
      owner,
      executionId: unrelated.executionId,
      status: 'outcome_unknown',
      result: { outcome: 'outcome_unknown' },
    });
    await verifyBusy([original]);
    await verifyBusy([original, unrelated]);
    expect((await store.getExecution(unrelated.executionId))?.status).toBe('outcome_unknown');
    expect(publications).toBe(1);
  } finally {
    peer.close(true);
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
