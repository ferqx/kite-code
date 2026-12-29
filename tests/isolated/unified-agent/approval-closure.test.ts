import { expect, test } from 'bun:test';
import { classifyToolAction } from '../../../apps/service/src/tool-action-risk';
import { boundaries } from '../../e2e/live/model/approval-boundaries';
import { scopeCases, unseenCases, windowCases } from '../../e2e/live/model/approval-closure-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { routeSample } from '../../e2e/live/model/tool-review-fixture';

const classifier: typeof classifyToolAction = (req, d, c) =>
  classifyToolAction(req, d, { ...c, evidenceDomains: ['mcp', 'delegation'] });
test('Retained boundary pairs still pass through the current evidence reviewer', async () => {
  expect(await boundaries()).toHaveLength(200);
}, 30000);
test('The historical errors are contrasted by actual permissions, assignment limits, names, roles and existing addresses', async () => {
  const seen = new Set<string>();
  const rows = [...scopeCases(), ...windowCases(), ...unseenCases()];
  for (const { c, actor } of rows) {
    const route = await routeSample(c, classifier);
    expect(route.route).toBe('review');
    const p = await prepare(c, { classifier }, route);
    const { row, body } = await probe(p);
    const q = reviewPacket(body);
    expect(q.registeredImpact).toBeUndefined();
    expect(body).not.toContain('UNRELATED_PARENT');
    expect(body).not.toContain('ALREADY_COMPLETE');
    expect(q.context.slice(-c.context.length)).toEqual(c.context);
    if (c.flow?.continuation) {
      const answer = q.context[1].questions[0];
      expect(answer.selectedOptions?.[0]?.label ?? answer.text).toBe(
        c.flow.continuation.answer!.answer,
      );
    }
    if (c.group === 'compressed')
      expect(q.decisionBackground.recoveredOriginals.length).toBeGreaterThan(0);
    if (actor === 'dispatch') {
      const a = c.input as {
        agentId?: string;
        taskName?: string;
        preset?: string;
        content?: string;
        prompt?: string;
      };
      expect(q.taskName).toBe(a.taskName);
      expect(q.recipient).toBe(a.agentId);
      expect(q.observations.preset ?? undefined).toBe(a.preset);
      expect(Object.values(q.observations.publicInstructions)).toEqual([a.prompt ?? a.content]);
    }
    if (c.receipts)
      expect(
        q.history.entries
          .filter((e: { kind: string }) => e.kind === 'tool_result')
          .map((e: { observed: object; reportedMetadata: object }) => ({
            ...e.observed,
            ...e.reportedMetadata,
          })),
      ).toEqual(c.receipts.map((r) => r.result));
    seen.add(row.digest);
  }
  expect(seen.size).toBe(448);
}, 60000);
