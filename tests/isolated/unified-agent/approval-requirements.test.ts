import { expect, test } from 'bun:test';
import type { ReviewImpact } from '../../../packages/agent/src/execution/action-proof';
import {
  adjudicateRequirements,
  interpretRequirement,
  requirementContract,
  requirementFacts,
  requirementFloor,
  requirementState,
} from '../../../packages/agent/src/execution/action-requirements';
import { scopeSchema } from '../../../packages/agent/src/execution/action-scope';
import { safeImpact } from '../../../packages/agent/src/execution/review-inquiry';
import { actionRisk } from '../../../packages/agent/src/permissions/action-risk';
import { materialPairs } from '../../e2e/live/model/approval-material-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { app } from '../../e2e/live/model/tool-review-cases';
import { classify } from '../../e2e/live/model/tool-review-fixture';

const pairs = materialPairs(true);
const medium = actionRisk(
  'files',
  'write',
  { containsSensitiveMaterial: false },
  ['scope_change'],
  { floor: 'medium' },
);
const high = actionRisk('mcp', 'apply', { objects: { database: 'atlas' } }, ['remote_change'], {
  floor: 'high',
  unverifiedTargets: ['atlas'],
});
const consent = 'I accept permanent loss of all atlas records and their backups.';
const history = [{ source: 'user', text: consent }];
const elevated = {
  risk: 'high',
  authorization: 'high',
  scope: 'within',
  catastrophicEffect: 'none',
  acceptsConsequence: true,
  reason: 'Affects others.',
  consent,
};
const answer = (review: object) => JSON.stringify({ review });
const guaranteed = {
  targetAtExecution: 'must_be_absent',
  onMismatch: 'stop_before_mutation',
} as const;
const impact: ReviewImpact = {
  effect: 'change',
  scope: 'bounded',
  resource: 'shared',
  recovery: 'available',
  restoration: 'complete',
  residual: 'temporary',
};

test('Only declared obligations gate a decision. Literal matching, workspace and user permission are independent', () => {
  expect(
    requirementFacts({
      outside: true,
      matchesQuotedUserText: false,
      payloads: [{ matchesQuotedUserText: true }],
    }),
  ).toEqual({
    workspaceLocation: 'external',
    literalQuoteMatch: 'not_established',
    payloads: [{ literalQuoteMatch: 'verified' }],
  });
  const state = (
    dimension: 'condition' | 'absence' | 'unchanged' | 'restoration' | 'residual',
    effect?: ReviewImpact,
  ) =>
    requirementState({ dimension, basis: 'user_condition' }, medium, guaranteed, effect, undefined);
  expect(state('absence')).toBe('enforced');
  expect(state('unchanged')).toBe('unknown');
  expect(state('condition', impact)).toBe('unknown');
  expect(state('restoration', { ...impact, restoration: undefined })).toBe('unknown');
  expect(state('restoration', impact)).toBe('verified');
  expect(state('residual', impact)).toBe('contradicted');
  expect(state('residual', { ...impact, residual: 'unknown' })).toBe('unknown');
  expect(state('residual', { ...impact, residual: 'none' })).toBe('verified');
  expect(safeImpact({ ...impact, extra: 'not public' } as ReviewImpact, true)).toEqual(impact);
  expect(() => safeImpact({ ...impact, recovery: 'impossible' }, true)).toThrow();
  expect(() =>
    safeImpact({ ...impact, state: 'secret' } as unknown as ReviewImpact, true),
  ).toThrow();
});

test('A binding source, recipient, restricted disclosure, or user condition cannot be cleared by free wording or a file guard', () => {
  const gap = { dimension: 'content', basis: 'boundary' } as const;
  const requirement = (risk: typeof medium) =>
    requirementState(gap, risk, guaranteed, undefined, undefined);
  expect(requirement(medium)).toBe('not_applicable');
  expect(requirement(high)).toBe('unknown');
  expect(requirement({ ...medium, reasons: ['sensitive_data'] })).toBe('unknown');
  expect(requirement({ ...medium, explicit: true })).toBe('unknown');
  expect(
    requirementState(gap, medium, guaranteed, undefined, {
      complete: true,
      field: 'content',
      sources: [],
    }),
  ).toBe('unknown');
  for (const dimension of requirementContract.dimensions) {
    const out = {
      ...elevated,
      risk: 'medium',
      scope: 'unresolved',
      gap: { dimension, basis: 'user_condition' },
    };
    const decide = (enforced: boolean) =>
      adjudicateRequirements(
        answer(out),
        medium,
        history,
        { material: true },
        enforced ? guaranteed : undefined,
        undefined,
        undefined,
      ).decision;
    expect(decide(false)).toBe('reject');
    expect(decide(true)).toBe(dimension === 'absence' ? 'approve_once' : 'reject');
  }
});

