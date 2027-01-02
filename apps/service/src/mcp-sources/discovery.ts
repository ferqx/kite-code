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
  const selected = new Map(discoveryServers(snapshot).map((item) => [item.id, item]));
  // Plain mentions are hints, never explicit plugin references or permission grants.
  // Avoid matching short names embedded in another Latin identifier.
  const folded = content.normalize('NFKC').toLowerCase();
  const mentioned = (name: string) => {
    const needle = name.normalize('NFKC').trim().toLowerCase();
    if (!needle || needle.length > 128 || /[\p{Cc}\p{Cf}]/u.test(needle)) return false;
    for (
      let start = folded.indexOf(needle);
      start !== -1;
      start = folded.indexOf(needle, start + 1)
    ) {
      if (
        !/[a-z0-9_]/.test(folded[start - 1] ?? '') &&
        !/[a-z0-9_]/.test(folded[start + needle.length] ?? '')
      )
        return true;
    }
    return false;
  };
  const items = ids.size
    ? plugins().flatMap(({ pluginId, name }) => {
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
      })
    : [...selected.values()]
        .filter((server) => mentioned(server.name))
        .slice(0, 8)
        .map((server) => ({
          server_name: server.name,
          connected: server.connected,
        }));
  if (!items.length) return;
  const data = ids.size
    ? { source: 'referenced_plugin_mcp', items }
    : { source: 'matching_mcp_services', lookup_tool: 'search_tools', lookup_type: 'tool', items };
  return {
    id: 'mcp.references.' + runId,
    kind: 'mcp_metadata',
    scope: workspaceId,
    digest: hash(data),
    content: JSON.stringify(data),
    role: 'user',
  };
}
