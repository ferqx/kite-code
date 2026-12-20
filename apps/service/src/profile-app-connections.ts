import { randomUUID } from 'node:crypto';
import { createMcpAdapter, McpAdapterError, type PluginCatalogueScope } from '@kite-ai/agent/mcp';
import { mcpToolTitle } from '@kite-ai/agent/mcp-entry';
import { authenticationPolicy, McpConnectionManager } from './mcp-connection-manager';
import { McpHttpPortError, openProfileAppTransport } from './mcp-http-port';
import type { McpSourceConfigurationOptions } from './mcp-sources/shared';
import type { createPluginAccounts } from './plugin-accounts';
import {
  profileAppCredentialUnverified,
  requireProtectedAppCatalogue,
} from './profile-app-credential-verification';

type Accounts = ReturnType<typeof createPluginAccounts>;
type Channel = Awaited<ReturnType<typeof openProfileAppTransport>>;
type Adapter = ReturnType<typeof createMcpAdapter>;
type Active = {
  serverId: string;
  label: string;
  adapter: Adapter;
  scope: ReturnType<Adapter['scope']>;
  assertFresh: () => void;
  identity: string;
};
type Slot = {
  pluginId: string;
  installation: string;
  controller: AbortController;
  opening: Promise<Active>;
  active?: Active;
  channel?: Channel;
  adapter?: Adapter;
  closing?: Promise<void>;
};
const unavailable = () => new McpAdapterError('mcp_plugin_catalogue_unavailable');

// The Service owns one slot per installation/server. Nothing retained here
// references a Session, Workspace, Run, client observation or caller signal.
export function createProfileAppConnections(
  options: McpSourceConfigurationOptions,
  accounts: Accounts,
) {
  const slots = new McpConnectionManager<Slot>();
  let storeId: string | undefined;
  let closed = false;

  function retire(id: string, slot: Slot) {
    if (slot.closing) return slot.closing;
    slot.closing = slots.retire(id, slot, async () => {
      await slot.opening.catch(() => undefined);
      await slot.adapter?.close();
      if (slot.channel && (await slot.channel.stop()).status === 'unknown') throw unavailable();
    });
    return slot.closing;
  }

  async function open(id: string, label: string, slot: Slot): Promise<Active> {
    const signal = slot.controller.signal;
    const { pluginId, installation } = slot;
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
    const connection = anonymous ? account.anonymous() : await account.connection();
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
    return { serverId: id, label, adapter, scope, identity, assertFresh };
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
          if (old.active.adapter.getCatalogue().available) return old.active;
        } catch {
          /* Retire a replaced credential before allowing another opening. */
        }
      }
      await retire(id, old);
      return ensure(id);
    }
    if (!app || !binding) throw unavailable();
    const slot: Slot = {
      pluginId: app.pluginId,
      installation: binding.installation,
      controller: new AbortController(),
      opening: Promise.resolve().then(() => open(id, app.name, slot)),
    };
    slots.publish(id, slot);
    void slot.opening
      .then(
        (active) => {
          slot.active = active;
        },
        () => retire(id, slot),
      )
      .catch(() => {});
    return slot.opening;
  }
  return {
    async start(id: string) {
      if (closed || (storeId && storeId !== id)) throw unavailable();
      storeId = id;
      const apps = options.profileApps?.() ?? [];
      await Promise.allSettled(apps.map((app) => ensure(app.serverId, apps)));
    },
    async reconcile(pluginId: string) {
      for (const [id, slot] of slots) {
        if (
          slot.pluginId === pluginId &&
          options.pluginAccountBinding?.(pluginId, id)?.installation !== slot.installation
        )
          await retire(id, slot);
      }
      const apps = options.profileApps?.() ?? [];
      for (const app of apps)
        if (app.pluginId === pluginId && !slots.has(app.serverId))
          void ensure(app.serverId, apps).catch(() => {});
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
    ready(expectedStoreId: string, pluginId: string, id: string) {
      const slot = slots.get(id);
      if (
        storeId !== expectedStoreId ||
        slot?.pluginId !== pluginId ||
        !slot.active ||
        slot.closing
      )
        return false;
      try {
        slot.active.assertFresh();
        if (!slot.active.adapter.getCatalogue().available) return false;
        recordCompletion(pluginId, id, slot.installation);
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
      const active = await this.selected(expectedStoreId, ids, installed, true);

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
      existingOnly = false,
    ) {
      if (!storeId || expectedStoreId !== storeId || closed || !ids.length) return [];
      // A slow application cannot hold up every other tool. The Service retains
      // the handshake even when the requesting step stops waiting.
      const result = new Map<string, Active>();
      // Discovery is shared only by this synchronous batch. Each connection still verifies its live binding.
      let apps: ReturnType<NonNullable<McpSourceConfigurationOptions['profileApps']>> | undefined;
      try {
        if (!existingOnly) apps = options.profileApps?.() ?? [];
      } catch {
        // An unavailable catalogue contributes no selected connections.
        return [];
      }
      const pending = ids.map(async (id) => {
        const active = await (existingOnly ? slots.get(id)?.opening : ensure(id, apps));
        if (!active) return;
        const slot = slots.get(id);
        if (
          slot?.active === active &&
          !slot.closing &&
          (!installed || installed.get(id) === slot.installation)
        )
          result.set(id, active);
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 3000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      return ids.flatMap((id) => result.get(id) ?? []);
    },
    async catalogue(input: PluginCatalogueScope, signal: AbortSignal) {
      const slot = slots.get(input.serverId);
      if (input.expectedStoreId !== storeId || !slot?.active || slot.pluginId !== input.pluginId)
        throw unavailable();
      const { adapter, identity, assertFresh } = slot.active;
      const check = () => {
        signal.throwIfAborted();
        assertFresh();
      };
      check();
      const result = await adapter.readPluginCatalogue(input.query, identity, signal, check);
      check();
      return result;
    },
    async close() {
      closed = true;
      await Promise.all([...slots].map(([id, slot]) => retire(id, slot)));
    },
  };
}
