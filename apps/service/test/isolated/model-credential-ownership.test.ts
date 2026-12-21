import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { type CredentialBackend, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createBindings } from '../../src/configuration/create-bindings';
import { createCredentialStores } from '../../src/configuration/credential-vaults';
import { resolveModelTransport } from '../../src/model-transport';

function fixture() {
  const values = new Map<string, Map<string, string>>();
  const events: Array<{ namespace: string; operation: string }> = [];
  const unreadable = new Set<string>();
  const removeFailure = new Set<string>();
  const silentRemove = new Set<string>();
  const namespace = (name: string) => {
    const existing = values.get(name) ?? new Map();
    values.set(name, existing);
    return existing;
  };
  const osBackend = (name: string): CredentialBackend => ({
    kind: 'os',
    async put(id, secret) {
      events.push({ namespace: name, operation: 'put' });
      namespace(name).set(id, secret);
    },
    async resolve(id) {
      events.push({ namespace: name, operation: 'resolve' });
      if (unreadable.has(name)) throw Error('fixture_os_failure');
      return namespace(name).get(id) ?? null;
    },
    async remove(id) {
      events.push({ namespace: name, operation: 'remove' });
      if (removeFailure.has(name)) throw Error('fixture_os_failure');
      if (!silentRemove.has(name)) namespace(name).delete(id);
    },
  });
  const open = (profileAccessKey: string, options: { userConfigurationPath?: string } = {}) =>
    createCredentialStores({ profileAccessKey, ...options }, osBackend);
  return { namespace, events, unreadable, removeFailure, silentRemove, open };
}

test('shared model references survive the legacy namespace upgrade, new profiles, and service recreation', async () => {
  const f = fixture();
  const original = `credential:${crypto.randomUUID()}`;
  f.namespace('user-models').set(original, 'synthetic-original');
  const prod = f.open('production');
  const dev = f.open('development');
  // Constructing vaults never touches the native credential backend.
  expect(f.events).toEqual([]);
  expect(await prod.models.resolve(original)).toBe('synthetic-original');
  expect(await dev.models.resolve(original)).toBe('synthetic-original');
  const created = await prod.models.put('synthetic-new');
  expect(created.persistence).toBe('os');
  expect(f.namespace('user-models').get(created.id)).toBe('synthetic-new');
  expect(f.namespace('profile-production').has(created.id)).toBe(false);
  expect(await f.open('development').models.resolve(created.id)).toBe('synthetic-new');
  await expect(dev.profile.resolve(created.id)).rejects.toThrow('credential_unavailable');
});

test('profile-only regression references require explicit reconnect and never silently fall back', async () => {
  const f = fixture();
  const reference = `credential:${crypto.randomUUID()}`;
  f.namespace('profile-development').set(reference, 'synthetic-regression');
  await expect(f.open('development').models.resolve(reference)).rejects.toThrow(
    'credential_unavailable',
  );
  expect(f.events).toEqual([{ namespace: 'user-models', operation: 'resolve' }]);
  expect(f.namespace('user-models').has(reference)).toBe(false);
  await expect(f.open('production').models.resolve(reference)).rejects.toThrow(
    'credential_unavailable',
  );
  // Canonical owner wins without probing the profile copy.
  f.namespace('user-models').set(reference, 'synthetic-canonical');
  f.events.length = 0;
  expect(await f.open('development').models.resolve(reference)).toBe('synthetic-canonical');
  expect(f.events).toEqual([{ namespace: 'user-models', operation: 'resolve' }]);
  // Failed/locked reads must not be treated as a definitive missing item.
  f.unreadable.add('user-models');
  f.events.length = 0;
  await expect(f.open('development').models.resolve(reference)).rejects.toThrow(
    'credential_unavailable',
  );
  expect(f.events).toEqual([{ namespace: 'user-models', operation: 'resolve' }]);
});

