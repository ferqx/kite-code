import { expect, test } from 'bun:test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { marketplaceGitProxyEnv } from '../../src/agent-marketplace-git';

test('Marketplace Git only takes the trusted HTTPS proxy and bypass variables', () => {
  expect(
    marketplaceGitProxyEnv({
      https_proxy: '',
      HTTPS_PROXY: 'http://upper.invalid',
      no_proxy: '',
      NO_PROXY: '*.invalid',
      ALL_PROXY: 'http://unrelated.invalid',
      GIT_CONFIG_COUNT: '1',
    }),
  ).toEqual({ https_proxy: '', no_proxy: '' });
  expect(
    marketplaceGitProxyEnv({ HTTPS_PROXY: 'http://proxy.invalid', NO_PROXY: '.test' }),
  ).toEqual({
    https_proxy: 'http://proxy.invalid',
    no_proxy: '.test',
  });
});

test('Marketplace index and pinned stage use real Git HTTPS proxy and honor explicit bypass', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'kite-marketplace-git-proxy-'));
  const proxy = createServer();
  const connections: { target: string | undefined; authenticated: boolean }[] = [];
  const proxySecret = 'marketplace-fixture-proxy-secret';
  const authorization = `Basic ${Buffer.from(`fixture:${proxySecret}`).toString('base64')}`;
  proxy.on('connect', (request, socket) => {
    const authenticated =
      request.headers['proxy-authorization'] === authorization &&
      request.headers.authorization === undefined;
    connections.push({ target: request.url, authenticated });
    socket.end(
      authenticated
        ? 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
        : 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
    );
  });
  try {
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const endpoint = `http://fixture:${proxySecret}@127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const driver = `
      import assert from 'node:assert/strict';
      import { readdir } from 'node:fs/promises';
      const [, reader, plugins, profile, indexHost, pluginHost] = process.argv;
      const { createMarketplaceGitReader } = await import(reader);
      const { stageMarketplaceGitPlugin } = await import(plugins);
      const fetch = async () => { assert.fail('unexpected HTTP fallback'); };
      const repository = (host) => 'https://' + host + '/example/repo';
      const ref = 'a'.repeat(40);
      const read = createMarketplaceGitReader(profile, fetch);
      await assert.rejects(read({ repository: repository(indexHost), ref, indexPaths: ['marketplace.json'], signal: AbortSignal.timeout(8000) }), { message: 'marketplace_source_unavailable' });
      await assert.rejects(stageMarketplaceGitPlugin(repository(pluginHost), ref, { profilePath: profile, fetch, signal: AbortSignal.timeout(8000) }), { message: 'plugin_git_clone_failed' });
      assert.deepEqual(await readdir(profile), []);
    `;
    const run = async (indexHost: string, pluginHost: string, proxyEnv: Record<string, string>) => {
      const child = Bun.spawn(
        [
          process.execPath,
          '-e',
          driver,
          new URL('../../src/agent-marketplace-git.ts', import.meta.url).href,
          new URL('../../src/agent-plugin-github.ts', import.meta.url).href,
          profile,
          indexHost,
          pluginHost,
        ],
        {
          cwd: profile,
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
            ALL_PROXY: endpoint,
            HTTP_PROXY: endpoint,
            GIT_TRACE_CURL: '1',
            ...proxyEnv,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const output = `${stdout}${stderr}`;
      expect(output.includes(proxySecret) || output.includes(authorization)).toBe(false);
      expect(stderr).toBe('');
      expect(code).toBe(0);
    };

    await run('index.git-marketplace.invalid', 'plugin.git-marketplace.invalid', {
      HTTPS_PROXY: endpoint,
    });
    expect(connections.filter(({ authenticated }) => authenticated)).toEqual([
      { target: 'index.git-marketplace.invalid:443', authenticated: true },
      { target: 'plugin.git-marketplace.invalid:443', authenticated: true },
    ]);

    connections.length = 0;
    const direct = '127.253.187.29';
    await run(direct, direct, { https_proxy: endpoint, NO_PROXY: direct });
    expect(connections).toEqual([]);
    await run(direct, direct, {});
    expect(connections).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await rm(profile, { recursive: true, force: true });
  }
}, 60_000);
