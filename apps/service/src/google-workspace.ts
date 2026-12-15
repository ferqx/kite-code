import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentError } from '@kite-ai/agent';
import {
  type McpSourceOptions,
  mcpCanonical,
  readConfigurationFile,
  readMcpSources,
  updateConfigurationFile,
} from '@kite-ai/agent/config';
import { z } from 'zod';
import type {
  GoogleWorkspacePort,
  GoogleWorkspaceResult,
  GoogleWorkspaceService,
} from './google-workspace-contract';
import { googleDesktopCredential, googleWorkspaceTargets } from './google-workspace-contract';
import type { UserMcpSettingsOperation } from './http/schema/user-mcp';
import type { UserMcpManagementOptions, UserMcpManagementPort } from './user-mcp-management';

const services = Object.keys(googleWorkspaceTargets) as GoogleWorkspaceService[];
const savedCredential = z.strictObject({
  clientId: googleDesktopCredential.shape.installed.shape.client_id,
  secretRef: z.string().regex(/^credential:[0-9a-f-]{36}$/),
});
const fail = (code: string): never => {
  throw new AgentError(code);
};

/** Paired host only. Browser authorization and transport ownership remain with user MCP. */
export function createGoogleWorkspace(
  options: UserMcpManagementOptions,
  userMcp: UserMcpManagementPort,
): GoogleWorkspacePort {
  const vault = options.credentialVault;
  let busy = false;
  const pending = new Set<GoogleWorkspaceService>();
  const failures = new Map<GoogleWorkspaceService, string>();
  const scope = (storeId: string) => ({
    namespace: 'mcp.oauth' as const,
    ownerDigest: createHash('sha256')
      .update(
        JSON.stringify([
          'kite-google-workspace-desktop-client',
          options.profile.profileAccessKey,
          storeId,
        ]),
      )
      .digest('hex'),
  });
  const source = (storeId: string): McpSourceOptions => ({
    profilePath: options.profile.profilePath,
    scope: {
      mode: 'user',
      profileId: options.profile.profileAccessKey,
      storeId,
      sessionId: null,
      workspaceId: null,
    },
    variables: options.variables?.() ?? {},
  });
  const name = (service: GoogleWorkspaceService) => `kite-google-${service}`;
  const entry = (service: GoogleWorkspaceService, saved: z.infer<typeof savedCredential>) => ({
    type: 'http' as const,
    url: `https://${googleWorkspaceTargets[service].host}.googleapis.com/mcp/v1self`,
    auth: {
      type: 'oauth',
      clientId: saved.clientId,
      clientSecretRef: saved.secretRef,
      scopes: [`https://www.googleapis.com/auth/${googleWorkspaceTargets[service].scope}`],
    },
  });
  async function load(storeId: string) {
    const raw = await vault.readOwned(scope(storeId));
    return raw === null ? null : savedCredential.parse(JSON.parse(raw));
  }
  async function verify(storeId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if ((await options.runtime().getMetadata()).storeId !== storeId)
      fail('store_identity_mismatch');
  }
  function owned(
    storeId: string,
    service: GoogleWorkspaceService,
    saved: z.infer<typeof savedCredential>,
  ) {
    const observed = readMcpSources(source(storeId));
    if (Object.values(observed.registry.errors).some(Boolean))
      fail('google_workspace_configuration_unavailable');
    const matches = observed.entries.filter((row) => row.server.name === name(service));
    if (matches.length > 1) fail('google_workspace_entry_conflict');
    const selected = matches[0];
    if (selected) {
      const expected = entry(service, saved);
      // Normalization adds the default OAuth profile. Reject all other transport changes.
      const transport = { ...expected, auth: { ...expected.auth, profile: 'oauth' } };
      if (mcpCanonical(selected.transport) !== mcpCanonical(transport))
        fail('google_workspace_entry_conflict');
    }
    return { observed, selected };
  }
  async function read(storeId: string): Promise<GoogleWorkspaceResult> {
    const saved = await load(storeId);
    const view = await userMcp.read({ expectedStoreId: storeId, subjectId: options.subjectId! });
    return {
      kind: 'settings.googleWorkspace',
      configured: saved !== null,
      services: services.map((service) => {
        let conflict = false;
        try {
          if (saved) owned(storeId, service, saved);
        } catch {
          conflict = true;
        }
        const row = view.sources.find((value) => value.name === name(service));
        if (!saved && row) conflict = true;
        const connection = !conflict && saved ? row?.connection : undefined;
        const failure = conflict ? 'google_workspace_entry_conflict' : failures.get(service);
        return {
          service,
          state: pending.has(service)
            ? 'connecting'
            : failure
              ? 'failed'
              : connection?.state === 'ready'
                ? 'connected'
                : connection?.state === 'connecting'
                  ? 'connecting'
                  : connection?.state === 'failed' || connection?.state === 'outcome_unknown'
                    ? 'failed'
                    : 'not_connected',
          ...(connection?.state === 'ready' && connection.toolCount !== null
            ? { toolCount: connection.toolCount }
            : {}),
          ...(failure ? { message: failure } : {}),
        };
      }),
    };
  }
  async function mutate(storeId: string, operation: UserMcpSettingsOperation, signal: AbortSignal) {
    await verify(storeId, signal);
    const identity = {
      expectedStoreId: storeId,
      subjectId: options.subjectId!,
      commandId: randomUUID(),
    };
    const view = await userMcp.read(identity);
    if (!view.readSet) fail('google_workspace_configuration_unavailable');
    let result = await userMcp.mutate({ ...identity, expectedReadSet: view.readSet!, operation });
    try {
      while (result.state === 'pending') {
        await delay(100, undefined, { signal });
        await verify(storeId, signal);
        result = await userMcp.lookup(identity);
      }
    } catch (error) {
      await userMcp.cancel(identity);
      throw error;
    }
    if (result.state !== 'applied')
      fail(
        result.state === 'outcome_unknown'
          ? 'google_workspace_outcome_unknown'
          : 'google_workspace_operation_failed',
      );
  }
  return async (input, signal) => {
    await verify(input.expectedStoreId, signal);
    if (!options.subjectId) fail('google_workspace_identity_unavailable');
    if (input.action === 'read') return read(input.expectedStoreId);
    if (busy) fail('google_workspace_busy');
    busy = true;
    try {
      if (input.action === 'import') {
        let imported: z.infer<typeof googleDesktopCredential>;
        try {
          imported = googleDesktopCredential.parse(JSON.parse(input.desktopCredential));
        } catch {
          return fail('google_workspace_credential_invalid');
        }
        const existing = await load(input.expectedStoreId);
        if (existing) {
          if (
            existing.clientId !== imported.installed.client_id ||
            (await vault.resolve(existing.secretRef)) !== imported.installed.client_secret
          )
            fail('google_workspace_client_already_configured');
        } else {
          const ref = await vault.put(imported.installed.client_secret);
          try {
            await verify(input.expectedStoreId, signal);
            await vault.writeOwned(
              scope(input.expectedStoreId),
              JSON.stringify({ clientId: imported.installed.client_id, secretRef: ref.id }),
            );
          } catch (error) {
            await vault.revoke(ref);
            throw error;
          }
        }
      } else {
        const service = input.service;
        const saved = await load(input.expectedStoreId);
        if (!saved) fail('google_workspace_not_configured');
        await vault.resolve(saved!.secretRef);
        const found = owned(input.expectedStoreId, service, saved!);
        let selected = found.selected;
        failures.delete(service);
        if (input.action === 'connect') {
          pending.add(service);
          if (!selected) {
            await verify(input.expectedStoreId, signal);
            const document = readConfigurationFile({
              path: found.observed.user.path,
              windowsPathPolicy: 'private',
            });
            updateConfigurationFile({
              path: document.path,
              windowsPathPolicy: 'private',
              ifMatch: document.etag,
              operations: [
                { kind: 'set', path: ['mcpServers', name(service)], value: entry(service, saved!) },
              ],
              validatePublication: () => {
                signal.throwIfAborted();
                if (
                  mcpCanonical(readMcpSources(source(input.expectedStoreId)).readSet) !==
                  mcpCanonical(found.observed.readSet)
                )
                  fail('google_workspace_entry_conflict');
              },
            });
            selected = owned(input.expectedStoreId, service, saved!).selected;
          }
          if (!selected) return fail('google_workspace_entry_conflict');
          const before = await userMcp.read({
            expectedStoreId: input.expectedStoreId,
            subjectId: options.subjectId!,
          });
          const row = before.sources.find((value) => value.id === selected!.server.id);
          if (row && !row.enabled)
            await mutate(
              input.expectedStoreId,
              { kind: 'enabled', serverId: selected.server.id, enabled: true },
              signal,
            );
          if (row?.connection.state !== 'ready') {
            if (row?.authentication.status !== 'present')
              await mutate(
                input.expectedStoreId,
                { kind: 'login', serverId: selected.server.id },
                signal,
              );
            await mutate(
              input.expectedStoreId,
              { kind: 'connect', serverId: selected.server.id },
              signal,
            );
          }
        } else if (selected) {
          const view = await userMcp.read({
            expectedStoreId: input.expectedStoreId,
            subjectId: options.subjectId!,
          });
          if (
            view.sources.find((value) => value.id === selected!.server.id)?.connection.state !==
            'disconnected'
          )
            await mutate(
              input.expectedStoreId,
              { kind: 'disconnect', serverId: selected.server.id },
              signal,
            );
          await mutate(
            input.expectedStoreId,
            { kind: 'clear', serverId: selected.server.id },
            signal,
          );
        }
      }
    } catch (error) {
      if ('service' in input)
        failures.set(
          input.service,
          error instanceof AgentError && error.code.startsWith('google_workspace_')
            ? error.code
            : 'google_workspace_operation_failed',
        );
      throw error;
    } finally {
      busy = false;
      if ('service' in input) pending.delete(input.service);
    }
    await verify(input.expectedStoreId, signal);
    return read(input.expectedStoreId);
  };
}
