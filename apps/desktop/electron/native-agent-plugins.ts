import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { PluginCatalogueResult, PluginCatalogueScope } from '@kite-ai/agent/mcp';
import { isMcpRegistryCredentialSecrets, managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { ClientError } from '@kite-ai/client';
import { pluginApp } from '@kite-ai/plugins';
import {
  knowledgeBinding,
  memosCredential,
  obsidianCredential,
  obsidianMcpEndpoint,
} from '@kite-ai/plugins/releases';
import {
  type AgentPluginFiles,
  appVersionForRevision,
  availableMcp,
  bundledAppVersions,
  managedPluginSkillId,
  type PluginAuthorizationPort,
  registryHostLaunch,
  registryHostMirrors,
  type registryInspection,
} from '@kite-ai/service/agent-plugins';
import type { McpTrustCheck } from '@kite-ai/service/paired';
import type { NativeMcpSubmission } from '../src/mcp-bridge';
import type {
  NativeInstalledPlugin,
  NativePluginAccountRequest,
  NativePluginDetails,
  NativePluginMcpChange,
  NativePluginMcpOperation,
  NativePluginMcpRequest,
  NativePluginMcpResult,
  NativePluginMcpSubmission,
  NativePluginPythonPreparation,
  NativePluginRequest,
  NativePluginResult,
  NativeRegistryCredentialUpdate,
  NativeRegistryPackageArgumentField,
  NativeRegistryPackageConfiguration,
  NativeRegistryPackageUpdate,
  PluginProgress,
} from '../src/plugin-bridge';
import { GlobalPluginTools } from './global-plugin-tools';
import type { NativeMcpSettings } from './mcp-settings';
import { nativeText } from './native-copy';

type PackageView = Omit<NativePluginDetails, 'mcp'> & {
  mcp: readonly {
    name: string;
    transport: NativePluginDetails['mcp'][number]['transport'];
    endpoint?: string;
    stdio?: { command: string; args: readonly string[] };
    registryCredential?: NativePluginDetails['mcp'][number]['registryCredential'];
    registryPackageArguments?: readonly (
      | { input: NativeRegistryPackageArgumentField }
      | { literal: string }
    )[];
    registryPackageEnvironment?: readonly { name: string; secret: boolean }[];
  }[];
};
export type NativeAgentPluginPackage = {
  source: string;
  revision: string;
  ref?: string | null;
  files?: AgentPluginFiles;
  previewSkill?(name: string): Promise<Uint8Array | undefined>;
  marketplaceEntryId?: string;
  registry?: ReturnType<typeof registryInspection>;
  dispose?(): void | Promise<void>;
};
type Package = NativeAgentPluginPackage;
type UpdateTarget = { pluginId: string; revision: string };
export type StoredPlugin = PackageView & {
  id: string;
  enabled: boolean;
  disabledComponents?: NativeInstalledPlugin['disabledComponents'];
  ref?: string | null;
  marketplaceEntryId?: string;
  rollbackAvailable?: true;
  rollbackRevision?: string;
};
type Registration =
  | { state: 'installed'; plugin: StoredPlugin }
  | { state: 'absent' | 'damaged' | 'unsupported' };
type ReportFiles = (completed: number, total: number) => void;
type RegistryCredentialScope = Pick<
  NativePluginMcpRequest,
  'expectedStoreId' | 'workspaceId' | 'sessionId' | 'pluginId' | 'serverId'
>;
export type NativeRegistryCredentialPort = {
  read(
    scope: RegistryCredentialScope,
  ): Promise<{ observation: string; credentialPresent: boolean }>;
  mutate(
    scope: RegistryCredentialScope,
    observation: string,
    input: NativeRegistryCredentialUpdate,
  ): Promise<{ credentialPresent: boolean }>;
};
type NativePythonStatus = { observation: string; python?: NativePluginPythonPreparation };
type NativePackageStatus = Omit<NativeRegistryPackageConfiguration, 'canWrite' | 'environment'> & {
  observation: string;
  environment?: Omit<NonNullable<NativeRegistryPackageConfiguration['environment']>, 'canWrite'>;
};
type NativeRegistryPackagePort = {
  read(scope: RegistryCredentialScope): Promise<NativePackageStatus>;
  mutate(
    scope: RegistryCredentialScope,
    observation: string,
    input: NativeRegistryPackageUpdate,
  ): Promise<NativePackageStatus>;
};
type NativePythonOperation = { operation: 'prepare' } | { operation: 'cancel'; attemptId: string };
export type NativeRegistryPythonPort = {
  read(scope: RegistryCredentialScope): Promise<NativePythonStatus>;
  mutate(
    scope: RegistryCredentialScope,
    observation: string,
    input: NativePythonOperation,
  ): Promise<NativePythonStatus>;
};
function registrationError(error: unknown): never {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') throw new ClientError('plugin_disk_full');
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    throw new ClientError('plugin_store_write_denied');
  throw error;
}
export type NativeAgentPluginPorts = {
  mcpTls?: (storeId: string, enabled?: boolean) => boolean;
  checkMcpTrust?: McpTrustCheck;
  googleWorkspace?(
    request: import('../src/google-workspace-bridge').NativeGoogleWorkspaceRequest,
    scope: { generation: number; storeId: string },
    assertCurrent: () => void,
  ): Promise<import('../src/google-workspace-bridge').NativeGoogleWorkspaceResult>;
  acquire(repository: string, ref: string | undefined, signal: AbortSignal): Promise<Package>;
  inspect(packed: Package): Omit<PackageView, 'source' | 'revision'>;
  registryCredentials?: NativeRegistryCredentialPort;
  pluginAuthorization?: PluginAuthorizationPort;
  pluginCatalogue?(
    input: PluginCatalogueScope,
    signal: AbortSignal,
  ): Promise<PluginCatalogueResult>;
  registryPackageConfiguration?: NativeRegistryPackagePort;
  registryPython?: NativeRegistryPythonPort;
  store: {
    list(workspaceId?: string): readonly StoredPlugin[];
    pluginAccountBinding?(
      pluginId: string,
      serverId: string,
    ):
      | {
          installation: string;
          obsidianLocal?: true;
          knowledgeApp?: string;
          revision: string;
          header?: NativePluginDetails['mcp'][number]['registryCredential'];
        }
      | undefined;
    appInstallationConnected?(pluginId: string, serverId: string): boolean;
    skillDocument?(pluginId: string, revision: string, name: string): string;
    registration?(source: string, workspaceId?: string): Registration;
    marketplaceRegistration?(entryId: string, workspaceId?: string): Registration;
    setEnabled?(pluginId: string, enabled: boolean): unknown;
    setComponentEnabled?(
      pluginId: string,
      revision: string,
      component: 'mcp' | 'skill',
      name: string,
      enabled: boolean,
    ): unknown;
    rollback?(
      pluginId: string,
      expectedRevision: string,
      beforeCommit: () => Promise<void>,
      targetRevision?: string,
    ): unknown;
    install(packed: Package, workspaceId?: string, progress?: ReportFiles): unknown;
    update?(
      packed: Package,
      pluginId: string,
      priorRevision: string,
      workspaceId?: string,
      progress?: ReportFiles,
      beforeCommit?: () => Promise<void>,
    ): unknown;
    remove(pluginId: string, keepData?: boolean): unknown;
  };
  marketplace?: {
    acquire(entryId: string, signal: AbortSignal, update?: StoredPlugin): Promise<Package>;
  };
  registerSkill?(check: () => void, signal: AbortSignal): Promise<string | undefined>;
};

type Scope = {
  generation: number;
  storeId: string;
  workspaceId?: string;
  selection: number;
  draftSelection?: number;
  sessionId?: string;
};
type Inspection = {
  id: string;
  scope: Scope;
  packed: Package;
  update?: UpdateTarget;
  expiry: number;
};
const freshForMilliseconds = 5 * 60_000;
const mcpRecoveryLimit = 8;
const unresolvedMcp = new Set(['submitting', 'pending', 'outcome_unknown']);
async function discard(packed: Package | undefined) {
  try {
    await packed?.dispose?.();
  } catch {
    /* A retired temporary archive cannot authorize installation. */
  }
}
function equal(left: Scope, right: Scope) {
  return (
    left.generation === right.generation &&
    left.storeId === right.storeId &&
    left.workspaceId === right.workspaceId &&
    left.selection === right.selection &&
    left.draftSelection === right.draftSelection &&
    left.sessionId === right.sessionId
  );
}

function display(view: PackageView, pluginId?: string, entryId?: string): NativePluginDetails {
  const app = pluginApp(entryId);
  return {
    source: view.source,
    revision: view.revision,
    manifest: {
      name: app?.name ?? view.manifest.name,
      version: view.manifest.version,
      description: app?.description ?? view.manifest.description?.slice(0, 4096),
      author: view.manifest.author ? { name: view.manifest.author.name } : undefined,
    },
    skills: view.skills.map(({ name, path, description }) => ({
      ...(pluginId && { skillId: managedPluginSkillId(pluginId, name) }),
      name,
      path,
      description: description.slice(0, 512),
    })),
    mcp: view.mcp.map((component) => {
      const { name, transport, endpoint, registryCredential } = component;
      const available = availableMcp(component);
      return {
        name,
        transport,
        available,
        // Query, fragment and path values are never forwarded to renderer state.
        ...(available && endpoint && !knowledgeBinding(entryId, endpoint).knowledgeApp
          ? { endpoint: new URL(endpoint).origin }
          : {}),
        ...(available && registryCredential ? { registryCredential } : {}),
        ...(available && pluginId ? { serverId: managedPluginMcpServerId(pluginId, name) } : {}),
      };
    }),
    diagnostics: view.diagnostics.map(({ code, component }) => ({ code, component })),
  };
}

function mcpChanges(
  installed: PackageView,
  candidate: readonly PackageView['mcp'][number][],
): readonly NativePluginMcpChange[] {
  const remaining = new Map(
    installed.mcp.filter(availableMcp).map((component) => [component.name, component]),
  );
  const changes: NativePluginMcpChange[] = [];
  for (const component of candidate.filter(availableMcp)) {
    const before = remaining.get(component.name);
    remaining.delete(component.name);
    if (!isDeepStrictEqual(before, component))
      changes.push({
        name: component.name,
        before: before?.transport,
        after: component.transport,
        ...(isDeepStrictEqual(before?.registryCredential, component.registryCredential)
          ? {}
          : { credentialRequirementChanged: true as const }),
      });
  }
  for (const component of remaining.values())
    changes.push({ name: component.name, before: component.transport });
  return changes;
}

const pluginOperation = (actionId: string): NativePluginMcpOperation | undefined => {
  switch (actionId) {
    case 'mcp.source.approve':
      return 'approve';
    case 'mcp.connect':
      return 'connect';
    case 'mcp.auth.login':
      return 'login';
    case 'mcp.auth.clear':
      return 'clear';
    case 'mcp.auth.revoke':
      return 'revoke';
    default:
      return undefined;
  }
};
function submission(
  state: NativeMcpSubmission,
  request: NativePluginMcpRequest,
): NativePluginMcpSubmission | undefined {
  const operation = pluginOperation(state.actionId);
  if (
    !operation ||
    state.association !== 'current' ||
    state.storeId !== request.expectedStoreId ||
    state.sessionId !== request.sessionId ||
    state.workspaceId !== request.workspaceId ||
    state.serverId !== request.serverId
  )
    return undefined;
  return {
    commandId: state.commandId,
    phase: state.phase,
    operation,
    ...(state.phase === 'pending' &&
    state.executionId &&
    (operation === 'login' || operation === 'connect')
      ? { cancellable: true as const }
      : {}),
    ...(operation === 'revoke' &&
    state.phase === 'completed' &&
    state.fact &&
    'authStatus' in state.fact &&
    state.fact.authStatus === 'not_supported'
      ? { revocationUnsupported: true as const }
      : {}),
    ...(state.error ? { error: state.error } : {}),
    ...(state.summary ? { summary: state.summary } : {}),
  };
}

export class NativeAgentPlugins {
  private closed = false;
  private readonly globalTools = new GlobalPluginTools();
  private inspection?: Inspection;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private pending?: AbortController;
  private registrationSource?: string;
  private registrationEntry?: string;
  private skillPending?: AbortController;
  private readonly catalogueReads = new Set<AbortController>();
  private readonly operations = new Set<Promise<NativePluginResult | null>>();
  private readonly retirements = new Set<Promise<void>>();
  private accountSequence = 0;
  private accountObservation?: {
    key: string;
    id: number;
    value: string;
    allowed: Set<NativePluginAccountRequest['operation']>;
  };
  private mcpRead = 0;
  private observedMcp?: {
    scope: Scope;
    revision: string | undefined;
    pluginId: string;
    serverId: string;
    observationId: number;
    allow: ReadonlySet<NativePluginMcpOperation>;
    credentialObservation?: string;
    packageObservation?: string;
    pythonObservation?: string;
  };

  private readonly ports: NativeAgentPluginPorts;
  private readonly current: (workspaceId?: string) => Scope | undefined;
  private readonly activeWork?: () => Promise<boolean>;

  constructor(
    ports: NativeAgentPluginPorts,
    current: (workspaceId?: string) => Scope | undefined,
    activeWork?: () => Promise<boolean>,
  ) {
    this.ports = ports;
    this.current = current;
    this.activeWork = activeWork;
  }

  mcpTls(generation: number, storeId: string, enabled?: boolean) {
    const current = this.current();
    if (
      this.closed ||
      !this.ports.mcpTls ||
      current?.generation !== generation ||
      current.storeId !== storeId
    )
      throw new ClientError('mcp_scope_mismatch');
    return {
      kind: 'settings.general.mcpTls' as const,
      storeId,
      enabled: this.ports.mcpTls(storeId, enabled),
    };
  }
  private takeInspection() {
    const prior = this.inspection;
    this.inspection = undefined;
    clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    return prior;
  }

  private retireInspection() {
    this.discard(this.takeInspection()?.packed);
  }

  private discard(packed?: Package) {
    if (!packed) return;
    const pending = discard(packed);
    this.retirements.add(pending);
    void pending.then(() => this.retirements.delete(pending));
  }

  release() {
    this.retireInspection();
    this.pending?.abort();
    this.pending = undefined;
    this.skillPending?.abort();
    for (const read of this.catalogueReads) read.abort();
    this.mcpRead++;
    this.observedMcp = undefined;
    this.accountSequence++;
    this.accountObservation = undefined;
  }

  async close() {
    this.closed = true;
    this.globalTools.reset();
    this.release();
    await Promise.allSettled(this.operations);
    await Promise.allSettled(this.retirements);
  }

  // Summaries never consume or replace the one-use observation held by a detail panel.
  private async accountSummary(
    plugin: NativeInstalledPlugin,
    expectedStoreId: string,
  ): Promise<
    | (Pick<NativeInstalledPlugin, 'account'> &
        Partial<Pick<NativeInstalledPlugin, 'mcp' | 'installationComplete'>>)
    | undefined
  > {
    const port = this.ports.pluginAuthorization;
    const server = plugin.mcp[0];
    if (
      !port ||
      !pluginApp(plugin.marketplaceEntryId) ||
      !plugin.enabled ||
      !server?.available ||
      !server.serverId ||
      plugin.disabledComponents?.mcp?.includes(server.name)
    )
      return;
    const { pluginId, revision } = plugin;
    const { serverId } = server;
    try {
      const binding = this.ports.store.pluginAccountBinding?.(pluginId, serverId);
      if (!binding || binding.revision !== revision) return { account: 'unavailable' };
      const result = await port({
        expectedStoreId,
        pluginId,
        serverId,
        revision,
        installation: binding.installation,
        operation: 'status',
      });
      if (
        result.kind !== 'status' ||
        this.ports.store.pluginAccountBinding?.(pluginId, serverId)?.installation !==
          binding.installation
      )
        return { account: 'unavailable' };
      if (result.anonymousReady && !result.submission) {
        return {
          account: 'authorized',
          installationComplete: true,
          mcp: plugin.mcp.map((item) =>
            item.serverId === serverId ? { ...item, ready: true } : item,
          ),
        };
      }
      return {
        account:
          result.submission?.phase === 'pending'
            ? 'pending'
            : result.submission?.phase === 'outcome_unknown'
              ? 'unavailable'
              : !result.credentialPresent
                ? 'missing'
                : result.requiresLogin
                  ? 'reauth'
                  : 'authorized',
      };
    } catch {
      return { account: 'unavailable' };
    }
  }

  private async account(request: NativePluginAccountRequest): Promise<NativePluginResult> {
    const port = this.ports.pluginAuthorization;
    if (!port) throw new ClientError('native_host_operation_unavailable');
    const { generation, expectedStoreId, pluginId, serverId, revision, operation } = request;
    const check = () => {
      const current = this.current();
      if (!current || current.generation !== generation || current.storeId !== expectedStoreId)
        throw new ClientError('plugin_mcp_scope_changed');
      const binding = this.ports.store.pluginAccountBinding?.(pluginId, serverId);
      if (!binding || binding.revision !== revision)
        throw new ClientError('plugin_mcp_source_unavailable');
      return binding;
    };
    const { installation, header } = check();
    const scope = { expectedStoreId, pluginId, serverId, revision, installation };
    const checkInstallation = () => {
      if (this.closed || check().installation !== installation)
        throw new ClientError('plugin_mcp_scope_changed');
    };
    if (request.operation === 'cancelConnection') {
      const reply = await port({
        ...scope,
        operation: 'cancelConnection',
        attemptId: request.attemptId,
      });
      if (reply.kind !== 'connectionCancelled') throw new ClientError('plugin_mcp_scope_changed');
      return { kind: 'settings.plugins.connectionCancelled' };
    }
    const discover = () => this.globalTools.read(port, scope, checkInstallation);
    if (request.operation === 'tools') {
      const result = await discover();
      checkInstallation();
      return {
        kind: 'settings.plugins.mcp.tools',
        serverId,
        revision,
        snapshot: result.snapshot,
        protocol: result.protocol,
        ...(result.credentialRefreshed && { credentialRefreshed: true }),
        supportsSkills: false,
        tools: result.tools,
        total: result.tools.length,
        next: null,
      };
    }
    const key = JSON.stringify([
      generation,
      expectedStoreId,
      pluginId,
      serverId,
      revision,
      installation,
    ]);
    const send = async () => {
      if ('commandId' in request)
        return port({ ...scope, operation: request.operation, commandId: request.commandId });
      if (request.operation === 'status') {
        this.accountObservation = undefined;
        return port({ ...scope, operation: 'status' });
      }
      const previous = this.accountObservation;
      if (
        !previous ||
        key !== previous.key ||
        previous.id !== request.observationId ||
        !previous.allowed.has(operation)
      )
        throw new ClientError('plugin_mcp_observation_changed');
      if (request.operation === 'save' && this.ports.checkMcpTrust) {
        const binding = check();
        const kind = binding.obsidianLocal
          ? 'obsidian'
          : binding.knowledgeApp === 'memos'
            ? 'memos'
            : undefined;
        if (kind) {
          const saved = (kind === 'obsidian' ? obsidianCredential : memosCredential)(
            request.secret,
          );
          if (!saved) throw new ClientError('mcp_registry_credential_scope_changed');
          if (!saved.certificate) {
            const endpoint = saved.endpoint === 'auto' ? obsidianMcpEndpoint : saved.endpoint;
            const verify = () => {
              checkInstallation();
              if (this.accountObservation !== previous || this.accountSequence !== sequence)
                throw new ClientError('plugin_mcp_observation_changed');
            };
            await this.ports.checkMcpTrust(
              {
                storeId: expectedStoreId,
                serverId,
                kind,
                endpoint,
                automatic: saved.endpoint === 'auto',
              },
              verify,
            );
            verify();
          }
        }
      }
      this.accountObservation = undefined;
      this.globalTools.invalidate(serverId);
      const observation = previous.value;
      return request.operation === 'save'
        ? port({
            ...scope,
            operation: 'save',
            observation,
            secret: request.secret,
            ...(request.attemptId && { attemptId: request.attemptId }),
          })
        : port({ ...scope, operation: request.operation, observation });
    };
    const sequence = ++this.accountSequence;
    const result = await send();
    if (check().installation !== installation) throw new ClientError('plugin_mcp_scope_changed');
    if (result.kind === 'submission') {
      if (
        operation === 'status' ||
        operation === 'save' ||
        ('commandId' in request
          ? result.submission.commandId !== request.commandId
          : result.submission.operation !== operation)
      )
        throw new ClientError('plugin_mcp_submission_unavailable');
      return { kind: 'settings.plugins.mcp.submission', submission: result.submission };
    }
    if (result.kind !== 'status' || sequence !== this.accountSequence)
      throw new ClientError('plugin_mcp_observation_changed');
    const allowed = new Set<NativePluginAccountRequest['operation']>();
    if (!result.submission || !unresolvedMcp.has(result.submission.phase)) {
      if (header) allowed.add('save');
      else if (result.requiresLogin) allowed.add('login');
      if (result.credentialPresent) {
        allowed.add('clear');
        if (!header) allowed.add('revoke');
      }
    }
    this.accountObservation = { id: sequence, key, value: result.observation, allowed };
    return {
      kind: 'settings.plugins.account',
      serverId,
      observationId: sequence,
      ...(result.anonymousReady && { anonymousReady: true as const }),
      credentialPresent: result.credentialPresent,
      requiresLogin: result.requiresLogin,
      ...(result.submission && { submission: result.submission }),
    };
  }

  async invokeMcp(
    request: NativePluginMcpRequest,
    mcp: Pick<
      NativeMcpSettings,
      'read' | 'sources' | 'auth' | 'submit' | 'lookup' | 'submissions'
    > &
      Partial<Pick<NativeMcpSettings, 'cancel'>>,
  ): Promise<NativePluginMcpResult> {
    const credentials = this.ports.registryCredentials;
    const packageConfiguration = this.ports.registryPackageConfiguration;
    const runtime = this.ports.registryPython;
    const original = this.current(request.workspaceId);
    if (!original || original.generation !== request.generation)
      throw new ClientError('native_generation_changed');
    if (original.storeId !== request.expectedStoreId)
      throw new ClientError('store_identity_mismatch');
    if (
      original.workspaceId !== request.workspaceId ||
      original.sessionId !== request.sessionId ||
      original.draftSelection !== undefined
    )
      throw new ClientError('plugin_mcp_session_unavailable');
    let boundRevision: string | undefined;
    let application = false;
    const check = () => {
      const current = this.current(request.workspaceId);
      if (!current || !equal(original, current))
        throw new ClientError('plugin_mcp_session_unavailable');
      const plugin = this.ports.store
        .list(request.workspaceId)
        .find((candidate) => candidate.id === request.pluginId && candidate.enabled);
      const component = plugin?.mcp.find(
        (part) =>
          availableMcp(part) &&
          !plugin.disabledComponents?.mcp?.includes(part.name) &&
          managedPluginMcpServerId(plugin.id, part.name) === request.serverId,
      );
      if (!plugin || !component || (boundRevision && boundRevision !== plugin.revision))
        throw new ClientError('plugin_mcp_source_unavailable');
      boundRevision = plugin.revision;
      application = !!pluginApp(plugin.marketplaceEntryId);
      return component;
    };
    const initial = check();
    const credentialScope = {
      expectedStoreId: request.expectedStoreId,
      workspaceId: request.workspaceId,
      sessionId: request.sessionId,
      pluginId: request.pluginId,
      serverId: request.serverId,
    };
    if (
      request.method === 'settings.plugins.mcp.tools' ||
      request.method === 'settings.plugins.mcp.skills' ||
      request.method === 'settings.plugins.mcp.skill'
    ) {
      const { serverId, revision, snapshot } = request;
      if (
        !this.ports.pluginCatalogue ||
        boundRevision !== revision ||
        this.catalogueReads.size >= 8
      )
        throw new ClientError('plugin_mcp_source_unavailable');
      const query: PluginCatalogueScope['query'] =
        request.method === 'settings.plugins.mcp.tools'
          ? { operation: 'tools', ...(snapshot && { snapshot, start: request.start }) }
          : request.method === 'settings.plugins.mcp.skills'
            ? { operation: 'skills', snapshot: request.snapshot }
            : { operation: 'skill', snapshot: request.snapshot, skillId: request.skillId };
      const reader = new AbortController();
      this.catalogueReads.add(reader);
      try {
        const result = await this.ports
          .pluginCatalogue({ ...credentialScope, query }, reader.signal)
          .catch((error: unknown) => {
            // No first page yet. Let the detail use its authorized account path.
            if (
              !application ||
              query.operation !== 'tools' ||
              snapshot !== undefined ||
              !(error instanceof Error) ||
              error.message !== 'mcp_plugin_catalogue_unavailable'
            )
              throw error;
            return {
              kind: 'tools' as const,
              snapshot: null,
              tools: [],
              total: 0,
              next: null,
              supportsSkills: false as const,
            };
          });
        reader.signal.throwIfAborted();
        check();
        if (
          result.kind !== query.operation ||
          (snapshot !== undefined && result.snapshot !== snapshot) ||
          (result.kind === 'skill' &&
            query.operation === 'skill' &&
            result.skillId !== query.skillId)
        )
          throw new ClientError('plugin_mcp_scope_changed');
        switch (result.kind) {
          case 'tools':
            return { ...result, kind: 'settings.plugins.mcp.tools', serverId, revision };
          case 'skills':
            return { ...result, kind: 'settings.plugins.mcp.skills', serverId, revision };
          case 'skill':
            return { ...result, kind: 'settings.plugins.mcp.skill', serverId, revision };
        }
      } finally {
        this.catalogueReads.delete(reader);
      }
    }
    if (request.method === 'settings.plugins.mcp.packageConfiguration') {
      const observed = this.observedMcp;
      if (
        (!initial.registryPackageArguments && !initial.registryPackageEnvironment) ||
        !packageConfiguration ||
        !observed?.packageObservation ||
        !equal(original, observed.scope) ||
        request.observationId !== observed.observationId ||
        request.pluginId !== observed.pluginId ||
        request.serverId !== observed.serverId
      )
        throw new ClientError('plugin_mcp_observation_changed');
      this.observedMcp = undefined;
      this.mcpRead++;
      const operation = (async (): Promise<NativePluginMcpResult> => {
        const result = await packageConfiguration.mutate(
          credentialScope,
          observed.packageObservation!,
          request.operation === 'save' || request.operation === 'saveEnvironment'
            ? { operation: request.operation, values: request.values }
            : { operation: request.operation },
        );
        check();
        return {
          kind: 'settings.plugins.mcp.packageConfiguration',
          configured:
            request.operation === 'saveEnvironment' || request.operation === 'clearEnvironment'
              ? result.environment?.configured === true
              : result.configured,
        };
      })();
      this.operations.add(operation);
      const finish = () => this.operations.delete(operation);
      void operation.then(finish, finish);
      return operation;
    }
    if (request.method === 'settings.plugins.mcp.python') {
      const observed = this.observedMcp;
      const preparation = observed?.pythonObservation;
      if (
        initial.stdio?.command !== 'uvx' ||
        !runtime ||
        !observed ||
        !preparation ||
        !equal(original, observed.scope) ||
        request.observationId !== observed.observationId ||
        request.pluginId !== observed.pluginId ||
        request.serverId !== observed.serverId
      )
        throw new ClientError('plugin_mcp_observation_changed');
      this.observedMcp = undefined;
      this.mcpRead++;
      const operation = (async (): Promise<NativePluginMcpResult> => {
        const result = await runtime.mutate(
          credentialScope,
          preparation,
          request.operation === 'prepare'
            ? { operation: 'prepare' }
            : { operation: 'cancel', attemptId: request.attemptId },
        );
        check();
        if (!result.python) throw new ClientError('mcp_registry_python_unavailable');
        return {
          kind: 'settings.plugins.mcp.python',
          serverId: request.serverId,
          python: result.python,
        };
      })();
      this.operations.add(operation);
      const finish = () => this.operations.delete(operation);
      void operation.then(finish, finish);
      return operation;
    }
    if (request.method === 'settings.plugins.mcp.credential') {
      const observed = this.observedMcp;
      const declared = initial.registryCredential;
      if (
        !declared ||
        !credentials ||
        !observed?.credentialObservation ||
        observed.revision !== boundRevision ||
        !equal(original, observed.scope) ||
        request.observationId !== observed.observationId ||
        request.pluginId !== observed.pluginId ||
        request.serverId !== observed.serverId
      )
        throw new ClientError('plugin_mcp_observation_changed');
      let update: NativeRegistryCredentialUpdate = { operation: 'clear' };
      if (request.operation === 'save') {
        if (typeof declared === 'string') {
          if (typeof request.secret !== 'string') throw new ClientError('invalid_request');
          update = { operation: 'save', secret: request.secret };
        } else {
          const { secrets } = request;
          if (
            !isMcpRegistryCredentialSecrets(secrets) ||
            Object.keys(secrets).length !== declared.length ||
            !declared.every((header) => Object.hasOwn(secrets, header))
          )
            throw new ClientError('invalid_request');
          update = { operation: 'save', secrets };
        }
      }
      this.observedMcp = undefined;
      this.mcpRead++;
      const mutate = async (): Promise<NativePluginMcpResult> => {
        const result = await credentials.mutate(
          credentialScope,
          observed.credentialObservation!,
          update,
        );
        check();
        return {
          kind: 'settings.plugins.mcp.credential',
          credentialPresent: result.credentialPresent,
        };
      };
      const operation = mutate();
      this.operations.add(operation);
      const finish = () => this.operations.delete(operation);
      void operation.then(finish, finish);
      return operation;
    }
    if (request.method === 'settings.plugins.mcp.submit') {
      const observed = this.observedMcp;
      if (
        !observed ||
        !equal(original, observed.scope) ||
        request.observationId !== observed.observationId ||
        request.pluginId !== observed.pluginId ||
        request.serverId !== observed.serverId ||
        observed.revision !== boundRevision ||
        !observed.allow.has(request.operation) ||
        ((request.operation === 'clear' || request.operation === 'revoke') &&
          (!application || initial.registryCredential))
      )
        throw new ClientError('plugin_mcp_observation_changed');
      const value = submission(
        await mcp.submit(
          request.observationId,
          { kind: request.operation, serverId: request.serverId },
          check,
        ),
        request,
      );
      if (!value) throw new ClientError('plugin_mcp_source_unavailable');
      return { kind: 'settings.plugins.mcp.submission', submission: value };
    }
    if (request.method === 'settings.plugins.mcp.cancel') {
      const pending = mcp.submissions.find((row) => row.commandId === request.commandId);
      const originalSubmission = pending && submission(pending, request);
      if (
        !mcp.cancel ||
        !pending ||
        !originalSubmission?.cancellable ||
        (!application &&
          (originalSubmission.operation !== 'login' || initial.transport !== 'streamable-http'))
      )
        throw new ClientError('plugin_mcp_submission_unavailable');
      const value = submission(await mcp.cancel(request.commandId), request);
      check();
      if (
        !value ||
        value.commandId !== pending.commandId ||
        value.operation !== pluginOperation(pending.actionId)
      )
        throw new ClientError('plugin_mcp_submission_unavailable');
      return { kind: 'settings.plugins.mcp.submission', submission: value };
    }
    if (request.method === 'settings.plugins.mcp.lookup') {
      if (
        !mcp.submissions.some(
          (row) => row.commandId === request.commandId && submission(row, request),
        )
      )
        throw new ClientError('plugin_mcp_submission_unavailable');
      const value = submission(await mcp.lookup(request.commandId), request);
      check();
      if (!value) throw new ClientError('plugin_mcp_submission_unavailable');
      return { kind: 'settings.plugins.mcp.submission', submission: value };
    }
    const reading = ++this.mcpRead;
    this.observedMcp = undefined;
    // The native journal keeps an original whose effect is unconfirmed locked
    // across settings windows and process restart. Reconcile only existing
    // managed connector receipts in this verified Session before reading a new
    // source. Disabled packages still identify historical receipts, never
    // current authority. An absent proof is not a reason to clear or resend.
    const installedServers = new Set(
      this.ports.store
        .list(request.workspaceId)
        .flatMap((plugin) =>
          plugin.mcp.flatMap((part) =>
            availableMcp(part) ? [managedPluginMcpServerId(plugin.id, part.name)] : [],
          ),
        ),
    );
    const recover = mcp.submissions
      .filter(
        (row) =>
          row.association === 'current' &&
          row.storeId === request.expectedStoreId &&
          row.sessionId === request.sessionId &&
          row.workspaceId === request.workspaceId &&
          !!row.serverId &&
          installedServers.has(row.serverId) &&
          !!pluginOperation(row.actionId) &&
          unresolvedMcp.has(row.phase),
      )
      .slice(-mcpRecoveryLimit)
      .reverse();
    for (const { commandId } of recover) {
      if (reading !== this.mcpRead) throw new ClientError('plugin_mcp_observation_changed');
      await mcp.lookup(commandId).catch(() => {
        // The existing native owner, not this projection, decides terminality.
      });
      check();
    }
    if (reading !== this.mcpRead) throw new ClientError('plugin_mcp_observation_changed');
    const facts = await mcp.read();
    check();
    if (
      facts.storeId !== request.expectedStoreId ||
      facts.sessionId !== request.sessionId ||
      facts.workspaceId !== request.workspaceId
    )
      throw new ClientError('plugin_mcp_session_unavailable');
    const observedId = facts.observationId;
    let source = facts.sources.find((entry) => entry.id === request.serverId);
    let after = facts.nextAfterId;
    while (!source && after) {
      const page = await mcp.sources(observedId, after);
      check();
      source = page.sources.find((entry) => entry.id === request.serverId);
      after = page.nextAfterId;
    }
    const component = check();
    const local = component.transport === 'stdio';
    if (
      (!source && !local) ||
      (source &&
        (source.source.kind !== 'workspace' || source.transport !== (local ? 'stdio' : 'http')))
    )
      throw new ClientError('plugin_mcp_source_unavailable');
    const auth =
      source?.admitted && source.transport === 'http' && !component.registryCredential
        ? await mcp.auth(observedId, request.serverId).catch(() => undefined)
        : undefined;
    const registryStatus =
      component.registryCredential && facts.canWrite
        ? await credentials?.read(credentialScope).catch(() => undefined)
        : undefined;
    const argumentFields = component.registryPackageArguments?.flatMap((argument) =>
      'input' in argument ? [argument.input] : [],
    );
    const environmentFields = component.registryPackageEnvironment;
    const argumentPreview =
      component.registryPackageArguments?.map((argument) => {
        if ('literal' in argument) return argument.literal;
        const { name, valueHint } = argument.input;
        return name
          ? `${name}=<${nativeText('argument')}>`
          : `<${valueHint ?? nativeText('argument')}>`;
      }) ?? [];
    const packageStatus =
      (argumentFields || environmentFields) && facts.canWrite
        ? await packageConfiguration?.read(credentialScope).catch(() => undefined)
        : undefined;
    const pythonStatus =
      component.stdio?.command === 'uvx' && facts.canWrite
        ? await runtime?.read(credentialScope).catch(() => undefined)
        : undefined;
    check();
    if (reading !== this.mcpRead) throw new ClientError('plugin_mcp_observation_changed');
    const server = facts.servers.find((candidate) => candidate.id === request.serverId);
    const packageReady =
      (!argumentFields || packageStatus?.configured === true) &&
      (!environmentFields || packageStatus?.environment?.configured === true);
    const reason = !packageReady
      ? !packageStatus && facts.canWrite
        ? 'mcp_registry_package_config_unavailable'
        : 'mcp_registry_package_config_required'
      : source
        ? (source.reason ?? server?.reason ?? undefined)
        : 'plugin_mcp_stdio_unavailable';
    const canConnect =
      !!source &&
      facts.canWrite &&
      !!server?.admitted &&
      server.available &&
      packageReady &&
      (!pythonStatus?.python || pythonStatus.python.status === 'ready') &&
      (!component.registryCredential || registryStatus?.credentialPresent === true);
    const loginAllowed = facts.canWrite && auth?.status.loginAllowed === true;
    const allow = new Set<NativePluginMcpOperation>();
    if (
      facts.canWrite &&
      (reason === 'mcp_project_approval_pending' || reason === 'mcp_project_approval_rejected')
    )
      allow.add('approve');
    if (canConnect) allow.add('connect');
    if (loginAllowed) allow.add('login');
    const canClearAuthorization =
      application &&
      facts.canWrite &&
      auth?.status.status === 'available' &&
      auth.status.credentialPresent;
    if (canClearAuthorization) {
      allow.add('clear');
      allow.add('revoke');
    }
    this.observedMcp = {
      scope: original,
      revision: boundRevision,
      pluginId: request.pluginId,
      serverId: request.serverId,
      observationId: observedId,
      allow,
      ...(registryStatus ? { credentialObservation: registryStatus.observation } : {}),
      ...(packageStatus ? { packageObservation: packageStatus.observation } : {}),
      ...(pythonStatus?.python ? { pythonObservation: pythonStatus.observation } : {}),
    };
    return {
      kind: 'settings.plugins.mcp',
      serverId: request.serverId,
      observationId: observedId,
      admitted: source?.admitted === true,
      canWrite: facts.canWrite,
      canConnect,
      loginAllowed,
      ...(canClearAuthorization ? { canClearAuthorization: true } : {}),
      credentialPresent: component.registryCredential
        ? registryStatus?.credentialPresent === true
        : auth?.status.credentialPresent === true,
      ...(component.registryCredential
        ? {
            registryCredential: {
              header: component.registryCredential,
              canWrite: !!registryStatus,
            },
          }
        : {}),
      ...(argumentFields || environmentFields
        ? {
            packageConfiguration: {
              fields: argumentFields ?? [],
              configured: !argumentFields || packageStatus?.configured === true,
              values: packageStatus?.values ?? {},
              canWrite: !!packageStatus,
              ...(environmentFields
                ? {
                    environment: {
                      fields: environmentFields,
                      configured: packageStatus?.environment?.configured === true,
                      canWrite: !!packageStatus?.environment,
                    },
                  }
                : {}),
            },
          }
        : {}),
      reason,
      ...(pythonStatus?.python ? { python: pythonStatus.python } : {}),
      ...(component.stdio
        ? {
            launch: JSON.stringify([
              component.stdio.command,
              ...component.stdio.args,
              ...argumentPreview,
            ]).slice(0, 512),
          }
        : {}),
      submissions: mcp.submissions
        .flatMap((row) => {
          const value = submission(row, request);
          return value ? [value] : [];
        })
        .slice(-24),
    };
  }

  async invokeGoogleWorkspace(
    request: import('../src/google-workspace-bridge').NativeGoogleWorkspaceRequest,
  ) {
    const scope = this.current();
    if (!scope || scope.generation !== request.generation || !this.ports.googleWorkspace)
      throw new ClientError('google_workspace_scope_changed');
    const assertCurrent = () => {
      const current = this.current();
      if (!current || current.generation !== scope.generation || current.storeId !== scope.storeId)
        throw new ClientError('google_workspace_scope_changed');
    };
    const result = await this.ports.googleWorkspace(request, scope, assertCurrent);
    assertCurrent();
    return result;
  }

  invoke(
    request: NativePluginRequest,
    observe?: (value: PluginProgress) => void,
    options?: { includeAccounts: true },
  ): Promise<NativePluginResult | null> {
    const operation = this.run(request, observe).then(async (result) => {
      if (
        !options?.includeAccounts ||
        result?.kind !== 'settings.plugins.list' ||
        !this.ports.pluginAuthorization
      )
        return result;
      const plugins = await Promise.all(
        result.plugins.map(async (plugin) => {
          const account = await this.accountSummary(plugin, request.expectedStoreId);
          return account ? { ...plugin, ...account } : plugin;
        }),
      );
      const current = this.current();
      if (current?.generation !== request.generation || current.storeId !== request.expectedStoreId)
        throw new ClientError('plugin_mcp_scope_changed');
      return { ...result, plugins };
    });
    if (
      request.method === 'settings.plugins.publicTools' ||
      request.method === 'settings.plugins.account' ||
      request.method.startsWith('settings.plugins.marketplace.') ||
      request.method === 'settings.plugins.setEnabled' ||
      request.method === 'settings.plugins.setComponentEnabled' ||
      request.method === 'settings.plugins.rollback' ||
      request.method === 'settings.plugins.inspect' ||
      request.method === 'settings.plugins.checkUpdate' ||
      request.method === 'settings.plugins.install' ||
      request.method === 'settings.plugins.update' ||
      request.method === 'settings.plugins.remove'
    ) {
      this.operations.add(operation);
      const finish = () => this.operations.delete(operation);
      void operation.then(finish, finish);
    }
    return operation;
  }

  private async run(
    request: NativePluginRequest,
    observe?: (value: PluginProgress) => void,
  ): Promise<NativePluginResult | null> {
    if (request.method === 'settings.plugins.publicTools') {
      const { entryId, expectedStoreId, generation } = request;
      const port = this.ports.pluginAuthorization;
      const check = () => {
        const current = this.current();
        if (
          current?.generation !== generation ||
          current.storeId !== expectedStoreId ||
          !pluginApp(entryId)
        )
          throw new ClientError('plugin_mcp_scope_changed');
      };
      check();
      if (!port || this.catalogueReads.size >= 8)
        throw new ClientError('mcp_plugin_catalogue_unavailable');
      const reader = new AbortController();
      this.catalogueReads.add(reader);
      try {
        const result = await port(
          { operation: 'publicTools', entryId, expectedStoreId },
          reader.signal,
        );
        reader.signal.throwIfAborted();
        check();
        if (result.kind !== 'tools' && result.kind !== 'authorizationRequired')
          throw new ClientError('plugin_mcp_scope_changed');
        const tools = result.kind === 'tools' ? result.tools : [];
        return {
          kind: 'settings.plugins.mcp.tools',
          serverId: entryId,
          revision: bundledAppVersions[entryId]!,
          snapshot: result.kind === 'tools' ? result.snapshot : null,
          supportsSkills: false,
          tools,
          total: tools.length,
          next: null,
        };
      } finally {
        this.catalogueReads.delete(reader);
      }
    }
    if (request.method === 'settings.plugins.account') return this.account(request);
    const scope = this.current(request.workspaceId);
    if (!scope || scope.generation !== request.generation)
      throw new ClientError('native_generation_changed');
    if (scope.storeId !== request.expectedStoreId) throw new ClientError('store_identity_mismatch');
    if (scope.workspaceId !== request.workspaceId)
      throw new ClientError('plugin_workspace_scope_changed');
    if (request.method === 'settings.plugins.close') {
      this.release();
      return null;
    }
    const current = () => {
      const latest = this.current(request.workspaceId);
      if (!latest || !equal(scope, latest)) throw new ClientError('plugin_workspace_scope_changed');
    };
    const beforeCommit = async () => {
      if (await this.activeWork?.()) throw new ClientError('plugin_update_active_work');
      current();
    };
    const beforeMarketplaceCommit =
      (target: UpdateTarget, entryId: string, rollbackRevision?: string) => async () => {
        current();
        const installed = this.ports.store
          .list(scope.workspaceId)
          .find(({ id }) => id === target.pluginId);
        if (
          !installed ||
          installed.revision !== target.revision ||
          installed.marketplaceEntryId !== entryId ||
          (rollbackRevision !== undefined && installed.rollbackRevision !== rollbackRevision)
        )
          throw new ClientError('plugin_update_changed');
      };
    const report = (progress: PluginProgress) => {
      try {
        observe?.(progress);
      } catch {
        /* Progress is presentation only. */
      }
    };
    const reportFiles: ReportFiles | undefined = observe
      ? (completed, total) => report({ phase: 'register', completed, total })
      : undefined;
    const registration = (source: string): Registration => {
      if (this.ports.store.registration)
        return this.ports.store.registration(source, scope.workspaceId);
      const plugin = this.ports.store
        .list(scope.workspaceId)
        .find((item) => item.source.toLowerCase() === source.toLowerCase());
      return plugin ? { state: 'installed', plugin } : { state: 'absent' };
    };
    const marketplace = this.ports.marketplace;
    if (
      request.method === 'settings.plugins.registration' ||
      request.method === 'settings.plugins.marketplace.registration'
    ) {
      const kind = 'settings.plugins.registration' as const;
      const busy =
        request.method === 'settings.plugins.registration'
          ? this.registrationSource === request.repository.toLowerCase()
          : this.registrationEntry === request.entryId;
      if (busy) return { kind, state: 'pending' };
      const fact =
        request.method === 'settings.plugins.registration'
          ? registration(request.repository)
          : this.ports.store.marketplaceRegistration?.(request.entryId, scope.workspaceId);
      if (!fact) throw new ClientError('native_host_operation_unavailable');
      if (fact.state === 'installed')
        return { kind, state: 'installed', plugin: this.displayInstalled(fact.plugin) };
      return { kind, state: fact.state };
    }
    if (request.method === 'settings.plugins.skill.preview') {
      const { inspectionId, revision, name } = request;
      const selected = this.inspection;
      if (
        !selected ||
        selected.id !== inspectionId ||
        selected.packed.revision !== revision ||
        !equal(scope, selected.scope) ||
        selected.expiry < Date.now()
      )
        throw new ClientError('plugin_inspection_expired');
      const { packed } = selected;
      const skill = this.ports.inspect(packed).skills.find((item) => item.name === name);
      if (!skill || skill.path !== `skills/${name}/SKILL.md`)
        throw new ClientError('plugin_skill_unavailable');
      const bytes = packed.previewSkill
        ? await packed.previewSkill(name)
        : packed.files?.get(skill.path);
      current();
      if (this.inspection !== selected || selected.expiry < Date.now())
        throw new ClientError('plugin_inspection_expired');
      if (!bytes || bytes.byteLength > 1024 * 1024)
        throw new ClientError('plugin_skill_unavailable');
      const body = new TextDecoder('utf-8', { fatal: true })
        .decode(bytes)
        .replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u, '')
        .trim();
      return { kind: 'settings.plugins.skill.preview', inspectionId, revision, name, body };
    }
    if (request.method === 'settings.plugins.skill.document') {
      const { pluginId, revision, name } = request;
      const body = this.ports.store.skillDocument?.(pluginId, revision, name);
      if (body === undefined) throw new ClientError('plugin_skill_unavailable');
      current();
      return { kind: 'settings.plugins.skill.document', pluginId, revision, name, body };
    }
    if (request.method === 'settings.plugins.skill.register') {
      if (!this.ports.registerSkill) throw new ClientError('native_host_operation_unavailable');
      if (this.skillPending) throw new ClientError('custom_skill_registration_busy');
      const abort = new AbortController();
      this.skillPending = abort;
      try {
        const name = await this.ports.registerSkill(current, abort.signal);
        if (name === undefined) {
          current();
          abort.signal.throwIfAborted();
        }
        return { kind: 'settings.plugins.skill.registered', ...(name ? { name } : {}) };
      } finally {
        this.skillPending = undefined;
      }
    }
    if (
      request.method === 'settings.plugins.inspect' ||
      request.method === 'settings.plugins.marketplace.inspect' ||
      request.method === 'settings.plugins.checkUpdate'
    ) {
      if (this.registrationSource) throw new ClientError('plugin_install_pending');
      const installed =
        request.method === 'settings.plugins.checkUpdate'
          ? this.ports.store.list(scope.workspaceId).find(({ id }) => id === request.pluginId)
          : undefined;
      if (request.method === 'settings.plugins.checkUpdate' && !installed)
        throw new ClientError('plugin_not_installed');
      const entryId =
        request.method === 'settings.plugins.marketplace.inspect'
          ? request.entryId
          : installed?.marketplaceEntryId;
      const repository =
        request.method === 'settings.plugins.inspect' ? request.repository : installed?.source;
      // Undefined on older records is not evidence they were tracking the default branch.
      const selectedRef =
        request.method === 'settings.plugins.inspect'
          ? request.ref?.trim() || null
          : installed?.ref;
      const ref = selectedRef === undefined ? installed?.revision : (selectedRef ?? undefined);
      this.pending?.abort();
      this.retireInspection();
      const abort = new AbortController();
      this.pending = abort;
      let packed: Package | undefined;
      try {
        report({ phase: 'fetch' });
        if (entryId) {
          if (!marketplace) throw new ClientError('native_host_operation_unavailable');
          packed = await marketplace.acquire(entryId, abort.signal, installed);
        } else {
          if (!repository) throw new ClientError('plugin_source_invalid');
          const acquired = await this.ports.acquire(repository, ref, abort.signal);
          packed = { ...acquired, ref: selectedRef };
        }
        current();
        if (this.pending !== abort || abort.signal.aborted)
          throw new ClientError('plugin_inspection_superseded');
        if (
          installed &&
          ((!entryId && packed.source.toLowerCase() !== installed.source.toLowerCase()) ||
            this.ports.store.list(scope.workspaceId).find(({ id }) => id === installed.id)
              ?.revision !== installed.revision)
        )
          throw new ClientError('plugin_update_changed');
        report({ phase: 'verify' });
        const checked = this.ports.inspect(packed);
        const id = randomUUID();
        // Initial preview records have a different receipt for the same
        // bundled release. Checking them must not publish a no-op update.
        const currentApp =
          installed &&
          packed.registry &&
          pluginApp(entryId) &&
          installed.manifest.version === checked.manifest.version;
        const projection = display(
          currentApp
            ? installed
            : {
                ...checked,
                source: packed.source,
                revision: packed.revision,
              },
          undefined,
          packed.marketplaceEntryId,
        );
        // Store readback applies trusted local Registry mirrors. Compare the candidate on the same terms.
        const registryMcp =
          installed &&
          packed.registry?.mcp.map((component) =>
            component.stdio
              ? { ...component, stdio: registryHostLaunch(component.stdio, registryHostMirrors()) }
              : component,
          );
        const marketplaceInstallable = packed.marketplaceEntryId
          ? !!checked.skills.length || checked.mcp.some(availableMcp)
          : undefined;
        if (marketplaceInstallable !== false && !currentApp) {
          this.inspection = {
            id,
            scope,
            packed,
            expiry: Date.now() + freshForMilliseconds,
            ...(installed
              ? { update: { pluginId: installed.id, revision: installed.revision } }
              : {}),
          };
          this.expiryTimer = setTimeout(() => this.retireInspection(), freshForMilliseconds);
          this.expiryTimer.unref();
        }
        return {
          kind: 'settings.plugins.inspection',
          inspection: {
            inspectionId: id,
            ...projection,
            ...(marketplaceInstallable === undefined ? {} : { marketplaceInstallable }),
            ...(installed ? { mcpChanges: mcpChanges(installed, registryMcp ?? checked.mcp) } : {}),
          },
        };
      } catch (error) {
        if (abort.signal.aborted) throw new ClientError('plugin_inspection_superseded');
        throw error;
      } finally {
        if (this.inspection?.packed !== packed) this.discard(packed);
        if (this.pending === abort) this.pending = undefined;
      }
    }
    if (
      request.method === 'settings.plugins.install' ||
      request.method === 'settings.plugins.update'
    ) {
      if (this.registrationSource) throw new ClientError('plugin_install_pending');
      const selected = this.inspection;
      if (
        !selected ||
        selected.id !== request.inspectionId ||
        !!selected.update !== (request.method === 'settings.plugins.update') ||
        selected.update?.revision === selected.packed.revision ||
        !equal(scope, selected.scope) ||
        selected.expiry < Date.now()
      )
        throw new ClientError('plugin_inspection_expired');
      this.takeInspection();
      this.registrationSource = selected.packed.source.toLowerCase();
      this.registrationEntry = selected.packed.marketplaceEntryId;
      try {
        const confirmUpdate =
          selected.update && selected.packed.marketplaceEntryId
            ? beforeMarketplaceCommit(selected.update, selected.packed.marketplaceEntryId)
            : beforeCommit;
        if (selected.update) await confirmUpdate();
        report({ phase: 'register' });
        if (observe) await yieldToHost();
        current();
        if (selected.update) {
          if (!this.ports.store.update) throw new ClientError('native_host_operation_unavailable');
          await this.ports.store.update(
            selected.packed,
            selected.update.pluginId,
            selected.update.revision,
            scope.workspaceId,
            reportFiles,
            confirmUpdate,
          );
          this.mcpRead++;
          this.observedMcp = undefined;
        } else {
          await this.ports.store.install(selected.packed, scope.workspaceId, reportFiles);
        }
      } catch (error) {
        registrationError(error);
      } finally {
        this.discard(selected.packed);
        this.registrationSource = undefined;
        this.registrationEntry = undefined;
      }
    } else if (request.method === 'settings.plugins.remove') {
      if (this.registrationSource) throw new ClientError('plugin_install_pending');
      this.pending?.abort();
      this.retireInspection();
      this.registrationSource =
        this.ports.store
          .list(scope.workspaceId)
          .find(({ id }) => id === request.pluginId)
          ?.source.toLowerCase() ?? request.pluginId;
      try {
        await this.ports.store.remove(request.pluginId, request.keepData);
      } finally {
        this.registrationSource = undefined;
        this.mcpRead++;
        this.observedMcp = undefined;
      }
    } else if (request.method === 'settings.plugins.setEnabled') {
      if (this.registrationSource) throw new ClientError('plugin_install_pending');
      if (!this.ports.store.setEnabled) throw new ClientError('native_host_operation_unavailable');
      this.registrationSource = request.pluginId;
      try {
        await this.ports.store.setEnabled(request.pluginId, request.enabled);
      } finally {
        this.registrationSource = undefined;
        this.mcpRead++;
        this.observedMcp = undefined;
      }
    } else if (request.method === 'settings.plugins.setComponentEnabled') {
      if (this.registrationSource) throw new ClientError('plugin_install_pending');
      if (!this.ports.store.setComponentEnabled)
        throw new ClientError('native_host_operation_unavailable');
      this.registrationSource = request.pluginId;
      try {
        await this.ports.store.setComponentEnabled(
          request.pluginId,
          request.revision,
          request.component,
          request.name,
          request.enabled,
        );
      } finally {
        this.registrationSource = undefined;
        this.mcpRead++;
        this.observedMcp = undefined;
      }
    } else if (request.method === 'settings.plugins.rollback') {
      if (this.registrationSource) throw new ClientError('plugin_install_pending');
      if (!this.ports.store.rollback) throw new ClientError('native_host_operation_unavailable');
      this.registrationSource = request.pluginId;
      try {
        const installed = this.ports.store
          .list(scope.workspaceId)
          .find(({ id }) => id === request.pluginId);
        if (installed?.marketplaceEntryId && !request.targetRevision)
          throw new ClientError('plugin_update_changed');
        const confirmRollback = installed?.marketplaceEntryId
          ? beforeMarketplaceCommit(
              { pluginId: request.pluginId, revision: request.revision },
              installed.marketplaceEntryId,
              request.targetRevision,
            )
          : beforeCommit;
        await confirmRollback();
        await this.ports.store.rollback(
          request.pluginId,
          request.revision,
          confirmRollback,
          request.targetRevision,
        );
        this.mcpRead++;
        this.observedMcp = undefined;
      } finally {
        this.registrationSource = undefined;
      }
    }
    return {
      kind: 'settings.plugins.list',
      ...(marketplace && { bundledVersions: bundledAppVersions }),
      plugins: this.ports.store
        .list(scope.workspaceId)
        .filter(
          (value) =>
            (request.method !== 'settings.plugins.setEnabled' &&
              request.method !== 'settings.plugins.setComponentEnabled') ||
            value.id === request.pluginId,
        )
        .map((value) => this.displayInstalled(value)),
    };
  }

  private displayInstalled(value: StoredPlugin) {
    const rollbackVersion =
      value.marketplaceEntryId && value.rollbackRevision
        ? appVersionForRevision(value.marketplaceEntryId, value.rollbackRevision)
        : undefined;
    const app = pluginApp(value.marketplaceEntryId);
    const server = value.mcp[0];
    const serverId = app && server && managedPluginMcpServerId(value.id, server.name);
    const installationComplete =
      !!serverId && this.ports.store.appInstallationConnected?.(value.id, serverId);
    return {
      pluginId: value.id,
      enabled: value.enabled,
      ...(app && { installationComplete: !!installationComplete }),
      ...(value.disabledComponents ? { disabledComponents: value.disabledComponents } : {}),
      ...(value.marketplaceEntryId ? { marketplaceEntryId: value.marketplaceEntryId } : {}),
      ...(value.rollbackAvailable ? { rollbackAvailable: value.rollbackAvailable } : {}),
      ...(value.rollbackRevision ? { rollbackRevision: value.rollbackRevision } : {}),
      ...(value.ref !== undefined ? { ref: value.ref } : {}),
      ...(rollbackVersion && { rollbackVersion }),
      ...display(value, value.id, value.marketplaceEntryId),
    };
  }
}
