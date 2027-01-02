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
  'skills.search': ['builtin.skills', 'search_skills'],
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
function makeSearch(skills: boolean): ModelTool {
  return {
    id: 'search_tools',
    definitionVersion: '1',
    description:
      'Find and load executable functions missing from the current tool list, including visualization, image generation, worktrees and connected apps. Search again with this same function for each lookup or page. type=tool (default) finds built-in, plugin and MCP functions. Use query for purpose, name for an exact function, or server_name alone for a service. Tool pages default to 5, maximum 20. For another page repeat the filters with cursor=next_cursor. Call the exact declared function directly. If no longer listed, look up its name again. Never substitute another operation. ' +
      (skills
        ? 'Use type=skill only for SKILL.md workflow guides. Copy the user’s exact keyword or guide name into query without describing the task. It accepts query, limit and cursor. Pass a returned skill_id to load_skill for instructions. '
        : '') +
      'Use type=source to list MCP servers. For type=resource or prompt, first use server_id from that list to connect; then search the catalogue using only type, connection_ref and optional query. Omit server_id, server_name, source and name when using connection_ref. Never guess IDs.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      not: { required: ['server_name', 'server_id'] },
      if: {
        required: ['type'],
        properties: { type: { enum: skills ? ['source', 'skill'] : ['source'] } },
      },
      else: { properties: { limit: { maximum: 20 } } },
      properties: {
        type: {
          type: 'string',
          enum: ['tool', 'source', 'resource', 'prompt', ...(skills ? ['skill'] : [])],
          ...(skills
            ? {
                description:
                  'tool for actions including charts and app operations; skill for written SKILL.md guides only. Choose separately for each lookup.',
              }
            : {}),
        },
        ...(skills
          ? {
              inspect: {
                type: 'string',
                enum: ['project'],
                description:
                  'With type=skill only, use project when the user asks to inspect the current project Skill catalogue, including disabled or unavailable entries. Omit for ordinary discovery.',
              },
            }
          : {}),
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
            'Use concise keywords. Copy any supplied search string verbatim, without adding instructions or a description of how to search.',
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
          description:
            'For resource or prompt catalogue lookup only. Use with type and optional query, without other selectors.',
        },
        cursor: {
          type: 'string',
          minLength: 1,
          maxLength: 4096,
          description:
            'Copy next_cursor from the last result of this same type. Keep all filters unchanged.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description:
            'Omit unless requested. For functions limit must be 1–20. Only directory listings of sources or guides can use 100.',
        },
      },
    },
  };
}
const search = makeSearch(false);
const withSkills = makeSearch(true);
// The same synthetic entry can exist without any MCP discovery binding. Only
// advertise the capabilities that are selected; the leaf still owns execution.
const skillOnly: ModelTool = {
  id: search.id,
  definitionVersion: search.definitionVersion,
  description:
    'Find available SKILL.md workflow guides by ID, name or description. Use type=skill, optional query, limit and cursor. Pass an exact returned skill_id to load_skill for instructions. For explicit project catalogue inspection use inspect=project. Built-in Skills are listed separately.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['type'],
    properties: {
      type: { type: 'string', enum: ['skill'] },
      query: { type: 'string', minLength: 1, maxLength: 256 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      cursor: { type: 'string', minLength: 1, maxLength: 80 },
      inspect: { type: 'string', enum: ['project'] },
    },
  },
};
const invoke: ModelTool = {
  id: 'call_tool',
  definitionVersion: '1',
  description:
    'Read an MCP resource or get an MCP prompt. Copy the resource_ref or prompt_ref into name. Only prompts accept arguments with string values. For ordinary tools use the declared function directly.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'name'],
    properties: {
      type: { type: 'string', enum: ['resource', 'prompt'] },
      name: { type: 'string', minLength: 1, maxLength: 4096 },
      arguments: { type: 'object', additionalProperties: { type: 'string' } },
    },
  },
};

