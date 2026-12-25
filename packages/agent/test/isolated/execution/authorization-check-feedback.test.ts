import { expect, test } from 'bun:test';
import { authorizationCheckAnswer } from '../../../src/authorization-check-output';
import { AuthorizationCheckUnavailableError } from '../../../src/execution/authorization-check-feedback';

test('historical decisions retain their original closed output format', () => {
  for (const decision of ['approve_once', 'reject', 'ask_user'] as const) {
    const answer = { decision, reason: 'Exact effect and authority are assessed.' };
    expect(authorizationCheckAnswer(answer)).toEqual(answer);
    for (const extra of [{ risk_level: 'low' }, { user_authorization: 'high' }])
      expect(authorizationCheckAnswer({ ...answer, ...extra })).toBeNull();
  }
  expect(
    authorizationCheckAnswer({ decision: 'timeout_continue', reason: 'No decision.' }),
  ).toBeNull();
});

test('unavailable checker feedback exposes only known failure codes, never private adapter data', () => {
  for (const code of ['PRIVATE_PROVIDER_ERROR', '__proto__', 'constructor']) {
    const failure = new AuthorizationCheckUnavailableError('check-1', 'check_not_succeeded', {
      code,
      message: 'PRIVATE_PROVIDER_MESSAGE',
      content: 'PRIVATE_INCOMPLETE_OUTPUT',
    });
    expect(failure.check).toEqual({
      decision: 'unavailable',
      executionId: 'check-1',
      failureCode: 'check_not_succeeded',
    });
    expect(failure.message).not.toContain(code);
    expect(failure.message).not.toContain('PRIVATE_PROVIDER_MESSAGE');
    expect(failure.message).not.toContain('PRIVATE_INCOMPLETE_OUTPUT');
    expect(failure.message).toContain('No approval or rejection decision was made');
  }
});

test('an invalid saved output and an incomplete model response retain their distinct known causes', () => {
  const invalid = new AuthorizationCheckUnavailableError('check-1', 'check_output_invalid', null);
  expect(invalid.check.failureCode).toBe('authorization_check_output_invalid');
  expect(invalid.message).toContain('returned an invalid decision');
  const incomplete = new AuthorizationCheckUnavailableError('check-2', 'check_not_succeeded', {
    code: 'model_response_incomplete',
  });
  expect(incomplete.check.failureCode).toBe('model_response_incomplete');
  expect(incomplete.message).toContain('response was incomplete');
  const limited = new AuthorizationCheckUnavailableError('check-3', 'check_not_succeeded', {
    code: 'authorization_check_output_limit',
  });
  expect(limited.check.failureCode).toBe('authorization_check_output_limit');
  expect(limited.message).toContain('reached its output token limit without a complete response');
  expect(limited.message).toContain('This operation was not executed');
});

test('artifact identity conflict is a preparation failure, not a decision or an exposed private body', () => {
  const failure = new AuthorizationCheckUnavailableError('check-conflict', 'check_not_succeeded', {
    code: 'artifact_reference_conflict',
    message: 'PRIVATE_SCOPE_AND_ARTIFACT',
    content: 'PRIVATE_REQUEST_BODY',
    dispatchCommitted: false,
    incomplete: true,
  });
  expect(failure.code).toBe('authorization_check_unavailable');
  expect(failure.check.failureCode).toBe('artifact_reference_conflict');
  expect(failure.message).toContain('artifact identity conflicted');
  expect(failure.message).toContain('This operation was not executed');
  expect(failure.message).toContain('No approval or rejection decision was made');
  expect(failure.message).not.toContain('PRIVATE_SCOPE_AND_ARTIFACT');
  expect(failure.message).not.toContain('PRIVATE_REQUEST_BODY');
});
