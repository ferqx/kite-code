import { expect, jest, test } from 'bun:test';
import type { Json } from '@kite-ai/agent/extensions';
import { createPageDownloads } from '../../src/browser-script/page-downloads';
import type { OwnedDocumentPort } from '../../src/browser-script/page-driver';

const source = { navigation: 3, url: 'https://example.test/report', title: 'Report' };
const attachment = { name: 'download.txt', data: 'YWJj', bytes: 3, mediaType: 'text/plain' };
const answer = { navigation: source.navigation, url: source.url, value: attachment };
function fixture() {
  const lifetime = new AbortController(),
    startSignal = new AbortController();
  const response = Promise.withResolvers<Json>(),
    entered = Promise.withResolvers<void>();
  const state = { ...source };
  const calls: string[] = [];
  const transfers: AbortSignal[] = [];
  const port: OwnedDocumentPort = {
    async read(signal) {
      signal.throwIfAborted();
      calls.push('read');
      return { ...state };
    },
    async send(method, params, signal, navigation) {
      signal.throwIfAborted();
      expect(method).toBe('Accessibility.getFullAXTree');
      expect(params).toEqual({});
      expect(navigation).toBe(3);
      calls.push('AX');
      return { nodes: [{ nodeId: 'root', role: { value: 'RootWebArea' } }] };
    },
    evidence(operation, signal) {
      expect(operation).toEqual({
        op: 'pageTransfer',
        kind: 'download',
        expectedNavigation: 3,
        backendNodeId: 9,
      });
      transfers.push(signal);
      entered.resolve();
      return response.promise;
    },
  };
  const downloads = createPageDownloads(port, lifetime.signal);
  const start = (ms = 5) => downloads.start(source, 9, ms, startSignal.signal);
  const wait = (id: string, signal = new AbortController().signal) =>
    downloads.wait(source, id, 1000, signal);
  async function parked() {
    const result = (await start()) as { value: { downloadId: string; completed: boolean } };
    const id = result.value.downloadId;
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(result).toEqual({ value: { downloadId: id, completed: false } });
    return id;
  }
  return {
    downloads,
    lifetime,
    startSignal,
    response,
    entered,
    state,
    calls,
    transfers,
    start,
    wait,
    parked,
  };
}

test('immediate download verifies both page observations and consumes the receipt once', async () => {
  const f = fixture();
  f.response.resolve(answer);
  const result = (await f.start(100)) as { value: { downloadId: string; completed: boolean } };
  expect(result).toEqual({
    value: { ...attachment, completed: true, downloadId: expect.any(String) },
  });
  expect(f.calls).toEqual(['AX', 'read', 'AX', 'read']);
  await expect(f.wait(result.value.downloadId)).rejects.toThrow('download_invalid');
  expect(f.transfers).toHaveLength(1);
});
test('timed out wait keeps a single receipt with no unsolicited page reads or repeated transfer', async () => {
  const f = fixture();
  const id = await f.parked();
  await expect(f.start()).rejects.toThrow('download_busy');
  await expect(f.wait('other')).rejects.toThrow('download_invalid');
  expect(await f.downloads.wait(source, id, 5, new AbortController().signal)).toEqual({
    value: { downloadId: id, completed: false },
  });
  f.response.resolve(answer);
  await Promise.resolve();
  expect(f.calls).toEqual(['AX', 'read']);
  const claim = f.wait(id);
  await expect(f.wait(id)).rejects.toThrow('download_busy');
  expect(await claim).toEqual({ value: { ...attachment, downloadId: id, completed: true } });
  await expect(f.wait(id)).rejects.toThrow('download_invalid');
  expect(f.transfers).toHaveLength(1);
});
test('wrong source, changed document, malformed receipt or a new challenge retires the download', async () => {
  for (const condition of ['url', 'navigation', 'challenge', 'receipt', 'bytes', 'name', 'error']) {
    const f = fixture(),
      id = await f.parked();
    if (condition === 'navigation') f.state.navigation++;
    if (condition === 'challenge') f.state.title = '请完成安全验证';
    if (condition === 'error') f.response.reject(Error('interrupted'));
    else if (condition === 'receipt') f.response.resolve({ ...answer, url: 'https://other.test/' });
    else if (condition === 'bytes')
      f.response.resolve({ ...answer, value: { ...attachment, bytes: 2 } });
    else if (condition === 'name')
      f.response.resolve({ ...answer, value: { ...attachment, name: '../file.txt' } });
    else f.response.resolve(answer);
    const page = condition === 'url' ? { ...source, url: 'https://other.test/' } : source;
    await expect(f.downloads.wait(page, id, 500, new AbortController().signal)).rejects.toThrow();
    await expect(f.wait(id)).rejects.toThrow('download_invalid');
    expect(f.transfers[0]?.aborted).toBe(true);
    expect(f.transfers).toHaveLength(1);
  }
});
test('cancel, close or ownership loss wakes a pending claimant and discards late bytes', async () => {
  for (const cause of ['start', 'wait', 'close', 'lifetime']) {
    const f = fixture(),
      id = await f.parked();
    const abort = new AbortController();
    const claim = f.wait(id, abort.signal);
    if (cause === 'close') f.downloads.close();
    if (cause === 'lifetime') f.lifetime.abort();
    if (cause === 'start') f.startSignal.abort();
    if (cause === 'wait') abort.abort();
    await expect(claim).rejects.toThrow();
    expect(f.transfers[0]?.aborted).toBe(true);
    f.response.resolve(answer);
    await expect(f.wait(id)).rejects.toThrow('download_invalid');
    expect(f.calls).toEqual(['AX', 'read']);
  }
});
test('one hard deadline covers both pending and completed unclaimed receipts', async () => {
  jest.useFakeTimers();
  try {
    for (const completed of [false, true]) {
      const f = fixture();
      const request = f.start(100);
      await f.entered.promise;
      jest.advanceTimersByTime(100);
      const id = ((await request) as { value: { downloadId: string } }).value.downloadId;
      if (completed) f.response.resolve(answer);
      await Promise.resolve();
      jest.advanceTimersByTime(59899);
      expect(f.transfers[0]?.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      expect(f.transfers[0]?.aborted).toBe(true);
      await expect(f.wait(id)).rejects.toThrow('download_invalid');
      f.response.resolve(answer);
      expect(f.calls).toEqual(['AX', 'read']);
    }
  } finally {
    jest.useRealTimers();
  }
});
test('invalid timeout, parallel starts and pre-cancelled start cannot schedule an extra GET', async () => {
  const f = fixture();
  for (const ms of [0, 1.5, 20001]) await expect(f.start(ms)).rejects.toThrow('arguments_invalid');
  const first = f.start(500);
  await expect(f.start()).rejects.toThrow('download_busy');
  await f.entered.promise;
  f.startSignal.abort();
  await expect(first).rejects.toThrow();
  await expect(f.start()).rejects.toThrow();
  f.response.resolve(answer);
  expect(f.transfers).toHaveLength(1);
});
