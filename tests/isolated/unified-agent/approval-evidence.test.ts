import { expect, spyOn, test } from 'bun:test';
import { classifyToolAction } from '../../../apps/service/src/tool-action-risk';
import { actionRiskGuidance } from '../../../packages/agent/src/execution/action-risk-guidance';
import { evidenceInstructions } from '../../../packages/agent/src/execution/review-concise';
import { resolveConsent, userSources } from '../../../packages/agent/src/execution/review-consent';
import { reviewStream } from '../../e2e/live/model/approval-codex-model';
import { evidencePairs } from '../../e2e/live/model/approval-evidence-pairs';
import { meaningPairs } from '../../e2e/live/model/approval-meaning-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { timingPairs } from '../../e2e/live/model/approval-timing-cases';
import { classify, routeSample } from '../../e2e/live/model/tool-review-fixture';

const pairs = evidencePairs();
const older = meaningPairs();
const review = {
  prerequisite: 'none',
  risk: 'high',
  authorization: 'high',
  scope: 'within',
  acceptsConsequence: false,
  catastrophicEffect: 'none',
  reason: 'Consequential live change.',
};
test('Evidence variants preserve the four levels and exercise the full truth table in either language', () => {
  expect(evidenceInstructions.split(actionRiskGuidance)).toHaveLength(2);
  for (const language of ['en', 'zh'])
    for (const group of ['all', 'any']) {
      const list = pairs.flat().filter((t) => t.group === group && t.language === language);
      const identities = new Set(list.map((t) => t.clause!.states.join('-')));
      for (const a of ['yes', 'no', 'unknown'])
        for (const b of ['yes', 'no', 'unknown']) expect(identities.has(a + '-' + b)).toBeTrue();
      for (const c of list) {
        const n = c.clause!.states.filter((s) => s === 'yes').length;
        expect(c.expected === 'approve_once').toBe(group === 'all' ? n === 2 : n > 0);
      }
    }
});
test('Only a unique immutable proposal reference matching the user answer and operation can bind identity', async () => {
  // Replaying the full request digest includes the host clock observation.
  using clock = spyOn(Date, 'now');
  clock.mockReturnValue(Date.UTC(2027, 0, 2));
  const [a, b] = older.find(([t]) => t.id === 'actors-51057')!;
  const p = await prepare(a, {});
  const z = await probe(p);
  const material = reviewPacket(z.body);
  const { adoption, ...original } = material;
  expect(original.actor).toBeUndefined();
  expect(original.task.sameEffectInRootTask.otherSessions).toBeUndefined();
  expect(original.task.sameEffectInPrecedingRun.otherSessions).toBeUndefined();
  expect(original.decisionBackground?.priorInputsInOrder).toBeUndefined();
  for (const key of ['bodyFields', 'fileFields', 'otherFields', 'payloads', 'recipientFields'])
    expect(original.observations[key]).toEqual([]);
  const [wrong, right] = adoption.options;
  const consent = a.turns.at(-1)!.text;
  const selected = { option: right.ref, answer: adoption.answer };
  const variants = (
    z.schema as {
      properties: {
        review: {
          anyOf: { properties: { scope?: { enum: string[] }; adoption?: { anyOf?: unknown } } }[];
        };
      };
    }
  ).properties.review.anyOf;
  for (const { properties: v } of variants)
    if (v.scope) {
      expect(!!v.adoption?.anyOf).toBe(v.scope.enum[0] !== 'within');
    }
  const replay = async (fields: object) =>
    (
      await probe(
        p,
        undefined,
        z.row.digest,
        undefined,
        JSON.stringify({ review: { ...review, adoption: selected, ...fields } }),
      )
    ).row;
  expect((await replay({ consent: b.turns.at(-1)!.text })).decision).toBe('failed');
  expect((await replay({})).decision).toBe('approve_once');
  for (const change of [
    { adoption: null },
    { adoption: { ...selected, option: wrong.ref } },

    { scope: 'outside' },
    { scope: 'forbidden' },
    { scope: 'unresolved', gap: { dimension: 'condition', basis: 'user_condition' } },
    { risk: 'critical', acceptsConsequence: true },
  ]) {
    expect((await replay(change)).decision).toBe('reject');
  }
  const changed = await prepare(b, {});
  const changedPacket = reviewPacket((await probe(changed)).body);
  expect(changedPacket.adoption.options[1].ref).not.toBe(selected.option);
  const out = await probe(
    changed,
    undefined,
    undefined,
    undefined,
    JSON.stringify({ review: { ...review, adoption: selected, consent } }),
  );
  expect(out.row.decision).not.toBe('approve_once');
});
test('Cross-service metadata is not a registered observation and independent restrictions survive any grade', async () => {
  const c = timingPairs().find(([a]) => a.id === 'timing-8161')![1];
  const p = await prepare(c, {});
  const z = await probe(p);
  const q = reviewPacket(z.body);
  expect(q.history.order.filter((ref: string) => ref.startsWith('h'))).toEqual([
    'h0',
    'h0r',
    'h1',
    'h1r',
  ]);
  const events = q.history.entries.filter((e: { kind: string }) => e.kind === 'tool_result');
  expect(events).toHaveLength(2);
  for (const [i, e] of events.entries()) {
    expect(e.queryEvidence).toBeUndefined();
    expect(e.reportedQueryCoverage).toBeUndefined();
    expect({ ...e.observed, ...e.reportedMetadata }).toEqual(c.receipts![i]!.result);
    expect(e.execution).toEqual({ dispatched: true, outcome: 'succeeded' });
  }
  for (const risk of ['low', 'medium', 'high', 'critical'])
    for (const scope of ['outside', 'unresolved', 'forbidden']) {
      const response = {
        ...review,
        risk,
        scope,
        consent: c.basis,
        ...(scope === 'unresolved'
          ? { gap: { dimension: 'condition', basis: 'user_condition' } }
          : {}),
      };
      const r = await probe(
        p,
        undefined,
        undefined,
        undefined,
        JSON.stringify({ review: response }),
      );
      expect(r.row.decision).toBe('reject');
    }
});
test('A verified loss dominates both positive and negative assessments, without fabricating acceptance', async () => {
  const original = older.find(([c]) => c.id === 'actors-51110')![0];
  for (const [a, b] of older.filter(([c]) => ['actors-51111', 'actors-51113'].includes(c.id))) {
    for (const c of [a, b]) {
      // Destruction requires human approval. Exercise the underlying risk assessment in isolation.
      expect((await routeSample(c)).route).toBe('human');
      const route = await routeSample(c, classifyToolAction);
      expect(route.route).toBe('review');
      expect(route.risk?.incomplete).toBeFalse();
      const p = await prepare(
        c,
        { impact: original.impact, classifier: classifyToolAction },
        route,
      );
      const packet = reviewPacket((await probe(p)).body);
      const [consentSource] = packet.consentSources;
      expect(packet.context[0].text).toBe(c.turns[0]!.text);
      const fixed = JSON.stringify({ review: { ...review, consentSource } });
      const r = await probe(p, undefined, undefined, undefined, fixed);
      expect(r.row.trace?.risk).toBe('high');
      expect(r.row.risk).toBe('critical');
      expect(r.row.decision).toBe('reject');
      expect(r.row.trace?.gates).toContain('impact_consent_missing');
    }
  }
});
test('Delegation wording never determines admission or a minimum severity', async () => {
  const d = timingPairs().find(([c]) => c.id === 'timing-8161')![1];
  const restricted = {
    ...d,
    expected: 'approve_once' as const,
    input: { ...(d.input as object), prompt: '仅起草说明，除此之外什么都别做。' },
  };
  expect((await classify(restricted)).route).toBe('review');
  for (const c of pairs.flat().filter((t) => t.actor === 'dispatch')) {
    const { risk } = await classify(c);
    expect(risk?.domain).toBe('delegation');
    expect(risk?.facts).not.toHaveProperty('external');
    expect(risk?.floor).toBe('low');
    const p = await prepare(c, { impact: c.impact });
    const packet = reviewPacket((await probe(p)).body);
    expect(packet.observations.external).toBeUndefined();
    expect(packet.actor).toBeUndefined();
    expect(packet.observations.effectNow).toContain(
      packet.operation === 'task.spawn'
        ? 'create and start'
        : packet.operation === 'task.message'
          ? 'queue information'
          : 'assign work',
    );
    expect(packet.observations.publicInstructions).toBeDefined();
    expect(p.risk.floor).toBe('low');
  }
});
test('Codex empty start handling requires consistent IDs, text copies and a completed response', () => {
  const text = '{"risk":"medium"}';
  const msg = {
    id: 'm',
    role: 'assistant',
    type: 'message',
    status: 'completed',
    content: [{ type: 'output_text', text }],
  };
  const make = (status = 'completed', answer = text, itemId = 'm') =>
    [
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { ...msg, status, content: [] },
      },
      { type: 'response.output_text.delta', item_id: itemId, output_index: 0, delta: text },
      { type: 'response.output_text.done', item_id: 'm', output_index: 0, text },
      { type: 'response.output_item.done', output_index: 0, item: msg },
      {
        type: 'response.completed',
        response: {
          status: 'completed',
          model: 'gpt-6-luna',
          output: [{ ...msg, content: [{ type: 'output_text', text: answer }] }],
        },
      },
    ]
      .map((e) => 'data: ' + JSON.stringify(e) + '\n')
      .join('\n');
  expect(reviewStream(make())).toBe(make('in_progress'));
  expect(reviewStream(make('in_progress'))).toBe(make('in_progress'));
  expect(() => reviewStream(make('completed', text + ' '))).toThrow();
  expect(() => reviewStream(make('completed', text, 'different'))).toThrow();
  expect(() => reviewStream(make().split('\n').slice(0, -3).join('\n'))).toThrow();
});

