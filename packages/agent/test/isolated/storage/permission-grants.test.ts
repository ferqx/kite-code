import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { semanticDigest } from '../../../src/json';
import { approvalOptions, grantDigest, grantScopeDigest } from '../../../src/permission-grants';
import { openSqliteStore } from '../../../src/sqlite';

async function checkGrants(interleaved: boolean) {
  const dataRoot = temporaryDirectory('kite-grant-directory-');
  const profile = { dataRoot, profile: 'new' };
  let store = await openSqliteStore(profile);
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: 'file:///explicit-fixture',
      name: 'Temporary',
    });
    await store.createSession({
      expectedStoreId,
      subjectId: 'owner',
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: 'Temporary',
    });
    await store.acceptCommand({
      expectedStoreId,
      subjectId: 'owner',
      commandId: 'work',
      sessionId: 's',
      request: { kind: 'run.start', content: 'Explicit harmless ledger fixture' },
    });
    const owner = (await store.acquireSessionOwner('s', 'host'))!;
    const owned = { expectedStoreId, owner };
    const run = await store.startRun({
      ...owned,
      commandId: 'work',
      configuration: { tools: [{ id: 'fixture.command', version: '1', extensionId: 'fixture' }] },
    });
    const source = { kind: 'host_intent', commandId: 'work' };
    async function save(index: number, offer = true) {
      const input = { command: `harmless-${index}` };
      const inputDigest = await semanticDigest(input);
      const binding = {
        ...owned,
        executionId: `execution-${index}`,
        attempt: 1,
        definitionId: 'fixture.command',
        definitionVersion: '1',
        inputDigest,
        policyRevision: 'policy',
      };
      await store.planExecution({
        ...owned,
        executionId: binding.executionId,
        sessionId: 's',
        runId: run.id,
        originCommandId: 'work',
        kind: 'tool',
        stepId: `step-${index}`,
        callId: `call-${index}`,
        definitionId: binding.definitionId,
        definitionVersion: '1',
        input,
        decisionSource: source,
      });
      const candidate = {
        ruleId: 'fixture',
        contractId: 'fixture.scope',
        scope: { command: input.command },
        bindings: [
          {
            kind: 'tool' as const,
            definitionId: binding.definitionId,
            definitionVersion: binding.definitionVersion,
          },
        ],
        presentation: { label: 'Scope', details: ['exact'] },
      };
      const candidateOffer = {
        ...candidate,
        scopeDigest: grantScopeDigest(candidate),
        policyBindings: candidate.bindings.map((capability) => ({
          capability,
          reuseRevision: grantDigest({ policy: 'fixture' }),
        })),
      };
      const options = approvalOptions(offer ? [candidateOffer] : []);
      await store.requestInteraction({
        ...binding,
        interactionId: `interaction-${index}`,
        kind: 'approval',
        requiredRefs: [],
        source,
        request: { options: options as unknown as import('../../../src/storage/types').Json },
      });
      await store.answerInteraction({
        expectedStoreId,
        subjectId: 'owner',
        commandId: `answer-${index}`,
        presentationSessionId: 's',
        interactionId: `interaction-${index}`,
        expectedRevision: '1',
        answer: {
          kind: 'approval',
          decision: 'approve',
          optionId: `scope-${candidateOffer.scopeDigest}`,
        },
      });
      await store.acceptInteractionDecision({
        ...binding,
        interactionId: `interaction-${index}`,
        decisionRevision: '2',
        requirements: [],
        freshness: { checked: true, source },
      });
      return { binding, candidateOffer };
    }
    async function authorized(index: number) {
      const { binding, candidateOffer } = await save(index);
      const grant = (await store.getPermissionGrant({
        expectedStoreId,
        executionId: binding.executionId,
        offers: [candidateOffer],
      }))!;
      return {
        ...owned,
        executionId: binding.executionId,
        authorization: {
          allowed: true as const,
          revision: 'policy',
          definitionVersion: '1',
          inputDigest: binding.inputDigest,
          interactionId: `interaction-${index}`,
          decisionRevision: '2',
          grant,
        },
        requirements: [],
        freshness: { checked: true as const, source },
      };
    }
    if (interleaved) {
      const held = await authorized(0);
      const revoked = await authorized(1);
      await save(2);
      expect((await store.markDispatching(held)).status).toBe('dispatching');
      const queued = {
        ...owned,
        executionId: held.executionId,
        sessionId: 's',
        runId: run.id,
        definitionId: 'fixture.command',
        definitionVersion: '1',
        inputDigest: held.authorization.inputDigest,
      };
      await store.verifyDispatchedTool(queued);
      expect(
        await store
          .verifyDispatchedTool({ ...queued, inputDigest: revoked.authorization.inputDigest })
          .catch((error) => error),
      ).toMatchObject({ code: 'permission_denied' });
      const directory = { expectedStoreId, subjectId: 'owner', sessionId: 's' };
      const current = await store.listPermissionGrants(directory);
      await store.clearPermissionGrants({
        ...directory,
        commandId: 'clear',
        ifRevision: current.revision,
      });
      expect(await store.verifyDispatchedTool(queued).catch((error) => error)).toMatchObject({
        code: 'permission_grant_changed',
      });
      await store.finishExecution({
        ...owned,
        executionId: held.executionId,
        status: 'failed',
        result: {
          outcome: 'failed',
          content: 'permission_grant_changed',
          details: { adapterAttempted: false },
        },
      });
      const failure = await store.markDispatching(revoked).catch((e) => e);
      expect(failure.code).toBe('permission_grant_changed');
      expect((await store.getExecution(revoked.executionId))?.authorization?.dispatched).toBe(
        false,
      );
      return;
    }
    for (let index = 0; index < 201; index++) await save(index);
    const query = { expectedStoreId, subjectId: 'owner', sessionId: 's', limit: 200 };
    const first = await store.listPermissionGrants(query);
    expect(first.items).toHaveLength(200);
    expect(first.nextAfterSeq).toBe(first.items.at(-1)!.seq);
    await save(201);
    const unoffered = await save(202, false).catch((error) => error);
    expect(unoffered.code).toBe('interaction_answer_invalid');
    const last = await store.listPermissionGrants({
      ...query,
      afterSeq: first.nextAfterSeq!,
      upperSeq: first.upperSeq,
    });
    expect(last.items).toHaveLength(1);
    expect(last.items[0]!.grant.id).toBe('interaction-200');
    expect(last.nextAfterSeq).toBeNull();
    const watermark = (await store.getMetadata()).lastChangeCursor;
    await store.listPermissionGrants(query);
    expect((await store.getMetadata()).lastChangeCursor).toBe(watermark);
    for (const invalid of [{ afterSeq: '01' }, { upperSeq: '999999' }, { limit: 201 }]) {
      const error = await store
        .listPermissionGrants({ ...query, ...invalid })
        .catch((error) => error);
      expect(error.code).toMatch(/invalid_permission/);
    }
    await store.close();
    store = await openSqliteStore({ ...profile, mode: 'readonly' });
    const cold = await store.listPermissionGrants({ ...query, limit: 200 });
    expect(cold.items).toEqual(first.items);
    expect(cold.nextAfterSeq).toBe(first.nextAfterSeq);
    const second = await store.listPermissionGrants({
      ...query,
      afterSeq: cold.nextAfterSeq!,
      upperSeq: cold.upperSeq,
    });
    expect(second.items).toHaveLength(2);
    expect((await store.getMetadata()).lastChangeCursor).toBe(watermark);
    const rejected = await store
      .clearPermissionGrants({ ...query, commandId: 'cold-clear', ifRevision: cold.revision })
      .catch((error) => error);
    expect(rejected.code).toBe('read_only');
    await store.close();
    // Model a pre-upgrade wildcard in the disposable ledger, alongside active grants.
    const database = join(dataRoot, 'new', 'core.db');
    const old = {
      contractId: 'builtin.browser.session',
      ruleId: 'builtin.browser.session',
      scope: { origin: '*' },
      bindings: ['browser.open', 'browser.navigate'].map((definitionId) => ({
        kind: 'tool' as const,
        definitionId,
        definitionVersion: '1',
      })),
      presentation: { label: '允许所有网站', details: [] },
    };
    const legacy = {
      ...old,
      scopeDigest: grantScopeDigest(old),
      policyBindings: old.bindings.map((capability) => ({
        capability,
        reuseRevision: grantDigest('old'),
      })),
    };
    {
      using db = new Database(database);
      expect(
        db.run(
          "UPDATE permission_grant SET payload_json=?,scope_digest=? WHERE id='interaction-0'",
          [JSON.stringify(legacy), legacy.scopeDigest],
        ).changes,
      ).toBe(1);
    }
    store = await openSqliteStore({ ...profile, mode: 'readonly' });
    const active = await store.listPermissionGrants(query);
    expect(active.items).toHaveLength(200);
    expect(active.items[0]?.grant.id).toBe('interaction-1');
    expect(active.items.some((item) => item.grant.id === 'interaction-0')).toBe(false);
    expect((await store.getMetadata()).lastChangeCursor).toBe(watermark);
    using history = new Database(database, { readonly: true });
    expect(
      history.query('SELECT id FROM permission_grant WHERE scope_digest=?').get(legacy.scopeDigest),
    ).toEqual({ id: 'interaction-0' });
  } finally {
    await store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  }
}
test(
  'grant directory has frozen keyset upper, preserves over 200 accepted facts and is cold-readable without replay',
  () => checkGrants(false),
  15000,
);
test('a final grant read survives unrelated issuance but never its own revocation', () =>
  checkGrants(true));
