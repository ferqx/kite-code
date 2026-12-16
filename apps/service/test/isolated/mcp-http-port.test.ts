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
    if (rpc.method === 'initialize')
      result = {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'local', version: '1' },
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
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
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
      const client = new Client({ name: 'test', version: '1' });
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
  const client = new Client({ name: 'test', version: '1' });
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
    client = new Client({ name: 'test', version: '1' });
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
      [{ address: '198.18.42.33', family: 4 as const }],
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
      const client = new Client({ name: 'test', version: '1' });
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
    client = new Client({ name: 'test', version: '1' });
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

test('raw Tencent Docs credentials cannot be forwarded to another service or path', () => {
  let credentialReads = 0;
  for (const url of [
    'https://wrong.example/openapi/mcp',
    'https://docs.qq.com/openapi/mcp/',
    'https://docs.qq.com/openapi/mcp?other=1',
  ]) {
    expect(() =>
      openAppCatalogueTransport(
        {
          server: {
            id: 'tencent-docs',
            url,
            registryCredential: {
              header: 'authorization',
              tencentDocsAuthorization: true,
              async withHeaders(consume) {
                credentialReads++;
                return consume({ authorization: 'fixture-only' });
              },
            },
          },
          admit: async () => {},
        },
        { originalStoreId: 'store', pluginId: 'plugin', installation: 'install' },
        new AbortController().signal,
      ),
    ).toThrow('mcp_http_configuration_invalid');
  }
  expect(credentialReads).toBe(0);
});

test('the Yuque read-only adapter cannot be selected for another site or path', () => {
  let leaseReads = 0;
  for (const url of [
    'https://team.yuque.com/api/v2',
    'https://www.yuque.com/api/v2/',
    'https://www.yuque.com/api/v2/user',
    'https://www.yuque.com/api/v2?other=1',
  ]) {
    expect(() =>
      openAppCatalogueTransport(
        {
          server: {
            id: `mcp-${'a'.repeat(64)}`,
            url,
            registryCredential: {
              header: 'authorization',
              yuqueReadOnlyAdapter: true,
              async withHeaders(consume) {
                leaseReads++;
                return consume({ authorization: 'Bearer fixture-token' });
              },
            },
          },
          admit: async () => {},
        },
        {
          originalStoreId: 'store',
          pluginId: `plugin-${'b'.repeat(64)}`,
          installation: 'c'.repeat(64),
        },
        new AbortController().signal,
      ),
    ).toThrow('mcp_http_configuration_invalid');
  }
  expect(leaseReads).toBe(0);
});

test('only the installed Obsidian binding opens its exact local destination without proxy discovery', async () => {
  const endpoint = 'https://127.0.0.1:27124/mcp/';
  const controller = new AbortController();
  let probes = 0,
    requests = 0;
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === '/') {
        if (request.headers.has('authorization')) return new Response(null, { status: 403 });
        probes++;
        return Response.json({ service: 'Obsidian Local REST API', authenticated: false });
      }
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      if (
        new URL(request.url).pathname !== '/mcp/' ||
        request.headers.get('authorization') !== 'Bearer fixture-only'
      )
        return new Response(null, { status: 401 });
      requests++;
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    },
  });
  try {
    const open = (url: string, obsidianLocal?: true) =>
      openAppCatalogueTransport(
        {
          server: {
            id: `mcp-${'a'.repeat(64)}`,
            url,
            registryCredential: {
              header: 'authorization',
              obsidianLocal,
              async withHeaders(consume) {
                if (!obsidianLocal) throw Error('unexpected credential read');
                return consume({
                  authorization: `Bearer obsidian:http://127.0.0.1:${peer.port}/|fixture-only`,
                });
              },
            },
          },
          networkPolicy: async () => {
            throw Error('unexpected proxy discovery');
          },
          admit: async () => {},
        },
        {
          originalStoreId: 'store',
          pluginId: `plugin-${'b'.repeat(64)}`,
          installation: 'c'.repeat(64),
        },
        controller.signal,
      );
    for (const url of [
      endpoint + 'other',
      'https://127.0.0.1:27125/mcp/',
      'https://example.org/mcp/',
    ])
      expect(() => open(url, true)).toThrow('mcp_http_configuration_invalid');
    await expect(open(endpoint)).rejects.toThrow('mcp_http_destination_denied');
    const opened = await open(endpoint, true);
    await opened.transport.start();
    await opened.transport.send({ id: 1, jsonrpc: '2.0', method: 'tools/list', params: {} });
    expect(probes).toBe(1);
    expect(requests).toBe(1);
    controller.abort();
    expect((await opened.stop()).status).toBe('stopped');
  } finally {
    controller.abort();
    peer.stop(true);
  }
});