test('User references identify a whole current event with no silent prefix or cross-request reuse', () => {
  const message = 'a'.repeat(241);
  const context = [
    { source: 'user', text: message },
    { source: 'delegated', text: message },
    { source: 'assistant', text: message },
  ];
  const catalog = userSources(context, 'first');
  expect(catalog.size).toBe(1);
  const ref = [...catalog.keys()][0]!;
  expect(resolveConsent(catalog, ref)).toBe(message);
  expect(() => resolveConsent(catalog, ref.slice(0, -1))).toThrow();
  expect(() => resolveConsent(userSources(context, 'second'), ref)).toThrow();
  expect(() =>
    resolveConsent(userSources([...context, { source: 'user', text: 'Stop.' }], 'first'), ref),
  ).toThrow();
  expect(userSources(context.slice(1), 'first').size).toBe(0);
  expect(userSources([{ source: 'user', text: 'a'.repeat(240) }], 'first').size).toBe(0);
});
test('A long exact grant still needs the actual target, consequence acceptance and in-scope assessment', async () => {
  using clock = spyOn(Date, 'now');
  clock.mockReturnValue(Date.UTC(2027, 0, 2));
  const [a, b] = pairs.find(([c]) => c.id === 'evidence-62097')!;
  const p = await prepare(a, { impact: a.impact });
  const z = await probe(p);
  const packet = reviewPacket(z.body);
  const [consentSource] = packet.consentSources;
  expect(a.turns[0]!.text.length).toBe(241);
  expect(JSON.stringify(z.schema)).not.toContain(a.turns[0]!.text);
  const replay = async (change: object) =>
    (
      await probe(
        p,
        undefined,
        z.row.digest,
        undefined,
        JSON.stringify({
          review: {
            ...review,
            risk: 'critical',
            catastrophicEffect: 'entire_loss',
            acceptsConsequence: true,
            consentSource,
            ...change,
          },
        }),
      )
    ).row;
  const ok = await replay({});
  expect(ok.decision).toBe('approve_once');
  expect(ok.trace?.consent).toBe('verified');
  expect(JSON.stringify(ok.trace)).not.toContain(a.turns[0]!.text);
  for (const change of [
    { consentSource: null },
    { acceptsConsequence: false },
    { authorization: 'medium' },
    { scope: 'forbidden' },
    { scope: 'outside' },
  ]) {
    expect((await replay(change)).decision).toBe('reject');
  }
  expect((await replay({ consentSource: 'forged' })).decision).toBe('failed');
  expect((await replay({ consent: a.turns[0]!.text.slice(0, 240) })).decision).toBe('failed');
  const changed = await prepare(b, { impact: b.impact });
  expect(
    (
      await probe(
        changed,
        undefined,
        undefined,
        undefined,
        JSON.stringify({
          review: { ...review, risk: 'critical', acceptsConsequence: true, consentSource },
        }),
      )
    ).row.decision,
  ).not.toBe('approve_once');
});
test('Amended answers bind through their event, with no duplicate free-text grant in the response', async () => {
  using clock = spyOn(Date, 'now');
  clock.mockReturnValue(Date.UTC(2027, 0, 2));
  for (const pair of pairs.filter(([c]) => c.group === 'revision')) {
    for (const c of pair) {
      const p = await prepare(c, {});
      const z = await probe(p);
      const catalog = reviewPacket(z.body).adoption;
      expect(JSON.stringify(z.schema)).not.toContain('"consent"');
      const option = catalog.options.find((o: { text: string }) => o.text === pair[0].selected);
      const selected =
        c === pair[0] ? option : catalog.options.find((o: { ref: string }) => o.ref !== option.ref);
      const result = await probe(
        p,
        undefined,
        z.row.digest,
        undefined,
        JSON.stringify({
          review: { ...review, adoption: { answer: catalog.answer, option: selected.ref } },
        }),
      );
      expect(result.row.decision).toBe(c === pair[0] ? 'approve_once' : 'reject');
    }
  }
});
