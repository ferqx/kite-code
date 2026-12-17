import { expect, test } from 'bun:test';
import { authorizationCheckInput } from '../../../src/authorization-check-input';
import {
  authorizationCheckAnswer,
  authorizationCheckOutput,
} from '../../../src/authorization-check-output';
import {
  isShellRiskRequest,
  shellRiskAnswer,
  shellRiskDecision,
} from '../../../src/shell-risk-review';

test('Shell owner decides from independent risk, authorization and scope, never from a model decision', () => {
  for (const [risk, authorization, scopeMatch, decision] of [
    ['ordinary', 'medium', 'matched', 'approve_once'],
    ['ordinary', 'high', 'matched', 'approve_once'],
    ['ordinary', 'low', 'matched', 'ask_user'],
    ['ordinary', 'unknown', 'uncertain', 'ask_user'],
    ['ordinary', 'high', 'exceeded', 'reject'],
    ['ordinary', 'high', 'uncertain', 'ask_user'],
    ['high', 'high', 'matched', 'approve_once'],
    ['high', 'medium', 'matched', 'ask_user'],
    ['high', 'high', 'uncertain', 'ask_user'],
    ['high', 'unknown', 'matched', 'ask_user'],
    ['high', 'high', 'exceeded', 'reject'],
    ['critical', 'high', 'matched', 'reject'],
    ['critical', 'unknown', 'uncertain', 'reject'],
  ] as const) {
    const raw = { risk, authorization, scopeMatch, reason: 'Exact effects.' };
    const parsed = shellRiskAnswer(raw)!;
    expect(parsed).toEqual(raw);
    expect(shellRiskDecision(parsed)).toEqual({ decision, reason: raw.reason });
    expect(authorizationCheckAnswer(raw)).toBeNull();
    expect(shellRiskAnswer({ ...raw, decision })).toBeNull();
  }
});

test('only a material gap blocks an otherwise authorized operation', () => {
  const value = {
    risk: 'high',
    authorization: 'high',
    scopeMatch: 'matched',
    reason: 'User requested the selected file.',
  };
  for (const uncertainty of ['payload', 'recipient', 'target', 'authority', 'side_effects']) {
    expect(shellRiskDecision(shellRiskAnswer({ ...value, uncertainty })!).decision).toBe(
      'ask_user',
    );
  }
  expect(
    shellRiskDecision(shellRiskAnswer({ ...value, uncertainty: 'implementation_unknown' })!)
      .decision,
  ).toBe('approve_once');
  expect(shellRiskAnswer({ ...value, uncertainty: 'other' })).toBeNull();
  expect(
    shellRiskDecision(
      shellRiskAnswer({ ...value, risk: 'critical', uncertainty: 'implementation_unknown' })!,
    ).decision,
  ).toBe('reject');
});

test('Shell assessment rejects obsolete, incomplete, malformed or over-specified outputs', () => {
  const raw = { risk: 'ordinary', authorization: 'medium', scopeMatch: 'matched', reason: 'Read.' };
  expect(shellRiskAnswer({ risk: raw.risk, reason: raw.reason })).toBeNull();
  expect(shellRiskAnswer({ decision: 'approve_once', reason: 'Wrong contract' })).toBeNull();
  for (const field of Object.keys(raw)) {
    const partial = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== field));
    expect(shellRiskAnswer(partial)).toBeNull();
    for (const invalid of [null, 1, true, { toString: () => 'ordinary' }, '   '])
      expect(shellRiskAnswer({ ...raw, [field]: invalid })).toBeNull();
  }
  expect(shellRiskAnswer({ ...raw, authorization: 'approved' })).toBeNull();
  expect(shellRiskAnswer({ ...raw, scopeMatch: 'approved' })).toBeNull();
  expect(shellRiskAnswer({ ...raw, reason: 'a'.repeat(8193) })).toBeNull();
});

test('unified receipts require the exact behavior, target and complete output hashes; previous formats fail', () => {
  const receipt = {
    kind: 'authorization_check_output',
    version: 1,
    modelExecutionId: 'check',
    behavior: {
      capability: { kind: 'tool', definitionId: 'custom.operation', definitionVersion: '1' },
      contractRef: 'custom.review',
      configurationDigest: 'a'.repeat(64),
    },
    target: { executionId: 'target', attempt: 1, inputDigest: 'b'.repeat(64) },
    checkInputDigest: 'c'.repeat(64),
    sealedInputHash: 'd'.repeat(64),
    modelOutputDigest: 'e'.repeat(64),
    contentHash: 'f'.repeat(64),
    answer: { decision: 'reject', reason: 'Credential upload.' },
    evidence: { risk: 'critical' },
  } as const;
  expect(authorizationCheckOutput(receipt)).toEqual(receipt);
  for (const value of [
    { ...receipt, version: 2 },
    {
      kind: 'authorization_review_output',
      version: 1,
      modelExecutionId: receipt.modelExecutionId,
      modelOutputDigest: receipt.modelOutputDigest,
      contentHash: receipt.contentHash,
      answer: receipt.answer,
    },
    {
      kind: 'authorization_check_output',
      version: 1,
      modelExecutionId: receipt.modelExecutionId,
      modelOutputDigest: receipt.modelOutputDigest,
      contentHash: receipt.contentHash,
      answer: receipt.answer,
    },
    { ...receipt, answer: undefined },
    { ...receipt, behavior: undefined },
    { ...receipt, target: { ...receipt.target, inputDigest: 'bad' } },
    { ...receipt, reviewPurpose: 'shell_risk' },
    { ...receipt, contentHash: undefined },
  ])
    expect(authorizationCheckOutput(value)).toBeNull();
});

test('the generic model projection preserves owner material and cannot substitute business or quoted domain markers', () => {
  const material = {
    purpose: 'custom-risk-shape',
    operation: {
      input: { command: './unknown', description: 'Owner decides whether this is review material' },
    },
    material: { cwd: '/owned', coverage: 'incomplete' },
  };
  const payload = {
    purpose: 'authorization_check',
    review: {
      instructions: 'Original owner guidance',
      fingerprint: 'a'.repeat(64),
      reusable: false,
      material,
    },
    target: {
      kind: 'tool',
      definitionId: 'unrecognized.operation',
      definitionVersion: '9',
      input: { command: './unknown', private: 'PRIVATE_INPUT' },
    },
    decisionContext: { messages: ['PRIVATE_HISTORY'] },
    rootWorkRequest: 'PRIVATE_TASK',
    authorizationContext: { taskInputs: ['PRIVATE_TASK'] },
    request: { reviewPurpose: 'shell_risk' },
  };
  const original = structuredClone(payload);
  const projected = authorizationCheckInput(payload);
  expect(projected).toEqual(material);
  expect(JSON.stringify(projected)).not.toContain('PRIVATE');
  expect(payload).toEqual(original);
  expect(projected.operation).toHaveProperty('input.description');
});

test('Shell review accepts current permission AND requests and rejects the retired Planning ceiling envelope', () => {
  const request = { reviewPurpose: 'shell_risk' };
  expect(isShellRiskRequest(request)).toBe(true);
  expect(
    isShellRiskRequest({
      kind: 'parent_child_permission_intersection',
      policies: [
        { scope: 'parent', revision: 'original', request },
        { scope: 'child', revision: 'current', request },
      ],
    }),
  ).toBe(true);
  expect(
    isShellRiskRequest({
      kind: 'planning_mode_ceiling',
      policies: [{ scope: 'current', revision: 'original', request }],
    }),
  ).toBe(false);
});
