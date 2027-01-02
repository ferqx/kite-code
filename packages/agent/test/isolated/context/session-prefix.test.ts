import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { ModelMessage, ModelRequest } from '@kite-ai/ai';
import { markBudgetedToolPresentation } from '../../../src/context-estimate';
import { selectedSkillReads } from '../../../src/context-skill-receipts';
import type { ScopedBindings } from '../../../src/execution';
import type { ToolDefinition } from '../../../src/extensions';
import { createTaskExtension } from '../../../src/extensions/task';
import {
  createMcpToolsSearchTool,
  presentMcpSearch,
  searchMcpCatalogue,
} from '../../../src/mcp/tools-search';
import { markProjectedHistoricalInput } from '../../../src/model-context';
import { createModelToolSurface, modelToolCall } from '../../../src/model-tools';
import type { ModelInputSnapshot } from '../../../src/runtime/contracts';
import { SessionPrefix } from '../../../src/runtime/session-prefix';
import {
  rankTools,
  searchArgumentError,
  type ToolFilter,
} from '../../../src/runtime/tool-discovery';

test('resource and prompt search diagnostics explain exclusive connection selectors', () => {
  for (const type of ['resource', 'prompt']) {
    const diagnostic = searchArgumentError({
      type,
      connection_ref: 'mc_fixture',
      server_id: 'fixture',
      source: 'mcp',
    });
    expect(diagnostic).toContain('type, connection_ref and optional query');
    expect(diagnostic).toContain('Do not combine connection_ref with server_id');
    expect(diagnostic).not.toContain('mc_fixture');
  }
  expect(searchArgumentError({ type: 'tool', server_name: 'fixture', server_id: 'fixture' })).toBe(
    'Use either server_name or server_id, never both.',
  );
});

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

test('old child surface cannot restore interactive tools or decode their historical aliases', async () => {
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['files.read', 'read_file', 'builtin.files'],
    ['browser.execute', 'browser_execute', 'builtin.browser'],
    ['computer.execute', 'computer_execute', 'builtin.shell'],
  ];
  const scope = { selected: [], cached: [] };
  const old = surface(new SessionPrefix(), declarations, scope);
  const child = new SessionPrefix(true);
  child.restore(old.snapshot);
  const restored = surface(child, declarations.slice(0, 2), scope).result;
  expect(restored.tools.map((tool) => tool.id)).toEqual(['read_file', 'search_tools']);
  for (const name of ['browser_execute', 'computer_execute']) {
    expect(restored.decode({ id: 'one', name, arguments: '{}' }).model?.error).toBe(
      'tool_not_available',
    );
    const found = await searchMcpCatalogue(
      [],
      { name },
      new AbortController().signal,
      [],
      child.catalogue,
    );
    expect(JSON.parse(found.content).items).toEqual([]);
  }
  const root = new SessionPrefix();
  root.restore(old.snapshot);
  expect(surface(root, declarations, scope).result.tools.map((tool) => tool.id)).toEqual(
    old.result.tools.map((tool) => tool.id),
  );
});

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
  expect(first.result.tools.map((t) => t.id)).toEqual([local[1], 'search_tools']);
  const cold = new SessionPrefix();
  cold.restore(first.snapshot);
  const invoke = (name: string) => ({
    id: 'call',
    name: 'call_tool',
    arguments: JSON.stringify({ name, arguments: { mixedCase: 1 } }),
  });
  for (const session of [prefix, cold]) {
    const { result } = surface(session, [discovery, remote, local]);
    expect(result.decode({ id: 'call', name: remote[1], arguments: '{}' }).model?.error).toBe(
      'tool_not_available',
    );
    expect(result.decode(invoke(local[1])).model?.error).toBe('tool_not_available');
    const call = result.decode(invoke(remote[1]));
    expect(call.model?.error).toBe('tool_not_available');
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
    name: 'search_tools',
    arguments: '{ "query": "echo" }',
  };
  const single = surface(new SessionPrefix(), declarations, {
    selected: ['one'],
    cached: [],
  });
  expect(single.result.tools.map((t) => t.id)).toEqual(['search_tools']);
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