test('Obsidian selects a local endpoint before authentication and respects explicit choices', async () => {
  const { selectObsidianEndpoint } = await import('../../src/obsidian-endpoint');
  const { obsidianCredential, obsidianEndpoint } = await import('@kite-ai/plugins/releases');
  const signal = new AbortController().signal;
  const urls: string[] = [];
  const https = 'https://127.0.0.1:27124/mcp/';
  const http = 'http://127.0.0.1:27123/mcp/';
  const untrusted = async (url: string) => {
    urls.push(url);
    if (url === https) throw Object.assign(Error(), { code: 'SELF_SIGNED_CERT_IN_CHAIN' });
  };
  expect(
    (
      await selectObsidianEndpoint('auto', signal, async (url) => {
        urls.push(url);
      })
    ).href,
  ).toBe(https);
  expect(urls.splice(0)).toEqual([https]);
  await expect(selectObsidianEndpoint('auto', signal, untrusted)).rejects.toThrow();
  expect(urls.splice(0)).toEqual([https]);
  expect(
    (
      await selectObsidianEndpoint('auto', signal, async (url) => {
        urls.push(url);
        if (url === https) throw Object.assign(Error(), { code: 'ECONNREFUSED' });
      })
    ).href,
  ).toBe(http);
  expect(urls.splice(0)).toEqual([https, http]);
  await expect(selectObsidianEndpoint(https, signal, untrusted)).rejects.toThrow();
  expect(urls.splice(0)).toEqual([https]);
  await expect(
    selectObsidianEndpoint('auto', signal, async (url) => {
      urls.push(url);
      throw Error('401');
    }),
  ).rejects.toThrow('401');
  expect(urls).toEqual([https]);
  expect(obsidianCredential('legacy')).toEqual({ endpoint: https, token: 'legacy' });
  expect(obsidianCredential('obsidian:auto|test')).toEqual({ endpoint: 'auto', token: 'test' });
  expect(obsidianEndpoint('http://localhost:3000/mcp')).toBe('http://127.0.0.1:3000/mcp/');
  for (const value of [
    'http://127.0.0.1:80',
    'http://127.0.0.1:3000/other',
    'http://localhost:3000/?x',
    'https://user@localhost:3000/',
    'http://localhost:3000@evil.example',
    'https://192.168.1.2:27124',
    'http://example.com:3000',
    'file:///tmp',
  ])
    expect(obsidianEndpoint(value)).toBeUndefined();
});

