import { randomUUID } from 'node:crypto';
import type {
  ActionContext,
  JobDefinition,
  JobHandle,
  Json,
  OperationRef,
  ToolContext,
  ToolResult,
} from '../../extensions';
import { dispatchScopeLeaves } from '../../permissions/dispatch-scope';
import { McpHttpPreWireError } from '../errors';
import { createMcpAdapter, McpAdapterError } from '../index';
import { mcpReferenceResult } from '../model-reference';
import { requestMcpProviderAction } from '../provider-action';
import {
  confirmedStop,
  confirmedTransportStop,
  decodeReconnectionInput,
  equal as proofEqual,
  hash as proofHash,
  object as proofObject,
  proveCarrier,
  type ReconnectionStage,
  reconnectionId,
  reconnectionType,
  stoppedOrUnopened,
} from '../reconnection-proof';
import type { McpReconnectionInput } from '../reconnection-types';
import { mcpToolTitle } from '../tool-title';
import { publishToolsSnapshot } from '../tools-metadata';
import { presentMcpSearch, searchMcpCatalogue } from '../tools-search';
import type { createRegistry } from './create-registry';
import {
  bindingProperties,
  contentType,
  deferred,
  digest,
  type Entry,
  freeze,
  inputSchema,
  type McpScopedSourceResolution,
  mcpLifecycleExtensionId,
  mcpSourceConnectionJobId,
  modelIntentType,
  object,
  refreshContentType,
  refreshId,
  type Server,
  scopeKey,
  type Ticket,
} from './shared';

