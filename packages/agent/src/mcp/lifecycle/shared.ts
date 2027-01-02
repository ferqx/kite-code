import { createHash } from 'node:crypto';
import type { Transport } from '@modelcontextprotocol/client';
import type { McpSourceReadSet } from '../../config/mcp-sources';
import type {
  Json,
  OperationRef,
  PublicExecution,
  StopConfirmation,
  ToolContext,
} from '../../extensions';
import {
  type createMcpAdapter,
  McpAdapterError,
  type McpAdapterOptions,
  type McpTransportConfiguration,
} from '../index';
import type { McpStdioProcessEvidence } from '../stdio-process-evidence';

export const mcpLifecycleExtensionId = 'builtin.mcp';
export const contentType = 'builtin.mcp.catalogue';
export const refreshContentType = 'builtin.mcp.refresh';
export const modelIntentType = 'builtin.mcp.connection-intent';
export const refreshId = 'mcp.catalogue.refresh';
export function toolsView(contentType: string, payload: Json) {
  const result = [
    {
      extensionId: mcpLifecycleExtensionId,
      contentType,
      contentVersion: 1,
      summary: 'Original tool metadata; not permissions',
      payload,
      actions: [],
      artifactRefs: [],
    },
  ];
  if (Buffer.byteLength(JSON.stringify(result)) > 32 * 1024)
    throw new McpAdapterError('mcp_tools_metadata_limit');
  return result;
}
export async function admitToolsRead(context: import('../../extensions').ReadContext) {
  if (!context.readExecutionGroupSafety) throw new McpAdapterError('mcp_tools_scope_unavailable');
  await context.readExecutionGroupSafety();
}

export const mcpReadToolIds = [
  'mcp.resources.list',
  'mcp.resources.read',
  'mcp.prompts.list',
  'mcp.prompts.get',
] as const;
export const readContentTypes = {
  resources: 'builtin.mcp.resources',
  prompts: 'builtin.mcp.prompts',
};
const canonical = (value: Json): Json =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key]!)]),
        )
      : value;
