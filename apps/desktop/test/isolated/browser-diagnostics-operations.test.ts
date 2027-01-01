import { expect, test } from 'bun:test';
import {
  type BrowserDiagnosticsRequest,
  runBrowserDiagnostics,
} from '../browser-page-diagnostics.fixture';

type Steps = BrowserDiagnosticsRequest['operations'];
const run = (operations: Steps, signal = new AbortController().signal, timeoutMs = 20000) =>
  runBrowserDiagnostics({ target: 'sample', operations, timeoutMs }, signal);

test('the dedicated browser applies device, viewport, location, offline and media transitions in place', async () => {
  const operations: Steps = [
    { op: 'set_device', device: 'phone' },
    { op: 'set_viewport', width: 400, height: 700 },
    { op: 'set_device', device: 'tablet' },
    { op: 'set_device', device: 'desktop' },
    { op: 'set_geo', location: 'fixture' },
    { op: 'set_geo', location: 'zero' },
    { op: 'set_offline', offline: false },
    { op: 'set_offline', offline: true },
    { op: 'set_media', scheme: 'dark', motion: 'reduce' },
    { op: 'set_media', scheme: 'light', motion: 'no-preference' },
  ];
  const { receipts, closed } = await run(operations);
  expect(closed).toBe(true);
  expect(receipts.map((r) => r.op)).toEqual(operations.map((s) => s.op));
  expect(receipts.map((r) => r.result)).toEqual([
    { width: 390, height: 640, dpr: 2, touch: true },
    { width: 400, height: 700, dpr: 2, touch: true },
    { width: 768, height: 900, dpr: 1, touch: true },
    { width: 1024, height: 680, dpr: 1, touch: false },
    { location: 'fixture', matches: true },
    { location: 'zero', matches: true },
    { offline: false },
    { offline: true },
    { dark: true, reducedMotion: true },
    { dark: false, reducedMotion: false },
  ]);
}, 30000);

test('probe routes, synthetic headers, scoped HAR, request lookup, log clearing and vitals use only filtered values', async () => {
  const result = await run([
    { op: 'network_har_start' },
    { op: 'set_headers', marker: 'alpha' },
    { op: 'network_route', status: 404 },
    { op: 'network_request', id: 2 },
    { op: 'network_requests', status: 404 },
    { op: 'network_unroute' },
    { op: 'network_har_stop' },
    { op: 'set_headers', marker: 'none' },
    { op: 'network_requests', clear: true },
    { op: 'network_requests' },
    { op: 'console', clear: true },
    { op: 'console' },
    { op: 'errors', clear: true },
    { op: 'errors' },
    { op: 'vitals' },
  ]);
  const r = result.receipts.map((item) => item.result);
  expect(r[1]).toMatchObject({ id: 1, marker: 'alpha', status: 200 });
  expect(r[2]).toMatchObject({ id: 2, marker: 'alpha', status: 404 });
  expect(r[3]).toEqual(r[2]);
  expect(r[4]).toEqual({ entries: [r[2]], cleared: false });
  expect(r[5]).toMatchObject({ id: 3, status: 200 });
  expect(r[6]).toEqual({
    count: 3,
    statuses: [200, 404, 200],
    stopped: true,
    harBytes: expect.any(Number),
  });
  expect(r[7]).toMatchObject({ marker: 'none', status: 200 });
  expect(r[8]).toEqual({ entries: [r[1], r[2], r[5], r[7]], cleared: true });
  expect(r[9]).toEqual({ entries: [], cleared: false });
  for (const i of [10, 12]) {
    expect(r[i]).toEqual({ count: 1, cleared: true });
    expect(r[i + 1]).toEqual({ count: 0, cleared: false });
  }
  expect(r[14]).toMatchObject({
    firstContentfulPaintMs: expect.any(Number),
    domContentLoadedMs: expect.any(Number),
    loadMs: expect.any(Number),
  });
  expect(JSON.stringify(result)).not.toMatch(
    /https?:|private-|x-kite|cookie|authorization|stack|headers":|body":/i,
  );
}, 30000);

test('Chrome confirms trace flush, CPU samples and separate stopped recording generations', async () => {
  const result = await run([
    { op: 'trace_start' },
    { op: 'profiler_start' },
    { op: 'record_start' },
    { op: 'record_restart' },
    { op: 'record_stop' },
    { op: 'profiler_stop' },
    { op: 'trace_stop' },
  ]);
  const r = result.receipts.map((item) => item.result) as Record<string, unknown>[];
  expect(r[2]).toEqual({ active: true, generation: 1 });
  expect(r[3]).toMatchObject({
    active: true,
    generation: 2,
    previous: { generation: 1, stopped: true, frames: expect.any(Number) },
  });
  expect(r[4]).toMatchObject({ generation: 2, stopped: true });
  expect(Number(r[4]!.frames)).toBeGreaterThan(0);
  expect(Number(r[5]!.samples)).toBeGreaterThan(0);
  expect(Number(r[6]!.events)).toBeGreaterThan(0);
  expect(JSON.stringify(result)).not.toMatch(/https?:|private-|callFrame|screenshot|stack/i);
}, 30000);

test('malformed scopes and unpaired recording lifecycles fail before browser launch', async () => {
  for (const operations of [
    [{ op: 'record_restart' }],
    [{ op: 'trace_start' }],
    [{ op: 'profiler_stop' }],
    [{ op: 'network_unroute' }],
    [{ op: 'network_har_start' }, { op: 'network_har_start' }, { op: 'network_har_stop' }],
    [{ op: 'set_headers', marker: 'private' }],
    [{ op: 'set_headers', marker: 'alpha', authorization: 'sensitive' }],
    [{ op: 'network_request', id: 1, url: 'https://other.invalid' }],
    [{ op: 'set_device', device: 'constructor' }],
    [{ op: 'set_geo', location: 'real' }],
    [{ op: 'set_viewport', width: 0, height: 100 }],
    [{ op: 'set_offline', offline: 'true' }],
  ])
    await expect(run(operations as Steps)).rejects.toThrow('diagnostics_arguments_invalid');
  const controller = new AbortController();
  controller.abort(Error('private'));
  await expect(run([{ op: 'vitals' }], controller.signal)).rejects.toThrow('diagnostics_cancelled');
});

test('failed lookup, deadline or cancellation discard the batch and close the dedicated browser', async () => {
  await expect(
    run([{ op: 'record_start' }, { op: 'network_request', id: 1 }, { op: 'record_stop' }]),
  ).rejects.toThrow('diagnostics_failed');
  const cancel = new AbortController();
  const pending = run(
    [{ op: 'record_start' }, { op: 'record_restart' }, { op: 'record_stop' }],
    cancel.signal,
  );
  cancel.abort();
  await expect(pending).rejects.toThrow('diagnostics_cancelled');
  await expect(run([{ op: 'vitals' }], undefined, 5)).rejects.toThrow('diagnostics_timeout');
}, 45000);
