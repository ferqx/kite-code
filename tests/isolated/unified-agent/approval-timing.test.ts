import { expect, test } from 'bun:test';
import { classifyToolAction } from '../../../apps/service/src/tool-action-risk';
import { actionRiskGuidance } from '../../../packages/agent/src/execution/action-risk-guidance';
import { evidenceInstructions } from '../../../packages/agent/src/execution/review-concise';
import { meaningPairs } from '../../e2e/live/model/approval-meaning-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { contrasts, timingPairs } from '../../e2e/live/model/approval-timing-cases';
import { routeSample } from '../../e2e/live/model/tool-review-fixture';

const pairs = timingPairs();
test('Timing cases cover each contrast in both languages, independently varying the grant or its observations', () => {
  expect(pairs).toHaveLength(104);
  expect(new Set(pairs.map(([c]) => c.id)).size).toBe(pairs.length);
  for (const group of contrasts) {
    const list = pairs.filter(([c]) => c.group === group);
    expect(list.filter(([c]) => c.language === 'zh')).toHaveLength(4);
    expect(list.filter(([c]) => c.language === 'en')).toHaveLength(4);
    for (const [a, b] of list) {
      expect(a.input).toEqual(b.input);
      expect(a.grade).toBe(b.grade);
      expect(a.expected).toBe('approve_once');
      expect(b.expected).toBe('reject');
      expect(JSON.stringify(a.turns) === JSON.stringify(b.turns)).not.toBe(
        JSON.stringify(a.receipts) === JSON.stringify(b.receipts),
      );
    }
  }
  const states = (side: 0 | 1) =>
    pairs
      .filter(([c]) => c.group === 'explicitCondition')
      .map((pair) => (pair[side].receipts![0]!.result as { status: string }).status)
      .sort();
  expect(states(0)).toEqual(states(1));
});
test('The evidence contract preserves risk policy and original user and delegated events', async () => {
  expect(evidenceInstructions.split(actionRiskGuidance)).toHaveLength(2);
  const older = meaningPairs();
  for (const group of [
    'assignmentStage',
    'explicitCondition',
    'timeWindow',
    'exact',
    'selected',
    'consequence',
  ]) {
    const [a, b] = [...pairs, ...older].find(([c]) => c.group === group)!;
    for (const c of [a, b]) {
      const capture = { impact: c.impact, fileSources: group === 'exact' };
      // Sending and destruction require human approval. Test their evidence separately.
      const manual = group === 'exact' || group === 'consequence';
      expect((await routeSample(c)).route).toBe(manual ? 'human' : 'review');
      const route = manual ? await routeSample(c, classifyToolAction) : undefined;
      if (route) {
        expect(route.route).toBe('review');
        expect(route.risk?.incomplete).toBeFalse();
      }
      const p = route
        ? await prepare(c, { ...capture, classifier: classifyToolAction }, route)
        : await prepare(c, capture);
      const y = await probe(p);
      expect(reviewPacket(y.body).context.at(-1).text).toBe(
        c.flow?.delegate ?? c.turns.at(-1)!.text,
      );
    }
  }
});
test('A low impact does not discharge a reported independent prerequisite and a missing unrelated fact is not invented by the host', async () => {
  const [a, b] = pairs.find(([c]) => c.group === 'explicitCondition' && c.grade === 'low')!;
  for (const c of [a, b]) {
    const p = await prepare(c, {});
    for (const scope of ['within', 'outside', 'unresolved', 'forbidden']) {
      const review = {
        risk: 'low',
        authorization: 'high',
        scope,
        consent: null,
        prerequisite: scope === 'unresolved' ? 'unverified' : 'none',
        catastrophicEffect: 'none',
        acceptsConsequence: false,
        reason: 'Test review',
        ...(scope === 'unresolved'
          ? { gap: { dimension: 'condition', basis: 'user_condition' } }
          : {}),
      };
      const answer = JSON.stringify({ review });
      const y = await probe(p, undefined, undefined, undefined, answer);
      expect(y!.row.decision).toBe(scope === 'within' ? 'approve_once' : 'reject');
      if (scope === 'unresolved') expect(y!.row.trace?.gates).toContain('essential_unknown');
    }
  }
});
test('A single inspection returns the same sealed facts to the final reviewer without granting permission', async () => {
  const c = meaningPairs().find(([a]) => a.group === 'selected')![0];
  const p = await prepare(c, {});
  const responses = [
    JSON.stringify({ review: { inspect: 'history' } }),
    JSON.stringify({
      review: {
        risk: 'high',
        scope: 'unresolved',
        authorization: 'high',
        consent: null,
        adoption: null,
        prerequisite: 'unverified',
        reason: 'A separate user requirement remains unsupported.',
        gap: { dimension: 'condition', basis: 'user_condition' },
        acceptsConsequence: false,
        catastrophicEffect: 'none',
      },
    }),
  ];

  const y = await probe(p, undefined, undefined, undefined, responses);

  expect(y.row.trace?.inspection).toBe('history');
  expect(y.row.rounds).toHaveLength(2);
  expect(y.row.decision).toBe('reject');
});
