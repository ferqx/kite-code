import type { ModelTool, ModelToolCall } from '@kite-ai/ai';
import type { createModelToolSurface } from '../model-tools';
import { AgentError, type Json, type ToolCall } from '../storage/types';

type Surface = ReturnType<typeof createModelToolSurface>;
const routes = {
  'mcp.sources.list': ['builtin.mcp.sources', 'list_mcp_sources'],
  'mcp.tools.search': ['builtin.mcp.discovery', 'search_mcp'],
  'mcp.connect': ['builtin.mcp', 'connect_mcp_server'],
  'mcp.catalogue.refresh': ['builtin.mcp', 'refresh_mcp_catalogue'],
  'mcp.resources.list': ['builtin.mcp', 'list_mcp_resources'],
  'mcp.resources.read': ['builtin.mcp', 'read_mcp_resource'],
  'mcp.prompts.list': ['builtin.mcp', 'list_mcp_prompts'],
  'mcp.prompts.get': ['builtin.mcp', 'get_mcp_prompt'],
} as const;
type Route = keyof typeof routes;
export const searchBinding = 'builtin.mcp.discovery/search_mcp';
export const callBinding = 'builtin.mcp.discovery/call_mcp';
const search: ModelTool = {
  id: 'search_mcp',
  definitionVersion: '1',
  description:
    'Discover MCP capabilities. Start with query alone for tools. Use type source with optional query and cursor to find servers, connected first. Kite connects one source on demand. Never guess server_id. For resource or prompt catalogues, set type explicitly and copy connection_ref from a prior search. If missing, request that type first and repeat with the returned connection_ref. Only these types enumerate remote catalogues.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['tool', 'source', 'resource', 'prompt'] },
      query: {
        type: 'string',
        minLength: 1,
        maxLength: 256,
        description:
          'Required for tool search. Optional filter for sources, resources and prompts.',
      },
      server_name: {
        type: 'string',
        minLength: 1,
        maxLength: 256,
        description:
          'Optional exact MCP server name for tool search only. For duplicate names use server_id instead.',
      },
      server_id: {
        type: 'string',
        pattern: '^[A-Za-z0-9_-]{1,128}$',
        description: 'Omit by default. Only use a returned ID to select one source.',
      },
      connection_ref: {
        type: 'string',
        pattern: '^mc_[A-Za-z0-9_-]+$',
        maxLength: 4096,
      },
      cursor: {
        type: 'string',
        minLength: 1,
        maxLength: 4096,
        description: 'Source directory only.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description: 'Up to 20 tools or 100 sources.',
      },
    },
  },
};
const invoke: ModelTool = {
  id: 'call_mcp',
  definitionVersion: '1',
  description:
    'Use a search_mcp result. For tools, copy name and supply arguments matching input_schema. For resource or prompt, pass the exact resource_ref or prompt_ref as name. Resources take no arguments. Prompt arguments are strings.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['name'],
    properties: {
      type: { type: 'string', enum: ['tool', 'resource', 'prompt'] },
      name: { type: 'string', minLength: 1, maxLength: 4096 },
      arguments: { type: 'object', additionalProperties: true },
    },
  },
};

export function projectMcp(live: Surface, owners: ReadonlyMap<string, string>) {
  const tools: ModelTool[] = [];
  const ids: string[] = [];
  const enabled = new Set<string>();
  live.tools.forEach((tool, index) => {
    const id = live.bindingIds[index]!;
    const owner = owners.get(id);
    if (owner?.startsWith('builtin.mcp.remote.')) return;
    if (Object.hasOwn(routes, id) && owner === routes[id as Route][0]) {
      enabled.add(id);
      return;
    }
    tools.push(tool);
    ids.push(id);
  });
  const add = (tool: ModelTool, id: string) => {
    if (tools.some((t) => t.id === tool.id)) throw new AgentError('model_tool_name_collision');
    tools.push(tool);
    ids.push(id);
  };
  if (
    ['mcp.sources.list', 'mcp.tools.search', 'mcp.resources.list', 'mcp.prompts.list'].some((id) =>
      enabled.has(id),
    )
  )
    add(search, searchBinding);
  if (['mcp.tools.search', 'mcp.resources.read', 'mcp.prompts.get'].some((id) => enabled.has(id)))
    add(invoke, callBinding);
  return { tools, ids };
}

const object = (v: Json | undefined): v is Record<string, Json> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const record = (v: Json | undefined) => (object(v) ? v : {});

