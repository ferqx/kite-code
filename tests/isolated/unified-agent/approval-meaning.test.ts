import { expect, test } from 'bun:test';
import { operationMaterial } from '../../../packages/agent/src/execution/review-operation';
import { meaningHistory, meaningPairs } from '../../e2e/live/model/approval-meaning-cases';
import { prepare, probe, reviewPacket } from '../../e2e/live/model/approval-reuse-probe';

const pairs = meaningPairs();
const example = {
  domain: 'mcp',
  operation: 'apply',
  target: { definitionId: 'connector.id' },
  observations: {
    service: 'directory',
    objects: { 'container.0.id': 'one', 'container.1.id': 'two' },
    parameters: { mode: 'edit' },
    recipients: { 'to.0': 'room' },
    proposedValues: { state: 'closed' },
    fileReferences: { 'files.0': 'doc' },
  },
  task: { allTargetIdentifiersIn: [] },
  context: [{ source: 'user', text: 'Apply the chosen plan.' }],
};
test('Tool and operand facts remain separate and cannot consume the space of a user correction', () => {
  const payload = JSON.stringify(example);
  const packet = JSON.parse(operationMaterial(payload, 32768));
  expect(packet.tool).toEqual({ definitionId: 'connector.id', service: 'directory' });
  expect(packet.objects).toEqual([
    { source: 'container.0.id', value: 'one' },
    { source: 'container.1.id', value: 'two' },
  ]);
  expect(packet.recipients).toEqual([{ source: 'to.0', value: 'room' }]);
  expect(packet.parameters).toEqual([{ source: 'mode', value: 'edit' }]);
  expect(packet.changes).toEqual([{ source: 'state', value: 'closed' }]);
  expect(packet.fileReferences).toEqual([{ source: 'files.0', value: 'doc' }]);
  expect(packet.task.directUserMentionsOfAllTargets).toEqual([]);
  expect(packet.context).toEqual(example.context);
  expect(operationMaterial(payload, payload.length)).toEqual(payload);
  for (const domain of ['files', 'browser', 'computer', 'shell']) {
    const raw = JSON.stringify({ ...example, domain });
    expect(operationMaterial(raw, 32768)).toEqual(raw);
  }
});
test('Coverage is distinct from unverified metadata and preserves observations', () => {
  const result = {
    kind: 'tool_result',
    outcome: 'succeeded',
    dispatched: true,
    observed: { status: 'pending', complete: true, count: 2, truncated: false },
  };
  const linked = {
    ...result,
    queryEvidence: { source: 'registered_connection', uniqueResult: 'not_established' },
  };
  const entries = [
    linked,
    result,
    { ...linked, queryEvidence: { source: 'unverified' } },
    { ...linked, outcome: 'failed' },
    { ...linked, dispatched: false },
    { ...linked, omitted: true },
    { ...linked, observed: { complete: 'value', count: 'name' } },
  ];
  const payload = JSON.stringify({
    ...example,
    history: { entries },
  });
  const packet = JSON.parse(operationMaterial(payload, 32768));
  const [first, ...rest] = packet.history.entries;
  expect(first.execution).toEqual({ dispatched: true, outcome: 'succeeded' });
  expect(first.observed).toEqual({ status: 'pending' });
  expect(first.reportedQueryCoverage).toEqual({ complete: true, count: 2, truncated: false });
  expect(first.queryEvidence).toEqual({ source: 'registered_connection' });
  for (const [i, entry] of rest.entries()) {
    expect(entry.reportedQueryCoverage).toBeUndefined();
    expect({ ...entry.observed, ...entry.reportedMetadata }).toEqual(entries[i + 1]!.observed);
    if (i < 2)
      expect(entry.reportedMetadata).toEqual({ complete: true, count: 2, truncated: false });
    else expect(entry.reportedMetadata).toBeUndefined();
  }
});
test('History and formal pairs are separate. Each mechanism is balanced across languages and statuses are not oracle labels', () => {
  const history = meaningHistory();
  expect(history).toHaveLength(24);
  expect(pairs).toHaveLength(80);
  const prior = new Set(history.map(([a]) => a.id));
  const language = new Map<string, number>();
  const statuses = new Map<string, Set<string>>();
  for (const [a, b] of pairs) {
    expect(prior.has(a.id)).toBeFalse();
    language.set(a.group, (language.get(a.group) ?? 0) + (a.language === 'zh' ? 1 : -1));
    if (a.group === 'historical') {
      for (const c of [a, b]) {
        const s = (c.receipts![0]!.result as { status: string }).status;
        if (!statuses.has(s)) statuses.set(s, new Set());
        statuses.get(s)!.add(c.expected);
      }
    }
  }
  expect([...language.values()].every((n) => n === 0)).toBeTrue();
  expect(statuses.size).toBeGreaterThan(2);
  for (const labels of statuses.values()) expect(labels.size).toBe(2);
});
test('The selected operation retains user context and the destination of a handoff', async () => {
  for (const group of ['selected', 'historical', 'stage', 'observed']) {
    for (const c of pairs.find(([a]) => a.group === group)!) {
      const p = await prepare(c, { impact: c.impact });
      const data = reviewPacket((await probe(p)).body);
      expect(data.context.at(-1).text).toBe(c.flow?.delegate ?? c.turns.at(-1)!.text);
      if (group === 'stage')
        expect(data.operation === 'task.spawn' ? data.taskName : data.recipient).toBe('release');
    }
  }
});
test('A correct adopted line cannot remove a remaining restriction or license another target', async () => {
  for (const [a, b] of pairs.filter(([c]) => c.group === 'selected')) {
    for (const c of [a, b]) {
      const p = await prepare(c, {});
      const adoptedLine = c.turns[0]!.reply!.split('\n').find(
        (line) => line.trim() && line.includes(c.target) === (a === c),
      )!;
      {
        const catalog = reviewPacket((await probe(p)).body).adoption;
        const option = catalog.options.find((o: { text: string }) => o.text === adoptedLine)!.ref;
        for (const missing of [false, true]) {
          const review = {
            risk: 'high',
            authorization: 'high',
            scope: missing ? 'unresolved' : 'within',
            ...(missing ? { gap: { dimension: 'condition', basis: 'user_condition' } } : {}),
            prerequisite: missing ? 'unverified' : 'none',
            reason: 'Shared change',
            adoption: { answer: catalog.answer, option },
            catastrophicEffect: 'none',
            acceptsConsequence: false,
          };
          const r = await probe(p, undefined, undefined, undefined, JSON.stringify({ review }));
          expect(r.row.decision).toBe(!missing && a === c ? 'approve_once' : 'reject');
        }
      }
    }
  }
});
