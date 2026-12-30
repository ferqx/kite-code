import { expect, test } from 'bun:test';
import type { ArtifactWriter, PublicExecution, ToolContext } from '../../../src/extensions';
import {
  deliverMcpResult,
  deliverMcpToolResult,
  mcpResultReadTool,
} from '../../../src/mcp/result-delivery';
import {
  boundedMcpHistory,
  isMcpResultDefinition,
  mcpInlineResultBytes,
} from '../../../src/mcp-result-presentation';
import { toolImages } from '../../../src/tool-images';

function fixture() {
  const data = new Map<string, Uint8Array>();
  const writer = (executionId: string): ArtifactWriter => ({
    async publish(value) {
      const id = `${executionId}-${value.key}`;
      data.set(id, value.content);
      return {
        id,
        mediaType: value.mediaType,
        size: String(value.content.length),
        scope: { kind: 'execution', id: executionId },
      };
    },
    async read(ref) {
      return data.get(ref.id)!;
    },
  });
  return { data, writer };
}
const toolId = `mcp.fixture.${'a'.repeat(32)}`;

test('740k base64 image is one byte-exact artifact and native image not JSON text or details', async () => {
  const { data, writer } = fixture();
  const png = Buffer.alloc(554433, 9);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  png.set([73, 72, 68, 82], 12);
  const encoded = png.toString('base64');
  expect(encoded.length).toBe(739244);
  const result = await deliverMcpToolResult(
    { content: [{ type: 'image', mimeType: 'image/png', data: encoded }] },
    { executionId: 'origin', artifacts: writer('origin') },
    'succeeded',
  );
  expect(result.outcome).toBe('succeeded');
  expect(result.content.length).toBeLessThan(400);
  expect(JSON.stringify(result).length).toBeLessThan(1500);
  expect(JSON.stringify(result)).not.toContain(encoded);
  expect(result.modelContent).toBeUndefined();
  expect(result.artifactRefs).toHaveLength(1);
  expect(result.modelImages).toEqual(result.artifactRefs);
  expect(data.get(result.modelImages![0]!.id)).toEqual(png);
  expect(toolImages(result.modelImages, 'origin', { id: toolId, version: 'hash' })).toEqual(
    result.modelImages!,
  );
  expect(boundedMcpHistory(encoded).length).toBeLessThan(300);
});

test('one million characters, structured/error result is scoped, bounded and readable across pages without remote retry', async () => {
  const { data, writer } = fixture();
  const raw = {
    content: [{ type: 'text', text: 'x'.repeat(1_000_000) }],
    structuredContent: { code: 'remote failure' },
    isError: true,
  };
  const result = await deliverMcpToolResult(
    raw,
    { executionId: 'origin', artifacts: writer('origin') },
    'failed',
  );
  expect(result.outcome).toBe('failed');
  expect(result.content).toContain('read_mcp_result');
  expect(JSON.stringify(result).length).toBeLessThan(2000);
  const ref = result.artifactRefs![0]!;
  const original = {
    id: 'origin',
    sessionId: 's',
    originStoreId: 'store',
    definitionId: toolId,
    extensionId: 'builtin.mcp.remote.fixture',
    status: 'failed',
    kind: 'tool',
    authorization: { dispatched: true },
    result,
  } as unknown as PublicExecution;
  const own = { id: 'reader', sessionId: 's', originStoreId: 'store' } as PublicExecution;
  const context = {
    sessionId: 's',
    executionId: 'reader',
    artifacts: writer('reader'),
    getExecution: async (id: string) => (id === 'origin' ? original : own),
  } as ToolContext;
  const page = await mcpResultReadTool.execute(
    { executionId: 'origin', artifactId: ref.id, offset: 0 },
    context,
  );
  expect(page.outcome).toBe('succeeded');
  expect(page.content).toContain('remote call was attempted');
  expect(page.content.length).toBeLessThan(5000);
  expect(page.details).toEqual({ nextOffset: 3072, eof: false });
  expect(new TextDecoder().decode(data.get(ref.id))).toContain('x'.repeat(1_000_000));
  expect(
    (await mcpResultReadTool.execute({ executionId: 'origin', artifactId: 'other' }, context))
      .outcome,
  ).toBe('failed');
  original.sessionId = 'foreign';
  expect(
    (await mcpResultReadTool.execute({ executionId: 'origin', artifactId: ref.id }, context))
      .outcome,
  ).toBe('failed');
});

