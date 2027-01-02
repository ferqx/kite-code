import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import type { ToolContext } from '../../../src/extensions';
import { defineExtension } from '../../../src/extensions';
import {
  createMcpAdapter,
  createMcpLifecycle,
  McpCredentialUnavailableBeforeRequest,
} from '../../../src/mcp';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

const serverPath = join(import.meta.dir, '../../../../../tests/fixtures/mcp-leaf/stdio.ts');
const descriptor = {
  name: 'external-tool',
  description: 'Remote operation',
  inputSchema: { type: 'object', required: ['value'], properties: { value: { type: 'string' } } },
  outputSchema: {
    type: 'object',
    required: ['version'],
    properties: { version: { const: 'old' } },
  },
};
function context(signal = new AbortController().signal): ToolContext {
  return { signal } as ToolContext;
}
function setup(
  gated = false,
  limits?: Parameters<typeof createMcpAdapter>[0]['limits'],
  admitToolCall?: Parameters<typeof createMcpAdapter>[0]['admitToolCall'],
) {
  const root = mkdtempSync(join(tmpdir(), 'kite-mcp-'));
  const ledger = join(root, 'ledger');
  const catalogue = join(root, 'catalogue');
  const gate = join(root, 'release');
  writeFileSync(catalogue, JSON.stringify([descriptor]));
  const adapter = createMcpAdapter({
    id: 'fixture',
    transport: {
      type: 'stdio',
      command: process.execPath,
      args: [serverPath, ledger, catalogue, gated ? gate : ''],
      cwd: root,
      env: { PATH: '/usr/bin:/bin' },
    },
    limits,
    admitToolCall,
  });
  return {
    root,
    ledger,
    catalogue,
    gate,
    adapter,
    async close() {
      writeFileSync(gate, 'release');
      await adapter.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function until(read: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!read()) {
    if (Date.now() > deadline) throw new Error('fixture_deadline');
    await Bun.sleep(5);
  }
}

test('CamelCase MCP names project to lowercase while remote names and argument keys remain exact', async () => {
  const f = setup();
  const remote = {
    ...descriptor,
    name: 'ReadProjectStatus',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: { projectId: { type: 'string' } },
    },
  };
  writeFileSync(f.catalogue, JSON.stringify([remote]));
  try {
    const scope = f.adapter.scope('camel-case');
    const tool = (await scope.snapshotTools())[0]!;
    expect(tool.model?.name).toMatch(/^mcp_fixture_readprojectstatus_[a-f0-9]{8}$/);
    expect(tool.inputSchema).toEqual(remote.inputSchema);
    expect((await tool.execute({ projectId: 'original' }, context())).outcome).toBe('succeeded');
    const effects = readFileSync(f.ledger, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('effect:'));
    expect(effects).toHaveLength(1);
    expect(JSON.parse(effects[0]!.slice('effect:'.length))).toEqual({
      _meta: expect.objectContaining({ 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }),
      name: remote.name,
      arguments: { projectId: 'original' },
    });
    await scope.release();
  } finally {
    await f.close();
  }
});

test('MCP lazy stdio scopes share a connection; immutable snapshots retain old schemas and output validation', async () => {
  const f = setup();
  try {
    expect(existsSync(f.ledger)).toBe(false);
    const a = f.adapter.scope('session-a');
    const b = f.adapter.scope('session-b');
    expect(existsSync(f.ledger)).toBe(false);
    const old = (await a.snapshotTools())[0]!;
    expect(Object.isFrozen(old)).toBe(true);
    expect(old.model?.name).toMatch(/^mcp_fixture_external_tool_[a-f0-9]{8}$/);
    expect(old.model!.name.length).toBeLessThanOrEqual(64);
    expect(old.inputSchema).toEqual(descriptor.inputSchema);
    expect(Object.isFrozen(old.inputSchema)).toBe(true);
    const resources = await b.listResources();
    expect(resources[0]?.uri).toBe('fixture://resource');
    expect((await b.readResource(resources[0]!.uri)).contents[0]).toMatchObject({
      text: 'resource-text',
    });
    expect((await b.listPrompts())[0]?.name).toBe('guidance');
    expect((await b.getPrompt('guidance')).messages[0]?.content).toMatchObject({
      text: 'prompt-text',
    });
    writeFileSync(
      f.catalogue,
      JSON.stringify([
        {
          ...descriptor,
          inputSchema: {
            type: 'object',
            required: ['value'],
            properties: { value: { type: 'number' } },
          },
          outputSchema: {
            type: 'object',
            required: ['version'],
            properties: { version: { const: 'new' } },
          },
        },
      ]),
    );
    const fresh = (await b.snapshotTools())[0]!;
    expect(fresh.id).toBe(old.id);
    expect(fresh.version).not.toBe(old.version);
    expect(old.inputSchema).toEqual(descriptor.inputSchema);
    expect(await old.execute({ value: 'original' }, context())).toMatchObject({
      outcome: 'failed',
      content: 'mcp_catalogue_stale',
      details: { adapterAttempted: false },
    });
    expect((await fresh.execute({ value: 2 }, context())).outcome).toBe('outcome_unknown');
    writeFileSync(f.catalogue, '[]');
    expect(await b.snapshotTools()).toEqual([]);
    expect(old.inputSchema).toEqual(descriptor.inputSchema);
    await a.release();
    await a.release();
    expect(await old.execute({ value: 'original' }, context())).toMatchObject({
      outcome: 'failed',
      content: 'mcp_scope_released',
      details: { adapterAttempted: false },
    });
    expect(await b.listResources()).toHaveLength(1);
    expect(
      readFileSync(f.ledger, 'utf8')
        .split('\n')
        .filter((line) => line === 'connect'),
    ).toHaveLength(1);
    await b.release();
  } finally {
    await f.close();
  }
});

test('MCP cancellation after remote effect stays unknown; releasing one scope preserves another and never retries', async () => {
  const f = setup(true);
  try {
    const a = f.adapter.scope('a');
    const b = f.adapter.scope('b');
    const tool = (await a.snapshotTools())[0]!;
    const before = new AbortController();
    before.abort();
    expect(await tool.execute({ value: 'never-called' }, context(before.signal))).toMatchObject({
      outcome: 'cancelled',
      details: { adapterAttempted: false },
    });
    expect(readFileSync(f.ledger, 'utf8').includes('effect:')).toBe(false);
    const controller = new AbortController();
    const call = tool.execute({ value: 'effect' }, context(controller.signal));
    await until(() => existsSync(f.ledger) && readFileSync(f.ledger, 'utf8').includes('effect:'));
    controller.abort();
    const result = await call;
    expect(result).toMatchObject({
      outcome: 'outcome_unknown',
      details: { remoteStopConfirmed: false },
    });
    await a.release();
    expect(await b.listPrompts()).toHaveLength(1);
    expect(
      readFileSync(f.ledger, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('effect:')),
    ).toHaveLength(1);
    writeFileSync(f.gate, 'release');
    await b.release();
  } finally {
    await f.close();
  }
});

test('MCP oversized stdio frames fail locally; ordinary no-MCP Runtime still completes', async () => {
  const f = setup(false, { maxFrameBytes: 1024 });
  let runtime: ReturnType<typeof createRuntime> | undefined;
  try {
    writeFileSync(f.catalogue, JSON.stringify([{ ...descriptor, description: 'x'.repeat(4096) }]));
    const scope = f.adapter.scope('bounded');
    await expect(scope.snapshotTools()).rejects.toBeDefined();
    await scope.release();
    const store = await openSqliteStore({ dataRoot: join(f.root, 'data'), profile: 'local' });
    const model = createFixedModel([
      [
        { type: 'text_delta', text: 'ordinary reply' },
        { type: 'finish', reason: 'stop', usage: { inputTokens: 0, outputTokens: 0 } },
      ],
    ]);
    runtime = createRuntime({
      store,
      model,
      permissions: {
        async authorize() {
          return { allowed: true, revision: '1' };
        },
      },
    });
    const info = await store.getMetadata();
    await store.createWorkspace({
      expectedStoreId: info.storeId,
      id: 'w',
      rootUri: pathToFileURL(f.root).href,
      name: 'local',
    });
    await store.createSession({
      expectedStoreId: info.storeId,
      commandId: 'session',
      sessionId: 's',
      workspaceId: 'w',
      subjectId: 'owner',
      title: 'local',
    });
    await runtime.submitCommand({
      expectedStoreId: info.storeId,
      commandId: 'ordinary',
      sessionId: 's',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'hello' },
    });
    await runtime.waitForCommand('ordinary');
    expect((await runtime.getView('s')).runs[0]?.status).toBe('completed');
    expect(model.requests).toHaveLength(1);
  } finally {
    await runtime?.close();
    await f.close();
  }
});

