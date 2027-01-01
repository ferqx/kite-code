import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentError } from '@kite-ai/agent';
import {
  type McpSourceOptions,
  type McpSourceReadSet,
  type McpSourceScope,
  mcpCanonical,
  type OwnedCredentialScope,
  readMcpSources,
} from '@kite-ai/agent/config';
import type { AuthorizationRequest } from '@kite-ai/agent/extensions';
import {
  createMcpAdapter,
  createMcpCredentialBroker,
  createMcpOAuthProvider,
  McpAdapterError,
  type McpOAuthVault,
  type McpTransportConfiguration,
  mcpSourceConnectionJobId,
} from '@kite-ai/agent/mcp';
import type { WorkspaceRecord } from '@kite-ai/agent/storage';
import type { PluginConnectionCheck } from '../agent-plugin-store';
import { sourceAuthPolicy } from '../mcp-connection-manager';
import type { McpOAuthTarget } from '../mcp-oauth-actions';
import { openMcpOAuthBrowser } from '../mcp-oauth-browser';
import { createMcpOAuthSession, McpOAuthSessionError } from '../mcp-oauth-session';
import { pluginOAuthScope } from '../plugin-accounts';
import {
  createRegistryMcpCredentials,
  type RegistryMcpCredentialPort,
} from '../registry-mcp-credentials';
import {
  createRegistryPackageConfiguration,
  type RegistryPackageConfigurationPort,
} from '../registry-mcp-package-config';
import { createRegistryPackageEnvironment } from '../registry-package-environment';
import type { RegistryPythonPort } from '../registry-python-runtime';
import { acquireUserMcpOAuth, userMcpOAuthScope } from '../user-mcp-credentials';
import {
  closedKeys,
  type Host,
  hash,
  type McpSourceCapture,
  type McpSourceConfigurationOptions,
  object,
  type SourceEntry,
  seal,
} from './shared';

