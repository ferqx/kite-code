import { randomUUID } from 'node:crypto';
import { mcpCanonical, readMcpSources } from '@kite-ai/agent/config';
import {
  authorizeMcpBusinessTransport,
  createMcpAdapter,
  createWorkspaceMcpStdioTransportPort,
  McpAdapterError,
  type McpHostTransportPort,
  type McpLifecycleTransportPort,
  type McpWorkspaceTransportBinding,
} from '@kite-ai/agent/mcp';
import { createWorkspaceMcpHttpTransportPort, type McpHttpPortOptions } from '../mcp-http-port';
import { mcpHttpHeaders } from '../mcp-launch-configuration';
import type { Active } from '../profile-app-connections';
import type { createSelection } from './create-selection';
import type { createSourceContext } from './create-source-context';
import { hash, type SourceEntry, sourceCredentialDigest } from './shared';
import { prepareSourceStdio, sourceStdioPort } from './source-stdio-port';

type Context = ReturnType<typeof createSourceContext>;
type Source = ReturnType<Context['workspaceScope']>;
type Channel = Awaited<ReturnType<McpLifecycleTransportPort['open']>>;
type Server = McpHttpPortOptions<McpWorkspaceTransportBinding>['servers'][number];
type Target = {
  binding: McpWorkspaceTransportBinding;
  rawEntryDigest: string;
  pluginId?: string;
  open(
    signal: AbortSignal,
    retain: (adapter: Active['adapter']) => void,
    attach: (channel: Channel) => void,
  ): Promise<Active>;
};
const stale = () => new McpAdapterError('mcp_source_stale');

// The connection owner checks workspace trust. Credential bindings remain independent.
// No Job, connection execution or session grant is manufactured for a publication.
export function workspacePublications(
  context: Context,
  selection: ReturnType<typeof createSelection>,
) {
  const { options, observe, workspaceScope, configuration, connectionCheck, registryCredential } =
    context;
  return async (
    workspaceId: string,
    sessionId: string,
    subjectId: string,
    storeId: string,
  ): Promise<Target[]> => {
    const host = context.runtime();
    const workspace = await host.getWorkspace(workspaceId);
    if (
      !workspace ||
      options.observerSubjectId !== subjectId ||
      (await host.getMetadata()).storeId !== storeId
    )
      return [];
    const source = workspaceScope(host, workspace, storeId, sessionId);
    const { capture, state } = observe(source);
    const enabled = selection.select(
      capture,
      context.selection(source.sourceScope, source.root),
    ).servers;
    const targets: Target[] = [];
    for (const selected of enabled) {
      if (selected.source.kind !== 'workspace' || !selected.configDigest) continue;
      const serverId = selected.id;
      const entry = state.entries.find((item) => item.server.id === serverId)!;
      const pluginId = entry.managedPlugin?.pluginId;
      if (pluginId && options.pluginAccountBinding?.(pluginId, serverId)) continue;
      // Each opening verifies its own credentials in admit() before transport I/O.
      const transport = configuration(entry, source.root);
      if (!transport) continue;
      const sourceDigest = hash([
        source.identity,
        entry.binding,
        capture.decisionDigests?.[serverId],
      ]);
      const binding: McpWorkspaceTransportBinding = {
        owner: 'workspace',
        originalStoreId: storeId,
        subjectId,
        workspaceId,
        serverId,
        sourceDigest,
        scopeId: JSON.stringify(['workspace', storeId, workspaceId, subjectId, serverId]),
        configDigest: selected.configDigest,
        configuration: transport,
      };
      targets.push({
        binding,
        rawEntryDigest: selected.rawEntryDigest,
        pluginId,
        async open(signal, retain, attach) {
          const check = connectionCheck(source, entry);
          let credentialCheck: (() => void) | undefined;
          function current() {
            signal.throwIfAborted();
            const latest = workspaceScope(host, workspace!, storeId, sessionId);
            // Recheck the actual files and binding without rebuilding every sibling's
            // adapter and public catalogue for each transport callback.
            const found = readMcpSources(latest.sourceOptions).entries.find(
              (item) => item.server.id === serverId,
            );
            if (
              !found?.server.admitted ||
              !found.binding ||
              hash([latest.identity, found.binding, sourceCredentialDigest(found)]) !== sourceDigest
            )
              throw stale();
            return found;
          }
          function assertFresh() {
            current();
            credentialCheck?.();
          }
          async function admit() {
            const currentWorkspace = await host.getWorkspace(workspaceId);
            if (!currentWorkspace || currentWorkspace.rootUri !== source.workspace.rootUri)
              throw stale();
            await selection.verifyCredentialBindings(source, current(), subjectId);
            assertFresh();
          }
          let revision: string | undefined;
          let grantId: string | undefined;
          let environmentId: string | undefined;
          function recordEnvironment(values: Record<string, string>) {
            const digest = hash(values);
            if (environmentId && environmentId !== digest) throw stale();
            environmentId = digest;
          }
          try {
            await admit();
            let port: McpHostTransportPort<McpWorkspaceTransportBinding>;
            if (transport.type === 'stdio') {
              await prepareSourceStdio(options, workspaceId, entry, signal);
              port = sourceStdioPort(
                context,
                source,
                entry,
                transport,
                createWorkspaceMcpStdioTransportPort,
                admit,
                assertFresh,
                (verify, configurationRevision) => {
                  credentialCheck = verify;
                  grantId = configurationRevision;
                },
                recordEnvironment,
              );
            } else {
              const registry = registryCredential(source, entry);
              let server: Server;
              if (registry) {
                const pinned = await context.registryCredentials.pin(
                  registry.identity,
                  registry.target,
                  () => {
                    current();
                    if (
                      mcpCanonical(registryCredential(source, entry)?.target) !==
                      mcpCanonical(registry.target)
                    )
                      throw stale();
                  },
                );
                credentialCheck = () => pinned.assertStoredCurrent();
                revision = pinned.revision;
                server = {
                  id: serverId,
                  url: transport.url,
                  registryCredential: {
                    header: registry.target.header,
                    async withHeaders(consume) {
                      return pinned.use(consume);
                    },
                    onUnauthorized() {
                      check?.record('blocked', pinned.revision);
                    },
                  },
                };
              } else {
                server = workspaceHttp(
                  context,
                  source,
                  entry,
                  transport.url,
                  current,
                  recordEnvironment,
                  (token, verify, authorization) => {
                    revision = token;
                    grantId = authorization;
                    credentialCheck = verify;
                  },
                );
              }
              port = createWorkspaceMcpHttpTransportPort({
                ...options.http,
                servers: [server],
                admit,
                assertFresh,
              });
            }
            const registryLocal =
              transport.type === 'stdio' &&
              entry.managedPlugin &&
              options.isRegistryStdioSource?.(workspaceId, entry.managedPlugin, serverId);
            const adapter = createMcpAdapter({
              id: serverId,
              transport,
              shared: true,
              skillDiscovery: true,
              pluginDiscovery: !!pluginId,
              ...(registryLocal ? { initializeTimeoutMs: 60000 } : {}),
              ...(typeof entry.transport?.timeout === 'number'
                ? { limits: { timeoutMs: entry.transport.timeout } }
                : {}),
              assertFresh,
              admitToolCall: admit,
              businessTransport: authorizeMcpBusinessTransport(binding),
              async createTransport() {
                const channel = await port.open(binding, { signal });
                attach(channel);
                assertFresh();
                return channel.transport;
              },
            });
            retain(adapter);
            const identity = randomUUID(),
              scope = adapter.scope(identity);
            await scope.snapshotTools();
            assertFresh();
            check?.record(revision ? 'authenticated' : 'public', revision);
            return {
              serverId,
              label: selected.name,
              sourceAuthorized: true,
              identity,
              authorizationId: hash([
                binding.scopeId,
                sourceDigest,
                binding.configDigest,
                grantId ?? revision ?? null,
                environmentId ?? null,
              ]),
              adapter,
              scope,
              assertFresh,
            };
          } catch (error) {
            if (!signal.aborted) check?.record('blocked', revision);
            throw error;
          }
        },
      });
    }
    return targets;
  };
}

