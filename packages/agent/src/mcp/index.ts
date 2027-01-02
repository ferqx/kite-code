import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import {
  Client,
  StreamableHTTPClientTransport,
  type Tool,
  type Transport,
} from '@modelcontextprotocol/client';
import {
  CallToolResultSchema,
  GetPromptResultSchema,
  ListPromptsResultSchema,
  ListResourcesResultSchema,
  ListToolsResultSchema,
  ReadResourceResultSchema,
} from '@modelcontextprotocol/core';
import { Semaphore } from '../execution/resources';
import type { Json, ToolContext, ToolDefinition, ToolResult } from '../extensions';
import { isWorkerCleanupFailure } from '../platform/process/owned-worker';
import { bindMcpLabel, bindToolInputValidator } from '../tool-behavior';
import { McpAdapterError, McpHttpPreWireError } from './errors';
import { createPluginCatalogue, type PluginCatalogueQuery } from './plugin-catalogue';
import { boundedMcpRead, deliverMcpToolResult } from './result-delivery';
import { mcpUnconfirmedContent } from './result-feedback';
import { createMcpSchemaValidation } from './schema-validation';
import { captureSkillReader } from './skill-reader';
import { mcpToolTitle } from './tool-title';
import { BoundedStdioTransport, boundedFetch } from './transport';

export { type McpSkillSource, UnconfirmedSkillRead } from './lifecycle/skill-actions';
export type {
  PluginCatalogueQuery,
  PluginCatalogueResult,
  PluginCatalogueScope,
} from './plugin-catalogue';
export { describePluginTool } from './plugin-catalogue';
export type { RemoteSkill, RemoteSkillFile, SkillRead } from './skill-reader';