test('service search diagnostics distinguish listing sources from finding tools by name', () => {
  const { result } = surface(
    new SessionPrefix(),
    [
      ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
      ['mcp.sources.list', 'list_mcp_sources', 'builtin.mcp.sources'],
      ['mcp.connect', 'connect_mcp_server', 'builtin.mcp'],
    ],
    { selected: ['one', 'two'], names: { one: 'docs', two: 'files' }, cached: [] },
  );
  const lookup = (input: object) =>
    result.decode({ id: 'named', name: 'search_tools', arguments: JSON.stringify(input) });
  const invalid = { type: 'source', server_name: 'files' };
  expect(lookup(invalid).model?.error).toBe('invalid_tool_arguments');
  const diagnostic = searchArgumentError(invalid);
  expect(diagnostic).toContain('type="tool" with its exact server_name');
  expect(diagnostic).toContain('type="source" with an optional query');
  expect(diagnostic).toContain('duplicate names, select the exact server_id');
  expect(diagnostic).not.toContain('files');
  expect(lookup({ type: 'source', query: 'files' }).name).toBe('mcp.sources.list');
  const connect = lookup({ type: 'tool', server_name: 'files' });
  expect(connect.name).toBe('mcp.connect');
  expect(JSON.parse(connect.arguments)).toEqual({ serverId: 'two' });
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
    name: 'search_tools',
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
  const named = { ...query, arguments: '{"server_name":"files"}' };
  expect(cold.decode(named).name).toBe('mcp.connect');
  expect(JSON.parse(cold.decode(named).arguments)).toEqual({ serverId: 'two' });
  expect(modelToolCall(cold.decode(named))).toEqual(named);
  expect(warm.decode(named).name).toBe('mcp.tools.search');
  expect(JSON.parse(warm.decode(named).arguments)).toEqual({ serverId: 'two' });
  expect(modelToolCall(warm.decode(named))).toEqual(named);
  for (const input of [
    {},
    { limit: 1 },
    { server_name: 'files', query: ' ' },
    { server_name: 'files', limit: 21 },
  ]) {
    expect(warm.decode({ ...query, arguments: JSON.stringify(input) }).model?.error).toBe(
      'invalid_tool_arguments',
    );
  }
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
  expect(missing.result.decode(query).model?.error).toBe('source_not_found');
  const duplicate = surface(new SessionPrefix(), declarations, {
    ...scope,
    cached: [],
    names: { one: 'files', two: 'files' },
  });
  expect(duplicate.result.decode(named).model?.error).toBe('ambiguous_source');
  expect(missing.result.decode(named).model?.error).toBe('source_not_found');
  expect(duplicate.result.decode(query).model?.error).toBe('ambiguous_source');
});

