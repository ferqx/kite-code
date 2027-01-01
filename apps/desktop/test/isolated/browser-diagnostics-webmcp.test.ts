import { expect, test } from 'bun:test';
import {
  runWebMcpDiagnostics,
  type WebMcpDiagnosticsRequest,
} from '../browser-page-diagnostics.fixture';

const run = (
  operations: WebMcpDiagnosticsRequest['operations'],
  timeoutMs = 20000,
  signal = new AbortController().signal,
) => runWebMcpDiagnostics({ target: 'sample', timeoutMs, operations }, signal);
const list = { op: 'webmcp_list' } as const;
const wait = { op: 'webmcp_invoke', tool: 'sample_wait' } as const;
const result = { op: 'webmcp_result', id: 1 } as const;
const echo = { op: 'webmcp_invoke', tool: 'sample_echo' } as const;

test('isolated native WebMCP matches top-frame declarations, invocation responses and confirmed cancellation', async () => {
  const report = await run([
    list,
    echo,
    result,
    wait,
    { op: 'webmcp_cancel', id: 2 },
    echo,
    { op: 'webmcp_result', id: 3 },
  ]);
  expect(report.closed).toBe(true);
  expect(report.pending).toBeUndefined();
  expect(report.receipts).toEqual([
    { op: 'webmcp_list', result: { status: 'available', tools: ['sample_echo', 'sample_wait'] } },
    { op: 'webmcp_invoke', result: { status: 'pending', id: 1 } },
    { op: 'webmcp_result', result: { status: 'completed', id: 1, value: 'sample-ok' } },
    { op: 'webmcp_invoke', result: { status: 'pending', id: 2 } },
    { op: 'webmcp_cancel', result: { status: 'cancelled', id: 2 } },
    { op: 'webmcp_invoke', result: { status: 'pending', id: 3 } },
    { op: 'webmcp_result', result: { status: 'completed', id: 3, value: 'sample-ok' } },
  ]);
}, 30000);

test('a pending native tool times out with unknown delivery, closes the process and leaves a fresh invocation usable', async () => {
  const start = performance.now();
  const failed = await run([wait, result], 5000).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failed).toMatchObject({
    message: 'diagnostics_timeout',
    closed: true,
    pending: 'outcome_unknown',
  });
  expect(performance.now() - start).toBeGreaterThan(4800);
  const next = await run([echo, result]);
  expect(next.closed).toBe(true);
  expect(next.receipts.at(-1)?.result).toEqual({ status: 'completed', id: 1, value: 'sample-ok' });
}, 35000);

test('external abort destroys the pending isolated browser without fabricating a WebMCP cancel response', async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const failure = await run([wait, result], 20000, controller.signal).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({
      message: 'diagnostics_cancelled',
      closed: true,
      pending: 'outcome_unknown',
    });
  } finally {
    clearTimeout(timer);
  }
}, 30000);

test('diagnostic input never accepts a URL, scripts, arguments, foreign IDs, or an unbounded invocation', async () => {
  const request = { target: 'sample', timeoutMs: 20000, operations: [list] };
  for (const invalid of [
    { ...request, target: 'https://other.invalid/' },
    { ...request, timeoutMs: 0 },
    { ...request, timeoutMs: 20001 },
    { ...request, timeoutMs: 1.5 },
    { ...request, url: 'https://other.invalid/' },
    ...[
      [],
      Array(33).fill(list),
      [result],
      [wait],
      [wait, echo, result],
      [echo, result, result],
      [wait, { op: 'webmcp_cancel', id: 2 }],
      [{ ...echo, tool: 'other' }, result],
      [{ ...echo, input: {} }, result],
      [{ ...list, script: 'return 1' }],
      [{ op: 'Runtime.evaluate' }],
    ].map((operations) => ({ ...request, operations })),
  ]) {
    const reason = await runWebMcpDiagnostics(
      invalid as WebMcpDiagnosticsRequest,
      new AbortController().signal,
    ).then(
      () => null,
      (error: Error) => error.message,
    );
    expect(reason).toBe('diagnostics_arguments_invalid');
  }
  const reason = await run([list], 5000, AbortSignal.abort()).then(
    () => null,
    (e: Error) => e.message,
  );
  expect(reason).toBe('diagnostics_cancelled');
});