export function mcpVersionNegotiation(timeoutMs?: number) {
  return {
    mode: { pin: '2026-07-28' as const },
    probe: { maxRetries: 0, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
  };
}

export type McpTransportConfiguration =
  | {
      type: 'stdio';
      command: string;
      commandTarget?: string;
      args: readonly string[];
      cwd: string;
      env: Readonly<Record<string, string>>;
    }
  | { type: 'http'; url: string; headers?: Readonly<Record<string, string>> };
export interface McpCallBinding {
  readonly serverId: string;
  readonly scopeId: string;
  readonly configDigest: string;
  readonly catalogueGeneration: number;
  readonly definitionId: string;
  readonly definitionVersion: string;
}
export type McpReadRequest =
  | { method: 'resources/list' }
  | { method: 'prompts/list' }
  | { method: 'resources/read'; uri: string }
  | { method: 'prompts/get'; name: string; arguments: Record<string, string> };
export interface McpAdapterOptions {
  /** A Service-owned scope observes remote changes and revalidates on use. */
  shared?: boolean;
  businessTransport?: ReturnType<
    typeof import('./management-transport').authorizeMcpBusinessTransport
  >;
  /** Trusted scoped recovery for an actual HTTP authentication rejection; never an automatic retry. */
  onAuthFailure?: (
    code: 'mcp_oauth_login_required' | 'mcp_oauth_reauth_required',
    context: ToolContext,
    rejection?: McpHttpAuthRejection['rejection'],
  ) => Promise<ToolResult>;
  id: string;
  transport: McpTransportConfiguration;
  /** Trusted host gate; does not qualify the built-in process/network transports. */
  admitToolCall?: (binding: McpCallBinding, options: { signal: AbortSignal }) => Promise<void>;
  /** Trusted synchronous source fence; invoked again immediately before each captured wire call. */
  assertFresh?: () => void;
  /** Optional host fence only for accepting an already dispatched synchronous Tool response. */
  assertToolResultFresh?: () => void;
  /** Optional trusted transport mechanism; lifecycle invokes this only from its dispatched Job.start. */
  createTransport?: () => Promise<Transport>;
  /** Trusted STDIO initialization budget. Later RPCs keep their regular timeout. */
  initializeTimeoutMs?: number;
  /** Only managed plugin previews use the desktop catalogue path. */
  pluginDiscovery?: boolean;
  /** Run-owned connections negotiate the Skills extension on their original transport. */
  skillDiscovery?: boolean;
  limits?: {
    maxFrameBytes?: number;
    maxItems?: number;
    maxPages?: number;
    maxInFlight?: number;
    timeoutMs?: number;
  };
}
export { McpAdapterError, McpHttpPreWireError, registryLocalStartupFailure } from './errors';
export {
  authorizeMcpBusinessTransport,
  isUserMcpTransportBinding,
  type McpHostTransportBinding,
  type McpHostTransportPort,
  type McpSessionTransportBinding,
  type McpUserTransportBinding,
  type McpWorkspaceTransportBinding,
  mcpTransportEvidenceBinding,
  userMcpMessageAllowed,
  validMcpTransportOwner,
} from './management-transport';
export { mcpSchemaWorkerAssets } from './schema-validation';
/** A trusted HTTP transport's exact negative authentication response to this RPC. */
export class McpHttpAuthRejection extends McpAdapterError {
  readonly rejection: Readonly<{
    httpStatus: 401;
    rpcMethod: 'tools/call';
    requestId: string | number;
    serverId: string;
    connectionExecutionId: string;
    originalStoreId: string;
    sessionId: string;
    configDigest: string;
  }>;
  constructor(
    code: 'mcp_oauth_login_required' | 'mcp_oauth_reauth_required',
    rejection: McpHttpAuthRejection['rejection'],
  ) {
    super(code);
    this.rejection = Object.freeze({ ...rejection });
  }
}
/** Host evidence that this credential failure occurred before the HTTP request was sent. */
export class McpCredentialUnavailableBeforeRequest extends McpAdapterError {
  constructor() {
    super('mcp_http_credential_unavailable');
  }
}
function refusedBeforeWire(error: unknown) {
  return (
    error instanceof McpCredentialUnavailableBeforeRequest || error instanceof McpHttpPreWireError
  );
}
function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

// SDK negotiation identifies STDIO by its process accessors. Kite's broker
// owns those handles, so the client has no process or diagnostic stream of its
// own. Probe and hand off on exactly the one already admitted channel.
function managedStdioChannel(transport: Transport) {
  const channel: Transport & { pid: null; stderr: null } = {
    pid: null,
    stderr: null,
    async start() {
      transport.onmessage = (...args) => channel.onmessage?.(...args);
      transport.onclose = () => channel.onclose?.();
      transport.onerror = (error) => channel.onerror?.(error);
      await transport.start();
    },
    send: (message, options) => transport.send(message, options),
    close: () => transport.close(),
    setProtocolVersion: (version) => transport.setProtocolVersion?.(version),
  };
  return channel;
}

function catalogueExpiry(ttlMs: unknown) {
  return Date.now() + (typeof ttlMs === 'number' && ttlMs > 0 ? ttlMs : 0);
}

function supportsToolDiscovery(client: Client) {
  return !!client.getServerCapabilities()?.tools;
}

/** Explicit optional adapter. Import/factory does not spawn or connect. */
export function createMcpAdapter(options: McpAdapterOptions) {
  const serverId = options.id;
  const businessTransport = options.businessTransport;
  const admitToolCall = options.admitToolCall;
  const assertSourceFresh = options.assertFresh;
  const assertToolResultFresh = options.assertToolResultFresh;
  const createTransport = options.createTransport;
  const configuration = structuredClone(options.transport);
  const maximum = options.limits?.maxFrameBytes ?? 1024 * 1024;
  const items = options.limits?.maxItems ?? 1024;
  const pages = options.limits?.maxPages ?? 32;
  const concurrency = options.limits?.maxInFlight ?? 16;
  const timeout = options.limits?.timeoutMs ?? 10000;
  const initializeTimeout = options.initializeTimeoutMs ?? timeout;
  if (
    !/^[A-Za-z0-9_-]{1,128}$/.test(serverId) ||
    [maximum, items, pages, concurrency, timeout, initializeTimeout].some(
      (value) => !Number.isSafeInteger(value) || value < 1,
    ) ||
    maximum > 64 * 1024 * 1024 ||
    items > 16384 ||
    pages > 256 ||
    concurrency > 128 ||
    timeout > 60000 ||
    initializeTimeout > 60000 ||
    (options.initializeTimeoutMs !== undefined && configuration.type !== 'stdio')
  )
    throw new McpAdapterError('invalid_mcp_configuration');
  if (configuration.type === 'stdio') {
    if (
      !isAbsolute(configuration.command) ||
      !isAbsolute(configuration.cwd) ||
      configuration.command.length > 4096 ||
      (configuration.commandTarget !== undefined &&
        (!isAbsolute(configuration.commandTarget) || configuration.commandTarget.length > 4096)) ||
      configuration.cwd.length > 4096 ||
      configuration.args.length > 128 ||
      configuration.args.some((arg) => typeof arg !== 'string' || arg.length > 8192) ||
      Object.keys(configuration.env).length > 256 ||
      Object.values(configuration.env).some(
        (value) => typeof value !== 'string' || value.length > 8192,
      )
    )
      throw new McpAdapterError('invalid_mcp_configuration');
  } else {
    const url = new URL(configuration.url);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      url.href.length > 8192 ||
      Object.keys(configuration.headers ?? {}).length > 128
    )
      throw new McpAdapterError('invalid_mcp_configuration');
  }
  const identity = digest({ id: serverId, configuration });
  const scopeLimit = 512;
  const leases = new Set<object>();
  let closed = false;
  let clientTask: Promise<Client> | undefined;
  let current: Client | undefined;
  let dead = false;
  let generation = 0;
  let connectionEnded = new AbortController();
  let catalogueGeneration = 0;
  type Cache = {
    tools: readonly Tool[];
    client: Client;
    connectionGeneration: number;
    catalogueGeneration: number;
    digest: string;
    expiresAt: number;
    definitions?: { id: string; version: string }[];
  };
  function definitionVersion(descriptor: Tool) {
    return digest({ identity, descriptor });
  }
  let cache: Cache | undefined;
  function metadataFor(captured: Cache) {
    return freeze(
      captured.tools.map((descriptor) => ({
        definitionId: `mcp.${serverId}.${digest(descriptor.name).slice(0, 32)}`,
        definitionVersion: definitionVersion(descriptor),
        descriptor,
      })),
    );
  }
  // Bound to the published catalogue object, never to a server name across refreshes.
  const metadataByCatalogue = new WeakMap<Cache, ReturnType<typeof metadataFor>>();
  function getToolsMetadata() {
    const captured = cache;
    let tools = captured && metadataByCatalogue.get(captured);
    if (captured && !tools) {
      tools = metadataFor(captured);
      metadataByCatalogue.set(captured, tools);
    }
    return Object.freeze({
      serverId,
      configDigest: identity,
      generation: catalogueGeneration,
      available: !!captured && !closed && !dead,
      tools: tools ?? Object.freeze([]),
    });
  }

  const schemaSessions = new Set<ReturnType<typeof createMcpSchemaValidation>>();
  const schemaClosures = new Set<Promise<void>>();
  const schemaCatalogues = new Map<ReturnType<typeof createMcpSchemaValidation>, Cache>();
  const schemaCloseTasks = new WeakMap<
    ReturnType<typeof createMcpSchemaValidation>,
    Promise<void>
  >();
  function closeSchema(session: ReturnType<typeof createMcpSchemaValidation>) {
    const existing = schemaCloseTasks.get(session);
    if (existing) return existing;
    const closing = session.close().then(() => {
      schemaSessions.delete(session);
      schemaCatalogues.delete(session);
    });
    schemaCloseTasks.set(session, closing);
    schemaClosures.add(closing);
    void closing.then(
      () => schemaClosures.delete(closing),
      () => {},
    );
    return closing;
  }
  async function joinSchemas() {
    const results = await Promise.allSettled([...schemaClosures]);
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'MCP schema cleanup failed.');
  }
  const discovery = createPluginCatalogue(items);
  function invalidateCatalogue() {
    discovery.clear();
    for (const session of schemaSessions) void closeSchema(session).catch(() => {});
    catalogueGeneration++;
    cache = undefined;
  }
  async function publishCatalogue<Prepared, T>(
    candidate: Cache,
    prepare: () => Promise<Prepared>,
    publish: (prepared: Prepared) => T,
  ): Promise<T> {
    const previous = cache;
    let retiredPrevious = false;
    try {
      const prepared = await prepare();
      // Other prepared candidates are not the old published catalogue. A concurrent
      // attempt must not retire their validators before the publication fence runs.
      retiredPrevious = true;
      for (const [session, captured] of schemaCatalogues)
        if (captured === previous) void closeSchema(session).catch(() => {});
      await joinSchemas();
      // Freshness and publication stay in one synchronous turn after actual cleanup.
      return publish(prepared);
    } catch (error) {
      if (retiredPrevious && (cache === previous || cache === candidate)) {
        // The old definitions now own retired validators. Never advertise them as
        // available after cancellation or another failed publication fence.
        invalidateCatalogue();
      } else {
        // Preparation failed or a different candidate won. Retire only this
        // unpublished candidate, including a loser that finishes preparing late.
        for (const [session, captured] of schemaCatalogues)
          if (captured === candidate) void closeSchema(session).catch(() => {});
      }
      try {
        await joinSchemas();
      } catch (cleanupError) {
        if (cleanupError === error) throw error;
        const failures = [
          ...new Set(
            [error, cleanupError].flatMap((failure) =>
              failure instanceof AggregateError ? failure.errors : [failure],
            ),
          ),
        ];
        throw new AggregateError(failures, 'MCP catalogue publication cleanup failed.', {
          cause: error,
        });
      }
      throw error;
    }
  }
  const slots = new Semaphore(concurrency);
  const shutdown = new AbortController();
  // Queued callers also keep the connection alive until they settle.
  let inflight = 0;
  let closeTask: Promise<void> | undefined;
  const idle = new Set<() => void>();
  function bounded(value: unknown) {
    if (Buffer.byteLength(JSON.stringify(value)) > maximum)
      throw new McpAdapterError('mcp_payload_limit');
  }
  async function disconnect() {
    generation++;
    connectionEnded.abort();
    invalidateCatalogue();
    const client = current;
    current = undefined;
    clientTask = undefined;
    if (client) await client.close().catch(() => {});
    await joinSchemas();
  }
  async function connection() {
    if (closed) throw new McpAdapterError('mcp_adapter_closed');
    if (clientTask && !dead) return clientTask;
    connectionEnded.abort();
    const ended = new AbortController();
    connectionEnded = ended;
    dead = false;
    const ticket = ++generation;
    clientTask = (async () => {
      const info = { name: 'kite-agent-mcp', version: '1' };
      const client = new Client(info, {
        capabilities: {},
        listMaxPages: pages,
        listChanged: options.shared
          ? {
              tools: {
                autoRefresh: false,
                debounceMs: 0,
                onChanged() {
                  if (current === client && !dead) invalidateCatalogue();
                },
              },
            }
          : undefined,
        versionNegotiation: mcpVersionNegotiation(),
      });
      current = client;
      client.onclose = () => {
        if (current === client) {
          dead = true;
          ended.abort();
          invalidateCatalogue();
        }
      };
      try {
        const transport = createTransport
          ? await createTransport()
          : configuration.type === 'stdio'
            ? new BoundedStdioTransport(
                { ...configuration, args: [...configuration.args], env: { ...configuration.env } },
                maximum,
              )
            : new StreamableHTTPClientTransport(new URL(configuration.url), {
                requestInit: { headers: { ...configuration.headers } },
                fetch: boundedFetch(maximum),
                reconnectionOptions: {
                  maxRetries: 0,
                  initialReconnectionDelay: 1,
                  maxReconnectionDelay: 1,
                  reconnectionDelayGrowFactor: 1,
                },
              });
        const channel = configuration.type === 'stdio' ? managedStdioChannel(transport) : transport;
        await client.connect(channel, { timeout: initializeTimeout });
        if (closed || !leases.size || generation !== ticket)
          throw new McpAdapterError('mcp_scope_released');
        return client;
      } catch (error) {
        ended.abort();
        await client.close().catch(() => {});
        if (generation === ticket) {
          clientTask = undefined;
          current = undefined;
        }
        // A failed discovery exchange wraps the original transport error.
        const failure =
          error instanceof Error && error.cause instanceof McpAdapterError ? error.cause : error;
        if (
          failure instanceof McpAdapterError &&
          [
            'mcp_oauth_login_required',
            'mcp_oauth_reauth_required',
            'mcp_oauth_scope_changed',
            'mcp_credential_store_locked',
            'mcp_credential_store_unavailable',
            'mcp_registry_credential_rejected',
            'mcp_http_dns_unavailable',
            'mcp_http_destination_denied',
            'mcp_oauth_publication_unknown',
            'mcp_oauth_cleanup_unknown',
          ].includes(failure.code)
        )
          throw failure;
        throw new McpAdapterError('mcp_connection_failed');
      }
    })();
    return clientTask;
  }
  async function dispatchRequest<T>(
    work: () => Promise<T>,
    signal?: AbortSignal,
    scope?: AbortSignal,
    recheck?: () => void,
  ): Promise<T> {
    // Bound pending callers by the existing scope budget, independently of wire slots.
    if (inflight >= concurrency + scopeLimit) throw new McpAdapterError('mcp_request_capacity');
    let release = slots.tryAcquire();
    inflight++;
    try {
      if (!release) {
        const original = generation;
        const deadline = AbortSignal.timeout(timeout);
        const ended = connectionEnded.signal;
        const signals = [shutdown.signal, ended, deadline];
        if (signal) signals.push(signal);
        if (scope) signals.push(scope);
        const waiting = AbortSignal.any(signals);
        try {
          release = await slots.acquire(waiting);
          waiting.throwIfAborted();
        } catch {
          if (signal?.aborted) throw new McpAdapterError('mcp_cancelled_before_call');
          if (closed) throw new McpAdapterError('mcp_adapter_closed');
          if (scope?.aborted) throw new McpAdapterError('mcp_scope_released');
          if (ended.aborted) throw new McpAdapterError('mcp_catalogue_stale');
          throw new McpAdapterError('mcp_request_capacity');
        }
        if (original !== generation || dead) throw new McpAdapterError('mcp_catalogue_stale');
        recheck?.();
      }
      const value = await work();
      bounded(value);
      return value;
    } finally {
      release?.();
      inflight--;
      if (!inflight) {
        for (const wake of idle) wake();
        idle.clear();
        if (!leases.size) await disconnect();
      }
    }
  }
  async function catalogue<T>(
    read: (cursor?: string) => Promise<{ values: T[]; nextCursor?: string }>,
  ): Promise<T[]> {
    const result: T[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < pages; page++) {
      const value = await read(cursor);
      if (result.length + value.values.length > items)
        throw new McpAdapterError('mcp_catalogue_limit');
      result.push(...value.values);
      if (!value.nextCursor) return result;
      if (cursors.has(value.nextCursor)) throw new McpAdapterError('mcp_cursor_repeated');
      cursors.add(value.nextCursor);
      cursor = value.nextCursor;
    }
    throw new McpAdapterError('mcp_catalogue_limit');
  }
  return {
    invalidateCatalogue,
    getToolsMetadata,
    captureSkillReader() {
      const captured = cache;
      if (!captured) return;
      const check = () => {
        if (
          closed ||
          dead ||
          cache !== captured ||
          current !== captured.client ||
          captured.connectionGeneration !== generation
        )
          throw new McpAdapterError('mcp_catalogue_stale');
        options.assertFresh?.();
      };
      return captureSkillReader(captured.client, {
        items,
        maximum,
        timeout,
        check,
        request: (work) =>
          dispatchRequest(
            businessTransport
              ? () => businessTransport.read('skill', connectionEnded.signal, work)
              : work,
            undefined,
            undefined,
            check,
          ),
      });
    },
    async readPluginCatalogue(
      query: PluginCatalogueQuery,
      identity: string,
      signal: AbortSignal,
      assertCurrent: () => void,
    ) {
      const captured = cache;
      if (!captured || !options.pluginDiscovery)
        throw new McpAdapterError('mcp_plugin_catalogue_unavailable');
      const client = captured.client;
      const check = () => {
        signal.throwIfAborted();
        if (
          closed ||
          dead ||
          cache !== captured ||
          current !== client ||
          captured.connectionGeneration !== generation
        )
          throw new McpAdapterError('mcp_plugin_catalogue_unavailable');
        assertCurrent();
      };
      const snapshot = digest([
        identity,
        captured.connectionGeneration,
        captured.catalogueGeneration,
        captured.digest,
      ]);
      const read = () =>
        discovery.read(client, captured.tools, snapshot, query, {
          signal,
          timeout,
          assertCurrent: check,
        });
      return dispatchRequest(
        businessTransport && query.operation !== 'tools'
          ? () => businessTransport.read('skill', signal, read)
          : read,
        signal,
        undefined,
        check,
      );
    },
    isConnected() {
      return !!current && !closed && !dead;
    },
    isReadyIdle() {
      return (
        !closed &&
        !dead &&
        inflight === 0 &&
        leases.size === 1 &&
        !!current &&
        cache?.client === current &&
        cache.connectionGeneration === generation
      );
    },
    getCatalogue() {
      if (cache && !cache.definitions)
        cache.definitions = freeze(
          getToolsMetadata().tools.map(({ definitionId: id, definitionVersion: version }) => ({
            id,
            version,
          })),
        );
      return Object.freeze({
        serverId,
        configDigest: identity,
        generation: catalogueGeneration,
        available: !!cache && !closed && !dead,
        definitions: cache?.definitions ?? freeze([]),
      });
    },
    scope(scopeId: string) {
      if (closed || !scopeId || scopeId.length > 256 || leases.size >= scopeLimit)
        throw new McpAdapterError('invalid_mcp_scope');
      const lease = { scopeId };
      leases.add(lease);
      let released = false;
      const stopWaiting = new AbortController();
      function request<T>(work: () => Promise<T>, signal?: AbortSignal) {
        return dispatchRequest(work, signal, stopWaiting.signal, check);
      }
      let releaseTask: Promise<void> | undefined;
      function check(assertFresh = assertSourceFresh) {
        if (released || closed) throw new McpAdapterError('mcp_scope_released');
        assertFresh?.();
      }
      let boundCache: Cache | undefined;
      let boundTools: readonly ToolDefinition[] = Object.freeze([]);
      function modelToolName(remoteName: string): string {
        const segment = (value: string) =>
          value
            .replace(/[^A-Za-z0-9_]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .toLowerCase() || 'tool';
        return `mcp_${segment(serverId).slice(0, 20)}_${segment(remoteName).slice(0, 29)}_${digest({ serverId, remoteName }).slice(0, 8)}`;
      }
      const schemaBindings = new Map<Cache, ReturnType<typeof createMcpSchemaValidation>>();
      function schemas(captured: Cache) {
        for (const [previous, binding] of schemaBindings)
          if (!schemaSessions.has(binding)) schemaBindings.delete(previous);
        let binding = schemaBindings.get(captured);
        if (!binding) {
          binding = createMcpSchemaValidation(
            captured.tools.map((descriptor) => ({
              input: descriptor.inputSchema,
              ...(descriptor.outputSchema ? { output: descriptor.outputSchema } : {}),
            })),
            timeout,
            options.shared,
          );
          schemaBindings.set(captured, binding);
          schemaSessions.add(binding);
          schemaCatalogues.set(binding, captured);
        }
        return binding;
      }
      function bindTools(captured: Cache) {
        const names = new Set<string>();
        const tools = Object.freeze(
          captured.tools.flatMap((raw, schemaIndex) => {
            if (names.has(raw.name) || raw.name.length > 256)
              throw new McpAdapterError('mcp_duplicate_tool');
            names.add(raw.name);
            const descriptor = freeze(structuredClone(raw));
            bounded(descriptor);
            // Keep the complete signed catalogue and original validator indexes. Only
            // publish members for which this adapter implements the required transport.
            if (descriptor.execution?.taskSupport === 'required') return [];
            const validation = schemas(captured);
            const version = definitionVersion(descriptor);
            const title = mcpToolTitle(descriptor);
            const label = {
              configDigest: identity,
              version,
              name: descriptor.name,
              ...(title && { title }),
            };
            const validateArguments = async (input: Json, signal: AbortSignal) =>
              input !== null &&
              typeof input === 'object' &&
              !Array.isArray(input) &&
              (await validation.validate('input', schemaIndex, input, signal));
            const validateBeforePlanning = async (input: Json, signal: AbortSignal) => {
              const assertCurrent = () => {
                signal.throwIfAborted();
                check();
                if (
                  cache !== captured ||
                  dead ||
                  current !== captured.client ||
                  generation !== captured.connectionGeneration
                )
                  throw new McpAdapterError('mcp_catalogue_stale');
              };
              try {
                assertCurrent();
                bounded(input);
                const valid = await validateArguments(input, signal);
                assertCurrent();
                return valid ? 'valid' : 'invalid';
              } catch (error) {
                if (signal.aborted || isWorkerCleanupFailure(error)) throw error;
                return error instanceof McpAdapterError && error.code === 'mcp_payload_limit'
                  ? 'invalid'
                  : 'unavailable';
              }
            };
            const definition: ToolDefinition = {
              model: { name: modelToolName(descriptor.name) },
              id: `mcp.${serverId}.${digest(descriptor.name).slice(0, 32)}`,
              version,
              description: `External MCP tool: ${[...(descriptor.description ?? descriptor.name)]
                .map((char) => (char.charCodeAt(0) < 32 ? ' ' : char))
                .join('')
                .slice(0, 8192)}`,
              inputSchema: freeze(
                structuredClone(descriptor.inputSchema),
              ) as ToolDefinition['inputSchema'],
              async execute(input, context): Promise<ToolResult> {
                if (released || closed)
                  return {
                    outcome: 'failed',
                    content: 'mcp_scope_released',
                    details: { adapterAttempted: false },
                  };
                if (context.signal.aborted)
                  return {
                    outcome: 'cancelled',
                    content: 'mcp_cancelled_before_call',
                    details: { adapterAttempted: false },
                  };
                let argumentsSnapshot: Json;
                try {
                  argumentsSnapshot = freeze(structuredClone(input));
                  bounded(argumentsSnapshot);
                } catch {
                  return {
                    outcome: 'failed',
                    content: 'mcp_payload_limit',
                    details: { adapterAttempted: false },
                  };
                }
                try {
                  if (!(await validateArguments(argumentsSnapshot, context.signal)))
                    return {
                      outcome: 'failed',
                      content: 'mcp_arguments_invalid',
                      details: { adapterAttempted: false },
                    };
                } catch (error) {
                  if (isWorkerCleanupFailure(error)) throw error;
                  return {
                    outcome: context.signal.aborted ? 'cancelled' : 'failed',
                    content: context.signal.aborted
                      ? 'mcp_cancelled_before_call'
                      : error instanceof McpAdapterError
                        ? error.code
                        : 'mcp_admission_rejected',
                    details: { remoteStopConfirmed: false, adapterAttempted: false },
                  };
                }
                const binding: McpCallBinding = freeze({
                  serverId,
                  scopeId,
                  configDigest: identity,
                  catalogueGeneration: captured.catalogueGeneration,
                  definitionId: definition.id,
                  definitionVersion: version,
                });
                function assertFresh(assertSource = assertSourceFresh) {
                  check(assertSource);
                  if (
                    cache !== captured ||
                    dead ||
                    current !== captured.client ||
                    generation !== captured.connectionGeneration
                  )
                    throw new McpAdapterError('mcp_catalogue_stale');
                  if (context.signal.aborted)
                    throw new McpAdapterError('mcp_cancelled_before_call');
                }
                let attempted = false;
                try {
                  // Dynamic bindings must agree across the parent/child contract.
                  boundedMcpRead(context);
                  // A cache hit may expire while awaiting a wire slot or dispatch approval.
                  // A fresh read (including zero TTL) is valid for its requesting operation.
                  const reused = options.shared && !refreshing && Date.now() < captured.expiresAt;
                  if (options.shared && !reused) {
                    assertFresh();
                    await currentTools(context.signal);
                    assertFresh();
                  }
                  const result = await request(async () => {
                    assertFresh();
                    if (admitToolCall) await admitToolCall(binding, { signal: context.signal });
                    if (context.verifyDispatch) await context.verifyDispatch(argumentsSnapshot);
                    // No await between this final local check and the actual RPC.
                    assertFresh();
                    if (reused && Date.now() >= captured.expiresAt)
                      throw new McpAdapterError('mcp_catalogue_stale');
                    const send = () => {
                      attempted = true;
                      return captured.client
                        .request(
                          {
                            method: 'tools/call',
                            params: { name: descriptor.name, arguments: argumentsSnapshot },
                          },
                          CallToolResultSchema,
                          { timeout, signal: context.signal },
                        )
                        .catch((error) => {
                          if (refusedBeforeWire(error)) attempted = false;
                          throw error;
                        });
                    };
                    return businessTransport
                      ? businessTransport(context, descriptor.name, argumentsSnapshot, send)
                      : send();
                  }, context.signal);
                  if (context.signal.aborted)
                    return {
                      outcome: 'outcome_unknown',
                      content: mcpUnconfirmedContent('mcp_cancel_unconfirmed'),
                      details: { code: 'mcp_cancel_unconfirmed', remoteStopConfirmed: false },
                    };
                  if (
                    descriptor.outputSchema &&
                    !result.isError &&
                    (result.structuredContent === undefined ||
                      !(await validation.validate(
                        'output',
                        schemaIndex,
                        result.structuredContent,
                        context.signal,
                      )))
                  ) {
                    const delivered = await deliverMcpToolResult(
                      result,
                      context,
                      'outcome_unknown',
                    );
                    return {
                      ...delivered,
                      content: `${mcpUnconfirmedContent('mcp_output_invalid')}\n${delivered.content}`,
                      details: {
                        ...(delivered.details as Record<string, Json>),
                        code: 'mcp_output_invalid',
                        remoteStopConfirmed: false,
                      },
                    };
                  }
                  assertFresh(assertToolResultFresh);
                  return await deliverMcpToolResult(
                    result,
                    context,
                    result.isError ? 'failed' : 'succeeded',
                  );
                } catch (error) {
                  if (isWorkerCleanupFailure(error)) throw error;
                  if (
                    attempted &&
                    !context.signal.aborted &&
                    error instanceof McpAdapterError &&
                    ['mcp_oauth_login_required', 'mcp_oauth_reauth_required'].includes(
                      error.code,
                    ) &&
                    options.onAuthFailure
                  )
                    return options.onAuthFailure(
                      error.code as 'mcp_oauth_login_required' | 'mcp_oauth_reauth_required',
                      context,
                      error instanceof McpHttpAuthRejection &&
                        error.rejection.serverId === serverId &&
                        error.rejection.configDigest === identity &&
                        error.rejection.sessionId === context.sessionId
                        ? error.rejection
                        : undefined,
                    );
                  return {
                    outcome: attempted
                      ? 'outcome_unknown'
                      : error instanceof McpAdapterError &&
                          error.code === 'mcp_cancelled_before_call'
                        ? 'cancelled'
                        : 'failed',
                    content: attempted
                      ? mcpUnconfirmedContent('mcp_call_unconfirmed')
                      : error instanceof McpAdapterError
                        ? error.code
                        : 'mcp_admission_rejected',
                    details: {
                      ...(attempted ? { code: 'mcp_call_unconfirmed' } : {}),
                      remoteStopConfirmed: false,
                      adapterAttempted: attempted,
                    },
                  };
                }
              },
            };
            return bindToolInputValidator(
              bindMcpLabel(freeze(definition), label),
              validateBeforePlanning,
            );
          }),
        );
        if (!tools.length && captured.tools.length)
          throw new McpAdapterError('mcp_task_unsupported');
        return tools;
      }
      function getCachedTools(): readonly ToolDefinition[] {
        check();
        if (!cache) return Object.freeze([]);
        if (boundCache !== cache) {
          const definitions = bindTools(cache);
          boundTools = definitions;
          boundCache = cache;
        }
        return boundTools;
      }
      let refreshing: Promise<readonly ToolDefinition[]> | undefined;
      async function currentTools(
        signal?: AbortSignal,
        force = false,
      ): Promise<readonly ToolDefinition[]> {
        check();
        if (!current || dead) throw new McpAdapterError('mcp_catalogue_stale');
        if (signal?.aborted) throw new McpAdapterError('mcp_cancelled_before_call');
        if (!refreshing) {
          if (!force && cache && Date.now() < cache.expiresAt) return getCachedTools();
          const prior = cache;
          refreshing = loadTools(current)
            .catch((error) => {
              // Failure must not authorize calls through the expired definitions.
              if (prior && cache === prior) invalidateCatalogue();
              throw error;
            })
            .finally(() => {
              refreshing = undefined;
            });
        }
        if (!signal) return refreshing;
        // Cancellation retires this waiter; the shared discovery still serves its peers.
        const cancelled = Promise.withResolvers<never>();
        const abort = () => cancelled.reject(new McpAdapterError('mcp_cancelled_before_call'));
        signal.addEventListener('abort', abort, { once: true });
        try {
          return await Promise.race([refreshing, cancelled.promise]);
        } finally {
          signal.removeEventListener('abort', abort);
        }
      }
      async function loadTools(client: Client): Promise<readonly ToolDefinition[]> {
        let expiresAt = Infinity;
        const connectionGeneration = generation;
        const revision = catalogueGeneration;
        const fresh = () => {
          check();
          if (
            dead ||
            current !== client ||
            generation !== connectionGeneration ||
            catalogueGeneration !== revision
          )
            throw new McpAdapterError('mcp_catalogue_stale');
        };
        // Direct typed request avoids mutable SDK catalogue/output-validator caches.
        const tools = await catalogue(async (cursor) => {
          if (!supportsToolDiscovery(client)) return { values: [] };
          const result = await request(() => {
            fresh();
            return client.request(
              { method: 'tools/list', params: cursor ? { cursor } : {} },
              ListToolsResultSchema,
              { timeout },
            );
          });
          // A multi-page catalogue is fresh only while every page is fresh.
          expiresAt = Math.min(expiresAt, catalogueExpiry(result.ttlMs));
          return {
            values: result.tools,
            ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
          };
        });
        fresh();
        const catalogueDigest = digest(tools);
        let prepared = cache;
        if (!prepared || prepared.digest !== catalogueDigest || prepared.client !== client) {
          const candidate: Cache = {
            tools: freeze(structuredClone(tools)),
            client,
            connectionGeneration,
            catalogueGeneration: catalogueGeneration + 1,
            digest: catalogueDigest,
            expiresAt,
          };
          prepared = await publishCatalogue(
            candidate,
            async () => {
              const definitions = bindTools(candidate);
              await schemas(candidate).prepare(); // Complete original schemas before publishing.
              fresh();
              return definitions;
            },
            (definitions) => {
              fresh();
              catalogueGeneration++;
              discovery.clear();
              cache = candidate;
              boundCache = candidate;
              boundTools = definitions;
              return candidate;
            },
          );
        }
        prepared.expiresAt = expiresAt;
        // Shared scopes retain the published compiler. Rejoining it here
        // would make metadata reads depend on another caller's cancellation.
        if (!options.shared) await schemas(prepared).prepare();
        check();
        if (cache !== prepared || dead || current !== client || generation !== connectionGeneration)
          throw new McpAdapterError('mcp_catalogue_stale');
        return getCachedTools();
      }
      return {
        getCachedTools,
        currentTools,
        // Searches use the published step. Only the first stale search needs
        // to start background work; later searches must not enqueue waiters.
        refreshToolsInBackground() {
          if (refreshing || (cache && Date.now() < cache.expiresAt)) return;
          void currentTools().catch(() => {});
        },
        async snapshotTools(): Promise<readonly ToolDefinition[]> {
          check();
          return loadTools(await connection());
        },
        /** One explicit refresh on the captured live client; never lazy-connects. */
        captureRefresh(expectedGeneration: number) {
          const captured = cache;
          const fresh = (signal?: AbortSignal) => {
            check();
            if (
              !captured ||
              dead ||
              cache !== captured ||
              current !== captured.client ||
              generation !== captured.connectionGeneration ||
              captured.catalogueGeneration !== expectedGeneration
            )
              throw new McpAdapterError('mcp_catalogue_stale');
            if (signal?.aborted) throw new McpAdapterError('mcp_cancelled_before_call');
          };
          fresh();
          let metadata: ReturnType<typeof getToolsMetadata> | undefined;
          return {
            getToolsMetadata: () => metadata,
            async execute(options: { signal: AbortSignal }): Promise<ToolResult> {
              let attempted = false;
              let receivedPage = false;
              let expiresAt = Infinity;
              try {
                const tools = await catalogue(async (cursor) => {
                  if (!supportsToolDiscovery(captured!.client)) return { values: [] };
                  const page = await request(() => {
                    fresh(options.signal);
                    attempted = true;
                    return captured!.client.request(
                      { method: 'tools/list', params: cursor ? { cursor } : {} },
                      ListToolsResultSchema,
                      { timeout, signal: options.signal },
                    );
                  }, options.signal);
                  receivedPage = true;
                  expiresAt = Math.min(expiresAt, catalogueExpiry(page.ttlMs));
                  return { values: page.tools, nextCursor: page.nextCursor };
                });
                fresh(options.signal);
                bounded(tools);
                const catalogueDigest = digest(tools);
                const refreshed = (): ToolResult => {
                  metadata = getToolsMetadata();
                  return {
                    outcome: 'succeeded',
                    content: 'MCP live catalogue refreshed',
                    details: {
                      adapterAttempted: attempted,
                      generation: catalogueGeneration,
                      definitions: getCachedTools().map(({ id, version }) => ({ id, version })),
                    },
                  };
                };
                if (captured!.digest !== catalogueDigest) {
                  const candidate: Cache = {
                    tools: freeze(structuredClone(tools)),
                    client: captured!.client,
                    connectionGeneration: captured!.connectionGeneration,
                    catalogueGeneration: catalogueGeneration + 1,
                    digest: catalogueDigest,
                    expiresAt,
                  };
                  return await publishCatalogue(
                    candidate,
                    async () => {
                      const definitions = bindTools(candidate);
                      await schemas(candidate).prepare(options.signal);
                      fresh(options.signal);
                      return definitions;
                    },
                    (definitions) => {
                      fresh(options.signal);
                      catalogueGeneration++;
                      discovery.clear();
                      cache = candidate;
                      boundCache = candidate;
                      boundTools = definitions;
                      return refreshed();
                    },
                  );
                }
                captured!.expiresAt = expiresAt;
                return refreshed();
              } catch (error) {
                if (isWorkerCleanupFailure(error)) throw error;
                const unconfirmed = attempted && (receivedPage || !refusedBeforeWire(error));
                return {
                  outcome: unconfirmed
                    ? 'outcome_unknown'
                    : options.signal.aborted
                      ? 'cancelled'
                      : 'failed',
                  content: unconfirmed
                    ? mcpUnconfirmedContent('mcp_refresh_unconfirmed')
                    : error instanceof McpAdapterError
                      ? error.code
                      : 'mcp_connection_unavailable',
                  details: {
                    ...(unconfirmed ? { code: 'mcp_refresh_unconfirmed' } : {}),
                    adapterAttempted: attempted,
                    remoteStopConfirmed: false,
                  },
                };
              }
            },
          };
        },
        async listResources() {
          check();
          const client = await connection();
          check();
          return catalogue(async (cursor) => {
            const value = await request(() =>
              client.request(
                { method: 'resources/list', params: cursor ? { cursor } : {} },
                ListResourcesResultSchema,
                { timeout },
              ),
            );
            return {
              values: value.resources,
              ...(value.nextCursor ? { nextCursor: value.nextCursor } : {}),
            };
          });
        },
        async readResource(uri: string) {
          check();
          if (uri.length > 8192) throw new McpAdapterError('mcp_arguments_invalid');
          const client = await connection();
          check();
          return request(() => client.readResource({ uri }, { timeout }));
        },
        async listPrompts() {
          check();
          const client = await connection();
          check();
          return catalogue(async (cursor) => {
            const value = await request(() =>
              client.request(
                { method: 'prompts/list', params: cursor ? { cursor } : {} },
                ListPromptsResultSchema,
                { timeout },
              ),
            );
            return {
              values: value.prompts,
              ...(value.nextCursor ? { nextCursor: value.nextCursor } : {}),
            };
          });
        },
        async getPrompt(name: string, args: Record<string, string> = {}) {
          check();
          bounded(args);
          if (name.length > 256) throw new McpAdapterError('mcp_arguments_invalid');
          const client = await connection();
          check();
          return request(() => client.getPrompt({ name, arguments: args }, { timeout }));
        },
        /** Captures only an already-live client. Never connects or replaces an unavailable client. */
        captureRead(expectedGeneration: number) {
          const captured = cache;
          function assertFresh(signal?: AbortSignal) {
            check();
            if (
              !captured ||
              dead ||
              cache !== captured ||
              current !== captured.client ||
              generation !== captured.connectionGeneration ||
              captured.catalogueGeneration !== expectedGeneration
            )
              throw new McpAdapterError('mcp_catalogue_stale');
            if (signal?.aborted) throw new McpAdapterError('mcp_cancelled_before_call');
          }
          assertFresh();
          return {
            async execute(
              value: McpReadRequest,
              options: { signal: AbortSignal; consumer?: ToolContext; originalInput?: Json },
            ): Promise<ToolResult> {
              let attempted = false;
              try {
                const input = freeze(structuredClone(value));
                bounded(input);
                if (
                  (input.method === 'resources/read' &&
                    (typeof input.uri !== 'string' ||
                      !input.uri.length ||
                      input.uri.length > 8192)) ||
                  (input.method === 'prompts/get' &&
                    (typeof input.name !== 'string' ||
                      !input.name.length ||
                      input.name.length > 256 ||
                      !input.arguments ||
                      typeof input.arguments !== 'object' ||
                      Array.isArray(input.arguments) ||
                      Object.keys(input.arguments).length > 128 ||
                      Object.values(input.arguments).some(
                        (value) => typeof value !== 'string' || value.length > 8192,
                      ))) ||
                  !['resources/list', 'resources/read', 'prompts/list', 'prompts/get'].includes(
                    input.method,
                  )
                )
                  throw new McpAdapterError('mcp_arguments_invalid');
                assertFresh(options.signal);
                const capabilities = captured!.client.getServerCapabilities();
                if (
                  !(input.method.startsWith('resources/')
                    ? capabilities?.resources
                    : capabilities?.prompts)
                )
                  throw new McpAdapterError('mcp_read_unsupported');
                const rpc = async <T>(work: () => Promise<T>) =>
                  request(async () => {
                    if (options.consumer?.verifyDispatch && options.originalInput !== undefined)
                      await options.consumer.verifyDispatch(options.originalInput);
                    // No await between this exact captured-client check and the RPC.
                    assertFresh(options.signal);
                    if (
                      businessTransport &&
                      (!options.consumer?.dispatchAuthorization || !options.consumer.runId)
                    )
                      throw new McpAdapterError('mcp_admission_rejected');
                    const priorPages = attempted;
                    attempted = true;
                    try {
                      return await (businessTransport
                        ? businessTransport.read(input.method, options.signal, work)
                        : work());
                    } catch (error) {
                      if (refusedBeforeWire(error)) attempted = priorPages;
                      throw error;
                    }
                  }, options.signal);
                const client = captured!.client;
                const rpcOptions = { timeout, signal: options.signal };
                const result =
                  input.method === 'resources/list'
                    ? await catalogue(async (cursor) => {
                        const page = await rpc(() =>
                          client.request(
                            { method: input.method, params: cursor ? { cursor } : {} },
                            ListResourcesResultSchema,
                            rpcOptions,
                          ),
                        );
                        return { values: page.resources, nextCursor: page.nextCursor };
                      })
                    : input.method === 'prompts/list'
                      ? await catalogue(async (cursor) => {
                          const page = await rpc(() =>
                            client.request(
                              { method: input.method, params: cursor ? { cursor } : {} },
                              ListPromptsResultSchema,
                              rpcOptions,
                            ),
                          );
                          return { values: page.prompts, nextCursor: page.nextCursor };
                        })
                      : input.method === 'resources/read'
                        ? await rpc(() =>
                            client.request(
                              { method: input.method, params: { uri: input.uri } },
                              ReadResourceResultSchema,
                              rpcOptions,
                            ),
                          )
                        : await rpc(() =>
                            client.request(
                              {
                                method: input.method,
                                params: { name: input.name, arguments: input.arguments },
                              },
                              GetPromptResultSchema,
                              rpcOptions,
                            ),
                          );
                bounded(result);
                if (options.signal.aborted)
                  return {
                    outcome: 'outcome_unknown',
                    content: mcpUnconfirmedContent('mcp_cancel_unconfirmed'),
                    details: {
                      code: 'mcp_cancel_unconfirmed',
                      adapterAttempted: true,
                      remoteStopConfirmed: false,
                    },
                  };
                return {
                  outcome: 'succeeded',
                  content: JSON.stringify(result),
                  details: {
                    actualResult: JSON.parse(JSON.stringify(result)) as Json,
                    adapterAttempted: true,
                    remoteStopConfirmed: false,
                  },
                };
              } catch (error) {
                return {
                  outcome: attempted
                    ? 'outcome_unknown'
                    : options.signal.aborted
                      ? 'cancelled'
                      : 'failed',
                  content: attempted
                    ? mcpUnconfirmedContent('mcp_read_unconfirmed')
                    : error instanceof McpAdapterError
                      ? error.code
                      : 'mcp_arguments_invalid',
                  details: {
                    ...(attempted ? { reason: 'mcp_read_unconfirmed' } : {}),
                    adapterAttempted: attempted,
                    remoteStopConfirmed: false,
                    ...(error instanceof McpAdapterError ? { code: error.code } : {}),
                  },
                };
              }
            },
          };
        },
        release() {
          if (releaseTask) return releaseTask;
          released = true;
          stopWaiting.abort();
          leases.delete(lease);
          releaseTask = (async () => {
            await Promise.all([...schemaBindings.values()].map(closeSchema));
            if (leases.size) return;
            if (inflight) await new Promise<void>((resolve) => idle.add(resolve));
            if (!leases.size) await disconnect();
          })();
          return releaseTask;
        },
      };
    },
    close() {
      if (closeTask) return closeTask;
      closed = true;
      shutdown.abort();
      leases.clear();
      closeTask = disconnect();
      return closeTask;
    },
  };
}

