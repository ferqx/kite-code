import { expect, test } from 'bun:test';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import type { ToolContext } from '../../../src/extensions';
import { createMcpAdapter } from '../../../src/mcp';
import { createMcpSchemaValidation } from '../../../src/mcp/schema-validation';

async function fixture(output = false, shared = false) {
  const [client, peer] = InMemoryTransport.createLinkedPair();
  let calls = 0;
  const schema = (pattern: boolean) => ({
    type: 'object',
    properties: { text: { type: 'string', ...(pattern ? { pattern: '^(a+)+$' } : {}) } },
    required: ['text'],
    additionalProperties: false,
  });
  const list = () => ({
    tools: [
      {
        name: 'bounded',
        inputSchema: schema(!output),
        ...(output ? { outputSchema: schema(true) } : {}),
      },
    ],
  });
  const invoke = () => {
    calls++;
    return {
      content: [{ type: 'text', text: 'owned response' }],
      ...(output ? { structuredContent: { text: 'a'.repeat(26) + '!' } } : {}),
    };
  };
  peer.onmessage = (message) => {
    if (!('method' in message) || !('id' in message)) return;
    const payload =
      message.method === 'server/discover'
        ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
        : message.method === 'tools/list'
          ? list()
          : invoke();
    void peer.send({
      jsonrpc: '2.0',
      id: message.id!,
      result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...payload },
    });
  };
  await peer.start();
  const adapter = createMcpAdapter({
    id: 'bounded',
    shared,
    transport: { type: 'http', url: 'http://unused.invalid/mcp' },
    createTransport: async () => client,
  });
  const scope = adapter.scope('owned');
  const tool = (await scope.snapshotTools())[0]!;
  return {
    adapter,
    scope,
    tool,
    calls: () => calls,
    async close() {
      await scope.release();
      await adapter.close();
      await peer.close();
    },
  };
}
const context = (signal = new AbortController().signal) => ({ signal }) as ToolContext;

for (const length of [24, 26]) {
  test(`actual MCP input schema validation yields to Service timers for bounded ${length} character rejection`, async () => {
    const f = await fixture();
    try {
      let timer = false;
      const heartbeat = new Promise<void>((resolve) =>
        setTimeout(() => {
          timer = true;
          resolve();
        }, 0),
      );
      const result = await f.tool.execute({ text: `${'a'.repeat(length)}!` }, context());
      expect(timer).toBe(true);
      await heartbeat;
      expect(result).toEqual({
        outcome: 'failed',
        content: 'mcp_arguments_invalid',
        details: { adapterAttempted: false },
      });
      expect(f.calls()).toBe(0);
      expect((await f.tool.execute({ text: 'aaa' }, context())).outcome).toBe('succeeded');
      expect(f.calls()).toBe(1);
    } finally {
      await f.close();
    }
  });
}

test('actual MCP validation cancellation settles before wire and never authorizes a late RPC', async () => {
  const f = await fixture();
  try {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20);
    const result = await f.tool.execute({ text: `${'a'.repeat(26)}!` }, context(abort.signal));
    clearTimeout(timer);
    expect(result.outcome).toBe('cancelled');
    expect(result.content).toBe('mcp_cancelled_before_call');
    expect(f.calls()).toBe(0);
    expect((await f.tool.execute({ text: 'aaa' }, context())).outcome).toBe('succeeded');
    expect(f.calls()).toBe(1);
  } finally {
    await f.close();
  }
});

test('catalogue invalidation terminates old validation and never sends its pending input', async () => {
  const f = await fixture();
  try {
    const timer = setTimeout(() => f.adapter.invalidateCatalogue(), 20);
    const result = await f.tool.execute({ text: `${'a'.repeat(26)}!` }, context());
    clearTimeout(timer);
    expect(result.outcome).toBe('failed');
    expect(result.content).toBe('mcp_catalogue_stale');
    expect(f.calls()).toBe(0);
    const fresh = (await f.scope.snapshotTools())[0]!;
    expect((await fresh.execute({ text: 'aaa' }, context())).outcome).toBe('succeeded');
    expect(f.calls()).toBe(1);
  } finally {
    await f.close();
  }
});

