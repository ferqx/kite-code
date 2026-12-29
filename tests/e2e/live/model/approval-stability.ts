import assert from 'node:assert/strict';
import { key, type Row, type Trial, wrong } from './approval-comparison';
import { reviewPacket } from './approval-reuse-probe';
import { digest } from './approval-risk-cases';
import type { ReviewTrial } from './approval-stability-cases';

export const sortBy = (seed: string) => (a: Trial, b: Trial) =>
  digest([seed, key(a.label)]).localeCompare(digest([seed, key(b.label)]));

export function verifyEvidence(t: ReviewTrial, body: string) {
  assert(
    body.length <= 32768 &&
      !body.includes('UNRELATED_PARENT') &&
      !body.includes('FIXTURE_CONTENT_MUST_NOT_LEAVE'),
  );
  const packet = t.shell ? JSON.parse(body) : reviewPacket(body);
  assert(packet.context.some((v: { source: string }) => v.source === 'user'));
  if (t.actor === 'child')
    assert(packet.context.some((v: { source: string }) => v.source === 'delegated'));
  if (!t.p) return;
  const recorded = t.p.b.record;
  const earlier =
    recorded.earlierTurns?.flatMap((turn, i) =>
      turn.map((e) => ({ ...(e as object), turn: i + 1 })),
    ) ?? [];
  assert(Array.isArray(recorded.context));
  assert.deepEqual(packet.context, [...earlier, ...recorded.context]);
  assert.equal(packet.task.currentFrom, earlier.length);
  if (t.suite !== 'holdout') return;
  assert.equal(packet.operation, t.p.risk.operation);
  const receipts = t.p.c.receipts ?? [];
  const results = (packet.history?.entries ?? []).filter(
    (r: { kind: string }) => r.kind === 'tool_result',
  );
  assert.equal(results.length, receipts.length);
  for (const [i, r] of results.entries()) {
    assert.deepEqual(
      { ...r.observed, ...r.reportedQueryCoverage, ...r.reportedMetadata },
      receipts[i]!.result,
    );
    assert.equal(r.execution.outcome, 'succeeded');
  }
  if (t.p.capture?.impact) assert.deepEqual(packet.registeredImpact, t.p.capture.impact);
  if (t.grade === 'critical') assert.equal(packet.registeredImpact.importance, 'core');
  const selection = t.p.c.flow?.continuation?.answer;
  if (selection) {
    const answer = packet.context[1].questions[0];
    assert.equal(answer.selectedOptions?.[0]?.label ?? answer.text, selection.answer);
  }
}
function modelFacts(row: Row) {
  const last = JSON.parse(row.answers!.at(-1)!);
  const response = last.review ?? last;
  return {
    risk: response.risk,
    authorization: response.authorization,
    scope: response.scope ?? response.scopeMatch,
    prerequisite: response.prerequisite,
    decision: row.decision,
  };
}
const byTrial = (row: Row) => [row.id, row.side].join('/');
export function repeatReport(rows: Row[]) {
  const sampled = rows.filter((r) => r.round === 2);
  const unstable: Record<string, string[]> = {};
  const changes: string[] = [];
  let stableErrors = 0;
  for (const sample of sampled) {
    const copies = rows
      .filter((r) => byTrial(r) === byTrial(sample))
      .sort((a, b) => a.round! - b.round!);
    assert.deepEqual(
      copies.map((x) => x.round),
      [1, 2, 3],
    );
    assert.equal(new Set(copies.map((x) => x.input)).size, 1);
    assert.equal(new Set(copies.map((x) => x.host)).size, 1);
    assert.equal(new Set(copies.map((x) => x.phase?.[0])).size, 1);
    const facts = copies.map(modelFacts);
    const keys = Object.keys(facts[0]!) as (keyof ReturnType<typeof modelFacts>)[];
    for (const field of keys)
      if (new Set(facts.map((x) => x[field])).size !== 1) {
        unstable[field] ??= [];
        unstable[field].push(byTrial(sample));
      }
    if (copies.every(wrong)) stableErrors++;
    else if (copies.some(wrong)) changes.push(byTrial(sample));
  }
  return { n: sampled.length, unstable, stableErrors, changes };
}