type Renewal = {
  revision: string;
  configDigest: string;
  intentKey: string;
  previous: Json;
  pendingRevision?: string;
};
export function createConnections(registryState: ReturnType<typeof createRegistry>) {
  const {
    admitted,
    port,
    assertTicket,
    assertManagedSourceNotRemoving,
    entries,
    live,
    tickets,
    unopened,
    timeout,
    starting,
    confirmPublication,
    wireFresh,
    end,
    stop,
    confirmedStartupFailure,
    processEvidence,
    retire,
    servers,
    options,
    releaseTicket,
    confirmScopePublication,
    claim,
    waitReady,
    credentialFailure,
  } = registryState;

  const createConnectionJob = (staticServer?: Server): JobDefinition => ({
    id: staticServer ? `mcp.connection.${staticServer.id}` : mcpSourceConnectionJobId,
    version: staticServer?.configDigest ?? '1',
    description: 'Own one scoped MCP transport; opening requires ordinary Job permission',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'serverId',
        'configDigest',
        'originStoreId',
        'key',
        'bootstrapId',
        ...(!staticServer ? ['captureDigest', 'parentExecutionId', 'parentInputDigest'] : []),
      ],
      properties: {
        serverId: staticServer ? { const: staticServer.id } : inputSchema.properties.serverId,
        configDigest: staticServer
          ? { const: staticServer.configDigest }
          : bindingProperties.configDigest,
        originStoreId: { type: 'string' },
        bootstrapId: { type: 'string' },
        key: inputSchema.properties.key,
        ...(!staticServer
          ? {
              captureDigest: bindingProperties.configDigest,
              parentExecutionId: { type: 'string', minLength: 1, maxLength: 256 },
              parentInputDigest: bindingProperties.configDigest,
            }
          : {}),
      },
    },
    // This Job owns a connection until transport stop, rather than a bounded process task.
    // Scope admission and the live connection map retain its lifetime ownership independently.
    async start(input, context) {
      const value = input as {
        serverId: string;
        configDigest: string;
        originStoreId: string;
        key: string;
        bootstrapId: string;
        captureDigest?: string;
        parentExecutionId?: string;
        parentInputDigest?: string;
      };
      const prepare = async () => {
        if (registryState.closed) throw new McpAdapterError('mcp_transport_unavailable');
        const admission = admitted.get(value.bootstrapId);
        const server = staticServer ?? admission?.server;
        const source = staticServer ? undefined : admission?.source;
        const jobPort = source?.transportPort ?? port;
        if (!server || !jobPort) throw new McpAdapterError('mcp_bootstrap_unavailable');
        const startupTimeout = source?.startupTimeoutMs;
        if (
          startupTimeout !== undefined &&
          (server.transport.type !== 'stdio' ||
            !Number.isSafeInteger(startupTimeout) ||
            startupTimeout < 1 ||
            startupTimeout > 60_000)
        )
          throw new McpAdapterError('invalid_mcp_configuration');
        if (value.serverId !== server.id || value.configDigest !== server.configDigest)
          throw new McpAdapterError('mcp_catalogue_stale');
        if (
          !admission ||
          admission.storeId !== value.originStoreId ||
          admission.sessionId !== context.sessionId ||
          admission.serverId !== server.id ||
          admission.key !== value.key
        )
          throw new McpAdapterError('mcp_bootstrap_unavailable');
        if (
          !staticServer &&
          (!source ||
            source.captureDigest !== value.captureDigest ||
            admission.parentExecutionId !== value.parentExecutionId ||
            admission.parentInputDigest !== value.parentInputDigest)
        )
          throw new McpAdapterError('mcp_bootstrap_unavailable');
        assertTicket(admission.ticket);
        await Promise.race([
          admission.ticket.openAllowed.promise,
          new Promise<never>((_resolve, reject) => {
            if (context.signal.aborted) {
              reject(context.signal.reason);
              return;
            }
            const abort = () => reject(context.signal.reason);
            context.signal.addEventListener('abort', abort, { once: true });
            void admission.ticket.openAllowed.promise.then(
              () => context.signal.removeEventListener('abort', abort),
              () => context.signal.removeEventListener('abort', abort),
            );
          }),
        ]);
        context.signal.throwIfAborted();
        assertTicket(admission.ticket);
        if (admission.withdrawn) throw new McpAdapterError('mcp_source_stale');
        assertManagedSourceNotRemoving(value.originStoreId, source);
        if (admission.ticket.bootstrapExecutionId !== context.executionId)
          throw new McpAdapterError('mcp_bootstrap_unavailable');
        admitted.delete(value.bootstrapId);
        if (entries.size >= 512) throw new McpAdapterError('mcp_scope_limit');
        const scopeId = scopeKey(value.originStoreId, context.sessionId, server.id);
        const existing = live.get(scopeId);
        if (existing && !existing.terminal)
          throw new McpAdapterError('mcp_connection_already_live');
        return { admission, server, source, jobPort, scopeId, startupTimeout };
      };
      let prepared: Awaited<ReturnType<typeof prepare>>;
      try {
        prepared = await prepare();
      } catch (error) {
        // Only this local preflight has run: neither an Entry nor an owned port was created.
        const ticket = [...tickets.values()].find(
          (candidate) =>
            candidate.bootstrapId === value.bootstrapId &&
            candidate.bootstrapExecutionId === context.executionId &&
            candidate.scope === scopeKey(value.originStoreId, context.sessionId, value.serverId),
        );
        if (
          !ticket?.verifyUnopened ||
          entries.has(context.executionId) ||
          unopened.has(context.executionId) ||
          ticket.newEntry?.executionId === context.executionId ||
          !(await ticket.verifyUnopened(context.sessionId, context.executionId, input))
        )
          throw error;
        if (unopened.size >= 512 || unopened.has(context.executionId))
          throw new McpAdapterError('mcp_scope_limit');
        const handle: JobHandle = {
          reference: { executionId: context.executionId, unopened: true },
        };
        unopened.set(context.executionId, {
          handle,
          code: error instanceof McpAdapterError ? error.code : 'mcp_bootstrap_unavailable',
        });
        return handle;
      }
      const { admission, server, source, jobPort, scopeId, startupTimeout } = prepared;
      const assertToolResultFresh = source?.assertToolResultFresh;
      const entry: Entry = {
        epoch: ++registryState.holderEpoch,
        executionId: context.executionId,
        sessionId: context.sessionId,
        storeId: value.originStoreId,
        serverId: server.id,
        server,
        signal: context.signal,
        definitionId: staticServer ? `mcp.connection.${server.id}` : mcpSourceConnectionJobId,
        definitionVersion: staticServer ? server.configDigest : '1',
        ...(source ? { source } : {}),
        key: value.key,
        readinessTimeoutMs: startupTimeout ?? timeout,
        ready: deferred(),
        end: deferred(),
      };
      entries.set(context.executionId, entry);
      starting.get(context.executionId)?.resolve(entry);
      starting.delete(context.executionId);
      admission.ticket.newEntry = entry;
      live.set(scopeId, entry);
      let observeOpening: ((result: 'ready' | 'failed' | 'cancelled') => void) | undefined;
      const beginOpening = () => {
        try {
          observeOpening = source?.observeOpening?.();
        } catch {
          /* Optional presentation only. */
        }
      };
      const publishOpening = (result: 'ready' | 'failed' | 'cancelled') => {
        try {
          observeOpening?.(result);
        } catch {
          /* Presentation cannot affect the owned Job. */
        }
      };
      let openingAttempted = false;
      try {
        context.signal.throwIfAborted();
        assertManagedSourceNotRemoving(value.originStoreId, source);
        source?.assertFresh({ signal: context.signal });
        const binding = Object.freeze({
          serverId: server.id,
          scopeId,
          sessionId: context.sessionId,
          executionId: context.executionId,
          configDigest: server.configDigest,
          originalStoreId: value.originStoreId,
          configuration: structuredClone(server.transport),
        });
        if (source?.prepareOpening) {
          beginOpening();
          await source.prepareOpening(binding, { signal: context.signal });
          context.signal.throwIfAborted();
          if (entry.stopRequested) throw new McpAdapterError('mcp_connection_stopped_before_ready');
        }
        entry.adapter = createMcpAdapter({
          id: server.id,
          transport: server.transport,
          limits: server.limits,
          initializeTimeoutMs: startupTimeout,
          pluginDiscovery: !!source?.managedPublicationSource,
          skillDiscovery: true,
          ...(source?.loginAfterToolFailure
            ? {
                onAuthFailure: (
                  code: 'mcp_oauth_login_required' | 'mcp_oauth_reauth_required',
                  toolContext: ToolContext,
                  rejection?: import('../index').McpHttpAuthRejection['rejection'],
                ) =>
                  requestMcpProviderAction(
                    {
                      serverId: server.id,
                      serverName: source.label ?? server.id,
                      code,
                      ...(rejection ? { rejection } : {}),
                      login: source.loginAfterToolFailure!,
                    },
                    toolContext,
                  ),
              }
            : {}),
          admitToolCall: async () => {
            await confirmPublication(entry);
            wireFresh(entry);
            if (tickets.has(scopeId)) throw new McpAdapterError('mcp_scope_transition_unconfirmed');
          },
          assertFresh: () => {
            // This local probe performs no RPC. Every Tool/Task wire then awaits admitToolCall;
            // explicit resource/prompt reads await confirmPublication in their leaf adapter.
            wireFresh(entry, true);
            source?.assertFresh({ signal: context.signal });
          },
          ...(assertToolResultFresh
            ? {
                assertToolResultFresh: () => {
                  wireFresh(entry);
                  if (tickets.has(scopeId))
                    throw new McpAdapterError('mcp_scope_transition_unconfirmed');
                  assertToolResultFresh({ signal: context.signal });
                },
              }
            : {}),
          createTransport: async () => {
            assertManagedSourceNotRemoving(value.originStoreId, source);
            source?.assertFresh({ signal: context.signal });
            assertTicket(admission.ticket);
            if (admission.ticket.newEntry !== entry)
              throw new McpAdapterError('mcp_holder_changed');
            openingAttempted = true;
            if (!source?.prepareOpening) beginOpening();
            try {
              entry.transport = await jobPort.open(binding, { signal: context.signal });
            } catch (error) {
              if (
                source &&
                server.transport.type === 'http' &&
                error instanceof McpHttpPreWireError
              )
                openingAttempted = false;
              throw error;
            }
            void entry.transport.stopped.then(
              (value) => end(entry, value.supervision),
              () => end(entry, 'unknown'),
            );
            if (
              registryState.closed ||
              entry.stopRequested ||
              context.signal.aborted ||
              tickets.get(admission.ticket.scope) !== admission.ticket ||
              admission.ticket.mode === 'quarantined'
            ) {
              // A stop may have arrived before there was a handle. Collect the actual late handle
              // before the SDK starts it, and retain unknown supervision if stop is unconfirmed.
              await stop(entry);
              throw new McpAdapterError('mcp_connection_stopped_before_ready');
            }
            return entry.transport.transport;
          },
        });
        entry.scope = entry.adapter.scope(scopeId);
        // Discovery belongs to the admitted opening; later cached calls use wireFresh.
        await entry.scope.snapshotTools();
        assertTicket(admission.ticket);
        context.signal.throwIfAborted();
        source?.assertFresh({ signal: context.signal });
        if (registryState.closed || entry.stopRequested || entry.terminal)
          throw new McpAdapterError('mcp_connection_unavailable');
        publishOpening('ready');
        entry.ready.resolve();
        return {
          reference: {
            executionId: context.executionId,
            serverId: server.id,
            scopeId,
            configDigest: server.configDigest,
          },
        };
      } catch (error) {
        entry.failureCode ??=
          error instanceof McpAdapterError ? error.code : 'mcp_connection_failed';
        const cancelled = context.signal.aborted || entry.stopRequested;
        const classify =
          !cancelled &&
          entry.failureCode === 'mcp_connection_failed' &&
          entry.transport?.readStartupFailure;
        const publishFailure = () => {
          publishOpening(cancelled ? 'cancelled' : 'failed');
          entry.ready.reject(new McpAdapterError(entry.failureCode!));
        };
        if (!classify) publishFailure();
        if (source && !openingAttempted) {
          // This local source fence ran before the owned port was ever invoked. No handle exists.
          end(entry, 'ended');
        } else {
          const confirmation = await stop(entry);
          if (!entry.transport && confirmation.status === 'unknown') end(entry, 'unknown');
        }
        if (classify) {
          entry.failureCode = confirmedStartupFailure(entry) ?? entry.failureCode;
          publishFailure();
        }
        // Preserve a real owned handle even when discovery failed; later exact cancel can retry stop.
        return {
          reference: {
            executionId: context.executionId,
            serverId: server.id,
            scopeId,
            configDigest: server.configDigest,
          },
        };
      }
    },
    async *observe(handle) {
      const neverOpened = unopened.get(String(object(handle.reference).executionId));
      if (neverOpened?.handle === handle) {
        yield {
          type: 'terminal',
          result: {
            outcome: 'failed',
            content: neverOpened.code,
            details: { transportStopped: true, remoteToolStopConfirmed: false },
          },
          supervision: 'ended',
        };
        return;
      }
      const entry = entries.get((handle.reference as { executionId: string }).executionId);
      if (!entry) {
        yield {
          type: 'terminal',
          result: { outcome: 'outcome_unknown', content: 'mcp_handle_unavailable' },
          supervision: 'unknown',
        };
        return;
      }
      yield {
        type: 'progress',
        value: {
          ready: !entry.failureCode && !entry.terminal,
          serverId: entry.serverId,
          ...processEvidence(entry),
        },
      };
      const supervision = await entry.end.promise;
      yield {
        type: 'terminal',
        result: {
          outcome:
            supervision === 'ended'
              ? entry.failureCode
                ? 'failed'
                : 'cancelled'
              : 'outcome_unknown',
          content: entry.failureCode ?? 'MCP owned transport ended',
          details: {
            transportStopped: supervision === 'ended',
            remoteToolStopConfirmed: false,
            ...processEvidence(entry),
          },
        },
        supervision,
      };
    },
    async cancel(handle) {
      const neverOpened = unopened.get(String(object(handle.reference).executionId));
      if (neverOpened?.handle === handle) return { status: 'already_finished' };
      const entry = entries.get((handle.reference as { executionId: string }).executionId);
      return entry ? stop(entry) : { status: 'unknown' };
    },
    async dispose(handle) {
      const id = String(object(handle.reference).executionId);
      if (unopened.get(id)?.handle === handle) {
        unopened.delete(id);
        return;
      }
      const entry = entries.get((handle.reference as { executionId: string }).executionId);
      if (entry?.terminal === 'ended') {
        if (!entry.disposed) await entry.scope?.release();
        entry.disposed = true;
        retire(entry);
      }
    },
  });
  const jobs: JobDefinition[] = [...servers.values()].map(createConnectionJob);
  if (options.scopedSources) jobs.push(createConnectionJob());
  async function safeJobTerminal(context: ActionContext, ticket: Ticket) {
    try {
      if (!ticket.ref?.executionId || !ticket.jobInputDigest) return false;
      const n = await context.getExecution(ticket.ref.executionId);
      return (
        !!n &&
        n.id === ticket.ref.executionId &&
        n.kind === 'job' &&
        n.parentExecutionId === ticket.executionId &&
        n.originCommandId === ticket.ref.commandId &&
        n.originStoreId === ticket.ref.originStoreId &&
        n.sessionId === ticket.ref.sessionId &&
        n.inputDigest === ticket.jobInputDigest &&
        n.definitionId === ticket.jobDefinitionId &&
        n.definitionVersion === ticket.jobDefinitionVersion &&
        n.rootWorkCommandId === ticket.rootWorkCommandId &&
        n.rootWorkSeq === ticket.rootWorkSeq &&
        stoppedOrUnopened(
          n,
          ticket.newEntry
            ? {
                serverId: ticket.newEntry.serverId,
                configDigest: ticket.newEntry.server.configDigest,
              }
            : undefined,
        )
      );
    } catch {
      return false;
    }
  }
  async function releaseStoppedOpening(
    context: ActionContext,
    storeId: string,
    sessionId: string,
    serverId: string,
  ) {
    const scope = scopeKey(storeId, sessionId, serverId);
    const ticket = tickets.get(scope);
    if (
      !ticket?.releaseAfterStoppedOpening ||
      ticket.mode !== 'quarantined' ||
      ticket.completed ||
      !ticket.ref?.executionId ||
      registryState.closed ||
      context.signal.aborted
    )
      return;
    const identity = () =>
      proofHash({
        scope: ticket.scope,
        epoch: ticket.epoch,
        executionId: ticket.executionId,
        inputDigest: ticket.inputDigest,
        ref: ticket.ref as unknown as Json,
        bootstrapId: ticket.bootstrapId ?? null,
        bootstrapExecutionId: ticket.bootstrapExecutionId ?? null,
        jobInputDigest: ticket.jobInputDigest ?? null,
        jobDefinitionId: ticket.jobDefinitionId ?? null,
        jobDefinitionVersion: ticket.jobDefinitionVersion ?? null,
        rootWorkCommandId: ticket.rootWorkCommandId ?? null,
        rootWorkSeq: ticket.rootWorkSeq ?? null,
      });
    const originalIdentity = identity();
    const entry = ticket.newEntry;
    const entryStopped = () =>
      entry
        ? ticket.newEntry === entry &&
          entries.get(ticket.ref!.executionId!) === entry &&
          live.get(scope) === entry &&
          entry.terminal === 'ended'
        : !ticket.newEntry &&
          !entries.has(ticket.ref!.executionId!) &&
          live.get(scope) === ticket.holder;
    if (!entryStopped()) return;
    const parent = await context.getExecution(ticket.executionId);
    if (
      !parent ||
      parent.id !== ticket.executionId ||
      parent.originStoreId !== storeId ||
      parent.sessionId !== sessionId ||
      parent.inputDigest !== ticket.inputDigest ||
      !['tool', 'job'].includes(parent.kind) ||
      !['mcp.connect', `${mcpLifecycleExtensionId}/mcp.connect`].includes(
        parent.definitionId ?? '',
      ) ||
      parent.definitionVersion !== '1' ||
      !['failed', 'cancelled', 'outcome_unknown'].includes(parent.status) ||
      !(await safeJobTerminal(context, ticket))
    )
      return;
    if (
      registryState.closed ||
      context.signal.aborted ||
      tickets.get(scope) !== ticket ||
      ticket.mode !== 'quarantined' ||
      !ticket.releaseAfterStoppedOpening ||
      ticket.completed ||
      identity() !== originalIdentity ||
      !entryStopped()
    )
      return;
    releaseTicket(ticket);
  }
  async function connect(input: Json, context: ActionContext): Promise<ToolResult> {
    const raw = input;
    const request = {
      ...object(input),
      key:
        typeof object(input).key === 'string'
          ? object(input).key
          : `c-${digest(context.executionId).slice(0, 48)}`,
    } as { serverId: string; key: string };
    const own = await context.getExecution(context.executionId);
    if (
      !own?.originStoreId ||
      !own.inputDigest ||
      own.sessionId !== context.sessionId ||
      own.definitionVersion !== '1' ||
      !['tool', 'job'].includes(own.kind) ||
      !['mcp.connect', `${mcpLifecycleExtensionId}/mcp.connect`].includes(own.definitionId ?? '') ||
      own.inputDigest !== proofHash(raw)
    )
      return {
        outcome: 'failed',
        content: 'operation_unverifiable',
        details: { adapterAttempted: false },
      };
    // A connect routed before the root's approval may now be a purely local
    // catalogue search. Never fall through to transport setup on this path.
    const auth = (context as ToolContext).dispatchAuthorization?.snapshot;
    if (auth && JSON.stringify(auth).includes('"mcpBorrowProof"')) {
      const proofs = [...dispatchScopeLeaves(auth, 'permission_grant_changed')]
        .map((l) => object(l.data.capability).mcpBorrowProof)
        .filter(Boolean);
      const proof = object(proofs[0]);
      const search = (context as ToolContext).mcpSearch;
      const scope = scopeKey(own.originStoreId, String(proof.sessionId), request.serverId);
      const member = scopeKey(own.originStoreId, context.sessionId, request.serverId);
      const entry = live.get(scope);
      if (
        !search ||
        (search.type && search.type !== 'tool') ||
        !entry?.scope ||
        !entry.adapter ||
        !entry.source?.borrow ||
        entry.executionId !== proof.connectionExecutionId ||
        proof.serverId !== request.serverId ||
        object(input).key !== undefined ||
        proofs.some((p) => digest(p!) !== digest(proof))
      )
        throw new McpAdapterError('mcp_source_scope_invalid');
      const metadata = entry.adapter.getToolsMetadata();
      const assertFresh = async () => {
        context.signal.throwIfAborted();
        await confirmPublication(entry);
        wireFresh(entry);
        entry.source!.assertFresh({ signal: context.signal });
        if (
          live.get(scope) !== entry ||
          live.has(member) ||
          tickets.has(scope) ||
          tickets.has(member) ||
          entry.terminal ||
          entry.stopRequested ||
          credentialFailure(entry) ||
          entry.adapter?.getCatalogue().generation !== metadata.generation
        )
          throw new McpAdapterError('mcp_source_scope_invalid');
      };
      await assertFresh();
      const titles = new Map<string, string>();
      for (const item of metadata.tools) {
        const title = mcpToolTitle(item.descriptor);
        if (title) titles.set(item.definitionId, title);
      }
      const found = await searchMcpCatalogue(
        [
          {
            serverId: entry.serverId,
            label: entry.source.label ?? entry.serverId,
            tools: entry.scope.getCachedTools(),
            titles,
            names: new Map(metadata.tools.map((t) => [t.definitionId, t.descriptor.name])),
            assertFresh,
          },
        ],
        {
          query: search.query,
          limit: search.limit,
          name: search.name,
          source: search.source,
          serverId: request.serverId,
        },
        context.signal,
        [],
        (context as ToolContext).discovery,
        context.sessionId,
      );
      await assertFresh();
      return { ...found, details: { discovery: found.details! } };
    }
    const liveConnectionIds = auth
      ? [...dispatchScopeLeaves(auth, 'permission_grant_changed')]
          .map((leaf) => object(leaf.data.capability).mcpLiveConnectionId)
          .filter((id): id is string => typeof id === 'string')
      : [];
    const liveConnectionId = liveConnectionIds[0];
    if (liveConnectionIds.some((id) => id !== liveConnectionId))
      return {
        outcome: 'failed',
        content: 'mcp_connection_unavailable',
        details: { adapterAttempted: false },
      };
    let renewal: Renewal | undefined;
    if (object(input).key === undefined) {
      const intentKey = `connection-intent/${request.serverId}`;
      let intent = await context.records.get(intentKey);
      if (!intent) {
        try {
          intent = await context.records.write({
            key: intentKey,
            expectedRevision: null,
            contentType: modelIntentType,
            contentVersion: 1,
            value: {
              serverId: request.serverId,
              key: request.key,
              executionId: own.id,
              inputDigest: own.inputDigest,
            },
            executable: true,
          });
        } catch (error) {
          if ((error as { code?: string }).code !== 'record_revision_conflict') throw error;
          intent = await context.records.get(intentKey);
        }
      }
      const value = object(intent?.value);
      if (
        !intent ||
        intent.contentType !== modelIntentType ||
        intent.contentVersion !== 1 ||
        intent.forkProvenance ||
        intent.originStoreId !== own.originStoreId ||
        intent.sessionId !== context.sessionId ||
        value.serverId !== request.serverId ||
        typeof value.key !== 'string' ||
        typeof value.executionId !== 'string'
      )
        return {
          outcome: 'failed',
          content: 'operation_unverifiable',
          details: { adapterAttempted: false },
        };
      const freshKey = request.key;
      request.key = value.key;
      if (value.executionId !== own.id) {
        const original = await context.getExecution(value.executionId);
        const entry = live.get(scopeKey(own.originStoreId, context.sessionId, request.serverId));
        if (
          original?.kind !== 'tool' ||
          original.extensionId !== mcpLifecycleExtensionId ||
          original.definitionId !== 'mcp.connect' ||
          original.definitionVersion !== '1' ||
          original.sessionId !== context.sessionId ||
          original.originStoreId !== own.originStoreId ||
          original.inputDigest !== value.inputDigest
        )
          return {
            outcome: 'failed',
            content: 'operation_unverifiable',
            details: { adapterAttempted: false },
          };
        if (
          ['dispatching', 'running'].includes(original.status) &&
          (!entry || entry.key === value.key)
        ) {
          return {
            outcome: 'failed',
            content: 'mcp_connection_in_progress',
            details: {
              adapterAttempted: false,
              original_execution_id: original.id,
              original_status: original.status,
            },
          };
        }
        // A new model call may replace only a proven stopped transport. Explicit
        // keys, historical references and an uncertain opening remain immutable.
        if (
          (!entry || entry.terminal) &&
          ['succeeded', 'failed', 'cancelled'].includes(original.status) &&
          own.kind === 'tool'
        ) {
          const record = await context.records.get(`connection/${request.serverId}/${value.key}`);
          // Startup can fail before publication. The parent may finish before the
          // owned Job reports its terminal state. Re-read that exact Job on retry.
          const failedOpening = original.status !== 'succeeded';
          const result = object(original.result);
          const saved = failedOpening ? object(result.details) : object(record?.value),
            ref = object(saved.operationRef);
          const job =
            typeof ref.executionId === 'string'
              ? await context.getExecution(ref.executionId)
              : null;
          if (
            (failedOpening
              ? !record && result.outcome === original.status && saved.ready === false
              : record &&
                !record.forkProvenance &&
                record.originStoreId === own.originStoreId &&
                record.sessionId === context.sessionId &&
                record.contentType === contentType &&
                record.contentVersion === 1 &&
                saved.originalStoreId === own.originStoreId &&
                saved.serverId === request.serverId) &&
            typeof saved.configDigest === 'string' &&
            ref.extensionId === mcpLifecycleExtensionId &&
            ref.key === `connection/${request.serverId}/${value.key}` &&
            ref.originStoreId === own.originStoreId &&
            ref.sessionId === context.sessionId &&
            job &&
            job.id === ref.executionId &&
            job.kind === 'job' &&
            job.originCommandId === ref.commandId &&
            job.originStoreId === own.originStoreId &&
            job.sessionId === context.sessionId &&
            job.parentExecutionId === original.id &&
            job.rootWorkCommandId === original.rootWorkCommandId &&
            job.rootWorkSeq === original.rootWorkSeq &&
            ((job.definitionId === mcpSourceConnectionJobId && job.definitionVersion === '1') ||
              (job.definitionId === 'mcp.connection.' + request.serverId &&
                job.definitionVersion === saved.configDigest)) &&
            stoppedOrUnopened(job, {
              serverId: request.serverId,
              configDigest: saved.configDigest,
            }) &&
            confirmedTransportStop(job, {
              serverId: request.serverId,
              configDigest: saved.configDigest,
            })
          ) {
            renewal = {
              revision: intent.revision,
              configDigest: saved.configDigest,
              intentKey,
              previous: intent.value,
            };
            request.key = freshKey;
          }
        }
        if (
          !renewal &&
          (!entry || entry.terminal || (entry.key === value.key && original.status !== 'succeeded'))
        )
          return {
            outcome: 'failed',
            content: 'mcp_historical_connection_unavailable',
            details: {
              adapterAttempted: false,
              original_execution_id: original.id,
              original_status: original.status,
            },
          };
        // An explicit host reconnect may already have replaced this intent.
        // Observe that exact live connection; never start another transport.
        if (!renewal && entry) request.key = entry.key;
      }
    }
    let ticket: Ticket;
    try {
      await confirmScopePublication(own.originStoreId, context.sessionId, request.serverId);
      await releaseStoppedOpening(context, own.originStoreId, context.sessionId, request.serverId);
      ticket = claim(
        own.originStoreId,
        context.sessionId,
        request.serverId,
        own.id,
        own.inputDigest,
        'opening',
      );
    } catch (error) {
      return {
        outcome: 'failed',
        content: error instanceof McpAdapterError ? error.code : 'mcp_connection_unavailable',
        details: { adapterAttempted: false },
      };
    }
    try {
      const modelInput = object(raw).key === undefined;
      const result = await connectCore(
        request,
        context,
        ticket,
        undefined,
        modelInput,
        renewal,
        liveConnectionId,
      );
      ticket.completed = result.outcome === 'succeeded';
      if (!modelInput) return result;
      const connected = mcpReferenceResult(result, 'connection', context.executionId, {
        serverId: request.serverId,
        connectionKey: request.key,
        configDigest: object(result.details).configDigest!,
        generation: object(result.details).generation!,
        connectionExecutionId: object(object(result.details).operationRef).executionId!,
      });
      const search = (context as ToolContext).mcpSearch;
      if (!search || connected.outcome !== 'succeeded') return connected;
      if (search.type === 'resource' || search.type === 'prompt')
        return {
          ...connected,
          content: JSON.stringify({
            connection_ref: object(connected.details).connection_ref,
            next: 'Repeat search_tools with the same type, connection_ref and optional query to list the catalogue.',
          }),
        };
      // Read only this newly authorized publication. Keep the original connection
      // proof in details for reference resolution and cold reconciliation.
      const entry = live.get(ticket.scope);
      if (
        !entry?.scope ||
        !entry.adapter ||
        entry.executionId !== object(object(result.details).operationRef).executionId
      )
        return connected;
      const metadata = entry.adapter.getToolsMetadata();
      const titles = new Map<string, string>();
      for (const { definitionId, descriptor } of metadata.tools) {
        const title = mcpToolTitle(descriptor);
        if (title) titles.set(definitionId, title);
      }
      const found = await searchMcpCatalogue(
        [
          {
            serverId: entry.serverId,
            label: entry.source?.label ?? entry.serverId,
            tools: entry.scope.getCachedTools(),
            titles,
            names: new Map(metadata.tools.map((t) => [t.definitionId, t.descriptor.name])),
            async assertFresh() {
              assertTicket(ticket);
              wireFresh(entry);
              entry.source?.assertFresh({ signal: context.signal });
              if (
                entry.terminal ||
                entry.stopRequested ||
                credentialFailure(entry) ||
                entry.adapter?.getCatalogue().generation !== metadata.generation
              )
                throw new McpAdapterError('mcp_connection_unavailable');
            },
          },
        ],
        {
          query: search.query,
          limit: search.limit,
          name: search.name,
          source: search.source,
          serverId: 'server_name' in search || 'server_id' in search ? request.serverId : undefined,
        },
        context.signal,
        [],
        (context as ToolContext).discovery,
        context.sessionId,
      );
      return {
        ...connected,
        details: { ...object(connected.details), discovery: found.details! },
        content: presentMcpSearch({
          ...object(found.details),
          connection_ref: object(connected.details).connection_ref!,
        }),
      };
    } finally {
      if (tickets.get(ticket.scope) === ticket) {
        const settled = await safeJobTerminal(context, ticket);
        // Restore the last proven stopped connection only after an unopened or
        // confirmed-terminal attempt. An unresolved ensure retains its fence.
        try {
          if (
            renewal?.pendingRevision &&
            !ticket.completed &&
            (!ticket.ensureAttempted || settled)
          ) {
            await context.records.write({
              key: renewal.intentKey,
              expectedRevision: renewal.pendingRevision,
              contentType: modelIntentType,
              contentVersion: 1,
              executable: true,
              value: renewal.previous,
            });
          }
        } finally {
          if (ticket.ensureAttempted && !ticket.completed && !settled) {
            ticket.mode = 'quarantined';
            ticket.releaseAfterStoppedOpening = true;
          } else {
            releaseTicket(ticket);
          }
          if (!ticket.completed)
            ticket.openAllowed.reject(new McpAdapterError('mcp_connection_unavailable'));
        }
      }
    }
  }
  async function connectCore(
    input: Json,
    context: ActionContext,
    ticket: Ticket,
    replacement?: { server: Server; source?: McpScopedSourceResolution },
    currentGeneration = false,
    renewal?: Renewal,
    liveConnectionId?: string,
  ): Promise<ToolResult> {
    if (registryState.closed || (!port && !options.scopedSources))
      return {
        outcome: 'failed',
        content: 'mcp_transport_unavailable',
        details: { adapterAttempted: false },
      };
    const request = input as { serverId: string; key: string };
    const own = await context.getExecution(context.executionId);
    if (!own?.originStoreId) return { outcome: 'failed', content: 'operation_unverifiable' };
    let server = replacement?.server ?? servers.get(request.serverId);
    let source: McpScopedSourceResolution | undefined = replacement?.source;
    if (!server && !replacement && options.scopedSources) {
      try {
        if (
          own.id !== context.executionId ||
          own.sessionId !== context.sessionId ||
          own.definitionVersion !== '1' ||
          !['mcp.connect', `${mcpLifecycleExtensionId}/mcp.connect`].includes(
            own.definitionId ?? '',
          ) ||
          !own.inputDigest
        )
          throw new McpAdapterError('operation_unverifiable');
        source = await options.scopedSources.resolve(
          {
            serverId: request.serverId,
            sessionId: context.sessionId,
            executionId: context.executionId,
          },
          { signal: context.signal },
        );
        const captured = freeze(structuredClone(source.server));
        if (
          captured.id !== request.serverId ||
          !/^[a-f0-9]{64}$/.test(source.captureDigest) ||
          (source.snapshotDigest !== undefined && !/^[a-f0-9]{64}$/.test(source.snapshotDigest))
        )
          throw new McpAdapterError('mcp_source_unavailable');
        server = {
          ...captured,
          configDigest: createMcpAdapter(captured).getCatalogue().configDigest,
        };
        assertManagedSourceNotRemoving(own.originStoreId, source);
        source.assertFresh({ signal: context.signal });
      } catch (error) {
        return {
          outcome: context.signal.aborted ? 'cancelled' : 'failed',
          content: error instanceof McpAdapterError ? error.code : 'mcp_source_unavailable',
          details: { adapterAttempted: false },
        };
      }
    }
    if (!server)
      return {
        outcome: 'failed',
        content: 'mcp_server_unavailable',
        details: { adapterAttempted: false },
      };
    assertTicket(ticket);
    const recordKey = `connection/${server.id}/${request.key}`;
    const prior = await context.records.get(recordKey);
    assertTicket(ticket);
    source?.assertFresh({ signal: context.signal });
    const priorDigest = object(prior?.value).configDigest;
    if (
      prior &&
      (prior.originStoreId !== own.originStoreId ||
        prior.sessionId !== context.sessionId ||
        prior.forkProvenance ||
        prior.contentType !== contentType ||
        prior.contentVersion !== 1 ||
        object(prior.value).serverId !== server.id ||
        typeof priorDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(priorDigest))
    )
      return { outcome: 'failed', content: 'operation_unverifiable' };
    if (prior && priorDigest !== server.configDigest)
      return {
        outcome: 'failed',
        content: 'mcp_source_stale',
        details: { adapterAttempted: false },
      };
    let entry = live.get(scopeKey(own.originStoreId, context.sessionId, server.id));
    if (prior) {
      const original = (prior.value as { operationRef?: OperationRef }).operationRef;
      if (!entry || entry.terminal || !entry.ref || original?.executionId !== entry.ref.executionId)
        return {
          outcome: 'failed',
          content: 'mcp_historical_connection_unavailable',
          details: { adapterAttempted: false },
        };
    }
    if (entry?.terminal) entry = undefined;
    if (
      entry &&
      (entry.server.configDigest !== server.configDigest ||
        (entry.source?.snapshotDigest !== undefined && source?.snapshotDigest !== undefined
          ? entry.source.snapshotDigest !== source.snapshotDigest
          : entry.source?.captureDigest !== source?.captureDigest))
    )
      return {
        outcome: 'failed',
        content: 'mcp_source_stale',
        details: { adapterAttempted: false },
      };
    // Authorization to observe a previously approved live owner cannot open a new transport.
    if (
      liveConnectionId &&
      (!entry || entry.executionId !== liveConnectionId || !entry.ref || renewal)
    )
      return {
        outcome: 'failed',
        content: 'mcp_connection_unavailable',
        details: { adapterAttempted: false },
      };
    if (renewal) {
      if (renewal.configDigest !== server.configDigest)
        return {
          outcome: 'failed',
          content: 'mcp_source_stale',
          details: { adapterAttempted: false },
        };
      if (entry || prior || !own.inputDigest)
        return {
          outcome: 'failed',
          content: 'mcp_scope_transition_unconfirmed',
          details: { adapterAttempted: false },
        };
      assertTicket(ticket);
      const pending = await context.records.write({
        key: renewal.intentKey,
        expectedRevision: renewal.revision,
        contentType: modelIntentType,
        contentVersion: 1,
        executable: true,
        value: {
          serverId: server.id,
          key: request.key,
          executionId: own.id,
          inputDigest: own.inputDigest,
        },
      });
      renewal.pendingRevision = pending.revision;
      assertTicket(ticket);
      source?.assertFresh({ signal: context.signal });
    }
    let ref = entry?.ref;
    if (!ref) {
      if (entries.size >= 512 || starting.size >= 512 || admitted.size >= 512)
        return {
          outcome: 'failed',
          content: 'mcp_scope_limit',
          details: { adapterAttempted: false },
        };
      const bootstrapId = randomUUID();
      assertTicket(ticket);
      ticket.bootstrapId = bootstrapId;
      admitted.set(bootstrapId, {
        ticket,
        storeId: own.originStoreId,
        sessionId: context.sessionId,
        serverId: server.id,
        key: request.key,
        ...(source
          ? { source, server, parentExecutionId: own.id, parentInputDigest: own.inputDigest! }
          : {}),
      });
      try {
        const jobInput: Json = {
          serverId: server.id,
          configDigest: server.configDigest,
          originStoreId: own.originStoreId,
          key: request.key,
          bootstrapId,
          ...(source
            ? {
                captureDigest: source.captureDigest,
                parentExecutionId: own.id,
                parentInputDigest: own.inputDigest!,
              }
            : {}),
        };
        ticket.jobInputDigest = proofHash(jobInput);
        ticket.jobDefinitionId = source ? mcpSourceConnectionJobId : `mcp.connection.${server.id}`;
        ticket.jobDefinitionVersion = source ? '1' : server.configDigest;
        ticket.rootWorkCommandId = own.rootWorkCommandId;
        ticket.rootWorkSeq = own.rootWorkSeq;
        ticket.ensureAttempted = true;
        ref = await context.operations.ensure({
          key: recordKey,
          cancellation: 'detached',
          request: {
            kind: 'job',
            definitionId: ticket.jobDefinitionId,
            definitionVersion: ticket.jobDefinitionVersion,
            input: jobInput,
          },
        });
        assertTicket(ticket);
        if (
          !ref.executionId ||
          ref.sessionId !== context.sessionId ||
          ref.originStoreId !== own.originStoreId ||
          ref.extensionId !== mcpLifecycleExtensionId ||
          ref.key !== recordKey
        )
          throw new McpAdapterError('operation_unverifiable');
        ticket.ref = ref;
        ticket.bootstrapExecutionId = ref.executionId;
        const originalRef = structuredClone(ref);
        const originalJobInputDigest = ticket.jobInputDigest;
        const originalJobDefinitionId = ticket.jobDefinitionId;
        const originalJobDefinitionVersion = ticket.jobDefinitionVersion;
        ticket.verifyUnopened = async (sessionId, executionId, originalInput) => {
          if (
            ticket.bootstrapId !== bootstrapId ||
            ticket.bootstrapExecutionId !== executionId ||
            originalRef.executionId !== executionId ||
            originalRef.sessionId !== sessionId ||
            originalRef.originStoreId !== own.originStoreId ||
            originalRef.extensionId !== mcpLifecycleExtensionId ||
            originalRef.key !== recordKey ||
            ticket.jobInputDigest !== originalJobInputDigest ||
            proofHash(originalInput) !== originalJobInputDigest ||
            entries.has(executionId)
          )
            return false;
          const actual = await context.getExecution(executionId);
          return (
            !!actual &&
            actual.id === executionId &&
            actual.kind === 'job' &&
            actual.originCommandId === originalRef.commandId &&
            actual.originStoreId === own.originStoreId &&
            actual.sessionId === sessionId &&
            // The connection is explicitly detached from its parent Run.
            actual.runId === null &&
            actual.parentExecutionId === own.id &&
            actual.rootWorkCommandId === own.rootWorkCommandId &&
            actual.rootWorkSeq === own.rootWorkSeq &&
            actual.definitionId === originalJobDefinitionId &&
            actual.definitionVersion === originalJobDefinitionVersion &&
            actual.inputDigest === originalJobInputDigest &&
            ['dispatching', 'running'].includes(actual.status) &&
            !entries.has(executionId)
          );
        };
        await ticket.onRef?.(ref);
        ticket.openAllowed.resolve();
      } catch (error) {
        ticket.openAllowed.reject(error);
        admitted.delete(bootstrapId);
        throw error;
      }
      try {
        entry = await waitReady(ref, context.signal, context.operations);
      } catch (error) {
        if (
          context.signal.aborted ||
          (error instanceof McpAdapterError &&
            ['mcp_ready_timeout', 'mcp_adapter_closed'].includes(error.code))
        ) {
          try {
            // Withdraw this exact unfinished opening, including a pending Job
            // approval. Acceptance is not a stop proof; finally keeps quarantine
            // until the original terminal evidence confirms stopped/unopened.
            await context.operations.cancel?.(ref);
          } catch {
            // A late handle/approval must still meet the quarantined ticket fence.
          }
        }
        return {
          outcome: context.signal.aborted ? 'cancelled' : 'failed',
          content: error instanceof McpAdapterError ? error.code : 'mcp_connection_unavailable',
          details: {
            operationRef: ref as unknown as Json,
            configDigest: server.configDigest,
            ready: false,
            stopConfirmed: false,
          },
        };
      }
      entry.ref = ref;
    }
    assertTicket(ticket);
    source?.assertFresh({ signal: context.signal });
    if (
      !entry?.scope ||
      entry.stopRequested ||
      entry.terminal ||
      !entry.adapter?.getCatalogue().available
    )
      return { outcome: 'failed', content: 'mcp_connection_unavailable' };
    const credentialError = credentialFailure(entry);
    if (credentialError)
      return { outcome: 'failed', content: credentialError, details: { adapterAttempted: false } };
    wireFresh(entry);
    const metadata = entry.adapter.getToolsMetadata();
    const catalogue = {
      configDigest: metadata.configDigest,
      generation: metadata.generation,
      definitions: metadata.tools.map((tool) => ({
        id: tool.definitionId,
        version: tool.definitionVersion,
      })),
    };
    const value: Json = prior
      ? structuredClone(prior.value)
      : {
          originalStoreId: own.originStoreId,
          serverId: server.id,
          configDigest: catalogue.configDigest,
          generation: catalogue.generation,
          definitions: catalogue.definitions,
          operationRef: ref as unknown as Json,
        };
    if (!prior)
      await context.records.write({
        key: recordKey,
        expectedRevision: null,
        contentType,
        contentVersion: 1,
        executable: true,
        value,
      });
    if (!prior) {
      try {
        const snapshot = await publishToolsSnapshot(
          context,
          recordKey,
          ref!.executionId!,
          metadata,
        );
        return {
          outcome: 'succeeded',
          content: 'MCP catalogue ready; remote calls still require ordinary permission',
          details: {
            ...object(value),
            toolsMetadata: {
              recordKey: snapshot.recordKey,
              availability: snapshot.availability,
              reason: snapshot.reason,
            },
          },
        };
      } catch {
        return {
          outcome: 'outcome_unknown',
          content: 'mcp_tools_record_persistence_unconfirmed',
          details: { ...object(value), adapterAttempted: true, remoteStopConfirmed: false },
        };
      }
    }
    return {
      outcome: 'succeeded',
      content: 'MCP catalogue ready; remote calls still require ordinary permission',
      details: {
        ...object(value),
        ...(currentGeneration ? { generation: catalogue.generation } : {}),
      },
    };
  }
  async function reconnect(raw: Json, context: ActionContext): Promise<ToolResult> {
    const input = decodeReconnectionInput(raw);
    const own = await context.getExecution(context.executionId);
    if (
      !own?.originStoreId ||
      own.sessionId !== context.sessionId ||
      own.definitionId !== `${mcpLifecycleExtensionId}/${reconnectionId}` ||
      own.definitionVersion !== '1' ||
      own.kind !== 'job' ||
      own.inputDigest !== proofHash(input)
    )
      throw new McpAdapterError('operation_unverifiable');
    let ticket: Ticket | undefined,
      stage: ReconnectionStage | undefined,
      revision: string | null = null;
    let stopAttempted = false,
      stopConfirmed = false;
    const details = () => ({
      originalStoreId: own.originStoreId!,
      serverId: input.serverId,
      target: input.target,
      oldStop: stage?.oldStop ?? null,
      stopAttempted,
      newConnectionAttempted: ticket?.ensureAttempted === true,
      newOperationRef: stage?.newOperationRef ?? null,
      catalogue: stage?.catalogue ?? null,
    });
    const persist = async (next: ReconnectionStage['stage']) => {
      if (!stage) throw new McpAdapterError('mcp_reconnection_unconfirmed');
      stage = { ...stage, stage: next };
      const receipt = await context.records.write({
        key: `reconnection/${own.id}`,
        expectedRevision: revision,
        contentType: reconnectionType,
        contentVersion: 1,
        executable: true,
        value: stage as unknown as Json,
      });
      revision = receipt.revision;
    };
    try {
      context.signal.throwIfAborted();
      const observed = live.get(scopeKey(own.originStoreId, context.sessionId, input.serverId));
      const observedAdapter = observed?.adapter;
      if (observed) await confirmPublication(observed);
      const old = await proveCarrier(
        context,
        input.target.carrierExecutionId,
        input.target.carrierKey,
        input.serverId,
      );
      if (
        !observed?.scope ||
        !observedAdapter ||
        observed.terminal ||
        observed.stopRequested ||
        observed.executionId !== input.target.connectionExecutionId ||
        !proofEqual(observed.ref, input.target.operationRef) ||
        !proofEqual(old.ref, input.target.operationRef) ||
        old.catalogue.configDigest !== input.target.configDigest ||
        old.connection.id !== observed.executionId ||
        !['running', 'dispatching'].includes(old.connection.status)
      )
        throw new McpAdapterError('mcp_reconnection_target_stale');
      const observedCatalogue = observedAdapter.getCatalogue();
      if (
        observedCatalogue.generation !== input.target.currentGeneration ||
        !observedCatalogue.available
      )
        throw new McpAdapterError('mcp_reconnection_target_stale');
      let source: McpScopedSourceResolution | undefined, server: Server | undefined;
      if (input.replacement.kind === 'static') server = servers.get(input.serverId);
      else {
        if (servers.has(input.serverId) || !options.scopedSources?.resolveReplacement)
          throw new McpAdapterError('mcp_source_unavailable');
        source = await options.scopedSources.resolveReplacement(
          {
            serverId: input.serverId,
            sessionId: context.sessionId,
            executionId: own.id,
            expectedConfigDigest: input.replacement.expectedConfigDigest,
            expectedReadSet: input.replacement.expectedReadSet,
          },
          { signal: context.signal },
        );
        const captured = freeze(structuredClone(source.server));
        if (
          captured.id !== input.serverId ||
          !/^[a-f0-9]{64}$/.test(source.captureDigest) ||
          (source.snapshotDigest !== undefined && !/^[a-f0-9]{64}$/.test(source.snapshotDigest))
        )
          throw new McpAdapterError('mcp_source_unavailable');
        source.assertFresh({ signal: context.signal });
        server = {
          ...captured,
          configDigest: createMcpAdapter(captured).getCatalogue().configDigest,
        };
      }
      if (
        !server ||
        server.configDigest !== input.replacement.expectedConfigDigest ||
        (!source && !port)
      )
        throw new McpAdapterError('mcp_source_stale');
      context.signal.throwIfAborted();
      if (await context.records.get(`connection/${input.serverId}/${input.key}`))
        throw new McpAdapterError('mcp_result_already_recorded');
      ticket = claim(
        own.originStoreId,
        context.sessionId,
        input.serverId,
        own.id,
        own.inputDigest,
        'replacing',
      );
      if (ticket.holder !== observed) throw new McpAdapterError('mcp_holder_changed');
      const checked = await proveCarrier(
        context,
        input.target.carrierExecutionId,
        input.target.carrierKey,
        input.serverId,
      );
      assertTicket(ticket);
      if (
        checked.record.revision !== old.record.revision ||
        !proofEqual(checked.ref, input.target.operationRef) ||
        observedAdapter.getCatalogue().generation !== input.target.currentGeneration
      )
        throw new McpAdapterError('mcp_reconnection_target_stale');
      stage = {
        version: 1,
        originalStoreId: own.originStoreId,
        sessionId: context.sessionId,
        executionId: own.id,
        input,
        inputDigest: own.inputDigest,
        targetRecordKey: old.record.key,
        targetRecordRevision: old.record.revision,
        stage: 'prepared',
        oldStop: null,
        newOperationRef: null,
        catalogue: null,
      };
      await persist('prepared');
      assertTicket(ticket);
      source?.assertFresh({ signal: context.signal });
      context.signal.throwIfAborted();
      stopAttempted = true;
      const confirmation = await stop(observed);
      if (!['stopped', 'already_finished'].includes(confirmation.status))
        throw new McpAdapterError('mcp_reconnection_stop_unconfirmed');
      await context.operations.wait(old.ref, { signal: context.signal, timeoutMs: timeout });
      const terminal = await context.getExecution(observed.executionId);
      if (!terminal) throw new McpAdapterError('mcp_reconnection_stop_unconfirmed');
      stage.oldStop = {
        connectionExecutionId: terminal.id,
        resultRevision: terminal.resultRevision,
        resultDigest: proofHash(terminal.result),
      };
      await confirmedStop(context, input, stage.oldStop);
      await persist('old_stopped');
      stopConfirmed = true;
      assertTicket(ticket);
      source?.assertFresh({ signal: context.signal });
      context.signal.throwIfAborted();
      ticket.mode = 'opening';
      ticket.onRef = async (ref) => {
        if (
          !stage ||
          !ref.executionId ||
          !proofEqual(ref, {
            commandId: ref.commandId,
            sessionId: context.sessionId,
            originStoreId: own.originStoreId,
            extensionId: mcpLifecycleExtensionId,
            key: `connection/${input.serverId}/${input.key}`,
            executionId: ref.executionId,
          })
        )
          throw new McpAdapterError('operation_unverifiable');
        stage.newOperationRef = ref as McpReconnectionInput['target']['operationRef'];
        await persist('new_planned');
      };
      const result = await connectCore(
        { serverId: input.serverId, key: input.key },
        context,
        ticket,
        { server, source },
      );
      if (result.outcome !== 'succeeded')
        throw new McpAdapterError('mcp_reconnection_new_unconfirmed');
      const catalogue = { ...proofObject(result.details) };
      const metadata = catalogue.toolsMetadata;
      delete catalogue.toolsMetadata;
      stage.catalogue = catalogue as Json;
      await persist('ready');
      const publishedEntry = ticket.newEntry;
      if (!publishedEntry || !stage.newOperationRef)
        throw new McpAdapterError('mcp_reconnection_unconfirmed');
      const originalInputDigest = own.inputDigest;
      const originalRef = structuredClone(stage.newOperationRef);
      const originalCatalogue = structuredClone(stage.catalogue);
      publishedEntry.confirmPublication = async () => {
        if (!context.readExecutionGroupSafety)
          throw new McpAdapterError('mcp_reconnection_scope_unavailable');
        const safety = await context.readExecutionGroupSafety();
        if (safety.originStoreId !== own.originStoreId)
          throw new McpAdapterError('mcp_reconnection_scope_unavailable');
        const proof = await proveCarrier(context, own.id, input.key, input.serverId);
        if (
          proof.e.originStoreId !== publishedEntry.storeId ||
          proof.e.sessionId !== publishedEntry.sessionId ||
          proof.e.inputDigest !== originalInputDigest ||
          !proofEqual(proof.ref, originalRef) ||
          !proofEqual(proof.catalogue, originalCatalogue) ||
          proof.connection.id !== publishedEntry.executionId ||
          proof.connection.parentExecutionId !== own.id ||
          !['dispatching', 'running'].includes(proof.connection.status) ||
          !proofEqual(publishedEntry.ref, originalRef)
        )
          throw new McpAdapterError('mcp_reconnection_scope_unavailable');
      };
      ticket.completed = true;
      ticket.mode = 'publishing';
      return {
        outcome: 'succeeded',
        content: 'MCP replacement ready; remote calls still require ordinary permission',
        details: {
          ...details(),
          ...(metadata === undefined ? {} : { toolsMetadata: metadata }),
        } as unknown as Json,
      };
    } catch (error) {
      if (ticket?.ensureAttempted && stage?.newOperationRef) {
        ticket.openAllowed.reject(error);
        try {
          // Failed opening can reject ready before the real Job result commit. A live
          // ready holder with a failed publication must stay quarantined, without waiting
          // for an unrelated future stop to classify this original publication failure.
          if (
            !ticket.newEntry ||
            ticket.newEntry.failureCode ||
            ticket.newEntry.terminal === 'ended'
          )
            await context.operations.wait(stage.newOperationRef, {
              signal: context.signal,
              timeoutMs: timeout,
            });
          ticket.safeTerminal = await safeJobTerminal(context, ticket);
        } catch {
          ticket.safeTerminal = false;
        }
      }
      const knownNoNew = !ticket?.ensureAttempted || ticket.safeTerminal === true;
      const knownStop = stopConfirmed;
      const outcome: ToolResult['outcome'] =
        (!stopAttempted || knownStop) && knownNoNew
          ? context.signal.aborted
            ? 'cancelled'
            : 'failed'
          : 'outcome_unknown';
      if (stage) {
        try {
          await persist(outcome === 'outcome_unknown' ? 'outcome_unknown' : 'failed');
        } catch {
          if (ticket) ticket.mode = 'quarantined';
          return {
            outcome: 'outcome_unknown',
            content: 'mcp_reconnection_persistence_unconfirmed',
            details: details() as unknown as Json,
          };
        }
      }
      return {
        outcome,
        content: error instanceof McpAdapterError ? error.code : 'mcp_reconnection_unconfirmed',
        details: details() as unknown as Json,
      };
    } finally {
      if (ticket && tickets.get(ticket.scope) === ticket) {
        if (
          ticket.mode === 'quarantined' ||
          (stopAttempted && !stopConfirmed) ||
          (ticket.ensureAttempted && !ticket.completed && !ticket.safeTerminal)
        )
          ticket.mode = 'quarantined';
        else if (ticket.mode !== 'publishing') {
          releaseTicket(ticket);
        }
        if (!ticket.completed)
          ticket.openAllowed.reject(new McpAdapterError('mcp_reconnection_unconfirmed'));
      }
    }
  }
  async function verifyLiveConnection(
    request: Readonly<Record<string, Json>>,
    context: ActionContext,
    originStoreId: string,
    action: 'read' | 'refresh',
  ) {
    const serverId = String(request.serverId);
    const entry = live.get(scopeKey(originStoreId, context.sessionId, serverId));
    if (entry) {
      try {
        await confirmPublication(entry);
        wireFresh(entry);
      } catch {
        return 'mcp_scope_transition_unconfirmed';
      }
    }
    const server = servers.get(serverId) ?? entry?.server;
    if (!server || server.configDigest !== request.configDigest) return 'mcp_catalogue_stale';
    const connection = await context.records.get(
      `connection/${server.id}/${request.connectionKey}`,
    );
    const saved = object(connection?.value);
    const originalRef = object(saved.operationRef);
    if (
      !connection ||
      connection.originStoreId !== originStoreId ||
      connection.sessionId !== context.sessionId ||
      connection.forkProvenance ||
      connection.contentType !== contentType ||
      connection.contentVersion !== 1 ||
      saved.originalStoreId !== originStoreId ||
      saved.serverId !== server.id ||
      saved.configDigest !== request.configDigest ||
      !Number.isSafeInteger(saved.generation) ||
      Number(saved.generation) > Number(request.generation) ||
      !entry?.scope ||
      entry.terminal ||
      !entry.ref ||
      entry.ref.executionId !== originalRef.executionId ||
      (action === 'refresh' && entry.executionId !== request.connectionExecutionId) ||
      entry.storeId !== originStoreId ||
      entry.sessionId !== context.sessionId
    )
      return 'mcp_historical_connection_unavailable';
    const catalogue = entry.adapter?.getCatalogue();
    if (!catalogue?.available || catalogue.generation !== request.generation)
      return 'mcp_historical_connection_unavailable';
    const actualConnection = await context.getExecution(entry.executionId);
    if (
      !actualConnection ||
      actualConnection.originStoreId !== originStoreId ||
      actualConnection.sessionId !== context.sessionId ||
      actualConnection.definitionId !== entry.definitionId ||
      actualConnection.definitionVersion !== entry.definitionVersion ||
      !['dispatching', 'running'].includes(actualConnection.status) ||
      originalRef.key !== entry.ref.key ||
      originalRef.commandId !== entry.ref.commandId ||
      originalRef.sessionId !== context.sessionId ||
      originalRef.originStoreId !== originStoreId ||
      originalRef.extensionId !== mcpLifecycleExtensionId
    )
      return 'operation_unverifiable';
    return { entry, server, connection, originalRef };
  }
  async function refresh(input: Json, context: ActionContext): Promise<ToolResult> {
    const reject = (code: string): ToolResult => ({
      outcome: context.signal.aborted ? 'cancelled' : 'failed',
      content: code,
      details: { adapterAttempted: false },
    });
    if (registryState.closed) return reject('mcp_connection_unavailable');
    const request = freeze(structuredClone(object(input)));
    const own = await context.getExecution(context.executionId);
    if (
      !own?.originStoreId ||
      own.id !== context.executionId ||
      own.sessionId !== context.sessionId ||
      own.definitionVersion !== '1' ||
      ![refreshId, `${mcpLifecycleExtensionId}/${refreshId}`].includes(own.definitionId ?? '')
    )
      return reject('operation_unverifiable');
    const verified = await verifyLiveConnection(request, context, own.originStoreId, 'refresh');
    if (typeof verified === 'string') return reject(verified);
    const { entry, server, connection, originalRef } = verified;

    const key = `refresh/${own.id}`;
    if (await context.records.get(key)) return reject('mcp_result_already_recorded');
    const scope = entry.scope;
    if (!scope) return reject('mcp_connection_unavailable');
    let result: ToolResult;
    let capturedRefresh: ReturnType<typeof scope.captureRefresh>;
    try {
      capturedRefresh = scope.captureRefresh(Number(request.generation));
      result = await capturedRefresh.execute({ signal: context.signal });
    } catch (error) {
      return reject(error instanceof McpAdapterError ? error.code : 'mcp_connection_unavailable');
    }
    if (result.outcome !== 'succeeded') return result;
    const value: Json = {
      originalStoreId: own.originStoreId,
      sessionId: context.sessionId,
      executionId: own.id,
      runId: own.runId,
      inputDigest: own.inputDigest ?? null,
      definitionId: own.definitionId!,
      definitionVersion: own.definitionVersion!,
      serverId: server.id,
      configDigest: server.configDigest,
      connectionKey: String(request.connectionKey),
      operationRef: originalRef,
      originalConnectionRevision: connection.revision,
      previousGeneration: Number(request.generation),
      ...object(result.details),
    };
    try {
      await context.records.write({
        key,
        expectedRevision: null,
        contentType: refreshContentType,
        contentVersion: 1,
        executable: true,
        value,
      });
    } catch {
      entry.adapter!.invalidateCatalogue();
      return {
        outcome: 'outcome_unknown',
        content: 'mcp_result_persistence_unconfirmed',
        details: { adapterAttempted: true, remoteStopConfirmed: false },
      };
    }
    try {
      const metadata = capturedRefresh.getToolsMetadata();
      if (!metadata || metadata.generation !== object(result.details).generation)
        throw new McpAdapterError('mcp_tools_metadata_unavailable');
      const snapshot = await publishToolsSnapshot(context, key, entry.executionId, metadata);
      return {
        ...result,
        details: {
          ...object(value),
          toolsMetadata: {
            recordKey: snapshot.recordKey,
            availability: snapshot.availability,
            reason: snapshot.reason,
          },
        },
      };
    } catch {
      return {
        outcome: 'outcome_unknown',
        content: 'mcp_tools_record_persistence_unconfirmed',
        details: { ...object(value), adapterAttempted: true, remoteStopConfirmed: false },
      };
    }
  }
  function verifyConnectionReviewJob(
    input: Json,
    executionId: string,
    sessionId: string,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const value = object(input);
    const admission =
      typeof value.bootstrapId === 'string' ? admitted.get(value.bootstrapId) : undefined;
    if (
      !admission?.source ||
      !admission.server ||
      admission.withdrawn ||
      !['stdio', 'http'].includes(admission.server.transport.type)
    )
      return false;
    const ticket = admission.ticket;
    if (
      registryState.closed ||
      ticket.mode !== 'opening' ||
      !ticket.ensureAttempted ||
      ticket.bootstrapExecutionId !== executionId ||
      ticket.jobDefinitionId !== mcpSourceConnectionJobId ||
      ticket.jobDefinitionVersion !== '1' ||
      ticket.jobInputDigest !== proofHash(input) ||
      admission.sessionId !== sessionId ||
      admission.storeId !== value.originStoreId ||
      admission.serverId !== value.serverId ||
      admission.key !== value.key ||
      admission.parentExecutionId !== value.parentExecutionId ||
      admission.parentInputDigest !== value.parentInputDigest ||
      admission.source.captureDigest !== value.captureDigest ||
      admission.server.configDigest !== value.configDigest
    )
      return false;
    try {
      assertTicket(ticket);
      assertManagedSourceNotRemoving(admission.storeId, admission.source);
      admission.source.assertFresh({ signal });
      return true;
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }
  return { jobs, connect, refresh, reconnect, verifyConnectionReviewJob, verifyLiveConnection };
}
