import { createHash } from 'node:crypto';
import type { Json, ToolDefinition } from '../extensions';
import { canonicalJson } from '../json';
import {
  type DiscoveryCatalogue,
  evictedTools,
  localCandidates,
  rankTools,
  type ToolFilter,
} from '../runtime/tool-discovery';

export const mcpToolsSearchId = 'mcp.tools.search';
export const mcpToolsSearchExtensionId = 'builtin.mcp.discovery';
export interface McpSearchSource {
  readonly titles?: ReadonlyMap<string, string>;
  readonly names?: ReadonlyMap<string, string>;
  readonly serverId: string;
  readonly label: string;
  readonly tools: readonly ToolDefinition[];
  /** A managed source refreshes only on a matching search, never on an unrelated model step. */
  refresh?(): void;
  /** Checks the exact captured local publication; never connects or issues a remote RPC. */
  assertFresh(): Promise<void>;
}
/** One Model step's real selected, published catalogue; names and IDs are never reconstructed. */
export function createMcpToolsSearchTool(
  storeId: string,
  sessionId: string,
  sources: readonly McpSearchSource[],
  runId?: string,
  selectedServerIds?: readonly string[],
  managedServerIds?: ReadonlySet<string>,
): ToolDefinition {
  return {
    id: mcpToolsSearchId,
    version: '1',
    model: { name: 'search_mcp', snakeCase: true, resultVersion: '1' },
    formatModelResult({ result }) {
      if (result.outcome !== 'succeeded') return;
      const details = result.details as Record<string, Json>;
      if (!Array.isArray(details.items)) return;
      return presentMcpSearch(details, managedServerIds);
    },
    description: selectedServerIds
      ? 'Search MCP tools by name or purpose. Start with query alone. Kite opens a single selected source on demand after authorization. When multiple sources exist, use only an exact server_id returned by search_mcp with type source or unconnected_server_ids. Pass the returned name and arguments to call_mcp.'
      : 'Search this step’s actual selected MCP tool catalogue. Returns selected server IDs, callable model names, descriptions and input schemas without connecting or invoking tools.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      ...(selectedServerIds
        ? {
            anyOf: [
              { required: ['query'] },
              { required: ['serverId'] },
              { required: ['name'] },
              { required: ['source'] },
            ],
          }
        : { required: ['query'] }),
      properties: {
        ...(selectedServerIds
          ? {
              cursor: { type: 'string', minLength: 1, maxLength: 4096 },
              name: { type: 'string', minLength: 1, maxLength: 256 },
              source: { type: 'string', enum: ['builtin', 'mcp', 'plugin'] },
              serverId: {
                type: 'string',
                description: 'Omit by default. Never guess a server ID from its display name.',
                pattern: '^[A-Za-z0-9_-]{1,128}$',
              },
            }
          : {}),
        query: { type: 'string', minLength: 1, maxLength: 256 },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
      },
    },
    async execute(input, context) {
      const request = input as ToolFilter;
      const own = await context.getExecution(context.executionId);
      if (
        own?.kind !== 'tool' ||
        own.originStoreId !== storeId ||
        own.sessionId !== sessionId ||
        (runId !== undefined && (context.runId !== runId || own.runId !== runId)) ||
        context.sessionId !== sessionId ||
        own.definitionVersion !== '1' ||
        typeof own.definitionId !== 'string' ||
        ![mcpToolsSearchId, `${mcpToolsSearchExtensionId}/${mcpToolsSearchId}`].includes(
          own.definitionId,
        )
      )
        return { outcome: 'failed', content: 'mcp_search_scope_unverifiable' };
      return searchMcpCatalogue(
        sources,
        request,
        context.signal,
        selectedServerIds?.filter(
          (id) =>
            (!request.serverId || request.serverId === id) &&
            !sources.some((source) => source.serverId === id),
        ) ?? [],
        context.discovery,
        context.sessionId,
      );
    },
  };
}