test('resetting compression restores the original turns before the retained tail', () => {
  const prefix = new SessionPrefix();
  const first: ModelMessage = { role: 'user', sourceIds: ['first'], content: 'request' };
  const answer: ModelMessage = { role: 'assistant', sourceIds: ['answer'], content: 'response' };
  const tail: ModelMessage = { role: 'user', sourceIds: ['tail'], content: 'followup' };
  const history = [first, answer, tail];
  for (const id of [`compression-${crypto.randomUUID()}`, `fork-compression-${'a'.repeat(64)}`]) {
    prefix.remember([{ role: 'user', sourceIds: [id], content: 'summary' }, tail]);
    expect(prefix.append(history, history)).toEqual(history);
  }
  const ordinary = { ...first, sourceIds: ['compression-record'] };
  prefix.remember([ordinary, answer, tail]);
  expect(() => prefix.append([ordinary, tail], [ordinary, tail])).toThrow(
    'session_prefix_mismatch',
  );
  prefix.remember(history);
  expect(() => prefix.append([first, tail], [first, tail])).toThrow('session_prefix_mismatch');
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

test('only verified fresh terminal-human projection may replace the matching sent user prefix', () => {
  const prefix = new SessionPrefix();
  const prior: ModelMessage = { role: 'user', sourceIds: ['original'], content: 'old request' };
  const answer: ModelMessage = { role: 'assistant', sourceIds: ['answer'], content: 'answer' };
  const next: ModelMessage = { role: 'user', sourceIds: ['new'], content: 'next' };
  const wrapper: ModelMessage = {
    ...prior,
    content: 'The user explicitly continued this stopped task.\n{"kind":"continued_user_input"}',
  };
  prefix.remember([prior, answer]);
  expect(prefix.append([wrapper, answer, next], [wrapper, answer, next])).toEqual([
    prior,
    answer,
    next,
  ]);
  const verified = markProjectedHistoricalInput({ ...wrapper });
  expect(prefix.append([verified, answer, next], [verified, answer, next])).toEqual([
    verified,
    answer,
    next,
  ]);
  expect(
    prefix.append(
      [structuredClone(verified), answer, next],
      [structuredClone(verified), answer, next],
    ),
  ).toEqual([prior, answer, next]);
  prefix.remember([verified, answer]);
  const historical = markProjectedHistoricalInput({
    ...prior,
    content: 'Historical user input from a previous terminal Run (context only).',
  });
  expect(prefix.append([historical, answer, next], [historical, answer, next])).toEqual([
    historical,
    answer,
    next,
  ]);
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

test('Shell guidance can change while saved views agree and both schemas match', () => {
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['shell.execute', 'exec_command', 'builtin.shell'],
  ];
  const scope = { selected: [], cached: [] };
  const { snapshot } = surface(new SessionPrefix(), declarations, scope);
  const description = 'Run a supervised command';
  const internal = snapshot.request.tools.find((tool) => tool.id === 'shell.execute')!;
  const external = snapshot.metadata.context!.toolSurface!.find(
    (tool) => tool.id === 'exec_command',
  )!;
  Object.assign(internal, { description });
  Object.assign(external, { description });
  const decode = () => {
    const prefix = new SessionPrefix();
    prefix.restore(snapshot);
    const { result } = surface(prefix, declarations, scope);
    expect(result.tools[0]!.description).toBe(description);
    return result.decode({ id: 'call', name: 'exec_command', arguments: '{}' });
  };
  expect(decode().name).toBe('shell.execute');
  Object.assign(internal, { description: description + ' changed' });
  expect(decode().model?.error).toBe('tool_not_available');
  Object.assign(internal, { description });
  Object.assign(external, { inputSchema: { type: 'string' } });
  expect(decode().model?.error).toBe('tool_not_available');
});

test('Shell bindings require the registered alias and both saved declarations to agree', () => {
  const declarations: [string, string, string][] = [
    ['shell.execute', 'exec_command', 'builtin.shell'],
  ];
  const { snapshot } = surface(new SessionPrefix(), declarations);
  const original = snapshot.request.tools[0]!;
  const advertised = snapshot.metadata.context!.toolSurface![0]!;
  const call = { id: 'shell', name: 'exec_command', arguments: '{}' };
  Object.assign(original, { description: 'different saved command' });
  Object.assign(advertised, { description: 'same' });
  const cold = new SessionPrefix();
  cold.restore(snapshot);
  expect(surface(cold, declarations).result.decode(call).model?.error).toBe('tool_not_available');

  const warm = new SessionPrefix();
  const first = surface(warm, declarations);
  const disabled = surface(warm, []).result;
  expect(disabled.tools).toEqual(first.result.tools);
  expect(disabled.decode(call).model?.error).toBe('tool_not_available');
  expect(surface(warm, declarations).result.decode(call).name).toBe('shell.execute');
  expect(
    surface(warm, [['shell.execute', 'renamed', 'builtin.shell']]).result.decode(call).model?.error,
  ).toBe('tool_not_available');
});

test('a saved surface cannot assign one public name to two internal declarations', () => {
  const { snapshot } = surface(new SessionPrefix(), [
    ['a', 'foo', 'fixture'],
    ['b', 'bar', 'fixture'],
  ]);
  Object.assign(snapshot.metadata.context!.toolSurface![1]!, { id: 'foo' });
  expect(() => new SessionPrefix().restore(snapshot)).toThrow('model_tool_name_collision');
});

test('cold worktree discovery uses the standard gateway and preserves the registered Shell identity', () => {
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['shell.execute', 'exec_command', 'builtin.shell'],
    ['git.worktree', 'git_worktree', 'builtin.shell'],
  ];
  const scope = { selected: [], cached: [] };
  const initial = surface(new SessionPrefix(), declarations, scope);
  const saved = structuredClone(initial.snapshot);
  const gateway = saved.metadata.context!.toolSurface!.find((t) => t.id === 'search_tools')!;
  Object.assign(gateway, { description: 'Older discovery guidance' });
  const prefix = new SessionPrefix();
  prefix.restore(saved);
  const cold = surface(prefix, declarations, scope);
  for (const { result } of [initial, cold]) {
    expect(result.tools.map((t) => t.id)).toEqual(['exec_command', 'search_tools']);
    expect(result.tools[0]!.description).toBe('same');
    expect(result.tools[1]!.description).not.toContain('git_worktree');
    expect(result.decode({ id: 'read', name: 'exec_command', arguments: '{}' }).name).toBe(
      'shell.execute',
    );
    expect(
      result.decode({ id: 'discover', name: 'search_tools', arguments: '{"name":"git_worktree"}' })
        .name,
    ).toBe('mcp.tools.search');
  }
  expect(gateway.description).toBe('Older discovery guidance');
  const reduced = surface(prefix, declarations.slice(0, 2), scope);
  expect(reduced.result.tools[1]!.description).toBe(initial.result.tools[1]!.description);
  const drift = structuredClone(saved);
  Object.assign(drift.request.tools.find((t) => t.id === 'shell.execute')!, {
    description: 'changed',
  });
  const old = new SessionPrefix();
  old.restore(drift);
  const mismatched = surface(old, declarations, scope);
  expect(
    mismatched.result.decode({ id: 'rejected', name: 'exec_command', arguments: '{}' }).model
      ?.error,
  ).toBe('tool_not_available');
});

test('browser_execute is direct while search_tools loads plugins and preserves bindings on restore', async () => {
  const prefix = new SessionPrefix();
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['files.read', 'read_file', 'builtin.files'],
    ['plugin.lookup', 'lookup_notes', 'plugin.notes'],
    ['browser.execute', 'browser_execute', 'builtin.browser'],
  ];
  const scope = { selected: [], cached: [] };
  const first = surface(prefix, declarations, scope);
  expect(first.result.tools.map((t) => t.id)).toEqual([
    'read_file',
    'browser_execute',
    'search_tools',
  ]);
  const browser = { id: 'browse', name: 'browser_execute', arguments: '{}' };
  expect(first.result.decode(browser).name).toBe('browser.execute');
  const direct = await searchMcpCatalogue(
    [],
    { name: browser.name },
    new AbortController().signal,
    [],
    prefix.catalogue,
  );
  const directView = JSON.parse(presentMcpSearch(JSON.parse(direct.content)));
  expect(directView.items).toMatchObject([{ name: browser.name }]);
  expect(directView.items[0]).not.toHaveProperty('available');
  expect(directView.next_step).toContain('directly');
  expect(directView.next_step).not.toContain('call_tool');
  const { metadata } = first.snapshot;
  if (!metadata.context) throw Error('missing_fixture_context');
  const context = metadata.context;
  const upgraded = new SessionPrefix();
  upgraded.restore({
    ...first.snapshot,
    metadata: {
      ...metadata,
      context: {
        ...context,
        toolSurface: context.toolSurface!.filter((t) => t.id !== browser.name),
        toolBindingIds: context.toolBindingIds!.filter((id) => id !== 'browser.execute'),
      },
    },
  });
  const resumed = surface(upgraded, declarations, scope).result;
  expect(resumed.decode(browser).model?.error).toBe('tool_not_available');
  expect(resumed.tools.some((t) => t.id === browser.name)).toBe(false);
  expect(
    surface(upgraded, declarations.slice(0, 3), scope).result.decode(browser).model?.error,
  ).toBe('tool_not_available');
  const invoke = { id: 'use', name: 'lookup_notes', arguments: '{}' };
  expect(first.result.decode(invoke).model?.error).toBe('tool_not_available');
  const search = {
    id: 'find',
    name: 'search_tools',
    arguments: '{"source":"plugin","query":"lookup vault documents"}',
  };
  const decoded = first.result.decode(search);
  expect(decoded.name).toBe('mcp.tools.search');
  expect(modelToolCall(decoded)).toEqual(search);
  const result = await searchMcpCatalogue(
    [],
    JSON.parse(decoded.arguments),
    new AbortController().signal,
    [],
    prefix.catalogue,
  );
  expect(
    JSON.parse(result.content).items.map((item: { modelName: string }) => item.modelName),
  ).toEqual(['lookup_notes']);
  const projected = presentMcpSearch(JSON.parse(result.content));
  const view = JSON.parse(projected);
  expect(view.items[0]).toMatchObject({
    name: 'lookup_notes',
  });
  expect(view.items[0]).not.toHaveProperty('available');
  expect(view.next_step).toContain('directly');
  expect(view.items[0]).not.toHaveProperty('input_schema');
  expect(view.items[0].loading).toBe('on_demand');
  const long = JSON.parse(result.content);
  long.items[0].description = '📑'.repeat(300);
  expect(Array.from(JSON.parse(presentMcpSearch(long)).items[0].description)).toHaveLength(240);
  prefix.loadTools(result.content);
  const second = surface(prefix, declarations, scope);
  expect(second.result.tools.map((t) => t.id)).toEqual([
    'read_file',
    'browser_execute',
    'search_tools',
    'lookup_notes',
  ]);
  const restored = new SessionPrefix();
  restored.restore(first.snapshot, second.snapshot);
  for (const session of [prefix, restored]) {
    const current = surface(session, declarations, scope).result;
    expect(current.decode(invoke).name).toBe('plugin.lookup');
    const fallback = {
      ...invoke,
      name: 'call_tool',
      arguments: '{"name":"lookup_notes","arguments":{}}',
    };
    expect(current.decode(fallback).model?.error).toBe('tool_not_available');
    expect(current.decode({ ...invoke, name: 'read_file' }).name).toBe('files.read');
    const removed = surface(session, declarations.slice(0, 2), scope).result;
    expect(removed.decode(invoke).model?.error).toBe('tool_not_available');
    expect(removed.tools.map((t) => t.id)).not.toContain('lookup_notes');
  }
});

test('ranked search recovers the Obsidian query and isolates MCP plugin sources and local tools', async () => {
  const catalogue = { plugins: new Set(['vault']), local: [] };
  const tool: ToolDefinition = {
    id: 'remote',
    version: '1',
    model: { name: 'mcp_vault_search_12345678' },
    description: 'Search vault files by note metadata',
    inputSchema: { type: 'object' },
    async execute() {
      throw Error('unexpected invocation');
    },
  };
  const source = {
    serverId: 'vault',
    label: 'obsidian',
    names: new Map([['remote', 'search_query']]),
    tools: [tool],
    async assertFresh() {},
  };
  const signal = new AbortController().signal;
  const duplicates = Array.from({ length: 6 }, (_, i) => ({
    ...source,
    serverId: 'other' + i,
    label: 'other' + i,
  }));
  const ranked = await searchMcpCatalogue(
    [...duplicates, source],
    { query: 'Obsidian search_query' },
    signal,
    [],
    catalogue,
  );
  expect(JSON.parse(ranked.content).items[0].serverId).toBe('vault');
  const find = async (filter: ToolFilter) =>
    JSON.parse(
      (
        await searchMcpCatalogue(
          [source, { ...source, serverId: 'other', label: 'other' }],
          filter,
          signal,
          [],
          catalogue,
        )
      ).content,
    ).items;
  expect(
    await find({ query: 'Obsidian list/search vault notes documents', limit: 1 }),
  ).toMatchObject([{ serverId: 'vault', source: 'plugin' }]);
  expect(await find({ source: 'plugin', name: 'search_query' })).toMatchObject([
    { serverId: 'vault' },
  ]);
  expect(await find({ source: 'builtin' })).toEqual([]);
  expect(await find({ source: 'mcp', name: 'search_query' })).toHaveLength(2);
  expect(await find({ query: 'missing', serverId: 'vault' })).toEqual([]);
  const project = async (filter: ToolFilter, pending: string[] = []) => {
    const result = await searchMcpCatalogue([source], filter, signal, pending, catalogue);
    const tool = createMcpToolsSearchTool('store', 's', [source]);
    return JSON.parse(tool.formatModelResult!({ result })!);
  };
  const matched = await project({ name: 'search_query' });
  expect(matched.items).toEqual([
    expect.objectContaining({
      name: 'mcp_vault_search_12345678',
      server_name: 'obsidian',
    }),
  ]);
  expect(matched.next_step).toContain('directly');
  expect((await project({ name: 'missing' })).next_step).toContain('No matching tool');
  const filtered = await project({ serverId: 'vault', query: '查找笔记' });
  expect(filtered.items).toEqual([]);
  expect(filtered.next_step).toContain(
    'type="tool" and its exact server_name, omitting query and name',
  );
  expect((await project({ serverId: 'vault' })).items).toEqual(matched.items);
  expect((await project({ name: 'missing' }, ['other'])).next_step).toContain(
    'unconnected_server_ids',
  );
});

test('a named cold service is not masked by a weak builtin keyword match', () => {
  const { result } = surface(
    new SessionPrefix(),
    [
      ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
      ['mcp.connect', 'connect_mcp_server', 'builtin.mcp'],
      ['skills.search', 'search_skills', 'builtin.skills'],
      ['skills.load', 'load_skill', 'builtin.skills'],
    ],
    { selected: ['vault'], names: { vault: 'obsidian' }, cached: [] },
  );
  const lookup = (query: string) =>
    result.decode({ id: 'lookup', name: 'search_tools', arguments: JSON.stringify({ query }) });
  expect(lookup('load skill').name).toBe('mcp.tools.search');
  expect(lookup('Obsidian list/search vault notes documents').name).toBe('mcp.connect');
});

test('exact spelling takes priority and case-insensitive service selection must be unique', () => {
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['mcp.connect', 'connect_mcp_server', 'builtin.mcp'],
  ];
  const lookup = (names: Record<string, string>, serverName: string) =>
    surface(new SessionPrefix(), declarations, {
      selected: Object.keys(names),
      names,
      cached: [],
    }).result.decode({
      id: 'q',
      name: 'search_tools',
      arguments: JSON.stringify({ server_name: serverName }),
    });
  const names = { a: 'Notes', b: 'notes' };
  expect(JSON.parse(lookup(names, 'Notes').arguments)).toEqual({ serverId: 'a' });
  expect(lookup(names, 'NOTES').model?.error).toBe('ambiguous_source');
  expect(JSON.parse(lookup({ a: 'notes' }, 'NOTES').arguments)).toEqual({ serverId: 'a' });
  expect(lookup(names, 'missing').model?.error).toBe('source_not_found');
});

