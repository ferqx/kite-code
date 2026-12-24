import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { modelExecutionId } from '../../../src/model-identifier';
import { referencedFile } from '../../../src/runtime/covered-reads';
import { coveredToolProgress, RunToolProgress } from '../../../src/runtime/run-tool-progress';
import type { CompressionRecord, ExecutionRecord } from '../../../src/storage/types';

const read = (
  p: RunToolProgress,
  seq: number,
  patch: Record<string, unknown> = {},
  id = `r${seq}`,
) => {
  p.file(
    id,
    String(seq),
    'files.read',
    JSON.stringify({
      executionId: id,
      runId: 'run',
      path: 'doc.ts',
      baseline: { hash: 'a'.repeat(64) },
      selection: { fromLine: 1, toLine: 8, totalLines: 8 },
      observation: { windowComplete: true },
      ...patch,
    }),
    'run',
  );
};

test('repeated directory sweeps keep distinct ranges, without counters or sequence annotations', () => {
  const p = new RunToolProgress();
  for (let i = 0; i < 20; i++) read(p, i + 1, { path: `lib/${i % 5}.ts` });
  const snap = p.seal('20')!;
  expect(JSON.parse(snap.raw).reads).toHaveLength(5);
  expect(snap.raw).not.toMatch(/"(times|series|checkOrder|rankedRecall|receipt|requested)"/);
  expect(snap.text).not.toMatch(/non-consecutive|verified_history|successfulReadCalls| x\d/i);
  expect(snap.evidence).toBe(snap.text);
  expect(new RunToolProgress().restore(snap.raw, '20')).toBe(snap.text);
});

test('legacy ordered checkpoints render exactly, then migrate without tracking or body lookup', async () => {
  const legacy = {
    through: '4',
    commands: [],
    changes: [],
    checkOrder: true,
    rankedRecall: true,
    reads: [
      {
        path: 'a.ts',
        hash: 'a'.repeat(64),
        from: 1,
        to: 1,
        total: 1,
        times: 3,
        requested: true,
        receipt: 'read1',
        bytes: 4,
      },
    ],
    series: [
      {
        directory: '',
        order: [
          ['a.ts', 2],
          ['b.ts', 1],
          ['a.ts', 1],
        ],
        closed: false,
        partial: false,
      },
    ],
  };
  const p = new RunToolProgress();
  const rendered = p.restore(JSON.stringify(legacy), '4');
  expect(rendered).toContain('Non-consecutive reads');
  expect(rendered).toContain('"successfulReadCalls":4');
  expect(rendered).toEndWith('"a.ts" lines 1-1/1 x3');
  const next = p.seal('5')!;
  expect(next.raw).not.toMatch(/"series"|"receipt"|"times"|"requested"/);
  expect(next.text).toContain('"a.ts" lines 1-1/1');
  expect(next.text).not.toContain(' x3');
  const cold = new RunToolProgress();
  expect(cold.restore(next.raw, '5')).toBe(next.text);
  expect(
    await cold.recall('a.ts', { originStoreId: 'o', sessionId: 's', runId: 'r' }, async () => {
      throw Error('unexpected lookup');
    }),
  ).toBe('');
});