function searchNextStep(status: Json | undefined, items: Json[]) {
  if (status === 'incomplete')
    return 'Results are incomplete. Check the source before choosing a tool.';
  if (items.length)
    return 'A lookup is complete without executing its results. Only for a requested action, call the matching declared function directly. If absent, search again by exact name.';
  if (status === 'unconnected')
    return 'Search again with one server_id from unconnected_server_ids to request its tools.';
  return 'No matching tool. For a known service, use search_tools with type="tool" and its exact server_name, omitting query and name to list its tools. Otherwise try a shorter query or an exact tool name.';
}

export function presentMcpSearch(
  details: Record<string, Json>,
  managedServerIds?: ReadonlySet<string>,
) {
  const pending = details.unconnected_server_ids;
  const managed =
    details.status === 'unconnected' &&
    Array.isArray(pending) &&
    pending.length > 0 &&
    pending.every((id) => typeof id === 'string' && managedServerIds?.has(id));
  const items = details.items as Json[];
  const unified = details.source === 'selected_tools';
  return JSON.stringify({
    ...details,
    items: items.map((raw) => {
      const item = raw as Record<string, Json>;
      return {
        source: item.source,
        ...(unified
          ? {
              title: item.title,
              ...(item.available === false || item.serverId ? { loading: 'on_demand' } : {}),
            }
          : { available: item.available, input_schema: item.inputSchema }),
        server_id: item.serverId,
        server_name: item.serverName,
        name: item.modelName,
        description:
          unified && typeof item.description === 'string' && item.description.length > 240
            ? item.description.replace(/^(.{239}).{2,}$/su, '$1…')
            : item.description,
      };
    }),
    next_step: !unified
      ? undefined
      : details.no_longer_loaded
        ? 'This lookup is complete. Do not run a function just because it was found. For a requested operation in no_longer_loaded, call search_tools with its reload_arguments first. Use its exact name, never a substitute. If the user only wanted discovery, report the results.'
        : managed
          ? 'The selected services are not ready. Check their connection status in the client before trying again.'
          : searchNextStep(details.status, items),
  });
}