export const digest = (value: Json): string =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
export const object = (value: Json | undefined): Record<string, Json> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};
export function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
export const bindingProperties = {
  serverId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' },
  connectionKey: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
  configDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  generation: { type: 'integer', minimum: 1 },
};
const targetProperties = {
  catalogueExecutionId: { type: 'string', minLength: 1, maxLength: 128 },
  descriptorDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
};
export function readSchema(id: (typeof mcpReadToolIds)[number]) {
  const target = id.endsWith('.read') || id.endsWith('.get');
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      ...Object.keys(bindingProperties),
      ...(target ? Object.keys(targetProperties) : []),
      ...(id.endsWith('.read') ? ['uri'] : id.endsWith('.get') ? ['name', 'arguments'] : []),
    ],
    properties: {
      ...bindingProperties,
      ...(target ? targetProperties : {}),
      ...(id.endsWith('.read') ? { uri: { type: 'string', minLength: 1, maxLength: 8192 } } : {}),
      ...(id.endsWith('.get')
        ? {
            name: { type: 'string', minLength: 1, maxLength: 256 },
            arguments: {
              type: 'object',
              maxProperties: 128,
              additionalProperties: { type: 'string', maxLength: 8192 },
            },
          }
        : {}),
    },
  };
}
export const refreshSchema = {
  ...readSchema('mcp.resources.list'),
  required: [...readSchema('mcp.resources.list').required, 'connectionExecutionId'],
  properties: {
    ...readSchema('mcp.resources.list').properties,
    connectionExecutionId: { type: 'string', minLength: 1, maxLength: 256 },
  },
};
export interface McpLifecycleTransportPort {
  /** Called exclusively by the dispatched connection Job. The host owns qualification. */
  open(
    binding: Readonly<{
      serverId: string;
      scopeId: string;
      sessionId: string;
      executionId: string;
      configDigest: string;
      originalStoreId: string;
      configuration: McpTransportConfiguration;
    }>,
    options: { signal: AbortSignal },
  ): Promise<{
    transport: Transport;
    stop(): Promise<StopConfirmation>;
    /** Confirms only this owned transport's lifetime, never remote Tool termination. */
    stopped: Promise<{ supervision: 'ended' | 'unknown' }>;
    /** Read-only facts for the original Job; absence or invalid data never confirms a stop. */
    readProcessEvidence?(): McpStdioProcessEvidence;
    /** A trusted port can classify an opening failure after confirmed termination. */
    readStartupFailure?(): McpAdapterError | undefined;
  }>;
}
export interface McpLifecycleOptions {
  /** Existing consumer selection only. A reference never opens a connection. */
  profileRead?(
    sessionId: string,
    runId: string,
    ref: string,
  ):
    | {
        binding: Record<string, Json>;
        scope: Scope;
        assertFresh(): void;
      }
    | undefined;
  servers: readonly {
    id: string;
    transport: McpTransportConfiguration;
    limits?: McpAdapterOptions['limits'];
  }[];
  transportPort?: McpLifecycleTransportPort;
  /** Trusted late host resolver. Only safe bootstrap identity is persisted by the source Job. */
  scopedSources?: McpScopedSourcePort;
  /** Startup/discovery budget after the admitted Job starts; excludes permission waiting. */
  readyTimeoutMs?: number;
}
export const mcpSourceConnectionJobId = 'mcp.source.connection';
export type McpManagedPublicationSource = Readonly<{
  pluginId: string;
  workspaceId: string;
  revision: string;
}>;
export type McpPublicationCarrier = Readonly<{
  originStoreId: string;
  sessionId: string;
  executionId: string;
  commandId: string;
  serverId: string;
  configDigest: string;
  definitionId: string;
  definitionVersion: string;
}>;
type ReadPublicationExecution = (carrier: McpPublicationCarrier) => Promise<PublicExecution | null>;
export type McpPublicationReservation = {
  carriers: readonly McpPublicationCarrier[];
  targetCount: number;
  /** Release unused holders, or finish the plugin-wide fence after a removal attempt. */
  release(): void;
  /** Stop only the exact reserved transports and verify their original terminal records. */
  retire(
    readExecution: ReadPublicationExecution,
    signal?: AbortSignal,
  ): Promise<'ended' | 'unknown'>;
};
export interface McpScopedSourceResolution {
  /** Host-selected declaration, independent of the live transport identity. */
  readonly rawEntryDigest?: string;
  /** Match one active, approved root connection to an actual direct child Run. */
  borrow?(
    consumer: {
      sessionId: string;
      runId: string;
      workspaceId: string;
      rawEntryDigest: string;
      connectionExecutionId: string;
      catalogueGeneration?: number;
      onSameStep?: (spawnId: string) => void;
    },
    signal?: AbortSignal,
  ): Promise<
    | {
        grantId: string;
        sessionId: string;
        connectionExecutionId: string;
        identity: string;
        serverId: string;
      }
    | undefined
  >;
  /** Actual source display name only; never authorization evidence. */
  label?: string;
  loginAfterToolFailure?: (context: ToolContext) => Promise<Json>;
  server: McpLifecycleOptions['servers'][number];
  captureDigest: string;
  /** Same selected snapshot identity only; never a bootstrap permit. */
  snapshotDigest?: string;
  /** Scoped source identity supplied by the trusted managed plugin resolver. */
  managedPublicationSource?: McpManagedPublicationSource;
  /** Exact installed source selected by the host, independent of the opening session. */
  managedSourceDigest?: string;
  transportPort: McpLifecycleTransportPort;
  /** Optional budget for an admitted STDIO opening, including its SDK handshake. */
  startupTimeoutMs?: number;
  /** Local preparation by the admitted Job. This must not open a transport or start a process. */
  prepareOpening?(...args: Parameters<McpLifecycleTransportPort['open']>): Promise<void>;
  /** Local presentation evidence only. Never participates in connection admission. */
  observeOpening?(): (result: 'ready' | 'failed' | 'cancelled') => void;
  /** Synchronous original-source check at the final local wire boundary. */
  assertFresh(options: { signal: AbortSignal }): void;
  /** Synchronous fence for a live, locally pinned Registry credential. */
  assertCredentialFresh?(): void;
  /** Separate source observation for the original, already dispatched Tool response. */
  assertToolResultFresh?(options: { signal: AbortSignal }): void;
}
export interface McpScopedSourcePort {
  resolveReplacement?(
    input: {
      serverId: string;
      sessionId: string;
      executionId: string;
      expectedConfigDigest: string;
      expectedReadSet: McpSourceReadSet;
    },
    options: { signal: AbortSignal },
  ): Promise<McpScopedSourceResolution>;
  resolve(
    input: { serverId: string; sessionId: string; executionId: string },
    options: { signal: AbortSignal },
  ): Promise<McpScopedSourceResolution>;
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A Job may fail before its parent begins waiting. Preserve rejection without an unhandled promise.
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
export const scopeKey = (storeId: string, sessionId: string, serverId: string) =>
  JSON.stringify([storeId, sessionId, serverId]);
export const inputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['serverId', 'key'],
  properties: {
    serverId: {
      type: 'string',
      pattern: '^[A-Za-z0-9_-]{1,128}$',
      description:
        'Exact selected server ID. Copy server_id from list_mcp_sources when available; the display name is not an ID.',
    },
    key: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
  },
};

