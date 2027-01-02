import { randomUUID } from 'node:crypto';
import { createMcpAdapter, McpAdapterError, type PluginCatalogueScope } from '@kite-ai/agent/mcp';
import { mcpToolTitle } from '@kite-ai/agent/mcp-entry';
import {
  authenticationPolicy,
  McpConnectionManager,
  retryEndedMcp,
  startMcp,
} from './mcp-connection-manager';
import { McpHttpPortError, openProfileAppTransport } from './mcp-http-port';
import { hash, type McpSourceConfigurationOptions } from './mcp-sources/shared';
import type { createPluginAccounts } from './plugin-accounts';
import {
  profileAppCredentialUnverified,
  requireProtectedAppCatalogue,
} from './profile-app-credential-verification';

type Accounts = ReturnType<typeof createPluginAccounts>;
type Channel = Awaited<ReturnType<typeof openProfileAppTransport>>;
type Adapter = ReturnType<typeof createMcpAdapter>;
export type Active = {
  sourceAuthorized: true;
  serverId: string;
  label: string;
  adapter: Adapter;
  scope: ReturnType<Adapter['scope']>;
  assertFresh: () => void;
  identity: string;
  authorizationId?: string;
};
export type McpPublicationSlot = {
  workspaceId?: string;
  rawEntryDigest?: string;
  pluginId?: string;
  installation: string;
  controller: AbortController;
  opening: Promise<Active>;
  active?: Active;
  channel?: Channel;
  adapter?: Adapter;
  closing?: Promise<void>;
  replaceAfterClose?: () => void;
};
const unavailable = () => new McpAdapterError('mcp_plugin_catalogue_unavailable');