export async function searchMcpCatalogue(
  sources: readonly McpSearchSource[],
  request: ToolFilter,
  signal: AbortSignal,
  pending: readonly string[] = [],
  catalogue?: DiscoveryCatalogue,
  sessionId?: string,
): Promise<import('../extensions').ToolResult> {
  const candidates = localCandidates(catalogue, request);
  const items: Json[] = [];
  const unavailableSources: Json[] = [];
  let omittedMatches = 0;
  const allowed = (id: string) =>
    request.source !== 'builtin' &&
    (request.source !== 'plugin' || catalogue?.plugins.has(id)) &&
    (!request.serverId || request.serverId === id);
  pending = pending.filter(allowed);
  for (const source of sources) {
    if (!allowed(source.serverId)) continue;
    signal.throwIfAborted();
    try {
      await source.assertFresh();
      signal.throwIfAborted();
      source.refresh?.();
    } catch {
      signal.throwIfAborted();
      unavailableSources.push({
        serverId: source.serverId,
        code: 'mcp_catalogue_unavailable',
      });
      continue;
    }
    for (const tool of source.tools) {
      candidates.push({
        ...(catalogue ? { source: catalogue.plugins.has(source.serverId) ? 'plugin' : 'mcp' } : {}),
        serverId: source.serverId,
        serverName: source.label,
        modelName: tool.model?.name ?? tool.id,
        definitionId: tool.id,
        definitionVersion: tool.version,
        ...(source.titles?.has(tool.id) ? { title: source.titles.get(tool.id)! } : {}),
        ...(source.names?.has(tool.id) ? { remoteName: source.names.get(tool.id)! } : {}),
        description: tool.description,
        inputSchema: tool.inputSchema,
      });
    }
  }
  const ranked = rankTools(candidates, request);
  const limit = request.limit ?? (catalogue ? 5 : 10);
  // Availability changes when a page is loaded. Only bind stable identity and ordered matches.
  const digest = (offset: number) =>
    createHash('sha256')
      .update(
        canonicalJson([
          offset,
          sessionId ?? null,
          request.source ?? null,
          request.serverId ?? null,
          request.name ?? null,
          request.query ?? null,
          pending.slice(),
          ranked.map((row) => [
            row.serverId ?? null,
            row.source ?? null,
            row.definitionId,
            row.definitionVersion,
            row.modelName,
          ]),
        ]),
      )
      .digest('hex');
  let start = 0;
  if (request.cursor !== undefined) {
    const match = /^tools_([1-9]\d{0,9})_([a-f0-9]{64})$/.exec(request.cursor);
    if (!match || Number(match[1]) >= ranked.length || match[2] !== digest(Number(match[1])))
      return {
        outcome: 'failed',
        content: 'tool_search_cursor_invalid',
        details: { code: 'tool_search_cursor_invalid' },
      };
    start = Number(match[1]);
  }
  const loaded = new Map(catalogue?.loaded);
  const page = new Set<string>();
  let next = start;
  let bytes = 2;
  for (const row of ranked.slice(start)) {
    signal.throwIfAborted();
    const size = Buffer.byteLength(JSON.stringify(row));
    // Permit a complete single definition up to the normal inline result budget.
    // Never split a schema, skip the row at a page boundary or load a truncated one.
    if (size + 2 > 1024 * 1024) {
      omittedMatches++;
      next++;
      continue;
    }
    if (items.length && bytes + size + 1 > 256 * 1024) break;
    bytes += size + (items.length ? 1 : 0);
    page.add(row.modelName);
    if (!row.available) loaded.set(row.modelName, !!row.serverId);
    items.push(structuredClone(row) as unknown as Json);
    next++;
    if (items.length >= limit) break;
  }
  const removed = evictedTools(loaded, page);
  const incomplete = !!(unavailableSources.length || omittedMatches);
  // Only the unified catalogue can load independently verified matches.
  const partial = incomplete && !!catalogue && items.length > 0;
  const details = {
    source: catalogue ? 'selected_tools' : 'frozen_selected_mcp_catalogue',
    ...(catalogue
      ? {
          ...(removed.length
            ? {
                no_longer_loaded: removed.map((name) => ({
                  name,
                  description: catalogue.loadedDescriptions?.get(name) ?? '',
                  reload_arguments: { type: 'tool', name },
                })),
              }
            : {}),
          total_matches: ranked.length,
          returned_count: items.length,
          has_more: next < ranked.length,
          next_cursor: next < ranked.length ? `tools_${next}_${digest(next)}` : null,
          status:
            incomplete && !partial
              ? 'incomplete'
              : items.length
                ? 'matched'
                : pending.length
                  ? 'unconnected'
                  : 'no_match',
        }
      : {}),
    ...(pending.length ? { unconnected_server_ids: [...pending] } : {}),
    items,
    ...(incomplete
      ? {
          complete: false,
          unavailableSources,
          omittedMatches,
          ...(partial
            ? {
                warning:
                  'Some tools were omitted or unavailable. Only the listed matches were verified.',
              }
            : {
                error: {
                  code: 'mcp_search_incomplete',
                  message: `${unavailableSources.length ? 'Some selected MCP catalogues are unavailable or no longer current. ' : ''}${omittedMatches ? 'Some matching MCP tool descriptors exceed the search response budget and were omitted. ' : ''}These results are incomplete, not proof that no matching tool exists. Observe the current source or catalogue before choosing a callable tool. This search did not connect or invoke a remote tool.`,
                },
              }),
        }
      : {}),
  };
  return {
    outcome: incomplete && !partial ? 'failed' : 'succeeded',
    content: JSON.stringify(details),
    details,
  };
}