export type Server = McpLifecycleOptions['servers'][number] & { configDigest: string };

type Adapter = ReturnType<typeof createMcpAdapter>;

type Scope = ReturnType<Adapter['scope']>;

type OwnedTransport = Awaited<ReturnType<McpLifecycleTransportPort['open']>>;

export type Entry = {
  epoch: number;
  executionId: string;
  sessionId: string;
  storeId: string;
  serverId: string;
  server: Server;
  definitionId: string;
  definitionVersion: string;
  source?: McpScopedSourceResolution;
  signal: AbortSignal;
  key: string;
  readinessTimeoutMs: number;
  ready: ReturnType<typeof deferred<void>>;
  end: ReturnType<typeof deferred<'ended' | 'unknown'>>;
  adapter?: Adapter;
  scope?: Scope;
  transport?: OwnedTransport;
  terminal?: 'ended' | 'unknown';
  failureCode?: string;
  ref?: OperationRef;
  stopping?: Promise<StopConfirmation>;
  stopRequested?: boolean;
  disposed?: boolean;
  confirmPublication?: () => Promise<void>;
};

export type Ticket = {
  scope: string;
  epoch: number;
  executionId: string;
  inputDigest: string;
  holder?: Entry;
  holderEpoch?: number;
  holderRef?: string;
  newEntry?: Entry;
  mode: 'opening' | 'replacing' | 'publishing' | 'quarantined';
  bootstrapId?: string;
  bootstrapExecutionId?: string;
  ref?: OperationRef;
  jobInputDigest?: string;
  jobDefinitionId?: string;
  jobDefinitionVersion?: string;
  rootWorkCommandId?: string | null;
  rootWorkSeq?: string | null;
  ensureAttempted?: boolean;
  completed?: boolean;
  safeTerminal?: boolean;
  releaseAfterStoppedOpening?: boolean;
  openAllowed: ReturnType<typeof deferred<void>>;
  onRef?: (ref: OperationRef) => Promise<void>;
  verifyUnopened?: (sessionId: string, executionId: string, input: Json) => Promise<boolean>;
};

export type PublicationHolder = {
  entry: Entry;
  scope: string;
  carrier: McpPublicationCarrier;
  disposed: ReturnType<typeof deferred<void>>;
  readExecution?: ReadPublicationExecution;
};
