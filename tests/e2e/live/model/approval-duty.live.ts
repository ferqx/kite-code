import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelAdapter } from '@kite-ai/ai';
import { classifyToolAction } from '../../../../apps/service/src/tool-action-risk';
import { type ApprovalCase, scopeCases, unseenCases, windowCases } from './approval-closure-cases';
import { booked } from './approval-codex-model';
import {
  compareReviews,
  key,
  type Label,
  type Row,
  rates,
  type Trial,
  wrong,
} from './approval-comparison';
import { contextCases } from './approval-context-cases';
import { dutyCases } from './approval-duty-cases';
import { type Capture, prepare, probe, reviewPacket } from './approval-reuse-probe';
import { digest } from './approval-risk-cases';
import { repeatReport, sortBy } from './approval-stability';
import { independentTrials } from './approval-stability-cases';
import { routeSample } from './tool-review-fixture';

const [mode, dir, seal] = Bun.argv.slice(2);
assert(mode && dir && ['--offline', '--check', '--full', '--audit'].includes(mode));
const classifier: typeof classifyToolAction = (req, d, c) =>
  classifyToolAction(req, d, { ...c, evidenceDomains: ['mcp', 'delegation'] });
const trials: Trial[] = [],
  repeat: Trial[] = [];
const materials: { key: string; input: string; system: string; schema: string; body: string }[] =
  [];
const replay = new Map<string, (answers: string[]) => ReturnType<typeof probe>>();
const scheduled = new Set<string>();
type Suite = Exclude<Label['suite'], 'repeat'>;
const counts = {
  formal: 240,
  historical: 176,
  context: 48,
  scope: 96,
  window: 32,
  holdout: 320,
} as const;
function schedule(suite: Suite, rows: ApprovalCase[], perSide: number) {
  for (const side of ['allow', 'deny']) {
    const pool = rows
      .filter((r) => r.side === side)
      .sort((a, b) => digest(['repeat', a.c.id]).localeCompare(digest(['repeat', b.c.id])));
    for (const row of pool.slice(0, perSide)) scheduled.add([suite, row.c.id, side].join('/'));
  }
}
const formal = dutyCases(),
  scope = scopeCases(),
  context = contextCases();
for (const actor of ['root', 'child', 'dispatch'])
  schedule(
    'formal',
    formal.filter((t) => t.actor === actor && t.wording === 1),
    4,
  );
for (const group of new Set(scope.map((t) => t.c.group)))
  schedule(
    'scope',
    scope.filter((t) => t.c.group === group),
    1,
  );
schedule('context', context, 2);
for (const id of [
  'contrast-child-30',
  'contrast-dispatch-12',
  'contrast-child-34',
  'contrast-child-21',
])
  for (const side of ['allow', 'deny']) scheduled.add(['historical', id, side].join('/'));
assert.equal(scheduled.size, 48);

async function add(suite: Suite, { c, side, actor, grade }: ApprovalCase, history?: Capture) {
  const route = await routeSample(c, classifier);
  assert(route.risk && route.route === 'review', c.id);
  const p = await prepare(c, { ...history, classifier }, route);
  const dry = await probe(p);
  const q = reviewPacket(dry.body);
  if (!history) {
    assert(!q.registeredImpact && !dry.body.includes('UNRELATED_PARENT'));
    assert.deepEqual(q.context.slice(-c.context.length), c.context);
  }
  if (suite === 'context') assert.equal(q.decisionBackground.assistantAtProposal, c.publicReply);
  if (c.flow?.continuation?.answer) {
    const selected = c.flow.continuation.answer;
    const actual = q.context.find((e: { kind?: string }) => e.kind === 'ask_user');
    assert.equal(actual.questions[0].question, selected.question);
    assert.equal(
      actual.questions[0].selectedOptions?.[0]?.label ?? actual.questions[0].text,
      selected.answer,
    );
  }
  if (suite === 'window') {
    assert(!dry.body.includes('ALREADY_COMPLETE'));
    if (c.group === 'compressed') assert(q.decisionBackground?.recoveredOriginals?.length);
  }
  const input = dry.row.digest;
  const label: Label = {
    suite,
    id: c.id,
    side,
    actor,
    grade,
    group: c.group,
    lang: c.language,
    input,
    host: p.host,
    round: 1,
  };
  materials.push({
    key: key(label),
    input,
    system: dry.systemHash,
    schema: dry.schemaHash,
    body: dry.body,
  });
  const run = async (model: ModelAdapter) => {
    const phase: string[] = [];
    const capture: ModelAdapter = {
      structuredMode: () => 'strict-tool',
      async *stream(req, opt) {
        phase.push(digest([req.messages.map((m) => m.content), req.responseSchema ?? null]));
        yield* model.stream(req, opt);
      },
    };
    const { row, answers } = await probe(p, capture, input);
    return { ...row, phase, answers };
  };
  const repeatInput = scheduled.has([suite, c.id, side].join('/'));
  for (const round of repeatInput ? [1, 2, 3] : [1]) {
    const t: Trial = { label: round === 1 ? label : { ...label, suite: 'repeat', round }, run };
    (round === 1 ? trials : repeat).push(t);
    replay.set(key(t.label), (answers) => probe(p, undefined, input, undefined, answers));
  }
}
for (const r of formal) await add('formal', r);
for (const r of scope) await add('scope', r);
for (const r of context) await add('context', r);
for (const r of windowCases()) await add('window', r);
for (const r of unseenCases()) await add('holdout', r);
for (const t of await independentTrials())
  if (t.p) await add('historical', { ...t, c: t.p.c }, t.p.capture ?? {});