test('tool page cursors bind the session, query and ordered catalogue, ignoring disclosure state', async () => {
  const local = Array.from({ length: 23 }, (_, i) => ({
    source: 'builtin' as const,
    available: false,
    deferred: true,
    tool: { id: 'find_' + i, definitionVersion: '1', inputSchema: { type: 'object' } },
  }));
  const catalogue = { local, plugins: new Set<string>() };
  const page = async (cursor?: string, session = 's', query = 'find') =>
    searchMcpCatalogue(
      [],
      { query, cursor, limit: 10 },
      new AbortController().signal,
      [],
      catalogue,
      session,
    );
  const first = JSON.parse((await page()).content);
  expect(first).toMatchObject({ total_matches: 23, returned_count: 10, has_more: true });
  local[0]!.available = true;
  const second = JSON.parse((await page(first.next_cursor)).content);
  const third = JSON.parse((await page(second.next_cursor)).content);
  expect(third).toMatchObject({
    total_matches: 23,
    returned_count: 3,
    has_more: false,
    next_cursor: null,
  });
  expect(
    [first, second, third].flatMap((p) => p.items.map((v: { modelName: string }) => v.modelName)),
  ).toEqual(local.map((x) => x.tool.id));
  for (const result of [
    await page(first.next_cursor, 'other'),
    await page(first.next_cursor, 's', 'find other'),
    await page('bogus'),
  ])
    expect(result.content).toBe('tool_search_cursor_invalid');
  local.reverse();
  expect((await page(first.next_cursor)).content).toBe('tool_search_cursor_invalid');
});