test('shared STDIO tools retain per-session execution and permissions without idle command polling', async () => {
  const f = setup();
  let runtime: ReturnType<typeof createRuntime> | undefined;
  try {
    const scope = f.adapter.scope('runtime');
    const tools = await scope.snapshotTools();
    const tool = tools[0]!;
    const store = await openSqliteStore({ dataRoot: join(f.root, 'data'), profile: 'local' });
    const sessionIds = ['a', 'b'];
    const model = createFixedModel(
      sessionIds.flatMap<ModelEvent[]>((id) => [
        [
          {
            type: 'tool_call',
            id: `call-${id}`,
            name: tool.model!.name,
            arguments: JSON.stringify({ value: id }),
          },
          {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 0, outputTokens: 0 },
          },
        ],
        [
          {
            type: 'finish',
            reason: 'stop',
            usage: { inputTokens: 0, outputTokens: 0 },
          },
        ],
      ]),
    );
    const list = store.listAcceptedCommands.bind(store);
    let polls = 0;
    store.listAcceptedCommands = (...args) => {
      const [, limit, owner, purpose] = args;
      // Exclude job reports, recovery and the owner pump's batch reads.
      if (limit === 1 && !owner && !purpose) polls++;
      return list(...args);
    };
    let authorizations = 0;
    runtime = createRuntime({
      store,
      model,
      extensions: [defineExtension({ id: 'mcp.fixture', version: '1', apiMajor: 1, tools })],
      permissions: {
        async authorize() {
          authorizations++;
          return { allowed: true, revision: '1' };
        },
      },
    });
    const info = await store.getMetadata();
    await store.createWorkspace({
      expectedStoreId: info.storeId,
      id: 'w',
      rootUri: pathToFileURL(f.root).href,
      name: 'local',
    });
    for (const sessionId of sessionIds) {
      const identity = { expectedStoreId: info.storeId, sessionId, subjectId: 'owner' };
      const before = authorizations;
      await store.createSession({
        ...identity,
        commandId: `session-${sessionId}`,
        workspaceId: 'w',
        title: 'local',
      });
      const commandId = `run-${sessionId}`;
      await runtime.submitCommand({
        ...identity,
        commandId,
        request: { kind: 'run.start', content: 'explicit tool' },
      });
      await runtime.waitForCommand(commandId);
      const view = await runtime.getView(sessionId);
      expect(view.executions.filter((value) => value.kind === 'tool')).toMatchObject([
        {
          sessionId,
          status: 'succeeded',
          definitionId: tool.id,
          definitionVersion: tool.version,
          originCommandId: commandId,
        },
      ]);
      expect(view.executions.some((value) => value.kind === 'job')).toBeFalse();
      expect(authorizations).toBeGreaterThan(before);
      // The adapter scope remains open while the final empty poll releases this Session.
      await until(() => !runtime!.getLifecycleState().busy);
    }
    expect(polls).toBeGreaterThanOrEqual(sessionIds.length);
    const settled = polls;
    await Bun.sleep(550);
    expect(polls).toBe(settled);
    const wire = readFileSync(f.ledger, 'utf8').trim().split('\n');
    expect(wire.filter((line) => line === 'connect')).toHaveLength(1);
    expect(
      wire
        .filter((line) => line.startsWith('effect:'))
        .map((line) => JSON.parse(line.slice('effect:'.length)).arguments.value),
    ).toEqual(sessionIds);
    await scope.release();
  } finally {
    await runtime?.close();
    await f.close();
  }
});

