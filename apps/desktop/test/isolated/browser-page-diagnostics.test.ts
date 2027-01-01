import { expect, test } from 'bun:test';
import { type DiagnosticRequest, runPageDiagnostics } from '../browser-page-diagnostics.fixture';

const sample: DiagnosticRequest = {
  target: 'sample',
  actions: ['console', 'errors', 'environment', 'network', 'recording', 'performance'],
  device: 'mobile',
  scheme: 'dark',
  motion: 'reduce',
  location: 'synthetic',
  timeoutMs: 18000,
};
const signal = () => new AbortController().signal;

test('offline Chromium diagnostics report only synthetic counts, bounded timings and a stopped capture', async () => {
  const report = await runPageDiagnostics(sample, signal());
  expect(JSON.stringify(report)).not.toContain('private-');
  expect(report).toEqual({
    console: { warnings: 1 },
    errors: 1,
    network: {
      blocked: 1,
      requests: [
        { resource: 'document', status: 200 },
        { resource: 'stylesheet', status: 200 },
      ],
    },
    environment: {
      viewport: [390, 640],
      dpr: 2,
      touch: true,
      dark: true,
      reducedMotion: true,
      offline: true,
      locationMatches: true,
    },
    performance: {
      firstContentfulPaintMs: expect.any(Number),
      domContentLoadedMs: expect.any(Number),
      loadMs: expect.any(Number),
    },
    recording: { frames: 2, bytes: expect.any(Number), stopped: true },
  });
  for (const ms of Object.values(report.performance!)) {
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThan(sample.timeoutMs);
  }
  expect(report.recording!.bytes).toBeGreaterThan(0);
  expect(report.recording!.bytes).toBeLessThanOrEqual(192 * 1024);
}, 25000);

test('a fresh fixture page reports only selected actions and custom emulation', async () => {
  expect(
    await runPageDiagnostics(
      {
        target: 'layout',
        actions: ['environment', 'errors'],
        device: 'desktop',
        width: 720,
        height: 420,
        timeoutMs: 15000,
      },
      signal(),
    ),
  ).toEqual({
    environment: {
      viewport: [720, 420],
      dpr: 1,
      touch: false,
      dark: false,
      reducedMotion: false,
      offline: true,
    },
    errors: 0,
  });
  expect(
    await runPageDiagnostics(
      { target: 'sample', actions: ['console'], timeoutMs: 15000 },
      signal(),
    ),
  ).toEqual({ console: { warnings: 1 } });
}, 35000);

test('target change or cancellation invalidates the whole report', async () => {
  await expect(runPageDiagnostics({ ...sample, target: 'changed' }, signal())).rejects.toThrow(
    'diagnostics_target_changed',
  );
  const controller = new AbortController();
  const pending = runPageDiagnostics(sample, controller.signal);
  controller.abort(Error('private-cancellation-marker'));
  await expect(pending).rejects.toThrow('diagnostics_cancelled');
  await expect(runPageDiagnostics(sample, controller.signal)).rejects.toThrow(
    'diagnostics_cancelled',
  );
}, 40000);

test('the request cannot select arbitrary documents, scripts, profiles, or unbounded actions', async () => {
  for (const patch of [
    { target: 'file:///a' },
    { target: 'https://site.invalid/' },
    { target: 'constructor' },
    { actions: ['trace'] },
    { actions: ['errors', 'errors'] },
    { timeoutMs: 0 },
    { timeoutMs: 30000 },
    { width: 20000 },
    { height: -1 },
    { device: 'tablet' },
    { scheme: 'auto' },
    { offline: false },
    { url: 'other' },
    { script: '1' },
    { userDataDir: 'x' },
    { actions: ['errors'], location: 'synthetic' },
  ]) {
    await expect(
      runPageDiagnostics({ ...sample, ...patch } as DiagnosticRequest, signal()),
    ).rejects.toThrow('diagnostics_arguments_invalid');
  }
});