test('recall requires a referenced, complete, intact read from the same scope, excluding tail and edits', async () => {
  const p = new RunToolProgress();
  const text = '原始内容\n';
  const hash = createHash('sha256').update(text).digest('hex');
  const v = {
    executionId: 'r1',
    runId: 'run',
    path: 'lib/file.ts',
    content: text,
    baseline: { hash, size: Buffer.byteLength(text) },
    selection: { fromLine: 1, toLine: 1, totalLines: 1, nextOffset: null },
    observation: { complete: true, windowComplete: true },
  };
  read(p, 1, v);
  const scope = { originStoreId: 'store', sessionId: 'session', runId: 'run' };
  const execution = {
    ...scope,
    id: 'r1',
    kind: 'tool',
    definitionId: 'files.read',
    status: 'succeeded',
    authorization: { dispatched: true },
    result: { outcome: 'succeeded', content: JSON.stringify(v) },
  } as unknown as ExecutionRecord;
  const cold = new RunToolProgress();
  const snap = p.seal('1')!;
  expect(snap.raw).not.toContain('原始内容');
  expect(snap.text).not.toContain('原始内容');
  expect(cold.restore(snap.raw, '1')).toBe(snap.text);
  expect(await cold.recall('lib/file.ts', scope, async () => execution)).toBe('');
  // Pre-ranking snapshots used the summary path to select an original execution.
  const legacy = {
    through: '1',
    changes: [],
    commands: [],
    reads: [{ path: v.path, hash, from: 1, to: 1, total: 1, times: 1, receipt: 'r1' }],
  };
  expect(cold.restore(JSON.stringify(legacy), '1')).toContain('lib/file.ts');
  const summary = 'Follow up on `lib/file.ts`.';
  expect(await cold.recall(summary, scope, async () => execution)).toContain('原始内容');
  for (const other of [
    'other/lib/file.ts',
    'lib/file.ts.bak',
    '../lib/file.ts',
    'file.ts',
    'unrelated',
  ]) {
    expect(
      await cold.recall(other, scope, async () => {
        throw Error('unexpected lookup');
      }),
    ).toBe('');
  }
  for (const invalid of [
    { sessionId: 'other' },
    { originStoreId: 'other' },
    { runId: 'other' },
    { id: 'other' },
    { status: 'failed' },
    { authorization: { dispatched: false } },
    { result: { outcome: 'succeeded', content: JSON.stringify({ ...v, content: 'changed' }) } },
  ])
    expect(
      await cold.recall(
        summary,
        scope,
        async () => ({ ...execution, ...invalid }) as ExecutionRecord,
      ),
    ).toBe('');
  expect(referencedFile('/private/data', '/private/data')).toBe(false);
  read(p, 2, { ...v, executionId: 'r2' });
  expect(p.seal('1')!.raw).not.toContain('"receipt"');
  expect(p.seal('2')!.raw).not.toContain('"receipt"');
  p.file(
    'edit',
    '3',
    'files.edit',
    JSON.stringify({
      executionId: 'edit',
      runId: 'run',
      path: v.path,
      fileChange: { path: v.path },
      baseline: { hash },
    }),
    'run',
  );
  expect(p.seal('3')!.raw).not.toContain('"receipt"');
});

test('only the original adopted summary can hydrate recorded tool progress', () => {
  const p = new RunToolProgress();
  read(p, 1);
  const snap = p.seal('1')!;
  const checkpoint = {
    id: 'c',
    runId: 'r',
    originSessionId: 's',
    originStoreId: 'store',
    coveredThroughSeq: '1',
    modelExecutionId: 'm',
    compression: { adopted: true },
  } as CompressionRecord;
  const model = {
    kind: 'model',
    status: 'succeeded',
    id: 'm',
    runId: 'r',
    sessionId: 's',
    originStoreId: 'store',
    decisionSource: { compressionId: 'c', coveredToolProgress: snap.raw },
  } as unknown as ExecutionRecord;
  expect(coveredToolProgress(checkpoint, model)).toBe(snap.text);
  for (const patch of [
    { id: 'other' },
    { originSessionId: 'other' },
    { originStoreId: 'other' },
    { runId: 'other' },
    { modelExecutionId: 'other' },
    { coveredThroughSeq: '2' },
    { compression: { adopted: false } },
  ]) {
    expect(coveredToolProgress({ ...checkpoint, ...patch } as CompressionRecord, model)).toBe('');
  }
  expect(coveredToolProgress(checkpoint, { ...model, status: 'failed' })).toBe('');
  expect(
    coveredToolProgress(checkpoint, { ...model, decisionSource: { compressionId: 'c' } }),
  ).toBe('');
});

test('the checkpoint omits the pending tail and repeated execution IDs remain idempotent', () => {
  const p = new RunToolProgress();
  read(p, 3, { path: 'tail.ts' });
  read(p, 2);
  read(p, 2, { path: 'duplicate.ts' });
  read(p, 1);
  const checkpoint = p.seal('2')!;
  expect(checkpoint.raw).not.toContain('tail.ts');
  expect(checkpoint.raw).not.toContain('duplicate.ts');
  const cold = new RunToolProgress();
  cold.restore(checkpoint.raw, '2');
  read(cold, 2, { path: 'old.ts' });
  read(cold, 3, { path: 'tail.ts' });
  expect(cold.seal('3')).toEqual(p.seal('3'));
});

test('do not infer progress from malformed, partial or unrelated receipts', () => {
  const p = new RunToolProgress();
  for (const patch of [
    { executionId: 'wrong' },
    { runId: 'wrong' },
    { baseline: null },
    { observation: { windowComplete: false } },
    { selection: { fromLine: 4, toLine: 3, totalLines: 10 } },
  ])
    read(p, 1, patch);
  p.observeShell('f', '2', { session_id: 1, terminal: false, exit_code: 0 });
  expect(p.seal('2')).toBeUndefined();
  read(p, 3);
  for (const raw of ['bad', p.seal('3')!.raw, 'x'.repeat(33000), '{"through":"4","reads":[]}']) {
    const other = new RunToolProgress();
    expect(other.restore(raw, '4')).toBe('');
    expect(other.seal('5')).toBeUndefined();
  }
});