test('custom configuration and MCP profile vaults do not acquire shared model authority', async () => {
  const f = fixture();
  const custom = f.open('embedded', { userConfigurationPath: '/fixture/custom.jsonc' });
  expect(custom.profile).toBe(custom.models);
  expect(custom.mcp).toBe(custom.profile);
  const ref = await custom.models.put('synthetic-embedded');
  expect(f.namespace('profile-embedded').get(ref.id)).toBe('synthetic-embedded');
  expect(f.namespace('user-models').has(ref.id)).toBe(false);
  await expect(f.open('another').models.resolve(ref.id)).rejects.toThrow('credential_unavailable');
  const shared = await f.open('production').models.put('synthetic-shared');
  await expect(custom.models.resolve(shared.id)).rejects.toThrow('credential_unavailable');
  const production = f.open('production');
  const mcp = await production.profile.put('synthetic-mcp');
  expect(await production.mcp.resolve(mcp.id)).toBe('synthetic-mcp');
  await expect(production.models.resolve(mcp.id)).rejects.toThrow('credential_unavailable');
  await expect(f.open('development').mcp.resolve(mcp.id)).rejects.toThrow('credential_unavailable');
  // Tests/embedders that inject a vault retain their original single-backend behavior.
  const injected = createTemporaryCredentialBackend();
  const result = createCredentialStores(
    { profileAccessKey: 'test', credentialBackend: injected },
    () => {
      throw Error('unexpected OS backend');
    },
  );
  expect(result.models).toBe(result.profile);
  expect(result.mcp).toBe(result.profile);
});

test('shared revocation cannot resurrect stale profile copies after cold reopen', async () => {
  const f = fixture();
  const duplicate = `credential:${crypto.randomUUID()}`;
  f.namespace('profile-development').set(duplicate, 'synthetic-development-copy');
  f.namespace('profile-production').set(duplicate, 'synthetic-production-copy');
  f.namespace('user-models').set(duplicate, 'synthetic-canonical');
  f.removeFailure.add('user-models');
  await expect(f.open('development').models.revoke(duplicate)).rejects.toThrow(
    'credential_unavailable',
  );
  expect(await f.open('development').models.resolve(duplicate)).toBe('synthetic-canonical');
  f.removeFailure.clear();
  f.silentRemove.add('user-models');
  await expect(f.open('development').models.revoke(duplicate)).rejects.toThrow(
    'credential_unavailable',
  );
  expect(await f.open('development').models.resolve(duplicate)).toBe('synthetic-canonical');
  f.silentRemove.clear();
  f.events.length = 0;
  await f.open('development').models.revoke(duplicate);
  await expect(f.open('development').models.resolve(duplicate)).rejects.toThrow(
    'credential_unavailable',
  );
  await expect(f.open('production').models.resolve(duplicate)).rejects.toThrow(
    'credential_unavailable',
  );
  expect(f.events.every((event) => event.namespace === 'user-models')).toBe(true);
  expect(f.namespace('profile-development').has(duplicate)).toBe(true);
  expect(f.namespace('profile-production').has(duplicate)).toBe(true);
  expect(f.namespace('user-models').has(duplicate)).toBe(false);
  const profileOnly = `credential:${crypto.randomUUID()}`;
  f.namespace('profile-development').set(profileOnly, 'synthetic-regression');
  await f.open('development').models.revoke(profileOnly);
  await expect(f.open('development').models.resolve(profileOnly)).rejects.toThrow(
    'credential_unavailable',
  );
  expect(f.namespace('profile-development').has(profileOnly)).toBe(true);
});

