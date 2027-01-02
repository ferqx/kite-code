import {
  readExecutionToolOwner,
  registerDelegatedDefinition,
} from '../../execution/definition-owner';
import type { AuthorizationRequest, Extension, Json, ToolDefinition } from '../../extensions';
import { restrictedReviewText } from '../../permissions/review-material';
import type { Store } from '../../storage/port';
import { inheritToolBehaviorDefinition } from '../../tool-behavior';
import { McpAdapterError } from '../index';
import { mcpModelInputHint } from '../model-reference';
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
import { digest, object, scopeKey } from './shared';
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
    credentialFailure,
    tickets,
    starting,
    admitted,
    entries,
    stop,
  } = registryState;
  const { extension } = mcpExtension;

  function reviewedCatalogue(
    storeId: string,
    request: AuthorizationRequest,
    serverId: string,
    binding: Record<string, Json>,
  ) {
    if (binding.profileConnectionId) {
      if (!request.runId || typeof binding.connectionKey !== 'string') return;
      const read = registryState.options.profileRead?.(
        request.sessionId,
        request.runId,
        binding.connectionKey,
      );
      if (
        !read ||
        read.binding.originalStoreId !== storeId ||
        read.binding.serverId !== serverId ||
        read.binding.profileConnectionId !== binding.profileConnectionId ||
        binding.configDigest !== read.binding.configDigest ||
        binding.generation !== read.binding.generation ||
        typeof binding.configDigest !== 'string' ||
        typeof binding.generation !== 'number'
      )
        return;
      read.assertFresh();
      return { configDigest: binding.configDigest, generation: binding.generation };
    }
    const entry = live.get(scopeKey(storeId, request.sessionId, serverId));
    const catalogue = entry?.adapter?.getCatalogue();
    if (
      !entry?.scope ||
      !entry.ref ||
      !catalogue?.available ||
      entry.serverId !== serverId ||
      entry.sessionId !== request.sessionId ||
      entry.storeId !== storeId ||
      entry.server.configDigest !== catalogue.configDigest ||
      binding.connectionExecutionId !== entry.executionId ||
      binding.connectionKey !== entry.key ||
      binding.configDigest !== catalogue.configDigest ||
      binding.generation !== catalogue.generation
    )
      return;
    wireFresh(entry);
    entry.source?.assertFresh({ signal: request.signal });
    if (registryState.credentialFailure(entry)) return;
    return catalogue;
  }

  return {
    extension,
    reserveManagedPublication,
    async readLiveConnection(
      target: {
        storeId: string;
        sessionId: string;
        serverId: string;
        configDigest: string;
        captureDigest: string;
      },
      signal: AbortSignal,
    ) {
      const entry = live.get(scopeKey(target.storeId, target.sessionId, target.serverId));
      if (
        !entry?.source ||
        !entry.ref ||
        !entry.scope ||
        entry.terminal ||
        entry.stopRequested ||
        entry.server.configDigest !== target.configDigest ||
        (entry.source.snapshotDigest ?? entry.source.captureDigest) !== target.captureDigest ||
        !entry.adapter?.getCatalogue().available
      )
        return;
      try {
        await confirmPublication(entry);
        wireFresh(entry);
        entry.source.assertFresh({ signal });
        if (credentialFailure(entry)) return;
        signal.throwIfAborted();
        return entry.executionId;
      } catch {
        signal.throwIfAborted();
        return;
      }
    },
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
        live.has(child) ||
        tickets.has(child) ||
        tickets.has(root)
      )
        return;
      const catalogue = entry.adapter?.getCatalogue();
      if (!catalogue?.available) return;
      const proof = await entry.source.borrow(
        {
          ...target,
          connectionExecutionId: entry.executionId,
          catalogueGeneration: catalogue.generation,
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
    // A locator can identify a prior list, never the current endpoint. Publish
    // only the bounded URI when the original receipt still names this live catalogue.
    async readResourceReview(
      request: AuthorizationRequest,
      storeId: string,
      host: Pick<Store, 'getExecution' | 'getRun'>,
    ) {
      if (
        request.kind !== 'tool' ||
        request.definitionVersion !== '1' ||
        request.definitionId !== 'mcp.resources.read'
      )
        return;
      let result:
        | {
            serverId: string;
            uri: string;
            resourceRef: string;
            generation: number;
            configDigest: string;
          }
        | undefined;
      try {
        let listRun: string | null = null;
        await mcpModelInputHint(request, {
          async readExecution(id) {
            const list = await host.getExecution(id);
            if (
              !list ||
              list.id !== id ||
              list.sessionId !== request.sessionId ||
              list.originStoreId !== storeId ||
              !list.runId ||
              list.definitionId !== 'mcp.resources.list' ||
              !list.result ||
              typeof list.result !== 'object' ||
              Array.isArray(list.result) ||
              list.result.outcome !== 'succeeded' ||
              (await readExecutionToolOwner(host, list)) !== 'builtin.mcp'
            )
              return null;
            listRun = list.runId;
            return list;
          },
          onCatalogueReference(
            { serverId, uri, resourceRef, catalogueExecutionId },
            binding,
            item,
          ) {
            if (
              typeof serverId !== 'string' ||
              typeof uri !== 'string' ||
              typeof resourceRef !== 'string' ||
              uri.length > 256 ||
              /[\w~-]{24}/.test(uri) ||
              restrictedReviewText(uri) ||
              !/^[a-z][a-z0-9+.-]*:\/\/[a-z0-9._~-]+(?::[0-9]+)?(?:\/[a-z0-9._~-]*)*$/i.test(uri) ||
              /\/(?:\.\.?|token|password|secret|key|signature)(?:\/|$)/i.test(uri)
            )
              return;
            if (
              binding.originalStoreId !== storeId ||
              binding.sessionId !== request.sessionId ||
              binding.runId !== listRun ||
              binding.executionId !== catalogueExecutionId ||
              binding.definitionId !== 'mcp.resources.list' ||
              binding.definitionVersion !== '1' ||
              !item.descriptor ||
              item.descriptorDigest !== digest(item.descriptor)
            )
              return;
            const catalogue = reviewedCatalogue(storeId, request, serverId, binding);
            if (!catalogue) return;
            result = {
              serverId,
              uri,
              resourceRef,
              generation: catalogue.generation,
              configDigest: catalogue.configDigest,
            };
          },
        });
        return result;
      } catch {
        request.signal.throwIfAborted();
        return;
      }
    },
    // Directory descriptors are not resource contents or authority. Resolve only
    // the exact original receipt against the current connection, without RPC.
    async readCatalogueTargetReview(
      request: AuthorizationRequest,
      storeId: string,
      host: Pick<Store, 'getExecution' | 'getRun'>,
    ): Promise<
      | {
          serverId: string;
          configDigest: string;
          generation: number;
          connectionRef?: string;
          promptRef?: string;
          name?: string;
        }
      | undefined
    > {
      const list = ['mcp.resources.list', 'mcp.prompts.list'].includes(request.definitionId);
      const prompt = request.definitionId === 'mcp.prompts.get';
      if (request.kind !== 'tool' || request.definitionVersion !== '1' || (!list && !prompt))
        return;
      const raw = object(request.input);
      const reference = list ? raw.connectionRef : raw.promptRef;
      if (typeof reference !== 'string') return;
      const proof: { binding?: Record<string, Json>; name?: string } = {};
      let priorRun: string | null = null;
      try {
        if (list && request.runId) {
          const pooled = registryState.options.profileRead?.(
            request.sessionId,
            request.runId,
            reference,
          );
          if (pooled && typeof pooled.binding.serverId === 'string') {
            const serverId = pooled.binding.serverId;
            const current = reviewedCatalogue(storeId, request, serverId, pooled.binding);
            return (
              current && {
                serverId,
                configDigest: current.configDigest,
                generation: current.generation,
                connectionRef: reference,
              }
            );
          }
        }
        const hint = await mcpModelInputHint(request, {
          async readExecution(id) {
            const prior = await host.getExecution(id);
            if (
              !prior ||
              prior.id !== id ||
              prior.kind !== 'tool' ||
              prior.sessionId !== request.sessionId ||
              prior.originStoreId !== storeId ||
              !prior.runId ||
              prior.status !== 'succeeded' ||
              prior.definitionVersion !== '1' ||
              prior.resultRevision !== '1' ||
              !prior.authorization?.dispatched ||
              (list
                ? !['mcp.connect', 'mcp.catalogue.refresh'].includes(prior.definitionId)
                : prior.definitionId !== 'mcp.prompts.list') ||
              object(prior.result).outcome !== 'succeeded' ||
              (await readExecutionToolOwner(host, prior)) !== 'builtin.mcp'
            )
              return null;
            priorRun = prior.runId;
            if (list) proof.binding = object(object(object(prior.result).details).modelBinding);
            return prior;
          },
          onCatalogueReference(evidence, binding, item) {
            if (
              !prompt ||
              typeof evidence.name !== 'string' ||
              evidence.name.length > 128 ||
              restrictedReviewText(evidence.name) ||
              !/^[a-z0-9_.:-]+$/i.test(evidence.name) ||
              evidence.promptRef !== reference ||
              binding.originalStoreId !== storeId ||
              binding.sessionId !== request.sessionId ||
              binding.runId !== priorRun ||
              binding.executionId !== evidence.catalogueExecutionId ||
              binding.definitionId !== 'mcp.prompts.list' ||
              binding.definitionVersion !== '1' ||
              !item.descriptor ||
              item.descriptorDigest !== digest(item.descriptor)
            )
              return;
            proof.binding = binding;
            proof.name = evidence.name;
          },
        });
        const binding = proof.binding;
        const serverId = hint.serverId;
        if (
          !binding ||
          typeof serverId !== 'string' ||
          binding.serverId !== serverId ||
          (prompt && !proof.name)
        )
          return;
        const catalogue = reviewedCatalogue(storeId, request, serverId, binding);
        if (!catalogue) return;
        return {
          serverId,
          configDigest: catalogue.configDigest,
          generation: catalogue.generation,
          ...(list ? { connectionRef: reference } : { promptRef: reference, name: proof.name! }),
        };
      } catch {
        request.signal.throwIfAborted();
        return;
      }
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
      managedServerIds?: ReadonlySet<string>;
      profileApps?: readonly {
        sourceAuthorized?: true;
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
      delegation?: { parentSessionId: string; parentExecutionId: string };
      admitTool?: (tool: ToolDefinition, extensionId: string) => boolean;
      selectedServerIds?: readonly string[];
      selectedSources?: ReadonlyMap<string, { rawEntryDigest: string; configDigest: string }>;
    }) {
      const extensions: Extension[] = [];
      const toolIds: string[] = [];
      const facts: Json[] = [];
      const searchSources: McpSearchSource[] = [];
      if (registryState.closed) return { extensions, toolIds, snapshot: { mcp: facts } as Json };
      // A Step observes ready publications only. A request to connect can join
      // an eligible opening for that exact target at the connection boundary.
      input.signal?.throwIfAborted();
      const included = new Set<string>();
      for (const entry of live.values()) {
        if (
          input.managedServerIds?.has(entry.serverId) ||
          entry.storeId !== input.command.originStoreId ||
          included.has(entry.serverId)
        )
          continue;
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
              // A newly available loan belongs to the next Step. Still signal
              // removal or mutation of an already exposed definition.
              if (
                !proof ||
                (approvedSpawn &&
                  entry.adapter?.getCatalogue().generation !== consumer.catalogueGeneration) ||
                (input.revalidateOnly &&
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
          approvedSpawn ??
            (entry.source &&
            selection &&
            (entry.sessionId === input.session.id
              ? entry.source.rawEntryDigest === selection.rawEntryDigest
              : entry.source.managedSourceDigest === selection.rawEntryDigest)
              ? input.delegation?.parentExecutionId
              : undefined),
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
        if (input.selectedSources?.get(app.serverId)?.configDigest !== catalogue.configDigest)
          continue;
        try {
          app.assertFresh();
        } catch {
          continue;
        }
        project(
          app,
          {
            profileConnectionId: app.identity,
            ...(app.sourceAuthorized && { sourceAuthorized: true }),
          },
          input.delegation?.parentExecutionId,
        );
      }
      function project(
        entry: Omit<NonNullable<typeof input.profileApps>[number], 'identity'> & {
          assertSkillCredential?(): void;
        },
        origin: Record<string, Json>,
        approvedSpawn?: string,
      ) {
        const catalogue = entry.adapter.getCatalogue();
        const extensionId = 'builtin.mcp.remote.' + entry.serverId;
        function projection(snapshot: typeof catalogue) {
          const cached = entry.scope.getCachedTools();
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
          const parent = input.session.parentSessionId;
          const tools = cached
            .filter((tool) => allowed.get(tool.id) === tool.version)
            .map((tool): ToolDefinition => {
              if (!origin.mcpBorrowProof && !approvedSpawn) return tool;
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
              if (
                approvedSpawn &&
                parent &&
                (origin.mcpBorrowProof
                  ? origin.connectionSessionId === parent
                  : input.delegation?.parentSessionId === parent)
              )
                registerDelegatedDefinition(copy, {
                  original: tool,
                  spawnId: approvedSpawn,
                  storeId: input.command.originStoreId,
                  parent,
                  serverId: entry.serverId,
                  configDigest: snapshot.configDigest,
                });
              inheritToolBehaviorDefinition(tool, copy);
              return copy;
            })
            .filter((tool) => !input.admitTool || input.admitTool(tool, extensionId));
          const byId = new Map(tools.map((tool) => [tool.id, tool]));
          for (const metadata of descriptors) {
            const tool = byId.get(metadata.definitionId);
            if (
              !tool ||
              tool.version !== metadata.definitionVersion ||
              toolReviewMetadata.has(tool)
            )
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
            if (title && byId.has(definitionId)) titles.set(definitionId, title);
          }
          const search: McpSearchSource = {
            titles,
            names: new Map(
              descriptors
                .filter((item) => byId.has(item.definitionId))
                .map((metadata) => [metadata.definitionId, metadata.descriptor.name]),
            ),
            serverId: entry.serverId,
            label: entry.label,
            tools,
            async assertFresh() {
              await entry.assertFresh();
              const current = entry.adapter?.getCatalogue();
              if (
                !current ||
                current.configDigest !== snapshot.configDigest ||
                current.generation !== snapshot.generation
              )
                throw new McpAdapterError('mcp_search_catalogue_changed');
              if (registryState.closed) throw new McpAdapterError('mcp_search_source_changed');
            },
          };
          return { search, tools, byId };
        }
        let projected: ReturnType<typeof projection>;
        try {
          projected = projection(catalogue);
        } catch (error) {
          input.signal?.throwIfAborted();
          if (error instanceof McpAdapterError) return;
          throw error;
        }
        included.add(entry.serverId);
        const { search, tools, byId } = projected;
        if (origin.profileConnectionId) {
          // Search uses this step's snapshot. A later step can see a refreshed
          // catalogue. Dispatch still checks the exact definition and generation.
          search.refresh = () => {
            entry.scope.refreshToolsInBackground();
            if (!catalogue.available) throw new McpAdapterError('mcp_catalogue_stale');
          };
        }
        if (input.admitReadTool && !tools.length && !search.refresh) return;
        searchSources.push(search);
        if (!catalogue.available || (input.admitReadTool && !tools.length)) return;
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
          id: extensionId,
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
          definitions:
            input.admitReadTool || input.admitTool
              ? catalogue.definitions.filter((item) => byId.get(item.id)?.version === item.version)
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
              input.managedServerIds,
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