export function createSourceContext(options: McpSourceConfigurationOptions) {
  const runtime = options.runtime;
  const profile = Object.freeze({ ...options.profile });
  const broker = createMcpCredentialBroker({
    vault: options.credentialVault,
    ...(options.oauth?.now ? { now: options.oauth.now } : {}),
  });
  const programmatic = new Set(options.programmaticServerIds ?? []);
  // A finite trusted resolution association, not an execution/approval permit. Pending
  // bindings are never evicted; a new factory is required after the bound is reached.
  const replacements = new Map<
    string,
    {
      sessionId: string;
      originStoreId: string;
      serverId: string;
      configDigest: string;
      parentInputDigest: string;
      captureDigest: string;
    }
  >();
  function replacementAdmission(request: AuthorizationRequest): boolean {
    if (
      request.kind !== 'job' ||
      request.definitionId !== mcpSourceConnectionJobId ||
      request.definitionVersion !== '1'
    )
      return false;
    const value = object(request.input);
    if (
      !closedKeys(value, [
        'serverId',
        'configDigest',
        'originStoreId',
        'key',
        'bootstrapId',
        'captureDigest',
        'parentExecutionId',
        'parentInputDigest',
      ]) ||
      typeof value.parentExecutionId !== 'string' ||
      typeof value.key !== 'string' ||
      typeof value.bootstrapId !== 'string' ||
      !value.bootstrapId
    )
      return false;
    const binding = replacements.get(value.parentExecutionId);
    return (
      !!binding &&
      request.sessionId === binding.sessionId &&
      value.originStoreId === binding.originStoreId &&
      value.serverId === binding.serverId &&
      value.configDigest === binding.configDigest &&
      value.captureDigest === binding.captureDigest &&
      value.parentInputDigest === binding.parentInputDigest
    );
  }

  function workspaceScope(
    host: Host,
    workspace: WorkspaceRecord,
    storeId: string,
    sessionId: string,
  ) {
    const uri = new URL(workspace.rootUri);
    if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost'))
      throw new AgentError('workspace_configuration_unavailable');
    const lexical = resolve(fileURLToPath(uri)),
      stat = lstatSync(lexical),
      root = realpathSync(lexical),
      canonicalStat = lstatSync(root);
    // macOS /var ancestors may alias /private/var. Bind the actual canonical root/inode;
    // reject a symlink at the Workspace directory itself rather than supported ancestor aliases.
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      !canonicalStat.isDirectory() ||
      canonicalStat.isSymbolicLink() ||
      canonicalStat.dev !== stat.dev ||
      canonicalStat.ino !== stat.ino
    )
      throw new AgentError('workspace_configuration_unavailable');
    const identity = hash({ root, dev: stat.dev, ino: stat.ino });
    const sourceScope: McpSourceScope = {
      profileId: profile.profileAccessKey,
      storeId,
      sessionId,
      workspaceId: workspace.id,
    };
    const sourceOptions: McpSourceOptions = {
      profilePath: profile.profilePath,
      userRoot: options.userRoot,
      workspacePath: root,
      scope: sourceScope,
      variables: options.variables?.() ?? {},
      managedPluginSources: () => options.pluginMcpSources?.(workspace.id) ?? [],
    };
    return { host, workspace, root, identity, sourceScope, sourceOptions };
  }
  async function scope(sessionId: string) {
    const host = runtime();
    const [metadata, session] = await Promise.all([host.getMetadata(), host.getSession(sessionId)]);
    if (!session || session.deletedAt !== null) throw new AgentError('session_not_found');
    const workspace = await host.getWorkspace(session.workspaceId);
    if (!workspace) throw new AgentError('workspace_missing');
    return { ...workspaceScope(host, workspace, metadata.storeId, session.id), session };
  }
  function configuration(
    entry: ReturnType<typeof readMcpSources>['entries'][number],
    root: string,
  ): McpTransportConfiguration | null {
    const transport = entry.transport;
    if (!transport) return null;
    if (transport.type === 'http') return { type: 'http', url: String(transport.url) };
    if (transport.type === 'stdio')
      return {
        type: 'stdio',
        command: String(transport.command),
        ...(typeof transport.commandTarget === 'string'
          ? { commandTarget: transport.commandTarget }
          : {}),
        cwd: typeof transport.cwd === 'string' ? transport.cwd : root,
        args: transport.args as string[],
        env: transport.env as Record<string, string>,
      };
    return null;
  }
  function observe(
    source: Pick<Awaited<ReturnType<typeof scope>>, 'root' | 'sourceScope' | 'sourceOptions'>,
  ) {
    const state = readMcpSources({
      ...source.sourceOptions,
      variables: options.variables?.() ?? {},
    });
    const decisions: Record<string, string> = {};
    const approvals = object(state.approvals.value?.records);
    const servers = state.entries.map((entry) => {
      // Registry admission already fails closed for a missing declaration,
      // ambiguous shadow, unreadable required proof, or invalid credential.
      if (entry.binding && entry.server.admitted) {
        // Bind only this source's effective proof, including replacement and
        // revocation. No credential material enters the public source table.
        decisions[entry.server.id] = hash([
          entry.server.source.kind === 'workspace'
            ? (approvals[hash(entry.binding)] ?? null)
            : null,
          entry.credentialBinding ?? entry.userCredentialBinding ?? null,
        ]);
      }
      const transport = configuration(entry, source.root);
      let server = {
        ...entry.server,
        ...(entry.managedPlugin ? { pluginId: entry.managedPlugin.pluginId } : {}),
        configDigest: transport
          ? createMcpAdapter({ id: entry.server.id, transport }).getCatalogue().configDigest
          : null,
      };
      if (programmatic.has(server.id))
        server = { ...server, admitted: false, reason: 'mcp_registration_conflict' };
      else if (transport?.type === 'stdio' && !options.stdio)
        server = { ...server, admitted: false, reason: 'mcp_stdio_asset_unavailable' };
      return server;
    });
    const capture: McpSourceCapture = seal({
      version: 1,
      scope: structuredClone(source.sourceScope),
      scopeDigest: state.readSet.scopeDigest,
      readSet: state.readSet,
      registryRevision: hash({ revision: state.registry.revision, servers }),
      decisionDigests: decisions,
      servers,
    });
    return { state, capture };
  }
  const registryCredentials = createRegistryMcpCredentials(
    profile.profileAccessKey,
    options.credentialVault,
  );
  function registryCredential(source: ReturnType<typeof workspaceScope>, entry: SourceEntry) {
    if (!entry.registryCredentialHeader) return;
    const plugin = entry.managedPlugin;
    const target =
      plugin &&
      options.registryPluginCredential?.(
        source.workspace.id,
        plugin.pluginId,
        entry.server.id,
        plugin.revision,
      );
    if (
      !plugin ||
      !target ||
      target.revision !== plugin.revision ||
      entry.transport?.type !== 'http' ||
      target.endpoint !== entry.transport.url ||
      mcpCanonical(target.header) !== mcpCanonical(entry.registryCredentialHeader)
    )
      throw new McpAdapterError('mcp_registry_credential_scope_changed');
    return {
      target,
      identity: {
        storeId: source.sourceScope.storeId,
        pluginId: plugin.pluginId,
        serverId: entry.server.id,
      },
    };
  }
  const manageRegistryMcpCredential: RegistryMcpCredentialPort = async (input, signal) => {
    const source = await scope(input.sessionId);
    if (source.sourceScope.storeId !== input.expectedStoreId)
      throw new AgentError('store_identity_mismatch');
    if (source.workspace.id !== input.workspaceId)
      throw new AgentError('mcp_registry_credential_scope_changed');
    const selected = () => {
      const latest = workspaceScope(
        source.host,
        source.workspace,
        input.expectedStoreId,
        input.sessionId,
      );
      if (latest.identity !== source.identity)
        throw new AgentError('mcp_registry_credential_scope_changed');
      const entry = observe(latest).state.entries.find(
        ({ server, managedPlugin }) =>
          server.id === input.serverId && managedPlugin?.pluginId === input.pluginId,
      );
      const credential = entry && registryCredential(latest, entry);
      if (!credential) throw new AgentError('mcp_registry_credential_scope_changed');
      return credential.target;
    };
    const target = selected();
    return registryCredentials.manage(input, target, {
      workspaceIdentity: source.identity,
      signal,
      async confirmSession() {
        const latest = await scope(input.sessionId);
        if (
          latest.sourceScope.storeId !== input.expectedStoreId ||
          latest.workspace.id !== input.workspaceId ||
          latest.identity !== source.identity
        )
          throw new AgentError('mcp_registry_credential_scope_changed');
      },
      assertCurrent() {
        if (mcpCanonical(selected()) !== mcpCanonical(target))
          throw new AgentError('mcp_registry_credential_scope_changed');
      },
    });
  };
  const packageConfiguration = createRegistryPackageConfiguration();
  const registryEnvironment = createRegistryPackageEnvironment(
    profile.profileAccessKey,
    options.credentialVault,
  );
  const manageRegistryPackageConfiguration: RegistryPackageConfigurationPort = async (
    input,
    signal,
  ) => {
    const lookup = options.registryPackageConfiguration;
    const write = options.writeRegistryPackageConfiguration;
    if (!lookup || !write) throw new AgentError('mcp_registry_package_config_unavailable');
    const source = await scope(input.sessionId);
    if (source.sourceScope.storeId !== input.expectedStoreId)
      throw new AgentError('store_identity_mismatch');
    const key = [input.workspaceId, input.pluginId, input.serverId] as const;
    const confirmWorkspace = (latest: ReturnType<typeof workspaceScope>) => {
      signal.throwIfAborted();
      if (
        latest.sourceScope.storeId !== input.expectedStoreId ||
        latest.workspace.id !== input.workspaceId ||
        latest.identity !== source.identity
      )
        throw new AgentError('mcp_registry_package_config_scope_changed');
    };
    const assertWorkspace = () =>
      confirmWorkspace(
        workspaceScope(source.host, source.workspace, input.expectedStoreId, input.sessionId),
      );
    assertWorkspace();
    return packageConfiguration.manage(input, {
      workspaceIdentity: source.identity,
      read() {
        assertWorkspace();
        const target = lookup(...key);
        if (!target) throw new AgentError('mcp_registry_package_config_scope_changed');
        return target;
      },
      write(expectedSourceRevision, values) {
        assertWorkspace();
        return write(...key, expectedSourceRevision, values);
      },
      async writeEnvironment(target, values, assertCurrent) {
        const publish = options.publishRegistryPackageEnvironment;
        const environment = target.environment;
        if (!publish || !environment)
          throw new AgentError('mcp_registry_package_config_unavailable');
        const owner = {
          storeId: input.expectedStoreId,
          pluginId: input.pluginId,
          serverId: input.serverId,
          instance: environment.instance,
          content: environment.content,
        };
        return registryEnvironment.write(
          owner,
          environment,
          values,
          async () => {
            confirmWorkspace(await scope(input.sessionId));
            assertCurrent();
          },
          (head) => publish(...key, target.revision, head),
        );
      },
      async confirmSession() {
        confirmWorkspace(await scope(input.sessionId));
      },
      signal,
    });
  };
  const manageRegistryPython: RegistryPythonPort = async (input, signal) => {
    if (!options.registryRuntime || !options.registryPluginPythonRevision)
      throw new AgentError('mcp_registry_python_unavailable');
    const source = await scope(input.sessionId);
    if (source.sourceScope.storeId !== input.expectedStoreId)
      throw new AgentError('store_identity_mismatch');
    if (source.workspace.id !== input.workspaceId)
      throw new AgentError('mcp_registry_python_scope_changed');
    const currentRevision = () =>
      options.registryPluginPythonRevision!(input.workspaceId, input.pluginId, input.serverId);
    const pluginRevision = currentRevision();
    if (!pluginRevision) throw new AgentError('mcp_registry_python_scope_changed');
    const { expectedStoreId, workspaceId, sessionId, pluginId, serverId } = input;
    return options.registryRuntime.manage(
      input,
      { expectedStoreId, workspaceId, sessionId, pluginId, serverId, pluginRevision },
      signal,
      async () => {
        const latest = await scope(sessionId);
        if (
          latest.sourceScope.storeId !== expectedStoreId ||
          latest.workspace.id !== workspaceId ||
          latest.identity !== source.identity ||
          currentRevision() !== pluginRevision
        )
          throw new AgentError('mcp_registry_python_scope_changed');
      },
    );
  };
  function connectionCheck(source: ReturnType<typeof workspaceScope>, entry: SourceEntry) {
    if (!entry.managedPlugin || !entry.binding || !options.pluginConnectionChecks) return;
    const { pluginId } = entry.managedPlugin;
    const app = options.pluginAccountBinding?.(pluginId, entry.server.id);
    if (
      app &&
      (app.sourceRevision !== entry.managedPlugin.revision || app.endpoint !== entry.transport?.url)
    )
      return;
    // Only presentation evidence is shared. Each use still verifies the selected
    // workspace source, and each transport still belongs to its opening execution.
    const slot = app
      ? hash(['bundled-app', source.sourceScope.storeId, entry.server.id])
      : hash([source.workspace.id, entry.server.id]);
    const binding = (revision?: string) =>
      app
        ? hash([app.installation, app.endpoint, revision ?? null])
        : hash(revision ? [entry.binding, revision] : entry.binding);
    const checks = options.pluginConnectionChecks;
    return {
      slot,
      app: !!app,
      read: (revision?: string) => checks.readConnectionCheck(pluginId, slot, binding(revision)),
      record: (status: PluginConnectionCheck, revision?: string) => {
        try {
          checks.recordConnectionCheck(pluginId, slot, binding(revision), status);
        } catch {
          // Source authorization and execution must not depend on presentation evidence.
        }
      },
    };
  }
  // The latest opening owns the result for a local slot; no unbounded attempt history.
  const openingChecks = new Map<string, symbol>();
  // A rejected refresh of an installed app is not an HTTP 401. It must never
  // confer login eligibility on an auto-detected source.
  const rejectedAppGrants = new Map<string, string>();
  // Real 401 observations only. Cold resume reads the owned material and never opens a browser.
  const oauthChallenges = new Map<
    string,
    {
      status: 'login_required' | 'reauth_required';
      resourceMetadataUrl?: string;
      scopes?: readonly string[];
    }
  >();
  const oauthPolicy = (entry: ReturnType<typeof readMcpSources>['entries'][number]) => {
    const policy = sourceAuthPolicy(entry);
    return policy === 'auto' || policy === 'oauth' ? policy : null;
  };
  function oauthTarget(
    source: ReturnType<typeof workspaceScope>,
    entry: ReturnType<typeof readMcpSources>['entries'][number],
    // Explicit account management is a full document transaction. Runtime
    // openings use the same selected-source check as the transport itself.
    authority: McpSourceReadSet | ((signal: AbortSignal) => ReturnType<typeof observe>),
    owner: 'workspace' | 'user' = 'workspace',
  ): McpOAuthTarget & {
    ownedScope: OwnedCredentialScope;
    provider(signal: AbortSignal): ReturnType<typeof createMcpOAuthProvider>;
    usableRevision(signal: AbortSignal): Promise<string | undefined>;
  } {
    const policy = oauthPolicy(entry),
      auth = object(entry.transport?.auth);
    if (!policy || !entry.transport || typeof entry.transport.url !== 'string')
      throw new McpOAuthSessionError('mcp_oauth_not_available');
    const selectedVault = options.credentialVault;
    if (
      ['readOwned', 'writeOwned', 'removeOwned', 'statusOwned'].some(
        (key) => typeof selectedVault[key as keyof McpOAuthVault] !== 'function',
      )
    )
      throw new McpOAuthSessionError('mcp_credential_store_unavailable');
    const vault = selectedVault as McpOAuthVault;
    const plugin = entry.managedPlugin;
    const app = plugin && options.pluginAccountBinding?.(plugin.pluginId, entry.server.id);
    if (
      app &&
      (app.sourceRevision !== plugin?.revision ||
        app.endpoint !== entry.transport.url ||
        app.header)
    )
      throw new McpOAuthSessionError('mcp_oauth_scope_changed');
    const ownedScope: OwnedCredentialScope = Object.freeze(
      app && plugin
        ? pluginOAuthScope(
            profile.profileAccessKey,
            source.sourceScope.storeId,
            plugin.pluginId,
            entry.server.id,
            app,
          )
        : owner === 'user'
          ? userMcpOAuthScope(profile.profileAccessKey, source.sourceScope.storeId, entry)
          : {
              namespace: 'mcp.oauth',
              ownerDigest: hash({
                domain: 'kite-mcp-oauth-owner-v1',
                profile: profile.profileAccessKey,
                originalStoreId: source.sourceScope.storeId,
                workspaceId: source.workspace.id,
                workspaceIdentity: source.identity,
                source: entry.server.source,
                serverId: entry.server.id,
                rawEntryDigest: entry.server.rawEntryDigest,
                transportDigest: entry.server.transportDigest,
                authProfile: auth.profile ?? 'oauth',
              }),
            },
    );
    const assertFresh = (signal: AbortSignal) => {
      signal.throwIfAborted();
      const lexical = resolve(fileURLToPath(new URL(source.workspace.rootUri))),
        stat = lstatSync(lexical),
        root = realpathSync(lexical),
        canonical = lstatSync(root);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        !canonical.isDirectory() ||
        canonical.isSymbolicLink() ||
        stat.dev !== canonical.dev ||
        stat.ino !== canonical.ino ||
        hash({ root, dev: stat.dev, ino: stat.ino }) !== source.identity
      )
        throw new McpOAuthSessionError('mcp_oauth_scope_changed');
      const current = typeof authority === 'function' ? authority(signal) : observe(source),
        actual = current.state.entries.find((value) => value.server.id === entry.server.id);
      if (
        (typeof authority !== 'function' &&
          mcpCanonical(current.capture.readSet) !== mcpCanonical(authority)) ||
        !actual ||
        mcpCanonical(actual.binding) !== mcpCanonical(entry.binding) ||
        oauthPolicy(actual) !== policy ||
        (app &&
          plugin &&
          options.pluginAccountBinding?.(plugin.pluginId, entry.server.id)?.installation !==
            app.installation)
      )
        throw new McpOAuthSessionError('mcp_oauth_scope_changed');
    };
    const provider = (signal: AbortSignal) =>
      createMcpOAuthProvider({
        vault,
        scope: ownedScope,
        redirectUrl: new URL('http://127.0.0.1/oauth/callback'),
        signal,
        assertFresh: () => assertFresh(signal),
        ...(typeof auth.clientId === 'string' ? { clientId: auth.clientId } : {}),
        ...(typeof auth.clientSecretRef === 'string'
          ? { clientSecretRef: auth.clientSecretRef }
          : {}),
        ...(Array.isArray(auth.scopes) && auth.scopes.length
          ? { scopes: auth.scopes as string[] }
          : {}),
        ...(options.oauth?.now ? { now: options.oauth.now } : {}),
      });
    return {
      workspaceId: source.workspace.id,
      ownedScope,
      provider,
      loginAllowed:
        entry.server.enabled &&
        entry.server.admitted &&
        (policy === 'oauth' || oauthChallenges.has(ownedScope.ownerDigest)),
      assertFresh,
      async acquire(signal) {
        assertFresh(signal);
        if (owner === 'user' || app) {
          const release = await acquireUserMcpOAuth(ownedScope, signal);
          try {
            assertFresh(signal);
            return release;
          } catch (error) {
            release();
            throw error;
          }
        }
        const locks = options.oauth?.serialLocks?.();
        if (!locks) throw new McpOAuthSessionError('mcp_oauth_serial_unavailable');
        const release = await locks.acquire(
          { workspaceId: source.workspace.id, key: `mcp.oauth:${ownedScope.ownerDigest}` },
          signal,
        );
        try {
          assertFresh(signal);
          return release;
        } catch (error) {
          release();
          throw error;
        }
      },
      session(signal) {
        const challenge = oauthChallenges.get(ownedScope.ownerDigest);
        return createMcpOAuthSession({
          vault,
          scope: ownedScope,
          serverUrl: String(entry.transport!.url),
          signal,
          onRefreshRejected: app
            ? (revision) => {
                assertFresh(signal);
                rejectedAppGrants.delete(ownedScope.ownerDigest);
                if (rejectedAppGrants.size >= 512)
                  rejectedAppGrants.delete(rejectedAppGrants.keys().next().value!);
                rejectedAppGrants.set(ownedScope.ownerDigest, revision);
              }
            : undefined,
          assertFresh: () => assertFresh(signal),
          openBrowser: options.oauth?.openBrowser ?? openMcpOAuthBrowser,
          ...(Array.isArray(auth.scopes) && auth.scopes.length
            ? { scopes: auth.scopes as string[] }
            : challenge?.scopes
              ? { scopes: challenge.scopes }
              : {}),
          ...(challenge?.resourceMetadataUrl
            ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
            : {}),
          ...(typeof auth.clientId === 'string' ? { clientId: auth.clientId } : {}),
          ...(typeof auth.clientSecretRef === 'string'
            ? { clientSecretRef: auth.clientSecretRef }
            : {}),
          ...(options.oauth?.network ? { network: options.oauth.network } : {}),
          ...(options.oauth?.callbackTimeoutMs
            ? { callbackTimeoutMs: options.oauth.callbackTimeoutMs }
            : {}),
          ...(options.oauth?.now ? { now: options.oauth.now } : {}),
        });
      },
      async usableRevision(signal) {
        assertFresh(signal);
        if ((await vault.statusOwned(ownedScope)) !== 'available') return;
        const current = provider(signal);
        try {
          if (!(await current.hasUsableToken())) return;
          const state = await current.getTokenState();
          assertFresh(signal);
          if (app && rejectedAppGrants.get(ownedScope.ownerDigest) === state.tokenRevision) return;
          return state.tokenRevision ?? undefined;
        } finally {
          current.cancel();
        }
      },
      async status(signal) {
        assertFresh(signal);
        const status = await vault.statusOwned(ownedScope);
        assertFresh(signal);
        let credentialPresent = false;
        if (status === 'available') {
          const current = provider(signal);
          try {
            credentialPresent = (await current.getTokenState()).present;
          } finally {
            current.cancel();
          }
        }
        return { policy, status, credentialPresent };
      },
    };
  }
  const selection = (sourceScope: McpSourceScope, workspacePath: string) =>
    options.selection?.(sourceScope, workspacePath) ?? { present: false, configurations: [] };
  return {
    workspaceScope,
    replacementAdmission,
    scope,
    observe,
    selection,
    options,
    profile,
    programmatic,
    registryCredentials,
    configuration,
    registryCredential,
    connectionCheck,
    openingChecks,
    oauthPolicy,
    oauthTarget,
    broker,
    oauthChallenges,
    rejectedAppGrants,
    registryEnvironment,
    replacements,
    runtime,
    manageRegistryMcpCredential,
    manageRegistryPackageConfiguration,
    manageRegistryPython,
  };
}
