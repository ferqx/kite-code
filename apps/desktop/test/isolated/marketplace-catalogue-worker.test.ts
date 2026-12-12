import { expect, test } from 'bun:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMarketplaceCatalogueDriver } from '../../electron/marketplace-catalogue';
import { marketplaceReplyByteLimit } from '../../electron/marketplace-catalogue-contract';

const workerPath = fileURLToPath(new URL('../../electron/agent-plugin-worker.ts', import.meta.url));

test('the catalogue worker returns bounded pages from a reopened offline Profile', async () => {
  const profilePath = await realpath(await mkdtemp(join(tmpdir(), 'kite-worker-catalogue-')));
  const host = 'https://registry.example.com';
  const requests: string[] = [];
  const driver = createMarketplaceCatalogueDriver({
    profilePath,
    workerPath,
    async fetch(url, options) {
      requests.push(url);
      expect(options).toMatchObject({ credentials: 'omit', redirect: 'error' });
      const request = new URL(url);
      expect(request.origin).toBe(host);
      if (request.pathname.endsWith('/versions'))
        return Response.json({
          servers: [
            { server: { name: 'io.example/plugin-0', version: '1.0.0' } },
            {
              server: {
                name: 'io.example/plugin-0',
                version: '0.8.0',
                remotes: [
                  { type: 'streamable-http', url: 'https://not-in-browse.example.com/mcp' },
                ],
              },
            },
          ],
        });
      return Response.json({
        servers: Array.from({ length: 90 }, (_, index) => ({
          server: {
            name: `io.example/plugin-${index}`,
            title: `Fixture ${index}`,
            version: '1.0.0',
            remotes: [{ type: 'streamable-http', url: 'https://not-in-browse.example.com/mcp' }],
          },
        })),
      });
    },
  });
  const offline = createMarketplaceCatalogueDriver({
    profilePath,
    workerPath,
    async fetch(url) {
      throw Error(`unexpected offline read: ${url}`);
    },
  });
  try {
    const added = await driver.request({ method: 'add', address: host, registry: true });
    const initial = await driver.request({ method: 'list', query: {} });
    const sourceId = initial.sources.find(({ builtin }) => !builtin)!.id;
    expect(added).toBe(sourceId);
    expect(
      initial.entries.every((e) => e.sourceId === initial.sources.find((s) => s.enabled)?.id),
    ).toBe(true);
    const directory = await driver.request({
      method: 'list',
      query: { sourceId, search: 'fixture', component: 'mcp', category: '远程 HTTP' },
    });
    expect(directory.categories).toEqual(['远程 HTTP']);
    expect(directory).toMatchObject({ total: 90, nextOffset: 64 });
    expect(directory.entries).toHaveLength(64);
    expect(JSON.stringify(directory)).not.toContain('not-in-browse.example.com');
    expect(requests).toHaveLength(1);
    const detail = await driver.request({ method: 'describe', entryId: directory.entries[0]!.id });
    expect(detail.registryVersions).toEqual(['1.0.0', '0.8.0']);
    expect(JSON.stringify(detail)).not.toContain('not-in-browse.example.com');
    expect(requests[1]).toBe(`${host}/v0.1/servers/io.example%2Fplugin-0/versions`);
    await driver.close();
    const reopened = await offline.request({ method: 'list', query: { sourceId, offset: 64 } });
    expect(reopened.entries).toHaveLength(26);
    expect(reopened).toMatchObject({ total: 90 });
    expect(reopened.nextOffset).toBeUndefined();
    const entryId = reopened.entries[0]!.id;
    expect(await offline.request({ method: 'describe', entryId })).toMatchObject({
      entryId,
      name: 'plugin-64',
      version: '1.0.0',
    });
  } finally {
    await Promise.all([driver.close(), offline.close()]);
    await rm(profilePath, { recursive: true, force: true });
  }
});

test('the catalogue broker bounds responses and aborts an in-flight source read on Profile close', async () => {
  const profilePath = await realpath(await mkdtemp(join(tmpdir(), 'kite-worker-catalogue-')));
  const started = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const driver = createMarketplaceCatalogueDriver({
    profilePath,
    workerPath,
    async fetch(url, { signal }) {
      if (new URL(url).hostname === 'large.example.com')
        return new Response('large', {
          headers: { 'content-length': String(marketplaceReplyByteLimit + 1) },
        });
      started.resolve();
      return new Promise((_, reject) => {
        signal?.addEventListener(
          'abort',
          () => {
            cancelled.resolve();
            reject(signal.reason);
          },
          { once: true },
        );
      });
    },
  });
  try {
    await expect(
      driver.request({
        method: 'add',
        address: 'https://large.example.com',
        registry: true,
      }),
    ).rejects.toThrow('marketplace_response_limit');
    const pending = driver.request({
      method: 'add',
      address: 'https://slow.example.com',
      registry: true,
    });
    const retired = pending.then(
      () => 'unexpected result',
      (error: Error) => error.message,
    );
    await started.promise;
    await driver.close();
    expect(await retired).toBe('marketplace_worker_unavailable');
    await cancelled.promise;
    await expect(driver.request({ method: 'list', query: {} })).rejects.toThrow(
      'marketplace_worker_unavailable',
    );
  } finally {
    await driver.close();
    await rm(profilePath, { recursive: true, force: true });
  }
});
