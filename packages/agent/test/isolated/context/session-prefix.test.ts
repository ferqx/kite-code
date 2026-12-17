import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { ModelMessage, ModelRequest } from '@kite-ai/ai';
import { selectedSkillReads } from '../../../src/context-skill-receipts';
import type { ScopedBindings } from '../../../src/execution';
import type { ToolDefinition } from '../../../src/extensions';
import { createMcpToolsSearchTool } from '../../../src/mcp/tools-search';
import { createModelToolSurface, modelToolCall } from '../../../src/model-tools';
import type { ModelInputSnapshot } from '../../../src/runtime/contracts';
import { SessionPrefix } from '../../../src/runtime/session-prefix';

test('a repeat receipt cannot restore disabled knowledge beyond the compression cutoff', () => {
  const full = {
    sourceId: 'source',
    skillId: 'guide',
    version: '1',
    catalogueDigest: 'original',
    executionId: 'first',
    messageId: 'one',
    seq: '4',
    alreadyLoaded: false,
    retainedContent: 'known',
  };
  const repeat = {
    ...full,
    executionId: 'again',
    messageId: 'two',
    seq: '6',
    alreadyLoaded: true,
    retainedContent: 'ack',
    verifiedModelContentDigest: createHash('sha256').update('known').digest('hex'),
  };
  expect(selectedSkillReads([full, repeat], 3n)[0]?.retainedContent).toBe('known');
  expect(selectedSkillReads([full, repeat], 4n)[0]?.retainedContent).toBeUndefined();
  expect(
    selectedSkillReads([full, { ...repeat, catalogueDigest: 'changed' }])[0]?.retainedContent,
  ).toBeUndefined();
  expect(
    selectedSkillReads([full, { ...repeat, verifiedModelContentDigest: 'a'.repeat(64) }])[0]
      ?.retainedContent,
  ).toBeUndefined();
});