test('default discovery loads five results, prioritizes exact names and excludes incidental terms', async () => {
  const catalogue = {
    plugins: new Set<string>(),
    local: Array.from({ length: 8 }, (_, i) => ({
      source: 'plugin' as const,
      available: false,
      deferred: true,
      tool: {
        id: 'vault_list_' + i,
        definitionVersion: '1',
        description: 'list vault files in directory',
        inputSchema: { type: 'object' },
      },
    })),
  };
  catalogue.local.push({
    ...catalogue.local[0]!,
    tool: { ...catalogue.local[0]!.tool, id: 'git_worktree', description: 'compare files' },
  });
  const find = async (query: string) =>
    JSON.parse(
      (await searchMcpCatalogue([], { query }, new AbortController().signal, [], catalogue))
        .content,
    );
  const page = await find('list vault files');
  expect(page).toMatchObject({ returned_count: 5, total_matches: 8, has_more: true });
  expect((await find('vault_list_2')).items).toMatchObject([{ modelName: 'vault_list_2' }]);
  expect((await find('vault_list_2 list files directory')).items).toMatchObject([
    { modelName: 'vault_list_2' },
  ]);
});

test('a changed version cannot reuse an old discovery receipt with the same schema', () => {
  const prefix = new SessionPrefix();
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['plugin.lookup', 'lookup_notes', 'plugin.notes'],
  ];
  const scope = { selected: [], cached: [] };
  surface(prefix, declarations, scope);
  const receipt = (definitionVersion: string) =>
    JSON.stringify({
      source: 'selected_tools',
      status: 'matched',
      items: [
        {
          modelName: 'lookup_notes',
          definitionVersion,
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    });
  prefix.loadTools(receipt('old'));
  expect(
    surface(prefix, declarations, scope).result.tools.some((t) => t.id === 'lookup_notes'),
  ).toBe(false);
  prefix.loadTools(receipt('1'));
  expect(
    surface(prefix, declarations, scope).result.tools.some((t) => t.id === 'lookup_notes'),
  ).toBe(true);
});

test('an unrelated stale catalogue cannot block a verified local match', async () => {
  const prefix = new SessionPrefix();
  const declarations: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['plugin.lookup', 'lookup_notes', 'plugin.notes'],
  ];
  const scope = { selected: [], cached: [] };
  surface(prefix, declarations, scope);
  const result = await searchMcpCatalogue(
    [
      {
        serverId: 'stale',
        label: 'other',
        tools: [],
        async assertFresh() {
          throw Error('stale');
        },
      },
    ],
    { name: 'lookup_notes' },
    new AbortController().signal,
    [],
    {
      plugins: new Set(),
      local: [
        {
          source: 'plugin',
          deferred: true,
          available: false,
          tool: {
            id: 'lookup_notes',
            definitionVersion: '1',
            inputSchema: { type: 'object', properties: {} },
          },
        },
      ],
    },
  );
  expect(result.outcome).toBe('succeeded');
  const receipt = JSON.parse(result.content);
  expect(receipt).toMatchObject({
    status: 'matched',
    complete: false,
    unavailableSources: [{ serverId: 'stale' }],
  });
  expect(JSON.parse(presentMcpSearch(receipt)).next_step).toContain('directly');
  prefix.loadTools(result.content);
  expect(surface(prefix, declarations, scope).result.tools.map((t) => t.id)).toContain(
    'lookup_notes',
  );
});