test('MCP real HTTP initializes on demand, bounds bodies and retains unknown effect on lost result', async () => {
  let initializations = 0;
  let effects = 0;
  let lost = false;
  let large = false;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      expect(request.headers.get('authorization')).toBe('Bearer private-fixture');
      if (request.method === 'GET' || request.method === 'DELETE')
        return new Response(null, { status: 405 });
      const rpc = (await request.json()) as { id?: string | number; method: string };
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      let result: unknown;
      if (rpc.method === 'server/discover') {
        initializations++;
        result = {
          supportedVersions: ['2026-07-28'],
          serverInfo: { name: 'http-fixture', version: '1' },
          capabilities: { tools: {} },
        };
      } else if (rpc.method === 'tools/list')
        result = { tools: [{ ...descriptor, description: large ? 'x'.repeat(4096) : 'remote' }] };
      else {
        effects++;
        if (lost) return new Response(null, { status: 500 });
        result = {
          content: [{ type: 'text', text: 'remote result' }],
          structuredContent: { version: 'old' },
        };
      }
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...(result as object) },
      });
    },
  });
  const adapter = createMcpAdapter({
    id: 'http',
    transport: {
      type: 'http',
      url: server.url.href,
      headers: { Authorization: 'Bearer private-fixture' },
    },
    limits: { maxFrameBytes: 2048 },
  });
  try {
    const scope = adapter.scope('s');
    expect(initializations).toBe(0);
    const tool = (await scope.snapshotTools())[0]!;
    expect(initializations).toBe(1);
    expect((await tool.execute({ value: 'first' }, context())).outcome).toBe('succeeded');
    lost = true;
    expect((await tool.execute({ value: 'lost' }, context())).outcome).toBe('outcome_unknown');
    expect(effects).toBe(2);
    large = true;
    await expect(scope.snapshotTools()).rejects.toBeDefined();
    await scope.release();
  } finally {
    await adapter.close();
    server.stop(true);
  }
});