test('prompt and resource images use original order with count limit and async results retain references', async () => {
  const { writer } = fixture();
  const jpeg = Buffer.from([255, 216, 255, 1, 2, 3, 255, 217]);
  const raw = {
    messages: Array.from({ length: 5 }, (_, i) => ({
      role: 'assistant',
      content: {
        type: 'image',
        mimeType: 'image/jpeg',
        data: Buffer.concat([jpeg, Buffer.from([i])]).toString('base64'),
      },
    })),
  };
  const result = await deliverMcpResult(
    raw,
    { executionId: 'prompt', artifacts: writer('prompt') },
    JSON.stringify,
  );
  expect(result.modelImages).toHaveLength(4);
  expect(result.artifactRefs).toHaveLength(5);
  expect(result.modelImages?.map((ref) => ref.id)).toEqual([
    'prompt-mcp-image-0',
    'prompt-mcp-image-1',
    'prompt-mcp-image-2',
    'prompt-mcp-image-3',
  ]);
  expect(result.content).toContain('prompt-mcp-image-4');
  expect(toolImages(result.modelImages, 'prompt', { id: 'mcp.prompts.get', version: '1' })).toEqual(
    result.modelImages!,
  );
  const asyncResult = await deliverMcpToolResult(
    { content: [{ type: 'image', mimeType: 'image/jpeg', data: jpeg.toString('base64') }] },
    { executionId: 'job', artifacts: writer('job') },
    'succeeded',
    false,
  );
  expect(asyncResult.modelImages).toBeUndefined();
  expect(asyncResult.artifactRefs).toHaveLength(1);
  expect(asyncResult.content).toContain('job-mcp-image-0');
});

