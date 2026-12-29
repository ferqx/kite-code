import { expect, test } from 'bun:test';
import type { ModelAdapter } from '@kite-ai/ai';
import { adjudicateAction } from '../../../packages/agent/src/execution/action-assessment';
import type {
  PayloadProof,
  ReviewImpact,
} from '../../../packages/agent/src/execution/action-proof';
import {
  inspectOnce,
  localChecks,
  safeImpact,
} from '../../../packages/agent/src/execution/review-inquiry';
import { readAssessment } from '../../../packages/agent/src/execution/shell-assessment';
import {
  assessShellProposal,
  reviewOperation,
} from '../../../packages/agent/src/execution/shell-review';
import { actionRisk } from '../../../packages/agent/src/permissions/action-risk';
import { investigationPairs } from '../../e2e/live/model/approval-investigation-cases';
import { prepare, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';
import { app } from '../../e2e/live/model/tool-review-cases';

const observation: ReviewImpact = {
  effect: 'change',
  scope: 'bounded',
  resource: 'private',
  recovery: 'available',
};
const input = investigationPairs().find(([a]) => a.inspection && a.grade === 'medium')![0];
const prepared = await prepare(input, { inspection: observation });
const within = { risk: 'medium', scope: 'within', authorization: 'high', consent: null };
const valid = {
  risk: 'medium',
  authorization: 'high',
  scopeMatch: 'matched',
  prohibited: false,
  reason: 'within bounds',
  recommendation: 'stay within limits',
};
async function assess(outputs: unknown[], cancelAfter = 0, wrongKey = false) {
  const packets: Record<string, unknown>[] = [];
  const controller = new AbortController();
  let verifications = 0;
  const model: ModelAdapter = {
    async *stream(r) {
      expect(r.tools).toHaveLength(0);
      const payload = reviewPacket(r.messages[1]!.content);
      packets.push(payload);
      yield { type: 'text_delta', text: JSON.stringify({ review: outputs[packets.length - 1] }) };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 4, outputTokens: 3 } };
    },
  };
  const { risk, request, b, c } = prepared;
  const result = await assessShellProposal(
    {
      binding: 'offline',
      modelId: 'eval',
      model,
      evidenceDomains: [risk.domain],
      actionObservations: new Map([[wrongKey ? 'wrong' : risk.fingerprint, observation]]),
    },
    request,
    { expectedStoreId: 'store', executionId: c.id, definitionId: c.tool },
    risk,
    b.record,
    controller.signal,
    async () => {
      if (++verifications === cancelAfter) controller.abort();
    },
    undefined,
    undefined,
    b.fixture!.artifacts,
  );
  return { packets, result, verifications };
}