// Refresh only synthetic declarations on resume. Tool calls in transcript
// history still use their original names and arguments.
function supportsSkillLookup(tool: ModelTool | undefined) {
  const type = record(record(tool?.inputSchema?.properties as Json).type);
  return Array.isArray(type.enum) && type.enum.includes('skill');
}
export function restoredGateway(binding: string, tool: ModelTool, mergeLegacySkill = false) {
  if (binding === searchBinding && tool.id === 'search_skills') return skillOnly;
  if (binding === searchBinding && tool.id === search.id) {
    const types = record(record(tool.inputSchema?.properties as Json).type).enum;
    if (Array.isArray(types) && types.length === 1 && types[0] === 'skill') return skillOnly;
    return supportsSkillLookup(tool) || mergeLegacySkill ? withSkills : search;
  }
  if (binding === callBinding && tool.id === invoke.id) return invoke;
  return tool;
}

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
    add(enabled.has('skills.search') ? withSkills : search, searchBinding);
  else if (enabled.has('skills.search')) add(skillOnly, searchBinding);
  if (enabled.has('mcp.resources.read') || enabled.has('mcp.prompts.get')) add(invoke, callBinding);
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
  gateway: ModelTool | undefined,
): ToolCall | undefined {
  const searching = call.name === search.id && binding === searchBinding;
  if (!searching && !(call.name === invoke.id && binding === callBinding)) return;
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
    return reject();
  }
  if (
    input.query !== undefined &&
    (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 256)
  )
    return reject();
  // A skill-only declaration must not acquire an MCP discovery capability.
  const types = record(record(gateway?.inputSchema?.properties as Json).type).enum;
  if (Array.isArray(types) && types.length === 1 && types[0] === 'skill' && type !== 'skill')
    return reject('tool_not_available');
  if (type === 'skill') {
    if (
      !supportsSkillLookup(gateway) ||
      call.name !== search.id ||
      !keys('query', 'limit', 'cursor', 'inspect') ||
      (input.inspect !== undefined && input.inspect !== 'project') ||
      (input.cursor !== undefined &&
        (typeof input.cursor !== 'string' || !/^([a-f0-9]{64})\.[1-9]\d*$/.test(input.cursor))) ||
      (input.limit !== undefined &&
        (typeof input.limit !== 'number' ||
          !Number.isInteger(input.limit) ||
          input.limit < 1 ||
          input.limit > 100))
    )
      return reject();
    return route('skills.search', input);
  }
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
    if (!matches.length) {
      // The owner may know an exact workspace source that is awaiting admission.
      // Querying it must not dispatch a connection or broaden the selected catalogue.
      if (
        call.name === search.id &&
        input.source !== 'plugin' &&
        input.cursor === undefined &&
        keys('server_name', 'query', 'name', 'limit', 'source') &&
        valid('mcp.sources.list')
      )
        return route('mcp.sources.list', {});
      return reject(call.name === search.id ? 'source_not_found' : 'tool_not_available');
    }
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
  const managed = eligible.some(
    (item) => record(item).id === target && record(item).clientManaged === true,
  );
  if (type === 'resource' || type === 'prompt') {
    const list = type === 'resource' ? 'mcp.resources.list' : 'mcp.prompts.list';
    if (!valid(list)) return reject('tool_not_available');
    if (input.connection_ref !== undefined)
      return keys('connection_ref', 'query')
        ? route(list, { connection_ref: input.connection_ref })
        : reject();
    if (!keys('server_id', 'query') || typeof target !== 'string') return reject();
    if (managed) {
      const fact = Array.isArray(catalogue.cached)
        ? catalogue.cached.map(record).find((row) => row.serverId === target)
        : undefined;
      return typeof fact?.profileReadRef === 'string'
        ? route(list, { connection_ref: fact.profileReadRef })
        : reject('tool_not_available');
    }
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
    managed ||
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