function surface(
  prefix: SessionPrefix,
  declarations: [string, string, string][],
  discovery?: {
    selected: string[];
    cached: string[];
    names?: Record<string, string>;
  },
  workspaceUnavailable = false,
) {
  const definitions: ToolDefinition[] = declarations.map<ToolDefinition>(([id, name]) => ({
    id,
    version: '1',
    description: 'same',
    model: { name, ...(id === 'mcp.connect' ? { snakeCase: true } : {}) },
    inputSchema: {
      type: 'object',
      properties: {
        ...(id === 'mcp.connect' ? { serverId: { type: 'string' } } : {}),
      },
    },
    async execute() {
      return { outcome: 'succeeded', content: 'ok' };
    },
  }));
  if (discovery)
    definitions[0] = createMcpToolsSearchTool('store', 's', [], 'run', discovery.selected);
  const bindings: ScopedBindings = {
    ...(workspaceUnavailable ? { capabilitySnapshot: { workspaceUnavailable: true } } : {}),
    ...(discovery
      ? {
          capabilitySnapshot: {
            catalogue: {
              selected: discovery.selected.map((id) => ({
                id,
                ...(discovery.names ? { name: discovery.names[id]! } : {}),
              })),
              cached: discovery.cached.map((serverId) => ({ serverId })),
            },
          },
        }
      : {}),
    tools: new Map(definitions.map((t) => [t.id, t])),
    jobs: new Map(),
    retain: () => async () => {},
    extensions: definitions.map((t, i) => ({
      id: declarations[i]![2],
      version: '1',
      apiMajor: 1,
      tools: [t],
    })),
  };
  const request: ModelRequest = {
    modelId: 'fixture',
    requestId: 'fixture',
    messages: [],
    tools: definitions.map((t) => ({
      id: t.id,
      definitionVersion: t.version,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  };
  const live = createModelToolSurface(request, bindings.tools);
  const result = prefix.surface(live, request, bindings);
  expect(prefix.budgetTools(live, bindings)).toEqual(result.tools);
  const snapshot = {
    request,
    metadata: {
      assembly: {
        tools: declarations.map(([id, , extensionId]) => ({
          id,
          extensionId,
          definitionVersion: '1',
        })),
      },
      context: { toolSurface: result.tools, toolBindingIds: result.bindingIds },
    },
  } as unknown as ModelInputSnapshot;
  return { snapshot, result };
}

test('same-schema aliases cannot exchange internal identities, even on cold restore', () => {
  const prefix = new SessionPrefix();
  const first = surface(prefix, [
    ['a', 'foo', 'fixture'],
    ['b', 'bar', 'fixture'],
  ]);
  const call = { id: 'one', name: 'foo', arguments: '{}' };
  expect(first.result.decode(call).name).toBe('a');
  const cold = new SessionPrefix();
  cold.restore(first.snapshot);
  for (const session of [prefix, cold]) {
    const swapped = surface(session, [
      ['a', 'bar', 'fixture'],
      ['b', 'foo', 'fixture'],
    ]);
    expect(swapped.result.decode(call).model?.error).toBe('tool_not_available');
    expect(surface(session, [['a', 'foo', 'replacement']]).result.decode(call).model?.error).toBe(
      'tool_not_available',
    );
    expect(surface(session, [['a', 'foo', 'fixture']]).result.decode(call).name).toBe('a');
  }
});
test('even a connected first step keeps the dynamic catalogue out of fixed tools and refuses direct calls', () => {
  const prefix = new SessionPrefix();
  const discovery: [string, string, string] = [
    'mcp.tools.search',
    'search_mcp',
    'builtin.mcp.discovery',
  ];
  const remote: [string, string, string] = [
    'mcp.local.abc',
    'mcp_local_echo_12345678',
    'builtin.mcp.remote.local',
  ];
  const local: [string, string, string] = ['other', 'mcp_local_fake_12345678', 'fixture'];
  const first = surface(prefix, [discovery, remote, local]);
  expect(first.result.tools.map((t) => t.id)).toEqual([local[1], 'search_mcp', 'call_mcp']);
  const cold = new SessionPrefix();
  cold.restore(first.snapshot);
  const invoke = (name: string) => ({
    id: 'call',
    name: 'call_mcp',
    arguments: JSON.stringify({ name, arguments: { mixedCase: 1 } }),
  });
  for (const session of [prefix, cold]) {
    const { result } = surface(session, [discovery, remote, local]);
    expect(result.decode({ id: 'call', name: remote[1], arguments: '{}' }).model?.error).toBe(
      'tool_not_available',
    );
    expect(result.decode(invoke(local[1])).model?.error).toBe('tool_not_available');
    const call = result.decode(invoke(remote[1]));
    expect(call.name).toBe(remote[0]);
    expect(modelToolCall(call)).toEqual(invoke(remote[1]));
    expect(surface(session, [discovery]).result.decode(invoke(remote[1])).model?.error).toBe(
      'tool_not_available',
    );
  }
});
test('capacity messages remain in place and confirmed stops append exactly once', () => {
  const prefix = new SessionPrefix();
  const q: ModelMessage = { role: 'user', sourceIds: ['q'], content: 'start' };
  const capacity: ModelMessage = { role: 'user', content: 'slots: 2' };
  const a: ModelMessage = {
    role: 'assistant',
    sourceIds: ['a'],
    content: '',
    toolCalls: [{ id: 'call', name: 'stop', arguments: '{}' }],
  };
  const receipt: ModelMessage = {
    role: 'tool',
    sourceIds: ['stop'],
    toolCallId: 'call',
    content: 'pending',
  };
  prefix.remember([q, capacity]);
  const history = [q, a, receipt];
  const first = prefix.append(history, history);
  expect(first).toEqual([q, capacity, a, receipt]);
  prefix.remember(first);
  const update = [q, capacity, a, { ...receipt, content: 'cancelled' }];
  const sent = prefix.appendInterruptUpdates(first, update);
  expect(sent.slice(0, 4)).toEqual(first);
  expect(sent[4]).toMatchObject({ role: 'user', content: 'cancelled' });
  prefix.remember(sent);
  expect(prefix.appendInterruptUpdates(sent, [...update, sent[4]!])).toEqual(sent);
  const summary: ModelMessage = {
    role: 'user',
    sourceIds: ['compressed'],
    content: 'summary',
  };
  expect(prefix.append([summary], [summary], summary)).toEqual([summary]);
});

test('discovery opens one exact source only on demand and keeps the wire intent on replay', () => {
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['mcp.connect', 'connect_mcp_server', 'builtin.mcp'],
  ];
  const query = {
    id: 'x',
    name: 'search_mcp',
    arguments: '{ "query": "echo" }',
  };
  const single = surface(new SessionPrefix(), declarations, {
    selected: ['one'],
    cached: [],
  });
  expect(single.result.tools.map((t) => t.id)).toEqual(['search_mcp', 'call_mcp']);
  const opening = single.result.decode(query);
  expect(opening.name).toBe('mcp.connect');
  expect(JSON.parse(opening.arguments)).toEqual({ serverId: 'one' });
  expect(modelToolCall(opening)).toEqual(query);
  expect(
    single.result.decode({
      ...query,
      name: 'connect_mcp_server',
      arguments: '{"server_id":"one"}',
    }).model?.error,
  ).toBe('tool_not_available');
  expect(
    single.result.decode({
      ...query,
      arguments: '{"query":"echo","limit":100}',
    }).model?.error,
  ).toBe('invalid_tool_arguments');
  const cold = new SessionPrefix();
  cold.restore(single.snapshot);
  const warm = surface(cold, declarations, {
    selected: ['one'],
    cached: ['one'],
  });
  expect(warm.result.decode(query).name).toBe('mcp.tools.search');
  expect(warm.result.tools).toEqual(single.result.tools);
  const multiple = surface(new SessionPrefix(), declarations, {
    selected: ['one', 'two'],
    cached: [],
  });
  expect(multiple.result.decode(query).name).toBe('mcp.tools.search');
  const specific = {
    ...query,
    arguments: '{"query":"echo","server_id":"two"}',
  };
  expect(JSON.parse(multiple.result.decode(specific).arguments)).toEqual({
    serverId: 'two',
  });
  expect(modelToolCall(multiple.result.decode(specific))).toEqual(specific);
});

test('optional server name resolves only a unique selected source without changing the prefix', () => {
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['mcp.connect', 'connect_mcp_server', 'builtin.mcp'],
  ];
  const prefix = new SessionPrefix();
  const scope = {
    selected: ['one', 'two'],
    names: { one: 'docs', two: 'files' },
  };
  const cold = surface(prefix, declarations, { ...scope, cached: [] }).result;
  const query = {
    id: 'named',
    name: 'search_mcp',
    arguments: JSON.stringify({ query: 'read', server_name: 'files' }),
  };
  const connect = cold.decode(query);
  expect(connect.name).toBe('mcp.connect');
  expect(JSON.parse(connect.arguments)).toEqual({ serverId: 'two' });
  expect(modelToolCall(connect)).toEqual(query);
  const warm = surface(prefix, declarations, {
    ...scope,
    cached: ['two'],
  }).result;
  expect(warm.tools).toEqual(cold.tools);
  expect(warm.decode(query).name).toBe('mcp.tools.search');
  expect(JSON.parse(warm.decode(query).arguments)).toEqual({
    query: 'read',
    serverId: 'two',
  });
  for (const extra of [{ server_name: ' ' }, { server_id: 'one' }, { type: 'resource' }]) {
    expect(
      warm.decode({
        ...query,
        arguments: JSON.stringify({ ...JSON.parse(query.arguments), ...extra }),
      }).model?.error,
    ).toBe('invalid_tool_arguments');
  }
  const missing = surface(new SessionPrefix(), declarations, {
    selected: ['one'],
    cached: [],
  });
  expect(missing.result.decode(query).model?.error).toBe('tool_not_available');
  const duplicate = surface(new SessionPrefix(), declarations, {
    ...scope,
    cached: [],
    names: { one: 'files', two: 'files' },
  });
  expect(duplicate.result.decode(query).model?.error).toBe('invalid_tool_arguments');
});

test('a missing or reordered history cannot silently replace a sent prefix', () => {
  const prefix = new SessionPrefix();
  const q: ModelMessage = { role: 'user', sourceIds: ['q'], content: 'question' };
  const a: ModelMessage = { role: 'assistant', sourceIds: ['a'], content: 'answer' };
  const next: ModelMessage = { role: 'user', sourceIds: ['next'], content: 'next' };
  prefix.remember([q, a]);
  for (const history of [[], [q, next], [a, q, next]]) {
    expect(() => prefix.append(history, history)).toThrow('session_prefix_mismatch');
  }
  const history = [{ ...q, content: 'changed' }, a, next];
  expect(prefix.append(history, history)).toEqual([q, a, next]);
});

test('restoring an unbound tool surface fails before any inferred routing', () => {
  const { snapshot } = surface(new SessionPrefix(), [['a', 'foo', 'fixture']]);
  const context = { ...snapshot.metadata.context, toolBindingIds: undefined };
  expect(() =>
    new SessionPrefix().restore({
      ...snapshot,
      metadata: { ...snapshot.metadata, context },
    } as ModelInputSnapshot),
  ).toThrow('session_prefix_unavailable');
});

test('temporary loss of workspace filters model and budget tools without losing original bindings', () => {
  const warm = new SessionPrefix();
  const web: [string, string, string] = ['web_fetch', 'web_fetch', 'builtin.web'];
  const file: [string, string, string] = ['files.write', 'write_file', 'builtin.files'];
  const mcp: [string, string, string] = ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'];
  const first = surface(warm, [web, file, mcp]);
  const cold = new SessionPrefix();
  cold.restore(first.snapshot);
  const call = { id: 'write', name: 'write_file', arguments: '{}' };
  for (const prefix of [warm, cold]) {
    const disabled = surface(prefix, [web]).result;
    expect(disabled.tools).toEqual(first.result.tools);
    expect(disabled.decode(call).model?.error).toBe('tool_not_available');
    const reduced = surface(prefix, [web], undefined, true).result;
    expect(reduced.tools.map((t) => t.id)).toEqual(['web_fetch']);
    expect(reduced.decode(call).model?.error).toBe('tool_not_available');
    expect(surface(prefix, [], undefined, true).result.tools).toEqual([]);
    const restored = surface(prefix, [web, file, mcp]).result;
    expect(restored.tools).toEqual(first.result.tools);
    expect(restored.decode(call).name).toBe('files.write');
  }
});

test('a missing root during first Model selection does not freeze a degraded prefix', async () => {
  const warm = new SessionPrefix();
  const file: [string, string, string] = ['files.write', 'write_file', 'builtin.files'];
  const first = surface(warm, [], undefined, true);
  const cold = new SessionPrefix();
  await cold.restoreAnchors(
    { firstId: 'first', firstWorkspaceModelId: null },
    async () => first.snapshot,
  );
  for (const prefix of [warm, cold]) {
    expect(surface(prefix, [file]).result.tools.map((t) => t.id)).toEqual(['write_file']);
    expect(surface(prefix, []).result.tools.map((t) => t.id)).toEqual(['write_file']);
  }
});
