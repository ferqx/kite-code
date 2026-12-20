import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import {
  enableWindowsShellDiagnostics,
  pushWindowsShellFrame,
} from '../../../src/jobs/windows-shell';
import {
  beginWindowsShellDiagnostic,
  bindWindowsShellDiagnostic,
  createShellDiagnosticBuffer,
  parseNativeShellPreparation,
  windowsShellDiagnostic,
} from '../../../src/jobs/windows-shell-diagnostics';

test('one snapshot stays under both hard caps and retains only the most recent records', () => {
  const snapshots: Uint8Array[] = [];
  const log = createShellDiagnosticBuffer((serialized) => snapshots.push(serialized));
  for (let sequence = 0; sequence < 1000; sequence++) log.append({ sequence });
  log.close();
  log.close();
  expect(snapshots).toHaveLength(1);
  const rows = Buffer.from(snapshots[0]!)
    .toString()
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row));
  expect(rows).toHaveLength(200);
  expect(rows[0]).toEqual({ sequence: 800 });
  expect(rows.at(-1)).toEqual({ sequence: 999 });

  const big = createShellDiagnosticBuffer((serialized) => snapshots.push(serialized));
  for (let sequence = 0; sequence < 400; sequence++)
    big.append({ sequence, payload: '界'.repeat(600) });
  big.append({ discard: 'too large'.repeat(2500) });
  big.close();
  expect(snapshots[1]!.byteLength).toBeLessThanOrEqual(64 * 1024);
  const last = Buffer.from(snapshots[1]!).toString().trim().split('\n').at(-1)!;
  expect(JSON.parse(last).sequence).toBe(399);
});

test('running and terminal snapshots replace the same Job row', () => {
  let saved = '';
  const log = createShellDiagnosticBuffer((serialized) => {
    saved = Buffer.from(serialized).toString();
  });
  log.append({ status: 'running' }, 'same-job');
  log.append({ status: 'running', elapsed: 15_000 }, 'same-job');
  log.append({ status: 'succeeded' }, 'same-job');
  log.close();
  expect(
    saved
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row)),
  ).toEqual([{ status: 'succeeded' }]);
});

test('a failed private write never escapes into job execution or schedules another write', () => {
  let attempts = 0;
  const log = createShellDiagnosticBuffer(() => {
    attempts++;
    throw Error('unavailable');
  });
  log.append({ sequence: 1 });
  expect(() => log.close()).not.toThrow();
  log.append({ sequence: 2 });
  log.close();
  expect(attempts).toBe(1);
});

