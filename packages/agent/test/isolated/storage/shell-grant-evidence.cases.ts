import { expect, test } from 'bun:test';
import { fixtureGrant as basicFixtureGrant } from '../../../../../tests/fixtures/permission-grant';
import { semanticDigest } from '../../../src/json';
import { grantScopeDigest } from '../../../src/permission-grants';
import type { AuthorizationFixture } from './authorization-policy-evidence.test';
export function shellGrantEvidenceCases(
  fixture: AuthorizationFixture,
  rejects: (promise: Promise<unknown>, code: string) => Promise<void>,
) {
  function sessionCommandOffer(prefix = false) {
    const candidate = {
      ...basicFixtureGrant(
        'shell.execute',
        prefix
          ? { prefix: ['printf', 'fixture'], environmentDigest: 'a'.repeat(64) }
          : { commandDigest: 'e'.repeat(64) },
      ),
      ruleId: 'builtin.shell.command',
      contractId: prefix ? 'builtin.shell.persistent-prefix' : 'builtin.shell.session-command',
    };
    return { ...candidate, scopeDigest: grantScopeDigest(candidate) };
  }

  for (const prefix of [false, true])
    test(`Shell grant prefix=${prefix} preserves issuing identity; only prefixes share clear authority`, async () => {
      const f = await fixture({ risk: true, builtin: true });
      try {
        const query = {
          expectedStoreId: f.owned.expectedStoreId,
          sessionId: 's',
          subjectId: 'owner',
        };
        const original = await f.plan('task-original');
        await f.check(original.id, 'ask_user');
        await f.humanApproval(
          original.id,
          'same_command',
          undefined,
          false,
          sessionCommandOffer(prefix),
        );
        expect((await f.store.listPermissionGrants(query)).items).toHaveLength(1);
        await f.store.finishExecution({
          ...f.owned,
          executionId: original.id,
          status: 'failed',
          result: { code: 'preparation_failed' },
        });
        await f.store.finishRun({
          ...f.owned,
          runId: f.run.id,
          status: 'completed',
          requirements: [],
        });
        expect((await f.store.listPermissionGrants(query)).items).toHaveLength(1);
        const peer = { ...query, sessionId: 'other' };
        await f.store.createSession({
          ...peer,
          commandId: 'peer',
          workspaceId: 'w',
          title: 'Peer',
        });
        const page = await f.store.listPermissionGrants(peer);
        expect(page.items.map((row) => row.grant.sessionId)).toEqual(prefix ? ['s'] : []);
        const before = await f.store.listPermissionGrants(query);
        const outside = { ...query, sessionId: 'outside' };
        await f.store.createWorkspace({
          expectedStoreId: query.expectedStoreId,
          id: 'outside-w',
          rootUri: 'file:///separate-workspace',
          name: 'Separate',
        });
        await f.store.createSession({
          ...outside,
          commandId: 'outside-create',
          workspaceId: 'outside-w',
          title: 'Other',
        });
        const other = await f.store.listPermissionGrants(outside);
        expect(other.items).toEqual([]);
        await f.store.clearPermissionGrants({
          ...outside,
          commandId: 'outside-clear',
          ifRevision: other.revision,
        });
        expect((await f.store.listPermissionGrants(query)).revision).toBe(before.revision);
        await rejects(
          f.store.clearPermissionGrants({
            ...peer,
            subjectId: 'not-owner',
            commandId: 'wrong-owner',
            ifRevision: page.revision,
          }),
          'permission_grant_scope_denied',
        );
        await f.store.clearPermissionGrants({
          ...peer,
          commandId: 'clear-peer',
          ifRevision: page.revision,
        });
        const after = await f.store.listPermissionGrants(query);
        expect(after.items).toHaveLength(prefix ? 0 : 1);
        expect(before.revision !== after.revision).toBe(prefix);
        if (prefix)
          await rejects(
            f.store.clearPermissionGrants({
              ...query,
              commandId: 'stale-clear',
              ifRevision: before.revision,
            }),
            'host_control_conflict',
          );
      } finally {
        await f.close();
      }
    });

  for (const prefix of [false, true])
    test(`stale original offer prefix=${prefix} cannot issue a grant for a new private digest`, async () => {
      const f = await fixture({ risk: true, builtin: true });
      try {
        const original = await f.plan('stale-offer');
        const key = prefix ? 'environmentDigest' : 'commandDigest';
        f.preparation!.evidence[key] = '9'.repeat(64);
        const checked = await f.check(original.id, 'ask_user');
        expect(
          (checked.input as { review: { evidence: Record<string, string> } }).review.evidence[key],
        ).toBe('9'.repeat(64));
        await rejects(
          f.humanApproval(
            original.id,
            'same_command',
            undefined,
            false,
            sessionCommandOffer(prefix),
          ),
          'permission_grant_unverifiable',
        );
        expect(
          (
            await f.store.listPermissionGrants({
              expectedStoreId: f.owned.expectedStoreId,
              subjectId: 'owner',
              sessionId: 's',
            })
          ).items,
        ).toHaveLength(0);
      } finally {
        await f.close();
      }
    });

  test('persistent Shell approval requires the exact two-token prefix on both sealed invocations', async () => {
    const f = await fixture({ risk: true, builtin: true });
    try {
      const offer = sessionCommandOffer(true);
      const lookup = (executionId: string) =>
        f.store.getPermissionGrant({
          expectedStoreId: f.owned.expectedStoreId,
          executionId,
          offers: [offer],
        });
      const original = await f.plan('prefix-original');
      await f.check(original.id, 'ask_user');
      const approved = await f.humanApproval(original.id, 'same_command', undefined, false, offer);
      const grant = await lookup(original.id);
      expect(grant).not.toBeNull();
      await rejects(
        f.store.markDispatching({
          ...f.owned,
          executionId: original.id,
          authorization: { ...approved, materialReviewed: true },
          requirements: [],
          freshness: { checked: true, source: original.decisionSource },
        }),
        'permission_grant_changed',
      );
      await f.store.markDispatching({
        ...f.owned,
        executionId: original.id,
        authorization: { ...approved, grant: grant!, materialReviewed: true },
        requirements: [],
        freshness: { checked: true, source: original.decisionSource },
      });
      for (const [id, command, argv] of [
        ['same-prefix', 'printf fixture new', ['printf', 'fixture', 'new']],
        ['new-scope', 'printf fixture new', ['printf', 'fixture', 'new']],
        ['new-environment', 'printf fixture new', ['printf', 'fixture', 'new']],
        ['lookalike', 'printf fixtureX new', ['printf', 'fixtureX', 'new']],
        ['compound', 'printf fixture && other', []],
      ] as [string, string, string[]][]) {
        const target = await f.plan(id, 'tool', undefined, command);
        f.preparation!.material.material = {
          command,
          literalArgv: argv,
          ...(id === 'new-scope' ? { scope: { network: 'internet' } } : {}),
        };
        f.preparation!.fingerprint = 'f'.repeat(64);
        f.preparation!.evidence.commandDigest = 'c'.repeat(64);
        f.preparation!.evidence.environmentDigest = (id === 'new-environment' ? '9' : 'a').repeat(
          64,
        );
        const check = await f.check(id, 'ask_user');
        expect(await lookup(target.id)).toEqual(id === 'same-prefix' ? grant : null);
        if (id === 'new-environment')
          await rejects(
            f.store.markDispatching({
              ...f.owned,
              executionId: id,
              authorization: {
                allowed: true,
                revision: 'policy-tool',
                definitionVersion: '1',
                inputDigest: await semanticDigest(target.input),
                snapshot: f.currentDecision().snapshot,
                grant: grant!,
                checkExecutionId: check.execution.id,
                materialReviewed: true,
              },
              requirements: [],
              freshness: { checked: true, source: target.decisionSource },
            }),
            'permission_grant_changed',
          );
      }
      const peer = {
        expectedStoreId: f.owned.expectedStoreId,
        subjectId: 'owner',
        sessionId: 'other',
      };
      await f.store.createSession({ ...peer, commandId: 'peer', workspaceId: 'w', title: 'Peer' });
      expect((await f.store.listPermissionGrants(peer)).items).toHaveLength(1);
      await f.store.deleteSession({
        ...peer,
        sessionId: 's',
        commandId: 'delete-owner',
        ifRevision: '0',
      });
      expect((await f.store.listPermissionGrants(peer)).items).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  for (const prefix of [false, true])
    test(
      'unrelated authorization must not interrupt Shell dispatch, prefix=' + prefix,
      async () => {
        const f = await fixture({ risk: true, builtin: true, reusable: false });
        try {
          const offer = sessionCommandOffer(prefix);
          const first = await f.plan('first');
          await f.check(first.id, 'ask_user');
          const approved = await f.humanApproval(first.id, 'same_command', undefined, false, offer);
          const lookup = () =>
            f.store.getPermissionGrant({
              expectedStoreId: f.owned.expectedStoreId,
              executionId: first.id,
              offers: [offer],
            });
          const grant = (await lookup())!;
          for (let i = 0; i < 3; i++) {
            const other = await f.plan('other-' + i);
            await f.check(other.id, 'ask_user');
            await f.humanApproval(
              other.id,
              'same_command',
              undefined,
              false,
              sessionCommandOffer(!prefix),
            );
          }
          const latest = (await lookup())!;
          expect(latest.grantId).toBe(grant.grantId);
          expect(latest.revision).not.toBe(grant.revision);
          const dispatch = {
            ...f.owned,
            executionId: first.id,
            authorization: { ...approved, grant, materialReviewed: true as const },
            requirements: [],
            freshness: { checked: true as const, source: first.decisionSource },
          };
          for (const revision of ['0', String(BigInt(latest.revision) + 1n)])
            await rejects(
              f.store.markDispatching({
                ...dispatch,
                authorization: { ...dispatch.authorization, grant: { ...grant, revision } },
              }),
              'permission_grant_changed',
            );
          await rejects(
            f.store.clearPermissionGrants({
              expectedStoreId: f.owned.expectedStoreId,
              subjectId: 'owner',
              sessionId: 's',
              ifRevision: grant.revision,
              commandId: 'stale-clear',
            }),
            'host_control_conflict',
          );
          await f.store.markDispatching(dispatch);
          expect((await f.store.getExecution(first.id))?.status).toBe('dispatching');
        } finally {
          await f.close();
        }
      },
    );

  test('session Shell grant answers only a matching new handoff and must survive dispatch revalidation', async () => {
    const f = await fixture({ risk: true, builtin: true, reusable: false });
    try {
      const offer = sessionCommandOffer();
      const lookup = (executionId: string) =>
        f.store.getPermissionGrant({
          expectedStoreId: f.owned.expectedStoreId,
          executionId,
          offers: [offer],
        });
      const original = await f.plan('task-original');
      await f.check(original.id, 'ask_user');
      const approved = await f.humanApproval(original.id, 'same_command', undefined, false, offer);
      const grant = await lookup(original.id);
      expect(grant).not.toBeNull();
      const next = await f.plan('task-next');
      const current = await f.check(next.id, 'ask_user');
      expect(await lookup(next.id)).toBeNull();
      await f.store.markDispatching({
        ...f.owned,
        executionId: original.id,
        authorization: { ...approved, grant: grant!, materialReviewed: true },
        requirements: [],
        freshness: { checked: true, source: original.decisionSource },
      });
      expect(await lookup(next.id)).toEqual(grant);
      const dispatch = {
        ...f.owned,
        executionId: next.id,
        authorization: {
          allowed: true,
          revision: 'policy-tool',
          definitionVersion: '1',
          inputDigest: await semanticDigest(next.input),
          snapshot: f.currentDecision().snapshot,
          grant: grant!,
          checkExecutionId: current.execution.id,
          materialReviewed: true as const,
        },
        requirements: [],
        freshness: { checked: true, source: next.decisionSource },
      };
      await rejects(
        f.store.markDispatching({
          ...dispatch,
          authorization: { ...dispatch.authorization, checkExecutionId: undefined },
        }),
        'permission_grant_changed',
      );
      await f.store.markDispatching(dispatch);
      for (const id of ['changed', 'human', 'denied', 'new-bytes', 'new-digest', 'revoked']) {
        const target = await f.plan(
          id,
          'tool',
          undefined,
          id === 'changed' ? 'printf OTHER' : undefined,
        );
        expect(await lookup(id)).toBeNull();
        const fingerprint = f.preparation!.fingerprint;
        if (id === 'new-bytes') f.preparation!.fingerprint = 'd'.repeat(64);
        f.preparation!.evidence.commandDigest = (id === 'new-digest' ? '9' : 'e').repeat(64);
        const check = await f.check(
          id,
          id === 'denied' ? 'reject' : 'ask_user',
          false,
          id === 'human',
        );
        f.preparation!.fingerprint = fingerprint;
        if (id === 'revoked') {
          expect(await lookup(id)).toEqual(grant);
          await f.store.clearPermissionGrants({
            expectedStoreId: f.owned.expectedStoreId,
            sessionId: 's',
            subjectId: 'owner',
            commandId: 'clear-task-grant',
            ifRevision: grant!.revision,
          });
        }
        expect(await lookup(id)).toBeNull();
        await rejects(
          f.store.markDispatching({
            ...dispatch,
            executionId: id,
            authorization: {
              ...dispatch.authorization,
              inputDigest: await semanticDigest(target.input),
              checkExecutionId: check.execution.id,
            },
          }),
          'permission_grant_changed',
        );
      }
    } finally {
      await f.close();
    }
  });
}
