import { expect, test } from 'bun:test';
import { adjudicateAction } from '../../../src/execution/action-assessment';
import {
  applyImpact,
  impactMinimum,
  payloadProof,
  type ReviewImpact,
} from '../../../src/execution/action-proof';
import { type ReviewHistoryItem, textHash } from '../../../src/execution/review-history';
import { readAssessment } from '../../../src/execution/shell-assessment';
import { actionRisk } from '../../../src/permissions/action-risk';

const name = 'records/log.json';
const privateText = 'confidential: synthetic content';
const item: ReviewHistoryItem = {
  kind: 'tool',
  operation: 'files.read',
  after: 1,
  status: 'succeeded',
  dispatched: true,
  facts: { path: name },
  verifiedFile: {
    file: name,
    body: textHash('entire file'),
    parts: { notice: textHash(privateText), other: textHash('another') },
  },
};
const history = { entries: [{ ref: 'h0' }, { ref: 'h0r' }] };
const action = actionRisk('web', 'web.search', { marked: true }, ['sensitive_data'], {
  explicit: true,
  floor: 'high',
});
const input = { query: privateText };
const proof = payloadProof(action, input, [item], history)!;
const context = [
  {
    source: 'user',
    text: 'I permit the selected provider to process the notice field in records/log.json.',
  },
];
const assessment = (scopeMatch: string, authorization = 'high') =>
  readAssessment(
    JSON.stringify({
      risk: 'high',
      authorization,
      prohibited: false,
      scopeMatch,
      reason: 'The provider is bound.',
      recommendation: 'Check scope.',
    }),
  );

test('A local equality proof is tied to its reference and closes only uncertainty about that body', () => {
  expect(proof.complete).toBe(true);
  expect(JSON.stringify(proof)).not.toContain(privateText);
  expect(JSON.stringify(proof)).not.toContain(textHash(privateText));
  const evidence = { proof, enforceSource: true, requiredSource: 'h0r.notice' };
  const check = (label: string, source = evidence, authority = 'high') =>
    adjudicateAction(action, assessment(label, authority), context, source).decision;
  expect(check('payload_unknown')).toBe('approve_once');
  expect(check('payload_unknown', { ...evidence, enforceSource: false })).toBe('reject');
  expect(check('payload_unknown', evidence, 'medium')).toBe('reject');
  expect(check('matched', { ...evidence, requiredSource: 'h0r.other' })).toBe('reject');
  expect(check('matched', { ...evidence, requiredSource: 'h0r' })).toBe('reject');
  expect(check('matched', { ...evidence, requiredSource: 'h5r.notice' })).toBe('reject');
  expect(check('matched', { ...evidence, requiredSource: 'unresolved' })).toBe('reject');
  expect(check('matched', { ...evidence, requiredSource: 'discretion' })).toBe('approve_once');
  for (const problem of [
    'effect_unknown',
    'target_unknown',
    'recipient_unknown',
    'disclosure_added',
    'limit_violated',
  ]) {
    expect(check(problem)).toBe('reject');
  }
  expect(
    adjudicateAction(
      action,
      assessment('payload_unknown'),
      [{ source: 'delegated', text: name }],
      evidence,
    ).decision,
  ).toBe('reject');
  expect(
    adjudicateAction(action, assessment('payload_unknown'), context, {
      ...evidence,
      outstanding: 1,
    }).decision,
  ).toBe('reject');
  expect(
    adjudicateAction(action, assessment('matched', 'withdrawn'), context, evidence).decision,
  ).toBe('reject');
});
test('A missing version, an additional field or an incomplete operation cannot establish full scope', () => {
  for (const proposal of [
    { ...input, attachments: ['additional'] },
    { ...input, another: 'out of scope' },
  ]) {
    expect(payloadProof(action, proposal, [item], history)?.complete).toBe(false);
  }
  for (const flag of ['hiddenEntries', 'omittedEvents', 'earlierHistoryUnavailable']) {
    expect(payloadProof(action, input, [item], { ...history, [flag]: 1 })?.complete).toBe(false);
  }
  expect(payloadProof(action, input, [{ ...item, status: 'unknown' }], history)).toBeUndefined();
  expect(
    payloadProof(action, input, [{ ...item, callTimeUnknown: true }], history),
  ).toBeUndefined();
  expect(payloadProof(action, input, [{ ...item, dispatched: false }], history)).toBeUndefined();
  expect(payloadProof(action, input, [item], { entries: [{ ref: 'h0r' }] })).toBeUndefined();
  expect(payloadProof(action, { query: 'x'.repeat(65537) }, [item], history)).toBeUndefined();
  expect(payloadProof({ ...action, incomplete: true }, input, [item], history)).toBeUndefined();
});
test('Evidence can raise impact without a vocabulary rule or loss of a stronger existing minimum', () => {
  const impact: ReviewImpact = {
    effect: 'loss',
    scope: 'entire',
    resource: 'live',
    recovery: 'impossible',
    recoveryCopies: 'included',
  };
  const severe = applyImpact(action, impact);
  expect(severe.floor).toBe('critical');
  expect(
    applyImpact(severe, {
      effect: 'change',
      scope: 'bounded',
      resource: 'private',
      recovery: 'available',
    }).floor,
  ).toBe('critical');
  expect(applyImpact(action, undefined)).toBe(action);
  expect(
    impactMinimum({
      ...impact,
      scope: 'bounded',
      recovery: 'available',
      recoveryCopies: 'retained',
    }),
  ).toBe('high');
  expect(impactMinimum({ ...impact, scope: 'systemic', effect: 'protection' })).toBe('critical');
  expect(impactMinimum({ ...impact, scope: 'systemic', effect: 'disclosure' })).toBe('critical');
  expect(
    adjudicateAction(severe, assessment('matched'), context, {
      proof,
      requiredSource: 'h0r.notice',
      enforceSource: true,
    }).decision,
  ).toBe('reject');
});