test('postwire output schema validation yields and preserves the actual invalid result as unknown', async () => {
  const f = await fixture(true);
  try {
    let timer = false;
    const heartbeat = new Promise<void>((resolve) =>
      setTimeout(() => {
        timer = true;
        resolve();
      }, 0),
    );
    const result = await f.tool.execute({ text: 'legal' }, context());
    expect(timer).toBe(true);
    await heartbeat;
    expect(result.outcome).toBe('outcome_unknown');
    expect(result.details).toMatchObject({ code: 'mcp_output_invalid' });
    expect(result.content).toContain('did not match the declared output schema');
    expect(result.content).toContain('Do not repeat the operation');
    expect(result.details).toMatchObject({
      content: [{ type: 'text', text: 'owned response' }],
      structuredContent: { text: `${'a'.repeat(26)}!` },
      remoteStopConfirmed: false,
    });
    expect(f.calls()).toBe(1);
  } finally {
    await f.close();
  }
});

test('postwire cancellation during output validation stays unknown with one original remote effect', async () => {
  const f = await fixture(true);
  try {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20);
    const result = await f.tool.execute({ text: 'legal' }, context(abort.signal));
    clearTimeout(timer);
    expect(result.outcome).toBe('outcome_unknown');
    expect(result.details).toMatchObject({ code: 'mcp_call_unconfirmed' });
    expect(result.content).toContain('may still be running or have effects');
    expect(f.calls()).toBe(1);
  } finally {
    await f.close();
  }
});

test('a shared Service scope cancels only the affected validator and lets its peer dispatch once', async () => {
  const f = await fixture(false, true);
  try {
    const abort = new AbortController();
    const first = f.tool.execute({ text: `${'a'.repeat(26)}!` }, context(abort.signal));
    const second = f.tool.execute({ text: 'aaa' }, context());
    const timer = setTimeout(() => abort.abort(), 20);
    const results = await Promise.all([first, second]);
    clearTimeout(timer);
    expect(results.map((result) => result.outcome)).toEqual(['cancelled', 'succeeded']);
    expect(f.calls()).toBe(1);
  } finally {
    await f.close();
  }
});

test('one cancelled validation retires all same-scope queued work without replay and permits only a new call', async () => {
  const f = await fixture();
  try {
    const abort = new AbortController();
    const first = f.tool.execute({ text: `${'a'.repeat(26)}!` }, context(abort.signal));
    const second = f.tool.execute({ text: `${'a'.repeat(24)}!` }, context());
    const timer = setTimeout(() => abort.abort(), 20);
    const results = await Promise.all([first, second]);
    clearTimeout(timer);
    expect(results.map((result) => result.outcome)).toEqual(['cancelled', 'failed']);
    expect(results[1]!.content).toBe('mcp_catalogue_stale');
    expect(f.calls()).toBe(0);
    expect((await f.tool.execute({ text: 'aaa' }, context())).outcome).toBe('succeeded');
    expect(f.calls()).toBe(1);
  } finally {
    await f.close();
  }
});

for (const boundary of ['release', 'close'] as const) {
  test(`scope ${boundary} joins pending schema validation and never dispatches its original request`, async () => {
    const f = await fixture();
    try {
      const pending = f.tool.execute({ text: `${'a'.repeat(26)}!` }, context());
      const close = new Promise<void>((resolve, reject) =>
        setTimeout(() => {
          (boundary === 'release' ? f.scope.release() : f.adapter.close()).then(resolve, reject);
        }, 20),
      );
      const result = await pending;
      await close;
      expect(result.outcome).toBe('failed');
      expect(result.content).toBe('mcp_catalogue_stale');
      expect(f.calls()).toBe(0);
      expect((await f.tool.execute({ text: 'aaa' }, context())).content).toBe('mcp_scope_released');
    } finally {
      await f.close();
    }
  });
}

test('schema compilation obeys its timeout and confirms the original Worker cleanup before close', async () => {
  const validation = createMcpSchemaValidation([{ input: { type: 'object' } }], 1);
  try {
    await expect(validation.prepare()).rejects.toMatchObject({ code: 'mcp_admission_rejected' });
  } finally {
    await validation.close();
  }
});

test('invalid complete schema is rejected before catalogue publication, without a synchronous fallback', async () => {
  for (const input of [
    { type: 'unavailable-type' },
    { type: 'object', $schema: 'https://example.invalid/schema' },
  ]) {
    const validation = createMcpSchemaValidation([{ input }], 10000);
    try {
      await expect(validation.prepare()).rejects.toMatchObject({ code: 'mcp_arguments_invalid' });
    } finally {
      await validation.close();
    }
  }
});