function workspaceHttp(
  context: Context,
  source: Source,
  entry: SourceEntry,
  url: string,
  current: () => SourceEntry,
  recordEnvironment: (headers: Record<string, string>) => void,
  record: (revision: string | undefined, verify?: () => void, authorization?: string) => void,
): Server {
  const { options } = context;
  const server: Server = {
    id: entry.server.id,
    url,
    ...mcpHttpHeaders(entry.transport!, options.environment, recordEnvironment),
  };
  // A token rotation invalidates the old private catalogue. Keep it withdrawn
  // until the next activation creates a new slot, never replay the waiting call.
  function changed(): never {
    record(undefined, () => {
      throw stale();
    });
    throw stale();
  }
  const saved = entry.credentialBinding;
  if (saved) {
    let credentialDigest: string | undefined;
    return {
      ...server,
      async managementCredential() {
        const secret = await options.credentialVault.resolve(saved.vaultRef);
        const digest = hash(secret);
        if (credentialDigest && credentialDigest !== digest) changed();
        credentialDigest = digest;
        record(undefined, undefined, digest);
        return secret;
      },
    };
  }
  const policy = context.oauthPolicy(entry);
  if (!policy || !options.credentialVault.readOwned) {
    if (policy === 'oauth') throw new McpAdapterError('mcp_credential_store_unavailable');
    return server;
  }
  const target = context.oauthTarget(source, entry, current);
  let original: string | null | undefined;
  return {
    ...server,
    async managementCredential(_binding, { signal }) {
      const status = await target.status(signal);
      if (!status.credentialPresent) {
        if (original) changed();
        if (policy === 'oauth') throw new McpAdapterError('mcp_oauth_login_required');
        original = null;
        return null;
      }
      const release = await target.acquire(signal);
      try {
        const token = await target.session(signal).credential();
        if (!token) throw new McpAdapterError('mcp_oauth_login_required');
        if (original !== undefined && original !== token.tokenRevision) changed();
        original = token.tokenRevision;
        const verify = await options.credentialVault.withOwnedValue?.(
          target.ownedScope,
          (_, check) => check,
        );
        record(original, verify, token.grantId);
        const provider = target.provider(signal);
        try {
          const secret = await provider.readAccessToken(original);
          if (!secret) throw stale();
          return secret;
        } finally {
          provider.cancel();
        }
      } finally {
        release();
      }
    },
    onUnauthorized(_binding, { authenticated, resourceMetadataUrl, scopes }) {
      context.oauthChallenges.set(target.ownedScope.ownerDigest, {
        status: authenticated ? 'reauth_required' : 'login_required',
        resourceMetadataUrl,
        scopes,
      });
    },
  };
}
