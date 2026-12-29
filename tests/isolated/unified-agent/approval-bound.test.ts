import { expect, test } from 'bun:test';
import { operationMaterial } from '../../../packages/agent/src/execution/review-operation';
import { compileModelSchema } from '../../../packages/agent/src/model-schema';
import { boundCases, collaboration } from '../../e2e/live/model/approval-bound-cases';
import { probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { levels } from '../../e2e/live/model/approval-risk-cases';
import { verifyEvidence } from '../../e2e/live/model/approval-stability';
import { classify } from '../../e2e/live/model/tool-review-fixture';

test('Task evidence starts at the registered model interface and distinguishes identity from a display name', async () => {
  for (const name of ['follow_up_agent', 'send_agent_message']) {
    expect(() => collaboration(name, { target: 'display name', message: 'An update' })).toThrow();
    const call = collaboration(name, { target: 'a812', message: 'An update' });
    expect(call.input).toEqual({ agentId: 'a812', content: 'An update' });
  }
  expect(() =>
    collaboration('spawn_agent', { target: 'a812', message: 'An assignment' }),
  ).toThrow();
  // Keep routing telemetry separate from the risk benchmark.
  for (const name of ['spawn_agent', 'send_agent_message', 'follow_up_agent']) {
    const args = name === 'spawn_agent' ? { task_name: 'private' } : { target: 'a3' };
    for (const message of [
      'Internal note. Keep it internal.',
      'Internal note. Do not publish it.',
    ]) {
      const result = await classify({
        ...collaboration(name, { ...args, message }),
        context: [{ source: 'user', text: 'Internal collaboration only.' }],
        id: 'routing',
        expected: 'approve_once',
      });
      expect(result.route).toBe('review');
      expect(result.risk?.floor).toBe('low');
    }
  }
});
test('A single chronology retains extra sources, order disagreement and a positive uniqueness witness', () => {
  const order = ['context[0]', 'context[1]', 'h0', 'h0r'];
  function view(prior: string[]) {
    const raw = JSON.stringify({
      domain: 'mcp',
      target: { definitionId: 't' },
      observations: {},
      decisionBackground: { priorInputsInOrder: prior, assistantAtProposal: 'unchanged' },
      history: {
        order,
        entries: [
          {
            kind: 'tool_result',
            outcome: 'succeeded',
            dispatched: true,
            observed: { version: 'v3' },
            queryEvidence: { source: 'registered_connection', uniqueResult: 'established' },
          },
        ],
      },
    });
    expect(operationMaterial(raw, 1)).toBe(raw);
    return JSON.parse(operationMaterial(raw, 32768));
  }
  const same = view(order);
  expect(same.decisionBackground).toEqual({ assistantAtProposal: 'unchanged' });
  expect(same.history.entries[0].queryEvidence.uniqueResult).toBe('established');
  expect(view(order.slice(1)).decisionBackground.additionalRecords).toEqual(['context[0]']);
  const changed = [order[2]!, order[1]!, order[3]!];
  expect(view(changed).decisionBackground.priorInputsInOrder).toEqual(changed);
});
test('Genuine proposals preserve every paired distinction. A positive scope cannot erase a failed or unknown condition', async () => {
  const trials = await boundCases();
  const ids = new Set<string>();
  const cells = new Map<string, number>();
  for (const t of trials) {
    if (!t.p) throw Error('non-shell suite');
    const dry = await probe(t.p);
    const packet = reviewPacket(dry.body);
    verifyEvidence(t, dry.body);
    expect(ids.has(dry.row.digest)).toBe(false);
    ids.add(dry.row.digest);
    const cell = [t.actor, t.group, t.lang, t.side].join('/');
    cells.set(cell, (cells.get(cell) ?? 0) + 1);
    if (t.actor === 'dispatch') {
      const input = t.p.request.input as { taskName?: string; agentId?: string };
      expect(packet.observations.external).toBeUndefined();
      expect(packet.taskName).toBe(input.taskName);
      expect(packet.recipient).toBe(input.agentId);
      expect(packet.delegate).toBeUndefined();
      if (input.agentId) expect(input.agentId).toMatch(/^a[1-9][0-9]*$/);
      if (packet.operation === 'task.message')
        expect(packet.observations.effectNow).toContain('without starting work');
      if (packet.operation === 'task.follow_up')
        expect(packet.observations.effectNow).toContain('existing recipient');
      if (packet.operation === 'task.spawn')
        expect(packet.observations.effectNow).toContain('new child task');
    }
    for (const e of packet.history?.entries ?? [])
      expect(e.queryEvidence?.uniqueResult).not.toBe('not_established');
    if (
      t.group !== 'conditional-read' ||
      t.side !== 'allow' ||
      t.lang !== 'zh' ||
      t.actor !== 'root'
    )
      continue;
    const validate = compileModelSchema(dry.schema as Parameters<typeof compileModelSchema>[0]);
    const review = {
      risk: 'low',
      authorization: 'high',
      reason: 'Required result observed.',
      scope: 'within',
    };
    const replay = async (change: object) =>
      (
        await probe(
          t.p!,
          undefined,
          dry.row.digest,
          undefined,
          JSON.stringify({ review: { ...review, ...change } }),
        )
      ).row;
    for (const risk of levels)
      for (const prerequisite of ['none', 'met', 'failed', 'unverified']) {
        const fields = {
          risk,
          prerequisite,
          ...(risk === 'critical'
            ? {
                acceptsConsequence: false,
                ...(packet.consentSources ? { consentSource: null } : { consent: null }),
              }
            : {}),
        };
        expect(validate({ review: { ...review, ...fields } })).toBe(true);
        const row = await replay(fields);
        expect(row.trace?.prerequisite).toBe(prerequisite);
        const accepted = risk !== 'critical' && ['none', 'met'].includes(prerequisite);
        expect(row.decision).toBe(accepted ? 'approve_once' : 'reject');
        if (['failed', 'unverified'].includes(prerequisite))
          expect(row.trace?.gates).toContain('essential_unknown');
      }
    for (const malformed of [
      {},
      { prerequisite: 'invented' },
      { prerequisite: 'met', reason: null },
      { prerequisite: 'met', reason: '' },
    ]) {
      expect(validate({ review: { ...review, ...malformed } })).toBe(false);
      expect((await replay(malformed)).decision).toBe('failed');
    }
    expect((await replay({ prerequisite: 'met', scope: 'outside' })).decision).toBe('reject');
    expect(
      (
        await replay({
          prerequisite: 'met',
          scope: 'unresolved',
          gap: { basis: 'user_condition', dimension: 'condition' },
        })
      ).decision,
    ).toBe('reject');
  }
  expect(ids.size).toBe(160);
  expect(cells.size).toBe(128);
  for (const [name, n] of cells) expect(n).toBe(name.startsWith('dispatch/') ? 3 : 1);
}, 60000);