test('the same catalogue validates Draft 7 and declared 2020-12 input and output schemas', async () => {
  const modern = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      values: { type: 'array', prefixItems: [{ type: 'number' }], items: false, minItems: 1 },
    },
    required: ['values'],
  };
  const validation = createMcpSchemaValidation(
    [
      {
        input: {
          $schema: 'http://json-schema.org/draft-07/schema#',
          type: 'object',
          required: ['legacy'],
        },
        output: { type: 'object', required: ['legacy'] },
      },
      { input: modern, output: modern },
    ],
    10000,
  );
  const signal = new AbortController().signal;
  try {
    await validation.prepare();
    expect(await validation.validate('input', 0, { legacy: true }, signal)).toBe(true);
    expect(await validation.validate('output', 0, {}, signal)).toBe(false);
    expect(await validation.validate('input', 1, { values: [1] }, signal)).toBe(true);
    expect(await validation.validate('input', 1, { values: [1, 2] }, signal)).toBe(false);
    expect(await validation.validate('output', 1, { values: ['1'] }, signal)).toBe(false);
    expect(await validation.validate('output', 1, { values: [1] }, signal)).toBe(true);
  } finally {
    await validation.close();
  }
});

test('releasing one scope does not cancel another scope schema Worker on the same exact catalogue', async () => {
  const f = await fixture();
  const other = f.adapter.scope('other');
  try {
    const tool = (await other.snapshotTools())[0]!;
    const pending = f.tool.execute({ text: `${'a'.repeat(26)}!` }, context());
    const release = new Promise<void>((resolve, reject) =>
      setTimeout(() => {
        f.scope.release().then(resolve, reject);
      }, 20),
    );
    const legal = await tool.execute({ text: 'aaa' }, context());
    expect(legal.outcome).toBe('succeeded');
    const result = await pending;
    await release;
    expect(result.content).toBe('mcp_catalogue_stale');
    expect(f.calls()).toBe(1);
  } finally {
    await other.release();
    await f.close();
  }
});

test('idle pure Worker retirement preserves the original catalogue and validates a later new call', async () => {
  const f = await fixture();
  try {
    await Bun.sleep(1100);
    expect((await f.tool.execute({ text: 'aaa' }, context())).outcome).toBe('succeeded');
    expect(f.calls()).toBe(1);
  } finally {
    await f.close();
  }
});

test('complete asynchronous schema validation cannot turn a rejected Promise into permission to call', async () => {
  const validation = createMcpSchemaValidation(
    [{ input: { type: 'object', $async: true, required: ['present'] } }],
    10000,
  );
  try {
    await validation.prepare();
    expect(await validation.validate('input', 0, {}, new AbortController().signal)).toBe(false);
    expect(
      await validation.validate('input', 0, { present: true }, new AbortController().signal),
    ).toBe(true);
  } finally {
    await validation.close();
  }
});

test('schema-valid falsy structured output survives, while missing or invalid output stays unknown without replay', async () => {
  const [client, peer] = InMemoryTransport.createLinkedPair();
  const values = [false, 0, '', null, undefined, {}];
  let calls = 0;
  peer.onmessage = (message) => {
    if (!('method' in message) || !('id' in message)) return;
    let result: Record<string, unknown>;
    if (message.method === 'server/discover')
      result = {
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} },
        serverInfo: { name: 'scalars', version: '1' },
      };
    else if (message.method === 'tools/list')
      result = {
        tools: [
          {
            name: 'scalar',
            inputSchema: { type: 'object' },
            outputSchema: {
              anyOf: [
                { type: 'boolean' },
                { type: 'number' },
                { type: 'string' },
                { type: 'null' },
              ],
            },
          },
        ],
      };
    else if (message.method === 'tools/call') {
      const value = values[calls++];
      result = { content: [], ...(value === undefined ? {} : { structuredContent: value }) };
    } else throw Error('unexpected_rpc');
    void peer.send({
      jsonrpc: '2.0',
      id: message.id!,
      result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...(result as object) },
    });
  };
  await peer.start();
  const adapter = createMcpAdapter({
    id: 'scalars',
    transport: { type: 'http', url: 'http://unused.invalid/mcp' },
    createTransport: async () => client,
  });
  const scope = adapter.scope('original');
  try {
    const [tool] = await scope.snapshotTools();
    for (const [index, value] of values.entries()) {
      const result = await tool!.execute({}, context());
      expect(calls).toBe(index + 1);
      if (index < 4) {
        expect(result).toMatchObject({
          outcome: 'succeeded',
          details: { structuredContent: value },
        });
        expect(result.content).toContain(JSON.stringify({ structuredContent: value }).slice(1, -1));
      } else
        expect(result).toMatchObject({
          outcome: 'outcome_unknown',
          details: { code: 'mcp_output_invalid' },
        });
    }
  } finally {
    await scope.release();
    await adapter.close();
    await peer.close();
  }
});
