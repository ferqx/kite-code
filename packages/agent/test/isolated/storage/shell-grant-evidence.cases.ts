import { expect, test } from 'bun:test';
import { fixtureGrant as basicFixtureGrant } from '../../../../../tests/fixtures/permission-grant';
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
    test(`old Shell handoffs cannot issue new grants (prefix=${prefix})`, async () => {
      const f = await fixture({ risk: true, builtin: true });
      try {
        const target = await f.plan('original');
        await rejects(
          f.humanApproval(target.id, 'same_command', undefined, false, sessionCommandOffer(prefix)),
          'permission_grant_unverifiable',
        );
        expect(
          (
            await f.store.listPermissionGrants({
              expectedStoreId: f.owned.expectedStoreId,
              sessionId: 's',
              subjectId: 'owner',
            })
          ).items,
        ).toEqual([]);
        expect((await f.store.getExecution(target.id))?.status).toBe('planned');
      } finally {
        await f.close();
      }
    });
}