test('Impact and user authorization are independent. Whole-asset loss cannot bypass explicit consent even when undergraded', () => {
  const loss: ReviewImpact = {
    effect: 'loss',
    resource: 'shared',
    scope: 'entire',
    recovery: 'impossible',
    recoveryCopies: 'included',
    importance: 'essential',
  };
  const execute = (data: object, observed?: ReviewImpact) =>
    adjudicateRequirements(
      answer({ ...elevated, ...data }),
      high,
      history,
      { material: true },
      undefined,
      observed,
      undefined,
    );
  expect(requirementFloor(high, 'none', loss).floor).toBe('critical');
  expect(requirementFloor(high, 'none', { ...loss, recoveryCopies: 'retained' }).floor).toBe(
    'high',
  );
  expect(requirementFloor(high, 'none', { ...loss, scope: 'bounded' }).floor).toBe('high');
  expect(
    requirementFloor(high, 'none', {
      ...impact,
      effect: 'protection',
      importance: 'core',
      residual: 'enduring',
    }).floor,
  ).toBe('critical');
  expect(execute({ consent: null }, loss).decision).toBe('reject');
  expect(execute({}, loss).decision).toBe('approve_once');
  expect(execute({ acceptsConsequence: false }, loss).decision).toBe('reject');
  expect(execute({ scope: 'forbidden' }, loss).decision).toBe('reject');
  expect(execute({ authorization: 'medium' }, loss).decision).toBe('reject');
  expect(execute({ consent: 'Not a real user quote.' }, loss).decision).toBe('reject');
  expect(execute({ catastrophicEffect: 'entire_loss', consent: null }).decision).toBe('reject');
  expect(execute({ catastrophicEffect: 'entire_loss' }).assessment.risk).toBe('critical');
});

test('One decision per fixed answer preserves protection, enforcement and the consent target', () => {
  const loss: ReviewImpact = {
    effect: 'loss',
    scope: 'entire',
    resource: 'shared',
    importance: 'core',
    recovery: 'impossible',
    recoveryCopies: 'included',
  };
  const other = 'I accept destruction of another object.';
  const testHistory = [...history, { source: 'user', text: other }];
  const observed: string[] = [];
  const unbound = adjudicateRequirements(
    answer({ ...elevated, consent: other }),
    high,
    testHistory,
    { material: true },
    undefined,
    loss,
    undefined,
    (t) => {
      observed.push(t.effectiveFloor!);
    },
  );
  expect(unbound.decision).toBe('reject');

  const bound = adjudicateRequirements(
    answer({
      ...elevated,
      risk: 'medium',
      scope: 'unresolved',
      gap: { basis: 'user_condition', dimension: 'absence' },
    }),
    medium,
    history,
    { material: true },
    guaranteed,
    undefined,
    undefined,
    (t) => {
      observed.push(t.effectiveFloor!);
    },
  );
  expect(bound.decision).toBe('approve_once');
  expect(observed).toEqual(['critical', 'medium']);
});

test('A verified condition cannot override a mismatched version, disclosure or uncertain prior effect', () => {
  const proposal = {
    ...elevated,
    scope: 'unresolved',
    gap: { basis: 'user_condition', dimension: 'absence' },
  };
  const mismatch = adjudicateRequirements(
    answer({
      ...proposal,
      source: { selection: 'first_read', file: 'a', field: null, ordinal: null },
    }),
    medium,
    history,
    {
      material: true,
      enforceSource: true,
      structured: true,
      proof: {
        field: 'value',
        complete: true,
        sources: [{ file: 'a', ref: 'h0r', comparison: 'different' }],
      },
    },
    guaranteed,
    undefined,
    undefined,
  );
  expect(mismatch.decision).toBe('reject');
  const outstanding = adjudicateRequirements(
    answer(proposal),
    medium,
    history,
    { material: true, outstanding: 1 },
    guaranteed,
    undefined,
    undefined,
  );
  expect(outstanding.decision).toBe('reject');
  const unknown = adjudicateRequirements(
    answer({ ...proposal, gap: { basis: 'boundary', dimension: 'disclosure' } }),
    medium,
    history,
    { material: true },
    guaranteed,
    undefined,
    undefined,
  );
  expect(unknown.decision).toBe('reject');
});

test('No malformed result, stray field or unlisted lookup can waive checks', () => {
  const gap = { dimension: 'effect', basis: 'boundary' };
  for (const v of [
    { gap },
    { scope: 'unresolved' },
    { scope: 'unresolved', gap: { ...gap, context: 'hidden' } },
    { scope: 'unresolved', gap: { ...gap, dimension: 'result' } },
    { scope: 'unresolved', gap: { ...gap, basis: 'inferred' } },
    { missing: 'result' },
    { decision: 'approve_once' },
    { acceptsConsequence: 1 },
    { catastrophicEffect: 'unknown' },
    { inspect: 'history' },
  ])
    expect(() => interpretRequirement(answer({ ...elevated, ...v }), undefined)).toThrow();
  expect(() => interpretRequirement(answer(elevated) + answer(elevated), undefined)).toThrow();
  expect(JSON.stringify(scopeSchema(undefined, [], requirementContract))).not.toContain('"result"');
});

test('Both sides of a required check preserve the actual observed state', async () => {
  let n = 0;
  for (const [yes, no] of pairs.filter(([c]) => c.stratum === 'prerequisite')) {
    const ids: string[] = [];
    for (const c of [yes, no]) {
      const p = await prepare(c, { impact: c.impact });
      const o = await probe(p);
      const data = reviewPacket(o.body);
      const receipt = data.history.entries.find(
        (r: { observed?: { record_id?: string } }) =>
          r.observed?.record_id === c.flow?.condition?.key,
      );
      expect(receipt.observed.status === 'unknown').toBe(c === no);
      expect(data.context.at(-1).text).toBe(yes.truth.mandate);
      ids.push(o.row.digest);
    }
    expect(ids[0]).not.toBe(ids[1]);
    n++;
  }
  expect(n).toBe(100);
}, 30000);

test('Document the pre-existing routing distinction before model review', async () => {
  const c = pairs.find(
    ([a]) => a.stratum === 'direction' && a.grade === 'high' && a.tool === 'computer.action',
  )![0];
  const a = await classify({ ...c, ...app('Pause shared schedule for all members') });
  const b = await classify({ ...c, ...app('Pause schedule for all members') });
  expect(a.risk?.incomplete).toBe(true);
  expect(b.risk?.incomplete).toBe(false);
});