export {
  createMcpCredentialBroker,
  type McpCredentialBroker,
  McpCredentialError,
  type McpCredentialIdentity,
  type McpCredentialRef,
  type McpCredentialUse,
} from './credentials';
export {
  createMcpLifecycle,
  type McpLifecycleOptions,
  type McpLifecycleTransportPort,
  type McpManagedPublicationSource,
  type McpPublicationCarrier,
  type McpPublicationReservation,
  type McpScopedSourcePort,
  type McpScopedSourceResolution,
  mcpLifecycleExtensionId,
  mcpReadToolIds,
  mcpSourceConnectionJobId,
} from './lifecycle';
export { mcpModelInputHint } from './model-reference';
export {
  createMcpOAuthProvider,
  McpOAuthError,
  type McpOAuthProvider,
  type McpOAuthProviderOptions,
  type McpOAuthVault,
} from './oauth-provider';
export { unopenedRejection } from './reconnection-proof';
export type {
  McpReconnectionInput,
  McpReconnectionReplacement,
  McpReconnectionTarget,
} from './reconnection-types';
export { createMcpResourceModelSource, mcpResourceModelToolIds } from './resource-model-source';
export {
  createMcpStdioTransportPort,
  createUserMcpStdioTransportPort,
  createWorkspaceMcpStdioTransportPort,
  McpStdioPortError,
  type McpStdioPortOptions,
  mcpRegistryLocalLauncherAsset,
  mcpStdioGuardianAsset,
} from './stdio-port';
export {
  decodeMcpStdioProcessEvidence,
  type McpStdioLinuxEvidence,
  type McpStdioProcessEvidence,
  type McpStdioWindowsEvidence,
} from './stdio-process-evidence';
