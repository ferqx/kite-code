import type { ContextSource } from '@kite-ai/agent';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { splitPromptReferences } from '@kite-ai/plugins';
import { hash, object } from './shared';

export function discoveryServers(snapshot: unknown) {
  const { selected, cached } = object(snapshot);
  const connected = new Set(
    Array.isArray(cached) ? cached.map((item) => object(item).serverId) : [],
  );
  return (Array.isArray(selected) ? selected : []).flatMap((item) => {
    const { id, name } = object(item);
    return typeof id === 'string'
      ? [{ id, name: typeof name === 'string' ? name : id, connected: connected.has(id) }]
      : [];
  });
}

export function pluginReferenceSource(
  request: unknown,
  runId: string,
  workspaceId: string,
  snapshot: unknown,
  plugins: () => readonly { pluginId: string; name: string }[],
): ContextSource | undefined {
  const { content } = object(request);
  if (typeof content !== 'string') return;
  const ids = new Set(
    splitPromptReferences(content, true)
      .references.filter((ref) => ref.kind === 'plugin')
      .map((ref) => ref.id),
  );
  if (!ids.size) return;
  const selected = new Map(discoveryServers(snapshot).map((item) => [item.id, item]));
  const items = plugins().flatMap(({ pluginId, name }) => {
    if (!ids.has(pluginId)) return [];
    const server = selected.get(managedPluginMcpServerId(pluginId, name));
    return server
      ? [
          {
            plugin_id: pluginId,
            server_name: server.name,
            server_id: server.id,
            connected: server.connected,
          },
        ]
      : [];
  });
  if (!items.length) return;
  const data = { source: 'referenced_plugin_mcp', items };
  return {
    id: 'mcp.references.' + runId,
    kind: 'mcp_metadata',
    scope: workspaceId,
    digest: hash(data),
    content: JSON.stringify(data),
    role: 'user',
  };
}
