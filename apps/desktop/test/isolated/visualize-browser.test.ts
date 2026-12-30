import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import { desktopMessages } from '../../src/native-presentation';
import { nativePendingInputMessage } from '../../src/native-transcript';
import { visualHistoryPage } from '../../src/visualize/bridge';

test('plain text resembling old visual metadata remains unchanged in pending messages and history', () => {
  const prefix = '〔引用输入框 · "消息输入框" · 第1稿 · c03a44f1bdea0010〕 调整 {"radius":21}';
  const text = `${prefix}\n改成双行`;
  const pending = nativePendingInputMessage(
    'cmd',
    { storeId: 'store', sessionId: 's', kind: 'run.start', text },
    'sending',
    undefined,
  );
  const saved = desktopMessages([
    {
      id: 'm',
      role: 'user',
      runId: 'r',
      sessionId: 's',
      status: 'complete',
      seq: '1',
      content: text,
    },
  ])[0]!;
  expect(pending.text).toBe(saved.text);
  expect(pending.text).toBe(text);
});

test('visual history reads are limited to the active selection and a validated page cursor', () => {
  const request = {
    method: 'visualize.history',
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
  } as const;
  expect(decodeNativeRequest(request)).toEqual(request);
  for (const changes of [
    { sessionId: 'other' },
    { historyEpoch: -1 },
    { afterKey: 'file:///untrusted' },
    { viewSelection: undefined },
    { runId: 'run' },
    { html: 'test' },
  ])
    expect(() => decodeNativeRequest({ ...request, ...changes })).toThrow();
  const next = { ...request, afterKey: `revision-${'a'.repeat(64)}` };
  expect(decodeNativeRequest(next)).toEqual(next);
  const scope = { storeId: 'store', sessionId: 's' };
  const view = {
    extensionId: 'builtin.visualize',
    contentVersion: 1,
    contentType: 'builtin.visualize.revision',
    summary: '设计',
    payload: { sessionId: 's', rows: [], unavailable: [], next: null },
    artifactRefs: [],
    actions: [],
  };
  expect(visualHistoryPage([view], scope)).toMatchObject({ ...scope, rows: [] });
  expect(() => visualHistoryPage([view], { ...scope, sessionId: 'other' })).toThrow();
  expect(() => visualHistoryPage([{ ...view, extensionId: 'another' }], scope)).toThrow();
  expect(() =>
    visualHistoryPage([{ ...view, payload: { ...view.payload, rows: [{ html: 'fake' }] } }], scope),
  ).toThrow();
});
test('native previews compare and restore versions without modifying the prompt or offering quotes', async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      resolve(import.meta.dir, '../session-shell-browser-runner.fixture.ts'),
      '--visualize',
      ...(existsSync(chromium.executablePath()) ? ['--bundled-chromium'] : []),
    ],
    {
      cwd: resolve(import.meta.dir, '../../../..'),
      env: { ...process.env, NODE_ENV: 'production' },
      stdout: 'pipe',
      stderr: 'pipe',
      signal: AbortSignal.timeout(180000),
    },
  );
  const [code, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ code, errors }).toEqual({ code: 0, errors: '' });
  expect(output).toContain('"visualizeCases":1');
}, 190000);
