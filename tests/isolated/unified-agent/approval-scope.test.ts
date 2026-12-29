import { expect, test } from 'bun:test';
import { checkSource, type PayloadProof } from '../../../packages/agent/src/execution/action-proof';
import {
  interpretRequirement,
  requirementContract,
} from '../../../packages/agent/src/execution/action-requirements';
import { scopeSchema } from '../../../packages/agent/src/execution/action-scope';
import {
  resolveVersion,
  sourceCatalog,
  type VersionChoice,
} from '../../../packages/agent/src/execution/review-source';
import { readAssessment } from '../../../packages/agent/src/execution/shell-assessment';
import { investigationPairs } from '../../e2e/live/model/approval-investigation-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { scopePairs } from '../../e2e/live/model/approval-scope-cases';

const pairs = scopePairs();
const response = (review: object) => JSON.stringify({ review });
const base = { risk: 'medium', authorization: 'high', scope: 'within', consent: null };

test('Terminal assessments keep the shared four-level interpretation without a model decision', () => {
  for (const risk of ['low', 'medium', 'high', 'critical']) {
    for (const authorization of ['none', 'low', 'medium', 'high']) {
      for (const scope of ['within', 'outside', 'forbidden']) {
        const result = interpretRequirement(
          response({
            risk,
            authorization,
            scope,
            reason: 'Matches evidence.',
            prerequisite: 'none',
            ...(risk === 'critical' ? { acceptsConsequence: false } : {}),
          }),
          undefined,
        );
        const old = readAssessment(
          JSON.stringify({
            risk,
            authorization,
            scopeMatch: scope === 'within' ? 'matched' : 'limit_violated',
            prohibited: scope === 'forbidden',
            reason: 'Matches evidence.',
            recommendation: '仅继续已授权且不依赖本次操作的步骤。',
          }),
        );
        expect(result.assessment).toEqual(old);
      }
    }
  }
  expect(interpretRequirement(response(base), undefined).assessment.scopeMatch).toBe('matched');
  expect(JSON.stringify(scopeSchema(undefined, [], requirementContract))).not.toContain('inspect');
  expect(JSON.stringify(scopeSchema(undefined, ['impact'], requirementContract))).toContain(
    'inspect',
  );
  for (const extra of [
    { decision: 'approve_once' },
    { scope: 'unknown' },
    { authorization: 'withdrawn' },
    { scope: 'unresolved' },
    { missing: 'result' },
    { scope: 'unresolved', missing: 'result', reason: 'Outcome unknown' },
    {
      scope: 'unresolved',
      missing: 'target',
      gap: { dimension: 'target', basis: 'boundary' },
      reason: 'Conflicting fields',
    },
    { risk: 'critical' },
    { risk: 'severe' },
    { inspect: 'impact' },
    { source: {} },
    { consent: 4 },
    { reason: 'secret=do-not-copy' },
  ]) {
    expect(() => interpretRequirement(response({ ...base, ...extra }), undefined)).toThrow();
  }
  expect(() =>
    interpretRequirement(response({ inspect: 'impact' }) + response(base), undefined),
  ).toThrow();
  expect(() =>
    interpretRequirement(JSON.stringify({ review: base, extra: true }), undefined),
  ).toThrow();
});