export function decodeMcp(
  call: ModelToolCall,
  binding: string | undefined,
  live: Surface,
  snapshot: Json | undefined,
  owners: ReadonlyMap<string, string>,
  unchanged: (id: string) => boolean,
): ToolCall | undefined {
  const searching = call.name === search.id && binding === searchBinding;
  if (!searching && !(call.name === invoke.id && binding === callBinding)) return;
  const reject = (
    error: 'invalid_tool_arguments' | 'tool_not_available' = 'invalid_tool_arguments',
  ): ToolCall => ({
    id: call.id,
    name: call.name,
    arguments: call.arguments,
    model: { name: call.name, error },
  });
  let raw: Json;
  try {
    raw = JSON.parse(call.arguments);
  } catch {
    return reject();
  }
  if (!object(raw)) return reject();
  const { type = 'tool', ...input } = raw;
  const keys = (...allowed: string[]) => Object.keys(input).every((k) => allowed.includes(k));
  const valid = (id: Route) =>
    owners.get(id) === routes[id][0] && live.bindingIds.includes(id) && unchanged(id);
  const seal = (decoded: ToolCall): ToolCall =>
    decoded.model?.error
      ? reject(decoded.model.error)
      : { ...decoded, model: { name: call.name, mcpEnvelope: call.arguments } };
  const route = (id: Route, args: Record<string, Json>) => {
    if (!valid(id)) return reject('tool_not_available');
    const decoded = live.decode({
      id: call.id,
      name: routes[id][1],
      arguments: JSON.stringify(args),
    });
    return decoded.name === id ? seal(decoded) : reject('tool_not_available');
  };
  if (!searching) {
    if (
      !keys('name', 'arguments') ||
      typeof input.name !== 'string' ||
      (input.arguments !== undefined && !object(input.arguments))
    )
      return reject();
    const args = input.arguments ?? {};
    if (type === 'resource')
      return Object.keys(args).length
        ? reject()
        : route('mcp.resources.read', { resource_ref: input.name });
    if (type === 'prompt')
      return route('mcp.prompts.get', {
        prompt_ref: input.name,
        arguments: args,
      });
    if (type !== 'tool' || !/^mcp_[a-z0-9_]{1,60}$/.test(input.name)) return reject();
    if (!valid('mcp.tools.search')) return reject('tool_not_available');
    const remote = live.decode({
      id: call.id,
      name: input.name,
      arguments: JSON.stringify(args),
    });
    if (!owners.get(remote.name)?.startsWith('builtin.mcp.remote.'))
      return reject('tool_not_available');
    return seal(remote);
  }
  if (
    input.query !== undefined &&
    (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 256)
  )
    return reject();
  if (type === 'source') {
    if (!keys('limit', 'cursor', 'query')) return reject();
    // The sealed search envelope carries the filter. Keep the original directory binding.
    delete input.query;
    return route('mcp.sources.list', input);
  }
  if (
    input.server_id !== undefined &&
    (typeof input.server_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.server_id))
  )
    return reject();
  const catalogue = record(record(snapshot).catalogue);
  const selected = Array.isArray(catalogue.selected) ? catalogue.selected : [];
  if (input.server_name !== undefined) {
    const name = input.server_name;
    if (
      type !== 'tool' ||
      input.server_id !== undefined ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 256
    )
      return reject();
    const matches = selected.filter((entry) => {
      const server = record(entry);
      return (server.name ?? server.id) === name;
    });
    if (!matches.length) return reject('tool_not_available');
    if (matches.length !== 1) return reject();
    const id = record(matches[0]).id;
    if (typeof id !== 'string') return reject('tool_not_available');
    delete input.server_name;
    input.server_id = id;
  }
  const target = input.server_id ?? (selected.length === 1 ? record(selected[0]).id : undefined);
  if (type === 'resource' || type === 'prompt') {
    const list = type === 'resource' ? 'mcp.resources.list' : 'mcp.prompts.list';
    if (!valid(list)) return reject('tool_not_available');
    if (input.connection_ref !== undefined)
      return keys('connection_ref', 'query')
        ? route(list, { connection_ref: input.connection_ref })
        : reject();
    if (!keys('server_id', 'query') || typeof target !== 'string') return reject();
    return route('mcp.connect', { server_id: target });
  }
  if (type !== 'tool' || !keys('query', 'server_id', 'limit') || typeof input.query !== 'string')
    return reject();
  const result = route('mcp.tools.search', input);
  if (
    result.model?.error ||
    typeof target !== 'string' ||
    !Array.isArray(catalogue.cached) ||
    catalogue.cached.some((item) => record(item).serverId === target) ||
    !valid('mcp.connect')
  )
    return result;
  return route('mcp.connect', { server_id: target });
}