test('MCP bounds pending requests and catalogue pagination; disconnect cannot invent remote stop', async () => {
  const f = setup(true, { maxInFlight: 1, maxItems: 1 });
  try {
    const scope = f.adapter.scope('bounded');
    const tool = (await scope.snapshotTools())[0]!;
    writeFileSync(f.catalogue, JSON.stringify([descriptor, { ...descriptor, name: 'second' }]));
    await expect(scope.snapshotTools()).rejects.toMatchObject({ code: 'mcp_catalogue_limit' });
    writeFileSync(f.catalogue, JSON.stringify({ tools: [], nextCursor: 'repeated' }));
    await expect(scope.snapshotTools()).rejects.toMatchObject({ code: 'mcp_cursor_repeated' });
    const call = tool.execute({ value: 'disconnect' }, context());
    await until(() => readFileSync(f.ledger, 'utf8').includes('effect:'));
    const queued = scope.listPrompts().catch((error) => error);
    await Bun.sleep(10);
    await f.adapter.close();
    expect(await queued).toMatchObject({ code: 'mcp_adapter_closed' });
    expect(await call).toMatchObject({
      outcome: 'outcome_unknown',
      details: { remoteStopConfirmed: false },
    });
    expect(
      readFileSync(f.ledger, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('effect:')),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('MCP queues excess calls, cancels a waiter before dispatch and releases capacity in order', async () => {
  const f = setup(true, { maxInFlight: 1 });
  try {
    const scope = f.adapter.scope('queued');
    const tool = (await scope.snapshotTools())[0]!;
    const first = tool.execute({ value: 'first' }, context());
    await until(() => readFileSync(f.ledger, 'utf8').includes('effect:'));
    const stop = new AbortController();
    const cancelled = tool.execute({ value: 'cancelled' }, context(stop.signal));
    const second = tool.execute({ value: 'second' }, context());
    const other = f.adapter.scope('other');
    const pending = other.listPrompts();
    await Bun.sleep(15);
    stop.abort();
    await other.release();
    await expect(pending).rejects.toMatchObject({ code: 'mcp_scope_released' });
    expect(await cancelled).toMatchObject({ outcome: 'cancelled' });
    expect(readFileSync(f.ledger, 'utf8')).not.toContain('second');
    writeFileSync(f.gate, 'release');
    expect((await first).outcome).toBe('succeeded');
    expect((await second).outcome).toBe('succeeded');
    const ledger = readFileSync(f.ledger, 'utf8');
    expect(ledger).not.toContain('cancelled');
    expect(ledger.match(/effect:/g)).toHaveLength(2);
    await scope.release();
  } finally {
    await f.close();
  }
});

test('a queued consumer loses authorization without cancelling a peer sharing its slot', async () => {
  const f = setup(true, { maxInFlight: 1 });
  try {
    const scope = f.adapter.scope('shared');
    const [tool] = await scope.snapshotTools();
    const first = tool!.execute({ value: 'first' }, context());
    await until(() => readFileSync(f.ledger, 'utf8').includes('effect:'));
    let revoked = false;
    const checks: unknown[] = [];
    const pending = tool!.execute(
      { value: 'revoked' },
      {
        ...context(),
        async verifyDispatch(args) {
          checks.push(args);
          if (revoked) throw new Error('permission_grant_changed');
        },
      },
    );
    const peer = tool!.execute(
      { value: 'peer' },
      {
        ...context(),
        async verifyDispatch(args) {
          checks.push(args);
        },
      },
    );
    await Bun.sleep(15);
    expect(checks).toEqual([]);
    revoked = true;
    writeFileSync(f.gate, 'release');
    expect((await first).outcome).toBe('succeeded');
    expect(await pending).toMatchObject({
      outcome: 'failed',
      details: { adapterAttempted: false },
    });
    expect((await peer).outcome).toBe('succeeded');
    expect(checks).toEqual([{ value: 'revoked' }, { value: 'peer' }]);
    const ledger = readFileSync(f.ledger, 'utf8');
    expect(ledger).not.toContain('revoked');
    expect(ledger.match(/effect:/g)).toHaveLength(2);
    await scope.release();
  } finally {
    await f.close();
  }
});

test('MCP disconnect settles queued calls while host admission still holds the slot', async () => {
  const [client, server] = InMemoryTransport.createLinkedPair();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let wireCalls = 0;
  server.onmessage = (message) => {
    if (!('method' in message) || !('id' in message)) return;
    let result: Record<string, unknown>;
    if (message.method === 'server/discover') {
      result = {
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} },
        serverInfo: { name: 'local', version: '1' },
      };
    } else if (message.method === 'tools/list') {
      result = { tools: [descriptor] };
    } else {
      wireCalls++;
      result = { content: [] };
    }
    void server.send({
      jsonrpc: '2.0',
      id: message.id!,
      result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...(result as object) },
    });
  };
  await server.start();
  const adapter = createMcpAdapter({
    id: 'fixture',
    transport: { type: 'http', url: 'http://protocol-only.invalid/mcp' },
    createTransport: async () => client,
    limits: { maxInFlight: 1 },
    async admitToolCall() {
      entered.resolve();
      await release.promise;
    },
  });
  try {
    const scope = adapter.scope('disconnect');
    const [tool] = await scope.snapshotTools();
    const first = tool!.execute({ value: 'first' }, context());
    await entered.promise;
    const pending = tool!.execute({ value: 'pending' }, context());
    await Bun.sleep(0);
    await server.close();
    expect(await Promise.race([pending, Bun.sleep(500).then(() => 'still waiting')])).toMatchObject(
      {
        outcome: 'failed',
        content: 'mcp_catalogue_stale',
        details: { adapterAttempted: false },
      },
    );
    release.resolve();
    expect(await first).toMatchObject({ outcome: 'failed', content: 'mcp_catalogue_stale' });
    expect(wireCalls).toBe(0);
    await scope.release();
  } finally {
    release.resolve();
    await adapter.close();
  }
});

test('MCP pure catalogue reads never connect; invalidation during host admission prevents the old RPC', async () => {
  let reached!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bindings: Parameters<
    NonNullable<Parameters<typeof createMcpAdapter>[0]['admitToolCall']>
  >[0][] = [];
  const f = setup(false, undefined, async (binding) => {
    bindings.push(binding);
    if (bindings.length === 1) {
      reached();
      await gate;
    }
  });
  try {
    const a = f.adapter.scope('a');
    const b = f.adapter.scope('b');
    for (let i = 0; i < 8; i++) {
      expect(a.getCachedTools()).toEqual([]);
      expect(f.adapter.getCatalogue()).toMatchObject({ available: false, definitions: [] });
    }
    expect(existsSync(f.ledger)).toBe(false);
    const old = (await a.snapshotTools())[0]!;
    const before = readFileSync(f.ledger, 'utf8');
    const oldCatalogue = f.adapter.getCatalogue();
    expect(b.getCachedTools()[0]?.version).toBe(old.version);
    expect(a.getCachedTools()[0]).toBe(old);
    expect(readFileSync(f.ledger, 'utf8')).toBe(before);
    const pending = old.execute({ value: 'old-intent' }, context());
    await entered;
    expect(Object.isFrozen(bindings[0])).toBe(true);
    expect(bindings[0]).toEqual({
      serverId: 'fixture',
      scopeId: 'a',
      configDigest: oldCatalogue.configDigest,
      catalogueGeneration: oldCatalogue.generation,
      definitionId: old.id,
      definitionVersion: old.version,
    });
    f.adapter.invalidateCatalogue();
    expect(b.getCachedTools()).toEqual([]);
    expect(f.adapter.getCatalogue().available).toBe(false);
    writeFileSync(f.catalogue, JSON.stringify([{ ...descriptor, description: 'New descriptor' }]));
    const fresh = (await b.snapshotTools())[0]!;
    expect(fresh.version).not.toBe(old.version);
    expect(f.adapter.getCatalogue().generation).toBeGreaterThan(oldCatalogue.generation);
    release();
    expect(await pending).toMatchObject({
      outcome: 'failed',
      content: 'mcp_catalogue_stale',
      details: { adapterAttempted: false },
    });
    expect(readFileSync(f.ledger, 'utf8').includes('effect:')).toBe(false);
    expect((await fresh.execute({ value: 'new-intent' }, context())).outcome).toBe('succeeded');
    expect(bindings[1]?.definitionVersion).toBe(fresh.version);
    await a.release();
    expect((await fresh.execute({ value: 'other-scope' }, context())).outcome).toBe('succeeded');
    expect(readFileSync(f.ledger, 'utf8').split('effect:')).toHaveLength(3);
    await b.release();
    expect(f.adapter.getCatalogue().available).toBe(false);
  } finally {
    release();
    await f.close();
  }
}, 10000);

test('MCP host admission rejection is local and sanitized; abort during admission sends no RPC', async () => {
  let reached!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let deny = true;
  const f = setup(false, undefined, async () => {
    if (deny) throw new Error('secret-host-error-must-not-leak');
    reached();
    await gate;
  });
  try {
    const scope = f.adapter.scope('admission');
    const tool = (await scope.snapshotTools())[0]!;
    const generation = f.adapter.getCatalogue().generation;
    expect((await scope.snapshotTools())[0]).toBe(tool);
    expect(f.adapter.getCatalogue().generation).toBe(generation);
    const rejected = await tool.execute({ value: 'denied' }, context());
    expect(rejected).toMatchObject({
      outcome: 'failed',
      content: 'mcp_admission_rejected',
      details: { adapterAttempted: false },
    });
    expect(JSON.stringify(rejected)).not.toContain('secret-host-error');
    deny = false;
    const controller = new AbortController();
    const pending = tool.execute({ value: 'cancelled' }, context(controller.signal));
    await entered;
    controller.abort();
    release();
    expect(await pending).toMatchObject({
      outcome: 'cancelled',
      content: 'mcp_cancelled_before_call',
      details: { adapterAttempted: false },
    });
    expect(readFileSync(f.ledger, 'utf8').includes('effect:')).toBe(false);
    await scope.release();
  } finally {
    release();
    await f.close();
  }
}, 10000);

test('admission waits retain a single original schema-valid bounded argument snapshot on actual RPC', async () => {
  let entered!: () => void;
  let release!: () => void;
  const admission = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = setup(false, { maxFrameBytes: 4096 }, async () => {
    entered();
    await gate;
  });
  try {
    const scope = f.adapter.scope('argument-snapshot');
    const tool = (await scope.snapshotTools())[0]!;
    const input = { value: 'original', nested: { note: 'captured' } };
    const pending = tool.execute(input, context());
    await admission;
    (input as Record<string, unknown>).value = 42;
    input.nested.note = 'x'.repeat(8192);
    release();
    expect((await pending).outcome).toBe('succeeded');
    const wire = readFileSync(f.ledger, 'utf8')
      .split('\n')
      .find((line) => line.startsWith('effect:'))!;
    expect(JSON.parse(wire.slice('effect:'.length))).toEqual({
      _meta: expect.objectContaining({ 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }),
      name: descriptor.name,
      arguments: { value: 'original', nested: { note: 'captured' } },
    });
    expect(tool.inputSchema).toEqual(descriptor.inputSchema);
    expect(Object.isFrozen(tool.inputSchema)).toBe(true);
    expect((input as Record<string, unknown>).value).toBe(42);
    expect(input.nested.note.length).toBe(8192);
    expect(await tool.execute({ value: 1 }, context())).toMatchObject({
      outcome: 'failed',
      content: 'mcp_arguments_invalid',
    });
    expect(await tool.execute({ value: 'x'.repeat(8192) }, context())).toMatchObject({
      outcome: 'failed',
      content: 'mcp_payload_limit',
      details: { adapterAttempted: false },
    });
    expect(
      readFileSync(f.ledger, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('effect:')),
    ).toHaveLength(1);
    await scope.release();
  } finally {
    release();
    await f.close();
  }
}, 10000);

test('shared catalogue honors list_changed and the shortest page TTL only on access', async () => {
  const [client, server] = InMemoryTransport.createLinkedPair();
  let subscription: string | number | undefined;
  let lists = 0,
    calls = 0;
  let ttl = 60000;
  let fail = false;
  let hold = false;
  let listed = Promise.withResolvers<void>();
  let resume = Promise.withResolvers<void>();
  let description = 'first';
  const subscriptionKey = 'io.modelcontextprotocol/subscriptionId';
  server.onmessage = async (message) => {
    if (!('method' in message) || !('id' in message)) return;
    let result: Record<string, unknown>;
    if (message.method === 'server/discover') {
      result = {
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'fixture', version: '1' },
      };
    } else if (message.method === 'subscriptions/listen') {
      subscription = message.id!;
      void server.send({
        jsonrpc: '2.0',
        method: 'notifications/subscriptions/acknowledged',
        params: {
          _meta: { [subscriptionKey]: subscription },
          notifications: { toolsListChanged: true },
        },
      });
      return;
    } else if (message.method === 'tools/list') {
      lists++;
      if (hold) {
        listed.resolve();
        await resume.promise;
      }
      if (fail) {
        void server.send({
          jsonrpc: '2.0',
          id: message.id!,
          error: { code: -32603, message: 'unavailable' },
        });
        return;
      }
      result = message.params?.cursor
        ? { tools: [], ttlMs: ttl }
        : { tools: [{ ...descriptor, description }], nextCursor: 'next' };
    } else {
      calls++;
      result = { content: [], structuredContent: { version: 'old' } };
    }
    void server.send({
      jsonrpc: '2.0',
      id: message.id!,
      result: { resultType: 'complete', ttlMs: 60000, cacheScope: 'private', ...result },
    });
  };
  await server.start();
  const adapter = createMcpAdapter({
    id: 'fixture',
    shared: true,
    transport: { type: 'http', url: 'http://protocol-only.invalid/mcp' },
    createTransport: async () => client,
  });
  try {
    const scope = adapter.scope('manager');
    await expect(scope.currentTools()).rejects.toMatchObject({ code: 'mcp_catalogue_stale' });
    const [old] = await scope.snapshotTools();
    expect(subscription).toBeDefined();
    const originalDefinitions = adapter.getCatalogue().definitions;
    expect(Object.isFrozen(originalDefinitions)).toBeTrue();
    expect(adapter.getCatalogue().definitions).toBe(originalDefinitions);
    expect((await scope.currentTools())[0]).toBe(old);
    expect(lists).toBe(2);
    await server.send({
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: { _meta: { [subscriptionKey]: subscription! } },
    });
    await until(() => !adapter.getCatalogue().available);
    expect(adapter.isConnected()).toBe(true);
    expect(scope.getCachedTools()).toHaveLength(0);
    expect(lists).toBe(2);
    description = 'second';
    ttl = 0;
    const [a, b] = await Promise.all([scope.currentTools(), scope.currentTools()]);
    expect(a[0]).toBe(b[0]);
    expect(a[0]!.description).toContain('second');
    expect(lists).toBe(4);
    expect((await old!.execute({ value: 'stale' }, context())).outcome).toBe('failed');
    expect(calls).toBe(0);
    expect(lists).toBe(4);
    expect((await a[0]!.execute({ value: 'ok' }, context())).outcome).toBe('succeeded');
    expect(calls).toBe(1);
    expect(lists).toBe(6);
    description = 'third';
    expect((await a[0]!.execute({ value: 'changed' }, context())).outcome).toBe('failed');
    expect(calls).toBe(1);
    expect(lists).toBe(8);
    const [changed] = scope.getCachedTools();
    expect(changed!.description).toContain('third');
    fail = true;
    expect((await changed!.execute({ value: 'failed' }, context())).outcome).toBe('failed');
    expect(calls).toBe(1);
    expect(adapter.getCatalogue().available).toBe(false);
    fail = false;
    const [recovered] = await scope.currentTools();
    expect(recovered!.description).toContain('third');
    expect(calls).toBe(1);
    hold = true;
    const stop = new AbortController();
    const waiting = recovered!.execute({ value: 'cancel' }, context(stop.signal));
    await listed.promise;
    const peer = scope.currentTools();
    stop.abort();
    expect((await waiting).outcome).toBe('cancelled');
    resume.resolve();
    expect((await peer)[0]).toBe(recovered);
    expect(calls).toBe(1);
    const send = client.send.bind(client);
    client.send = async (message, options) => {
      if ('method' in message && message.method === 'tools/call')
        throw new McpCredentialUnavailableBeforeRequest();
      return send(message, options);
    };
    expect(await recovered!.execute({ value: 'credential-rotated' }, context())).toMatchObject({
      outcome: 'failed',
      content: 'mcp_http_credential_unavailable',
      details: { adapterAttempted: false },
    });
    expect(calls).toBe(1);
    client.send = send;
    const lifecycle = createMcpLifecycle({ servers: [] });
    try {
      const search = async () => {
        const step = await lifecycle.readStepCapabilities({
          command: { originStoreId: 'store' },
          run: { id: 'run' },
          session: { id: 'session' },
          selectedServerIds: ['fixture'],
          selectedSources: new Map([
            [
              'fixture',
              {
                configDigest: adapter.getCatalogue().configDigest,
                rawEntryDigest: 'fixture',
              },
            ],
          ]),
          profileApps: [
            {
              identity: 'resident',
              serverId: 'fixture',
              label: 'Fixture',
              scope,
              adapter,
              assertFresh() {},
              sourceAuthorized: true,
            },
          ],
        });
        const tool = step.extensions
          .flatMap((e) => e.tools ?? [])
          .find((t) => t.id === 'mcp.tools.search');
        expect(tool).toBeDefined();
        return (serverId: string) =>
          tool!.execute({ serverId }, {
            ...context(),
            sessionId: 'session',
            runId: 'run',
            executionId: 'search',
            getExecution: async () => ({
              kind: 'tool',
              originStoreId: 'store',
              sessionId: 'session',
              runId: 'run',
              definitionVersion: '1',
              definitionId: 'mcp.tools.search',
            }),
          } as unknown as ToolContext);
      };
      const baseline = lists;
      const query = await search();
      description = 'updated-on-search';
      await query('unrelated');
      expect(lists).toBe(baseline);
      listed = Promise.withResolvers<void>();
      resume = Promise.withResolvers<void>();
      const result = query('fixture');
      await listed.promise;
      // The old step remains frozen while tools/list is deliberately blocked.
      expect((await result).content).toContain('third');
      const peers = await Promise.all(Array.from({ length: 12 }, () => query('fixture')));
      expect(peers.every((peer) => peer.content.includes('third'))).toBeTrue();
      expect(lists).toBe(baseline + 1);
      resume.resolve();
      await until(() => scope.getCachedTools()[0]?.description.includes(description) === true);
      expect(lists).toBe(baseline + 2);
      expect((await recovered!.execute({ value: 'old' }, context())).outcome).toBe('failed');
      adapter.invalidateCatalogue();
      // An obsolete step cannot refresh the next generation of the catalogue.
      expect((await query('fixture')).outcome).toBe('failed');
      expect(lists).toBe(baseline + 2);
      const invalidated = await search();
      expect(lists).toBe(baseline + 2);
      description = 'republished';
      expect((await invalidated('fixture')).content).not.toContain('updated-on-search');
      await until(() => scope.getCachedTools()[0]?.description.includes(description) === true);
      expect(lists).toBe(baseline + 4);
      expect(adapter.getCatalogue().definitions).not.toBe(originalDefinitions);
      ttl = 500;
      const [forced, peer] = await Promise.all([
        scope.currentTools(undefined, true),
        scope.currentTools(),
      ]);
      expect(lists).toBe(baseline + 6);
      expect(forced[0]).toBe(peer[0]);
      const admission = await forced[0]!.execute(
        { value: 'waiting' },
        {
          ...context(),
          async verifyDispatch() {
            await Bun.sleep(520);
          },
        },
      );
      expect(admission).toMatchObject({
        outcome: 'failed',
        content: 'mcp_catalogue_stale',
        details: { adapterAttempted: false },
      });
      expect(lists).toBe(baseline + 6);
      expect(calls).toBe(1);
      listed = Promise.withResolvers<void>();
      resume = Promise.withResolvers<void>();
      const pendingPage = scope.currentTools();
      await listed.promise;
      adapter.invalidateCatalogue();
      resume.resolve();
      await expect(pendingPage).rejects.toMatchObject({ code: 'mcp_catalogue_stale' });
      expect(lists).toBe(baseline + 7);
    } finally {
      await lifecycle.close();
    }
  } finally {
    await adapter.close();
    await server.close();
  }
});
