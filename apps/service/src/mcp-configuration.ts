import { createHash } from 'node:crypto';
import { AgentError, type AgentRuntime, type StepCapabilitiesReader } from '@kite-ai/agent';
import type { NamedConfiguration } from '@kite-ai/agent/config';
import type { AuthorizationRequest, Json } from '@kite-ai/agent/extensions';
import {
  createMcpLifecycle,
  type McpLifecycleOptions,
  type McpSkillSource,
  mcpSourceConnectionJobId,
} from '@kite-ai/agent/mcp';
import {
  type CapabilityDescription,
  createUntrustedMcpTool,
  restrictedReviewText,
} from '@kite-ai/agent/permissions';
import { mcpConnectionReviewTransport } from './mcp-connection-review-facts';
import { bindReadOperation, type McpReadAccess } from './mcp-read-bindings';
import { createMcpSkills } from './mcp-skills';

function catalogue() {
  return {
    dynamic: new Map<string, CapabilityDescription>(),
    constrained: new Map<string, NonNullable<ReturnType<typeof bindReadOperation>>>(),
    registeredNames: new Map<string, { serverName: string; toolName: string }>(),
    reviewScopes: new Map<string, { inheritedSource: string; sourceAuthorized: boolean }>(),
    sourceByTool: new Map<string, string>(),
  };
}
type Actor = {
  sessionId: string;
  runId: string;
  storeId: string;
  workspaceId: string;
  serverIds: ReadonlySet<string>;
};
const key = (kind: string, id: string, version: string) => JSON.stringify([kind, id, version]);
const object = (value: Json): Record<string, Json> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};
/** Programmatic allowlist and lifecycle only; neither construction nor selection opens a transport. */
export function createMcpConfiguration(options?: McpLifecycleOptions) {
  // Live evidence is owned by the executing Run. A parent policy may inspect
  // one matching registration, never another Run's grants or its transport.
  const actors = new Map<
    string,
    {
      actor: Actor;
      parent: NonNullable<McpReadAccess['delegation']>;
      selected: ReadonlyMap<string, { rawEntryDigest: string; configDigest: string }>;
      view: ReturnType<typeof catalogue>;
    }
  >();
  type ProfileRead = NonNullable<ReturnType<NonNullable<McpLifecycleOptions['profileRead']>>>;
  const readViews = new Map<string, Map<string, ProfileRead>>();
  function profileRead(sessionId: string, runId: string, ref: string) {
    const read = readViews.get(runId)?.get(ref);
    return read?.binding.sessionId === sessionId ? read : undefined;
  }
  const lifecycle = options ? createMcpLifecycle({ ...options, profileRead }) : undefined;
  const tools = new Map((lifecycle?.extension.tools ?? []).map((tool) => [tool.id, tool]));
  const actionIds = new Set(
    (lifecycle?.extension.actions ?? []).map((action) => `${lifecycle!.extension.id}/${action.id}`),
  );
  const servers = new Map(
    (options?.servers ?? []).map((server) => {
      const job = lifecycle!.extension.jobs!.find(
        (job) => job.id === `mcp.connection.${server.id}`,
      )!;
      return [
        server.id,
        {
          configDigest: job.version,
          effect: server.transport.type === 'stdio' ? ('process' as const) : ('network' as const),
        },
      ];
    }),
  );
  function describe(request: AuthorizationRequest): CapabilityDescription | null {
    if (!lifecycle) return null;
    if (
      request.kind === 'tool' &&
      request.definitionId === 'mcp.result.read' &&
      request.definitionVersion === '1' &&
      tools.has('mcp.result.read')
    )
      return {
        kind: 'tool',
        definitionId: request.definitionId,
        definitionVersion: '1',
        revision: 'builtin.mcp.result-read:1',
        effects: ['read'],
        safeRead: true,
        hardAllowed: true,
      };
    if (
      (request.kind === 'tool' &&
        tools.has(request.definitionId) &&
        request.definitionVersion === '1') ||
      (request.kind === 'job' &&
        actionIds.has(request.definitionId) &&
        request.definitionVersion === '1')
    ) {
      return {
        kind: request.kind,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        revision: 'builtin.mcp:1',
        effects: ['external'],
        hardAllowed: !!options?.transportPort || !!options?.scopedSources,
        safeRead: false,
      };
    }
    if (
      request.kind === 'job' &&
      request.definitionId === mcpSourceConnectionJobId &&
      request.definitionVersion === '1' &&
      options?.scopedSources
    )
      return {
        kind: 'job',
        definitionId: request.definitionId,
        definitionVersion: '1',
        revision: 'builtin.mcp.source:1',
        effects: ['unknown'],
        hardAllowed: true,
        safeRead: false,
      };
    if (request.kind === 'job')
      for (const [id, server] of servers) {
        if (
          request.definitionId === `mcp.connection.${id}` &&
          request.definitionVersion === server.configDigest
        )
          return {
            kind: request.kind,
            definitionId: request.definitionId,
            definitionVersion: request.definitionVersion,
            revision: server.configDigest,
            effects: [server.effect],
            hardAllowed: !!options?.transportPort,
            safeRead: false,
          };
      }
    return null;
  }
  function listCapabilities(): readonly CapabilityDescription[] {
    if (!lifecycle) return Object.freeze([]);
    return Object.freeze(
      [
        ...(lifecycle.extension.tools ?? []).map(
          (tool) =>
            describe({
              kind: 'tool',
              definitionId: tool.id,
              definitionVersion: tool.version,
            } as AuthorizationRequest)!,
        ),
        ...(lifecycle.extension.actions ?? []).map(
          (action) =>
            describe({
              kind: 'job',
              definitionId: `${lifecycle.extension.id}/${action.id}`,
              definitionVersion: action.version,
            } as AuthorizationRequest)!,
        ),
        ...(lifecycle.extension.jobs ?? []).map(
          (job) =>
            describe({
              kind: 'job',
              definitionId: job.id,
              definitionVersion: job.version,
            } as AuthorizationRequest)!,
        ),
      ]
        .filter(Boolean)
        .map((description) =>
          Object.freeze({ ...description, effects: Object.freeze([...description.effects]) }),
        ),
    );
  }
  function select(
    configurations: readonly NamedConfiguration[] = [],
    toolIds: readonly string[] = [],
    sourceServers: readonly {
      id: string;
      configDigest: string | null;
      rawEntryDigest?: string;
      source?: { kind: string };
      name?: string;
      plugin?: boolean;
    }[] = [],
    clientApps: ReadonlyMap<string, string> = new Map(),
    connections?: Pick<
      ReturnType<
        typeof import('./plugin-authorization-handler').createPluginAuthorization
      >['connections'],
      'selected' | 'managesUserSources'
    >,
    reads?: McpReadAccess,
  ) {
    const skills = lifecycle ? createMcpSkills(lifecycle.invokeSkillAction) : undefined;
    let skillSources = new Map<string, McpSkillSource>();
    const selected = new Map<string, { configDigest: string }>();
    for (const configuration of configurations) {
      if (
        Object.keys(configuration).some(
          (field) => !['id', 'enabled', 'configDigest', 'definitionVersion'].includes(field),
        )
      )
        throw new AgentError('mcp_configuration_not_host_selected');
      if (configuration.enabled === false) continue;
      const server = servers.get(configuration.id);
      if (!server) throw new AgentError('mcp_server_unavailable');
      if (
        (configuration.configDigest !== undefined &&
          configuration.configDigest !== server.configDigest) ||
        (configuration.definitionVersion !== undefined &&
          configuration.definitionVersion !== server.configDigest)
      )
        throw new AgentError('mcp_definition_version_unavailable');
      selected.set(configuration.id, server);
    }
    if (selected.size && !options?.transportPort) throw new AgentError('mcp_transport_unavailable');
    const pluginIds = new Set(sourceServers.filter((s) => s.plugin).map((s) => s.id));
    const sourceNames = new Map(sourceServers.map(({ id, name }) => [id, name]));
    const managed = (id: string) =>
      clientApps.has(id) || (selectedSources.has(id) && !!connections?.managesUserSources());
    const origins = new Map(
      sourceServers.map((s) => [s.id, s.plugin ? 'managed_plugin' : s.source?.kind]),
    );
    const selectedSources = new Map<string, { rawEntryDigest: string; configDigest: string }>();
    for (const source of sourceServers) {
      if (!options?.scopedSources || !source.configDigest || servers.has(source.id))
        throw new AgentError('mcp_source_selection_unavailable');
      selected.set(source.id, { configDigest: source.configDigest });
      if (source.rawEntryDigest)
        selectedSources.set(source.id, {
          rawEntryDigest: source.rawEntryDigest,
          configDigest: source.configDigest,
        });
    }
    if (
      !options?.scopedSources &&
      toolIds.some((id) => id !== 'mcp.result.read' && tools.has(id)) &&
      !selected.size
    )
      throw new AgentError('mcp_selection_required');
    const snapshot = {
      servers: [...selected].map(([id, server]) => ({ id, configDigest: server.configDigest })),
    };
    const local = catalogue();
    const { dynamic, constrained, registeredNames, reviewScopes, sourceByTool } = local;
    let projectedConnections = new Set<string>();
    // Display is bounded and sanitized before admission; raw identity remains the exact
    // ToolDefinition and descriptor from the selected catalogue.
    const displayName = (name: unknown): string | undefined => {
      if (typeof name !== 'string') return undefined;
      const clean = name
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
      if (!clean) return undefined;
      const points = Array.from(clean);
      return points.length > 200 ? `${points.slice(0, 199).join('')}…` : clean;
    };
    const projectedTools = new WeakMap<object, ReturnType<typeof createUntrustedMcpTool>>();
    let registryOwner: Actor | undefined;
    const currentReads = new Map<string, ProfileRead>();
    const dispose = () => {
      if (registryOwner && readViews.get(registryOwner.runId) === currentReads)
        readViews.delete(registryOwner.runId);
      currentReads.clear();
      if (registryOwner && actors.get(registryOwner.runId)?.view === local)
        actors.delete(registryOwner.runId);
      registryOwner = undefined;
    };
    function actorCatalogue(request: AuthorizationRequest) {
      if (
        !registryOwner ||
        !request.runId ||
        request.sessionId === registryOwner.sessionId ||
        request.kind !== 'tool'
      )
        return local;
      const child = actors.get(request.runId);
      if (
        !child ||
        child.actor.sessionId !== request.sessionId ||
        child.actor.storeId !== registryOwner.storeId ||
        child.actor.workspaceId !== registryOwner.workspaceId ||
        child.parent.parentSessionId !== registryOwner.sessionId ||
        child.parent.parentRunId !== registryOwner.runId ||
        child.parent.rootWorkCommandId !== request.rootWorkCommandId ||
        child.parent.rootWorkSeq !== request.rootWorkSeq
      )
        return local;
      const exact = key(request.kind, request.definitionId, request.definitionVersion);
      const id = child.view.sourceByTool.get(exact);
      if (!id || !registryOwner.serverIds.has(id)) return local;
      const expected = selectedSources.get(id);
      const actual = child.selected.get(id);
      return expected &&
        actual &&
        expected.rawEntryDigest === actual.rawEntryDigest &&
        expected.configDigest === actual.configDigest
        ? child.view
        : local;
    }
    const readStepCapabilities: StepCapabilitiesReader = async (input) => {
      // Scoped hosts reselect per Run. A resumed step still requires its original catalogue.
      const bound = input.originalSnapshot;
      const initial = object(bound ?? null).selected;
      const servers =
        bound === undefined
          ? snapshot.servers
          : snapshot.servers.filter(
              (server) =>
                Array.isArray(initial) &&
                initial.some(
                  (raw) =>
                    object(raw).id === server.id &&
                    object(raw).configDigest === server.configDigest,
                ),
            );
      const permits = new Map<string, Awaited<ReturnType<McpReadAccess['readBindings']>>>();
      if (reads)
        for (const { id } of servers) {
          if (!selectedSources.has(id) || pluginIds.has(id) || clientApps.has(id)) continue;
          try {
            const bindings = await reads.readBindings(id);
            if (bindings.length) permits.set(id, structuredClone(bindings));
          } catch {
            // An unrelated stale source cannot prevent ordinary work or admit a reader.
            input.signal.throwIfAborted();
          }
        }
      const selectedServerIds = servers
        .map((server) => server.id)
        .filter((id) => !reads?.readOnly || permits.has(id));
      const readBinding = (
        serverId: string,
        label: string,
        id: string,
        version: string,
        descriptor: Parameters<typeof bindReadOperation>[2],
        generation?: string,
      ) => {
        const source = selectedSources.get(serverId);
        const bindings = permits.get(serverId);
        if (!source || !bindings || !reads) return;
        return bindReadOperation(bindings, label, descriptor, [
          input.command.originStoreId,
          input.command.subjectId,
          input.session.workspaceId,
          reads.recipient,
          serverId,
          source.rawEntryDigest,
          source.configDigest,
          id,
          version,
          generation ?? null,
        ]);
      };
      const nextSkills = new Map<string, McpSkillSource>();
      const profileApps = await connections?.selected(
        input.command.originStoreId,
        [...selectedSources.keys()].filter(
          (id) =>
            selectedServerIds.includes(id) &&
            (!input.revalidateOnly || projectedConnections.has(id)),
        ),
        clientApps,
        input.revalidateOnly ? 'observe' : 'warm',
        input.command.subjectId,
        selectedSources,
        input.session.workspaceId,
        registryOwner?.runId === input.run.id ? undefined : input.session.id,
      );
      const cached = lifecycle
        ? await lifecycle.readStepCapabilities({
            ...input,
            selectedServerIds,
            delegation: reads?.delegation,
            admitTool: (tool, extensionId) =>
              (!reads || reads.allowed(extensionId, tool.id, tool.version)) &&
              (!input.admitDelegatedTool || input.admitDelegatedTool(tool, extensionId)),
            ...(input.revalidateOnly ? { existingBorrowed: projectedConnections } : {}),
            ...(reads?.readOnly
              ? {
                  admitReadTool(
                    serverId: string,
                    label: string,
                    id: string,
                    version: string,
                    descriptor: Json,
                  ) {
                    const raw = object(descriptor);
                    if (
                      typeof raw.name !== 'string' ||
                      !raw.inputSchema ||
                      raw.execution ||
                      Object.keys(raw).some(
                        (k) => !['name', 'annotations', 'description', 'inputSchema'].includes(k),
                      )
                    )
                      return false;
                    return !!readBinding(
                      serverId,
                      label,
                      id,
                      version,
                      raw as Parameters<typeof bindReadOperation>[2],
                    );
                  },
                }
              : {}),
            collectSkillSource: (source) => {
              if (selected.get(source.serverId)?.configDigest === source.configDigest)
                nextSkills.set(source.serverId, source);
            },
            stableDiscovery:
              selectedServerIds.length > 0 ||
              toolIds.includes('mcp.sources.list') ||
              (toolIds.includes('mcp.connect') && !!options?.scopedSources),
            selectedSources,
            profileApps,
            managedServerIds: new Set([...selectedSources.keys()].filter(managed)),
          })
        : { extensions: [], toolIds: [], snapshot: { mcp: [] } };
      skillSources = nextSkills;
      const facts = cached.snapshot as { mcp: Json[] };
      if (!input.revalidateOnly)
        projectedConnections = new Set(
          facts.mcp.flatMap((item) => {
            const fact = object(item);
            return (fact.mcpBorrowProof || fact.profileConnectionId) &&
              typeof fact.serverId === 'string'
              ? [fact.serverId]
              : [];
          }),
        );
      const registrations = new Map<
        string,
        Pick<CapabilityDescription, 'mcpRegistration' | 'mcpGrantRegistration'>
      >();
      const borrowed = new Map<string, NonNullable<CapabilityDescription['mcpBorrowProof']>>();
      constrained.clear();
      const toolMetadata = new Map<string, ReturnType<typeof createUntrustedMcpTool>>();
      registeredNames.clear();
      reviewScopes.clear();
      sourceByTool.clear();
      dispose();
      registryOwner = {
        storeId: input.command.originStoreId,
        workspaceId: input.session.workspaceId,
        sessionId: input.session.id,
        runId: input.run.id,
        serverIds: new Set(selectedServerIds),
      };
      const byIdentity = new Map(profileApps?.map((app) => [app.identity, app]));
      if (!reads?.readOnly && byIdentity.size) {
        for (const fact of facts.mcp.map(object)) {
          if (fact.sourceAuthorized !== true || typeof fact.profileConnectionId !== 'string')
            continue;
          const app = byIdentity.get(fact.profileConnectionId);
          if (!app) continue;
          const { sessionId, runId, storeId: originalStoreId } = registryOwner;
          const { generation, configDigest } = app.adapter.getCatalogue();
          const binding = {
            originalStoreId,
            sessionId,
            runId,
            serverId: app.serverId,
            profileConnectionId: app.identity,
            configDigest,
            generation,
          };
          const ref = 'mc_' + createHash('sha256').update(JSON.stringify(binding)).digest('hex');
          fact.profileReadRef = ref;
          currentReads.set(ref, {
            binding: { ...binding, connectionKey: ref },
            scope: app.scope,
            assertFresh() {
              app.assertFresh();
              const current = app.adapter.getCatalogue();
              if (!current.available || current.generation !== generation)
                throw new AgentError('mcp_catalogue_stale');
            },
          });
        }
      }
      if (currentReads.size) readViews.set(input.run.id, currentReads);
      const extensions = cached.extensions.flatMap((extension) => {
        if (extension.id === 'builtin.mcp.discovery')
          return !reads || reads.allowed(extension.id, 'mcp.tools.search', '1') ? [extension] : [];
        const serverId = extension.id.slice('builtin.mcp.remote.'.length);
        const selectedServer = selected.get(serverId);
        if (!selectedServer) return [];
        const servers = facts.mcp.filter((fact) => {
          const info = object(fact);
          return (
            info.serverId === serverId &&
            info.sessionId === input.session.id &&
            info.originalStoreId === input.command.originStoreId &&
            info.runId === input.run.id &&
            info.configDigest === selectedServer.configDigest &&
            String(info.generation) === extension.version
          );
        });
        if (servers.length !== 1) return [];
        const fact = object(servers[0]!);
        const serverName = displayName(fact.serverName);
        if (!serverName) return [];
        const connection = fact.connectionExecutionId ?? fact.profileConnectionId;
        const source = selectedSources.get(serverId);
        const publication =
          typeof fact.profileConnectionId === 'string'
            ? byIdentity.get(fact.profileConnectionId)
            : undefined;
        const sourceAuthorized =
          !!source && fact.sourceAuthorized === true && publication?.serverId === serverId;
        const authority = sourceAuthorized ? publication.authorizationId : undefined;
        const origin =
          source && (!fact.profileConnectionId || sourceAuthorized)
            ? [
                input.command.originStoreId,
                input.command.subjectId,
                input.session.workspaceId,
                serverId,
                source.rawEntryDigest,
                source.configDigest,
              ]
            : undefined;
        // grantScopeDigest already binds the exact tool id, descriptor version and
        // argument boundary. Only this source/account part survives a reconnect.
        const mcpGrantRegistration =
          authority && origin
            ? createHash('sha256')
                .update(JSON.stringify([...origin, authority]))
                .digest('hex')
            : undefined;
        const tools = (extension.tools ?? []).filter((tool) => {
          let metadata = projectedTools.get(tool);
          if (!metadata) {
            const descriptor = lifecycle?.readToolReviewMetadata(tool);
            if (!descriptor) return false;
            metadata = createUntrustedMcpTool(descriptor);
            projectedTools.set(tool, metadata);
          }
          const toolName = displayName(metadata.name);
          if (!toolName) return false;
          const exact = key('tool', tool.id, tool.version);
          if (fact.mcpBorrowProof !== undefined) {
            const proof = object(fact.mcpBorrowProof);
            if (
              proof.serverId !== serverId ||
              proof.connectionExecutionId !== connection ||
              proof.sessionId !== fact.connectionSessionId ||
              typeof proof.identity !== 'string' ||
              typeof proof.grantId !== 'string'
            )
              return false;
            borrowed.set(exact, proof as NonNullable<CapabilityDescription['mcpBorrowProof']>);
          }
          const raw = permits.has(serverId) && lifecycle?.readToolReviewMetadata(tool);
          if (
            raw &&
            typeof connection === 'string' &&
            connection &&
            (!fact.profileConnectionId || sourceAuthorized)
          ) {
            const bound = readBinding(
              serverId,
              serverName,
              tool.id,
              tool.version,
              raw,
              authority ?? extension.version,
            );
            if (bound) constrained.set(exact, bound);
          }
          if (reads?.readOnly && !constrained.has(exact)) return false;
          const readScope = constrained.get(exact);
          if (readScope) {
            if (Array.isArray(fact.readScopes)) fact.readScopes.push(readScope.revision);
            else fact.readScopes = [readScope.revision];
          }
          if (typeof connection === 'string' && connection)
            registrations.set(exact, {
              ...(mcpGrantRegistration && { mcpGrantRegistration }),
              mcpRegistration: createHash('sha256')
                .update(
                  JSON.stringify([
                    serverId,
                    selectedServer.configDigest,
                    connection,
                    extension.version,
                    tool.id,
                    tool.version,
                  ]),
                )
                .digest('hex'),
            });
          // A refusal follows the selected source across connection rotations.
          // The registration above still binds the live slot and catalogue.
          if (origin && registrations.has(exact)) {
            const inheritedSource = createHash('sha256')
              .update(JSON.stringify([...origin, tool.id]))
              .digest('hex');
            reviewScopes.set(exact, { sourceAuthorized, inheritedSource });
          }
          toolMetadata.set(exact, metadata);
          if (registrations.has(exact)) sourceByTool.set(exact, serverId);
          registeredNames.set(exact, { serverName, toolName });
          return true;
        });
        return [{ ...extension, tools }];
      });
      dynamic.clear();
      for (const extension of extensions) {
        for (const [kind, definitions] of [
          ['tool', extension.tools ?? []],
          ['job', extension.jobs ?? []],
        ] as const)
          for (const definition of definitions)
            dynamic.set(
              key(kind, definition.id, definition.version),
              Object.freeze({
                kind,
                ...(kind === 'tool' &&
                toolMetadata.has(key(kind, definition.id, definition.version))
                  ? {
                      ...(borrowed.has(key(kind, definition.id, definition.version))
                        ? {
                            mcpBorrowProof: borrowed.get(
                              key(kind, definition.id, definition.version),
                            )!,
                          }
                        : {}),
                      ...registrations.get(key(kind, definition.id, definition.version)),
                      untrustedMcpTool: toolMetadata.get(
                        key(kind, definition.id, definition.version),
                      )!,
                    }
                  : {}),
                definitionId: definition.id,
                definitionVersion: definition.version,
                revision: `${extension.id}:${extension.version}:${definition.version}`,
                effects: Object.freeze(
                  extension.id === 'builtin.mcp.discovery' &&
                    kind === 'tool' &&
                    definition.id === 'mcp.tools.search' &&
                    definition.version === '1'
                    ? (['read'] as const)
                    : (['unknown'] as const),
                ),
                hardAllowed: true,
                safeRead:
                  extension.id === 'builtin.mcp.discovery' &&
                  kind === 'tool' &&
                  definition.id === 'mcp.tools.search' &&
                  definition.version === '1',
              }),
            );
      }
      const parent = reads?.delegation;
      if (
        parent?.parentRunId &&
        input.session.parentSessionId === parent.parentSessionId &&
        input.run.rootWorkCommandId === parent.rootWorkCommandId &&
        input.run.rootWorkSeq === parent.rootWorkSeq
      ) {
        actors.set(input.run.id, {
          actor: registryOwner,
          parent,
          selected: selectedSources,
          view: local,
        });
      }
      return {
        extensions,
        toolIds: extensions.flatMap((extension) => (extension.tools ?? []).map((tool) => tool.id)),
        snapshot: {
          selected: servers
            .filter(
              (server) =>
                !reads?.readOnly || facts.mcp.some((f) => object(f).serverId === server.id),
            )
            .map((server) => {
              const name = sourceNames.get(server.id);
              if (managed(server.id))
                return {
                  ...server,
                  ...(name && { name }),
                  ...(pluginIds.has(server.id) && { plugin: true }),
                  clientManaged: true,
                };
              return name
                ? { ...server, name, ...(pluginIds.has(server.id) ? { plugin: true } : {}) }
                : server;
            }),
          cached: facts.mcp.filter((fact) => selected.has((fact as { serverId: string }).serverId)),
        },
      };
    };
    return {
      snapshot,
      skills,
      get skillSources() {
        return skillSources;
      },
      dispose,
      listCapabilities(request?: AuthorizationRequest): readonly CapabilityDescription[] {
        const view = request ? actorCatalogue(request) : local;
        const delegated =
          request && view !== local
            ? view.dynamic.get(key(request.kind, request.definitionId, request.definitionVersion))
            : undefined;
        return Object.freeze([
          ...listCapabilities().filter(
            (description) =>
              !description.definitionId.startsWith('mcp.connection.') ||
              selected.has(description.definitionId.slice('mcp.connection.'.length)),
          ),
          ...dynamic.values(),
          ...(delegated &&
          !dynamic.has(key(delegated.kind, delegated.definitionId, delegated.definitionVersion))
            ? [delegated]
            : []),
        ]);
      },
      profileReadHint(request: AuthorizationRequest) {
        const ref = object(request.input).connectionRef;
        if (
          !request.runId ||
          typeof ref !== 'string' ||
          !['mcp.resources.list', 'mcp.prompts.list'].includes(request.definitionId)
        )
          return;
        return profileRead(request.sessionId, request.runId, ref)?.binding;
      },
      connectionIdentity(request: AuthorizationRequest) {
        if (
          !(request.kind === 'tool' && request.definitionId === 'mcp.connect') &&
          !(
            request.kind === 'job' &&
            (request.definitionId === mcpSourceConnectionJobId ||
              request.definitionId.startsWith('mcp.connection.'))
          )
        )
          return;
        const { serverId } = object(request.input);
        if (typeof serverId !== 'string' || !selected.has(serverId)) return;
        const name = sourceNames.get(serverId) ?? serverId;
        const registered = options?.servers?.find((server) => server.id === serverId);
        const configDigest = servers.get(serverId)?.configDigest;
        const staticFacts =
          registered &&
          configDigest &&
          selected.get(serverId)?.configDigest === configDigest &&
          (request.kind === 'tool'
            ? request.definitionVersion === '1'
            : request.definitionId === `mcp.connection.${serverId}` &&
              request.definitionVersion === configDigest &&
              object(request.input).configDigest === configDigest)
            ? {
                kind: 'verified_registered_source',
                selectionOrigin: 'programmatic',
                configDigest,
                sourceAdmitted: true,
                transport: mcpConnectionReviewTransport(registered.transport),
              }
            : undefined;
        return {
          serverId,
          serverName: name,
          sourceKind: staticFacts?.selectionOrigin ?? origins.get(serverId),
          ...(staticFacts ? { sourceFacts: staticFacts } : {}),
        };
      },
      async reviewResource(
        request: AuthorizationRequest,
        storeId: string,
        host: AgentRuntime | undefined,
      ) {
        if (!host || request.definitionId !== 'mcp.resources.read') return;
        const item = await lifecycle?.readResourceReview(request, storeId, host);
        if (!item || selected.get(item.serverId)?.configDigest !== item.configDigest) return;
        const { serverId, uri, generation, resourceRef } = item;
        const name = displayName(sourceNames.get(serverId));
        return {
          serverId,
          ...(name && !restrictedReviewText(name) ? { serverName: name } : {}),
          uri,
          generation,
          resourceRef,
          trustedAsAuthority: false,
        };
      },
      async reviewCatalogueTarget(
        request: AuthorizationRequest,
        storeId: string,
        host: AgentRuntime | undefined,
      ) {
        if (!host) return;
        const item = await lifecycle?.readCatalogueTargetReview(request, storeId, host);
        if (!item || selected.get(item.serverId)?.configDigest !== item.configDigest) return;
        const { configDigest: _configDigest, ...facts } = item;
        const name = displayName(sourceNames.get(item.serverId));
        return {
          ...facts,
          ...(name && !restrictedReviewText(name) ? { serverName: name } : {}),
          trustedAsAuthority: false,
        };
      },
      reviewScope(request: AuthorizationRequest) {
        return actorCatalogue(request).reviewScopes.get(
          key(request.kind, request.definitionId, request.definitionVersion),
        );
      },
      approvalNames(
        request: AuthorizationRequest,
        policyRun?: { sessionId: string; runId: string },
      ) {
        const view = actorCatalogue(request);
        const owner = policyRun && policyRun.sessionId !== request.sessionId ? policyRun : request;
        return request.kind === 'tool' &&
          owner.sessionId === registryOwner?.sessionId &&
          owner.runId === registryOwner.runId
          ? (view.registeredNames.get(
              key(request.kind, request.definitionId, request.definitionVersion),
            ) ?? null)
          : null;
      },
      admissionError(request: AuthorizationRequest, resolvedInput: Json = request.input) {
        // Local scoped artifact retrieval is not a remote invocation. The Tool
        // independently proves the original owner, Store/Session and dispatch.
        if (
          request.kind === 'tool' &&
          request.definitionId === 'mcp.result.read' &&
          request.definitionVersion === '1' &&
          tools.has('mcp.result.read')
        )
          return null;
        if (
          (request.kind === 'tool' && tools.has(request.definitionId)) ||
          (request.kind === 'job' &&
            (actionIds.has(request.definitionId) ||
              request.definitionId.startsWith('mcp.connection.') ||
              request.definitionId === mcpSourceConnectionJobId))
        ) {
          const input = object(resolvedInput);
          if (
            typeof input.serverId !== 'string' ||
            !selected.has(input.serverId) ||
            (registryOwner &&
              registryOwner.sessionId === request.sessionId &&
              registryOwner.runId === request.runId &&
              !registryOwner.serverIds.has(input.serverId))
          )
            return 'mcp_server_not_selected';
          const reconnect =
            request.kind === 'job' &&
            ['mcp.reconnect', 'builtin.mcp/mcp.reconnect'].includes(request.definitionId) &&
            request.definitionVersion === '1';
          if (
            (reconnect ||
              request.definitionId === 'mcp.connect' ||
              request.definitionId === 'builtin.mcp/mcp.connect' ||
              request.definitionId === mcpSourceConnectionJobId) &&
            managed(input.serverId)
          )
            return 'mcp_connection_client_managed';
          if (reconnect) {
            const replacement =
              input.replacement &&
              typeof input.replacement === 'object' &&
              !Array.isArray(input.replacement)
                ? input.replacement
                : {};
            const registered = servers.get(input.serverId);
            if (registered) {
              if (
                !options?.transportPort ||
                replacement.kind !== 'static' ||
                replacement.expectedConfigDigest !== registered.configDigest
              )
                return 'mcp_definition_version_unavailable';
            } else if (
              !options?.scopedSources?.resolveReplacement ||
              replacement.kind !== 'source' ||
              typeof replacement.expectedConfigDigest !== 'string' ||
              !/^[a-f0-9]{64}$/.test(replacement.expectedConfigDigest)
            )
              return 'mcp_source_selection_unavailable';
          }
          if (
            !reconnect &&
            request.definitionId !== 'mcp.connect' &&
            request.definitionId !== 'builtin.mcp/mcp.connect' &&
            request.definitionId !== mcpSourceConnectionJobId &&
            !request.definitionId.startsWith('mcp.connection.') &&
            input.configDigest !== undefined &&
            input.configDigest !== selected.get(input.serverId)?.configDigest
          )
            return 'mcp_definition_version_unavailable';
        }
        if (
          (request.kind === 'tool' || request.kind === 'job') &&
          request.definitionId.startsWith('mcp.') &&
          !tools.has(request.definitionId) &&
          request.definitionId !== 'mcp.sources.list' &&
          !(
            request.kind === 'tool' &&
            request.definitionId === 'mcp.source.register' &&
            request.definitionVersion === '1'
          ) &&
          request.definitionId !== mcpSourceConnectionJobId &&
          !request.definitionId.startsWith('mcp.connection.') &&
          !actorCatalogue(request).dynamic.has(
            key(request.kind, request.definitionId, request.definitionVersion),
          )
        )
          return 'mcp_definition_not_selected';
        if (
          request.kind === 'job' &&
          dynamic.has(key(request.kind, request.definitionId, request.definitionVersion))
        ) {
          const input = object(resolvedInput);
          const binding =
            input.binding && typeof input.binding === 'object' && !Array.isArray(input.binding)
              ? input.binding
              : {};
          const server =
            typeof binding.serverId === 'string' ? selected.get(binding.serverId) : undefined;
          if (!server || binding.configDigest !== server.configDigest)
            return 'mcp_server_not_selected';
        }
        return null;
      },
      readStepCapabilities,
      describe: (request: AuthorizationRequest) => {
        const exact = key(request.kind, request.definitionId, request.definitionVersion);
        const view = actorCatalogue(request);
        const value = describe(request) ?? view.dynamic.get(exact) ?? null;
        // A previously bound read contract remains a separate ceiling. The
        // transport and catalogue registration always identify the actual actor.
        const permitted = (local.dynamic.has(exact) ? local : view).constrained.get(exact);
        if (value?.mcpRegistration && permitted)
          return permitted.matches(request.input)
            ? { ...value, mcpReadScope: permitted.revision }
            : { ...value, autoReview: 'check' as const };
        return value;
      },
    };
  }
  return {
    extension: lifecycle?.extension,
    borrowSearch: lifecycle?.borrowSearch,
    readLiveConnection: lifecycle?.readLiveConnection,
    verifyConnectionReviewJob: lifecycle?.verifyConnectionReviewJob,
    reserveManagedPublication: lifecycle?.reserveManagedPublication,
    pluginCatalogue: lifecycle?.readPluginCatalogue,

    tools,
    describe,
    select,
    listCapabilities,
  };
}
