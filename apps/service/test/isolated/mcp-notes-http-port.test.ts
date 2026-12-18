import { expect, test } from 'bun:test';
import { createServer, type IncomingMessage } from 'node:http';
import { openAppCatalogueTransport } from '../../src/mcp-http-port';

const scope = {
  originalStoreId: 'store',
  pluginId: `plugin-${'b'.repeat(64)}`,
  installation: 'c'.repeat(64),
};

test('Joplin sends its token only on the pinned loopback MCP request path', async () => {
  const token = 'synthetic+test&token=1';
  const requests: Pick<IncomingMessage, 'url' | 'headers'>[] = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    request.resume();
    request.once('end', () => {
      if (requests.length === 1)
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
      else if (requests.length === 2) response.writeHead(302, { location: '/other' }).end();
      else response.writeHead(500).end(request.url);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing fixture address');
  const url = `http://127.0.0.1:${address.port}/mcp`;
  const controller = new AbortController();
  const transportOptions = (endpoint: string) => ({
    server: {
      id: `mcp-${'a'.repeat(64)}`,
      url: endpoint,
      registryCredential: {
        appMode: 'joplinToken' as const,
        header: 'authorization' as const,
        withHeaders: <T>(send: (material: Record<string, string>) => Promise<T>) =>
          send({ 'x-kite-joplin-token': token }),
      },
    },
    admit: async () => {},
    networkPolicy: async (): Promise<never> => {
      throw new Error('local application must not request a proxy');
    },
  });
  try {
    for (const invalid of [
      url.replace('http:', 'https:'),
      `${url}/other`,
      `${url}?unexpected=1`,
      'https://public.example/mcp',
    ])
      expect(() =>
        openAppCatalogueTransport(transportOptions(invalid), scope, controller.signal),
      ).toThrow('mcp_http_configuration_invalid');

    const connection = await openAppCatalogueTransport(
      transportOptions(url),
      scope,
      controller.signal,
    );
    try {
      await connection.transport.start();
      const tools = { jsonrpc: '2.0' as const, method: 'tools/list', params: {} };
      await connection.transport.send({ ...tools, id: 1 });
      await expect(connection.transport.send({ ...tools, id: 2 })).rejects.toThrow(
        'mcp_http_redirect_denied',
      );
      let failure: unknown;
      try {
        await connection.transport.send({ ...tools, id: 3 });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).not.toContain(new URLSearchParams({ token }).toString());
      expect(requests).toHaveLength(3);
      for (const request of requests) {
        expect(request.url).toBe(`/mcp?${new URLSearchParams({ token })}`);
        expect(request.headers.authorization).toBeUndefined();
        expect(request.headers['x-api-key']).toBeUndefined();
        expect(request.headers['x-kite-joplin-token']).toBeUndefined();
      }
    } finally {
      await connection.stop();
    }
  } finally {
    controller.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SiYuan sends only the Token auth scheme to its configured MCP endpoint', async () => {
  const requests: Pick<IncomingMessage, 'url' | 'headers'>[] = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    request.resume();
    request.once('end', () => {
      if (request.headers.authorization !== 'Token synthetic-siyuan') {
        response.writeHead(401).end();
        return;
      }
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing fixture address');
  const controller = new AbortController();
  try {
    const connection = await openAppCatalogueTransport(
      {
        server: {
          id: `mcp-${'a'.repeat(64)}`,
          url: `http://127.0.0.1:${address.port}/mcp`,
          registryCredential: {
            appMode: 'siyuanToken',
            header: 'authorization',
            withHeaders: (send) => send({ authorization: 'Token synthetic-siyuan' }),
          },
        },
        admit: async () => {},
      },
      scope,
      controller.signal,
    );
    try {
      await connection.transport.start();
      await connection.transport.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe('/mcp');
      expect(requests[0]?.headers.authorization).toBe('Token synthetic-siyuan');
      expect(requests[0]?.headers['x-api-key']).toBeUndefined();
    } finally {
      await connection.stop();
    }
  } finally {
    controller.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