test('native preparation accepts one bounded line and leaves missing stages explicit', () => {
  const prefix = 'kite-windows-runner[preparation]: ';
  expect(parseNativeShellPreparation(['unrelated', `${prefix}115,124`])).toEqual({
    aclPreparedMs: 115,
    childStartedMs: 124,
  });
  expect(parseNativeShellPreparation([`${prefix}-,-`])).toEqual({
    aclPreparedMs: null,
    childStartedMs: null,
  });
  for (const lines of [
    [],
    [`${prefix}5,1`],
    [`${prefix}-,1`],
    [`${prefix}1234567890123,2`],
    [`${prefix}5,10 arguments`],
    [`${prefix}1,2`, `${prefix}3,4`],
  ])
    expect(parseNativeShellPreparation(lines)).toBeUndefined();
});

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'paired Windows diagnostic publication uses a bounded private snapshot with one row per Job',
  () => {
    const root = temporaryDirectory('kite-shell-diagnostics-');
    const path = join(root, 'shell-diagnostics/latest.jsonl');
    try {
      const close = enableWindowsShellDiagnostics(root);
      try {
        expect(beginWindowsShellDiagnostic('contains secret')).toBeUndefined();
        for (const id of ['job-1', 'job-2']) {
          const context = {
            sessionId: 'do-not-log-session',
            executionId: id,
            signal: new AbortController().signal,
          };
          const trace = beginWindowsShellDiagnostic(id)!;
          bindWindowsShellDiagnostic(context, trace);
          expect(windowsShellDiagnostic(context)).toBe(trace);
          trace.mark('policyStarted');
          trace.mark('policyReturned');
          trace.mark('storeDispatchStarted');
          trace.mark('dispatchAccepted');
          trace.mark('runnerReady');
          trace.output(17);
          trace.dropped(3);
          trace.setUsage({ cpuMs: 2, peakCommittedBytes: 100, totalProcesses: 2 });
          trace.finish('succeeded');
          trace.finish('failed');
        }
      } finally {
        close();
      }
      const raw = readFileSync(path, 'utf8');
      expect(raw).not.toContain('do-not-log-session');
      const rows = raw
        .trim()
        .split('\n')
        .map((row) => JSON.parse(row));
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({
        executionId: 'job-2',
        outputBytes: 17,
        droppedBytes: 3,
        status: 'succeeded',
        elapsedAtMs: {
          policyStarted: expect.any(Number),
          policyReturned: expect.any(Number),
          storeDispatchStarted: expect.any(Number),
          dispatchAccepted: expect.any(Number),
          runnerReady: expect.any(Number),
        },
        service: {
          samples: 2,
          peakRssBytes: expect.any(Number),
          cpuMsAcrossService: expect.any(Number),
        },
        runnerAndJobTree: { cpuMs: 2, peakCommittedBytes: 100, totalProcesses: 2 },
      });
      const reopen = enableWindowsShellDiagnostics(root);
      try {
        beginWindowsShellDiagnostic('job-3')!.finish('succeeded');
      } finally {
        reopen();
      }
      expect(readFileSync(path, 'utf8').split('\n').filter(Boolean).length).toBe(1);
    } finally {
      removeTemporaryDirectory(root);
    }
  },
);

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'a slow Job is observable before it exits and completion replaces that record',
  async () => {
    const root = temporaryDirectory('kite-slow-shell-diagnostics-');
    const path = join(root, 'shell-diagnostics/latest.jsonl');
    const close = enableWindowsShellDiagnostics(root);
    try {
      const trace = beginWindowsShellDiagnostic('slow-job')!;
      trace.mark('goSent');
      let current: Record<string, unknown> | undefined;
      const deadline = performance.now() + 11_000;
      while (!current && performance.now() < deadline) {
        try {
          current = JSON.parse(readFileSync(path, 'utf8').trim());
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          await Bun.sleep(80);
        }
      }
      expect(current).toMatchObject({
        executionId: 'slow-job',
        status: 'in_progress',
        elapsedAtMs: { goSent: expect.any(Number) },
      });
      trace.finish('succeeded');
      close();
      const final = JSON.parse(readFileSync(path, 'utf8').trim());
      expect(final).toMatchObject({ executionId: 'slow-job', status: 'succeeded' });
    } finally {
      close();
      removeTemporaryDirectory(root);
    }
  },
  13_000,
);

test('queued Windows output shares bounded writes without crossing streams or gaps', () => {
  const frames: Parameters<typeof pushWindowsShellFrame>[0] = [];
  const write = (content: string, stream: 'stdout' | 'stderr' = 'stdout') =>
    pushWindowsShellFrame(frames, { type: 'output', stream, content }, Buffer.byteLength(content));
  const block = '🙂'.repeat(2048);
  for (let i = 0; i < 4; i++) write(block);
  expect(frames).toEqual([
    { bytes: 32768, event: { type: 'output', stream: 'stdout', content: block.repeat(4) } },
  ]);
  write('next');
  write('error', 'stderr');
  write('a');
  pushWindowsShellFrame(frames, { type: 'output_dropped', stream: 'stdout', bytes: '20' }, 0);
  write('b');
  expect(frames.map((f) => f.bytes)).toEqual([32768, 4, 5, 1, 0, 1]);
  const detached = frames.pop()!;
  write('c');
  expect(detached.event).toMatchObject({ content: 'b' });
});