test('assembled management and MCP use distinct owners instead of the model vault everywhere', async () => {
  const f = fixture();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-credential-owners-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'temporary' });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const metadata = await store.getMetadata();
  const file = join(root, 'config.jsonc');
  const shared = await f.open(profile.profileAccessKey).models.put('fixture-model-key');
  writeFileSync(
    file,
    JSON.stringify({
      providers: {
        openai: {
          type: 'openai',
          protocol: 'responses',
          credentialRef: shared.id,
          models: { 'fixture-model': {} },
        },
      },
    }),
    { mode: 0o600 },
  );
  let mcpVault: ReturnType<typeof createCredentialStores>['mcp'] | undefined;
  const bindings = createBindings(
    {
      profile,
      userConfigurationPath: file,
      mcp: (context) => {
        mcpVault = context.credentialVault;
        return { servers: [] };
      },
    },
    () => {
      throw Error('unexpected_run_binding');
    },
    ({ profileAccessKey }) => f.open(profileAccessKey),
  );
  const runtime = createRuntime({
    store,
    extensions: [],
    permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
  });
  try {
    const manager = bindings.configurationManagement(runtime);
    expect(mcpVault).toBe(bindings.credentialStores.mcp);
    expect(mcpVault).toBe(bindings.credentialStores.profile);
    expect(mcpVault).not.toBe(bindings.credentialStores.models);
    const saved = await manager.putCredential({
      commandId: 'profile-key',
      subjectId: 'owner',
      expectedStoreId: metadata.storeId,
      secret: 'fixture-profile-key',
    });
    expect(saved.state).toBe('applied');
    const ref = (saved.receipt as { opaqueRef: string }).opaqueRef;
    expect(await mcpVault!.resolve(ref)).toBe('fixture-profile-key');
    await expect(mcpVault!.resolve(shared.id)).rejects.toThrow('credential_unavailable');
    await expect(bindings.credentialStores.models.resolve(ref)).rejects.toThrow(
      'credential_unavailable',
    );
    const savedModel = await manager.putCredential({
      commandId: 'model-key',
      subjectId: 'owner',
      expectedStoreId: metadata.storeId,
      credentialOwner: 'models',
      secret: 'fixture-second-model-key',
    });
    expect(savedModel.state).toBe('applied');
    const modelRef = (savedModel.receipt as { opaqueRef: string }).opaqueRef;
    expect(await bindings.credentialStores.models.resolve(modelRef)).toBe(
      'fixture-second-model-key',
    );
    await expect(mcpVault!.resolve(modelRef)).rejects.toThrow('credential_unavailable');
    const transport = await resolveModelTransport({ env: {}, systemProxy: async () => ({}) });
    try {
      const route = {
        id: 'local',
        provider: 'openai',
        protocol: 'responses',
        model: 'fixture-model',
        baseURL: 'https://api.openai.com/v1',
        credentialRef: shared.id,
      } as const;
      expect(await bindings.resolveModel(route, transport, 'fixture-session')).toBeDefined();
      await expect(
        bindings.resolveModel({ ...route, credentialRef: ref }, transport, 'fixture-session'),
      ).rejects.toThrow('credential_unavailable');
    } finally {
      await transport.close();
    }
    await manager.revokeCredential({
      commandId: 'model-revoke',
      subjectId: 'owner',
      expectedStoreId: metadata.storeId,
      credentialOwner: 'models',
      opaqueRef: modelRef,
    });
    await expect(bindings.credentialStores.models.resolve(modelRef)).rejects.toThrow(
      'credential_revoked',
    );
    expect(await mcpVault!.resolve(ref)).toBe('fixture-profile-key');
    const view = await manager.readProviders({ expectedStoreId: metadata.storeId });
    expect(view.errors).toEqual([]);
    expect(
      view.providers.find((entry) => entry.id === 'openai')?.connections[0]?.credentialReadiness,
    ).toBe('available');
    await manager.revokeCredential({
      commandId: 'profile-revoke',
      subjectId: 'owner',
      expectedStoreId: metadata.storeId,
      opaqueRef: ref,
    });
    await expect(mcpVault!.resolve(ref)).rejects.toThrow('credential_revoked');
    expect(await bindings.credentialStores.models.resolve(shared.id)).toBe('fixture-model-key');
  } finally {
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
