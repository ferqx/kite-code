import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import {
  createMcpAdapter,
  createMcpCredentialBroker,
  createMcpLifecycle,
  McpHttpPreWireError,
} from '@kite-ai/agent/mcp';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { Client } from '@modelcontextprotocol/client';
import { createMcpHttpTransportPort, openAppCatalogueTransport } from '../../src/mcp-http-port';

async function until(read: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5000;
  while (!(await read())) {
    if (Date.now() > deadline) throw new Error('http_port_deadline');
    await Bun.sleep(5);
  }
}
async function network(challenge = 'Bearer') {
  const sockets = new Set<Socket>(),
    headers: { host?: string; authorization?: string }[] = [];
  let requestCount = 0,
    rpcCount = 0,
    calls = 0;
  let mode: 'normal' | 'redirect' | 'large' | 'wait' | 'oauth' = 'normal';
  let release!: () => void;
  const server = createServer(async (req, res) => {
    requestCount++;
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const rpc = JSON.parse(Buffer.concat(parts).toString()) as { id?: number; method: string };
    headers.push({ host: req.headers.host, authorization: req.headers.authorization });
    rpcCount++;
    if (mode === 'redirect') {
      res.writeHead(302, { location: 'http://127.0.0.1:1/never' }).end();
      return;
    }
    if (rpc.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    let result: unknown;
    if (rpc.method === 'server/discover')
      result = {
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} },
      };
    else if (rpc.method === 'tools/list')
      result = {
        tools: [{ name: 'effect', inputSchema: { type: 'object' } }],
        ...(mode === 'large' ? { padding: 'x'.repeat(4096) } : {}),
      };
    else {
      calls++;
      if (mode === 'oauth' && req.headers.authorization !== 'Bearer owned-test-oauth-token') {
        res.writeHead(401, { 'www-authenticate': challenge }).end();
        return;
      }
      if (mode === 'wait') await new Promise<void>((resolve) => (release = resolve));
      result = { content: [{ type: 'text', text: 'actual protocol result' }] };
    }
    if (!res.destroyed) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            ...(result as object),
          },
        }),
      );
    }
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port,
    url = `http://mcp-fixture.invalid:${port}/mcp`;
  return {
    url,
    sockets,
    headers,
    get requestCount() {
      return requestCount;
    },
    get rpcCount() {
      return rpcCount;
    },
    get calls() {
      return calls;
    },
    set mode(value: typeof mode) {
      mode = value;
    },
    release() {
      release?.();
    },
    async close() {
      release?.();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
function binding(url: string, executionId = 'actual-job') {
  return {
    serverId: 'local',
    scopeId: JSON.stringify(['store', 's', 'local']),
    sessionId: 's',
    executionId,
    originalStoreId: 'store',
    configuration: { type: 'http' as const, url },
    configDigest: createMcpAdapter({ id: 'local', transport: { type: 'http', url } }).getCatalogue()
      .configDigest,
  };
}

test('paired app tool discovery rejects execution, task and resource requests before credentials or network', async () => {
  const n = await network();
  const controller = new AbortController();
  let secrets = 0;
  const transport = await openAppCatalogueTransport(
    {
      server: {
        id: `mcp-${'a'.repeat(64)}`,
        url: n.url,
        managementCredential: async () => {
          secrets++;
          return 'fixture-only';
        },
      },
      allowLoopbackForTests: true,
      resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
      admit: async () => {},
    },
    {
      originalStoreId: 'store',
      pluginId: `plugin-${'b'.repeat(64)}`,
      installation: 'c'.repeat(64),
    },
    controller.signal,
  );
  try {
    await transport.transport.start();
    for (const method of [
      'tools/call',
      'tasks/get',
      'tasks/cancel',
      'skills/list',
      'resources/read',
      'prompts/get',
    ]) {
      await expect(
        transport.transport.send({ id: 1, jsonrpc: '2.0', method, params: {} }),
      ).rejects.toThrow('mcp_settings_method_denied');
    }
    expect(n.requestCount).toBe(0);
    expect(secrets).toBe(0);
    await transport.transport.send({ id: 2, jsonrpc: '2.0', method: 'tools/list', params: {} });
    expect(n.rpcCount).toBe(1);
    expect(n.headers[0]?.authorization).toBe('Bearer fixture-only');
    expect(secrets).toBe(1);
  } finally {
    controller.abort();
    try {
      expect((await transport.stop()).status).toBe('stopped');
    } finally {
      await n.close();
    }
  }
});

test('v2 extracts only Bearer challenge metadata and scopes without replaying a denied call', async () => {
  const metadata = 'https://auth.example.test/resource';
  for (const scheme of ['bEaReR', 'DPoP']) {
    const n = await network(`${scheme} resource_metadata="${metadata}", scope="read write"`);
    n.mode = 'oauth';
    const observed: unknown[] = [];
    const port = createMcpHttpTransportPort({
      servers: [
        {
          id: 'local',
          url: n.url,
          onUnauthorized(_binding, { resourceMetadataUrl, scopes }) {
            observed.push({ resourceMetadataUrl, scopes });
          },
        },
      ],
      allowLoopbackForTests: true,
      admit: async () => {},
      assertFresh() {},
      resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    const owned = await port.open(binding(n.url), { signal: new AbortController().signal });
    try {
      const client = new Client(
        { name: 'test', version: '1' },
        { versionNegotiation: { mode: { pin: '2026-07-28' } } },
      );
      await client.connect(owned.transport);
      await expect(client.callTool({ name: 'effect' })).rejects.toThrow();
      expect(n.calls).toBe(1);
      expect(observed).toEqual([
        scheme === 'DPoP'
          ? { resourceMetadataUrl: undefined, scopes: undefined }
          : { resourceMetadataUrl: metadata, scopes: ['read', 'write'] },
      ]);
    } finally {
      await owned.stop();
      await n.close();
    }
  }
});

test('a new owned OAuth revision binds before the next admitted call without replaying the 401', async () => {
  const n = await network();
  n.mode = 'oauth';
  const original = binding(n.url);
  const broker = createMcpCredentialBroker({
    vault: {
      async resolve() {
        throw Error('not used');
      },
    },
  });
  let revision = 0;
  let bindCount = 0;
  let wrongOwner = false;
  let sourceRemoved = false;
  const port = createMcpHttpTransportPort({
    servers: [
      {
        id: 'local',
        url: n.url,
        credential: {
          broker,
          canWriteOwned: true,
          authorizationRevision: () => revision,
          async bind() {
            bindCount++;
            if (!revision) return null;
            const identity = {
              profileId: 'test-profile',
              originalStoreId: original.originalStoreId,
              workspaceId: 'test-workspace',
              workspaceIdentity: 'owned-workspace',
              sessionId: wrongOwner ? 'another-session' : original.sessionId,
              connectionExecutionId: original.executionId,
              source: { kind: 'workspace' as const, id: 'source', revision: 'source-revision' },
              serverId: original.serverId,
              configDigest: original.configDigest,
              authProfileId: 'oauth',
              policyRevision: String(revision),
            };
            const ref = broker.issueOwned({
              identity,
              purpose: 'mcp.http',
              expiresAt: Date.now() + 60_000,
              revocationRevision: 0,
              async resolve() {
                return 'owned-test-oauth-token';
              },
            });
            return { ref, identity, revocationRevision: 0 };
          },
        },
        onUnauthorized: () => {},
      },
    ],
    allowLoopbackForTests: true,
    admit: async () => {},
    assertFresh(current) {
      expect(current).toEqual(original);
      if (sourceRemoved) throw Error('mcp_source_removed');
    },
    resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  const owned = await port.open(original, { signal: new AbortController().signal });
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  try {
    await client.connect(owned.transport);
    await expect(client.callTool({ name: 'effect' })).rejects.toThrow();
    expect(n.calls).toBe(1);
    expect(bindCount).toBe(1);
    revision++;
    expect(n.calls).toBe(1);
    const result = await client.callTool({ name: 'effect' });
    expect(result.content).toEqual([{ type: 'text', text: 'actual protocol result' }]);
    expect(n.calls).toBe(2);
    expect(bindCount).toBe(2);
    expect(n.headers.at(-1)?.authorization).toBe('Bearer owned-test-oauth-token');
    await client.listTools();
    expect(bindCount).toBe(2);

    // The authenticated socket must not remain usable after the owning source disappears.
    const requestsBeforeRemoval = n.requestCount;
    sourceRemoved = true;
    await expect(client.callTool({ name: 'effect' })).rejects.toThrow('mcp_source_removed');
    expect(n.requestCount).toBe(requestsBeforeRemoval);
    expect(n.calls).toBe(2);
    expect(bindCount).toBe(2);

    sourceRemoved = false;
    wrongOwner = true;
    revision++;
    await expect(client.callTool({ name: 'effect' })).rejects.toThrow();
    expect(n.calls).toBe(2);
  } finally {
    await owned.stop();
    await n.close();
  }
});

test('real HTTP sockets stay pinned across hostile resolver change, retain original Host and private header, and stop confirms only the owned transport', async () => {
  const n = await network();
  let resolutions = 0,
    admissions = 0,
    headerReads = 0;
  const secret = 'Bearer test-secret-not-a-user-credential';
  const proxy = await network();
  const proxyKeys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NODE_USE_ENV_PROXY'] as const;
  const proxyRoot = proxyKeys.map((key) => process.env[key]);
  for (const key of proxyKeys)
    process.env[key] =
      key === 'NODE_USE_ENV_PROXY' ? '1' : proxy.url.replace('mcp-fixture.invalid', '127.0.0.1');
  const port = createMcpHttpTransportPort({
    servers: [
      {
        id: 'local',
        url: n.url,
        resolveHeaders: () => {
          expect(admissions).toBeGreaterThan(0);
          headerReads++;
          return { authorization: secret };
        },
      },
    ],
    allowLoopbackForTests: true,
    admit: async () => {
      admissions++;
    },
    resolveAddresses: async () => {
      resolutions++;
      return resolutions === 1
        ? [{ address: '127.0.0.1', family: 4 }]
        : [{ address: '169.254.169.254', family: 4 }];
    },
  });
  const owned = await port.open(binding(n.url), { signal: new AbortController().signal }),
    client = new Client(
      { name: 'test', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
  try {
    expect(n.rpcCount).toBe(0);
    expect(headerReads).toBe(0);
    await client.connect(owned.transport);
    await client.listTools();
    await client.callTool({ name: 'effect', arguments: { value: 'exact' } });
    expect(resolutions).toBe(1);
    expect(n.calls).toBe(1);
    expect(headerReads).toBe(n.requestCount);
    expect(
      n.headers.every((h) => h.host === new URL(n.url).host && h.authorization === secret),
    ).toBe(true);
    expect(proxy.rpcCount).toBe(0);
    expect(await owned.stop()).toEqual({ status: 'stopped' });
    expect(await owned.stopped).toEqual({ supervision: 'ended' });
    await until(() => n.sockets.size === 0);
    expect(n.sockets.size).toBe(0);
  } finally {
    await owned.stop();
    await n.close();
    await proxy.close();
    proxyKeys.forEach((key, index) => {
      if (proxyRoot[index] === undefined) delete process.env[key];
      else process.env[key] = proxyRoot[index];
    });
  }
}, 15000);

test('cancellation before or during DNS resolution never reports a DNS failure proof', async () => {
  const n = await network();
  let started = false;
  let releaseLookup!: () => void;
  const wait = new Promise<void>((resolve) => {
    releaseLookup = resolve;
  });
  const controller = new AbortController();
  const port = createMcpHttpTransportPort({
    servers: [{ id: 'local', url: n.url }],
    admit: async () => {},
    resolveAddresses: async () => {
      started = true;
      await wait;
      throw Error('private lookup error after cancellation');
    },
  });
  try {
    await expect(port.open(binding(n.url), { signal: AbortSignal.abort() })).rejects.toMatchObject({
      code: 'mcp_http_request_aborted',
    });
    expect(started).toBe(false);
    const pending = port
      .open(binding(n.url), { signal: controller.signal })
      .catch((error: unknown) => error);
    await until(() => started);
    controller.abort();
    releaseLookup();
    const aborted = await pending;
    expect(aborted).toMatchObject({ code: 'mcp_http_request_aborted' });
    expect(aborted).not.toBeInstanceOf(McpHttpPreWireError);
    expect(n.sockets.size).toBe(0);
    expect(n.rpcCount).toBe(0);
  } finally {
    controller.abort();
    releaseLookup();
    await n.close();
  }
});

test('whole DNS candidate set, mapped IPv6/literal metadata and exact configuration reject before any RPC; redirect never follows', async () => {
  const n = await network();
  try {
    for (const candidates of [
      [
        { address: '1.1.1.1', family: 4 as const },
        { address: '10.0.0.1', family: 4 as const },
      ],
      [{ address: '::ffff:127.0.0.1', family: 6 as const }],
      [
        { address: '198.18.42.33', family: 4 as const },
        { address: '10.0.0.1', family: 4 as const },
      ],
    ]) {
      const port = createMcpHttpTransportPort({
        servers: [{ id: 'local', url: n.url }],
        admit: async () => {},
        resolveAddresses: async () => candidates,
      });
      const rejected = await port
        .open(binding(n.url), { signal: new AbortController().signal })
        .catch((error: unknown) => error);
      expect(rejected).toBeInstanceOf(McpHttpPreWireError);
      expect(rejected).toMatchObject({ code: 'mcp_http_destination_denied' });
      expect(n.rpcCount).toBe(0);
      expect(n.sockets.size).toBe(0);
    }
    const literal = 'http://169.254.169.254/mcp',
      literalPort = createMcpHttpTransportPort({
        servers: [{ id: 'local', url: literal }],
        admit: async () => {},
      });
    await expect(
      literalPort.open(binding(literal), { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'mcp_http_destination_denied' });
    const port = createMcpHttpTransportPort({
      servers: [{ id: 'local', url: n.url }],
      allowLoopbackForTests: true,
      admit: async () => {},
      resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    await expect(
      port.open(
        {
          ...binding(n.url),
          configuration: { type: 'http', url: n.url, headers: { authorization: 'forbidden' } },
        },
        { signal: new AbortController().signal },
      ),
    ).rejects.toMatchObject({ code: 'mcp_http_binding_invalid' });
    expect(n.rpcCount).toBe(0);
    n.mode = 'redirect';
    const owned = await port.open(binding(n.url), { signal: new AbortController().signal });
    try {
      const client = new Client(
        { name: 'test', version: '1' },
        { versionNegotiation: { mode: { pin: '2026-07-28' } } },
      );
      await expect(client.connect(owned.transport)).rejects.toThrow();
      expect(n.rpcCount).toBe(1);
    } finally {
      await owned.stop();
    }
  } finally {
    await n.close();
  }
}, 15000);

test('bounded request/response and abort destroy actual owned sockets; error text never exposes private header', async () => {
  const n = await network();
  const secret = 'Bearer opaque-fixture-header';
  const port = createMcpHttpTransportPort({
    servers: [{ id: 'local', url: n.url, headers: { authorization: secret } }],
    allowLoopbackForTests: true,
    limits: { requestBytes: 1024, responseBytes: 1024, timeoutMs: 3000 },
    admit: async () => {},
    resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  const controller = new AbortController();
  const owned = await port.open(binding(n.url), { signal: controller.signal }),
    client = new Client(
      { name: 'test', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
  try {
    await client.connect(owned.transport);
    let text = '';
    try {
      await client.callTool({ name: 'effect', arguments: { value: 'x'.repeat(2048) } });
    } catch (error) {
      text = String(error);
    }
    expect(text).not.toContain(secret);
    expect(n.calls).toBe(0);
    n.mode = 'large';
    await expect(client.listTools()).rejects.toThrow();
    n.mode = 'wait';
    const call = client.callTool({ name: 'effect', arguments: { value: 'wait' } });
    void call.catch(() => {});
    await until(() => n.calls === 1);
    controller.abort();
    await expect(call).rejects.toThrow();
    expect(await owned.stop()).toEqual({ status: 'stopped' });
    await until(() => n.sockets.size === 0);
    expect(n.sockets.size).toBe(0);
  } finally {
    await owned.stop();
    await n.close();
  }
}, 15000);

test('actual SQLite/Core dispatched connection Jobs admit exact origin and cancel A sockets without closing B; headers stay outside durable records', async () => {
  const n = await network(),
    root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-http-port-core-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'new' },
    store = await openSqliteStore(profile),
    expectedStoreId = (await store.getMetadata()).storeId;
  let admissions = 0;
  const secret = 'Bearer private-host-test-only';
  const port = createMcpHttpTransportPort({
    servers: [{ id: 'local', url: n.url, headers: { authorization: secret } }],
    allowLoopbackForTests: true,
    limits: { maxSockets: 1 },
    admit: async (input) => {
      const execution = await store.getExecution(input.executionId);
      expect(execution).toMatchObject({
        kind: 'job',
        status: 'dispatching',
        sessionId: input.sessionId,
        originStoreId: input.originalStoreId,
        definitionVersion: input.configDigest,
      });
      expect(input.originalStoreId).toBe(expectedStoreId);
      admissions++;
    },
    resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  const lifecycle = createMcpLifecycle({
    servers: [{ id: 'local', transport: { type: 'http', url: n.url } }],
    transportPort: port,
  });
  const finish = {
      type: 'finish' as const,
      reason: 'stop' as const,
      usage: { inputTokens: 1, outputTokens: 1 },
    },
    toolFinish = { ...finish, reason: 'tool_calls' as const };
  const model = createFixedModel([
    [
      {
        type: 'tool_call',
        id: 'a',
        name: 'connect_mcp_server',
        arguments: '{"server_id":"local"}',
      },
      toolFinish,
    ],
    [finish],
    [
      {
        type: 'tool_call',
        id: 'b',
        name: 'connect_mcp_server',
        arguments: '{"server_id":"local"}',
      },
      toolFinish,
    ],
    [finish],
  ]);
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    extensions: [lifecycle.extension],
    permissions: { authorize: async () => ({ allowed: true, revision: 'trusted-fixture' }) },
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'private',
      rootUri: pathToFileURL(root).href,
    });
    for (const sessionId of ['a', 'b']) {
      await runtime.createSession({
        expectedStoreId,
        sessionId,
        commandId: `create-${sessionId}`,
        subjectId: 'user',
        workspaceId: 'w',
        title: sessionId,
      });
      await runtime.submitCommand({
        expectedStoreId,
        sessionId,
        commandId: `work-${sessionId}`,
        subjectId: 'user',
        request: { kind: 'run.start', content: sessionId },
      });
      await runtime.waitForCommand(`work-${sessionId}`, { timeoutMs: 5000 });
    }
    expect(admissions).toBe(2);
    expect(n.sockets.size).toBe(2);
    expect(JSON.stringify(await store.getView('a'))).not.toContain(secret);
    expect(
      JSON.stringify(
        await runtime.queryExtension({
          sessionId: 'a',
          subjectId: 'user',
          extensionId: 'builtin.mcp',
          queryId: 'mcp.catalogue',
          input: {},
        }),
      ),
    ).not.toContain(secret);
    await runtime.cancelSession({
      expectedStoreId,
      sessionId: 'a',
      commandId: 'stop-a',
      subjectId: 'user',
      includeBackground: true,
    });
    await until(() => n.sockets.size === 1);
    expect(
      (
        await lifecycle.readStepCapabilities({
          command: { originStoreId: expectedStoreId },
          session: { id: 'b' },
        })
      ).toolIds,
    ).toHaveLength(1);
    await runtime.close();
    await until(() => n.sockets.size === 0);
    const reopened = await openSqliteStore({ ...profile, mode: 'readonly' });
    try {
      expect(JSON.stringify(await reopened.getView('a'))).not.toContain(secret);
      expect(
        (await reopened.listExecutions('a')).find((x) => x.definitionId === 'mcp.connection.local')!
          .status,
      ).toBe('cancelled');
    } finally {
      await reopened.close();
    }
  } finally {
    await lifecycle.close();
    await runtime.close();
    await n.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test('DNS wait abort prevents any late socket/RPC even when the trusted resolver completes after cancellation', async () => {
  const n = await network();
  let release!: (addresses: readonly { address: string; family: 4 }[]) => void;
  let resolvingStarted = false;
  const resolving = new Promise<readonly { address: string; family: 4 }[]>(
    (resolve) => (release = resolve),
  );
  const controller = new AbortController();
  const port = createMcpHttpTransportPort({
    servers: [{ id: 'local', url: n.url }],
    allowLoopbackForTests: true,
    admit: async () => {},
    resolveAddresses: async () => {
      resolvingStarted = true;
      return resolving;
    },
  });
  try {
    const opening = port.open(binding(n.url), { signal: controller.signal });
    void opening.catch(() => {});
    await until(() => resolvingStarted);
    controller.abort();
    await expect(opening).rejects.toThrow();
    release([{ address: '127.0.0.1', family: 4 }]);
    await resolving;
    expect(n.rpcCount).toBe(0);
    expect(n.sockets.size).toBe(0);
  } finally {
    release?.([{ address: '127.0.0.1', family: 4 }]);
    await n.close();
  }
}, 15000);

test('catalogue requests never grant local network access from a bundled address', async () => {
  let reads = 0;
  await expect(
    openAppCatalogueTransport(
      {
        server: {
          id: 'mcp-' + 'a'.repeat(64),
          url: 'https://127.0.0.1:27124/mcp/',
          registryCredential: {
            header: 'authorization',
            async withHeaders() {
              reads++;
              throw Error('unexpected credential read');
            },
          },
        },
        admit: async () => {},
      },
      {
        originalStoreId: 'fixture',
        pluginId: 'plugin-' + 'b'.repeat(64),
        installation: 'c'.repeat(64),
      },
      AbortSignal.timeout(4000),
    ),
  ).rejects.toThrow('mcp_http_destination_denied');
  expect(reads).toBe(0);
});
test('HTTPS verification requires an explicit Store setting to accept an untrusted endpoint', async () => {
  const { managedPluginCertificate } = await import('./mcp-source-configuration.fixture');
  const root = mkdtempSync(join(tmpdir(), 'kite-service-public-cert-'));
  const tls = managedPluginCertificate(root);
  let received = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const message = (await request.json()) as { id?: number; method: string };
      received++;
      if (!message.id && message.id !== 0) return new Response(null, { status: 202 });
      return Response.json({
        jsonrpc: '2.0',
        id: message.id,
        result:
          message.method === 'server/discover'
            ? {
                resultType: 'complete',
                ttlMs: 0,
                cacheScope: 'private',
                supportedVersions: ['2026-07-28'],
                capabilities: { tools: {} },
              }
            : { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [] },
      });
    },
  });
  async function handshake(host: string) {
    const url = `https://${host}:${server.port}/mcp`;
    const port = createMcpHttpTransportPort({
      trustProfile: root,
      servers: [{ id: 'local', url }],
      admit: async () => {},
      allowLoopbackForTests: true,
      resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    const owned = await port.open(binding(url), { signal: AbortSignal.timeout(4000) });
    const client = new Client(
      { name: 'test', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    try {
      await client.connect(owned.transport);
      await client.listTools();
    } finally {
      await owned.stop();
    }
  }
  try {
    await expect(handshake('owned.fixture.invalid')).rejects.toThrow();
    const count = received;
    expect(count).toBe(0);
    await expect(handshake('different.fixture.invalid')).rejects.toThrow();
    expect(received).toBe(count);
    const { skipMcpCertificateVerification: setting } = await import(
      '../../src/mcp-certificate-trust'
    );
    const id = binding('https://owned.fixture.invalid/mcp').originalStoreId;
    expect(setting(root, id)).toBeFalse();
    expect(setting(root, id, true)).toBeTrue();
    expect(setting(root, 'another-store')).toBeFalse();
    await handshake('owned.fixture.invalid');
    expect(received).toBeGreaterThan(count);
    expect(setting(root, id, false)).toBeFalse();
    await expect(handshake('owned.fixture.invalid')).rejects.toThrow();
  } finally {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test('standard MCP rejects self-signed HTTPS before HTTP and checks the skip setting on every send', async () => {
  const { managedPluginCertificate } = await import('./mcp-source-configuration.fixture');
  const { skipMcpCertificateVerification: setting } = await import(
    '../../src/mcp-certificate-trust'
  );
  const root = mkdtempSync(join(tmpdir(), 'kite-confirm-cert-'));
  let hits = 0;
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: managedPluginCertificate(root, true),
    fetch(request) {
      hits++;
      expect(new URL(request.url).pathname).toBe('/mcp/');
      expect(request.headers.get('authorization')).toBe('Bearer fixture-only');
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    },
  });

  try {
    const target = {
      endpoint: `https://127.0.0.1:${peer.port}/mcp/`,
      serverId: 'mcp-' + 'a'.repeat(64),
      storeId: 'fixture',
    };

    const open = () =>
      openAppCatalogueTransport(
        {
          trustProfile: root,
          networkPolicy: async () => {
            throw Error('unexpected proxy lookup');
          },
          server: {
            id: target.serverId,
            url: target.endpoint,
            registryCredential: {
              header: 'authorization',
              appMode: 'bearer',
              async withHeaders(consume) {
                return consume({
                  authorization: 'Bearer fixture-only',
                });
              },
            },
          },
          admit: async () => {},
        },
        {
          originalStoreId: target.storeId,
          pluginId: 'plugin-' + 'b'.repeat(64),
          installation: 'c'.repeat(64),
        },
        AbortSignal.timeout(4000),
      );

    const rejectSelfSigned = async () => {
      const rejected = await open();
      await rejected.transport.start();
      await expect(
        rejected.transport.send({ id: 1, jsonrpc: '2.0', method: 'tools/list', params: {} }),
      ).rejects.toThrow();
      await rejected.stop();
    };
    await rejectSelfSigned();
    expect(hits).toBe(0);
    setting(root, target.storeId, true);

    const skipped = await open();
    await skipped.transport.start();
    await skipped.transport.send({ id: 1, jsonrpc: '2.0', method: 'tools/list', params: {} });
    expect(hits).toBe(1);
    setting(root, target.storeId, false);

    const before = hits;
    await expect(
      skipped.transport.send({ id: 2, jsonrpc: '2.0', method: 'tools/list', params: {} }),
    ).rejects.toThrow();
    await skipped.stop();
    await rejectSelfSigned();
    expect(hits).toBe(before);
  } finally {
    await peer.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test('an app address allows explicit HTTP loopback without opening LAN or DNS loopback access', async () => {
  const seen: string[] = [];
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      seen.push(request.method + ' ' + request.url);
      expect(request.headers.has('authorization')).toBeFalse();
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    },
  });
  const open = async (url: string) =>
    openAppCatalogueTransport(
      {
        resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
        server: {
          id: 'mcp-' + 'a'.repeat(64),
          url,
          registryCredential: {
            appMode: 'none',
            header: 'authorization',
            async withHeaders(consume) {
              return consume({});
            },
          },
        },
        admit: async () => {},
      },
      {
        originalStoreId: 'store',
        pluginId: 'plugin-' + 'b'.repeat(64),
        installation: 'c'.repeat(64),
      },
      AbortSignal.timeout(4000),
    );
  try {
    for (const url of [
      'https://192.168.1.12:8080/mcp',
      'https://rebound.example/mcp',
      'https://[fd00::1]/mcp',
      'https://127.0.0.1:443/mcp',
      'http://10.0.0.1/mcp',
    ])
      await expect(open(url)).rejects.toThrow();
    const url = `http://127.0.0.1:${peer.port}/mcp`;
    const connection = await open(url);
    try {
      await connection.transport.start();
      await connection.transport.send({ id: 1, jsonrpc: '2.0', method: 'tools/list', params: {} });
      expect(seen).toEqual(['POST ' + url]);
    } finally {
      await connection.stop();
    }
  } finally {
    await peer.stop(true);
  }
});

test('isolated MCP POST rejects cross-reader ids and reverse calls before SDK delivery', async () => {
  const observed: unknown[] = [];
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const call = (await req.json()) as { id: number };
      if (call.id === 13)
        return Response.json({ jsonrpc: '2.0', id: 13, method: 'elicitation/create', params: {} });
      return Response.json({
        jsonrpc: '2.0',
        id: call.id === 11 ? 12 : call.id === 12 ? 11 : call.id,
        result: { owner: call.id },
      });
    },
  });
  try {
    const url = peer.url.href;
    const port = createMcpHttpTransportPort({
      servers: [{ id: 'local', url }],
      allowLoopbackForTests: true,
      isolatedRequests: true,
      admit: async () => {},
    });
    const owned = await port.open(binding(url), { signal: new AbortController().signal });
    try {
      const transport = owned.transport;
      transport.onmessage = (m) => observed.push(m);
      await transport.start();
      const send = (id: number) =>
        transport.send({ jsonrpc: '2.0', id, method: 'tools/list', params: {} });
      const rejected = await Promise.allSettled([send(11), send(12), send(13)]);
      expect(rejected.map((v) => v.status)).toEqual(['rejected', 'rejected', 'rejected']);
      expect(observed).toEqual([]);
      await send(14);
      expect(observed).toEqual([{ jsonrpc: '2.0', id: 14, result: { owner: 14 } }]);
    } finally {
      await owned.stop();
    }
  } finally {
    peer.stop(true);
  }
});
