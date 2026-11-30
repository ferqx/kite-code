import { randomUUID } from 'node:crypto';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { ClientError } from '@kite-ai/client';
import type { NativeMcpSubmission } from '../src/mcp-bridge';
import type {
  NativePluginDetails,
  NativePluginMcpOperation,
  NativePluginMcpRequest,
  NativePluginMcpResult,
  NativePluginMcpSubmission,
  NativePluginRequest,
  NativePluginResult,
} from '../src/plugin-bridge';
import type { NativeMcpSettings } from './mcp-settings';

type PackageView = Omit<NativePluginDetails, 'mcp'> & {
  mcp: readonly {
    name: string;
    transport: NativePluginDetails['mcp'][number]['transport'];
    endpoint?: string;
  }[];
};
type Package = {
  source: string;
  revision: string;
  ref?: string | null;
  files: ReadonlyMap<string, Uint8Array>;
};
type UpdateTarget = { pluginId: string; revision: string };
export type NativeAgentPluginPorts = {
  acquire(repository: string, ref: string | undefined, signal: AbortSignal): Promise<Package>;
  inspect(packed: Package): Omit<PackageView, 'source' | 'revision'>;
  store: {
    list(workspaceId?: string): readonly (PackageView & {
      id: string;
      enabled: boolean;
      ref?: string | null;
    })[];
    install(packed: Package, workspaceId?: string): unknown;
    update?(
      packed: Package,
      pluginId: string,
      priorRevision: string,
      workspaceId?: string,
    ): unknown;
    remove(pluginId: string): unknown;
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

function display(view: PackageView, pluginId?: string): NativePluginDetails {
  return {
    source: view.source,
    revision: view.revision,
    manifest: {
      name: view.manifest.name,
      version: view.manifest.version,
      description: view.manifest.description?.slice(0, 4096),
      author: view.manifest.author ? { name: view.manifest.author.name } : undefined,
    },
    skills: view.skills.map(({ name, path, description }) => ({
      name,
      path,
      description: description.slice(0, 512),
    })),
    mcp: view.mcp.map(({ name, transport, endpoint }) => {
      const available = transport === 'streamable-http' && endpoint !== undefined;
      return {
        name,
        transport,
        available,
        // Query, fragment and path values are never forwarded to renderer state.
        ...(available
          ? {
              endpoint: new URL(endpoint).origin,
              ...(pluginId ? { serverId: managedPluginMcpServerId(pluginId, name) } : {}),
            }
          : {}),
      };
    }),
    diagnostics: view.diagnostics.map(({ code, component }) => ({ code, component })),
  };
}

const pluginOperation = (actionId: string): NativePluginMcpOperation | undefined => {
  switch (actionId) {
    case 'mcp.source.approve':
      return 'approve';
    case 'mcp.connect':
      return 'connect';
    case 'mcp.auth.login':
      return 'login';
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
    ...(state.error ? { error: state.error } : {}),
    ...(state.summary ? { summary: state.summary } : {}),
  };
}

export class NativeAgentPlugins {
  private inspection?: Inspection;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private pending?: AbortController;
  private skillPending?: AbortController;
  private mcpRead = 0;
  private observedMcp?: {
    scope: Scope;
    pluginId: string;
    serverId: string;
    observationId: number;
    allow: ReadonlySet<NativePluginMcpOperation>;
  };

  private readonly ports: NativeAgentPluginPorts;
  private readonly current: (workspaceId?: string) => Scope | undefined;

  constructor(ports: NativeAgentPluginPorts, current: (workspaceId?: string) => Scope | undefined) {
    this.ports = ports;
    this.current = current;
  }

  private retireInspection() {
    this.inspection = undefined;
    clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
  }

  release() {
    this.retireInspection();
    this.pending?.abort();
    this.pending = undefined;
    this.skillPending?.abort();
    this.mcpRead++;
    this.observedMcp = undefined;
  }

  async invokeMcp(
    request: NativePluginMcpRequest,
    mcp: Pick<NativeMcpSettings, 'read' | 'sources' | 'auth' | 'submit' | 'lookup' | 'submissions'>,
  ): Promise<NativePluginMcpResult> {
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
    const check = () => {
      const current = this.current(request.workspaceId);
      if (!current || !equal(original, current))
        throw new ClientError('plugin_mcp_session_unavailable');
      const plugin = this.ports.store
        .list(request.workspaceId)
        .find((candidate) => candidate.id === request.pluginId && candidate.enabled);
      const component = plugin?.mcp.find(
        (part) =>
          part.transport === 'streamable-http' &&
          part.endpoint &&
          managedPluginMcpServerId(plugin.id, part.name) === request.serverId,
      );
      if (!plugin || !component || (boundRevision && boundRevision !== plugin.revision))
        throw new ClientError('plugin_mcp_source_unavailable');
      boundRevision = plugin.revision;
    };
    check();
    if (request.method === 'settings.plugins.mcp.submit') {
      const observed = this.observedMcp;
      if (
        !observed ||
        !equal(original, observed.scope) ||
        request.observationId !== observed.observationId ||
        request.pluginId !== observed.pluginId ||
        request.serverId !== observed.serverId ||
        !observed.allow.has(request.operation)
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
            part.transport === 'streamable-http' && part.endpoint
              ? [managedPluginMcpServerId(plugin.id, part.name)]
              : [],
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
    if (source?.source.kind !== 'workspace' || source.transport !== 'http')
      throw new ClientError('plugin_mcp_source_unavailable');
    const auth = source.admitted
      ? await mcp.auth(observedId, request.serverId).catch(() => undefined)
      : undefined;
    check();
    if (reading !== this.mcpRead) throw new ClientError('plugin_mcp_observation_changed');
    const server = facts.servers.find((candidate) => candidate.id === request.serverId);
    const reason = source.reason ?? server?.reason ?? undefined;
    const canConnect = facts.canWrite && !!server?.admitted && server.available;
    const loginAllowed = facts.canWrite && auth?.status.loginAllowed === true;
    const allow = new Set<NativePluginMcpOperation>();
    if (
      facts.canWrite &&
      (reason === 'mcp_project_approval_pending' || reason === 'mcp_project_approval_rejected')
    )
      allow.add('approve');
    if (canConnect) allow.add('connect');
    if (loginAllowed) allow.add('login');
    this.observedMcp = {
      scope: original,
      pluginId: request.pluginId,
      serverId: request.serverId,
      observationId: observedId,
      allow,
    };
    return {
      kind: 'settings.plugins.mcp',
      serverId: request.serverId,
      observationId: observedId,
      admitted: source.admitted,
      canWrite: facts.canWrite,
      canConnect,
      loginAllowed,
      credentialPresent: auth?.status.credentialPresent === true,
      reason,
      submissions: mcp.submissions
        .flatMap((row) => {
          const value = submission(row, request);
          return value ? [value] : [];
        })
        .slice(-24),
    };
  }

  async invoke(request: NativePluginRequest): Promise<NativePluginResult | null> {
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
      request.method === 'settings.plugins.checkUpdate'
    ) {
      const installed =
        request.method === 'settings.plugins.checkUpdate'
          ? this.ports.store.list(scope.workspaceId).find(({ id }) => id === request.pluginId)
          : undefined;
      if (request.method === 'settings.plugins.checkUpdate' && !installed)
        throw new ClientError('plugin_not_installed');
      const repository =
        request.method === 'settings.plugins.inspect' ? request.repository : installed!.source;
      // Undefined on older records is not evidence they were tracking the default branch.
      const selectedRef =
        request.method === 'settings.plugins.inspect'
          ? request.ref?.trim() || null
          : installed!.ref;
      const ref = selectedRef === undefined ? installed!.revision : (selectedRef ?? undefined);
      this.pending?.abort();
      this.retireInspection();
      const abort = new AbortController();
      this.pending = abort;
      try {
        const acquired = await this.ports.acquire(repository, ref, abort.signal);
        const packed = { ...acquired, ref: selectedRef };
        current();
        if (this.pending !== abort || abort.signal.aborted)
          throw new ClientError('plugin_inspection_superseded');
        if (
          installed &&
          (packed.source.toLowerCase() !== installed.source.toLowerCase() ||
            this.ports.store.list(scope.workspaceId).find(({ id }) => id === installed.id)
              ?.revision !== installed.revision)
        )
          throw new ClientError('plugin_update_changed');
        const checked = this.ports.inspect(packed);
        const id = randomUUID();
        const projection = display({
          ...checked,
          source: packed.source,
          revision: packed.revision,
        });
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
        return {
          kind: 'settings.plugins.inspection',
          inspection: { inspectionId: id, ...projection },
        };
      } catch (error) {
        if (abort.signal.aborted) throw new ClientError('plugin_inspection_superseded');
        throw error;
      } finally {
        if (this.pending === abort) this.pending = undefined;
      }
    }
    if (
      request.method === 'settings.plugins.install' ||
      request.method === 'settings.plugins.update'
    ) {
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
      this.retireInspection();
      if (selected.update) {
        if (!this.ports.store.update) throw new ClientError('native_host_operation_unavailable');
        this.ports.store.update(
          selected.packed,
          selected.update.pluginId,
          selected.update.revision,
          scope.workspaceId,
        );
        this.mcpRead++;
        this.observedMcp = undefined;
      } else {
        this.ports.store.install(selected.packed, scope.workspaceId);
      }
    } else if (request.method === 'settings.plugins.remove') {
      this.pending?.abort();
      this.retireInspection();
      this.ports.store.remove(request.pluginId);
    }
    return {
      kind: 'settings.plugins.list',
      plugins: this.ports.store.list(scope.workspaceId).map((value) => ({
        pluginId: value.id,
        enabled: value.enabled,
        ...(value.ref !== undefined ? { ref: value.ref } : {}),
        ...display(value, value.id),
      })),
    };
  }
}