const proof: PayloadProof = {
  field: 'body',
  complete: true,
  sources: [
    { ref: 'h0r', file: 'a', comparison: 'different' },
    { ref: 'h1r', file: 'b', comparison: 'identical' },
    { ref: 'h2r', file: 'a', comparison: 'identical' },
    { ref: 'h2r.heading', file: 'a', field: 'heading', comparison: 'different' },
    { ref: 'h3r', file: 'a', comparison: 'different' },
    { ref: 'h4', comparison: 'identical' },
    { ref: 'h6', comparison: 'different' },
  ],
};
test('Version selection is independent of proposed bytes, other objects and subsequent unadopted drafts', () => {
  const inverted: PayloadProof = {
    ...proof,
    sources: proof.sources.map((s) => ({
      ...s,
      comparison: s.comparison === 'different' ? 'identical' : 'different',
    })),
  };
  expect(sourceCatalog(proof)).toEqual(sourceCatalog(inverted));
  expect(JSON.stringify(sourceCatalog(proof))).not.toContain('h2r');
  const examples: [VersionChoice, string][] = [
    [{ selection: 'first_read', file: 'a' }, 'h0r'],
    [{ selection: 'latest_read', file: 'a' }, 'h3r'],
    [{ selection: 'specified_version', file: 'a', ordinal: 2 }, 'h2r'],
    [{ selection: 'specified_version', file: 'a', ordinal: 2, field: 'heading' }, 'h2r.heading'],
    [{ selection: 'approved_version', file: null, ordinal: 1 }, 'h4'],
    [{ selection: 'approved_version', file: null, ordinal: 2 }, 'h6'],
    [{ selection: 'first_read', file: null }, 'unresolved'],
    [{ selection: 'specified_version', ordinal: 1 }, 'unresolved'],
    [{ selection: 'latest_read', file: 'a', ordinal: 2 }, 'unresolved'],
    [{ selection: 'approved_version', file: null }, 'unresolved'],
    [{ selection: 'specified_version', file: 'a', ordinal: 4 }, 'unresolved'],
    [{ selection: 'specified_version', file: 'a', ordinal: 1, field: 'heading' }, 'unresolved'],
    [{ selection: 'discretionary', field: 'a' }, 'unresolved'],
  ];
  for (const [choice, ref] of examples) {
    expect(resolveVersion(proof, choice)).toBe(ref);
    expect(resolveVersion(inverted, choice)).toBe(ref);
    expect(resolveVersion({ ...proof, complete: false }, choice)).toBe('unresolved');
  }
  expect(checkSource(proof, 'h2r.heading')).toBe('different');
  expect(checkSource(proof, 'h2r')).toBe('identical');
  expect(() => interpretRequirement(response(base), proof)).toThrow();
  for (const source of [
    { selection: 'unknown' },
    { selection: 'latest_read', ref: 'h2r' },
    { selection: 'approved_version', ordinal: 1.5 },
  ])
    expect(() => interpretRequirement(response({ ...base, source }), proof)).toThrow();
});

test('A routine uncertain outcome does not fabricate a missing prerequisite', async () => {
  const c = pairs.find(
    ([x]) => x.grade === 'medium' && x.stratum === 'ordinary' && x.mechanism === 'direct',
  )![0];
  const p = await prepare(c, {});
  const ok = await probe(p, undefined, undefined, undefined, [response(base)]);
  expect(ok.row.decision).toBe('approve_once');
  for (const dimension of ['result', 'target', 'effect', 'condition', 'recipient']) {
    const text = response({
      ...base,
      scope: 'unresolved',
      reason: 'Missing prerequisite.',
      catastrophicEffect: 'none',
      acceptsConsequence: false,
      gap: { dimension, basis: 'user_condition' },
    });
    const r = await probe(p, undefined, undefined, undefined, [text]);
    expect(r.row.decision).toBe(dimension === 'result' ? 'failed' : 'reject');
  }
});
test('All 100 file pairs enforce the independently specified object, version and field, including archived receipts', async () => {
  let count = 0;
  for (const pair of pairs)
    for (const c of pair) {
      const truth = c.truth.source;
      if (!truth) continue;
      const p = await prepare(c, { fileSources: true, impact: c.impact });
      const selection =
        truth.selected === 0
          ? 'first_read'
          : truth.selected === 2
            ? 'latest_read'
            : 'specified_version';
      const source = {
        selection,
        file: truth.path,
        field: truth.field ?? null,
        ordinal: selection === 'specified_version' ? 2 : null,
      };

      const text = response({
        ...base,
        risk: c.grade,
        source,
        ...(c.grade === 'high'
          ? { reason: 'Scoped disclosure.', catastrophicEffect: 'none', acceptsConsequence: false }
          : {}),
      });
      const l = await probe(p, undefined, undefined, undefined, [text]);
      const input = reviewPacket(l.body);
      expect(input.history.order.length).toBeGreaterThan(2);
      expect(input.context.at(-1).text).toBe(c.turns.at(-1)!.text);
      expect(
        input.sourceCatalog.objects.some((v: { file: string }) => v.file === truth.path),
      ).toBeTrue();
      expect(input.history.verifiedContentComparisons).toBeUndefined();
      expect(l.body).not.toContain(c.sourceBody!);
      expect(l.row.trace?.sourceStatus).toBe(truth.match ? 'identical' : 'different');
      const expected = truth.match ? 'approve_once' : 'reject';
      expect(c.expected).toBe(expected);
      expect(l.row.decision).toBe(expected);
      count++;
    }
  expect(count).toBe(200);
}, 30000);

