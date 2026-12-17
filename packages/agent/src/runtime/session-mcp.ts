import type { ModelTool, ModelToolCall } from '@kite-ai/ai';
import type { createModelToolSurface } from '../model-tools';
import { AgentError, type Json, type ToolCall } from '../storage/types';
import {
  type DiscoveryCatalogue,
  deferred,
  localCandidates,
  rankTools,
  type ToolFilter,
} from './tool-discovery';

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
  id: 'search_tools',
  definitionVersion: '1',
  description:
    'Find and load built-in, plugin and MCP tools including worktree, visualization and image tools. For a named app or integration, search its dedicated tools before desktop control or shell commands. Use query for ranked matches, name for an exact tool, or server_name alone for a service. Never send both server_name and server_id. For each next page repeat the filters with cursor=next_cursor. returned_count counts this page only. Call a declared function directly by its returned name using input_schema. Use call_tool only as a fallback when the function is absent and the result permits it. Use type=source to list servers, optionally with source=plugin or source=mcp, query and cursor. Use type=tool (default) for their tools. Kite connects one source on demand. Never guess server_id. For resource or prompt catalogues, set type explicitly and copy connection_ref from a prior search. If missing, request that type first and repeat with the returned connection_ref. Only these types enumerate remote catalogues.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    not: { required: ['server_name', 'server_id'] },
    if: { required: ['type'], properties: { type: { const: 'source' } } },
    else: { properties: { limit: { maximum: 20 } } },
    properties: {
      type: { type: 'string', enum: ['tool', 'source', 'resource', 'prompt'] },
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 256,
        description: 'Exact public or remote tool name.',
      },
      source: {
        type: 'string',
        enum: ['builtin', 'mcp', 'plugin'],
        description:
          'Filter tools by origin. For type=source only mcp and plugin apply. MCP includes plugin servers.',
      },
      query: {
        type: 'string',
        minLength: 1,
        maxLength: 256,
        description:
          'Search by purpose. Provide query, name, source or an exact server selector. Optional filter for sources, resources and prompts.',
      },
      server_name: {
        type: 'string',
        minLength: 1,
        maxLength: 256,
        description:
          'Exact service name, then unique case-insensitive match. Add query to filter tools. For duplicate names use server_id instead.',
      },
      server_id: {
        type: 'string',
        pattern: '^[A-Za-z0-9_-]{1,128}$',
        description: 'Use only a returned ID. Never combine with server_name.',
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
        description: 'For tool or source pages, copy next_cursor and keep the same filters.',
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
  id: 'call_tool',
  definitionVersion: '1',
  description:
    'Invoke a search_tools result when its function is not directly available. For tools, pass only name and arguments. Put all tool parameters, including any description, inside arguments following input_schema. For resource or prompt, pass the exact resource_ref or prompt_ref as name. Resources take no arguments. Prompt arguments are strings.',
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

export function projectMcp(
  live: Surface,
  owners: ReadonlyMap<string, string>,
  catalogue?: DiscoveryCatalogue,
) {
  const canSearch =
    live.bindingIds.includes('mcp.tools.search') &&
    owners.get('mcp.tools.search') === 'builtin.mcp.discovery';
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
    if (canSearch && owner && catalogue) {
      const lazy = deferred(owner, tool.id);
      catalogue.local.push({
        tool,
        source: owner.startsWith('builtin.') ? 'builtin' : 'plugin',
        available: !lazy,
        deferred: lazy,
      });
      if (lazy) return;
    }
    tools.push(tool);
    ids.push(id);
  });
  const add = (tool: ModelTool, id: string) => {
    if (live.tools.some((t, i) => t.id === tool.id && !enabled.has(live.bindingIds[i]!)))
      throw new AgentError('model_tool_name_collision');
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
  discovery: DiscoveryCatalogue,
): ToolCall | undefined {
  const searching =
    (call.name === search.id || call.name === 'search_mcp') && binding === searchBinding;
  if (
    !searching &&
    !((call.name === invoke.id || call.name === 'call_mcp') && binding === callBinding)
  )
    return;
  const reject = (
    error: NonNullable<ToolCall['model']>['error'] = 'invalid_tool_arguments',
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
    if (
      type === 'tool' &&
      call.name === invoke.id &&
      discovery.local.some((item) => item.tool.id === input.name && item.deferred)
    ) {
      const decoded = live.decode({
        id: call.id,
        name: input.name,
        arguments: JSON.stringify(args),
      });
      return unchanged(decoded.name) ? seal(decoded) : reject('tool_not_available');
    }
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
    if (
      !keys('limit', 'cursor', 'query', 'source') ||
      (input.source !== undefined &&
        (call.name !== search.id || (input.source !== 'plugin' && input.source !== 'mcp')))
    )
      return reject();
    delete input.source;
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
  if (
    type === 'tool' &&
    (input.name !== undefined || input.source !== undefined) &&
    (call.name !== search.id ||
      (input.name !== undefined && (typeof input.name !== 'string' || !input.name.trim())) ||
      (input.source !== undefined && !['builtin', 'mcp', 'plugin'].includes(String(input.source))))
  )
    return reject();
  if (
    type === 'tool' &&
    input.limit !== undefined &&
    (typeof input.limit !== 'number' ||
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 20)
  )
    return reject();
  if (input.source === 'builtin' && input.server_name !== undefined) return reject();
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
    const candidates = selected.filter((entry) => {
      const server = record(entry);
      return input.source !== 'plugin' || server.plugin === true;
    });
    const serverName = (entry: Json) => record(entry).name ?? record(entry).id;
    const exact = candidates.filter((entry) => serverName(entry) === name);
    const matches = exact.length
      ? exact
      : candidates.filter((entry) => {
          const value = serverName(entry);
          return typeof value === 'string' && value.toLowerCase() === name.toLowerCase();
        });
    if (!matches.length)
      return reject(call.name === search.id ? 'source_not_found' : 'tool_not_available');
    if (matches.length !== 1)
      return reject(call.name === search.id ? 'ambiguous_source' : 'invalid_tool_arguments');
    const id = record(matches[0]).id;
    if (typeof id !== 'string') return reject('tool_not_available');
    delete input.server_name;
    input.server_id = id;
  }
  if (input.source === 'builtin' && input.server_id !== undefined) return reject();
  const eligible = selected.filter(
    (item) =>
      input.source !== 'builtin' && (input.source !== 'plugin' || record(item).plugin === true),
  );
  if (
    input.source === 'plugin' &&
    input.server_id !== undefined &&
    !eligible.some((item) => record(item).id === input.server_id)
  )
    return reject('source_not_found');
  const target = input.server_id ?? (eligible.length === 1 ? record(eligible[0]).id : undefined);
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
  if (
    type !== 'tool' ||
    !keys('query', 'server_id', 'limit', 'source', 'name', 'cursor') ||
    (input.cursor !== undefined && call.name !== search.id) ||
    (input.query === undefined &&
      input.server_id === undefined &&
      input.name === undefined &&
      input.source === undefined)
  )
    return reject();
  const result = route('mcp.tools.search', input);
  if (result.model?.error) return result;
  if (
    input.cursor !== undefined ||
    typeof target !== 'string' ||
    !Array.isArray(catalogue.cached) ||
    catalogue.cached.some((item) => record(item).serverId === target) ||
    !valid('mcp.connect')
  )
    return result;
  // A weak match on "search" in a local tool must not hide an explicitly named service.
  if (call.name === search.id && input.server_id === undefined && input.source !== 'mcp') {
    const filter = input as ToolFilter;
    const server = record(eligible[0]);
    const label = server.name ?? server.id;
    const mentionsServer =
      typeof label === 'string' &&
      filter.query?.toLowerCase().split(/\s+/).includes(label.toLowerCase());
    if (!mentionsServer && rankTools(localCandidates(discovery, filter), filter).length)
      return result;
  }
  return route('mcp.connect', { server_id: target });
}
