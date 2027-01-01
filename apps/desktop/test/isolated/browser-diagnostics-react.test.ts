import { expect, spyOn, test } from 'bun:test';
import { type Browser, chromium } from 'playwright';
import {
  type ReactDiagnosticsRequest,
  runReactDiagnostics,
} from '../browser-page-diagnostics.fixture';

const sample: ReactDiagnosticsRequest = {
  target: 'sample',
  timeoutMs: 18000,
  operations: [
    { op: 'react_tree' },
    { op: 'react_inspect', id: 'counter' },
    { op: 'react_suspense' },
    { op: 'react_renders_start' },
    { op: 'react_suspense', resolve: true },
    { op: 'react_renders_stop' },
    { op: 'react_tree' },
    { op: 'react_inspect', id: 'fallback' },
    { op: 'react_inspect', id: 'content' },
    { op: 'react_renders_start' },
    { op: 'react_renders_stop' },
  ],
};
const signal = () => new AbortController().signal;

// Interfere from the test driver only. No navigation, script or lifecycle
// hook is accepted by the fixture's request.
for (const mode of ['target_changed', 'cancelled'] as const)
  test(`React diagnostics destroy the actual browser on ${mode}`, async () => {
    const controller = new AbortController();
    const launch = chromium.launch.bind(chromium);
    let instance: Browser | undefined;
    const spy = spyOn(chromium, 'launch').mockImplementation(async (options) => {
      const browser = await launch(options);
      instance = browser;
      const create = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await create(options);
        if (mode === 'target_changed')
          await context.addInitScript(() => {
            window.addEventListener('DOMContentLoaded', () => {
              location.hash = 'retired';
            });
          });
        else
          context.once('page', (page) => page.once('domcontentloaded', () => controller.abort()));
        return context;
      };
      return browser;
    });
    try {
      const error = await runReactDiagnostics(sample, controller.signal).catch((e) => e);
      expect(error.message).toBe(`diagnostics_${mode}`);
      expect(instance?.isConnected()).toBe(false);
    } finally {
      spy.mockRestore();
      await instance?.close();
    }
  }, 25000);
test('offline Chromium measures React mounts, real updates and the Suspense transition', async () => {
  const { receipts, closed } = await runReactDiagnostics(sample, signal());
  expect(closed).toBe(true);
  expect(receipts.map((row) => row.op)).toEqual(sample.operations.map((row) => row.op));
  const results = receipts.map((row) => row.result);
  expect(results[0]).toEqual({
    nodes: [
      { id: 'app', parent: null, commits: 1 },
      { id: 'counter', parent: 'app', commits: 1 },
      { id: 'boundary', parent: 'app', commits: 1 },
      { id: 'fallback', parent: 'boundary', commits: 1 },
    ],
  });
  expect(results[1]).toEqual({ component: { id: 'counter', parent: 'app', commits: 1 } });
  expect(results[2]).toEqual({ pending: true });
  expect(results[3]).toEqual({ recording: true });
  expect(results[4]).toEqual({ pending: false });
  const first = results[5]!;
  if (!('renders' in first)) throw Error('missing renders');
  expect(first.renders.find((row) => row.id === 'counter')!.updates).toBeGreaterThan(0);
  expect(first.renders.find((row) => row.id === 'content')!.mounts).toBe(1);
  const next = results[6]!;
  if (!('nodes' in next)) throw Error('missing updated tree');
  expect(next.nodes.map((row) => row.id)).toEqual(['app', 'counter', 'boundary', 'content']);
  expect(results[7]).toEqual({ component: null });
  expect(results[8]).toEqual({ component: { id: 'content', parent: 'boundary', commits: 1 } });
  const last = results[10]!;
  if (!('renders' in last)) throw Error('missing second trace');
  expect(last.renders.find((row) => row.id === 'counter')!.updates).toBe(1);
  expect(last.renders.some((row) => row.id === 'content')).toBe(false);
  expect(JSON.stringify(receipts)).not.toMatch(/private|secret|props|stack|input|https:|fixture/);
}, 25000);
test('React diagnostics reject arbitrary targets, scripts, mutable selectors and invalid profiler lifetimes', async () => {
  for (const patch of [
    { target: 'https://example.test' },
    { target: 'changed' },
    { script: 'private' },
    { timeoutMs: 0 },
    { timeoutMs: 20001 },
    { timeoutMs: 2.5 },
    { operations: [] },
    { operations: Array(33).fill({ op: 'react_tree' }) },
    { operations: [{ op: 'react_tree', props: true }] },
    { operations: [{ op: 'react_inspect', id: 'constructor' }] },
    { operations: [{ op: 'react_inspect' }] },
    { operations: [{ op: 'react_suspense', resolve: 1 }] },
    { operations: [{ op: 'react_renders_start' }] },
    { operations: [{ op: 'react_renders_stop' }] },
    { operations: [{ op: 'react_renders_start' }, { op: 'react_renders_start' }] },
    { operations: [{ op: 'evaluate', script: 'private' }] },
  ]) {
    const err = await runReactDiagnostics(
      { ...sample, ...patch } as ReactDiagnosticsRequest,
      signal(),
    ).catch((e) => e);
    expect(err.message).toBe('diagnostics_arguments_invalid');
  }
});
test('cancellation, timeout and a new isolated page never reuse prior Suspense state', async () => {
  const controller = new AbortController();
  const pending = runReactDiagnostics(sample, controller.signal).catch((e) => e);
  controller.abort(Error('private reason'));
  expect((await pending).message).toBe('diagnostics_cancelled');
  expect((await runReactDiagnostics(sample, controller.signal).catch((e) => e)).message).toBe(
    'diagnostics_cancelled',
  );
  expect(
    (await runReactDiagnostics({ ...sample, timeoutMs: 1 }, signal()).catch((e) => e)).message,
  ).toBe('diagnostics_timeout');
  const fresh = await runReactDiagnostics(
    { ...sample, operations: [{ op: 'react_suspense' }] },
    signal(),
  );
  expect(fresh).toEqual({
    closed: true,
    receipts: [{ op: 'react_suspense', result: { pending: true } }],
  });
}, 30000);
