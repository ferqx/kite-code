import type { Extension, Json, ToolDefinition } from '../../extensions';
import { McpAdapterError } from '../index';
import {
  missingPluginCatalogue,
  type PluginCatalogueResult,
  type PluginCatalogueScope,
} from '../plugin-catalogue';
import {
  createMcpToolsSearchTool,
  type McpSearchSource,
  mcpToolsSearchExtensionId,
  mcpToolsSearchId,
} from '../tools-search';
import type { createMcpExtension } from './create-mcp-extension';
import type { createRegistry } from './create-registry';
import { digest, scopeKey } from './shared';

export function createLifecycle(
  registryState: ReturnType<typeof createRegistry>,
  mcpExtension: ReturnType<typeof createMcpExtension>,
) {
  const {
    reserveManagedPublication,
    toolReviewMetadata,
    live,
    confirmPublication,
    wireFresh,
    tickets,
    starting,
    admitted,
    entries,
    stop,
  } = registryState;
  const { extension } = mcpExtension;

  return {
    extension,
    reserveManagedPublication,
    async readPluginCatalogue(
      input: PluginCatalogueScope,
      signal: AbortSignal,
    ): Promise<PluginCatalogueResult> {
      const { expectedStoreId, workspaceId, sessionId, serverId, pluginId, query } = input;
      const key = scopeKey(expectedStoreId, sessionId, serverId);
      const entry = live.get(key);
      const binding = entry?.source?.managedPublicationSource;
      if (
        !entry?.scope ||
        !entry.adapter ||
        !binding ||
        binding.pluginId !== pluginId ||
        binding.workspaceId !== workspaceId
      ) {
        if (query.operation === 'tools' && !query.snapshot) return missingPluginCatalogue();
        throw new McpAdapterError('mcp_plugin_catalogue_unavailable');
      }
      await confirmPublication(entry);
      const combined = AbortSignal.any([signal, entry.signal]);
      const check = () => {
        combined.throwIfAborted();
        wireFresh(entry);
        if (!entry.ref || tickets.has(key) || registryState.credentialFailure(entry))
          throw new McpAdapterError('mcp_plugin_catalogue_unavailable');
        entry.source!.assertFresh({ signal: combined });
      };
      check();
      const identity = digest([
        key,
        binding.workspaceId,
        binding.pluginId,
        binding.revision,
        entry.executionId,
      ]);
      const result = await entry.adapter.readPluginCatalogue(query, identity, combined, check);
      check();
      return result;
    },
    readToolReviewMetadata(tool: ToolDefinition) {
      const metadata = toolReviewMetadata.get(tool);
      return metadata ? structuredClone(metadata) : null;
    },
    async readStepCapabilities(input: {
      command: { originStoreId: string };
      session: { id: string };
      run?: { id: string };
      /** Trusted selected Run assembly narrows the local live catalogue. */
      selectedServerIds?: readonly string[];
    }) {
      const extensions: Extension[] = [];
      const toolIds: string[] = [];
      const facts: Json[] = [];
      const searchSources: McpSearchSource[] = [];
      if (registryState.closed) return { extensions, toolIds, snapshot: { mcp: facts } as Json };
      for (const entry of live.values()) {
        if (input.selectedServerIds && !input.selectedServerIds.includes(entry.serverId)) continue;
        try {
          await confirmPublication(entry);
          wireFresh(entry);
          if (tickets.has(scopeKey(entry.storeId, entry.sessionId, entry.serverId))) continue;
        } catch {
          continue;
        }
        if (
          entry.storeId !== input.command.originStoreId ||
          entry.sessionId !== input.session.id ||
          entry.terminal ||
          !entry.scope ||
          !entry.adapter?.getCatalogue().available
        )
          continue;
        if (entry.source) {
          try {
            entry.source.assertFresh({ signal: entry.signal });
          } catch {
            // A stale source only withdraws its cached capabilities from this step.
            // It cannot reconnect, authorize another capture, or block unrelated Tools.
            continue;
          }
        }
        const catalogue = entry.adapter.getCatalogue();
        const tools = entry.scope.getCachedTools();
        for (const metadata of entry.adapter.getToolsMetadata().tools) {
          const tool = tools.find(
            (candidate) =>
              candidate.id === metadata.definitionId &&
              candidate.version === metadata.definitionVersion,
          );
          if (!tool) continue;
          toolReviewMetadata.set(tool, {
            name: metadata.descriptor.name,
            ...(metadata.descriptor.description === undefined
              ? {}
              : { description: metadata.descriptor.description }),
            inputSchema: structuredClone(metadata.descriptor.inputSchema) as Json,
          });
        }
        searchSources.push({
          names: new Map(
            entry.adapter
              .getToolsMetadata()
              .tools.map((metadata) => [metadata.definitionId, metadata.descriptor.name]),
          ),
          serverId: entry.serverId,
          label: entry.source?.label ?? entry.serverId,
          tools,
          async assertFresh() {
            await confirmPublication(entry);
            wireFresh(entry);
            entry.source?.assertFresh({ signal: entry.signal });
            const current = entry.adapter?.getCatalogue();
            if (
              !current ||
              current.configDigest !== catalogue.configDigest ||
              current.generation !== catalogue.generation
            )
              throw new McpAdapterError('mcp_search_catalogue_changed');
            if (
              registryState.closed ||
              entry.terminal ||
              tickets.has(scopeKey(entry.storeId, entry.sessionId, entry.serverId))
            )
              throw new McpAdapterError('mcp_search_source_changed');
          },
        });
        extensions.push({
          id: `builtin.mcp.remote.${entry.serverId}`,
          version: String(catalogue.generation),
          apiMajor: 1,
          tools,
          jobs: entry.scope.getCachedJobs(),
        });
        toolIds.push(...tools.map((tool) => tool.id));
        facts.push({
          serverId: entry.serverId,
          serverName: entry.source?.label ?? entry.serverId,
          sessionId: entry.sessionId,
          runId: input.run?.id ?? null,
          connectionKey: entry.key,
          connectionExecutionId: entry.executionId,
          configDigest: catalogue.configDigest,
          generation: catalogue.generation,
          definitions: catalogue.definitions,
          originalStoreId: entry.storeId,
        });
      }
      // Discovery is a Model-step capability, bound to the trusted selected Run assembly.
      // A catalogue read without that assembly retains only its original remote definitions.
      if (searchSources.length && input.run && input.selectedServerIds) {
        extensions.push({
          id: mcpToolsSearchExtensionId,
          version: '1',
          apiMajor: 1,
          tools: [
            createMcpToolsSearchTool(
              input.command.originStoreId,
              input.session.id,
              searchSources,
              input.run?.id,
            ),
          ],
        });
        toolIds.push(mcpToolsSearchId);
      }
      return { extensions, toolIds, snapshot: { mcp: facts } as Json };
    },
    async close() {
      registryState.closed = true;
      for (const pending of starting.values())
        pending.reject(new McpAdapterError('mcp_adapter_closed'));
      starting.clear();
      admitted.clear();
      await Promise.all([...entries.values()].map(stop));
    },
  };
}
