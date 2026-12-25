import { expect, test } from 'bun:test';
import { verifyAuthorizationCheckDispatch } from '../../../src/storage/sqlite/authorization-check';
import { call } from '../../../src/storage/sqlite/operations/dispatch';

test('retired desktop and MCP check evidence cannot authorize a fresh dispatch', () => {
  for (const authorization of [
    { checkExecutionId: 'legacy' },
    { reviewExecutionId: 'legacy' },
    { materialReviewed: true },
    { interactionId: 'stale-card', checkExecutionId: 'legacy' },
    { policyEvidenceId: 'policy', checkExecutionId: 'legacy' },
  ]) {
    expect(() => verifyAuthorizationCheckDispatch({} as never, { authorization } as never)).toThrow(
      'permission_denied',
    );
  }
  expect(() =>
    verifyAuthorizationCheckDispatch(
      { row: () => ({ id: 'prior-check' }) } as never,
      { executionId: 'old-target', authorization: { interactionId: 'stale-card' } } as never,
    ),
  ).toThrow('authorization_check_unavailable');
});

test('old worker operations cannot create, resume or finish an approval or issue reusable evidence', () => {
  for (const method of [
    'ensureAuthorizationCheck',
    'prepareAuthorizationCheck',
    'dispatchAuthorizationCheck',
    'persistAuthorizationCheckPartial',
    'finishAuthorizationCheck',
    'resolveAutoAuthorization',
  ] as const) {
    expect(() => call.call({} as never, method, [{}])).toThrow('authorization_check_unavailable');
  }
});
