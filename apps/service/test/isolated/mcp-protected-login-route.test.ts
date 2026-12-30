import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { ListToolsResultSchema } from '@modelcontextprotocol/core';
import { openProfileAppTransport } from '../../src/mcp-http-port';
import { requireProtectedAppCatalogue } from '../../src/profile-app-credential-verification';
import { managedPluginCertificate } from './mcp-source-configuration.fixture';

test('a declared HTTPS login route verifies a dual-mode catalogue without business calls', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kite-protected-app-'));
  const seen: { login: boolean; authorization: string | null; method: string }[] = [];
  const controller = new AbortController();
  const tls = managedPluginCertificate(dir);
  const upstream = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls,
    async fetch(request) {
      const target = new URL(request.url);
      expect(target.pathname).toBe('/mcp');
      expect(target.search === '' || target.search === '?login').toBeTrue();
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const { method, id } = (await request.json()) as { method: string; id?: number };
      const login = target.search === '?login';
      const authorization = request.headers.get('authorization');
      seen.push({ login, authorization, method });
      if (login && authorization !== 'Bearer fixture-valid')
        return new Response(null, { status: 401 });
      if (id === undefined) return new Response(null, { status: 202 });
      const base = { jsonrpc: '2.0', id };
      if (method === 'server/discover')
        return Response.json({
          ...base,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            supportedVersions: ['2026-07-28'],
            capabilities: { tools: {} },
            serverInfo: { name: 'fixture', version: '1' },
          },
        });
      expect(method).toBe('tools/list');
      return Response.json({
        ...base,
        result: {
          resultType: 'complete',
          ttlMs: 0,
          cacheScope: 'private',
          tools: [{ name: 'fixture', inputSchema: { type: 'object' } }],
        },
      });
    },
  });
  const scope = {
    originalStoreId: 'store',
    pluginId: 'plugin-' + 'a'.repeat(64),
    installation: 'b'.repeat(64),
  };
  const url = 'https://owned.fixture.invalid:' + upstream.port + '/mcp';
  const options = (token: string) => ({
    allowLoopbackForTests: true,
    trustedTestCertificate: tls.cert,
    resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 as const }],
    admit: async () => {},
    server: {
      id: `mcp-${'c'.repeat(64)}`,
      url,
      registryCredential: {
        header: 'authorization' as const,
        withHeaders: <T>(send: (material: Record<string, string>) => Promise<T>) =>
          send({ authorization: 'Bearer ' + token }),
      },
    },
  });
  const signal = controller.signal;
  const required = { authorizationRoute: 'login-query' as const };
  async function list(token: string, protectedRoute: boolean) {
    const accepted = new Set<string>();
    const channel = await openProfileAppTransport(
      {
        ...options(token),
        ...(protectedRoute && required),
        onMetadataResult: (method) => accepted.add(method),
      },
      scope,
      signal,
    );
    const client = new Client(
      { name: 'fixture', version: '1' },
      { capabilities: {}, versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    try {
      await client.connect(channel.transport, { signal });
      await client.request({ method: 'tools/list', params: {} }, ListToolsResultSchema, {
        signal,
      });
      return accepted;
    } finally {
      await client.close().catch(() => {});
      await channel.stop();
    }
  }
  try {
    const publicResult = await list('fixture-valid', false);
    await expect(
      requireProtectedAppCatalogue(options('fixture-valid'), scope, publicResult, signal),
    ).rejects.toMatchObject({ code: 'mcp_app_credentials_unverified' });
    expect(seen.some((r) => !r.login && !r.authorization && r.method === 'tools/list')).toBeTrue();
    seen.length = 0;

    await expect(list('fixture-invalid', true)).rejects.toThrow();
    expect(seen.every((r) => r.login)).toBeTrue();
    seen.length = 0;

    const accepted = await list('fixture-valid', true);
    expect(accepted.has('tools/list')).toBeTrue();
    const denied = await requireProtectedAppCatalogue(
      { ...options('fixture-valid'), ...required },
      scope,
      accepted,
      signal,
    );
    expect(denied.has('server/discover')).toBeTrue();
    expect(seen.some((r) => r.login && r.authorization && r.method === 'tools/list')).toBeTrue();
    expect(seen.some((r) => r.login && r.authorization === null)).toBeTrue();
    expect(seen.every((r) => r.login && r.method !== 'tools/call')).toBeTrue();

    for (const invalid of [url + '?other', url.replace('https:', 'http:')]) {
      const active = options('fixture-valid');
      expect(() =>
        openProfileAppTransport(
          { ...active, ...required, server: { ...active.server, url: invalid } },
          scope,
          signal,
        ),
      ).toThrow('mcp_http_configuration_invalid');
    }
  } finally {
    controller.abort();
    upstream.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