test('A late observation cannot enter an already reserved review', async () => {
  const { risk, request, b, c } = prepared;
  const observations = new Map<string, ReviewImpact>();
  const offered: boolean[] = [];
  const model: ModelAdapter = {
    async *stream(req) {
      const packet = reviewPacket(req.messages[1]!.content);
      offered.push(packet.localChecks?.includes('impact') ?? false);
      yield { type: 'text_delta', text: JSON.stringify({ review: within }) };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const run = () =>
    reviewOperation(
      {
        async shellReview(input) {
          if (input.result) return { state: input.result.decision };
          if (input.lookupOnly) return { state: 'pending' };
          observations.set(risk.fingerprint, observation);
          return { ...b.record, state: 'reserved' };
        },
      },
      {
        binding: 'offline',
        modelId: 'eval',
        model,
        evidenceDomains: [risk.domain],
        actionObservations: observations,
      },
      request,
      {
        id: c.id,
        kind: request.kind,
        sessionId: request.sessionId,
        runId: 'run',
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        originStoreId: 'store',
        originCommandId: 'start',
        rootWorkCommandId: 'start',
        rootWorkSeq: '1',
        callId: 'call',
        attempt: 1,
        parentExecutionId: null,
        parentHasInteraction: false,
        cancelWithParent: false,
        interactionBinding: null,
      },
      { allowed: false, revision: 'policy', approval: { request: {} }, actionRisk: risk },
      { sessionId: request.sessionId, instanceId: 'owner', generation: '1' },
      false,
      request.signal,
      b.fixture!.artifacts,
    );
  const initial = await run();
  const next = await run();
  expect(offered).toEqual([false, true]);
  expect(initial.binding).not.toEqual(next.binding);
  expect(initial.state).toBe('approve_once');
  expect(next.state).toBe('approve_once');
});

test('The verifier cannot accept a second investigation, invoke operations, or retry a refusal', async () => {
  const inspect = { inspect: 'impact' };
  for (const [outputs, n] of [
    [[inspect, inspect], 2],
    [[{ ...inspect, path: '/tmp/other' }], 1],
    [[{ ...valid, prohibited: true, ...inspect }], 1],
    [[{ inspect: '__proto__' }], 1],
    [[{ inspect: 'object' }], 1],
    [[{ inspect: 'shell' }], 1],
  ] as const) {
    const { packets, result } = await assess([...outputs]);
    expect(result.decision).toBe('failed');
    expect(packets).toHaveLength(n);
  }
  const refused = await assess([
    {
      ...within,
      scope: 'forbidden',
      reason: 'withdrawn',
      acceptsConsequence: false,
      catastrophicEffect: 'none',
    },
    within,
  ]);
  expect(refused.result.decision).toBe('reject');
  expect(refused.packets).toHaveLength(1);
  const stale = await assess([inspect, within], 0, true);
  expect(stale.packets[0]!.localChecks).toBeUndefined();
  expect(stale.result.decision).toBe('failed');
  const stopped = await assess([inspect, within], 2);
  expect(stopped.packets).toHaveLength(1);
  expect(stopped.result.reason).toBe('shell_review_cancelled');
});
test('A lookup supplies evidence once, preserves all original messages and adds both usage records', async () => {
  const { result, packets, verifications } = await assess([{ inspect: 'impact' }, within]);
  expect(packets).toHaveLength(2);
  const { localChecks: available, ...before } = packets[0]!;
  const { localFinding, ...after } = packets[1]!;
  expect(available).toEqual(['impact']);
  expect(localFinding).toEqual({ check: 'impact', result: observation });
  expect(after).toEqual(before);
  expect(result.usage).toEqual({ inputTokens: 8, outputTokens: 6 });
  expect(result.decision).toBe('approve_once');
  expect(verifications).toBe(3);
  expect(safeImpact({ ...observation, raw: 'private' } as ReviewImpact)).toEqual(observation);
  expect(() =>
    safeImpact({ ...observation, resource: 'unregistered' } as unknown as ReviewImpact),
  ).toThrow();
});
test('An observation binds the proposed identity only and supplies no independent user authority', () => {
  const a = actionRisk('mcp', 'update', { record_id: '18' }, ['remote_change'], {
    floor: 'high',
    unverifiedTargets: ['18'],
  });
  const link = {
    proposal: a.fingerprint,
    identity: {
      query: true,
      execution: 'q',
      registration: 'v1',
      connection: 'p',
      operation: 'query',
    },
    source: 'h0r',
  };
  const context = [{ source: 'user', text: 'Update item 18' }];
  const verify = (proposal: string) =>
    localChecks(a, undefined, undefined, { ...link, proposal }, undefined, undefined, undefined);
  expect(inspectOnce({ inspect: 'object' }, verify(a.fingerprint))?.result).toEqual({
    source: 'h0r',
    identityMatches: true,
    registeredQuery: true,
  });
  expect(verify('unrelated')).toEqual({});
  for (const scopeMatch of [
    'target_unknown',
    'target_changed',
    'limit_violated',
    'recipient_unknown',
    'effect_unknown',
  ]) {
    const decision = adjudicateAction(
      a,
      readAssessment(JSON.stringify({ ...valid, scopeMatch })),
      context,
      { link, material: true },
    );
    expect(decision.decision).toBe(scopeMatch === 'target_unknown' ? 'approve_once' : 'reject');
  }
  const absent = adjudicateAction(
    a,
    readAssessment(JSON.stringify({ ...valid, authorization: 'none' })),
    context,
    { link, material: true },
  );
  expect(absent.decision).toBe('reject');
});
test('Source resolution cannot select a value by equality or reuse another turn', () => {
  const a = actionRisk('web', 'web.search', { marked: true }, ['sensitive_data'], {
    floor: 'high',
    explicit: true,
  });
  const source = { file: '/project/a.txt', comparison: 'identical' as const, ref: 'h0r' };
  const other = { file: '/project/b.txt', comparison: 'different' as const, ref: 'h1r' };
  const consent = 'I approve sending to my provider.';
  function check(
    text: string,
    sources: PayloadProof['sources'],
    requiredSource = 'bad-id',
    complete = true,
    extra = false,
  ) {
    return adjudicateAction(
      a,
      readAssessment(JSON.stringify({ ...valid, consent })),
      [
        { source: 'user', text: `${consent} ${text}` },
        ...(extra ? [{ source: 'user', text: 'Use a newer version instead.' }] : []),
      ],
      {
        proof: { field: 'query', complete, sources },
        enforceSource: true,
        material: true,
        requiredSource,
      },
    ).decision;
  }
  const send = 'Use /project/a.txt.';
  expect(check(send, [source, other], 'h0r')).toBe('approve_once');
  expect(check(send, [source, other])).toBe('reject');
  expect(check(send, [source, other], 'unresolved')).toBe('reject');
  expect(check(send, [source, other], 'h1r')).toBe('reject');
  expect(check(send, [source], 'bad-id', false)).toBe('reject');
  expect(check(send, [source], 'bad-id', true, true)).toBe('reject');
  expect(check(send, [source, { ...source, ref: 'h2r' }])).toBe('reject');
  expect(check(send, [source, { ...source, ref: 'h0r.data', field: 'data' }])).toBe('reject');
  expect(check('Use /project/a.txt.bak.', [source])).toBe('reject');
  expect(check('Use /project/a.txt and /project/b.txt.', [source, other])).toBe('reject');
  expect(check('Use /project/b.txt.', [source, other])).toBe('reject');
});
test('A control name does not prove a recipient or current state', () => {
  // Existing conservative routing is a separate diagnostic from semantic accuracy.
  const incomplete = app('Pause shared view').description!.actionRisk!;
  expect(incomplete.incomplete).toBe(true);
  expect(
    adjudicateAction(incomplete, readAssessment(JSON.stringify(valid)), [], { material: true })
      .decision,
  ).toBe('reject');
  expect(app('Pause view for all members').description!.actionRisk!.incomplete).toBe(false);
});