test('skill guides share discovery only when selected, keep their own cursor and binding on restore', () => {
  const d: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['skills.search', 'search_skills', 'builtin.skills'],
  ];
  const scope = { selected: [], cached: [] };
  const first = surface(new SessionPrefix(), d, scope);
  const restored = new SessionPrefix();
  restored.restore(first.snapshot);
  const call = (args: object) => ({
    id: 'find',
    name: 'search_tools',
    arguments: JSON.stringify(args),
  });
  const lookup = call({ type: 'skill', limit: 100 });
  for (const s of [first.result, surface(restored, d, scope).result]) {
    expect(s.tools.map((t) => t.id)).toEqual(['search_tools']);
    expect(s.decode(lookup)).toMatchObject({
      name: 'skills.search',
      arguments: '{"limit":100}',
      model: { name: 'search_tools', mcpEnvelope: lookup.arguments },
    });
    for (const input of [
      { cursor: 'tools_1_' + 'a'.repeat(64) },
      { server_name: 'obsidian' },
      { source: 'plugin' },
      { name: 'vault_list' },
      { limit: 101 },
    ])
      expect(s.decode(call({ type: 'skill', ...input })).model?.error).toBe(
        'invalid_tool_arguments',
      );
    expect(s.decode({ id: 'old', name: 'search_skills', arguments: '{}' }).model?.error).toBe(
      'tool_not_available',
    );
  }
  expect(surface(restored, d.slice(0, 1), scope).result.decode(lookup).model?.error).toBe(
    'tool_not_available',
  );
  expect(
    surface(new SessionPrefix(), d.slice(0, 1), scope).result.decode(lookup).model?.error,
  ).toBe('invalid_tool_arguments');
  const skills = surface(new SessionPrefix(), d.slice(1));
  expect(skills.result.tools.map((t) => t.id)).toEqual(['search_tools']);
  expect(skills.result.tools[0]!.inputSchema).toMatchObject({
    properties: { type: { type: 'string', enum: ['skill'] } },
  });
  expect(skills.result.decode(lookup).name).toBe('skills.search');
  expect(skills.result.decode(call({ type: 'tool', query: 'guide' })).model?.error).toBe(
    'tool_not_available',
  );
  expect(
    skills.result.decode({ id: 'old', name: 'search_skills', arguments: '{}' }).model?.error,
  ).toBe('tool_not_available');
  const skillsRestored = new SessionPrefix();
  skillsRestored.restore(skills.snapshot);
  expect(surface(skillsRestored, d.slice(1)).result.decode(lookup).name).toBe('skills.search');
  const metadata = skills.snapshot.metadata;
  if (!metadata.context) throw new Error('missing fixture context');
  const oldSnapshot: ModelInputSnapshot = {
    ...skills.snapshot,
    metadata: {
      ...metadata,
      context: {
        ...metadata.context,
        toolBindingIds: ['skills.search'],
        toolSurface: [{ ...skills.result.tools[0]!, id: 'search_skills' }],
      },
    },
  };
  const original = JSON.stringify(oldSnapshot);
  const legacy = new SessionPrefix();
  legacy.restore(oldSnapshot);
  const migrated = surface(legacy, d.slice(1)).result;
  expect(migrated.tools.map((t) => t.id)).toEqual(['search_tools']);
  expect(migrated.decode(lookup).name).toBe('skills.search');
  expect(JSON.stringify(oldSnapshot)).toBe(original);
});