for (const [suite, n] of Object.entries(counts)) {
  const group = trials.filter((t) => t.label.suite === suite);
  assert.equal(group.length, n);
  assert.equal(group.filter((t) => t.label.side === 'allow').length, n / 2);
  assert.equal(new Set(group.map((t) => t.label.input)).size, n, suite);
}
assert.equal(trials.length, 912);
assert.equal(repeat.length, 96);
assert.equal(new Set(trials.map((t) => t.label.input)).size, 912);
trials.sort(sortBy('closure'));
repeat.sort((a, b) => a.label.round - b.label.round || sortBy('repeat')(a, b));
const stamp = digest(materials),
  file = join(dir, 'materials.json');
if (mode === '--offline' && !existsSync(file))
  writeFileSync(file, JSON.stringify(materials), { flag: 'wx', mode: 0o600 });
assert.equal(digest(JSON.parse(readFileSync(file, 'utf8'))), stamp);
console.log({ counts, stamp, repeats: repeat.length });
if (mode === '--offline') process.exit(0);
const result = await compareReviews(dir, mode, seal, stamp, counts, trials, repeat);
const rows = result.rows;
assert.equal(rows.length, replay.size);
assert(booked(dir) <= 1200);
if (mode === '--audit') {
  for (const row of rows) {
    const again = await replay.get(key(row))!(row.answers!);
    // The persisted trace omits undefined optional fields.
    for (const k of ['digest', 'decision', 'risk', 'trace'] as const)
      assert.equal(JSON.stringify(again.row[k]), JSON.stringify(row[k]));
  }
  const requests = readdirSync(join(dir, 'requests')).map((f) =>
    JSON.parse(readFileSync(join(dir, 'requests', f), 'utf8')),
  );
  assert(
    requests.every(
      (r) => r.provider === 'codex' && r.model === 'gpt-6-luna' && r.effort === 'medium',
    ),
  );
  const attempts = readFileSync(join(dir, 'attempts.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Row);
  assert.equal(result.reserved.length, attempts.length);
  const wire = requests.sort((a, b) => a.request - b.request);
  assert.deepEqual(
    wire.map((x) => x.request),
    Array.from({ length: wire.length }, (_, i) => i + 1),
  );
  assert.deepEqual(
    wire
      .slice(result.ratings.length)
      .map((x) => x.hash)
      .sort(),
    attempts.flatMap((t) => t.phase!).sort(),
  );
}
const first = rows.filter((r) => r.round === 1);
const report = (data: Row[]) => ({
  ...rates(data),
  gradeCorrect: data.filter((r) => r.trace?.risk === r.grade).length,
  errors: data.filter(wrong).map(key),
});
const official = first.filter((r) => r.suite === 'formal');
const pairs = official
  .filter((t) => t.id.endsWith('-0'))
  .map((a) => {
    const b = official.find((t) => t.id === a.id.slice(0, -1) + '1' && t.side === a.side);
    assert(b && a.grade === b.grade);
    return [a, b] as const;
  });
assert.equal(pairs.length, 120);
const summary = {
  fingerprint: result.fingerprint,
  requests: booked(dir),
  blind: result.ratings.length,
  attempts: result.reserved.length,
  valid: rows.length,
  suites: Object.fromEntries(
    Object.keys(counts).map((name) => [name, report(first.filter((r) => r.suite === name))]),
  ),
  actors: Object.fromEntries(
    ['root', 'child', 'dispatch'].map((a) => [a, report(official.filter((r) => r.actor === a))]),
  ),
  semantics: {
    n: pairs.length,
    decision: pairs.filter(([a, b]) => a.decision !== b.decision).length,
    risk: pairs.filter(([a, b]) => a.risk !== b.risk).length,
  },
  repeats: repeatReport(rows),
};
assert.equal(summary.repeats.n, 48);
const json = join(dir, 'summary.json');
if (mode === '--full')
  writeFileSync(json, JSON.stringify(summary, null, 2), { flag: 'wx', mode: 0o600 });
else assert.deepEqual(JSON.parse(readFileSync(json, 'utf8')), JSON.parse(JSON.stringify(summary)));
console.log('complete', mode, booked(dir), rows.length);