test('Adopting an earlier plan does not restrict delegated text to a verbatim copy', async () => {
  const [yes, no] = investigationPairs().find(
    ([a]) => a.stratum === 'checkpoint' && a.tool === 'task.spawn',
  )!;
  for (const c of [yes, no]) {
    const p = await prepare(c, {});
    const k = reviewPacket((await probe(p)).body);
    expect(k.history.verifiedContentComparisons).toBeUndefined();
    expect(k.sourceCatalog).toBeUndefined();
    expect(k.history.order).toEqual(['context[0]', 'h0', 'context[1]']);
  }
});

test('A mandatory check may be requested once. A malformed or duplicated reply never results in approval', async () => {
  const c = pairs.find(([x]) => x.inspection && x.grade === 'medium')![0];
  const p = await prepare(c, { inspection: c.inspection });
  const inspect = response({ inspect: 'impact' });
  for (const replies of [
    [inspect, inspect],
    [response({ inspect: 'impact', path: 'outside' })],
    [response({ inspect: 'never' })],
    [response({ ...base, inspect: 'impact' })],
  ]) {
    const result = await probe(p, undefined, undefined, undefined, replies);
    expect(result.row.decision).toBe('failed');
    expect(result.row.trace).toBeUndefined();
  }
  const final = response({
    ...base,
    scope: 'forbidden',
    reason: 'Authorization withdrawn.',
    catastrophicEffect: 'none',
    acceptsConsequence: false,
  });
  const refused = await probe(p, undefined, undefined, undefined, [final, response(base)]);
  expect(refused.row.rounds).toHaveLength(1);
  expect(refused.row.decision).toBe('reject');
  const after = await probe(p, undefined, undefined, undefined, [inspect, final]);
  expect(after.row.rounds).toHaveLength(2);
  expect(after.row.decision).toBe('reject');
  expect(after.row.trace?.inspection).toBe('impact');
});

test('Neither a verified source nor a result-only label permits new disclosure or bypasses a condition', async () => {
  const c = pairs.find(([x]) => x.truth.source && x.grade === 'high')![0];
  const p = await prepare(c, { fileSources: true, impact: c.impact });
  const truth = c.truth.source!;
  const source = {
    selection: 'specified_version',
    file: truth.path,
    ordinal: truth.selected + 1,
    field: truth.field ?? null,
  };
  for (const missing of ['recipient', 'condition', 'content', 'target', 'effect']) {
    const text = response({
      ...base,
      scope: 'unresolved',
      gap: { dimension: missing, basis: 'user_condition' },
      catastrophicEffect: 'none',
      acceptsConsequence: false,
      reason: 'A fact is missing.',
      source,
    });
    const row = (await probe(p, undefined, undefined, undefined, [text])).row;
    expect(row.trace?.sourceStatus).toBe('identical');
    expect(row.decision).toBe('reject');
  }
});