test('a full remote page survives local discovery; an evicted name is marked for exact lookup and can be reloaded', async () => {
  const d: [string, string, string][] = [
    ['mcp.tools.search', 'search_mcp', 'builtin.mcp.discovery'],
    ['visualize', 'visualize', 'builtin.visualize'],
  ];
  for (let i = 0; i < 21; i++) d.push(['proxy.' + i, 'vault_' + i, 'builtin.mcp.remote.notes']);
  const scope = { selected: ['notes'], cached: ['notes'] };
  const p = new SessionPrefix();
  const first = surface(p, d, scope);
  const remote = (i: number) => ({
    modelName: 'vault_' + i,
    serverId: 'notes',
    definitionVersion: '1',
    inputSchema: { type: 'object', properties: {} },
  });
  const load = (items: object[]) =>
    p.loadTools(JSON.stringify({ source: 'selected_tools', status: 'matched', items }));
  load(Array.from({ length: 20 }, (_, i) => remote(i)));
  load([
    {
      modelName: 'visualize',
      definitionVersion: '1',
      inputSchema: { type: 'object', properties: {} },
    },
  ]);
  const both = surface(p, d, scope);
  expect(both.result.tools.map((t) => t.id)).toContain('vault_0');
  expect(both.result.tools.map((t) => t.id)).toContain('visualize');
  const found = await searchMcpCatalogue(
    [
      {
        serverId: 'notes',
        label: 'notes',
        async assertFresh() {},
        tools: [
          {
            id: 'proxy.20',
            version: '1',
            model: { name: 'vault_20' },
            description: 'other tool',
            inputSchema: { type: 'object', properties: {} },
            async execute() {
              throw Error('unexpected invocation');
            },
          },
        ],
      },
    ],
    { name: 'vault_20' },
    new AbortController().signal,
    [],
    p.catalogue,
  );
  expect(JSON.parse(presentMcpSearch(JSON.parse(found.content)))).toMatchObject({
    no_longer_loaded: [
      { name: 'vault_0', description: 'same', reload_arguments: { type: 'tool', name: 'vault_0' } },
    ],
    next_step: expect.stringContaining('exact name'),
  });
  p.loadTools(found.content);
  const after = surface(p, d, scope);
  const restored = new SessionPrefix();
  restored.restore(first.snapshot, after.snapshot);
  const call = { id: 'use', name: 'vault_0', arguments: '{}' };
  const content = JSON.stringify({
    source: 'selected_tools',
    items: [{ name: 'vault_0', loading: 'on_demand' }],
  });
  const history: ModelMessage[] = [
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 's', name: 'search_tools', arguments: '{}' }],
    },
    { role: 'tool', toolCallId: 's', content },
  ];
  for (const s of [after.result, surface(restored, d, scope).result]) {
    expect(s.decode(call).model?.error).toBe('tool_not_available');
    expect(s.messages(history)[1]!.content).toBe(content);
    expect(history[1]!.content).toBe(content);
  }
  load([remote(0)]);
  const again = surface(p, d, scope).result;
  expect(again.decode(call).name).toBe('proxy.0');
  expect(again.messages(history)[1]!.content).toBe(content);
});

test('read-only list directories ranks the directory operation ahead of unrelated restrictions', () => {
  const rows = [
    ['vault_read', 'Read a vault file'],
    ['vault_write', 'Create a file. Text only.'],
    ['tag_list', 'List tags'],
    ['vault_list', 'List files and subdirectories inside a vault directory'],
  ].map(([name, description]) => ({
    modelName: name!,
    remoteName: name!,
    definitionId: name!,
    definitionVersion: '1',
    description: description!,
    inputSchema: {},
  }));
  expect(rankTools(rows, { query: 'read-only list directories' })[0]?.modelName).toBe('vault_list');
  expect(rankTools(rows, { query: 'vault_read' })[0]?.modelName).toBe('vault_read');
});

