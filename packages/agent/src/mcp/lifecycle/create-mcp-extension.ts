import type { ActionContext, Extension, Json, ToolContext, ToolResult } from '../../extensions';
import { AgentError } from '../../storage/types';
import { readConnection } from '../connection-query';
import { McpAdapterError, type McpReadRequest } from '../index';
import { mcpModelInput, mcpReferenceResult } from '../model-reference';
import {
  decodeReconnectionInput,
  reconnectionId,
  reconnectionInputSchema,
  reconnectionType,
} from '../reconnection-proof';
import { readReconnection } from '../reconnection-query';
import { deliverMcpResult, mcpResultReadTool } from '../result-delivery';
import { readToolsPage, readToolsSnapshot, toolsSnapshotType } from '../tools-metadata';
import type { createConnections } from './create-connections';
import type { createRegistry } from './create-registry';
import {
  admitToolsRead,
  bindingProperties,
  contentType,
  digest,
  freeze,
  inputSchema,
  mcpLifecycleExtensionId,
  mcpReadToolIds,
  modelIntentType,
  object,
  readContentTypes,
  readSchema,
  refreshContentType,
  refreshId,
  refreshSchema,
  scopeKey,
  toolsView,
} from './shared';

export function createMcpExtension(
  registryState: ReturnType<typeof createRegistry>,
  connectionActions: ReturnType<typeof createConnections>,
) {
  const { live, confirmPublication, wireFresh, servers, tickets, credentialFailure } =
    registryState;
  const { jobs, connect, refresh, reconnect } = connectionActions;

  async function read(
    id: (typeof mcpReadToolIds)[number],
    input: Json,
    context: ActionContext,
  ): Promise<ToolResult> {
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
      own.sessionId !== context.sessionId ||
      own.id !== context.executionId ||
      own.definitionVersion !== '1' ||
      ![id, `${mcpLifecycleExtensionId}/${id}`].includes(own.definitionId ?? '')
    )
      return reject('operation_unverifiable');
    if (id === 'mcp.resources.list' || id === 'mcp.resources.read') {
      const result = await registryState.skillActions.execute(id, request, own, context.signal);
      if (result) return result;
    }
    const entry = live.get(
      scopeKey(own.originStoreId, context.sessionId, String(request.serverId)),
    );
    if (entry) {
      try {
        await confirmPublication(entry);
        wireFresh(entry);
      } catch {
        return reject('mcp_scope_transition_unconfirmed');
      }
    }
    const server = servers.get(String(request.serverId)) ?? entry?.server;
    if (!server || server.configDigest !== request.configDigest)
      return reject('mcp_catalogue_stale');
    const connection = await context.records.get(
      `connection/${server.id}/${request.connectionKey}`,
    );
    const saved = object(connection?.value);
    const originalRef = object(saved.operationRef);
    if (
      !connection ||
      connection.originStoreId !== own.originStoreId ||
      connection.sessionId !== context.sessionId ||
      connection.forkProvenance ||
      connection.contentType !== contentType ||
      connection.contentVersion !== 1 ||
      saved.originalStoreId !== own.originStoreId ||
      saved.serverId !== server.id ||
      saved.configDigest !== request.configDigest ||
      !Number.isSafeInteger(saved.generation) ||
      Number(saved.generation) > Number(request.generation) ||
      !entry?.scope ||
      entry.terminal ||
      !entry.ref ||
      entry.ref.executionId !== originalRef.executionId ||
      entry.storeId !== own.originStoreId ||
      entry.sessionId !== context.sessionId ||
      entry.adapter?.getCatalogue().generation !== request.generation ||
      !entry.adapter?.getCatalogue().available
    )
      return reject('mcp_historical_connection_unavailable');
    const actualConnection = await context.getExecution(entry.executionId);
    if (
      !actualConnection ||
      actualConnection.originStoreId !== own.originStoreId ||
      actualConnection.sessionId !== context.sessionId ||
      actualConnection.definitionId !== entry.definitionId ||
      actualConnection.definitionVersion !== entry.definitionVersion ||
      !['dispatching', 'running'].includes(actualConnection.status) ||
      originalRef.key !== entry.ref.key ||
      originalRef.commandId !== entry.ref.commandId ||
      originalRef.sessionId !== context.sessionId ||
      originalRef.originStoreId !== own.originStoreId ||
      originalRef.extensionId !== mcpLifecycleExtensionId
    )
      return reject('operation_unverifiable');
    const family = id.startsWith('mcp.resources.') ? 'resources' : 'prompts';
    const recordType = readContentTypes[family];
    const resultKey = `${family}/${own.id}`;
    // Core replay retains this Execution. An existing immutable result never starts another RPC.
    if (await context.records.get(resultKey)) return reject('mcp_result_already_recorded');
    const binding = freeze({
      originalStoreId: own.originStoreId,
      sessionId: context.sessionId,
      runId: own.runId,
      executionId: own.id,
      definitionId: own.definitionId!,
      definitionVersion: own.definitionVersion!,
      inputDigest: own.inputDigest ?? null,
      serverId: server.id,
      configDigest: server.configDigest,
      generation: Number(request.generation),
      connectionKey: String(request.connectionKey),
      connectionExecutionId: entry.executionId,
    });
    let rpc: McpReadRequest;
    if (id.endsWith('.list'))
      rpc = { method: family === 'resources' ? 'resources/list' : 'prompts/list' };
    else {
      const catalogueRecord = await context.records.get(
        `${family}/${request.catalogueExecutionId}`,
      );
      const catalogue = object(catalogueRecord?.value);
      const source = object(catalogue.binding);
      if (
        !catalogueRecord ||
        catalogueRecord.originStoreId !== own.originStoreId ||
        catalogueRecord.sessionId !== context.sessionId ||
        catalogueRecord.forkProvenance ||
        catalogueRecord.contentType !== recordType ||
        catalogueRecord.contentVersion !== 1 ||
        catalogue.kind !== 'list' ||
        source.executionId !== request.catalogueExecutionId ||
        source.originalStoreId !== own.originStoreId ||
        source.sessionId !== context.sessionId ||
        source.serverId !== server.id ||
        source.connectionExecutionId !== entry.executionId ||
        source.configDigest !== request.configDigest ||
        source.generation !== request.generation ||
        !Array.isArray(catalogue.descriptors)
      )
        return reject('mcp_catalogue_stale');
      const catalogueExecution = await context.getExecution(String(request.catalogueExecutionId));
      if (
        catalogueExecution?.status !== 'succeeded' ||
        catalogueExecution.originStoreId !== own.originStoreId ||
        catalogueExecution.sessionId !== context.sessionId ||
        catalogueExecution.runId !== source.runId ||
        catalogueExecution.definitionVersion !== '1' ||
        catalogueExecution.definitionId !== source.definitionId ||
        catalogueExecution.inputDigest !== source.inputDigest ||
        ![`mcp.${family}.list`, `${mcpLifecycleExtensionId}/mcp.${family}.list`].includes(
          catalogueExecution.definitionId ?? '',
        )
      )
        return reject('mcp_catalogue_stale');
      const target = catalogue.descriptors
        .map((value) => object(value))
        .find((descriptor) =>
          family === 'resources'
            ? descriptor.uri === request.uri
            : descriptor.name === request.name,
        );
      if (!target || digest(target) !== request.descriptorDigest)
        return reject('mcp_descriptor_stale');
      if (family === 'resources') rpc = { method: 'resources/read', uri: String(request.uri) };
      else {
        const args = object(request.arguments);
        const declared = Array.isArray(target.arguments)
          ? target.arguments.map((arg) => object(arg))
          : [];
        if (
          Object.keys(args).some(
            (name) => !declared.some((arg) => arg.name === name) || typeof args[name] !== 'string',
          ) ||
          declared.some(
            (arg) => arg.required === true && typeof args[String(arg.name)] !== 'string',
          )
        )
          return reject('mcp_arguments_invalid');
        rpc = {
          method: 'prompts/get',
          name: String(request.name),
          arguments: args as Record<string, string>,
        };
      }
    }
    let result: ToolResult;
    try {
      result = await entry.scope
        .captureRead(Number(request.generation))
        .execute(rpc, { signal: context.signal });
    } catch (error) {
      return reject(error instanceof McpAdapterError ? error.code : 'mcp_connection_unavailable');
    }
    if (result.outcome !== 'succeeded') return result;
    const raw = object(result.details).actualResult!;
    if (id.endsWith('.list')) {
      if (!Array.isArray(raw))
        return {
          outcome: 'outcome_unknown',
          content: 'mcp_output_invalid',
          details: { adapterAttempted: true },
        };
      const names = raw.map(
        (descriptor) => object(descriptor)[family === 'resources' ? 'uri' : 'name'],
      );
      if (
        names.some(
          (name) =>
            typeof name !== 'string' ||
            !name.length ||
            name.length > (family === 'resources' ? 8192 : 256),
        ) ||
        new Set(names).size !== names.length ||
        (family === 'prompts' &&
          raw.some((descriptor) => {
            const args = object(descriptor).arguments;
            if (args === undefined) return false;
            if (!Array.isArray(args) || args.length > 128) return true;
            const keys = args.map((arg) => object(arg).name);
            return (
              keys.some((name) => typeof name !== 'string' || !name.length || name.length > 256) ||
              new Set(keys).size !== keys.length
            );
          }))
      )
        return {
          outcome: 'outcome_unknown',
          content: 'mcp_output_invalid',
          details: { adapterAttempted: true },
        };
    }
    if (
      id === 'mcp.resources.read' &&
      (!Array.isArray(object(raw).contents) ||
        (object(raw).contents as Json[]).some((content) => object(content).uri !== request.uri))
    )
      return {
        outcome: 'outcome_unknown',
        content: 'mcp_resource_uri_unconfirmed',
        details: { adapterAttempted: true, remoteStopConfirmed: false },
      };
    // Remote role labels remain data inside this ordinary Tool body, never privileged instructions.
    const descriptors = id.endsWith('.list')
      ? (raw as Json[]).map((descriptor) => ({ descriptor, descriptorDigest: digest(descriptor) }))
      : undefined;
    const body = JSON.stringify({
      source: 'external_mcp_data',
      binding,
      request,
      result: raw,
      ...(descriptors ? { descriptors } : {}),
    });
    try {
      if (!id.endsWith('.list')) {
        const delivered = await deliverMcpResult(
          raw,
          context,
          (result) => JSON.stringify({ source: 'external_mcp_data', binding, request, result }),
          'succeeded',
          'runId' in context,
        );
        const resultArtifact = delivered.artifactRefs?.find(
          (ref) => ref.mediaType === 'text/plain; charset=utf-8',
        );
        await context.records.write({
          key: `${family}/${own.id}`,
          expectedRevision: null,
          contentType: recordType,
          contentVersion: 1,
          executable: true,
          value: {
            kind: family === 'resources' ? 'read' : 'get',
            binding,
            request,
            bodyBytes: Buffer.byteLength(delivered.content),
            ...(resultArtifact
              ? { resultArtifact: resultArtifact as unknown as Json }
              : { result: delivered.details ?? null }),
          },
        });
        return {
          ...delivered,
          details: { ...object(delivered.details), binding, recordKey: `${family}/${own.id}` },
        };
      }
      const large = Buffer.byteLength(body) > 8192 && !('runId' in context);
      if (large && !context.artifacts)
        return {
          outcome: 'outcome_unknown',
          content: 'mcp_complete_body_unavailable',
          details: { adapterAttempted: true },
        };
      const artifact = large
        ? await context.artifacts!.publish({
            key: `mcp-read-${own.id}`,
            content: new TextEncoder().encode(body),
            mediaType: 'application/json; charset=utf-8',
          })
        : undefined;
      const value: Json = {
        kind: id.endsWith('.list') ? 'list' : family === 'resources' ? 'read' : 'get',
        binding,
        request,
        bodyBytes: Buffer.byteLength(body),
        ...(id.endsWith('.list')
          ? {
              descriptors: raw,
              descriptorDigests: descriptors!.map((value) => value.descriptorDigest),
              ...(artifact ? { resultArtifact: artifact as unknown as Json } : {}),
            }
          : artifact
            ? { resultArtifact: artifact as unknown as Json }
            : { result: raw }),
      };
      await context.records.write({
        key: `${family}/${own.id}`,
        expectedRevision: null,
        contentType: recordType,
        contentVersion: 1,
        executable: true,
        value,
      });
      return {
        outcome: 'succeeded',
        content: artifact ? 'Complete external MCP data in the original scoped artifact.' : body,
        details: {
          binding,
          recordKey: `${family}/${own.id}`,
          ...(id.endsWith('.list')
            ? {
                descriptors: (raw as Json[]).map((descriptor) => ({
                  descriptor,
                  descriptorDigest: digest(descriptor),
                })),
              }
            : {}),
        },
        ...(artifact
          ? {
              artifactRefs: [artifact],
            }
          : {}),
      };
    } catch {
      return {
        outcome: 'outcome_unknown',
        content: 'mcp_result_persistence_unconfirmed',
        details: { adapterAttempted: true, remoteStopConfirmed: false },
      };
    }
  }
  const extension: Extension = {
    id: mcpLifecycleExtensionId,
    version: '1',
    apiMajor: 1,
    jobs,
    tools: [
      mcpResultReadTool,
      {
        id: 'mcp.connect',
        version: '1',
        model: { name: 'connect_mcp_server', snakeCase: true },
        description:
          'Connect a disconnected, manually managed MCP server only. Never connect a Kite-managed app or an already connected server. This operation has its own permission check.',
        inputSchema: {
          type: 'object',
          properties: { serverId: bindingProperties.serverId },
          required: ['serverId'],
          additionalProperties: false,
        },
        execute: connect,
      },
      {
        id: refreshId,
        version: '1',
        model: { name: 'refresh_mcp_catalogue', snakeCase: true },
        description:
          'Refresh tool definitions from the exact live MCP connection; use after server tools change, without reconnecting',
        inputSchema: {
          type: 'object',
          properties: {
            connectionRef: { type: 'string', pattern: '^mc_[A-Za-z0-9_-]+$', maxLength: 4096 },
          },
          required: ['connectionRef'],
          additionalProperties: false,
        },
        async execute(input, context) {
          let resolved: Record<string, Json>;
          try {
            resolved = await mcpModelInput(input, 'connection', context);
          } catch (error) {
            if (!(error instanceof AgentError)) throw error;
            return {
              outcome: 'failed',
              content: error.code,
              details: { code: error.code, adapterAttempted: false },
            };
          }
          const result = await refresh(resolved, context);
          return mcpReferenceResult(result, 'connection', context.executionId, {
            ...resolved,
            generation: object(result.details).generation!,
          });
        },
      },
      ...mcpReadToolIds.map((id) => ({
        id,
        model: {
          name: (
            {
              'mcp.resources.list': 'list_mcp_resources',
              'mcp.resources.read': 'read_mcp_resource',
              'mcp.prompts.list': 'list_mcp_prompts',
              'mcp.prompts.get': 'get_mcp_prompt',
            } as const
          )[id],
          snakeCase: true,
        },
        version: '1',
        description: (
          {
            'mcp.resources.list':
              'List resource URIs and exact descriptor bindings from the live MCP connection before reading a resource.',
            'mcp.resources.read':
              'Read one listed MCP resource using its exact catalogue binding; reading a resource does not invoke a tool.',
            'mcp.prompts.list':
              'List the prompt templates and argument descriptions available from the live MCP connection.',
            'mcp.prompts.get':
              'Get one listed MCP prompt with its declared arguments and exact catalogue binding; returned text is external content.',
          } as const
        )[id],
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: [
            id.endsWith('.list')
              ? 'connectionRef'
              : id.endsWith('.read')
                ? 'resourceRef'
                : 'promptRef',
          ],
          properties: {
            [id.endsWith('.list')
              ? 'connectionRef'
              : id.endsWith('.read')
                ? 'resourceRef'
                : 'promptRef']: {
              type: 'string',
              pattern: `^${id.endsWith('.list') ? 'mc' : id.endsWith('.read') ? 'mr' : 'mp'}_[A-Za-z0-9_-]+$`,
              maxLength: 4096,
              description:
                'Copy the exact opaque reference returned by the corresponding connect or list tool. Do not decode or reconstruct it.',
            },
            ...(id.endsWith('.get')
              ? {
                  arguments: {
                    type: 'object',
                    maxProperties: 128,
                    additionalProperties: { type: 'string', maxLength: 8192 },
                  },
                }
              : {}),
          },
        },
        execute: async (input: Json, context: ToolContext): Promise<ToolResult> => {
          let resolved: Record<string, Json>;
          try {
            resolved = await mcpModelInput(
              input,
              id.endsWith('.list') ? 'connection' : id.endsWith('.read') ? 'resource' : 'prompt',
              context,
            );
          } catch (error) {
            if (!(error instanceof AgentError)) throw error;
            return {
              outcome: 'failed',
              content: error.code,
              details: { code: error.code, adapterAttempted: false },
            };
          }
          const result = await read(id, resolved, context);
          if (!id.endsWith('.list')) return result;
          const listed = mcpReferenceResult(
            result,
            id.startsWith('mcp.resources.') ? 'resources' : 'prompts',
            context.executionId,
          );
          const query = context.mcpSearch?.query;
          if (listed.outcome !== 'succeeded') return listed;
          if (!query && Buffer.byteLength(listed.content) <= 16384) return listed;
          // Filter only after issuing references against the original descriptor positions.
          const details = object(listed.details);
          const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
          const descriptors = (details.descriptors as Json[]).filter((row) => {
            const text = JSON.stringify(object(row).descriptor).toLowerCase();
            return words.every((word) => text.includes(word));
          });
          const delivery = await deliverMcpResult({ ...details, descriptors }, context, (value) =>
            JSON.stringify(value),
          );
          // Opaque references name the original descriptor positions. Keep that
          // receipt authoritative; filtering/paging is only a model presentation.
          return {
            ...delivery,
            details: { ...object(delivery.details), ...details },
          };
        },
      })),
    ],
    actions: [
      {
        id: reconnectionId,
        version: '1',
        description:
          'Explicitly stop the exact owned MCP connection before admitting a replacement',
        inputSchema: reconnectionInputSchema,
        prepare: async (input: Json) => decodeReconnectionInput(input) as unknown as Json,
        execute: reconnect,
      },
      {
        id: 'mcp.connect',
        version: '1',
        description: 'Explicitly admit one scoped MCP connection',
        inputSchema,
        async prepare(input) {
          return input;
        },
        execute: connect,
      },
      {
        id: refreshId,
        version: '1',
        description: 'Explicitly refresh the exact live MCP tool catalogue; never reconnect',
        inputSchema: refreshSchema,
        prepare: async (input: Json) => structuredClone(input),
        execute: refresh,
      },
      ...mcpReadToolIds.map((id) => ({
        id,
        version: '1',
        description:
          'Read external MCP data through the exact original live connection; independent ordinary permission required',
        inputSchema: readSchema(id),
        prepare: async (input: Json) => structuredClone(input),
        execute: (input: Json, context: ActionContext) => read(id, input, context),
      })),
    ],
    records: [
      modelIntentType,
      contentType,
      refreshContentType,
      reconnectionType,
      toolsSnapshotType,
      ...Object.values(readContentTypes),
    ].map((contentType) => ({
      contentType,
      contentVersion: 1,
      schema: { type: 'object' },
    })),
    queries: [
      {
        id: 'mcp.reconnection',
        version: '1',
        outputSchema: { type: 'array' },
        description: 'Read one original forced reconnection; never reconnects',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['executionId'],
          properties: { executionId: bindingProperties.serverId },
        },
        async execute(input, context) {
          const originalId = String(object(input).executionId);
          const payload = await readReconnection(
            context,
            originalId,
            async (storeId, serverId, executionId, configDigest) => {
              const scope = scopeKey(storeId, context.sessionId, serverId);
              const entry = live.get(scope);
              if (
                !entry ||
                entry.executionId !== executionId ||
                entry.server.configDigest !== configDigest
              )
                return { live: false, generation: null };
              const ticket = tickets.get(scope);
              if (ticket?.mode === 'publishing' && ticket.executionId !== originalId)
                return { live: false, generation: null };
              try {
                await confirmPublication(entry);
                wireFresh(entry);
              } catch {
                return { live: false, generation: null };
              }
              const c = credentialFailure(entry) ? undefined : entry.adapter?.getCatalogue();
              return { live: !!c?.available, generation: c?.available ? c.generation : null };
            },
          );
          const result = [
            {
              extensionId: mcpLifecycleExtensionId,
              contentType: reconnectionType,
              contentVersion: 1,
              summary: 'Original forced reconnection; not permissions',
              payload: payload as unknown as Json,
              actions: [],
              artifactRefs: [],
            },
          ];
          if (Buffer.byteLength(JSON.stringify(result)) > 16 * 1024)
            throw new McpAdapterError('mcp_reconnection_metadata_limit');
          return result;
        },
      },
      {
        id: 'mcp.connection',
        version: '1',
        outputSchema: { type: 'array' },
        description: 'Read one original connection request; never connects',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['executionId', 'serverId', 'key'],
          properties: {
            executionId: bindingProperties.serverId,
            ...inputSchema.properties,
          },
        },
        async execute(input, context) {
          const payload = await readConnection(
            context,
            input as { executionId: string; serverId: string; key: string },
            (storeId, serverId, executionId, configDigest) => {
              const entry = live.get(scopeKey(storeId, context.sessionId, serverId));
              if (
                !entry ||
                entry.ref?.executionId !== executionId ||
                entry.server.configDigest !== configDigest ||
                entry.terminal ||
                !entry.adapter
              )
                return { live: false, generation: null };
              const catalogue = entry.adapter.getToolsMetadata();
              return {
                live: catalogue.available,
                generation: catalogue.available ? catalogue.generation : null,
              };
            },
          );
          const result = [
            {
              extensionId: mcpLifecycleExtensionId,
              contentType: 'builtin.mcp.connection',
              contentVersion: 1,
              summary: 'Original connection request; not permissions',
              payload: payload as unknown as Json,
              actions: [],
              artifactRefs: [],
            },
          ];
          if (Buffer.byteLength(JSON.stringify(result)) > 16 * 1024)
            throw new McpAdapterError('mcp_connection_limit');
          return result;
        },
      },
      {
        id: 'mcp.tools.snapshots',
        version: '1',
        description: 'Read original complete tool metadata snapshots without connecting',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            serverId: bindingProperties.serverId,
            afterKey: { type: 'string', maxLength: 256 },
            limit: { type: 'integer', minimum: 1, maximum: 32 },
          },
        },
        outputSchema: { type: 'array' },
        async execute(input, context) {
          await admitToolsRead(context);
          const request = input as { serverId?: string; afterKey?: string; limit?: number };
          const limit = request.limit ?? 32;
          const records = await context.records.list({
            contentType: toolsSnapshotType,
            limit: limit + 1,
            ...(request.afterKey ? { afterKey: request.afterKey } : {}),
          });
          const items: Awaited<ReturnType<typeof readToolsSnapshot>>[] = [];
          let consumed = 0;
          for (const record of records.slice(0, limit)) {
            const snapshot = await readToolsSnapshot(context, record.key);
            if (!request.serverId || snapshot.origin.serverId === request.serverId) {
              if (
                Buffer.byteLength(
                  JSON.stringify({
                    version: 1,
                    sessionId: context.sessionId,
                    items: [...items, snapshot],
                    nextAfterKey: record.key,
                  }),
                ) >
                31 * 1024
              ) {
                if (!items.length) throw new McpAdapterError('mcp_tools_metadata_limit');
                break;
              }
              items.push(snapshot);
            }
            consumed++;
          }
          const nextAfterKey =
            consumed < records.length ? (records[consumed - 1]?.key ?? null) : null;
          return toolsView('builtin.mcp.tools.snapshots', {
            version: 1,
            sessionId: context.sessionId,
            items,
            nextAfterKey,
          } as unknown as Json);
        },
      },
      {
        id: 'mcp.tools',
        version: '1',
        description: 'Read an immutable tool metadata index page without connecting',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['recordKey', 'generation'],
          properties: {
            recordKey: { type: 'string', minLength: 1, maxLength: 256 },
            generation: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
            indexDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            afterIndex: { type: 'integer', minimum: 0, maximum: 16384 },
            limit: { type: 'integer', minimum: 1, maximum: 32 },
          },
        },
        outputSchema: { type: 'array' },
        async execute(input, context) {
          await admitToolsRead(context);
          const request = input as {
            recordKey: string;
            generation: number;
            indexDigest?: string;
            afterIndex?: number;
            limit?: number;
          };
          const snapshot = await readToolsSnapshot(context, request.recordKey);
          if (snapshot.origin.generation !== request.generation)
            throw new McpAdapterError('mcp_tools_generation_mismatch');
          const payload = await readToolsPage(
            context,
            snapshot,
            request.afterIndex ?? 0,
            request.limit ?? 32,
            request.indexDigest,
          );
          const entry = live.get(
            scopeKey(snapshot.origin.originStoreId, context.sessionId, snapshot.origin.serverId),
          );
          const current = entry?.adapter?.getCatalogue();
          if (
            !registryState.closed &&
            !entry?.terminal &&
            entry?.executionId === snapshot.origin.connectionExecutionId &&
            current?.available &&
            !credentialFailure(entry)
          ) {
            payload.currentGeneration = current.generation;
            payload.live = current.generation === snapshot.origin.generation;
          }
          return toolsView('builtin.mcp.tools', payload as unknown as Json);
        },
      },
      ...(['resources', 'prompts'] as const).map((family) => ({
        id: `mcp.${family}`,
        version: '1',
        description: 'Read original cached external MCP data without connecting',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            serverId: bindingProperties.serverId,
            afterKey: { type: 'string', maxLength: 256 },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
        outputSchema: { type: 'array' },
        async execute(input: Json, context: import('../../extensions').ReadContext) {
          const request = object(input);
          const limit = Number(request.limit ?? 100);
          const records = await context.records.list({
            limit: limit + 1,
            contentType: readContentTypes[family],
            ...(request.afterKey ? { afterKey: String(request.afterKey) } : {}),
          });
          const selected = records.slice(0, limit);
          return [
            {
              extensionId: mcpLifecycleExtensionId,
              contentType: readContentTypes[family],
              contentVersion: 1,
              summary:
                'Cached external MCP data; historical availability does not restore a connection',
              payload: {
                items: selected
                  .filter(
                    (record) =>
                      !request.serverId ||
                      object(object(record.value).binding).serverId === request.serverId,
                  )
                  .map((record) => {
                    const value = object(record.value),
                      binding = object(value.binding);
                    const entry = live.get(
                      scopeKey(
                        record.originStoreId ?? '',
                        context.sessionId,
                        String(binding.serverId),
                      ),
                    );
                    return {
                      key: record.key,
                      record: value,
                      live:
                        !registryState.closed &&
                        !record.forkProvenance &&
                        record.originStoreId === binding.originalStoreId &&
                        record.sessionId === binding.sessionId &&
                        !entry?.terminal &&
                        entry?.executionId === binding.connectionExecutionId &&
                        entry?.adapter?.getCatalogue().available === true &&
                        !credentialFailure(entry) &&
                        entry.adapter.getCatalogue().generation === binding.generation,
                    };
                  }),
                nextAfterKey: records.length > limit ? selected[selected.length - 1]!.key : null,
              },
              artifactRefs: [],
              actions: [],
            },
          ];
        },
      })),
      {
        id: 'mcp.catalogue',
        version: '1',
        description: 'Read cached scoped catalogue facts without connecting',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            afterKey: { type: 'string', maxLength: 256 },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
        outputSchema: { type: 'array' },
        async execute(input, context) {
          const request = input as { afterKey?: string; limit?: number };
          const limit = request.limit ?? 100;
          const records = await context.records.list({
            limit: limit + 1,
            contentType,
            ...(request.afterKey ? { afterKey: request.afterKey } : {}),
          });
          const selected = records.slice(0, limit);
          return [
            {
              extensionId: mcpLifecycleExtensionId,
              contentType,
              contentVersion: 1,
              summary: 'Saved MCP catalogue; live availability is separate',
              payload: {
                items: selected.map((record) => {
                  const value =
                    record.value && typeof record.value === 'object' && !Array.isArray(record.value)
                      ? record.value
                      : {};
                  const operation =
                    value.operationRef &&
                    typeof value.operationRef === 'object' &&
                    !Array.isArray(value.operationRef)
                      ? value.operationRef
                      : {};
                  const entry = live.get(
                    scopeKey(
                      record.originStoreId ?? '',
                      context.sessionId,
                      typeof value.serverId === 'string' ? value.serverId : '',
                    ),
                  );
                  const currentCatalogue =
                    !registryState.closed &&
                    !record.forkProvenance &&
                    record.sessionId === context.sessionId &&
                    entry?.ref &&
                    entry.ref.executionId === operation.executionId &&
                    !entry.terminal &&
                    !credentialFailure(entry)
                      ? entry.adapter?.getCatalogue()
                      : null;
                  return {
                    key: record.key,
                    record: record.value,
                    originStoreId: record.originStoreId,
                    currentCatalogue: currentCatalogue?.available ? currentCatalogue : null,
                    live: currentCatalogue?.available === true,
                  };
                }),
                nextAfterKey: records.length > limit ? selected[selected.length - 1]!.key : null,
              },
              artifactRefs: [],
              actions: [],
            },
          ];
        },
      },
      {
        id: 'mcp.server.status',
        version: '1',
        description: 'Read owned connection state and already saved capability counts without RPC',
        inputSchema: { type: 'object', additionalProperties: false },
        outputSchema: { type: 'array' },
        async execute(_input, context) {
          if (!context.readExecutionGroupSafety)
            throw new McpAdapterError('mcp_tools_scope_unavailable');
          const identity = await context.readExecutionGroupSafety();
          if (identity.sessionId !== context.sessionId)
            throw new McpAdapterError('mcp_tools_scope_unavailable');
          const items = [];
          for (const entry of live.values()) {
            if (entry.storeId !== identity.originStoreId || entry.sessionId !== context.sessionId)
              continue;
            const execution = await context.getExecution(entry.executionId);
            if (
              !execution ||
              execution.originStoreId !== entry.storeId ||
              execution.sessionId !== entry.sessionId ||
              execution.id !== entry.executionId ||
              execution.kind !== 'job' ||
              execution.definitionId !== entry.definitionId ||
              execution.definitionVersion !== entry.definitionVersion
            )
              continue;
            const credentialError = credentialFailure(entry);
            const catalogue = entry.adapter?.getCatalogue();
            const counts: Record<string, number | null> = { resources: null, prompts: null };
            if (catalogue?.available && !entry.terminal && !credentialError) {
              for (const family of ['resources', 'prompts'] as const) {
                let afterKey: string | undefined;
                const sizes = new Set<number>();
                for (let pages = 0; ; pages++) {
                  if (pages >= 1024) throw new McpAdapterError('mcp_catalogue_limit');
                  const records = await context.records.list({
                    contentType: readContentTypes[family],
                    limit: 100,
                    ...(afterKey ? { afterKey } : {}),
                  });
                  for (const record of records) {
                    const value = object(record.value),
                      binding = object(value.binding);
                    if (
                      record.forkProvenance ||
                      record.originStoreId !== entry.storeId ||
                      record.sessionId !== entry.sessionId ||
                      value.kind !== 'list' ||
                      binding.originalStoreId !== entry.storeId ||
                      binding.sessionId !== entry.sessionId ||
                      binding.serverId !== entry.serverId ||
                      binding.connectionExecutionId !== entry.executionId ||
                      binding.configDigest !== catalogue.configDigest ||
                      binding.generation !== catalogue.generation ||
                      !Array.isArray(value.descriptors) ||
                      !Array.isArray(value.descriptorDigests) ||
                      value.descriptors.length !== value.descriptorDigests.length
                    )
                      continue;
                    sizes.add(value.descriptors.length);
                  }
                  if (records.length < 100) break;
                  const next = records.at(-1)!.key;
                  if (afterKey && next <= afterKey)
                    throw new McpAdapterError('mcp_catalogue_limit');
                  afterKey = next;
                }
                counts[family] = sizes.size === 1 ? [...sizes][0]! : null;
              }
            }
            // Do not combine counts from an old generation with a replacement
            // connection that arrived during the awaited record reads.
            const current = entry.adapter?.getCatalogue();
            if (
              live.get(scopeKey(entry.storeId, entry.sessionId, entry.serverId)) !== entry ||
              credentialFailure(entry) !== credentialError ||
              current?.configDigest !== catalogue?.configDigest ||
              current?.generation !== catalogue?.generation ||
              current?.available !== catalogue?.available
            )
              continue;
            items.push({
              serverId: entry.serverId,
              configDigest: entry.server.configDigest,
              executionId: entry.executionId,
              status:
                entry.terminal === 'unknown'
                  ? 'unknown'
                  : execution.status === 'failed'
                    ? 'failed'
                    : entry.stopRequested
                      ? 'stopping'
                      : credentialError
                        ? 'disconnected'
                        : catalogue?.available && !entry.terminal
                          ? 'connected'
                          : ['planned', 'dispatching', 'running'].includes(execution.status) &&
                              !entry.terminal
                            ? 'connecting'
                            : 'disconnected',
              reason: entry.failureCode ?? credentialError,
              toolCount:
                catalogue?.available && !entry.terminal && !credentialError
                  ? catalogue.definitions.length
                  : null,
              resourceCount: counts.resources ?? null,
              promptCount: counts.prompts ?? null,
            });
          }
          return [
            {
              extensionId: mcpLifecycleExtensionId,
              contentType: 'builtin.mcp.server.status',
              contentVersion: 1,
              summary: 'Owned current connection facts; unread capabilities remain unknown',
              payload: { storeId: identity.originStoreId, sessionId: context.sessionId, items },
              actions: [],
              artifactRefs: [],
            },
          ];
        },
      },
    ],
  };
  return { extension };
}