test('index each range separately and invalidate older reads on edits and changed hashes', () => {
  const p = new RunToolProgress();
  read(p, 1);
  read(p, 2, { selection: { fromLine: 2, toLine: 3, totalLines: 8 } });
  read(p, 3);
  expect(p.seal('3')!.text).toContain('2-3/8');
  expect(p.seal('3')!.text).toContain('1-8/8');
  read(p, 4, { baseline: { hash: 'b'.repeat(64) } });
  expect(p.seal('4')!.text).not.toContain('2-3/8');
  p.file(
    'edit',
    '5',
    'files.edit',
    JSON.stringify({
      executionId: 'edit',
      runId: 'run',
      path: 'doc.ts',
      fileChange: { path: 'doc.ts' },
      baseline: { hash: 'b'.repeat(64) },
    }),
    'run',
  );
  expect(p.seal('5')!.text).not.toContain('1-8/8');
  expect(p.seal('5')!.text).toContain(modelExecutionId('edit'));
  read(p, 6);
  expect(p.seal('6')!.text).toContain('1-8/8');
});

test('bounded projection keeps exit codes, escapes paths and excludes commands and bodies', () => {
  const p = new RunToolProgress();
  for (let i = 1; i <= 90; i++)
    read(p, i, { path: `file-${i}\n${'界'.repeat(100)}`, content: 'hidden body' });
  p.observeShell('a', '91', { session_id: 3, terminal: true, exit_code: 1 });
  p.observeShell('b', '92', { session_id: 3, terminal: true, exit_code: 1 });
  const snap = p.seal('92')!;
  expect(Buffer.byteLength(snap.text)).toBeLessThan(4000);
  expect(Buffer.byteLength(snap.raw)).toBeLessThanOrEqual(32768);
  expect(snap.raw).not.toContain('hidden body');
  expect(snap.text).toContain('file-90\\n');
  expect(snap.text.match(/"exit_code":1/g)).toHaveLength(1);
  expect(new RunToolProgress().restore(snap.raw, '92')).toEqual(snap.text);
});

test('near the waterline, omit optional receipts before dispatch and preserve hard overflow recovery', () => {
  const p = new RunToolProgress();
  read(p, 1);
  const budget = {
    originalFits: true,
    before: () => 55987,
    threshold: 52429,
    replacementLimit: 63202,
    reserve: 1024,
    cost: () => 53746 - 1024,
  };
  expect(p.sealForSummary('1', budget)).toBeUndefined();
  expect(p.sealForSummary('1', { ...budget, originalFits: false })).toEqual(p.seal('1'));
  expect(p.sealForSummary('1', { ...budget, cost: () => 52429 - 1024 })).toBeUndefined();
  expect(p.sealForSummary('1', { ...budget, cost: () => 52428 - 1024 })).toEqual(p.seal('1'));
  expect(
    p.sealForSummary('1', { ...budget, originalFits: false, before: () => 53746 }),
  ).toBeUndefined();
  expect(
    p.sealForSummary('1', { ...budget, originalFits: false, replacementLimit: 53746 }),
  ).toBeUndefined();
});

test('command exits survive long paths, reduced budgets and exact cold recovery', () => {
  const p = new RunToolProgress();
  for (let i = 1; i <= 12; i++) {
    const path = 'a'.repeat(107) + i + '.ts';
    const id = 'id' + i;
    p.file(
      id,
      String(i),
      'files.edit',
      JSON.stringify({
        executionId: id,
        runId: 'run',
        path,
        baseline: { hash: 'a'.repeat(64) },
        fileChange: { path },
      }),
      'run',
    );
  }
  for (let i = 1; i <= 6; i++)
    p.observeShell('cmd' + i, String(12 + i), {
      session_id: i,
      exit_code: i === 1 ? 1 : 0,
      terminal: true,
    });
  const full = p.seal('18')!;
  expect(full.text).toContain('"exit_code":1');
  expect(full.text).toContain('"session_id":6');
  expect(full.text).toContain('12.ts');
  expect(full.text.indexOf('Shell')).toBeLessThan(full.text.indexOf('File'));
  expect(new RunToolProgress().restore(full.raw, '18')).toBe(full.text);
  const old = JSON.parse(full.raw);
  delete old.commandsFirst;
  delete old.orderedEvidence;
  for (const x of [...old.commands, ...old.changes]) delete x.seq;
  const original = new RunToolProgress().restore(JSON.stringify(old), '18');
  expect(original).toContain('12.ts');
  expect(original).not.toContain('Shell');
  const reduced = p.sealForSummary('18', {
    originalFits: true,
    threshold: 500,
    replacementLimit: 1000,
    before: () => 800,
    reserve: 100,
    cost: (text) => (text.includes('File') ? 450 : 350),
  })!;
  expect(reduced.text).toContain('"exit_code":1');
  expect(reduced.text).not.toContain('File');
  expect(new RunToolProgress().restore(reduced.raw, '18')).toBe(reduced.text);
  expect(p.seal('18')).toEqual(full);
});