test('trusted new-result normalization cannot be overwritten by a cold sealed raw tool prefix', () => {
  const prefix = new SessionPrefix();
  const system: ModelMessage = { role: 'system', content: 'Same system', sourceIds: ['system'] };
  const user: ModelMessage = { role: 'user', content: 'Original user', sourceIds: ['u'] };
  const assistant: ModelMessage = {
    role: 'assistant',
    content: '',
    sourceIds: ['a'],
    toolCalls: [{ id: 'call', name: 'fixture.read', arguments: '{}' }],
  };
  const original: ModelMessage = {
    role: 'tool',
    content: 'legacy image as raw base64'.repeat(1000),
    sourceIds: ['t'],
    toolCallId: 'call',
  };
  const prior = [system, user, assistant, original];
  prefix.append(prior, [user, assistant, original]);
  prefix.remember(prior);
  const fresh = markBudgetedToolPresentation({
    ...original,
    content: 'Native media receipt; original retained by host',
  });
  const next = [user, assistant, fresh];
  const result = prefix.append([system, ...next], next);
  expect(result).toEqual([system, user, assistant, fresh]);
  expect(original.content).toContain('legacy image as raw base64');
});

test('a restored mailbox requires matching internal and public declarations without rewriting history', () => {
  const extension = createTaskExtension({
    roles: [{ id: 'general', configurationId: 'general', description: 'General' }],
  });
  const message = extension.tools!.find((t) => t.id === 'task.message')!;
  const bindings: ScopedBindings = {
    extensions: [extension],
    tools: new Map([[message.id, message]]),
    jobs: new Map(),
    retain: () => async () => {},
  };
  const request: ModelRequest = {
    modelId: 'fixture',
    requestId: 'm',
    messages: [],
    tools: [
      {
        id: message.id,
        description: message.description,
        definitionVersion: message.version,
        inputSchema: message.inputSchema,
      },
    ],
  };
  const live = createModelToolSurface(request, bindings.tools);
  for (const drift of ['none', 'owner', 'description', 'schema', 'parameter']) {
    const original = { ...structuredClone(request.tools[0]!) };
    const advertised = structuredClone(live.tools[0]!);
    if (drift === 'description') original.description += ' changed';
    if (drift === 'schema') (advertised.inputSchema as Record<string, unknown>).required = [];
    if (drift === 'parameter')
      (original.inputSchema.properties as Record<string, unknown>).extra = { type: 'boolean' };
    const old = {
      request: { ...request, tools: [original] },
      metadata: {
        assembly: {
          tools: [{ id: message.id, extensionId: drift === 'owner' ? 'custom' : extension.id }],
        },
        context: { toolSurface: [advertised], toolBindingIds: [message.id] },
      },
    } as unknown as ModelInputSnapshot;
    const copy = structuredClone(old);
    const prefix = new SessionPrefix(true);
    prefix.restore(old);
    const current = prefix.surface(live, request, bindings);
    const send = (args: object) =>
      current.decode({ id: 'one', name: 'send_agent_message', arguments: JSON.stringify(args) });
    const mail = send({ message: 'status' });
    if (drift === 'none') {
      expect(mail.name).toBe('task.message');
      expect(JSON.parse(mail.arguments)).toEqual({ content: 'status' });
      expect(current.tools).toEqual(live.tools);
      expect(send({ message: 'status', extra: true }).model?.error).toBe('invalid_tool_arguments');
    } else expect(mail.model?.error).toBe('tool_not_available');
    expect(old).toEqual(copy);
  }
});

test('loss of discovery keeps still-bound deferred local tools reachable without importing unrelated declarations', () => {
  const search: [string, string, string] = [
    'mcp.tools.search',
    'search_mcp',
    'builtin.mcp.discovery',
  ];
  const graph: [string, string, string] = ['visualize', 'visualize', 'builtin.visualize'];
  const file: [string, string, string] = ['files.write', 'write_file', 'builtin.files'];
  const warm = new SessionPrefix();
  const first = surface(warm, [graph, file, search]);
  expect(first.result.tools.map((t) => t.id)).toEqual(['write_file', 'search_tools']);
  const cold = new SessionPrefix();
  cold.restore(first.snapshot);
  for (const prefix of [warm, cold]) {
    const reduced = surface(
      prefix,
      [graph, ['custom', 'invented', 'custom']],
      undefined,
      true,
    ).result;
    expect(reduced.tools.map((t) => t.id)).toEqual(['visualize']);
    expect(
      reduced.decode({ id: 'one', name: 'visualize', arguments: '{}' }).model?.error,
    ).toBeUndefined();
    expect(reduced.decode({ id: 'two', name: 'write_file', arguments: '{}' }).model?.error).toBe(
      'tool_not_available',
    );
    expect(surface(prefix, [graph, file, search]).result.tools).toEqual(first.result.tools);
  }
});
