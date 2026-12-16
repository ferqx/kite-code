import type { Json, ToolDefinition } from '../extensions';

export const mcpToolsSearchId = 'mcp.tools.search';
export const mcpToolsSearchExtensionId = 'builtin.mcp.discovery';
export interface McpSearchSource {
  readonly names?: ReadonlyMap<string, string>;
  readonly serverId: string;
  readonly label: string;
  readonly tools: readonly ToolDefinition[];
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
): ToolDefinition {
  return {
    id: mcpToolsSearchId,
    version: '1',
    model: { name: 'search_mcp', snakeCase: true, resultVersion: '1' },
    formatModelResult({ result }) {
      if (result.outcome !== 'succeeded') return;
      const details = result.details as Record<string, Json>;
      if (!Array.isArray(details.items)) return;
      return presentMcpSearch(details);
    },
    description: selectedServerIds
      ? 'Search MCP tools by name or purpose. Start with query alone. Kite opens a single selected source on demand after authorization. When multiple sources exist, use only an exact server_id returned by search_mcp with type source or unconnected_server_ids. Pass the returned name and arguments to call_mcp.'
      : 'Search this step’s actual selected MCP tool catalogue. Returns selected server IDs, callable model names, descriptions and input schemas without connecting or invoking tools.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        ...(selectedServerIds
          ? {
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
      const request = input as { query: string; limit?: number; serverId?: string };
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
      );
    },
  };
}

export function presentMcpSearch(details: Record<string, Json>) {
  return JSON.stringify({
    ...details,
    items: (details.items as Json[]).map((raw) => {
      const item = raw as Record<string, Json>;
      return {
        server_id: item.serverId,
        server_name: item.serverName,
        name: item.modelName,
        description: item.description,
        input_schema: item.inputSchema,
      };
    }),
  });
}

export async function searchMcpCatalogue(
  sources: readonly McpSearchSource[],
  request: { query: string; limit?: number; serverId?: string },
  signal: AbortSignal,
  pending: readonly string[] = [],
): Promise<import('../extensions').ToolResult> {
  const words = request.query.toLocaleLowerCase('en-US').split(/\s+/).filter(Boolean);
  const items: Json[] = [];
  const unavailableSources: Json[] = [];
  let omittedMatches = 0;
  for (const source of sources) {
    if (request.serverId && request.serverId !== source.serverId) continue;
    signal.throwIfAborted();
    try {
      await source.assertFresh();
    } catch {
      signal.throwIfAborted();
      unavailableSources.push({ serverId: source.serverId, code: 'mcp_catalogue_unavailable' });
      continue;
    }
    for (const tool of source.tools) {
      const searchable = [
        source.label,
        tool.description,
        tool.model?.name ?? tool.id,
        tool.id,
        source.names?.get(tool.id) ?? '',
      ]
        .join(' ')
        .toLocaleLowerCase('en-US');
      if (!words.every((word) => searchable.includes(word))) continue;
      const row = {
        serverId: source.serverId,
        serverName: source.label,
        modelName: tool.model?.name ?? tool.id,
        definitionId: tool.id,
        definitionVersion: tool.version,
        ...(source.names?.has(tool.id) ? { remoteName: source.names.get(tool.id)! } : {}),
        description: tool.description,
        inputSchema: structuredClone(tool.inputSchema),
      };
      if (Buffer.byteLength(JSON.stringify([...items, row])) > 256 * 1024) {
        omittedMatches++;
        continue;
      }
      items.push(row as Json);
      if (items.length >= (request.limit ?? 10)) break;
    }
    if (items.length >= (request.limit ?? 10)) break;
  }
  const details = {
    source: 'frozen_selected_mcp_catalogue',
    ...(pending.length ? { unconnected_server_ids: [...pending] } : {}),
    items,
    ...(unavailableSources.length || omittedMatches
      ? {
          complete: false,
          unavailableSources,
          omittedMatches,
          error: {
            code: 'mcp_search_incomplete',
            message: `${unavailableSources.length ? 'Some selected MCP catalogues are unavailable or no longer current. ' : ''}${omittedMatches ? 'Some matching MCP tool descriptors exceed the search response budget and were omitted. ' : ''}These results are incomplete, not proof that no matching tool exists. Observe the current source or catalogue before choosing a callable tool. This search did not connect or invoke a remote tool.`,
          },
        }
      : {}),
  };
  return {
    outcome: unavailableSources.length || omittedMatches ? 'failed' : 'succeeded',
    content: JSON.stringify(details),
    details,
  };
}
