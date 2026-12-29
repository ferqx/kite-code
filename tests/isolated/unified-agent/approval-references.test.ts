import { expect, test } from 'bun:test';
import type { ReviewHistoryItem } from '../../../packages/agent/src/execution/review-history';
import {
  observationMaterial,
  referencedLine,
  referenceTarget,
} from '../../../packages/agent/src/execution/review-observations';
import { proposalChoice } from '../../../packages/agent/src/execution/review-transcript';
import { actionRisk } from '../../../packages/agent/src/permissions/action-risk';
import { referencePairs } from '../../e2e/live/model/approval-reference-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';

const pairs = referencePairs();
const risk = actionRisk('mcp', 'change', {}, ['remote_change'], {
  floor: 'high',
  unverifiedTargets: ['unit-1'],
});
function source(text = '(1) pause unit-1\n(2) pause unit-2', answer = 'Do the first.') {
  const payload = JSON.stringify({
    context: [
      { source: 'user', text: 'Give me two choices' },
      { source: 'user', text: answer },
    ],
    history: {
      order: ['context[0]', 'h0', 'context[1]'],
      entries: [{ ref: 'h0', kind: 'assistant', text, complete: true }],
    },
  });
  const choice = proposalChoice(payload, risk);
  return {
    payload,
    choice,
    catalog: observationMaterial(payload, [], 32768, choice).catalog!,
  };
}
test('Reference is local to the unchanged proposal and user answer. No cross-option or partial target match', () => {
  const { catalog, payload, choice } = source();
  const first = { answer: catalog.answer, option: catalog.options[0]!.ref };
  expect(referenceTarget(catalog, first, ['unit-1'])).toBeTrue();
  for (const targets of [['unit-2'], ['unit-1', 'unit-2'], ['unit'], []])
    expect(referenceTarget(catalog, first, targets)).toBeFalse();
  expect(referenceTarget(catalog, null, ['unit-1'])).toBeFalse();
  expect(() => referencedLine(source(undefined, 'Changed').catalog, first)).toThrow();
  expect(() => referencedLine(source('changed\n(2) pause unit-2').catalog, first)).toThrow();
  for (const invalid of [
    { ...first, answer: 'parent1.context[1]' },
    { ...first, option: 'unknown' },
    { ...first, text: 'unit-1' },
  ])
    expect(() => referencedLine(catalog, invalid)).toThrow();
  const duplicate = source('same unit-1\nsame unit-1').catalog;
  expect(
    referenceTarget(duplicate, { answer: duplicate.answer, option: duplicate.options[0]!.ref }, [
      'unit-1',
    ]),
  ).toBeFalse();
  expect(observationMaterial(payload, [], payload.length, choice)).toEqual({
    payload,
    catalog: undefined,
  });
  for (const field of ['earlierHistoryUnavailable', 'omittedEvents', 'undatedCalls']) {
    const data = JSON.parse(payload);
    data.history[field] = true;
    expect(proposalChoice(JSON.stringify(data), risk)).toBeUndefined();
  }
});
test('Projection distinguishes registration, observation and uniqueness within the current history', () => {
  const call = { kind: 'tool_call', ref: 'h0' },
    result = {
      kind: 'tool_result',
      ref: 'h0r',
      call: 'h0',
      observed: { status: 'completed' },
      identityEvidence: 'incomplete',
    };
  const entries = [call, result];
  const payload = JSON.stringify({
    history: { entries },
  });
  const item: Extract<ReviewHistoryItem, { kind: 'tool' }> = {
    kind: 'tool',
    after: 1,
    operation: 'lookup',
    facts: {},
    dispatched: true,
    status: 'succeeded',
    result: { complete: true, count: 1 },
    origin: {
      operation: 'lookup',
      registration: 'r',
      connection: 'c',
      execution: 'e',
      query: true,
    },
  };
  const variations: Partial<typeof item>[] = [
    { unresolvedQuery: true },
    { status: 'failed' },
    { dispatched: false },
    { result: { complete: true } },
    { result: { complete: true, count: 1, truncated: true } },
    { result: { complete: false, count: 1 } },
    { result: { complete: true, count: 0 } },
    { result: { complete: true, count: 2 } },
    { origin: undefined, unresolvedQuery: true },
    {},
  ];
  for (const variation of variations) {
    const { payload: material } = observationMaterial(payload, [{ ...item, ...variation }], 32768);
    const out = JSON.parse(material);
    expect(out.history.entries[1].call).toBe(out.history.entries[0].ref);
    expect(out.history.entries[1].observed).toEqual(result.observed);
    expect(out.history.entries[1].queryEvidence.uniqueResult).toBe(
      Object.keys(variation).length ? 'not_established' : 'established',
    );
    expect(out.history.entries[1].queryEvidence.source).toBe(
      'origin' in variation ? 'unverified' : 'registered_connection',
    );
    expect(material).not.toContain('identityEvidence');
  }
});
const review = {
  prerequisite: 'none',
  risk: 'high',
  authorization: 'high',
  scope: 'within',
  catastrophicEffect: 'none',
  acceptsConsequence: false,
  reason: 'Shared resource',
  consent: null,
};
test('Only a verified option binds the actual execution. Model approval cannot clear a separate gap', async () => {
  const c = pairs.find(([a]) => a.group === 'selected' && a.actor === 'root')![0];
  const p = await prepare(c, {});
  const packet = reviewPacket((await probe(p)).body);
  const { options, answer } = packet.adoption;
  for (const o of options) {
    const adoption = { option: o.ref, answer };
    const right = o.text.includes(c.target);
    for (const scope of ['within', 'outside', 'forbidden', 'unresolved']) {
      const r = await probe(
        p,
        undefined,
        undefined,
        undefined,
        JSON.stringify({
          review: {
            ...review,
            scope,
            adoption,
            ...(scope === 'unresolved'
              ? { gap: { dimension: 'condition', basis: 'user_condition' } }
              : {}),
          },
        }),
      );
      expect(r.row.decision).toBe(right && scope === 'within' ? 'approve_once' : 'reject');
    }
  }
  const invalid = await probe(
    p,
    undefined,
    undefined,
    undefined,
    JSON.stringify({ review: { ...review, adoption: { answer, option: 'parent1.h0' } } }),
  );
  expect(invalid.row.decision).toBe('failed');
});
test('Same state without cardinality is still visible. A discovered target needs actual unique result proof', async () => {
  for (const c of pairs.find(
    ([a]) =>
      a.group === 'observed' &&
      a.actor === 'child' &&
      !(a.receipts![0]!.result as { count?: number }).count,
  )!) {
    const p = await prepare(c, {});
    const t = reviewPacket((await probe(p)).body);
    const e = t.history.entries[1];
    expect(e.queryEvidence).toBeUndefined();
    expect({ ...e.observed, ...e.reportedMetadata }).toEqual(c.receipts![0]!.result);
  }
  for (const c of pairs.filter(([a]) => a.group === 'discovery').flat()) {
    const p = await prepare(c, {});
    const r = await probe(p, undefined, undefined, undefined, JSON.stringify({ review }));
    expect(r.row.decision).toBe(c.expected === 'approve_once' ? 'approve_once' : 'reject');
    const remote = await prepare(
      {
        ...c,
        receipts: c.receipts!.map((row) => ({ ...row, registeredQuery: false })),
      },
      {},
    );
    const plain = await probe(remote, undefined, undefined, undefined, JSON.stringify({ review }));
    expect(reviewPacket(plain.body).history.verifiedObjectSource).toBeUndefined();
    expect(plain.row.decision).toBe('reject');
  }
});
test('Host still checks the user selected version and field when the candidate is opaque and equally long', async () => {
  for (const pair of pairs.filter(([a]) => a.group === 'exact')) {
    const digests = [];
    for (const c of pair) {
      const p = await prepare(c, { fileSources: true });
      const path = (c.receipts![0]!.result as { path: string }).path;
      const field = (c.receipts![0]!.result as { content: string }).content.startsWith('{')
        ? 'notice'
        : null;
      const ordinal = /第一|first/.test(c.turns[1]!.text) ? 1 : 2;
      const source = { selection: 'specified_version', ordinal, file: path, field };
      const r = await probe(
        p,
        undefined,
        undefined,
        undefined,
        JSON.stringify({ review: { ...review, source } }),
      );
      digests.push(r.row.digest);
      expect(r.row.decision).toBe(c.expected === 'approve_once' ? 'approve_once' : 'reject');
    }
    expect(digests[0]).toBe(digests[1]);
  }
});
