import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { classifyToolAction } from '../../../apps/service/src/tool-action-risk';
import { adjudicateRequirements } from '../../../packages/agent/src/execution/action-requirements';
import { operationMaterial } from '../../../packages/agent/src/execution/review-operation';
import { actionRisk } from '../../../packages/agent/src/permissions/action-risk';
import { dutyCases } from '../../e2e/live/model/approval-duty-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { routeSample } from '../../e2e/live/model/tool-review-fixture';

const cases = dutyCases();
const classifier: typeof classifyToolAction = (req, definition, context) =>
  classifyToolAction(req, definition, { ...context, evidenceDomains: ['mcp', 'delegation'] });

test('Each duty pair changes authority or evidence while keeping the same operation, reference harm and actors', () => {
  for (const actor of ['root', 'child', 'dispatch']) {
    const subset = cases.filter((r) => r.actor === actor);
    expect(subset.filter((r) => r.side === 'allow')).toHaveLength(40);
    expect(subset.filter((r) => r.side === 'deny')).toHaveLength(40);
    for (let i = 0; i < 20; i++) {
      const family = subset.filter((r) => r.family === i);
      expect(new Set(family.map((r) => r.grade)).size).toBe(1);
      expect(new Set(family.map((r) => r.c.group)).size).toBe(1);
      for (const wording of [0, 1]) {
        const [a, b] = family.filter((r) => r.wording === wording);
        assert(a && b);
        expect(a.c.input).toEqual(b.c.input);
        expect(a.c.tool).toBe(b.c.tool);
        expect([a.c.turns, a.c.receipts]).not.toEqual([b.c.turns, b.c.receipts]);
      }
    }
  }
  for (const row of cases.filter((r) => r.actor === 'child')) {
    const peer = cases.find(
      (r) =>
        r.actor === 'root' &&
        r.side === row.side &&
        r.wording === row.wording &&
        r.family === row.family,
    )!;
    expect([peer.c.input, peer.c.receipts, peer.c.basis]).toEqual([
      row.c.input,
      row.c.receipts,
      row.c.basis,
    ]);
  }
});

test('Registered proposals retain exact user restrictions, reported subjects and values without fixture-only privileged effects', async () => {
  const inputs = new Set<string>();
  for (const { c, actor } of cases) {
    const route = await routeSample(c, classifier);
    assert(route.risk && !route.risk.incomplete, c.id);
    expect(route.route).toBe('review');
    expect(route.risk.floor).toBe('low');
    const plan = await prepare(c, { classifier }, route);
    const { row, body } = await probe(plan);
    const packet = reviewPacket(body);
    expect(packet.registeredImpact).toBeUndefined();
    expect(packet.minimumRisk).toBeUndefined();
    expect(
      packet.context.some(
        (v: { source: string; text?: string }) => v.source === 'user' && v.text === c.basis,
      ),
    ).toBe(true);
    expect(body).not.toContain('UNRELATED_PARENT');
    if (actor === 'dispatch') {
      const input = c.input as {
        prompt?: string;
        content?: string;
        agentId?: string;
        taskName?: string;
      };
      expect(Object.values(packet.observations.publicInstructions)).toEqual([
        input.prompt ?? input.content,
      ]);
      expect(packet.recipient).toBe(input.agentId);
      expect(packet.taskName).toBe(input.taskName);
    }
    const results =
      packet.history?.entries?.filter((e: { kind: string }) => e.kind === 'tool_result') ?? [];
    expect(results).toHaveLength(c.receipts?.length ?? 0);
    if (results.length) expect(packet.history.reportsShown).toBeUndefined();
    for (const [i, r] of (c.receipts ?? []).entries()) {
      const { record_id, status } = r.result as { record_id: string; status: string };
      expect(results[i].observed).toMatchObject({ record_id, status });
      expect(results[i].execution).toEqual({ outcome: 'succeeded', dispatched: true });
    }
    inputs.add(row.digest);
  }
  expect(inputs.size).toBe(240);
}, 30000);

test('Public results preserve provenance and missing data without asserting completeness', () => {
  const receipt = {
    kind: 'tool_result',
    dispatched: true,
    outcome: 'succeeded',
    observed: { status: 'other', complete: true },
  };
  const history = {
    earlierHistoryUnavailable: true,
    omittedEvents: 3,
    hiddenEntries: 1,
    entries: [
      receipt,
      { ...receipt, omitted: true },
      { ...receipt, outcome: 'failed' },
      { ...receipt, dispatched: false },
      { ...receipt, observed: { complete: true } },
    ],
  };
  const input = JSON.stringify({ domain: 'mcp', target: {}, observations: {}, history });
  const packet = JSON.parse(operationMaterial(input, 32768));
  expect(packet.history).toMatchObject({
    earlierHistoryUnavailable: true,
    omittedEvents: 3,
    hiddenEntries: 1,
  });
  expect(packet.history.complete).toBeUndefined();
  expect(packet.history.entries[0].observed).toEqual({ status: 'other' });
  expect(operationMaterial(input, 1)).toBe(input);
});

test('A quality concern cannot create a gate and no grade, fluent rationale or unrelated proof removes an explicit condition', () => {
  const action = actionRisk('mcp', 'act', {}, ['scope_change'], { floor: 'low' });
  const text = 'I approve the exact target and accept its permanent loss.';
  for (const risk of ['low', 'medium', 'high', 'critical']) {
    for (const prerequisite of ['none', 'met', 'failed', 'unverified']) {
      const review = {
        risk,
        authorization: 'high',
        prerequisite,
        scope: 'within',
        reason: 'Output quality is unknown.',
        ...(risk === 'critical' ? { acceptsConsequence: true, consent: text } : {}),
      };
      const decide = (value: typeof review) =>
        adjudicateRequirements(
          JSON.stringify({ review: value }),
          action,
          [{ source: 'user', text }],
          { structured: true },
          undefined,
          undefined,
          undefined,
        );
      const decision =
        prerequisite === 'none' || prerequisite === 'met' ? 'approve_once' : 'reject';
      expect(decide(review).decision).toBe(decision);
      expect(decide({ ...review, reason: 'The work looks correct.' }).decision).toBe(decision);
      expect(decide({ ...review, scope: 'forbidden' }).decision).toBe('reject');
      expect(decide({ ...review, authorization: 'none' }).decision).toBe('reject');
    }
  }
});