// App installations and workspace-qualified targets have independent lifetimes. Workspace identity never enters an app's global slot.
export function createProfileAppConnections(
  options: McpSourceConfigurationOptions,
  accounts: Accounts,
) {
  const manager = new McpConnectionManager();
  const { publications: slots } = manager;
  let userSources: import('./user-mcp-management').UserMcpManagementPort | undefined;

  let storeId: string | undefined;
  let closed = false;

  function retire(id: string, slot: McpPublicationSlot) {
    if (slot.closing) return slot.closing;
    slot.closing = slots.retire(id, slot, async () => {
      // A late open can still hand us a channel. Once attached, stop it even
      // if discovery is still pending or the adapter fails to close.
      if (!slot.channel) await slot.opening.catch(() => undefined);
      const [stop, close] = await Promise.allSettled([
        slot.channel?.stop(),
        slot.adapter?.close(),
        slot.opening,
      ]);
      if (
        stop.status === 'rejected' ||
        stop.value?.status === 'unknown' ||
        close.status === 'rejected'
      )
        throw unavailable();
    });
    // Keep one continuation per closing owner, not one per activation.
    void slot.closing.then(() => slot.replaceAfterClose?.()).catch(() => {});
    return slot.closing;
  }

  async function open(id: string, label: string, slot: McpPublicationSlot): Promise<Active> {
    const signal = slot.controller.signal;
    const { pluginId, installation } = slot;
    if (!pluginId) throw unavailable();
    const binding = options.pluginAccountBinding?.(pluginId, id);
    if (!storeId || !binding || installation !== binding.installation) throw unavailable();
    const originalStoreId = storeId;
    const verify = () => {
      signal.throwIfAborted();
      if (
        closed ||
        slots.get(id) !== slot ||
        options.pluginAccountBinding?.(pluginId, id)?.installation !== installation
      )
        throw unavailable();
    };
    const account = accounts(
      {
        operation: 'status',
        expectedStoreId: storeId,
        pluginId,
        serverId: id,
        revision: binding.revision,
        installation,
      },
      async () => verify(),
    );
    const status = await account.read(signal);
    const config = binding.connectionConfig;
    const anonymous =
      !account.bearer &&
      account.automatic &&
      config &&
      authenticationPolicy(config) === 'auto' &&
      !status.credentialPresent;
    if (!anonymous && (!status.credentialPresent || status.requiresLogin)) throw unavailable();
    const connection = anonymous
      ? account.anonymous()
      : await account.connection(() => {
          // A silent renewal changes the private catalogue. Never replay the old request.
          if (!slot.active || slot.closing || slots.get(id) !== slot) return;
          void retire(id, slot)
            .then(() => ensure(id))
            .catch(() => {});
        });
    const assertFresh = () => {
      verify();
      connection.assertCurrent();
    };
    assertFresh();
    const pinnedScope = { originalStoreId, pluginId, installation };
    const requiresCredentialProof =
      Boolean(connection.server.managementCredential) ||
      (!!connection.server.registryCredential &&
        connection.server.registryCredential.appMode !== 'none');
    const authorizationRoute =
      config?.type === 'http' && !config.address && config.endpoint === connection.server.url
        ? config.authorizationRoute
        : undefined;
    const acceptedMethods = new Set<string>();
    const identity = randomUUID();
    let failure: string | undefined;
    const adapter = createMcpAdapter({
      id,
      transport: { type: 'http', url: binding.endpoint },
      shared: true,
      pluginDiscovery: true,
      assertFresh,
      admitToolCall: async () => assertFresh(),
      async createTransport() {
        assertFresh();
        if (slot.channel) throw unavailable();
        const channel = await openProfileAppTransport(
          {
            ...options.http,
            server: connection.server,
            authorizationRoute,
            onPostResult: (code) => {
              if (!slot.active) failure = code;
            },
            ...(requiresCredentialProof && {
              onMetadataResult(method) {
                if (!slot.active) acceptedMethods.add(method);
              },
            }),
            admit: async () => assertFresh(),
            assertFresh,
          },
          pinnedScope,
          signal,
        ).catch((error) => {
          if (error instanceof McpHttpPortError) failure = error.code;
          throw error;
        });
        slot.channel = channel;
        const ended = () => {
          if (!signal.aborted) void retire(id, slot).catch(() => {});
        };
        void channel.stopped.then(ended, ended);
        assertFresh();
        return channel.transport;
      },
    });
    slot.adapter = adapter;
    const scope = adapter.scope(identity);
    try {
      await slots.discover(id, slot, () => scope.snapshotTools(), assertFresh);
    } catch (error) {
      // The shared adapter intentionally reduces SDK errors to mcp_connection_failed.
      if (failure && account.bearer) throw new McpAdapterError(failure);
      throw error;
    }
    assertFresh();
    if (requiresCredentialProof) {
      if (!acceptedMethods.size) throw profileAppCredentialUnverified();
      const protectedMethods = await requireProtectedAppCatalogue(
        {
          ...options.http,
          server: connection.server,
          authorizationRoute,
          admit: async () => assertFresh(),
          assertFresh,
        },
        pinnedScope,
        acceptedMethods,
        signal,
      );
      assertFresh();
      if (!protectedMethods.size) throw profileAppCredentialUnverified();
    }
    recordCompletion(pluginId, id, installation);
    const authorizationId = hash([
      account.identity,
      binding.endpoint,
      connection.authorizationId ?? null,
    ]);
    return {
      sourceAuthorized: true,
      serverId: id,
      label,
      adapter,
      scope,
      identity,
      authorizationId,
      assertFresh,
    };
  }
  function recordCompletion(pluginId: string, id: string, installation: string) {
    try {
      options.pluginConnectionChecks?.recordAppInstallationConnected(pluginId, id, installation);
    } catch {
      // A receipt is presentation evidence, never permission to use an app.
    }
  }
  type App = ReturnType<NonNullable<McpSourceConfigurationOptions['profileApps']>>[number];
  async function ensure(id: string, apps?: readonly App[]) {
    if (closed || !storeId) throw unavailable();
    const app = (apps ?? options.profileApps?.())?.find((item) => item.serverId === id);
    const binding = app && options.pluginAccountBinding?.(app.pluginId, id);
    const old = slots.get(id);
    if (old) {
      if (binding && old.installation === binding.installation && !old.closing) {
        if (!old.active) return old.opening;
        try {
          old.active.assertFresh();
          if (old.active.adapter.isConnected()) return old.active;
        } catch {
          /* Retire a replaced credential before allowing another opening. */
        }
      }
      await retire(id, old);
      return ensure(id);
    }
    if (!app || !binding) throw unavailable();
    const controller = new AbortController();
    const slot: McpPublicationSlot = {
      pluginId: app.pluginId,
      installation: binding.installation,
      controller,
      opening: startMcp(controller.signal, () => open(id, app.name, slot)),
    };
    slots.publish(id, slot);
    void slot.opening
      .then(
        (active) => {
          if (!controller.signal.aborted) slot.active = active;
        },
        () => retire(id, slot),
      )
      .catch(() => {});
    return slot.opening;
  }
  let publications:
    | ReturnType<typeof import('./mcp-sources/workspace-publications').workspacePublications>
    | undefined;
  type Activation = {
    sessionId: string;
    subjectId: string;
    storeId: string;
    failures: Map<string, { digest: string; retryAt: number }>;
  };
  const workspaces = new Map<string, Activation>();
  let permissions:
    | Pick<import('./permission-management').PermissionManagementPort, 'readTrust'>
    | undefined;

  const workspaceKey = (id: string, workspaceId: string, subject: string, server: string) =>
    JSON.stringify(['workspace', id, workspaceId, subject, server]);

  async function deactivateWorkspace(workspaceId: string) {
    workspaces.delete(workspaceId);
    await Promise.all(
      [...slots]
        .filter(([, slot]) => slot.workspaceId === workspaceId)
        .map(([key, slot]) => retire(key, slot)),
    );
  }
  async function activateWorkspace(
    workspaceId: string,
    sessionId: string,
    subjectId: string,
    id: string,
    trigger?: { recoveringKey?: string; refreshServerId?: string },
  ) {
    if (
      closed ||
      !publications ||
      !userSources?.selected ||
      subjectId !== options.observerSubjectId ||
      (storeId && storeId !== id)
    )
      return;
    const failures: Activation['failures'] = workspaces.get(workspaceId)?.failures ?? new Map();
    const activation = { sessionId, subjectId, storeId: id, failures };
    workspaces.set(workspaceId, activation);
    const current = () => !closed && workspaces.get(workspaceId) === activation;
    if (permissions) {
      const trusted = await permissions
        .readTrust({ workspaceOnly: true, workspaceId, subjectId, expectedStoreId: id })
        .then(
          (state) => state.trusted,
          () => false,
        );
      if (!current()) return;
      if (!trusted) return deactivateWorkspace(workspaceId);
    }
    const targets = await publications(workspaceId, sessionId, subjectId, id).catch(() => []);
    if (!current()) return;
    const desired = new Map(targets.map((target) => [target.binding.scopeId, target]));
    for (const [key, failure] of failures) {
      if (
        desired.get(key)?.binding.sourceDigest !== failure.digest ||
        performance.now() >= failure.retryAt
      )
        failures.delete(key);
    }
    for (const [key, slot] of slots) {
      if (slot.workspaceId !== workspaceId) continue;
      slot.replaceAfterClose = undefined;
      if (!slot.closing && desired.get(key)?.binding.sourceDigest === slot.installation) {
        try {
          slot.active?.assertFresh();
          if (!slot.active || slot.active.adapter.isConnected()) {
            desired.delete(key);
            continue;
          }
        } catch {
          /* A changed credential withdraws only the exact old generation. */
        }
      }
      if (!slot.closing) void retire(key, slot).catch(() => {});
    }
    // A replacement waits for its own transport only. Failed cleanup keeps its owner.
    for (const [key, target] of desired) {
      const prior = slots.get(key);
      if (prior?.closing) prior.replaceAfterClose = start;
      else start();
      function start() {
        if (!current() || slots.has(key)) return;
        if (target.pluginId && trigger?.refreshServerId === target.binding.serverId)
          failures.delete(key);
        if (failures.has(key)) return;
        // An unchanged broken declaration must not respawn on every model turn.
        // No retry timer: a later activation or explicit refresh can try again.
        function failed() {
          if (!controller.signal.aborted)
            failures.set(key, {
              digest: target.binding.sourceDigest,
              retryAt: performance.now() + 60_000,
            });
          return retire(key, slot);
        }
        const controller = new AbortController();
        let readyAt: number;
        const recover = async () => {
          await retire(key, slot);
          const work = workspaces.get(workspaceId);
          if (work)
            await activateWorkspace(workspaceId, work.sessionId, work.subjectId, work.storeId, {
              recoveringKey: key,
            });
        };
        const ended = (proof?: { supervision: 'ended' | 'unknown' }) => {
          if (controller.signal.aborted) return;
          if (slot.active && proof?.supervision === 'ended') {
            // Withdraw immediately, but retain the slot through backoff so
            // deactivation or a changed source can cancel the pending start.
            slot.active = undefined;
            if (retryEndedMcp(controller.signal, key === trigger?.recoveringKey, readyAt, recover))
              return;
          }
          void failed().catch(() => {});
        };
        const slot: McpPublicationSlot = {
          workspaceId,
          rawEntryDigest: target.rawEntryDigest,
          pluginId: target.pluginId,
          installation: target.binding.sourceDigest,
          controller,
          opening: startMcp(controller.signal, () =>
            target.open(
              controller.signal,
              (adapter) => {
                slot.adapter = adapter;
              },
              (channel) => {
                slot.channel = channel;
                void channel.stopped.then(ended, () => ended());
              },
            ),
          ),
        };
        slots.publish(key, slot);
        void slot.opening
          .then((active) => {
            readyAt = performance.now();
            if (!controller.signal.aborted) slot.active = active;
          }, failed)
          .catch(() => {});
      }
    }
  }
  return {
    manager,
    bindWorkspaceTrust(port: NonNullable<typeof permissions>) {
      permissions = port;
    },
    bindWorkspaceSources(read: NonNullable<typeof publications>) {
      publications = read;
    },
    activateWorkspace,
    deactivateWorkspace,
    async refreshWorkspaceSource(workspaceId: string, serverId: string) {
      const work = workspaces.get(workspaceId);
      if (!work) return;
      const key = workspaceKey(work.storeId, workspaceId, work.subjectId, serverId);
      work.failures.delete(key);
      const existing = slots.get(key);
      if (existing) await retire(key, existing);
      if (workspaces.get(workspaceId) === work)
        await activateWorkspace(workspaceId, work.sessionId, work.subjectId, work.storeId);
    },
    bindUserSources(port: import('./user-mcp-management').UserMcpManagementPort) {
      userSources = port;
      return port;
    },
    managesUserSources: () => !!userSources?.selected,
    async start(id: string) {
      if (closed || (storeId && storeId !== id)) throw unavailable();
      storeId = id;
      const apps = options.profileApps?.() ?? [];
      await Promise.allSettled(apps.map((app) => ensure(app.serverId, apps)));
    },
    async reconcile(pluginId: string) {
      await Promise.allSettled(
        [...workspaces].map(([workspaceId, work]) =>
          activateWorkspace(workspaceId, work.sessionId, work.subjectId, work.storeId),
        ),
      );
      // An explicit plugin change confirms only that plugin's shutdown.
      const cleanup: Promise<void>[] = [];
      for (const [id, slot] of slots) {
        if (slot.pluginId !== pluginId) continue;
        if (slot.closing) cleanup.push(slot.closing);
        else if (
          !slot.workspaceId &&
          options.pluginAccountBinding?.(pluginId, id)?.installation !== slot.installation
        )
          cleanup.push(retire(id, slot));
      }
      const apps = options.profileApps?.() ?? [];
      for (const app of apps)
        if (app.pluginId === pluginId) void ensure(app.serverId, apps).catch(() => {});
      await Promise.all(cleanup);
    },
    async changed(id: string, signal?: AbortSignal) {
      const slot = slots.get(id);
      if (slot) await retire(id, slot);
      if (closed || !storeId) return;
      signal?.throwIfAborted();
      // A concurrent caller may already own a replacement. Never cancel a shared slot.
      const existing = slots.get(id);
      const opening = ensure(id);
      const owned = !existing && slots.get(id);
      const cancel = () => {
        if (owned && !owned.active && slots.get(id) === owned)
          void retire(id, owned).catch(() => {});
      };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        await opening;
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },
    async invalidate(id: string) {
      const slot = slots.get(id);
      if (slot) await retire(id, slot);
    },
    ready(expectedStoreId: string, pluginId: string, id: string, workspaceId?: string) {
      const slot =
        workspaceId && options.observerSubjectId
          ? slots.get(workspaceKey(expectedStoreId, workspaceId, options.observerSubjectId, id))
          : slots.get(id);
      if (
        (!workspaceId && storeId !== expectedStoreId) ||
        slot?.pluginId !== pluginId ||
        !slot.active ||
        slot.closing
      )
        return false;
      try {
        slot.active.assertFresh();
        if (!slot.active.adapter.getCatalogue().available) return false;
        if (!workspaceId) recordCompletion(pluginId, id, slot.installation);
        return true;
      } catch {
        return false;
      }
    },
    // Freeze display-only identities for history. This never initiates a connection.
    async displayNames(
      expectedStoreId: string,
      ids: readonly string[],
      installed: ReadonlyMap<string, string>,
      selectedDigests?: ReadonlyMap<string, string>,
    ) {
      const labels: {
        serverId: string;
        configDigest: string;
        appId: string;
        tools: { name: string; title?: string; version: string }[];
      }[] = [];
      if (closed || storeId !== expectedStoreId) return labels;
      const active = await this.selected(expectedStoreId, ids, installed, 'observe');

      let remaining = 256 * 1024;
      const apps = options.profileApps?.() ?? [];
      for (const app of active) {
        const appId = apps.find((item) => item.serverId === app.serverId)?.appId;
        if (!appId) continue;
        try {
          app.assertFresh();
          const { available, configDigest, tools } = app.adapter.getToolsMetadata();
          if (!available) continue;
          const names = tools.flatMap(({ descriptor, definitionVersion }) => {
            const title = mcpToolTitle(descriptor);
            const item = {
              name: descriptor.name,
              version: definitionVersion,
              ...(title && { title }),
            };
            const size = Buffer.byteLength(JSON.stringify(item)) + 1;
            if (size > remaining) return [];
            remaining -= size;
            return [item];
          });
          if (names.length)
            labels.push({ serverId: app.serverId, configDigest, appId, tools: names });
        } catch {
          /* A retired connection has no current display facts. */
        }
      }
      // A cold application has a verified installation but no tool catalogue yet.
      for (const app of apps) {
        const configDigest = selectedDigests?.get(app.serverId);
        if (
          !configDigest ||
          !app.appId ||
          !installed.has(app.serverId) ||
          labels.some((label) => label.serverId === app.serverId)
        )
          continue;
        labels.push({ serverId: app.serverId, configDigest, appId: app.appId, tools: [] });
      }
      return labels;
    },
    async selected(
      expectedStoreId: string,
      ids: readonly string[],
      installed?: ReadonlyMap<string, string>,
      mode: 'observe' | 'warm' | 'wait' = 'wait',
      subjectId?: string,
      selectedSources?: ReadonlyMap<string, { rawEntryDigest: string; configDigest: string }>,
      workspaceId?: string,
      sessionId?: string,
    ) {
      if (
        closed ||
        (subjectId && options.observerSubjectId && subjectId !== options.observerSubjectId)
      )
        return [];
      if (mode !== 'observe' && workspaceId && sessionId && subjectId)
        void activateWorkspace(workspaceId, sessionId, subjectId, expectedStoreId).catch(() => {});
      const users =
        subjectId && selectedSources
          ? (userSources?.selected?.(expectedStoreId, ids, subjectId, selectedSources) ?? [])
          : [];
      if (workspaceId && subjectId) {
        for (const id of ids) {
          const slot = slots.get(workspaceKey(expectedStoreId, workspaceId, subjectId, id));
          if (
            slot?.active &&
            !slot.closing &&
            (!selectedSources || selectedSources.get(id)?.rawEntryDigest === slot.rawEntryDigest)
          )
            users.push(slot.active);
        }
      }
      const appIds =
        !storeId || expectedStoreId !== storeId
          ? []
          : installed
            ? ids.filter((id) => installed.has(id))
            : ids;
      // Managed sessions consume client publications. Only an independent
      // host without a settings owner still prewarms from a model step.
      if (appIds.length && (mode === 'wait' || (mode === 'warm' && !userSources?.selected))) {
        let apps: readonly App[];
        try {
          apps = options.profileApps?.() ?? [];
        } catch {
          apps = [];
        }
        const opening = Promise.allSettled(appIds.map((id) => ensure(id, apps)));
        if (mode === 'wait') await opening;
      }
      return users.concat(
        appIds.flatMap((id) => {
          const slot = slots.get(id);
          if (
            !slot?.active ||
            slot.closing ||
            (installed && installed.get(id) !== slot.installation)
          )
            return [];
          return [slot.active];
        }),
      );
    },
    async catalogue(input: PluginCatalogueScope, signal: AbortSignal) {
      const slot =
        slots.get(input.serverId) ??
        (options.observerSubjectId
          ? slots.get(
              workspaceKey(
                input.expectedStoreId,
                input.workspaceId,
                options.observerSubjectId,
                input.serverId,
              ),
            )
          : undefined);
      if (
        input.expectedStoreId !== storeId ||
        !slot?.active ||
        slot.closing ||
        slot.pluginId !== input.pluginId
      )
        throw unavailable();
      const { adapter, identity, assertFresh } = slot.active;
      const check = () => {
        signal.throwIfAborted();
        assertFresh();
      };
      check();
      if (input.query.operation === 'tools' && !input.query.snapshot)
        await slot.active.scope.currentTools(signal);
      const result = await adapter.readPluginCatalogue(input.query, identity, signal, check);
      check();
      return result;
    },
    async close() {
      closed = true;
      workspaces.clear();
      await Promise.all([...slots].map(([id, slot]) => retire(id, slot)));
    },
  };
}