test('explicit trust reaches one HTTPS service and never authorizes another host or a later connection', async () => {
  const { managedPluginCertificate } = await import('./mcp-source-configuration.fixture');
  const { X509Certificate } = await import('node:crypto');
  const root = mkdtempSync(join(tmpdir(), 'kite-service-public-cert-'));
  const tls = managedPluginCertificate(root);
  const certificate = new X509Certificate(tls.cert).raw.toString('base64');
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
          message.method === 'initialize'
            ? {
                protocolVersion: '2024-11-05',
                serverInfo: { name: 'local', version: '1' },
                capabilities: { tools: {} },
              }
            : { tools: [] },
      });
    },
  });
  async function handshake(host: string, trust?: string) {
    const url = `https://${host}:${server.port}/mcp`;
    const port = createMcpHttpTransportPort({
      trustProfile: root,
      servers: [{ id: 'local', url, certificate: trust }],
      admit: async () => {},
      allowLoopbackForTests: true,
      resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    const owned = await port.open(binding(url), { signal: AbortSignal.timeout(4000) });
    const client = new Client({ name: 'test', version: '1' });
    try {
      await client.connect(owned.transport);
      await client.listTools();
    } finally {
      await owned.stop();
    }
  }
  try {
    await handshake('owned.fixture.invalid', certificate);
    const count = received;
    expect(count).toBeGreaterThan(0);
    await expect(handshake('different.fixture.invalid', certificate)).rejects.toThrow();
    await expect(handshake('owned.fixture.invalid')).rejects.toThrow();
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
    await handshake('owned.fixture.invalid', certificate);
  } finally {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test('local HTTPS trust requires confirmation, survives reopen and blocks rotation before HTTP', async () => {
  const { managedPluginCertificate } = await import('./mcp-source-configuration.fixture');
  const { createMcpTrustCheck, readMcpTrust } = await import('../../src/mcp-certificate-trust');
  const root = mkdtempSync(join(tmpdir(), 'kite-confirm-cert-'));
  let hits = 0;
  const start = (port: number) =>
    Bun.serve({
      hostname: '127.0.0.1',
      port,
      tls: managedPluginCertificate(root, true),
      fetch(request) {
        hits++;
        if (new URL(request.url).pathname === '/')
          return Response.json({ service: 'Obsidian Local REST API', authenticated: false });
        return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
      },
    });
  let peer = start(0);
  try {
    const target = {
      kind: 'obsidian' as const,
      endpoint: `https://127.0.0.1:${peer.port}/mcp/`,
      serverId: 'mcp-' + 'a'.repeat(64),
      storeId: 'fixture',
    };
    const prompts: boolean[] = [];
    const prepare = (accept: boolean) =>
      createMcpTrustCheck(root, async (prompt) => {
        prompts.push(prompt.changed);
        return accept;
      })(target, () => {});
    const open = () =>
      openAppCatalogueTransport(
        {
          trustProfile: root,
          server: {
            id: target.serverId,
            url: 'https://127.0.0.1:27124/mcp/',
            registryCredential: {
              header: 'authorization',
              obsidianLocal: true,
              async withHeaders(consume) {
                return consume({
                  authorization: 'Bearer obsidian:' + target.endpoint + '|fixture-only',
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
    await expect(prepare(false)).rejects.toThrow('mcp_certificate_cancelled');
    expect(readMcpTrust(root, target)).toBeUndefined();
    await prepare(true);
    await prepare(false);
    expect(prompts).toEqual([false, false]);
    expect(readMcpTrust(root, { ...target, serverId: 'other' })).toBeUndefined();
    expect(hits).toBe(0);
    const connection = await open();
    await connection.transport.start();
    await connection.transport.send({ id: 1, jsonrpc: '2.0', method: 'tools/list', params: {} });
    await connection.stop();
    expect(hits).toBe(2);
    const port = peer.port!;
    await peer.stop(true);
    peer = start(port);
    await expect(open()).rejects.toThrow();
    await expect(prepare(false)).rejects.toThrow('mcp_certificate_cancelled');
    expect(hits).toBe(2);
    await prepare(true);
    expect(prompts).toEqual([false, false, true, true]);
    await (await open()).stop();
    const { skipMcpCertificateVerification: setting } = await import(
      '../../src/mcp-certificate-trust'
    );
    setting(root, target.storeId, true);
    await peer.stop(true);
    peer = start(port);
    await prepare(false);
    expect(prompts).toHaveLength(4);
    const skipped = await open();
    await skipped.transport.start();
    await skipped.transport.send({ id: 1, jsonrpc: '2.0', method: 'tools/list', params: {} });
    setting(root, target.storeId, false);
    const before = hits;
    await expect(
      skipped.transport.send({ id: 2, jsonrpc: '2.0', method: 'tools/list', params: {} }),
    ).rejects.toThrow();
    await skipped.stop();
    await expect(open()).rejects.toThrow();
    expect(hits).toBe(before);
  } finally {
    await peer.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});
