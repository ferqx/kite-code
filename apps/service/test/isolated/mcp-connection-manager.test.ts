import { expect, test } from 'bun:test';
import { X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { validateMcpSourceEntry } from '@kite-ai/agent/mcp-entry';
import { appConnectionConfig, pluginApps } from '@kite-ai/plugins/releases';
import { McpConnectionSlots, startMcp } from '../../src/mcp-connection-manager';

test('a pending discovery cannot publish after disconnect and duplicate stops share cleanup', async () => {
  const manager = new McpConnectionSlots<{ controller: AbortController }>();
  const slot = { controller: new AbortController() };
  manager.publish('id', slot);
  let count = 0;
  const cleanup = async () => {
    count++;
  };
  const read = manager.discover(
    'id',
    slot,
    async () => ['stale'],
    () => {},
  );
  const done = manager.retire('id', slot, cleanup);
  expect(manager.retire('id', slot, cleanup)).toBe(done);
  await expect(read).rejects.toThrow();
  await done;
  expect(count).toBe(1);
  expect(manager.has('id')).toBe(false);
});
test('unknown stop retains the owner and prevents replacement', async () => {
  const manager = new McpConnectionSlots<{ controller: AbortController }>();
  const slot = { controller: new AbortController() };
  manager.publish('s', slot);
  await expect(
    manager.retire('s', slot, async () => {
      throw Error('unknown');
    }),
  ).rejects.toThrow('unknown');
  expect(() => manager.publish('s', { controller: new AbortController() })).toThrow();
});
test('only active bundled endpoints resolve to installation configurations', () => {
  for (const app of pluginApps) {
    for (const release of app.releases) {
      if (!release.endpoint) continue;
      expect(appConnectionConfig('kite-apps:' + app.id, release.endpoint)?.endpoint).toBe(
        release.endpoint,
      );
    }
    expect(appConnectionConfig('kite-apps:' + app.id, 'https://other.invalid/')).toBeUndefined();
  }
});
test('legacy certificate fields are rejected', () => {
  const cert = new X509Certificate(rootCertificates[0]!);
  const certificate = cert.raw.toString('base64');
  const url = 'https://127.0.0.1:27124/mcp/';
  const entry = { type: 'http', url, certificate };
  expect(() => validateMcpSourceEntry(entry)).toThrow();
  expect(() => validateMcpSourceEntry({ ...entry, url: 'http://example.org' })).toThrow();
  expect(() => validateMcpSourceEntry({ ...entry, certificate: 'invalid' })).toThrow();
  expect(() =>
    validateMcpSourceEntry({ ...entry, auth: { type: 'none' }, bearerTokenEnv: 'TOKEN' }),
  ).toThrow();
});

test('stalled handshakes cannot delay another source and cancellation before launch skips I/O', async () => {
  const blocked = Promise.withResolvers<void>();
  const cancelled = new AbortController();
  const starts: number[] = [];
  const jobs = Array.from({ length: 30 }, (_, id) =>
    startMcp(id === 7 ? cancelled.signal : new AbortController().signal, async () => {
      starts.push(id);
      if (id !== 29) await blocked.promise;
    }),
  );
  cancelled.abort();
  const settled = Promise.allSettled(jobs);
  try {
    await Promise.resolve();
    expect(starts).toHaveLength(29);
    expect(starts).not.toContain(7);
    expect(starts).toContain(29);
  } finally {
    blocked.resolve();
  }
  expect((await settled).filter((x) => x.status === 'rejected')).toHaveLength(1);
});