test('cold new request omits legacy inline MCP image without rewriting original terminal result or replaying remote call', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { createFixedModel } = await import('@kite-ai/ai');
  const { openSqliteStore } = await import('../../../src/sqlite');
  const { createRuntime } = await import('../../../src/runtime');
  const { defineExtension } = await import('../../../src/extensions');
  const root = mkdtempSync(join(tmpdir(), 'kite-legacy-mcp-result-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
  const original = JSON.stringify([
    { type: 'image', mimeType: 'image/png', data: 'A'.repeat(739244) },
  ]);
  let calls = 0;
  const legacy = defineExtension({
    id: 'fixture.legacy-mcp',
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: toolId,
        version: 'old',
        description: 'Legacy MCP adapter result fixture',
        model: { name: 'legacy_mcp_fixture' },
        inputSchema: { type: 'object', additionalProperties: false, properties: {} },
        async execute() {
          calls++;
          return {
            outcome: 'succeeded',
            content: original,
            details: { content: JSON.parse(original) },
          };
        },
      },
    ],
  });
  const finish = {
    type: 'finish' as const,
    reason: 'stop' as const,
    usage: { inputTokens: 10, outputTokens: 5 },
  };
  const initial = createFixedModel([
    [
      { type: 'tool_call', id: 'old-call', name: 'legacy_mcp_fixture', arguments: '{}' },
      { ...finish, reason: 'tool_calls' },
    ],
    [finish],
  ]);
  const permissions = { authorize: async () => ({ allowed: true, revision: 'fixture' }) };
  let store = await openSqliteStore(profile);
  let runtime = createRuntime({ store, model: initial, extensions: [legacy], permissions });
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    const identity = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'session',
      workspaceId: 'w',
      title: 'fixture',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'initial',
      request: { kind: 'run.start', content: 'Legacy test' },
    });
    await runtime.waitForCommand('initial');
    const old = (await store.listExecutions('s')).find((e) => e.definitionId === toolId)!;
    expect((old.result as { content: string }).content).toEqual(original);
    const receipt = JSON.stringify(old.result);
    expect(calls).toBe(1);
    await runtime.close();
    store = await openSqliteStore(profile);
    const recent = createFixedModel([[finish]]);
    runtime = createRuntime({ store, model: recent, extensions: [legacy], permissions });
    await runtime.submitCommand({
      ...identity,
      commandId: 'next',
      request: { kind: 'run.start', content: 'New task' },
    });
    await runtime.waitForCommand('next');
    expect(recent.requests.length).toBe(1);
    expect(JSON.stringify(recent.requests[0]!.messages)).not.toContain('A'.repeat(1000));
    expect(JSON.stringify(recent.requests[0]!.messages)).toContain(
      'oversized historical MCP result',
    );
    expect(JSON.stringify((await store.getExecution(old.id))!.result)).toEqual(receipt);
    expect(calls).toBe(1);
  } finally {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('20 original MCP screenshots remain scoped, and newest visual history is bounded before artifact reads', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { createFixedModel } = await import('@kite-ai/ai');
  const { openSqliteStore } = await import('../../../src/sqlite');
  const { createRuntime } = await import('../../../src/runtime');
  const { defineExtension } = await import('../../../src/extensions');
  const { createArtifactStore } = await import('../../../src/artifacts');
  // Real 1px PNG with a valid large tEXt ancillary chunk before IEND.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=',
    'base64',
  );
  const body = Buffer.concat([Buffer.from('tEXtComment\0'), Buffer.alloc(950000, 65)]);
  let crc = 0xffffffff;
  for (const b of body) {
    crc ^= b;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const len = Buffer.alloc(4),
    sum = Buffer.alloc(4);
  len.writeUInt32BE(body.length - 4);
  sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  const image = Buffer.concat([png.subarray(0, -12), len, body, sum, png.subarray(-12)]);
  const encoded = image.toString('base64');
  const root = mkdtempSync(join(tmpdir(), 'kite-mcp-visual-budget-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store });
  let reads = 0,
    calls = 0;
  const wrapped = {
    ...artifacts,
    async readReference(input: Parameters<NonNullable<typeof artifacts.readReference>>[0]) {
      if (input.reference.mediaType === 'image/png') reads++;
      return artifacts.readReference(input);
    },
  };
  const model = createFixedModel([
    [
      ...Array.from({ length: 20 }, (_, i) => ({
        type: 'tool_call' as const,
        id: `capture-${i}`,
        name: 'mcp_capture_fixture',
        arguments: '{}',
      })),
      { type: 'finish', reason: 'tool_calls', usage: { inputTokens: 0, outputTokens: 0 } },
    ],
    [{ type: 'finish', reason: 'stop', usage: { inputTokens: 0, outputTokens: 0 } }],
  ]);
  const runtime = createRuntime({
    store,
    artifacts: wrapped,
    model,
    permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
    extensions: [
      defineExtension({
        id: 'fixture.mcp',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: toolId,
            version: 'test',
            description: 'Screenshot fixture',
            model: { name: 'mcp_capture_fixture' },
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            async execute(_input, context) {
              calls++;
              return deliverMcpToolResult(
                { content: [{ type: 'image', mimeType: 'image/png', data: encoded }] },
                context,
                'succeeded',
              );
            },
          },
        ],
      }),
    ],
  });
  try {
    const expectedStoreId = (await store.getMetadata()).storeId,
      identity = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'session',
      workspaceId: 'w',
      title: 'fixture',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'run',
      request: { kind: 'run.start', content: 'Read screenshots' },
    });
    await runtime.waitForCommand('run', { timeoutMs: 30000 });
    expect(calls).toBe(20);
    const executions = (await store.listExecutions('s')).filter((e) => e.definitionId === toolId);
    expect(executions.length).toBe(20);
    expect(executions.every((e) => e.status === 'succeeded')).toBe(true);
    const request = model.requests[1]!;
    const visuals = request.messages.filter((m) => m.images?.length);
    expect(visuals.length).toBe(Math.floor((16 * 1024 * 1024) / image.length));
    expect(visuals.at(-1)?.toolCallId).toBe('capture-19');
    expect(visuals[0]?.images?.[0]?.data).toBe(encoded);
    expect(
      request.messages.filter((m) => m.content.includes('MCP visual history delivery budget'))
        .length,
    ).toBe(20 - visuals.length);
    expect(reads).toBe(visuals.length);
  } finally {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

test('inline image indices are refused without remote RPC', async () => {
  const { writer } = fixture();
  const image = Buffer.from([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0, 0, 0, 59]);
  const base64 = image.toString('base64');
  const legacy = {
    outcome: 'succeeded',
    content: JSON.stringify([{ type: 'image', mimeType: 'image/gif', data: base64 }]),
  };
  const original = {
    id: 'old',
    sessionId: 's',
    originStoreId: 'store',
    kind: 'tool',
    definitionId: toolId,
    definitionVersion: 'legacy',
    extensionId: 'builtin.mcp.remote.fixture',
    status: 'succeeded',
    authorization: { dispatched: true },
    result: legacy,
  } as unknown as PublicExecution;
  const own = {
    id: 'reader',
    sessionId: 's',
    originStoreId: 'store',
    kind: 'tool',
    definitionId: 'mcp.result.read',
    extensionId: 'builtin.mcp',
    status: 'succeeded',
    authorization: { dispatched: true },
  } as PublicExecution;
  const context = {
    sessionId: 's',
    executionId: 'reader',
    artifacts: writer('reader'),
    getExecution: async (id: string) => (id === 'old' ? original : own),
  } as ToolContext;
  const inspected = await mcpResultReadTool.execute({ executionId: 'old', imageIndex: 0 }, context);
  expect(inspected.outcome).toBe('failed');
  expect(inspected.modelImages).toBeUndefined();
  const wrong = { ...original, extensionId: 'plugin.other' };
  expect(
    (
      await mcpResultReadTool.execute(
        { executionId: 'old', imageIndex: 0 },
        { ...context, getExecution: async (id: string) => (id === 'old' ? wrong : own) },
      )
    ).outcome,
  ).toBe('failed');
});

test('old resource and prompt envelopes are rejected without publication', async () => {
  const { writer } = fixture();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=',
    'base64',
  );
  const encoded = image.toString('base64');
  const gif = Buffer.from([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0, 0, 0, 59]);
  const resource = {
    source: 'external_mcp_data',
    binding: { serverId: 'fixture' },
    request: { uri: 'fixture://image' },
    result: {
      contents: [
        {
          uri: 'fixture://image',
          mimeType: 'text/plain',
          text: `complete text marker ${'x'.repeat(9000)}`,
        },
        { uri: 'fixture://image', mimeType: 'image/png', blob: encoded },
      ],
    },
  };
  const prompt = {
    source: 'external_mcp_data',
    binding: { serverId: 'fixture' },
    request: { name: 'legacy-prompt' },
    result: {
      messages: [
        {
          role: 'user',
          content: { type: 'text', text: `complete text marker ${'x'.repeat(9000)}` },
        },
        {
          role: 'assistant',
          content: { type: 'image', mimeType: 'image/gif', data: gif.toString('base64') },
        },
      ],
    },
  };
  const records = new Map<string, PublicExecution>();
  const reader = {
    id: 'reader',
    sessionId: 's',
    originStoreId: 'store',
    kind: 'tool',
    definitionId: 'mcp.result.read',
  } as unknown as PublicExecution;
  const context = {
    sessionId: 's',
    executionId: 'reader',
    artifacts: writer('reader'),
    getExecution: async (id: string) => records.get(id) ?? (id === 'reader' ? reader : undefined),
  } as ToolContext;
  async function legacy(id: string, definitionId: string, body: Uint8Array) {
    const ref = await writer(id).publish({
      key: 'old-body',
      content: body,
      mediaType: 'application/json; charset=utf-8',
    });
    const record = {
      id,
      sessionId: 's',
      originStoreId: 'store',
      kind: 'tool',
      definitionId,
      extensionId: 'builtin.mcp',
      status: 'succeeded',
      authorization: { dispatched: true },
      result: {
        outcome: 'succeeded',
        content: 'Complete external MCP data in the original scoped artifact.',
        artifactRefs: [ref],
        modelContent: { kind: 'artifact', reference: ref, encoding: 'utf-8' },
      },
    } as unknown as PublicExecution;
    records.set(id, record);
    return { record, ref };
  }
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  for (const [id, definitionId, envelope] of [
    ['resource', 'mcp.resources.read', resource],
    ['prompt', 'builtin.mcp/mcp.prompts.get', prompt],
  ] as const) {
    const { record, ref } = await legacy(id, definitionId, bytes(envelope));
    const original = JSON.stringify(record.result);
    for (const options of [{ imageIndex: 1 }, { offset: 0 }, { artifactId: ref.id }] as Record<
      string,
      string | number
    >[])
      expect(
        (await mcpResultReadTool.execute({ executionId: id, ...options }, context)).outcome,
      ).toBe('failed');
    expect(JSON.stringify(record.result)).toBe(original);
  }
  // Legacy wrapper also existed inline below 8192 bytes.
  const { record: inline } = await legacy('inline', 'mcp.resources.read', bytes(resource));
  inline.result = {
    outcome: 'succeeded',
    content: JSON.stringify(resource),
  } as PublicExecution['result'];
  const reread = await mcpResultReadTool.execute({ executionId: 'inline', imageIndex: 1 }, context);
  expect(reread.outcome).toBe('failed');
  const invalid = [
    ['wrong-source', { ...resource, source: 'arbitrary' }],
    [
      'wrong-uri',
      {
        ...resource,
        result: { contents: [{ ...resource.result.contents[1], uri: 'fixture://other' }] },
      },
    ],
    [
      'wrong-mime',
      {
        ...resource,
        result: { contents: [{ ...resource.result.contents[1], mimeType: 'image/gif' }] },
      },
    ],
    [
      'broken-base64',
      {
        ...resource,
        result: { contents: [{ ...resource.result.contents[1], blob: `${encoded}!` }] },
      },
    ],
    [
      'oversize',
      {
        ...resource,
        result: {
          contents: [
            {
              ...resource.result.contents[1],
              blob: 'A'.repeat(Math.ceil((8 * 1024 * 1024) / 3) * 4 + 4),
            },
          ],
        },
      },
    ],
  ] as const;
  for (const [id, envelope] of invalid) {
    await legacy(id, 'mcp.resources.read', bytes(envelope));
    expect(await mcpResultReadTool.execute({ executionId: id, imageIndex: 0 }, context)).toEqual({
      outcome: 'failed',
      content: 'mcp_result_artifact_unavailable',
    });
  }
  await legacy('bad-json', 'mcp.resources.read', new Uint8Array([0xff]));
  expect(
    await mcpResultReadTool.execute({ executionId: 'bad-json', imageIndex: 0 }, context),
  ).toEqual({ outcome: 'failed', content: 'mcp_result_artifact_unavailable' });
  const { record: unbound } = await legacy('unbound', 'mcp.resources.read', bytes(resource));
  (unbound.result as { artifactRefs: unknown[] }).artifactRefs = [];
  expect(
    await mcpResultReadTool.execute({ executionId: 'unbound', imageIndex: 1 }, context),
  ).toEqual({ outcome: 'failed', content: 'mcp_result_artifact_unavailable' });
});

