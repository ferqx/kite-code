import { registerBorrowedDefinition } from '../../execution/definition-owner';
import type { Extension, Json, ToolDefinition } from '../../extensions';
import { inheritToolBehaviorDefinition } from '../../tool-behavior';
import { McpAdapterError } from '../index';
import {
  missingPluginCatalogue,
  type PluginCatalogueResult,
  type PluginCatalogueScope,
} from '../plugin-catalogue';
import { mcpToolTitle } from '../tool-title';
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
    async borrowSearch(
      target: {
        parentId: string;
        sessionId: string;
        runId: string;
        storeId: string;
        workspaceId: string;
        rawEntryDigest: string;
        serverId: string;
        configDigest: string;
      },
      signal: AbortSignal,
    ) {
      const root = scopeKey(target.storeId, target.parentId, target.serverId);
      const child = scopeKey(target.storeId, target.sessionId, target.serverId);
      const entry = live.get(root);
      if (
        !entry?.source?.borrow ||
        entry.terminal ||
        entry.stopRequested ||
        entry.server.configDigest !== target.configDigest ||
        !entry.scope ||
        !entry.adapter?.getCatalogue().available ||
        live.has(child) ||
        tickets.has(child) ||
        tickets.has(root)
      )
        return;
      const proof = await entry.source.borrow(
        {
          ...target,
          connectionExecutionId: entry.executionId,
          catalogueGeneration: entry.adapter.getCatalogue().generation,
        },
        signal,
      );
      if (!proof) return;
      await confirmPublication(entry);
      wireFresh(entry);
      entry.source.assertFresh({ signal });
      return proof;
    },
    invokeSkillAction: registryState.skillActions.invoke,
    async readPluginCatalogue(
      input: PluginCatalogueScope,
      signal: AbortSignal,
    ): Promise<PluginCatalogueResult> {
      const { expectedStoreId, workspaceId, sessionId, serverId, pluginId, query } = input;
      const requested = scopeKey(expectedStoreId, sessionId, serverId);
      const entry =
        live.get(requested) ??
        (!tickets.has(requested)
          ? [...live.values()].find((candidate) => {
              const owner = candidate.source?.managedPublicationSource;
              return (
                candidate.storeId === expectedStoreId &&
                candidate.serverId === serverId &&
                owner?.workspaceId === workspaceId &&
                owner.pluginId === pluginId
              );
            })
          : undefined);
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
      const key = scopeKey(entry.storeId, entry.sessionId, entry.serverId);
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
        workspaceId,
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
      session: { id: string; workspaceId?: string | null; parentSessionId?: string | null };
      signal?: AbortSignal;
      revalidateOnly?: true;
      existingBorrowed?: ReadonlySet<string>;
      run?: { id: string };
      /** Trusted selected Run assembly narrows the local live catalogue. */
      profileApps?: readonly {
        serverId: string;
        label: string;
        identity: string;
        adapter: NonNullable<import('./shared').Entry['adapter']>;
        scope: NonNullable<import('./shared').Entry['scope']>;
        assertFresh(): void;
      }[];
      collectSkillSource?: (source: import('./skill-actions').McpSkillSource) => void;
      stableDiscovery?: boolean;
      /** Restrict the actual search catalogue as well as the returned definitions. */
      admitReadTool?: (
        serverId: string,
        label: string,
        id: string,
        version: string,
        descriptor: Json,
      ) => boolean;
      selectedServerIds?: readonly string[];
      selectedSources?: ReadonlyMap<string, { rawEntryDigest: string; configDigest: string }>;
    }) {
      const extensions: Extension[] = [];
      const toolIds: string[] = [];
      const facts: Json[] = [];
      const searchSources: McpSearchSource[] = [];
      if (registryState.closed) return { extensions, toolIds, snapshot: { mcp: facts } as Json };
      // Wait only for the direct parent's explicitly shared opening. All
      // ownership, source, grant and actor checks still run after publication.
      const parent = input.session.parentSessionId,
        signal = input.signal;
      if (parent && signal && !input.revalidateOnly) {
        await Promise.all(
          (input.selectedServerIds ?? []).map(async (id) => {
            const scope = scopeKey(input.command.originStoreId, parent, id);
            const opening = tickets.get(scope)?.openingSource ?? live.get(scope)?.source;
            if (
              opening?.awaitOpening &&
              !live.has(scopeKey(input.command.originStoreId, input.session.id, id))
            ) {
              try {
                await opening.awaitOpening(signal);
              } catch {
                signal.throwIfAborted();
              }
            }
          }),
        );
      }
      const included = new Set<string>();
      for (const entry of live.values()) {
        if (entry.storeId !== input.command.originStoreId || included.has(entry.serverId)) continue;
        // Preserve managed publication ownership. Ordinary transports require
        // a live grant for this root work and a matching child on every lookup.
        let approvedSpawn: string | undefined;
        let borrowed: { proof: Record<string, string>; check: () => Promise<void> } | undefined;
        if (entry.sessionId !== input.session.id) {
          const target = scopeKey(entry.storeId, input.session.id, entry.serverId);
          const selected = input.selectedSources?.get(entry.serverId);
          const owner = entry.source?.managedPublicationSource;
          if (
            !input.run ||
            !input.selectedServerIds?.includes(entry.serverId) ||
            !selected ||
            selected.configDigest !== entry.server.configDigest ||
            live.has(target) ||
            tickets.has(target)
          )
            continue;
          if (owner) {
            if (
              owner.workspaceId !== input.session.workspaceId ||
              selected.rawEntryDigest !== entry.source?.managedSourceDigest
            )
              continue;
          } else {
            const borrow = entry.source?.borrow;
            if (!borrow || !input.session.workspaceId) continue;
            const consumer = {
              sessionId: input.session.id,
              runId: input.run.id,
              workspaceId: input.session.workspaceId,
              rawEntryDigest: selected.rawEntryDigest,
              connectionExecutionId: entry.executionId,
              catalogueGeneration: entry.adapter?.getCatalogue().generation,
              onSameStep: (id: string) => {
                approvedSpawn = id;
              },
            };
            try {
              const proof = await borrow(consumer, input.signal);
              // A new same-step publication belongs to the next step. Still
              // signal removal or mutation of an already exposed definition.
              if (
                !proof ||
                (approvedSpawn &&
                  entry.adapter?.getCatalogue().generation !== consumer.catalogueGeneration) ||
                (approvedSpawn &&
                  input.revalidateOnly &&
                  input.existingBorrowed &&
                  !input.existingBorrowed.has(entry.serverId))
              )
                continue;
              borrowed = {
                proof,
                async check() {
                  const actual = await borrow(consumer);
                  if (
                    !actual ||
                    digest(actual) !== digest(proof) ||
                    live.has(target) ||
                    tickets.has(target)
                  )
                    throw new McpAdapterError('mcp_source_scope_invalid');
                },
              };
            } catch {
              input.signal?.throwIfAborted();
              continue;
            }
          }
        }
        if (input.selectedServerIds && !input.selectedServerIds.includes(entry.serverId)) continue;
        const selection = input.selectedSources?.get(entry.serverId);
        if (selection && selection.configDigest !== entry.server.configDigest) continue;
        try {
          await confirmPublication(entry);
          wireFresh(entry);
          if (tickets.has(scopeKey(entry.storeId, entry.sessionId, entry.serverId))) continue;
        } catch {
          continue;
        }
        if (entry.terminal || !entry.scope || !entry.adapter?.getCatalogue().available) continue;
        if (entry.source) {
          try {
            entry.source.assertFresh({ signal: entry.signal });
          } catch {
            // A stale source only withdraws its cached capabilities from this step.
            // It cannot reconnect, authorize another capture, or block unrelated Tools.
            continue;
          }
        }
        project(
          {
            serverId: entry.serverId,
            label: entry.source?.label ?? entry.serverId,
            adapter: entry.adapter,
            scope: entry.scope,
            assertSkillCredential() {
              const failure = registryState.credentialFailure(entry);
              if (failure) throw new McpAdapterError(failure);
            },
            async assertFresh() {
              await borrowed?.check();
              await confirmPublication(entry);
              wireFresh(entry);
              entry.source?.assertFresh({ signal: entry.signal });
              if (
                entry.terminal ||
                tickets.has(scopeKey(entry.storeId, entry.sessionId, entry.serverId))
              )
                throw new McpAdapterError('mcp_search_source_changed');
            },
          },
          {
            ...(entry.sessionId !== input.session.id && { connectionSessionId: entry.sessionId }),
            ...(borrowed ? { mcpBorrowProof: borrowed.proof } : {}),
            connectionKey: entry.key,
            connectionExecutionId: entry.executionId,
          },
          approvedSpawn,
        );
      }
      for (const app of input.profileApps ?? []) {
        if (
          !input.run ||
          included.has(app.serverId) ||
          !input.selectedServerIds?.includes(app.serverId)
        )
          continue;
        const catalogue = app.adapter.getCatalogue();
        if (
          !catalogue.available ||
          input.selectedSources?.get(app.serverId)?.configDigest !== catalogue.configDigest
        )
          continue;
        try {
          app.assertFresh();
        } catch {
          continue;
        }
        project(app, { profileConnectionId: app.identity });
      }
      function project(
        entry: Omit<NonNullable<typeof input.profileApps>[number], 'identity'> & {
          assertSkillCredential?(): void;
        },
        origin: Record<string, Json>,
        approvedSpawn?: string,
      ) {
        included.add(entry.serverId);
        const catalogue = entry.adapter.getCatalogue();
        const published = entry.adapter.getToolsMetadata().tools;
        const descriptors = input.admitReadTool
          ? published.filter((item) =>
              input.admitReadTool!(
                entry.serverId,
                entry.label,
                item.definitionId,
                item.definitionVersion,
                item.descriptor as Json,
              ),
            )
          : published;
        const allowed = new Map(
          descriptors.map((item) => [item.definitionId, item.definitionVersion]),
        );
        const tools = entry.scope
          .getCachedTools()
          .filter((tool) => allowed.get(tool.id) === tool.version)
          .map((tool): ToolDefinition => {
            if (!origin.mcpBorrowProof) return tool;
            const copy: ToolDefinition = {
              ...tool,
              async execute(args, context) {
                if (context.sessionId !== input.session.id)
                  throw new McpAdapterError('mcp_source_scope_invalid');
                await entry.assertFresh();
                context.signal.throwIfAborted();
                return tool.execute(args, context);
              },
            };
            if (approvedSpawn && typeof origin.connectionSessionId === 'string')
              registerBorrowedDefinition(copy, {
                original: tool,
                spawnId: approvedSpawn,
                storeId: input.command.originStoreId,
                parent: origin.connectionSessionId,
                serverId: entry.serverId,
                configDigest: catalogue.configDigest,
              });
            inheritToolBehaviorDefinition(tool, copy);
            return copy;
          });
        if (input.admitReadTool && !tools.length) return;
        const byId = new Map(tools.map((tool) => [tool.id, tool]));
        for (const metadata of descriptors) {
          const tool = byId.get(metadata.definitionId);
          if (!tool || tool.version !== metadata.definitionVersion || toolReviewMetadata.has(tool))
            continue;
          toolReviewMetadata.set(tool, {
            name: metadata.descriptor.name,
            ...(metadata.descriptor.annotations && {
              annotations: metadata.descriptor.annotations,
            }),
            ...(metadata.descriptor.description === undefined
              ? {}
              : { description: metadata.descriptor.description }),
            inputSchema: structuredClone(metadata.descriptor.inputSchema) as Json,
          });
        }
        const titles = new Map<string, string>();
        for (const { definitionId, descriptor } of descriptors) {
          const title = mcpToolTitle(descriptor);
          if (title) titles.set(definitionId, title);
        }
        const search: McpSearchSource = {
          titles,
          names: new Map(
            descriptors.map((metadata) => [metadata.definitionId, metadata.descriptor.name]),
          ),
          serverId: entry.serverId,
          label: entry.label,
          tools,
          async assertFresh() {
            await entry.assertFresh();
            const current = entry.adapter?.getCatalogue();
            if (
              !current ||
              current.configDigest !== catalogue.configDigest ||
              current.generation !== catalogue.generation
            )
              throw new McpAdapterError('mcp_search_catalogue_changed');
            if (registryState.closed) throw new McpAdapterError('mcp_search_source_changed');
          },
        };
        searchSources.push(search);
        const reader =
          !input.admitReadTool &&
          !origin.mcpBorrowProof &&
          input.collectSkillSource &&
          entry.adapter.captureSkillReader();
        if (reader && input.run && input.selectedServerIds?.includes(entry.serverId)) {
          input.collectSkillSource?.({
            serverId: entry.serverId,
            label: entry.label,
            reader,
            identity: digest([
              entry.serverId,
              origin,
              catalogue.configDigest,
              catalogue.generation,
            ]),
            configDigest: catalogue.configDigest,
            generation: catalogue.generation,
            async assertFresh() {
              await search.assertFresh();
              if (!entry.adapter.getCatalogue().available)
                throw new McpAdapterError('mcp_catalogue_stale');
              entry.assertSkillCredential?.();
            },
          });
        }
        extensions.push({
          id: `builtin.mcp.remote.${entry.serverId}`,
          version: String(catalogue.generation),
          apiMajor: 1,
          tools,
        });
        toolIds.push(...tools.map((tool) => tool.id));
        facts.push({
          serverId: entry.serverId,
          serverName: entry.label,
          sessionId: input.session.id,
          runId: input.run?.id ?? null,
          ...origin,
          configDigest: catalogue.configDigest,
          generation: catalogue.generation,
          definitions: input.admitReadTool
            ? catalogue.definitions.filter((item) => allowed.get(item.id) === item.version)
            : catalogue.definitions,
          originalStoreId: input.command.originStoreId,
        });
      }
      // Discovery is a Model-step capability, bound to the trusted selected Run assembly.
      // A catalogue read without that assembly retains only its original remote definitions.
      if (
        (searchSources.length || (input.stableDiscovery && !input.admitReadTool)) &&
        input.run &&
        input.selectedServerIds !== undefined
      ) {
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
              input.admitReadTool
                ? searchSources.map((s) => s.serverId)
                : input.stableDiscovery
                  ? input.selectedServerIds
                  : undefined,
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
