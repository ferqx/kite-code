import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { openSqliteStore } from '../../../src/sqlite';

async function fixture() {
  const root = temporaryDirectory('kite-auto-policy-');
  const store = await openSqliteStore({ dataRoot: root, profile: 'new' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await store.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: 'file:///fixture',
    name: 'Fixture',
  });
  await store.createSession({
    expectedStoreId,
    subjectId: 'owner',
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'Fixture',
  });
  await store.acceptCommand({
    expectedStoreId,
    subjectId: 'owner',
    commandId: 'work',
    sessionId: 's',
    request: { kind: 'run.start', content: 'Authorized fixture task' },
  });
  const owner = (await store.acquireSessionOwner('s', 'host'))!;
  const owned = { expectedStoreId, owner };
  const run = await store.startRun({
    ...owned,
    commandId: 'work',
    configuration: {
      tools: [{ id: 'shell.execute', version: '1', extensionId: 'builtin.shell' }],
    },
  });
  const source = { kind: 'host_intent', commandId: 'work' };
  const ids = new Map<string, string>();
  async function plan(id: string, kind: 'tool' | 'job' = 'tool', parentExecutionId?: string) {
    let executionId = id,
      originCommandId = 'work';
    if (kind === 'job') {
      const ref = await store.ensureOperation({
        ...owned,
        sessionId: 's',
        extensionId: 'builtin.shell',
        originCommandId: 'work',
        parentExecutionId: parentExecutionId!,
        operationKey: id,
        request: {
          kind: 'job',
          definitionId: 'shell.command',
          definitionVersion: '1',
          input: { command: 'printf fixture', key: id },
        },
      });
      executionId = ref.executionId!;
      originCommandId = ref.commandId;
      ids.set(id, executionId);
    }
    return store.planExecution({
      ...owned,
      executionId,
      sessionId: 's',
      runId: kind === 'job' ? null : run.id,
      originCommandId,
      stepId: kind === 'job' ? `operation-${originCommandId}` : id,
      callId: kind === 'job' ? originCommandId : id,
      kind,
      definitionId: kind === 'tool' ? 'shell.execute' : 'shell.command',
      definitionVersion: '1',
      input: { command: 'printf fixture', key: id },
      decisionSource: source,
      ...(parentExecutionId ? { parentExecutionId } : {}),
    });
  }
  return {
    root,
    store,
    owned,
    plan,
    close: async () => {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('policy logs preserve append-time source identity, finite scopes and status through current drift and cold reads', async () => {
  const f = await fixture();
  try {
    // Reproduce the historical event envelope in a private database. New
    // writers cannot mint the former model grant to produce these rows.
    await f.plan('second');
    const proof = { policyEvidenceId: 'original-evidence' };
    const nested = { policyEvidenceId: 'nested-evidence' };
    const checked = { execution: { id: 'original-check' } };
    const historical = new Database(join(f.root, 'new', 'core.db'));
    try {
      for (const [targetExecutionId, policyEvidenceId, reason, source] of [
        [
          'second',
          proof.policyEvidenceId,
          'reused_approval',
          { kind: 'check', id: checked.execution.id, targetExecutionId: 'first' },
        ],
        [
          'nested',
          nested.policyEvidenceId,
          'parent_review',
          { kind: 'policy', id: proof.policyEvidenceId },
        ],
      ] as const) {
        const scope = { filesystem: 'full_access', network: 'internet' };
        const policy = {
          targetExecutionId,
          policyEvidenceId,
          reason,
          source,
          requestedScope: scope,
          effectiveScope: scope,
        };
        const record = {
          format: 'kite.session-log',
          version: 1,
          occurredAt: Date.now(),
          snapshot: {
            category: 'execution',
            recordedStatus: 'planned',
            details: {
              executionId: targetExecutionId,
              kind: targetExecutionId === 'second' ? 'tool' : 'job',
              policy,
            },
            modelExecutionId: null,
            modelInputDigest: null,
          },
          payload: policy,
        };
        historical.run(
          "INSERT INTO change_event(scope_session_id,object_id,revision,type,payload_json) VALUES('s',?,1,'authorization.policy',?)",
          [targetExecutionId, JSON.stringify(record)],
        );
      }
      historical.run(
        'UPDATE storage_meta SET last_change_cursor=(SELECT max(cursor) FROM change_event)',
      );
    } finally {
      historical.close();
    }
    const query = {
      expectedStoreId: f.owned.expectedStoreId,
      sessionId: 's',
      subjectId: 'owner',
      afterCursor: '0',
    };
    const page = await f.store.getSessionLogs(query);
    const policies = page.entries.filter((e) => e.type === 'authorization.policy');
    expect(policies).toHaveLength(2);
    expect(policies[0]).toMatchObject({
      category: 'execution',
      objectId: 'second',
      recordedStatus: 'planned',
      modelExecutionId: null,
      details: {
        executionId: 'second',
        kind: 'tool',
        policy: {
          targetExecutionId: 'second',
          policyEvidenceId: proof.policyEvidenceId,
          reason: 'reused_approval',
          source: { kind: 'check', id: checked.execution.id, targetExecutionId: 'first' },
          requestedScope: { filesystem: 'full_access', network: 'internet' },
          effectiveScope: { filesystem: 'full_access', network: 'internet' },
        },
      },
    });
    expect(policies[1]!.details.policy).toMatchObject({
      policyEvidenceId: nested.policyEvidenceId,
      reason: 'parent_review',
      source: { kind: 'policy', id: proof.policyEvidenceId },
    });
    expect(policies[1]!.details.policy!.source.id).not.toBe('second');
    const changes = await f.store.getChanges({ after: '0', sessionIds: ['s'] });
    expect(changes.events.find((e) => e.type === 'authorization.policy')!.payload).toEqual(
      policies[0]!.details.policy!,
    );
    await f.plan('later');
    expect(
      (await f.store.getSessionLogs({ ...query, upperCursor: page.upperCursor })).entries,
    ).toEqual(page.entries);
    expect(JSON.stringify(policies)).not.toContain('authorized fixture');
    const db = new Database(join(f.root, 'new', 'core.db'));
    try {
      const row = db
        .query('SELECT payload_json FROM change_event WHERE cursor=?')
        .get(policies[0]!.cursor) as { payload_json: string };
      const saved = JSON.parse(row.payload_json);
      const legacy = {
        ...saved,
        snapshot: { ...saved.snapshot, category: 'other', details: {}, recordedStatus: null },
      };
      db.query('UPDATE change_event SET payload_json=? WHERE cursor=?').run(
        JSON.stringify(legacy),
        policies[0]!.cursor,
      );
      const old = (await f.store.getSessionLogs(query)).entries.find(
        (e) => e.cursor === policies[0]!.cursor,
      )!;
      expect(old.category).toBe('other');
      expect(old.details).toEqual({});
      for (const invalid of [
        { ...saved.snapshot.details.policy, privateSnapshot: 'PRIVATE_SECRET' },
        { ...saved.snapshot.details.policy, source: { kind: 'execution', id: 'wrong' } },
        { ...saved.snapshot.details.policy, targetExecutionId: 'foreign' },
      ]) {
        db.query('UPDATE change_event SET payload_json=? WHERE cursor=?').run(
          JSON.stringify({
            ...saved,
            snapshot: {
              ...saved.snapshot,
              details: { ...saved.snapshot.details, policy: invalid },
            },
          }),
          policies[0]!.cursor,
        );
        const entry = (await f.store.getSessionLogs(query)).entries.find(
          (e) => e.cursor === policies[0]!.cursor,
        )!;
        expect(entry.details).toEqual({});
        expect(entry.occurredAt).toBeNull();
        expect(JSON.stringify(entry)).not.toContain('PRIVATE_SECRET');
        expect(
          (await f.store.getChanges({ after: '0', sessionIds: ['s'] })).events.find(
            (e) => e.cursor === entry.cursor,
          )!.payload,
        ).toEqual(saved.payload);
      }
      db.query('UPDATE change_event SET payload_json=? WHERE cursor=?').run(
        row.payload_json,
        policies[0]!.cursor,
      );
    } finally {
      db.close();
    }
    await f.store.close();
    const cold = await openSqliteStore({ dataRoot: f.root, profile: 'new', mode: 'readonly' });
    try {
      const before = await cold.getMetadata();
      expect(
        (await cold.getSessionLogs({ ...query, upperCursor: page.upperCursor })).entries,
      ).toEqual(page.entries);
      expect(await cold.getMetadata()).toEqual(before);
    } finally {
      await cold.close();
    }
  } finally {
    await f.close();
  }
});