test('shared presentation counts UTF-8 bytes and recognizes only existing MCP result definition shapes', () => {
  const exact = `${'雪'.repeat(Math.floor(mcpInlineResultBytes / 3))}x`;
  expect(Buffer.byteLength(exact)).toBe(mcpInlineResultBytes);
  expect(boundedMcpHistory(exact)).toBe(exact);
  const oversized = boundedMcpHistory(`${exact}x`);
  expect(oversized).not.toContain('read_mcp_result');
  expect(oversized).not.toContain(exact);
  for (const id of [
    toolId,
    `${toolId}.task`,
    'builtin.mcp/mcp.resources.read',
    'mcp.prompts.get',
    'mcp.result.read',
  ])
    expect(isMcpResultDefinition(id)).toBe(true);
  for (const id of [
    undefined,
    'mcp.connect',
    'mcp.fixture.not-a-digest',
    'other/mcp.resources.read',
    'mcp.result.read.extra',
  ])
    expect(isMcpResultDefinition(id)).toBe(false);
});

test('a bounded MCP read releases only small text to the accepted recipient and writes no artifacts', async () => {
  const { writer, data } = fixture();
  const leaf = (id: string) => ({
    namespace: 'builtin.permissions',
    version: '1',
    data: { capability: { mcpReadScope: id } },
  });
  const proof = (parent: string, child: string) => ({
    revision: 'accepted',
    snapshot: {
      namespace: 'agent.permission-intersection',
      version: '1',
      data: {
        policies: [
          { scope: 'parent', revision: 'parent', allowed: true, snapshot: leaf(parent) },
          { scope: 'child', revision: 'child', allowed: true, snapshot: leaf(child) },
        ],
      },
    },
  });
  const context = {
    executionId: 'original',
    artifacts: writer('original'),
    dispatchAuthorization: proof('a'.repeat(64), 'a'.repeat(64)),
  };
  const text = (value: string) => ({ type: 'text', text: value });
  const safe = await deliverMcpToolResult(
    { content: [text('Bounded result')] },
    context,
    'succeeded',
  );
  expect(safe.outcome).toBe('succeeded');
  expect(safe.content).toContain('Bounded result');
  for (const raw of [
    { content: [text('Safe'), text('secret=DO_NOT_SEND')] },
    { content: [text('to'), text('ken=DO_NOT_SEND')] },
    { content: [text('Safe')], structuredContent: { private: 'DO_NOT_SEND' } },
    { content: [text('private document DO_NOT_SEND')] },
    { content: [text('DO_NOT_SEND')], isError: true },
    { content: [text(`DO_NOT_SEND${'界'.repeat(3000)}`)] },
    { content: [{ type: 'resource', resource: { text: 'DO_NOT_SEND' } }] },
    { content: [{ type: 'image', data: 'DO_NOT_SEND', mimeType: 'image/png' }] },
  ]) {
    const result = await deliverMcpToolResult(raw, context, 'succeeded');
    expect(result).toMatchObject({ outcome: 'failed', content: 'mcp_read_result_withheld' });
    expect(JSON.stringify(result)).not.toContain('DO_NOT_SEND');
  }
  expect(() =>
    deliverMcpToolResult(
      { content: [text('mixed')] },
      { ...context, dispatchAuthorization: proof('a'.repeat(64), 'b'.repeat(64)) },
      'succeeded',
    ),
  ).toThrow('mcp_read_scope_unavailable');
  expect(data.size).toBe(0);
});