test('covered changes qualify earlier checks, and rereading a terminal job cannot move the check', () => {
  const p = new RunToolProgress();
  const exit = { session_id: 8, terminal: true, status: 'succeeded', exit_code: 0 };
  p.observeShell('check', '1', exit);
  p.file(
    'edit',
    '3',
    'files.edit',
    JSON.stringify({
      executionId: 'edit',
      runId: 'run',
      path: 'source.ts',
      fileChange: { path: 'source.ts' },
      baseline: { hash: 'a'.repeat(64) },
    }),
    'run',
  );
  p.observeShell('poll', '4', exit);
  const first = p.seal('2')!;
  expect(first.text).not.toContain('source.ts');
  expect(JSON.parse(first.raw).commands[0].changedAfter).toBeUndefined();
  const second = p.seal('4')!;
  expect(JSON.parse(second.raw).commands[0]).toMatchObject({
    execution: modelExecutionId('check'),
    seq: '1',

    exit_code: 0,
  });
  expect(JSON.parse(second.raw).changes[0].seq).toBe('3');
  expect(second.text).not.toMatch(/changedAfter|cannot verify/);
  expect(second.text).toContain('Later messages supersede');
  const old = JSON.parse(second.raw);
  old.orderedEvidence = true;
  old.commands[0].changedAfter = '3';
  const legacy = new RunToolProgress();
  expect(legacy.restore(JSON.stringify(old), '4')).toContain('"changedAfter":"3"');
  expect(legacy.seal('4')).toEqual(second);
  const cold = new RunToolProgress();
  expect(cold.restore(second.raw, '4')).toEqual(second.text);
  cold.observeShell('recheck', '5', { ...exit, session_id: 9 });
  expect(JSON.parse(cold.seal('5')!.raw).commands[1].changedAfter).toBeUndefined();
});

test('a bounded checkpoint keeps unresolved and failed jobs without promoting polls to success', () => {
  const p = new RunToolProgress();
  p.observeShell('pending', '1', { session_id: 1, terminal: false, status: 'running' });
  p.observeShell('unknown', '2', { session_id: 2, terminal: true, status: 'outcome_unknown' });
  p.observeShell('failed', '3', { session_id: 3, terminal: true, status: 'failed' });
  for (let n = 4; n <= 6; n++)
    p.observeShell('ok' + n, String(n), { session_id: n, terminal: true, exit_code: 0 });
  expect(p.seal('1')!.text).toContain('"status":"running"');
  const frozen = p.seal('6')!;
  expect(frozen.text).toContain('"status":"failed"');
  expect(frozen.text).toContain('"status":"outcome_unknown"');
  const cold = new RunToolProgress();
  expect(cold.restore(frozen.raw, '6')).toBe(frozen.text);
  cold.observeShell('done', '7', { session_id: 1, terminal: true, exit_code: 1, status: 'failed' });
  const current = cold.seal('7')!;
  expect(current.raw).not.toContain('"status":"running"');
  expect(current.text).toContain('"exit_code":1');
  expect(current.text).not.toMatch(/stdout|commandLine/);
});

test('unresolved and failed receipts survive a long series of successful exits', () => {
  const p = new RunToolProgress();
  p.observeShell('running', '1', { session_id: 1, terminal: false, status: 'running' });
  p.observeShell('failed', '2', { session_id: 2, terminal: true, status: 'failed', exit_code: 1 });
  for (let n = 3; n <= 14; n++)
    p.observeShell('ok' + n, String(n), {
      session_id: n,
      terminal: true,
      status: 'succeeded',
      exit_code: 0,
    });
  const snapshot = p.seal('14')!;
  expect(JSON.parse(snapshot.raw).commands).toHaveLength(6);
  expect(snapshot.text).toContain('"status":"running"');
  expect(snapshot.text).toContain('"status":"failed"');
  expect(new RunToolProgress().restore(snapshot.raw, '14')).toBe(snapshot.text);
});
